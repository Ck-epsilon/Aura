'use strict'
/**
 * IPv6 direct mode test: detection parsing, URL shape, firewall command
 * construction and failure-reason mapping.
 *
 * The firewall is never executed here: command builders are asserted, and the
 * executor is driven with a fake `run` that returns the UAC-cancel / netsh error
 * codes. `test-ipv6` also exercises the real direct6 proxy on IPv6 loopback when
 * the machine has ::1; that part skips (with a note) on hosts without IPv6.
 *
 * Usage: node scripts/test-ipv6.cjs
 */
const assert = require('node:assert')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

const root = path.join(__dirname, '..')
const ipv6 = require(path.join(root, 'launcher', 'ipv6.js'))
const lan = require(path.join(root, 'launcher', 'lan.js'))
const win32 = require(path.join(root, 'launcher', 'platform', 'win32.js'))
const darwin = require(path.join(root, 'launcher', 'platform', 'darwin.js'))
const { createRemote } = require(path.join(root, 'launcher', 'remote.js'))

const checks = []
const skipped = []

function check(name, fn) {
  try {
    fn()
    checks.push({ name, ok: true })
  } catch (error) {
    checks.push({ name, ok: false, error: String((error && error.message) || error) })
  }
}

async function checkAsync(name, fn) {
  try {
    await fn()
    checks.push({ name, ok: true })
  } catch (error) {
    checks.push({ name, ok: false, error: String((error && error.message) || error) })
  }
}

/* ---- address selection: fake interface table ---- */

const fakeInterfaces = {
  Ethernet: [
    { family: 'IPv4', address: '192.168.1.10', internal: false },
    { family: 'IPv6', address: 'fe80::1234:5678:9abc:def0', internal: false },
    { family: 'IPv6', address: '2001:db8:aa:bb::20', internal: false },
  ],
  'vEthernet (WSL)': [
    { family: 'IPv6', address: 'fd00::1', internal: false },
    { family: 'IPv6', address: '::1', internal: false },
    { family: 'IPv6', address: '2001:db8:cc::5', internal: false },
  ],
  Loopback: [{ family: 'IPv6', address: '::1', internal: true }],
}

check('isGlobalIpv6 excludes link-local, ULA, loopback and multicast', () => {
  assert.strictEqual(ipv6.isGlobalIpv6('2001:db8::1'), true)
  assert.strictEqual(ipv6.isGlobalIpv6('2400:cb00::1'), true)
  assert.strictEqual(ipv6.isGlobalIpv6('fe80::1'), false)
  assert.strictEqual(ipv6.isGlobalIpv6('febf::1'), false)
  assert.strictEqual(ipv6.isGlobalIpv6('fc00::1'), false)
  assert.strictEqual(ipv6.isGlobalIpv6('fd12:3456::1'), false)
  assert.strictEqual(ipv6.isGlobalIpv6('::1'), false)
  assert.strictEqual(ipv6.isGlobalIpv6('::'), false)
  assert.strictEqual(ipv6.isGlobalIpv6('ff02::1'), false)
  assert.strictEqual(ipv6.isGlobalIpv6('fec0::1'), false)
  assert.strictEqual(ipv6.isGlobalIpv6('127.0.0.1'), false)
  assert.strictEqual(ipv6.isGlobalIpv6('not-an-address'), false)
})

check('globalAddresses keeps only non-internal global IPv6 entries', () => {
  assert.deepStrictEqual(ipv6.globalAddresses(fakeInterfaces), [
    { iface: 'Ethernet', address: '2001:db8:aa:bb::20' },
    { iface: 'vEthernet (WSL)', address: '2001:db8:cc::5' },
  ])
})

/* ---- default route parsers: Windows JSON and macOS netstat ---- */

check('win32.parseDefaultRoute reads Get-NetRoute JSON', () => {
  const stdout = JSON.stringify({
    DestinationPrefix: '::/0',
    NextHop: 'fe80::1',
    InterfaceIndex: 12,
    RouteMetric: 0,
  })
  assert.deepStrictEqual(win32.parseDefaultRoute(stdout), { nextHop: 'fe80::1', ifIndex: 12, metric: 0 })
  assert.strictEqual(win32.parseDefaultRoute(''), null)
  assert.strictEqual(win32.parseDefaultRoute('No route'), null)
  assert.strictEqual(
    win32.parseDefaultRoute(JSON.stringify({ DestinationPrefix: '2001:db8::/32', NextHop: 'fe80::1' })),
    null,
  )
})

