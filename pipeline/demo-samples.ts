// Add the 2 fictional sample pages (data/demo/samples) with planted errors, to show that flags are
// made properly. They live on a ".test" host, which can never be fetched, so they use the saved-copy
// path like the blocked NYU sites. Expected after the next run: 3 flags on the overview page.
// Usage: Pages → Load sample pages, or npm run demo-samples (then Run now)
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { cli, isMain, prisma } from './db.ts'

export const SAMPLE_BASE = 'https://samples.content-checker.test'
const BASE = SAMPLE_BASE
// Order matters: the bulletin is added first, so its 65 credits is the reference value and the
// contradiction is raised on the overview page.
const SAMPLES = [
  { file: 'bulletin.html', url: `${BASE}/sample-ma/bulletin` },
  { file: 'overview.html', url: `${BASE}/sample-ma/overview` },
]

export async function addSamples(): Promise<string> {
  const out: string[] = []
  const office = await prisma.office.upsert({ where: { name: 'Sample Office (demo)' }, update: {}, create: { name: 'Sample Office (demo)' } })
  const site = await prisma.site.upsert({ where: { base_url: BASE }, update: {},
    create: { name: 'Sample pages (demo)', base_url: BASE, default_office_id: office.office_id } })
  mkdirSync('data/inbox', { recursive: true })
  for (const s of SAMPLES) {
    const found = await prisma.page.findUnique({ where: { url: s.url }, select: { page_id: true, removed_at: true } })
    if (found?.removed_at) { out.push(`${s.url}: removed earlier (page ${found.page_id}); history kept, not added again`); continue }
    const page = found ?? await prisma.page.create({ data: { site_id: site.site_id, url: s.url, office_id: office.office_id, category: 'sample', added_by: 'demo-samples' },
      select: { page_id: true } })
    // A new page always gets the sample (an inbox file with its id can only be left over from a reset
    // database); an existing page keeps its copy, which staff may have updated.
    const to = join('data/inbox', `${page.page_id}.html`)
    if (!found || !existsSync(to)) copyFileSync(join('data/demo/samples', s.file), to)
    out.push(`page ${page.page_id}: ${s.url} ${found ? '(already added)' : '(added)'}, saved copy ${to}`)
  }
  out.push('', 'Next: click Run now (or npm run ingest && npm run analyze). Expected: 3 flags on the overview page,',
    'routed to Sample Office (demo): a contradiction (60 vs 65 credits), an outdated deadline (March 1, 2025)',
    'and a duplicate (the capstone paragraph appears on both pages).')
  return out.join('\n')
}

if (isMain(import.meta.url)) cli(addSamples)
