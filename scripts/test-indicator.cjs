// Attention contract: load the rail client factory without a browser and exercise
// the pure decision functions. No Host, no DOM: the decision is data.
//
// The v2 rule under test:
//   green = a mark this client observed (a stop while the Session was NOT the main
//           view) and nothing has acknowledged it since (the main view is the ack).
// There is deliberately no timestamp branch: v1 compared the newest session against
// a per-project "last visited" stamp, which cannot tell "you were reading it" from
// "it finished while you were away" — that is the bug this file now guards against.
const fs = require('fs')
const vm = require('vm')
const code = fs.readFileSync('packages/rail/client.js', 'utf8')

const storage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
  key: () => null,
  length: 0,
}
const sandbox = {
  window: { localStorage: storage, __ModuleLoader__: { load: (spec) => { sandbox.__spec = spec } } },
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
const isMainView = sandbox.window.__aurafIsMainView
if (typeof indicatorFor !== 'function') throw new Error('indicatorFor not exposed')
if (typeof isMainView !== 'function') throw new Error('isMainView not exposed')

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
  cases.push({ name, actual, expected, pass: JSON.stringify(actual) === JSON.stringify(expected) })
}

// Priority: what needs a decision beats what is running beats what is unread.
push('ask beats running', indicatorFor(ws, sessions, statusAsk, new Set()).kind, 'ask')
push('running (no ask)', indicatorFor(ws, sessions, statusRunning, new Set()).kind, 'running')
push('unread beats idle', indicatorFor(ws, { s2: doneSession }, null, new Set(['s2'])).kind, 'new')
push(
  'green label names the state, not a guess',
  indicatorFor(ws, { s2: doneSession }, null, new Set(['s2'])).label,
  '待查看',
)
push(
  'unread count is per workspace',
  indicatorFor(ws, { s1: doneSession, s2: doneSession }, null, new Set(['s2', 'other'])).unreadCount,
  1,
)
push('nothing unread stays idle', indicatorFor(ws, { s2: doneSession }, null, new Set()).kind, 'idle')
push(
  'stale session is NOT green (timestamp branch removed)',
  indicatorFor(ws, { s2: { ...doneSession, updatedAt: NOW - 8 * 86400000 } }, null, new Set()).kind,
  'idle',
)
push('unread + running => running', indicatorFor(ws, sessions, statusRunning, new Set(['s2'])).kind, 'running')
push('unread + ask => ask', indicatorFor(ws, sessions, statusAsk, new Set(['s2'])).kind, 'ask')

// The acknowledgement fact: only `retainedBy.mainView` counts, and it is per Session.
push('main view is an acknowledgement', isMainView({ retainedBy: { mainView: 1 } }), true)
push('no main view', isMainView({ retainedBy: {} }), false)
push('summary without retain info', isMainView({ sessionId: 's1' }), false)
push('missing session', isMainView(undefined), false)

const askOut = indicatorFor(ws, sessions, statusAsk, new Set())
push('ask session id', askOut.sessionId, 's2')
push('ask question text', askOut.ask.text, '要不要现在合并？')
push('ask options capped at 3', askOut.ask.options.length, 3)
push('ask hasData', askOut.ask.hasData, true)
push('askData empty', askDataOf({ kind: 'question', questions: [] }).hasData, false)
push(
  'plan-review is ask',
  indicatorFor(
    ws,
    { s2: doneSession },
    new Map([['s2', { running: false, pendingInteraction: { kind: 'plan-review', questions: [{ question: '批准计划？' }] } }]]),
    new Set(),
  ).kind,
  'ask',
)