check('win32.ipv6RouteCommand probes ::/0 with Get-NetRoute', () => {
  const command = win32.ipv6RouteCommand()
  assert.strictEqual(command.file, 'powershell.exe')
  const script = command.args.join(' ')
  assert.ok(script.includes("Get-NetRoute -DestinationPrefix '::/0'"))
  assert.ok(script.includes('ConvertTo-Json'))
})

check('darwin.parseDefaultRoute reads the first netstat default line', () => {
  const stdout = [
    'Routing tables',
    '',
    'Internet6:',
    'Destination                             Gateway                                 Flags         Netif Expire',
    'default                                 fe80::1%en0                             UGcg            en0',
    '::1                                     ::1                                     UHL             lo0',
  ].join('\n')
  const route = darwin.parseDefaultRoute(stdout)
  assert.strictEqual(route.gateway, 'fe80::1%en0')
  assert.strictEqual(route.iface, 'en0')
  assert.strictEqual(darwin.parseDefaultRoute('Internet6:\n::1 ::1 UHL lo0'), null)
})

/* ---- detect(): faked runner, no OS command executed ---- */

checkAsync('detect is supported when a global address and route exist', async () => {
  const calls = []
  const run = async (file, args) => {
    calls.push({ file, args })
    return {
      code: 0,
      stdout: JSON.stringify({ DestinationPrefix: '::/0', NextHop: 'fe80::1', InterfaceIndex: 12 }),
      stderr: '',
      error: '',
    }
  }
  const result = await ipv6.detect({ platform: 'win32', interfaces: fakeInterfaces, run })
  assert.strictEqual(result.supported, true)
  assert.strictEqual(result.reason, '')
  assert.strictEqual(result.addresses.length, 2)
  assert.strictEqual(result.defaultRoute.ifIndex, 12)
  assert.strictEqual(calls.length, 1)
  assert.strictEqual(calls[0].file, 'powershell.exe')
})

checkAsync('detect reports no-global-address without a global IPv6', async () => {
  const result = await ipv6.detect({
    platform: 'win32',
    interfaces: { Ethernet: [{ family: 'IPv6', address: 'fe80::1', internal: false }] },
    run: async () => ({ code: 0, stdout: JSON.stringify({ DestinationPrefix: '::/0' }), stderr: '', error: '' }),
  })
  assert.strictEqual(result.supported, false)
  assert.strictEqual(result.reason, 'no-global-address')
})

checkAsync('detect reports no-default-route when the probe fails', async () => {
  const result = await ipv6.detect({
    platform: 'win32',
    interfaces: fakeInterfaces,
    run: async () => ({ code: 1, stdout: '', stderr: 'The term Get-NetRoute is not recognized', error: '' }),
  })
  assert.strictEqual(result.supported, false)
  assert.strictEqual(result.reason, 'no-default-route')
  assert.strictEqual(ipv6.detectionFailure(result).message, '无 IPv6 默认路由')
})

checkAsync('detect uses netstat on darwin', async () => {
  const calls = []
  const result = await ipv6.detect({
    platform: 'darwin',
    interfaces: fakeInterfaces,
    run: async (file, args) => {
      calls.push({ file, args })
      return {
        code: 0,
        stdout: 'default fe80::1%en0 UGcg en0\n',
        stderr: '',
        error: '',
      }
    },
  })
  assert.strictEqual(result.supported, true)
  assert.strictEqual(result.defaultRoute.iface, 'en0')
  assert.strictEqual(calls[0].file, 'netstat')
  assert.deepStrictEqual(calls[0].args, ['-rn', '-f', 'inet6'])
})

/* ---- URL shape ---- */

check('ipv6Origin formats http://[addr]:port', () => {
  assert.strictEqual(ipv6.ipv6Origin('2001:db8::1', 8123), 'http://[2001:db8::1]:8123')
  assert.strictEqual(ipv6.ipv6Origin('2001:db8::1', 80), 'http://[2001:db8::1]:80')
  // Zone ids never belong in a URL; a bracketed input is normalized.
  assert.strictEqual(ipv6.ipv6Origin('[2001:db8::1%12]', 9), 'http://[2001:db8::1]:9')
})

check('smart page inline script parses', () => {
  const html = lan.smartPage({
    candidates: [{ kind: 'lan', label: '局域网', url: 'http://192.168.1.2:1234', priority: 30 }],
    pair: 'p',
  })
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)
  assert.ok(script, 'smart page script missing')
  assert.doesNotThrow(() => new Function(script[1]))
})

/* ---- firewall command construction: asserted, never executed ---- */

