/**
 * `aura-cardea` — browser half.
 *
 * Replaces the Chat `turn-process` node renderer with a per-kind fold of one
 * turn's intermediate rows: the summary line reports the running tool and the
 * turn totals, and every category row (one per tool name, plus 思考 / 上下文注入 /
 * 重试 …) expands its own items inline.
 *
 * Everything the renderer needs comes from standard/owner slot props:
 * `useChat` for the ordered node set, `turnProcess` for the shipped fold state,
 * `loadImage` for durable image thumbnails. Folded rows are hidden by a
 * document-scoped stylesheet keyed on each row's stable `data-chat-anchor-key`,
 * so no shipped renderer is reimplemented and nothing is unmounted.
 *
 * The bundle is hand-written in the same factory format the shipped client
 * packages use; `react` resolves from the shell's platform module table.
 */
window.__ModuleLoader__.load({
	id: '@aurafolio/cardea',
	factory: (require) => {
		const React = require('react')
		var module = { exports: {} }
		var exports = module.exports

/**
 * Build stamp of this bundle.
 *
 * The browser bundle is a snapshot taken at page load, so a `dsh web` restart
 * alone never reaches an already-open tab. Stamping the row and logging once on
 * registration turns "did my change load?" into a single console line instead of
 * a guess: bump this whenever the bundle changes.
 */
const BUILD = '2026-11-29T00:07'

const BODY_LIMIT = 4000
const ITEM_LIMIT = 25
const ARG_KEYS = ['command', 'path', 'file_path', 'filePath', 'pattern', 'query', 'url', 'description', 'prompt', 'name', 'text']

const CSS = [
	'.dcg-chevron{flex:none;width:16px;height:16px;margin-left:6px;color:var(--dsw-alias-label-tertiary);transition:transform .1s;transform:rotate(0)}',
	'.dcg-proc[data-open] .dcg-chevron,.dcg-cat[data-open] .dcg-chevron{transform:rotate(90deg)}',
	'@media (prefers-reduced-motion:reduce){.dcg-chevron{transition:none}}',
	'.dcg-proc{box-sizing:border-box;display:flex;align-items:center;width:100%;min-width:0;height:30px;margin:0;padding:0 0 6px;border:0;background:none;color:var(--dsw-alias-label-secondary);font-family:inherit;text-align:left;cursor:pointer}',
	'.dcg-proc-dot{flex:none;width:7px;height:7px;margin-right:10px;border-radius:50%;background:var(--dsw-alias-brand-primary,rgba(90,140,255,.9))}',
	'.dcg-proc[data-turn-status="running"] .dcg-proc-dot{animation:dcg-dot-pulse 1.1s ease-in-out infinite}',
	'.dcg-proc[data-turn-status="idle"] .dcg-proc-dot{animation:dcg-dot-pulse 2s ease-in-out infinite}',
	'.dcg-proc[data-turn-status="done"] .dcg-proc-dot{background:var(--dsw-alias-label-caption,rgba(127,127,127,.55))}',
	'.dcg-proc-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--dsh-content-font-size,14px);line-height:calc(22px + var(--dsh-content-font-delta,0px))}',
	'.dcg-proc:hover .dcg-proc-label{color:var(--dsw-alias-label-primary)}',
	'.dcg-stats{flex:none;display:flex;align-items:center;margin-left:8px;font-size:var(--dsh-content-font-size-secondary,13px);font-variant-numeric:tabular-nums}',
	'.dcg-ok{color:var(--dsw-alias-state-success-primary)}',
	'.dcg-fail{color:var(--dsw-alias-state-error-primary)}',
	'.dcg-cats{display:flex;flex-direction:column;margin:0 0 8px;padding:0 0 2px 17px;border-bottom:.5px solid var(--dsw-alias-border-l2)}',
	'.dcg-cat{box-sizing:border-box;display:flex;align-items:center;gap:6px;width:100%;min-width:0;height:24px;margin:0;padding:0 6px;border:0;background:none;font-family:inherit;font-size:var(--dsh-content-font-size-secondary,13px);line-height:24px;color:var(--dsw-alias-label-secondary);text-align:left;cursor:pointer;overflow:hidden}',
	'.dcg-cat:hover .dcg-cat-label{color:var(--dsw-alias-label-primary)}',
	'.dcg-cat .dcg-chevron{width:14px;height:14px;margin-left:0;margin-right:6px}',
	// A running row is tinted, not just marked: in a long fold the reader scans for
	// movement rather than for the word 正在运行. The tint deepens with age, and a
	// left accent bar makes the row findable even where the tint is subtle.
	'.dcg-cat[data-running]{background:rgba(90,140,255,.10);background:color-mix(in srgb, var(--dsw-alias-brand-primary, #5a8cff) 10%, transparent);box-shadow:inset 2px 0 0 rgba(90,140,255,.55);border-radius:5px}',
	'.dcg-cat[data-running][data-age="mid"]{background:rgba(90,140,255,.18);background:color-mix(in srgb, var(--dsw-alias-brand-primary, #5a8cff) 18%, transparent);box-shadow:inset 2px 0 0 rgba(90,140,255,.8)}',
	// Attention, not a semantic state: the long bucket stays in the brand hue and
	// escalates by weight only. A warning/error colour here would read as "something
	// failed", which a slow command has not done.
	'.dcg-cat[data-running][data-age="long"]{background:rgba(90,140,255,.26);background:color-mix(in srgb, var(--dsw-alias-brand-primary, #5a8cff) 26%, transparent);box-shadow:inset 2px 0 0 rgba(90,140,255,1)}',
	'.dcg-cat[data-running][data-age="long"] .dcg-cat-live{opacity:1}',
	'.dcg-cat-label{flex:0 1 auto;min-width:0;max-width:38%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
	'.dcg-cat-count{flex:none;color:var(--dsw-alias-label-caption,rgba(127,127,127,.55));font-variant-numeric:tabular-nums}',
	'.dcg-cat-error{flex:0 1 auto;min-width:0;max-width:26%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-state-error-primary);font-size:var(--dsh-content-font-size-secondary,13px);opacity:.85}',
	'.dcg-cat-live-clock{flex:none;margin-left:2px;color:var(--dsw-alias-brand-primary,rgba(120,180,255,.9));font-variant-numeric:tabular-nums;font-size:var(--dsh-content-font-delta,11px)}',
'.dcg-cat-duration{flex:none;color:var(--dsw-alias-label-caption,rgba(127,127,127,.55));font-variant-numeric:tabular-nums;font-size:var(--dsh-content-font-size-secondary,13px)}',
	'.dcg-cat-live{flex:none;display:inline-flex;align-items:center;color:var(--dsw-alias-brand-primary,rgba(90,140,255,.9))}',
	// Per-character press: the word is the activity indicator. Opacity carries the
	// wave (a 1px lift keeps it from looking like a rendering glitch in a tight row).
	// `overflow:hidden` on the label would clip the 1px lift, so the live variant
	// lets the characters move and keeps the truncation for long names.
	'.dcg-cat-label-live,.dcg-item-name-live{overflow:visible}',
	'.dcg-cat-label-live i,.dcg-item-name-live i{display:inline-block;font-style:inherit;white-space:pre;animation:dcg-label-key 2.3s ease-in-out infinite}',
	'@keyframes dcg-label-key{0%,100%{opacity:.55;transform:translateY(0);text-shadow:0 0 0 rgba(122,170,255,0)}28%{opacity:1;color:#8fb6ff;transform:translateY(-1.5px);text-shadow:0 0 9px rgba(122,170,255,.85)}52%{opacity:.95;transform:translateY(0);text-shadow:0 0 0 rgba(122,170,255,0)}}',
	'.dcg-items{display:flex;flex-direction:column;margin:0 0 6px 20px}',
	'.dcg-item{box-sizing:border-box;display:flex;align-items:center;gap:6px;width:100%;min-width:0;margin:0;padding:0 6px;border:0;background:none;font-family:inherit;font-size:var(--dsh-content-font-size-secondary,13px);line-height:22px;color:var(--dsw-alias-label-tertiary);text-align:left;cursor:pointer;overflow:hidden}',
	'.dcg-item[data-static]{cursor:default}',
	'.dcg-item[data-running]{background:rgba(90,140,255,.12);background:color-mix(in srgb, var(--dsw-alias-brand-primary, #5a8cff) 12%, transparent);box-shadow:inset 2px 0 0 rgba(90,140,255,.6);border-radius:5px}',
	'.dcg-item[data-running][data-age="mid"]{background:rgba(90,140,255,.20);background:color-mix(in srgb, var(--dsw-alias-brand-primary, #5a8cff) 20%, transparent);box-shadow:inset 2px 0 0 rgba(90,140,255,.9)}',
	'.dcg-item[data-running][data-age="long"]{background:rgba(90,140,255,.24);background:color-mix(in srgb, var(--dsw-alias-brand-primary, #5a8cff) 24%, transparent);box-shadow:inset 2px 0 0 rgba(90,140,255,.95)}',
	'.dcg-item:hover .dcg-item-name{color:var(--dsw-alias-label-primary)}',
	'.dcg-item-mark{flex:none;width:14px;text-align:center;font-size:11px;color:var(--dsw-alias-label-caption)}',
	// Three keys pressed in sequence: a piano hand moving left to right, at 10px tall
	// and low opacity so it reads as activity rather than decoration.
		'.dcg-item-mark[data-state="ok"]{color:var(--dsw-alias-state-success-primary)}',
	'.dcg-item-mark[data-state="error"]{color:var(--dsw-alias-state-error-primary)}',
	// The mark no longer pulses: the key cluster inside it carries the motion, and a
	// wrapper pulse on top of it made the whole group blink.
	'.dcg-item-mark[data-state="running"]{color:var(--dsw-alias-brand-primary,rgba(90,140,255,.9))}',
	'.dcg-item-name{flex:0 1 auto;min-width:0;max-width:min(170px,32%);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}',
	'.dcg-item-text{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
	'.dcg-item-ord{flex:none;color:var(--dsw-alias-label-caption);font-size:11px;font-variant-numeric:tabular-nums}',
	'.dcg-item-clock{flex:none;color:var(--dsw-alias-label-caption);font-variant-numeric:tabular-nums;font-size:11px}',
	'.dcg-item-time{flex:none;color:var(--dsw-alias-label-caption);font-variant-numeric:tabular-nums}',
	'.dcg-item-chevron{flex:none;color:var(--dsw-alias-label-caption);font-size:10px}',
	'.dcg-item-exit{flex:none;padding:0 5px;border-radius:4px;background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, transparent);color:var(--dsw-alias-state-error-primary);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums}',
	'.dcg-thumbs{display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 6px 20px}',
	'.dcg-thumb{display:block;max-width:220px;max-height:150px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-2);object-fit:contain;cursor:zoom-in}',
	'.dcg-thumb-pending{display:inline-flex;align-items:center;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;color:var(--dsw-alias-label-caption);font-size:var(--dsh-content-font-size-secondary,13px)}',
	'.dcg-zoom{position:fixed;inset:0;z-index:1200;display:flex;align-items:center;justify-content:center;padding:40px;background:rgba(0,0,0,.78);cursor:zoom-out}',
	'.dcg-zoom-img{display:block;max-width:100%;max-height:100%;border-radius:8px;background:#fff;object-fit:contain;box-shadow:0 16px 56px rgba(0,0,0,.55);cursor:zoom-out}',
	'.dcg-zoom-close{position:absolute;top:18px;right:22px;width:34px;height:34px;padding:0;border:0;border-radius:50%;background:rgba(255,255,255,.16);color:#fff;font-size:18px;line-height:34px;text-align:center;cursor:pointer}',
	'.dcg-zoom-close:hover{background:rgba(255,255,255,.28)}',
	'.dcg-zoom-hint{position:absolute;bottom:18px;left:0;right:0;text-align:center;color:rgba(255,255,255,.65);font-size:12px}',
	'.dcg-more{align-self:flex-start;margin:2px 0 4px;padding:0;border:0;background:none;color:var(--dsw-alias-label-tertiary);font-family:inherit;font-size:var(--dsh-content-font-size-secondary,13px);line-height:22px;cursor:pointer}',
	'.dcg-more:hover{color:var(--dsw-alias-label-primary);text-decoration:underline}',
	'.dcg-body{box-sizing:border-box;width:calc(100% - 22px - var(--dsh-content-font-delta,0px));max-height:180px;margin:4px 0 8px calc(22px + var(--dsh-content-font-delta,0px));padding:10px 16px 12px 12px;border:0;border-radius:8px;background:var(--dsw-alias-markdown-code-block,rgba(127,127,127,.08));color:var(--dsw-alias-label-tertiary);font:400 11px/16px var(--ds-font-family-code,ui-monospace,monospace);white-space:pre-wrap;word-break:break-word;overflow:auto}',
	'@keyframes dcg-dot-pulse{0%,100%{opacity:.25}50%{opacity:1}}',
	'@media (prefers-reduced-motion:reduce){.dcg-proc-dot,.dcg-item-mark{animation:none}}',,
	'[data-chat-flow-kind="turn-process"][data-turn-process-hidden]{display:block!important;content-visibility:visible!important}',
	// P19 — assistant prose surfaces as whole blocks. One class, applied once;
	// no fill mode, so when the animation ends the block returns to its own
	// computed style (opacity 1, no transform) and keeps exactly the height it
	// had. The reduced-motion rule wins even though the class stays: the block
	// is visible from the first frame, only the rise is skipped.
	'.auraf-block-in{animation:auraf-block-in 240ms cubic-bezier(.22,.8,.32,1)}',
	'@keyframes auraf-block-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}',
	'@media (prefers-reduced-motion:reduce){.auraf-block-in{animation:none}}',
].join('\n')

/**
 * Kinds that never fold.
 *
 * This is the fail-visible half of the design: a kind listed here (or one this
 * build has never seen) keeps its own row, so a newer Chat that introduces a
 * content-bearing kind cannot be hidden behind a fold. Foldable kinds are the
 * process ones handled below; everything else falls into `kind:<name>`.
 */
const INDEPENDENT_KINDS = {
	'system-prompt': true,
	user: true,
	steering: true,
	'turn-process': true,
	'turn-error': true,
	'turn-max-tokens': true,
	'turn-tail': true,
	// 0.2.1: an answer to the agent's own question tool — content, never process.
	'question-reply': true,
}

/** Kinds this build knows how to categorize; anything else is reported once. */
const KNOWN_PROCESS_KINDS = {
	'assistant-step': true,
	'command': true,
	'command-input': true,
	'compaction': true,
	'context': true,
	'manual-compaction': true,
	'model-retry': true,
	'tool-call': true,
	'turn-trigger': true,
	'workflow-run': true,
	'unknown': true,
}

/**
 * Report a Chat Node kind this build has no rule for.
 *
 * The list of kinds is merge-extensible and grows between releases (0.2.1 added
 * `question-reply` and `turn-trigger`). Unknown kinds still fold by their raw
 * name — the warning is what makes the next upgrade visible in the console
 * instead of silently mis-grouped.
 */
const reportedKinds = new Set()
function warnUnknownKind(kind) {
	if (reportedKinds.has(kind)) return
	reportedKinds.add(kind)
	console.warn('aura-cardea: no rule for Chat node kind "' + kind + '" — folding it as kind:' + kind + '; update KNOWN_PROCESS_KINDS / INDEPENDENT_KINDS')
}

const FALLBACK = {
	think: '思考',
	context: '上下文注入',
	retry: '重试',
	command: '命令',
	compaction: '上下文压缩',
	trigger: '触发',
	workflow: '工作流',
	tool: '工具',
	running: '正在运行',
	thinking: '思考中',
	liveSuffix: '正在运行',
	toolCalls: '{count} 次工具调用',
	messages: '{count} 条消息',
	subagents: '{count} 个 subagent',
	thought: '已思考',
	separator: ' · ',
}

/**
 * Translate through the Chat locale seat, falling back to bundled copy.
 * @param t - Chat locale seat, possibly absent.
 * @param key - Chat namespace key.
 * @param params - interpolation parameters, when the key takes any.
 * @param fallback - copy used when the seat is absent or the key is unknown.
 * @returns localized or fallback copy.
 */
function tr(t, key, params, fallback) {
	if (typeof t === 'function') {
		try {
			const value = params === undefined ? t(key) : t(key, params)
			if (typeof value === 'string' && value !== '' && value !== key) return value
		} catch (error) {
			console.error('aura-cardea: locale lookup failed for ' + key, error)
		}
	}
	if (typeof fallback !== 'string') return key
	return fallback.replace('{count}', params === undefined || params === null ? '' : String(params.count))
}

/** Read one node's payload, or null. */
function dataOf(node) {
	if (node === undefined || node === null) return null
	const data = node.data
	return data === undefined || data === null ? null : data
}

/**
 * Producer label of an injected context node, or null.
 *
 * 0.2.2-rc.5 projects the durable message source into `producer: { role, label }`
 * (`dsh-client-ui-chat` conversation-nodes/message.ts). `provenance` is the older
 * shape this renderer was written against; it is kept as a fallback so a session
 * log built by an older Host still labels its rows.
 */
function labelOf(node) {
	const data = dataOf(node)
	if (data === null) return null
	const read = (holder) => {
		if (holder === undefined || holder === null || typeof holder !== 'object') return null
		const label = holder.label
		return typeof label === 'string' && label !== '' ? label : null
	}
	const producer = read(data.producer)
	if (producer !== null) return producer
	return read(data.provenance)
}

/** Assistant or content block list of a node, or null. */
function blocksOf(node) {
	const data = dataOf(node)
	const blocks = data === null ? null : data.blocks !== undefined && data.blocks !== null ? data.blocks : data.content
	return Array.isArray(blocks) ? blocks : null
}

/**
 * Join the text of the wanted block kinds.
 * @param blocks - source blocks, or null.
 * @param wanted - 'text', 'reasoning', or 'any' (both).
 * @returns joined text, possibly empty.
 */
function textFromBlocks(blocks, wanted) {
	if (blocks === null) return ''
	const parts = []
	for (const block of blocks) {
		if (block === null || typeof block !== 'object') continue
		const kind = block.kind !== undefined ? block.kind : block.type
		if (wanted === 'text' && kind === 'text' && typeof block.text === 'string') parts.push(block.text)
		else if (wanted === 'reasoning' && kind === 'reasoning' && typeof block.text === 'string') parts.push(block.text)
		else if (wanted === 'any' && typeof block.text === 'string' && (kind === 'text' || kind === 'reasoning')) parts.push(block.text)
	}
	return parts.join('\n\n')
}

/** Durable image references carried by a result's content blocks. */
function imagesFromBlocks(blocks) {
	const images = []
	if (blocks === null) return images
	for (const block of blocks) {
		if (block === null || typeof block !== 'object') continue
		const kind = block.kind !== undefined ? block.kind : block.type
		if (kind !== 'image') continue
		const attachment = block.attachment
		if (attachment === undefined || attachment === null || typeof attachment !== 'object') continue
		if (typeof attachment.attachmentId !== 'string' || attachment.attachmentId === '') continue
		images.push({ attachment, name: typeof attachment.name === 'string' ? attachment.name : '' })
	}
	return images
}

/** Bound one text for inline rendering. */
function clip(text, limit) {
	if (typeof text !== 'string') return ''
	const max = typeof limit === 'number' ? limit : BODY_LIMIT
	if (text.length <= max) return text
	return text.slice(0, max) + '\n\n[已截断 ' + (text.length - max) + ' 字符]'
}

/** Whether an assistant node carries reply content that must stay visible. */
function hasAnswerBody(node) {
	const blocks = blocksOf(node)
	if (blocks === null) return false
	for (const block of blocks) {
		if (block === null || typeof block !== 'object') continue
		const kind = block.kind !== undefined ? block.kind : block.type
		if (kind === 'text' && typeof block.text === 'string' && block.text.trim() !== '') return true
		if (kind === 'image' || kind === 'other') return true
	}
	return false
}

/** Reasoning text of one assistant node. */
function reasoningTextOf(node) {
	const blocks = blocksOf(node)
	if (blocks === null) return ''
	return textFromBlocks(blocks, 'reasoning').trim()
}

/** Owning Turn number of a node, when its location carries one. */
function turnOfNode(node) {
	if (node === undefined || node === null) return undefined
	const location = node.location
	if (location === undefined || location === null) return undefined
	if (location.kind !== 'turn' && location.kind !== 'step') return undefined
	const turn = location.turn
	if (turn === undefined || turn === null) return undefined
	return typeof turn.turn === 'number' ? turn.turn : undefined
}

/** Whether a node's Turn has closed; undefined when the location cannot say. */
function turnClosedOf(node) {
	if (node === undefined || node === null) return undefined
	const location = node.location
	if (location === undefined || location === null || typeof location !== 'object') return undefined
	if (location.kind !== 'turn' && location.kind !== 'step') return undefined
	const turn = location.turn
	if (turn === undefined || turn === null || typeof turn !== 'object') return undefined
	const status = turn.status
	if (typeof status !== 'string') return undefined
	return status === 'closed'
}

/** Wire tool name of a tool row. */
/**
 * The model-facing name of an MCP tool is `mcp__<server>__<rawName>` (the harness
 * normalizes illegal characters to `_`). Inside a fold, that transport prefix is
 * noise — and when the server already prefixes its own tools, it doubles:
 * `mcp__aura_bridge__aura_bridge_navigate`. Show the tool's own name.
 */
function displayToolName(name) {
	if (typeof name !== 'string' || name === '') return name
	const match = /^mcp_+([A-Za-z0-9_-]+?)_+(.+)$/.exec(name)
	if (match === null) return name
	const server = match[1].replace(/-/g, '_')
	const tool = match[2]
	const prefix = server + '_'
	return tool.toLowerCase().startsWith(prefix) ? tool.slice(prefix.length) : server + ' · ' + tool
}

function toolNameOf(node) {
	const data = dataOf(node)
	const root = data === null ? null : data.root
	if (root === undefined || root === null) return FALLBACK.tool
	if (root.kind === 'tool-result') {
		const call = root.call
		if (call !== undefined && call !== null && typeof call.name === 'string' && call.name !== '') return displayToolName(call.name)
		return FALLBACK.tool
	}
	if (typeof root.name === 'string' && root.name !== '') return displayToolName(root.name)
	return FALLBACK.tool
}

/** Whether a tool root has not settled. */
function toolRunning(root) {
	if (root === undefined || root === null) return false
	return root.kind !== 'tool-result'
}

/** Parse an argument JSON string into a plain object, or null. */
function parseArgs(raw) {
	if (typeof raw !== 'string' || raw.trim() === '') return null
	try {
		const parsed = JSON.parse(raw)
		if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
		return null
	} catch (error) {
		return null
	}
}

/** One-line argument summary: the salient fields, else the raw text. */
function argsSummary(root) {
	if (root === undefined || root === null) return ''
	let raw = ''
	if (root.kind === 'tool-result') {
		const call = root.call
		if (call !== undefined && call !== null && typeof call.argsRaw === 'string') raw = call.argsRaw
	} else if (typeof root.argsRaw === 'string') raw = root.argsRaw
	if (raw === '') return ''
	const parsed = parseArgs(raw)
	if (parsed !== null) {
		const parts = []
		for (const key of ARG_KEYS) {
			const value = parsed[key]
			if (typeof value === 'string' && value.trim() !== '') {
				parts.push(value.trim().replace(/\s+/g, ' ').slice(0, 70))
				if (parts.length >= 2) break
			}
		}
		if (parts.length > 0) return parts.join(' · ')
	}
	return raw.replace(/\s+/g, ' ').trim().slice(0, 160)
}

/** Display duration of one settled call. */
function durationOf(root) {
	if (root === undefined || root === null) return ''
	if (root.kind === 'tool-result') {
		if (typeof root.callTime !== 'number' || typeof root.time !== 'number') return ''
		return formatDuration(root.time - root.callTime)
	}
	return ''
}

/** Duration of one settled call in milliseconds. */
function durationMsOf(root) {
	if (root === undefined || root === null || root.kind !== 'tool-result') return 0
	if (typeof root.callTime !== 'number' || typeof root.time !== 'number') return 0
	const delta = root.time - root.callTime
	return isFinite(delta) && delta > 0 ? delta : 0
}

/**
 * Ending wall-clock time of one record, or undefined.
 *
 * Only tool results used to carry a duration (`callTime` → `time`); reasoning and
 * context-injection rows showed no time at all. A reasoning node records `time`
 * when it lands, and the step before it gives the moment thinking began — enough
 * to report a span without the renderer owning a timer.
 */
function endedTimeOf(node) {
	const data = dataOf(node)
	if (data === null) return undefined
	if (typeof data.time === 'number') return data.time
	return undefined
}

/** Local wall-clock time of one record, or undefined. */
function startedAtOf(node) {
	const data = dataOf(node)
	if (data === null) return undefined
	if (typeof data.time === 'number') return data.time
	if (typeof data.callTime === 'number') return data.callTime
	return undefined
}

/**
 * How long a call has been running, bucketed for the highlight ramp.
 *
 * Two minutes is where a call stops looking like a quick step; ten minutes is
 * where it becomes something the reader should notice without reading the label.
 * @param since - epoch milliseconds of the call start, or undefined.
 * @returns `short` | `mid` | `long`.
 */
/**
 * One-line failure summary for a category.
 *
 * `exit 1` when every failure shares one reason; `exit 1×6, +2 种` when reasons mix,
 * so a stray `exit 2` inside eight `exit 1`s cannot be silently dropped.
 * @param reasons - map of reason label to count.
 * @returns summary text, empty when nothing failed.
 */
function summarizeReasons(reasons) {
	if (reasons === undefined || reasons.size === 0) return ''
	const entries = [...reasons.entries()].sort((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1))
	if (entries.length === 1) return entries[0][0]
	const [topLabel, topCount] = entries[0]
	return topLabel + '×' + topCount + ', +' + (entries.length - 1) + ' 种'
}

/** Full failure breakdown for a hover title; empty when nothing failed. */
function reasonTitle(reasons) {
	if (reasons === undefined || reasons.size === 0) return undefined
	const entries = [...reasons.entries()].sort((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1))
	return entries.map(([label, count]) => label + '×' + count).join('\n')
}

function runningAge(since) {
	if (typeof since !== 'number' || !isFinite(since)) return 'short'
	const minutes = (Date.now() - since) / 60000
	if (minutes >= 10) return 'long'
	if (minutes >= 2) return 'mid'
	return 'short'
}

/** Clock label `22:40:12` for one epoch millisecond value, else empty. */
function formatClock(ms) {
	if (typeof ms !== 'number' || !isFinite(ms)) return ''
	const date = new Date(ms)
	const pad = (value) => String(value).padStart(2, '0')
	return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
}

/**
 * Compact duration: a settled ladder (s → m → h → d → mo) plus a live clock mode.
 *
 * The live mode is deliberately millisecond-precise — it is the only number in the
 * fold that is supposed to move fast. The settled ladder never prints a millisecond
 * tail, so a category `Σ` is one clean total.
 * Examples: `<1s`, `4s`, `4m05s`, `3h12m`, `2d06h`; live: `517ms`, `4.177s`.
 */
function formatDuration(ms, live) {
	if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return ''
	const pad = (value) => String(value).padStart(2, '0')
	// A live clock is the one place where the millisecond is the point: the number
	// visibly moves so the reader can see the row is still working. Everything else
	// (the Σ sums and settled rows) uses the ladder below, seconds and up.
	if (live) {
		if (ms < 1000) return Math.round(ms) + 'ms'
		const liveSeconds = ms / 1000
		if (liveSeconds < 60) return liveSeconds.toFixed(3) + 's'
		const liveWhole = Math.floor(liveSeconds)
		const liveMinutes = Math.floor(liveWhole / 60)
		if (liveMinutes < 60) return liveMinutes + 'm' + pad(liveWhole % 60) + 's ' + Math.floor(ms % 1000) + 'ms'
	}
	// One ladder whose smallest unit is the second: no millisecond tail and no
	// decimal on a total.
	if (ms < 1000) return '<1s'
	if (ms < 60000) return Math.floor(ms / 1000) + 's'
	const whole = Math.floor(ms / 1000)
	const minutes = Math.floor(whole / 60)
	const seconds = whole % 60
	if (minutes < 60) return minutes + 'm' + pad(seconds) + 's'
	const hours = Math.floor(minutes / 60)
	const restMinutes = minutes % 60
	if (hours < 24) return hours + 'h' + (restMinutes === 0 ? '' : pad(restMinutes) + 'm')
	const days = Math.floor(hours / 24)
	const restHours = hours % 24
	if (days < 30) return days + 'd' + (restHours === 0 ? '' : pad(restHours) + 'h')
	const months = Math.floor(days / 30)
	const restDays = days % 30
	return months + 'mo' + (restDays === 0 ? '' : pad(restDays) + 'd')
}

/**
 * Exit status a shell result reports in its own text.
 *
 * The shell executors settle a failing command as a completed call, so the status
 * exists only as a trailing marker the renderer owns. 0.2.2-rc.5 writes four
 * shapes, all verified against the installed sources:
 *
 * - `bash` / `pwsh`: `[killed by signal: X]` or `[exit code: N]`, last line
 *   (`dsh-tool-bash` renderResult). A signal-less kill can leave the code null,
 *   so the literal `[exit code: null]` is real and must not count as success.
 * - persistent `bash`: `[Command finished with exit code N]` for every captured
 *   output (`dsh-tool-bash-persistent` renderCaptured).
 * - persistent `bash` / `pwsh` session exit: `[shell killed by signal: X]`,
 *   `[shell exited: code N]`, or `[shell exited]`; this one is followed by the
 *   shell-reset notice, so it is matched anywhere, not only at the end.
 *
 * @param name - wire tool name.
 * @param root - settled Tool result, or null.
 * @returns `{ code }`, `{ signal }`, `{ unknown: true }` for a marker whose
 * number is absent, or null when the result carries no exit marker at all.
 */
function exitStatusOf(name, root) {
	if (name !== 'bash' && name !== 'pwsh' && name !== 'terminal_send') return null
	if (root === undefined || root === null || root.kind !== 'tool-result') return null
	const text = textFromBlocks(Array.isArray(root.content) ? root.content : null, 'any')
	if (text === '') return null
	// One scan for every shape. The LAST marker is the call's final status: a
	// persistent-shell session exit appends its marker after the command's own
	// completion marker and before the shell-reset notice, so an end anchor would
	// miss it, and taking the last match keeps the final status authoritative.
	const markers = /(?:^|\n)\[(?:(?:shell )?killed by signal: ([^\]\n]+)|Command finished with exit code ([^\]\n]*)|shell exited: code ([^\]\n]*)|shell exited|exit code: ([^\]\n]+))\]/g
	let last = null
	let match = null
	while ((match = markers.exec(text)) !== null) last = match
	if (last === null) return null
	const codeOf = (raw) => {
		const trimmed = typeof raw === 'string' ? raw.trim() : ''
		return /^-?\d+$/.test(trimmed) ? Number(trimmed) : null
	}
	if (last[1] !== undefined) return { signal: last[1] }
	const rawCode = last[2] !== undefined ? last[2] : last[3] !== undefined ? last[3] : last[4]
	// `[shell exited]` carries no number at all: the status is unknown.
	if (rawCode === undefined) return { unknown: true }
	const code = codeOf(rawCode)
	return code === null ? { unknown: true } : { code }
}

