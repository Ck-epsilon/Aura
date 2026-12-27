'use strict'

/**
 * Render the real project-stack search row with desktop React. A long project
 * label must stay in its column without losing its full tooltip/accessible text;
 * malformed or persisted ISO timestamps must not crash or paint "Invalid Date".
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')

const root = path.resolve(__dirname, '..')
const desktopRequire = createRequire(path.join(root, 'folio-desktop', 'package.json'))
const React = desktopRequire('react')
const { renderToStaticMarkup } = desktopRequire('react-dom/server')

let definition
const sandbox = {
  window: { __ModuleLoader__: { load(value) { definition = value } } },
  console,
}
vm.createContext(sandbox)
const source = fs.readFileSync(path.join(root, 'packages', 'rail', 'client.js'), 'utf8')
vm.runInContext(source, sandbox, { filename: 'packages/rail/client.js' })
assert.equal(definition.id, '@aurafolio/rail')
const plugin = definition.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
})
assert.equal(typeof plugin.apply, 'function', 'factory still returns the rail plugin')

// The actual row component, not a duplicate implementation from this test.
const Row = sandbox.window.__aurafGlobalSearchRow
assert.equal(typeof Row, 'function')
const longLabel = '跨项目超长标签-' + '甲'.repeat(96) + '-项目尾端标记'
const longTitle = '审查记录 ' + '乙'.repeat(110) + ' — final-title-tail'
const time = '3 分钟前'
let clickCount = 0
const onClick = () => { clickCount += 1 }
const element = Row({ label: longLabel, title: longTitle, time, onOpen: onClick })
assert.equal(element.type, 'button')
assert.equal(element.props.onClick, onClick, 'the row keeps the caller open action')
element.props.onClick()
assert.equal(clickCount, 1)

const html = renderToStaticMarkup(React.createElement(Row, {
  label: longLabel,
  title: longTitle,
  time,
  onOpen: onClick,
}))
assert.match(html, /^<button\b[^>]*\btype="button"/)
const spans = [...html.matchAll(/<span\b([^>]*)>([^<]*)<\/span>/g)]
assert.equal(spans.length, 3, 'project, title, and timestamp remain three columns')
const attr = (tag, name) => {
  const match = tag.match(new RegExp('\\b' + name + '="([^"]*)"'))
  return match ? match[1] : ''
}
const labelTag = spans[0][1]
assert.equal(spans[0][2], longLabel, 'project label is complete in the markup')
assert.equal(attr(labelTag, 'title'), longLabel, 'project hover text has the full value')
const labelStyle = attr(labelTag, 'style')
for (const rule of [
  'flex:0 0 150px',
  'width:150px',
  'min-width:0',
  'overflow:hidden',
  'text-overflow:ellipsis',
  'white-space:nowrap',
]) {
  assert.equal(labelStyle.includes(rule), true, 'project column must contain ' + rule)
}
assert.equal(spans[1][2], longTitle, 'title still has the complete title')
const titleWrapper = html.match(
  /<span class="auraf-marquee"([^>]*)><span class="auraf-marquee-travel">([^<]*)<\/span><\/span>/,
)
assert.ok(titleWrapper, 'the clipped title is wrapped by the hover marquee')
assert.equal(titleWrapper[2], longTitle)
assert.equal(attr('<span' + titleWrapper[1] + '>', 'title'), longTitle, 'a visually clipped title stays available on hover')
assert.equal(attr('<span' + titleWrapper[1] + '>', 'style').includes('flex:1 1 auto'), true)
assert.equal(attr('<span' + titleWrapper[1] + '>', 'style').includes('min-width:0'), true)
assert.equal(spans[2][2], time)

// Normal React escaping still applies to hostile-looking persisted values.
const escaped = renderToStaticMarkup(React.createElement(Row, {
  label: '<img src=x onerror=alert(1)> & 项目',
  title: '<script>not markup</script>',
  time: '<b>never</b>',
  onOpen: onClick,
}))
assert.equal((escaped.match(/<img\b/g) || []).length, 0)
assert.equal((escaped.match(/<script\b/g) || []).length, 0)
assert.equal((escaped.match(/<b\b/g) || []).length, 0)
assert.match(escaped, /&lt;img src=x onerror=alert\(1\)&gt; &amp; 项目/)

// The stack actually renders this row for every global title match and keeps
// the complete title search predicate. No title-length surgery was reintroduced.
assert.match(source, /h\(GlobalSearchResultRow,\s*\{[\s\S]{0,400}?label:\s*projectLabel\(group\.workspace\)[\s\S]{0,200}?title:\s*titleOf\(session\)[\s\S]{0,200}?onOpen:\s*\(event\)\s*=>\s*open\(event,\s*session\)/)
assert.equal(source.includes('shortTitle'), false)
const matches = sandbox.window.__aurafTitleMatches
assert.equal(typeof matches, 'function')
assert.equal(matches({ title: longTitle }, 'final-title-tail'), true)
assert.equal(matches({ title: longTitle }, '不存在的尾词'), false)

const fmtTime = sandbox.window.__aurafFmtTime
const updatedAtMs = sandbox.window.__aurafUpdatedAtMs
assert.equal(typeof fmtTime, 'function')
assert.equal(typeof updatedAtMs, 'function')
const seen = []
const relative = (value) => {
  seen.push(value)
  return '宿主时间'
}
assert.equal(fmtTime(1700000000000, relative), '宿主时间')
assert.deepEqual(seen, [1700000000000])

const iso = '2026-12-20T12:34:56.000Z'
const isoMs = Date.parse(iso)
assert.equal(Number.isFinite(isoMs), true)
assert.equal(fmtTime(iso, relative), '宿主时间')
assert.equal(seen[seen.length - 1], isoMs, 'ISO timestamps are normalized before formatting')
assert.equal(fmtTime(' 1700000000000.5 ', relative), '宿主时间')
assert.equal(seen[seen.length - 1], 1700000000000.5, 'persisted decimal timestamp strings also normalize')
assert.equal(updatedAtMs({ updatedAt: iso }), isoMs)
assert.equal(updatedAtMs({ updatedAt: 1700000000000 }), 1700000000000)

const invalidValues = [
  undefined, null, NaN, Infinity, -Infinity, '', '   ', 'not-a-timestamp', {}, [], true,
  8640000000000001, -8640000000000001, '8640000000000001', '1e300',
]
for (const invalid of invalidValues) {
  const before = seen.length
  assert.equal(fmtTime(invalid, relative), '', 'invalid timestamp must render no text: ' + String(invalid))
  assert.equal(seen.length, before, 'invalid timestamp must not reach the Host formatter')
  assert.equal(updatedAtMs({ updatedAt: invalid }), 0, 'invalid timestamp sorts as unknown: ' + String(invalid))
}
for (const boundary of [8640000000000000, -8640000000000000]) {
  assert.equal(fmtTime(boundary, relative), '宿主时间', 'Date inclusive boundary remains valid')
  assert.equal(seen[seen.length - 1], boundary)
}

assert.equal(fmtTime(1700000000000, undefined), '')
assert.equal(fmtTime(1700000000000, 'not a function'), '')
assert.equal(fmtTime(1700000000000, () => { throw new Error('formatter exploded') }), '')
for (const unsafeOutput of ['Invalid Date', ' invalid date ', '', 42, null, { text: 'x' }]) {
  assert.equal(fmtTime(1700000000000, () => unsafeOutput), '')
}

// Search rows supply an explicit unknown placeholder when there is no valid
// timestamp; ordinary cards keep their own existing fallbacks.
assert.match(source, /time:\s*fmtTime\(session\.updatedAt,\s*formatRelative\)\s*\|\|\s*'—'/)

console.log('PASS rail search: bounded project column, full tooltip/title text, normalized and fail-safe timestamps')
