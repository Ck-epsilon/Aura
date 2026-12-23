'use strict'
// Registered roots still guard file open / legacy bridge reads. There is no
// memory write scope or write operation to test any more.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { loadRoots, normalizeRoots, withinRoot } = require('../launcher/workspace-scope.js')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-scope-'))
try {
  const nested = path.join(dir, 'nested')
  assert.deepEqual(normalizeRoots(['relative', '', dir, dir, 9]), [path.resolve(dir)])
  assert.equal(withinRoot([dir], path.join(dir, 'dossier.md')), true)
  assert.equal(withinRoot([dir], nested), true)
  assert.equal(withinRoot([dir], path.join(dir, '..', 'outside.md')), false)
  const otherDrive = process.platform === 'win32' ? 'Z:\\outside.md' : '/elsewhere'
  assert.equal(withinRoot([dir], otherDrive), false)
  const store = path.join(dir, 'workspace.json')
  const valid = { unit: { name: 'workspace', version: 2 }, tables: { workspaces: { w1: { path: dir }, w2: { path: nested }, bad: { path: 'relative' } } } }
  fs.writeFileSync(store, JSON.stringify(valid))
  assert.deepEqual(loadRoots(store), [path.resolve(dir), path.resolve(nested)])
  fs.writeFileSync(store, JSON.stringify({ ...valid, unit: { name: 'other', version: 2 } }))
  assert.throws(() => loadRoots(store), /foreign unit header/)
  fs.writeFileSync(store, JSON.stringify({ ...valid, unit: { name: 'workspace', version: 1 } }))
  assert.throws(() => loadRoots(store), /unsupported version/)
  console.log('scope: registered-root helpers passed; no write scope exists')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
