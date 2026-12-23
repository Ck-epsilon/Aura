// Rail loop-task mapping and display: paused fields must reach the rail task
// model, and stale nextRunAt / delay reasons must not read as a live countdown.
// Old Host payloads without paused fields must keep their existing wording.
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const code = fs.readFileSync(path.resolve(__dirname, '..', 'packages/rail/client.js'), 'utf8')

const noop = () => {}
const storage = {
  getItem: () => null,
  setItem: noop,
  removeItem: noop,
  key: () => null,
  length: 0,
}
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
const sandbox = {
  window: {
    localStorage: storage,
    __ModuleLoader__: { load: (spec) => { sandbox.__spec = spec } },
    addEventListener: noop,
    removeEventListener: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
  },
  document: {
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
  },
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
factory((name) => {
  if (name === 'react') return ReactStub
  throw new Error('unexpected require ' + name)
})

const cases = []
const push = (name, actual, expected) => {
  cases.push({ name, actual, expected, pass: JSON.stringify(actual) === JSON.stringify(expected) })
}
const truthy = (name, value) => cases.push({ name, actual: Boolean(value), expected: true, pass: Boolean(value) })

const api = sandbox.window.__aurafLoop
truthy('rail loop test surface is exposed', Boolean(api) && typeof api.adopt === 'function' && typeof api.badgeInfo === 'function')
if (api) {
  const base = 1_800_000_000_000
  const fmt = (value) => 'at ' + value
  const pausedTask = {
    id: 'p1',
    sessionId: 's1',
    dynamic: false,
    intervalMs: 600000,
    nextRunAt: base + 1000,
    runs: 4,
    awaitingDelay: true,
    lastDelayReason: '旧延迟',
    paused: true,
    pausedAt: base - 5000,
  }
  const activeTask = { id: 'a1', sessionId: 's1', intervalMs: 300000, nextRunAt: base + 120000, runs: 1 }
  const activeWaiting = {
    id: 'a2',
    sessionId: 's2',
    dynamic: true,
    nextRunAt: base + 180000,
    awaitingDelay: true,
    lastDelayReason: '等工具',
  }
  const legacyTask = { id: 'old', sessionId: 's3', intervalMs: 900000, nextRunAt: base + 900000 }
  const badPaused = { id: 'bad', sessionId: 's4', paused: true, pausedAt: -1, intervalMs: 60000, nextRunAt: base + 2000 }

  const payload = () => ({ tasks: [pausedTask, activeTask, activeWaiting, legacyTask, badPaused] })
  push('first loop payload is adopted as a change', api.adopt(payload()), true)
  push('republishing identical task fields does not notify', api.adopt(payload()), false)
  push(
    'pausing an existing task id triggers a repaint',
    api.adopt({ tasks: [pausedTask, { ...activeTask, paused: true, pausedAt: base + 5 }, activeWaiting, legacyTask, badPaused] }),
    true,
  )
  push('same-id pause transition reaches the rail task model', api.forSession('s1').map((task) => [task.id, task.paused, task.pausedAt]), [['p1', true, base - 5000], ['a1', true, base + 5]])
  push('resuming an existing task id also triggers a repaint', api.adopt(payload()), true)
  push('republishing after resume is quiet again', api.adopt(payload()), false)
  const mapped = api.tasks()
  const mPaused = mapped[0]
  const mActive = mapped[1]
  const mWaiting = mapped[2]
  const mOld = mapped[3]
  const mBad = mapped[4]

  push('adopting a paused task carries paused and pausedAt', [mPaused.paused, mPaused.pausedAt], [true, base - 5000])
  push('active tasks map paused false and pausedAt 0', [mActive.paused, mActive.pausedAt], [false, 0])
  push('legacy task missing paused fields maps safely', [mOld.paused, mOld.pausedAt, mOld.nextRunAt], [false, 0, base + 900000])
  push('missing or negative pausedAt normalizes to 0', mBad.pausedAt, 0)
  push('adoption never mutates the Host payload object', Object.prototype.hasOwnProperty.call(legacyTask, 'paused'), false)
  push('session lookup still groups paused and active tasks', api.forSession('s1').map((task) => [task.id, task.paused]), [['p1', true], ['a1', false]])

  const pausedLine = api.taskLine(mPaused, fmt)
  push('paused task line names its interval and paused state', pausedLine, 'p1 · 10m · 已暂停')
  truthy('paused line drops the stale next time and delay reason', !pausedLine.includes('下次') && !pausedLine.includes('旧延迟'))

  const allPausedBadge = api.badgeInfo([mPaused, mBad], fmt)
  push('all-paused session badge says paused', allPausedBadge && [allPausedBadge.paused, allPausedBadge.title], [true, '循环 2 个 · 已暂停'])
  truthy('all-paused badge never claims a next run or stale delay', !allPausedBadge.title.includes('下次') && !allPausedBadge.title.includes('旧延迟'))

  const mixedBadge = api.badgeInfo([mPaused, mActive], fmt)
  push('mixed session badge picks only an active next run and counts paused', mixedBadge && [mixedBadge.paused, mixedBadge.title], [false, '循环 2 个 · 1 个已暂停 · 下次 at ' + (base + 120000)])
  truthy('mixed badge ignores the paused task stale reason', !mixedBadge.title.includes('旧延迟'))
  push('fully active badge keeps the old wording', api.badgeInfo([mActive], fmt).title, '循环 1 个 · 下次 at ' + (base + 120000))
  push('an active awaiting-delay task still reports its reason', api.badgeInfo([mActive, mWaiting], fmt).title, '循环 2 个 · 下次 at ' + (base + 120000) + ' · 等工具')

  const pausedBand = api.bandInfo([mPaused], fmt)
  push('all-paused band says paused in its visible row', pausedBand && [pausedBand.paused, pausedBand.label], [true, '◔ 1 个 · 已暂停'])
  push('all-paused band tooltip is only the paused task line', pausedBand && pausedBand.title, 'p1 · 10m · 已暂停')
  truthy('paused awaitingDelay is not shown as 等延迟', !pausedBand.label.includes('等延迟'))

  const mixedBand = api.bandInfo([mPaused, mActive], fmt)
  push('mixed band counts paused and omits the stale delay flag', mixedBand && [mixedBand.paused, mixedBand.label], [false, '◔ 2 个 · 1 个已暂停'])
  push('mixed band tooltip keeps paused and active lines distinct', mixedBand && mixedBand.title.split('\n'), ['p1 · 10m · 已暂停', 'a1 · 5m · 下次 at ' + (base + 120000)])
  push('an active awaiting-delay task still shows 等延迟', api.bandInfo([mPaused, mWaiting], fmt).label, '◔ 2 个 · 1 个已暂停 · 等延迟')
  push('paused line stays paused beside an active waiting task', api.bandInfo([mPaused, mWaiting], fmt).title.split('\n')[0], 'p1 · 10m · 已暂停')

  push('legacy active task keeps the old task line', api.taskLine(mOld, fmt), 'old · 15m · 下次 at ' + (base + 900000))
  push('legacy active band keeps the old visible label', api.bandInfo([mOld], fmt).label, '◔ 1 个')
  const legacyBadge = api.badgeInfo([mOld], fmt)
  push('legacy active badge keeps the old wording', [legacyBadge.paused, legacyBadge.title], [false, '循环 1 个 · 下次 at ' + (base + 900000)])
  push('normalized zero pausedAt still displays a paused task', api.taskLine(mBad, fmt), 'bad · 1m · 已暂停')
}

truthy('session-card loop badge uses paused-aware info', code.includes('loopBadgeInfo(loops, formatRelative)'))
truthy('loop band uses paused-aware info', code.includes('loopBandInfo(loopTasks, formatRelative)'))
truthy('loop-read mapping carries paused and pausedAt', code.includes('paused: task.paused === true') && code.includes('pausedAt: Number.isFinite(pausedAt)'))

for (const item of cases) console.log((item.pass ? 'PASS' : 'FAIL') + '  ' + item.name + '  actual=' + JSON.stringify(item.actual))
const failures = cases.filter((item) => !item.pass)
console.log(failures.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failures.length)
process.exitCode = failures.length === 0 ? 0 : 1