// The inbox list: one array feeds the chip's count, the chip's title and the
// popover rows, so the three cannot tell different stories.
const unreadRowsFor = sandbox.window.__aurafUnreadRows
if (typeof unreadRowsFor !== 'function') throw new Error('unreadRowsFor not exposed')
const inboxItems = [{ workspaceId: 'w1', sessionIds: ['s1', 's2', 's3', 'ghost'] }]
const inboxSessions = {
  s1: { sessionId: 's1', title: '旧的完成', updatedAt: NOW - 9000 },
  s2: { sessionId: 's2', title: '新的完成', updatedAt: NOW - 1000 },
  s3: { sessionId: 's3', title: '正在看的', updatedAt: NOW - 500, retainedBy: { mainView: 1 } },
}
const rows = unreadRowsFor(inboxItems, inboxSessions, new Set(['s1', 's2', 's3', 'ghost']))
push('待查看 rows are newest first', rows.map((row) => row.id), ['s2', 's1'])
push('待查看 row carries its title', rows[0].title, '新的完成')
push('main view is never待查看', rows.some((row) => row.id === 's3'), false)
push('a mark without a summary is dropped', rows.some((row) => row.id === 'ghost'), false)
push('no marks => no rows', unreadRowsFor(inboxItems, inboxSessions, new Set()).length, 0)

// The clock reducer. The two bugs it now guards against both came from the shape of
// a session snapshot, not from the clock itself: a row with no boolean `running`
// read as "idle", which invented a start and a green dot on page load.
const evolveClock = sandbox.window.__aurafEvolveClock
if (typeof evolveClock !== 'function') throw new Error('evolveClock not exposed')
const SETTLED = 2000
const registryOf = (result) => Array.from(result.registry.entries())
const seenFor = (running, first) => new Map([['s1', { running, first, last: first }]])

push(
  'a row with no running field is not idle evidence',
  (() => {
    const out = evolveClock(new Map(), { s1: { sessionId: 's1' } }, NOW, new Map(), SETTLED)
    return [out.registry.size, out.changed]
  })(),
  [0, false],
)
push(
  'already running at first look gets no start',
  evolveClock(new Map(), { s1: { sessionId: 's1', running: true } }, NOW, new Map(), SETTLED).registry.size,
  0,
)
push(
  'settled idle then running stamps the last idle snapshot',
  registryOf(evolveClock(seenFor(false, NOW), { s1: { sessionId: 's1', running: true } }, NOW + 5000, new Map(), SETTLED)),
  [['s1', NOW]],
)
push(
  'a sub-second gap is not a start',
  evolveClock(seenFor(false, NOW), { s1: { sessionId: 's1', running: true } }, NOW + 500, new Map(), SETTLED).registry.size,
  0,
)
push(
  'a settled stop drops the clock',
  registryOf(evolveClock(seenFor(true, NOW), { s1: { sessionId: 's1', running: false } }, NOW + 5000, new Map([['s1', NOW]]), SETTLED)).length,
  0,
)
push(
  'a running turn keeps its start',
  registryOf(evolveClock(seenFor(true, NOW), { s1: { sessionId: 's1', running: true } }, NOW + 9000, new Map([['s1', NOW]]), SETTLED)),
  [['s1', NOW]],
)

// The stop detector behind the green dot. Same root cause as the clock: a snapshot
// without a boolean running field must not read as "it just finished".
const stopsToCheck = sandbox.window.__aurafStopsToCheck
if (typeof stopsToCheck !== 'function') throw new Error('stopsToCheck not exposed')
const wasRunning = new Set(['s1'])
push('missing running field is not a stop', stopsToCheck(wasRunning, { s1: { id: 's1' } }), [])
push('a session absent from the snapshot is not a stop', stopsToCheck(wasRunning, {}), [])
push('still running is not a stop', stopsToCheck(wasRunning, { s1: { running: true } }), [])
push('a boolean false is a stop', stopsToCheck(wasRunning, { s1: { running: false } }), ['s1'])

for (const c of cases) {
  console.log(
    (c.pass ? 'PASS' : 'FAIL') + '  ' + c.name + '  actual=' + JSON.stringify(c.actual) +
      ' expected=' + JSON.stringify(c.expected),
  )
}
const failed = cases.filter((c) => !c.pass)
console.log(failed.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failed.length)
process.exit(failed.length === 0 ? 0 : 1)
