// Header activity stack test: load the rail client factory without a browser and
// exercise the active-session filter behind MiniWorkspaceSwitch. The decision is
// pure data (workspaces + session summaries + Session UI status map), so no Host
// and no DOM are needed. Like test-indicator.cjs, this is the assertion channel
// for a behaviour that is otherwise only visible in the running window.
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

const activeSessionsFor = sandbox.window.__aurafActiveSessionsFor
if (typeof activeSessionsFor !== 'function') throw new Error('activeSessionsFor not exposed')
// The seen baseline is a local (browser) fact; stub it so the green/idle fallback
// of the card-body status can be exercised here.
const SEEN_AT = Date.now() - 10 * 60 * 1000
sandbox.window.localStorage = {
  getItem: (key) => (String(key).indexOf('auraf.seen.') === 0 ? String(SEEN_AT) : null),
  setItem: () => {},
}
const workspaceStatus = sandbox.window.__aurafWorkspaceStatus
if (typeof workspaceStatus !== 'function') throw new Error('workspaceStatus not exposed')

const NOW = 1795882000000
const cases = []
const push = (name, actual, expected) => {
  const same = JSON.stringify(actual) === JSON.stringify(expected)
  cases.push({ name, actual: JSON.stringify(actual), expected: JSON.stringify(expected), same })
}
const ids = (rows) => rows.map((row) => row.sessionId)

// Two workspaces; one waiting decision, two working, two finished.
const workspaces = [
  { workspaceId: 'w1', title: '工作区一', sessionIds: ['s1', 's2', 's3'] },
  { workspaceId: 'w2', path: 'E:/projects/two', sessionIds: ['s4', 's5'] },
]
const sessions = {
  s1: { sessionId: 's1', running: true, updatedAt: NOW - 1000, title: '运行一' },
  s2: { sessionId: 's2', running: false, updatedAt: NOW - 5000, title: '完成二' },
  s3: { sessionId: 's3', running: false, updatedAt: NOW - 2000, title: '等待三' },
  s4: { sessionId: 's4', running: false, updatedAt: NOW - 3000, title: '完成四' },
  s5: { sessionId: 's5', running: true, updatedAt: NOW - 4000, title: '运行五' },
}
const ask = { kind: 'question', questions: [{ question: '要不要现在合并？', options: [{ label: '合并' }] }] }
const statusMap = new Map([
  ['s2', { running: false, completionUnread: true }],
  ['s3', { running: false, pendingInteraction: ask }],
  ['s4', { running: true, completionUnread: false }],
])

const rows = activeSessionsFor(workspaces, sessions, statusMap)
push('only active sessions are listed', ids(rows), ['s3', 's1', 's4', 's5'])
push('waiting outranks working', rows[0].kind, 'ask')
push('running rows carry the pulse state', rows.slice(1).map((row) => row.kind), [
  'running',
  'running',
  'running',
])
push('workspace labels resolve title then path', rows.map((row) => row.workspaceLabel), [
  '工作区一',
  '工作区一',
  'two',
  'two',
])
push('status.running counts as active', ids(activeSessionsFor(workspaces, sessions, new Map([['s4', { running: true }]]))), [
  's1',
  's4',
  's5',
])
push('green unread alone is not active', ids(activeSessionsFor(workspaces, sessions, new Map([['s2', { running: false, completionUnread: true }]]))), [
  's1',
  's5',
])
push('no status map still finds session.running', ids(activeSessionsFor(workspaces, sessions, null)), [
  's1',
  's5',
])
push(
  'a session listed by two workspaces is listed once',
  ids(activeSessionsFor([...workspaces, { workspaceId: 'w3', title: 'dup', sessionIds: ['s1'] }], sessions, statusMap)),
  ['s3', 's1', 's4', 's5'],
)
push('finished only remains empty', activeSessionsFor([workspaces[0]], { s2: sessions.s2, s3: sessions.s3 }), [])
push('unknown session ids are skipped', activeSessionsFor([{ workspaceId: 'w9', sessionIds: ['nope'] }], sessions, statusMap), [])
push('blank sessions are not invented', activeSessionsFor([], {}, null), [])

