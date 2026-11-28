// P20 indicator test: load the rail client factory without a browser and exercise\r\n// the pure three-state function. No Host, no DOM: the decision is data.
const fs = require('fs')
const vm = require('vm')
const code = fs.readFileSync('packages/rail/client.js', 'utf8')

const sandbox = {
  window: { __ModuleLoader__: { load: (spec) => { sandbox.__spec = spec } } },
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  document: {},
}
vm.createContext(sandbox)
vm.runInContext(code, sandbox)
const spec = sandbox.__spec
const factory = spec.factory
const ReactStub = {
  createElement: () => null,
  useState: () => [null, () => {}],
  useRef: () => ({ current: null }),
  useEffect: () => {},
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
}
factory((name) => {
  if (name === 'react') return ReactStub
  throw new Error('unexpected require ' + name)
})

const indicatorFor = sandbox.window.__aurafIndicatorFor
const askDataOf = sandbox.window.__aurafAskOf
if (typeof indicatorFor !== 'function') throw new Error('indicatorFor not exposed')

const NOW = 1795882000000
const ws = { workspaceId: 'w1', path: 'E:/x', sessionIds: ['s1', 's2'] }
const ask = {
  kind: 'question',
  sessionId: 's2',
  questions: [
    {
      id: 'q1',
      header: '确认',
      question: '要不要现在合并？',
      options: [{ label: '合并' }, { label: '稍后' }, { label: '取消' }, { label: '第四项' }],
    },
  ],
}
const runningSession = { sessionId: 's1', running: true, updatedAt: NOW - 1000 }
const doneSession = { sessionId: 's2', running: false, updatedAt: NOW - 2000 }
const sessions = { s1: runningSession, s2: doneSession }
const statusAsk = new Map([['s2', { running: false, pendingInteraction: ask, completionUnread: false }]])
const statusRunning = new Map([['s1', { running: true, pendingInteraction: undefined, completionUnread: false }]])

const cases = []
const push = (name, actual, expected) => {
  const pass = actual === expected
  cases.push({ name, actual, expected, pass })
}
push('ask beats running', indicatorFor(ws, sessions, statusAsk, {}, NOW).kind, 'ask')
push('running (no ask)', indicatorFor(ws, sessions, statusRunning, {}, NOW).kind, 'running')
push('new result', indicatorFor(ws, { s2: doneSession }, null, { w1: NOW - 600000 }, NOW).kind, 'new')
push(
  'green label says what it means',
  indicatorFor(ws, { s2: doneSession }, null, { w1: NOW - 600000 }, NOW).label,
  '待查看',
)
push('idle seen', indicatorFor(ws, { s2: doneSession }, null, { w1: NOW }, NOW).kind, 'idle')
push(
  'stale 8d',
  indicatorFor(ws, { s2: { ...doneSession, updatedAt: NOW - 8 * 86400000 } }, null, { w1: NOW }, NOW).kind,
  'stale',
)
push('no baseline stays idle', indicatorFor(ws, { s2: doneSession }, null, {}, NOW).kind, 'idle')
const askOut = indicatorFor(ws, sessions, statusAsk, {}, NOW)
push('ask session id', askOut.sessionId, 's2')
push('ask question text', askOut.ask.text, '要不要现在合并？')
push('ask options capped at 3', askOut.ask.options.length, 3)
push('ask hasData', askOut.ask.hasData, true)
push('askData empty', askDataOf({ kind: 'question', questions: [] }).hasData, false)
push('plan-review is ask', indicatorFor(
  ws,
  { s2: doneSession },
  new Map([['s2', { running: false, pendingInteraction: { kind: 'plan-review', questions: [{ question: '批准计划？' }] } }]]),
  {},
  NOW,
).kind, 'ask')
// Priority proof for the failure direction: green must NOT win over running/ask.
push(
  'unread + running => running',
  indicatorFor(ws, sessions, statusRunning, { w1: NOW - 600000 }, NOW).kind,
  'running',
)

for (const c of cases) console.log((c.pass ? 'PASS' : 'FAIL') + '  ' + c.name + '  actual=' + c.actual + ' expected=' + c.expected)
const failed = cases.filter((c) => !c.pass)
console.log(failed.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failed.length)
process.exit(failed.length === 0 ? 0 : 1)