/** Row copy of one exit status: `exit 2` / `signal SIGKILL`, else empty. */
function exitLabelOf(exit) {
	if (exit === null || exit === undefined) return ''
	if (exit.signal !== undefined) return 'signal ' + exit.signal
	if (typeof exit.code === 'number') return 'exit ' + exit.code
	return ''
}

/**
 * Expanded body of one folded process row, derived from the node's own payload.
 *
 * Only `context` used to carry a body; every other known process kind folded to a
 * row with an empty body, so 命令 / 压缩 / 重试 / 触发 / 工作流 rows could not be
 * inspected at all. Each branch reads fields the installed Chat projection does
 * produce (the Chat node data map of 0.2.2-rc.5) and returns an empty string when
 * the payload does not carry them.
 */
function processBodyOf(node) {
	const data = dataOf(node)
	if (data === null || typeof data !== 'object') return ''
	const text = (value) => (typeof value === 'string' ? value.trim() : '')
	const line = (parts) => parts.filter((part) => part !== '').join(' · ')
	switch (node.kind) {
		case 'context':
			return textFromBlocks(blocksOf(node), 'text').trim()
		case 'turn-trigger': {
			// A recorded notice that opened the Turn: its content, else its producer.
			const body = textFromBlocks(blocksOf(node), 'text').trim()
			if (body !== '') return body
			const label = labelOf(node)
			return label === null ? '' : label
		}
		case 'command': {
			const name = text(data.name)
			const outcome = data.outcome !== undefined && data.outcome !== null ? data.outcome : null
			const result = outcome === null ? '' : text(outcome.text)
			return clip(line([name === '' ? '' : '/' + name, text(data.args), result]))
		}
		case 'command-input':
			return clip(text(data.text))
		case 'compaction': {
			const counts = []
			if (typeof data.shadowedItemCount === 'number') counts.push('压缩 ' + data.shadowedItemCount + ' 条')
			if (typeof data.shadowedTokenCount === 'number') counts.push('约 ' + data.shadowedTokenCount + ' tokens')
			return clip(line([text(data.summary), counts.join('，')]))
		}
		case 'manual-compaction': {
			const command = data.command !== undefined && data.command !== null ? data.command : null
			const compaction = data.compaction !== undefined && data.compaction !== null ? data.compaction : null
			const head = command === null
				? ''
				: line([text(command.name) === '' ? '' : '/' + text(command.name), text(command.args)])
			return clip(line([head, compaction === null ? '' : text(compaction.summary)]))
		}
		case 'model-retry': {
			const attempts = Array.isArray(data.attempts) ? data.attempts : []
			const current = data.current !== undefined && data.current !== null
				? data.current
				: attempts.length > 0 ? attempts[attempts.length - 1] : null
			if (current === null || typeof current !== 'object') return ''
			const attempt = typeof current.retry === 'number' ? '第 ' + current.retry + ' 次重试' : ''
			const failure = current.failure !== undefined && current.failure !== null ? current.failure : null
			const reason = failure === null ? '' : line([text(failure.code), text(failure.message)])
			return clip(line([attempt, reason]))
		}
		case 'workflow-run': {
			const members = []
			const phases = Array.isArray(data.phases) ? data.phases : []
			for (const phase of phases) {
				const list = phase !== null && typeof phase === 'object' && Array.isArray(phase.members) ? phase.members : []
				for (const member of list) {
					if (member === null || typeof member !== 'object') continue
					members.push(line([text(member.label), text(member.status)]))
				}
			}
			return clip(line([text(data.name), text(data.status), members.join('；')]))
		}
		case 'unknown': {
			let payload = ''
			try {
				const encoded = JSON.stringify(data.data)
				payload = typeof encoded === 'string' ? encoded.slice(0, 160) : ''
			} catch (_unserializable) {
				payload = ''
			}
			return clip(line([text(data.type), payload]))
		}
		default:
			return ''
	}
}

