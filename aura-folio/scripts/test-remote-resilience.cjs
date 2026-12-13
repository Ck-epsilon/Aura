'use strict'
/**
 * Resilience test for phone access, without a real tunnel.
 *
 * Covered, in the same order the product depends on them:
 *   1. guard decisions: failure 1/2/3 -> 5 s / 15 s / 45 s, failure 4 -> give up;
 *   2. auto-resume conditions from the persisted remotePref + remoteMode;
 *   3. pairing cookie sliding renewal (initial + every paired response);
 *   4. stable-only IPv6 address preference (Random is never chosen) and the
 *      rotation decision (keep / rebind / vanished / no-stable-address);
 *   5. a fake timer drives the real watcher: old address disappears -> new
 *      stable address in the URL, addressChanged + old/new exposed;
 *   6. a real guard loop: a fake cloudflared exits after printing a URL and the
 *      retry budget is exhausted with phase disconnected.
 *
 * Usage: node scripts/test-remote-resilience.cjs
 */
const assert = require('node:assert')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

const root = path.join(__dirname, '..')
const remote = require(path.join(root, 'launcher', 'remote.js'))
const ipv6 = require(path.join(root, 'launcher', 'ipv6.js'))

const checks = []
const pending = []
function check(name, fn) {
  try {
    const result = fn()
    if (result && typeof result.then === 'function') {
      pending.push(
        result.then(
          () => checks.push({ name, ok: true }),
          (error) => checks.push({ name, ok: false, error: String((error && error.message) || error) }),
        ),
      )
      return
    }
    checks.push({ name, ok: true })
  } catch (error) {
    checks.push({ name, ok: false, error: String((error && error.message) || error) })
  }
}

async function checkAsync(name, fn) {
  const promise = (async () => {
    try {
      await fn()
      checks.push({ name, ok: true })
    } catch (error) {
      checks.push({ name, ok: false, error: String((error && error.message) || error) })
    }
  })()
  pending.push(promise)
  return promise
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(predicate, timeoutMs, stepMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await delay(stepMs || 20)
  }
  return false
}

/* ---- 1. guard decisions ---- */

check('retry delays are 5 s / 15 s / 45 s', () => {
  assert.deepStrictEqual(remote.RETRY_DELAYS_MS, [5000, 15000, 45000])
})

check('failure sequence maps to three retries and then exhaustion', () => {
  assert.deepStrictEqual(remote.reconnectPlan({ failures: 1 }), {
    action: 'retry',
    delayMs: 5000,
    attempt: 1,
    failures: 1,
  })
  assert.deepStrictEqual(remote.reconnectPlan({ failures: 2 }), {
    action: 'retry',
    delayMs: 15000,
    attempt: 2,
    failures: 2,
  })
  assert.deepStrictEqual(remote.reconnectPlan({ failures: 3 }), {
    action: 'retry',
    delayMs: 45000,
    attempt: 3,
    failures: 3,
  })
  assert.strictEqual(remote.reconnectPlan({ failures: 4 }).action, 'exhausted')
  assert.strictEqual(remote.reconnectPlan({ failures: 4 }).attempt, 3)
  assert.strictEqual(remote.reconnectPlan({ failures: 0 }).action, 'none')
})

/* ---- 2. auto-resume conditions ---- */

check('auto-resume requires remotePref + a recorded mode', () => {
  assert.strictEqual(remote.shouldAutoResume({ remotePref: true, remoteMode: 'tunnel' }), true)
  assert.strictEqual(remote.shouldAutoResume({ remotePref: true, remoteMode: 'direct6' }), true)
  // Older state files only had the direct6 flag.
  assert.strictEqual(remote.shouldAutoResume({ remotePref: true, direct6: true }), true)
  assert.strictEqual(remote.shouldAutoResume({ remotePref: false, remoteMode: 'tunnel' }), false)
  assert.strictEqual(remote.shouldAutoResume({ remotePref: true }), false)
  assert.strictEqual(remote.shouldAutoResume({ remotePref: true, remoteMode: 'bogus' }), false)
  assert.strictEqual(remote.shouldAutoResume(null), false)
})

/* ---- 3. cookie renewal header ---- */

