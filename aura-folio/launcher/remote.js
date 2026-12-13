'use strict'
/**
 * Phone access: a public tunnel in front of a local proxy in front of dsh.
 *
 * The tunnel cannot point at dsh directly: `/api` refuses a foreign Host (verified
 * 403), and the page needs `?token=`. So this proxy is the only public face — it
 * checks a pairing secret, rewrites Host/Origin to the loopback address, and
 * appends dsh's token itself, which keeps that token out of the QR code.
 *
 * Wire, in one line: phone -> trycloudflare -> this proxy -> 127.0.0.1:<dsh>.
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
// 0 = no automatic expiry: the tunnel lives until the user stops it or the app
// quits. A hard 30-minute cap raced the user; set AURAFOLIO_REMOTE_TTL_MS to cap it.
const AUTO_STOP_MS = Math.max(0, Number(process.env.AURAFOLIO_REMOTE_TTL_MS || 0) || 0)
// Pairing is a sliding credential: the initial handshake and every paired request
// re-issue it, so a phone that is used at least once a year never has to rescan.
const PAIR_COOKIE_MAX_AGE = 365 * 24 * 60 * 60
const TUNNEL_TIMEOUT_MS = 45000
// Tunnel guard: cloudflared dying is not the end of the session. Three retries at
// this schedule, then the panel shows the reason and a manual retry button.
const RETRY_DELAYS_MS = [5000, 15000, 45000]
const MAX_RETRIES = RETRY_DELAYS_MS.length
// A reconnect is not proof of stability: a tunnel that prints a URL and dies a
// second later must keep escalating through the budget, not restart at 5 s each
// time. Thirty seconds of life resets the counter.
const STABLE_RESET_MS = 30000
// A rotating privacy address changes without the listener dying; polling the
// interface table is what turns that into a fresh QR instead of a dead link.
const ADDRESS_WATCH_MS = 10000
// cloudflared is ~35 MB as a binary; anything much smaller is a partial download
// that Windows would let us keep (and then fail to spawn with EBUSY). The floor is
// applied to the executable, never to the release archive: the macOS arm64 .tgz is
// 19,979,778 bytes, i.e. below this value, while the binary inside it is not.
const MIN_CLOUDFLARED_BYTES = 20 * 1024 * 1024
// One binary per platform *and* architecture: an Intel build on Apple Silicon is a
// wasted download at best, a refusal to start at worst.
const DOWNLOAD_URLS = {
  'win32-x64': 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe',
  'win32-arm64': 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-arm64.exe',
  'darwin-arm64': 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-arm64.tgz',
  'darwin-x64': 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-amd64.tgz',
}

/**
 * One key for both the bundled directory and the download URL map. arm64 is the
 * only non-x64 architecture AuraFolio ships; a 32-bit host is treated as x64.
 */
function cloudflaredKey(platform, arch) {
  const normalized = arch === 'arm64' ? 'arm64' : 'x64'
  return platform + '-' + normalized
}

function cloudflaredFileName(platform) {
  return platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
}

/**
 * QR as an inline SVG. qrcode-svg has no dependencies, so the packaged app needs no
 * node_modules beside it; a missing module degrades to the URL as text.
 */
function qrSvg(url) {
  try {
    const QRCode = require('qrcode-svg')
    return new QRCode({ content: url, width: 300, height: 300, padding: 2, color: '#141416', background: '#ffffff' }).svg()
  } catch (_noQr) {
    return ''
  }
}

// Pairing secrets are compared in constant time: a network attacker must not be
// able to learn the secret one byte at a time from response timing.
function sameSecret(a, b) {
  // Empty secrets must never match: after stop() pairing is null, and
  // timingSafeEqual(empty, empty) is true — that would accept a blank cookie.
  if (!a || !b) return false
  const left = Buffer.from(String(a))
  const right = Buffer.from(String(b))
  if (left.length !== right.length) return false
  return crypto.timingSafeEqual(left, right)
}

function cookieOf(header) {
  const out = {}
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=')
    if (index > 0) out[part.slice(0, index).trim()] = part.slice(index + 1).trim()
  }
  return out
}

/**
 * One pairing cookie, valid for a year. It is re-issued on every request that
 * already proved the pairing secret (see `renewPairing`), which makes the
 * credential slide: a phone used at least once a year never needs a rescan.
 */
function pairCookieHeader(secret, maxAge = PAIR_COOKIE_MAX_AGE) {
  const age = Math.max(0, Math.floor(Number(maxAge) || 0))
  return 'auraf_pair=' + String(secret || '') + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + age
}

/**
 * The retry decision for a lost connection, as pure data.
 *
 * `failures` counts losses, not attempts: 1 -> wait 5 s and retry once. After
 * the third retry fails (failures = 4) the budget is exhausted and the panel
 * must show the reason and ask the user. A test drives this sequence directly,
 * so the delays and the cap cannot drift from the production loop.
 */
function reconnectPlan({ failures = 0, delays = RETRY_DELAYS_MS, maxRetries = delays.length } = {}) {
  const list = Array.isArray(delays) && delays.length > 0 ? delays : RETRY_DELAYS_MS
  const limit = Math.max(0, Math.floor(Number(maxRetries) || list.length))
  const count = Math.max(0, Math.floor(Number(failures) || 0))
  if (count <= 0) return { action: 'none', delayMs: 0, attempt: 0, failures: count }
  if (count > limit) return { action: 'exhausted', delayMs: 0, attempt: limit, failures: count }
  return {
    action: 'retry',
    delayMs: Math.max(0, Number(list[Math.min(count, list.length) - 1]) || 0),
    attempt: count,
    failures: count,
  }
}

/**
 * Whether a fresh dsh host should bring phone access back by itself. The user
 * must have left it on (remotePref) and a mode must have been recorded; a state
 * file written by an older build only has `direct6`, which still counts. LAN and
 * auto are resumable exactly like tunnel/direct6: main.js already knows how to
 * restart them, so excluding them here made the preference survive a host
 * restart but silently die with the app.
 */
const RESUMABLE_MODES = new Set(['tunnel', 'direct6', 'lan', 'auto'])

function shouldAutoResume(state) {
  if (!state || state.remotePref !== true) return false
  if (RESUMABLE_MODES.has(state.remoteMode)) return true
  return state.remoteMode === undefined && state.direct6 === true
}

function withToken(rawUrl, token) {
  if (!token) return rawUrl
  const [base, query = ''] = String(rawUrl).split('?')
  const params = new URLSearchParams(query)
  if (!params.has('token')) params.set('token', token)
  const qs = params.toString()
  return base + (qs ? '?' + qs : '')
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const request = url.startsWith('https:') ? https : http
    request
      .get(url, (res) => {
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
        res.on('error', (error) => {
          file.destroy()
          reject(error)
        })
        res.pipe(file)
        // 'close' (not 'finish'): the handle must be released before anything tries
        // to execute the file, or Windows answers EBUSY.
        file.on('close', () => resolve(dest))
        file.on('error', reject)
      })
      .on('error', reject)
  })
}

function cloudflaredPath(userData, platform = process.platform) {
  const dir = path.join(userData, 'tools')
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, cloudflaredFileName(platform))
}

