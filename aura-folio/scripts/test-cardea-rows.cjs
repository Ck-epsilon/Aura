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
const CollectProcess = sandbox.__cardeaCollectProcess
const SessionSummaryView = sandbox.__cardeaSessionSummaryView
assert.equal(typeof SessionSummaryView, 'function')
const LatestTurnOf = sandbox.__cardeaLatestTurnOf
assert.equal(typeof LatestTurnOf, 'function')
const IsCompletedWorkLabel = sandbox.__cardeaIsCompletedWorkLabel
assert.equal(typeof IsCompletedWorkLabel, 'function')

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

const summaryRow = render({ preview: 'read src/app.js', body: 'FULL BODY', ordinal: 7 }, { showMeta: false, showOrdinal: true })
assert.match(summaryRow, /class="dcg-item-text"[^>]*>read src\/app\.js</)
assert.match(summaryRow, /title="read src\/app\.js"/)
assert.equal(summaryRow.includes('FULL BODY'), false, 'a different full-body string stays collapsed behind its summary')
assert.equal(summaryRow.includes('dcg-item-time'), false, 'compact hides timing metadata but keeps the summary')
assert.equal(render({ preview: 'should not show', body: 'tool result' }, { showPreview: false }).includes('should not show'), false, 'showPreview:false still suppresses the summary')

