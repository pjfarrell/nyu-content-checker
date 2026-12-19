// Review flags from the terminal (the web app's Review queue does the same).
//   npm run review                         list open flags, best-first by predicted_confirm if scored
//   npm run review -- <flag_id> confirm|dismiss ["note"]
// Reviewer name: REVIEWER in .env (default "staff").
import { env, prisma } from './db.ts'

const open = { status: { in: ['flagged', 'assigned', 'under_review'] as ('flagged' | 'assigned' | 'under_review')[] }, is_stale: false }
const excerpt = (s?: { heading: string | null; body: string; page: { url: string } } | null) =>
  s ? `${s.page.url.replace(/^https:\/\//, '')}\n      [${s.heading ?? '(no heading)'}] ${s.body.replace(/\s+/g, ' ').slice(0, 220)}` : ''

async function list() {
  const flags = await prisma.flag.findMany({
    where: open,
    include: {
      office: true,
      section_flag_section_idTosection: { include: { page: true } },
      section_flag_related_section_idTosection: { include: { page: true } },
    },
    orderBy: [{ predicted_confirm: 'desc' }, { flag_id: 'asc' }],
  })
  for (const f of flags) {
    console.log(`\n#${f.flag_id}  ${f.flag_type.toUpperCase()}  office: ${f.office?.name ?? 'Unassigned'}${f.predicted_confirm != null ? `  predicted confirm: ${f.predicted_confirm}` : ''}`)
    console.log(`  why:  ${f.rationale}`)
    console.log(`  this: ${excerpt(f.section_flag_section_idTosection)}`)
    if (f.section_flag_related_section_idTosection) console.log(`  other: ${excerpt(f.section_flag_related_section_idTosection)}`)
  }
  console.log(`\n${flags.length} open flags. Decide: npm run review -- <flag_id> confirm|dismiss "note"`)
}

async function decide(id: string, decision: string, note?: string) {
  if (decision !== 'confirm' && decision !== 'dismiss') throw new Error('decision must be confirm or dismiss')
  const flag = await prisma.flag.findFirst({ where: { flag_id: BigInt(id), ...open } })
  if (!flag) throw new Error(`#${id} is not an open flag`)
  await prisma.$transaction([
    prisma.review.create({ data: { flag_id: flag.flag_id, reviewer: env('REVIEWER', 'staff'), decision, note } }),
    prisma.flag.update({ where: { flag_id: flag.flag_id }, data: { status: decision === 'confirm' ? 'resolved' : 'dismissed' } }),
  ])
  await prisma.$executeRaw`CALL refresh_summaries()`
  console.log(`#${id} ${decision === 'confirm' ? 'confirmed (resolved)' : 'dismissed'}`)
}

const [id, decision, note] = process.argv.slice(2)
;(id ? decide(id, decision, note) : list())
  .catch(e => { console.error(e.message); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
