import { useEffect, useState } from 'react'
import { api, shortUrl, when, type FlagDetail, type Section, type Fact } from './api.ts'

function SectionCard({ label, s, fact }: { label: string; s: Section; fact: Fact | null }) {
  return (
    <div className="card">
      <div className="muted small">{label} · {s.page.site.name}</div>
      <a href={s.page.url} target="_blank" rel="noreferrer">{shortUrl(s.page.url)}</a>
      <h4>{s.heading ?? '(no heading)'}</h4>
      {fact && <p className="fact"><code>{fact.subject_key}</code> = <strong>{fact.value_normalized}</strong> <span className="muted">(“{fact.value_raw}”)</span></p>}
      <p className="body">{s.body}</p>
    </div>
  )
}

export function FlagView({ id, onDecided }: { id: string; onDecided: () => void }) {
  const [f, setF] = useState<FlagDetail | null>(null)
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setF(null); setMsg(''); setNote(''); api<FlagDetail>(`/flags/${id}`).then(setF, e => setMsg(e.message)) }, [id])

  const decide = async (decision: 'confirm' | 'dismiss') => {
    setBusy(true)
    try {
      const r = await api<{ retrained: string | null }>(`/flags/${id}/decision`, { method: 'POST', json: { decision, note } })
      setMsg(`Recorded: ${decision}.${r.retrained ? ` Enough new reviews: the classifier was retrained. ${r.retrained.split('\n')[0]}` : ''}`)
      setF(await api<FlagDetail>(`/flags/${id}`))
      onDecided()
    } catch (e) { setMsg((e as Error).message) } finally { setBusy(false) }
  }

  if (!f) return <p className="muted">{msg || 'Loading…'}</p>
  const open = !f.is_stale && ['flagged', 'assigned', 'under_review'].includes(f.status)
  return (
    <div>
      <h2><span className={`tag ${f.flag_type}`}>{f.flag_type}</span> Flag #{f.flag_id}</h2>
      <p>{f.rationale}</p>
      <p className="muted small">
        Office: {f.office?.name ?? 'Unassigned'} · Status: {f.status}{f.is_stale ? ' (stale: content changed)' : ''} · Confidence {f.confidence}
        {f.predicted_confirm != null && <> · Predicted confirm {Math.round(Number(f.predicted_confirm) * 100)}% (model {f.classifier_model_id})</>}
        {' '}· Run {f.model_run_id}
      </p>
      <div className={f.related ? 'pair' : ''}>
        <SectionCard label="This section" s={f.section} fact={f.fact} />
        {f.related && <SectionCard label="Other section" s={f.related} fact={f.related_fact} />}
      </div>
      {open ? (
        <div className="decide">
          <textarea placeholder="Note (optional): what was wrong, or why it is not a problem" value={note} onChange={e => setNote(e.target.value)} />
          <button disabled={busy} onClick={() => decide('confirm')}>Confirm: real problem</button>
          <button disabled={busy} className="secondary" onClick={() => decide('dismiss')}>Dismiss: not a problem</button>
        </div>
      ) : null}
      {msg && <p className="notice">{msg}</p>}
      {f.reviews.length > 0 && (
        <>
          <h4>Decisions</h4>
          <ul className="plain">{f.reviews.map(r => <li key={r.review_id}>{when(r.decided_at)} · {r.reviewer} · <strong>{r.decision}</strong>{r.note ? ` · ${r.note}` : ''}</li>)}</ul>
        </>
      )}
    </div>
  )
}