const ordinalRow = render({ ordinal: 7, body: '' }, { showOrdinal: true })
assert.match(ordinalRow, />#7<\/span>/)
assert.match(ordinalRow, /title="本轮时间次序：数字越小越早，同号时间相同"/)
assert.equal(ordinalRow.includes('dcg-item-clock'), false, 'the ordinal alone does not turn on absolute clocks')
const clockRow = render({ ordinal: 7, startedAt: Date.UTC(2026, 0, 2, 3, 4, 5), body: '' }, { showOrdinal: true, showClock: true })
assert.match(clockRow, /dcg-item-clock/)
assert.match(clockRow, /class="dcg-item-clock" title="台账时间"/)
assert.equal(render({ ordinal: 7, body: '' }).includes('dcg-item-ord'), false, 'ordinal rendering is opt-in for standalone rows')
const untimedRow = render({ ordinal: undefined, startedAt: undefined, body: '' }, { showOrdinal: true })
assert.equal(untimedRow.includes('dcg-item-ord'), false, 'an untimed row renders no ordinal slot or placeholder')
assert.equal(untimedRow.includes('未记时'), false, 'an untimed row shows no untimed text')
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
assert.equal(withoutOrdinal.includes('dcg-item-text'), false, 'showText:false still suppresses previews')
assert.equal(withoutOrdinal.includes('dcg-item-time'), false, 'showMeta:false still hides durations')
const compactBody = renderToStaticMarkup(React.createElement(CategoryBody, { group: orderedGroup, showMeta: false, showText: true, showOrdinal: true, showClock: false }))
assert.match(compactBody, /class="dcg-item-text"[^>]*>echo new</)
assert.match(compactBody, /class="dcg-item-text"[^>]*>echo old</)
assert.equal(compactBody.includes('dcg-item-time'), false, 'compact previews do not also reveal durations')
assert.deepEqual([...compactBody.matchAll(/class="dcg-item-ord"[^>]*>([^<]+)</g)].map((match) => match[1]), ['#5', '#2'], 'timed compact rows keep their ordinals alongside previews')

const reasoningGroup = {
  key: 'think',
  label: '思考',
  think: true,
  items: [{
    key: 'reasoning-1',
    type: 'think',
    name: '思考',
    preview: '先确认 <根因> & 回滚点',
    body: '完整推理正文不应出现在折叠行',
    state: 'ok',
    startedAt: undefined,
    ordinal: undefined,
    images: [],
    depth: 0,
  }],
}
const compactThinking = renderToStaticMarkup(React.createElement(CategoryBody, { group: reasoningGroup, showMeta: false, showText: true, showReasoningPreview: true, showOrdinal: true, showClock: false }))
assert.match(compactThinking, /class="dcg-item-text"[^>]*>先确认 &lt;根因&gt; &amp; 回滚点</)
assert.equal(compactThinking.includes('完整推理正文不应出现在折叠行'), false, 'a different full-body string stays collapsed behind its summary')
assert.equal(compactThinking.includes('未记时'), false, 'an untimed thinking row has no placeholder beside its summary')
const gatedThinking = renderToStaticMarkup(React.createElement(CategoryBody, { group: reasoningGroup, showMeta: false, showText: true, showReasoningPreview: false, showOrdinal: true, showClock: false }))
assert.equal(gatedThinking.includes('先确认'), false, 'the reasoning-preview gate still applies when explicitly disabled')

assert.match(source, /\.dcg-item-text\{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/, 'preview shrinks only the free space, not the item name beside it')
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
const itemPreviews = (markup) => [...markup.matchAll(/class="dcg-item-text"[^>]*>([^<]+)</g)].map((match) => match[1])
for (const [label, markup] of [['compact', compactMarkup], ['standard', standardMarkup], ['detailed', detailedMarkup]]) {
  assert.deepEqual(itemOrdinals(markup), ['#1', '#2'], label + ' Turn rows carry time ordinals through the real renderer')
  assert.deepEqual(itemPreviews(markup).sort(), ['read', 'think'], label + ' Turn rows show one argument summary per item through the real renderer')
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

const compactReasoningBody = '完整推理正文不应出现在折叠行'
const compactReasoningNode = {
  kind: 'assistant-step',
  anchorSeq: 21,
  location: { kind: 'turn', turn: { turn: 1, status: 'closed' } },
  data: {
    status: 'settled',
    turn: 1,
    step: 1,
    time: 5000,
    blocks: [{ kind: 'reasoning', text: '先确认 <根因> & 回滚点\n\n' + '细节'.repeat(150) + compactReasoningBody }],
  },
}
const compactReasoningSnapshot = { order: ['reasoning-row'], nodes: new Map([['reasoning-row', compactReasoningNode]]), legacy: { partial: null } }
function renderReasoningWithPolicy(policy, snapshot = compactReasoningSnapshot) {
	forcedState = { turn: 1, keys: { think: true } }
	try {
		return renderToStaticMarkup(React.createElement(TurnStatusView, {
			node: turnNode,
			useChat: (selector) => selector(snapshot),
			turnProcess: { open: true, setOpen() {} },
      cardeaFold: true,
      cardeaMotion: true,
      cardeaPolicy: policy,
    }))
  } finally {
    forcedState = undefined
  }
}
const compactReasoningMarkup = renderReasoningWithPolicy(compactPolicy)
assert.match(compactReasoningMarkup, /class="dcg-item-text"[^>]*>先确认 &lt;根因&gt; &amp; 回滚点 细节/, 'compact shows the real reasoning item preview in the Turn ledger')
assert.equal(compactReasoningMarkup.includes(compactReasoningBody), false, 'the reasoning preview omits the tail beyond its 200-character excerpt')
assert.equal(compactReasoningMarkup.includes('未记时'), false, 'an untimed compact reasoning row shows its summary without a timing placeholder')
assert.equal(compactReasoningMarkup.includes('dcg-item-ord'), false, 'an untimed compact reasoning row also gets no invented ordinal')
assert.equal(compactReasoningMarkup.includes('dcg-item-time'), false, 'the reasoning preview does not turn on compact timing metadata')

function reasoningItemOf(snapshot) {
	const categories = CollectProcess({ spec: { turn: 1 }, order: snapshot.order, store: snapshot.nodes, t: undefined, live: false, streamingReasoning: false }).categories
	return categories.find((category) => category.key === 'think').items[0]
}
function reasoningSnapshotFor(key, text) {
	const node = { ...compactReasoningNode, data: { ...compactReasoningNode.data, blocks: [{ kind: 'reasoning', text }] } }
	return { order: [key], nodes: new Map([[key, node]]), legacy: { partial: null } }
}
const shortReasoningText = '先确认根因，再决定是否继续。'
const shortReasoningSnapshot = reasoningSnapshotFor('short-reasoning-row', shortReasoningText)
const shortReasoningItem = reasoningItemOf(shortReasoningSnapshot)
assert.equal(shortReasoningItem.preview, shortReasoningText, 'a short reasoning line is its own complete one-line preview')
assert.equal(shortReasoningItem.body, shortReasoningText, 'the expanded body still retains the short source text')
const shortReasoningMarkup = renderReasoningWithPolicy(compactPolicy, shortReasoningSnapshot)
assert.match(shortReasoningMarkup, /class="dcg-item-text"[^>]*>先确认根因，再决定是否继续。<\/span>/, 'a short line may be fully visible as the one-line preview; the 200-character cap only truncates longer text')

const boundaryReasoningText = '甲'.repeat(200)
const boundaryReasoningItem = reasoningItemOf(reasoningSnapshotFor('boundary-reasoning-row', boundaryReasoningText))
assert.equal(boundaryReasoningItem.preview, boundaryReasoningText, 'exactly 200 characters still fit in the preview')
const longerReasoningText = boundaryReasoningText + '尾'
const longerReasoningItem = reasoningItemOf(reasoningSnapshotFor('over-boundary-reasoning-row', longerReasoningText))
assert.equal(longerReasoningItem.preview, boundaryReasoningText, 'the preview stops at its 200-character cap')
assert.equal(longerReasoningItem.body, longerReasoningText, 'the expanded body keeps the text beyond the preview cap')
const longerReasoningMarkup = renderReasoningWithPolicy(compactPolicy, reasoningSnapshotFor('over-boundary-reasoning-row', longerReasoningText))
assert.equal(longerReasoningMarkup.includes(longerReasoningText), false, 'a 201-character source does not place its capped tail in the collapsed row')

const retryFailure = { code: 'rate_limit', message: 'Rate limit reached; try again in 20s' }
const retryWithFailureAttempt = { kind: 'model-retry', seq: 42, time: 5000, retryState: 'failed', retry: 1, failure: retryFailure }
const retryWithFailureNode = { kind: 'model-retry', anchorSeq: 42, location: compactReasoningNode.location, data: { attempts: [retryWithFailureAttempt], current: retryWithFailureAttempt, inFlight: false, failed: true } }
const retryFailureSnapshot = { order: ['retry-failure-row'], nodes: new Map([['retry-failure-row', retryWithFailureNode]]), legacy: { partial: null } }
const retryFailureItem = CollectProcess({ spec: { turn: 1 }, order: retryFailureSnapshot.order, store: retryFailureSnapshot.nodes, t: undefined, live: false, streamingReasoning: false }).categories.find((category) => category.key === 'retry').items[0]
assert.equal(retryFailureItem.compactPreview, '第 1 次重试', 'the compact retry preview is derived from the attempt, not its structured failure')
assert.match(retryFailureItem.preview, /rate_limit · Rate limit reached; try again in 20s/, 'the existing detailed preview still carries retry failure metadata')
assert.match(retryFailureItem.body, /Rate limit reached; try again in 20s/, 'the expanded retry body still carries the failure detail')
const retryTurnNode = { ...turnNode, data: { turn: 1, messageCount: 0, toolCallCount: 0, subagentCount: 0 } }
function renderRetryWithPolicy(policy) {
	forcedState = { turn: 1, keys: { retry: true } }
	try {
		return renderTurn({ node: retryTurnNode, useChat: (selector) => selector(retryFailureSnapshot), cardeaPolicy: policy })
	} finally {
		forcedState = undefined
	}
}
const compactRetryMarkup = renderRetryWithPolicy(compactPolicy)
assert.match(compactRetryMarkup, /class="dcg-item-text"[^>]*>第 1 次重试</, 'compact shows a useful attempt-only retry summary through the real Turn renderer')
for (const reason of [retryFailure.code, retryFailure.message]) {
	assert.equal(compactRetryMarkup.includes(reason), false, 'compact must not expose the structured failure detail: ' + reason)
}
const standardRetryMarkup = renderRetryWithPolicy(standardPolicy)
assert.match(standardRetryMarkup, /class="dcg-item-text"[^>]*>第 1 次重试 · rate_limit · Rate limit reached; try again in 20s</, 'standard density keeps the existing retry detail preview')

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
function assertNoCategoryDuration(markup, message) {
  assert.deepEqual(categoryDurations(markup), [], message)
  assert.equal(markup.includes('dcg-cat-duration'), false, message)
  assert.equal(markup.includes('data-timing='), false, message)
  assert.equal(markup.includes('未记时'), false, message)
  for (const copy of ['本组运行计时', '本组运行总时长', '本组正在运行', '本组未记录到可用的耗时数据']) {
    assert.equal(markup.includes(copy), false, message)
  }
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
assertNoCategoryDuration(futureToolMarkup, 'a running clock observed before its anchor must omit the duration, not show a placeholder or clamp to zero')
assert.match(futureToolMarkup, /data-running=""/, 'the future-anchor tool group keeps its live visual state without a number')
assert.match(futureToolMarkup, /class="dcg-live-dot"/)
assert.equal(futureToolMarkup.includes('0ms'), false)
const futureThinkGroup = { ...atStartGroup, items: [{ type: 'think', live: true, timingActive: true, startedAt: 10000, timingStartAt: 10000, ordinal: 1 }] }
const futureThinkMarkup = renderCategory(futureThinkGroup, { now: 9999, showMeta: false })
assertNoCategoryDuration(futureThinkMarkup, 'a running reasoning clock observed before its anchor is not a measured zero or a placeholder')
assert.match(futureThinkMarkup, /data-running=""/)
assert.match(futureThinkMarkup, /class="dcg-live-dot"/)
assert.equal(futureThinkMarkup.includes('0ms'), false)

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
assertNoCategoryDuration(retriedSettledThinkMarkup, 'a retried settled reasoning step is untimed rather than billed to its stale step.start')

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
assertNoCategoryDuration(untimedGroupMarkup, 'missing anchors render no group duration slot and are not measured zero')
assert.equal(untimedGroupMarkup.includes('0ms'), false)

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
assertNoCategoryDuration(processTimingMarkup, 'an event-only process group has no duration slot, timer, or invented span')
assert.equal(processTimingMarkup.includes('运行计时'), false, 'the latest context row is not presented as a running timer')
assert.equal(processTimingMarkup.includes('data-running='), false, 'an event-only process row does not borrow live styling')
assert.equal(processTimingMarkup.includes('class="dcg-live-dot"'), false)

const mixedThinkingGroup = {
  ...finishedTimingGroup,
  label: '思考',
  running: 1,
  durationMs: 0,
  items: [{ type: 'think', live: false, timingActive: false, startedAt: 2000, timingStartAt: 2000, ordinal: 1 }],
}
const mixedThinkingMarkup = renderCategory(mixedThinkingGroup, { now: 60000, showMeta: false })
assertNoCategoryDuration(mixedThinkingMarkup, 'reasoning followed by other assistant output has no measurable reasoning-only end or duration placeholder')
assert.equal(mixedThinkingMarkup.includes('59s000ms'), false)
assert.equal(mixedThinkingMarkup.includes('data-running='), false)
assert.equal(mixedThinkingMarkup.includes('class="dcg-live-dot"'), false)

const compactionTimingGroup = { ...processTimingGroup, key: 'compaction', label: '上下文压缩' }
const compactionTimingMarkup = renderCategory(compactionTimingGroup, { now: 6000, showMeta: false })
assertNoCategoryDuration(compactionTimingMarkup, 'context compaction is event-only and renders no duration slot or placeholder')
for (const [label, markup] of [['思考', mixedThinkingMarkup], ['上下文注入', processTimingMarkup], ['上下文压缩', compactionTimingMarkup]]) {
  assert.ok(markup.includes('class="dcg-cat-label">' + label + '</span>'), label + ' still renders as a normal category row')
  assert.equal(markup.includes('未记时'), false, label + ' shows no untimed text when it has no measured interval')
}

const preparingGroup = {
  ...atStartGroup,
  durationMs: 0,
  items: [{ type: 'tool', state: 'running', preparing: true, startedAt: 1000, timingStartAt: undefined, ordinal: 1 }],
}
const preparingMarkup = renderCategory(preparingGroup, { now: 5000, showMeta: false })
assertNoCategoryDuration(preparingMarkup, 'preparing has no measured execution interval: omit the duration and do not print a zero total')
assert.equal(preparingMarkup.includes('0ms'), false, 'an unmeasured preparing member is not a measured zero')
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
assertNoCategoryDuration(preparingWithSettledMarkup, 'a measured sibling cannot turn an unmeasured preparing group into a partial total or placeholder')
assert.equal(preparingWithSettledMarkup.includes('1s000ms'), false)

const preparingWithRunningGroup = {
  ...preparingGroup,
  items: [
    ...preparingGroup.items,
    { type: 'tool', state: 'running', startedAt: 4000, timingStartAt: 4000, ordinal: 2 },
  ],
}
const preparingWithRunningMarkup = renderCategory(preparingWithRunningGroup, { now: 5000, showMeta: false })
assertNoCategoryDuration(preparingWithRunningMarkup, 'the prepared member keeps the total unknown even when an actually-started sibling is live')
assert.match(preparingWithRunningMarkup, /data-running=""/)
assert.match(preparingWithRunningMarkup, /class="dcg-live-dot"/)

const runningUnknownGroup = {
  ...atStartGroup,
  durationMs: 0,
  items: [{ type: 'tool', state: 'running', startedAt: undefined, timingStartAt: undefined, ordinal: undefined }],
}
const runningUnknownMarkup = renderCategory(runningUnknownGroup, { now: 5000, showMeta: false })
assertNoCategoryDuration(runningUnknownMarkup, 'a running call without its start anchor shows no duration, placeholder, or numeric elapsed value')
assert.match(runningUnknownMarkup, /data-running=""/, 'the unknown running value still owns the live visual state')

const mixedKnownRunningGroup = {
  ...atStartGroup,
  items: [
    { type: 'tool', state: 'ok', startedAt: 1000, ordinal: 1 },
    { type: 'tool', state: 'running', startedAt: 5000, timingStartAt: 5000, ordinal: 2 },
  ],
}
const mixedKnownRunningMarkup = renderCategory(mixedKnownRunningGroup, { now: 10000, showMeta: false })
assertNoCategoryDuration(mixedKnownRunningMarkup, 'an unknown sibling omits the duration instead of blaming the running item with a placeholder')
assert.match(mixedKnownRunningMarkup, /data-running=""/, 'an unknown sibling still preserves the live visual state of the actually-started item')
assert.match(mixedKnownRunningMarkup, /class="dcg-live-dot"/)

const rangedGroupMarkup = renderCategory(finishedTimingGroup, { showRanges: true })
assert.match(durationTag(rangedGroupMarkup), /title="本组运行总时长（各次运行耗时累计） · \d{2}:\d{2}:\d{2} → \d{2}:\d{2}:\d{2}"/, 'detailed ranges join the total-duration tooltip')
const invalidRangedMarkup = renderCategory({ ...finishedTimingGroup, firstAt: NaN, lastAt: Infinity }, { showRanges: true })
assert.equal(durationTag(invalidRangedMarkup).includes(' → '), false, 'non-finite range anchors do not produce an empty arrow range')
const outOfDomainRangedMarkup = renderCategory({ ...finishedTimingGroup, firstAt: -1000, lastAt: 8640000000000001 }, { showRanges: true })
assert.equal(durationTag(outOfDomainRangedMarkup).includes(' → '), false, 'negative and outside-Date anchors do not produce an invalid clock range')
assert.equal(outOfDomainRangedMarkup.includes('NaN:NaN:NaN'), false)
const untimedRangedMarkup = renderCategory(untimedGroup, { showRanges: true })
assertNoCategoryDuration(untimedRangedMarkup, 'a detailed untimed category still omits its duration slot')
assert.match(untimedRangedMarkup, /class="dcg-cat-label" title="\d{2}:\d{2}:\d{2} → \d{2}:\d{2}:\d{2}"/, 'detailed event-time ranges remain on the label when the duration slot is omitted')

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

const completeSummary = {
  amountCNY: '1.23', amountNanos: '1230000000', totalCalls: 3, pricedCount: 3,
  pendingCount: 0, unbillableCount: 0, incomplete: false, errorCount: 0,
}
const completeSummaryMarkup = renderToStaticMarkup(React.createElement(SessionSummaryView, {
  summary: completeSummary, showCost: true, errorsOpen: false, onToggleErrors() {},
}))
assert.match(completeSummaryMarkup, /class="dcg-session-cost" data-session-cost="1\.23">本次会话费用：1\.23￥<\/span>/, 'the completed header appends the exact two-decimal session cost copy')
assert.equal(completeSummaryMarkup.includes('dcg-session-warning'), false, 'a complete ledger shows no incomplete warning')
assert.equal(completeSummaryMarkup.includes('dcg-session-errors'), false, 'no error button appears when the session has no problem records')

const incompleteSummary = {
  ...completeSummary, amountCNY: '0.00', amountNanos: '0', totalCalls: 4, pricedCount: 1,
  pendingCount: 2, unbillableCount: 1, incomplete: true, errorCount: 3,
}
const incompleteSummaryMarkup = renderToStaticMarkup(React.createElement(SessionSummaryView, {
  summary: incompleteSummary, showCost: true, errorsOpen: false, onToggleErrors() {},
}))
assert.match(incompleteSummaryMarkup, />本次会话费用：0\.00￥<\/span>/, 'unknown amounts are not added to the known subtotal')
assert.match(incompleteSummaryMarkup, /role="status">总费用可能不完整（待确认 2 条，不可计费 1 条）<\/span>/, 'unpriced calls are stated explicitly rather than treated as zero-cost success')
assert.match(incompleteSummaryMarkup, /class="dcg-session-errors"[^>]*aria-expanded="false"[^>]*>错误记录 3 · 导出<\/button>/, 'the error export entry is a sibling button, not nested in the header button')
const errorsWithoutCost = renderToStaticMarkup(React.createElement(SessionSummaryView, {
  summary: incompleteSummary, showCost: false, errorsOpen: true, onToggleErrors() {},
}))
assert.equal(errorsWithoutCost.includes('本次会话费用'), false, 'cost remains gated on a successfully completed latest Turn')
assert.match(errorsWithoutCost, /aria-expanded="true"/)
assert.equal(renderToStaticMarkup(React.createElement(SessionSummaryView, { summary: null, showCost: true })), '')

const turnStore = new Map([
  ['u1', { kind: 'user', location: { kind: 'turn', turn: { turn: 1 } } }],
  ['a1', { kind: 'assistant-step', location: { kind: 'step', turn: { turn: 1 } } }],
  ['t2', { kind: 'assistant-step', location: { kind: 'step', turn: { turn: 4 } } }],
  ['x', { kind: 'context' }],
])
assert.equal(LatestTurnOf(['u1', 'a1', 'x', 't2'], turnStore), 4, 'the cost footer belongs only to the highest Turn in the loaded flow')
assert.equal(LatestTurnOf([], turnStore), undefined)
assert.equal(IsCompletedWorkLabel('已完成'), true, 'a completion without a measured duration still enables the cost line')
assert.equal(IsCompletedWorkLabel('已完成，用时'), true, 'the elapsed-time completion label also enables the cost line')
assert.equal(IsCompletedWorkLabel('处理失败'), false, 'failed or stopped turns do not present a normal session total')

console.log('PASS Cardea rows: static rows stay non-interactive; expandable rows and bulk controls are keyboard buttons; ordinals and ranges are visible without an ordering legend')