/** Short failure text of one failed result. */
function errorShortOf(root) {
	if (root === undefined || root === null || root.kind !== 'tool-result') return ''
	if (root.isError !== true) return ''
	const error = root.error
	if (error !== undefined && error !== null && typeof error.name === 'string' && error.name !== '') return error.name
	const text = textFromBlocks(Array.isArray(root.content) ? root.content : null, 'any').trim()
	if (text === '') return ''
	return text.split('\n')[0].trim().slice(0, 60)
}

/** Expandable body of one tool item: its arguments then its output. */
function toolBodyOf(root) {
	if (root === undefined || root === null) return ''
	const parts = []
	if (root.kind === 'tool-result') {
		const call = root.call
		if (call !== undefined && call !== null && typeof call.argsRaw === 'string' && call.argsRaw !== '') parts.push(call.argsRaw)
		if (Array.isArray(root.content)) {
			const text = textFromBlocks(root.content, 'any').trim()
			if (text !== '') parts.push(text)
		}
		if (root.isError === true && root.error !== undefined && root.error !== null && typeof root.error.name === 'string') parts.push('[error] ' + root.error.name)
	} else if (typeof root.argsRaw === 'string' && root.argsRaw !== '') {
		parts.push(root.argsRaw)
	}
	return clip(parts.join('\n\n'))
}