check('pairing cookie is a one-year sliding credential', () => {
  const header = remote.pairCookieHeader('secret')
  assert.ok(header.includes('auraf_pair=secret'))
  assert.ok(header.includes('Max-Age=31536000'))
  assert.ok(header.includes('Path=/'))
  assert.ok(header.includes('HttpOnly'))
  assert.ok(header.includes('SameSite=Lax'))
  assert.strictEqual(remote.PAIR_COOKIE_MAX_AGE, 31536000)
  assert.ok(remote.pairCookieHeader('s', 60).includes('Max-Age=60'))
})

/* ---- 4. stable-only address preference + rotation ---- */

const STABLE = {
  iface: 'Ethernet',
  address: '2408:8207:1038:7710:1967:215:1c00:66d',
  suffixOrigin: 'LinkLayerAddress',
  prefixOrigin: 'RouterAdvertisement',
  state: 'Preferred',
  skipAsSource: false,
}
const STABLE_DHCP = {
  iface: 'Ethernet',
  address: '2408:8207:1038:7710:aaaa:bbbb:cccc:dddd',
  suffixOrigin: 'Dhcp',
  prefixOrigin: 'Dhcp',
  state: 'Preferred',
  skipAsSource: false,
}
const RANDOM = {
  iface: 'Ethernet',
  address: '2408:8207:1038:7710:1111:2222:3333:4444',
  suffixOrigin: 'Random',
  prefixOrigin: 'RouterAdvertisement',
  state: 'Preferred',
  skipAsSource: false,
}
const RANDOM_ONLY = {
  iface: 'Wi-Fi',
  address: '2408:8207:1038:7710:9999:8888:7777:6666',
  suffixOrigin: 'Random',
  prefixOrigin: 'RouterAdvertisement',
  state: 'Preferred',
  skipAsSource: false,
}

check('stable address wins over a temporary/random one', () => {
  const choice = ipv6.chooseAddress([RANDOM, STABLE])
  assert.ok(choice.chosen)
  assert.strictEqual(choice.chosen.address, STABLE.address)
  assert.strictEqual(choice.chosen.originLabel, 'EUI-64')
  assert.strictEqual(choice.temporary, false)
  assert.strictEqual(choice.available, true)
})

check('DHCP stable address is accepted', () => {
  const choice = ipv6.chooseAddress([RANDOM, STABLE_DHCP])
  assert.strictEqual(choice.chosen.address, STABLE_DHCP.address)
  assert.strictEqual(choice.chosen.originLabel, 'DHCP')
})

check('stable-only input chooses the stable address', () => {
  const choice = ipv6.chooseAddress([STABLE])
  assert.strictEqual(choice.chosen.address, STABLE.address)
  assert.strictEqual(choice.available, true)
  assert.strictEqual(choice.stableCount, 1)
})

check('only random addresses -> no-stable-address, never a fallback', () => {
  const choice = ipv6.chooseAddress([RANDOM_ONLY, RANDOM])
  assert.strictEqual(choice.chosen, null)
  assert.strictEqual(choice.available, false)
  assert.strictEqual(choice.stableCount, 0)
  assert.ok(/no-stable-address/.test(choice.reason))
})

check('metadata missing fails closed on Windows', () => {
  const missing = { iface: 'Ethernet', address: STABLE.address, metadataMissing: true }
  const choice = ipv6.chooseAddress([missing])
  assert.strictEqual(choice.chosen, null)
  assert.strictEqual(choice.available, false)
})

check('rotation: a still-present stable address is kept (no churn)', () => {
  const decision = ipv6.rotationDecision({ current: STABLE.address, addresses: [STABLE, STABLE_DHCP] })
  assert.strictEqual(decision.action, 'keep')
  assert.strictEqual(decision.address, STABLE.address)
})

check('rotation: a vanished stable address rebinds to the new stable one', () => {
  const newStable = { ...STABLE, address: '2408:8207:1038:7710:feed:face:0001:0002' }
  const decision = ipv6.rotationDecision({ current: STABLE.address, addresses: [newStable, RANDOM] })
  assert.strictEqual(decision.action, 'rebind')
  assert.strictEqual(decision.address, newStable.address)
  assert.strictEqual(decision.temporary, false)
})

check('rotation: temporary current is replaced by a stable address', () => {
  const decision = ipv6.rotationDecision({ current: RANDOM.address, addresses: [RANDOM, STABLE] })
  assert.strictEqual(decision.action, 'rebind')
  assert.strictEqual(decision.address, STABLE.address)
})

