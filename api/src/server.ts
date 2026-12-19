// Express API: the only process that talks to MySQL (through Prisma). The web app calls /api/*.
// Usage: npm run api   (serves the built web app from web/dist too, when it exists)
import express, { type ErrorRequestHandler } from 'express'
import { existsSync } from 'node:fs'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { env, prisma } from '../../pipeline/db.ts'
import { maybeRetrain, runPipeline, startScheduler, status } from './scheduler.ts'
import { addSamples, SAMPLE_BASE } from '../../pipeline/demo-samples.ts'

const PORT = Number(env('API_PORT', '3001'))
const REVIEWER = env('REVIEWER', 'staff')
const OPEN = ['flagged', 'assigned', 'under_review'] as const

const app = express()
app.set('json replacer', (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)) // BIGINT ids
app.use(express.json())

class HttpError extends Error { constructor(public code: number, msg: string) { super(msg) } }
const id = (v: string) => { if (!/^\d+$/.test(v)) throw new HttpError(400, 'bad id'); return v }

// ---------- Offices, sites, pages ----------
app.get('/api/offices', async (_req, res) => {
  res.json(await prisma.office.findMany({ select: { office_id: true, name: true }, orderBy: { name: 'asc' } }))
})

app.get('/api/pages', async (_req, res) => {
  // Two queries, not one per page: the pages, then their scores from the page_score summary table.
  const pages = await prisma.page.findMany({
    where: { removed_at: null },
    select: { page_id: true, url: true, category: true, is_monitored: true, added_at: true, last_checked_at: true, last_http_status: true,
      site: { select: { site_id: true, name: true } }, office: { select: { office_id: true, name: true } } },
    orderBy: { page_id: 'asc' },
  })
  const scores = new Map((await prisma.page_score.findMany()).map(s => [s.page_id, s]))
  // Outcome of each page's latest check (fetch_log joined on page.last_checked_at; ix_fetch_page_time).
  const last = new Map((await prisma.$queryRaw<{ page_id: number; outcome: string; source: string | null }[]>`
    SELECT f.page_id, f.outcome, f.source FROM fetch_log f
    JOIN page p ON p.page_id = f.page_id AND f.checked_at = p.last_checked_at
    WHERE p.removed_at IS NULL`).map(r => [Number(r.page_id), r]))
  // A host blocks automated checks when any of its pages was checked and not fetched (403, challenge, robots).
  const blockedSites = new Set(pages.filter(p => p.last_checked_at && p.last_http_status !== 200).map(p => p.site.site_id))
  res.json(await Promise.all(pages.map(async p => ({
    ...p, score: scores.get(p.page_id) ?? null,
    content: await contentState(p.page_id, p.last_checked_at, last.get(p.page_id), blockedSites.has(p.site.site_id)),
  }))))
})

/** Where a page's content comes from, so the app can tell staff when a saved copy is needed.
 *  auto: fetched automatically · saved_copy: uses an uploaded copy · needs_upload: blocked, no copy
 *  upload_pending: copy uploaded, not yet processed · bad_copy: the uploaded file had no readable text
 *  not_checked: added, waiting for the first run */
async function contentState(pageId: number, checkedAt: Date | null, last: { outcome: string; source: string | null } | undefined, siteBlocked: boolean) {
  const saved = await stat(join('data/inbox', `${pageId}.html`)).then(s => s.mtime, () => null)
  const state =
    saved && (!checkedAt || saved > checkedAt) ? 'upload_pending'
    : !checkedAt || !last ? (siteBlocked ? 'needs_upload' : 'not_checked')
    : last.outcome === 'no_content' ? 'needs_upload'
    : last.outcome === 'no_text' && last.source === 'upload' ? 'bad_copy'
    : last.source === 'upload' ? 'saved_copy'
    : 'auto'
  return { state, saved_at: saved, site_blocked: siteBlocked }
}

app.post('/api/pages', async (req, res) => {
  let url: URL
  try { url = new URL(String(req.body?.url ?? '').trim()) } catch { throw new HttpError(400, 'Enter a full URL, e.g. https://wagner.nyu.edu/...') }
  if (url.protocol !== 'https:' || !/(^|\.)nyu\.edu$/.test(url.hostname)) throw new HttpError(400, 'Only public https://*.nyu.edu pages')
  url.hash = ''
  const existing = await prisma.page.findUnique({ where: { url: url.href }, select: { page_id: true, removed_at: true } })
  if (existing) throw new HttpError(409, existing.removed_at ? `Already listed as page ${existing.page_id} (removed); history is kept` : `Already listed as page ${existing.page_id}`)
  // A page from a new host creates its Site; the page inherits the site's default office, else Unassigned.
  const page = await prisma.$transaction(async tx => {
    const site = await tx.site.upsert({ where: { base_url: url.origin }, update: {}, create: { name: url.hostname, base_url: url.origin } })
    return tx.page.create({ data: { site_id: site.site_id, url: url.href, office_id: site.default_office_id, added_by: REVIEWER },
      select: { page_id: true, url: true, site_id: true, office_id: true } })
  })
  res.status(201).json(page)
})