/** Disclosure chevron; rotates through the parent's data-open attribute. */
function chevron(open) {
	return React.createElement('svg', {
		className: 'dcg-chevron',
		viewBox: '0 0 16 16',
		width: 16,
		height: 16,
		'aria-hidden': 'true',
		focusable: 'false',
	}, React.createElement('path', {
		d: 'M6 3.5 10.5 8 6 12.5',
		fill: 'none',
		stroke: 'currentColor',
		strokeWidth: 1.3,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	}))
}

/**
 * Bucket one Turn's process rows by kind.
 *
 * Categories aggregate tool calls by wire name and group reasoning, context
 * injections, retries and the remaining process kinds. Reply content is never
 * collected, and neither is any other row of another Turn: what stays visible
 * is decided only by kind and by whether a row carries reply content, not by
 * where the shipping Chat puts its answer boundary.
 *
 * @param spec - the Turn's process spec (data of the turn-process node).
 * @param order - visible Chat Node keys in presentation order.
 * @param store - live Chat Node store.
 * @param t - Chat locale seat.
 * @returns categories, their hidden row keys, inline-reasoning node keys, and totals.
 */
/** Test hook: liveness rules are pure given a store; a probe can assert them. */
if (typeof globalThis !== 'undefined') globalThis.__cardeaCollectProcess = (args) => collectProcess(args.spec, args.order, args.store, args.t, args.live, args.streamingReasoning)

