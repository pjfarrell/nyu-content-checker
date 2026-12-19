import { useEffect, useState } from 'react'
import { api, shortUrl, when, type Dashboard } from './api.ts'

// Reads the summary tables (office_flag_summary, page_score, run_metrics) and the active classifier.
export function DashboardView() {
  const [d, setD] = useState<Dashboard | null>(null)
  const [msg, setMsg] = useState('')
  const load = () => api<Dashboard>('/dashboard').then(setD, e => setMsg(e.message))
  useEffect(() => { load() }, [])
  useEffect(() => { // poll while a run is in progress
    if (!d?.pipeline.running) return
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [d?.pipeline.running])

  const run = () => api('/pipeline/run', { method: 'POST' }).then(() => { setMsg('Pipeline started: ingest → analyze → retrain if needed.'); load() }, e => setMsg(e.message))
  if (!d) return <p className="muted">{msg || 'Loading…'}</p>
  const last = d.pipeline.last
  return (
    <div className="grid">
      <section className="card">
        <h3>Pipeline</h3>
        <p>{d.pipeline.running ? <strong>Running…</strong> : <>Next scheduled run: {when(d.pipeline.next_at)}</>}</p>
        <button disabled={d.pipeline.running} onClick={run}>Run now</button>
        {msg && <p className="notice">{msg}</p>}
        {last && (
          <details open={!d.pipeline.running}>
            <summary>Last run ({last.trigger}): {when(last.started_at)}{last.error ? ' · failed' : ''}</summary>
            {last.error && <p className="error">{last.error}</p>}
            <pre>{[last.ingest, last.analyze, last.train].filter(Boolean).join('\n\n')}</pre>
          </details>
        )}
      </section>

      <section className="card">
        <h3>Open flags by office</h3>
        {d.offices.length === 0 ? <p className="muted">No open flags.</p> : (
          <table><thead><tr><th>Office</th><th>Type</th><th>Open</th><th>Oldest</th></tr></thead>
            <tbody>{d.offices.map(o => <tr key={`${o.office_id}-${o.flag_type}`}><td>{o.office}</td><td>{o.flag_type}</td><td>{o.open_flags}</td><td>{when(o.oldest_open)}</td></tr>)}</tbody></table>
        )}
      </section>

      <section className="card wide">
        <h3>Pages needing attention (lowest content confidence)</h3>
        <table><thead><tr><th>Page</th><th>Sections</th><th>Open flags</th><th>Score</th></tr></thead>
          <tbody>{d.pages.map(p => <tr key={p.page_id}><td>{p.page_id} · {p.url ? shortUrl(p.url) : ''}</td><td>{p.current_sections}</td><td className={p.open_flags > 0 ? 'flags-open' : ''}>{p.open_flags}</td><td><ScoreDot score={Number(p.confidence_score)} />{p.confidence_score}</td></tr>)}</tbody></table>
      </section>

      <section className="card">
        <h3>Flag classifier</h3>
        {d.model ? (
          <>
            <p>Model {d.model.classifier_model_id} ({d.model.algorithm}), trained {when(d.model.trained_at)} on {d.model.n_samples} reviews ({d.model.n_confirmed} confirmed). {d.models_trained} models trained so far.</p>
            <p>Leave-one-out accuracy <strong>{d.model.cv_accuracy}</strong> vs majority baseline <strong>{d.model.baseline_accuracy}</strong>.</p>
            <table><thead><tr><th>Feature</th><th>Weight</th></tr></thead>
              <tbody>{d.model.features.map((f, i) => <tr key={f}><td>{f}</td><td className={d.model!.weights[i] >= 0 ? 'pos' : 'neg'}>{d.model!.weights[i].toFixed(3)}</td></tr>)}</tbody></table>
          </>
        ) : <p className="muted">Not trained yet (needs 10+ reviews with both decisions).</p>}
      </section>

      <section className="card">
        <h3>Confirm rate by analysis run</h3>
        <table><thead><tr><th>Run</th><th>Analyzer</th><th>Flags</th><th>Reviewed</th><th>Confirmed</th><th>Rate</th></tr></thead>
          <tbody>{d.runs.map(r => <tr key={r.model_run_id}><td>{r.model_run_id}</td><td>{r.analyzer}</td><td>{r.flags_raised}</td><td>{r.reviewed}</td><td>{r.confirmed}</td><td>{r.confirm_rate ?? '—'}</td></tr>)}</tbody></table>
      </section>

    </div>
  )
}

// Hollow circle by score band: 100 green, 80–99 blue, 50–79 yellow, under 50 red.
function ScoreDot({ score }: { score: number }) {
  const band = score >= 100 ? 'great' : score >= 80 ? 'good' : score >= 50 ? 'fair' : 'poor'
  return <span className={`dot ${band}`} aria-hidden="true" />
}
