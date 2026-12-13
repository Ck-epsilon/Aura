'use strict'

/**
 * LAN + one-QR smoke test, no Electron and no real cloudflared:
 * a fake tunnel prints a URL, the proxy listens on `::`, and the smart page must
 * be reachable through this machine's LAN address.
 *
 * Run: node scripts/test-lan-auto.cjs
 */
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { createRemote } = require('../launcher/remote')

const FAKE_TUNNEL = "console.log('https://fake-lan-test.trycloudflare.com');setTimeout(function(){},300000)"

function get(url, headers) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { headers: headers || {} }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => (body += chunk))
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }))
    })
    request.on('error', reject)
    request.setTimeout(5000, () => request.destroy(new Error('timeout')))
    request.end()
  })
}

async function main() {
  process.env.AURAFOLIO_TUNNEL_CMD = process.execPath
  process.env.AURAFOLIO_TUNNEL_ARGS = JSON.stringify(['-e', FAKE_TUNNEL])

  const remote = createRemote({
    userData: path.join(os.tmpdir(), 'auraf-lan-test'),
    log: (line) => console.log('[remote] ' + line),
    appDir: path.join(__dirname, '..', 'launcher'),
    resourcesPath: path.join(__dirname, '..', 'launcher'),
    platform: process.platform,
  })

  const state = await remote.start({ port: 1830, token: '', mode: 'auto' })
  console.log(JSON.stringify({ phase: state.phase, mode: state.mode, smart: state.smart, lan: state.lan, candidates: state.candidates }, null, 2))

  const lanUrl = state.lan && state.lan[0] ? state.lan[0].url : ''
  if (!lanUrl) throw new Error('no LAN candidate')
  if (!/\/__aura\/smart\?p=/.test(state.smart || '')) throw new Error('smart entry missing: ' + state.smart)

  const pair = new URL(state.smart).searchParams.get('p')
  const page = await get(lanUrl + '/__aura/smart?p=' + encodeURIComponent(pair))
  console.log('smart page:', page.status, 'bytes', page.body.length, 'has list:', page.body.includes('正在选择最快的线路'))

  const denied = await get(lanUrl + '/__aura/smart')
  console.log('smart without pair:', denied.status)

  const ping = await get(lanUrl + '/__aura/ping')
  console.log('ping:', ping.status)

  const watch = await get(lanUrl + '/__aura/watch.js')
  console.log('watch.js:', watch.status, 'has entry:', watch.body.includes('__AURAF_SMART__'))

  remote.stop('test done')
  console.log('OK')
}

main().catch((error) => {
  console.error('FAILED:', error)
  process.exitCode = 1
})
