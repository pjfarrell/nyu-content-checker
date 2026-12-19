import { useEffect, useState } from 'react'
import { api, shortUrl, type ContentState, type Office, type Page } from './api.ts'

// The page list is data: staff add, pause, remove and re-assign pages. Sites that block automated
// checks (Wagner, CAS, Silver) need a copy saved from a browser; each such row walks staff through it.
const LABEL: Record<ContentState, [string, string]> = {
  auto: ['Automatic', 'ok'],
  saved_copy: ['Saved copy', 'info'],
  needs_upload: ['Needs saved copy', 'warn'],
  upload_pending: ['Copy uploaded', 'pending'],
  bad_copy: ['Copy unreadable', 'bad'],
  not_checked: ['Not checked yet', ''],
}
const HELP_STATES: ContentState[] = ['needs_upload', 'bad_copy', 'upload_pending']

const short = (d: string | null) => (d ? new Date(d).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : '—')
const SAMPLE_BASE = 'https://samples.content-checker.test/' // fictional sample pages (Load sample pages)
const httpNote = (s: number | null) => (s === null ? 'not fetched (robots.txt or network)' : s === 200 ? 'HTTP 200' : s === 202 ? 'HTTP 202 (bot check)' : `HTTP ${s}`)

export function Pages() {
  const [pages, setPages] = useState<Page[] | null>(null)
  const [offices, setOffices] = useState<Office[]>([])
  const [url, setUrl] = useState('')
  const [msg, setMsg] = useState('')
  const [open, setOpen] = useState<Set<number>>(new Set()) // saved-copy rows whose steps are shown
  const [running, setRunning] = useState(false)

  const load = () => api<Page[]>('/pages').then(p => { setPages(p); return p }, e => { setMsg(e.message); return null })
  useEffect(() => { load(); api<Office[]>('/offices').then(setOffices); api<{ running: boolean }>('/pipeline/status').then(s => setRunning(s.running)) }, [])
  useEffect(() => { // while a run is in progress, refresh when it ends
    if (!running) return
    const t = setInterval(() => api<{ running: boolean }>('/pipeline/status').then(s => { if (!s.running) { setRunning(false); setMsg('Run finished.'); load() } }), 3000)
    return () => clearInterval(t)
  }, [running])

  const act = async (p: Promise<unknown>, ok: string) => { try { await p; setMsg(ok); await load() } catch (e) { setMsg((e as Error).message) } }
  const runNow = () => api('/pipeline/run', { method: 'POST' }).then(() => { setRunning(true); setMsg('Run started: checking pages, then analyzing changes…') }, e => setMsg(e.message))
  const loadSamples = async () => {
    try {
      const r = await api<{ current: number; started: boolean; summary: string }>('/demo/samples', { method: 'POST' })
      api<Office[]>('/offices').then(setOffices)
      await load()
      if (!r.current) return setMsg('The sample pages were removed earlier, so they are not added again (their history is kept).')
      if (r.started) setRunning(true)
      setMsg(`Sample pages added${r.started ? ' and a run started' : '; click Run now when the current run ends'}. ` +
        'They are fictional, with 3 planted errors: when the run finishes, the overview page has 3 flags (a contradiction, an outdated deadline and a duplicate) in the Review queue.')
    } catch (e) { setMsg((e as Error).message) }
  }
  const hasSamples = pages?.some(p => p.url.startsWith(SAMPLE_BASE))
  const toggle = (id: number) => setOpen(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })

  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      const { page_id } = await api<{ page_id: number }>('/pages', { method: 'POST', json: { url } })
      setUrl('')
      const added = (await load())?.find(p => p.page_id === page_id)
      setMsg(added?.content.state === 'needs_upload'
        ? `Page ${page_id} added. ${added.site.name} blocks automated checks, so add a saved copy: follow the steps under the page.`
        : `Page ${page_id} added. It is checked on the next run (or click Run now).`)
    } catch (err) { setMsg((err as Error).message) }
  }
  const upload = (p: Page, file: File) =>
    act(file.text().then(html => api(`/pages/${p.page_id}/upload`, { method: 'POST', headers: { 'content-type': 'text/html' }, body: html })),
      `Saved copy uploaded for page ${p.page_id}. Click Run now to process it.`)

  return (
    <div>
      <form className="toolbar" onSubmit={add}>
        <input type="url" required placeholder="https://wagner.nyu.edu/…" value={url} onChange={e => setUrl(e.target.value)} aria-label="Page URL" />
        <button>Add page</button>
        <button type="button" className="secondary" disabled={running} onClick={runNow}>{running ? 'Running…' : 'Run now'}</button>
        {pages && !hasSamples && <button type="button" className="secondary" disabled={running} onClick={loadSamples}
          title="Add 2 fictional pages with planted errors to see how flags are raised">Load sample pages</button>}
      </form>
      {msg && <p className="notice sticky">{msg}</p>}
      <table className="pages">
        <thead><tr><th>#</th><th>Page</th><th>Office</th><th>Content</th><th>Sections</th><th>Open flags</th><th>Score</th><th></th></tr></thead>
        <tbody>
          {pages?.map(p => {
            const st = p.content.state
            const [label, tone] = LABEL[st]
            const showHelp = HELP_STATES.includes(st) || open.has(p.page_id)
            return [
              <tr key={p.page_id} className={(p.is_monitored ? '' : 'paused') + (showHelp ? ' has-help' : '')}>
                <td>{p.page_id}</td>
                <td><a href={p.url} target="_blank" rel="noreferrer">{shortUrl(p.url)}</a><div className="muted small">{p.site.name}</div></td>
                <td>
                  <select value={p.office?.office_id ?? ''} aria-label="Owning office"
                    onChange={e => act(api(`/pages/${p.page_id}`, { method: 'PATCH', json: { office_id: e.target.value ? Number(e.target.value) : null } }), 'Office updated; open flags re-routed.')}>
                    <option value="">Unassigned</option>
                    {offices.map(o => <option key={o.office_id} value={o.office_id}>{o.name}</option>)}
                  </select>
                </td>
                <td className="small">
                  <span className={`status ${tone}`}>{label}</span>
                  <div className="muted">
                    {st === 'saved_copy' || st === 'upload_pending' ? `Saved ${short(p.content.saved_at)}`
                      : st === 'not_checked' ? 'Checked on the next run'
                      : !p.last_checked_at ? 'Site blocks automated checks'
                      : `${httpNote(p.last_http_status)} · ${short(p.last_checked_at)}`}
                  </div>
                </td>
                <td>{p.score?.current_sections ?? '—'}</td>
                <td>{p.score?.open_flags ?? '—'}</td>
                <td>{p.score ? p.score.confidence_score : '—'}</td>
                <td><div className="actions">
                  {st === 'saved_copy' && <button className="secondary" onClick={() => toggle(p.page_id)}>{open.has(p.page_id) ? 'Hide steps' : 'Update copy'}</button>}
                  <button className="secondary" onClick={() => act(api(`/pages/${p.page_id}`, { method: 'PATCH', json: { is_monitored: !p.is_monitored } }), p.is_monitored ? 'Paused.' : 'Resumed.')}>
                    {p.is_monitored ? 'Pause' : 'Resume'}
                  </button>
                  <button className="danger" onClick={() => confirm(`Remove page ${p.page_id}? Its history is kept.`) && act(api(`/pages/${p.page_id}`, { method: 'DELETE' }), 'Removed; history kept.')}>Remove</button>
                </div></td>
              </tr>,
              showHelp && (
                <tr key={`${p.page_id}-help`} className="help"><td></td><td colSpan={7}>
                  <SavedCopySteps page={p} running={running} onUpload={f => upload(p, f)} onRun={runNow} />
                </td></tr>
              ),
            ]
          })}
        </tbody>
      </table>
    </div>
  )
}

