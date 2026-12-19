// Rule-based fact extraction. Pure functions; no I/O.
// Each fact gets a normalized subject key "<program>:<what>[:<qualifier>]" so the same claim on
// different pages and sites lands on the same key, and contradictions become a GROUP BY in SQL.
// An LLM extractor (pipeline/llm.ts) can replace these rules later behind the same Fact shape.

// v2: single-degree programs, bulletin "Total Credits" rows.
// v3 (from the first 24 reviews): pathway in the key, credit ranges kept whole, no totals from course lines.
export const ANALYZER_VERSION = 'rules-v3'

export type FactType = 'deadline' | 'tuition' | 'contact' | 'requirement' | 'date' | 'other'
export type Fact = { factType: FactType; subjectKey: string; valueNormalized: string; valueRaw: string }
export type Outdated = { valueRaw: string; reason: string; factIndex?: number }

// Specific programs first: a sentence about the EMPA-MSW also mentions "MSW".
const PROGRAMS: [string, RegExp][] = [
  ['sample-ma', /\bSample MA\b|\/sample-ma\b/i], // fictional program of the sample pages (data/demo/samples)
  ['empa-msw', /\bEMPA[-/–]MSW\b|empa-msw/i],
  ['mpa-jd', /\b(JD[-/–]MPA|MPA[-/–]JD|MPA\/MUP[-/–]JD|JD\/MUP|mpamup-jd)\b/i],
  ['ba-mpa', /\b(BA[-/–]MPA|BA[-/–]MUP|bachelor['’]?s[-\s]master['’]?s|bach-?mast)/i],
  ['msw', /\bMSW\b|master of social work/i],
  ['empa', /\bEMPA\b|executive[- ]mpa/i],
  ['mup', /\bMUP\b|urban-planning-mup/i],
  ['mpa', /\bMPA\b|-mpa\//i],
  ['jd', /\bJD\b|law-jd/i],
]
const DUAL = new Set(['empa-msw', 'mpa-jd', 'ba-mpa'])
export const programOf = (text: string) => PROGRAMS.find(([, re]) => re.test(text))?.[0] ?? null

/** A pathway with its own credit total, named in a section heading. Others (Two Year, Hybrid, a
 *  specialization) share the degree's total and keep the plain key. */
export function pathwayOf(heading: string | null): string | null {
  if (!heading) return null
  if (/advanced standing/i.test(heading)) return 'advanced-standing'
  if (/non-matriculated/i.test(heading)) return 'non-matriculated'
  const dual = heading.match(/dual degree[^|]*\|\s*(.+)$/i) ?? heading.match(/dual degree (?:program )?with (.+)$/i)
  return dual ? `dual-${slug(dual[1]).slice(0, 30)}` : null
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const DATE = /\b(January|February|March|April|May|June|July|August|September|October|November|December) (\d{1,2}),? (\d{4})/g
const slug = (s: string) => s.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'general'
const iso = (m: string, d: string, y: string) => `${y}-${String(MONTHS.indexOf(m.toLowerCase()) + 1).padStart(2, '0')}-${d.padStart(2, '0')}`

/** Facts in one section. pageProgram comes from the page URL (e.g. .../empa-msw). */
export function extractFacts(heading: string | null, body: string, pageProgram: string | null, today: Date): { facts: Fact[]; outdated: Outdated[] } {
  const facts: Fact[] = [], outdated: Outdated[] = []
  const headingProgram = heading ? programOf(heading) : null
  const pathway = pathwayOf(heading)
  const withPathway = (program: string) => pathway ? `${program}-${pathway}` : program
  const add = (factType: FactType, subjectKey: string, valueNormalized: string, valueRaw: string) => {
    if (!facts.some(f => f.subjectKey === subjectKey && f.valueNormalized === valueNormalized)) facts.push({ factType, subjectKey, valueNormalized, valueRaw: valueRaw.trim().slice(0, 1000) })
  }

  for (const sentence of body.split(/(?<!\bvs\.)(?<=[.!?])\s+|\n/)) {
    const own = programOf(sentence)
    const p = own && DUAL.has(own) ? own : pageProgram ?? own ?? headingProgram
    let m: RegExpMatchArray | null

    // Credits
    if (p && (m = sentence.match(/double[- ]count(?:ed)?["”]?\s+(\d+)\s+credits/i))) add('requirement', `${p}:double-counted-credits`, m[1], m[0])
    if (p && (m = sentence.match(/up to (\d+)(?: of the required (\d+))? credits(?: toward the (\d+)[- ]credit)?/i))) {
      add('requirement', `${p}:max-credits-as-undergrad`, m[1], m[0])
      if (m[2] ?? m[3]) add('requirement', `${p}:graduate-degree-credits`, (m[2] ?? m[3])!, m[0])
    }
    for (const x of sentence.matchAll(/\(vs\.?\s*(\d+) for the single-degree (\w+)(?: program)?\)/gi)) add('requirement', `${x[2].toLowerCase()}:total-credits`, x[1], x[0])
    if (p) for (const x of sentence.matchAll(/earn (\d+) credits towards? the (MSW|MPA or MUP|MPA|MUP|JD)\b/gi)) add('requirement', `${p}:${slug(x[2])}-credits-earned`, x[1], x[0])
    // "(taken twice, for a total of 5 credits)" describes one course, not the degree: skip inside parentheses.
    if (p && (m = sentence.match(/total of (\d+) credits/i)) && !insideParens(sentence, m.index!))
      add('requirement', `${withPathway(p)}:total-credits`, m[1], m[0])
    for (const x of sentence.matchAll(/standard (\d+) (?:credits )?required for the (JD|MSW|MPA|MUP)\b/gi)) add('requirement', `${x[2].toLowerCase()}:total-credits`, x[1], x[0])

    // Grades
    if (p && (m = sentence.match(/grade of less than ([A-D][+-]?)(?![a-z])/))) add('requirement', `${p}:minimum-grade`, m[1], m[0])

    // Tuition (dollar amounts only in a tuition context; salaries and scholarships are not facts to reconcile)
    if (p && /tuition/i.test(sentence) && (m = sentence.match(/\$([\d,]+)/))) add('tuition', `${p}:tuition`, m[1].replace(/,/g, ''), m[0])

    // Contacts
    if (p) for (const x of sentence.matchAll(/[\w.+-]+@[\w-]*\.?nyu\.edu/gi)) add('contact', `${p}:contact-email`, x[0].toLowerCase(), x[0])

    // Dates and deadlines
    for (const x of sentence.matchAll(DATE)) {
      const value = iso(x[1], x[2], x[3])
      const isDeadline = /deadline|due|apply by|submit/i.test(`${heading ?? ''} ${sentence}`)
      const before = sentence.slice(0, x.index).split(/[;/]|\. /).pop()!.replace(/[:\s–-]+$/, '')
      const label = slug(before.split(/\s+/).slice(-6).join(' '))
      add(isDeadline ? 'deadline' : 'date', `${p ?? 'general'}:${isDeadline ? 'deadline' : 'date'}:${label}`, value, `${before.split(/\s+/).slice(-6).join(' ')} ${x[0]}`)
      if (isDeadline && new Date(`${value}T23:59:59Z`) < today)
        outdated.push({ valueRaw: x[0], reason: `Deadline ${x[0]} has passed but is presented as upcoming`, factIndex: facts.length - 1 })
    }
    // Old academic years presented as current, e.g. "2024-2025 academic year"
    for (const x of sentence.matchAll(/\b(20\d{2})\s*[-–]\s*(?:20)?(\d{2})\s+(academic year|catalog|bulletin)/gi))
      if (2000 + Number(x[2]) < today.getUTCFullYear()) outdated.push({ valueRaw: x[0], reason: `Refers to the ${x[0]}, which has ended` })
  }
  // Bulletin requirement tables: a "Total Credits" row followed by its number.
  const program = pageProgram ?? headingProgram
  // A range such as "33-45" is kept whole (v2 kept only the 33).
  if (program) for (const x of body.matchAll(/Total Credits\s*\n?\s*(\d{2,3}(?:\s*[-–]\s*\d{2,3})?)\b/g))
    add('requirement', `${withPathway(program)}:total-credits`, x[1].replace(/\s*[-–]\s*/, '-'), x[0].replace(/\s+/g, ' '))
  return { facts, outdated }
}

const insideParens = (s: string, at: number) => (s.slice(0, at).match(/\(/g)?.length ?? 0) > (s.slice(0, at).match(/\)/g)?.length ?? 0)

/** Topic of a section: the most frequent fact type, else "general". */
export function categoryOf(facts: Fact[]): string {
  const counts = new Map<string, number>()
  for (const f of facts) counts.set(f.factType, (counts.get(f.factType) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'general'
}