app.patch('/api/pages/:id', async (req, res) => {
  const data: { is_monitored?: boolean; office_id?: number | null } = {}
  if (typeof req.body?.is_monitored === 'boolean') data.is_monitored = req.body.is_monitored
  if (req.body && 'office_id' in req.body) data.office_id = req.body.office_id === null ? null : Number(req.body.office_id)
  const pageId = Number(id(req.params.id))
  await prisma.$transaction(async tx => {
    await tx.page.update({ where: { page_id: pageId }, data })
    // A new owner takes over the page's open flags.
    if ('office_id' in data) await tx.flag.updateMany({
      where: { status: { in: [...OPEN] }, is_stale: false, section_flag_section_idTosection: { page_id: pageId } },
      data: { assigned_office_id: data.office_id, status: data.office_id ? 'assigned' : 'flagged' } })
  })
  res.json({ ok: true })
})

app.delete('/api/pages/:id', async (req, res) => {
  // Removal keeps history: set removed_at; open flags on the page's sections go stale.
  const pageId = Number(id(req.params.id))
  await prisma.$transaction([
    prisma.page.update({ where: { page_id: pageId }, data: { removed_at: new Date() } }),
    prisma.flag.updateMany({ where: { is_stale: false, OR: [
      { section_flag_section_idTosection: { page_id: pageId } }, { section_flag_related_section_idTosection: { page_id: pageId } }] }, data: { is_stale: true } }),
  ])
  await prisma.$executeRaw`CALL refresh_summaries()`
  res.json({ ok: true })
})

// Blocked sites: staff save the page from a browser and upload it; ingest reads data/inbox/<page_id>.html.
app.post('/api/pages/:id/upload', express.text({ type: ['text/html', 'text/plain'], limit: '10mb' }), async (req, res) => {
  const pageId = Number(id(req.params.id))
  if (typeof req.body !== 'string' || !/<html|<body|<main/i.test(req.body)) throw new HttpError(400, 'Upload the saved .html file')
  await prisma.page.findUniqueOrThrow({ where: { page_id: pageId }, select: { page_id: true } })
  await mkdir('data/inbox', { recursive: true })
  await writeFile(join('data/inbox', `${pageId}.html`), req.body)
  res.json({ ok: true, saved: `data/inbox/${pageId}.html`, note: 'Picked up by the next pipeline run' })
})

// ---------- Review workflow ----------
const sectionBrief = { select: { section_id: true, heading: true, page: { select: { page_id: true, url: true } } } } as const

app.get('/api/flags', async (req, res) => {
  // Office queue, best-first. Served by ix_flag_queue (assigned_office_id, is_stale, status, predicted_confirm).
  const office = req.query.office_id ? Number(req.query.office_id) : undefined
  const open = req.query.status !== 'closed'
  const flags = await prisma.flag.findMany({
    where: { is_stale: false, status: open ? { in: [...OPEN] } : { in: ['resolved', 'dismissed'] }, ...(office !== undefined ? { assigned_office_id: office || null } : {}) },
    select: { flag_id: true, flag_type: true, status: true, confidence: true, predicted_confirm: true, rationale: true, created_at: true,
      office: { select: { name: true } }, section_flag_section_idTosection: sectionBrief, section_flag_related_section_idTosection: sectionBrief },
    orderBy: [{ predicted_confirm: { sort: 'desc', nulls: 'last' } }, { flag_id: 'asc' }],
    take: 200,
  })
  res.json(flags.map(({ section_flag_section_idTosection: section, section_flag_related_section_idTosection: related, ...f }) => ({ ...f, section, related })))
})

app.get('/api/flags/:id', async (req, res) => {
  const full = { select: { section_id: true, heading: true, body: true, category: true, page: { select: { page_id: true, url: true, site: { select: { name: true } } } } } } as const
  const fact = { select: { fact_id: true, fact_type: true, subject_key: true, value_normalized: true, value_raw: true } } as const
  const f = await prisma.flag.findUnique({
    where: { flag_id: BigInt(id(req.params.id)) },
    select: { flag_id: true, flag_type: true, status: true, is_stale: true, confidence: true, predicted_confirm: true, rationale: true, created_at: true, model_run_id: true,
      classifier_model_id: true, office: { select: { office_id: true, name: true } },
      section_flag_section_idTosection: full, section_flag_related_section_idTosection: full,
      fact_flag_fact_id_section_idTofact: fact, fact_flag_related_fact_id_related_section_idTofact: fact,
      review: { select: { review_id: true, reviewer: true, decision: true, note: true, decided_at: true }, orderBy: { decided_at: 'desc' } } },
  })
  if (!f) throw new HttpError(404, 'No such flag')
  const { section_flag_section_idTosection: section, section_flag_related_section_idTosection: related,
    fact_flag_fact_id_section_idTofact: fact_, fact_flag_related_fact_id_related_section_idTofact: related_fact, review, ...rest } = f
  res.json({ ...rest, section, related, fact: fact_, related_fact, reviews: review })
})

