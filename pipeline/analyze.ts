// Analyze: extract facts from new/changed sections, embed them, compare each with its top-k most
// similar sections, find fact conflicts in SQL, raise flags, and route them to the owning office.
// Only sections whose analysis_version differs from the current analyzer are processed.
// Usage: npm run analyze (the API scheduler calls runAnalyze())
import { cli, isMain, prisma } from './db.ts'
import { categoryOf } from './facts.ts'
import { getExtractor } from './llm.ts'
import { EMBEDDING_MODEL, cosine, embed, fromBlob, toBlob } from './embed.ts'
import { scoreOpenFlags } from './features.ts'

const TOP_K = 10, RELATED_MIN = 0.75, DUPLICATE_MIN = 0.92
// rules-v3: shorter sections are template lines ("NYU Policies ..."), linked but never flagged as duplicates.
const DUPLICATE_MIN_CHARS = 150
const extractor = getExtractor()

type FlagInput = { flag_type: 'outdated' | 'contradiction' | 'duplicate'; section_id: bigint; related_section_id?: bigint; fact_id?: bigint; related_fact_id?: bigint; confidence: number; rationale: string }

export async function runAnalyze(): Promise<string> {
  const run = await prisma.model_run.create({
    data: { llm_provider: process.env.LLM_PROVIDER || 'none', llm_model: extractor.version, embedding_model: EMBEDDING_MODEL, prompt_version: extractor.version, fewshot_version: 'none', llm_call_budget: 0 },
  })
  const current = { retired_version_id: null, page: { removed_at: null } }
  let flagsRaised = 0

  async function raise(f: FlagInput) {
    // One flag per problem: skip if the same one exists and is current, whether open or already decided.
    // A decided flag stays decided until its section or fact changes (which marks it stale).
    const existing = await prisma.flag.findFirst({ where: {
      flag_type: f.flag_type, section_id: f.section_id, related_section_id: f.related_section_id ?? null, fact_id: f.fact_id ?? null,
      is_stale: false }, select: { flag_id: true } })
    if (existing) return
    const page = await prisma.section.findUniqueOrThrow({ where: { section_id: f.section_id }, select: { page: { select: { office_id: true } } } })
    await prisma.flag.create({ data: { ...f, model_run_id: run.model_run_id, assigned_office_id: page.page.office_id, status: page.page.office_id ? 'assigned' : 'flagged' } })
    flagsRaised++
  }

  // 1. Facts and outdated content, for sections not yet analyzed by this analyzer version.
  const todo = await prisma.section.findMany({
    where: { ...current, OR: [{ analysis_version: null }, { analysis_version: { not: extractor.version } }] },
    include: { page: { select: { url: true } } },
  })
  for (const s of todo) {
    const { facts, outdated } = await extractor.extract({ heading: s.heading, body: s.body, pageUrl: s.page.url })
    const ids = await prisma.$transaction(async tx => {
      // Re-extraction (new content or a new analyzer version) keeps facts it finds again, so flags and
      // reviews on them stand. Facts it no longer finds become stale, and so do flags built on them.
      const old = await tx.fact.findMany({ where: { section_id: s.section_id, is_stale: false },
        select: { fact_id: true, fact_type: true, subject_key: true, value_normalized: true } })
      const created: bigint[] = []
      for (const f of facts) {
        const i = old.findIndex(o => o.fact_type === f.factType && o.subject_key === f.subjectKey && o.value_normalized === f.valueNormalized)
        if (i >= 0) { created.push(old[i].fact_id); old.splice(i, 1); continue }
        created.push((await tx.fact.create({ data: {
          section_id: s.section_id, model_run_id: run.model_run_id, fact_type: f.factType, subject_key: f.subjectKey,
          value_normalized: f.valueNormalized, value_raw: f.valueRaw } })).fact_id)
      }
      const gone = old.map(o => o.fact_id)
      await tx.fact.updateMany({ where: { fact_id: { in: gone } }, data: { is_stale: true } })
      await tx.flag.updateMany({ where: { OR: [{ fact_id: { in: gone } }, { related_fact_id: { in: gone } }] }, data: { is_stale: true } })
      await tx.section.update({ where: { section_id: s.section_id }, data: { analysis_version: extractor.version, category: categoryOf(facts) } })
      return created
    })
    for (const o of outdated)
      await raise({ flag_type: 'outdated', section_id: s.section_id, fact_id: o.factIndex !== undefined ? ids[o.factIndex] : undefined, confidence: 0.8, rationale: o.reason })
  }

  // 2. Embeddings for current sections that have none for this model.
  const missing = await prisma.section.findMany({ where: { ...current, section_embedding: { none: { model_name: EMBEDDING_MODEL } } } })
  for (const s of missing) {
    const v = await embed(`${s.heading ?? ''}\n${s.body}`.slice(0, 4000))
    await prisma.section_embedding.create({ data: { section_id: s.section_id, model_name: EMBEDDING_MODEL, dimensions: v.length, embedding: toBlob(v) } })
  }

  // 3. Top-k similar sections for each newly analyzed section, other pages only (n x k, not n^2).
  // shortcut: exact cosine scan in memory; MySQL 8 has no vector index. Fine for thousands of sections; use a vector index past that.
  const all = (await prisma.section_embedding.findMany({
    where: { model_name: EMBEDDING_MODEL, section: current },
    select: { section_id: true, embedding: true, section: { select: { page_id: true, body: true } } },
  })).map(e => ({ id: e.section_id, page: e.section.page_id, chars: e.section.body.length, v: fromBlob(e.embedding) }))
  const newIds = new Set(todo.map(s => s.section_id))
  // A rule change applies to earlier results too: retire duplicate flags the current rules would not raise.
  const short = all.filter(e => newIds.has(e.id) && e.chars < DUPLICATE_MIN_CHARS).map(e => e.id)
  if (short.length) await prisma.flag.updateMany({ where: { flag_type: 'duplicate', is_stale: false,
    OR: [{ section_id: { in: short } }, { related_section_id: { in: short } }] }, data: { is_stale: true } })
  for (const a of all.filter(e => newIds.has(e.id))) {
    const nearest = all.filter(b => b.page !== a.page)
      .map(b => ({ b, sim: cosine(a.v, b.v) }))
      .filter(x => x.sim >= RELATED_MIN)
      .sort((x, y) => y.sim - x.sim).slice(0, TOP_K)
    for (const { b, sim } of nearest) {
      const [lo, hi] = a.id < b.id ? [a.id, b.id] : [b.id, a.id]
      const exists = await prisma.section_link.findUnique({ where: { section_a_id_section_b_id: { section_a_id: lo, section_b_id: hi } } })
      if (exists && !exists.is_stale) continue
      const link_type = sim >= DUPLICATE_MIN ? 'duplicate' : 'related'
      const data = { link_type, similarity: Number(sim.toFixed(4)), confidence: Number(sim.toFixed(3)), model_run_id: run.model_run_id, is_stale: false,
        rationale: `Cosine similarity ${sim.toFixed(3)} (${link_type} >= ${link_type === 'duplicate' ? DUPLICATE_MIN : RELATED_MIN})` } as const
      await prisma.section_link.upsert({ where: { section_a_id_section_b_id: { section_a_id: lo, section_b_id: hi } }, create: { section_a_id: lo, section_b_id: hi, ...data }, update: data })
      if (link_type === 'duplicate' && Math.min(a.chars, b.chars) >= DUPLICATE_MIN_CHARS)
        await raise({ flag_type: 'duplicate', section_id: hi, related_section_id: lo, confidence: Number(sim.toFixed(3)), rationale: `Near-identical text on another page (similarity ${sim.toFixed(3)}); keep one source and link to it` })
    }
  }

  // 4. Contradictions: the same subject key with different values on different pages (pure SQL).
  // A page listing two contacts is not a contradiction, so values must disagree across pages.
  const conflicts = await prisma.$queryRaw<{ subject_key: string }[]>`
    SELECT f.subject_key
    FROM fact f
    JOIN section s ON s.section_id = f.section_id
    JOIN page p    ON p.page_id = s.page_id
    WHERE f.is_stale = FALSE AND s.retired_version_id IS NULL AND p.removed_at IS NULL
    GROUP BY f.subject_key
    HAVING COUNT(DISTINCT f.value_normalized) > 1 AND COUNT(DISTINCT s.page_id) > 1`
  for (const { subject_key } of conflicts) {
    const facts = await prisma.fact.findMany({ where: { subject_key, is_stale: false, section: current }, include: { section: { select: { page_id: true } } }, orderBy: { fact_id: 'asc' } })
    // Reference value = the most common one (ties: the earliest); every other value is flagged against it.
    const counts = new Map<string, number>()
    for (const f of facts) counts.set(f.value_normalized, (counts.get(f.value_normalized) ?? 0) + 1)
    const refValue = [...counts].sort((a, b) => b[1] - a[1])[0][0]
    const ref = facts.find(f => f.value_normalized === refValue)!
    for (const f of facts.filter(f => f.value_normalized !== refValue && f.section.page_id !== ref.section.page_id))
      await raise({ flag_type: 'contradiction', section_id: f.section_id, related_section_id: ref.section_id, fact_id: f.fact_id, related_fact_id: ref.fact_id, confidence: 1,
        rationale: `${subject_key}: this page says "${f.value_raw}" (${f.value_normalized}); another says "${ref.value_raw}" (${ref.value_normalized})` })
  }

  // 5. Score open flags with the active classifier, if one has been trained (npm run train).
  const model = await scoreOpenFlags()

  await prisma.$executeRaw`CALL refresh_summaries()` // db/views.sql
  const pages = new Set(todo.map(s => s.page_id)).size
  await prisma.model_run.update({ where: { model_run_id: run.model_run_id }, data: { status: 'finished', finished_at: new Date(), pages_processed: pages } })
  return `run ${run.model_run_id}: ${todo.length} sections analyzed on ${pages} pages, ${missing.length} embedded, ${conflicts.length} conflicting subjects, ${flagsRaised} flags raised${model ? `, scored with classifier ${model}` : ''}`
}

if (isMain(import.meta.url)) cli(runAnalyze)
