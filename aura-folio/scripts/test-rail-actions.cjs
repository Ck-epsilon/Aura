// Rail action wiring: load the client factory without a browser and exercise
// the main-panel inject surface. This guards the rename/archive callbacks that
// the panel itself receives from plugin.apply(); pure-function tests cannot see
// a missing `onRename` prop or a rejected archive promise that is never caught.
//
// The archive-undo flow is additionally driven through a deterministic minimal
// React hook runtime (state/ref/effect/callback) and a fake clock. That is not a
// real React DOM render: it checks the flow's state machine, timer and stale
// click behavior, while the toast tree assertions check its element props.
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const code = fs.readFileSync(path.resolve(__dirname, '..', 'packages/rail/client.js'), 'utf8')

// Deterministic timers used by the archive-undo hook.
let fakeNow = 0
let nextTimerId = 1
const fakeTimers = new Map()
const fakeSetTimeout = (fn, ms) => {
  const id = nextTimerId++
  fakeTimers.set(id, { at: fakeNow + Math.max(0, Number(ms) || 0), fn })
  return id
}
const fakeClearTimeout = (id) => {
  fakeTimers.delete(id)
}
const resetTimers = () => {
  fakeTimers.clear()
  fakeNow = 0
  nextTimerId = 1
}
const advanceTimers = (ms) => {
  const target = fakeNow + ms
  for (;;) {
    let picked = null
    for (const [id, timer] of fakeTimers) {
      if (timer.at <= target && (picked === null || timer.at < picked.timer.at)) picked = { id, timer }
    }
    if (picked === null) break
    fakeTimers.delete(picked.id)
    fakeNow = picked.timer.at
    picked.timer.fn()
  }
  fakeNow = target
}
const timerOffsets = () => [...fakeTimers.values()].map((timer) => timer.at - fakeNow)
const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve))

