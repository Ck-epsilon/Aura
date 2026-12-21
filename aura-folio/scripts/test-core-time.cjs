'use strict'

/** The shared Chinese relative-time formatter keeps calendar wording and
 * rejects invalid/unrepresentable Date values before arithmetic. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
let definition
const sandbox = {
  console,
  window: { __ModuleLoader__: { load(value) { definition = value } } },
}
vm.createContext(sandbox)
vm.runInContext(
  fs.readFileSync(path.join(root, 'packages', 'core', 'client.js'), 'utf8'),
  sandbox,
  { filename: 'packages/core/client.js' },
)
assert.equal(definition.id, '@aurafolio/core')
const plugin = definition.factory()
let service
plugin.apply({
  provide(name, value) {
    assert.equal(name, 'aurafolio')
    service = value
  },
  effect() {},
})
assert.equal(typeof service.formatRelative, 'function')
const formatRelative = service.formatRelative

// Fixed local calendar instants make the existing wording assertions portable.
const now = new Date(2026, 11, 20, 12, 0, 0).getTime()
const MINUTE = 60000
const HOUR = 60 * MINUTE
const ago = (ms) => new Date(2026, 11, 20, 12, 0, 0).getTime() - ms
assert.equal(formatRelative(now, now), '刚刚')
assert.equal(formatRelative(now - 30 * 1000, now), '刚刚')
assert.equal(formatRelative(now - 5 * MINUTE, now), '5 分钟前')
assert.equal(formatRelative(now - HOUR, now), '1 小时前')
assert.equal(formatRelative(now - 2 * HOUR, now), '2 小时前')
assert.equal(formatRelative(new Date(2026, 11, 19, 23, 50, 0).getTime(), now), '昨天')
assert.equal(formatRelative(new Date(2026, 11, 18, 12, 0, 0).getTime(), now), '2 天前')
assert.equal(formatRelative(new Date(2026, 11, 14, 12, 0, 0).getTime(), now), '6 天前')
assert.equal(formatRelative(new Date(2026, 11, 13, 12, 0, 0).getTime(), now), '12-13')
assert.equal(formatRelative(new Date(2026, 0, 5, 12, 0, 0).getTime(), now), '01-05')

const invalid = [
  undefined, null, NaN, Infinity, -Infinity, '', '0', '2026-12-20T00:00:00Z', {}, [],
  true, 8640000000000001, -8640000000000001, 1e300, -1e300,
]
for (const value of invalid) {
  assert.equal(formatRelative(value, now), '', 'invalid timestamp: ' + String(value))
}
for (const invalidNow of [NaN, Infinity, 8640000000000001, -8640000000000001, 1e300, 'not-a-time']) {
  assert.equal(formatRelative(now, invalidNow), '', 'invalid reference clock: ' + String(invalidNow))
}
for (const boundary of [8640000000000000, -8640000000000000]) {
  assert.equal(typeof formatRelative(boundary, now), 'string')
  assert.equal(formatRelative(boundary, now).includes('NaN'), false)
}
assert.doesNotThrow(() => formatRelative(now))

console.log('PASS core time: existing relative/calendar wording preserved; invalid and out-of-range timestamps cannot paint NaN')
