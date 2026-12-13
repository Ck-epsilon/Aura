// Contract for the shared unread set (launcher/unread-store.js).
//
// The two clients of one machine must agree on one set: mark and ack are one
// atomic step, ids are normalised, a corrupt file reads as empty instead of
// throwing, and a fresh process sees what the last one wrote.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createUnreadStore, MAX_IDS } = require('../launcher/unread-store')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-unread-'))
const file = path.join(dir, 'unread.json')
const cases = []
const push = (name, actual, expected) =>
  cases.push({ name, actual, expected, pass: JSON.stringify(actual) === JSON.stringify(expected) })

const store = createUnreadStore(file)
push('missing file reads empty', store.read().unread, [])
push('mark adds, dedups and keeps order', store.apply({ mark: ['b', 'a', 'b'] }).unread, ['b', 'a'])
push('ack removes only what is there', store.apply({ ack: ['a', 'zzz'] }).unread, ['b'])
push('mark and ack in one step are atomic', store.apply({ mark: ['c'], ack: ['b'] }).unread, ['c'])
push('a fresh reader sees the same set (restart)', createUnreadStore(file).read().unread, ['c'])
push('blank and non-string ids are ignored', store.apply({ mark: ['', null, 42] }).unread.length, 1)
fs.writeFileSync(file, '{not json', 'utf8')
push('a corrupt file reads as empty, never throws', createUnreadStore(file).read().unread, [])
const many = Array.from({ length: 600 }, (_, index) => 's' + index)
push('the set is capped', createUnreadStore(file).apply({ mark: many }).unread.length, MAX_IDS)

for (const c of cases) {
  console.log((c.pass ? 'PASS' : 'FAIL') + '  ' + c.name + '  actual=' + JSON.stringify(c.actual))
}
const failed = cases.filter((c) => !c.pass)
console.log(failed.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failed.length)
fs.rmSync(dir, { recursive: true, force: true })
process.exit(failed.length === 0 ? 0 : 1)
