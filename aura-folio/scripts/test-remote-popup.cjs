/*
 * Phone remote is a popup, not a main page.
 *
 * This uses the same minimal hook runtime as test-rail-actions.cjs: no React
 * DOM, but real useState/useEffect ordering and the real bridge queue. It proves
 * that the sidebar row opens a frame-wide dialog without selecting a main panel,
 * the dialog starts auto only from idle (never over a reconnecting/exhausted
 * session), shows its QR, and closing leaves the connection running.
 *
 * Run: node scripts/test-remote-popup.cjs
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const railSource = fs.readFileSync(path.join(__dirname, '..', 'packages/rail/client.js'), 'utf8')
const cases = []
const check = (name, condition, detail) => {
  cases.push({ name, pass: Boolean(condition), detail })
  if (!condition) console.error('FAIL ', name, detail === undefined ? '' : detail)
}
const flush = async () => {
  for (let i = 0; i < 40; i += 1) await new Promise((resolve) => setImmediate(resolve))
}
const noop = () => {}

function createHookRuntime() {
  let active = null
  const sameDeps = (a, b) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(initial) {
      const instance = active
      const index = instance.index++
      if (!(index in instance.hooks)) instance.hooks[index] = typeof initial === 'function' ? initial() : initial
      const set = (value) => {
        if (instance.unmounted) return
        instance.hooks[index] = typeof value === 'function' ? value(instance.hooks[index]) : value
        instance.dirty = true
      }
      return [instance.hooks[index], set]
    },
    useRef(initial) {
      const instance = active
      const index = instance.index++
      if (!(index in instance.hooks)) instance.hooks[index] = { current: initial }
      return instance.hooks[index]
    },
    useEffect(effect, deps) {
      const instance = active
      instance.pendingEffects.push({ index: instance.index++, effect, deps })
    },
    useCallback(fn, deps) {
      const instance = active
      const index = instance.index++
      const previous = instance.hooks[index]
      if (previous && Array.isArray(previous.deps) && sameDeps(previous.deps, deps)) return previous.fn
      instance.hooks[index] = { fn, deps }
      return fn
    },
  }
  function mountComponent(renderComponent) {
    const instance = {
      hooks: [],
      effectSlots: [],
      pendingEffects: [],
      index: 0,
      dirty: false,
      unmounted: false,
    }
    let tree
    function render() {
      if (instance.unmounted) return tree
      active = instance
      instance.index = 0
      instance.pendingEffects = []
      instance.dirty = false
      try {
        tree = renderComponent()
      } finally {
        active = null
      }
      for (const item of instance.pendingEffects) {
        const previous = instance.effectSlots[item.index]
        if (
          previous &&
          item.deps !== undefined &&
          Array.isArray(previous.deps) &&
          sameDeps(previous.deps, item.deps)
        ) {
          continue
        }
        if (previous && typeof previous.cleanup === 'function') previous.cleanup()
        const cleanup = item.effect()
        instance.effectSlots[item.index] = {
          deps: item.deps,
          cleanup: typeof cleanup === 'function' ? cleanup : undefined,
        }
      }
      return tree
    }
    render()
    return {
      get tree() {
        return tree
      },
      render,
      unmount() {
        instance.unmounted = true
        for (const slot of instance.effectSlots) {
          if (slot && typeof slot.cleanup === 'function') slot.cleanup()
          if (slot) slot.cleanup = undefined
        }
      },
      async settle() {
        for (let i = 0; i < 40; i += 1) {
          await new Promise((resolve) => setImmediate(resolve))
          if (instance.dirty) render()
        }
        if (instance.dirty) render()
        return tree
      },
    }
  }
  return { React, mountComponent }
}

function loadRail(ReactImpl) {
  let spec
  const intervals = []
  const events = []
  const window = {
    __AURAFOLIO_DESKTOP__: true,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop, key: () => null, length: 0 },
    __ModuleLoader__: { load: (value) => { spec = value } },
    addEventListener: noop,
    removeEventListener: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
  }
  const document = {
    visibilityState: 'visible',
    title: '',
    body: { appendChild: noop, removeChild: noop },
    head: { appendChild: noop },
    createElement: () => ({ style: {}, setAttribute: noop, addEventListener: noop, removeEventListener: noop }),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: (event) => {
      events.push(event)
      return true
    },
  }
  class TestKeyboardEvent {
    constructor(type, init = {}) {
      this.type = type
      Object.assign(this, init)
    }
    preventDefault() {}
    stopPropagation() {}
  }
  const sandbox = {
    window,
    document,
    KeyboardEvent: TestKeyboardEvent,
    navigator: {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      platform: 'Win32',
      connection: { addEventListener: noop, removeEventListener: noop },
    },
    location: { href: 'http://127.0.0.1:3080/', origin: 'http://127.0.0.1:3080' },
    console: { log: noop, warn: noop, error: noop },
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms, active: true })
      return intervals.length
    },
    clearInterval: (id) => {
      if (intervals[id - 1]) intervals[id - 1].active = false
    },
    URL,
    AbortController,
    Promise,
    Date,
    fetch: async () => { throw new Error('unexpected fetch') },
  }
  vm.createContext(sandbox)
  vm.runInContext(railSource, sandbox)
  assert.equal(typeof spec.factory, 'function', 'rail factory missing')
  spec.factory((name) => {
    if (name === 'react') return ReactImpl
    if (name === 'react-dom') return { createPortal: (child, container) => ({ __portal: true, child, container }) }
    throw new Error('unexpected require ' + name)
  })
  const api = window.__aurafRemote
  assert.ok(api && typeof api.RemotePanel === 'function', 'RemotePanel test hook missing')
  assert.ok(api.bridge && typeof api.bridge.take === 'function', 'bridge test hook missing')
  api.__intervals = intervals
  api.__events = events
  api.__body = document.body
  return api
}

function popupMount(onClose) {
  const runtime = createHookRuntime()
  const app = loadRail(runtime.React)
  const mount = runtime.mountComponent(() => app.RemotePanel({ onClose }))
  return { app, mount }
}

async function answer(mount, api, payload) {
  const queue = api.bridge.take()
  assert.equal(queue.length, 1, 'expected one bridge request, got ' + JSON.stringify(queue))
  api.bridge.settle(queue[0].id, true, payload)
  await mount.settle()
  return queue[0]
}

function nodesIn(value, out = []) {
  if (!value || typeof value !== 'object') return out
  if (Array.isArray(value)) {
    for (const item of value) nodesIn(item, out)
    return out
  }
  out.push(value)
  if (Array.isArray(value.children)) nodesIn(value.children, out)
  if (value.props && Array.isArray(value.props.actions)) nodesIn(value.props.actions, out)
  if (value.props && value.props.advanced) nodesIn(value.props.advanced, out)
  return out
}

function buttonIn(tree, key) {
  return nodesIn(tree).find((node) => node && node.props && node.props[key] !== undefined)
}

function fireIntervals(app, ms) {
  let fired = 0
  for (const timer of app.__intervals) {
    if (timer.active && timer.ms === ms) {
      fired += 1
      timer.fn()
    }
  }
  return fired
}

async function testAutoPopup() {
  const closed = { count: 0 }
  const { app, mount } = popupMount(() => { closed.count += 1 })
  let tree = mount.tree
  check('phone remote opens directly as the dialog component, without a page tree', tree && tree.props && tree.props.modal)
  check('the dialog starts in the auto mode', tree.props.modal.mode === 'auto')
  check('the dialog starts with the preparing state visible', tree.props.modal.pending === true)

  let queue = app.bridge.take()
  check('opening the sidebar key immediately reads remote status', queue.length === 1 && queue[0].op === 'remote-status', queue)
  app.bridge.settle(queue[0].id, true, { active: false, phase: 'idle', capabilities: { auto: true } })
  await mount.settle()

  queue = app.bridge.take()
  check(
    'an idle remote entry auto-starts the single automatic mode without a manual mode pick',
    queue.length === 1 && queue[0].op === 'remote-start' && queue[0].mode === 'auto',
    queue,
  )
  app.bridge.settle(queue[0].id, true, {
    active: true,
    phase: 'waiting',
    mode: 'auto',
    capabilities: { auto: true },
    qr: '<svg data-test="phone-qr"></svg>',
  })
  await mount.settle()
  queue = app.bridge.take()
  if (queue.length) {
    for (const item of queue) app.bridge.settle(item.id, true, { active: true, phase: 'waiting', mode: 'auto', capabilities: { auto: true }, qr: '<svg data-test="phone-qr"></svg>' })
    await mount.settle()
  }
  tree = mount.tree
  check('the generated QR is shown in the same popup', tree.props.modal.qr === '<svg data-test="phone-qr"></svg>')
  check('the popup keeps advanced fixed routes collapsed, not as a page', tree.props.advanced && tree.props.advanced.props['data-auraf-remote-advanced'] === true)
  const stop = buttonIn(tree, 'data-auraf-remote-stop')
  check('a connected popup offers the explicit disconnect control', Boolean(stop))
  const beforeCloseQueue = app.bridge.take().length
  check('settled popup has no outstanding bridge requests', beforeCloseQueue === 0, beforeCloseQueue)
  tree.props.onClose()
  await mount.settle()
  check('closing the popup asks to return to the previous view', closed.count === 1)
  check('closing the popup does not enqueue remote-stop', app.bridge.take().length === 0)
  check('closing the popup unmounts nothing further in the return target', mount.tree == null)
  mount.unmount()
}

async function testStopAndExistingConnection() {
  const closed = { count: 0 }
  const { app, mount } = popupMount(() => { closed.count += 1 })
  let queue = app.bridge.take()
  app.bridge.settle(queue[0].id, true, {
    active: true,
    phase: 'waiting',
    mode: 'auto',
    capabilities: { auto: true },
    qr: '<svg data-test="existing-qr"></svg>',
  })
  await mount.settle()
  check('opening an existing connected remote shows its QR immediately', mount.tree.props.modal.qr === '<svg data-test="existing-qr"></svg>')
  check('opening an existing connection does not enqueue a new remote-start', app.bridge.take().length === 0)
  const stop = buttonIn(mount.tree, 'data-auraf-remote-stop')
  if (stop) stop.props.onClick()
  await mount.settle()
  queue = app.bridge.take()
  check('clicking disconnect sends exactly one remote-stop', queue.length === 1 && queue[0].op === 'remote-stop', queue)
  app.bridge.settle(queue[0].id, true, { ok: true })
  await mount.settle()
  check('a successful explicit disconnect closes the popup and returns to the old view', closed.count === 1)
  check('the disconnected dialog is no longer rendered', mount.tree == null)
  mount.unmount()
}

async function testStartFailureAndRetry() {
  const closed = { count: 0 }
  const { app, mount } = popupMount(() => { closed.count += 1 })
  let queue = app.bridge.take()
  app.bridge.settle(queue[0].id, true, { active: false, phase: 'idle', capabilities: { auto: true } })
  await mount.settle()
  queue = app.bridge.take()
  check('a fresh popup requests the automatic start', queue.length === 1 && queue[0].op === 'remote-start')
  app.bridge.settle(queue[0].id, true, { ok: false, error: 'caddy unavailable' })
  await mount.settle()
  let tree = mount.tree
  check('a failed start keeps the popup open with the failure reason', tree.props.modal.failed === true && tree.props.line.includes('caddy unavailable'))
  const retry = buttonIn(tree, 'data-auraf-remote-retry')
  check('a failed start offers retry inside the popup', Boolean(retry))
  if (retry) retry.props.onClick()
  await mount.settle()
  queue = app.bridge.take()
  check('retrying a failed start asks auto to start again', queue.length === 1 && queue[0].op === 'remote-start' && queue[0].mode === 'auto', queue)
  if (queue.length === 1) {
    app.bridge.settle(queue[0].id, true, { active: true, phase: 'waiting', mode: 'auto', capabilities: { auto: true }, qr: '<svg data-test="retry-qr"></svg>' })
    await mount.settle()
    queue = app.bridge.take()
    for (const item of queue) app.bridge.settle(item.id, true, { active: true, phase: 'waiting', mode: 'auto', capabilities: { auto: true }, qr: '<svg data-test="retry-qr"></svg>' })
    await mount.settle()
  }
  check('a successful retry replaces the failure with the QR in the same popup', mount.tree.props.modal.qr === '<svg data-test="retry-qr"></svg>')
  mount.tree.props.onClose()
  await mount.settle()
  check('closing a failed/retried popup returns to previous view', closed.count === 1)
  mount.unmount()
}

async function testReconnectAndExhausted() {
  let closed = 0
  let { app, mount } = popupMount(() => { closed += 1 })
  let queue = app.bridge.take()
  app.bridge.settle(queue[0].id, true, {
    active: true,
    phase: 'reconnecting',
    mode: 'auto',
    capabilities: { auto: true },
    qr: '',
    reconnectAttempt: 2,
    lastError: 'cloudflared exited',
  })
  await mount.settle()
  check('reopening while automatic reconnect is in flight does not send remote-start', app.bridge.take().length === 0)
  let tree = mount.tree
  check('reconnecting is shown in the same pending popup', tree.props.modal.pending === true && tree.props.modal.failed === false)
  check('reconnecting popup offers retry without requiring a stale QR', Boolean(buttonIn(tree, 'data-auraf-remote-retry')))
  check('reconnecting status text is visible', String(tree.props.line).includes('重连中'))
  tree.props.onClose()
  await mount.settle()
  check('closing a reconnecting popup also leaves the connection running', closed === 1 && app.bridge.take().length === 0)
  mount.unmount()

  closed = 0
  const exhausted = popupMount(() => { closed += 1 })
  app = exhausted.app
  mount = exhausted.mount
  queue = app.bridge.take()
  app.bridge.settle(queue[0].id, true, {
    active: false,
    phase: 'disconnected',
    mode: 'auto',
    capabilities: { auto: true },
    qr: '',
    retryExhausted: true,
    lastError: 'tunnel retry budget exhausted',
  })
  await mount.settle()
  check('reopening after retry exhaustion does not send remote-start', app.bridge.take().length === 0)
  tree = mount.tree
  check('the exhausted failure is shown as failed with no stale QR', tree.props.modal.failed === true && tree.props.modal.qr === '')
  check('the exhausted failure still offers its retry path', Boolean(buttonIn(tree, 'data-auraf-remote-retry')))
  check('the exhausted error remains readable', String(tree.props.line).includes('exhausted'))
  const exhaustedRetry = buttonIn(tree, 'data-auraf-remote-retry')
  if (exhaustedRetry) exhaustedRetry.props.onClick()
  await mount.settle()
  queue = app.bridge.take()
  check('retrying a disconnected session first asks remote-retry', queue.length === 1 && queue[0].op === 'remote-retry', queue)
  if (queue.length) app.bridge.settle(queue[0].id, true, { error: '没有可恢复的连接', phase: 'idle' })
  await mount.settle()
  check('a retry backend error is shown instead of being swallowed', String(mount.tree.props.line).includes('没有可恢复的连接'))
  const retryAfterError = buttonIn(mount.tree, 'data-auraf-remote-retry')
  if (retryAfterError) retryAfterError.props.onClick()
  await mount.settle()
  queue = app.bridge.take()
  check(
    'after that exhausted-session error, retry starts the automatic route again',
    queue.length === 1 && queue[0].op === 'remote-start' && queue[0].mode === 'auto',
    queue,
  )
  tree.props.onClose()
  await mount.settle()
  mount.unmount()
}

async function testDirect6Timeout() {
  let closed = 0
  let { app, mount } = popupMount(() => { closed += 1 })
  let queue = app.bridge.take()
  app.bridge.settle(queue[0].id, true, {
    active: true,
    phase: 'waiting',
    mode: 'direct6',
    capabilities: { auto: true },
    qr: '<svg data-test="direct6-qr"></svg>',
  })
  await mount.settle()
  check('an active direct6 session shows its QR', mount.tree.props.modal.qr === '<svg data-test="direct6-qr"></svg>')
  check('direct6 installs its 2-second ipv6-status watch', fireIntervals(app, 2000) > 0)
  queue = app.bridge.take()
  check('the ipv6 watch asks ipv6-status', queue.length === 1 && queue[0].op === 'ipv6-status', queue)
  for (const item of queue) app.bridge.settle(item.id, true, { ok: true, phase: 'timeout', failure: { message: 'IPv6 测试超时' } })
  await mount.settle()
  let tree = mount.tree
  check('direct6 timeout clears the stale QR', tree.props.modal.qr === '' && tree.props.modal.failed === true)
  check('direct6 timeout still offers retry', Boolean(buttonIn(tree, 'data-auraf-remote-retry')) && Boolean(buttonIn(tree, 'data-auraf-remote-stop')) === false)
  check('direct6 timeout reason is shown', String(tree.props.line).includes('IPv6 测试超时'))
  let timeoutStateStable = true
  for (let i = 0; i < 6; i += 1) {
    await mount.settle()
    if (mount.tree.props.modal.qr !== '' || mount.tree.props.modal.failed !== true) timeoutStateStable = false
  }
  check('direct6 timeout cleared state is stable across repeated renders', timeoutStateStable)
  const timeoutRetry = buttonIn(mount.tree, 'data-auraf-remote-retry')
  if (timeoutRetry) timeoutRetry.props.onClick()
  await mount.settle()
  queue = app.bridge.take()
  check('retrying immediately after direct6 timeout asks ipv6-start directly', queue.length === 1 && queue[0].op === 'ipv6-start', queue)
  mount.tree.props.onClose()
  await mount.settle()
  mount.unmount()

  closed = 0
  const idle = popupMount(() => { closed += 1 })
  app = idle.app
  mount = idle.mount
  queue = app.bridge.take()
  app.bridge.settle(queue[0].id, true, {
    active: true,
    phase: 'waiting',
    mode: 'direct6',
    capabilities: { auto: true },
    qr: '<svg data-test="direct6-idle-qr"></svg>',
  })
  await mount.settle()
  check('the second direct6 session installs its watches', mount.tree.props.modal.qr === '<svg data-test="direct6-idle-qr"></svg>' && fireIntervals(app, 3000) > 0)
  queue = app.bridge.take()
  check('the slow watch asks remote-status', queue.length === 1 && queue[0].op === 'remote-status', queue)
  for (const item of queue) app.bridge.settle(item.id, true, {
    active: false,
    phase: 'idle',
    mode: '',
    savedMode: 'direct6',
    capabilities: { auto: true },
    qr: '',
    resumeError: 'IPv6 测试超时：未收到手机的配对请求',
  })
  await mount.settle()
  tree = mount.tree
  check('an idle poll after direct6 timeout clears the stale QR too', tree.props.modal.qr === '' && tree.props.modal.failed === true)
  check('the idle snapshot exposes its direct6 resume reason', String(tree.props.line).includes('IPv6 测试超时'))
  check('the stale idle dialog does not auto-start a new connection', app.bridge.take().length === 0)
  const retry = buttonIn(tree, 'data-auraf-remote-retry')
  if (retry) retry.props.onClick()
  await mount.settle()
  queue = app.bridge.take()
  check('retrying a failed direct6 dialog keeps the direct6 route', queue.length === 1 && queue[0].op === 'ipv6-start', queue)
  mount.tree.props.onClose()
  await mount.settle()
  mount.unmount()
}

async function testLanOnlyFallback() {
  let closed = 0
  const { app, mount } = popupMount(() => { closed += 1 })
  let queue = app.bridge.take()
  app.bridge.settle(queue[0].id, true, {
    active: true,
    phase: 'connected',
    mode: 'auto',
    capabilities: { auto: true },
    qr: '<svg data-test="lan-only-qr"></svg>',
    lanOnly: true,
    retryExhausted: true,
    lastError: 'cloudflared exited',
    lanWarning: '',
  })
  await mount.settle()
  let tree = mount.tree
  check('a LAN-only fallback keeps its QR visible', tree.props.modal.qr === '<svg data-test="lan-only-qr"></svg>')
  check(
    'a LAN-only fallback is identified',
    String(tree.props.line).includes('仅局域网可用'),
  )
  check(
    'a LAN-only fallback offers both disconnect and tunnel retry',
    Boolean(buttonIn(tree, 'data-auraf-remote-stop')) && Boolean(buttonIn(tree, 'data-auraf-remote-retry')),
  )
  const retry = buttonIn(tree, 'data-auraf-remote-retry')
  if (retry) retry.props.onClick()
  await mount.settle()
  queue = app.bridge.take()
  check('LAN-only retry asks remote-retry instead of reopening auto', queue.length === 1 && queue[0].op === 'remote-retry', queue)
  if (queue.length) {
    app.bridge.settle(queue[0].id, true, {
      active: true,
      phase: 'connected',
      mode: 'auto',
      capabilities: { auto: true },
      qr: '<svg data-test="recovered-qr"></svg>',
      lanOnly: false,
      retryExhausted: false,
      lanWarning: '',
    })
  }
  await mount.settle()
  tree = mount.tree
  check(
    'a recovered tunnel clears LAN-only status and hides the retry action',
    !String(tree.props.line).includes('仅局域网可用') && tree.props.modal.qr === '<svg data-test="recovered-qr"></svg>' &&
      !buttonIn(tree, 'data-auraf-remote-retry'),
  )
  app.bridge.take() // the post-retry remote-status refresh is expected
  tree.props.onClose()
  await mount.settle()
  check('closing a LAN-only popup leaves the fallback running', closed === 1 && app.bridge.take().length === 0)
  mount.unmount()

  const tunnelOnly = popupMount(() => {})
  queue = tunnelOnly.app.bridge.take()
  tunnelOnly.app.bridge.settle(queue[0].id, true, {
    active: true,
    phase: 'connected',
    mode: 'auto',
    capabilities: { auto: true },
    qr: '<svg data-test="tunnel-qr"></svg>',
    lanOnly: false,
    lanWarning: '局域网备用未就绪：UAC 提权被取消',
  })
  await tunnelOnly.mount.settle()
  tree = tunnelOnly.mount.tree
  check(
    'a tunnel connection with an unavailable LAN backup never claims LAN-only',
    String(tree.props.line).includes('局域网备用未就绪') &&
      String(tree.props.line).includes('断开手机远程后重新开启可重试') &&
      !String(tree.props.line).includes('仅局域网可用'),
  )
  check(
    'a tunnel connection with an unavailable LAN backup offers no tunnel retry',
    !buttonIn(tree, 'data-auraf-remote-retry'),
  )
  tunnelOnly.mount.unmount()

  const disconnected = popupMount(() => {})
  queue = disconnected.app.bridge.take()
  disconnected.app.bridge.settle(queue[0].id, true, {
    active: false,
    phase: 'disconnected',
    mode: 'auto',
    capabilities: { auto: true },
    qr: '',
    lanOnly: false,
    retryExhausted: true,
    lastError: 'cloudflared exited',
    lanWarning: '局域网备用未就绪：UAC 提权被取消，Windows 防火墙未放行 Caddy',
  })
  await disconnected.mount.settle()
  tree = disconnected.mount.tree
  check(
    'a disconnected firewall warning points at the retry action that is available',
    String(tree.props.line).includes('点击重试会重新开启并再次申请防火墙') &&
      !String(tree.props.line).includes('断开手机远程后重新开启可重试'),
  )
  check(
    'a disconnected warning state offers retry without a disconnect action',
    Boolean(buttonIn(tree, 'data-auraf-remote-retry')) && !buttonIn(tree, 'data-auraf-remote-stop'),
  )
  disconnected.mount.unmount()

  const reconnecting = popupMount(() => {})
  queue = reconnecting.app.bridge.take()
  reconnecting.app.bridge.settle(queue[0].id, true, {
    active: true,
    phase: 'reconnecting',
    mode: 'auto',
    capabilities: { auto: true },
    qr: '',
    lanOnly: false,
    reconnectAttempt: 1,
    lanWarning: '局域网备用未就绪：UAC 提权被取消，Windows 防火墙未放行 Caddy',
  })
  await reconnecting.mount.settle()
  tree = reconnecting.mount.tree
  check(
    'a reconnecting warning does not show a state-specific recovery suffix',
    String(tree.props.line).includes('重连中') &&
      String(tree.props.line).includes('局域网备用未就绪') &&
      !String(tree.props.line).includes('断开手机远程后重新开启可重试') &&
      !String(tree.props.line).includes('点击重试会重新开启并再次申请防火墙'),
  )
  check(
    'a reconnecting warning keeps stop and retry actions available',
    Boolean(buttonIn(tree, 'data-auraf-remote-stop')) && Boolean(buttonIn(tree, 'data-auraf-remote-retry')),
  )
  reconnecting.mount.unmount()
}

async function testQrRefresh() {
  const { app, mount } = popupMount(() => {})
  let queue = app.bridge.take()
  app.bridge.settle(queue[0].id, true, {
    active: true,
    phase: 'waiting',
    mode: 'auto',
    capabilities: { auto: true },
    qr: '<svg data-test="old-qr"></svg>',
  })
  await mount.settle()
  check('an active auto session shows its first QR', mount.tree.props.modal.qr === '<svg data-test="old-qr"></svg>')
  check('the active auto session installs its 3-second watch', fireIntervals(app, 3000) > 0)
  queue = app.bridge.take()
  check('the auto watch asks remote-status', queue.length === 1 && queue[0].op === 'remote-status', queue)
  for (const item of queue) app.bridge.settle(item.id, true, {
    active: true,
    phase: 'waiting',
    mode: 'auto',
    capabilities: { auto: true },
    qr: '<svg data-test="new-qr"></svg>',
    urlChanged: true,
  })
  await mount.settle()
  check('a changed live QR replaces the old code in the popup', mount.tree.props.modal.qr === '<svg data-test="new-qr"></svg>')
  check('the accompanying address-change warning is shown', String(mount.tree.props.line).includes('地址已更新'))
  mount.tree.props.onClose()
  await mount.settle()
  mount.unmount()
}

async function testStopWhileClosing() {
  let closed = 0
  const { app, mount } = popupMount(() => { closed += 1 })
  let queue = app.bridge.take()
  app.bridge.settle(queue[0].id, true, {
    active: true,
    phase: 'waiting',
    mode: 'auto',
    capabilities: { auto: true },
    qr: '<svg data-test="stop-race-qr"></svg>',
  })
  await mount.settle()
  const stop = buttonIn(mount.tree, 'data-auraf-remote-stop')
  if (stop) stop.props.onClick()
  await mount.settle()
  queue = app.bridge.take()
  check('closing during a pending stop first sends the explicit stop', queue.length === 1 && queue[0].op === 'remote-stop', queue)
  mount.tree.props.onClose()
  await mount.settle()
  check('closing the popup while stop is pending calls onClose once', closed === 1)
  if (queue.length) app.bridge.settle(queue[0].id, true, { ok: true })
  await mount.settle()
  check('a late remote-stop acknowledgement does not call onClose again', closed === 1 && mount.tree == null)
  mount.unmount()
}

async function testOverlayHost() {
  const runtime = createHookRuntime()
  const app = loadRail(runtime.React)
  const host = runtime.mountComponent(() => app.RemotePopupHost())
  check('the frame-wide dialog host is dormant while closed', host.tree === null)
  const attrs = {}
  const listeners = []
  const row = {
    addEventListener(type, fn, capture) { listeners.push({ type, fn, capture: Boolean(capture) }) },
    removeEventListener(type, fn) {
      const index = listeners.findIndex((item) => item.type === type && item.fn === fn)
      if (index >= 0) listeners.splice(index, 1)
    },
    getAttribute(key) { return Object.prototype.hasOwnProperty.call(attrs, key) ? attrs[key] : null },
    setAttribute(key, value) { attrs[key] = String(value) },
    removeAttribute(key) { delete attrs[key] },
  }
  const icon = { closest(selector) { return selector.includes('menuitem') ? row : null } }
  const cleanup = app.bindRemoteEntry(icon)
  check('the sidebar row gets the dialog affordance', attrs['aria-haspopup'] === 'dialog' && attrs['data-auraf-phone-entry'] === 'true')
  check('the entry installs one capture click listener', listeners.length === 1 && listeners[0].type === 'click' && listeners[0].capture === true)
  let prevented = 0
  let stopped = 0
  let immediate = 0
  listeners[0].fn({
    preventDefault() { prevented += 1 },
    stopPropagation() { stopped += 1 },
    stopImmediatePropagation() { immediate += 1 },
  })
  check('the row click is consumed before the sidebar owner selects a panel', prevented === 1 && stopped === 1 && immediate === 1)
  check('the row click opens the global dialog store', app.isPopupOpen() === true)
  check('an ordinary panel-list click does not emit a menu Escape', app.__events.length === 0)
  await host.settle()
  check(
    'the persistent overlay host portals the QR dialog to document.body, outside the z20 overlay layer',
    Boolean(host.tree) &&
      host.tree.__portal === true &&
      host.tree.container === app.__body &&
      host.tree.child.type === app.RemotePanel,
  )
  check('the overlay host only passes onClose; no main-panel navigation is involved', typeof host.tree.child.props.onClose === 'function')
  host.tree.child.props.onClose()
  await host.settle()
  check('closing the overlay hides it again', host.tree === null && app.isPopupOpen() === false)
  attrs.role = 'menuitem'
  listeners[0].fn({ preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} })
  check(
    'the More-menu path sends Escape to dismiss the portal menu before opening the dialog',
    app.__events.some((event) => event.type === 'keydown' && event.key === 'Escape' && event.cancelable === true),
  )
  check('the menu path still opens the same dialog', app.isPopupOpen() === true)
  await host.settle()
  host.tree.child.props.onClose()
  await host.settle()
  cleanup()
  check('removing the entry cleans its click listener and attributes', listeners.length === 0 && attrs['aria-haspopup'] === undefined && attrs['data-auraf-phone-entry'] === undefined)
  host.unmount()
}

function testSourceShape() {
  check('the old standalone remote page is gone', !railSource.includes("'data-auraf-remote-primary': 'true'") && !railSource.includes("'data-auraf-remote-status': statusText"))
  check('the dialog has no remote main-panel registration to replace the view behind it', !railSource.includes("name: 'main', key: REMOTE_PANEL_ID"))
  check('the popup host lives in the frame-wide shell overlay', railSource.includes("name: 'shell.overlay', id: 'aurafolio-remote'") && railSource.includes('RemotePopupHost'))
  check(
    'the dialog portal escapes the z20 overlay layer for right floating/fullscreen panels',
    railSource.includes('ReactDOM.createPortal(dialog, document.body)') &&
      railSource.includes('zIndex: 1300'),
  )
  check(
    'the sidebar icon intercepts keyboard and pointer row activation before selectPanel',
    railSource.includes("row.addEventListener('click', open, true)") &&
      railSource.includes('event.stopImmediatePropagation()') &&
      railSource.includes('openRemotePopup()'),
  )
  check('the sidebar entry announces that it opens a dialog', railSource.includes("row.setAttribute('aria-haspopup', 'dialog')"))
  check(
    'opening from a narrow drawer closes that drawer via the public layout action',
    railSource.includes("document.querySelector('[data-sidebar-drawer]:not([data-sidebar-collapsed])')") &&
      railSource.includes('ctx.layout.toggleSidebar()'),
  )
  check(
    'the More-menu path dispatches Escape to dismiss its portal menu',
    railSource.includes("row.getAttribute('role') === 'menuitem'") &&
      railSource.includes("new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })"),
  )
  check(
    'the dialog moves focus inside and traps Tab on document capture',
    railSource.includes("dialog.querySelector('[data-auraf-modal-close]')") &&
      railSource.includes("document.addEventListener('keydown', onKey, true)") &&
      railSource.includes("event.key !== 'Tab'"),
  )
  check('the dialog is programmatically focusable as a fallback', railSource.includes('tabIndex: -1'))
  check(
    'closing only closes the dialog store, never selects another main panel',
    railSource.includes('onClose: closeRemotePopup') &&
      !railSource.includes('const closeRemote =') &&
      !railSource.includes('selectPanel(returnPanelId)'),
  )
  check(
    'the sidebar More-menu entry shares the same icon interception path',
    railSource.includes("icon.closest('button, [role=\"menuitem\"]')"),
  )
}

;(async () => {
  testSourceShape()
  await testAutoPopup()
  await testStopAndExistingConnection()
  await testStartFailureAndRetry()
  await testReconnectAndExhausted()
  await testLanOnlyFallback()
  await testDirect6Timeout()
  await testQrRefresh()
  await testStopWhileClosing()
  await testOverlayHost()
  for (const item of cases) console.log((item.pass ? 'PASS' : 'FAIL') + '  ' + item.name + (item.pass ? '' : ' actual=' + JSON.stringify(item.detail)))
  const failed = cases.filter((item) => !item.pass)
  console.log(failed.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failed.length)
  process.exitCode = failed.length === 0 ? 0 : 1
})().catch((error) => {
  console.error('FAIL  remote popup test crashed:', error)
  process.exitCode = 1
})