function collectProcess(spec, order, store, t, live, streamingReasoning) {
	const categories = []
	const index = {}
	// Position of each collected item in the Turn's own process order. Categories
	// regroup the rows by kind, so this is what lets a reader see interleaving
	// (`#12` in one category sits between `#11` and `#13` in another).
	let ordinal = 0
	const totals = { calls: 0, ok: 0, failed: 0, running: 0, runningNames: [] }
	const inlineThinkKeys = []
	const partHidden = []
	if (spec === null || spec === undefined) return { categories, totals, inlineThinkKeys, hidden: partHidden }
	if (order === undefined || order === null || typeof order.length !== 'number') return { categories, totals, inlineThinkKeys, hidden: partHidden }
	if (store === undefined || store === null || typeof store.get !== 'function') return { categories, totals, inlineThinkKeys, hidden: partHidden }
	const ensure = (key, label, think) => {
		let category = index[key]
		if (category === undefined) {
		category = { key, label, think, count: 0, ok: 0, failed: 0, running: 0, durationMs: 0, errorShort: '', reasons: new Map(), firstAt: undefined, lastAt: undefined, runningSince: undefined, nodes: [], items: [] }
			index[key] = category
			categories.push(category)
		}
		return category
	}

	// Drives the inferred start of kinds that carry no start time of their own
	// (reasoning, context injection): the previous record's timestamp is the best
	// available boundary, and it keeps the clock continuous along the turn.
	let prevAt = undefined
	// The row with the highest anchor is the one still unfolding, so it is the one
	// that gets a live clock. Everything above it has settled and shows a fixed span.
	const lastKey = order.length > 0 ? order[order.length - 1] : undefined
	// A step is not finished while its Tool calls are still running, and its reasoning
	// row belongs to that same step. So a running Tool call also keeps the Turn's
	// latest reasoning row alive: thinking and Tool work can both be in flight at once,
	// and showing only one moving row would misstate what the machine is doing.
	let turnHasRunningTool = false
	// The newest reasoning row is the one the running Tool belongs to; older reasoning
	// rows in the same Turn settled long before it. Lighting every one of them would
	// claim twenty things are running when one step is.
	let lastReasoningKey = undefined
	if (live === true) {
		for (const candidate of order) {
			const candidateNode = store.get(candidate)
			if (candidateNode === undefined || candidateNode === null) continue
			if (candidateNode.kind === 'assistant-step' && reasoningTextOf(candidateNode) !== '') lastReasoningKey = candidate
			if (candidateNode.kind !== 'tool-call') continue
			const candidateData = dataOf(candidateNode)
			const candidateRoot = candidateData === null ? null : candidateData.root
			if (toolRunning(candidateRoot)) turnHasRunningTool = true
		}
	}
	for (const key of order) {
		const node = store.get(key)
		if (node === undefined || node === null) continue
		if (INDEPENDENT_KINDS[node.kind] === true) continue
		const turn = turnOfNode(node)
		if (turn !== undefined && turn !== spec.turn) continue
		const anchor = node.anchorSeq
		if (typeof anchor !== 'number') continue
		// Previous record's end is this record's inferred start (reasoning and
		// context injection carry no start of their own). Capture it before
		// advancing the clock, so a record cannot borrow its own end.
		const inferStart = prevAt
		const recordEnd = endedTimeOf(node) !== undefined ? endedTimeOf(node) : startedAtOf(node)
		if (recordEnd !== undefined) prevAt = recordEnd

		const answer = hasAnswerBody(node)
		const reasoning = node.kind === 'assistant-step' ? reasoningTextOf(node) : ''
		if (reasoning !== '') {
			const think = ensure('think', tr(t, 'message.think', undefined, FALLBACK.think), true)
			think.count += 1
			ordinal += 1
			// Thinking starts when the previous record settled and ends when this one
			// lands; both boundaries come from the flow, no timer needed.
			const thinkEnd = endedTimeOf(node)
			// First row of a Turn has no previous record to borrow a start from; its own
			// timestamp is the closest honest boundary, which keeps the clock live.
			const thinkStart =
				startedAtOf(node) !== undefined
					? startedAtOf(node)
					: inferStart !== undefined
						? inferStart
						: endedTimeOf(node)
			if (thinkStart !== undefined) {
				if (think.firstAt === undefined || thinkStart < think.firstAt) think.firstAt = thinkStart
				if (think.lastAt === undefined || thinkStart > think.lastAt) think.lastAt = thinkStart
			}
			// Three things keep reasoning alive: it is the newest row, a Tool call of the
			// same step is still running, or the assistant is streaming reasoning right
			// now (partial output). The last one is the only direct evidence that the
			// model is thinking, and it can coexist with a running Tool call.
			const thinkLive =
				live === true &&
				(key === lastKey || streamingReasoning === true || (turnHasRunningTool === true && key === lastReasoningKey))
			if (thinkLive) {
				think.liveSince = thinkStart !== undefined ? thinkStart : thinkEnd
				// The keys render off `running`, and reasoning carries no `running` count
				// of its own — without this the row showed a moving clock but no keys.
				think.running += 1
			}
			think.items.push({ type: 'text', ordinal, key: key + ':think', name: think.label, preview: reasoning.replace(/\s+/g, ' ').slice(0, 200), body: clip(reasoning), images: [], startedAt: thinkStart, endedAt: thinkEnd, live: thinkLive, since: thinkLive ? think.liveSince : undefined })
			// The Chat flow renders one Node as one row per `groupPart`, and only the
			// plain (or `response`) part keeps the Node key: a reasoning part is keyed
			// `JSON.stringify([key, "reasoning"])`. Hide that row by its real key.
			partHidden.push(partKeyOf(key, 'reasoning'))
			if (answer) inlineThinkKeys.push(key)
			else think.nodes.push(key)
		}
		if (node.kind === 'assistant-step') {
			// A shell assistant row (no reply content, no reasoning) carries only the
			// shipped per-step process chrome — 0.2.1's "执行了命令，已调用工具…" summary —
			// so it folds away instead of becoming a category of its own.
			if (!answer && reasoning === '') partHidden.push(key)
			continue
		}

		if (node.kind === 'tool-call') {
			const name = toolNameOf(node)
			const category = ensure('tool:' + name, name, false)
			const data = dataOf(node)
			const root = data === null ? null : data.root
			const running = toolRunning(root)
			// A shell failure is result DATA, not `isError`: the executor settles a non-zero
			// exit as a completed call and leaves the status in the output marker. Without
			// reading it, a failing command counts as a success here.
			const exit = running ? null : exitStatusOf(name, root)
			const exitFailed = exit !== null && (exit.signal !== undefined || (typeof exit.code === 'number' && exit.code !== 0))
			// A marker without a number (`[exit code: null]`, `[shell exited]`, or a
			// persistent-shell completion that closed without a code) is neither a
			// success nor a failure: the status is unknown, and a green check would lie.
			const exitUnknown = exit !== null && exit.unknown === true
			const toolFailed = !running && root !== null && root !== undefined && root.isError === true
			const failed = toolFailed || exitFailed
			// When the call started: a settled result records `callTime`, a running one
			// records `time`. Grouping by kind flattens the timeline, so every item keeps
			// its own clock position for the reader to re-assemble it.
			const startedAt = root === null || root === undefined
				? undefined
				: typeof root.callTime === 'number' ? root.callTime : typeof root.time === 'number' ? root.time : undefined
			category.nodes.push(key)
			category.count += 1
			category.durationMs += durationMsOf(root)
			if (startedAt !== undefined) {
				// First and last call of the category, for the hover range on Σ.
				if (category.firstAt === undefined || startedAt < category.firstAt) category.firstAt = startedAt
				if (category.lastAt === undefined || startedAt > category.lastAt) category.lastAt = startedAt
			}
			totals.calls += 1
			if (running) {
				category.running += 1
				totals.running += 1
				// The oldest call of the category drives its highlight age.
				if (startedAt !== undefined && (category.runningSince === undefined || startedAt < category.runningSince)) category.runningSince = startedAt
				// While the Turn is live, the category total must run too: with the fold
				// collapsed the header is the only visible number, and a frozen Σ reads as
				// a stopped clock even though rows are ticking underneath.
				if (live === true && category.runningSince !== undefined) category.liveSince = category.runningSince
				if (totals.runningNames.indexOf(name) < 0) totals.runningNames.push(name)
			} else if (failed) {
				category.failed += 1
				totals.failed += 1
				// Collect every distinct failure reason instead of letting the last one win:
				// a category may mix `exit 1`, `exit 2` and a signal, and reporting only the
				// last would misstate what happened.
				const reason = exitLabelOf(exit) !== '' ? exitLabelOf(exit) : errorShortOf(root)
				if (reason !== '') category.reasons.set(reason, (category.reasons.get(reason) ?? 0) + 1)
			} else if (exitUnknown) {
				// Counted in the category total only: neither ✓ nor ✗ is the truth here.
			} else {
				category.ok += 1
				totals.ok += 1
			}
			const content = root !== null && root !== undefined && Array.isArray(root.content) ? root.content : null
			ordinal += 1
			category.items.push({
				type: 'tool',
				ordinal,
				key,
				name,
				preview: argsSummary(root),
				state: running ? 'running' : exitUnknown ? 'unknown' : failed ? 'error' : 'ok',
				// `exit 2` / `signal SIGKILL` raised on the row itself, so a failed command
				// is visible without opening the item.
				exitLabel: exitFailed ? exitLabelOf(exit) : '',
				startedAt,
				duration: durationOf(root),
				// Running calls carry their start time instead of a duration, so a
				// long delegation (a subagent, a background shell) can report elapsed
				// time without this renderer owning a timer.
				since: running && startedAt !== undefined ? startedAt : undefined,
				body: toolBodyOf(root),
				images: imagesFromBlocks(content),
			})
			continue
		}

		let groupKey = 'kind:' + String(node.kind)
		let label = String(node.kind)
		if (node.kind === 'context') {
			groupKey = 'context'
			label = tr(t, 'message.contextInjection', undefined, FALLBACK.context)
		} else if (node.kind === 'model-retry') {
			groupKey = 'retry'
			label = tr(t, 'message.retry', undefined, FALLBACK.retry)
		} else if (node.kind === 'command' || node.kind === 'command-input') {
			groupKey = 'command'
			label = FALLBACK.command
		} else if (node.kind === 'compaction' || node.kind === 'manual-compaction') {
			groupKey = 'compaction'
			label = FALLBACK.compaction
		} else if (node.kind === 'workflow-run') {
			groupKey = 'workflow'
			label = FALLBACK.workflow
		} else if (node.kind === 'turn-trigger') {
			// 0.2.1: what started an automatically triggered Turn (goal round, schedule,
			// job, webhook, plugin notice). It explains the Turn, so it folds rather than
			// disappears, and the item text is its own trigger label.
			groupKey = 'trigger'
			label = FALLBACK.trigger
		} else if (KNOWN_PROCESS_KINDS[node.kind] !== true) {
			warnUnknownKind(node.kind)
		}
		const category = ensure(groupKey, label, false)
		category.nodes.push(key)
		category.count += 1
		const body = processBodyOf(node)
		ordinal += 1
		const textEnd = endedTimeOf(node)
		const textStart = startedAtOf(node) !== undefined ? startedAtOf(node) : inferStart
		if (textStart !== undefined) {
			if (category.firstAt === undefined || textStart < category.firstAt) category.firstAt = textStart
			if (category.lastAt === undefined || textStart > category.lastAt) category.lastAt = textStart
		}
		const textRowLive = live === true && key === lastKey
		if (textRowLive) {
			category.liveSince = textStart !== undefined ? textStart : textEnd
			// Same reason as reasoning rows: the keys are gated on `running`.
			category.running += 1
		}
		category.items.push({
			type: 'text',
			ordinal,
			key,
			name: node.kind === 'context' && labelOf(node) !== null ? labelOf(node) : label,
			startedAt: textStart,
			endedAt: textEnd,
			live: textRowLive,
			since: textRowLive ? (textStart !== undefined ? textStart : textEnd) : undefined,
			preview: body.replace(/\s+/g, ' ').slice(0, 200),
			body: clip(body),
			images: imagesFromBlocks(blocksOf(node)),
		})
	}

	const shown = []
	const hidden = []
	for (const category of categories) {
		category.errorShort = summarizeReasons(category.reasons)
		// Kinds without a settled call (thinking, context injection, retry, …) have
		// no duration of their own; give the category the span of its rows, and each
		// row the gap it occupied, so Σ is present for every kind that has timing.
		if (category.durationMs === 0) {
			let fromItems = 0
			for (const item of category.items) {
				if (item.live === true) {
					// Live rows must not get a fixed duration, or the renderer would show
					// the frozen number instead of the running one.
					fromItems += 0
					continue
				}
				if (typeof item.startedAt === 'number' && typeof item.endedAt === 'number' && item.endedAt > item.startedAt) {
					const delta = item.endedAt - item.startedAt
					item.duration = formatDuration(delta)
					fromItems += delta
				} else if (typeof item.startedAt === 'number' && item.endedAt === undefined) {
					item.since = item.startedAt
				}
			}
			if (fromItems > 0) category.durationMs = fromItems
			else if (category.firstAt !== undefined && category.lastAt !== undefined && category.lastAt > category.firstAt) {
				category.durationMs = category.lastAt - category.firstAt
			}
		}
		shown.push(category)
		for (const key of category.nodes) hidden.push(key)
	}
	return { categories: shown, hidden: hidden.concat(partHidden), inlineThinkKeys, totals }
}

