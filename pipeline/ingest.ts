// Ingest: for every monitored page, get its HTML (fetch, or a staff-saved copy in data/inbox/<page_id>.html),
// write it to the data lake, and record a new page_version + sections only when the content changed.
// Usage: npm run ingest (the API scheduler calls runIngest())
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cli, env, isMain, prisma } from './db.ts'
import { extract, robotsAllows, sha256 } from './extract.ts'

const LAKE = env('LAKE_DIR', 'data/lake')
const INBOX = 'data/inbox'
const UA = env('USER_AGENT')
const DELAY = Number(env('FETCH_DELAY_MS', '2000'))
const GLOBAL_CAP = Number(env('GLOBAL_PAGE_CAP', '500'))

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const robotsCache = new Map<string, string | null>() // null = could not read robots.txt: do not fetch

async function robotsFor(origin: string): Promise<string | null> {
  if (robotsCache.has(origin)) return robotsCache.get(origin)!
  let body: string | null
  try {
    const r = await fetch(`${origin}/robots.txt`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) })
    body = r.ok ? await r.text() : r.status < 500 ? '' : null // 4xx = no rules; 5xx = unknown, stay out
  } catch { body = null }
  robotsCache.set(origin, body)
  return body
}

async function fetchPage(pageUrl: string): Promise<{ status: number | null; html?: string; lastModified?: Date }> {
  const u = new URL(pageUrl)
  const robots = await robotsFor(u.origin)
  if (robots === null || !robotsAllows(robots, UA, u.pathname)) return { status: null }
  try {
    const r = await fetch(pageUrl, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(20000) })
    if (r.status !== 200) return { status: r.status } // 202 challenge pages, 403 blocks: never bypassed
    const lm = r.headers.get('last-modified')
    return { status: 200, html: await r.text(), lastModified: lm && !isNaN(Date.parse(lm)) ? new Date(lm) : undefined }
  } catch { return { status: null } }
}

async function inboxCopy(pageId: number): Promise<{ html: string; savedAt: Date } | null> {
  const file = join(INBOX, `${pageId}.html`)
  try { return { html: await readFile(file, 'utf8'), savedAt: (await stat(file)).mtime } } catch { return null }
}

export async function runIngest(): Promise<string> {
  robotsCache.clear() // re-read robots.txt on every run
  const pages = await prisma.page.findMany({
    where: { removed_at: null, is_monitored: true, site: { is_active: true } },
    include: { site: true },
    orderBy: { page_id: 'asc' },
  })
  const perSite = new Map<number, number>()
  let processed = 0
  const summary: string[] = []

  for (const page of pages) {
    const n = (perSite.get(page.site_id) ?? 0) + 1
    perSite.set(page.site_id, n)
    if (n > page.site.page_cap || processed >= GLOBAL_CAP) { summary.push(`p${page.page_id} skipped: page cap`); continue }
    processed++

    const fetched = await fetchPage(page.url)
    const checkedAt = new Date()
    await prisma.page.update({ where: { page_id: page.page_id }, data: { last_checked_at: checkedAt, last_http_status: fetched.status } })
    const log = (outcome: 'new_version' | 'unchanged' | 'no_content' | 'no_text', source?: 'fetch' | 'upload', version_id?: bigint) =>
      prisma.fetch_log.create({ data: { checked_at: checkedAt, page_id: page.page_id, http_status: fetched.status, outcome, source, version_id } })
    if (fetched.status !== null) await sleep(DELAY)

    let html = fetched.html, source: 'fetch' | 'upload' = 'fetch', at = new Date()
    if (!html) {
      const copy = await inboxCopy(page.page_id)
      if (!copy) { await log('no_content'); summary.push(`p${page.page_id} NO CONTENT (http ${fetched.status ?? 'none'}): save it to ${INBOX}/${page.page_id}.html`); continue }
      ;({ html } = copy); source = 'upload'; at = copy.savedAt
    }

    const { text, sections } = extract(html)
    if (!sections.length) { await log('no_text', source); summary.push(`p${page.page_id} NO TEXT found (${source}); check the saved file`); continue }
    const hash = sha256(text)
    const latest = await prisma.page_version.findFirst({ where: { page_id: page.page_id }, orderBy: { version_id: 'desc' } })
    if (latest?.content_hash === hash) { await log('unchanged', source); summary.push(`p${page.page_id} unchanged (${source})`); continue }

    const dir = (zone: string) => join(zone, String(page.site_id), String(page.page_id))
    const rawPath = join(dir('raw'), `${hash}.html`), textPath = join(dir('text'), `${hash}.txt`)
    await mkdir(join(LAKE, dir('raw')), { recursive: true })
    await mkdir(join(LAKE, dir('text')), { recursive: true })
    await writeFile(join(LAKE, rawPath), html)
    await writeFile(join(LAKE, textPath), text)

    const result = await prisma.$transaction(async tx => {
      const v = await tx.page_version.create({
        data: { page_id: page.page_id, content_hash: hash, source, fetched_at: at, last_modified: fetched.lastModified, raw_path: rawPath, text_path: textPath },
      })
      // Type-2 sections: keep rows whose exact content is still on the page, retire the rest, add the new ones.
      const current = await tx.section.findMany({ where: { page_id: page.page_id, retired_version_id: null } })
      const unmatched = new Map<string, bigint[]>()
      for (const s of current) unmatched.set(s.content_hash, [...(unmatched.get(s.content_hash) ?? []), s.section_id])
      let kept = 0, added = 0
      for (const s of sections) {
        const id = unmatched.get(s.contentHash)?.shift()
        if (id !== undefined) { kept++; await tx.section.update({ where: { section_id: id }, data: { position: s.position } }) }
        else {
          added++
          await tx.section.create({ data: { page_id: page.page_id, first_version_id: v.version_id, position: s.position, heading: s.heading?.slice(0, 500), body: s.body, content_hash: s.contentHash } })
        }
      }
      const retired = [...unmatched.values()].flat()
      if (retired.length) {
        await tx.section.updateMany({ where: { section_id: { in: retired } }, data: { retired_version_id: v.version_id } })
        await tx.fact.updateMany({ where: { section_id: { in: retired } }, data: { is_stale: true } })
        await tx.section_link.updateMany({ where: { OR: [{ section_a_id: { in: retired } }, { section_b_id: { in: retired } }] }, data: { is_stale: true } })
        await tx.flag.updateMany({ where: { OR: [{ section_id: { in: retired } }, { related_section_id: { in: retired } }] }, data: { is_stale: true } })
      }
      return { version: v.version_id, kept, added, retired: retired.length }
    })
    await log('new_version', source, result.version)
    summary.push(`p${page.page_id} new version ${result.version} (${source}): ${result.added} added, ${result.kept} kept, ${result.retired} retired`)
  }
  return summary.join('\n')
}

if (isMain(import.meta.url)) cli(runIngest)
