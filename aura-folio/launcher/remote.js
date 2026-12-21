'use strict'
/**
 * Phone access: Caddy in front of dsh.
 *
 * Authentication belongs to dsh's official token provider. Caddy only rewrites
 * Host/Origin to the loopback upstream; a small helper serves the QR entry and
 * performs the official token exchange once for the phone, so the startup token
 * never enters the QR. Official cookies, device hub, and logout do the rest.
 */
const { spawn } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { ipv6Origin, rotationDecision } = require('./ipv6')
const lan = require('./lan')

const TUNNEL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i
const TUNNEL_TIMEOUT_MS = 45000
const RETRY_DELAYS_MS = [5000, 15000, 45000]
const MAX_RETRIES = RETRY_DELAYS_MS.length
const STABLE_RESET_MS = 30000
const ADDRESS_WATCH_MS = 10000
const MIN_CLOUDFLARED_BYTES = 20 * 1024 * 1024
const MIN_CADDY_BYTES = 10 * 1024 * 1024
const CADDY_VERSION = '2.11.9'
const CLOUDFLARED_VERSION = '2026.11.2'
const CLOUDFLARED_WINDOWS_X64_SHA256 = '555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113'
// Only download artifacts whose bytes are pinned here. Other legacy targets
// still accept a packaged binary but fail closed rather than fetch `latest`.
const DOWNLOAD_URLS = {
  'win32-x64': `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/cloudflared-windows-amd64.exe`,
}
const CLOUDFLARED_CHECKSUMS = { 'win32-x64': CLOUDFLARED_WINDOWS_X64_SHA256 }
const CADDY_URLS = {
  'win32-x64': `https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}/caddy_${CADDY_VERSION}_windows_amd64.zip`,
  'win32-arm64': `https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}/caddy_${CADDY_VERSION}_windows_arm64.zip`,
  'darwin-arm64': `https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}/caddy_${CADDY_VERSION}_mac_arm64.tar.gz`,
  'darwin-x64': `https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}/caddy_${CADDY_VERSION}_mac_amd64.tar.gz`,
}
const CADDY_CHECKSUMS_URL = `https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}/caddy_${CADDY_VERSION}_checksums.txt`
const DEVICE_HEADERS = [
  'user-agent', 'accept-language', 'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform',
  'sec-ch-ua-platform-version', 'sec-ch-ua-model', 'sec-ch-ua-arch', 'sec-ch-ua-full-version-list',
  'dpr', 'device-memory', 'viewport-width',
]

function cloudflaredKey(platform, arch) {
  return platform + '-' + (arch === 'arm64' ? 'arm64' : 'x64')
}
function binaryName(name, platform) {
  return platform === 'win32' ? name + '.exe' : name
}
function cloudflaredFileName(platform) {
  return binaryName('cloudflared', platform)
}
function caddyFileName(platform) {
  return binaryName('caddy', platform)
}

