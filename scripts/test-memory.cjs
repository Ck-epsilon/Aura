// P23 memory test: the project stack panel no longer renders a read-only memory
// card. The rail client factory must still load in a browser-less sandbox (a
// broken panel shows up there first), and the source must not carry the card's
// render tree, data attributes, debug hooks or derived fields.
//
// Live DOM evidence lives in evidence/p23-no-memory-card.js: a probe asserts the
// same absence in the running window and that cards / search / workspace columns
// still render. This script is the fast regression guard.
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
const ReactStub = {
  createElement: () => null,
  useState: () => [null, () => {}],
  useRef: () => ({ current: null }),
  useEffect: () => {},
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
}
spec.factory((name) => {
  if (name === 'react') return ReactStub
  throw new Error('unexpected require ' + name)
})

const cases = []
const push = (name, actual, expected) => {
  const pass = JSON.stringify(actual) === JSON.stringify(expected)
  cases.push({ name, actual, expected, pass })
}

// 1 · The card's whole pipeline is gone: renderer, attributes, copy, debug hooks
// and the derived fields that fed it. A stale string here means a half-removal.
const removed = [
  'MemoryCard',
  'data-auraf-memory',
  '记忆（只读）',
  '记忆 · ',
  '条 · 未决',
  '条 · 导入',
  '最近决策',
  '最后更新',
  'sectionItems',
  'importCount',
  'memoryDigest',
  'memoryStamp',
  '__aurafMemoryDigest',
  '__aurafMemoryStamp',
]
for (const token of removed) push('source has no ' + token, code.includes(token), false)

// 2 · The panel itself still ships: cards, search and the workspace column.
const kept = [
  "'data-auraf-panel': 'stack'",
  '搜索所有项目的会话',
  'auraf-group',
  '＋ 工作区',
  'function StackGroup',
]
for (const token of kept) push('panel keeps ' + token, code.includes(token), true)

// 3 · The factory still evaluates after the deletion, and the old hooks are not
// silently re-exposed on window.
push('factory exported', typeof spec.factory, 'function')
push('no digest hook on window', sandbox.window.__aurafMemoryDigest, undefined)
push('no stamp hook on window', sandbox.window.__aurafMemoryStamp, undefined)

for (const c of cases) {
  console.log((c.pass ? 'PASS' : 'FAIL') + '  ' + c.name + '  actual=' + JSON.stringify(c.actual) + ' expected=' + JSON.stringify(c.expected))
}
const failed = cases.filter((item) => !item.pass)
console.log(failed.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failed.length)
process.exit(failed.length === 0 ? 0 : 1)
