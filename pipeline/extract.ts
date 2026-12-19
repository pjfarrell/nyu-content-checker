// HTML -> plain text split into sections by heading. Pure functions; no I/O.
import { createHash } from 'node:crypto'
import * as cheerio from 'cheerio'

export type ExtractedSection = { position: number; heading: string | null; body: string; contentHash: string }

const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,dt,dd,td,th,blockquote,pre'
const NOISE = 'script,style,noscript,template,svg,iframe,form,nav,header,footer,aside,[role=navigation],[aria-hidden=true]:not([role=tabpanel]),[class*=breadcrumb],[aria-label*=readcrumb]'

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')
const clean = (s: string) => s.replace(/\s+/g, ' ').trim()

export function extract(html: string): { text: string; sections: ExtractedSection[] } {
  const $ = cheerio.load(html)
  $(NOISE).remove()
  const root = $('main').first().length ? $('main').first() : $('[role=main]').first().length ? $('[role=main]').first() : $('body')

  const raw: { heading: string | null; lines: string[] }[] = [{ heading: null, lines: [] }]
  root.find(BLOCKS).each((_, el) => {
    if ($(el).parents(BLOCKS).length) return // already counted inside its outer block (e.g. <p> in <li>)
    const t = clean($(el).text())
    if (!t) return
    if (/^h[1-6]$/.test(el.tagName)) raw.push({ heading: t, lines: [] })
    else raw[raw.length - 1].lines.push(t)
  })

  const sections = raw
    .filter(s => s.lines.length) // a heading with no text under it is not a section
    .map((s, i) => {
      const body = s.lines.join('\n')
      return { position: i + 1, heading: s.heading, body, contentHash: sha256(`${s.heading ?? ''}|${body}`) }
    })
  const text = sections.map(s => (s.heading ? `## ${s.heading}\n\n` : '') + s.body).join('\n\n') + '\n'
  return { text, sections }
}

// Minimal robots.txt check: Disallow prefixes in the "*" group or a group naming our agent.
// shortcut: ignores Allow lines and wildcards, so it can only be stricter than the file; upgrade if a site relies on Allow.
export function robotsAllows(robotsTxt: string, agent: string, path: string): boolean {
  const ua = agent.toLowerCase()
  let applies = false, inAgents = false
  const disallow: string[] = []
  for (const line of robotsTxt.split(/\r?\n/)) {
    const [k, ...rest] = line.replace(/#.*/, '').split(':')
    const key = k.trim().toLowerCase(), val = rest.join(':').trim()
    if (key === 'user-agent') {
      if (!inAgents) applies = false
      inAgents = true
      if (val === '*' || ua.includes(val.toLowerCase())) applies = true
    } else if (key) {
      inAgents = false
      if (applies && key === 'disallow' && val) disallow.push(val)
    }
  }
  return !disallow.some(p => path.startsWith(p))
}
