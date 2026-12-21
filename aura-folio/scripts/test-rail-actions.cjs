// Rail action wiring: load the client factory without a browser and exercise
// the main-panel inject surface. This guards the rename/archive callbacks that
// the panel itself receives from plugin.apply(); pure-function tests cannot see
// a missing `onRename` prop or a rejected archive promise that is never caught.
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const code = fs.readFileSync(path.resolve(__dirname, '..', 'packages/rail/client.js'), 'utf8')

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
  setTimeout: () => 0,
  clearTimeout: noop,
  setInterval: () => 0,
  clearInterval: noop,
  navigator: { userAgent: 'test' },
}
vm.createContext(sandbox)
vm.runInContext(code, sandbox)
const factory = sandbox.__spec.factory
const ReactStub = {
  createElement: () => null,
  useState: () => [null, noop],
  useRef: () => ({ current: null }),
  useEffect: noop,
  useCallback: (fn) => fn,
}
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

  // Wiring assertions for the UI paths that cannot be rendered without React DOM.
  truthy('StackGroup receives the rename handler', code.includes('onRename: rename'))
  truthy('the archive refusal opens an explicit confirmation', code.includes("'停止并归档'") && code.includes('archiveAfterStop'))
  truthy('new-session UI consumes the DSH access gate', code.includes("props.useRemoteAccess('session/create')"))

  for (const item of cases) console.log((item.pass ? 'PASS' : 'FAIL') + '  ' + item.name + '  actual=' + JSON.stringify(item.actual))
  const failedCases = cases.filter((item) => !item.pass)
  console.log(failedCases.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failedCases.length)
  process.exitCode = failedCases.length === 0 ? 0 : 1
})().catch((error) => {
  console.error('FAIL  rail action test crashed:', error)
  process.exitCode = 1
})
