'use strict'
/**
 * Phone-remote integration test against a mock dsh:
 *   helper QR entry -> official token exchange -> official cookie -> Caddy proxy.
 * The real Caddy binary is used; no tunnel, no network, no real dsh.
 */
const assert = require('node:assert')
const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { createRemote } = require('../launcher/remote.js')

const checks = []
function check(name, fn) {
  try {
    fn()
    checks.push({ name, ok: true })
  } catch (error) {
    checks.push({ name, ok: false, error: String((error && error.message) || error) })
  }
}
function request(port, method, pathname, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: { host: 'phone.example', origin: 'http://phone.example', ...headers } }, (res) => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => (data += chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }))
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}
function cookieOf(response) {
  return [].concat(response.headers['set-cookie'] || []).map((item) => String(item).split(';')[0]).join('; ')
}
async function main() {
  let mockPort = 0
  const mock = http.createServer((req, res) => {
    const loopback = '127.0.0.1:' + mockPort
    const url = new URL(req.url, 'http://local')
    const cookie = String(req.headers.cookie || '')
    if (String(req.headers.host || '') !== loopback) {
      res.writeHead(403, { 'content-type': 'text/plain' })
      res.end('host was not rewritten')
      return
    }
    if (req.headers.origin && req.headers.origin !== 'http://' + loopback) {
      res.writeHead(403, { 'content-type': 'text/plain' })
      res.end('origin was not rewritten')
      return
    }
    if (url.searchParams.get('token') === 'T' && !cookie.includes('sess=1')) {
      res.writeHead(303, { location: './', 'set-cookie': 'sess=1; Domain=127.0.0.1; Path=/; HttpOnly; SameSite=Strict' })
      res.end()
      return
    }
    if (url.pathname === '/redir' && cookie.includes('sess=1')) {
      res.writeHead(302, { location: 'http://' + loopback + '/foo' })
      res.end()
      return
    }
    if (cookie.includes('sess=1')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'probe=1; Domain=127.0.0.1; Path=/; SameSite=Strict' })
      res.end('<!doctype html><html><body>app ok</body></html>')
      return
    }
    res.writeHead(401, { 'content-type': 'text/plain' })
    res.end('auth required')
  })
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
  mockPort = mock.address().port
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-remote-test-'))
  const address = '2001:db8::5'
  const remote = createRemote({
    userData,
    log: () => {},
    addressWatchMs: 0,
    addressProvider: async () => ({
      addresses: [{ address, temporary: false }],
      chosen: { address, temporary: false, reason: 'test' },
      temporary: false,
      reason: 'test',
    }),
  })
  let unread = { unread: [], updatedAt: 0 }
  remote.useUnreadStore(() => ({
    read: () => unread,
    apply: ({ mark = [], ack = [] } = {}) => {
      const set = new Set(unread.unread)
      for (const id of mark) set.add(id)
      for (const id of ack) set.delete(id)
      unread = { unread: [...set], updatedAt: Date.now() }
      return unread
    },
  }))
  remote.useLoopStore(() => ({ tasks: [{ id: 'loop-1' }] }))
  let info = null
  try {
    info = await remote.start({ port: mockPort, token: 'T', mode: 'direct6', address })
    check('direct6 starts with Caddy and the helper', () => {
      assert.strictEqual(info.active, true)
      assert.strictEqual(info.phase, 'connected')
      assert.ok(info.localPort > 0)
    })
    check('start URL is the protected smart entry with its secret', () => {
      assert.match(info.url, new RegExp('^http://\\[2001:db8::5\\]:' + info.localPort + '/__aura/smart\\?p=[0-9a-f]{36}$'))
    })
    const ping = await request(info.localPort, 'GET', '/__aura/ping')
    check('ping is anonymous 204', () => assert.strictEqual(ping.status, 204))
    const smart = await request(info.localPort, 'GET', '/__aura/smart?p=' + info.pairing)
    check('smart entry serves the claim page', () => {
      assert.strictEqual(smart.status, 200)
      assert.ok(smart.body.includes('/__aura/claim?p='))
      assert.ok(smart.body.includes('/__aura/ping'))
    })
    const legacy = await request(info.localPort, 'GET', '/?p=' + info.pairing)
    check('legacy root pairing URL redirects to the new claim entry', () => {
      assert.strictEqual(legacy.status, 302)
      assert.strictEqual(legacy.headers.location, '/__aura/claim?p=' + info.pairing)
    })
    const wrongSmart = await request(info.localPort, 'GET', '/__aura/smart?p=wrong')
    check('smart entry rejects a wrong secret', () => assert.strictEqual(wrongSmart.status, 403))
    const claim = await request(info.localPort, 'GET', '/__aura/claim?p=' + info.pairing, {
      'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36',
    })
    check('claim exchanges the secret for the official session cookie', () => {
      assert.strictEqual(claim.status, 303)
      assert.strictEqual(claim.headers.location, '/')
      assert.ok(String(claim.headers['set-cookie']).includes('sess=1'))
      assert.ok(!String(claim.headers['set-cookie']).includes('Domain='))
      assert.ok(String(claim.headers['set-cookie']).includes('SameSite=Lax'))
      assert.ok(!String(claim.headers['set-cookie']).includes('SameSite=Strict'))
    })
    const cookie = cookieOf(claim)
    const root = await request(info.localPort, 'GET', '/', { cookie })
    check('authenticated app is proxied through Caddy', () => assert.strictEqual(root.status, 200))
    check('Caddy strips a loopback Domain from response cookies', () => {
      assert.ok(String(root.headers['set-cookie']).includes('probe=1'))
      assert.ok(!String(root.headers['set-cookie']).includes('Domain='))
      assert.ok(String(root.headers['set-cookie']).includes('SameSite=Lax'))
      assert.ok(!String(root.headers['set-cookie']).includes('SameSite=Strict'))
    })
    const redirected = await request(info.localPort, 'GET', '/redir', { cookie })
    check('Caddy rewrites an absolute loopback Location', () => {
      assert.strictEqual(redirected.status, 302)
      assert.strictEqual(redirected.headers.location, '/foo')
    })
    const noAuthCandidates = await request(info.localPort, 'GET', '/__aura/candidates')
    check('candidates require the official session', () => assert.strictEqual(noAuthCandidates.status, 401))
    const candidates = await request(info.localPort, 'GET', '/__aura/candidates', { cookie })
    check('candidates are available behind the session', () => {
      assert.strictEqual(candidates.status, 200)
      const body = JSON.parse(candidates.body)
      assert.ok(Array.isArray(body.candidates))
      assert.ok(body.candidates.some((item) => item.kind === 'ipv6'))
    })
    const noAuthUnread = await request(info.localPort, 'GET', '/__aura/unread')
    check('unread requires the official session', () => assert.strictEqual(noAuthUnread.status, 401))
    const unreadRead = await request(info.localPort, 'GET', '/__aura/unread', { cookie })
    check('unread read works', () => assert.deepStrictEqual(JSON.parse(unreadRead.body), unread))
    const body = JSON.stringify({ mark: ['session-a'] })
    const unreadWrite = await request(info.localPort, 'POST', '/__aura/unread', { cookie, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }, body)
    check('unread mark works', () => {
      assert.strictEqual(unreadWrite.status, 200)
      assert.deepStrictEqual(JSON.parse(unreadWrite.body).unread, ['session-a'])
    })
    const loop = await request(info.localPort, 'GET', '/__aura/loop', { cookie })
    check('loop state is served', () => assert.deepStrictEqual(JSON.parse(loop.body), { tasks: [{ id: 'loop-1' }] }))
    check('state exposes the pairing/request timestamps', () => {
      const state = remote.state()
      assert.ok(state.pairedAt > 0)
      assert.ok(state.lastRequestAt > 0)
    })
    remote.stop('test complete')
    await new Promise((resolve) => setTimeout(resolve, 250))
    check('stop tears the listener down', () => assert.strictEqual(remote.state().active, false))
    check('stop removes the generated Caddy config', () => assert.strictEqual(fs.existsSync(path.join(userData, 'remote-caddy.json')), false))
    const refused = await new Promise((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port: info.localPort })
      socket.once('connect', () => { socket.destroy(); resolve(false) })
      socket.once('error', () => resolve(true))
      setTimeout(() => { socket.destroy(); resolve(false) }, 1000).unref()
    })
    check('Caddy no longer listens after stop', () => assert.strictEqual(refused, true))
  } finally {
    try { remote.stop('cleanup') } catch (_cleanupFailed) {}
    mock.close()
    try { fs.rmSync(userData, { recursive: true, force: true }) } catch (_cleanupFailed) {}
  }
  const failed = checks.filter((item) => !item.ok)
  console.log(JSON.stringify({ pass: failed.length === 0, checks }, null, 2))
  process.exit(failed.length === 0 ? 0 : 1)
}
main().catch((error) => {
  console.log(JSON.stringify({ pass: false, error: String((error && error.message) || error) }))
  process.exit(1)
})