/**
 * Where a packaged or development build may carry cloudflared, most specific
 * first:
 *   1. <resources>/cloudflared/<platform>-<arch>/  (electron-builder extraResources)
 *   2. <app>/../resources/cloudflared/...          (portable dist/AuraFolio)
 *   3. <app>/assets/cloudflared/...                (running launcher/ from source)
 */
function bundledCloudflaredCandidates({ resourcesPath, appDir, platform, arch }) {
  const key = cloudflaredKey(platform, arch)
  const name = cloudflaredFileName(platform)
  const candidates = []
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'cloudflared', key, name))
  candidates.push(path.join(appDir, '..', 'resources', 'cloudflared', key, name))
  candidates.push(path.join(appDir, 'assets', 'cloudflared', key, name))
  return [...new Set(candidates)]
}

/**
 * Why a bundled copy cannot be used, or '' when it can. Size is the primary
 * guard (a truncated download or an LFS placeholder must never be spawned);
 * POSIX also requires the execute bit, which copying or unzipping can drop.
 * Windows' X_OK only proves the file is accessible, which is the closest check
 * the platform has.
 */
function bundledCloudflaredProblem(file, { minBytes }) {
  let stat
  try {
    stat = fs.statSync(file)
  } catch (_missing) {
    return 'missing'
  }
  if (!stat.isFile()) return 'not a file'
  if (stat.size < minBytes) return 'too small (' + stat.size + ' bytes)'
  try {
    fs.accessSync(file, fs.constants.X_OK)
  } catch (_notExecutable) {
    return 'not executable'
  }
  return ''
}

function resolveBundledCloudflared(options) {
  const config = {
    resourcesPath: process.resourcesPath,
    appDir: __dirname,
    platform: process.platform,
    arch: process.arch,
    minBytes: MIN_CLOUDFLARED_BYTES,
    log: null,
    ...options,
  }
  for (const file of bundledCloudflaredCandidates(config)) {
    const problem = bundledCloudflaredProblem(file, config)
    if (problem === '') return file
    // A missing optional directory is normal; an existing but unusable file is
    // worth a line, because it silently changes "bundled" into "download".
    if (problem !== 'missing' && typeof config.log === 'function') {
      config.log('remote: bundled cloudflared rejected (' + file + ': ' + problem + ')')
    }
  }
  return ''
}

/**
 * A usable cloudflared: bundled first (first enable needs no network), then a
 * previous download in userData, and only then the GitHub download that was the
 * original path. Keeping the download preserves the old behaviour for builds
 * made without the bundled asset.
 */
async function ensureCloudflared({
  userData,
  log,
  resourcesPath = process.resourcesPath,
  appDir = __dirname,
  platform = process.platform,
  arch = process.arch,
  minBytes = MIN_CLOUDFLARED_BYTES,
}) {
  const say = typeof log === 'function' ? log : () => {}
  const bundled = resolveBundledCloudflared({ resourcesPath, appDir, platform, arch, minBytes, log: say })
  if (bundled) {
    say('remote: using bundled cloudflared (' + bundled + ')')
    return bundled
  }
  const bin = cloudflaredPath(userData, platform)
  const complete = (file) => {
    try {
      return fs.statSync(file).size >= minBytes
    } catch (_missing) {
      return false
    }
  }
  if (complete(bin)) {
    say('remote: using cached cloudflared (' + bin + ')')
    return bin
  }
  const key = cloudflaredKey(platform, arch)
  const url = DOWNLOAD_URLS[key]
  if (!url) throw new Error('no cloudflared build for ' + key)
  if (fs.existsSync(bin)) {
    try {
      fs.unlinkSync(bin)
    } catch (_locked) {
      // A half-written binary from an interrupted launch may still be held; the
      // fresh download goes to a new name so the rename can win once it is free.
    }
  }
  say('remote: downloading cloudflared')
  const tmp = bin + '.' + Date.now() + '.download'
  await download(url, tmp)
  // A macOS release asset is a .tgz and is smaller than the executable floor
  // (darwin-arm64 is 19,979,778 bytes): size-checking the archive before extraction
  // rejected every macOS download, so the fallback could never work. The guard
  // belongs on the binary that is actually spawned; on Windows the download IS the
  // binary, so the same check stays before the rename.
  const archive = url.endsWith('.tgz')
  try {
    if (archive) {
      await new Promise((resolve, reject) => {
        const tar = spawn('tar', ['-xzf', tmp, '-C', path.dirname(bin)], { stdio: 'ignore' })
        tar.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('tar failed'))))
        tar.on('error', reject)
      })
    } else {
      if (!complete(tmp)) {
        const size = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0
        throw new Error('cloudflared download is incomplete (' + size + ' bytes)')
      }
      fs.renameSync(tmp, bin)
    }
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch (_cleanupFailed) {}
  }
  if (!complete(bin)) {
    const size = fs.existsSync(bin) ? fs.statSync(bin).size : 0
    try {
      fs.unlinkSync(bin)
    } catch (_cleanupFailed) {}
    throw new Error(
      (archive ? 'cloudflared is incomplete after extraction (' : 'cloudflared download is incomplete (') +
        size +
        ' bytes)',
    )
  }
  if (platform !== 'win32') fs.chmodSync(bin, 0o755)
  say('remote: cloudflared ready')
  return bin
}

/**
 * The shared stores, injected by the launcher before `start()`. They live at module
 * scope because `module.exports` exposes the setters: main.js calls
 * `remote.useUnreadStore(...)` / `remote.useLoopStore(...)`, so a function-scoped
 * definition would make the whole module throw `ReferenceError` at load time
 * (which is exactly how the launcher failed to boot).
 */
let unreadStoreProvider = null
function useUnreadStore(provider) {
  unreadStoreProvider = typeof provider === 'function' ? provider : null
}

let loopStoreProvider = null
function useLoopStore(provider) {
  loopStoreProvider = typeof provider === 'function' ? provider : null
}

