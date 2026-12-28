/**
 * `aura-cardea` — browser half.
 *
 * Replaces the Chat `turn-process` node renderer with a per-kind ledger of one
 * turn's intermediate rows. The header reports the official Turn duration,
 * counts and the Cardea success/failure receipt; every category row (one per
 * tool name, plus 思考 / 上下文注入 / 重试 …, with program subcalls walked into
 * their own categories) expands its own items inline. The whole-turn fold is the
 * owner's `turnProcess.open`, so the product's completion / next-input timing
 * still decides when the ledger is closed.
 *
 * The renderer also reads DSH 0.3's `usePresentation`: verbose mode
 * (`foldCompletedTurns: false` / `programCallsOpen: true`) yields every
 * process row and program-call tree to the shipped views. In that pass-through the header remains as a read-only receipt and
 * no hide rules are emitted.
 *
 * Everything the renderer needs comes from standard/owner slot props:
 * `useChat` for the ordered node set, `turnProcess` for the shipped fold state,
 * `usePresentation` for work-details policy, `loadImage` for durable image
 * thumbnails. Folded rows are hidden by a document-scoped stylesheet keyed on
 * each row's stable `data-chat-anchor-key`; no shipped renderer is reimplemented
 * and nothing is unmounted.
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
const BUILD = '2026-12-27T23:31'

const BODY_LIMIT = 4000
const ITEM_LIMIT = 25
const ARG_KEYS = ['command', 'path', 'file_path', 'filePath', 'pattern', 'query', 'url', 'description', 'prompt', 'name', 'text']

/**
 * Mask credentials inherited from upstream process/error text before display.
 * Mirrors the Host ledger's header/secret rules while preserving line breaks
 * so command output and compaction summaries stay readable.
 */
