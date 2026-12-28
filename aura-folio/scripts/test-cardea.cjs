/**
 * Cardea logic probe. Loads the browser factory in a VM with a tiny React stub,
 * then exercises the collector and the four work-details decisions through the
 * test hooks. Run: node scripts/test-cardea.cjs [path/to/client.js]
 */
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const file = process.argv[2] || path.resolve(__dirname, '..', 'packages/cardea/lib/client.js')
const source = fs.readFileSync(file, 'utf8')

let definition
const reactStub = new Proxy({}, {
	get(_target, key) {
		if (key === 'createElement') return () => ({})
		if (String(key).startsWith('use')) return () => undefined
		return undefined
	},
})
const sandbox = {
	console,
	window: { __ModuleLoader__: { load(value) { definition = value } } },
	require: () => reactStub,
	Date, Math, Map, Set, WeakSet, JSON, String, Number, Object, Array, RegExp, Error,
	setTimeout, clearTimeout, setInterval, clearInterval,
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(source, sandbox, { filename: file })
if (!definition) throw new Error('module loader was not called')
const plugin = definition.factory((name) => (name === 'react' ? reactStub : {}))
const collect = sandbox.__cardeaCollectProcess
if (typeof collect !== 'function') throw new Error('collector hook missing')
const present = sandbox.__cardeaPresentation
if (typeof present !== 'function') throw new Error('presentation hook missing')
const visibleItems = sandbox.__cardeaVisibleCategoryItems
if (typeof visibleItems !== 'function') throw new Error('visible-items hook missing')
const categoryOrderLabel = sandbox.__cardeaCategoryOrderLabel
if (typeof categoryOrderLabel !== 'function') throw new Error('category-order-label hook missing')
const formatDuration = sandbox.__cardeaFormatDuration
if (typeof formatDuration !== 'function') throw new Error('duration formatter hook missing')
const categoryTiming = sandbox.__cardeaCategoryTiming
if (typeof categoryTiming !== 'function') throw new Error('category-timing hook missing')
const expansion = sandbox.__cardeaCategoryExpansion
if (expansion === undefined || typeof expansion.expandAll !== 'function' || typeof expansion.toggle !== 'function') {
	throw new Error('category expansion hook missing')
}
const processBody = sandbox.__cardeaProcessBody
if (typeof processBody !== 'function') throw new Error('process body hook missing')

function result(callId, name, start, end, extra = {}) {
	return {
		kind: 'tool-result',
		callId,
		callTime: start,
		time: end,
		call: { name, argsRaw: JSON.stringify({ command: name + ' ' + callId }) },
		content: [{ kind: 'text', text: name + ' output' }],
		isError: false,
		subCalls: [],
		...extra,
	}
}

const read = result('call-3', 'read', 2100, 2900)
read.isError = true
read.error = { name: 'ENOENT' }
read.content = [{ kind: 'text', text: 'missing file' }]
const sourceCall = result('call-1', 'run_code', 1000, 4000, {
	subCalls: [
		result('call-2', 'pwsh', 1100, 2000),
		read,
	],
})
const node = {
	kind: 'tool-call',
	anchorSeq: 10,
	location: {
		kind: 'turn',
		turn: { turn: 1, status: 'closed', start: { time: 900 }, end: { time: 4100, data: { reason: { kind: 'completed' } } } },
	},
	data: { root: sourceCall },
}
const order = ['tool-1']
const store = new Map([['tool-1', node]])
const spec = { turn: 1 }
const collected = collect({ spec, order, store, t: undefined, live: false, streamingReasoning: false })
const byKey = Object.fromEntries(collected.categories.map((category) => [category.key, category]))
const failures = []
function check(name, condition, detail) {
	if (!condition) failures.push(name + (detail === undefined ? '' : ': ' + detail))
}

// DSH 0.4 sets `data-chat-empty` and height:0 on the live turn-process seat.
// Cardea renders its live receipt inside that seat, so its injected stylesheet
// must restore the row's natural height instead of letting the ledger overflow
// over the following message.
const injectedStyles = []
sandbox.document = {
	head: {
		appendChild(node) {
			injectedStyles.push(node)
			return node
		},
	},
	createElement() {
		return { dataset: {}, textContent: '' }
	},
}
const effects = []
plugin.apply({
	effect(run) {
		effects.push(run)
	},
	inject() {},
})
for (const run of effects) run()
check(
	'live turn-process seat keeps its height and adjacent spacing in DSH 0.4',
	injectedStyles.some((node) => [
		'[data-chat-flow-kind="turn-process"][data-chat-empty]{height:auto!important}',
		'[data-chat-flow-kind="turn-process"][data-chat-empty]:not(:first-child){margin-top:var(--dsh-chat-flow-gap,16px)!important}',
		'[data-chat-history]+[data-slot="conversation.chat.flow"]>[data-chat-flow-kind="turn-process"][data-chat-empty]:first-child{margin-top:var(--dsh-chat-flow-gap,16px)!important}',
		'[data-chat-flow-kind="turn-process"][data-chat-empty]+:is([data-chat-flow-key],[data-submission-echo],[data-pending-steering],[data-chat-running]){margin-top:var(--dsh-chat-flow-gap,4px)!important}',
		'[data-chat-flow-kind="turn-process"][data-chat-empty]+:is([data-submission-echo],[data-pending-steering]){--dsh-chat-flow-gap:16px}',
		'[data-chat-flow-kind="turn-process"][data-chat-empty]+[data-chat-running]>span[aria-hidden]{opacity:1}',
	].every((rule) => node.textContent.includes(rule))),
)

check('calls top-level+children', collected.totals.calls === 3, JSON.stringify(collected.totals))
check('tool calls exclude subagents', collected.totals.toolCalls === 3, JSON.stringify(collected.totals))
check('categories include children', Boolean(byKey['tool:run_code'] && byKey['tool:pwsh'] && byKey['tool:read']), Object.keys(byKey).join(','))
check('one item per call', collected.categories.reduce((sum, category) => sum + category.items.length, 0) === 3)
check('root category item is depth 0', byKey['tool:run_code'].items[0].depth === 0)
check('child categories have depth 1', byKey['tool:pwsh'].items[0].depth === 1 && byKey['tool:read'].items[0].depth === 1)
check('child failure reaches totals', collected.totals.failed === 1, JSON.stringify(collected.totals))
check('child failure reaches category', byKey['tool:read'].failed === 1)
check('hidden rows only top-level node', collected.hidden.length === 1 && collected.hidden[0] === 'tool-1', JSON.stringify(collected.hidden))
check('item keys are unique', new Set(collected.categories.flatMap((category) => category.items.map((item) => item.key))).size === 3)
check('program branch marker is reported', collected.categories.find((category) => category.key === 'tool:run_code').items[0].subCallCount === 2)

const subagent = result('call-4', 'subagent', 4200, 4500, {
	subCalls: [result('call-5', 'pwsh', 4250, 4400)],
})
const node2 = {
	kind: 'tool-call',
	anchorSeq: 20,
	location: node.location,
	data: { root: subagent },
}
const second = collect({
	spec,
	order: ['tool-1', 'tool-2'],
	store: new Map([['tool-1', node], ['tool-2', node2]]),
	t: undefined,
	live: false,
	streamingReasoning: false,
})
check('subagent calls counted separately', second.totals.subagentCalls === 1, JSON.stringify(second.totals))
check('subagent children remain tool calls', second.totals.toolCalls === 4, JSON.stringify(second.totals))

const basePolicy = {
	foldCompletedTurns: true,
	programCallsOpen: false,
	collapseTiming: 'completion',
	foldedReplies: 'all',
}
const modes = {
	compact: { ...basePolicy, mode: 'compact', stepGrouping: 'collapsed', liveProcessDetail: false, settledReasoningPreview: false },
	standard: { ...basePolicy, mode: 'standard', stepGrouping: 'collapsed', liveProcessDetail: true, settledReasoningPreview: true },
	detailed: { ...basePolicy, mode: 'detailed', stepGrouping: 'history', liveProcessDetail: true, settledReasoningPreview: true },
	verbose: { ...basePolicy, mode: 'verbose', stepGrouping: 'none', liveProcessDetail: false, settledReasoningPreview: true, foldCompletedTurns: false, programCallsOpen: true },
}
const compact = present({ fold: true, policy: modes.compact })
const standard = present({ fold: true, policy: modes.standard })
const detailed = present({ fold: true, policy: modes.detailed })
const verbose = present({ fold: true, policy: modes.verbose })
const staleFoldArg = present({ fold: false, policy: modes.detailed })
check('compact folds', compact.fold === true)
check('standard folds', standard.fold === true)
check('detailed folds', detailed.fold === true)
check('verbose yields', verbose.fold === false)
check('removed cardeaFold argument is ignored', staleFoldArg.fold === true)
check('compact hides timing metadata but keeps summaries', compact.showMeta === false && compact.showText === true && compact.showReasoningPreview === true && compact.showLiveDetail === false)
check('standard shows timing and previews', standard.showMeta === true && standard.showText === true && standard.showReasoningPreview === true && standard.showLiveDetail === true && standard.detailed === false)
check('detailed adds history detail', detailed.showMeta === true && detailed.detailed === true && detailed.showRanges === true)
check('verbose hides rows but keeps the official preview policy', verbose.showMeta === false && verbose.showReasoningPreview === true)
check('every folded mode keeps the time ordinal', compact.showOrdinal === true && standard.showOrdinal === true && detailed.showOrdinal === true && verbose.showOrdinal === false)
check('absolute clocks stay detailed-only', compact.showClock === false && standard.showClock === false && detailed.showClock === true && verbose.showClock === false)

const chronological = Array.from({ length: 30 }, (_, index) => ({ key: 'call-' + (index + 1), startedAt: 1000 + index, ordinal: index + 1 }))
const recent = visibleItems(chronological, false)
check('expanded details put the newest call first', recent.length === 25 && recent[0].key === 'call-30', JSON.stringify(recent.slice(0, 2)))
check('expanded details show descending start-time ordinals', recent.map((item) => item.ordinal).join(',') === Array.from({ length: 25 }, (_, index) => 30 - index).join(','))
check('the newest-first cap hides only older calls', recent[recent.length - 1].key === 'call-6' && !recent.some((item) => item.key === 'call-1'), JSON.stringify(recent.slice(-2)))
const complete = visibleItems(chronological, true)
check('show-all keeps newest-first order without dropping history', complete.length === 30 && complete[0].key === 'call-30' && complete[29].key === 'call-1', JSON.stringify([complete[0], complete[29]]))
check('display ordering leaves the collected order intact', chronological[0].key === 'call-1' && chronological[29].key === 'call-30')
const inserted = visibleItems(chronological.concat({ key: 'call-31', startedAt: 1030, ordinal: 31 }), false)
check('a call arriving in an already-expanded category appears at the top', inserted[0].key === 'call-31' && inserted[1].key === 'call-30' && inserted[inserted.length - 1].key === 'call-7', JSON.stringify(inserted.slice(0, 2)))
const outOfOrder = [
  { key: 'middle', startedAt: 4000, ordinal: 4, arrival: 4 },
  { key: 'newest', startedAt: 9000, ordinal: 1, arrival: 1 },
  { key: 'oldest', startedAt: 1000, ordinal: 3, arrival: 3 },
  { key: 'late-middle', startedAt: 6000, ordinal: 2, arrival: 2 },
]
check('display sorts by start time, not storage position or walk ordinal', visibleItems(outOfOrder, true).map((item) => item.key).join(',') === 'newest,late-middle,middle,oldest')
check('the cap keeps the latest starts even for unsorted input', visibleItems(outOfOrder, false).map((item) => item.key).join(',') === 'newest,late-middle,middle,oldest')
const simultaneous = [
  { key: 'first-arrival', startedAt: 5000, ordinal: 7, arrival: 3 },
  { key: 'later-arrival', startedAt: 5000, ordinal: 7, arrival: 8 },
]
check('equal start times share a rank and newest arrival stays on top', visibleItems(simultaneous, true).map((item) => item.key).join(',') === 'later-arrival,first-arrival')
const partlyUndated = [
  { key: 'undated-old', ordinal: 99, arrival: 2 },
  { key: 'timed', startedAt: 1000, ordinal: 1, arrival: 9 },
  { key: 'undated-new', ordinal: 99, arrival: 10 },
]
check('undated rows follow timed rows without inventing an order', visibleItems(partlyUndated, true).map((item) => item.key).join(',') === 'timed,undated-new,undated-old')
check('category ranges span the earliest through latest member', categoryOrderLabel([{ ordinal: 9 }, { ordinal: 2 }, { ordinal: 5 }]) === '#2–#9')
check('single and missing category ordinals have explicit labels', categoryOrderLabel([{ ordinal: 4 }]) === '#4' && categoryOrderLabel([]) === '' && categoryOrderLabel([{ key: 'missing' }]) === '')
check('category label ignores non-finite ordinal values', categoryOrderLabel([{ ordinal: 3 }, { ordinal: NaN }, { ordinal: Infinity }, { ordinal: 7 }]) === '#3–#7')

// The collector assigns ranks only after walking the whole tree. An earlier
// program parent can reveal a late child after a newer top-level sibling was
// already collected; the visible numbers and order must follow startedAt.
function collectTools(calls, live) {
  const order = []
  const store = new Map()
  for (const call of calls) {
    order.push(call.callId)
    store.set(call.callId, {
      kind: 'tool-call',
      anchorSeq: 10 + order.length,
      location: { kind: 'turn', turn: { turn: 1, status: 'closed' } },
      data: { root: call },
    })
  }
  return collect({ spec: { turn: 1 }, order, store, t: undefined, live: live === true, streamingReasoning: false })
}

const parentA = result('parent-A', 'run_code', 1000, 4000, {
  subCalls: [
    result('early-child', 'pwsh', 1050, 1500),
    result('late-read', 'read', 3000, 3100),
  ],
})
const siblingB = result('sibling-B', 'pwsh', 2000, 2500)
const timeline = collectTools([parentA, siblingB])
const timelineItems = Object.fromEntries(timeline.categories.flatMap((category) => category.items.map((item) => [item.key, item])))
check(
  'collector ranks start times across a nested late child and a newer sibling',
  ['parent-A', 'parent-A::early-child', 'sibling-B', 'parent-A::late-read'].map((key) => timelineItems[key].ordinal).join(',') === '1,2,3,4',
  JSON.stringify(Object.fromEntries(Object.entries(timelineItems).map(([key, item]) => [key, { startedAt: item.startedAt, ordinal: item.ordinal }]))),
)
check(
  'a late child gets a higher rank than the earlier-started sibling it followed in the tree walk',
  timelineItems['parent-A::late-read'].startedAt === 3000 && timelineItems['sibling-B'].startedAt === 2000 && timelineItems['parent-A::late-read'].ordinal > timelineItems['sibling-B'].ordinal,
)
const timelinePwsh = visibleItems(timeline.categories.find((category) => category.key === 'tool:pwsh').items, true)
check(
  'a category lists the newer-started sibling before the older child, with matching # labels',
  timelinePwsh.map((item) => item.key).join(',') === 'sibling-B,parent-A::early-child' && timelinePwsh.map((item) => item.ordinal).join(',') === '3,2',
  JSON.stringify(timelinePwsh.map((item) => ({ key: item.key, startedAt: item.startedAt, ordinal: item.ordinal }))),
)

const liveChildren = [result('pwsh-early', 'pwsh', 1050, 1500)]
const liveParent = { phase: 'start', callId: 'live-parent', name: 'run_code', time: 1000, argsRaw: '{}', subCalls: liveChildren }
const liveSibling = result('pwsh-sibling', 'pwsh', 2000, 2500)
const liveOrder = ['live-parent', 'live-sibling']
const liveStore = new Map([
  ['live-parent', { kind: 'tool-call', anchorSeq: 10, data: { root: liveParent } }],
  ['live-sibling', { kind: 'tool-call', anchorSeq: 11, data: { root: liveSibling } }],
])
const beforeChild = collect({ spec: { turn: 1 }, order: liveOrder, store: liveStore, t: undefined, live: true, streamingReasoning: false })
const beforePwsh = visibleItems(beforeChild.categories.find((category) => category.key === 'tool:pwsh').items, true)
check('before a child arrives, the newer-started sibling is on top', beforePwsh.map((item) => item.key).join(',') === 'live-sibling,live-parent::pwsh-early' && beforePwsh.map((item) => item.ordinal).join(',') === '3,2')
liveChildren.push(result('pwsh-new', 'pwsh', 3000, 3200))
const afterChild = collect({ spec: { turn: 1 }, order: liveOrder, store: liveStore, t: undefined, live: true, streamingReasoning: false })
const afterPwsh = visibleItems(afterChild.categories.find((category) => category.key === 'tool:pwsh').items, true)
check(
  'a live child arriving under an earlier parent moves to the top by start time without renumbering the sibling',
  afterPwsh.map((item) => item.key).join(',') === 'live-parent::pwsh-new,live-sibling,live-parent::pwsh-early' && afterPwsh.map((item) => item.ordinal).join(',') === '4,3,2',
  JSON.stringify(afterPwsh.map((item) => ({ key: item.key, startedAt: item.startedAt, ordinal: item.ordinal, arrival: item.arrival }))),
)

const sameStart = collectTools([
  result('same-A', 'pwsh', 5000, 5100),
  result('same-B', 'pwsh', 5000, 5200),
  result('undated', 'pwsh', undefined, undefined),
  result('end-only', 'pwsh', undefined, 9000),
])
const sameItems = Object.fromEntries(sameStart.categories.flatMap((category) => category.items.map((item) => [item.key, item])))
check('simultaneous calls share one ordinal', sameItems['same-A'].ordinal === 1 && sameItems['same-B'].ordinal === 1)
check('a row without a start timestamp stays unnumbered', sameItems.undated.ordinal === undefined && sameItems.undated.startedAt === undefined)
check('a result with only a completion time does not borrow it as a start', sameItems['end-only'].startedAt === undefined && sameItems['end-only'].ordinal === undefined)
check(
  'the real timeline puts simultaneous timed rows first, newest arrival first, then undated rows',
  visibleItems(sameStart.categories[0].items, true).map((item) => item.key).join(',') === 'same-B,same-A,end-only,undated',
)
check('a category range ignores its unnumbered row', categoryOrderLabel(sameStart.categories[0].items) === '#1')

// DSH 0.3.0-rc.1 running ToolCallHead shapes have no callTime: their phase
// `time` is the start, which becomes callTime when the result lands.
const runningEarlier = { phase: 'start', callId: 'running-earlier', name: 'pwsh', time: 1000, argsRaw: '{}', subCalls: [] }
const settledLater = result('settled-later', 'pwsh', 2000, 3000)
for (const live of [true, false]) {
  const runningTimeline = collectTools([runningEarlier, settledLater], live)
  const runningItems = Object.fromEntries(runningTimeline.categories[0].items.map((item) => [item.key, item]))
  check('a live running call uses its phase start and keeps its rank', runningItems['running-earlier'].startedAt === 1000 && runningItems['running-earlier'].ordinal === 1 && runningItems['running-earlier'].state === 'running', JSON.stringify(runningItems['running-earlier']))
  check('a later-started settled call follows the running call in rank', runningItems['settled-later'].ordinal === 2)
  check('both a running call and a later settled call appear in the category range', categoryOrderLabel(runningTimeline.categories[0].items) === '#1–#2')
  check('the timeline lists the newer start above the earlier running call with matching ordinals', visibleItems(runningTimeline.categories[0].items, true).map((item) => item.key + '#' + item.ordinal).join(',') === 'settled-later#2,running-earlier#1')
}

// DSH 0.3.0-rc.1 assistant-step projections carry real step timing on finalNode
// (settled/interrupted) or a first-visible time while running. The settled
// data.time is the landing time and is never promoted to a reasoning start.
const closedReasoningLocation = { kind: 'turn', turn: { turn: 1, status: 'closed' } }
const reasoningTimingLocation = { kind: 'step', turn: { turn: 1, status: 'closed' }, step: { turn: 1, step: 1, status: 'closed', start: { time: 2500 } } }
const priorToolNode = { kind: 'tool-call', anchorSeq: 10, location: closedReasoningLocation, data: { root: result('before-think', 'pwsh', 1000, 2000) } }
const reasoningNode = {
  kind: 'assistant-step', anchorSeq: 11, location: reasoningTimingLocation,
  data: {
    status: 'settled', turn: 1, step: 1, time: 5000,
    blocks: [{ kind: 'reasoning', text: 'recorded step timing probe' }],
    finalNode: { kind: 'assistant', seq: 11, time: 5000, turn: 1, step: 1, blocks: [{ kind: 'reasoning', text: 'recorded step timing probe' }], timing: { stepStartTime: 2500, firstTokenTime: 2600, completedTime: 5000 } },
  },
}
const followingToolNode = { kind: 'tool-call', anchorSeq: 12, location: closedReasoningLocation, data: { root: result('after-think', 'pwsh', 5000, 6000) } }
const withReasoning = collect({
  spec: { turn: 1 },
  order: ['before-think', 'thinking', 'after-think'],
  store: new Map([['before-think', priorToolNode], ['thinking', reasoningNode], ['after-think', followingToolNode]]),
  t: undefined,
  live: false,
  streamingReasoning: false,
})
const thinkItems = Object.fromEntries(withReasoning.categories.flatMap((category) => category.items.map((item) => [item.key, item])))
check('settled reasoning uses its DSH step-start timing, not the previous row boundary or its own landing time', thinkItems['thinking:think'].startedAt === 2500 && thinkItems['thinking:think'].endedAt === 5000 && thinkItems['thinking:think'].ordinal === 2, JSON.stringify(thinkItems['thinking:think']))
check('a tool started at the reasoning landing time has a later ordinal, not a shared one', thinkItems['after-think'].startedAt === 5000 && thinkItems['after-think'].ordinal === 3)
check('the reasoning category range reflects its recorded step-start rank', categoryOrderLabel(withReasoning.categories.find((category) => category.key === 'think').items) === '#2')
const duringContextNode = { kind: 'context', anchorSeq: 12, location: closedReasoningLocation, data: { time: 3000, text: 'event injected during reasoning' } }
const withContext = collect({
  spec: { turn: 1 },
  order: ['before-think', 'thinking', 'context-during-think'],
  store: new Map([['before-think', priorToolNode], ['thinking', reasoningNode], ['context-during-think', duringContextNode]]),
  t: undefined,
  live: false,
  streamingReasoning: false,
})
const contextItems = Object.fromEntries(withContext.categories.flatMap((category) => category.items.map((item) => [item.key, item])))
check('a context event during reasoning keeps its own event time and ranks after the reasoning step-start', contextItems['context-during-think'].startedAt === 3000 && contextItems['context-during-think'].ordinal === 3 && contextItems['thinking:think'].ordinal === 2, JSON.stringify({ think: contextItems['thinking:think'], context: contextItems['context-during-think'] }))
const firstReasoning = collect({
  spec: { turn: 1 },
  order: ['first-thinking'],
  store: new Map([['first-thinking', reasoningNode]]),
  t: undefined,
  live: false,
  streamingReasoning: false,
})
const firstThinkItem = firstReasoning.categories.find((category) => category.key === 'think').items[0]
check('leading reasoning uses recorded timing without needing a previous row or Turn boundary', firstThinkItem.startedAt === 2500 && firstThinkItem.endedAt === 5000 && firstThinkItem.ordinal === 1, JSON.stringify(firstThinkItem))

const olderLandingOnlyReasoning = { ...reasoningNode, location: closedReasoningLocation, data: { status: 'settled', turn: 1, step: 1, time: 5000, blocks: [{ kind: 'reasoning', text: 'no timing in projection' }] } }
const landingOnly = collect({ spec: { turn: 1 }, order: ['older-thinking'], store: new Map([['older-thinking', olderLandingOnlyReasoning]]), t: undefined, live: false, streamingReasoning: false }).categories.find((category) => category.key === 'think').items[0]
check('a settled reasoning row with no timing stays unnumbered instead of claiming its landing time as a start', landingOnly.startedAt === undefined && landingOnly.ordinal === undefined && landingOnly.endedAt === 5000, JSON.stringify(landingOnly))

const runningReasoning = { kind: 'assistant-step', anchorSeq: 20, location: closedReasoningLocation, data: { status: 'running', turn: 1, step: 1, time: 1200, blocks: [{ kind: 'reasoning', text: 'first visible reasoning' }] } }
const runningThought = collect({ spec: { turn: 1 }, order: ['running-thinking'], store: new Map([['running-thinking', runningReasoning]]), t: undefined, live: true, streamingReasoning: true })
const runningThinkItem = runningThought.categories.find((category) => category.key === 'think').items[0]
check('running reasoning uses its first-visible boundary without inventing an end', runningThinkItem.startedAt === 1200 && runningThinkItem.endedAt === undefined && runningThinkItem.ordinal === 1 && runningThinkItem.live === true, JSON.stringify(runningThinkItem))

const noStepStart = { ...reasoningNode, anchorSeq: 21, location: closedReasoningLocation, data: { ...reasoningNode.data, finalNode: { ...reasoningNode.data.finalNode, timing: { stepStartTime: null, firstTokenTime: 2600, completedTime: 5000 } } } }
const tokenBoundary = collect({ spec: { turn: 1 }, order: ['token-thinking'], store: new Map([['token-thinking', noStepStart]]), t: undefined, live: false, streamingReasoning: false }).categories.find((category) => category.key === 'think').items[0]
check('missing step/start falls back to the recorded first-token boundary, not the completion', tokenBoundary.startedAt === 2600 && tokenBoundary.endedAt === 5000 && tokenBoundary.ordinal === 1, JSON.stringify(tokenBoundary))

// A completed parallel call can be followed in traversal order by a shorter call
// that ended sooner. Reasoning timing must not walk backwards to either of them.
const parallelLong = { kind: 'tool-call', anchorSeq: 30, location: closedReasoningLocation, data: { root: result('parallel-long', 'pwsh', 1000, 5000) } }
const parallelShort = { kind: 'tool-call', anchorSeq: 31, location: closedReasoningLocation, data: { root: result('parallel-short', 'pwsh', 3500, 3600) } }
const parallelContext = { kind: 'context', anchorSeq: 32, location: closedReasoningLocation, data: { time: 4000, text: 'context during the parallel calls' } }
const parallelReasoning = { ...reasoningNode, anchorSeq: 33, location: { kind: 'step', turn: { turn: 1, status: 'closed' }, step: { turn: 1, step: 1, status: 'closed', start: { time: 5500 } } }, data: { ...reasoningNode.data, time: 6000, finalNode: { ...reasoningNode.data.finalNode, time: 6000, timing: { stepStartTime: 5500, firstTokenTime: 5600, completedTime: 6000 } } } }
const parallel = collect({ spec: { turn: 1 }, order: ['parallel-long-key', 'parallel-short-key', 'parallel-context-key', 'parallel-thinking-key'], store: new Map([['parallel-long-key', parallelLong], ['parallel-short-key', parallelShort], ['parallel-context-key', parallelContext], ['parallel-thinking-key', parallelReasoning]]), t: undefined, live: false, streamingReasoning: false })
const parallelItems = Object.fromEntries(parallel.categories.flatMap((category) => category.items.map((item) => [item.key, item])))
check('reasoning after parallel calls follows its recorded step start and neither shorter call can pull its time backwards', parallelItems['parallel-long-key'].startedAt === 1000 && parallelItems['parallel-long-key'].ordinal === 1 && parallelItems['parallel-short-key'].ordinal === 2 && parallelItems['parallel-context-key'].ordinal === 3 && parallelItems['parallel-thinking-key:think'].startedAt === 5500 && parallelItems['parallel-thinking-key:think'].endedAt === 6000 && parallelItems['parallel-thinking-key:think'].ordinal === 4, JSON.stringify({ long: parallelItems['parallel-long-key'], short: parallelItems['parallel-short-key'], context: parallelItems['parallel-context-key'], think: parallelItems['parallel-thinking-key:think'] }))

// Ordinary projected process nodes have kind-specific timing contracts. Retry
// times are on attempts/current; workflow-run has no time in the projection.
const retryAttempt = { kind: 'model-retry', seq: 41, time: 5000, retryState: 'started', retry: 1 }
const retryNode = { kind: 'model-retry', anchorSeq: 41, location: closedReasoningLocation, data: { attempts: [retryAttempt], current: retryAttempt, inFlight: false, failed: false } }
const contextEarly = { kind: 'context', anchorSeq: 40, location: closedReasoningLocation, data: { time: 3000, text: 'earlier context event' } }
const retryTimeline = collect({ spec: { turn: 1 }, order: ['early-context', 'retry-chain'], store: new Map([['early-context', contextEarly], ['retry-chain', retryNode]]), t: undefined, live: false, streamingReasoning: false })
const retryItems = Object.fromEntries(retryTimeline.categories.flatMap((category) => category.items.map((item) => [item.key, item])))
check('a projected retry chain uses its attempt event time rather than data.time or a neighbour', retryItems['retry-chain'].startedAt === 5000 && retryItems['retry-chain'].endedAt === undefined && retryItems['retry-chain'].ordinal === 2 && retryItems['early-context'].ordinal === 1, JSON.stringify({ context: retryItems['early-context'], retry: retryItems['retry-chain'] }))

// DSH resets the same assistant-step on llm/retry but keeps its original
// step.start; the retry event is scheduled before backoff, not when the new
// attempt starts. A retried pure-reasoning step must not bill that earlier
// attempt and its backoff to the new attempt. Its running row may use the
// current attempt's first visible data.time, but after settling there is no
// durable boundary shared with that live value.
const retriedStepLocation = { kind: 'step', turn: { turn: 1, status: 'open' }, step: { turn: 1, step: 2, status: 'open', start: { time: 1000 } } }
const retryResetNode = { kind: 'model-retry', anchorSeq: 90, location: retriedStepLocation, data: { attempts: [{ kind: 'model-retry', seq: 90, time: 1500, turn: 1, step: 2, retryId: 'retry-after-failure', retry: 1, delayMs: 2500, retryState: 'started' }], current: { retry: 1, retryState: 'started' }, inFlight: true, failed: false } }
const retriedRunningNode = { kind: 'assistant-step', anchorSeq: 91, location: retriedStepLocation, data: { status: 'running', turn: 1, step: 2, time: 4000, blocks: [{ kind: 'reasoning', text: 'visible reasoning from the replacement attempt' }] } }
const retriedRunning = collect({ spec: { turn: 1 }, order: ['retry-reset', 'replacement-thinking'], store: new Map([['retry-reset', retryResetNode], ['replacement-thinking', retriedRunningNode]]), t: undefined, live: true, streamingReasoning: true }).categories.find((category) => category.key === 'think')
const retriedRunningTiming = categoryTiming(retriedRunning, 4500)
check('a retried running reasoning row starts at the new attempt first visible output instead of the retained old step.start', retriedRunning.items[0].timingStartAt === 4000 && retriedRunningTiming.live === true && retriedRunningTiming.known === true && retriedRunningTiming.elapsedMs === 500 && retriedRunningTiming.text === '500ms', JSON.stringify({ item: retriedRunning.items[0], timing: retriedRunningTiming }))
const retriedAtOldNowTiming = categoryTiming(retriedRunning, 3999)
check('a retried reasoning row whose observed time precedes its new visible boundary is live but not a fabricated zero', retriedRunning.items[0].timingStartAt === 4000 && retriedAtOldNowTiming.live === true && retriedAtOldNowTiming.known === false && retriedAtOldNowTiming.elapsedMs === undefined && retriedAtOldNowTiming.text === '', JSON.stringify(retriedAtOldNowTiming))
const retriedClosedLocation = { ...retriedStepLocation, turn: { turn: 1, status: 'closed' }, step: { ...retriedStepLocation.step, status: 'closed' } }
const retriedSettledNode = { kind: 'assistant-step', anchorSeq: 91, location: retriedClosedLocation, data: { status: 'settled', turn: 1, step: 2, time: 5000, blocks: [{ kind: 'reasoning', text: 'final reasoning after a retry reset' }], finalNode: { kind: 'assistant', seq: 91, time: 5000, turn: 1, step: 2, blocks: [{ kind: 'reasoning', text: 'final reasoning after a retry reset' }], timing: { stepStartTime: 1000, firstTokenTime: 1100, completedTime: 5000 } } } }
const retriedSettled = collect({ spec: { turn: 1 }, order: ['retry-reset', 'replacement-thinking'], store: new Map([['retry-reset', retryResetNode], ['replacement-thinking', retriedSettledNode]]), t: undefined, live: false, streamingReasoning: false }).categories.find((category) => category.key === 'think')
const retriedSettledTiming = categoryTiming(retriedSettled, 99999)
check('settling a retried reasoning step becomes untimed instead of billing the discarded attempt and backoff', retriedSettled.items[0].timingStartAt === undefined && retriedSettled.items[0].startedAt === 1000 && retriedSettled.items[0].endedAt === 5000 && retriedSettled.items[0].ordinal === 1 && retriedSettledTiming.live === false && retriedSettledTiming.known === false && retriedSettledTiming.elapsedMs === undefined && retriedSettledTiming.text === '', JSON.stringify({ item: retriedSettled.items[0], timing: retriedSettledTiming }))

// /goal projects both the generic command run and a separate visible input row.
// The input row copies the exact command/run time; it is not an untimed kind.
const goalRunNode = { kind: 'command', anchorSeq: 42, location: closedReasoningLocation, data: { kind: 'command', seq: 42, time: 1500, commandId: 'goal-command', name: 'goal', args: ' ship it', outcome: null } }
const goalInputNode = { kind: 'command-input', anchorSeq: 41.9, location: closedReasoningLocation, data: { commandId: 'goal-command', text: '/goal ship it', time: 1500 } }
const goalStore = new Map([['early-tool', parallelLong], ['goal-run', goalRunNode], ['goal-input', goalInputNode], ['goal-context', contextEarly]])
const goalTimeline = collect({ spec: { turn: 1 }, order: [...goalStore.keys()], store: goalStore, t: undefined, live: false, streamingReasoning: false })
const goalItems = Object.fromEntries(goalTimeline.categories.flatMap((category) => category.items.map((item) => [item.key, item])))
const goalCategory = goalTimeline.categories.find((category) => category.key === 'command')
check('goal command-input keeps the recorded command/run time and shares its ordinal with the command run', goalItems['goal-input'].startedAt === 1500 && goalItems['goal-input'].endedAt === undefined && goalItems['goal-input'].ordinal === 2 && goalItems['goal-run'].startedAt === 1500 && goalItems['goal-run'].ordinal === 2 && goalItems['early-tool'].ordinal === 1 && goalItems['goal-context'].ordinal === 3, JSON.stringify({ tool: goalItems['early-tool'], run: goalItems['goal-run'], input: goalItems['goal-input'], context: goalItems['goal-context'] }))
check('goal command-input contributes its timestamp to the shared command category range and new-to-old row order', categoryOrderLabel(goalCategory.items) === '#2' && visibleItems(goalCategory.items, true).map((item) => item.key).join(',') === 'goal-input,goal-run', JSON.stringify({ label: categoryOrderLabel(goalCategory.items), order: visibleItems(goalCategory.items, true).map((item) => [item.key, item.startedAt, item.ordinal]) }))

const liveManualCommand = { kind: 'command', seq: 42, time: 4000, commandId: 'manual-live', name: 'compact', args: null, outcome: null }
const runningManualNode = { kind: 'manual-compaction', anchorSeq: 42, location: closedReasoningLocation, data: { command: liveManualCommand, compaction: null } }
const manualTimeline = collect({ spec: { turn: 1 }, order: ['early-context', 'running-manual'], store: new Map([['early-context', contextEarly], ['running-manual', runningManualNode]]), t: undefined, live: false, streamingReasoning: false })
const manualItems = Object.fromEntries(manualTimeline.categories.flatMap((category) => category.items.map((item) => [item.key, item])))
check('a running manual compaction uses its run-owned command time, not the prior context time', manualItems['running-manual'].startedAt === 4000 && manualItems['running-manual'].ordinal === 2 && manualItems['early-context'].ordinal === 1, JSON.stringify({ context: manualItems['early-context'], manual: manualItems['running-manual'] }))

// A real observed run keeps its run-owned command seq/time even if its checkpoint
// landed while command/done was still absent. This must not be mistaken for the
// checkpoint-synthesized fallback below.
const observedManualCommand = { kind: 'command', seq: 42, time: 4000, commandId: 'manual-observed', name: 'compact', args: null, outcome: null }
const observedManualCheckpoint = { kind: 'compaction', seq: 47, time: 4000, summaryEventSeq: null, shadowedItemCount: null, shadowedTokenCount: null }
const observedManual = { kind: 'manual-compaction', anchorSeq: 47, location: closedReasoningLocation, data: { command: observedManualCommand, compaction: observedManualCheckpoint } }
const observedManualItem = collect({ spec: { turn: 1 }, order: ['observed-manual'], store: new Map([['observed-manual', observedManual]]), t: undefined, live: false, streamingReasoning: false }).categories.find((category) => category.key === 'compaction').items[0]
check('a run-owned manual command keeps its own run time when a same-millisecond checkpoint has already landed', observedManualItem.startedAt === 4000 && observedManualItem.ordinal === 1, JSON.stringify(observedManualItem))

// DSH synthesizes outcome:null when only a pending compaction checkpoint is in
// the window. Its command seq/time were copied from the checkpoint landing event.
const checkpointOnlyManual = {
  kind: 'manual-compaction', anchorSeq: 50, location: closedReasoningLocation,
  data: {
    command: { kind: 'command', seq: 50, time: 5000, commandId: 'manual-checkpoint-only', name: 'compact', args: null, outcome: null },
    compaction: { kind: 'compaction', seq: 50, time: 5000, summaryEventSeq: null, shadowedItemCount: null, shadowedTokenCount: null },
  },
}
const checkpointOnlyTool = { kind: 'tool-call', anchorSeq: 49, location: closedReasoningLocation, data: { root: result('checkpoint-only-tool', 'pwsh', 4500, 4600) } }
const checkpointOnly = collect({ spec: { turn: 1 }, order: ['checkpoint-only-tool', 'checkpoint-only-manual'], store: new Map([['checkpoint-only-tool', checkpointOnlyTool], ['checkpoint-only-manual', checkpointOnlyManual]]), t: undefined, live: false, streamingReasoning: false })
const checkpointOnlyItems = Object.fromEntries(checkpointOnly.categories.flatMap((category) => category.items.map((item) => [item.key, item])))
check('a checkpoint-only synthesized manual command stays unnumbered rather than using its landing time as a start', checkpointOnlyItems['checkpoint-only-manual'].startedAt === undefined && checkpointOnlyItems['checkpoint-only-manual'].ordinal === undefined && checkpointOnlyItems['checkpoint-only-tool'].ordinal === 1, JSON.stringify({ tool: checkpointOnlyItems['checkpoint-only-tool'], manual: checkpointOnlyItems['checkpoint-only-manual'] }))

const doneOnlyCommand = { kind: 'command', anchorSeq: 43, location: closedReasoningLocation, data: { kind: 'command', seq: 43, time: 9000, commandId: 'done-only', name: 'status', args: null, outcome: { kind: 'success', text: 'done' } } }
const landedCompaction = { kind: 'compaction', anchorSeq: 44, location: closedReasoningLocation, data: { kind: 'compaction', seq: 44, time: 9500, summaryEventSeq: 44, shadowedItemCount: null, shadowedTokenCount: null } }
const completedManualCommand = { kind: 'command', seq: 45, time: 8000, commandId: 'manual-done', name: 'compact', args: null, outcome: { kind: 'success' } }
const landedManual = { kind: 'manual-compaction', anchorSeq: 45, location: closedReasoningLocation, data: { command: completedManualCommand, compaction: landedCompaction.data } }
const workflowRun = { kind: 'workflow-run', anchorSeq: 46, location: closedReasoningLocation, data: { name: 'release-check', status: 'completed', phases: [] } }
const ambiguousStore = new Map([['early-context', contextEarly], ['done-only-command', doneOnlyCommand], ['landed-compaction', landedCompaction], ['landed-manual', landedManual], ['workflow', workflowRun]])
const ambiguousTimeline = collect({ spec: { turn: 1 }, order: [...ambiguousStore.keys()], store: ambiguousStore, t: undefined, live: false, streamingReasoning: false })
const ambiguousItems = Object.fromEntries(ambiguousTimeline.categories.flatMap((category) => category.items.map((item) => [item.key, item])))
check('done-only commands and landed compaction markers do not expose an unambiguous start', ambiguousItems['done-only-command'].startedAt === undefined && ambiguousItems['landed-compaction'].startedAt === undefined, JSON.stringify({ command: ambiguousItems['done-only-command'], compaction: ambiguousItems['landed-compaction'] }))
check('completed manual compaction and workflow rows also stay unnumbered rather than borrowing completion or the context time', ambiguousItems['landed-manual'].startedAt === undefined && ambiguousItems['workflow'].startedAt === undefined && ambiguousItems['workflow'].endedAt === undefined, JSON.stringify({ manual: ambiguousItems['landed-manual'], workflow: ambiguousItems['workflow'] }))
check('only the context event in that mixed timeline is timed and numbered', ambiguousTimeline.categories.flatMap((category) => category.items).filter((item) => item.ordinal !== undefined).map((item) => item.key + '#' + item.ordinal).join(',') === 'early-context#1', JSON.stringify(ambiguousTimeline.categories.map((category) => ({ key: category.key, items: category.items.map((item) => ({ key: item.key, at: item.startedAt, ordinal: item.ordinal })) }))))

const currentGroups = [{ key: 'tool:read' }, { key: 'think' }]
const initiallyCollapsed = expansion.summary({}, currentGroups)
check('no open category disables collapse-all state', initiallyCollapsed.anyExpanded === false && initiallyCollapsed.allExpanded === false)
check('an empty group list never reports all-expanded', expansion.summary({ tool: true }, []).allExpanded === false)

const oneOpen = expansion.toggle({}, 'tool:read')
check('individual toggle still opens exactly its category', oneOpen['tool:read'] === true && oneOpen.think !== true)
const mixedSummary = expansion.summary(oneOpen, currentGroups)
check('a mixed state enables both bulk directions', mixedSummary.anyExpanded === true && mixedSummary.allExpanded === false)
const closedAgain = expansion.toggle(oneOpen, 'tool:read')
check('individual toggle still closes exactly its category', closedAgain['tool:read'] === false && closedAgain.think !== true)
check('individual toggle leaves the previous map untouched', oneOpen['tool:read'] === true)
const otherOpen = expansion.toggle(oneOpen, 'think')
check('individual toggle preserves other open categories', otherOpen['tool:read'] === true && otherOpen.think === true)

const allOpen = expansion.expandAll(currentGroups)
check('expand all opens every current group', allOpen['tool:read'] === true && allOpen.think === true, JSON.stringify(allOpen))
check('expand all records only keys in the current group list', Object.keys(allOpen).sort().join(',') === 'think,tool:read', JSON.stringify(Object.keys(allOpen)))
const allOpenSummary = expansion.summary(allOpen, currentGroups)
check('all-expanded state disables expand-all', allOpenSummary.anyExpanded === true && allOpenSummary.allExpanded === true)
const oneCollapsed = expansion.toggle(allOpen, 'tool:read')
check('individual collapse from all-expanded leaves other categories open', oneCollapsed['tool:read'] === false && oneCollapsed.think === true)

check('a new group not present at expand-all stays unrecorded/closed', allOpen['tool:new'] !== true)
const groupsWithNew = currentGroups.concat({ key: 'tool:new' })
const summaryWithNew = expansion.summary(allOpen, groupsWithNew)
check('a live-arriving group breaks the all-expanded state', summaryWithNew.anyExpanded === true && summaryWithNew.allExpanded === false)
const expandedAgain = expansion.expandAll(groupsWithNew)
check('expanding again includes the newly arrived group', expandedAgain['tool:read'] === true && expandedAgain.think === true && expandedAgain['tool:new'] === true)
const staleSummary = expansion.summary({ 'tool:gone': true }, currentGroups)
check('stale keys for absent categories never enable bulk actions', staleSummary.anyExpanded === false && staleSummary.allExpanded === false)

const collapsed = expansion.collapseAll()
check('collapse all clears every remembered category key', Object.keys(collapsed).length === 0, JSON.stringify(collapsed))
const collapsedSummary = expansion.summary(collapsed, currentGroups)
check('collapse all disables collapse-all and leaves expand-all available', collapsedSummary.anyExpanded === false && collapsedSummary.allExpanded === false)
check('categories arriving after collapse all default closed', collapsed['tool:read'] !== true && collapsed['tool:new'] !== true)

const storedTurn = { turn: 1, keys: { 'tool:read': true } }
check('turn-scoped memory applies only to its own turn', expansion.forTurn(storedTurn, 1)['tool:read'] === true)
check('a different turn starts without the previous turn expansions', expansion.forTurn(storedTurn, 2)['tool:read'] !== true && expansion.summary(expansion.forTurn(storedTurn, 2), currentGroups).anyExpanded === false)

// One duration ladder serves every Cardea timing value. It keeps at most two
// units, prints real milliseconds under a second, and never rounds across a
// promoted unit boundary.
const durationCases = [
	[0, '0ms'],
	[1, '1ms'],
	[999, '999ms'],
	[1000, '1s000ms'],
	[1001, '1s001ms'],
	[1234, '1s234ms'],
	[59999, '59s999ms'],
	[60000, '1min00s'],
	[61001, '1min01s'],
	[3599999, '59min59s'],
	[3600000, '1h00min'],
	[3660000, '1h01min'],
	[86399999, '23h59min'],
	[86400000, '1d00h'],
	[90000000, '1d01h'],
	[2592000000, '1mo00d'],
	[2678400000, '1mo01d'],
]
for (const [input, expected] of durationCases) {
	const actual = formatDuration(input)
	check('duration ' + input + ' formats as ' + expected, actual === expected, JSON.stringify(actual))
	const units = actual.match(/\d+(?:mo|min|ms|s|h|d)/g) || []
	check('duration ' + input + ' keeps at most two units', units.length >= 1 && units.length <= 2, actual)
}
check('duration rejects non-finite and negative values', formatDuration(undefined) === '' && formatDuration(null) === '' && formatDuration(NaN) === '' && formatDuration(Infinity) === '' && formatDuration(-1) === '')
check('the old floor-to-one-second copy is gone', durationCases.every(([input]) => formatDuration(input) !== '<1s'))

const settledTiming = categoryTiming({
	items: [
		{ type: 'tool', state: 'ok', startedAt: 0, durationMs: 1200 },
		{ type: 'tool', state: 'ok', startedAt: 1, durationMs: 1450 },
	],
}, 999999)
check('a settled category shows its frozen total duration', settledTiming.live === false && settledTiming.known === true && settledTiming.elapsedMs === 2650 && settledTiming.text === '2s650ms', JSON.stringify(settledTiming))

const parallelTiming = categoryTiming({
	items: [
		{ type: 'tool', state: 'ok', startedAt: 1000, durationMs: 1000 },
		{ type: 'tool', state: 'running', startedAt: 10000, timingStartAt: 10000 },
		{ type: 'tool', state: 'running', startedAt: 12000, timingStartAt: 12000 },
	],
}, 13000)
check('a live category adds every running item separately', parallelTiming.live === true && parallelTiming.known === true && parallelTiming.elapsedMs === 5000 && parallelTiming.text === '5s000ms', JSON.stringify(parallelTiming))

const justStarted = categoryTiming({ items: [{ type: 'tool', state: 'running', startedAt: 13000, timingStartAt: 13000 }] }, 13000)
check('a just-started timer is live at zero without inventing elapsed time', justStarted.live === true && justStarted.known === true && justStarted.elapsedMs === 0 && justStarted.text === '0ms', JSON.stringify(justStarted))
const noStart = categoryTiming({ items: [{ type: 'tool', state: 'running', startedAt: undefined, timingStartAt: undefined }, { type: 'tool', state: 'ok', startedAt: 0, durationMs: 300 }] }, 99999)
check('a running call without a recorded start is untimed, not a zero or borrowed value', noStart.live === true && noStart.known === false && noStart.elapsedMs === undefined && noStart.text === '', JSON.stringify(noStart))
const undatedTiming = categoryTiming({ items: [{ type: 'tool', state: 'ok', startedAt: undefined, duration: '' }] }, 99999)
check('an undated settled call is untimed, not measured zero', undatedTiming.live === false && undatedTiming.known === false && undatedTiming.elapsedMs === undefined && undatedTiming.text === '', JSON.stringify(undatedTiming))

const runningA = { phase: 'start', callId: 'parallel-a', name: 'pwsh', time: 1000, argsRaw: '{}', subCalls: [] }
const runningB = { phase: 'start', callId: 'parallel-b', name: 'pwsh', time: 1500, argsRaw: '{}', subCalls: [] }
const parallelRunningGroup = collectTools([runningA, runningB], true).categories.find((category) => category.key === 'tool:pwsh')
const collectedParallelTimer = categoryTiming(parallelRunningGroup, 2500)
check('collected parallel running calls accumulate both elapsed intervals, not only the earliest start', collectedParallelTimer.live === true && collectedParallelTimer.elapsedMs === 2500 && collectedParallelTimer.text === '2s500ms', JSON.stringify(collectedParallelTimer))
const parallelSettledGroup = collectTools([result('parallel-a', 'pwsh', 1000, 2500), result('parallel-b', 'pwsh', 1500, 2500)], false).categories.find((category) => category.key === 'tool:pwsh')
const collectedSettledTimer = categoryTiming(parallelSettledGroup, 99999)
check('parallel settled totals match the live timer at completion without a jump', collectedSettledTimer.live === false && collectedSettledTimer.elapsedMs === 2500 && collectedSettledTimer.text === '2s500ms', JSON.stringify(collectedSettledTimer))

const instantCall = collectTools([result('instant', 'pwsh', 1000, 1000)], false)
const instantItem = instantCall.categories[0].items[0]
check('a settled zero-ms call stays settled with a printed zero instead of a fabricated live clock', instantItem.since === undefined && instantItem.duration === '0ms' && instantCall.categories[0].durationMs === 0 && categoryTiming(instantCall.categories[0], 99999).text === '0ms')

const runningThinkCategory = runningThought.categories.find((category) => category.key === 'think')
const runningThinkTiming = categoryTiming(runningThinkCategory, 2200)
check('a running reasoning step counts from its recorded first-visible boundary', runningThinkTiming.live === true && runningThinkTiming.elapsedMs === 1000 && runningThinkTiming.text === '1s000ms', JSON.stringify(runningThinkTiming))
const settledThinkCategory = withReasoning.categories.find((category) => category.key === 'think')
const settledThinkTiming = categoryTiming(settledThinkCategory, 99999)
check('a shared recorded Step start makes settled reasoning-only timing continuous', settledThinkCategory.durationMs === 2500 && settledThinkTiming.live === false && settledThinkTiming.elapsedMs === 2500 && settledThinkTiming.text === '2s500ms', JSON.stringify({ category: settledThinkCategory.durationMs, timing: settledThinkTiming }))

const runningThinkProbeNode = { kind: 'tool-call', anchorSeq: 61, location: closedReasoningLocation, data: { root: { phase: 'start', callId: 'running-think-probe', name: 'pwsh', time: 6000, argsRaw: '{}', subCalls: [] } } }
const thinkAlongsideTool = collect({
	spec: { turn: 1 },
	order: ['thinking-probe', 'running-think-probe'],
	store: new Map([['thinking-probe', reasoningNode], ['running-think-probe', runningThinkProbeNode]]),
	t: undefined,
	live: true,
	streamingReasoning: false,
})
const thinkProbeCategory = thinkAlongsideTool.categories.find((category) => category.key === 'think')
const thinkProbeTiming = categoryTiming(thinkProbeCategory, 6500)
check('a settled reasoning-only total is not kept live by a neighbouring running tool', thinkProbeCategory.running === 0 && thinkProbeCategory.items[0].live === false && thinkProbeCategory.durationMs === 2500 && thinkProbeTiming.live === false && thinkProbeTiming.known === true && thinkProbeTiming.elapsedMs === 2500 && thinkProbeTiming.text === '2s500ms', JSON.stringify({ running: thinkProbeCategory.running, live: thinkProbeCategory.items[0].live, durationMs: thinkProbeCategory.durationMs, timing: thinkProbeTiming }))
const toolAlongsideThink = categoryTiming(thinkAlongsideTool.categories.find((category) => category.key === 'tool:pwsh'), 6500)
check('the running tool beside that reasoning still has its own live timer', toolAlongsideThink.live === true && toolAlongsideThink.elapsedMs === 500 && toolAlongsideThink.text === '500ms', JSON.stringify(toolAlongsideThink))

// Regression: an event-only process row is not "running" just because it is
// newest. Its timestamp is an arrival, not a start/end interval, so neither a
// live timer nor an invented first-to-last span may appear before or after close.
const openProcessLocation = { kind: 'turn', turn: { turn: 7, status: 'open' } }
const closedProcessLocation = { kind: 'turn', turn: { turn: 7, status: 'closed' } }
const contextProbe = (key, at) => ({ kind: 'context', anchorSeq: 70, location: openProcessLocation, data: { time: at, text: 'context at ' + at } })
const oneContext = new Map([['only-context', contextProbe('only-context', 1000)]])
const oneContextOpen = collect({ spec: { turn: 7 }, order: ['only-context'], store: oneContext, t: undefined, live: true, streamingReasoning: false })
const oneContextGroup = oneContextOpen.categories.find((category) => category.key === 'context')
const oneContextTiming = categoryTiming(oneContextGroup, 6000)
check('the newest context row is not promoted to a running timer', oneContextGroup.running === 1 && oneContextTiming.live === false && oneContextTiming.known === false && oneContextTiming.text === '', JSON.stringify({ running: oneContextGroup.running, timing: oneContextTiming }))
const oneContextClosed = collect({ spec: { turn: 7 }, order: ['only-context'], store: new Map([['only-context', { ...oneContext.get('only-context'), location: closedProcessLocation }]]), t: undefined, live: false, streamingReasoning: false }).categories.find((category) => category.key === 'context')
check('closing a context-only turn leaves the same untimed display rather than dropping to zero', categoryTiming(oneContextClosed, 6000).text === '' && categoryTiming(oneContextClosed, 6000).known === false && oneContextGroup.durationMs === 0, JSON.stringify({ open: oneContextGroup.durationMs, closed: categoryTiming(oneContextClosed, 6000) }))
const twoContextStore = new Map([['context-a', contextProbe('context-a', 1000)], ['context-b', contextProbe('context-b', 5500)]])
const twoContexts = collect({ spec: { turn: 7 }, order: ['context-a', 'context-b'], store: twoContextStore, t: undefined, live: true, streamingReasoning: false }).categories.find((category) => category.key === 'context')
const twoContextsTiming = categoryTiming(twoContexts, 6000)
check('several context arrivals do not turn their first-to-last spread into a total', twoContextsTiming.live === false && twoContextsTiming.known === false && twoContextsTiming.elapsedMs === undefined && twoContextsTiming.text === '' && twoContexts.durationMs === 0, JSON.stringify({ durationMs: twoContexts.durationMs, timing: twoContextsTiming }))

// Regression: a completed tool with no callTime is untimed. A measured
// zero-length call above remains a real zero; missing evidence is different.
const noAnchorCall = collectTools([result('no-anchor', 'pwsh', undefined, 5000)], false).categories[0]
const noAnchorTiming = categoryTiming(noAnchorCall, 99999)
check('a completed call with no start anchor stays untimed instead of showing measured zero', noAnchorCall.items[0].duration === '' && noAnchorCall.items[0].durationMs === undefined && noAnchorTiming.live === false && noAnchorTiming.known === false && noAnchorTiming.text === '', JSON.stringify({ item: noAnchorCall.items[0], timing: noAnchorTiming }))
const badAnchorsCall = collectTools([result('nan-start', 'pwsh', NaN, 5000), result('infinite-start', 'pwsh', Infinity, 5000)], false).categories[0]
check('non-finite call anchors are ignored for both duration and detailed range metadata', badAnchorsCall.firstAt === undefined && badAnchorsCall.lastAt === undefined && badAnchorsCall.items.every((item) => item.startedAt === undefined && item.durationMs === undefined) && categoryOrderLabel(badAnchorsCall.items) === '' && categoryTiming(badAnchorsCall, 99999).text === '', JSON.stringify({ firstAt: badAnchorsCall.firstAt, lastAt: badAnchorsCall.lastAt, items: badAnchorsCall.items }))
const outOfDomainCall = collectTools([result('negative-time', 'pwsh', -1000, 500), result('outside-clock', 'pwsh', 8700000000000000, 8700000000001000)], false).categories[0]
check('negative and outside-Date anchors cannot fabricate duration or NaN range clocks', outOfDomainCall.firstAt === undefined && outOfDomainCall.lastAt === undefined && outOfDomainCall.items.every((item) => item.startedAt === undefined && item.durationMs === undefined) && categoryTiming(outOfDomainCall, 99999).text === '', JSON.stringify({ firstAt: outOfDomainCall.firstAt, lastAt: outOfDomainCall.lastAt, items: outOfDomainCall.items }))
const negativeRunningNode = { phase: 'start', callId: 'negative-running', name: 'pwsh', time: -60000, argsRaw: '{}', subCalls: [] }
const negativeRunningCall = collectTools([negativeRunningNode], true).categories[0]
const negativeRunningTiming = categoryTiming(negativeRunningCall, 1000)
check('a running call with an invalid negative phase time stays untimed rather than reporting 1min01s', negativeRunningCall.items[0].startedAt === undefined && negativeRunningCall.items[0].timingStartAt === undefined && negativeRunningTiming.live === true && negativeRunningTiming.known === false && negativeRunningTiming.elapsedMs === undefined && negativeRunningTiming.text === '', JSON.stringify({ item: negativeRunningCall.items[0], timing: negativeRunningTiming }))

// Regression: a running projection only exposes firstVisibleTime. firstTokenTime
// can be earlier because a whitespace-only reasoning delta is invisible. When
// the optional StepLocation.start is absent, that token time is not a safe
// settled replacement for the running anchor: it adds elapsed time at landing.
const stepWithoutStartLocation = { kind: 'step', turn: { turn: 1, status: 'open' }, step: { turn: 1, step: 1, status: 'unknown' } }
const runningBoundaryNode = { kind: 'assistant-step', anchorSeq: 82, location: stepWithoutStartLocation, data: { status: 'running', turn: 1, step: 1, time: 2000, blocks: [{ kind: 'reasoning', text: 'boundary probe' }] } }
const settledBoundaryNode = { kind: 'assistant-step', anchorSeq: 82, location: stepWithoutStartLocation, data: { status: 'settled', turn: 1, step: 1, time: 5000, blocks: [{ kind: 'reasoning', text: 'boundary probe' }], finalNode: { kind: 'assistant', seq: 82, time: 5000, turn: 1, step: 1, blocks: [{ kind: 'reasoning', text: 'boundary probe' }], timing: { stepStartTime: 1500, firstTokenTime: 1500, completedTime: 5000 } } } }
const boundaryRunning = collect({ spec: { turn: 1 }, order: ['boundary'], store: new Map([['boundary', runningBoundaryNode]]), t: undefined, live: true, streamingReasoning: true }).categories.find((category) => category.key === 'think')
const boundarySettled = collect({ spec: { turn: 1 }, order: ['boundary'], store: new Map([['boundary', settledBoundaryNode]]), t: undefined, live: false, streamingReasoning: false }).categories.find((category) => category.key === 'think')
const boundaryLiveTiming = categoryTiming(boundaryRunning, 4999)
const boundaryTotalTiming = categoryTiming(boundarySettled, 5000)
check('running pure reasoning without a shared Step start ticks from first visible output', boundaryLiveTiming.live === true && boundaryLiveTiming.known === true && boundaryLiveTiming.elapsedMs === 2999 && boundaryLiveTiming.text === '2s999ms' && boundaryRunning.items[0].timingStartAt === 2000, JSON.stringify({ running: boundaryRunning.items[0], live: boundaryLiveTiming }))
check('settled reasoning without a shared Step start becomes unknown instead of adding first-token time', boundaryTotalTiming.live === false && boundaryTotalTiming.known === false && boundaryTotalTiming.elapsedMs === undefined && boundaryTotalTiming.text === '' && boundarySettled.items[0].timingStartAt === undefined && boundarySettled.items[0].endedAt === 5000 && boundarySettled.durationMs === 0, JSON.stringify({ settled: boundarySettled.items[0], total: boundaryTotalTiming }))
const boundaryBaseline = collect({ spec: { turn: 1 }, order: ['boundary'], store: new Map([['boundary', runningBoundaryNode]]), t: undefined, live: false, streamingReasoning: false }).categories.find((category) => category.key === 'think')
const boundaryBaselineTiming = categoryTiming(boundaryBaseline, 4999)
check('an unsettled-looking reasoning row in a closed static collection has no ticker or invented span', boundaryBaseline.items[0].timingActive === false && boundaryBaselineTiming.live === false && boundaryBaselineTiming.known === false && boundaryBaselineTiming.text === '', JSON.stringify({ item: boundaryBaseline.items[0], timing: boundaryBaselineTiming }))

// Regression: completedTime is the whole assistant message landing time, not a
// reasoning-only end. Once text/tool-call output follows reasoning, the whole
// step span would count answer generation as thinking; that end is unavailable.
const mixedBlocks = [{ kind: 'reasoning', text: 'mixed boundary probe' }, { kind: 'text', text: 'answer output has started' }]
const mixedRunningNode = { kind: 'assistant-step', anchorSeq: 83, location: closedReasoningLocation, data: { status: 'running', turn: 1, step: 1, time: 2000, blocks: mixedBlocks } }
const mixedSettledNode = { kind: 'assistant-step', anchorSeq: 83, location: closedReasoningLocation, data: { status: 'settled', turn: 1, step: 1, time: 60000, blocks: mixedBlocks, finalNode: { kind: 'assistant', seq: 83, time: 60000, turn: 1, step: 1, blocks: mixedBlocks, timing: { stepStartTime: 1000, firstTokenTime: 2000, completedTime: 60000 } } } }
const mixedRunningGroup = collect({ spec: { turn: 1 }, order: ['mixed-running'], store: new Map([['mixed-running', mixedRunningNode]]), t: undefined, live: true, streamingReasoning: true }).categories.find((category) => category.key === 'think')
const mixedSettledGroup = collect({ spec: { turn: 1 }, order: ['mixed-settled'], store: new Map([['mixed-settled', mixedSettledNode]]), t: undefined, live: false, streamingReasoning: false }).categories.find((category) => category.key === 'think')
const mixedRunningTiming = categoryTiming(mixedRunningGroup, 60000)
const mixedSettledTiming = categoryTiming(mixedSettledGroup, 60000)
check('reasoning followed by answer text is not kept live or timed to message completion', mixedRunningGroup.items[0].timingActive === false && mixedRunningGroup.items[0].live === false && mixedRunningTiming.live === false && mixedRunningTiming.known === false && mixedRunningTiming.text === '' && mixedSettledGroup.items[0].endedAt === undefined && mixedSettledGroup.items[0].durationMs === undefined && mixedSettledGroup.durationMs === 0 && mixedSettledTiming.live === false && mixedSettledTiming.known === false && mixedSettledTiming.text === '', JSON.stringify({ running: mixedRunningGroup.items[0], runningTiming: mixedRunningTiming, settled: mixedSettledGroup.items[0], settledTiming: mixedSettledTiming }))

const stepBoundaryLocation = { kind: 'step', turn: { turn: 1, status: 'open' }, step: { turn: 1, step: 1, status: 'open', start: { time: 1500 } } }
const stepRunning = { ...runningBoundaryNode, location: stepBoundaryLocation }
const stepSettled = { ...settledBoundaryNode, location: stepBoundaryLocation }
const stepRunningGroup = collect({ spec: { turn: 1 }, order: ['boundary'], store: new Map([['boundary', stepRunning]]), t: undefined, live: true, streamingReasoning: true }).categories.find((category) => category.key === 'think')
const stepSettledGroup = collect({ spec: { turn: 1 }, order: ['boundary'], store: new Map([['boundary', stepSettled]]), t: undefined, live: false, streamingReasoning: false }).categories.find((category) => category.key === 'think')
check('a running reasoning Step uses the same recorded Step start that settles it', categoryTiming(stepRunningGroup, 4999).elapsedMs === 3499 && categoryTiming(stepSettledGroup, 5000).elapsedMs === 3500 && stepRunningGroup.items[0].timingStartAt === 1500 && stepSettledGroup.items[0].timingStartAt === 1500, JSON.stringify({ running: stepRunningGroup.items[0], settled: stepSettledGroup.items[0] }))
const futureThinkTiming = categoryTiming(stepRunningGroup, 1499)
check('a running reasoning clock observed before its Step start stays live and untimed rather than clamped to zero', stepRunningGroup.items[0].timingStartAt === 1500 && stepRunningGroup.running === 1 && futureThinkTiming.live === true && futureThinkTiming.known === false && futureThinkTiming.elapsedMs === undefined && futureThinkTiming.text === '', JSON.stringify(futureThinkTiming))

// Regression: DSH swaps a tool's preparing root for a start root with a later
// time. Preparing belongs to the running state but has no measured execution
// interval. It must make the group unknown, not a zero total or a partial total.
const preparingCall = { phase: 'preparing', callId: 'prep-regression', name: 'pwsh', time: 1000, argsRaw: '', subCalls: [] }
const preparingGroup = collectTools([preparingCall], true).categories.find((category) => category.key === 'tool:pwsh')
const preparingItem = preparingGroup.items[0]
const preparingTiming = categoryTiming(preparingGroup, 5000)
check('tool preparing alone has no measured interval and is not a zero total', preparingItem.state === 'running' && preparingItem.preparing === true && preparingItem.timingStartAt === undefined && preparingItem.since === undefined && preparingItem.ordinal === 1 && preparingTiming.live === false && preparingTiming.known === false && preparingTiming.elapsedMs === undefined && preparingTiming.text === '', JSON.stringify({ item: preparingItem, timing: preparingTiming }))
const startedCall = { phase: 'start', callId: 'prep-regression', name: 'pwsh', time: 3000, argsRaw: '{}', subCalls: [] }
const startedGroup = collectTools([startedCall], true).categories.find((category) => category.key === 'tool:pwsh')
check('the actual tool start begins a measured live zero instead of counting preparing', categoryTiming(startedGroup, 3000).live === true && categoryTiming(startedGroup, 3000).known === true && categoryTiming(startedGroup, 3000).elapsedMs === 0 && categoryTiming(startedGroup, 5000).elapsedMs === 2000 && categoryTiming(startedGroup, 5000).text === '2s000ms', JSON.stringify({ item: startedGroup.items[0], atStart: categoryTiming(startedGroup, 3000), later: categoryTiming(startedGroup, 5000) }))
const preparedSettled = collectTools([result('prep-regression', 'pwsh', 3000, 5000)], false).categories.find((category) => category.key === 'tool:pwsh')
check('the settled total excludes preparing and freezes at the last live elapsed value', categoryTiming(preparedSettled, 99999).live === false && categoryTiming(preparedSettled, 99999).elapsedMs === 2000 && categoryTiming(preparedSettled, 99999).text === '2s000ms' && preparedSettled.items[0].duration === '2s000ms', JSON.stringify({ item: preparedSettled.items[0], timing: categoryTiming(preparedSettled, 99999) }))
const measuredBeforePreparing = collectTools([result('measured-before-preparing', 'pwsh', 1000, 2000), preparingCall], true).categories.find((category) => category.key === 'tool:pwsh')
const measuredBeforePreparingTiming = categoryTiming(measuredBeforePreparing, 5000)
check('a preparing member makes an otherwise measured group unknown instead of a partial total', measuredBeforePreparing.count === 2 && measuredBeforePreparingTiming.live === false && measuredBeforePreparingTiming.known === false && measuredBeforePreparingTiming.elapsedMs === undefined && measuredBeforePreparingTiming.text === '', JSON.stringify({ timing: measuredBeforePreparingTiming, items: measuredBeforePreparing.items }))
const activeBesidePreparingCall = { phase: 'start', callId: 'active-beside-preparing', name: 'pwsh', time: 4000, argsRaw: '{}', subCalls: [] }
const activeBesidePreparing = collectTools([preparingCall, activeBesidePreparingCall], true).categories.find((category) => category.key === 'tool:pwsh')
const activeBesidePreparingTiming = categoryTiming(activeBesidePreparing, 5000)
check('an actually-started sibling stays live while preparing keeps the group total unknown', activeBesidePreparing.items.some((item) => item.preparing === true) && activeBesidePreparing.items.some((item) => item.state === 'running' && item.preparing !== true) && activeBesidePreparingTiming.live === true && activeBesidePreparingTiming.known === false && activeBesidePreparingTiming.elapsedMs === undefined && activeBesidePreparingTiming.text === '', JSON.stringify({ timing: activeBesidePreparingTiming, items: activeBesidePreparing.items }))
const futureToolTiming = categoryTiming(startedGroup, 2999)
check('a running tool clock observed before its actual start stays live and untimed rather than clamped to zero', startedGroup.items[0].timingStartAt === 3000 && categoryTiming(startedGroup, 3000).elapsedMs === 0 && futureToolTiming.live === true && futureToolTiming.known === false && futureToolTiming.elapsedMs === undefined && futureToolTiming.text === '', JSON.stringify(futureToolTiming))

const secretCompaction = processBody({
	kind: 'compaction',
	data: {
		summary: '本轮运行失败\nAuthorization: Digest username="alice",\n nonce="AUTH_SECRET"\nCookie: session=COOKIE_SECRET\ntoken="TOKEN SECRET"',
		shadowedItemCount: 2,
	},
})
check(
	'compaction display masks auth headers, folded continuation lines, cookies and token values',
	!secretCompaction.includes('AUTH_SECRET') && !secretCompaction.includes('COOKIE_SECRET') && !secretCompaction.includes('TOKEN SECRET') && secretCompaction.includes('本轮运行失败') && secretCompaction.includes('[已隐藏]'),
	secretCompaction,
)
const secretRetry = processBody({
	kind: 'model-retry',
	data: { current: { retry: 1, failure: { code: 'AUTH', message: 'Authorization: Bearer RETRY_SECRET token=RETRY_TOKEN' } } },
})
check(
	'retry display masks provider credentials before rendering the failure reason',
	!secretRetry.includes('RETRY_SECRET') && !secretRetry.includes('RETRY_TOKEN') && secretRetry.includes('第 1 次重试'),
	secretRetry,
)

if (failures.length > 0) {
	console.error('FAIL\n' + failures.join('\n'))
	process.exitCode = 1
} else {
	console.log('PASS ' + JSON.stringify({
		categories: collected.categories.map((category) => ({ key: category.key, count: category.count, failed: category.failed, items: category.items.map((item) => ({ name: item.name, depth: item.depth, state: item.state })) })),
		totals: collected.totals,
		hidden: collected.hidden,
	}))
}
