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

const TUNNEL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i
const PAIR_TTL_MS = 30 * 60 * 1000
const TUNNEL_TIMEOUT_MS = 45000
const DOWNLOAD_URLS = {
  win32: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe',
  darwin: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-amd64.tgz',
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
        res.pipe(file)
        file.on('finish', () => file.close(() => resolve(dest)))
        file.on('error', reject)
      })
      .on('error', reject)
  })
}

function createRemote({ userData, log }) {
  let proxy = null
  let tunnel = null
  let pairing = null
  let expiresAt = 0
  let timer = null
  let publicUrl = ''

  function cloudflaredPath() {
    const dir = path.join(userData, 'tools')
    fs.mkdirSync(dir, { recursive: true })
    return path.join(dir, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared')
  }

  async function ensureCloudflared() {
    const bin = cloudflaredPath()
    if (fs.existsSync(bin)) return bin
    const url = DOWNLOAD_URLS[process.platform]
    if (!url) throw new Error('no cloudflared build for ' + process.platform)
    log('remote: downloading cloudflared')
    const archive = bin + (process.platform === 'darwin' ? '.tgz' : '')
    await download(url, archive)
    if (process.platform === 'darwin') {
      await new Promise((resolve, reject) => {
        const tar = spawn('tar', ['-xzf', archive, '-C', path.dirname(bin)], { stdio: 'ignore' })
        tar.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('tar failed'))))
        tar.on('error', reject)
      })
      fs.chmodSync(bin, 0o755)
    }
    log('remote: cloudflared ready')
    return bin
  }

  function forward(req, res, upstreamPort, token) {
    const headers = { ...req.headers }
    headers.host = '127.0.0.1:' + upstreamPort
    headers.origin = 'http://127.0.0.1:' + upstreamPort
    const upstream = http.request(
      {
        host: '127.0.0.1',
        port: upstreamPort,
        method: req.method,
        path: withToken(req.url, token),
        headers,
      },
      (answer) => {
        res.writeHead(answer.statusCode || 502, answer.headers)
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

  /** Start proxy + tunnel; resolves once the public URL and the QR are ready. */
  async function start({ port, token }) {
    if (publicUrl && Date.now() < expiresAt) {
      return { url: publicUrl + '/?p=' + pairing, qr: qrSvg(publicUrl + '/?p=' + pairing), expiresAt }
    }
    pairing = crypto.randomBytes(18).toString('hex')
    const bin = await ensureCloudflared()
    proxy = http.createServer((req, res) => {
      const cookie = cookieOf(req.headers.cookie)
      const requestUrl = new URL(req.url, 'http://local')
      if (cookie.auraf_pair === pairing) {
        forward(req, res, port, token)
        return
      }
      if (requestUrl.searchParams.get('p') === pairing) {
        res.writeHead(302, {
          'set-cookie':
            'auraf_pair=' + pairing + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + Math.floor(PAIR_TTL_MS / 1000),
          location: requestUrl.pathname === '/' ? '/' : requestUrl.pathname,
        })
        res.end()
        return
      }
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('需要 AuraFolio 生成的配对链接（扫二维码）。')
    })
    proxy.on('upgrade', (req, socket, head) => {
      const cookie = cookieOf(req.headers.cookie)
      if (cookie.auraf_pair !== pairing) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
        return
      }
      upgrade(req, socket, head, port, token)
    })
    await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
    const proxyPort = proxy.address().port
    log('remote: proxy on 127.0.0.1:' + proxyPort)

    tunnel = spawn(bin, ['tunnel', '--url', 'http://127.0.0.1:' + proxyPort, '--no-autoupdate'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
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
    })
    log('remote: tunnel up ' + publicUrl)
    expiresAt = Date.now() + PAIR_TTL_MS
    timer = setTimeout(() => stop('expired'), PAIR_TTL_MS)
    const url = publicUrl + '/?p=' + pairing
    // localPort is what tests (and diagnostics) use: it proves the proxy without
    // depending on the tunnel's DNS being resolvable from this machine.
    return { url, localPort: proxyPort, qr: qrSvg(url), expiresAt }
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
  }

  return {
    start,
    stop,
    state: () => ({ url: publicUrl && Date.now() < expiresAt ? publicUrl + '/?p=' + pairing : '', expiresAt }),
  }
}

module.exports = { createRemote }
