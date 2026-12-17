// Subagent-running test: "a session with a running child counts as running".
// Loads the rail client factory without a browser and exercises the pure
// functions only — no Host, no DOM. Result is printed as JSON for the receipt.
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const code = fs.readFileSync(path.resolve(__dirname, '..', 'packages/rail/client.js'), 'utf8')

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
const factory = sandbox.__spec.factory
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

const runningSubagentCount = sandbox.window.__aurafRunningSubagentCount
const indicatorFor = sandbox.window.__aurafIndicatorFor
if (typeof runningSubagentCount !== 'function') throw new Error('runningSubagentCount not exposed')
if (typeof indicatorFor !== 'function') throw new Error('indicatorFor not exposed')

const NOW = 1795882000000
const RECENT = NOW - 60 * 1000
const cases = []
const push = (name, actual, expected) => {
  cases.push({ name, actual, expected, pass: JSON.stringify(actual) === JSON.stringify(expected) })
}

const idle = { sessionId: 's1', running: false, updatedAt: RECENT }
const oneSession = { workspaceId: 'w1', sessionIds: ['s1'] }
const indicator = (sessions, statusMap = new Map()) => indicatorFor(oneSession, sessions, statusMap, new Set())
// ── indicatorFor: the run rule (own turn or a running child) ──────────────────
push(
  'runningSubagents:1 => running',
  indicator({ s1: { ...idle, runningSubagents: 1 } }).kind,
  'running',
)
push(
  'runningSubagents:1 => label 运行中',
  indicator({ s1: { ...idle, runningSubagents: 1 } }).label,
  '运行中',
)
push(
  'runningSubagents:0 => not running',
  indicator({ s1: { ...idle, runningSubagents: 0 } }).kind,
  'idle',
)
push(
  'no runningSubagents field => not running',
  indicator({ s1: idle }).kind,
  'idle',
)
push(
  'own turn running => running',
  indicator({ s1: { ...idle, running: true } }).kind,
  'running',
)
push(
  'own idle + child running => running',
  indicator({ s1: { ...idle, running: false, runningSubagents: 2 } }).kind,
  'running',
)
push(
  'one of two sessions has a running child => running',
  indicatorFor(
    { workspaceId: 'w1', sessionIds: ['s1', 's2'] },
    { s1: idle, s2: { sessionId: 's2', running: false, runningSubagents: 1, updatedAt: RECENT } },
    new Map(),
    new Set(),
  ).kind,
  'running',
)
push(
  'subagent wins over stale freshness',
  indicator({ s1: { sessionId: 's1', running: false, runningSubagents: 1, updatedAt: NOW - 8 * 86400000 } }).kind,
  'running',
)
push('empty workspace stays non-running', indicator({}).kind, 'idle')

// ── pending priority never conflicts with the run rule ───────────────────────
const ask = { kind: 'question', sessionId: 's2', questions: [{ question: '要不要现在合并？', options: [{ label: '合并' }] }] }
const ws = { workspaceId: 'w1', sessionIds: ['s1', 's2'] }
const sessions = {
  s1: { ...idle, runningSubagents: 1 },
  s2: { sessionId: 's2', running: false, runningSubagents: 1, updatedAt: RECENT },
}
const statusAsk = new Map([['s2', { running: false, pendingInteraction: ask }]])
push(
  'pending ask still beats a running child (ask)',
  indicatorFor(ws, sessions, statusAsk, {}, NOW).kind,
  'ask',
)
push(
  'pending ask keeps 待决策 label',
  indicatorFor(ws, sessions, statusAsk, {}, NOW).label,
  '待决策',
)
push(
  'pending ask does not suppress the run rule',
  indicatorFor(ws, sessions, new Map(), new Set(), NOW).kind,
  'running',
)
push(
  'own running still beats idle when no ask',
  indicatorFor(ws, { s1: { ...idle, running: true }, s2: sessions.s2 }, new Map(), {}, NOW).kind,
  'running',
)

// ── runningSubagentCount: the catalog contract ───────────────────────────────
const catalog = (children) => ({ values: { subagentCatalog: children } })
const projections = {
  p: catalog([{ id: 'c1', mode: 'subagent', label: 'c1' }, { id: 'c2', mode: 'subagent', label: 'c2' }]),
  c1: catalog([{ id: 'g1', mode: 'subagent', label: 'g1' }]),
}
const byId = { c1: { running: true }, c2: { running: true }, g1: { running: true } }
push(
  'two direct children running => 2',
  runningSubagentCount({ p: catalog([{ id: 'c1' }, { id: 'c2' }]) }, byId, null, 'p'),
  2,
)
push(
  'nested loaded catalog counted too => 3',
  runningSubagentCount(projections, byId, new Map(), 'p'),
  3,
)
push(
  'status map false overrides Host summary running',
  runningSubagentCount(projections, byId, new Map([['c1', { running: false }], ['c2', { running: false }]]), 'p'),
  1,
)
push(
  'status map undefined falls back to Host summary running',
  runningSubagentCount(projections, byId, new Map([['c1', { running: undefined }]]), 'p'),
  3,
)
push(
  'no catalog => 0',
  runningSubagentCount({}, byId, null, 'p'),
  0,
)
push(
  'empty catalog => 0',
  runningSubagentCount({ p: catalog([]) }, byId, null, 'p'),
  0,
)
push(
  'unknown session => 0',
  runningSubagentCount(projections, byId, null, 'nope'),
  0,
)
push(
  'empty session id => 0',
  runningSubagentCount(projections, byId, null, ''),
  0,
)
push(
  'unloaded nested catalog is invisible',
  runningSubagentCount({ p: catalog([{ id: 'c2' }]) }, { c2: { running: false }, g2: { running: true } }, null, 'p'),
  0,
)
push(
  'cycle-safe catalog terminates',
  runningSubagentCount(
    { p: catalog([{ id: 'c1' }]), c1: catalog([{ id: 'p' }, { id: 'c2' }]) },
    { c1: { running: false }, c2: { running: true } },
    null,
    'p',
  ),
  1,
)
// A blank session that is not in byId still yields no children.
push(
  'unknown parent through byId survives',
  runningSubagentCount(projections, {}, null, 'p'),
  0,
)

for (const c of cases) {
  console.log((c.pass ? 'PASS' : 'FAIL') + '  ' + c.name + '  actual=' + JSON.stringify(c.actual) + ' expected=' + JSON.stringify(c.expected))
}
const failed = cases.filter((c) => !c.pass)
const summary = {
  suite: 'subagent-running',
  total: cases.length,
  passed: cases.length - failed.length,
  failed: failed.length,
  cases,
}
console.log('RESULT ' + JSON.stringify(summary))
process.exit(failed.length === 0 ? 0 : 1)