const APP_WITH_SPACES = 'C:\\Program Files\\AuraFolio\\AuraFolio.exe'

check('win32 firewall plan is one program-scoped TCP rule', () => {
  const plan = win32.ipv6FirewallPlan(APP_WITH_SPACES)
  assert.strictEqual(plan.mode, 'auto')
  assert.strictEqual(plan.rule, 'AuraFolio IPv6')
  assert.deepStrictEqual(plan.add.args, [
    'advfirewall',
    'firewall',
    'add',
    'rule',
    'name=AuraFolio IPv6',
    'dir=in',
    'action=allow',
    'program=' + APP_WITH_SPACES,
    'protocol=TCP',
  ])
  assert.deepStrictEqual(plan.remove.args, [
    'advfirewall',
    'firewall',
    'delete',
    'rule',
    'name=AuraFolio IPv6',
  ])
  // Program-scoped, not a global port: no localport/remoteport token may appear.
  const tokens = plan.add.args.join(' ').toLowerCase()
  assert.ok(!tokens.includes('localport'))
  assert.ok(!tokens.includes('remoteport'))
  assert.strictEqual(plan.add.file, 'netsh.exe')
})

check('win32 elevation runs remove+add in one UAC prompt', () => {
  const plan = win32.ipv6FirewallPlan(APP_WITH_SPACES)
  assert.strictEqual(plan.allow.file, 'powershell.exe')
  const elevation = plan.allow.args[plan.allow.args.length - 1]
  assert.ok(elevation.includes('Start-Process'))
  assert.ok(elevation.includes('-Verb RunAs'))
  assert.ok(elevation.includes('-Wait'))
  const match = /-EncodedCommand','([^']+)'/.exec(elevation)
  assert.ok(match, 'encoded command missing')
  const script = Buffer.from(match[1], 'base64').toString('utf16le')
  assert.ok(
    script.includes(
      "& netsh.exe @('advfirewall','firewall','delete','rule','name=AuraFolio IPv6')",
    ),
  )
  assert.ok(
    script.includes(
      "& netsh.exe @('advfirewall','firewall','add','rule','name=AuraFolio IPv6','dir=in','action=allow','program=C:\\Program Files\\AuraFolio\\AuraFolio.exe','protocol=TCP')",
    ),
  )
  assert.ok(script.trim().endsWith('exit $LASTEXITCODE'))
  const revokeElevation = plan.revoke.args[plan.revoke.args.length - 1]
  const revokeScript = Buffer.from(/-EncodedCommand','([^']+)'/.exec(revokeElevation)[1], 'base64').toString('utf16le')
  assert.ok(revokeScript.includes("& netsh.exe @('advfirewall','firewall','delete','rule','name=AuraFolio IPv6')"))
  assert.ok(!revokeScript.includes("'add'"))
})

check('darwin firewall plan stays manual', () => {
  const plan = darwin.ipv6FirewallPlan()
  assert.strictEqual(plan.mode, 'manual')
  assert.strictEqual(plan.allow, null)
  assert.strictEqual(plan.revoke, null)
  assert.ok(plan.note.includes('macOS'))
})

checkAsync('applyFirewall maps UAC cancel and netsh failure without executing netsh', async () => {
  const plan = win32.ipv6FirewallPlan(APP_WITH_SPACES)
  const calls = []
  const run = async (file, args, options) => {
    calls.push({ file, args, options })
    return { code: 1223, stdout: '', stderr: '', error: '' }
  }
  const canceled = await ipv6.applyFirewall(plan, { run })
  assert.strictEqual(canceled.ok, false)
  assert.strictEqual(canceled.code, 'uac-cancelled')
  assert.ok(ipv6.firewallFailure(canceled).message.includes('UAC'))
  assert.strictEqual(calls.length, 1)
  assert.strictEqual(calls[0].file, 'powershell.exe')

  const failed = await ipv6.applyFirewall(plan, {
    run: async () => ({ code: 5, stdout: '', stderr: 'Access is denied.', error: '' }),
  })
  assert.strictEqual(failed.code, 'firewall-failed')
  assert.ok(ipv6.firewallFailure(failed).message.includes('Access is denied'))

  const manual = await ipv6.applyFirewall({ mode: 'manual', note: '请手动放行' }, { run })
  assert.strictEqual(manual.code, 'manual')
  assert.strictEqual(manual.message, '请手动放行')
})

/* ---- failure reasons and the 60-second verdict ---- */

check('timeout exposes exactly the three candidate reasons', () => {
  const reasons = ipv6.timeoutReasons()
  assert.strictEqual(reasons.length, 3)
  assert.deepStrictEqual(
    reasons.map((item) => item.code),
    ['router-isp', 'phone-no-ipv6', 'firewall-blocked'],
  )
  for (const reason of reasons) {
    assert.ok(reason.title && reason.hint)
  }
})

check('evaluateTest: waiting -> verified on a paired request, timeout otherwise', () => {
  assert.deepStrictEqual(ipv6.evaluateTest({}), { phase: 'idle' })
  const waiting = ipv6.evaluateTest({ startedAt: 1000, now: 2000 })
  assert.strictEqual(waiting.phase, 'waiting')
  assert.strictEqual(waiting.remainingMs, ipv6.TEST_TIMEOUT_MS - 1000)
  const verified = ipv6.evaluateTest({ startedAt: 1000, pairedAt: 1500, now: 2000 })
  assert.strictEqual(verified.phase, 'verified')
  const late = ipv6.evaluateTest({ startedAt: 1000, now: 1000 + ipv6.TEST_TIMEOUT_MS })
  assert.strictEqual(late.phase, 'timeout')
})

/* ---- direct6 proxy on IPv6 loopback (integration; skippable without ::1) ---- */

function mockDsh() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://local')
    const cookie = String(req.headers.cookie || '')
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
}

function get(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }))
    })
    req.on('error', reject)
    req.setTimeout(10000, () => req.destroy(new Error('timeout')))
  })
}