/** Summary line copy for one Turn. */
function summaryLabel(spec, totals, live, t) {
	const separator = tr(t, 'message.turnProcess.separator', undefined, FALLBACK.separator)
	const toolCalls = (count) => tr(t, count === 1 ? 'message.turnProcess.toolCalls.one' : 'message.turnProcess.toolCalls.other', { count }, FALLBACK.toolCalls)
	const messages = (count) => tr(t, count === 1 ? 'message.turnProcess.messages.one' : 'message.turnProcess.messages.other', { count }, FALLBACK.messages)
	const subagents = (count) => tr(t, count === 1 ? 'message.turnProcess.subagents.one' : 'message.turnProcess.subagents.other', { count }, FALLBACK.subagents)
	const parts = []
	if (live) {
		const running = totals.runningNames.length === 0
			? FALLBACK.thinking
			// Several concurrent calls (parallel subagents, parallel shells) say so.
				: totals.runningNames.join('、') + (totals.running > 1 ? ' ×' + totals.running : '')
		parts.push(running)
		if (totals.calls > 0) parts.push(toolCalls(totals.calls))
	} else {
		if (spec.toolCallCount > 0) parts.push(toolCalls(spec.toolCallCount))
		if (spec.messageCount > 0) parts.push(messages(spec.messageCount))
		if (spec.subagentCount > 0) parts.push(subagents(spec.subagentCount))
		if (parts.length === 0) parts.push(tr(t, 'message.turnProcess.thoughtForAWhile', undefined, FALLBACK.thought))
	}
	return parts.join(separator)
}

/**
 * Row key of one Node part.
 *
 * The Chat flow renders one Node as one row per `groupPart`; only an absent or
 * `response` part keeps the plain Node key, every other part is keyed
 * `JSON.stringify([key, part])`. A reasoning row is therefore not addressable by
 * its Node key at all.
 * @param key - stable Chat Node key.
 * @param part - `groupPart` value.
 * @returns the row's `data-chat-anchor-key` value.
 */
function partKeyOf(key, part) {
	return JSON.stringify([String(key), part])
}

/** Attribute selector for one stable Chat Node key. */
function attributeSelector(key) {
	let escaped = ''
	const text = String(key)
	for (const character of text) {
		if (character === '\\' || character === '"') escaped += '\\' + character
		else escaped += character
	}
	return '[data-chat-anchor-key="' + escaped + '"]'
}

/**
 * Stylesheet body hiding folded rows and inline reasoning.
 *
 * Hidden rows use their stable anchor key. Reasoning gets two guards: the
 * node-scoped rule, and a Turn-scoped fallback in case a reasoning row is
 * composed under a wrapper the node rule cannot see (for example a step row
 * the shipping Chat re-parents).
 * @param hidden - anchor keys of the folded rows.
 * @param inlineThinkKeys - anchor keys of reply rows carrying reasoning.
 * @param turn - owning Turn number, for the scoped fallback.
 * @returns stylesheet text, or null when nothing is folded.
 */
function rulesFor(hidden, inlineThinkKeys, turn) {
	const rules = []
	for (const key of hidden) rules.push(attributeSelector(key) + '{display:none}')
	for (const key of inlineThinkKeys) rules.push(attributeSelector(key) + ' [data-variant="think"]{display:none}')
	if (inlineThinkKeys.length > 0 && typeof turn === 'number') rules.push('[data-chat-turn="' + turn + '"] [data-variant="think"]{display:none}')
	return rules.length === 0 ? null : rules.join('\n')
}

/** One durable image thumbnail, expandable to a full-screen view. */
function Thumb(props) {
	const loadImage = props.loadImage
	const [url, setUrl] = React.useState(() => {
		if (typeof loadImage === 'function' && typeof loadImage.peek === 'function') {
			try {
				const cached = loadImage.peek(props.attachment)
				if (typeof cached === 'string' && cached !== '') return cached
			} catch (error) {
				console.error('aura-cardea: image peek failed', error)
			}
		}
		return null
	})
	const [zoomed, setZoomed] = React.useState(false)
	React.useEffect(() => {
		if (url !== null) return undefined
		if (typeof loadImage !== 'function') return undefined
		let active = true
		let pending = null
		try {
			pending = loadImage(props.attachment)
		} catch (error) {
			console.error('aura-cardea: image load failed', error)
			return undefined
		}
		if (pending !== null && typeof pending.then === 'function') {
			pending.then((value) => {
				if (active && typeof value === 'string' && value !== '') setUrl(value)
			}, (error) => {
				console.error('aura-cardea: image load failed', error)
			})
		}
		return () => {
			active = false
		}
	}, [url, loadImage, props.attachment])
	if (url === null) return React.createElement('span', { className: 'dcg-thumb-pending' }, '图片加载中…')
	const label = props.name === '' ? '图片' : props.name
	const thumb = React.createElement('img', {
		className: 'dcg-thumb',
		src: url,
		alt: label,
		title: '双击放大',
		onDoubleClick: () => setZoomed(true),
	})
	if (!zoomed) return thumb
	const zoom = React.createElement('div', {
		className: 'dcg-zoom',
		role: 'presentation',
		onClick: () => setZoomed(false),
		onDoubleClick: () => setZoomed(false),
	},
		React.createElement('button', {
			type: 'button',
			className: 'dcg-zoom-close',
			onClick: (event) => {
				event.stopPropagation()
				setZoomed(false)
			},
			'aria-label': '关闭',
		}, '×'),
		React.createElement('img', {
			className: 'dcg-zoom-img',
			src: url,
			alt: label,
			onClick: (event) => event.stopPropagation(),
			onDoubleClick: (event) => {
				event.stopPropagation()
				setZoomed(false)
			},
		}),
		React.createElement('span', { className: 'dcg-zoom-hint' }, '点击空白处或双击图片关闭'),
	)
	return React.createElement(React.Fragment, null, thumb, zoom)
}

/** One call (or reasoning/context entry) inside an expanded category. */
function ItemRow(props) {
	const item = props.item
	const [open, setOpen] = React.useState(false)
	const hasBody = typeof item.body === 'string' && item.body.trim() !== ''
	const expanded = hasBody && open
	const properties = {
		type: 'button',
		className: 'dcg-item',
		'data-open': expanded ? '' : undefined,
		'data-running': item.state === 'running' ? '' : undefined,
		'data-age': item.state === 'running' ? runningAge(item.since) : undefined,
	}
	if (hasBody) {
		properties.onClick = () => setOpen((value) => !value)
		properties['aria-expanded'] = expanded
	} else {
		properties['data-static'] = ''
	}
	let mark = React.createElement('span', { className: 'dcg-item-mark', 'data-state': 'text', 'aria-hidden': 'true' }, '·')
	let time = ''
	const clock = formatClock(item.startedAt)
	if (item.type === 'tool') {
	mark = React.createElement('span', { className: 'dcg-item-mark', 'data-state': item.state, 'aria-hidden': 'true' }, item.state === 'running' ? '' : item.state === 'ok' ? '✓' : item.state === 'unknown' ? '?' : '✗')
	// A settled row reports its duration; a live one reports elapsed time, recomputed
	// on every re-render. `duration` is often absent on non-Tool rows, so the test is
	// "is it a non-empty string", not "is it not empty string" — the old check let
	// `undefined` win and the live clock never appeared.
	// No wording: a live row shows the number and nothing else. "已运行" told the
	// reader what the row already looks like it is doing.
	time =
		typeof item.duration === 'string' && item.duration !== ''
			? item.duration
			: typeof item.since === 'number'
				? formatDuration(Date.now() - item.since, true)
				: ''
	}
	const thumbs = []
	const images = Array.isArray(item.images) ? item.images : []
	for (let index = 0; index < images.length; index += 1) {
		thumbs.push(React.createElement(Thumb, {
			key: 'image:' + index,
			attachment: images[index].attachment,
			name: images[index].name,
			loadImage: props.loadImage,
		}))
	}
	return React.createElement(React.Fragment, null,
		React.createElement('button', properties,
			mark,
			// The Turn's own process order, so grouping by kind stays readable across
			// categories; a timeline view would only re-sort the same numbers.
			typeof item.ordinal === 'number' ? React.createElement('span', { className: 'dcg-item-ord' }, '#' + item.ordinal) : null,
			item.state === 'running'
				? React.createElement(
						'span',
						{ className: 'dcg-item-name dcg-item-name-live' },
						Array.from(String(item.name)).map((character, index) =>
							React.createElement('i', { key: index, style: { animationDelay: index * 300 + 'ms' } }, character),
						),
					)
				: React.createElement('span', { className: 'dcg-item-name' }, item.name),
			item.exitLabel === undefined || item.exitLabel === '' ? null : React.createElement('span', { className: 'dcg-item-exit', title: '命令退出状态' }, item.exitLabel),
			item.preview === undefined || item.preview === null || item.preview === '' ? null : React.createElement('span', { className: 'dcg-item-text' }, item.preview),
			// Clock position first, then how long it took: grouping by kind loses the
			// interleaving between categories, so each row carries its own time.
			clock === '' ? null : React.createElement('span', { className: 'dcg-item-clock', title: '调用时间' }, clock),
			time === '' ? null : React.createElement('span', { className: 'dcg-item-time' }, time),
			hasBody ? React.createElement('span', { className: 'dcg-item-chevron', 'aria-hidden': 'true' }, expanded ? '⌃' : '⌄') : null,
		),
		thumbs.length === 0 ? null : React.createElement('div', { className: 'dcg-thumbs' }, thumbs),
		expanded ? React.createElement('div', { className: 'dcg-body' }, item.body) : null,
	)
}

/** Expanded item list of one category, capped unless the reader asks for all. */
function CategoryBody(props) {
	const [showAll, setShowAll] = React.useState(false)
	const items = Array.isArray(props.group.items) ? props.group.items : []
	const visible = showAll || items.length <= ITEM_LIMIT ? items : items.slice(0, ITEM_LIMIT)
	const rows = []
	for (const item of visible) {
		rows.push(React.createElement(ItemRow, { key: item.key, item, loadImage: props.loadImage }))
	}
	const hiddenCount = items.length - visible.length
	if (hiddenCount > 0) {
		rows.push(React.createElement('button', {
			key: ':more',
			type: 'button',
			className: 'dcg-more',
			onClick: () => setShowAll(true),
		}, '还有 ' + hiddenCount + ' 条'))
	}
	return React.createElement('div', { className: 'dcg-items' }, rows)
}

