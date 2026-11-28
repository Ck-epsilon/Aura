'use strict'
/**
 * Round-trip test for the shell bridge: write, read, stat, and two refusals.
 * Runs against a temp directory — no app start, no page, no restart needed.
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert')
const { drain } = require('../launcher/bridge.js')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-bridge-'))
const dossier = path.join(dir, '.aurafolio', 'dossier.md')
const text = '# 项目档案\n\n## 约定\n- 工具输出优先\n'

try {
  const writeResults = drain([{ id: 'w1', op: 'write', path: dossier, data: text }])
  assert.strictEqual(writeResults[0].ok, true, 'write should succeed')
  assert.strictEqual(fs.readFileSync(dossier, 'utf8'), text, 'file content must round-trip')

  const readResults = drain([{ id: 'r1', op: 'read', path: dossier }])
  assert.strictEqual(readResults[0].ok, true, 'read should succeed')
  assert.strictEqual(readResults[0].data, text, 'read must return what was written')

  const statResults = drain([{ id: 's1', op: 'stat', path: dossier }])
  assert.strictEqual(statResults[0].data.exists, true)
  assert.strictEqual(statResults[0].data.bytes, Buffer.byteLength(text, 'utf8'))

  const missing = drain([{ id: 'r2', op: 'read', path: path.join(dir, 'nope.md') }])
  assert.strictEqual(missing[0].ok, false, 'reading a missing file must fail, not fabricate')

  const refused = drain([{ id: 'x1', op: 'exec', path: dossier }])
  assert.strictEqual(refused[0].ok, false, 'unknown op must be refused')

  // Memory is workspace-scoped: only `<workspace>/.aurafolio/**` is writable.
  const outside = drain([{ id: 'w2', op: 'write', path: path.join(dir, 'evil.cmd'), data: 'x' }])
  assert.strictEqual(outside[0].ok, false, 'writing outside .aurafolio must be refused')

  const traversal = drain([{ id: 'w3', op: 'write', path: path.join(dir, '.aurafolio', '..', '..', 'evil.md'), data: 'x' }])
  assert.strictEqual(traversal[0].ok, false, 'a traversal that resolves outside the workspace must be refused')

  const asset = drain([{ id: 'w4', op: 'write', path: path.join(dir, '.aurafolio', 'assets', 'logo.png'), data: 'png' }])
  assert.strictEqual(asset[0].ok, true, 'assets under .aurafolio are allowed')

  console.log(
    JSON.stringify({
      pass: true,
      writes: writeResults[0].ok,
      readRoundTrip: readResults[0].data === text,
      statBytes: statResults[0].data.bytes,
      missingRefused: missing[0].ok === false,
      unknownOpRefused: refused[0].ok === false,
      outsideRefused: outside[0].ok === false,
      traversalRefused: traversal[0].ok === false,
      assetAllowed: asset[0].ok === true,
    }),
  )
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
