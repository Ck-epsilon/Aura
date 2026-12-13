'use strict'

/**
 * Cloudflare China link gate: measures what a phone would feel through a quick
 * tunnel (DNS -> TCP -> TLS -> TTFB -> throughput), from this machine's network.
 *
 * Run: node scripts/cf-link-test.cjs
 */
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const tls = require('node:tls')
const dns = require('node:dns')
const { spawn } = require('node:child_process')
const path = require('node:path')

const CLOUDFLARED = path.join(__dirname, '..', 'dist', 'AuraFolio', 'resources', 'cloudflared', 'win32-x64', 'cloudflared.exe')
const PAYLOAD = Buffer.alloc(1024 * 1024, 0x61)
const SMALL = Buffer.from('<!doctype html><title>cf-link-test</title><h1>ok</h1>'.padEnd(2048, ' '))

function startLocal() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url === '/payload') {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': PAYLOAD.length, 'cache-control': 'no-store' })
        res.end(PAYLOAD)
        return
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(SMALL)
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

function startTunnel(port) {
  return new Promise((resolve, reject) => {
    const proc = spawn(CLOUDFLARED, ['tunnel', '--url', 'http://127.0.0.1:' + port, '--no-autoupdate'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let buffer = ''
    const timer = setTimeout(() => {
      proc.kill()
      reject(new Error('tunnel url timeout; output: ' + buffer.slice(-600)))
    }, 60000)
    const onData = (chunk) => {
      buffer += String(chunk)
      const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(buffer)
      if (match) {
        clearTimeout(timer)
        resolve({ proc, url: match[0] })
      }
    }
    proc.stdout.on('data', onData)
    proc.stderr.on('data', onData)
    proc.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error('cloudflared exited ' + code + ': ' + buffer.slice(-400)))
    })
  })
}

function timeConnect(host, port, family) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint()
    const socket = net.connect({ host, port, family })
    const done = (error) => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6
      socket.destroy()
      resolve({ ok: !error, ms: Math.round(ms * 100) / 100 })
    }
    socket.once('connect', () => done(null))
    socket.once('error', (error) => done(error))
    socket.setTimeout(8000, () => done(new Error('timeout')))
  })
}

function timeTls(host, family, session) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint()
    const socket = tls.connect({ host, port: 443, servername: host, family, session }, () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6
      socket.destroy()
      resolve({ ok: true, ms: Math.round(ms * 100) / 100 })
    })
    socket.once('error', (error) => resolve({ ok: false, error: String(error.message) }))
    socket.setTimeout(8000, () => resolve({ ok: false, error: 'timeout' }))
  })
}

function get(url, family) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint()
    const request = https.get(url, { family, headers: { 'user-agent': 'cf-link-test' } }, (response) => {
      let bytes = 0
      let ttfb = null
      response.on('data', (chunk) => {
        if (ttfb === null) ttfb = Number(process.hrtime.bigint() - started) / 1e6
        bytes += chunk.length
      })
      response.on('end', () => {
        const total = Number(process.hrtime.bigint() - started) / 1e6
        resolve({ status: response.statusCode, ttfb: Math.round(ttfb), total: Math.round(total), bytes })
      })
    })
    request.on('error', (error) => resolve({ error: String(error.message) }))
    request.setTimeout(15000, () => request.destroy(new Error('timeout')))
  })
}

function median(values) {
  const list = values.filter((value) => typeof value === 'number' && value >= 0).sort((a, b) => a - b)
  if (list.length === 0) return null
  return list[Math.floor(list.length / 2)]
}

async function main() {
  const { server, port } = await startLocal()
  console.log('local server on', port)
  const { proc, url } = await startTunnel(port)
  console.log('tunnel:', url)
  const host = new URL(url).hostname

  // The quick-tunnel hostname is not routable the instant cloudflared prints it;
  // poll until DNS + TCP answer so the numbers measure the link, not the warm-up.
  const readyStart = Date.now()
  let ready = false
  for (let i = 0; i < 40 && !ready; i += 1) {
    const lookup = await new Promise((resolve) => dns.lookup(host, (error) => resolve(!error)))
    if (lookup) {
      const probe = await timeConnect(host, 443)
      ready = probe.ok
    }
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  console.log('ready:', ready, 'after', Math.round((Date.now() - readyStart) / 100) / 10 + 's')
  if (!ready) {
    proc.kill()
    server.close()
    throw new Error('tunnel never became routable')
  }

  const dnsTimes = []
  for (let i = 0; i < 5; i += 1) {
    const started = process.hrtime.bigint()
    await new Promise((resolve) => dns.lookup(host, resolve))
    dnsTimes.push(Number(process.hrtime.bigint() - started) / 1e6)
  }
  const v6 = await new Promise((resolve) => dns.resolve6(host, (error, list) => resolve(error ? [] : list)))
  const v4 = await new Promise((resolve) => dns.resolve4(host, (error, list) => resolve(error ? [] : list)))

  const connects = []
  const tlss = []
  const ttfb = []
  const small = []
  for (let i = 0; i < 5; i += 1) {
    connects.push((await timeConnect(host, 443)).ms)
    tlss.push((await timeTls(host)).ms)
    const page = await get(url + '/?t=' + i)
    if (page.status === 200) {
      ttfb.push(page.ttfb)
      small.push(page.total)
    }
  }
  const big = await get(url + '/payload')
  const throughputMbps = big.bytes > 0 ? (big.bytes * 8) / (big.total * 1000) : null

  console.log(JSON.stringify({
    host,
    a: v4.length,
    aaaa: v6.length,
    dnsMs: Math.round(median(dnsTimes)),
    tcpMs: Math.round(median(connects)),
    tlsMs: Math.round(median(tlss)),
    ttfbMs: Math.round(median(ttfb)),
    smallTotalMs: Math.round(median(small)),
    payload: { bytes: big.bytes, totalMs: big.total, mbps: throughputMbps ? Math.round(throughputMbps * 10) / 10 : null },
  }, null, 2))

  proc.kill()
  server.close()
}

main().catch((error) => {
  console.error('FAILED:', error.message)
  process.exitCode = 1
})
