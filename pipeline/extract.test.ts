import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extract, robotsAllows } from './extract.ts'

test('splits main content by heading and drops navigation', () => {
  const html = `<html><body><nav><a>Menu</a></nav><main>
    <p>Intro text.</p>
    <h2>Deadlines</h2><p>Apply by <b>March 1</b>.</p><ul><li><p>Early: Jan 5</p></li></ul>
    <h2>Empty heading</h2>
    <h3>Contact</h3><p>wagner.admissions@nyu.edu</p>
  </main><footer>Footer</footer></body></html>`
  const { text, sections } = extract(html)
  assert.deepEqual(sections.map(s => [s.position, s.heading, s.body]), [
    [1, null, 'Intro text.'],
    [2, 'Deadlines', 'Apply by March 1.\nEarly: Jan 5'],
    [3, 'Contact', 'wagner.admissions@nyu.edu'],
  ])
  assert.ok(!text.includes('Menu') && !text.includes('Footer'))
  assert.match(sections[0].contentHash, /^[0-9a-f]{64}$/)
})

test('same content gives the same hash; changed content does not', () => {
  const a = extract('<main><h2>X</h2><p>one</p></main>').sections[0].contentHash
  const b = extract('<main><h2>X</h2>\n  <p>one</p></main>').sections[0].contentHash
  const c = extract('<main><h2>X</h2><p>two</p></main>').sections[0].contentHash
  assert.equal(a, b)
  assert.notEqual(a, c)
})

test('robots.txt disallow prefixes for * and our agent', () => {
  const robots = 'User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin/\nDisallow: /core/'
  assert.equal(robotsAllows(robots, 'NYU-Content-Checker/0.1', '/jdadmissions/dualdegreeprograms'), true)
  assert.equal(robotsAllows(robots, 'NYU-Content-Checker/0.1', '/admin/x'), false)
  assert.equal(robotsAllows('User-agent: nyu-content-checker\nDisallow: /', 'NYU-Content-Checker/0.1', '/a'), false)
})

test('keeps hidden tab panels (bulletin curriculum) but drops other hidden elements', () => {
  const { text } = extract('<main><div role="tabpanel"><p>Overview</p></div><div role="tabpanel" aria-hidden="true"><h2>Curriculum</h2><p>Total Credits 45</p></div><div aria-hidden="true"><p>Icon label</p></div></main>')
  assert.ok(text.includes('Total Credits 45') && !text.includes('Icon label'))
})
