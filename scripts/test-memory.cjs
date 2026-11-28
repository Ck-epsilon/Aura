// P22 memory test: load the rail client factory without a browser and exercise
// the pure read-only digest. No Host, no DOM, no filesystem: the card's numbers
// are data, so they can be asserted on a fixture.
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

const digest = sandbox.window.__aurafMemoryDigest
const stamp = sandbox.window.__aurafMemoryStamp
if (typeof digest !== 'function') throw new Error('memoryDigest not exposed')
if (typeof stamp !== 'function') throw new Error('memoryStamp not exposed')

const dossier = [
  '# 项目档案',
  '',
  '## 约定',
  '- 证据优先',
  '- 不谎报状态',
  '',
  '## 决策',
  '- 决策一',
  '- 决策二',
  '- 决策三',
  '- 决策四',
  '',
  '## 未决',
  '- 未决一',
  '',
  '## 历史（导入）',
  '',
  '- 老结论一',
  '  来源: session-aaa · 2026-11-28',
  '- 老结论二',
  '  来源: session-bbb · 2026-11-27',
  '',
].join('\n')

const cases = []
const push = (name, actual, expected) => {
  const pass = JSON.stringify(actual) === JSON.stringify(expected)
  cases.push({ name, actual, expected, pass })
}

const sample = digest(dossier, 1000, 2000)
push('notes count', sample.notes, 2)
push('open count', sample.open, 1)
push('imports count', sample.imports, 2)
push('newest mtime wins', sample.updatedAt, 2000)
push('last three decisions in file order', sample.decisions, ['决策二', '决策三', '决策四'])

const empty = digest('', 0, 0)
push('empty notes', empty.notes, 0)
push('empty open', empty.open, 0)
push('empty imports', empty.imports, 0)
push('empty decisions', empty.decisions, [])
push('empty stamp is a dash', stamp(empty.updatedAt), '—')
push('stamp shape', /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(stamp(2000)), true)

// Headings are exact: a section called "约定（草案）" must not feed "约定".
const nearMiss = digest('## 约定（草案）\n- x\n## 未决\n- y\n', 0, 0)
push('section name is exact', [nearMiss.notes, nearMiss.open], [0, 1])

for (const c of cases) {
  console.log((c.pass ? 'PASS' : 'FAIL') + '  ' + c.name + '  actual=' + JSON.stringify(c.actual) + ' expected=' + JSON.stringify(c.expected))
}
const failed = cases.filter((item) => !item.pass)
console.log(failed.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failed.length)
process.exit(failed.length === 0 ? 0 : 1)