function SavedCopySteps({ page, running, onUpload, onRun }: { page: Page; running: boolean; onUpload: (f: File) => void; onRun: () => void }) {
  const st = page.content.state
  return (
    <div className="steps">
      <strong>
        {st === 'bad_copy' ? 'The saved file had no readable text. Save the page again once it has fully loaded.'
          : st === 'upload_pending' ? 'Copy uploaded. Run the check to process it.'
          : st === 'saved_copy' ? 'Update the saved copy when the page changes:'
          : `${page.site.name} blocks automated checks. Add a copy saved from your browser:`}
      </strong>
      <ol>
        <li><a href={page.url} target="_blank" rel="noreferrer">Open the page ↗</a> and wait until it has fully loaded.</li>
        <li>Save it: press <kbd>⌘S</kbd> (Mac) or <kbd>Ctrl+S</kbd> (Windows) and choose the format <b>Webpage, HTML Only</b> (Chrome, Edge),
          {' '}<b>Web Page, HTML only</b> (Firefox) or <b>Page Source</b> (Safari).</li>
        <li>
          <label className="button secondary">Upload the saved file
            <input type="file" accept=".html,.htm,text/html" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onUpload(f) }} />
          </label>
        </li>
        <li><button disabled={running || st !== 'upload_pending'} onClick={onRun}>{running ? 'Running…' : 'Run now'}</button>
          <span className="muted small"> or wait for the daily run.</span></li>
      </ol>
    </div>
  )
}