// The sort inside one state is newest first (updatedAt desc).
const runningRows = activeSessionsFor(workspaces, {
  s1: { sessionId: 's1', running: true, updatedAt: NOW - 1000, title: 'old' },
  s5: { sessionId: 's5', running: true, updatedAt: NOW - 9000, title: 'older' },
}, null)
push('newest running session comes first', ids(runningRows), ['s1', 's5'])

// ── A running subagent counts as its parent's running state ───────────────────
// Real shape: useSessions state.projectionsBySession[parent].values.subagentCatalog
// is the parent's direct children ({ id, mode, ... }); a child is running when its
// status entry says so, falling back to its own Host summary.
const parentProjections = {
  p1: { state: 'ready', values: { subagentCatalog: [{ id: 'c1', mode: 'continuable', label: 'child' }] } },
  p2: { state: 'ready', values: { subagentCatalog: [{ id: 'c2', mode: 'one-shot' }] } },
  c2: { state: 'ready', values: { subagentCatalog: [{ id: 'g1', mode: 'one-shot' }] } },
  p3: { state: 'ready', values: { subagentCatalog: [{ id: 'c4', mode: 'one-shot' }] } },
}
const family = {
  p1: { sessionId: 'p1', running: false, updatedAt: NOW - 1000, title: '父一' },
  p2: { sessionId: 'p2', running: false, updatedAt: NOW - 2000, title: '父二' },
  p3: { sessionId: 'p3', running: false, updatedAt: NOW - 3000, title: '父三' },
  c1: { sessionId: 'c1', running: false, updatedAt: NOW - 9000, title: '子一' },
  c2: { sessionId: 'c2', running: false, updatedAt: NOW - 9000, title: '子二' },
  c4: { sessionId: 'c4', running: false, updatedAt: NOW - 9000, title: '子四' },
  g1: { sessionId: 'g1', running: true, updatedAt: NOW - 9000, title: '孙' },
}
const familyWs = [{ workspaceId: 'wp', title: '父工作区', sessionIds: ['p1', 'p2', 'p3'] }]
const childRunning = new Map([['c1', { running: true }]])
push('a running subagent makes the parent active', ids(activeSessionsFor(familyWs, family, childRunning, parentProjections)), ['p1', 'p2'])
push(
  'the running-subagent count reaches the row',
  activeSessionsFor(familyWs, family, childRunning, parentProjections).map((row) => row.runningSubagents),
  [1, 1],
)
push(
  'a finished subagent does not keep the parent active',
  ids(activeSessionsFor(familyWs, family, new Map([['c1', { running: false }]]), { p1: parentProjections.p1 })),
  [],
)
push(
  "the parent's own turn still counts",
  ids(activeSessionsFor(familyWs, { ...family, p3: { ...family.p3, running: true } }, null, { p3: parentProjections.p3 })),
  ['p3'],
)

// The card-body status chip goes through workspaceStatus: running while a child
// runs, then back to the ordinary green/idle state once it finishes.
const freshSession = { sessionId: 'f1', running: false, updatedAt: Date.now() - 1000, title: '新结果' }
const oldSession = { sessionId: 'o1', running: false, updatedAt: Date.now() - 2 * 86400000, title: '旧' }
push(
  'card body: running subagent reads 运行中',
  workspaceStatus([{ ...freshSession, runningSubagents: 1 }], 'w1').kind,
  'running',
)
push('card body: no running subagent falls back to green', workspaceStatus([freshSession], 'w1').kind, 'new')
push('card body: finished subagent falls back to idle', workspaceStatus([oldSession], 'w1').kind, 'idle')
push('card body: own turn still counts as running', workspaceStatus([{ ...oldSession, running: true }], 'w1').kind, 'running')

// The collapsed deck's tooltip: the count is always there, and a pending
// decision is named only when one exists.
const deckLabel = sandbox.window.__aurafDeckLabel
if (typeof deckLabel !== 'function') throw new Error('deckLabel not exposed')
push('deck tooltip counts active sessions', deckLabel(2, 0), '2 个会话运行中，点击展开')
push(
  'deck tooltip names a pending decision',
  deckLabel(3, 1),
  '3 个会话运行中，点击展开 · 含待决策',
)

for (const item of cases) {
  console.log((item.same ? 'PASS' : 'FAIL') + '  ' + item.name + '  actual=' + item.actual + ' expected=' + item.expected)
}
const failed = cases.filter((item) => !item.same)
console.log(failed.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failed.length)
process.exit(failed.length === 0 ? 0 : 1)
