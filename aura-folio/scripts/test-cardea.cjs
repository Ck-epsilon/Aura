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

const chronological = Array.from({ length: 30 }, (_, index) => ({ key: 'call-' + (index + 1), ordinal: index + 1 }))
const recent = visibleItems(chronological, false)
check('expanded details put the newest call first', recent.length === 25 && recent[0].key === 'call-30', JSON.stringify(recent.slice(0, 2)))
check('the newest-first cap hides only older calls', recent[recent.length - 1].key === 'call-6' && !recent.some((item) => item.key === 'call-1'), JSON.stringify(recent.slice(-2)))
const complete = visibleItems(chronological, true)
check('show-all keeps newest-first order without dropping history', complete.length === 30 && complete[0].key === 'call-30' && complete[29].key === 'call-1', JSON.stringify([complete[0], complete[29]]))
check('display ordering leaves the collected order intact', chronological[0].key === 'call-1' && chronological[29].key === 'call-30')
const inserted = visibleItems(chronological.concat({ key: 'call-31', ordinal: 31 }), false)
check('a call arriving in an already-expanded category appears at the top', inserted[0].key === 'call-31' && inserted[1].key === 'call-30' && inserted[inserted.length - 1].key === 'call-7', JSON.stringify(inserted.slice(0, 2)))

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
