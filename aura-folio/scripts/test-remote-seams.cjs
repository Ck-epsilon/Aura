'use strict'

/**
 * Legacy Electron remote: ambient environment must not choose executables or
 * a surprise session lifetime. Local tests opt into fake tunnels explicitly.
 * Uses only an ephemeral mock-free loopback proxy and a fake URL reporter.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

// Deliberately hostile values installed before requiring the module, when the
// old implementation captured the TTL. None may affect the new implementation.
process.env.AURAFOLIO_REMOTE_TTL_MS = '75'
process.env.AURAFOLIO_CADDY = path.join(__dirname, 'must-not-select-this-caddy.exe')
process.env.AURAFOLIO_TUNNEL_CMD = process.execPath
process.env.AURAFOLIO_TUNNEL_ARGS = JSON.stringify(['-e', 'process.exit(91)'])

const remote = require('../launcher/remote.js')
const fakeTunnel = "process.stdout.write('https://remote-seam-test.trycloudflare.com\\n');setInterval(() => {}, 1000)"
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(read, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (read()) return true
    await pause(20)
  }
  return read()
}

function localRemote(userData, extra) {
  return remote.createRemote({
    userData,
    log: () => {},
    tunnelExecutable: process.execPath,
    tunnelArguments: ['-e', fakeTunnel],
    ...extra,
  })
}

test('legacy remote ignores ambient selectors and honors explicit TTL', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-seams-'))
  let ambient
  let expiring
  try {
    ambient = localRemote(path.join(root, 'ambient'))
    const state = await ambient.start({ port: 9, token: 'unused', mode: 'tunnel' })
    assert.equal(state.phase, 'connected')
    assert.equal(state.active, true)
    assert.match(state.url, /^https:\/\/remote-seam-test\.trycloudflare\.com\//)
    assert.equal(state.expiresAt, 0, 'ambient AURAFOLIO_REMOTE_TTL_MS must not arm a timer')
    await pause(220)
    assert.equal(ambient.state().phase, 'connected', 'session without explicit TTL must remain active')
    assert.equal(ambient.state().expiresAt, 0)
    ambient.stop('test lifecycle complete')

    expiring = localRemote(path.join(root, 'expiring'), { remoteTtlMs: 120 })
    const short = await expiring.start({ port: 9, token: 'unused', mode: 'tunnel' })
    assert.equal(short.phase, 'connected')
    assert.equal(short.expiresAt - short.startedAt, 120, 'explicit lifetime must control expiry')
    assert.equal(await waitFor(() => expiring.state().phase === 'idle', 1800), true)
    assert.equal(expiring.state().active, false)
    assert.equal(expiring.state().expiresAt, 0)
    expiring.stop('test cleanup')
  } finally {
    if (ambient) ambient.stop('test cleanup')
    if (expiring) expiring.stop('test cleanup')
    await pause(250)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
  }
})

test('legacy remote source has no ambient executable or lifetime selector', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'launcher', 'remote.js'), 'utf8')
  assert.doesNotMatch(source, /process\.env\.AURAFOLIO_(?:REMOTE_TTL_MS|CADDY|TUNNEL_CMD|TUNNEL_ARGS)\b/)
})
