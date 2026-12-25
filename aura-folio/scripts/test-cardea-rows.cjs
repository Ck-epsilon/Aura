'use strict'

/** Render real Cardea process rows: only rows with a disclosure are buttons. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')

const root = path.resolve(__dirname, '..')
const desktopRequire = createRequire(path.join(root, 'folio-desktop', 'package.json'))
const React = desktopRequire('react')
const { renderToStaticMarkup } = desktopRequire('react-dom/server')
const componentReact = Object.create(React)
let forcedState
componentReact.useState = (initial) => {
  if (forcedState !== undefined) {
    const forced = forcedState
    forcedState = undefined
    return [forced, () => {}]
  }
  return React.useState(initial)
}

let definition
const sandbox = {
  console,
  window: { __ModuleLoader__: { load(value) { definition = value } } },
  Date, Math, Map, Set, WeakSet, JSON, String, Number, Object, Array, RegExp, Error,
  setTimeout, clearTimeout, setInterval, clearInterval,
}
sandbox.globalThis = sandbox
const source = fs.readFileSync(path.join(root, 'packages', 'cardea', 'lib', 'client.js'), 'utf8')
vm.createContext(sandbox)
vm.runInContext(source, sandbox, { filename: 'packages/cardea/lib/client.js' })
definition.factory((name) => {
  if (name === 'react') return componentReact
  throw new Error('unexpected require: ' + name)
})
const ItemRow = sandbox.__cardeaItemRow
assert.equal(typeof ItemRow, 'function')
const CategoryToolbar = sandbox.__cardeaCategoryToolbar
assert.equal(typeof CategoryToolbar, 'function')
const CategoryBody = sandbox.__cardeaCategoryBody
assert.equal(typeof CategoryBody, 'function')
const TurnStatusView = sandbox.__cardeaTurnStatusView
assert.equal(typeof TurnStatusView, 'function')
const CategoryRow = sandbox.__cardeaCategoryRow
assert.equal(typeof CategoryRow, 'function')

function render(item, extra) {
  return renderToStaticMarkup(React.createElement(ItemRow, {
    item: { key: 'row-1', type: 'tool', name: 'read', state: 'ok', depth: 1, duration: '12 ms', ...item },
    ...extra,
  }))
}

const staticRow = render({ body: '' })
assert.match(staticRow, /^<div /, 'a row without details is not a focusable button')
assert.equal(/<button\b/.test(staticRow), false)
assert.match(staticRow, /data-static=""/)
assert.match(staticRow, />read</)

const whitespaceRow = render({ body: '  \n\t ' })
assert.equal(/<button\b/.test(whitespaceRow), false)

const expandableRow = render({ body: 'tool result' })
assert.match(expandableRow, /^<button\b[^>]*\btype="button"/)
assert.match(expandableRow, /aria-expanded="false"/)
assert.equal(expandableRow.includes('data-static'), false)
assert.equal(expandableRow.includes('tool result'), false, 'body stays hidden until expanded')

const ordinalRow = render({ ordinal: 7, body: '' }, { showOrdinal: true })
assert.match(ordinalRow, />#7<\/span>/)
assert.match(ordinalRow, /title="本轮时间次序：数字越小越早，同号时间相同"/)
assert.equal(ordinalRow.includes('dcg-item-clock'), false, 'the ordinal alone does not turn on absolute clocks')
const clockRow = render({ ordinal: 7, startedAt: Date.UTC(2026, 0, 2, 3, 4, 5), body: '' }, { showOrdinal: true, showClock: true })
assert.match(clockRow, /dcg-item-clock/)
assert.match(clockRow, /class="dcg-item-clock" title="台账时间"/)
assert.equal(render({ ordinal: 7, body: '' }).includes('dcg-item-ord'), false, 'ordinal rendering is opt-in for standalone rows')
const untimedRow = render({ ordinal: undefined, startedAt: undefined, body: '' }, { showOrdinal: true })
assert.match(untimedRow, /class="dcg-item-ord" data-untimed="" title="本轮时间未记录，无法编号">未记时<\/span>/)
assert.equal(untimedRow.includes('#'), false, 'an untimed row never borrows a numeric rank')

const orderedGroup = {
  key: 'tool:pwsh',
  label: 'pwsh',
  think: false,
  items: [
    { type: 'tool', ordinal: 2, key: 'earlier', name: 'earlier-call', preview: 'echo old', state: 'ok', duration: '12 ms', startedAt: 2000, body: '', images: [], depth: 0 },
    { type: 'tool', ordinal: 5, key: 'later', name: 'later-call', preview: 'echo new', state: 'ok', duration: '8 ms', startedAt: 5000, body: '', images: [], depth: 0 },
  ],
}
const orderedBody = renderToStaticMarkup(React.createElement(CategoryBody, {
  group: orderedGroup,
  showMeta: true,
  showText: true,
  showOrdinal: true,
  showClock: false,
}))
assert.ok(orderedBody.indexOf('>#5</span>') < orderedBody.indexOf('>#2</span>'), 'expanded rows carry ordinals in newest-first order')
assert.ok(orderedBody.indexOf('>later-call</span>') < orderedBody.indexOf('>earlier-call</span>'), 'visible rows follow the newer start time, not storage order')
assert.equal(orderedBody.includes('dcg-item-clock'), false, 'standard density keeps absolute clocks off')
const withoutOrdinal = renderToStaticMarkup(React.createElement(CategoryBody, { group: orderedGroup, showMeta: false, showText: false, showOrdinal: false, showClock: false }))
assert.equal(withoutOrdinal.includes('dcg-item-ord'), false, 'ordinal display remains controlled by the density helper')
assert.equal(withoutOrdinal.includes('dcg-item-time'), false, 'compact density still hides durations')

assert.match(source, /\.dcg-item:not\(\[data-static\]\):hover\{/, 'only actionable rows get hover affordance')
const theme = fs.readFileSync(path.join(root, 'packages', 'theme', 'client.js'), 'utf8')
const themeHover = theme.match(/\.dcg-item[^\n]*:hover \{/g) || []
assert.equal(themeHover.length > 0, true)
assert.equal(themeHover.every((rule) => rule.startsWith('.dcg-item:not([data-static]):hover')), true)

const toolbarGroups = [{ key: 'tool:read' }, { key: 'think' }]

function buttonTag(markup, label) {
  const match = markup.match(new RegExp('<button[^>]*>' + label + '</button>'))
  assert.ok(match, 'missing button: ' + label)
  return match[0]
}

function toolbarMarkup(expanded, groups = toolbarGroups) {
  return renderToStaticMarkup(React.createElement(CategoryToolbar, {
    groups,
    expanded,
    onExpandAll() {},
    onCollapseAll() {},
  }))
}

const emptyToolbar = toolbarMarkup({}, [])
assert.equal(emptyToolbar, '', 'a turn without groups renders no toolbar')

const collapsedToolbar = toolbarMarkup({})
assert.match(collapsedToolbar, /role="toolbar"/)
assert.match(collapsedToolbar, /aria-label="本轮过程类别展开控制"/)
const collapsedExpand = buttonTag(collapsedToolbar, '全部展开')
const collapsedCollapse = buttonTag(collapsedToolbar, '全部收起')
assert.match(collapsedExpand, /\btype="button"/)
assert.match(collapsedCollapse, /\btype="button"/)
assert.match(collapsedExpand, /aria-label="全部展开本轮过程类别"/)
assert.match(collapsedCollapse, /aria-label="全部收起本轮过程类别"/)
assert.equal(collapsedExpand.includes('disabled'), false, 'expand-all is enabled while categories are closed')
assert.equal(collapsedCollapse.includes('disabled'), true, 'collapse-all is disabled with nothing open')

const mixedToolbar = toolbarMarkup({ 'tool:read': true })
assert.equal(buttonTag(mixedToolbar, '全部展开').includes('disabled'), false)
assert.equal(buttonTag(mixedToolbar, '全部收起').includes('disabled'), false)

const expandedToolbar = toolbarMarkup({ 'tool:read': true, think: true })
assert.equal(buttonTag(expandedToolbar, '全部展开').includes('disabled'), true, 'expand-all is disabled when every current group is open')
assert.equal(buttonTag(expandedToolbar, '全部收起').includes('disabled'), false)

const staleToolbar = toolbarMarkup({ 'tool:gone': true })
assert.equal(buttonTag(staleToolbar, '全部展开').includes('disabled'), false)
assert.equal(buttonTag(staleToolbar, '全部收起').includes('disabled'), true, 'stale keys do not enable collapse-all')

const calls = []
const toolbarTree = sandbox.__cardeaCategoryToolbar({
  groups: toolbarGroups,
  expanded: {},
  onExpandAll: () => calls.push('expand'),
  onCollapseAll: () => calls.push('collapse'),
})
assert.equal(toolbarTree.props.role, 'toolbar')
const [expandButton, collapseButton] = toolbarTree.props.children
assert.equal(expandButton.props.type, 'button')
assert.equal(collapseButton.props.type, 'button')
assert.equal(expandButton.props.disabled, false)
assert.equal(collapseButton.props.disabled, true)
function fakeEvent() {
  return { stopped: false, stopPropagation() { this.stopped = true } }
}
const expandClick = fakeEvent()
expandButton.props.onClick(expandClick)
assert.equal(expandClick.stopped, true, 'expand-all click does not bubble to a parent fold')
assert.deepEqual(calls, ['expand'])
const collapseClick = fakeEvent()
collapseButton.props.onClick(collapseClick)
assert.equal(collapseClick.stopped, true, 'collapse-all click does not bubble to a parent fold')
assert.deepEqual(calls, ['expand', 'collapse'])
for (const handler of ['onClick', 'onKeyDown', 'onKeyUp']) {
  const event = fakeEvent()
  toolbarTree.props[handler](event)
  assert.equal(event.stopped, true, handler + ' does not bubble to a parent fold')
}

assert.match(source, /\.dcg-bulk-btn\{[^\n]*color:var\(--dsw-alias-/)
assert.match(source, /\.dcg-bulk-btn:hover:not\(:disabled\)\{[^\n]*var\(--dsw-alias-/)
assert.match(source, /\.dcg-bulk-btn:focus-visible\{[^\n]*var\(--dsw-alias-brand-primary/)

function toolNode(callId, name, turn, start, end) {
  return {
    kind: 'tool-call',
    anchorSeq: 10,
    location: { kind: 'turn', turn },
    data: {
      root: {
        kind: 'tool-result',
        callId,
        callTime: start,
        time: end,
        call: { name, argsRaw: JSON.stringify({ command: name }) },
        content: [{ kind: 'text', text: name + ' output' }],
        isError: false,
        subCalls: [],
      },
    },
  }
}

const turn = {
  turn: 1,
  status: 'closed',
  start: { time: 900 },
  end: { time: 4100, data: { reason: { kind: 'completed' } } },
}
const turnSpec = { turn: 1, messageCount: 0, toolCallCount: 2, subagentCount: 0 }
const turnNode = {
  kind: 'turn-process',
  anchorSeq: 1,
  location: { kind: 'turn', turn },
  data: turnSpec,
}
const toolStore = new Map([
  ['tool-1', toolNode('call-1', 'read', turn, 1000, 2000)],
  ['tool-2', toolNode('call-2', 'think', turn, 1500, 2000)],
])
const snapshot = { order: ['tool-1', 'tool-2'], nodes: toolStore, legacy: { partial: null } }

function renderTurn(extra) {
  return renderToStaticMarkup(React.createElement(TurnStatusView, {
    node: turnNode,
    useChat: (selector) => selector(snapshot),
    turnProcess: { open: true, setOpen() {} },
    cardeaFold: true,
    cardeaMotion: true,
    ...extra,
  }))
}
function renderExpandedWithPolicy(policy) {
  forcedState = { turn: 1, keys: { 'tool:read': true, 'tool:think': true } }
  try {
    return renderTurn({ cardeaPolicy: policy })
  } finally {
    forcedState = undefined
  }
}

const openMarkup = renderTurn({})
const headerStart = openMarkup.indexOf('class="dcg-proc"')
const headerClose = openMarkup.indexOf('</button>', headerStart)
const toolbarStart = openMarkup.indexOf('role="toolbar"')
assert.ok(headerStart >= 0 && headerClose > headerStart, 'the open turn header is a button')
assert.ok(toolbarStart > headerClose, 'the toolbar is a sibling after the header button, not nested controls')
assert.match(openMarkup, /class="dcg-cats"/)
assert.equal(openMarkup.includes('dcg-order'), false, 'the expanded ledger relies on the visible ordinals instead of an ordering legend')
assert.equal(openMarkup.includes('按类型分组'), false, 'the expanded ledger adds no text explaining the grouping')
const categoryRanges = [...openMarkup.matchAll(/class="dcg-cat-order"[^>]*>(#[^<]+)</g)].map((match) => match[1])
assert.deepEqual(categoryRanges, ['#1', '#2'], 'closed categories still expose their time ordinal range')
assert.equal(buttonTag(openMarkup, '全部展开').includes('disabled'), false)
assert.equal(buttonTag(openMarkup, '全部收起').includes('disabled'), true)

const compactPolicy = {
  mode: 'compact',
  stepGrouping: 'collapsed',
  foldCompletedTurns: true,
  programCallsOpen: false,
  liveProcessDetail: false,
  settledReasoningPreview: false,
}
const standardPolicy = { ...compactPolicy, mode: 'standard', liveProcessDetail: true, settledReasoningPreview: true }
const detailedPolicy = { ...standardPolicy, mode: 'detailed', stepGrouping: 'history' }
const compactMarkup = renderExpandedWithPolicy(compactPolicy)
const standardMarkup = renderExpandedWithPolicy(standardPolicy)
const detailedMarkup = renderExpandedWithPolicy(detailedPolicy)
const itemOrdinals = (markup) => [...markup.matchAll(/class="dcg-item-ord"[^>]*>([^<]+)</g)].map((match) => match[1])
const categoryDurations = (markup) => [...markup.matchAll(/class="dcg-cat-duration"[^>]*>([^<]+)</g)].map((match) => match[1])
for (const [label, markup] of [['compact', compactMarkup], ['standard', standardMarkup], ['detailed', detailedMarkup]]) {
  assert.deepEqual(itemOrdinals(markup), ['#1', '#2'], label + ' Turn rows carry time ordinals through the real renderer')
  assert.equal(markup.includes('dcg-order'), false, label + ' Turn rows keep the ordering legend out of the ledger')
  assert.deepEqual(categoryDurations(markup), ['1s000ms', '500ms'], label + ' Turn rows show one final duration per category')
  assert.equal((markup.match(/class="dcg-cat-duration"/g) || []).length, 2, label + ' category timings do not duplicate')
  assert.equal(markup.includes('Σ'), false, label + ' retired Sigma prefix stays out of the ledger')
}
assert.equal(compactMarkup.includes('dcg-item-time'), false, 'compact hides durations')
assert.equal(compactMarkup.includes('dcg-item-clock'), false, 'compact hides absolute clocks')
assert.equal(standardMarkup.includes('dcg-item-time'), true, 'standard shows durations')
assert.equal(standardMarkup.includes('dcg-item-clock'), false, 'standard hides absolute clocks')
assert.equal(detailedMarkup.includes('dcg-item-time'), true, 'detailed shows durations')
assert.equal(detailedMarkup.includes('dcg-item-clock'), true, 'detailed shows absolute clocks')
assert.match(openMarkup, /class="dcg-proc-duration">3s200ms</, 'the turn header uses the same millisecond-aware duration ladder')

const finishedTimingGroup = {
  key: 'tool:pwsh',
  label: 'pwsh',
  count: 2,
  ok: 2,
  failed: 0,
  running: 0,
  durationMs: 2300,
  errorShort: '',
  reasons: new Map(),
  firstAt: 1000,
  lastAt: 10000,
  items: [
    { type: 'tool', state: 'ok', startedAt: 1000, timingStartAt: 1000, durationMs: 1000, ordinal: 1 },
    { type: 'tool', state: 'ok', startedAt: 10000, timingStartAt: 10000, durationMs: 1300, ordinal: 2 },
  ],
}
const liveTimingGroup = {
  ...finishedTimingGroup,
  running: 1,
  durationMs: 1000,
  items: [
    finishedTimingGroup.items[0],
    { type: 'tool', state: 'running', startedAt: 10000, timingStartAt: 10000, ordinal: 2 },
  ],
}
function renderCategory(group, extra) {
  return renderToStaticMarkup(React.createElement(CategoryRow, {
    group,
    open: false,
    showMeta: true,
    showRanges: false,
    now: 99999,
    ...extra,
  }))
}
function durationTag(markup) {
  const match = markup.match(/<span[^>]*class="dcg-cat-duration"[^>]*>[^<]*<\/span>/)
  assert.ok(match, 'missing category duration span')
  return match[0]
}

const compactGroupMarkup = renderCategory(finishedTimingGroup, { showMeta: false })
const standardGroupMarkup = renderCategory(finishedTimingGroup, { showMeta: true })
assert.equal(compactGroupMarkup, standardGroupMarkup, 'the group timer is required information in compact too; only item metadata stays hidden')
assert.deepEqual(categoryDurations(compactGroupMarkup), ['2s300ms'], 'a settled category renders exactly one duration value')
assert.equal(durationTag(compactGroupMarkup).includes('data-timing="total"'), true)
assert.match(durationTag(compactGroupMarkup), /aria-label="本组运行总时长 2s300ms"/)
assert.match(durationTag(compactGroupMarkup), /title="本组运行总时长（各次运行耗时累计）"/)
assert.equal(compactGroupMarkup.includes('运行计时'), false, 'the settled state does not also render live-timer semantics')
assert.equal(compactGroupMarkup.includes('Σ'), false)
assert.ok(compactGroupMarkup.indexOf('class="dcg-cat-label"') < compactGroupMarkup.indexOf('class="dcg-cat-duration"'), 'the group duration follows its label')
assert.ok(compactGroupMarkup.indexOf('class="dcg-cat-duration"') < compactGroupMarkup.indexOf('class="dcg-cat-order"'), 'the group duration sits before the # range')
assert.ok(compactGroupMarkup.indexOf('class="dcg-cat-order"') < compactGroupMarkup.indexOf('class="dcg-cat-count"'), 'the # range stays immediately before the count')

const runningAtStartMarkup = renderCategory(liveTimingGroup, { now: 10000, showMeta: false })
assert.deepEqual(categoryDurations(runningAtStartMarkup), ['1s000ms'], 'a just-started running item adds zero and keeps prior settled time')
assert.match(durationTag(runningAtStartMarkup), /data-timing="running"/)
assert.match(durationTag(runningAtStartMarkup), /aria-label="本组运行计时 1s000ms"/)
assert.match(runningAtStartMarkup, /data-running=""/, 'an open interval also owns the row running highlight')
assert.match(runningAtStartMarkup, /class="dcg-live-dot"/, 'an open interval also owns the row running dot')
const runningLaterMarkup = renderCategory(liveTimingGroup, { now: 11300, showMeta: false })
assert.deepEqual(categoryDurations(runningLaterMarkup), ['2s300ms'], 'the live timer adds the running item elapsed time')
assert.match(durationTag(runningLaterMarkup), /data-timing="running"/)
assert.match(durationTag(runningLaterMarkup), /aria-label="本组运行计时 2s300ms"/)
assert.equal(runningLaterMarkup.includes('运行总时长'), false, 'the running state does not also render total-duration semantics')
assert.deepEqual(categoryDurations(compactGroupMarkup), categoryDurations(runningLaterMarkup), 'completion shows the same accumulated value as the last live frame and freezes it')
assert.equal(durationTag(compactGroupMarkup).includes('data-timing="total"'), true)

const atStartGroup = { ...finishedTimingGroup, durationMs: 0, running: 1, ok: 0, items: [{ type: 'tool', state: 'running', startedAt: 10000, timingStartAt: 10000, ordinal: 1 }], count: 1 }
const atStartMarkup = renderCategory(atStartGroup, { now: 10000, showMeta: false })
assert.deepEqual(categoryDurations(atStartMarkup), ['0ms'], 'a brand-new category prints a real zero rather than disappearing or <1s')
assert.match(durationTag(atStartMarkup), /data-timing="running"/)
const futureToolMarkup = renderCategory(atStartGroup, { now: 9999, showMeta: false })
assert.deepEqual(categoryDurations(futureToolMarkup), ['未记时'], 'a running clock observed before its anchor must not be clamped to a measured zero')
assert.match(durationTag(futureToolMarkup), /data-timing="unavailable"/)
assert.match(durationTag(futureToolMarkup), /aria-label="本组运行计时未记时"/)
assert.match(durationTag(futureToolMarkup), /title="本组正在运行，但有成员缺少可用的耗时数据"/)
assert.match(futureToolMarkup, /data-running=""/, 'the future-anchor tool group keeps its live visual state without a number')
assert.match(futureToolMarkup, /class="dcg-live-dot"/)
assert.equal(durationTag(futureToolMarkup).includes('0ms'), false)
const futureThinkGroup = { ...atStartGroup, items: [{ type: 'think', live: true, timingActive: true, startedAt: 10000, timingStartAt: 10000, ordinal: 1 }] }
const futureThinkMarkup = renderCategory(futureThinkGroup, { now: 9999, showMeta: false })
assert.deepEqual(categoryDurations(futureThinkMarkup), ['未记时'], 'a running reasoning clock observed before its anchor is not a measured zero either')
assert.match(durationTag(futureThinkMarkup), /data-timing="unavailable"/)
assert.match(durationTag(futureThinkMarkup), /aria-label="本组运行计时未记时"/)
assert.match(futureThinkMarkup, /data-running=""/)
assert.match(futureThinkMarkup, /class="dcg-live-dot"/)
assert.equal(durationTag(futureThinkMarkup).includes('0ms'), false)

const retriedRunningThinkGroup = {
  ...finishedTimingGroup,
  ok: 0,
  running: 1,
  durationMs: 0,
  items: [{ type: 'think', live: true, timingActive: true, startedAt: 1000, timingStartAt: 4000, ordinal: 1 }],
}
const retriedRunningThinkMarkup = renderCategory(retriedRunningThinkGroup, { now: 4500, showMeta: false })
assert.deepEqual(categoryDurations(retriedRunningThinkMarkup), ['500ms'], 'a retried running reasoning row uses only the current attempt first-visible boundary')
assert.match(durationTag(retriedRunningThinkMarkup), /data-timing="running"/)
const retriedSettledThinkGroup = {
  ...finishedTimingGroup,
  ok: 0,
  running: 0,
  durationMs: 0,
  items: [{ type: 'think', live: false, timingActive: false, startedAt: 1000, timingStartAt: undefined, endedAt: 5000, ordinal: 1 }],
}
const retriedSettledThinkMarkup = renderCategory(retriedSettledThinkGroup, { now: 99999, showMeta: false })
assert.deepEqual(categoryDurations(retriedSettledThinkMarkup), ['未记时'], 'a retried settled reasoning step is untimed rather than billed to its stale step.start')
assert.match(durationTag(retriedSettledThinkMarkup), /data-timing="unavailable"/)
assert.match(durationTag(retriedSettledThinkMarkup), /aria-label="本组运行总时长未记时"/)
assert.equal(durationTag(retriedSettledThinkMarkup).includes('data-timing="total"'), false)

const endedThinkingGroup = {
  ...finishedTimingGroup,
  running: 1,
  durationMs: 2500,
  items: [{ type: 'think', live: true, startedAt: 1000, timingStartAt: 1000, endedAt: 3500, ordinal: 1 }],
}
const endedThinkingMarkup = renderCategory(endedThinkingGroup, { now: 20000, showMeta: false })
assert.deepEqual(categoryDurations(endedThinkingMarkup), ['2s500ms'], 'ended reasoning keeps its recorded interval final even if its row heuristic still says running')
assert.match(durationTag(endedThinkingMarkup), /data-timing="total"/)
assert.equal(endedThinkingMarkup.includes('运行计时'), false)
assert.equal(endedThinkingMarkup.includes('data-running='), false, 'a completed reasoning row must not look live while showing its total duration')
assert.equal(endedThinkingMarkup.includes('class="dcg-live-dot"'), false)

const untimedGroup = { ...finishedTimingGroup, durationMs: 0, count: 1, ok: 1, items: [{ type: 'tool', state: 'ok', startedAt: undefined }] }
const untimedGroupMarkup = renderCategory(untimedGroup, { showMeta: false })
assert.deepEqual(categoryDurations(untimedGroupMarkup), ['未记时'], 'every category keeps one slot, but missing anchors are not measured zero')
assert.match(durationTag(untimedGroupMarkup), /data-timing="unavailable"/)
assert.match(durationTag(untimedGroupMarkup), /aria-label="本组运行总时长未记时"/)
assert.match(durationTag(untimedGroupMarkup), /title="本组未记录到可用的耗时数据"/)
assert.equal(durationTag(untimedGroupMarkup).includes('0ms'), false)

const processTimingGroup = {
  ...finishedTimingGroup,
  key: 'context',
  label: '上下文注入',
  count: 1,
  ok: 0,
  running: 1,
  durationMs: 0,
  items: [{ type: 'text', live: true, startedAt: 1000, ordinal: 1 }],
}
const processTimingMarkup = renderCategory(processTimingGroup, { now: 6000, showMeta: false })
assert.deepEqual(categoryDurations(processTimingMarkup), ['未记时'], 'an event-only process group has no timer or invented span')
assert.match(durationTag(processTimingMarkup), /data-timing="unavailable"/)
assert.match(durationTag(processTimingMarkup), /aria-label="本组运行总时长未记时"/)
assert.equal(processTimingMarkup.includes('运行计时'), false, 'the latest context row is not presented as a running timer')
assert.equal(processTimingMarkup.includes('data-running='), false, 'an event-only process row does not borrow live styling')
assert.equal(processTimingMarkup.includes('class="dcg-live-dot"'), false)

const mixedThinkingGroup = {
  ...finishedTimingGroup,
  running: 1,
  durationMs: 0,
  items: [{ type: 'think', live: false, timingActive: false, startedAt: 2000, timingStartAt: 2000, ordinal: 1 }],
}
const mixedThinkingMarkup = renderCategory(mixedThinkingGroup, { now: 60000, showMeta: false })
assert.deepEqual(categoryDurations(mixedThinkingMarkup), ['未记时'], 'reasoning followed by other assistant output has no measurable reasoning-only end')
assert.match(durationTag(mixedThinkingMarkup), /data-timing="unavailable"/)
assert.equal(durationTag(mixedThinkingMarkup).includes('59s000ms'), false)
assert.equal(mixedThinkingMarkup.includes('data-running='), false)
assert.equal(mixedThinkingMarkup.includes('class="dcg-live-dot"'), false)

const preparingGroup = {
  ...atStartGroup,
  durationMs: 0,
  items: [{ type: 'tool', state: 'running', preparing: true, startedAt: 1000, timingStartAt: undefined, ordinal: 1 }],
}
const preparingMarkup = renderCategory(preparingGroup, { now: 5000, showMeta: false })
assert.deepEqual(categoryDurations(preparingMarkup), ['未记时'], 'preparing has no measured execution interval and must not print a zero total')
assert.match(durationTag(preparingMarkup), /data-timing="unavailable"/)
assert.match(durationTag(preparingMarkup), /aria-label="本组运行总时长未记时"/)
assert.equal(preparingMarkup.includes('0ms'), false, 'an unmeasured preparing member is not a measured zero')
assert.equal(durationTag(preparingMarkup).includes('运行计时'), false, 'preparing alone has not started execution and must not borrow a running timer label')
assert.equal(preparingMarkup.includes('data-running='), false, 'preparing gets no group breathing dot or running row style')
assert.equal(preparingMarkup.includes('class="dcg-live-dot"'), false)

const preparingWithSettledGroup = {
  ...preparingGroup,
  items: [
    ...preparingGroup.items,
    { type: 'tool', state: 'ok', startedAt: 5000, durationMs: 1000, ordinal: 2 },
  ],
}
const preparingWithSettledMarkup = renderCategory(preparingWithSettledGroup, { now: 10000, showMeta: false })
assert.deepEqual(categoryDurations(preparingWithSettledMarkup), ['未记时'], 'a measured sibling cannot turn an unmeasured preparing group into a partial total')
assert.match(durationTag(preparingWithSettledMarkup), /data-timing="unavailable"/)
assert.match(durationTag(preparingWithSettledMarkup), /aria-label="本组运行总时长未记时"/)
assert.equal(preparingWithSettledMarkup.includes('1s000ms'), false)

const preparingWithRunningGroup = {
  ...preparingGroup,
  items: [
    ...preparingGroup.items,
    { type: 'tool', state: 'running', startedAt: 4000, timingStartAt: 4000, ordinal: 2 },
  ],
}
const preparingWithRunningMarkup = renderCategory(preparingWithRunningGroup, { now: 5000, showMeta: false })
assert.deepEqual(categoryDurations(preparingWithRunningMarkup), ['未记时'], 'the prepared member keeps the total unknown even when an actually-started sibling is live')
assert.match(durationTag(preparingWithRunningMarkup), /data-timing="unavailable"/)
assert.match(durationTag(preparingWithRunningMarkup), /aria-label="本组运行计时未记时"/)
assert.match(durationTag(preparingWithRunningMarkup), /title="本组正在运行，但有成员缺少可用的耗时数据"/)
assert.match(preparingWithRunningMarkup, /data-running=""/)
assert.match(preparingWithRunningMarkup, /class="dcg-live-dot"/)

const runningUnknownGroup = {
  ...atStartGroup,
  durationMs: 0,
  items: [{ type: 'tool', state: 'running', startedAt: undefined, timingStartAt: undefined, ordinal: undefined }],
}
const runningUnknownMarkup = renderCategory(runningUnknownGroup, { now: 5000, showMeta: false })
assert.deepEqual(categoryDurations(runningUnknownMarkup), ['未记时'], 'a running call without its start anchor cannot print a numeric elapsed value')
assert.match(durationTag(runningUnknownMarkup), /data-timing="unavailable"/)
assert.match(durationTag(runningUnknownMarkup), /aria-label="本组运行计时未记时"/)
assert.match(runningUnknownMarkup, /data-running=""/, 'the unknown running value still owns the live visual state')
assert.match(durationTag(runningUnknownMarkup), /title="本组正在运行，但有成员缺少可用的耗时数据"/)

const mixedKnownRunningGroup = {
  ...atStartGroup,
  items: [
    { type: 'tool', state: 'ok', startedAt: 1000, ordinal: 1 },
    { type: 'tool', state: 'running', startedAt: 5000, timingStartAt: 5000, ordinal: 2 },
  ],
}
const mixedKnownRunningMarkup = renderCategory(mixedKnownRunningGroup, { now: 10000, showMeta: false })
assert.match(durationTag(mixedKnownRunningMarkup), /data-timing="unavailable"/)
assert.match(durationTag(mixedKnownRunningMarkup), /aria-label="本组运行计时未记时"/)
assert.match(durationTag(mixedKnownRunningMarkup), /title="本组正在运行，但有成员缺少可用的耗时数据"/, 'an unknown sibling must not make the tooltip blame the running item for missing its start')
assert.equal(durationTag(mixedKnownRunningMarkup).includes('开始时间未记录'), false)

const rangedGroupMarkup = renderCategory(finishedTimingGroup, { showRanges: true })
assert.match(durationTag(rangedGroupMarkup), /title="本组运行总时长（各次运行耗时累计） · \d{2}:\d{2}:\d{2} → \d{2}:\d{2}:\d{2}"/, 'detailed ranges join the total-duration tooltip')
const invalidRangedMarkup = renderCategory({ ...finishedTimingGroup, firstAt: NaN, lastAt: Infinity }, { showRanges: true })
assert.equal(durationTag(invalidRangedMarkup).includes(' → '), false, 'non-finite range anchors do not produce an empty arrow range')
const outOfDomainRangedMarkup = renderCategory({ ...finishedTimingGroup, firstAt: -1000, lastAt: 8640000000000001 }, { showRanges: true })
assert.equal(durationTag(outOfDomainRangedMarkup).includes(' → '), false, 'negative and outside-Date anchors do not produce an invalid clock range')
assert.equal(outOfDomainRangedMarkup.includes('NaN:NaN:NaN'), false)

const closedMarkup = renderTurn({ turnProcess: { open: false, setOpen() {} } })
assert.equal(closedMarkup.includes('role="toolbar"'), false, 'a closed turn shows no bulk toolbar')
assert.equal(closedMarkup.includes('class="dcg-cats"'), false)

const noGroupsSnapshot = { order: [], nodes: new Map(), legacy: { partial: null } }
const noGroupsMarkup = renderTurn({ useChat: (selector) => selector(noGroupsSnapshot) })
assert.equal(noGroupsMarkup.includes('role="toolbar"'), false, 'a turn without groups shows no bulk toolbar')
assert.equal(noGroupsMarkup.includes('class="dcg-cats"'), false)
assert.ok(noGroupsMarkup.startsWith('<div class="dcg-proc"'), 'no groups means the header is a read-only receipt')

const yieldedMarkup = renderTurn({ cardeaFold: false })
assert.equal(yieldedMarkup.includes('role="toolbar"'), false, 'verbose/pass-through mode leaves the official rows alone')
assert.equal(yieldedMarkup.includes('class="dcg-cats"'), false)
assert.ok(yieldedMarkup.startsWith('<div class="dcg-proc"'))

console.log('PASS Cardea rows: static rows stay non-interactive; expandable rows and bulk controls are keyboard buttons; ordinals and ranges are visible without an ordering legend')