check('rotation: only temporary addresses -> unavailable (no-stable-address)', () => {
  const decision = ipv6.rotationDecision({ current: RANDOM.address, addresses: [RANDOM_ONLY] })
  assert.strictEqual(decision.action, 'unavailable')
  assert.ok(/no-stable-address/.test(decision.reason))
})

check('rotation: no addresses at all -> vanished', () => {
  const decision = ipv6.rotationDecision({ current: STABLE.address, addresses: [] })
  assert.strictEqual(decision.action, 'vanished')
})

check('detect reports no-stable-address when only random exists', () => {
  const fakeInterfaces = {
    Ethernet: [
      { family: 'IPv6', address: '2408:8207:1038:7710:1111:2222:3333:4444', internal: false },
    ],
  }
  return ipv6
    .detect({
      platform: 'win32',
      interfaces: fakeInterfaces,
      addressDetails: true,
      run: async (file, args) => {
        const script = args.join(' ')
        if (script.includes('Get-NetIPAddress')) {
          return {
            code: 0,
            stdout: JSON.stringify([
              {
                IPAddress: '2408:8207:1038:7710:1111:2222:3333:4444',
                InterfaceAlias: 'Ethernet',
                SuffixOrigin: 'Random',
                PrefixOrigin: 'RouterAdvertisement',
                AddressState: 'Preferred',
                SkipAsSource: false,
              },
            ]),
            stderr: '',
            error: '',
          }
        }
        return {
          code: 0,
          stdout: JSON.stringify({ DestinationPrefix: '::/0', NextHop: 'fe80::1', InterfaceIndex: 12 }),
          stderr: '',
          error: '',
        }
      },
    })
    .then((detection) => {
      assert.strictEqual(detection.supported, false)
      assert.strictEqual(detection.reason, 'no-stable-address')
      assert.strictEqual(detection.chosen, null)
      assert.strictEqual(ipv6.detectionFailure(detection).code, 'no-stable-address')
    })
})

check('detect chooses the stable address and reports its origin', () => {
  const fakeInterfaces = {
    Ethernet: [
      { family: 'IPv6', address: RANDOM.address, internal: false },
      { family: 'IPv6', address: STABLE.address, internal: false },
    ],
  }
  return ipv6
    .detect({
      platform: 'win32',
      interfaces: fakeInterfaces,
      addressDetails: true,
      run: async (file, args) => {
        const script = args.join(' ')
        if (script.includes('Get-NetIPAddress')) {
          return {
            code: 0,
            stdout: JSON.stringify([
              {
                IPAddress: RANDOM.address,
                InterfaceAlias: 'Ethernet',
                SuffixOrigin: 'Random',
                PrefixOrigin: 'RouterAdvertisement',
                AddressState: 'Preferred',
                SkipAsSource: false,
              },
              {
                IPAddress: STABLE.address,
                InterfaceAlias: 'Ethernet',
                SuffixOrigin: 'LinkLayerAddress',
                PrefixOrigin: 'RouterAdvertisement',
                AddressState: 'Preferred',
                SkipAsSource: false,
              },
            ]),
            stderr: '',
            error: '',
          }
        }
        return {
          code: 0,
          stdout: JSON.stringify({ DestinationPrefix: '::/0', NextHop: 'fe80::1', InterfaceIndex: 12 }),
          stderr: '',
          error: '',
        }
      },
    })
    .then((detection) => {
      assert.strictEqual(detection.supported, true)
      assert.ok(detection.chosen)
      assert.strictEqual(detection.chosen.address, STABLE.address)
      assert.strictEqual(detection.chosen.originLabel, 'EUI-64')
      assert.strictEqual(detection.temporary, false)
    })
})

check('detect with stable-only input still succeeds', () => {
  const fakeInterfaces = {
    Ethernet: [{ family: 'IPv6', address: STABLE.address, internal: false }],
  }
  return ipv6
    .detect({
      platform: 'win32',
      interfaces: fakeInterfaces,
      addressDetails: true,
      run: async (file, args) => {
        const script = args.join(' ')
        if (script.includes('Get-NetIPAddress')) {
          return {
            code: 0,
            stdout: JSON.stringify([
              {
                IPAddress: STABLE.address,
                InterfaceAlias: 'Ethernet',
                SuffixOrigin: 'LinkLayerAddress',
                PrefixOrigin: 'RouterAdvertisement',
                AddressState: 'Preferred',
                SkipAsSource: false,
              },
            ]),
            stderr: '',
            error: '',
          }
        }
        return {
          code: 0,
          stdout: JSON.stringify({ DestinationPrefix: '::/0', NextHop: 'fe80::1', InterfaceIndex: 12 }),
          stderr: '',
          error: '',
        }
      },
    })
    .then((detection) => {
      assert.strictEqual(detection.supported, true)
      assert.strictEqual(detection.chosen.address, STABLE.address)
    })
})

