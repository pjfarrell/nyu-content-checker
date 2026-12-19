import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractFacts, programOf } from './facts.ts'

const today = new Date('2026-12-16T12:00:00Z')
const keys = (r: ReturnType<typeof extractFacts>) => r.facts.map(f => `${f.subjectKey}=${f.valueNormalized}`)

test('program detection prefers the specific dual degree', () => {
  assert.equal(programOf('EMPA-MSW students can double count'), 'empa-msw')
  assert.equal(programOf('the single-degree MSW'), 'msw')
  assert.equal(programOf('https://cas.nyu.edu/bachmast.html'), 'ba-mpa')
  assert.equal(programOf('Majors and minors'), null)
})

test('credit facts from real page sentences', () => {
  const r = extractFacts('Credit Requirement',
    "On our Bachelor's-Master's track, you can complete up to 21 of the required 45 credits (7 courses) for the MPA or MUP.", 'ba-mpa', today)
  assert.deepEqual(keys(r), ['ba-mpa:max-credits-as-undergrad=21', 'ba-mpa:graduate-degree-credits=45'])

  const r2 = extractFacts(null, 'On the BA-MPA and BA-MUP tracks, you can complete up to 21 credits toward the 45 credit graduate degree while you are an undergraduate.', 'ba-mpa', today)
  assert.deepEqual(keys(r2), ['ba-mpa:max-credits-as-undergrad=21', 'ba-mpa:graduate-degree-credits=45'])

  const r3 = extractFacts(null, 'EMPA-MSW students can "double count" 6 credits between degrees. Students earn 59 credits toward the MSW (vs. 65 for the single-degree MSW).', 'empa-msw', today)
  assert.deepEqual(keys(r3), ['empa-msw:double-counted-credits=6', 'msw:total-credits=65', 'empa-msw:msw-credits-earned=59'])
})

test('a grade requirement, but not salaries', () => {
  const r = extractFacts(null, 'Credit cannot be awarded for courses completed with a grade of less than B, or taken pass/fail. Graduates earn $72,881.', 'ba-mpa', today)
  assert.deepEqual(keys(r), ['ba-mpa:minimum-grade=B'])
})

test('deadlines: normalized date; past ones are flagged outdated', () => {
  const r = extractFacts('What are the MSW application deadlines?',
    'For the 16-Month Accelerated Degree pathway: October 19, 2026\nPriority Deadline: January 5, 2027', 'msw', today)
  assert.deepEqual(keys(r), ['msw:deadline:for-the-16-month-accelerated-degree-pathway=2026-10-19', 'msw:deadline:priority-deadline=2027-01-05'])
  assert.equal(r.outdated.length, 1)
  assert.match(r.outdated[0].reason, /October 19, 2026 has passed/)
})

test('no program, no credit facts (avoids false conflicts)', () => {
  assert.deepEqual(keys(extractFacts(null, 'You can complete up to 16 credits in other schools.', null, today)), [])
})

test('bulletin "Total Credits" row and single-degree programs', () => {
  assert.equal(programOf('https://bulletins.nyu.edu/graduate/public-service/programs/urban-planning-mup/'), 'mup')
  assert.equal(programOf('https://bulletins.nyu.edu/graduate/public-service/programs/executive-mpa/'), 'empa')
  assert.equal(programOf('https://bulletins.nyu.edu/graduate/law/programs/law-jd/'), 'jd')
  const r = extractFacts('Curriculum', 'CORE-GP 1011\nStatistical Methods\n3\nTotal Credits\n45', 'mpa', today)
  assert.deepEqual(keys(r), ['mpa:total-credits=45'])
})

test('rules-v3: pathway keys, course-line totals, credit ranges (cases from the reviewed flags)', () => {
  const tc = (heading: string, body: string, prog: string) => keys(extractFacts(heading, body, prog, today))
  assert.deepEqual(tc('Advanced Standing Program', 'Total Credits\n32', 'msw'), ['msw-advanced-standing:total-credits=32'])
  assert.deepEqual(tc('Dual Degree Program with NYU School of Law | MSW/JD', 'Total Credits\n123', 'msw'), ['msw-dual-msw-jd:total-credits=123'])
  assert.deepEqual(tc('Non-Matriculated Option', 'Total Credits\n15', 'msw'), ['msw-non-matriculated:total-credits=15'])
  assert.deepEqual(tc('Two Year Program', 'Total Credits\n65', 'msw'), ['msw:total-credits=65'])
  assert.deepEqual(tc('Program Requirements', 'Lawyering (Year) (taken twice, for a total of 5 credits)\n5', 'jd'), [])
  assert.deepEqual(tc('Program Requirements', 'Capstone\n3\nTotal Credits\n33-45', 'mup'), ['mup:total-credits=33-45'])
})

test('sample pages: the planted contradiction and outdated deadline are found', () => {
  const p = programOf('https://samples.content-checker.test/sample-ma/overview')
  assert.equal(p, 'sample-ma')
  assert.deepEqual(keys(extractFacts('Degree requirements', 'The Sample MA requires a total of 60 credits.', p, today)), ['sample-ma:total-credits=60'])
  assert.deepEqual(keys(extractFacts('Program requirements', 'Students in the Sample MA complete a total of 65 credits, including the capstone.', p, today)), ['sample-ma:total-credits=65'])
  const d = extractFacts('Application deadline', 'Apply by March 1, 2025 to start in the fall.', p, today)
  assert.deepEqual(keys(d), ['sample-ma:deadline:apply-by=2025-03-01'])
  assert.equal(d.outdated.length, 1)
  assert.equal(programOf('Students in the MPA program'), 'mpa') // real programs unaffected
})
