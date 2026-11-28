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
const path = require('node:path')
const { ipv6Origin } = require('./ipv6')

const TUNNEL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i
// 0 = no automatic expiry: the tunnel lives until the user stops it or the app
// quits. A hard 30-minute cap raced the user; set AURAFOLIO_REMOTE_TTL_MS to cap it.
const AUTO_STOP_MS = Math.max(0, Number(process.env.AURAFOLIO_REMOTE_TTL_MS || 0) || 0)
const MAX_COOKIE_AGE = 30 * 24 * 60 * 60
const TUNNEL_TIMEOUT_MS = 45000
// cloudflared is ~35 MB; anything much smaller is a partial download that Windows
// would let us keep (and then fail to spawn with EBUSY).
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
  if (!complete(tmp)) {
    const size = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0
    try {
      fs.unlinkSync(tmp)
    } catch (_cleanupFailed) {}
    throw new Error('cloudflared download is incomplete (' + size + ' bytes)')
  }
  if (platform === 'darwin') {
    await new Promise((resolve, reject) => {
      const tar = spawn('tar', ['-xzf', tmp, '-C', path.dirname(bin)], { stdio: 'ignore' })
      tar.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('tar failed'))))
      tar.on('error', reject)
    })
    fs.chmodSync(bin, 0o755)
    try {
      fs.unlinkSync(tmp)
    } catch (_cleanupFailed) {}
  } else {
    fs.renameSync(tmp, bin)
  }
  say('remote: cloudflared ready')
  return bin
}

