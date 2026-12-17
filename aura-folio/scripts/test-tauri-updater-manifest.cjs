#!/usr/bin/env node
'use strict'

const assert = require('node:assert/strict')
const { buildManifest, parseArgs } = require('./tauri-updater-manifest.cjs')

const VERSION = '0.1.1'
const URL = 'https://github.com/Ck-epsilon/Aura/releases/download/aurafolio-tauri-feed/AuraFolio-Tauri-Setup-0.1.1.exe'
const SIGNATURE = 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkK\nRUSg==\n'

function throws (fn, pattern) {
  assert.throws(fn, pattern)
}

const manifest = buildManifest({
  version: VERSION,
  url: URL,
  signature: `  ${SIGNATURE}\n`,
  notes: 'Tauri updater smoke test',
  pubDate: new Date('2026-12-18T00:00:00.123Z'),
})

assert.equal(manifest.version, VERSION)
assert.equal(manifest.notes, 'Tauri updater smoke test')
assert.equal(manifest.pub_date, '2026-12-18T00:00:00Z')
assert.deepEqual(Object.keys(manifest.platforms).sort(), [
  'windows-x86_64',
  'windows-x86_64-nsis',
])
for (const entry of Object.values(manifest.platforms)) {
  assert.equal(entry.url, URL)
  assert.equal(entry.signature, SIGNATURE.trim())
}

throws(() => buildManifest({ version: 'v0.1.1', url: URL, signature: SIGNATURE }), /invalid version/)
throws(() => buildManifest({ version: VERSION, url: 'http://example.com/x.exe', signature: SIGNATURE }), /https/)
throws(() => buildManifest({ version: VERSION, url: 'https://example.com/has space.exe', signature: SIGNATURE }), /whitespace/)
throws(() => buildManifest({ version: VERSION, url: URL, signature: '   ' }), /signature/)
throws(() => buildManifest({ version: VERSION, url: URL, signature: SIGNATURE, pubDate: 'nope' }), /publication date/)

assert.deepEqual(
  parseArgs([
    '--version', VERSION,
    '--url', URL,
    '--signature-file', 'AuraFolio-Tauri-Setup-0.1.1.exe.sig',
    '--output', 'latest.json',
    '--notes', 'notes',
  ]),
  {
    version: VERSION,
    url: URL,
    signatureFile: 'AuraFolio-Tauri-Setup-0.1.1.exe.sig',
    output: 'latest.json',
    notes: 'notes',
  }
)
throws(() => parseArgs(['--version', VERSION]), /missing --url/)
throws(() => parseArgs(['--unknown', 'x']), /unknown argument/)
throws(() => parseArgs(['--version']), /needs a value/)
throws(
  () => parseArgs(['--version', VERSION, '--version', VERSION]),
  /more than once/
)

console.log('tauri updater manifest tests passed')