/** One category header: label, count, stats, total duration, running marker. */
function CategoryRow(props) {
	const group = props.group
	const open = props.open
	// The category total ticks too while its row is the live one. `runningSince` is
	// the fallback: a category can be running without ever having carried `liveSince`
	// (that gap is why the fold showed a frozen total).
	const liveStart =
		typeof group.liveSince === 'number'
			? group.liveSince
			: group.running > 0 && typeof group.runningSince === 'number'
				? group.runningSince
				: undefined
	const liveTail = typeof liveStart === 'number' ? Math.max(0, Date.now() - liveStart) : 0
	const duration = formatDuration(group.durationMs + liveTail)
	return React.createElement('button', {
		type: 'button',
		className: 'dcg-cat',
		'data-open': open ? '' : undefined,
		'data-running': group.running > 0 ? '' : undefined,
		'data-age': group.running > 0 ? runningAge(group.runningSince) : undefined,
		'data-category': group.key,
		'aria-expanded': open,
		onClick: props.onToggle,
	},
		chevron(open),
		// The motion lives in the word itself: each character is pressed in sequence,
		// like a hand moving across keys. No separate indicator — the label IS the signal.
		group.running > 0
			? React.createElement(
					'span',
					{ className: 'dcg-cat-label dcg-cat-label-live' },
					Array.from(String(group.label)).map((character, index) =>
						React.createElement('i', { key: index, style: { animationDelay: index * 300 + 'ms' } }, character),
					),
				)
			: React.createElement('span', { className: 'dcg-cat-label' }, group.label),
		React.createElement('span', { className: 'dcg-cat-count' }, '×' + group.count),
		group.ok > 0 ? React.createElement('span', { className: 'dcg-stats' }, React.createElement('span', { className: 'dcg-ok' }, '✓' + group.ok)) : null,
		group.failed > 0 ? React.createElement('span', { className: 'dcg-stats' }, React.createElement('span', { className: 'dcg-fail' }, '✗' + group.failed)) : null,
		group.errorShort === '' ? null : React.createElement('span', { className: 'dcg-cat-error', title: reasonTitle(group.reasons) }, group.errorShort),
	duration === '' ? null : React.createElement('span', {
		className: 'dcg-cat-duration',
		// Hovering the sum tells the reader where this kind sat in the Turn.
		title: typeof group.firstAt === 'number' && typeof group.lastAt === 'number'
			? formatClock(group.firstAt) + ' → ' + formatClock(group.lastAt)
			: undefined,
	}, 'Σ ' + duration),
	// The fast clock stays at the end: the Σ is the settled total above it, this is
	// the row saying it is still working, with the millisecond visible.
	liveTail > 0
		? React.createElement('span', { className: 'dcg-cat-live-clock', title: '本类正在运行的时长' }, formatDuration(liveTail, true))
		: null,
)
}

/**
 * The `cardeaFold` display switch.
 *
 * Read through the AuraFolio preference service on every render, and re-read on
 * every store change, so flipping the switch in Settings reaches every mounted
 * Turn without a reload. A page without the service (an older core) keeps
 * folding, exactly as before the feature registry existed.
 * @param ctx - owning Cordis context (the `aurafolio` service rides on it).
 * @returns whether intermediate rows should be folded.
 */
function useCardeaFold(ctx) {
	const service = () => {
		try {
			const aurafolio = ctx !== undefined && ctx !== null && typeof ctx.get === 'function' ? ctx.get('aurafolio') : undefined
			return aurafolio !== null && aurafolio !== undefined ? aurafolio : null
		} catch (_service) {
			return null
		}
	}
	const read = () => {
		try {
			const aurafolio = service()
			const prefs = aurafolio !== null ? aurafolio.prefs : null
			if (prefs && typeof prefs.get === 'function') return prefs.get().cardeaFold !== false
		} catch (_prefs) {
			/* a broken preference read must not remove the fold */
		}
		return true
	}
	const [fold, setFold] = React.useState(read)
	React.useEffect(() => {
		// Read once more before subscribing: a flip between the render and this
		// effect would otherwise be missed until the next change.
		setFold(read())
		let prefs = null
		try {
			const aurafolio = service()
			prefs = aurafolio !== null ? aurafolio.prefs : null
		} catch (_prefs) {
			prefs = null
		}
		if (prefs === null || typeof prefs.subscribe !== 'function') return undefined
		return prefs.subscribe(() => setFold(read()))
	}, [ctx])
	return fold
}

/**
 * Keyed `conversation.chat.node` renderer for `turn-process`.
 *
 * Renders the summary line plus one row per process category, and hides the
 * folded rows through a private stylesheet keyed on their anchor attribute.
 */
function TurnStatusView(props) {
	const spec = dataOf(props.node)
	const turnProcess = props.turnProcess
	const useChat = props.useChat
	const order = typeof useChat === 'function' ? useChat((snapshot) => snapshot.order) : undefined
	const store = typeof useChat === 'function' ? useChat((snapshot) => snapshot.nodes) : undefined
	const [expanded, setExpanded] = React.useState({})
	// Hooks must run in the same order on every render, so both live above the
	// null-spec guard. A quiet Turn (one long command, one slow subagent) emits no
	// events, so elapsed time and the age ramp would freeze without this tick.
	const [, setTick] = React.useState(0)
	const liveRef = React.useRef(false)
	const liveNow = React.useRef(null)
	// A visible second counter must tick every second, not every fifteen: the old
	// interval only moved running Tool calls, so a thinking/context row sat still
	// until the next record landed. Idle folded Turns keep the slow beat.
	React.useEffect(() => {
		// Frame-synced while live. A 1ms timer is not a thing a browser gives you
		// (nested timers clamp to ~4ms) and the panel repaints at the display's rate
		// anyway, so the honest maximum is "once per frame": the millisecond digit
		// changes every frame, which is what "racing" looks like. Idle Turns cost
		// nothing because the loop only bumps state while something is live.
		let raf = 0
		let last = 0
		const loop = (stamp) => {
			raf = requestAnimationFrame(loop)
			if (!liveRef.current) return
			if (stamp - last < 15) return
			last = stamp
			liveNow.current = Date.now()
			setTick((value) => value + 1)
		}
		raf = requestAnimationFrame(loop)
		return () => cancelAnimationFrame(raf)
	}, [])
	if (spec === null) return null
	const closed = turnClosedOf(props.node)
	// Two passes, because liveness needs the first one's verdict: the collection
	// itself must not be asked whether it is live before that is known (that was the
	// bug — a stale `unknown` turned the clocks off entirely). The first pass is
	// cheap; the second only runs when something is actually live.
	// Streaming reasoning is a direct signal, not an inference: `partial` is the
	// in-progress assistant output of this Turn, and a `reasoning` block inside it
	// means the model is thinking *right now*.
	const partial = typeof useChat === 'function' ? useChat((snapshot) => (snapshot && snapshot.legacy ? snapshot.legacy.partial : null)) : null
	const streamingReasoning =
		partial !== null &&
		partial !== undefined &&
		partial.turn === spec.turn &&
		Array.isArray(partial.blocks) &&
		partial.blocks.some((block) => block && block.kind === 'reasoning' && typeof block.text === 'string' && block.text !== '')
	const collectedBase = collectProcess(spec, order, store, props.t, false, streamingReasoning)
	// Running is decided by evidence, not by one status field: an unsettled Tool call
	// is live, otherwise a Turn whose location is not provably closed is live.
	// `foldable` used to gate this too — it is presentation (a compact fold), not
	// activity, and a running Turn can be foldable: gating on it froze the keys and
	// clocks of live Turns while their Tool rows still counted as running.
	const live = collectedBase.totals.running > 0 || closed !== true
	const collected = live ? collectProcess(spec, order, store, props.t, true, streamingReasoning) : collectedBase
	const hasLiveText =
		collected.categories.length > 0 &&
		collected.categories.some((category) =>
			Array.isArray(category.items) &&
			category.items.some(
				(item) =>
					(typeof item.duration !== 'string' || item.duration === '') &&
					typeof item.since === 'number',
			),
		)
	liveRef.current = collected.totals.running > 0 || hasLiveText
	const groups = collected.categories
	// A closed Turn with nothing to fold still gets its summary row. Returning null
	// here removed the shipped "Turn finished" line for every plain answer, because
	// this component replaces the keyed `turn-process` view and the slot has no
	// fallback — the row is not layered, it is replaced.
	const toggleGroup = (key) => {
		setExpanded((current) => {
			const next = {}
			for (const currentKey of Object.keys(current)) next[currentKey] = current[currentKey]
			next[key] = current[key] !== true
			return next
		})
	}
	const allExpanded = groups.length > 0 && groups.every((group) => expanded[group.key] === true)
	const toggleAll = () => {
		if (allExpanded) {
			setExpanded({})
			return
		}
		const next = {}
		for (const group of groups) next[group.key] = true
		setExpanded(next)
	}
	const rules = rulesFor(collected.hidden, collected.inlineThinkKeys, spec.turn)
	const children = [
		React.createElement('button', {
			key: 'summary',
			type: 'button',
			className: 'dcg-proc',
			'data-open': allExpanded ? '' : undefined,
			'data-turn-status': live ? (collected.totals.running > 0 ? 'running' : 'idle') : 'done',
			'data-dcg-turn': String(spec.turn),
			'data-dcg-build': BUILD,
			'aria-expanded': allExpanded,
			onClick: groups.length === 0 ? undefined : toggleAll,
		},
			React.createElement('span', { className: 'dcg-proc-dot', 'aria-hidden': 'true' }),
			React.createElement('span', { className: 'dcg-proc-label' }, summaryLabel(spec, collected.totals, live, props.t)),
			collected.totals.ok > 0 ? React.createElement('span', { className: 'dcg-stats' }, React.createElement('span', { className: 'dcg-ok' }, '✓' + collected.totals.ok)) : null,
			collected.totals.failed > 0 ? React.createElement('span', { className: 'dcg-stats' }, React.createElement('span', { className: 'dcg-fail' }, '✗' + collected.totals.failed)) : null,
			groups.length === 0 ? null : chevron(allExpanded),
		),
	]
	if (groups.length > 0) {
		const rows = []
		for (const group of groups) {
			const open = expanded[group.key] === true
			rows.push(React.createElement(CategoryRow, {
				key: group.key,
				group,
				open,
				onToggle: () => toggleGroup(group.key),
			}))
			if (open) {
				rows.push(React.createElement(CategoryBody, {
					key: group.key + ':items',
					group,
					loadImage: props.loadImage,
				}))
			}
		}
		children.push(React.createElement('div', { key: 'categories', className: 'dcg-cats' }, rows))
	}
	if (rules !== null) children.push(React.createElement('style', { key: 'rules' }, rules))
	return React.createElement(React.Fragment, null, children)
}