function qrSvg(url) {
  try {
    const QRCode = require('qrcode-svg')
    return new QRCode({ content: url, width: 300, height: 300, padding: 2, color: '#141416', background: '#ffffff' }).svg()
  } catch (_noQr) {
    return ''
  }
}
function sameSecret(a, b) {
  if (!a || !b) return false
  const left = Buffer.from(String(a))
  const right = Buffer.from(String(b))
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}
function reconnectPlan({ failures = 0, delays = RETRY_DELAYS_MS, maxRetries = delays.length } = {}) {
  const list = Array.isArray(delays) && delays.length > 0 ? delays : RETRY_DELAYS_MS
  const limit = Math.max(0, Math.floor(Number(maxRetries) || list.length))
  const count = Math.max(0, Math.floor(Number(failures) || 0))
  if (count <= 0) return { action: 'none', delayMs: 0, attempt: 0, failures: count }
  if (count > limit) return { action: 'exhausted', delayMs: 0, attempt: limit, failures: count }
  return { action: 'retry', delayMs: Math.max(0, Number(list[Math.min(count, list.length) - 1]) || 0), attempt: count, failures: count }
}
const RESUMABLE_MODES = new Set(['tunnel', 'direct6', 'lan', 'auto'])
function shouldAutoResume(state) {
  if (!state || state.remotePref !== true) return false
  return RESUMABLE_MODES.has(state.remoteMode) || (state.remoteMode === undefined && state.direct6 === true)
}
function download(url, dest) {
  return new Promise((resolve, reject) => {
    const request = url.startsWith('https:') ? https : http
    request.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        download(res.headers.location, dest).then(resolve, reject)
        return
      }
      if (res.statusCode !== 200) {
        res.resume()
        reject(new Error('download failed: HTTP ' + res.statusCode))
        return
      }
      const file = fs.createWriteStream(dest)
      res.on('error', (error) => { file.destroy(); reject(error) })
      res.pipe(file)
      file.on('close', () => resolve(dest))
      file.on('error', reject)
    }).on('error', reject)
  })
}
function cloudflaredPath(userData, platform = process.platform) {
  const dir = path.join(userData, 'tools')
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, cloudflaredFileName(platform))
}
function bundledCloudflaredCandidates({ resourcesPath, appDir, platform, arch }) {
  const key = cloudflaredKey(platform, arch)
  const name = cloudflaredFileName(platform)
  const candidates = []
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'cloudflared', key, name))
  candidates.push(path.join(appDir, '..', 'resources', 'cloudflared', key, name))
  candidates.push(path.join(appDir, 'assets', 'cloudflared', key, name))
  return [...new Set(candidates)]
}
function fileProblem(file, minBytes) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) return 'not a file'
    if (stat.size < minBytes) return 'too small (' + stat.size + ' bytes)'
    fs.accessSync(file, fs.constants.X_OK)
    return ''
  } catch (error) {
    return error && error.code === 'ENOENT' ? 'missing' : 'not executable'
  }
}
function usable(file, minBytes) { return fileProblem(file, minBytes) === '' }
function resolveBundledCloudflared(options) {
  const config = { resourcesPath: process.resourcesPath, appDir: __dirname, platform: process.platform, arch: process.arch, minBytes: MIN_CLOUDFLARED_BYTES, log: null, ...options }
  for (const file of bundledCloudflaredCandidates(config)) {
    const problem = fileProblem(file, config.minBytes)
    if (problem === '') return file
    if (problem !== 'missing' && typeof config.log === 'function') config.log('remote: bundled cloudflared rejected (' + file + ': ' + problem + ')')
  }
  return ''
}
async function ensureCloudflared({ userData, log, resourcesPath = process.resourcesPath, appDir = __dirname, platform = process.platform, arch = process.arch, minBytes = MIN_CLOUDFLARED_BYTES }) {
  const say = typeof log === 'function' ? log : () => {}
  const bundled = resolveBundledCloudflared({ resourcesPath, appDir, platform, arch, minBytes, log: say })
  if (bundled) { say('remote: using bundled cloudflared (' + bundled + ')'); return bundled }
  const bin = cloudflaredPath(userData, platform)
  if (usable(bin, minBytes)) { say('remote: using cached cloudflared (' + bin + ')'); return bin }
  const url = DOWNLOAD_URLS[cloudflaredKey(platform, arch)]
  const expected = CLOUDFLARED_CHECKSUMS[cloudflaredKey(platform, arch)]
  if (!url || !expected) throw new Error('no pinned cloudflared build for ' + cloudflaredKey(platform, arch))
  const tmp = bin + '.' + Date.now() + '.download'
  say('remote: downloading cloudflared')
  await download(url, tmp)
  const digest = crypto.createHash('sha256').update(fs.readFileSync(tmp)).digest('hex')
  if (digest !== expected) {
    try { fs.unlinkSync(tmp) } catch (_cleanupFailed) {}
    throw new Error('cloudflared download failed SHA-256 verification')
  }
  const archive = url.endsWith('.tgz')
  try {
    if (archive) {
      await new Promise((resolve, reject) => {
        const tar = spawn('tar', ['-xzf', tmp, '-C', path.dirname(bin)], { stdio: 'ignore' })
        tar.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('tar failed'))))
        tar.on('error', reject)
      })
    } else {
      fs.renameSync(tmp, bin)
    }
  } finally {
    try { fs.unlinkSync(tmp) } catch (_cleanupFailed) {}
  }
  if (!usable(bin, minBytes)) throw new Error('cloudflared is incomplete (' + (fs.existsSync(bin) ? fs.statSync(bin).size : 0) + ' bytes)')
  if (platform !== 'win32') fs.chmodSync(bin, 0o755)
  say('remote: cloudflared ready')
  return bin
}
function bundledCaddyCandidates({ resourcesPath, appDir, platform, arch }) {
  const key = cloudflaredKey(platform, arch)
  const name = caddyFileName(platform)
  const candidates = []
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'caddy', key, name))
  candidates.push(path.join(appDir, '..', 'resources', 'caddy', key, name))
  candidates.push(path.join(appDir, 'assets', 'caddy', key, name))
  return [...new Set(candidates)]
}
function resolveCaddy({ resourcesPath = process.resourcesPath, appDir = __dirname, platform = process.platform, arch = process.arch } = {}) {
  for (const file of bundledCaddyCandidates({ resourcesPath, appDir, platform, arch })) {
    if (usable(file, MIN_CADDY_BYTES)) return file
  }
  throw new Error('未找到 Caddy（resources/caddy/' + cloudflaredKey(platform, arch) + '）；先运行 node scripts/prepare-caddy.cjs')
}
function freePort(host, preferred = 0) {
  const attempt = (port) =>
    new Promise((resolve, reject) => {
      const server = net.createServer()
      const onError = (error) => { server.removeListener('listening', onListening); reject(error) }
      const onListening = () => {
        server.removeListener('error', onError)
        const actual = server.address().port
        server.close(() => resolve(actual))
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, host)
    })
  return attempt(preferred).catch((error) => {
    if (preferred > 0 && error && error.code === 'EADDRINUSE') return attempt(0)
    throw error
  })
}
function waitPort(port, timeoutMs = 6000, host = '127.0.0.1') {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const check = () => {
      const socket = net.connect({ host, port })
      socket.once('connect', () => { socket.destroy(); resolve() })
      socket.once('error', () => {
        socket.destroy()
        if (Date.now() > deadline) reject(new Error('本机代理启动超时'))
        else setTimeout(check, 50)
      })
    }
    check()
  })
}
function listenAddress(host, port) {
  if (!host) return ':' + port
  return (host.includes(':') ? '[' + host + ']' : host) + ':' + port
}
function caddyConfig({ listen, helperPort, upstreamPort }) {
  const upstream = '127.0.0.1:' + upstreamPort
  const rewrite = {
    handler: 'headers',
    response: {
      deferred: true,
      replace: {
        'Set-Cookie': [
          { search_regexp: '(?i)(.*);\\s*Domain=[^;]+(.*)$', replace: '${1}${2}' },
          // The official session cookie is SameSite=Strict. A phone that fails
          // over between LAN/IPv6/tunnel origins must be able to carry it across
          // the top-level navigation; Lax keeps it off cross-site API requests.
          { search_regexp: '(?i)SameSite=Strict', replace: 'SameSite=Lax' },
        ],
        Location: [
          { search_regexp: '^https?://127\\.0\\.0\\.1:' + upstreamPort + '/?$', replace: '/' },
          { search_regexp: '^https?://127\\.0\\.0\\.1:' + upstreamPort + '(/.*)$', replace: '${1}' },
        ],
      },
    },
  }
  const proxy = (headers) => ({
    handler: 'reverse_proxy',
    upstreams: [{ dial: upstream }],
    ...(headers ? { headers: { request: { set: { Host: [upstream], Origin: ['http://' + upstream] } } } } : {}),
  })
  return {
    admin: { disabled: true },
    logging: { logs: { default: { level: 'ERROR' } } },
    apps: {
      http: {
        servers: {
          aurafolio: {
            listen: [listen],
            routes: [
              {
                match: [{ path: ['/__aura/*'] }],
                handle: [{ handler: 'reverse_proxy', upstreams: [{ dial: '127.0.0.1:' + helperPort }] }],
              },
              {
                // Old QR links were /?p=<pairing>; keep them working across
                // the switch to official token sessions.
                match: [{ path: ['/'], query: { p: ['*'] } }],
                handle: [{ handler: 'reverse_proxy', upstreams: [{ dial: '127.0.0.1:' + helperPort }] }],
              },
              { handle: [rewrite, proxy(true)] },
            ],
          },
        },
      },
    },
  }
}

