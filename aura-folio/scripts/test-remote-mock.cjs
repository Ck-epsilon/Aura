'use strict'
/**
 * Regression test for the pairing handshake.
 *
 * A mock dsh reproduces the exact loop observed on a phone: `GET /?token=...`
 * answers `303 ./` and sets a cookie; the same URL without that cookie keeps
 * redirecting. The proxy must follow that once, carry the cookie, and hand the
 * phone a 200 page — otherwise the browser reports ERR_TOO_MANY_REDIRECTS.
 *
 * Usage: node scripts/test-remote-mock.cjs
 */
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { createRemote } = require('../launcher/remote.js')

// Mirrors the contract the real dsh exposes (verified against 0.2.2-rc.5 and
// asserted by the proxy before every start): a foreign Host is fenced with 403,
// an unauthenticated `/` answers 401, and `/?token=T` answers 303 + cookie.
// Without the 401 the proxy's contract check fails and the test cannot start.
const mock = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://local')
  const cookie = String(req.headers.cookie || '')
  // The original bug was the proxy re-appending the token on every request; the
  // mock must make that shape fail, or the regression test is self-consistent but
  // blind. A paired request carrying `?token=` is exactly that bug.
  if (url.searchParams.get('token') && cookie.includes('sess=1')) {
    res.writeHead(400, { 'content-type': 'text/plain' })
    res.end('token must not be re-appended after the handshake')
    return
  }
  if (!String(req.headers.host || '').startsWith('127.0.0.1')) {
    res.writeHead(403, { 'content-type': 'text/plain' })
    res.end('foreign host')
    return
  }
  if (url.searchParams.get('token') === 'T' && !cookie.includes('sess=1')) {
    res.writeHead(303, { location: './', 'set-cookie': 'sess=1; Domain=127.0.0.1; Path=/' })
    res.end()
    return
  }
  if (cookie.includes('sess=1')) {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<html>app ok</html>')
    return
  }
  res.writeHead(401, { 'content-type': 'text/plain' })
  res.end('auth required')
})

function get(url, headers) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: headers || {} }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
    })
    req.on('error', reject)
    req.setTimeout(10000, () => req.destroy(new Error('timeout')))
  })
}

function cookieHeader(all) {
  const list = Array.isArray(all) ? all : [all]
  return list.filter(Boolean).map((item) => String(item).split(';')[0]).join('; ')
}

async function main() {
  // A fake tunnel keeps this test hermetic; the real quick tunnel is rate-limited
  // often enough that a red run told us nothing about the code.
  const fakeTunnel = path.join(os.tmpdir(), 'auraf-fake-tunnel-' + process.pid + '.cjs')
  fs.writeFileSync(
    fakeTunnel,
    "process.stdout.write('https://mock.trycloudflare.com\\n'); setInterval(() => {}, 1000)\n",
    'utf8',
  )
  process.env.AURAFOLIO_TUNNEL_CMD = process.execPath
  process.env.AURAFOLIO_TUNNEL_ARGS = JSON.stringify([fakeTunnel])
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
  const port = mock.address().port
  const remote = createRemote({ userData: path.join(os.tmpdir(), 'auraf-mock-test'), log: () => {} })
  const info = await remote.start({ port, token: 'T' })
  const secret = /\?p=([0-9a-f]+)/.exec(info.url)[1]
  const base = 'http://127.0.0.1:' + info.localPort
  const checks = []
  try {
    const first = await get(base + '/?p=' + secret)
    const cookies = cookieHeader(first.headers['set-cookie'])
    checks.push({ name: 'handshake ends on 200', ok: first.status === 200 && first.body.includes('app ok'), detail: String(first.status) })
    checks.push({ name: 'pair + session cookies', ok: cookies.includes('auraf_pair=') && cookies.includes('sess=1') })
    checks.push({ name: 'loopback cookie domain stripped', ok: !String(first.headers['set-cookie']).includes('Domain=') })
    const paired = await get(base + '/', { cookie: cookies })
    checks.push({ name: 'paired request is 200', ok: paired.status === 200, detail: String(paired.status) })
    // The 401 path: pairing cookie intact, dsh session cookie gone. The proxy must
    // re-handshake and retry in place; before the fix this threw a TDZ and 502'd.
    const withoutSess = cookies
      .split('; ')
      .filter((item) => !item.startsWith('sess='))
      .join('; ')
    const reauth = await get(base + '/', { cookie: withoutSess })
    checks.push({ name: 'paired request re-auths when the dsh cookie is gone', ok: reauth.status === 200, detail: String(reauth.status) })
    const unpaired = await get(base + '/')
    checks.push({ name: 'unpaired request is refused', ok: unpaired.status === 403, detail: String(unpaired.status) })
  } finally {
    remote.stop('test done')
    mock.close()
    try {
      fs.unlinkSync(fakeTunnel)
    } catch (_cleanupFailed) {}
  }
  const failed = checks.filter((item) => !item.ok)
  console.log(JSON.stringify({ pass: failed.length === 0, checks }, null, 2))
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.log(JSON.stringify({ pass: false, error: String((error && error.message) || error) }))
  process.exit(1)
})
