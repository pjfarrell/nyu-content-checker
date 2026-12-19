# Prompt v1: extract facts from one section (scaffolding; not used yet)

## System

You read one section of a public NYU web page and list the factual claims a student would rely on:
deadlines, credit and grade requirements, tuition and fees, and contacts. Return JSON matching the
schema exactly (`EXTRACTION_SCHEMA` in `pipeline/llm.ts`); return empty arrays if there are none.

- `subject_key`: lowercase `program:what[:qualifier]`, using these program codes when they apply:
  `ba-mpa`, `empa-msw`, `mpa-jd`, `msw`, `empa`, `mup`, `mpa`, `jd`. The same claim on two pages must
  get the same key, e.g. `msw:total-credits`, `ba-mpa:max-credits-as-undergrad`,
  `msw:deadline:priority`.
- `value_normalized`: comparable form. Dates as YYYY-MM-DD, numbers without units or commas, emails
  lowercased.
- `value_raw`: the words exactly as they appear.
- `outdated`: anything presented as current or upcoming that is already past as of {{today}}
  (a passed deadline, an academic year that has ended).
- Only state what the text says. Do not infer values from general knowledge.

## User

Page: {{page_url}}
Today: {{today}}

Section heading: {{heading}}

{{body}}

## Few-shot examples ("retraining")

Built from reviewed flags: confirmed flags show facts that were right to extract; dismissed flags show
mistakes to avoid (for example, credit totals for different pathways of the same degree are not a
contradiction). Regenerated as reviews accumulate; the version is recorded in `model_run.fewshot_version`.