let unreadStoreProvider = null
function useUnreadStore(provider) { unreadStoreProvider = typeof provider === 'function' ? provider : null }
let loopStoreProvider = null
function useLoopStore(provider) { loopStoreProvider = typeof provider === 'function' ? provider : null }

function createRemote({
  userData, log, resourcesPath = process.resourcesPath, appDir = __dirname,
  platform = process.platform, arch = process.arch,
  retryDelaysMs = RETRY_DELAYS_MS, addressWatchMs = ADDRESS_WATCH_MS,
  networkInterfaces = os.networkInterfaces,
  direct6Hostname = '', addressProvider = null, persistPairing = null,
  // Explicit dependencies for local tests. Production main.js passes none of
  // these, and ambient environment variables must not be able to select them.
  remoteTtlMs = 0, caddyExecutable = '', tunnelExecutable = '', tunnelArguments = [],
}) {
  const autoStopMs = Number.isFinite(remoteTtlMs) && remoteTtlMs > 0 ? remoteTtlMs : 0
  const customCaddy = String(caddyExecutable || '')
  const customTunnel = String(tunnelExecutable || '')
  const customTunnelArgs = Array.isArray(tunnelArguments) ? [...tunnelArguments] : []
  let helper = null
  let caddy = null
  let caddyBinary = ''
  let caddyConfigFile = ''
  let listenerPort = 0
  let upstreamPort = 0
  let upstreamToken = ''
  let tunnel = null
  let pairing = null
  let publicUrl = ''
  let qrData = ''
  let startedAt = 0
  let expiresAt = 0
  let timer = null
  let activeMode = ''
  let directAddress = ''
  let lanList = []
  let smartEntry = ''
  let lastRequestAt = 0
  let pairedAt = 0
  let lastError = ''
  let phase = 'idle'
  let lastSession = null
  let tunnelArgs = []
  let tunnelBin = ''
  let failureCount = 0
  let reconnectAttempt = 0
  let retryExhausted = false
  let retryTimer = null
  let retryAt = 0
  let stableTimer = null
  let addressTimer = null
  let stopping = false
  let urlChanged = false
  let addressChanged = false
  let addressChangedFrom = ''
  let addressChangedTo = ''
  let addressTemporary = false
  let addressReason = ''
  let addressWarning = ''
  let addressChecking = false
  let previousUrl = ''

  const probeAddresses = typeof addressProvider === 'function'
    ? addressProvider
    : async () => {
        const { probeAddresses } = require('./ipv6')
        const result = await probeAddresses({ platform, interfaces: networkInterfaces() })
        return { addresses: result.addresses, chosen: result.chosen, temporary: result.temporary, reason: result.reason }
      }
  const directOrigin = (address, port) => {
    const host = String(direct6Hostname || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '')
    return host ? 'http://' + host + ':' + port : ipv6Origin(address, port)
  }
  const refreshEntry = () => {
    if (!pairing) return ''
    const suffix = (activeMode === 'auto' || activeMode === 'direct6' ? '/__aura/smart?p=' : '/__aura/claim?p=') + pairing
    if (activeMode === 'auto') {
      const home = lanList.length > 0 ? lanList[0].url : ''
      smartEntry = publicUrl || home ? (publicUrl || home) + suffix : ''
    } else if (activeMode === 'direct6' && directAddress && listenerPort) {
      smartEntry = directOrigin(directAddress, listenerPort) + suffix
    } else {
      smartEntry = publicUrl ? publicUrl + suffix : ''
    }
    return smartEntry
  }
  const smartCandidates = () => {
    const list = lanList.map((item) => ({ kind: 'lan', label: item.label, url: item.url, priority: item.priority }))
    if (activeMode === 'direct6' && directAddress && listenerPort) list.push({ kind: 'ipv6', label: 'IPv6 直连', url: directOrigin(directAddress, listenerPort), priority: 2 })
    if (publicUrl && (activeMode === 'auto' || activeMode === 'tunnel')) list.push({ kind: 'tunnel', label: '公网隧道', url: publicUrl, priority: 1 })
    return list
  }
  function browserCookieHeaders(cookies) {
    const byName = new Map()
    for (const item of Array.isArray(cookies) ? cookies : []) {
      const value = String(item || '')
      if (value === '') continue
      const name = value.split('=')[0].trim()
      if (name !== '') {
        byName.set(
          name,
          value
            .replace(/;\s*Domain=[^;]+/gi, '')
            .replace(/;\s*SameSite=Strict/gi, '; SameSite=Lax'),
        )
      }
    }
    return [...byName.values()]
  }
  function tokenLogin(port, token, sourceHeaders) {
    return new Promise((resolve, reject) => {
      const headers = { host: '127.0.0.1:' + port, 'accept-encoding': 'identity' }
      for (const name of DEVICE_HEADERS) {
        if (sourceHeaders && sourceHeaders[name]) headers[name] = sourceHeaders[name]
      }
      const request = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/?token=' + encodeURIComponent(token), headers }, (answer) => {
        answer.resume()
        const cookies = browserCookieHeaders(answer.headers['set-cookie'] || [])
        if (answer.statusCode >= 300 && answer.statusCode < 400 && cookies.length > 0) resolve(cookies)
        else reject(new Error('official login failed: HTTP ' + answer.statusCode))
      })
      request.setTimeout(8000, () => request.destroy(new Error('official login timeout')))
      request.on('error', reject)
      request.end()
    })
  }
  function apiCall(port, cookie, method, args) {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method, payload: { args } })
      const request = http.request({
        host: '127.0.0.1', port, method: 'POST', path: '/api/' + method,
        headers: {
          host: '127.0.0.1:' + port, origin: 'http://127.0.0.1:' + port, cookie,
          'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
        },
      }, (answer) => {
        let raw = ''
        answer.setEncoding('utf8')
        answer.on('data', (chunk) => { raw += chunk })
        answer.on('end', () => {
          try { resolve(JSON.parse(raw).result) } catch (error) { reject(error) }
        })
      })
      request.setTimeout(8000, () => request.destroy(new Error('device API timeout')))
      request.on('error', reject)
      request.end(body)
    })
  }
  async function revokeDevices() {
    if (!upstreamPort || !upstreamToken) return { ok: false, removed: [], failed: [], error: 'not running' }
    try {
      const cookies = await tokenLogin(upstreamPort, upstreamToken, {})
      const cookie = cookies.map((item) => String(item).split(';')[0]).join('; ')
      const listed = await apiCall(upstreamPort, cookie, 'deviceHub/list', {})
      if (!listed || listed.ok !== true) return { ok: false, removed: [], failed: [], error: (listed && listed.error && listed.error.code) || 'list failed' }
      const current = listed.value && listed.value.currentDeviceId
      const removed = []
      const failed = []
      for (const device of (listed.value && listed.value.devices) || []) {
        if (!device || device.kind !== 'phone' || device.id === current) continue
        const outcome = await apiCall(upstreamPort, cookie, 'deviceHub/requestLogout', { deviceId: device.id })
        if (outcome && outcome.ok === true) removed.push(device.id)
        else failed.push(device.id)
      }
      return { ok: failed.length === 0, removed, failed }
    } catch (error) {
      return { ok: false, removed: [], failed: [], error: String((error && error.message) || error) }
    }
  }
  function cookieValid(port, headers) {
    if (!headers || !headers.cookie) return Promise.resolve(false)
    return new Promise((resolve) => {
      const request = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/', headers: { host: '127.0.0.1:' + port, cookie: headers.cookie, 'accept-encoding': 'identity' } }, (answer) => {
        answer.resume()
        resolve(answer.statusCode === 200)
      })
      request.setTimeout(8000, () => request.destroy())
      request.on('error', () => resolve(false))
      request.end()
    })
  }
  function serveLoop(req, res) {
    if (!loopStoreProvider) return false
    let payload = null
    try { payload = loopStoreProvider() } catch (_unreadable) { payload = { enabled: true, tasks: [] } }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
    res.end(JSON.stringify(payload))
    return true
  }
  function serveUnread(req, res, requestUrl) {
    const store = unreadStoreProvider ? unreadStoreProvider() : null
    if (!store) return false
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'GET') { reply(200, store.read()); return true }
    if (req.method !== 'POST') { reply(405, { error: 'method' }); return true }
    let raw = ''
    req.on('data', (chunk) => { raw += chunk; if (raw.length > 64 * 1024) req.destroy() })
    req.on('end', () => {
      try {
        const body = raw === '' ? {} : JSON.parse(raw)
        reply(200, store.apply({ mark: body.mark, ack: body.ack }))
      } catch (error) {
        reply(400, { error: String((error && error.message) || error).slice(0, 100) })
      }
    })
    return true
  }
  async function handleHelper(req, res) {
    const requestUrl = new URL(req.url, 'http://local')
    const reply = (status, headers, body) => { res.writeHead(status, headers); res.end(body) }
    if (requestUrl.pathname === '/' && requestUrl.searchParams.has('p')) {
      if (!pairing || requestUrl.searchParams.get('p') !== pairing) {
        reply(403, { 'content-type': 'text/plain; charset=utf-8' }, '需要 AuraFolio 生成的二维码。')
        return
      }
      reply(302, { location: '/__aura/claim?p=' + encodeURIComponent(pairing), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }, '')
      return
    }
    if (requestUrl.pathname === '/__aura/ping') {
      reply(204, { 'cache-control': 'no-store', 'access-control-allow-origin': '*' }, '')
      return
    }
    if (requestUrl.pathname === '/__aura/smart') {
      if (!pairing || requestUrl.searchParams.get('p') !== pairing) {
        reply(403, { 'content-type': 'text/plain; charset=utf-8' }, '需要 AuraFolio 生成的二维码。')
        return
      }
      reply(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }, lan.smartPage({ candidates: smartCandidates(), pair: pairing }))
      return
    }
    if (requestUrl.pathname === '/__aura/claim') {
      if (req.method !== 'GET' && req.method !== 'HEAD') { reply(405, { 'content-type': 'text/plain; charset=utf-8' }, 'method'); return }
      if (!pairing || requestUrl.searchParams.get('p') !== pairing) {
        reply(403, { 'content-type': 'text/plain; charset=utf-8' }, '需要 AuraFolio 生成的二维码。')
        return
      }
      pairedAt = Date.now()
      if (await cookieValid(upstreamPort, req.headers)) {
        lastRequestAt = Date.now()
        reply(303, { location: '/', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }, '')
        return
      }
      if (!upstreamToken) { reply(503, { 'content-type': 'text/plain; charset=utf-8' }, 'dsh token 不可用'); return }
      try {
        const cookies = await tokenLogin(upstreamPort, upstreamToken, req.headers)
        lastRequestAt = Date.now()
        reply(303, { location: '/', 'set-cookie': cookies, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }, '')
      } catch (error) {
        log('remote: official login failed: ' + String((error && error.message) || error))
        reply(502, { 'content-type': 'text/plain; charset=utf-8' }, '官方登录失败')
      }
      return
    }
    if (requestUrl.pathname === '/__aura/unread' || requestUrl.pathname === '/__aura/loop' || requestUrl.pathname === '/__aura/candidates') {
      if (!(await cookieValid(upstreamPort, req.headers))) {
        reply(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, JSON.stringify({ error: 'unauthenticated' }))
        return
      }
      lastRequestAt = Date.now()
      if (requestUrl.pathname === '/__aura/unread') {
        if (!serveUnread(req, res, requestUrl)) reply(404, { 'content-type': 'text/plain; charset=utf-8' }, '')
        return
      }
      if (requestUrl.pathname === '/__aura/loop') {
        if (!serveLoop(req, res)) reply(404, { 'content-type': 'text/plain; charset=utf-8' }, '')
        return
      }
      reply(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }, JSON.stringify({
        candidates: smartCandidates().map(({ kind, label, url, priority }) => ({ kind, label, url, priority })),
        mode: activeMode,
      }))
      return
    }
    reply(404, { 'content-type': 'text/plain; charset=utf-8' }, '')
  }
  async function startHelper() {
    const server = http.createServer((req, res) => { handleHelper(req, res).catch((error) => {
      log('remote: helper error: ' + String((error && error.message) || error))
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      res.end()
    }) })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    helper = server
    return server.address().port
  }
  function closeHelper() {
    const server = helper
    helper = null
    if (server) { try { server.close() } catch (_closed) {} }
  }
  function launchCaddy(bin, configFile, port, host) {
    return new Promise((resolve, reject) => {
      let proc
      try { proc = spawn(bin, ['run', '--config', configFile], { stdio: 'ignore', windowsHide: true }) } catch (error) { reject(error); return }
      let settled = false
      const fail = (error) => { if (settled) return; settled = true; try { proc.kill() } catch (_gone) {}; reject(error) }
      proc.once('error', fail)
      proc.once('exit', (code, signal) => fail(new Error('Caddy 退出（' + (code === null ? signal : code) + '）')))
      waitPort(port, 6000, host).then(() => { if (settled) return; settled = true; resolve(proc) }).catch(fail)
    })
  }
  function attachCaddyGuard(proc, port) {
    proc.once('exit', (code, signal) => {
      if (caddy !== proc) return
      caddy = null
      if (stopping) return
      const reason = 'Caddy 已退出（' + (code === null ? signal : code) + '）'
      log('remote: ' + reason)
      scheduleReconnect(reason)
    })
    if (proc.exitCode !== null) {
      queueMicrotask(() => {
        if (caddy !== proc) return
        caddy = null
        if (stopping) return
        scheduleReconnect('Caddy 已退出（' + proc.exitCode + '）')
      })
    }
  }
  function tunnelArgsFor(proxyPort) {
    if (customTunnel) return [...customTunnelArgs]
    return ['tunnel', '--url', 'http://127.0.0.1:' + proxyPort, '--no-autoupdate']
  }
  function spawnTunnelProcess(bin, args) {
    return new Promise((resolve, reject) => {
      let attempt = 0
      const launch = () => {
        let proc = null
        try { proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }) } catch (error) { reject(error); return }
        proc.once('spawn', () => resolve(proc))
        proc.once('error', (error) => {
          if ((error.code === 'EBUSY' || error.code === 'EPERM') && attempt < 5) { attempt += 1; setTimeout(launch, 900); return }
          reject(error)
        })
      }
      launch()
    })
  }
  function readTunnelUrl(proc) {
    return new Promise((resolve, reject) => {
      let buffer = ''
      let settled = false
      let timerId = null
      const finish = (error, url) => {
        if (settled) return
        settled = true
        if (timerId) clearTimeout(timerId)
        proc.stdout.removeListener('data', onData)
        proc.stderr.removeListener('data', onData)
        proc.removeListener('exit', onExit)
        if (error) reject(error)
        else resolve(url)
      }
      const onData = (chunk) => {
        buffer += String(chunk)
        const match = TUNNEL_PATTERN.exec(buffer)
        if (match) finish(null, match[0])
      }
      const onExit = (code, signal) => finish(new Error('cloudflared exited with ' + code + (signal ? ' (' + signal + ')' : '')))
      timerId = setTimeout(() => finish(new Error('tunnel did not report a URL')), TUNNEL_TIMEOUT_MS)
      proc.stdout.on('data', onData)
      proc.stderr.on('data', onData)
      proc.once('exit', onExit)
      if (proc.exitCode !== null) onExit(proc.exitCode, null)
    })
  }
  async function launchTunnel(bin, args) {
    const proc = await spawnTunnelProcess(bin, args)
    try {
      const url = await readTunnelUrl(proc)
      return { proc, url }
    } catch (error) {
      try { proc.kill() } catch (_gone) {}
      throw error
    }
  }
  function attachTunnelGuard(proc) {
    proc.once('exit', (code, signal) => {
      if (tunnel !== proc) return
      tunnel = null
      if (stopping) return
      const reason = 'cloudflared 已退出（code ' + code + (signal ? '，' + signal : '') + '）'
      log('remote: ' + reason)
      scheduleReconnect(reason)
    })
    if (proc.exitCode !== null) {
      queueMicrotask(() => {
        if (tunnel !== proc || stopping) return
        tunnel = null
        scheduleReconnect('cloudflared 已退出（code ' + proc.exitCode + '）')
      })
    }
  }
  function closeListener() {
    if (tunnel) {
      const proc = tunnel
      tunnel = null
      try { proc.kill() } catch (_gone) {}
    }
    if (addressTimer) { clearInterval(addressTimer); addressTimer = null }
    closeHelper()
    const proc = caddy
    caddy = null
    if (proc) { try { proc.kill() } catch (_gone) {} }
    if (caddyConfigFile) {
      try { fs.rmSync(caddyConfigFile, { force: true }) } catch (_gone) {}
      caddyConfigFile = ''
    }
    listenerPort = 0
    publicUrl = ''
    qrData = ''
    pairing = null
    lanList = []
    smartEntry = ''
  }
  function closeProxyOnly() {
    closeListener()
    phase = 'disconnected'
    lastError = lastError || '连接已断开'
  }
  function clearStableTimer() {
    if (stableTimer) { clearTimeout(stableTimer); stableTimer = null }
  }
  function markStableSoon() {
    clearStableTimer()
    stableTimer = setTimeout(() => {
      stableTimer = null
      failureCount = 0
      reconnectAttempt = 0
      log('remote: connection stable; retry budget reset')
    }, STABLE_RESET_MS)
    if (stableTimer.unref) stableTimer.unref()
  }
  function scheduleReconnect(reason) {
    if (stopping || !lastSession) return
    clearStableTimer()
    lastError = String(reason || '连接已断开')
    phase = 'reconnecting'
    if (publicUrl) previousUrl = publicUrl
    publicUrl = ''
    qrData = ''
    failureCount += 1
    const plan = reconnectPlan({ failures: failureCount, delays: retryDelaysMs })
    if (plan.action !== 'retry') {
      phase = 'disconnected'
      retryExhausted = true
      reconnectAttempt = plan.attempt
      retryAt = 0
      log('remote: ' + lastError + '; retry budget exhausted')
      closeProxyOnly()
      return
    }
    reconnectAttempt = plan.attempt
    retryAt = Date.now() + plan.delayMs
    log('remote: ' + lastError + '; retry ' + plan.attempt + '/' + Math.max(1, retryDelaysMs.length) + ' in ' + plan.delayMs + 'ms')
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = setTimeout(() => {
      retryTimer = null
      retryAt = 0
      reconnectNow().catch((error) => scheduleReconnect(String((error && error.message) || error)))
    }, plan.delayMs)
    if (retryTimer.unref) retryTimer.unref()
  }
  async function reconnectNow() {
    if (stopping || !lastSession) return
    phase = 'reconnecting'
    if (activeMode === 'direct6') {
      const probed = await probeAddresses()
      const choice = probed.chosen
      if (!choice || !choice.address) throw new Error(probed.reason || '没有稳定的 IPv6 地址（no-stable-address）')
      const old = lastSession.address || directAddress
      if (!caddy || !helper) {
        const next = await start({ ...lastSession, address: choice.address, temporary: false, addressReason: choice.reason || probed.reason || '' })
        addressChanged = Boolean(old && old !== choice.address)
        addressChangedFrom = addressChanged ? old : ''
        addressChangedTo = addressChanged ? choice.address : ''
        return snapshot()
      }
      if (old && old !== choice.address) {
        directAddress = choice.address
        lastSession.address = choice.address
        lastSession.addressReason = choice.reason || probed.reason || ''
        publicUrl = directOrigin(directAddress, listenerPort)
        refreshEntry()
        qrData = qrSvg(smartEntry)
        addressChanged = true
        addressChangedFrom = old
        addressChangedTo = choice.address
      }
      phase = 'connected'
      markStableSoon()
      reconnectAttempt = 0
      retryExhausted = false
      lastError = ''
      return
    }
    if (!caddy || !helper) {
      await start(lastSession)
      return
    }
    const bin = tunnelBin || (await ensureCloudflared({ userData, log, resourcesPath, appDir, platform, arch }))
    const args = tunnelArgs.length > 0 ? tunnelArgs : tunnelArgsFor(listenerPort)
    const launched = await launchTunnel(bin, args)
    if (stopping) {
      try { launched.proc.kill() } catch (_gone) {}
      return
    }
    tunnel = launched.proc
    attachTunnelGuard(launched.proc)
    publicUrl = launched.url
    refreshEntry()
    qrData = qrSvg(smartEntry)
    urlChanged = Boolean(previousUrl && previousUrl !== publicUrl)
    phase = 'connected'
    markStableSoon()
    reconnectAttempt = 0
    retryExhausted = false
    lastError = ''
    log('remote: tunnel reconnected ' + publicUrl + (urlChanged ? ' (new URL; rescan required)' : ''))
  }
  function startAddressWatch() {
    if (addressTimer || !(addressWatchMs > 0)) return
    addressTimer = setInterval(async () => {
      if (addressChecking || stopping || activeMode !== 'direct6' || phase !== 'connected' || !caddy) return
      addressChecking = true
      try {
        const probed = await probeAddresses()
        const decision = rotationDecision({ current: directAddress, addresses: probed.addresses || [], currentTemporary: addressTemporary })
        if (decision.action === 'keep') {
          addressTemporary = false
          if (decision.reason) addressReason = decision.reason
          addressWarning = /元数据不可用/.test(decision.reason || '') ? '地址元数据不可用，无法验证稳定地址' : ''
          return
        }
        if (decision.action === 'vanished') { scheduleReconnect('本机 IPv6 地址已消失'); return }
        if (decision.action === 'unavailable') {
          addressWarning = '没有稳定的 IPv6 地址（no-stable-address）'
          scheduleReconnect(addressWarning)
          return
        }
        const old = directAddress
        directAddress = decision.address
        if (lastSession) lastSession.address = directAddress
        addressTemporary = false
        addressReason = decision.reason || ''
        addressWarning = ''
        publicUrl = directOrigin(directAddress, listenerPort)
        refreshEntry()
        qrData = qrSvg(smartEntry)
        addressChanged = true
        addressChangedFrom = old
        addressChangedTo = directAddress
        lastError = ''
        log('remote: IPv6 address changed ' + old + ' -> ' + directAddress + '; QR regenerated')
      } catch (error) {
        log('remote: IPv6 address probe failed: ' + String((error && error.message) || error))
      } finally {
        addressChecking = false
      }
    }, addressWatchMs)
    if (addressTimer.unref) addressTimer.unref()
  }
  function retry() {
    if (!lastSession) throw new Error('没有可恢复的连接')
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
    retryAt = 0
    failureCount = 0
    reconnectAttempt = 0
    retryExhausted = false
    lastError = ''
    phase = 'reconnecting'
    return reconnectNow().then(() => snapshot()).catch((error) => {
      scheduleReconnect(String((error && error.message) || error))
      return snapshot()
    })
  }
  function snapshot() {
    return {
      active: Boolean(caddy && helper && (publicUrl || smartEntry)),
      phase,
      mode: activeMode,
      address: activeMode === 'direct6' ? directAddress : '',
      url: smartEntry,
      pairing: pairing || '',
      smart: smartEntry,
      capabilities: { auto: true, lan: true, smart: true },
      lan: lanList.map((item) => ({ address: item.address, url: item.url, label: item.label })),
      candidates: smartCandidates().map((item) => ({ kind: item.kind, url: item.url, label: item.label })),
      qr: smartEntry ? qrData : '',
      expiresAt,
      startedAt,
      lastRequestAt,
      pairedAt,
      lastError,
      reconnectAttempt,
      retryExhausted,
      retryAt,
      addressChanged,
      addressChangedFrom,
      addressChangedTo,
      addressTemporary,
      addressReason,
      addressWarning,
      hostname: String(direct6Hostname || ''),
      urlChanged,
      localPort: listenerPort,
    }
  }
  async function start({ port, token, mode = 'tunnel', address = '', bindAddress = '', temporary = false, addressReason: reason = '', pairing: requestedPairing = '', lanPort = 0 } = {}) {
    const wantedMode = mode === 'direct6' ? 'direct6' : mode === 'auto' ? 'auto' : mode === 'lan' ? 'lan' : 'tunnel'
    const reusable = phase === 'connected' && smartEntry && activeMode === wantedMode && caddy && helper && (wantedMode !== 'direct6' || !address || address === directAddress) && (expiresAt === 0 || Date.now() < expiresAt)
    if (reusable) return snapshot()
    if (helper || caddy || tunnel) stop('restart')
    pairing = /^[a-f0-9]{36}$/.test(String(requestedPairing || '')) ? String(requestedPairing) : crypto.randomBytes(18).toString('hex')
    lastSession = { port, token, mode: wantedMode, address: String(address || ''), bindAddress: String(bindAddress || ''), temporary: Boolean(temporary), addressReason: String(reason || ''), lanPort: Number(lanPort) || 0, pairing }
    if (typeof persistPairing === 'function') {
      try { persistPairing(pairing) } catch (_unwritableState) {}
    }
    pairedAt = 0
    lastRequestAt = 0
    lastError = ''
    activeMode = wantedMode
    directAddress = wantedMode === 'direct6' ? String(address || '') : ''
    addressTemporary = false
    addressReason = wantedMode === 'direct6' ? String(reason || '') : ''
    addressChanged = false
    addressChangedFrom = ''
    addressChangedTo = ''
    urlChanged = false
    previousUrl = ''
    failureCount = 0
    reconnectAttempt = 0
    retryExhausted = false
    retryAt = 0
    phase = 'starting'
    caddyBinary = customCaddy || resolveCaddy({ resourcesPath, appDir, platform, arch })
    upstreamPort = Number(port) || 0
    upstreamToken = String(token || '')
    const helperPort = await startHelper()
    const probeHost = wantedMode === 'tunnel' ? '127.0.0.1' : bindAddress || '::'
    const listenHost = wantedMode === 'tunnel' ? '127.0.0.1' : bindAddress || ''
    listenerPort = await freePort(probeHost, wantedMode === 'tunnel' ? 0 : Number(lanPort) || 0)
    if (lastSession) lastSession.lanPort = listenerPort
    fs.mkdirSync(userData, { recursive: true })
    caddyConfigFile = path.join(userData, 'remote-caddy.json')
    fs.writeFileSync(caddyConfigFile, JSON.stringify(caddyConfig({ listen: listenAddress(listenHost, listenerPort), helperPort, upstreamPort }), null, 2))
    const waitHost = listenHost && listenHost !== '::' && listenHost !== '0.0.0.0' ? listenHost : '127.0.0.1'
    try {
      caddy = await launchCaddy(caddyBinary, caddyConfigFile, listenerPort, waitHost)
    } catch (error) {
      stop('start failed')
      throw error
    }
    attachCaddyGuard(caddy, listenerPort)
    if (wantedMode === 'lan') {
      lanList = lan.lanCandidates(listenerPort)
      publicUrl = lanList.length > 0 ? lanList[0].url : ''
      log('remote: LAN proxy on :' + listenerPort + (publicUrl ? ' for ' + publicUrl : ' (no LAN address)'))
      if (publicUrl === '') lastError = '未发现局域网地址'
    } else if (wantedMode === 'direct6') {
      lanList = lan.lanCandidates(listenerPort)
      publicUrl = directOrigin(directAddress || '::', listenerPort)
      log('remote: IPv6 proxy on :' + listenerPort + ' for ' + (directAddress || '(address pending)'))
      startAddressWatch()
    } else if (wantedMode === 'auto') {
      lanList = lan.lanCandidates(listenerPort)
      log('remote: LAN candidates ' + (lanList.map((item) => item.url).join(', ') || '(none)'))
    } else {
      log('remote: proxy on 127.0.0.1:' + listenerPort)
    }
    startedAt = Date.now()
    expiresAt = autoStopMs > 0 ? startedAt + autoStopMs : 0
    if (autoStopMs > 0) {
      timer = setTimeout(() => stop('expired'), autoStopMs)
      if (timer.unref) timer.unref()
    }
    if (wantedMode === 'tunnel' || wantedMode === 'auto') {
      try {
        const bin = customTunnel || await ensureCloudflared({ userData, log, resourcesPath, appDir, platform, arch })
        tunnelBin = bin
        const args = tunnelArgsFor(listenerPort)
        tunnelArgs = args
        const launched = await launchTunnel(bin, args)
        if (stopping) {
          try { launched.proc.kill() } catch (_gone) {}
          stop('start cancelled')
          throw new Error('start cancelled')
        }
        tunnel = launched.proc
        attachTunnelGuard(launched.proc)
        publicUrl = launched.url
      } catch (error) {
        if (String((error && error.message) || error) !== 'start cancelled') scheduleReconnect('cloudflared 启动失败：' + String((error && error.message) || error))
        if (wantedMode === 'auto' && lanList.length > 0) {
          refreshEntry()
          qrData = qrSvg(smartEntry)
          log('remote: tunnel unavailable; LAN-only entry')
        } else if (wantedMode === 'auto') {
          lastError = '未发现局域网地址，且隧道不可用'
        }
        return snapshot()
      }
      log('remote: tunnel up ' + publicUrl)
    }
    refreshEntry()
    qrData = qrSvg(smartEntry)
    phase = 'connected'
    clearStableTimer()
    failureCount = 0
    reconnectAttempt = 0
    retryExhausted = false
    return snapshot()
  }
  function stop(reason) {
    stopping = true
    if (timer) { clearTimeout(timer); timer = null }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
    clearStableTimer()
    if (addressTimer) { clearInterval(addressTimer); addressTimer = null }
    closeListener()
    if (publicUrl) log('remote: stopped (' + (reason || 'user') + ')')
    expiresAt = 0
    startedAt = 0
    lastRequestAt = 0
    pairedAt = 0
    lastError = ''
    activeMode = ''
    directAddress = ''
    phase = 'idle'
    lastSession = null
    tunnelArgs = []
    tunnelBin = ''
    caddyBinary = ''
    upstreamPort = 0
    upstreamToken = ''
    failureCount = 0
    reconnectAttempt = 0
    retryExhausted = false
    retryAt = 0
    addressTemporary = false
    addressReason = ''
    addressWarning = ''
    addressChanged = false
    addressChangedFrom = ''
    addressChangedTo = ''
    urlChanged = false
    previousUrl = ''
    stopping = false
  }
  return {
    start, stop, retry, revokeDevices, useUnreadStore, useLoopStore,
    acknowledgeAddressChange() { addressChanged = false; addressWarning = '' },
    state: snapshot,
  }
}

module.exports = {
  createRemote, useUnreadStore, useLoopStore,
  ensureCloudflared, resolveBundledCloudflared, bundledCloudflaredCandidates, cloudflaredKey,
  resolveCaddy, bundledCaddyCandidates, caddyConfig, freePort, waitPort,
  RETRY_DELAYS_MS, MAX_RETRIES, reconnectPlan, shouldAutoResume,
  downloadCloudflared: download, download,
  CLOUDFLARED_URLS: DOWNLOAD_URLS, CLOUDFLARED_MIN_BYTES: MIN_CLOUDFLARED_BYTES,
  CLOUDFLARED_CHECKSUMS,
  CADDY_VERSION, CADDY_URLS, CADDY_CHECKSUMS_URL, CADDY_MIN_BYTES: MIN_CADDY_BYTES,
}
