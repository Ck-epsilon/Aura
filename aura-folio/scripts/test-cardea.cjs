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
definition.factory((name) => (name === 'react' ? reactStub : {}))
const collect = sandbox.__cardeaCollectProcess
if (typeof collect !== 'function') throw new Error('collector hook missing')
const present = sandbox.__cardeaPresentation
if (typeof present !== 'function') throw new Error('presentation hook missing')
const visibleItems = sandbox.__cardeaVisibleCategoryItems
if (typeof visibleItems !== 'function') throw new Error('visible-items hook missing')
const categoryOrderLabel = sandbox.__cardeaCategoryOrderLabel
if (typeof categoryOrderLabel !== 'function') throw new Error('category-order-label hook missing')
const expansion = sandbox.__cardeaCategoryExpansion
if (expansion === undefined || typeof expansion.expandAll !== 'function' || typeof expansion.toggle !== 'function') {
	throw new Error('category expansion hook missing')
}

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
check('compact hides metadata', compact.showMeta === false && compact.showText === false && compact.showReasoningPreview === false && compact.showLiveDetail === false)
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
const priorToolNode = { kind: 'tool-call', anchorSeq: 10, location: closedReasoningLocation, data: { root: result('before-think', 'pwsh', 1000, 2000) } }
const reasoningNode = {
  kind: 'assistant-step', anchorSeq: 11, location: closedReasoningLocation,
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

const olderLandingOnlyReasoning = { ...reasoningNode, data: { status: 'settled', turn: 1, step: 1, time: 5000, blocks: [{ kind: 'reasoning', text: 'no timing in projection' }] } }
const landingOnly = collect({ spec: { turn: 1 }, order: ['older-thinking'], store: new Map([['older-thinking', olderLandingOnlyReasoning]]), t: undefined, live: false, streamingReasoning: false }).categories.find((category) => category.key === 'think').items[0]
check('a settled reasoning row with no timing stays unnumbered instead of claiming its landing time as a start', landingOnly.startedAt === undefined && landingOnly.ordinal === undefined && landingOnly.endedAt === 5000, JSON.stringify(landingOnly))

const runningReasoning = { kind: 'assistant-step', anchorSeq: 20, location: closedReasoningLocation, data: { status: 'running', turn: 1, step: 1, time: 1200, blocks: [{ kind: 'reasoning', text: 'first visible reasoning' }] } }
const runningThought = collect({ spec: { turn: 1 }, order: ['running-thinking'], store: new Map([['running-thinking', runningReasoning]]), t: undefined, live: true, streamingReasoning: true })
const runningThinkItem = runningThought.categories.find((category) => category.key === 'think').items[0]
check('running reasoning uses its first-visible boundary without inventing an end', runningThinkItem.startedAt === 1200 && runningThinkItem.endedAt === undefined && runningThinkItem.ordinal === 1 && runningThinkItem.live === true, JSON.stringify(runningThinkItem))

const noStepStart = { ...reasoningNode, anchorSeq: 21, data: { ...reasoningNode.data, finalNode: { ...reasoningNode.data.finalNode, timing: { stepStartTime: null, firstTokenTime: 2600, completedTime: 5000 } } } }
const tokenBoundary = collect({ spec: { turn: 1 }, order: ['token-thinking'], store: new Map([['token-thinking', noStepStart]]), t: undefined, live: false, streamingReasoning: false }).categories.find((category) => category.key === 'think').items[0]
check('missing step/start falls back to the recorded first-token boundary, not the completion', tokenBoundary.startedAt === 2600 && tokenBoundary.endedAt === 5000 && tokenBoundary.ordinal === 1, JSON.stringify(tokenBoundary))

// A completed parallel call can be followed in traversal order by a shorter call
// that ended sooner. Reasoning timing must not walk backwards to either of them.
const parallelLong = { kind: 'tool-call', anchorSeq: 30, location: closedReasoningLocation, data: { root: result('parallel-long', 'pwsh', 1000, 5000) } }
const parallelShort = { kind: 'tool-call', anchorSeq: 31, location: closedReasoningLocation, data: { root: result('parallel-short', 'pwsh', 3500, 3600) } }
const parallelContext = { kind: 'context', anchorSeq: 32, location: closedReasoningLocation, data: { time: 4000, text: 'context during the parallel calls' } }
const parallelReasoning = { ...reasoningNode, anchorSeq: 33, data: { ...reasoningNode.data, time: 6000, finalNode: { ...reasoningNode.data.finalNode, time: 6000, timing: { stepStartTime: 5500, firstTokenTime: 5600, completedTime: 6000 } } } }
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
