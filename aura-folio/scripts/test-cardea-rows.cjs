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
const legendStart = openMarkup.indexOf('class="dcg-order"')
assert.ok(legendStart > toolbarStart && legendStart < openMarkup.indexOf('class="dcg-cats"'), 'the ordering legend sits beside the lists, not inside a button')
assert.equal(openMarkup.split('class="dcg-order"').length - 1, 1, 'one legend explains the whole expanded ledger')
assert.ok(openMarkup.includes('按类型分组 · 组内从上到下按时间：新 → 旧 · # 越小越早（同号时间相同；未记时的不编号）'))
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
for (const [label, markup] of [['compact', compactMarkup], ['standard', standardMarkup], ['detailed', detailedMarkup]]) {
  assert.deepEqual(itemOrdinals(markup), ['#1', '#2'], label + ' Turn rows carry time ordinals through the real renderer')
  assert.ok(markup.includes('class="dcg-order"'), label + ' Turn rows keep the ordering legend')
}
assert.equal(compactMarkup.includes('dcg-item-time'), false, 'compact hides durations')
assert.equal(compactMarkup.includes('dcg-item-clock'), false, 'compact hides absolute clocks')
assert.equal(standardMarkup.includes('dcg-item-time'), true, 'standard shows durations')
assert.equal(standardMarkup.includes('dcg-item-clock'), false, 'standard hides absolute clocks')
assert.equal(detailedMarkup.includes('dcg-item-time'), true, 'detailed shows durations')
assert.equal(detailedMarkup.includes('dcg-item-clock'), true, 'detailed shows absolute clocks')

const closedMarkup = renderTurn({ turnProcess: { open: false, setOpen() {} } })
assert.equal(closedMarkup.includes('role="toolbar"'), false, 'a closed turn shows no bulk toolbar')
assert.equal(closedMarkup.includes('class="dcg-cats"'), false)
assert.equal(closedMarkup.includes('class="dcg-order"'), false, 'a closed turn does not explain hidden lists')

const noGroupsSnapshot = { order: [], nodes: new Map(), legacy: { partial: null } }
const noGroupsMarkup = renderTurn({ useChat: (selector) => selector(noGroupsSnapshot) })
assert.equal(noGroupsMarkup.includes('role="toolbar"'), false, 'a turn without groups shows no bulk toolbar')
assert.equal(noGroupsMarkup.includes('class="dcg-cats"'), false)
assert.equal(noGroupsMarkup.includes('class="dcg-order"'), false)
assert.ok(noGroupsMarkup.startsWith('<div class="dcg-proc"'), 'no groups means the header is a read-only receipt')

const yieldedMarkup = renderTurn({ cardeaFold: false })
assert.equal(yieldedMarkup.includes('role="toolbar"'), false, 'verbose/pass-through mode leaves the official rows alone')
assert.equal(yieldedMarkup.includes('class="dcg-cats"'), false)
assert.equal(yieldedMarkup.includes('class="dcg-order"'), false)
assert.ok(yieldedMarkup.startsWith('<div class="dcg-proc"'))

console.log('PASS Cardea rows: static rows stay non-interactive; expandable rows and bulk controls are keyboard buttons; ordinals, ranges and ordering legend are visible')