function createRemote({
  userData,
  log,
  resourcesPath = process.resourcesPath,
  appDir = __dirname,
  platform = process.platform,
  arch = process.arch,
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
  // A tunnel with no visible activity is indistinguishable from a dead one; the
  // panel reports this instead of making the user guess.
  let lastRequestAt = 0
  // First request that carried the pairing code. The IPv6 self-test uses it as
  // the success signal: it proves the phone reached this proxy, not that the
  // tunnel's DNS resolved.
  let pairedAt = 0
  let lastError = ''

  /**
   * dsh thinks it is serving 127.0.0.1, so its redirects and cookie domains point
   * there. Left alone, the phone would loop: every request re-authenticates, the
   * cookie is rejected for the tunnel host, and the same redirect comes again.
   */
  function rewriteUpstreamHeaders(headers, port) {
    const out = { ...headers }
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
                  res.writeHead(again.statusCode || 502, rewriteUpstreamHeaders(again.headers, upstreamPort))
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

  function upgrade(req, socket, head, upstreamPort, token) {
    const headers = { ...req.headers }
    headers.host = '127.0.0.1:' + upstreamPort
    headers.origin = 'http://127.0.0.1:' + upstreamPort
    const upstream = net.connect(upstreamPort, '127.0.0.1', () => {
      const lines = [req.method + ' ' + withToken(req.url, token) + ' HTTP/1.1']
      for (const [name, value] of Object.entries(headers)) lines.push(name + ': ' + value)
      upstream.write(lines.join('\r\n') + '\r\n\r\n')
      if (head && head.length > 0) upstream.write(head)
      socket.pipe(upstream)
      upstream.pipe(socket)
    })
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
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

  /** Start proxy + tunnel; resolves once the public URL and the QR are ready. */
  /**
   * Start the local proxy. Tunnel mode puts cloudflared in front of it; direct6
   * makes the proxy itself the public face on `::` and never touches cloudflared.
   */
  async function start({ port, token, mode = 'tunnel', address = '', bindAddress = '' } = {}) {
    const wantedMode = mode === 'direct6' ? 'direct6' : 'tunnel'
    const reusable =
      publicUrl &&
      (expiresAt === 0 || Date.now() < expiresAt) &&
      activeMode === wantedMode &&
      (wantedMode !== 'direct6' || !address || address === directAddress)
    if (reusable) {
      qrData = qrSvg(publicUrl + '/?p=' + pairing)
      return {
        url: publicUrl + '/?p=' + pairing,
        qr: qrData,
        expiresAt,
        startedAt,
        mode: activeMode,
        address: directAddress,
        localPort: proxy ? proxy.address().port : 0,
      }
    }
    // A failed earlier attempt can leave a proxy listening (start() throws after
    // binding, e.g. on tunnel timeout); a second start would leak it forever.
    if (proxy || tunnel) stop('restart')
    await assertContract(port)
    pairing = crypto.randomBytes(18).toString('hex')
    pairedAt = 0
    lastError = ''
    activeMode = wantedMode
    directAddress = wantedMode === 'direct6' ? String(address || '') : ''
    // Test hook: a fake tunnel that only prints a URL lets the proxy be exercised
    // without cloudflared (Cloudflare rate-limits quick tunnels from time to time).
    const override = process.env.AURAFOLIO_TUNNEL_CMD || ''
    let bin = ''
    if (wantedMode === 'tunnel') {
      bin =
        override !== ''
          ? override
          : await ensureCloudflared({ userData, log, resourcesPath, appDir, platform, arch })
    }
    proxy = http.createServer((req, res) => {
      const cookie = cookieOf(req.headers.cookie)
      const requestUrl = new URL(req.url, 'http://local')
      if (sameSecret(cookie.auraf_pair, pairing)) {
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
            const byName = new Map()
            for (const item of page.cookies) {
              const name = String(item).split('=')[0].trim()
              byName.set(name, String(item).replace(/;\s*Domain=[^;]+/gi, ''))
            }
            const cookies = [...byName.values()]
            const age = expiresAt > 0 ? Math.max(60, Math.floor((expiresAt - Date.now()) / 1000)) : MAX_COOKIE_AGE
            cookies.push('auraf_pair=' + pairing + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + age)
            headers['set-cookie'] = cookies
            res.writeHead(page.status, headers)
            res.end(page.body)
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
    proxy.on('upgrade', (req, socket, head) => {
      const cookie = cookieOf(req.headers.cookie)
      if (!sameSecret(cookie.auraf_pair, pairing)) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
        return
      }
      upgrade(req, socket, head, port, '')
    })
    let proxyPort = 0
    if (wantedMode === 'direct6') {
      // `::` listens on every IPv6 address of the machine, so a rotating privacy
      // address does not invalidate the listener; the URL still names one address.
      const host = bindAddress || '::'
      try {
        await new Promise((resolve, reject) => {
          const onError = (error) => reject(error)
          proxy.once('error', onError)
          proxy.listen(0, host, () => {
            proxy.removeListener('error', onError)
            resolve()
          })
        })
      } catch (error) {
        stop('start failed')
        throw error
      }
      proxyPort = proxy.address().port
      log('remote: IPv6 proxy on [' + host + ']:' + proxyPort + ' for ' + (directAddress || '(address pending)'))
      publicUrl = ipv6Origin(directAddress || '::', proxyPort)
    } else {
      await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
      proxyPort = proxy.address().port
      log('remote: proxy on 127.0.0.1:' + proxyPort)
      tunnel = await new Promise((resolve, reject) => {
        let attempt = 0
        const launch = () => {
          const args =
            override !== ''
              ? process.env.AURAFOLIO_TUNNEL_ARGS
                ? JSON.parse(process.env.AURAFOLIO_TUNNEL_ARGS)
                : []
              : ['tunnel', '--url', 'http://127.0.0.1:' + proxyPort, '--no-autoupdate']
          const proc = spawn(bin, args, {
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
          })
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
      // A tunnel that dies after start-up must not leave the panel claiming it is up.
      tunnel.once('exit', (code) => {
        if (!publicUrl) return
        lastError = 'cloudflared 已退出（code ' + code + '）'
        log('remote: ' + lastError)
        stop('tunnel exited')
      })
      publicUrl = await new Promise((resolve, reject) => {
        let buffer = ''
        const timerId = setTimeout(() => reject(new Error('tunnel did not report a URL')), TUNNEL_TIMEOUT_MS)
        const onData = (chunk) => {
          buffer += String(chunk)
          const match = TUNNEL_PATTERN.exec(buffer)
          if (match) {
            clearTimeout(timerId)
            resolve(match[0])
          }
        }
        tunnel.stdout.on('data', onData)
        tunnel.stderr.on('data', onData)
        tunnel.on('exit', (code) => {
          clearTimeout(timerId)
          reject(new Error('cloudflared exited with ' + code))
        })
      }).catch((error) => {
        stop('start failed')
        throw error
      })
      log('remote: tunnel up ' + publicUrl)
    }
    startedAt = Date.now()
    expiresAt = AUTO_STOP_MS > 0 ? startedAt + AUTO_STOP_MS : 0
    if (AUTO_STOP_MS > 0) timer = setTimeout(() => stop('expired'), AUTO_STOP_MS)
    const url = publicUrl + '/?p=' + pairing
    // localPort is what tests (and diagnostics) use: it proves the proxy without
    // depending on the tunnel's DNS being resolvable from this machine.
    qrData = qrSvg(url)
    return { url, localPort: proxyPort, qr: qrData, expiresAt, startedAt, mode: wantedMode, address: directAddress }
  }

  function stop(reason) {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (tunnel) {
      try {
        tunnel.kill()
      } catch (_gone) {}
      tunnel = null
    }
    if (proxy) {
      try {
        proxy.close()
      } catch (_closed) {}
      proxy = null
    }
    if (publicUrl) log('remote: stopped (' + (reason || 'user') + ')')
    publicUrl = ''
    pairing = null
    expiresAt = 0
    qrData = ''
    startedAt = 0
    lastRequestAt = 0
    pairedAt = 0
    activeMode = ''
    directAddress = ''
  }

  return {
    start,
    stop,
    state: () => ({
      active: Boolean(publicUrl),
      mode: publicUrl ? activeMode : '',
      address: publicUrl && activeMode === 'direct6' ? directAddress : '',
      url: publicUrl ? publicUrl + '/?p=' + pairing : '',
      qr: publicUrl ? qrData : '',
      expiresAt,
      startedAt,
      lastRequestAt,
      pairedAt,
      lastError,
    }),
  }
}

module.exports = {
  createRemote,
  ensureCloudflared,
  resolveBundledCloudflared,
  bundledCloudflaredCandidates,
  cloudflaredKey,
  // Build tooling (scripts/prepare-cloudflared.cjs) reuses the URL map and the
  // redirect-following downloader so the two can never drift apart.
  downloadCloudflared: download,
  CLOUDFLARED_URLS: DOWNLOAD_URLS,
  CLOUDFLARED_MIN_BYTES: MIN_CLOUDFLARED_BYTES,
}