app.post('/api/flags/:id/decision', async (req, res) => {
  const decision = req.body?.decision
  if (decision !== 'confirm' && decision !== 'dismiss') throw new HttpError(400, 'decision must be confirm or dismiss')
  const flagId = BigInt(id(req.params.id))
  const flag = await prisma.flag.findFirst({ where: { flag_id: flagId, is_stale: false, status: { in: [...OPEN] } }, select: { flag_id: true } })
  if (!flag) throw new HttpError(409, 'This flag is no longer open')
  // The decision and the status change commit together.
  await prisma.$transaction([
    prisma.review.create({ data: { flag_id: flagId, reviewer: String(req.body?.reviewer || REVIEWER).slice(0, 120), decision, note: req.body?.note ? String(req.body.note).slice(0, 2000) : null } }),
    prisma.flag.update({ where: { flag_id: flagId }, data: { status: decision === 'confirm' ? 'resolved' : 'dismissed' } }),
  ])
  await prisma.$executeRaw`CALL refresh_summaries()`
  const retrained = await maybeRetrain() // enough new decisions -> a new model, and open flags re-scored
  res.json({ ok: true, retrained })
})

// ---------- Dashboard and pipeline ----------
app.get('/api/dashboard', async (_req, res) => {
  const [offices, officeSummary, pageScores, runs, model] = await Promise.all([
    prisma.office.findMany({ select: { office_id: true, name: true } }),
    prisma.office_flag_summary.findMany({ orderBy: [{ office_id: 'asc' }, { flag_type: 'asc' }] }),
    prisma.page_score.findMany({ orderBy: { confidence_score: 'asc' }, take: 10 }),
    prisma.run_metrics.findMany({ where: { flags_raised: { gt: 0 } }, orderBy: { model_run_id: 'desc' }, take: 10 }),
    prisma.classifier_model.findFirst({ where: { is_active: true },
      select: { classifier_model_id: true, algorithm: true, n_samples: true, n_confirmed: true, cv_accuracy: true, baseline_accuracy: true, trained_at: true, features: true, weights: true } }),
  ])
  const officeName = new Map(offices.map(o => [o.office_id, o.name]))
  const pages = new Map((await prisma.page.findMany({ where: { page_id: { in: pageScores.map(p => p.page_id) } }, select: { page_id: true, url: true } })).map(p => [p.page_id, p.url]))
  const models = await prisma.classifier_model.count()
  res.json({
    offices: officeSummary.map(o => ({ ...o, office: officeName.get(o.office_id) ?? 'Unassigned' })),
    pages: pageScores.map(p => ({ ...p, url: pages.get(p.page_id) })),
    runs, model, models_trained: models,
    pipeline: status,
  })
})

app.get('/api/pipeline/status', (_req, res) => { res.json(status) })
app.post('/api/pipeline/run', (_req, res) => {
  if (status.running) throw new HttpError(409, 'A run is already in progress')
  void runPipeline('manual')
  res.status(202).json({ started: true })
})

// Load the 2 fictional sample pages (planted errors) and check them right away.
app.post('/api/demo/samples', async (_req, res) => {
  const summary = await addSamples()
  const current = await prisma.page.count({ where: { removed_at: null, site: { base_url: SAMPLE_BASE } } })
  const started = current > 0 && !status.running
  if (started) void runPipeline('manual')
  res.json({ summary, current, started })
})

// ---------- Web app (built) ----------
const dist = resolve('web/dist')
if (existsSync(dist)) {
  // index.html is revalidated on every load, so a rebuilt app shows at once; hashed assets cache normally.
  const noCache = { setHeaders: (res: express.Response, path: string) => { if (path.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache') } }
  app.use(express.static(dist, noCache))
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(join(dist, 'index.html'), { headers: { 'Cache-Control': 'no-cache' } }))
}

const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) return void res.status(err.code).json({ error: err.message })
  if (err?.code === 'P2025') return void res.status(404).json({ error: 'Not found' })
  console.error(err)
  res.status(500).json({ error: 'Server error' })
}
app.use(onError)

app.listen(PORT, err => {
  if (err) { // Express 5 reports listen errors here (for example, port already in use)
    console.error(`Cannot start the API on port ${PORT}: ${err.message}. Stop the other process or set API_PORT in .env.`)
    process.exit(1)
  }
  console.log(`API on http://localhost:${PORT}`)
  if (env('SCHEDULER', 'on') !== 'off') startScheduler()
})