function createRemote({
  userData,
  log,
  resourcesPath = process.resourcesPath,
  appDir = __dirname,
  platform = process.platform,
  arch = process.arch,
  // Test seams: the production defaults are the contract; a test can shorten the
  // delays and replace the interface table without touching the code under test.
  retryDelaysMs = RETRY_DELAYS_MS,
  addressWatchMs = ADDRESS_WATCH_MS,
  networkInterfaces = os.networkInterfaces,
  // DDNS seam: a bare hostname that already points at this machine. Empty means
  // the QR carries the bracket IPv6 literal. No provider is bundled or called.
  direct6Hostname = '',
  addressProvider = null,
  // Persistence seam: the shell stores the pairing secret next to its other state,
  // so a secret minted by an internal rebuild is not lost on the next launch.
  persistPairing = null,
}) {
  let proxy = null
  let tunnel = null
  let pairing = null
  let expiresAt = 0
  let timer = null
  let publicUrl = ''
  let qrData = ''
  let startedAt = 0
  // 'tunnel' (cloudflared) or 'direct6' (IPv6, no tunnel). The mode decides the
  // listener address and how the public origin is formed.
  let activeMode = ''
  let directAddress = ''
  // `auto` = LAN + IPv6 + tunnel behind one QR: every candidate is a real origin,
  // and /__aura/smart picks the fastest one the phone can actually reach.
  let lanList = []
  let smartEntry = ''
  // The tunnel reconnect path regenerates the QR without touching the listener, so
  // the entry is rebuilt from one place.
  const refreshEntry = () => {
    if (!pairing) return ''
    const port = proxy && proxy.address() ? proxy.address().port : 0
    // Only the auto mode forwards through the smart page. Every standalone mode
    // (LAN / IPv6 / tunnel) hands the phone a direct pairing link: no probing, no
    // second hop, and the URL is exactly what the mode promises.
    const suffix = activeMode === 'auto' ? '/__aura/smart?p=' + pairing : '/?p=' + pairing
    if (activeMode === 'auto') {
      const home = lanList.length > 0 ? lanList[0].url : ''
      // The tunnel is the entry that works away from home; LAN is the fallback
      // when cloudflared is not up yet.
      smartEntry = (publicUrl || home) ? (publicUrl || home) + suffix : ''
    } else if (activeMode === 'direct6' && port > 0 && directAddress) {
      smartEntry = directOrigin(directAddress, port) + suffix
    } else {
      smartEntry = publicUrl ? publicUrl + suffix : ''
    }
    return smartEntry
  }
  const smartCandidates = () => {
    const list = []
    for (const item of lanList) {
      list.push({ kind: 'lan', label: item.label, url: item.url, priority: item.priority })
    }
    if (activeMode === 'direct6' && directAddress) {
      const port = proxy && proxy.address() ? proxy.address().port : 0
      if (port > 0) list.push({ kind: 'ipv6', label: 'IPv6 直连', url: directOrigin(directAddress, port), priority: 2 })
    }
    if (publicUrl && activeMode !== 'direct6') {
      list.push({ kind: 'tunnel', label: '公网隧道', url: publicUrl, priority: 1 })
    }
    return list
  }
  const injectionSnippet = () =>
    pairing
      ? '<script>window.__AURAF_SMART__=' +
        JSON.stringify({ entry: smartEntry || refreshEntry(), pair: pairing, candidates: smartCandidates() }).replace(/</g, '\\u003c') +
        '</script><script src="/__aura/watch.js"></script>'
      : ''
  // A tunnel with no visible activity is indistinguishable from a dead one; the
  // panel reports this instead of making the user guess.
  let lastRequestAt = 0
  // First request that carried the pairing code. The IPv6 self-test uses it as
  // the success signal: it proves the phone reached this proxy, not that the
  // tunnel's DNS resolved.
  let pairedAt = 0
  let lastError = ''
  // ---- Resilience state -----------------------------------------------------
  // idle | starting | connected | reconnecting | disconnected
  let phase = 'idle'
  // What the guard needs to rebuild the listener and the tunnel without asking
  // the caller again. Cleared by stop(), kept across reconnect attempts.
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
  // A tunnel restart produces a new quick-tunnel hostname; the panel must say so
  // instead of pretending the old QR still works. IPv6 rotation is separate and
  // uses its own flag so the two prompts cannot overwrite each other.
  let urlChanged = false
  let addressChanged = false
  let addressChangedFrom = ''
  let addressChangedTo = ''
  let addressTemporary = false
  let addressReason = ''
  let addressWarning = ''
  let addressChecking = false
  let previousUrl = ''

  // Async so Windows can add Get-NetIPAddress metadata (SuffixOrigin/AddressState)
  // that os.networkInterfaces() does not expose. A test injects a sequence and a
  // short addressWatchMs to drive the rotation path deterministically.
  const probeAddresses =
    typeof addressProvider === 'function'
      ? addressProvider
      : async () => {
          const { probeAddresses } = require('./ipv6')
          const result = await probeAddresses({
            platform,
            interfaces: networkInterfaces(),
          })
          return {
            addresses: result.addresses,
            chosen: result.chosen,
            temporary: result.temporary,
            reason: result.reason,
          }
        }

  /** The phone-facing origin: literal IPv6 by default, a DDNS hostname if set. */
  function directOrigin(address, port) {
    const host = String(direct6Hostname || '')
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/+$/, '')
    if (host) return 'http://' + host + ':' + port
    return ipv6Origin(address, port)
  }

  /**
   * dsh thinks it is serving 127.0.0.1, so its redirects and cookie domains point
   * there. Left alone, the phone would loop: every request re-authenticates, the
   * cookie is rejected for the tunnel host, and the same redirect comes again.
   */
  function rewriteUpstreamHeaders(headers, port) {
    const out = { ...headers }
    // Hop-by-hop headers describe one connection, not the message. Forwarding them
    // makes Node's own framing disagree with the frame the source just used.
    delete out.connection
    delete out['keep-alive']
    if (out['transfer-encoding'] && out['content-length']) delete out['transfer-encoding']
    if (out.location) {
      out.location = String(out.location).replace(new RegExp('^https?://127\\.0\\.0\\.1:' + port, 'i'), '')
      if (out.location === '') out.location = '/'
    }
    if (out['set-cookie']) {
      const list = Array.isArray(out['set-cookie']) ? out['set-cookie'] : [out['set-cookie']]
      out['set-cookie'] = list.map((cookie) => String(cookie).replace(/;\s*Domain=[^;]+/gi, ''))
    }
    return out
  }

  /**
   * The dsh cookies a handshake produced, shaped for `Set-Cookie` on a browser
   * response: loopback `Domain` removed, one value per cookie name (the last hop
   * wins). Attributes are left exactly as dsh wrote them, so the lifetime of a
   * re-issued session cookie matches a first pairing.
   * @param {unknown} cookies raw Set-Cookie strings
   * @returns {string[]}
   */
  function browserCookieHeaders(cookies) {
    const byName = new Map()
    for (const item of Array.isArray(cookies) ? cookies : []) {
      const value = String(item || '')
      if (value === '') continue
      const name = value.split('=')[0].trim()
      if (name === '') continue
      byName.set(name, value.replace(/;\s*Domain=[^;]+/gi, ''))
    }
    return [...byName.values()]
  }

  /**
   * Token handshake, done inside the proxy.
   *
   * dsh answers `GET /?token=...` with `303 ./` (set the cookie, strip the token).
   * Appending the token to every proxied request therefore loops forever: the
   * browser gets 303 to `./`, the proxy adds the token again, dsh redirects again.
   * So the token is used exactly once, here, and only the resulting cookies travel
   * to the phone.
   */
  function fetchWithToken(port, pathWithToken, hops, jar) {
    return new Promise((resolve, reject) => {
      const cookies = jar || []
      const headers = { host: '127.0.0.1:' + port, 'accept-encoding': 'identity' }
      // Cookies from earlier hops must travel: the token redirect is exactly the
      // step that sets the session cookie the next request needs.
      if (cookies.length > 0) headers.cookie = cookies.map((item) => String(item).split(';')[0]).join('; ')
      const request = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'GET',
          path: pathWithToken,
          headers,
        },
        (answer) => {
          const setCookies = answer.headers['set-cookie'] || []
          const redirect = answer.statusCode >= 300 && answer.statusCode < 400 && hops < 5
          if (redirect) {
            answer.resume()
            let next = './'
            try {
              const parsed = new URL(answer.headers.location || './', 'http://127.0.0.1:' + port)
              next = parsed.pathname + (parsed.search || '')
            } catch (_badLocation) {
              next = './'
            }
            fetchWithToken(port, next, hops + 1, (jar || []).concat(setCookies))
              .then((result) => resolve({ ...result, cookies: result.cookies.concat(setCookies) }))
              .catch(reject)
            return
          }
          let body = ''
          answer.setEncoding('utf8')
          answer.on('data', (chunk) => (body += chunk))
          answer.on('end', () =>
            resolve({ status: answer.statusCode || 502, headers: answer.headers, body, cookies: (jar || []).concat(setCookies) }),
          )
        },
      )
      request.on('error', reject)
      request.end()
    })
  }

  function forward(req, res, upstreamPort, token) {
    const headers = { ...req.headers }
    headers.host = '127.0.0.1:' + upstreamPort
    headers.origin = 'http://127.0.0.1:' + upstreamPort
    // Injecting into HTML means reading it; a compressed body cannot be injected
    // and must not be. Navigation requests therefore ask for identity, exactly like
    // the token handshake does. Assets keep the phone's own compression.
    if (/text\/html/i.test(String(headers.accept || ''))) headers['accept-encoding'] = 'identity'
    lastRequestAt = Date.now()
    const upstream = http.request(
      {
        host: '127.0.0.1',
        port: upstreamPort,
        method: req.method,
        path: withToken(req.url, ''),
        headers,
      },
      (answer) => {
        // dsh restarted (new token) or the phone's session cookie expired: the old
        // cookies are useless. Re-run the handshake once and let the browser retry;
        // if it already carried a dsh cookie, say so instead of looping.
        if (answer.statusCode === 401) {
          answer.resume()
          const carried = String(req.headers.cookie || '')
            .split(';')
            .map((part) => part.split('=')[0].trim())
            .filter((name) => name !== '' && name !== 'auraf_pair')
          const method = String(req.method || 'GET').toUpperCase()
          if (carried.length > 0 || (method !== 'GET' && method !== 'HEAD')) {
            res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' })
            res.end('配对已失效：dsh 重启后需要重新扫码。')
            return
          }
          // Retry in place with fresh cookies instead of 303-to-self: a redirect
          // whose client still has no dsh cookie loops forever, and echoing
          // `req.url` into Location is an open redirect (`//evil.example/x`).
          fetchWithToken(upstreamPort, withToken('/', token), 0)
            .then((page) => {
              const fresh = page.cookies.map((item) => String(item).split(';')[0]).join('; ')
              const retry = http.request(
                {
                  host: '127.0.0.1',
                  port: upstreamPort,
                  method,
                  path: withToken(req.url, ''),
                  headers: { ...headers, cookie: fresh },
                },
                (again) => {
                  if (again.statusCode === 401) {
                    again.resume()
                    res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' })
                    res.end('配对已失效：dsh 重启后需要重新扫码。')
                    return
                  }
                  // Hand the browser the session cookie the handshake just minted.
                  // The retried request carries it upstream, but without Set-Cookie
                  // the phone keeps its stale cookie and every later navigation pays
                  // the same 401 + handshake. Attributes stay dsh's, so the lifetime
                  // matches a first pairing; renewPairing adds the pair cookie.
                  const retryHeaders = rewriteUpstreamHeaders(again.headers, upstreamPort)
                  const refreshed = browserCookieHeaders(page.cookies)
                  if (refreshed.length > 0) {
                    const existing = retryHeaders['set-cookie']
                      ? Array.isArray(retryHeaders['set-cookie'])
                        ? retryHeaders['set-cookie']
                        : [retryHeaders['set-cookie']]
                      : []
                    const byName = new Map()
                    for (const cookie of existing.concat(refreshed)) {
                      const name = String(cookie).split('=')[0].trim()
                      if (name !== '') byName.set(name, cookie)
                    }
                    retryHeaders['set-cookie'] = [...byName.values()]
                  }
                  res.writeHead(again.statusCode || 502, retryHeaders)
                  again.pipe(res)
                },
              )
              retry.on('error', () => {
                if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
                res.end('上游认证失败：请重新扫码。')
              })
              retry.end()
            })
            .catch(() => {
              res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
              res.end('上游认证失败：请重新扫码。')
            })
          return
        }
        // Renamed: `headers` is the outer request-header object, and the 401 retry
        // above needs it; shadowing it here made that retry a TDZ ReferenceError.
        const responseHeaders = answer.statusCode >= 300 && answer.statusCode < 400 ? rewriteUpstreamHeaders(answer.headers, upstreamPort) : answer.headers
        if (answer.statusCode >= 300) {
          const clean = String(req.url).replace(/([?&])(token|p)=[^&]*/g, '$1$2=***')
          log('remote: ' + answer.statusCode + ' ' + clean + ' -> ' + String(responseHeaders.location || '').slice(0, 120))
        }
        // HTML pages carry the failover watchdog. Only paired pages get it (it
        // embeds the pair secret), and only HTML is buffered; everything else
        // still streams.
        const wantsHtml =
          String(req.method || 'GET').toUpperCase() !== 'HEAD' &&
          /text\/html/i.test(String(responseHeaders['content-type'] || ''))
        // A proxy between us and dsh may ignore identity; never rewrite compressed
        // bytes — stream the page untouched instead (it still works, minus failover).
        const encoded = String(responseHeaders['content-encoding'] || '').toLowerCase()
        const injectable = wantsHtml && pairing && (encoded === '' || encoded === 'identity')
        if (injectable) {
          const chunks = []
          answer.on('data', (chunk) => chunks.push(chunk))
          answer.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8')
            const injected = lan.injectHtml(body, injectionSnippet())
            const headers = { ...responseHeaders }
            // The body is buffered and re-sent as one piece: the upstream's chunked
            // frame is gone, and a client that sees both Content-Length and
            // Transfer-Encoding rejects the response outright ("Parse Error:
            // Content-Length can't be present with Transfer-Encoding").
            delete headers['content-length']
            delete headers['content-encoding']
            delete headers['transfer-encoding']
            headers['content-length'] = Buffer.byteLength(injected)
            res.writeHead(answer.statusCode || 502, headers)
            res.end(injected)
          })
          answer.on('error', () => {
            if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
            res.end()
          })
          return
        }
        res.writeHead(answer.statusCode || 502, responseHeaders)
        answer.pipe(res)
      },
    )
    upstream.on('error', (error) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('upstream error: ' + error.message)
    })
    req.pipe(upstream)
  }

  /**
   * Proxy a WebSocket upgrade.
   *
   * dsh authenticates the upgrade with its session cookie, and that cookie expires
   * or rotates when the host restarts. An upgrade cannot carry the page's token
   * handshake, so the proxy runs the handshake itself and retries once when dsh
   * answers 401 with ordinary HTTP; without this the phone's socket stayed dead
   * until a manual page reload. A response that is not 101 is passed back to the
   * client unchanged so the page can decide (usually reload and re-pair).
   */
  function upgrade(req, socket, head, upstreamPort, token) {
    const headers = { ...req.headers }
    headers.host = '127.0.0.1:' + upstreamPort
    headers.origin = 'http://127.0.0.1:' + upstreamPort
    let finished = false
    const finish = (raw) => {
      if (finished) return
      finished = true
      try {
        socket.end(raw || 'HTTP/1.1 502 Bad Gateway\r\n\r\n')
      } catch (_socketGone) {}
    }
    const handshake = () =>
      fetchWithToken(upstreamPort, withToken('/', token), 0).then((page) =>
        page.cookies.map((item) => String(item).split(';')[0].trim()).filter(Boolean).join('; '),
      )
    const open = (cookie, retriesLeft) => {
      if (finished) return
      const outgoing = { ...headers }
      if (cookie) outgoing.cookie = cookie
      const upstream = net.connect(upstreamPort, '127.0.0.1', () => {
        const lines = [req.method + ' ' + req.url + ' HTTP/1.1']
        for (const [name, value] of Object.entries(outgoing)) lines.push(name + ': ' + value)
        upstream.write(lines.join('\r\n') + '\r\n\r\n')
        if (head && head.length > 0) upstream.write(head)
      })
      let buffered = Buffer.alloc(0)
      let settled = false
      const onData = (chunk) => {
        if (settled) return
        buffered = Buffer.concat([buffered, chunk])
        const end = buffered.indexOf('\r\n\r\n')
        if (end < 0) {
          if (buffered.length > 64 * 1024) {
            settled = true
            upstream.destroy()
            finish()
          }
          return
        }
        settled = true
        const headText = buffered.slice(0, end).toString('latin1')
        const status = Number((/^HTTP\/\d(?:\.\d)? (\d{3})/.exec(headText) || [])[1] || 0)
        if (status === 101) {
          finished = true
          upstream.removeListener('data', onData)
          socket.write(buffered)
          socket.pipe(upstream)
          upstream.pipe(socket)
          return
        }
        upstream.destroy()
        // dsh answers a bad upgrade with a plain HTTP error, 401 when the session
        // cookie is stale. One fresh token handshake, one retry.
        if (status === 401 && retriesLeft > 0) {
          handshake()
            .then((fresh) => open(fresh, retriesLeft - 1))
            .catch(() => finish())
          return
        }
        finish(buffered.toString('latin1'))
      }
      upstream.on('data', onData)
      upstream.on('error', () => finish())
      socket.on('error', () => {
        try {
          upstream.destroy()
        } catch (_gone) {}
      })
      socket.on('close', () => {
        try {
          upstream.destroy()
        } catch (_gone) {}
      })
    }
    open(String(req.headers.cookie || ''), 1)
  }

  /**
   * Assert the dsh auth contract this proxy is built on, before exposing anything:
   * an unauthenticated `/` answers 401, and `/api` with a foreign Host is fenced
   * with 403. If either changes, the proxy would silently loop or leak — refuse.
   */
  function assertContract(port) {
    const request = (path, host) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port, method: 'GET', path, headers: { host } },
          (res) => {
            res.resume()
            res.on('end', () => resolve(res.statusCode))
          },
        )
        req.on('error', reject)
        req.setTimeout(5000, () => req.destroy(new Error('contract probe timeout')))
        req.end()
      })
    return Promise.all([request('/', '127.0.0.1:' + port), request('/api/session/list', 'example.com')]).then(
      ([root, fenced]) => {
        if (root !== 401) throw new Error('dsh auth contract changed: unauthenticated / answered ' + root + ' (expected 401)')
        if (fenced !== 403) throw new Error('dsh auth contract changed: foreign Host /api answered ' + fenced + ' (expected 403)')
        log('remote: auth contract ok (401 without token, 403 for foreign Host)')
      },
    )
  }

  /**
   * Re-issue the pairing cookie on a request that already proved the secret.
   * `forward()` writes through `res.writeHead`, so wrapping that one call keeps
   * the sliding renewal on every response path (200, 401 re-auth, 502) without
   * duplicating the header merge in each branch.
   */
  function renewPairing(res) {
    const writeHead = res.writeHead
    let renewed = false
    res.writeHead = function (statusCode, statusMessage, headers) {
      if (renewed) return writeHead.apply(res, arguments)
      renewed = true
      const hasMessage = typeof statusMessage === 'string'
      const source = hasMessage ? headers : statusMessage
      const next = { ...(source && typeof source === 'object' ? source : {}) }
      if (pairing) {
        const list = next['set-cookie']
          ? Array.isArray(next['set-cookie'])
            ? [...next['set-cookie']]
            : [next['set-cookie']]
          : []
        list.push(pairCookieHeader(pairing))
        next['set-cookie'] = list
      }
      if (hasMessage) return writeHead.call(res, statusCode, statusMessage, next)
      return writeHead.call(res, statusCode, next)
    }
  }

  /**
   * Bind to one host and turn a listen error into a rejection (not a hang).
   *
   * The preferred port is what makes "scan once, never again" possible: the phone
   * keeps one URL, so a fresh random port on every start strands every paired
   * handset. A port already taken by something else falls back to ephemeral instead
   * of failing the whole start — a working link on a new port beats no link.
   */
  function serveLoop(req, res) {
    if (!loopStoreProvider) return false
    let payload = null
    try {
      payload = loopStoreProvider()
    } catch (_unreadable) {
      payload = { enabled: true, tasks: [] }
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(payload))
    return true
  }

  function serveUnread(req, res, requestUrl) {
    const store = unreadStoreProvider ? unreadStoreProvider() : null
    if (!store) return false
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'GET') {
      reply(200, store.read())
      return true
    }
    if (req.method !== 'POST') {
      reply(405, { error: 'method' })
      return true
    }
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 64 * 1024) req.destroy()
    })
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

  function listen(server, host, preferredPort = 0) {
    const attempt = (port) =>
      new Promise((resolve, reject) => {
        const onError = (error) => {
          server.removeListener('listening', onListening)
          reject(error)
        }
        const onListening = () => {
          server.removeListener('error', onError)
          resolve()
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(port, host)
      })
    return attempt(preferredPort).catch((error) => {
      if (preferredPort > 0 && error && error.code === 'EADDRINUSE') return attempt(0)
      throw error
    })
  }

  function tunnelArgsFor(proxyPort) {
    if (process.env.AURAFOLIO_TUNNEL_CMD) {
      const raw = process.env.AURAFOLIO_TUNNEL_ARGS
      if (!raw) return []
      try {
        return JSON.parse(raw)
      } catch (_badArgs) {
        return []
      }
    }
    return ['tunnel', '--url', 'http://127.0.0.1:' + proxyPort, '--no-autoupdate']
  }

  function spawnTunnelProcess(bin, args) {
    return new Promise((resolve, reject) => {
      let attempt = 0
      const launch = () => {
        let proc = null
        try {
          proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
        } catch (error) {
          reject(error)
          return
        }
        proc.once('spawn', () => resolve(proc))
        proc.once('error', (error) => {
          // Defender scanning a just-downloaded exe can hold it for a moment.
          if ((error.code === 'EBUSY' || error.code === 'EPERM') && attempt < 5) {
            attempt += 1
            setTimeout(launch, 900)
            return
          }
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
      const onExit = (code, signal) =>
        finish(new Error('cloudflared exited with ' + code + (signal ? ' (' + signal + ')' : '')))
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
      try {
        proc.kill()
      } catch (_gone) {}
      throw error
    }
  }

  /**
   * A tunnel process that exits is not the end of phone access: the local proxy
   * and the pairing secret stay up, and only the public hostname is rebuilt. The
   * process can also die between printing its URL and gaining this listener; the
   * exitCode check closes that race.
   */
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

  function closeProxyOnly() {
    if (tunnel) {
      try {
        tunnel.kill()
      } catch (_gone) {}
      tunnel = null
    }
    if (addressTimer) {
      clearInterval(addressTimer)
      addressTimer = null
    }
    const server = proxy
    proxy = null
    if (server) {
      try {
        server.close()
      } catch (_closed) {}
    }
    publicUrl = ''
    qrData = ''
    pairing = null
  }

  function clearStableTimer() {
    if (stableTimer) {
      clearTimeout(stableTimer)
      stableTimer = null
    }
  }

  /**
   * A reconnect only counts as recovery after it has lived for a while. Without
   * this, a crash-on-start binary would print a URL, die, and loop forever at
   * the 5 s rung; with it, the third unstable retry gives up as specified.
   */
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

  /**
   * One lost connection -> one retry decision. Failure 1 waits 5 s, 2 waits 15 s,
   * 3 waits 45 s, 4 exhausts the budget and leaves the reason for the panel. The
   * proxy is torn down only at exhaustion; until then every retry reuses it and
   * the pairing secret, so a successful restart needs no new proxy.
   */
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
    log(
      'remote: ' +
        lastError +
        '; retry ' +
        plan.attempt +
        '/' +
        Math.max(1, retryDelaysMs.length) +
        ' in ' +
        plan.delayMs +
        'ms',
    )
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = setTimeout(() => {
      retryTimer = null
      retryAt = 0
      reconnectNow().catch((error) => scheduleReconnect(String((error && error.message) || error)))
    }, plan.delayMs)
    if (retryTimer.unref) retryTimer.unref()
  }

  /**
   * Rebuild the public face without asking the caller again. direct6 keeps its
   * listener (bound to `::`, so every IPv6 address reaches it) and only swaps the
   * URL/QR; tunnel mode reuses the proxy and spawns a fresh cloudflared.
   */
  async function reconnectNow() {
    if (stopping || !lastSession) return
    phase = 'reconnecting'
    if (activeMode === 'direct6') {
      const probed = await probeAddresses()
      // Stable-only: no fallback to a temporary address. Without one, the retry
      // budget keeps the connection in `reconnecting` until a stable address
      // appears or the panel reports the exhausted reason.
      const choice = probed.chosen
      if (!choice || !choice.address) {
        throw new Error(probed.reason || '没有稳定的 IPv6 地址（no-stable-address）')
      }
      if (!proxy || !proxy.listening) {
        const old = lastSession.address || directAddress
        const next = await start({
          ...lastSession,
          address: choice.address,
          temporary: false,
          addressReason: choice.reason || probed.reason || '',
        })
        addressChanged = Boolean(old && old !== choice.address)
        addressChangedFrom = addressChanged ? old : ''
        addressChangedTo = addressChanged ? choice.address : ''
        return next
      }
      const old = directAddress
      directAddress = choice.address
      addressTemporary = false
      addressReason = choice.reason || probed.reason || ''
      addressWarning = ''
      publicUrl = directOrigin(directAddress, proxy.address().port)
      qrData = qrSvg(refreshEntry() || publicUrl + '/?p=' + pairing)
      if (old && old !== directAddress) {
        addressChanged = true
        addressChangedFrom = old
        addressChangedTo = directAddress
      }
      phase = 'connected'
      markStableSoon()
      reconnectAttempt = 0
      retryExhausted = false
      lastError = ''
      log('remote: IPv6 rebound ' + old + ' -> ' + directAddress)
      return
    }
    if (!proxy || !proxy.listening) {
      // The listener itself died: rebuild proxy + tunnel as one unit.
      await start(lastSession)
      return
    }
    const bin = tunnelBin || (await ensureCloudflared({ userData, log, resourcesPath, appDir, platform, arch }))
    const args = tunnelArgs.length > 0 ? tunnelArgs : tunnelArgsFor(proxy ? proxy.address().port : 0)
    const launched = await launchTunnel(bin, args)
    if (stopping) {
      try {
        launched.proc.kill()
      } catch (_gone) {}
      return
    }
    tunnel = launched.proc
    attachTunnelGuard(launched.proc)
    publicUrl = launched.url
    qrData = qrSvg(refreshEntry() || publicUrl + '/?p=' + pairing)
    urlChanged = Boolean(previousUrl && previousUrl !== publicUrl)
    phase = 'connected'
    markStableSoon()
    reconnectAttempt = 0
    retryExhausted = false
    lastError = ''
    log('remote: tunnel reconnected ' + publicUrl + (urlChanged ? ' (new URL; rescan required)' : ''))
  }

  /**
   * A rotating privacy address silently invalidates the QR: the listener is
   * fine, the address printed in the URL is not. Polling the interface table is
   * what turns that into a fresh QR instead of a link that fails at the phone.
   */
  function startAddressWatch() {
    if (addressTimer || !(addressWatchMs > 0)) return
    addressTimer = setInterval(async () => {
      if (addressChecking || stopping || activeMode !== 'direct6' || phase !== 'connected' || !proxy) return
      addressChecking = true
      try {
        const probed = await probeAddresses()
        const decision = rotationDecision({
          current: directAddress,
          addresses: probed.addresses || [],
          currentTemporary: addressTemporary,
        })
        if (decision.action === 'keep') {
          addressTemporary = false
          if (decision.reason) addressReason = decision.reason
          addressWarning = /元数据不可用/.test(decision.reason || '') ? '地址元数据不可用，无法验证稳定地址' : ''
          return
        }
        if (decision.action === 'vanished') {
          scheduleReconnect('本机 IPv6 地址已消失')
          return
        }
        if (decision.action === 'unavailable') {
          // Stable-only policy: never rebind to the temporary address that is
          // still present. Keep retrying in case the router hands out a stable
          // one, and surface the reason if the budget runs out.
          addressWarning = '没有稳定的 IPv6 地址（no-stable-address）'
          scheduleReconnect(addressWarning)
          return
        }
        const old = directAddress
        directAddress = decision.address
        addressTemporary = false
        addressReason = decision.reason || ''
        addressWarning = ''
        publicUrl = directOrigin(directAddress, proxy.address().port)
        qrData = qrSvg(refreshEntry() || publicUrl + '/?p=' + pairing)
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
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    retryAt = 0
    failureCount = 0
    reconnectAttempt = 0
    retryExhausted = false
    lastError = ''
    phase = 'reconnecting'
    return reconnectNow()
      .then(() => snapshot())
      .catch((error) => {
        scheduleReconnect(String((error && error.message) || error))
        return snapshot()
      })
  }

  /** The single shape the panel and the tests read. */
  function snapshot() {
    let localPort = 0
    if (proxy) {
      try {
        localPort = proxy.address() ? proxy.address().port : 0
      } catch (_notListening) {
        localPort = 0
      }
    }
    return {
      active: Boolean(proxy && (publicUrl || smartEntry)),
      phase,
      mode: activeMode,
      address: activeMode === 'direct6' ? directAddress : '',
      url: pairing ? smartEntry || (publicUrl ? publicUrl + '/?p=' + pairing : '') : '',
      // Persisted by the shell so a restart keeps every paired phone signed in.
      pairing: pairing || '',
      smart: smartEntry,
      // The panel reads this instead of guessing from absence: an older main
      // process has no smart entry and must not be offered the one-QR mode.
      capabilities: { auto: true, lan: true, smart: true },
      lan: lanList.map((item) => ({ address: item.address, url: item.url, label: item.label })),
      candidates: smartCandidates().map((item) => ({ kind: item.kind, url: item.url, label: item.label })),
      qr: publicUrl || smartEntry ? qrData : '',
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
      localPort,
    }
  }

  /** Start proxy + tunnel; resolves once the public URL and the QR are ready. */
  /**
   * Start the local proxy. Tunnel mode puts cloudflared in front of it; direct6
   * makes the proxy itself the public face on `::` and never touches cloudflared.
   */
  async function start({ port, token, mode = 'tunnel', address = '', bindAddress = '', temporary = false, addressReason = '', pairing: requestedPairing = '', lanPort = 0 } = {}) {
    // 'auto' = LAN + tunnel behind one QR; 'lan' = LAN only; 'direct6' = IPv6 only.
    const wantedMode =
      mode === 'direct6' ? 'direct6' : mode === 'auto' ? 'auto' : mode === 'lan' ? 'lan' : 'tunnel'
    const reusable =
      publicUrl &&
      (expiresAt === 0 || Date.now() < expiresAt) &&
      activeMode === wantedMode &&
      (wantedMode !== 'direct6' || !address || address === directAddress)
    if (reusable) {
      phase = 'connected'
      return snapshot()
    }
    // A failed earlier attempt can leave a proxy listening; a second start would
    // leak it forever.
    if (proxy || tunnel) stop('restart')
    await assertContract(port)
    // The pairing secret is the phone's only credential: a new one on every start
    // would invalidate every paired phone whenever the app, the tunnel or the host
    // restarts. Reuse the persisted one; rotate only on an explicit request. An
    // internal reconnect calls start() with the previous session, and that session
    // carries `pairing` below, so automatic recovery can never mint a new secret —
    // doing so would log out every phone while main.js still held the old one.
    pairing = /^[a-f0-9]{36}$/.test(String(requestedPairing || ''))
      ? String(requestedPairing)
      : crypto.randomBytes(18).toString('hex')
    lastSession = {
      port,
      token,
      mode: wantedMode,
      address: String(address || ''),
      bindAddress: String(bindAddress || ''),
      temporary: Boolean(temporary),
      addressReason: String(addressReason || ''),
      lanPort: Number(lanPort) || 0,
      pairing,
    }
    stopping = false
    // The shell owns the state file; this hook is what makes a secret minted for an
    // internal rebuild (rather than an explicit start) survive the next launch too.
    if (typeof persistPairing === 'function') {
      try {
        persistPairing(pairing)
      } catch (_unwritableState) {
        /* a state write failure must not keep phone access from starting */
      }
    }
    pairedAt = 0
    lastError = ''
    activeMode = wantedMode
    directAddress = wantedMode === 'direct6' ? String(address || '') : ''
    // Stable-only policy: a temporary/random address never becomes the link.
    addressTemporary = false
    addressReason = wantedMode === 'direct6' ? String(addressReason || '') : ''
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
    // Test hook: a fake tunnel that only prints a URL lets the proxy be exercised
    // without cloudflared (Cloudflare rate-limits quick tunnels from time to time).
    const override = process.env.AURAFOLIO_TUNNEL_CMD || ''
    let bin = ''
    if (wantedMode === 'tunnel') {
      bin =
        override !== ''
          ? override
          : await ensureCloudflared({ userData, log, resourcesPath, appDir, platform, arch })
      tunnelBin = bin
    }
    const server = http.createServer((req, res) => {
      const cookie = cookieOf(req.headers.cookie)
      const requestUrl = new URL(req.url, 'http://local')
      // --- Smart entry (one QR) -------------------------------------------------
      // Reachable before pairing: the phone must be able to ask "which of your
      // addresses answers fastest" before it holds any cookie.
      if (requestUrl.pathname === '/__aura/ping') {
        res.writeHead(204, { 'cache-control': 'no-store', 'access-control-allow-origin': '*' })
        res.end()
        return
      }
      if (requestUrl.pathname === '/__aura/watch.js') {
        res.writeHead(200, {
          'content-type': 'application/javascript; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(lan.watchScript())
        return
      }
      if (requestUrl.pathname === '/__aura/smart') {
        if (!pairing || requestUrl.searchParams.get('p') !== pairing) {
          res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('需要 AuraFolio 生成的二维码。')
          return
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(lan.smartPage({ candidates: smartCandidates(), pair: pairing }))
        return
      }
      if (sameSecret(cookie.auraf_pair, pairing)) {
        // Sliding renewal: a request that already proved the secret re-issues the
        // cookie for another year, so an in-use phone is never asked to rescan.
        renewPairing(res)
        // One unread set for the desk and the phone: answered here, before the
        // request is forwarded, because it is launcher state and not Host state.
        if (requestUrl.pathname === '/__aura/unread' && serveUnread(req, res, requestUrl)) return
        if (requestUrl.pathname === '/__aura/loop' && serveLoop(req, res)) return
        forward(req, res, port, token)
        return
      }
      if (requestUrl.searchParams.get('p') === pairing) {
        // The self-test's success signal: a phone actually reached this process.
        pairedAt = Date.now()
        // Pair and authenticate in one response: no redirect the browser must win.
        fetchWithToken(port, withToken('/', token), 0)
          .then((page) => {
            const headers = { ...page.headers }
            delete headers['content-length']
            delete headers['content-encoding']
            delete headers['transfer-encoding']
            // Last value per cookie name wins, and Domain goes (it names loopback).
            const cookies = browserCookieHeaders(page.cookies)
            const age =
              expiresAt > 0
                ? Math.max(60, Math.min(PAIR_COOKIE_MAX_AGE, Math.floor((expiresAt - Date.now()) / 1000)))
                : PAIR_COOKIE_MAX_AGE
            cookies.push(pairCookieHeader(pairing, age))
            headers['set-cookie'] = cookies
            delete headers['content-length']
            delete headers['content-encoding']
            const body = String(page.body || '')
            const injected = /text\/html/i.test(String(headers['content-type'] || ''))
              ? lan.injectHtml(body, injectionSnippet())
              : body
            headers['content-length'] = Buffer.byteLength(injected)
            res.writeHead(page.status, headers)
            res.end(injected)
          })
          .catch((error) => {
            log('remote: handshake failed: ' + error.message)
            res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
            res.end('上游认证失败：' + error.message)
          })
        return
      }
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('需要 AuraFolio 生成的配对链接（扫二维码）。')
    })
    proxy = server
    server.on('upgrade', (req, socket, head) => {
      const cookie = cookieOf(req.headers.cookie)
      if (!sameSecret(cookie.auraf_pair, pairing)) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
        return
      }
      // `token` lets the upgrade path run dsh's token handshake when its session
      // cookie is stale; a WebSocket request itself cannot carry that handshake.
      upgrade(req, socket, head, port, token)
    })
    // A listener that dies takes the phone link with it. The close handler runs
    // after stop() has already detached `proxy`, so an intentional shutdown never
    // looks like a crash.
    server.on('close', () => {
      if (stopping || proxy !== server) return
      // Detach first: the retry must build a new listener, not call address() on
      // a closed server.
      proxy = null
      scheduleReconnect('本机代理已退出')
    })
    server.on('error', (error) => {
      // Listen errors are handled by listen()'s own once listener. After the
      // proxy is up, an error event would otherwise be unhandled and kill the
      // launcher; treat it as a lost connection instead.
      if (stopping || proxy !== server || phase !== 'connected') return
      log('remote: proxy error: ' + String((error && error.message) || error))
      proxy = null
      scheduleReconnect('本机代理错误：' + String((error && error.message) || error))
    })
    let proxyPort = 0
    if (wantedMode === 'lan') {
      // LAN only: same listener as auto, no tunnel at all. The phone must be on the
      // same network; the QR carries this machine's LAN address. The entry keeps one
      // port across restarts, so a paired phone's bookmark keeps working; a busy
      // port degrades to ephemeral (see listen()).
      try {
        await listen(server, '::', Number(lanPort) || 0)
      } catch (error) {
        stop('start failed')
        throw error
      }
      proxyPort = server.address().port
      lanList = lan.lanCandidates(proxyPort)
      publicUrl = lanList.length > 0 ? lanList[0].url : ''
      log('remote: LAN proxy on [::]:' + proxyPort + (publicUrl ? ' for ' + publicUrl : ' (no LAN address)'))
      if (publicUrl === '') {
        lastError = '未发现局域网地址'
      }
    } else if (wantedMode === 'direct6') {
      // `::` listens on every IPv6 address of the machine, so a rotating privacy
      // address does not invalidate the listener; the URL still names one address.
      // The remembered port is reused here too: it is part of the QR, so a random
      // one on every start changes the link even though the address did not.
      const host = bindAddress || '::'
      try {
        await listen(server, host, Number(lanPort) || 0)
      } catch (error) {
        stop('start failed')
        throw error
      }
      proxyPort = server.address().port
      log('remote: IPv6 proxy on [' + host + ']:' + proxyPort + ' for ' + (directAddress || '(address pending)'))
      // `::` is dual-stack, so this listener already answers on the LAN too; list
      // those addresses or the smart page can only ever offer IPv6.
      lanList = lan.lanCandidates(proxyPort)
      publicUrl = directOrigin(directAddress || '::', proxyPort)
      startAddressWatch()
    } else {
      // `auto` must answer on the LAN as well as on loopback; `::` is dual-stack,
      // so one listener covers IPv4 LAN, IPv6 and cloudflared's 127.0.0.1 upstream.
      // A LAN-facing listener reuses the remembered port for the same reason LAN
      // mode does: the phone's link names it, and a random port breaks the QR.
      const host = wantedMode === 'auto' ? '::' : '127.0.0.1'
      try {
        await listen(server, host, wantedMode === 'auto' ? Number(lanPort) || 0 : 0)
      } catch (error) {
        stop('start failed')
        throw error
      }
      proxyPort = server.address().port
      log('remote: proxy on ' + host + ':' + proxyPort)
      if (wantedMode === 'auto') {
        lanList = lan.lanCandidates(proxyPort)
        log('remote: LAN candidates ' + (lanList.map((item) => item.url).join(', ') || '(none)'))
      }
      const args = tunnelArgsFor(proxyPort)
      tunnelArgs = args
      try {
        const launched = await launchTunnel(bin, args)
        if (stopping) {
          try {
            launched.proc.kill()
          } catch (_gone) {}
          stop('start cancelled')
          throw new Error('start cancelled')
        }
        tunnel = launched.proc
        attachTunnelGuard(launched.proc)
        publicUrl = launched.url
      } catch (error) {
        // The proxy is already listening, so a retry only has to rebuild the
        // tunnel. scheduleReconnect owns the 5/15/45 s budget and the panel phase.
        if (String((error && error.message) || error) !== 'start cancelled') {
          scheduleReconnect('cloudflared 启动失败：' + String((error && error.message) || error))
        }
        // The LAN side still works without a tunnel: keep a usable QR instead of
        // telling the user the whole feature failed.
        if (wantedMode === 'auto' && lanList.length > 0) {
          refreshEntry()
          qrData = qrSvg(smartEntry)
          log('remote: tunnel unavailable, LAN-only entry ' + smartEntry)
        } else if (wantedMode === 'auto') {
          lastError = '未发现局域网地址，且隧道不可用'
        }
        return snapshot()
      }
      log('remote: tunnel up ' + publicUrl)
    }
    startedAt = startedAt || Date.now()
    expiresAt = AUTO_STOP_MS > 0 ? startedAt + AUTO_STOP_MS : 0
    if (AUTO_STOP_MS > 0) {
      timer = setTimeout(() => stop('expired'), AUTO_STOP_MS)
      if (timer.unref) timer.unref()
    }
    // One QR: auto/direct6 open the smart entry, which picks a reachable transport
    // on the phone; plain tunnel keeps the direct pairing link it always had.
    refreshEntry()
    const url = smartEntry || publicUrl + '/?p=' + pairing
    // localPort is what tests (and diagnostics) use: it proves the proxy without
    // depending on the tunnel's DNS being resolvable from this machine.
    qrData = qrSvg(url)
    phase = 'connected'
    clearStableTimer()
    failureCount = 0
    reconnectAttempt = 0
    retryExhausted = false
    return snapshot()
  }

  function stop(reason) {
    // Any exit during this function is intentional: the close listener checks
    // `stopping`, so shutdown can never schedule a phantom reconnect.
    stopping = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    clearStableTimer()
    if (addressTimer) {
      clearInterval(addressTimer)
      addressTimer = null
    }
    if (tunnel) {
      const proc = tunnel
      tunnel = null
      try {
        proc.kill()
      } catch (_gone) {}
    }
    const server = proxy
    proxy = null
    if (server) {
      try {
        server.close()
      } catch (_closed) {}
    }
    if (publicUrl) log('remote: stopped (' + (reason || 'user') + ')')
    publicUrl = ''
    pairing = null
    lanList = []
    smartEntry = ''
    expiresAt = 0
    qrData = ''
    startedAt = 0
    lastRequestAt = 0
    pairedAt = 0
    activeMode = ''
    directAddress = ''
    phase = 'idle'
    lastSession = null
    tunnelArgs = []
    tunnelBin = ''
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
    start,
    stop,
    retry,
    // The launcher wires the shared stores on the handle it gets back, so the
    // setters have to travel with `start`/`stop` (main.js calls
    // remote.useUnreadStore(...) — module exports alone are not enough).
    useUnreadStore,
    useLoopStore,
    /** The panel acknowledges the new QR (not the restart itself) here. */
    acknowledgeAddressChange() {
      addressChanged = false
      addressWarning = ''
    },
    state: snapshot,
  }
}

module.exports = {
  createRemote,
  useUnreadStore,
  useLoopStore,
  ensureCloudflared,
  resolveBundledCloudflared,
  bundledCloudflaredCandidates,
  cloudflaredKey,
  // Resilience decisions are exported so a test can drive the exact failure
  // sequence and the exact cookie header without a live tunnel.
  RETRY_DELAYS_MS,
  MAX_RETRIES,
  PAIR_COOKIE_MAX_AGE,
  reconnectPlan,
  shouldAutoResume,
  pairCookieHeader,
  // Build tooling (scripts/prepare-cloudflared.cjs) reuses the URL map and the
  // redirect-following downloader so the two can never drift apart.
  downloadCloudflared: download,
  CLOUDFLARED_URLS: DOWNLOAD_URLS,
  CLOUDFLARED_MIN_BYTES: MIN_CLOUDFLARED_BYTES,
}