// Minimal hook runtime. It keeps hook slots by call order and runs effects when
// their dependencies change, enough to exercise useArchiveFlow without React DOM.
function createHookHarness() {
  let active = null
  const sameDeps = (a, b) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(initial) {
      const instance = active
      const index = instance.index++
      if (!(index in instance.hooks)) {
        instance.hooks[index] = typeof initial === 'function' ? initial() : initial
      }
      const set = (value) => {
        if (instance.unmounted) return
        instance.hooks[index] = typeof value === 'function' ? value(instance.hooks[index]) : value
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
  function renderHook(useHook) {
    const instance = { hooks: [], effectSlots: [], pendingEffects: [], index: 0, unmounted: false }
    let value
    const render = () => {
      if (instance.unmounted) return value
      active = instance
      instance.index = 0
      instance.pendingEffects = []
      try {
        value = useHook()
      } finally {
        active = null
      }
      for (const item of instance.pendingEffects) {
        const previous = instance.effectSlots[item.index]
        if (previous && item.deps !== undefined && Array.isArray(previous.deps) && sameDeps(previous.deps, item.deps)) {
          continue
        }
        if (previous && typeof previous.cleanup === 'function') previous.cleanup()
        const cleanup = item.effect()
        instance.effectSlots[item.index] = {
          deps: item.deps,
          cleanup: typeof cleanup === 'function' ? cleanup : undefined,
        }
      }
      return value
    }
    render()
    return {
      render,
      get value() {
        return value
      },
      unmount() {
        instance.unmounted = true
        for (const slot of instance.effectSlots) {
          if (slot && typeof slot.cleanup === 'function') slot.cleanup()
          if (slot) slot.cleanup = undefined
        }
      },
    }
  }
  return { React, renderHook }
}

const hookHarness = createHookHarness()
const ReactStub = hookHarness.React

const storage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
  key: () => null,
  length: 0,
}
const noop = () => {}
const element = () => ({
  style: {},
  dataset: {},
  classList: { add: noop, remove: noop, contains: () => false },
  setAttribute: noop,
  removeAttribute: noop,
  appendChild: noop,
  removeChild: noop,
  remove: noop,
  addEventListener: noop,
  removeEventListener: noop,
})
const documentStub = {
  visibilityState: 'visible',
  title: '',
  body: element(),
  head: { appendChild: noop },
  createElement: element,
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  removeEventListener: noop,
}
const sandbox = {
  window: {
    localStorage: storage,
    __AURAFOLIO_DESKTOP__: true,
    __ModuleLoader__: { load: (spec) => { sandbox.__spec = spec } },
    addEventListener: noop,
    removeEventListener: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
  },
  document: documentStub,
  console: { log: noop, warn: noop, error: noop },
  setTimeout: fakeSetTimeout,
  clearTimeout: fakeClearTimeout,
  setInterval: () => 0,
  clearInterval: noop,
  navigator: { userAgent: 'test' },
}
vm.createContext(sandbox)
vm.runInContext(code, sandbox)
const factory = sandbox.__spec.factory
const plugin = factory((name) => {
  if (name === 'react') return ReactStub
  throw new Error('unexpected require ' + name)
})

const cases = []
const push = (name, actual, expected) => {
  cases.push({ name, actual, expected, pass: JSON.stringify(actual) === JSON.stringify(expected) })
}
const truthy = (name, value) => cases.push({ name, actual: Boolean(value), expected: true, pass: Boolean(value) })

// Long titles stay complete in data and search; CSS, not string surgery, owns
// visual ellipsis. A query matching the tail must find the session.
const titleMatches = sandbox.window.__aurafTitleMatches
truthy('full-title search predicate is exposed', typeof titleMatches === 'function')
const longSessionTitle = 'Quarterly Review ' + '甲'.repeat(42) + ' — Final Unique Marker'
push('long title is not shortened to 34 characters', sandbox.window.__aurafUnreadRows(
  [{ sessionIds: ['long-session'] }],
  { 'long-session': { title: longSessionTitle } },
  new Set(['long-session']),
)[0].title, longSessionTitle)
push('tail match finds a long title', titleMatches({ title: longSessionTitle }, 'final unique marker'), true)
push('middle match finds a long CJK title', titleMatches({ title: longSessionTitle }, '甲甲甲甲甲'), true)
push('missing search text stays unmatched', titleMatches({ title: longSessionTitle }, 'not-present'), false)
push('untitled fallback remains readable', titleMatches({}, '未命名会话'), true)
push('blank fallback remains readable', titleMatches({ blank: true }, '新会话'), true)
push('legacy shortTitle helper is gone', code.includes('shortTitle'), false)

// A Host refusal names the work that must stop; anything else must stay a plain error.
const refusal = sandbox.window.__aurafArchiveRefusal
const describe = sandbox.window.__aurafDescribeArchiveActivity
truthy('archive refusal classifier is exposed', typeof refusal === 'function')
truthy('archive activity formatter is exposed', typeof describe === 'function')
const active = Object.assign(new Error('active'), {
  name: 'WorkspaceArchiveError',
  rpcError: {
    code: 'workspace/session-active',
    details: { activity: [{ kind: 'job', items: [{ id: 'j1', label: 'build' }] }, { kind: 'turn' }] },
  },
})
push('active refusal exposes the activity list', refusal(active) && refusal(active).length, 2)
push('other errors are not mistaken for an active refusal', refusal(new Error('missing')), null)
push('activity family names are humanized', describe(refusal(active)), ['后台任务：build', '会话正在运行'])

// Run apply() with a minimal context and read the main-panel inject factory.
const registrations = []
const renameCalls = []
const archiveCalls = []
const unarchiveCalls = []
const prefs = {
  get: () => ({ remotePanel: true }),
  subscribe: () => noop,
}
const ctx = {
  aurafolio: {
    features: { register: noop },
    prefs,
    version: 'test',
    formatRelative: () => '',
  },
  slots: {
    inject: (_name, callback) => {
      const dispose = callback()
      return typeof dispose === 'function' ? dispose : noop
    },
    register: (options, component) => {
      registrations.push({ options, component })
      return noop
    },
  },
  uiWorkspace: {
    openSession: noop,
    archiveSession: async (...args) => {
      archiveCalls.push(args)
    },
    unarchiveSession: async (...args) => {
      unarchiveCalls.push(args)
    },
    pickDirectory: async () => null,
    startSession: noop,
  },
  workspaces: {
    rename: async (...args) => {
      renameCalls.push(args)
    },
    delete: async () => {},
    insertSessionBefore: async () => {},
    create: async () => {},
  },
  layout: { selectPanel: noop, panelInfo: { get: () => ({ activePanelId: null }), subscribe: () => noop } },
  remote: {},
  inject: noop,
  effect: (effect) => {
    const dispose = effect()
    if (typeof dispose === 'function') dispose()
    return noop
  },
}

plugin.apply(ctx)
const main = registrations.find((entry) => entry.options.name === 'main' && typeof entry.options.inject === 'function')
truthy('the project-stack main panel registers', Boolean(main))
const props = main && typeof main.options.inject === 'function' ? main.options.inject() : null
truthy('main panel inject exposes renameWorkspace', Boolean(props) && typeof props.renameWorkspace === 'function')
truthy('main panel inject exposes archiveSession', Boolean(props) && typeof props.archiveSession === 'function')
truthy('main panel inject exposes the official unarchiveSession', Boolean(props) && typeof props.unarchiveSession === 'function')
truthy('main panel inject exposes a toast bridge', Boolean(props) && typeof props.notify === 'function')

;(async () => {
  const renamed = await props.renameWorkspace('w1', 'New name')
  push('renameWorkspace forwards workspace id and title', renameCalls[0], ['w1', 'New name'])
  push('renameWorkspace reports success', renamed, true)
  ctx.workspaces.rename = async () => {
    throw new Error('rename refused')
  }
  const failed = await props.renameWorkspace('w1', 'New name')
  push('renameWorkspace resolves false on a Host refusal', failed, false)

  await props.archiveSession('s1', { stopActivity: true })
  push('archiveSession forwards stopActivity to the workspace service', archiveCalls[0], ['s1', { stopActivity: true }])

  await props.unarchiveSession('s-undo')
  push('unarchiveSession forwards the archived session id', unarchiveCalls[0], ['s-undo'])

  const officialUnarchive = ctx.uiWorkspace.unarchiveSession
  delete ctx.uiWorkspace.unarchiveSession
  const legacyProps = main.options.inject()
  push('older hosts lacking unarchiveSession expose no actionable undo', typeof legacyProps.unarchiveSession, 'undefined')
  truthy('archiveSession still works on older hosts', typeof legacyProps.archiveSession === 'function')
  ctx.uiWorkspace.unarchiveSession = officialUnarchive

  // Wiring assertions for the UI paths that cannot be rendered without React DOM.
  truthy('StackGroup receives the rename handler', code.includes('onRename: rename'))
  truthy('the archive refusal opens an explicit confirmation', code.includes("'停止并归档'") && code.includes('archiveAfterStop'))
  truthy('new-session UI consumes the DSH access gate', code.includes("props.useRemoteAccess('session/create')"))
  truthy('StackPanel passes the injected official entry into the archive flow', code.includes('unarchive: props.unarchiveSession'))
  truthy('main inject checks official support before exposing the undo entry', code.includes("typeof ctx.uiWorkspace.unarchiveSession === 'function'"))
  truthy('toast renders through a live status region', code.includes("role: 'status'") && code.includes("'aria-live': 'polite'"))
  truthy('toast uses a native button control', code.includes("className: 'auraf-undo-btn'") && code.includes("type: 'button'"))
  truthy('undo calls the official entry with the archived notice id', code.includes('unarchive(current.id)'))
  truthy('archive success wires into the undo notice', code.includes('Promise.resolve(archive(id)).then(archived, report)'))

  // Archive undo helpers + presentational toast tree.
  const undo = sandbox.window.__aurafArchiveUndo
  truthy('archive undo test surface is exposed', Boolean(undo) && typeof undo.useArchiveFlow === 'function' && typeof undo.ArchiveUndoToast === 'function')
  push('archived message includes the session title', undo.message({ state: 'archived', title: 'Alpha' }), '已归档「Alpha」')
  push('archived action label is undo', undo.actionLabel({ state: 'archived' }), '撤销')
  push('failed action offers retry', undo.actionLabel({ state: 'failed' }), '重试')
  push('archived snackbar lifetime is 7 seconds', undo.delay({ state: 'archived' }), 7000)
  push('undo success feedback lifetime is shorter', undo.delay({ state: 'undone' }), 3200)
  push('pending undo has no dismissal timer', undo.delay({ state: 'undoing' }), 0)

  const clickTokens = []
  let hoverState = null
  const toastTree = undo.ArchiveUndoToast({
    notice: { token: 7, id: 's1', title: 'Alpha', state: 'archived', error: '' },
    onUndo: (token) => clickTokens.push(token),
    onHoverChange: (value) => { hoverState = value },
    onFocusChange: noop,
  })
  push('snackbar root is a status live region', [toastTree.type, toastTree.props.role, toastTree.props['aria-live']], ['div', 'status', 'polite'])
  push('snackbar is fixed to a corner, not a modal overlay', [toastTree.props.style.position, toastTree.props.style.zIndex], ['fixed', 955])
  const toastButton = toastTree.children.find((child) => child && child.type === 'button')
  truthy('snackbar renders a native type=button control', Boolean(toastButton) && toastButton.props.type === 'button')
  truthy('snackbar shows the archived session title', toastTree.children.some((child) => child && Array.isArray(child.children) && child.children.some((text) => typeof text === 'string' && text.includes('已归档「Alpha」'))))
  push('snackbar button says undo', toastButton && toastButton.children, ['撤销'])
  if (toastButton) toastButton.props.onClick()
  push('snackbar button passes its own notice token', clickTokens, [7])
  if (typeof toastTree.props.onMouseEnter === 'function') toastTree.props.onMouseEnter()
  push('hovering the snackbar pauses through its handler', hoverState, true)
  const undoingTree = undo.ArchiveUndoToast({ notice: { token: 7, id: 's1', title: 'Alpha', state: 'undoing', error: '' }, onUndo: noop })
  const undoingButton = undoingTree.children.find((child) => child && child.type === 'button')
  push('undo button disables while the official call is pending', undoingButton && undoingButton.props.disabled, true)
  const doneTree = undo.ArchiveUndoToast({ notice: { token: 7, id: 's1', title: 'Alpha', state: 'undone', error: '' } })
  push('restored snackbar has no undo control', doneTree.children.filter((child) => child && child.type === 'button').length, 0)

  // 1) Archive success shows the snackbar; undo calls the same id once and reports success.
  resetTimers()
  const undoFlowCalls = []
  let resolveUndo = null
  const flow1 = hookHarness.renderHook(() =>
    undo.useArchiveFlow({
      archive: (id, options) => {
        undoFlowCalls.push(['archive', id, options])
        return Promise.resolve()
      },
      unarchive: (id) => {
        undoFlowCalls.push(['unarchive', id])
        return new Promise((resolve) => { resolveUndo = resolve })
      },
      byId: { s1: { id: 's1', title: 'Alpha' } },
      notify: noop,
    }))
  flow1.value.requestArchive('s1')
  await flushMicrotasks()
  flow1.render()
  const notice1 = flow1.value.undoNotice
  push('successful archive shows undo snackbar for the archived id', notice1 && [notice1.id, notice1.title, notice1.state], ['s1', 'Alpha', 'archived'])
  push('successful archive schedules the 7s undo window', timerOffsets(), [7000])
  if (notice1) {
    flow1.value.setUndoFocused(true)
    flow1.render()
    push('focus on the archive notice pauses its timer', fakeTimers.size, 0)
    flow1.value.undoArchive(notice1.token)
    flow1.value.undoArchive(notice1.token)
    push('double click sends exactly one unarchive call', undoFlowCalls.filter((call) => call[0] === 'unarchive'), [['unarchive', 's1']])
    flow1.render()
    push('pending undo keeps the action visibly disabled', [flow1.value.undoNotice.state, undo.actionLabel(flow1.value.undoNotice)], ['undoing', '撤销中…'])
    push('pending undo has no dismissal timer while awaiting the Host', fakeTimers.size, 0)
    if (typeof resolveUndo === 'function') resolveUndo()
    await flushMicrotasks()
    flow1.render()
    push('undo success is reported in the snackbar', [flow1.value.undoNotice.state, undo.message(flow1.value.undoNotice)], ['undone', '已恢复「Alpha」'])
    push('undo success clears stale action focus and schedules the shorter confirmation lifetime', timerOffsets(), [3200])
    advanceTimers(3199)
    flow1.render()
    truthy('undo confirmation stays until its timer ends', flow1.value.undoNotice !== null)
    advanceTimers(1)
    flow1.render()
    push('undo confirmation dismisses at its timeout', flow1.value.undoNotice, null)
  }
  push('archive flow never re-issues archive during undo', undoFlowCalls.filter((call) => call[0] === 'archive').length, 1)

  // 2) Two rapid archives: the latest toast wins; an old click or timer cannot undo it.
  resetTimers()
  const staleCalls = []
  const flow2 = hookHarness.renderHook(() =>
    undo.useArchiveFlow({
      archive: () => Promise.resolve(),
      unarchive: (id) => {
        staleCalls.push(id)
        return Promise.resolve()
      },
      byId: { a: { id: 'a', title: 'First' }, b: { id: 'b', title: 'Second' } },
    }))
  flow2.value.requestArchive('a')
  await flushMicrotasks()
  flow2.render()
  const firstNotice = flow2.value.undoNotice
  truthy('first archive shows its own undo snackbar', firstNotice && firstNotice.id === 'a')
  advanceTimers(3000)
  flow2.render()
  flow2.value.requestArchive('b')
  await flushMicrotasks()
  flow2.render()
  const secondNotice = flow2.value.undoNotice
  push('last archive replaces the visible undo target', secondNotice && [secondNotice.id, secondNotice.title, secondNotice.state], ['b', 'Second', 'archived'])
  push('replacement resets the undo window to 7s from now', timerOffsets(), [7000])
  if (firstNotice) flow2.value.undoArchive(firstNotice.token)
  flow2.render()
  push('stale undo click does not call unarchive for a replaced notice', staleCalls, [])
  advanceTimers(6999)
  flow2.render()
  truthy('replacement notice is still visible just before its timer', flow2.value.undoNotice && flow2.value.undoNotice.id === 'b')
  advanceTimers(1)
  flow2.render()
  push('replacement notice dismisses with its own timer', flow2.value.undoNotice, null)

  // 3) Failure feedback and retry, including a synchronous throw from the official call.
  resetTimers()
  let shouldFail = true
  const retryCalls = []
  const flow3 = hookHarness.renderHook(() =>
    undo.useArchiveFlow({
      archive: () => Promise.resolve(),
      unarchive: (id) => {
        retryCalls.push(id)
        return shouldFail ? Promise.reject(new Error('offline')) : Promise.resolve()
      },
      byId: { s1: { id: 's1', title: 'Alpha' } },
    }))
  flow3.value.requestArchive('s1')
  await flushMicrotasks()
  flow3.render()
  const failedToken = flow3.value.undoNotice.token
  flow3.value.undoArchive(failedToken)
  await flushMicrotasks()
  flow3.render()
  push('undo failure is reported in the snackbar', [flow3.value.undoNotice.state, undo.message(flow3.value.undoNotice), undo.actionLabel(flow3.value.undoNotice)], ['failed', '恢复「Alpha」失败：offline', '重试'])
  push('failed undo stays visible for another 7s', timerOffsets(), [7000])
  shouldFail = false
  flow3.value.undoArchive(flow3.value.undoNotice.token)
  flow3.render()
  push('retry after failure calls the same archived id again', retryCalls, ['s1', 's1'])
  await flushMicrotasks()
  flow3.render()
  push('retry success reports restored state', [flow3.value.undoNotice.state, undo.message(flow3.value.undoNotice)], ['undone', '已恢复「Alpha」'])

  resetTimers()
  const flow3b = hookHarness.renderHook(() =>
    undo.useArchiveFlow({
      archive: () => Promise.resolve(),
      unarchive: () => {
        throw new Error('sync blew up')
      },
      byId: { s1: { id: 's1', title: 'Alpha' } },
    }))
  flow3b.value.requestArchive('s1')
  await flushMicrotasks()
  flow3b.render()
  flow3b.value.undoArchive(flow3b.value.undoNotice.token)
  await flushMicrotasks()
  flow3b.render()
  push('synchronous unarchive throw becomes failure feedback', [flow3b.value.undoNotice.state, undo.message(flow3b.value.undoNotice)], ['failed', '恢复「Alpha」失败：sync blew up'])

  // 4) Hover and focus pause the timer; unmount clears it and in-flight settlement is ignored.
  resetTimers()
  let resolveLate = null
  const flow4 = hookHarness.renderHook(() =>
    undo.useArchiveFlow({
      archive: () => Promise.resolve(),
      unarchive: () => new Promise((resolve) => { resolveLate = resolve }),
      byId: { s1: { id: 's1', title: 'Alpha' } },
    }))
  flow4.value.requestArchive('s1')
  await flushMicrotasks()
  flow4.render()
  flow4.value.setUndoHovered(true)
  flow4.render()
  push('hovering pauses the undo dismissal timer', fakeTimers.size, 0)
  advanceTimers(20000)
  flow4.render()
  truthy('hovered snackbar outlives the normal timeout', flow4.value.undoNotice !== null)
  flow4.value.setUndoHovered(false)
  flow4.render()
  push('leaving hover starts a fresh undo window', timerOffsets(), [7000])
  flow4.value.setUndoFocused(true)
  flow4.render()
  push('keyboard focus on the undo control also pauses dismissal', fakeTimers.size, 0)
  flow4.value.setUndoFocused(false)
  flow4.render()
  advanceTimers(7000)
  flow4.render()
  push('unhovered and unfocused snackbar dismisses at 7s', flow4.value.undoNotice, null)
  flow4.value.requestArchive('s1')
  await flushMicrotasks()
  flow4.render()
  push('new archive notice schedules a timer after a previous dismissal', fakeTimers.size, 1)
  flow4.unmount()
  push('unmount clears the pending dismissal timer', fakeTimers.size, 0)

  resetTimers()
  let resolveUnmounted = null
  const flow4b = hookHarness.renderHook(() =>
    undo.useArchiveFlow({
      archive: () => Promise.resolve(),
      unarchive: () => new Promise((resolve) => { resolveUnmounted = resolve }),
      byId: { s1: { id: 's1', title: 'Alpha' } },
    }))
  flow4b.value.requestArchive('s1')
  await flushMicrotasks()
  flow4b.render()
  flow4b.value.undoArchive(flow4b.value.undoNotice.token)
  flow4b.render()
  flow4b.unmount()
  if (typeof resolveUnmounted === 'function') resolveUnmounted()
  await flushMicrotasks()
  push('in-flight undo settling after unmount schedules nothing', fakeTimers.size, 0)

  // 5) Older Host without unarchive: no fake action. Existing refusal/error paths stay intact.
  resetTimers()
  const legacyFlow = hookHarness.renderHook(() =>
    undo.useArchiveFlow({
      archive: () => Promise.resolve(),
      unarchive: undefined,
      byId: { s1: { id: 's1', title: 'Alpha' } },
    }))
  legacyFlow.value.requestArchive('s1')
  await flushMicrotasks()
  legacyFlow.render()
  push('archive success without official unarchive shows no fake undo', legacyFlow.value.undoNotice, null)
  push('no dismissal timer appears without unarchive support', fakeTimers.size, 0)

  resetTimers()
  const refusalArgs = []
  const refusalFlow = hookHarness.renderHook(() =>
    undo.useArchiveFlow({
      archive: (id, options) => {
        refusalArgs.push([id, options])
        if (!options) {
          const error = new Error('active')
          error.name = 'WorkspaceArchiveError'
          error.rpcError = { code: 'workspace/session-active', details: { activity: [{ kind: 'turn' }] } }
          return Promise.reject(error)
        }
        return Promise.resolve()
      },
      unarchive: () => Promise.resolve(),
      byId: { s1: { id: 's1', title: 'Running work' } },
    }))
  refusalFlow.value.requestArchive('s1')
  await flushMicrotasks()
  refusalFlow.render()
  push('running-session archive still opens the stop-and-archive confirmation', [refusalFlow.value.archiveConfirm && refusalFlow.value.archiveConfirm.sessionId, refusalFlow.value.undoNotice], ['s1', null])
  refusalFlow.value.archiveAfterStop()
  refusalFlow.render()
  await flushMicrotasks()
  refusalFlow.render()
  push('stop-and-archive still forwards stopActivity', refusalArgs[1], ['s1', { stopActivity: true }])
  push('successful archive after stop now offers undo for that id', refusalFlow.value.undoNotice && refusalFlow.value.undoNotice.id, 's1')

  resetTimers()
  const notices = []
  const failFlow = hookHarness.renderHook(() =>
    undo.useArchiveFlow({
      archive: () => Promise.reject(new Error('boom')),
      unarchive: () => Promise.resolve(),
      byId: { s1: { id: 's1', title: 'Alpha' } },
      notify: (message) => notices.push(message),
    }))
  failFlow.value.requestArchive('s1')
  await flushMicrotasks()
  failFlow.render()
  push('non-running archive failure still uses the existing error toast', notices, ['归档失败：boom'])
  push('failed archive does not show an undo snackbar', failFlow.value.undoNotice, null)
  push(
    'running session cards no longer reference the removed Loop band state',
    code.includes('band.paused'),
    false,
  )

  for (const item of cases) console.log((item.pass ? 'PASS' : 'FAIL') + '  ' + item.name + '  actual=' + JSON.stringify(item.actual))
  const failedCases = cases.filter((item) => !item.pass)
  console.log(failedCases.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failedCases.length)
  process.exitCode = failedCases.length === 0 ? 0 : 1
})().catch((error) => {
  console.error('FAIL  rail action test crashed:', error)
  process.exitCode = 1
})