/**
 * Build the `turn-process` renderer around the `cardeaFold` switch.
 *
 * Off cannot mean "return null and let the Host render its own node": in DSH
 * 0.2.2 the shipped `turn-process` view is itself a keyed registration, so this
 * renderer *replaces* it — a null would only blank the summary row while the
 * Host's own Turn fold kept every intermediate row hidden. Off therefore forces
 * the Turn open through the owner state the slot hands the renderer
 * (`turnProcess.setOpen`), and renders neither the fold nor its hide rules; the
 * Host then paints the original tool / reasoning / context / retry rows.
 * @param ctx - owning Cordis context (for `aurafolio.prefs`).
 * @returns the `conversation.chat.node` keyed renderer for `turn-process`.
 */
function createTurnStatusView(ctx) {
	return function CardeaTurnStatus(props) {
		const fold = useCardeaFold(ctx)
		const turnProcess = props.turnProcess
		React.useEffect(() => {
			if (fold) return
			if (turnProcess === undefined || turnProcess === null) return
			if (turnProcess.open !== false || typeof turnProcess.setOpen !== 'function') return
			try {
				turnProcess.setOpen(true)
			} catch (error) {
				console.warn('aura-cardea: could not unfold Turn; intermediate rows stay folded', error)
			}
		}, [fold, turnProcess])
		if (!fold) return null
		return React.createElement(TurnStatusView, props)
	}
}

/**
 * P19 — assistant answers arrive as whole Markdown blocks, not as a token
 * stream.
 *
 * The Host still owns and renders the answer (`assistant-step` / `response`);
 * this bundle only watches it. Each top-level Markdown block is tagged once,
 * when that element first appears, and the class carries a one-shot fade/rise
 * from the stylesheet. Nothing is wrapped, hidden, resized, reordered or
 * replaced: from the first frame the block is in the layout, selectable and
 * findable. After the animation the class is inert.
 *
 * `BLOCK_REVEAL` is the single place to follow a Host DOM rename. Every failure
 * path below leaves the Host DOM exactly as it rendered it.
 */
const BLOCK_REVEAL = {
	/** Stable main area; it outlives the per-session body replacement. */
	anchor: '[data-slot="main"]',
	/** Conversation body; replaced when the Session changes, so watched for arming. */
	host: '[data-conversation-content]',
	/** The reply half of an assistant step; reasoning rows are not prose. */
	seat: '[data-chat-flow-kind="assistant-step"][data-chat-group-part="response"]',
	/** Tags a Markdown body can emit as a top-level block. */
	blocks: 'p,h1,h2,h3,h4,pre,ul,ol,blockquote,table,hr',
	/** One-shot marker class; the animation lives in the stylesheet above. */
	className: 'auraf-block-in',
}

/** The AuraFolio motion choice; an unavailable store means "motion on". */
function blockMotionOn(ctx) {
	try {
		const prefs = ctx.aurafolio && ctx.aurafolio.prefs
		if (prefs && typeof prefs.get === 'function') return prefs.get().motion !== false
	} catch (_prefs) {
		/* a broken preference read must not remove the answer from the page */
	}
	return true
}

/**
 * Tag assistant Markdown blocks once, as the Host inserts them.
 * @param ctx - owning Cordis context (for `aurafolio.prefs`).
 * @returns a disposer that detaches the observers.
 */
function startBlockReveal(ctx) {
	const tagged = new WeakSet()
	let observer = null
	let host = null
	let anchorObserver = null
	let watchedAnchor = null
	let disposed = false

	const tag = (block) => {
		if (disposed || tagged.has(block) || block.isConnected !== true) return
		const seat = block.closest(BLOCK_REVEAL.seat)
		if (seat === null) return
		// Top-level only: a <p> inside a <ul>/<blockquote>/<table> rides its
		// container's animation instead of fading in separately.
		let parent = block.parentElement
		while (parent !== null && parent !== seat) {
			if (parent.matches(BLOCK_REVEAL.blocks)) return
			parent = parent.parentElement
		}
		if (parent !== seat) return
		tagged.add(block)
		if (!blockMotionOn(ctx)) return
		block.classList.add(BLOCK_REVEAL.className)
	}

	const consider = (node) => {
		if (node.nodeType !== 1) return
		if (node.matches(BLOCK_REVEAL.blocks)) {
			// Nested blocks belong to this one; the whole subtree moves together.
			tag(node)
			return
		}
		for (const block of node.querySelectorAll(BLOCK_REVEAL.blocks)) tag(block)
	}

	/** Keep a lifecycle watcher on the stable main area, not on the Session body. */
	function watchAnchor() {
		if (disposed) return
		const next = document.querySelector(BLOCK_REVEAL.anchor) || document.documentElement
		if (next === watchedAnchor && anchorObserver !== null) return
		if (anchorObserver !== null) anchorObserver.disconnect()
		watchedAnchor = next
		anchorObserver = new MutationObserver(() => {
			if (disposed) return
			if (host === null || host.isConnected !== true) attach()
		})
		if (next !== null) anchorObserver.observe(next, { childList: true, subtree: true })
	}

	/** Scan a freshly mounted body and follow the blocks the Host appends. */
	function attach() {
		if (disposed) return true
		const next = document.querySelector(BLOCK_REVEAL.host)
		if (next === null) return false
		if (next === host && observer !== null) return true
		if (observer !== null) observer.disconnect()
		host = next
		observer = new MutationObserver((records) => {
			for (const record of records) {
				for (const node of record.addedNodes) consider(node)
			}
		})
		observer.observe(host, { childList: true, subtree: true })
		for (const block of host.querySelectorAll(BLOCK_REVEAL.blocks)) tag(block)
		watchAnchor()
		return true
	}

	function detach() {
		if (observer !== null) {
			observer.disconnect()
			observer = null
		}
		if (anchorObserver !== null) {
			anchorObserver.disconnect()
			anchorObserver = null
		}
		watchedAnchor = null
		host = null
	}

	try {
		// The body can mount after this plugin (fresh page) and is replaced on
		// every Session switch; the anchor watcher arms whichever body exists.
		watchAnchor()
		attach()
	} catch (error) {
		console.warn('aura-cardea: block reveal observer failed to start (answer untouched)', error)
		detach()
	}

	return () => {
		disposed = true
		detach()
		// The class is left in place on purpose: it no longer animates and holds
		// no geometry, so removing it would only create a visible sweep.
	}
}

/**
 * Mount the client half: own the stylesheet and take the `turn-process` cell.
 * @param ctx - owning Cordis context.
 */
function apply(ctx) {
	ctx.effect(() => {
		const tag = document.createElement('style')
		tag.dataset.plugin = 'aura-cardea'
		tag.textContent = CSS
		document.head.appendChild(tag)
		return () => {
			if (tag.parentNode !== null) tag.parentNode.removeChild(tag)
		}
	}, 'aura-cardea: stylesheet')

	// The feature registry and the P19 gate live on the `aurafolio` service.
	// Inject it instead of assuming it: a page loaded without AuraFolio core still
	// gets the fold and its stylesheet, exactly as before.
	ctx.inject(['aurafolio'], (scoped) => {
		// Declare both display features so the AuraFolio settings page lists them.
		// A missing registry (older core) is not fatal: both then behave as before.
		try {
			const features = scoped.aurafolio && scoped.aurafolio.features
			if (features && typeof features.register === 'function') {
				features.register({ id: 'cardeaFold', label: '折叠中间态', hint: '把工具调用/思考/注入折成一行', default: true })
				// P19: the observer below is gated on this switch, not the other way round.
				features.register({ id: 'cardeaBlocks', label: '正文整块浮现', hint: 'assistant 回答按段落淡入，不再逐字刷出（重载后生效）', default: true })
			}
		} catch (error) {
			console.warn('aura-cardea: feature registration failed', error)
		}

		// Consume the P19 switch before doing anything: off means no observer, so
		// the Host page is not even watched. The switch is read once per page load,
		// so a flip takes effect on the next reload (as the hint says).
		scoped.effect(() => {
			let enabled = true
			try {
				const prefs = scoped.aurafolio && scoped.aurafolio.prefs
				if (prefs && typeof prefs.get === 'function') enabled = prefs.get().cardeaBlocks !== false
			} catch (error) {
				console.warn('aura-cardea: could not read cardeaBlocks; block reveal stays on', error)
			}
			if (!enabled) {
				console.info('aura-cardea ' + BUILD + ': cardeaBlocks off, block reveal not started')
				return
			}
			return startBlockReveal(scoped)
		}, 'aura-cardea: block reveal')
	})

	console.info('aura-cardea ' + BUILD + ' loaded (apply ran)')
	// DSH 0.2.2 registers its own keyed `turn-process` view at priority 0. A second
	// entry at that priority is rejected, and returning null would not fall back to
	// the shipped view — a keyed slot is replaced, not layered. Shadow it at a
	// lower priority: the slot contract renders the lowest entry.
	const TurnStatus = createTurnStatusView(ctx)
	ctx.inject(['slots'], (slotted) => {
		try {
			slotted.slots.inject('conversation.chat.node', () => slotted.slots.register({ name: 'conversation.chat.node', key: 'turn-process', locale: 'chat', priority: -1 }, TurnStatus))
		} catch (error) {
			console.error('aura-cardea: locale-bound registration failed, retrying without a locale', error)
			slotted.slots.inject('conversation.chat.node', () => slotted.slots.register({ name: 'conversation.chat.node', key: 'turn-process', priority: -1 }, TurnStatus))
		}
	})
}

		exports.apply = apply
		return module.exports
	},
})
