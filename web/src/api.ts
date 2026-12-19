// Thin client for the Express API. Ids are strings (BIGINT); decimals arrive as strings.
export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {}
  const res = await fetch(`/api${path}`, {
    ...rest,
    headers: json !== undefined ? { 'content-type': 'application/json', ...rest.headers } : rest.headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data as T
}

export type Office = { office_id: number; name: string }
export type SectionBrief = { section_id: string; heading: string | null; page: { page_id: number; url: string } }
export type Section = SectionBrief & { body: string; category: string | null; page: { page_id: number; url: string; site: { name: string } } }
export type Fact = { fact_id: string; fact_type: string; subject_key: string; value_normalized: string; value_raw: string }
export type FlagRow = {
  flag_id: string; flag_type: 'outdated' | 'contradiction' | 'duplicate'; status: string; confidence: string; predicted_confirm: string | null
  rationale: string | null; created_at: string; office: { name: string } | null; section: SectionBrief; related: SectionBrief | null
}
export type FlagDetail = Omit<FlagRow, 'section' | 'related' | 'office'> & {
  is_stale: boolean; model_run_id: number; classifier_model_id: number | null; office: Office | null
  section: Section; related: Section | null; fact: Fact | null; related_fact: Fact | null
  reviews: { review_id: string; reviewer: string; decision: string; note: string | null; decided_at: string }[]
}
export type Page = {
  page_id: number; url: string; category: string | null; is_monitored: boolean; added_at: string; last_checked_at: string | null; last_http_status: number | null
  site: { site_id: number; name: string }; office: Office | null
  score: { current_sections: number; open_flags: number; confidence_score: string } | null
  content: { state: ContentState; saved_at: string | null; site_blocked: boolean }
}
/** Where a page's content comes from (see contentState in api/src/server.ts). */
export type ContentState = 'auto' | 'saved_copy' | 'needs_upload' | 'upload_pending' | 'bad_copy' | 'not_checked'
export type Run = { trigger: string; started_at: string; finished_at?: string; ingest?: string; analyze?: string; train?: string; error?: string }
export type Dashboard = {
  offices: { office_id: number; office: string; flag_type: string; open_flags: number; oldest_open: string }[]
  pages: { page_id: number; url: string; current_sections: number; open_flags: number; confidence_score: string }[]
  runs: { model_run_id: number; analyzer: string; flags_raised: number; reviewed: number; confirmed: number; confirm_rate: string | null }[]
  model: { classifier_model_id: number; algorithm: string; n_samples: number; n_confirmed: number; cv_accuracy: string | null; baseline_accuracy: string | null
    trained_at: string; features: string[]; weights: number[] } | null
  models_trained: number
  pipeline: { running: boolean; last?: Run; next_at?: string }
}

export const shortUrl = (u: string) => u.replace(/^https:\/\//, '').replace(/\/$/, '')
export const when = (d: string | null | undefined) => (d ? new Date(d).toLocaleString() : '—')
