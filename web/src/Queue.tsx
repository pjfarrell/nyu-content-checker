import { useEffect, useState } from 'react'
import { api, shortUrl, type FlagRow, type Office } from './api.ts'
import { FlagView } from './FlagView.tsx'

// An office's open flags, best-first by the classifier's predicted chance of confirmation.
export function Queue() {
  const [offices, setOffices] = useState<Office[]>([])
  const [office, setOffice] = useState('')
  const [closed, setClosed] = useState(false)
  const [flags, setFlags] = useState<FlagRow[] | null>(null)
  const [selected, setSelected] = useState<string | null>(location.hash.split('/')[1] ?? null)
  const [error, setError] = useState('')

  const load = () => {
    const q = new URLSearchParams({ ...(office ? { office_id: office } : {}), ...(closed ? { status: 'closed' } : {}) })
    api<FlagRow[]>(`/flags?${q}`).then(setFlags, e => setError(e.message))
  }
  useEffect(() => { api<Office[]>('/offices').then(setOffices, e => setError(e.message)) }, [])
  useEffect(load, [office, closed])
  const open = (id: string | null) => { setSelected(id); history.replaceState(null, '', id ? `#queue/${id}` : '#queue') }

  return (
    <div className="split">
      <section className="list">
        <div className="toolbar">
          <select value={office} onChange={e => setOffice(e.target.value)} aria-label="Office">
            <option value="">All offices</option>
            {offices.map(o => <option key={o.office_id} value={o.office_id}>{o.name}</option>)}
            <option value="0">Unassigned</option>
          </select>
          <label><input type="checkbox" checked={closed} onChange={e => setClosed(e.target.checked)} /> Decided</label>
        </div>
        {error && <p className="error">{error}</p>}
        {flags?.length === 0 && <p className="muted">{closed ? 'No decided flags.' : 'No open flags. Nothing to review.'}</p>}
        <ul>
          {flags?.map(f => (
            <li key={f.flag_id} className={f.flag_id === selected ? 'selected' : ''} onClick={() => open(f.flag_id)}>
              <div className="row">
                <span className="tags">
                  <span className={`tag ${f.flag_type}`}>{f.flag_type}</span>
                  {!['resolved', 'dismissed'].includes(f.status) && <span className="tag review">Needs review</span>}
                </span>
                <span className="score" title="Predicted chance a reviewer confirms this flag">
                  {f.predicted_confirm != null ? `${Math.round(Number(f.predicted_confirm) * 100)}%` : '—'}
                </span>
              </div>
              <div className="title">{f.section.heading ?? '(no heading)'}</div>
              <div className="muted small">{shortUrl(f.section.page.url)} · {f.office?.name ?? 'Unassigned'}{closed ? ` · ${f.status}` : ''}</div>
            </li>
          ))}
        </ul>
      </section>
      <section className="detail">
        {selected ? <FlagView id={selected} onDecided={() => { load() }} /> : <p className="muted">Select a flag to review it.</p>}
      </section>
    </div>
  )
}
