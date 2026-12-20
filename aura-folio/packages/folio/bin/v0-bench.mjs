#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  FolioKernel,
  FolioLedger,
  V0_SCENARIOS,
  V0_SESSION_CATALOG,
  runV0Scenario,
} from '../src/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const uiRoot = path.resolve(here, '../ui')
const STATIC = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
])

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  response.end(body)
}

async function readSmallJson(request) {
  const type = String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') return { error: 'Expected application/json' }
  if (request.headers['x-folio-bench'] !== '1') return { error: 'Missing X-Folio-Bench header' }
  const origin = request.headers.origin
  if (origin) {
    let originUrl
    try {
      originUrl = new URL(origin)
    } catch {
      return { error: 'Bad Origin' }
    }
    if (originUrl.protocol !== 'http:' || originUrl.host !== request.headers.host) {
      return { error: 'Cross-origin bench actions are not accepted' }
    }
  }
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 4096) return { error: 'Request body is too large' }
    chunks.push(chunk)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { error: 'Expected a JSON object' }
    }
    return { value }
  } catch {
    return { error: 'Malformed JSON' }
  }
}

/**
 * A loopback-only, in-memory development bench. Each scenario starts a fresh
 * SQLite database. The server is deliberately not the product authority and
 * has no connection to DSH, the live profile, or any existing Folio process.
 */
export async function startV0Bench({ port = 0, host = '127.0.0.1' } = {}) {
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
    throw new TypeError('The V0 bench only binds a loopback host')
  }
  let ledger = new FolioLedger(':memory:')
  let kernel = new FolioKernel(ledger)
  let current = runV0Scenario(kernel, 'happy')
  let closed = false

  const server = http.createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    try {
      if (request.method === 'GET' && STATIC.has(request.url)) {
        const [file, type] = STATIC.get(request.url)
        const bytes = await readFile(path.join(uiRoot, file))
        const headers = {
          'Content-Type': type,
          'Content-Length': bytes.length,
          'Cache-Control': 'no-store',
        }
        if (type.startsWith('text/html')) {
          headers['Content-Security-Policy'] = [
            "default-src 'none'",
            "script-src 'self'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data:",
            "connect-src 'self'",
            "base-uri 'none'",
            "form-action 'none'",
            "frame-ancestors 'none'",
          ].join('; ')
        }
        response.writeHead(200, headers)
        response.end(bytes)
        return
      }
      if (request.method === 'GET' && request.url === '/api/state') {
        sendJson(response, 200, { ok: true, ...current, catalog: V0_SESSION_CATALOG })
        return
      }
      if (request.method === 'POST' && request.url === '/api/run') {
        const parsed = await readSmallJson(request)
        if (parsed.error) {
          sendJson(response, 400, { ok: false, error: parsed.error })
          return
        }
        const scenario = parsed.value.scenario
        if (!V0_SCENARIOS.includes(scenario)) {
          sendJson(response, 400, { ok: false, error: 'Unknown V0 scenario' })
          return
        }
        // A new in-memory ledger per story. Never deleting rows from the
        // previous ledger means the bench cannot accidentally normalise a
        // mutable "ledger" into something that is not append-only.
        const nextLedger = new FolioLedger(':memory:')
        const nextKernel = new FolioKernel(nextLedger)
        let next
        try {
          next = runV0Scenario(nextKernel, scenario)
        } catch (error) {
          nextLedger.close()
          throw error
        }
        ledger.close()
        ledger = nextLedger
        kernel = nextKernel
        current = next
        sendJson(response, 200, { ok: true, ...current, catalog: V0_SESSION_CATALOG })
        return
      }
      if (request.method === 'GET' || request.method === 'HEAD') {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end(request.method === 'HEAD' ? undefined : 'Not found')
        return
      }
      response.writeHead(405, { Allow: 'GET, HEAD, POST' })
      response.end()
    } catch (error) {
      sendJson(response, 500, {
        ok: false,
        error: 'The V0 bench could not complete that action',
        detail: typeof error?.code === 'string' ? error.code : undefined,
      })
    }
  })

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error)
    server.once('error', onError)
    server.listen(port, host, () => {
      server.off('error', onError)
      resolve()
    })
  })
  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port

  return {
    server,
    get port() {
      return actualPort
    },
    get url() {
      return `http://${host}:${actualPort}`
    },
    get state() {
      return current
    },
    async close() {
      if (closed) return
      closed = true
      await new Promise((resolve) => server.close(() => resolve()))
      ledger.close()
    },
  }
}

async function main() {
  const index = process.argv.indexOf('--port')
  const requested = index >= 0 ? Number(process.argv[index + 1]) : Number(process.env.FOLIO_V0_PORT || 4317)
  if (!Number.isInteger(requested) || requested < 0 || requested > 65535) {
    console.error('Usage: node bin/v0-bench.mjs [--port 4317]')
    process.exitCode = 2
    return
  }
  const bench = await startV0Bench({ port: requested })
  console.log('')
  console.log('Folio V0 试验台 · 仅 mock')
  console.log(bench.url)
  console.log('只绑定本机回环；不连接、不启动、不修改正在运行的 DSH Host 或旧 Folio。')
  console.log('按 Ctrl+C 结束。所有场景都在内存 SQLite 中，每次切换重置。')
  console.log('')
  const stop = async () => {
    try {
      await bench.close()
    } finally {
      process.exit(0)
    }
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  await main()
}