/* ---- live helpers ---- */

function get(url, headers) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: headers || {} }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
    })
    req.on('error', reject)
    req.setTimeout(10000, () => req.destroy(new Error('timeout')))
  })
}

function cookieHeader(all) {
  const list = Array.isArray(all) ? all : [all]
  return list.filter(Boolean).map((item) => String(item).split(';')[0]).join('; ')
}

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

async function writeFakeTunnel(dir, exitAfterMs) {
  const file = path.join(dir, 'fake-tunnel-' + Math.random().toString(16).slice(2) + '.cjs')
  fs.writeFileSync(
    file,
    "process.stdout.write('https://mock.trycloudflare.com\\n');\n" +
      (exitAfterMs > 0 ? 'setTimeout(() => process.exit(0), ' + exitAfterMs + ')\n' : 'setInterval(() => {}, 1000)\n'),
    'utf8',
  )
  return file
}

/* ---- 5. live cookie sliding renewal ---- */

checkAsync('paired responses re-issue auraf_pair with Max-Age=31536000', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-res-cookie-'))
  const fakeTunnel = await writeFakeTunnel(dir, 0)
  const previousCmd = process.env.AURAFOLIO_TUNNEL_CMD
  const previousArgs = process.env.AURAFOLIO_TUNNEL_ARGS
  process.env.AURAFOLIO_TUNNEL_CMD = process.execPath
  process.env.AURAFOLIO_TUNNEL_ARGS = JSON.stringify([fakeTunnel])
  const mock = mockDsh()
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
  const remoteAccess = remote.createRemote({ userData: dir, log: () => {} })
  try {
    const info = await remoteAccess.start({ port: mock.address().port, token: 'T' })
    const secret = /\?p=([0-9a-f]+)/.exec(info.url)[1]
    const base = 'http://127.0.0.1:' + info.localPort
    const first = await get(base + '/?p=' + secret)
    const initialCookie = String(first.headers['set-cookie'] || '')
    assert.ok(first.status === 200, 'handshake status ' + first.status)
    assert.ok(/auraf_pair=[0-9a-f]+.*Max-Age=31536000/i.test(initialCookie), 'initial cookie: ' + initialCookie)
    const paired = await get(base + '/', { cookie: cookieHeader(first.headers['set-cookie']) })
    assert.strictEqual(paired.status, 200)
    const renewed = String(paired.headers['set-cookie'] || '')
    assert.ok(/auraf_pair=/.test(renewed), 'paired response did not renew auraf_pair: ' + renewed)
    assert.ok(/Max-Age=31536000/.test(renewed), 'renewal age wrong: ' + renewed)
  } finally {
    remoteAccess.stop('test done')
    mock.close()
    if (previousCmd === undefined) delete process.env.AURAFOLIO_TUNNEL_CMD
    else process.env.AURAFOLIO_TUNNEL_CMD = previousCmd
    if (previousArgs === undefined) delete process.env.AURAFOLIO_TUNNEL_ARGS
    else process.env.AURAFOLIO_TUNNEL_ARGS = previousArgs
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---- 6. real guard loop: tunnel dies repeatedly, budget exhausts ---- */

checkAsync('a repeatedly dying tunnel exhausts three retries and disconnects', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-res-guard-'))
  const fakeTunnel = await writeFakeTunnel(dir, 60)
  const previousCmd = process.env.AURAFOLIO_TUNNEL_CMD
  const previousArgs = process.env.AURAFOLIO_TUNNEL_ARGS
  process.env.AURAFOLIO_TUNNEL_CMD = process.execPath
  process.env.AURAFOLIO_TUNNEL_ARGS = JSON.stringify([fakeTunnel])
  const mock = mockDsh()
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
  const remoteAccess = remote.createRemote({
    userData: dir,
    log: () => {},
    retryDelaysMs: [30, 40, 50],
  })
  try {
    const info = await remoteAccess.start({ port: mock.address().port, token: 'T' })
    assert.ok(/trycloudflare/.test(info.url), 'start did not publish a URL')
    const exhausted = await waitFor(() => remoteAccess.state().retryExhausted === true, 4000, 25)
    assert.ok(exhausted, 'retry budget never exhausted: ' + JSON.stringify(remoteAccess.state()))
    const state = remoteAccess.state()
    assert.strictEqual(state.phase, 'disconnected')
    assert.strictEqual(state.reconnectAttempt, 3)
    assert.strictEqual(state.active, false)
    assert.ok(/cloudflared/.test(state.lastError), 'unexpected reason: ' + state.lastError)
    // Manual retry is the button the panel offers after exhaustion. Rewrite the
    // fake tunnel to stay alive, then retry and expect a connected state again.
    fs.writeFileSync(
      fakeTunnel,
      "process.stdout.write('https://mock.trycloudflare.com\\n'); setInterval(() => {}, 1000)\n",
      'utf8',
    )
    const retried = await remoteAccess.retry()
    assert.strictEqual(retried.phase, 'connected')
    assert.strictEqual(retried.active, true)
    assert.strictEqual(retried.retryExhausted, false)
  } finally {
    remoteAccess.stop('test done')
    mock.close()
    if (previousCmd === undefined) delete process.env.AURAFOLIO_TUNNEL_CMD
    else process.env.AURAFOLIO_TUNNEL_CMD = previousCmd
    if (previousArgs === undefined) delete process.env.AURAFOLIO_TUNNEL_ARGS
    else process.env.AURAFOLIO_TUNNEL_ARGS = previousArgs
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---- 7. fake-timer address rotation through the real watcher ---- */

checkAsync('watcher rebinds to a new stable address and regenerates the URL', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-res-watch-'))
  const A = STABLE.address
  const B = '2408:8207:1038:7710:feed:face:0001:0002'
  let calls = 0
  const provider = async () => {
    calls += 1
    const address = calls <= 2 ? A : B
    return {
      addresses: [
        {
          iface: 'Ethernet',
          address,
          suffixOrigin: 'LinkLayerAddress',
          prefixOrigin: 'RouterAdvertisement',
          state: 'Preferred',
          skipAsSource: false,
        },
      ],
      chosen: {
        address,
        iface: 'Ethernet',
        reason: '稳定来源（SuffixOrigin=LinkLayerAddress）',
        temporary: false,
        stable: true,
        suffixOrigin: 'LinkLayerAddress',
        originLabel: 'EUI-64',
      },
      temporary: false,
      reason: '稳定来源（SuffixOrigin=LinkLayerAddress）',
    }
  }
  const mock = mockDsh()
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
  const remoteAccess = remote.createRemote({
    userData: dir,
    log: () => {},
    addressWatchMs: 40,
    addressProvider: provider,
  })
  try {
    const info = await remoteAccess.start({
      port: mock.address().port,
      token: 'T',
      mode: 'direct6',
      address: A,
      bindAddress: '::1',
    })
    assert.ok(info.url.includes(A), 'initial URL should use A: ' + info.url)
    const rotated = await waitFor(() => remoteAccess.state().addressChanged === true, 3000, 25)
    assert.ok(rotated, 'watcher never noticed the rotation: ' + JSON.stringify(remoteAccess.state()))
    const state = remoteAccess.state()
    assert.strictEqual(state.address, B)
    assert.strictEqual(state.addressChanged, true)
    assert.strictEqual(state.addressChangedFrom, A)
    assert.strictEqual(state.addressChangedTo, B)
    assert.ok(state.url.includes(B), 'URL was not regenerated: ' + state.url)
    assert.ok(state.qr && state.qr.includes('<svg'), 'QR was not regenerated')
  } finally {
    remoteAccess.stop('test done')
    mock.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---- run ---- */

async function main() {
  // Both helpers record results asynchronously; wait for every pending check
  // before deciding, otherwise the process can exit after only the sync ones.
  await Promise.all(pending)
  const failed = checks.filter((item) => !item.ok)
  console.log(JSON.stringify({ pass: failed.length === 0, checks }, null, 2))
  process.exit(failed.length === 0 ? 0 : 1)
}

main()
