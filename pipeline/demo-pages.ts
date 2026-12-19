// Copy the saved demo pages (the 8 starting pages whose sites block automated fetching) into the
// inbox, so a fresh install has all 15 pages. Never overwrites a page already in the inbox.
// Usage: npm run demo-pages   (then Run now, or npm run ingest)
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const DEMO = 'data/demo/inbox'
const INBOX = 'data/inbox'

mkdirSync(INBOX, { recursive: true })
for (const f of readdirSync(DEMO).filter(f => f.endsWith('.html')).sort()) {
  const to = join(INBOX, f)
  if (existsSync(to)) { console.log(`${f}: already in ${INBOX}, kept`); continue }
  copyFileSync(join(DEMO, f), to)
  console.log(`${f}: copied to ${INBOX}`)
}
