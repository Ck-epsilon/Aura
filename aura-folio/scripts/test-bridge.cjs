'use strict'
// Legacy Electron bridge: read/stat still work; every write is unsupported.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { drain, ALLOWED_OPS } = require('../launcher/bridge.js')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-bridge-'))
try {
  const sample = path.join(dir, 'sample.txt')
  fs.writeFileSync(sample, 'already here')
  const read = drain([{ id: 'r1', op: 'read', path: sample }])
  assert.deepEqual(read, [{ id: 'r1', ok: true, data: 'already here' }])
  const stat = drain([{ id: 's1', op: 'stat', path: sample }, { id: 's2', op: 'stat', path: path.join(dir, 'missing') }])
  assert.equal(stat[0].ok, true)
  assert.equal(stat[0].data.exists, true)
  assert.equal(stat[0].data.bytes, Buffer.byteLength('already here'))
  assert.ok(stat[0].data.mtimeMs > 0)
  assert.deepEqual(stat[1].data, { exists: false, bytes: 0, mtimeMs: 0 })
  for (const target of [path.join(dir, 'new.md'), path.join(dir, 'AGENTS.md'), path.join(dir, '.aurafolio', 'journal.md')]) {
    const result = drain([{ id: 'w1', op: 'write', path: target, data: 'must not land' }])
    assert.equal(result[0].ok, false)
    assert.match(result[0].error, /unsupported op: write/)
    assert.equal(fs.existsSync(target), false)
  }
  assert.equal(fs.existsSync(path.join(dir, '.aurafolio')), false)
  assert.deepEqual([...ALLOWED_OPS].sort(), ['read', 'stat'])
  assert.deepEqual(drain([{ id: 'x', op: 'read' }]), [{ id: 'x', ok: false, error: 'missing path' }])
  assert.deepEqual(drain([{ id: '', op: 'read', path: sample }]), [])
  console.log('bridge: 6 groups passed (read/stat only; no write protocol)')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
