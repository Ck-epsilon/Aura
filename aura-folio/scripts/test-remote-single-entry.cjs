/*
 * Regression for the single-QR phone entry and its post-reload watchdog.
 *
 * These are deterministic browser-logic fixtures, not a real phone test:
 * - the smart landing page prefers a stable tunnel over a faster LAN route;
 * - a healthy tunnel is not silently replaced by a faster LAN origin;
 * - after a network change the page uses the cached candidate list and the
 *   pre-existing official Host login link to move to a reachable stable origin;
 * - a fresh page load on the tunnel origin succeeds without a new scan.
 *
 * Run: node scripts/test-remote-single-entry.cjs
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
const smartSource = fs.readFileSync(
  path.join(root, 'folio-desktop/src-tauri/src/remote/smart-page.js'),
  'utf8',
)
const railSource = fs.readFileSync(path.join(root, 'packages/rail/client.js'), 'utf8')

const cases = []
const check = (name, condition, detail) => {
  cases.push({ name, pass: Boolean(condition), detail })
  if (!condition) console.error('FAIL ', name, detail === undefined ? '' : detail)
}
const flush = async () => {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

function smartHarness(config, fetchImpl) {
  const nodes = new Map()
  const hint = { textContent: '' }
  const eventListeners = new Map()
  const location = {
    href: config.origin + '/__aura/smart?p=' + config.pair,
    origin: config.origin,
    protocol: new URL(config.origin).protocol,
    replace: (value) => { location.replaced.push(value) },
    replaced: [],
  }
  const document = {
    visibilityState: 'visible',
    querySelector: (selector) => {
      const match = /li\[data-url="(.*)"\]/.exec(selector)
      return match ? nodes.get(match[1]) || null : null
    },
    getElementById: (id) => (id === 'hint' ? hint : null),
    addEventListener: () => {},
  }
  for (const item of config.candidates) {
    nodes.set(item.url, {
      attrs: {},
      state: { textContent: '' },
      setAttribute(name, value) { this.attrs[name] = value },
      querySelector(selector) { return selector === '.state' ? this.state : null },
    })
  }
  const window = {
    __AURA_SMART_CONFIG__: { pair: config.pair, candidates: config.candidates },
    addEventListener: (name, fn) => eventListeners.set(name, fn),
  }
  const sandbox = {
    window,
    location,
    document,
    navigator: { connection: { addEventListener: () => {} } },
    fetch: fetchImpl,
    AbortController,
    URL,
    setTimeout,
    clearTimeout,
    Date,
    Promise,
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(smartSource, sandbox)
  return { sandbox, location, hint, nodes, eventListeners }
}

async function testSmartPage() {
  const pair = '0123456789abcdef0123456789abcdef0123'
  const lan = { kind: 'lan', label: '局域网 · wlan', url: 'http://192.168.1.9:4444', priority: 30 }
  const tunnel = {
    kind: 'tunnel',
    label: '公网隧道',
    url: 'https://unit-test.trycloudflare.com',
    priority: 1,
  }
  const ipv6 = { kind: 'ipv6', label: 'IPv6 直连', url: 'http://[2001:db8::9]:4444', priority: 2 }

  // Pure selection logic: continuity first, current origin second, latency third.
  const pure = smartHarness({ origin: tunnel.url, pair, candidates: [lan, tunnel] }, async () => ({ ok: true }))
  const choose = pure.sandbox.window.__aurafSmart.chooseCandidate
  const winner = choose(
    [{ item: lan, ms: 2 }, { item: tunnel, ms: 120 }],
    tunnel.url,
  )
  check('smart ranking prefers the cross-network tunnel over faster LAN', winner && winner.item.kind === 'tunnel')
  const fallback = choose(
    [{ item: lan, ms: 2 }, { item: tunnel, ms: null }],
    tunnel.url,
  )
  check('smart ranking falls back to LAN only when the tunnel is unreachable', fallback && fallback.item.kind === 'lan')
  const ipv6Winner = choose([{ item: lan, ms: 2 }, { item: ipv6, ms: 80 }], lan.url)
  check('direct-six smart ranking prefers its stable IPv6 origin', ipv6Winner && ipv6Winner.item.kind === 'ipv6')

  // Browser flow on a tunnel origin after Wi-Fi -> cellular: the tunnel probe
  // works, the LAN probe cannot, and the page claims on the same stable origin.
  const onTunnel = smartHarness(
    { origin: tunnel.url, pair, candidates: [lan, tunnel] },
    async (url) => {
      if (String(url).startsWith(tunnel.url + '/__aura/ping')) return { ok: true }
      throw new Error('LAN unreachable on cellular')
    },
  )
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 180))
  check(
    'smart page stays on the stable tunnel and does not require a new QR',
    onTunnel.location.replaced[0] === '/__aura/claim?p=' + pair,
    onTunnel.location.replaced,
  )
  check('smart page reports the chosen stable route', /正在连接/.test(onTunnel.hint.textContent))
  check('smart page marks the tunnel as selected', onTunnel.nodes.get(tunnel.url).attrs['data-state'] === 'best')

  // If the page was first opened through the LAN origin, it still moves to the
  // stable tunnel when that is reachable, so a later reload survives leaving LAN.
  const onLanWithTunnel = smartHarness(
    { origin: lan.url, pair, candidates: [lan, tunnel] },
    async (url) => {
      if (String(url).startsWith(lan.url + '/__aura/ping')) return { ok: true }
      if (String(url).startsWith(tunnel.url + '/__aura/ping')) return { ok: true }
      throw new Error('unexpected probe')
    },
  )
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 180))
  check(
    'smart page upgrades a LAN-first visit to a stable tunnel claim',
    onLanWithTunnel.location.replaced[0] === tunnel.url + '/__aura/claim?p=' + pair,
    onLanWithTunnel.location.replaced,
  )

  // If the tunnel is down, the page is allowed to fall back to the LAN origin.
  // It must not demand a fresh QR or offer a manual route picker.
  const lanOnly = smartHarness(
    { origin: lan.url, pair, candidates: [lan, tunnel] },
    async (url) => {
      if (String(url).startsWith(lan.url + '/__aura/ping')) return { ok: true }
      throw new Error('tunnel unavailable')
    },
  )
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 180))
  check(
    'smart page can fall back to LAN without manual selection when the tunnel is down',
    lanOnly.location.replaced[0] === '/__aura/claim?p=' + pair,
    lanOnly.location.replaced,
  )

  // No route at all: do not navigate to a broken origin, automatically retry
  // when the browser reports that the network is back.
  let laterReachable = false
  const noRoute = smartHarness(
    { origin: lan.url, pair, candidates: [lan, tunnel] },
    async () => {
      if (laterReachable) return { ok: true }
      throw new Error('offline')
    },
  )
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 180))
  check('smart page waits without sending the phone to a dead origin', noRoute.location.replaced.length === 0)
  check('smart page shows an automatic retry status', /自动重试/.test(noRoute.hint.textContent))
  laterReachable = true
  const online = noRoute.eventListeners.get('online')
  if (online) online()
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 180))
  check('smart page re-probes and recovers after the online event', noRoute.location.replaced.length === 1)
}

function timerHarness() {
  let now = 0
  let nextId = 1
  const timers = new Map()
  const setTimer = (fn, ms, repeat) => {
    const id = nextId++
    timers.set(id, { at: now + Math.max(0, Number(ms) || 0), fn, repeat: Math.max(1, Number(ms) || 0) })
    return id
  }
  const clearTimer = (id) => timers.delete(id)
  return {
    setTimeout: (fn, ms) => setTimer(fn, ms, false),
    clearTimeout: clearTimer,
    setInterval: (fn, ms) => setTimer(fn, ms, true),
    clearInterval: clearTimer,
    now: () => now,
  }
}

function railHarness(options) {
  const timers = timerHarness()
  const listeners = new Map()
  const docListeners = new Map()
  const document = {
    visibilityState: 'visible',
    title: '',
    body: { appendChild: () => {}, removeChild: () => {} },
    head: { appendChild: () => {} },
    createElement: () => ({ style: {}, setAttribute: () => {}, addEventListener: () => {}, removeEventListener: () => {} }),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (name, fn) => docListeners.set(name, fn),
    removeEventListener: (name) => docListeners.delete(name),
  }
  const window = {
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {}, key: () => null, length: 0 },
    __ModuleLoader__: { load: (spec) => { window.__spec = spec } },
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name) => listeners.delete(name),
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  }
  const navigator = {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
    platform: 'iPhone',
    connection: { addEventListener: () => {}, removeEventListener: () => {} },
  }
  const sandbox = {
    window,
    document,
    navigator,
    location: options.location,
    fetch: options.fetch,
    AbortController,
    URL,
    Promise,
    Date,
    console: { log: () => {}, warn: () => {}, error: () => {} },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  }
  vm.createContext(sandbox)
  vm.runInContext(railSource, sandbox)
  const factory = (window.__spec || sandbox.__spec || {}).factory
  assert.equal(typeof factory, 'function', 'rail module factory missing')
  const noop = () => {}
  factory((name) => {
    if (name === 'react') {
      return {
        createElement: () => null,
        useState: () => [null, noop],
        useRef: () => ({ current: null }),
        useEffect: noop,
        useCallback: (fn) => fn,
      }
    }
    throw new Error('unexpected require ' + name)
  })
  const api = window.__aurafRemote
  assert.ok(api && typeof api.installFailover === 'function', 'rail remote test surface missing')
  let loginCalls = 0
  const login = () => {
    loginCalls += 1
    if (typeof options.loginUrl === 'function') return options.loginUrl(loginCalls)
    return Promise.resolve({ ok: true, value: 'https://tunnel.test/?token=T0KEN&extra=1' })
  }
  const cleanup = api.installFailover({ loginUrl: login })
  return { sandbox, timers, listeners, cleanup, api, loginCalls: () => loginCalls }
}

async function testFailover() {
  const lan = { kind: 'lan', url: 'http://192.168.1.9:4444', priority: 30 }
  const tunnel = { kind: 'tunnel', url: 'https://tunnel.test', priority: 1 }
  const candidates = [lan, tunnel]

  function makeFetch(state) {
    return async (url, init) => {
      const text = String(url)
      if (text.startsWith('/__aura/candidates')) {
        if (!state.currentReachable) throw new Error('offline')
        return { ok: true, json: async () => ({ candidates: state.candidates }) }
      }
      if (text.startsWith(lan.url + '/__aura/ping')) {
        if (!state.lanReachable) throw new Error('unreachable')
        return { ok: true, status: 204 }
      }
      if (text.startsWith(tunnel.url + '/__aura/ping')) {
        if (!state.tunnelReachable) throw new Error('unreachable')
        return { ok: true, status: 204 }
      }
      if (text.startsWith(state.origin + '/__aura/ping')) {
        if (!state.currentReachable) throw new Error('offline')
        return { ok: true, status: 204 }
      }
      throw new Error('unexpected URL ' + text)
    }
  }

  const location1 = {
    href: tunnel.url + '/',
    origin: tunnel.url,
    protocol: 'https:',
    replaced: [],
    replace(value) { this.replaced.push(value) },
  }
  const state1 = { origin: tunnel.url, currentReachable: true, lanReachable: true, tunnelReachable: true, candidates }
  const first = railHarness({ location: location1, fetch: makeFetch(state1) })
  await flush()
  const railPick = first.api.chooseCandidate(
    [{ item: lan, ms: 1 }, { item: tunnel, ms: 90 }],
    tunnel.url,
  )
  check('rail failover uses the same stable-first ranking as the QR page', railPick && railPick.item.kind === 'tunnel')
  check(
    'remote panel exposes one primary auto mode and keeps fixed routes in advanced details',
    railSource.includes("modeCard('auto', '自动连接'") &&
      railSource.includes("'data-auraf-remote-primary': 'true'") &&
      railSource.includes("'data-auraf-remote-advanced': true") &&
      railSource.includes('高级：固定单条线路（排查用）'),
  )
  check('healthy tunnel is detected as online after reload', first.cleanup.state().phase === 'online')
  check('healthy tunnel is not replaced by faster LAN', location1.replaced.length === 0, location1.replaced)
  check('the watchdog loaded the official reusable login link in memory', first.cleanup.state().hasToken === true)
  if (first.listeners.get('online')) first.listeners.get('online')()
  await flush()
  check('online event still does not move a healthy tunnel to LAN', location1.replaced.length === 0)
  first.cleanup()

  // A healthy LAN page is allowed to upgrade to a reachable stable tunnel:
  // that is what makes the same session survive leaving Wi-Fi afterwards. This
  // is the second (non-failure) path that forwards the official login token.
  const upgradeLocation = {
    href: lan.url + '/',
    origin: lan.url,
    protocol: 'http:',
    replaced: [],
    replace(value) { this.replaced.push(value) },
  }
  const upgradeState = { origin: lan.url, currentReachable: true, lanReachable: true, tunnelReachable: true, candidates }
  const upgrade = railHarness({ location: upgradeLocation, fetch: makeFetch(upgradeState) })
  await flush()
  check(
    'healthy HTTP LAN host actively upgrades to a reachable stable tunnel',
    upgradeLocation.replaced[0] === tunnel.url + '/?token=T0KEN' && upgrade.cleanup.state().phase === 'recovering',
    upgradeLocation.replaced,
  )
  upgrade.cleanup()

  // The helper may briefly omit a tunnel candidate while its guard is
  // reconnecting. A still-healthy tunnel origin must not be demoted to LAN just
  // because the current origin is no longer in the fresh candidate list.
  const onlyLanLocation = { ...location1, replaced: [] }
  const onlyLanState = {
    origin: tunnel.url,
    currentReachable: true,
    lanReachable: true,
    tunnelReachable: true,
    candidates: [lan],
  }
  const missingStable = railHarness({ location: onlyLanLocation, fetch: makeFetch(onlyLanState) })
  await flush()
  check('healthy tunnel is not demoted when the helper briefly omits it from candidates', onlyLanLocation.replaced.length === 0, onlyLanLocation.replaced)
  check('a single-route page does not read the owner login link', missingStable.loginCalls() === 0 && missingStable.cleanup.state().hasToken === false)
  missingStable.cleanup()

  // A transient failure to read the official login link must not permanently
  // disable failover: the next health tick retries while the origin is alive.
  const retryLocation = { ...location1, replaced: [] }
  const retryState = { origin: tunnel.url, currentReachable: true, lanReachable: true, tunnelReachable: true, candidates }
  let retryCalls = 0
  const retriedToken = railHarness({
    location: retryLocation,
    fetch: makeFetch(retryState),
    loginUrl: () => {
      retryCalls += 1
      return Promise.resolve(retryCalls <= 2 ? { ok: false } : { ok: true, value: tunnel.url + '/?token=T0KEN' })
    },
  })
  await flush()
  check('a transient login-link failure leaves the first check without a token', retriedToken.cleanup.state().hasToken === false)
  await retriedToken.cleanup.check('interval')
  check('the next health tick retries and recovers the official login link', retriedToken.cleanup.state().hasToken === true)
  retriedToken.cleanup()

  // A LAN-first page where the tunnel is temporarily down. On network change
  // the old origin fails while the tunnel becomes reachable; the cached
  // candidate list and the official token move the existing session.
  const lanLocation = {
    href: lan.url + '/',
    origin: lan.url,
    protocol: 'http:',
    replaced: [],
    replace(value) { this.replaced.push(value) },
  }
  const state2 = { origin: lan.url, currentReachable: true, lanReachable: true, tunnelReachable: false, candidates }
  const second = railHarness({ location: lanLocation, fetch: makeFetch(state2) })
  await flush()
  check('reachable LAN stays usable while the tunnel is unavailable', second.cleanup.state().phase === 'online')
  check('LAN is not abandoned for an unreachable tunnel', lanLocation.replaced.length === 0)
  state2.currentReachable = false
  state2.lanReachable = false
  state2.tunnelReachable = true
  if (second.listeners.get('online')) second.listeners.get('online')()
  await flush()
  check(
    'after a network change the cached route moves to the stable tunnel using the official login link',
    lanLocation.replaced[0] === tunnel.url + '/?token=T0KEN',
    lanLocation.replaced,
  )
  check('the official-token failover performs exactly one navigation', lanLocation.replaced.length === 1)
  second.cleanup()

  // The periodic watchdog is deliberately two-strike: a single failed probe
  // must not move the page, while the second consecutive failure uses the cached
  // stable candidate even if a same-origin candidate refresh is impossible.
  const intervalLocation = { ...lanLocation, replaced: [] }
  const intervalState = { origin: lan.url, currentReachable: true, lanReachable: true, tunnelReachable: false, candidates }
  const intervalCase = railHarness({ location: intervalLocation, fetch: makeFetch(intervalState) })
  await flush()
  intervalState.currentReachable = false
  intervalState.lanReachable = false
  intervalState.tunnelReachable = true
  await intervalCase.cleanup.check('interval')
  check('one failed interval probe does not switch origin', intervalLocation.replaced.length === 0)
  await intervalCase.cleanup.check('interval')
  check(
    'the second consecutive interval failure switches to the cached stable candidate',
    intervalLocation.replaced[0] === tunnel.url + '/?token=T0KEN',
    intervalLocation.replaced,
  )
  intervalCase.cleanup()

  const pageShowLocation = { ...lanLocation, replaced: [] }
  const pageShowState = { origin: lan.url, currentReachable: true, lanReachable: true, tunnelReachable: false, candidates }
  const pageShowCase = railHarness({ location: pageShowLocation, fetch: makeFetch(pageShowState) })
  await flush()
  pageShowState.currentReachable = false
  pageShowState.lanReachable = false
  pageShowState.tunnelReachable = true
  const onPageShow = pageShowCase.listeners.get('pageshow')
  check('pageshow handler is installed on the phone watchdog', typeof onPageShow === 'function')
  if (onPageShow) onPageShow()
  await flush()
  check(
    'pageshow rechecks a failed origin and recovers to the stable tunnel',
    pageShowLocation.replaced[0] === tunnel.url + '/?token=T0KEN',
    pageShowLocation.replaced,
  )
  pageShowCase.cleanup()

  // A fresh page load after switching back to the tunnel needs no rescan: it
  // gets a fresh candidate list on its existing same-origin session and stays.
  const location3 = { ...location1, replaced: [] }
  const state3 = { origin: tunnel.url, currentReachable: true, lanReachable: true, tunnelReachable: true, candidates }
  const third = railHarness({ location: location3, fetch: makeFetch(state3) })
  await flush()
  check('reloaded tunnel page recovers without another scan or a manual picker', third.cleanup.state().phase === 'online' && location3.replaced.length === 0)
  third.cleanup()
}

;(async () => {
  await testSmartPage()
  await testFailover()
  for (const item of cases) console.log((item.pass ? 'PASS' : 'FAIL') + '  ' + item.name)
  const failed = cases.filter((item) => !item.pass)
  console.log(failed.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failed.length)
  process.exitCode = failed.length === 0 ? 0 : 1
})().catch((error) => {
  console.error('FAIL  remote single-entry test crashed:', error)
  process.exitCode = 1
})
