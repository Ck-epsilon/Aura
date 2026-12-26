/*
 * Optional browser smoke for the single-QR entry (not part of CI).
 * It uses the real smart-page.js in headless Chrome with local HTTP servers
 * standing in for the LAN and tunnel origins. The LAN server is stopped before
 * the second navigation, matching "leave Wi-Fi, reload the same stable URL".
 *
 * Run: node scripts/test-remote-single-entry-browser.cjs
 * Set CHROME_PATH if Chrome is not in the default Windows location.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const smartSource = fs.readFileSync(
  path.join(root, 'folio-desktop/src-tauri/src/remote/smart-page.js'),
  'utf8',
)
const chrome =
  process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
assert.ok(fs.existsSync(chrome), 'Chrome not found; set CHROME_PATH')

const pair = '0123456789abcdef0123456789abcdef0123'
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-single-entry-browser-'))
const events = []
let lanPort
let tunnelPort

function smartHtml(origin) {
  const candidates = [
    { kind: 'lan', label: '局域网 · 测试', url: `http://127.0.0.1:${lanPort}`, priority: 30 },
    { kind: 'tunnel', label: '公网隧道', url: `http://127.0.0.1:${tunnelPort}`, priority: 1 },
  ]
  return (
    '<!doctype html><meta charset="utf-8"><div id="hint"></div><ul>' +
    candidates
      .map((item) => `<li data-url="${item.url}"><span class="state"></span></li>`)
      .join('') +
    `</ul><script>window.__AURA_SMART_CONFIG__=${JSON.stringify({ pair, candidates })};</script><script>${smartSource}</script>`
  )
}

function server(label) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    events.push(`${label} ${url.pathname}${url.search}`)
    if (url.pathname === '/__aura/ping') {
      res.writeHead(204)
      res.end()
      return
    }
    if (url.pathname === '/__aura/smart') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(smartHtml(url.origin))
      return
    }
    if (url.pathname === '/__aura/claim') {
      if (url.searchParams.get('p') !== pair) {
        res.writeHead(403)
        res.end('wrong pair')
        return
      }
      res.writeHead(303, {
        location: '/',
        'set-cookie': 'sid=smoke; Path=/; Max-Age=3600; HttpOnly',
      })
      res.end()
      return
    }
    if (url.pathname === '/') {
      if (!String(req.headers.cookie || '').includes('sid=smoke')) {
        res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' })
        res.end('missing session cookie')
        return
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(`<!doctype html><meta charset="utf-8"><body><h1>app via ${label}</h1></body>`)
      return
    }
    res.writeHead(404)
    res.end('missing')
  })
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}

function chromeDump(url) {
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--disable-background-networking',
    '--user-data-dir=' + profile,
    '--virtual-time-budget=4000',
    '--dump-dom',
    url,
  ]
  return new Promise((resolve) => {
    const child = spawn(chrome, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const timer = setTimeout(() => {
      child.kill()
      resolve({ status: null, stdout, stderr: stderr + '\nTIMEOUT' })
    }, 30000)
    child.on('close', (status) => {
      clearTimeout(timer)
      resolve({ status, stdout, stderr })
    })
  })
}

async function main() {
  const lanServer = server('lan')
  const tunnelServer = server('tunnel')
  try {
    lanPort = await listen(lanServer)
    tunnelPort = await listen(tunnelServer)
    const tunnelOrigin = `http://127.0.0.1:${tunnelPort}`
    const first = await chromeDump(`${tunnelOrigin}/__aura/smart?p=${pair}`)
    assert.equal(first.status, 0, first.stderr)
    assert.ok(first.stdout.includes('app via tunnel'), 'smart page did not reach the authenticated tunnel app')
    assert.ok(!first.stdout.includes('app via lan'), 'smart page landed on the LAN origin')

    // The phone leaves the LAN: stop that candidate, reload the authenticated
    // app root in the same browser profile, and keep only the stable URL.
    await new Promise((resolve) => lanServer.close(resolve))
    const second = await chromeDump(`${tunnelOrigin}/`)
    assert.equal(second.status, 0, second.stderr)
    assert.ok(second.stdout.includes('app via tunnel'), 'stable tunnel app did not reload after LAN was gone')
    assert.ok(events.some((line) => line.startsWith('lan /__aura/ping')))
    assert.ok(events.some((line) => line.startsWith('tunnel /__aura/claim')))
    console.log('PASS  headless Chrome chose the stable tunnel, redeemed the claim, and reached the authenticated tunnel app')
    console.log('PASS  same tunnel app root reloaded with its session cookie after the LAN candidate was stopped')
  } finally {
    try { lanServer.close() } catch (_) {}
    try { tunnelServer.close() } catch (_) {}
    fs.rmSync(profile, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error('FAIL ', error && error.message ? error.message : error)
  process.exitCode = 1
})