async function testDirect6Proxy() {
  const mock = mockDsh()
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
  const upstreamPort = mock.address().port
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-ipv6-'))
  const previousTunnelCmd = process.env.AURAFOLIO_TUNNEL_CMD
  // A missing binary is deliberate: if direct6 ever spawns cloudflared, start()
  // fails with ENOENT and this check fails instead of silently passing.
  process.env.AURAFOLIO_TUNNEL_CMD = path.join(userData, 'no-cloudflared-here')
  const remote = createRemote({ userData, log: () => {} })
  try {
    let info
    try {
      info = await remote.start({
        port: upstreamPort,
        token: 'T',
        mode: 'direct6',
        address: '2001:db8::1',
        bindAddress: '::1',
      })
    } catch (error) {
      if (['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENETUNREACH'].includes(error.code)) {
        skipped.push('direct6 proxy on ::1 (no IPv6 loopback on this host)')
        return
      }
      throw error
    }
    assert.strictEqual(info.mode, 'direct6')
    assert.strictEqual(info.address, '2001:db8::1')
    const match = /^http:\/\/\[2001:db8::1\]:(\d+)\/__aura\/smart\?p=([0-9a-f]+)$/.exec(info.url)
    assert.ok(match, 'unexpected direct6 URL: ' + info.url)
    assert.strictEqual(Number(match[1]), info.localPort)
    const smart = await get('http://[::1]:' + info.localPort + '/__aura/smart?p=' + match[2])
    assert.strictEqual(smart.status, 200)
    assert.ok(smart.body.includes('/__aura/claim'))
    const claim = await get('http://[::1]:' + info.localPort + '/__aura/claim?p=' + match[2])
    assert.strictEqual(claim.status, 303)
    const cookie = [].concat(claim.headers['set-cookie'] || []).map((item) => String(item).split(';')[0]).join('; ')
    const app = await get('http://[::1]:' + info.localPort + '/', { cookie })
    assert.strictEqual(app.status, 200)
    assert.ok(app.body.includes('app ok'))
    const state = remote.state()
    assert.strictEqual(state.mode, 'direct6')
    assert.strictEqual(state.active, true)
    assert.ok(state.pairedAt > 0, 'pairedAt was not stamped by the first paired request')
    assert.strictEqual(state.address, '2001:db8::1')
    assert.ok(state.url.endsWith('/__aura/smart?p=' + match[2]))
  } finally {
    remote.stop('test done')
    mock.close()
    if (previousTunnelCmd === undefined) delete process.env.AURAFOLIO_TUNNEL_CMD
    else process.env.AURAFOLIO_TUNNEL_CMD = previousTunnelCmd
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

async function main() {
  await checkAsync('direct6 proxy skips cloudflared and verifies the paired request', testDirect6Proxy)

  const failed = checks.filter((item) => !item.ok)
  console.log(JSON.stringify({ pass: failed.length === 0, checks, skipped }, null, 2))
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.log(JSON.stringify({ pass: false, error: String((error && error.message) || error) }))
  process.exit(1)
})
