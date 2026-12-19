// Extractor seam. analyze.ts asks getExtractor() for the extractor to use; today that is always the
// rule-based one. An LLM extractor plugs in behind the same interface later: same input (one public
// section), same output (facts + outdated findings), so the database, the conflict query, flags,
// reviews and the classifier do not change.
import { ANALYZER_VERSION, extractFacts, programOf, type Fact, type Outdated } from './facts.ts'

export type SectionInput = { heading: string | null; body: string; pageUrl: string }
export type Extraction = { facts: Fact[]; outdated: Outdated[] }
export interface Extractor { version: string; extract(s: SectionInput): Promise<Extraction> }

export const rulesExtractor: Extractor = {
  version: ANALYZER_VERSION,
  extract: async s => extractFacts(s.heading, s.body, programOf(s.pageUrl), new Date()),
}

/** JSON the LLM must return (validated before anything is written). Prompt: pipeline/prompts/v1/extract-facts.md */
export const EXTRACTION_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['facts', 'outdated'],
  properties: {
    facts: { type: 'array', items: { type: 'object', additionalProperties: false,
      required: ['fact_type', 'subject_key', 'value_normalized', 'value_raw'],
      properties: {
        fact_type: { enum: ['deadline', 'tuition', 'contact', 'requirement', 'date', 'other'] },
        subject_key: { type: 'string', pattern: '^[a-z0-9-]+(:[a-z0-9-]+)+$' },
        value_normalized: { type: 'string' },
        value_raw: { type: 'string' },
      } } },
    outdated: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['value_raw', 'reason'],
      properties: { value_raw: { type: 'string' }, reason: { type: 'string' } } } },
  },
} as const

export function getExtractor(): Extractor {
  const provider = process.env.LLM_PROVIDER?.trim()
  if (!provider || provider === 'none') return rulesExtractor
  // shortcut: LLM extraction is scaffolding only (optional); implement here to enable it.
  throw new Error(`LLM_PROVIDER=${provider} is not implemented yet; unset it (or set "none") to use the rule-based extractor`)
}