function sanitizeDisplayText(value, max = BODY_LIMIT) {
	if (value === undefined || value === null) return ''
	const lines = String(value)
		.replace(/\r\n?/g, '\n')
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ')
		.split('\n')
	const sensitiveHeader = /\b((?:proxy-)?authorization|set-cookie|cookie)["']?\s*[:=]/i
	for (let index = 0; index < lines.length; index += 1) {
		const match = sensitiveHeader.exec(lines[index])
		if (match === null) continue
		lines[index] = `${lines[index].slice(0, match.index)}${match[1]}: [已隐藏]`
		let continuation = index + 1
		while (continuation < lines.length && /^[ \t]+/.test(lines[continuation])) {
			lines[continuation] = '[已隐藏]'
			continuation += 1
		}
		index = continuation - 1
	}
	return lines.map((line) => line
		.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/-]+=*/gi, '$1 [已隐藏]')
		.replace(/((?:api[_-]?key|access[_-]?key(?:[_-]?id)?|secret[_-]?key|aws[_-]?secret[_-]?access[_-]?key|client[_-]?secret|token|secret|password|passwd|session[_-]?id)["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;]+)/gi, '$1[已隐藏]')
		.replace(/\bsk-[A-Za-z0-9_-]{6,}/g, '[已隐藏]'))
		.join('\n')
		.slice(0, max)
}

const CSS = [
	// Cardea owns the presentation, not the theme: every color, font and motion
	// control below is a host token. The only literals left are image shadows.
	'.dcg-chevron{flex:none;width:16px;height:16px;margin-left:6px;color:var(--dsw-alias-label-tertiary);transition:transform .12s ease;transform:rotate(0)}',
	'.dcg-proc[data-open] .dcg-chevron,.dcg-cat[data-open] .dcg-chevron{transform:rotate(90deg)}',
	'.dcg-proc[data-open] .dcg-chevron,.dcg-cat[data-open] .dcg-chevron{transition-duration:.12s}',
	'.dcg-proc{box-sizing:border-box;display:flex;align-items:center;width:100%;min-width:0;height:calc(33px + var(--dsh-content-font-delta,0px));margin:0;padding:0 0 8px;border:0;border-bottom:.5px solid var(--dsw-alias-border-l2);background:none;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:var(--dsh-content-font-size,14px);line-height:calc(24px + var(--dsh-content-font-delta,0px));text-align:left}',
	'button.dcg-proc{cursor:pointer}',
	'button.dcg-proc:hover{color:var(--dsw-alias-label-secondary)}',
	'button.dcg-proc:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;border-radius:var(--dsw-radius-sm,6px)}',
	'.dcg-proc-mark{flex:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;margin-right:8px;color:var(--dsw-alias-label-caption)}',
	'.dcg-proc[data-turn-status="running"] .dcg-proc-mark{color:var(--dsw-alias-brand-primary)}',
	'.dcg-proc-label{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:6px;overflow:hidden;white-space:nowrap}',
	'.dcg-proc-headline{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
	'.dcg-proc-label[data-live] .dcg-proc-headline{font-weight:500}',
	'.dcg-proc-counts{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-caption);font-size:var(--dsh-content-font-size-secondary,13px)}',
	'.dcg-proc-duration{flex:none;font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:.92em;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary)}',
	'.dcg-proc-stats{flex:none;display:flex;align-items:center;gap:6px;margin-left:10px;font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:var(--dsh-content-font-size-secondary,13px);font-variant-numeric:tabular-nums}',
	'.dcg-bulk{display:flex;align-items:center;justify-content:flex-end;gap:2px;margin:4px 0 0;padding:0}',
	'.dcg-bulk-btn{box-sizing:border-box;height:22px;margin:0;padding:0 7px;border:0;border-radius:var(--dsw-radius-sm,6px);background:none;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:var(--dsh-content-font-size-secondary,13px);line-height:22px;text-align:center;cursor:pointer}',
	'.dcg-bulk-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
	'.dcg-bulk-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
	'.dcg-bulk-btn:disabled{opacity:.42;cursor:default}',
	'.dcg-live-dot{display:inline-block;flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary);animation:dcg-breathe 1.8s ease-in-out infinite}',
	'@keyframes dcg-breathe{0%,100%{opacity:.3}50%{opacity:1}}',
	'.dcg-cats{display:flex;flex-direction:column;gap:1px;margin:6px 0 8px;padding:0 0 0 14px;position:relative}',
	'.dcg-cats::before{content:"";position:absolute;left:4px;top:4px;bottom:4px;width:1px;background:var(--dsw-alias-border-l2)}',
	'.dcg-cat{box-sizing:border-box;display:flex;align-items:center;gap:5px;width:100%;min-width:0;height:26px;margin:0;padding:0 6px;border:0;border-radius:var(--dsw-radius-sm,6px);background:none;color:var(--dsw-alias-label-secondary);font:inherit;font-size:var(--dsh-content-font-size-secondary,13px);line-height:26px;text-align:left;cursor:pointer;overflow:hidden}',
	'.dcg-cat:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
	'.dcg-cat:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
	'.dcg-cat[data-running]{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 6%,transparent)}',
	'.dcg-cat .dcg-chevron{width:14px;height:14px;margin:0 1px 0 0}',
	'.dcg-cat-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
	'.dcg-cat-count{flex:none;font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary)}',
	'.dcg-cat-order{flex:none;font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-caption)}',
	'.dcg-cat-error{flex:0 1 auto;min-width:0;max-width:30%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-state-error-primary);font-size:var(--dsh-content-font-size-secondary,13px);opacity:.9}',
	'.dcg-cat-duration{flex:none;min-width:8ch;text-align:right;font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-caption)}',
	'.dcg-cat-duration[data-timing="running"]{color:var(--dsw-alias-label-tertiary)}',
	'.dcg-stats{display:inline-flex;align-items:center;gap:4px;flex:none;font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);font-variant-numeric:tabular-nums}',
	'.dcg-ok{color:var(--dsw-alias-state-success-primary)}',
	'.dcg-fail{color:var(--dsw-alias-state-error-primary)}',
	'.dcg-items{display:flex;flex-direction:column;gap:1px;margin:1px 0 4px 14px;padding-left:8px;border-left:.5px solid var(--dsw-alias-border-l2)}',
	'.dcg-item{box-sizing:border-box;display:flex;align-items:center;gap:6px;width:100%;min-width:0;height:24px;margin:0;padding:0 4px;border:0;border-radius:4px;background:none;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:var(--dsh-content-font-size-secondary,13px);line-height:24px;text-align:left;cursor:pointer;overflow:hidden}',
	'.dcg-item:not([data-static]):hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}',
	'.dcg-item:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
	'.dcg-item[data-static]{cursor:default}',
	'.dcg-item-mark{flex:none;display:inline-flex;align-items:center;justify-content:center;width:10px;height:10px;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 2px);line-height:10px;color:var(--dsw-alias-label-caption)}',
	'.dcg-item-mark[data-state="ok"]{color:var(--dsw-alias-state-success-primary)}',
	'.dcg-item-mark[data-state="error"]{color:var(--dsw-alias-state-error-primary)}',
	'.dcg-item-mark[data-state="running"]{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary);animation:dcg-breathe 1.8s ease-in-out infinite}',
	'.dcg-item-ord{flex:none;min-width:16px;color:var(--dsw-alias-label-caption);font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);font-variant-numeric:tabular-nums}',
	'.dcg-item-depth{flex:none;color:var(--dsw-alias-label-caption);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 2px)}',
	'.dcg-item-name{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}',
	'.dcg-item[data-running] .dcg-item-name{color:var(--dsw-alias-brand-primary)}',
	'.dcg-item-program{flex:none;color:var(--dsw-alias-label-caption);font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px)}',
	'.dcg-item-exit{flex:none;padding:0 4px;border-radius:3px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent);color:var(--dsw-alias-state-error-primary);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:16px;font-variant-numeric:tabular-nums}',
	'.dcg-item-text{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
	'.dcg-item-clock,.dcg-item-time{flex:none;color:var(--dsw-alias-label-caption);font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);font-variant-numeric:tabular-nums}',
	'.dcg-item-chevron{flex:none;color:var(--dsw-alias-label-caption);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 2px)}',
	'.dcg-thumbs{display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 6px 22px}',
	'.dcg-thumb{display:block;max-width:120px;max-height:90px;border-radius:var(--dsw-radius-sm,6px);object-fit:cover;cursor:zoom-in}',
	'.dcg-thumb-pending{width:72px;height:54px;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-3)}',
	'.dcg-thumb-failed{display:inline-flex;width:auto;height:auto;align-items:center;gap:6px;padding:4px 7px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px}',
	'.dcg-thumb-retry,.dcg-thumb:focus-visible,.dcg-zoom-close:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#1e5b78);outline-offset:2px}',
	'.dcg-thumb-retry{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm,6px);padding:2px 7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);cursor:pointer}',
	'.dcg-body{margin:2px 0 6px 22px;padding:8px 10px;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:var(--dsh-content-font-size-secondary,13px);line-height:1.55;white-space:pre-wrap;word-break:break-word;overflow:auto;max-height:320px}',
	'.dcg-more{align-self:flex-start;margin:2px 0;padding:0;border:0;background:none;color:var(--dsw-alias-brand-primary);font:inherit;font-size:var(--dsh-content-font-size-secondary,13px);cursor:pointer}',
	'.dcg-more:hover{text-decoration:underline}',
	'.dcg-more:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;border-radius:3px}',
	'.dcg-zoom{position:fixed;inset:0;z-index:1000;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;background:color-mix(in srgb,var(--dsw-alias-bg-base) 82%,transparent);backdrop-filter:blur(6px)}',
	'.dcg-zoom-img{max-width:92vw;max-height:82vh;border-radius:var(--dsw-radius-sm,6px);box-shadow:0 12px 40px rgba(0,0,0,.28);cursor:zoom-out}',
	'.dcg-zoom-close{position:absolute;top:16px;right:20px;width:32px;height:32px;border:0;border-radius:50%;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font-size:20px;line-height:1;cursor:pointer}',
	'.dcg-zoom-close:hover{background:var(--dsw-alias-interactive-bg-hover)}',
	'.dcg-zoom-hint{color:var(--dsw-alias-label-tertiary);font-size:var(--dsh-content-font-size-secondary,13px)}',
	'[data-cardea-motion="off"] .dcg-live-dot,[data-cardea-motion="off"] .dcg-item-mark{animation:none;opacity:.85}',
	'[data-cardea-motion="off"] .dcg-chevron{transition:none}',
	'@media (prefers-reduced-motion:reduce){.dcg-live-dot,.dcg-item-mark{animation:none}.dcg-chevron{transition:none}}',
	'[data-chat-flow-kind="turn-process"][data-turn-process-hidden]{display:block!important;content-visibility:visible!important}',
	// DSH 0.4 marks the live turn-process seat as an empty row and gives it
	// height:0 because the shipped header waits for the Turn to close. Cardea
	// still renders its live receipt there, so restore the row's content height
	// and the spacing DSH normally gives a visible turn-process row.
	'[data-chat-flow-kind="turn-process"][data-chat-empty]{height:auto!important}',
	'[data-chat-flow-kind="turn-process"][data-chat-empty]:not(:first-child){margin-top:var(--dsh-chat-flow-gap,16px)!important}',
	'[data-chat-history]+[data-slot="conversation.chat.flow"]>[data-chat-flow-kind="turn-process"][data-chat-empty]:first-child{margin-top:var(--dsh-chat-flow-gap,16px)!important}',
	'[data-chat-flow-kind="turn-process"][data-chat-empty]+:is([data-chat-flow-key],[data-submission-echo],[data-pending-steering],[data-chat-running]){margin-top:var(--dsh-chat-flow-gap,4px)!important}',
	'[data-chat-flow-kind="turn-process"][data-chat-empty]+:is([data-submission-echo],[data-pending-steering]){--dsh-chat-flow-gap:16px}',
	'[data-chat-flow-kind="turn-process"][data-chat-empty]+[data-chat-running]>span[aria-hidden]{opacity:1}',
	'.dcg-session-bar{box-sizing:border-box;display:flex;align-items:center;flex-wrap:wrap;gap:4px 10px;width:100%;min-width:0;margin:0;padding:6px 0 0 22px;color:var(--dsw-alias-label-tertiary);font-size:var(--dsh-content-font-size-secondary,13px);line-height:20px}',
	'.dcg-session-cost{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;white-space:nowrap}',
	'.dcg-session-warning{color:var(--dsw-alias-state-warn-primary,var(--dsw-alias-state-error-primary));overflow-wrap:anywhere}',
	'.dcg-session-errors{margin-left:auto;padding:0 2px;border:0;border-radius:3px;background:none;color:var(--dsw-alias-brand-primary);font:inherit;font-size:inherit;line-height:20px;cursor:pointer}',
	'.dcg-session-errors:hover{text-decoration:underline}',
	'.dcg-session-errors:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
	'.dcg-errors-panel{box-sizing:border-box;width:calc(100% - 22px);margin:6px 0 8px 22px;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:var(--dsh-content-font-size-secondary,13px);line-height:1.5}',
	'.dcg-errors-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px}',
	'.dcg-errors-title{color:var(--dsw-alias-label-primary);font-weight:600}',
	'.dcg-errors-close{padding:0 3px;border:0;border-radius:3px;background:none;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:16px;line-height:18px;cursor:pointer}',
	'.dcg-errors-close:hover{color:var(--dsw-alias-label-primary)}',
	'.dcg-errors-close:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
	'.dcg-errors-filters{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;margin:6px 0 8px}',
	'.dcg-errors-field{display:inline-flex;align-items:center;gap:4px;min-width:0;color:var(--dsw-alias-label-tertiary)}',
	'.dcg-errors-input,.dcg-errors-select{box-sizing:border-box;height:24px;min-width:0;padding:0 6px;border:.5px solid var(--dsw-alias-border-l2);border-radius:4px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:var(--dsh-content-font-size-secondary,13px)}',
	'.dcg-errors-input{width:92px}',
	'.dcg-errors-input:focus-visible,.dcg-errors-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
	'.dcg-errors-list{display:flex;flex-direction:column;gap:4px;max-height:190px;margin:6px 0;padding:0;overflow:auto;list-style:none}',
	'.dcg-error-row{padding:6px 7px;border-radius:4px;background:var(--dsw-alias-bg-layer-1);min-width:0}',
	'.dcg-error-meta{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;color:var(--dsw-alias-label-tertiary);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px)}',
	'.dcg-error-code{color:var(--dsw-alias-state-error-primary);font-family:var(--ds-font-family-code,ui-monospace,monospace)}',
	'.dcg-error-message{margin-top:2px;color:var(--dsw-alias-label-secondary);word-break:break-word;white-space:pre-wrap}',
	'.dcg-errors-empty{padding:6px 0;color:var(--dsw-alias-label-tertiary)}',
	'.dcg-errors-footer{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-top:6px;color:var(--dsw-alias-label-tertiary)}',
	'.dcg-errors-export{display:inline-flex;align-items:center;height:24px;padding:0 9px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm,6px);background:none;color:var(--dsw-alias-brand-primary);font:inherit;font-size:var(--dsh-content-font-size-secondary,13px);line-height:22px;text-decoration:none;cursor:pointer}',
	'.dcg-errors-export:hover{background:var(--dsw-alias-interactive-bg-hover)}',
	'.dcg-errors-export:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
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
	worked: '已完成',
	took: '已完成，用时 ',
	failed: '处理失败',
	stopped: '已停止',
}

/**
 * The presentation shape Cardea reads when a caller cannot supply the shipped
 * hook (for example an old bundle while the page is refreshing). Keep it aligned
 * with the web default so the ledger degrades to the familiar detailed fold.
 */
const FALLBACK_PRESENTATION = {
	mode: 'detailed',
	foldCompletedTurns: true,
	programCallsOpen: false,
	liveProcessDetail: true,
	settledReasoningPreview: true,
	collapseTiming: 'completion',
	foldedReplies: 'all',
	stepGrouping: 'collapsed',
}

/** Normalize the work-details mode; anything unknown keeps the detailed fold. */
function cardeaModeOf(policy) {
	const mode = policy !== undefined && policy !== null ? policy.mode : undefined
	return mode === 'compact' || mode === 'standard' || mode === 'detailed' || mode === 'verbose' ? mode : 'detailed'
}

/**
 * Whether Cardea may own the process rows for this Turn.
 *
 * Both official fields matter: `foldCompletedTurns` closes the shipped Turn fold,
 * while `programCallsOpen` (true only in verbose) means every nested program row
 * must stay reachable. Either false open state makes Cardea yield. The
 * official work-details policy is the sole gate: no Folio switch can disable it.
 */
function cardeaFolds(policy) {
	const mode = cardeaModeOf(policy)
	return mode !== 'verbose' && policy.foldCompletedTurns === true && policy.programCallsOpen !== true
}

/**
 * The four modes' ledger semantics in one testable place.
 *
 * compact hides timings and structured failure prose but keeps the time ordinal
 * on every timed item and category, along with each item's one-line preview
 * (including reasoning). A retry preview in compact keeps only its attempt text,
 * never the failure code or message. standard restores the timing and failure
 * metadata; detailed additionally shows absolute clocks and category time ranges
 * (the shipped `stepGrouping: history` behavior). verbose never reaches the row
 * components: Cardea yields all rows and program calls to DSH.
 */
function cardeaDensityOf(policy) {
	const mode = cardeaModeOf(policy)
	const rows = mode !== 'compact' && mode !== 'verbose'
	const detailed = mode === 'detailed' || (mode !== 'verbose' && policy.stepGrouping === 'history')
	return {
		mode,
		showMeta: rows,
		showText: mode !== 'verbose',
		detailed,
		showRanges: detailed,
		showReasoningPreview: mode === 'compact' || policy.settledReasoningPreview === true,
		showLiveDetail: policy.liveProcessDetail === true,
		showOrdinal: mode !== 'verbose',
		showClock: detailed,
	}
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

/** The highest Turn number present in the current Chat snapshot. */
function latestTurnOf(order, store) {
	if (!Array.isArray(order) || order.length === 0) return undefined
	if (store === undefined || store === null || typeof store.get !== 'function') return undefined
	let latest
	for (const key of order) {
		const turn = turnOfNode(store.get(key))
		if (turn !== undefined && (latest === undefined || turn > latest)) latest = turn
	}
	return latest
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

/**
 * Whether a wire name is a subagent delegation rather than an ordinary tool.
 *
 * The Chat projection's Turn counts delegate the same way (a subagent is folded
 * into `subagentCount`, not `toolCallCount`), so the recursive ledger must use
 * the same split or the header and the categories would disagree.
 */
function isSubagentToolName(name) {
	return typeof name === 'string' && (name === 'subagent' || name.startsWith('subagent_'))
}

/** Wire name of one ToolCallBlock, be it a preparing, streaming or settled node. */
function toolBlockName(root) {
	if (root === undefined || root === null) return ''
	if (root.kind === 'tool-result') {
		const call = root.call
		return call !== undefined && call !== null && typeof call.name === 'string' ? call.name : ''
	}
	return typeof root.name === 'string' ? root.name : ''
}

function toolNameOf(node) {
	const data = dataOf(node)
	const root = data === null ? null : data.root
	if (root === undefined || root === null) return FALLBACK.tool
	const name = toolBlockName(root)
	return name === '' ? FALLBACK.tool : displayToolName(name)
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
				parts.push(sanitizeDisplayText(value.trim()).replace(/\s+/g, ' ').slice(0, 70))
				if (parts.length >= 2) break
			}
		}
		if (parts.length > 0) return parts.join(' · ')
	}
	return sanitizeDisplayText(raw).replace(/\s+/g, ' ').trim().slice(0, 160)
}

/** Display duration of one settled call. Empty means DSH supplied no valid interval. */
function durationOf(root) {
	const ms = durationMsOf(root)
	return ms === undefined ? '' : formatDuration(ms)
}

/**
 * Measured duration of one settled call, or undefined when the projection lacks
 * a usable interval. A finite zero is a measurement; missing anchors are not.
 */
function durationMsOf(root) {
	if (root === undefined || root === null || root.kind !== 'tool-result') return undefined
	const start = timeNumberOf(root.callTime)
	const end = timeNumberOf(root.time)
	if (start === undefined || end === undefined) return undefined
	const delta = end - start
	return delta >= 0 ? delta : undefined
}

// DSH event timestamps are non-negative epoch milliseconds. Keeping anchors in
// the valid Date range prevents a finite negative value from being differenced
// into a real-looking duration, or an oversized epoch from turning a clock
// tooltip into `NaN:NaN:NaN`. Both bounds are exact integers within safe range.
const MAX_TIME_MS = 8640000000000000
const timeNumberOf = (value) => typeof value === 'number' && isFinite(value) && value >= 0 && value <= MAX_TIME_MS ? value : undefined

/**
 * `#` ordering anchor of an assistant-step's reasoning. This is separate from
 * its duration boundary. The durable Step timing is approximate, not a claim
 * that the first reasoning token was generated at exactly this instant.
 */
function reasoningStartOf(node) {
	const data = dataOf(node)
	if (data === null || node.kind !== 'assistant-step') return undefined
	const finalNode = data.finalNode === undefined || data.finalNode === null ? undefined : data.finalNode
	const timing = finalNode === undefined ? undefined : finalNode.timing
	if (timing !== undefined && timing !== null) {
		// Prefer the step/start boundary. If it fell outside the loaded event window,
		// use the first token-delta boundary, which may come from invisible whitespace.
		const fromStep = timeNumberOf(timing.stepStartTime)
		if (fromStep !== undefined) return fromStep
		const fromToken = timeNumberOf(timing.firstTokenTime)
		if (fromToken !== undefined) return fromToken
	}
	// A running projection's data.time is its first visible output, not a completion.
	// A settled projection's time is the landing time and is never a start.
	return data.status === 'running' ? timeNumberOf(data.time) : undefined
}

/**
 * Boundary used to time reasoning. Both states use the same optional Step
 * location's start event time, so the value cannot change anchor at landing.
 * A model retry resets the same assistant-step and keeps its original
 * step.start; its retry attempt.time is the scheduling boundary before backoff,
 * not the replacement attempt's start. The retried step has no shared durable
 * boundary, so only its running projection may use first-visible data.time and
 * it is untimed after settling.
 *
 * Without a usable shared start, only a running projection has a boundary. The
 * settled projection's firstTokenTime may come from an earlier invisible
 * whitespace delta, and its stepStartTime may include Step setup that was not
 * the running boundary used here. Neither is a shared replacement; data.time
 * has become the landing time.
 */
function reasoningTimingStartOf(node, retriedStep) {
	const data = dataOf(node)
	if (data === null || node.kind !== 'assistant-step') return undefined
	const location = node.location
	if (retriedStep !== true && location !== undefined && location !== null && location.kind === 'step') {
		const fromStepEvent = timeNumberOf(location.step === undefined || location.step === null || location.step.start === undefined || location.step.start === null ? undefined : location.step.start.time)
		if (fromStepEvent !== undefined) return fromStepEvent
	}
	if (data.status === 'running') return timeNumberOf(data.time)
	return undefined
}

/** Step identities reset by a model retry, read from the retry projections. */
function retriedStepKeys(order, store) {
	const keys = new Set()
	for (const key of order) {
		const node = store.get(key)
		if (node === undefined || node === null || node.kind !== 'model-retry') continue
		const data = dataOf(node)
		const attempts = data !== null && Array.isArray(data.attempts) ? data.attempts : []
		for (const attempt of attempts) {
			if (attempt === undefined || attempt === null || typeof attempt !== 'object') continue
			if (typeof attempt.turn !== 'number' || !isFinite(attempt.turn) || typeof attempt.step !== 'number' || !isFinite(attempt.step)) continue
			keys.add(attempt.turn + ':' + attempt.step)
		}
	}
	return keys
}

/** Whether the loaded retry projections show this assistant-step was reset. */
function reasoningStepWasRetried(node, retriedSteps) {
	const data = dataOf(node)
	return data !== null && typeof data.turn === 'number' && isFinite(data.turn) && typeof data.step === 'number' && isFinite(data.step) && retriedSteps.has(data.turn + ':' + data.step)
}

/**
 * Whether the assistant Step's whole content is still only reasoning.
 *
 * DSH has no per-block timestamp or a reasoning-only completion boundary. Its
 * `completedTime` is when the final assistant message lands. That can bound
 * reasoning only when no later text, tool-call, image or other block exists.
 * Once another block appears, the reasoning end is not measurable; treating the
 * message completion as that end would count answer/tool-argument generation as
 * thinking. Empty text after reasoning is already a later block and matters.
 */
function reasoningIsOnlyOutput(node) {
	const blocks = blocksOf(node)
	if (blocks === null || blocks.length === 0) return false
	let hasReasoning = false
	for (const block of blocks) {
		if (block === null || block === undefined) continue
		const kind = block.kind !== undefined ? block.kind : block.type
		if (kind !== 'reasoning') return false
		hasReasoning = true
	}
	return hasReasoning
}

/** Landing time of a settled or interrupted assistant-step, not its start. */
function reasoningEndOf(node) {
	const data = dataOf(node)
	if (data === null || node.kind !== 'assistant-step' || data.status === 'running') return undefined
	const finalNode = data.finalNode === undefined || data.finalNode === null ? undefined : data.finalNode
	const timing = finalNode === undefined ? undefined : finalNode.timing
	const completed = timing === undefined || timing === null ? undefined : timeNumberOf(timing.completedTime)
	return completed !== undefined ? completed : timeNumberOf(data.time)
}

/**
 * Local wall-clock time carrying one ordinary process record, or undefined.
 * Each kind is explicit: a payload's `time` is not a start for every kind.
 */
function startedAtOf(node) {
	const data = dataOf(node)
	if (data === null) return undefined
	if (node.kind === 'context' || node.kind === 'turn-trigger' || node.kind === 'command-input') return timeNumberOf(data.time)
	if (node.kind === 'model-retry') {
		const attempts = Array.isArray(data.attempts) ? data.attempts : []
		for (const attempt of attempts) {
			const at = attempt === undefined || attempt === null ? undefined : timeNumberOf(attempt.time)
			if (at !== undefined) return at
		}
		return data.current === undefined || data.current === null ? undefined : timeNumberOf(data.current.time)
	}
	if (node.kind === 'command' || node.kind === 'manual-compaction') {
		const command = node.kind === 'manual-compaction' ? data.command : data
		// Only a run-owned CommandNode has an unambiguous start. A completed command
		// keeps `time` too, but when its run fell outside the window that is the done
		// event's time. Likewise compaction's time is the checkpoint landing time.
		if (command === undefined || command === null || command.outcome !== null) return undefined
		const at = timeNumberOf(command.time)
		const checkpoint = node.kind === 'manual-compaction' ? data.compaction : undefined
		if (at === undefined) return undefined
		// With neither command/run nor command/done loaded, DSH synthesizes a
		// fallback command whose seq and time are copied from the compaction
		// checkpoint and whose outcome is null. That is a landing time, not a start.
		// A real observed run has its own earlier seq, even if compaction landed
		// before command/done kept outcome null or both times share a millisecond.
		if (checkpoint !== undefined && checkpoint !== null && command.seq === checkpoint.seq && at === timeNumberOf(checkpoint.time)) return undefined
		return at
	}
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

/** Clock label `22:40:12` for one epoch millisecond value, else empty. */
function formatClock(ms) {
	const usable = timeNumberOf(ms)
	if (usable === undefined) return ''
	const date = new Date(usable)
	const pad = (value) => String(value).padStart(2, '0')
	return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
}

/**
 * Compact duration ladder (ms → s → min → h → d → mo).
 *
 * Keep the two largest applicable units and truncate the rest: `999ms`,
 * `1s234ms`, `3min05s`, `2h07min`. The smaller unit is padded so a live value
 * does not jump sideways when it crosses a digit boundary. A non-finite or
 * negative value has no duration; zero is a real, printable duration.
 */
function formatDuration(ms) {
	if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return ''
	const pad = (value) => String(value).padStart(2, '0')
	const wholeMs = Math.floor(ms)
	if (wholeMs < 1000) return wholeMs + 'ms'
	const wholeSeconds = Math.floor(wholeMs / 1000)
	if (wholeSeconds < 60) return wholeSeconds + 's' + String(wholeMs % 1000).padStart(3, '0') + 'ms'
	const minutes = Math.floor(wholeSeconds / 60)
	if (minutes < 60) return minutes + 'min' + pad(wholeSeconds % 60) + 's'
	const hours = Math.floor(minutes / 60)
	if (hours < 24) return hours + 'h' + pad(minutes % 60) + 'min'
	const days = Math.floor(hours / 24)
	if (days < 30) return days + 'd' + pad(hours % 24) + 'h'
	const months = Math.floor(days / 30)
	return months + 'mo' + pad(days % 30) + 'd'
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

/** Attempt text and structured failure detail of one projected retry node. */
function modelRetryPartsOf(node) {
	const data = dataOf(node)
	if (data === null || typeof data !== 'object') return { attempt: '', reason: '' }
	const attempts = Array.isArray(data.attempts) ? data.attempts : []
	const current = data.current !== undefined && data.current !== null
		? data.current
		: attempts.length > 0 ? attempts[attempts.length - 1] : null
	if (current === null || typeof current !== 'object') return { attempt: '', reason: '' }
	const text = (value) => (typeof value === 'string' ? sanitizeDisplayText(value.trim()) : '')
	const attempt = typeof current.retry === 'number' ? '第 ' + current.retry + ' 次重试' : ''
	const failure = current.failure !== undefined && current.failure !== null ? current.failure : null
	const reason = failure === null ? '' : [text(failure.code), text(failure.message)].filter((part) => part !== '').join(' · ')
	return { attempt, reason }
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
	const text = (value) => (typeof value === 'string' ? sanitizeDisplayText(value.trim()) : '')
	const line = (parts) => parts.filter((part) => part !== '').join(' · ')
	switch (node.kind) {
		case 'context':
			return sanitizeDisplayText(textFromBlocks(blocksOf(node), 'text').trim())
		case 'turn-trigger': {
			// A recorded notice that opened the Turn: its content, else its producer.
			const body = sanitizeDisplayText(textFromBlocks(blocksOf(node), 'text').trim())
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
			const retry = modelRetryPartsOf(node)
			return clip(line([retry.attempt, retry.reason]))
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
				payload = typeof encoded === 'string' ? sanitizeDisplayText(encoded.slice(0, 160)) : ''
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
	if (error !== undefined && error !== null && typeof error.name === 'string' && error.name !== '') return sanitizeDisplayText(error.name)
	const text = textFromBlocks(Array.isArray(root.content) ? root.content : null, 'any').trim()
	if (text === '') return ''
	return sanitizeDisplayText(text.split('\n')[0].trim().slice(0, 60))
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
	return clip(sanitizeDisplayText(parts.join('\n\n')))
}

/** Disclosure chevron; rotates through the parent's data-open attribute. */
function chevron(open, key) {
	return React.createElement('svg', {
		key,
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
if (typeof globalThis !== 'undefined') globalThis.__cardeaItemRow = (props) => ItemRow(props)
if (typeof globalThis !== 'undefined') globalThis.__cardeaProcessBody = (node) => processBodyOf(node)
if (typeof globalThis !== 'undefined') globalThis.__cardeaSanitizeText = (value) => sanitizeDisplayText(value)
/** Test hook: expanded-detail order and the cap are pure given the collected items. */
if (typeof globalThis !== 'undefined') globalThis.__cardeaVisibleCategoryItems = (items, showAll) => visibleCategoryItems(items, showAll)
if (typeof globalThis !== 'undefined') globalThis.__cardeaCategoryBody = (props) => CategoryBody(props)
/** Test hook: the four work-details modes' fold / density decision is pure. */
if (typeof globalThis !== 'undefined') {
	globalThis.__cardeaPresentation = (args) => {
		const policy = args !== undefined && args !== null && args.policy !== undefined && args.policy !== null ? args.policy : FALLBACK_PRESENTATION
		return { ...cardeaDensityOf(policy), fold: cardeaFolds(policy) }
	}
}
/** Test hooks: pure category expansion transitions, toolbar tree and static-render helper. */
if (typeof globalThis !== 'undefined') {
	globalThis.__cardeaCategoryExpansion = {
		toggle: toggleCategoryExpansion,
		expandAll: expandAllCategoryGroups,
		collapseAll: collapseAllCategoryGroups,
		summary: categoryExpansionSummary,
		forTurn: expansionKeysForTurn,
	}
	globalThis.__cardeaCategoryToolbar = (props) => CategoryToolbar(props)
	globalThis.__cardeaCategoryOrderLabel = categoryOrderLabel
	globalThis.__cardeaCategoryRow = (props) => CategoryRow(props)
	globalThis.__cardeaCategoryTiming = categoryTimingOf
	globalThis.__cardeaFormatDuration = formatDuration
	globalThis.__cardeaTurnStatusView = (props) => TurnStatusView(props)
	globalThis.__cardeaSessionSummaryView = (props) => SessionSummaryBarView(props)
	globalThis.__cardeaSessionCostLabel = sessionCostLabel
	globalThis.__cardeaLatestTurnOf = latestTurnOf
	globalThis.__cardeaIsCompletedWorkLabel = isCompletedWorkLabel
}

/** Whether a row has a finite timestamp that can order it on the timeline. */
function hasTime(item) {
	return typeof item.startedAt === 'number' && isFinite(item.startedAt)
}

/**
 * Number rows by their timeline timestamp, not by where the tree walk found them.
 * Equal times share a number (dense ranking); undated rows stay unnumbered
 * rather than borrowing a neighbouring record's time.
 */
function assignTimeOrdinals(categories) {
	const timed = []
	for (const category of categories) {
		for (const item of category.items) if (hasTime(item)) timed.push(item)
	}
	timed.sort((left, right) => left.startedAt - right.startedAt || left.arrival - right.arrival)
	let ordinal = 0
	let previous
	for (const item of timed) {
		if (previous === undefined || item.startedAt !== previous) {
			ordinal += 1
			previous = item.startedAt
		}
		item.ordinal = ordinal
	}
}

function collectProcess(spec, order, store, t, live, streamingReasoning) {
	const categories = []
	const index = {}
	// The order in which the tree walk finds rows. It breaks ties below, but is
	// not their timeline: an older program parent can reveal a later child after
	// a newer sibling was already numbered. The visible ordinal is assigned from
	// startedAt once every row has been collected.
	let arrival = 0
	const totals = { calls: 0, toolCalls: 0, subagentCalls: 0, ok: 0, failed: 0, running: 0, runningNames: [] }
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
	// Program calls are nested ToolCallBlocks. They produce a Turn summary row as
	// well as their own durable events, so the shipped Turn counts include them;
	// the ledger walks the whole tree, keeps one item per call, and leaves no
	// program subcall behind. `path` becomes the React key; the top-level Node's
	// anchor remains the only DOM row this category can hide.
	const seenCallIds = new Set()
	const seenBlocks = new Set()
	const walkTool = (block, nodeKey, path, depth, parentName, topLevel) => {
		const rawName = toolBlockName(block)
		const name = rawName === '' ? FALLBACK.tool : displayToolName(rawName)
		const category = ensure('tool:' + name, name, false)
		if (topLevel === true) category.nodes.push(nodeKey)
		if (block !== undefined && block !== null) {
			if (seenBlocks.has(block)) return
			seenBlocks.add(block)
			if (typeof block.callId === 'string') {
				if (seenCallIds.has(block.callId)) return
				seenCallIds.add(block.callId)
			}
		}
		const running = toolRunning(block)
		// A shell failure is result DATA, not `isError`: the executor settles a non-zero
		// exit as a completed call and leaves the status in the output marker. Without
		// reading it, a failing command counts as a success here.
		const exit = running ? null : exitStatusOf(rawName, block)
		const exitFailed = exit !== null && (exit.signal !== undefined || (typeof exit.code === 'number' && exit.code !== 0))
		// A marker without a number (`[exit code: null]`, `[shell exited]`, or a
		// persistent-shell completion that closed without a code) is neither a
		// success nor a failure: the status is unknown, and a green check would lie.
		const exitUnknown = exit !== null && exit.unknown === true
		const toolFailed = !running && block !== undefined && block !== null && block.isError === true
		const failed = toolFailed || exitFailed
		// A settled result's `time` is its completion; only callTime is its start.
		// A running tool has no callTime yet: for an actually started phase, `time`
		// is its start. Preparing is the model still emitting arguments and is not
		// execution time; it keeps its rank timestamp but not a running clock.
		const callTime = block === null || block === undefined ? undefined : timeNumberOf(block.callTime)
		const phaseTime = block === null || block === undefined ? undefined : timeNumberOf(block.time)
		const startedAt = callTime !== undefined ? callTime : running ? phaseTime : undefined
		const preparing = running && block !== undefined && block !== null && block.phase === 'preparing'
		const measuredMs = durationMsOf(block)
		const timingStartAt = measuredMs !== undefined
			? callTime
			: running && !preparing ? phaseTime : undefined
		category.count += 1
		if (measuredMs !== undefined) category.durationMs += measuredMs
		if (startedAt !== undefined) {
			// First and last call of the category, for the hover range on Σ.
			if (category.firstAt === undefined || startedAt < category.firstAt) category.firstAt = startedAt
			if (category.lastAt === undefined || startedAt > category.lastAt) category.lastAt = startedAt
		}
		totals.calls += 1
		if (isSubagentToolName(rawName)) totals.subagentCalls += 1
		else totals.toolCalls += 1
		if (running) {
			category.running += 1
			totals.running += 1
			if (startedAt !== undefined && (category.runningSince === undefined || startedAt < category.runningSince)) category.runningSince = startedAt
			if (live === true && category.runningSince !== undefined) category.liveSince = category.runningSince
			if (totals.runningNames.indexOf(name) < 0) totals.runningNames.push(name)
		} else if (failed) {
			category.failed += 1
			totals.failed += 1
			// Collect every distinct failure reason instead of letting the last one win:
			// a category may mix `exit 1`, `exit 2` and a signal, and reporting only the
			// last would misstate what happened.
			const reason = exitLabelOf(exit) !== '' ? exitLabelOf(exit) : errorShortOf(block)
			if (reason !== '') category.reasons.set(reason, (category.reasons.get(reason) ?? 0) + 1)
		} else if (exitUnknown) {
			// Counted in the category total only: neither ✓ nor ✗ is the truth here.
		} else {
			category.ok += 1
			totals.ok += 1
		}
		const content = block !== null && block !== undefined && Array.isArray(block.content) ? block.content : null
		arrival += 1
		const children = block !== null && block !== undefined && Array.isArray(block.subCalls) ? block.subCalls : []
		category.items.push({
			type: 'tool',
			arrival,
			key: path,
			name,
			preview: argsSummary(block),
			state: running ? 'running' : exitUnknown ? 'unknown' : failed ? 'error' : 'ok',
			exitLabel: exitFailed ? exitLabelOf(exit) : '',
			startedAt,
			timingStartAt,
			preparing,
			durationMs: measuredMs,
			duration: durationOf(block),
			since: running && timingStartAt !== undefined ? timingStartAt : undefined,
			body: toolBodyOf(block),
			images: imagesFromBlocks(content),
			depth,
			parentName,
			subCallCount: children.length,
		})
		for (let index = 0; index < children.length; index += 1) {
			const child = children[index]
			const childKey = child !== null && child !== undefined && typeof child.callId === 'string' ? child.callId : 'i' + index
			walkTool(child, nodeKey, path + '::' + childKey, depth + 1, name, false)
		}
	}
	// The row with the highest anchor is the one still unfolding, so it is the one
	// that gets a live clock. Everything above it has settled and shows a fixed span.
	const lastKey = order.length > 0 ? order[order.length - 1] : undefined
	const retriedSteps = retriedStepKeys(order, store)
	for (const key of order) {
		const node = store.get(key)
		if (node === undefined || node === null) continue
		if (INDEPENDENT_KINDS[node.kind] === true) continue
		const turn = turnOfNode(node)
		if (turn !== undefined && turn !== spec.turn) continue
		const anchor = node.anchorSeq
		if (typeof anchor !== 'number') continue
		const answer = hasAnswerBody(node)
		const reasoning = node.kind === 'assistant-step' ? reasoningTextOf(node) : ''
		if (reasoning !== '') {
			const think = ensure('think', tr(t, 'message.think', undefined, FALLBACK.think), true)
			think.count += 1
			arrival += 1
			// completedTime is the final assistant message boundary, not a
			// reasoning-specific end. It caps this category only when the Step has no
			// later text/tool/image output; otherwise the end is genuinely unknown.
			const reasoningOnly = reasoningIsOnlyOutput(node)
			const thinkEnd = reasoningOnly ? reasoningEndOf(node) : undefined
			const thinkStart = reasoningStartOf(node)
			const thinkTimingStart = reasoningTimingStartOf(node, reasoningStepWasRetried(node, retriedSteps))
			if (thinkStart !== undefined) {
				if (think.firstAt === undefined || thinkStart < think.firstAt) think.firstAt = thinkStart
				if (think.lastAt === undefined || thinkStart > think.lastAt) think.lastAt = thinkStart
			}
			const nodeData = dataOf(node)
			// Only an actually running Step whose entire emitted output is still
			// reasoning has a live clock. Do not borrow a step timing or a "newest"
			// heuristic after a later block has appeared.
			const thinkLive = live === true && reasoningOnly && nodeData !== null && nodeData.status === 'running'
			if (thinkLive) {
				think.liveSince = thinkTimingStart !== undefined ? thinkTimingStart : thinkEnd
				// The keys render off `running`, and reasoning carries no `running` count
				// of its own — without this the row showed a moving clock but no keys.
				think.running += 1
			}
			think.items.push({ type: 'think', arrival, key: key + ':think', name: think.label, preview: reasoning.replace(/\s+/g, ' ').slice(0, 200), body: clip(reasoning), images: [], startedAt: thinkStart, timingStartAt: thinkTimingStart, endedAt: thinkEnd, timingActive: thinkLive, live: thinkLive, since: thinkLive ? think.liveSince : undefined })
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
			const data = dataOf(node)
			const root = data === null ? null : data.root
			walkTool(root, key, key, 0, '', true)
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
		arrival += 1
		// Ordinary process records either expose their own applicable timestamp or
		// stay undated. No inferred time from a neighbouring row is borrowed here.
		const textStart = startedAtOf(node)
		if (textStart !== undefined) {
			if (category.firstAt === undefined || textStart < category.firstAt) category.firstAt = textStart
			if (category.lastAt === undefined || textStart > category.lastAt) category.lastAt = textStart
		}
		const textRowLive = live === true && key === lastKey
		if (textRowLive) {
			category.liveSince = textStart
			// Same reason as reasoning rows: the keys are gated on `running`.
			category.running += 1
		}
		category.items.push({
			type: 'text',
			arrival,
			key,
			name: node.kind === 'context' && labelOf(node) !== null ? labelOf(node) : label,
			startedAt: textStart,
			endedAt: undefined,
			live: textRowLive,
			since: textRowLive ? textStart : undefined,
			preview: body.replace(/\s+/g, ' ').slice(0, 200),
			compactPreview: node.kind === 'model-retry' ? modelRetryPartsOf(node).attempt : undefined,
			body: clip(body),
			images: imagesFromBlocks(blocksOf(node)),
		})
	}
	assignTimeOrdinals(categories)

	const shown = []
	const hidden = []
	for (const category of categories) {
		category.errorShort = summarizeReasons(category.reasons)
		// Tools carry measured call durations. An ended reasoning interval is final
		// even while its step still participates in live work. It is timed from the
		// same boundary used while it runs, not from the ordering anchor (which may
		// include Step setup). Ordinary process records have event timestamps only:
		// there is no defensible end boundary, so neither their first/last spread nor
		// "latest row" is promoted to a duration.
		let recordedThinkMs = 0
		for (const item of category.items) {
			if (item.type !== 'think') continue
			const start = timeNumberOf(item.timingStartAt)
			const end = timeNumberOf(item.endedAt)
			if (start === undefined || end === undefined || end < start) continue
			item.durationMs = end - start
			item.duration = formatDuration(item.durationMs)
			recordedThinkMs += item.durationMs
		}
		if (category.key === 'think') category.durationMs = recordedThinkMs
		shown.push(category)
		for (const key of category.nodes) hidden.push(key)
	}
	return { categories: shown, hidden: hidden.concat(partHidden), inlineThinkKeys, totals }
}

/** Counts half of the Turn header: tool calls, messages and subagents. */
function countsLabel(spec, totals, live, t) {
	const separator = tr(t, 'message.turnProcess.separator', undefined, FALLBACK.separator)
	const toolCalls = (count) => tr(t, count === 1 ? 'message.turnProcess.toolCalls.one' : 'message.turnProcess.toolCalls.other', { count }, FALLBACK.toolCalls)
	const messages = (count) => tr(t, count === 1 ? 'message.turnProcess.messages.one' : 'message.turnProcess.messages.other', { count }, FALLBACK.messages)
	const subagents = (count) => tr(t, count === 1 ? 'message.turnProcess.subagents.one' : 'message.turnProcess.subagents.other', { count }, FALLBACK.subagents)
	const parts = []
	if (live) {
		// Live counts come from the same recursive walk as the rows below; the
		// projected spec count can lag while a call is still being admitted.
		if (totals.toolCalls > 0) parts.push(toolCalls(totals.toolCalls))
		if (spec.messageCount > 0) parts.push(messages(spec.messageCount))
		if (totals.subagentCalls > 0) parts.push(subagents(totals.subagentCalls))
	} else {
		if (spec.toolCallCount > 0) parts.push(toolCalls(spec.toolCallCount))
		if (spec.messageCount > 0) parts.push(messages(spec.messageCount))
		if (spec.subagentCount > 0) parts.push(subagents(spec.subagentCount))
		if (parts.length === 0) parts.push(tr(t, 'message.turnProcess.thoughtForAWhile', undefined, FALLBACK.thought))
	}
	return parts.join(separator)
}

/** Live half of the Turn header. Compact mode says only that something runs. */
function liveActivityLabel(totals, detail, t) {
	if (totals.runningNames.length === 0) return tr(t, 'message.stepProcess.thinking', undefined, FALLBACK.thinking)
	if (!detail) return tr(t, 'row.running', undefined, FALLBACK.running)
	// Several concurrent calls (parallel subagents, parallel shells) say so.
	return totals.runningNames.join('、') + (totals.running > 1 ? ' ×' + totals.running : '')
}

/**
 * Turn timing and end reason, read from the same location the shipped
 * TurnProcessNodeView uses. A live Turn has no end yet; a stopped or failed Turn
 * gets no duration, matching the product's own summary.
 */
function turnTimingOf(node, live, now) {
	const location = node !== undefined && node !== null ? node.location : undefined
	if (location === undefined || location === null || (location.kind !== 'turn' && location.kind !== 'step')) {
		return { elapsedMs: undefined, stopped: false, failed: false, closed: undefined }
	}
	const turn = location.turn
	if (turn === undefined || turn === null) return { elapsedMs: undefined, stopped: false, failed: false, closed: undefined }
	const reason = turn.end !== undefined && turn.end !== null && turn.end.data !== undefined && turn.end.data !== null
		? turn.end.data.reason
		: undefined
	const reasonKind = reason !== undefined && reason !== null && typeof reason.kind === 'string' ? reason.kind : ''
	const stopped = reasonKind === 'aborted' || reasonKind === 'interrupted'
	const failed = reasonKind === 'error'
	const start = turn.start !== undefined && turn.start !== null && typeof turn.start.time === 'number' ? turn.start.time : undefined
	const end = turn.end !== undefined && turn.end !== null && typeof turn.end.time === 'number' ? turn.end.time : undefined
	let elapsedMs
	if (start !== undefined) {
		if (live) elapsedMs = Math.max(0, now - start)
		else if (typeof end === 'number') elapsedMs = Math.max(0, end - start)
	}
	return { elapsedMs, stopped, failed, closed: turn.status === 'closed' }
}

/** Official-style completion copy plus its duration token. */
function completedLabel(timing, t) {
	if (timing.stopped) return { label: tr(t, 'message.stopped', undefined, FALLBACK.stopped), duration: '' }
	if (timing.failed) return { label: tr(t, 'message.turnProcess.failed', undefined, FALLBACK.failed), duration: '' }
	if (typeof timing.elapsedMs === 'number') {
		return {
			label: tr(t, 'message.turnProcess.took', undefined, FALLBACK.took).trimEnd(),
			duration: formatDuration(timing.elapsedMs),
		}
	}
	return { label: tr(t, 'message.turnProcess.worked', undefined, FALLBACK.worked), duration: '' }
}

/** Whether the completed Turn label is the normal completion copy ("已完成" or "已完成，用时"). */
function isCompletedWorkLabel(label, t) {
	if (typeof label !== 'string') return false
	const worked = tr(t, 'message.turnProcess.worked', undefined, FALLBACK.worked)
	const took = tr(t, 'message.turnProcess.took', undefined, FALLBACK.took).trimEnd()
	return label === worked || label === took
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
	// DSH groups process rows by step activity. Cardea renders its own ledger for
	// the Turn, so the shipped wrappers must not show a second group header when
	// the official open state is true (live Turns, next-input collapse timing, or
	// the user's own disclosure). Per-Turn rules keep verbose mode untouched.
	if (typeof turn === 'number') rules.push('[data-chat-turn="' + turn + '"][data-step-process][data-chat-group-key]{display:none!important}')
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
	const [loadFailed, setLoadFailed] = React.useState(false)
	const [retry, setRetry] = React.useState(0)
	const zoomRef = React.useRef(null)
	const thumbRef = React.useRef(null)
	const closeRef = React.useRef(null)
	React.useEffect(() => {
		if (url !== null) return undefined
		setLoadFailed(false)
		if (typeof loadImage !== 'function') { setLoadFailed(true); return undefined }
		let active = true
		let pending = null
		try {
			pending = loadImage(props.attachment)
		} catch (error) {
			console.error('aura-cardea: image load failed', error)
			setLoadFailed(true)
			return undefined
		}
		if (pending !== null && typeof pending.then === 'function') {
			pending.then((value) => {
				if (!active) return
				if (typeof value === 'string' && value !== '') setUrl(value)
				else setLoadFailed(true)
			}, (error) => {
				console.error('aura-cardea: image load failed', error)
				if (active) setLoadFailed(true)
			})
		} else if (typeof pending === 'string' && pending !== '') {
			setUrl(pending)
		} else {
			setLoadFailed(true)
		}
		return () => {
			active = false
		}
	}, [url, loadImage, props.attachment, retry])
	React.useEffect(() => {
		if (!zoomed) return undefined
		const dialog = zoomRef.current
		const close = closeRef.current
		if (close) close.focus()
		const onKeyDown = (event) => {
			if (event.key === 'Escape') { event.preventDefault(); setZoomed(false); return }
			if (event.key !== 'Tab') return
			// The close control is the dialog's only tab stop. Keep keyboard
			// focus inside the modal instead of allowing it behind the overlay.
			event.preventDefault()
			if (close && dialog && dialog.contains(close)) close.focus()
		}
		window.addEventListener('keydown', onKeyDown)
		return () => {
			window.removeEventListener('keydown', onKeyDown)
			const trigger = thumbRef.current
			if (trigger && trigger.isConnected) trigger.focus()
		}
	}, [zoomed])
	if (url === null) {
		if (!loadFailed) return React.createElement('span', { className: 'dcg-thumb-pending', role: 'status' }, '图片加载中…')
		return React.createElement('span', { className: 'dcg-thumb-failed', role: 'group', 'aria-label': '图片加载失败' },
			React.createElement('span', { role: 'status' }, '图片未能加载'),
			React.createElement('button', { type: 'button', className: 'dcg-thumb-retry', onClick: () => setRetry((value) => value + 1) }, '重试'),
		)
	}
	const label = props.name === '' ? '图片' : props.name
	const thumb = React.createElement('img', {
		ref: thumbRef,
		className: 'dcg-thumb',
		src: url,
		alt: label,
		title: '双击或按 Enter 放大，Esc 关闭预览',
		tabIndex: 0,
		role: 'button',
		'aria-label': '放大图片：' + label,
		onDoubleClick: () => setZoomed(true),
		onKeyDown: (event) => {
			if (event.key !== 'Enter' && event.key !== ' ') return
			event.preventDefault()
			setZoomed(true)
		},
	})
	if (!zoomed) return thumb
	const zoom = React.createElement('div', {
		ref: zoomRef,
		className: 'dcg-zoom',
		role: 'dialog',
		'aria-modal': 'true',
		'aria-label': '图片预览',
		onClick: () => setZoomed(false),
		onDoubleClick: () => setZoomed(false),
	},
		React.createElement('button', {
			ref: closeRef,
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
	const showMeta = props.showMeta !== false
	const now = typeof props.now === 'number' ? props.now : Date.now()
	const properties = {
		className: 'dcg-item',
		'data-open': expanded ? '' : undefined,
		'data-running': item.state === 'running' ? '' : undefined,
		'data-depth': item.depth > 0 ? String(item.depth) : undefined,
		'data-cardea-motion': props.motion === false ? 'off' : undefined,
	}
	if (hasBody) {
		properties.type = 'button'
		properties.onClick = () => setOpen((value) => !value)
		properties['aria-expanded'] = expanded
	} else {
		properties['data-static'] = ''
	}
	let mark
	if (item.type === 'tool') {
		mark = React.createElement(
			'span',
			{ className: 'dcg-item-mark', 'data-state': item.state, 'aria-hidden': 'true' },
			item.state === 'running' ? '' : item.state === 'ok' ? '✓' : item.state === 'unknown' ? '?' : '✗',
		)
	} else {
		mark = React.createElement('span', { className: 'dcg-item-mark', 'data-state': 'text', 'aria-hidden': 'true' }, '·')
	}
	let time = ''
	if (item.type === 'tool') {
		if (typeof item.duration === 'string' && item.duration !== '') time = item.duration
		else if (typeof item.since === 'number') time = formatDuration(Math.max(0, now - item.since))
	}
	if (!showMeta) time = ''
	const clock = props.showClock === true ? formatClock(item.startedAt) : ''
	const hasOrdinal = typeof item.ordinal === 'number' && isFinite(item.ordinal)
	const ordinal = props.showOrdinal !== true || !hasOrdinal
		? null
		: React.createElement(
			'span',
			{
				className: 'dcg-item-ord',
				title: '本轮时间次序：数字越小越早，同号时间相同',
			},
			'#' + item.ordinal,
		)
	const previewSource = showMeta === false && typeof item.compactPreview === 'string' ? item.compactPreview : item.preview
	const preview = props.showPreview === false || typeof previewSource !== 'string' ? '' : previewSource
	const parentTitle = item.depth > 0 && typeof item.parentName === 'string' && item.parentName !== '' ? '来自 ' + item.parentName : undefined
	const programTitle = typeof item.subCallCount === 'number' && item.subCallCount > 0 ? '包含 ' + item.subCallCount + ' 个子调用' : undefined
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
		React.createElement(hasBody ? 'button' : 'div', properties,
			mark,
			ordinal,
			item.depth > 0 ? React.createElement('span', { className: 'dcg-item-depth', 'aria-hidden': 'true' }, '↳') : null,
			React.createElement('span', { className: 'dcg-item-name', title: parentTitle }, item.name),
			item.subCallCount > 0 ? React.createElement('span', { className: 'dcg-item-program', title: programTitle, 'aria-hidden': 'true' }, '↳' + item.subCallCount) : null,
			item.exitLabel === undefined || item.exitLabel === '' ? null : React.createElement('span', { className: 'dcg-item-exit', title: '命令退出状态' }, item.exitLabel),
			preview === '' ? null : React.createElement('span', { className: 'dcg-item-text', title: preview }, preview),
			clock === '' ? null : React.createElement('span', { className: 'dcg-item-clock', title: '台账时间' }, clock),
			time === '' ? null : React.createElement('span', { className: 'dcg-item-time' }, time),
			hasBody ? React.createElement('span', { className: 'dcg-item-chevron', 'aria-hidden': 'true' }, expanded ? '⌃' : '⌄') : null,
		),
		thumbs.length === 0 ? null : React.createElement('div', { className: 'dcg-thumbs' }, thumbs),
		expanded ? React.createElement('div', { className: 'dcg-body' }, item.body) : null,
	)
}

/** Expanded item list of one category, capped unless the reader asks for all. */
function visibleCategoryItems(items, showAll) {
	// Sort by timeline timestamp, not by the order of the source array or the
	// tree-walk ordinal. Timed rows are newest-first; untimed rows follow in
	// arrival order and are never given a misleading #. The cap takes the most
	// recently timed rows and keeps the visible range consistent.
	const ordered = items.slice().sort((left, right) => {
		const leftTimed = hasTime(left)
		const rightTimed = hasTime(right)
		if (leftTimed !== rightTimed) return leftTimed ? -1 : 1
		if (leftTimed && left.startedAt !== right.startedAt) return right.startedAt - left.startedAt
		return (right.arrival ?? 0) - (left.arrival ?? 0) || (right.ordinal ?? 0) - (left.ordinal ?? 0)
	})
	return showAll ? ordered : ordered.slice(0, ITEM_LIMIT)
}

/** Visible time-ordinal range for a category, e.g. `#3–#7` or `#4`. */
function categoryOrderLabel(items) {
	if (!Array.isArray(items) || items.length === 0) return ''
	let first = Infinity
	let last = -Infinity
	for (const item of items) {
		if (typeof item.ordinal !== 'number' || !isFinite(item.ordinal)) continue
		if (item.ordinal < first) first = item.ordinal
		if (item.ordinal > last) last = item.ordinal
	}
	if (first === Infinity) return ''
	return first === last ? '#' + first : '#' + first + '–#' + last
}

function CategoryBody(props) {
	const [showAll, setShowAll] = React.useState(false)
	const items = Array.isArray(props.group.items) ? props.group.items : []
	const visible = visibleCategoryItems(items, showAll)
	const rows = []
	const showPreview = props.showText !== false && (props.group.think !== true || props.showReasoningPreview !== false)
	for (const item of visible) {
		rows.push(React.createElement(ItemRow, {
			key: item.key,
			item,
			loadImage: props.loadImage,
			now: props.now,
			showMeta: props.showMeta,
			showClock: props.showClock,
			showOrdinal: props.showOrdinal,
			showPreview,
			motion: props.motion,
		}))
	}
	const hiddenCount = items.length - visible.length
	if (hiddenCount > 0) {
		rows.push(React.createElement('button', {
			key: ':more',
			type: 'button',
			className: 'dcg-more',
			onClick: () => setShowAll(true),
		}, '展开其余 ' + hiddenCount + ' 条'))
	}
	return React.createElement('div', {
		className: 'dcg-items',
		'data-cardea-motion': props.motion === false ? 'off' : undefined,
	}, rows)
}

/**
 * One category's accumulated run time. Only evidence-backed intervals count:
 * measured settled tool calls, a tool after its start phase, and reasoning with
 * an open or recorded boundary. Parallel items are added separately. Event-only
 * categories (context, commands without completion timing, etc.) have no
 * defensible duration and return known=false instead of fabricating a number.
 */
function categoryTimingOf(group, now) {
	const at = typeof now === 'number' && isFinite(now) ? now : Date.now()
	const items = Array.isArray(group.items) ? group.items : []
	let activeItems = 0
	let elapsedMs = 0
	let known = true
	for (const item of items) {
		if (item.type === 'tool') {
			if (item.state === 'running') {
				// Preparing is DSH's running state without a measured execution
				// interval yet. It makes this group unknown, not a measured zero or
				// total. Other actually-started items may still keep the group live.
				if (item.preparing === true) {
					known = false
					continue
				}
				activeItems += 1
				const start = timeNumberOf(item.timingStartAt)
				if (start === undefined || at < start) known = false
				else elapsedMs += at - start
			} else if (typeof item.durationMs === 'number' && isFinite(item.durationMs) && item.durationMs >= 0) {
				elapsedMs += item.durationMs
			} else {
				known = false
			}
			continue
		}
		if (item.type === 'think') {
			const start = timeNumberOf(item.timingStartAt)
			if (item.endedAt !== undefined) {
				const end = timeNumberOf(item.endedAt)
				if (start === undefined || end === undefined || end < start) known = false
				else elapsedMs += end - start
			} else if (item.timingActive === true) {
				activeItems += 1
				if (start === undefined || at < start) known = false
				else elapsedMs += at - start
			} else {
				// An unsettled-looking row in a closed/static collection has no
				// running ticker and no recorded end. Do not invent a frozen span.
				known = false
			}
			continue
		}
		// Event-only process rows have no measured interval and no display text.
		known = false
	}
	const live = activeItems > 0
	if (!known) return { live, known: false, elapsedMs: undefined, text: '' }
	return { live, known: true, elapsedMs, text: formatDuration(elapsedMs) }
}

/** One category header: label, measured duration (when available), range, count and stats. */
function CategoryRow(props) {
	const group = props.group
	const open = props.open
	const now = typeof props.now === 'number' ? props.now : Date.now()
	const timing = categoryTimingOf(group, now)
	const live = timing.live
	const rangeTitle = props.showRanges === true && timeNumberOf(group.firstAt) !== undefined && timeNumberOf(group.lastAt) !== undefined
		? formatClock(group.firstAt) + ' → ' + formatClock(group.lastAt)
		: undefined
	const duration = timing.known
		? React.createElement('span', {
			className: 'dcg-cat-duration',
			'data-timing': live ? 'running' : 'total',
			title: (live ? '本组运行计时（各次运行耗时累计）' : '本组运行总时长（各次运行耗时累计）')
				+ (rangeTitle === undefined ? '' : ' · ' + rangeTitle),
			'aria-label': (live ? '本组运行计时 ' : '本组运行总时长 ') + timing.text,
		}, timing.text)
		: null
	const labelTitle = !timing.known && rangeTitle !== undefined ? rangeTitle : undefined
	const orderLabel = categoryOrderLabel(group.items)
	return React.createElement('button', {
		type: 'button',
		className: 'dcg-cat',
		'data-open': open ? '' : undefined,
		'data-running': live ? '' : undefined,
		'data-category': group.key,
		'data-cardea-motion': props.motion === false ? 'off' : undefined,
		'aria-expanded': open,
		onClick: props.onToggle,
	},
		chevron(open),
		live ? React.createElement('span', { className: 'dcg-live-dot', 'aria-hidden': 'true' }) : null,
		React.createElement('span', { className: 'dcg-cat-label', title: labelTitle }, group.label),
		duration,
		orderLabel === '' ? null : React.createElement('span', { className: 'dcg-cat-order', title: '本轮时间序号范围：数字越小越早，同号时间相同' }, orderLabel),
		React.createElement('span', { className: 'dcg-cat-count' }, '×' + group.count),
		group.ok > 0 ? React.createElement('span', { className: 'dcg-stats' }, React.createElement('span', { className: 'dcg-ok' }, '✓' + group.ok)) : null,
		group.failed > 0 ? React.createElement('span', { className: 'dcg-stats' }, React.createElement('span', { className: 'dcg-fail' }, '✗' + group.failed)) : null,
		props.showMeta === true && group.errorShort !== ''
			? React.createElement('span', { className: 'dcg-cat-error', title: reasonTitle(group.reasons) }, group.errorShort)
			: null,
	)
}

const SESSION_API_BASE = '/__aura/cardea'

function sessionCostLabel(summary) {
	return '本次会话费用：' + String(summary.amountCNY ?? '0.00') + '￥'
}

function sessionIncompleteLabel(summary) {
	if (!summary || summary.incomplete !== true) return ''
	const pending = Number(summary.pendingCount) || 0
	const unbillable = Number(summary.unbillableCount) || 0
	return `总费用可能不完整（待确认 ${pending} 条，不可计费 ${unbillable} 条）`
}

function readLedgerJson(url) {
	if (typeof fetch !== 'function') return Promise.resolve(null)
	return fetch(url, {
		credentials: 'same-origin',
		headers: { accept: 'application/json' },
	}).then((response) => response.ok ? response.json() : null).catch(() => null)
}

function errorFilterQuery(sessionId, filters, includeLimit) {
	const params = new URLSearchParams()
	params.set('sessionId', sessionId)
	if (filters.severity && filters.severity !== 'problem') params.set('severity', filters.severity)
	if (filters.step) params.set('step', filters.step)
	if (filters.model) params.set('model', filters.model)
	if (includeLimit) params.set('limit', '100')
	return params.toString()
}

function formatErrorTime(record) {
	if (typeof record.epochMs === 'number' && Number.isFinite(record.epochMs)) {
		try {
			return new Date(record.epochMs).toLocaleString('zh-CN', { hour12: false })
		} catch (_error) {
			/* fall through to the stored ISO text */
		}
	}
	return typeof record.time === 'string' ? record.time : ''
}

/**
 * Pure session cost/error summary block. The container below owns fetching;
 * keeping this view pure makes its exact copy and warning states testable.
 */
function SessionSummaryBarView(props) {
	const summary = props.summary
	if (summary === null || summary === undefined) return null
	const children = []
	if (props.showCost === true && summary.amountCNY !== undefined && summary.amountCNY !== null) {
		children.push(React.createElement('span', {
			key: 'cost',
			className: 'dcg-session-cost',
			'data-session-cost': summary.amountCNY,
		}, sessionCostLabel(summary)))
		if (summary.incomplete === true) {
			children.push(React.createElement('span', {
				key: 'warning',
				className: 'dcg-session-warning',
				role: 'status',
			}, sessionIncompleteLabel(summary)))
		}
	}
	const errorCount = Number(summary.errorCount) || 0
	if (errorCount > 0) {
		children.push(React.createElement('button', {
			key: 'errors',
			type: 'button',
			className: 'dcg-session-errors',
			'aria-expanded': props.errorsOpen === true,
			title: '查看并导出当前会话的错误记录（CSV）',
			onClick: props.onToggleErrors,
		}, '错误记录 ' + errorCount + ' · 导出'))
	}
	if (children.length === 0) return null
	return React.createElement('div', { className: 'dcg-session-bar' }, children)
}

/**
 * Latest-Turn footer: session cost from the Host ledger and the error export
 * entry. The Host summary is refreshed once when a Turn completes and polled
 * only while the latest Turn is live, so no other Turn creates a timer.
 */
function SessionSummaryBar(props) {
	const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
	const [summary, setSummary] = React.useState(null)
	const [open, setOpen] = React.useState(false)
	const [filters, setFilters] = React.useState({ severity: 'problem', step: '', model: '' })
	const [records, setRecords] = React.useState(null)
	const [loading, setLoading] = React.useState(false)
	React.useEffect(() => {
		if (sessionId === '') return undefined
		let cancelled = false
		let timer = null
		const timers = []
		const load = () => {
			readLedgerJson(SESSION_API_BASE + '/summary?sessionId=' + encodeURIComponent(sessionId)).then((value) => {
				if (!cancelled) setSummary(value)
			})
		}
		load()
		if (props.live === true) {
			timer = setInterval(load, 2500)
		} else if (props.showCost === true) {
			// One bounded refresh wave covers a just-finished model call and the
			// optional automatic handoff call (45s timeout), then goes idle.
			for (const delay of [1000, 3000, 6000, 12000, 20000, 30000, 45000, 50000]) {
				timers.push(setTimeout(load, delay))
			}
		}
		return () => {
			cancelled = true
			if (timer !== null) clearInterval(timer)
			for (const timeout of timers) clearTimeout(timeout)
		}
	}, [sessionId, props.live, props.showCost])
	React.useEffect(() => {
		if (!open || sessionId === '') return undefined
		let cancelled = false
		setLoading(true)
		const query = errorFilterQuery(sessionId, filters, true)
		readLedgerJson(SESSION_API_BASE + '/errors?' + query).then((value) => {
			if (cancelled) return
			setRecords(value)
			setLoading(false)
		})
		return () => { cancelled = true }
	}, [open, sessionId, filters.severity, filters.step, filters.model])
	const bar = React.createElement(SessionSummaryBarView, {
		summary,
		showCost: props.showCost === true,
		errorsOpen: open,
		onToggleErrors: () => setOpen((value) => !value),
	})
	if (bar === null || !open) return bar
	const exportQuery = errorFilterQuery(sessionId, filters, false)
	const updateFilter = (key, value) => setFilters((current) => ({ ...current, [key]: value }))
	const items = records !== null && Array.isArray(records.items) ? records.items : []
	const rowNodes = items.map((record) => React.createElement('li', {
		key: record.id,
		className: 'dcg-error-row',
	}, [
		React.createElement('div', { key: 'meta', className: 'dcg-error-meta' }, [
			React.createElement('span', { key: 'time' }, formatErrorTime(record)),
			React.createElement('span', { key: 'step' }, '步骤 ' + String(record.stepName ?? '')),
			React.createElement('span', { key: 'model' }, record.model ? String(record.model) : '未记录模型'),
			record.code ? React.createElement('span', { key: 'code', className: 'dcg-error-code' }, String(record.code)) : null,
		].filter(Boolean)),
		React.createElement('div', { key: 'message', className: 'dcg-error-message' }, sanitizeDisplayText(String(record.message ?? ''))),
	]))
	const panel = React.createElement('section', {
		key: 'errors-panel',
		className: 'dcg-errors-panel',
		'aria-label': '当前会话错误记录',
	}, [
		React.createElement('div', { key: 'head', className: 'dcg-errors-head' }, [
			React.createElement('span', { key: 'title', className: 'dcg-errors-title' }, '错误记录'),
			React.createElement('button', {
				key: 'close',
				type: 'button',
				className: 'dcg-errors-close',
				'aria-label': '关闭错误记录',
				onClick: () => setOpen(false),
			}, '×'),
		]),
		React.createElement('div', { key: 'filters', className: 'dcg-errors-filters' }, [
			React.createElement('label', { key: 'severity', className: 'dcg-errors-field' }, [
				React.createElement('span', { key: 'label' }, '级别'),
				React.createElement('select', {
					key: 'select',
					className: 'dcg-errors-select',
					value: filters.severity,
					onChange: (event) => updateFilter('severity', event.target.value),
				}, [
					React.createElement('option', { key: 'problem', value: 'problem' }, '错误与警告'),
					React.createElement('option', { key: 'error', value: 'error' }, '仅错误'),
					React.createElement('option', { key: 'warn', value: 'warn' }, '仅警告'),
					React.createElement('option', { key: 'all', value: 'all' }, '全部记录'),
				]),
			]),
			React.createElement('label', { key: 'step', className: 'dcg-errors-field' }, [
				React.createElement('span', { key: 'label' }, '步骤'),
				React.createElement('input', {
					key: 'input',
					className: 'dcg-errors-input',
					type: 'search',
					placeholder: '全部步骤',
					value: filters.step,
					onChange: (event) => updateFilter('step', event.target.value),
				}),
			]),
			React.createElement('label', { key: 'model', className: 'dcg-errors-field' }, [
				React.createElement('span', { key: 'label' }, '模型'),
				React.createElement('input', {
					key: 'input',
					className: 'dcg-errors-input',
					type: 'search',
					placeholder: '全部模型',
					value: filters.model,
					onChange: (event) => updateFilter('model', event.target.value),
				}),
			]),
		]),
		loading
			? React.createElement('div', { key: 'loading', className: 'dcg-errors-empty' }, '正在读取错误记录…')
			: rowNodes.length > 0
				? React.createElement('ul', { key: 'list', className: 'dcg-errors-list' }, rowNodes)
				: React.createElement('div', { key: 'empty', className: 'dcg-errors-empty' }, records === null ? '错误记录暂时不可用' : '当前筛选下没有错误记录'),
		React.createElement('div', { key: 'footer', className: 'dcg-errors-footer' }, [
			React.createElement('span', { key: 'count' }, records !== null ? `共 ${records.total} 条${records.total > items.length ? `，显示前 ${items.length} 条` : ''}` : ''),
			React.createElement('a', {
				key: 'export',
				className: 'dcg-errors-export',
				href: SESSION_API_BASE + '/errors.csv?' + exportQuery,
				download: `cardea-errors-${sessionId}.csv`,
			}, '导出当前筛选 CSV'),
		]),
	])
	return React.createElement(React.Fragment, null, bar, panel)
}

/** Cardea's hinge mark: the two pages are the ledger, the seam is the fold. */
function CardeaMark() {
	return React.createElement('svg', {
		className: 'dcg-proc-mark',
		width: 16,
		height: 16,
		viewBox: '0 0 16 16',
		'aria-hidden': 'true',
		focusable: 'false',
	},
		React.createElement('path', {
			d: 'M2.9 3.1c1.55-.55 3.05-.55 4.55 0v9.2c-1.5-.5-3-.5-4.55 0zM8.55 3.1c1.5-.55 3-.55 4.55 0v9.2c-1.55-.5-3.05-.5-4.55 0z',
			fill: 'none',
			stroke: 'currentColor',
			strokeWidth: 1.05,
			strokeLinejoin: 'round',
		}),
		React.createElement('path', {
			d: 'M8 2.4v10.6',
			fill: 'none',
			stroke: 'currentColor',
			strokeWidth: 1.05,
			strokeLinecap: 'round',
		}),
	)
}

/**
 * The Turn's ledger header.
 *
 * It replaces only the shipped `turn-process` header, not the process rows in
 * verbose mode. The interactive version reads and writes the owner's
 * `turnProcess.open`, so the product's own completion / next-input collapse
 * timing still decides whether the ledger is open. The passive version is used
 * when Cardea yields (verbose work details or the feature off): the official
 * rows are showing below it, and the header becomes a read-only receipt.
 */
function TurnHeader(props) {
	const spec = props.spec
	const totals = props.totals
	const live = props.live === true
	const now = typeof props.now === 'number' ? props.now : Date.now()
	const timing = turnTimingOf(props.node, live, now)
	const activity = live ? liveActivityLabel(totals, props.showLiveDetail === true, props.t) : ''
	const completed = live ? null : completedLabel(timing, props.t)
	const counts = countsLabel(spec, totals, live, props.t)
	const headline = live ? activity : completed !== null && completed.label !== '' ? completed.label : counts
	const countsText = counts
	const countsDisplay = countsText === '' ? '' : headline === countsText ? countsText : '· ' + countsText
	const duration = live
		? typeof timing.elapsedMs === 'number' ? formatDuration(timing.elapsedMs) : ''
		: completed !== null ? completed.duration : ''
	const interactive = props.interactive === true && props.groupsCount > 0
	const labelChildren = []
	if (live) labelChildren.push(React.createElement('span', { key: 'live', className: 'dcg-live-dot', 'aria-hidden': 'true' }))
	labelChildren.push(React.createElement('span', { key: 'headline', className: 'dcg-proc-headline' }, headline))
	if (duration !== '') labelChildren.push(React.createElement('span', { key: 'duration', className: 'dcg-proc-duration' }, duration))
	if (countsDisplay !== '') labelChildren.push(React.createElement('span', { key: 'counts', className: 'dcg-proc-counts', title: countsText }, countsDisplay))
	const children = [
		React.createElement(CardeaMark, { key: 'mark' }),
		React.createElement('span', {
			key: 'label',
			className: 'dcg-proc-label',
			'data-live': live ? '' : undefined,
		}, labelChildren),
	]
	const stats = []
	if (totals.ok > 0) stats.push(React.createElement('span', { key: 'ok', className: 'dcg-ok' }, '✓' + totals.ok))
	if (totals.failed > 0) stats.push(React.createElement('span', { key: 'fail', className: 'dcg-fail' }, '✗' + totals.failed))
	if (stats.length > 0) {
		children.push(React.createElement('span', {
			key: 'stats',
			className: 'dcg-proc-stats',
			title: '成功 ' + totals.ok + ' · 失败 ' + totals.failed,
		}, stats))
	}
	if (interactive) children.push(chevron(props.open === true, 'chevron'))
	const attributes = {
		className: 'dcg-proc',
		'data-turn-status': live ? (totals.running > 0 ? 'running' : 'idle') : 'done',
		'data-open': interactive && props.open === true ? '' : undefined,
		'data-dcg-turn': String(spec.turn),
		'data-dcg-build': BUILD,
		'data-cardea-motion': props.motion === false ? 'off' : undefined,
	}
	if (interactive) {
		return React.createElement('button', {
			...attributes,
			type: 'button',
			'aria-expanded': props.open === true,
			onClick: props.onToggle,
		}, children)
	}
	return React.createElement('div', attributes, children)
}


/**
 * The AuraFolio motion preference Cardea reads. Process folding is no longer a
 * setting: it always follows the official work-details policy.
 *
 * Read through the AuraFolio preference service on every render and re-read on
 * every change, so flipping either switch reaches mounted Turns without a reload.
 * A page without the service keeps the ledger and motion on.
 * @param ctx - owning Cordis context (the `aurafolio` service rides on it).
 * @returns `{ motion }` from the preference snapshot.
 */
function useCardeaPrefs(ctx) {
	const service = () => {
		try {
			const aurafolio = ctx !== undefined && ctx !== null && typeof ctx.get === 'function' ? ctx.get('aurafolio') : undefined
			return aurafolio !== null && aurafolio !== undefined ? aurafolio : null
		} catch (_service) {
			return null
		}
	}
	const read = () => {
		let motion = true
		try {
			const aurafolio = service()
			const prefs = aurafolio !== null ? aurafolio.prefs : null
			if (prefs && typeof prefs.get === 'function') {
				const value = prefs.get()
				motion = value.motion !== false
			}
		} catch (_prefs) {
			/* a broken preference read must not remove the fold */
		}
		return { motion }
	}
	const [values, setValues] = React.useState(read)
	React.useEffect(() => {
		// Read once more before subscribing: a flip between the render and this
		// effect would otherwise be missed until the next change.
		setValues(read())
		let prefs = null
		try {
			const aurafolio = service()
			prefs = aurafolio !== null ? aurafolio.prefs : null
		} catch (_prefs) {
			prefs = null
		}
		if (prefs === null || typeof prefs.subscribe !== 'function') return undefined
		return prefs.subscribe(() => setValues(read()))
	}, [ctx])
	return values
}

const EMPTY_EXPANSION = {}

/**
 * Category disclosure is local, in-memory state for one Turn's ledger.
 * These transitions never touch `turnProcess.open`: bulk controls only change
 * which category rows are shown inside an already-open ledger.
 */
function toggleCategoryExpansion(expanded, key) {
	const next = {}
	for (const currentKey of Object.keys(expanded)) next[currentKey] = expanded[currentKey]
	next[key] = expanded[key] !== true
	return next
}

/**
 * Record only the categories present now. Keys not in `groups` stay unrecorded,
 * so a category that arrives later keeps the default (closed) instead of being
 * forced open by an earlier "expand all".
 */
function expandAllCategoryGroups(groups) {
	const next = {}
	for (const group of groups) next[group.key] = true
	return next
}

/** "Collapse all" clears every remembered category key. */
function collapseAllCategoryGroups() {
	return {}
}

/** Disable states are derived from current groups only, never stale keys. */
function categoryExpansionSummary(expanded, groups) {
	let anyExpanded = false
	let allExpanded = groups.length > 0
	for (const group of groups) {
		if (expanded[group.key] === true) anyExpanded = true
		else allExpanded = false
	}
	return { anyExpanded, allExpanded }
}

/** Ignore keys remembered for a different Turn until the reset effect runs. */
function expansionKeysForTurn(expansion, turnId) {
	if (expansion !== null && expansion !== undefined && expansion.turn === turnId) return expansion.keys
	return EMPTY_EXPANSION
}

/**
 * Bulk controls for one open Turn's category groups. Rendered beside the
 * ledger rows, never inside the TurnHeader button, so activation cannot toggle
 * the whole Turn. All state is local: `turnProcess.open` belongs to TurnHeader.
 */
function CategoryToolbar(props) {
	const groups = Array.isArray(props.groups) ? props.groups : []
	if (groups.length === 0) return null
	const { anyExpanded, allExpanded } = categoryExpansionSummary(props.expanded, groups)
	const stop = (event) => {
		event.stopPropagation()
	}
	return React.createElement('div', {
		className: 'dcg-bulk',
		role: 'toolbar',
		'aria-label': '本轮过程类别展开控制',
		onClick: stop,
		onKeyDown: stop,
		onKeyUp: stop,
	},
		React.createElement('button', {
			type: 'button',
			className: 'dcg-bulk-btn',
			title: '展开本轮全部分类',
			'aria-label': '全部展开本轮过程类别',
			disabled: allExpanded,
			onClick: (event) => {
				stop(event)
				props.onExpandAll()
			},
		}, '全部展开'),
		React.createElement('button', {
			type: 'button',
			className: 'dcg-bulk-btn',
			title: '收起本轮全部分类',
			'aria-label': '全部收起本轮过程类别',
			disabled: !anyExpanded,
			onClick: (event) => {
				stop(event)
				props.onCollapseAll()
			},
		}, '全部收起'),
	)
}

/**
 * Keyed `conversation.chat.node` renderer for `turn-process`.
 *
 * The ledger participates in the shipped presentation policy instead of replacing
 * it: `foldCompletedTurns` and `programCallsOpen` decide whether Cardea may fold
 * a Turn at all, `turnProcess.open` remains the one disclosure state (so the
 * completion / next-input timing still belongs to DSH), and `mode` only controls
 * how much metadata a row shows. When Cardea yields, the official rows are left
 * untouched and the header becomes a read-only receipt.
 */
function TurnStatusView(props) {
	const spec = dataOf(props.node)
	const turnId = spec === null ? undefined : spec.turn
	const turnProcess = props.turnProcess
	const useChat = props.useChat
	const order = typeof useChat === 'function' ? useChat((snapshot) => snapshot.order) : undefined
	const store = typeof useChat === 'function' ? useChat((snapshot) => snapshot.nodes) : undefined
	const [expansion, setExpansion] = React.useState(() => ({ turn: turnId, keys: {} }))
	const [now, setNow] = React.useState(() => Date.now())
	const closed = turnClosedOf(props.node)
	// Streaming reasoning is a direct signal, not an inference: `partial` is the
	// in-progress assistant output of this Turn, and a `reasoning` block inside it
	// means the model is thinking right now.
	const partial = typeof useChat === 'function' ? useChat((snapshot) => (snapshot && snapshot.legacy ? snapshot.legacy.partial : null)) : null
	const streamingReasoning =
		partial !== null &&
		partial !== undefined &&
		partial.turn === (spec === null ? undefined : spec.turn) &&
		Array.isArray(partial.blocks) &&
		partial.blocks.some((block) => block && block.kind === 'reasoning' && typeof block.text === 'string' && block.text !== '')
	const collectedBase = collectProcess(spec, order, store, props.t, false, streamingReasoning)
	// Running is decided by evidence, not by one status field: an unsettled Tool call
	// is live, otherwise a Turn whose location is not provably closed is live.
	const live = collectedBase.totals.running > 0 || closed !== true
	const collected = live ? collectProcess(spec, order, store, props.t, true, streamingReasoning) : collectedBase
	React.useEffect(() => {
		if (!live) return undefined
		// The shared ticker feeds every live category timer. Ten updates a second
		// keeps the printed millisecond field honest without the old 60 Hz loop,
		// and it disappears the moment no call or Turn is live.
		const id = setInterval(() => setNow(Date.now()), 100)
		return () => clearInterval(id)
	}, [live])
	React.useEffect(() => {
		setExpansion((current) => (current.turn === turnId ? current : { turn: turnId, keys: {} }))
	}, [turnId])
	if (spec === null) return null
	const policy = props.cardeaPolicy !== undefined && props.cardeaPolicy !== null ? props.cardeaPolicy : FALLBACK_PRESENTATION
	const { mode, showMeta, showText, detailed, showRanges, showReasoningPreview, showLiveDetail, showOrdinal, showClock } = cardeaDensityOf(policy)
	const fold = props.cardeaFold === true
	const groups = collected.categories
	const open = turnProcess !== undefined && turnProcess !== null && turnProcess.open === true
	const canToggle = turnProcess !== undefined && turnProcess !== null && typeof turnProcess.setOpen === 'function'
	const interactive = fold && groups.length > 0 && canToggle
	const latestTurn = latestTurnOf(order, store)
	const completed = live ? null : completedLabel(turnTimingOf(props.node, live, now), props.t)
	const finishedNormally = completed !== null && isCompletedWorkLabel(completed.label, props.t)
	const expanded = expansionKeysForTurn(expansion, turnId)
	const toggleLedger = () => {
		if (!canToggle) return
		try {
			turnProcess.setOpen(!open)
		} catch (error) {
			console.warn('aura-cardea: could not toggle Turn process view', error)
		}
	}
	const updateExpansion = (update) => {
		setExpansion((current) => ({
			turn: turnId,
			keys: update(expansionKeysForTurn(current, turnId)),
		}))
	}
	const toggleGroup = (key) => updateExpansion((current) => toggleCategoryExpansion(current, key))
	const expandAllGroups = () => updateExpansion(() => expandAllCategoryGroups(groups))
	const collapseAllGroups = () => updateExpansion(() => collapseAllCategoryGroups())
	const children = [
		React.createElement(TurnHeader, {
			key: 'summary',
			spec,
			totals: collected.totals,
			live,
			node: props.node,
			t: props.t,
			now,
			open,
			groupsCount: groups.length,
			interactive,
			onToggle: toggleLedger,
			motion: props.cardeaMotion !== false,
			showLiveDetail,
		}),
	]
	if (latestTurn !== undefined && latestTurn === turnId) {
		children.push(React.createElement(SessionSummaryBar, {
			key: 'session-summary',
			sessionId: props.sessionId,
			showCost: finishedNormally,
			live,
		}))
	}
	if (fold) {
		// Cardea owns the Turn's process presentation even while the official
		// disclosure is closed. Its per-Turn rules hide the shipped rows and group
		// wrappers; when the ledger is closed only the summary header shows.
		const rules = rulesFor(collected.hidden, collected.inlineThinkKeys, spec.turn)
		if (rules !== null) children.push(React.createElement('style', { key: 'rules' }, rules))
		if (open && groups.length > 0) {
			children.push(React.createElement(CategoryToolbar, {
				key: 'bulk',
				groups,
				expanded,
				onExpandAll: expandAllGroups,
				onCollapseAll: collapseAllGroups,
			}))
			const rows = []
			for (const group of groups) {
				const groupOpen = expanded[group.key] === true
				rows.push(React.createElement(CategoryRow, {
					key: group.key,
					group,
					open: groupOpen,
					onToggle: () => toggleGroup(group.key),
					now,
					showMeta,
					showRanges,
					motion: props.cardeaMotion !== false,
				}))
				if (groupOpen) {
					rows.push(React.createElement(CategoryBody, {
						key: group.key + ':items',
						group,
						loadImage: props.loadImage,
						now,
						showMeta,
						showText,
						showClock,
						showOrdinal,
						showReasoningPreview,
						motion: props.cardeaMotion !== false,
					}))
				}
			}
			children.push(React.createElement('div', { key: 'categories', className: 'dcg-cats' }, rows))
		}
	}
	return React.createElement(React.Fragment, null, children)
}

/**
 * Build the `turn-process` renderer around the two presentation switches.
 *
 * Cardea reads the `usePresentation` supplied to every 0.3 Chat node. The Turn
 * folds whenever the active work-details mode folds completed Turns and does
 * not open program calls outright; this is a core ledger behaviour, not a
 * preference. Disabling a setting cannot silently turn the ledger into plain rows.
 * Otherwise the owner is unfolded through `turnProcess.setOpen(true)` and the
 * shipped rows are left visible; the renderer itself never returns null, which
 * once blanked the official header for every plain answer.
 *
 * @param ctx - owning Cordis context (for `aurafolio.prefs`).
 * @returns the `conversation.chat.node` keyed renderer for `turn-process`.
 */
function createTurnStatusView(ctx) {
	return function CardeaTurnStatus(props) {
		const prefs = useCardeaPrefs(ctx)
		// DSH 0.3 injects the hook into every Chat node renderer. `programCallsOpen`
		// is true only in verbose mode; `foldCompletedTurns` is false there too, so
		// either field is enough to yield, and carrying both keeps the intent clear.
		const policy = props.usePresentation((value) => value) || FALLBACK_PRESENTATION
		const fold = cardeaFolds(policy)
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
		return React.createElement(TurnStatusView, {
			...props,
			cardeaFold: fold,
			cardeaPolicy: policy,
			cardeaMotion: prefs.motion !== false,
		})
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


	console.info('aura-cardea ' + BUILD + ' loaded (apply ran)')
	// DSH 0.3.0 registers its own keyed `turn-process` view at priority 0. A second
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
