'use strict'
/**
 * Remote-access plumbing test: proxy pairing, dsh reachability, and the public
 * tunnel in front of it. Runs against a live host on this machine.
 *
 * Usage: node scripts/test-remote.cjs <port> [token]
 * Without a token the proxy still reaches dsh (which answers 401); that is enough
 * to prove the wiring, and it keeps the real token out of test output.
 */
const http = require('node:http')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')
const { createRemote } = require('../launcher/remote.js')

const port = Number(process.argv[2] || 0)
const token = process.argv[3] || ''

function get(url, headers) {
  return new Promise((resolve, reject) => {
    const request = url.startsWith('https:') ? https : http
    const req = request.get(url, { headers: headers || {} }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
    })
    req.on('error', reject)
    req.setTimeout(20000, () => req.destroy(new Error('timeout')))
  })
}

async function main() {
  if (!port) throw new Error('usage: node scripts/test-remote.cjs <port> [token]')
  const remote = createRemote({ userData: path.join(os.tmpdir(), 'auraf-remote-test'), log: (line) => console.log('[remote]', line) })
  const info = await remote.start({ port, token })
  const checks = []
  try {
    checks.push({ name: 'pairing url carries a secret', ok: /\?p=[0-9a-f]{16,}/.test(info.url) })
    checks.push({ name: 'qr data url', ok: typeof info.qr === 'string' && info.qr.startsWith('data:image/png;base64,') })

    const localBase = 'http://127.0.0.1:' + info.localPort
    const first = await get(localBase + '/?p=' + /\?p=([0-9a-f]+)/.exec(info.url)[1])
    const cookie = String(first.headers['set-cookie'] || '')
    checks.push({ name: 'pairing redirects and sets a cookie', ok: first.status === 302 && cookie.includes('auraf_pair=') })

    const paired = await get(localBase + '/', { cookie: cookie.split(';')[0] })
    checks.push({
      name: 'proxy reaches dsh (200 with token, 401 without)',
      ok: paired.status === 200 || paired.status === 401,
      detail: String(paired.status),
    })

    const unpaired = await get(localBase + '/')
    checks.push({ name: 'unpaired request refused', ok: unpaired.status === 403, detail: String(unpaired.status) })

    // The tunnel side is environment-dependent: a quick-tunnel hostname needs public
    // DNS to answer, and this machine's resolver may not see it yet. Retry, then
    // report honestly instead of failing the wiring checks for a DNS gap.
    let tunnelStatus = 'unresolved'
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const viaTunnel = await get(info.url.replace(/\?p=.*$/, '/') + '?x=1')
        tunnelStatus = String(viaTunnel.status)
        break
      } catch (_notYet) {
        await new Promise((resolve) => setTimeout(resolve, 4000))
      }
    }
    checks.push({
      name: 'tunnel reaches the proxy (403 expected)',
      ok: tunnelStatus === '403',
      detail: tunnelStatus,
    })
  } finally {
    remote.stop('test done')
  }
  const failed = checks.filter((item) => !item.ok)
  console.log(JSON.stringify({ pass: failed.length === 0, url: info.url, checks }, null, 2))
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.log(JSON.stringify({ pass: false, error: String((error && error.message) || error) }))
  process.exit(1)
})
