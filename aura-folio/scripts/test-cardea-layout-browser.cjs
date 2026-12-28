/*
 * Optional browser layout regression for Cardea's DSH 0.4 live-seat overrides.
 * Loads the real injected Cardea stylesheet beside the relevant 0.4.0-rc.1 Chat
 * flow rules, measures the five seat/neighbour layouts in headless Chrome, and
 * checks that a live ledger keeps its height without collapsing adjacent gaps.
 *
 * Run: node scripts/test-cardea-layout-browser.cjs
 * Set CHROME_PATH if Chrome is not in the default Windows location.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { spawn } = require('node:child_process')
const { pathToFileURL } = require('node:url')

const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'packages/cardea/lib/client.js'), 'utf8')
const chrome = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
assert.ok(fs.existsSync(chrome), 'Chrome not found; set CHROME_PATH')

function cardeaStylesheet() {
	let definition
	const styles = []
	const sandbox = {
		console,
		window: { __ModuleLoader__: { load(value) { definition = value } } },
		document: {
			head: { appendChild(node) { styles.push(node); return node } },
			createElement() { return { dataset: {}, textContent: '' } },
		},
	}
	sandbox.globalThis = sandbox
	vm.createContext(sandbox)
	vm.runInContext(source, sandbox, { filename: 'packages/cardea/lib/client.js' })
	const plugin = definition.factory(() => ({}))
	plugin.apply({ effect(run) { run() }, inject() {} })
	assert.equal(styles.length, 1, 'Cardea did not inject its stylesheet')
	return styles[0].textContent
}

// Mirrors dsh-client-ui-chat 0.4.0-rc.1 ChatView.module.css for the seat,
// following-row gap, older-history and running-divider rules under test.
const HOST_CSS = `
  [data-slot="conversation.chat.flow"] { display: contents; }
  .column { display: flex; flex-direction: column; width: 600px; }
  :is(.column, [data-slot="conversation.chat.flow"]) > * { margin-top: var(--dsh-chat-flow-gap, 4px); }
  :is(.column, [data-slot="conversation.chat.flow"]) > :is([hidden], [data-chat-empty]) { margin-top: 0; }
  .column > :first-child,
  .column > [data-slot="conversation.chat.flow"]:not(.older + *) > :first-child { margin-top: 0; }
  .column > [data-slot="conversation.chat.flow"]:not(.older + *) > :is([hidden], [data-chat-empty]):first-child
    + :is([data-chat-flow-key], [data-submission-echo], [data-pending-steering], .running) { margin-top: 0; }
  .flowItem[data-chat-group-part="response"] { --dsh-chat-flow-gap: 12px; }
  :is(.column, [data-slot="conversation.chat.flow"]) > [data-chat-group-part="response"]:not([hidden]):not(:empty)
    + [data-chat-flow-key]:not([data-chat-steering-batch]) { --dsh-chat-flow-gap: 12px; }
  .flowItem[data-chat-flow-kind="turn-process"],
  :is(.column, [data-slot="conversation.chat.flow"]) > [data-chat-flow-kind="turn-process"] + [data-chat-flow-key]:not([hidden]):not([data-chat-steering-batch]) { --dsh-chat-flow-gap: 16px; }
  :is(.column, [data-slot="conversation.chat.flow"]) > [data-chat-flow-kind="turn-process"]:not([data-chat-empty])
    + :is([data-submission-echo], [data-pending-steering]) { --dsh-chat-flow-gap: 16px; }
  .flowItem[data-chat-empty] { height: 0; }
  .flowItem { min-width: 0; }
  .running { display: flex; flex-direction: column; --dsh-chat-flow-gap: 12px; }
  .runningDivider { display: block; height: 1px; opacity: 0; }
  :is(.column, [data-slot="conversation.chat.flow"]) > [data-chat-flow-key]:not([data-chat-flow-kind="user"], [data-chat-flow-kind="steering"], [data-chat-flow-kind="turn-trigger"], [hidden], [data-chat-empty])
    + .running > .runningDivider { opacity: 1; }
  .visuallyHidden { position: absolute; width: 1px; height: 1px; overflow: hidden; }
  .cardea { box-sizing: border-box; height: 133px; }
`

const fixtureScript = `
const turn = '<div class="flowItem" data-chat-flow-key="turn-1" data-chat-flow-kind="turn-process" data-chat-empty><div class="cardea">Cardea</div></div>'
const user = '<div class="flowItem" data-chat-flow-key="u" data-chat-flow-kind="user" style="height:30px">user</div>'
const assistant = '<div class="flowItem" data-chat-flow-key="a" data-chat-flow-kind="assistant-step" data-chat-group-part="response" style="height:40px">message</div>'
const steering = '<div class="userRow" data-submission-echo style="height:20px">echo</div>'
const pending = '<div class="userRow" data-pending-steering style="height:20px">pending</div>'
const running = '<div class="running" data-chat-running><span class="visuallyHidden" role="status">running</span><span class="runningDivider" aria-hidden="true"></span><span>running</span></div>'
const slot = (inner) => '<div data-slot="conversation.chat.flow">' + inner + '</div>'
const cases = {
  normal: slot(user + turn + assistant + running),
  first: slot(turn + assistant),
  older: '<div class="older" data-chat-history="true" style="height:20px">older</div>' + slot(turn + assistant),
  steering: slot(user + turn + steering),
  pending: slot(user + turn + pending),
  runningDirect: slot(user + turn + running),
  runningFirst: slot(turn + running),
}
const out = {}
for (const [name, markup] of Object.entries(cases)) {
  const column = document.createElement('div')
  column.className = 'column'
  column.innerHTML = markup
  document.body.appendChild(column)
  const process = column.querySelector('[data-chat-flow-kind="turn-process"]')
  const next = process.nextElementSibling
  const rect = process.getBoundingClientRect()
  const nextRect = next.getBoundingClientRect()
  const divider = column.querySelector('.runningDivider')
  out[name] = {
    height: rect.height,
    marginTop: getComputedStyle(process).marginTop,
    nextMarginTop: getComputedStyle(next).marginTop,
    gap: Math.round(nextRect.top - rect.bottom),
    overlap: Math.max(0, Math.round(rect.bottom - nextRect.top)),
    divider: divider === null ? null : getComputedStyle(divider).opacity,
  }
}
document.getElementById('out').textContent = JSON.stringify(out)
`

function chromeDump(file, profile) {
	const args = [
		'--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
		'--user-data-dir=' + profile, '--virtual-time-budget=2000', '--dump-dom', pathToFileURL(file).href,
	]
	return new Promise((resolve) => {
		const child = spawn(chrome, args, { stdio: ['ignore', 'pipe', 'pipe'] })
		let stdout = ''
		let stderr = ''
		child.stdout.on('data', (chunk) => { stdout += chunk })
		child.stderr.on('data', (chunk) => { stderr += chunk })
		const timer = setTimeout(() => {
			child.kill()
			resolve({ status: null, stdout, stderr: stderr + '\nTIMEOUT' })
		}, 30000)
		child.on('close', (status) => {
			clearTimeout(timer)
			resolve({ status, stdout, stderr })
		})
	})
}

async function main() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-cardea-layout-'))
	const profile = path.join(dir, 'profile')
	const fixture = path.join(dir, 'fixture.html')
	const css = cardeaStylesheet()
	const html = [
		'<!doctype html><meta charset="utf-8">',
		'<style>' + HOST_CSS + '</style>',
		'<style data-plugin="aura-cardea">' + css + '</style>',
		'<body><pre id="out"></pre><script>' + fixtureScript + '</scr' + 'ipt></body>',
	].join('\n')
	fs.writeFileSync(fixture, html)
	try {
		const result = await chromeDump(fixture, profile)
		assert.equal(result.status, 0, result.stderr)
		const match = /<pre id="out">([\s\S]*?)<\/pre>/.exec(result.stdout)
		assert.ok(match, 'Chrome did not return the measurement result')
		const measured = JSON.parse(match[1].replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'))
		for (const [name, item] of Object.entries(measured)) {
			assert.equal(item.height, 133, name + ': live Cardea seat lost its content height')
			assert.equal(item.overlap, 0, name + ': Cardea overlaps its following row')
		}
		assert.equal(measured.normal.marginTop, '16px')
		assert.equal(measured.normal.nextMarginTop, '16px')
		assert.equal(measured.normal.gap, 16)
		assert.equal(measured.normal.divider, '1')
		assert.equal(measured.first.marginTop, '0px')
		assert.equal(measured.first.nextMarginTop, '16px')
		assert.equal(measured.first.gap, 16)
		assert.equal(measured.older.marginTop, '16px')
		assert.equal(measured.older.gap, 16)
		assert.equal(measured.steering.marginTop, '16px')
		assert.equal(measured.steering.nextMarginTop, '16px')
		assert.equal(measured.steering.gap, 16)
		assert.equal(measured.pending.marginTop, '16px')
		assert.equal(measured.pending.nextMarginTop, '16px')
		assert.equal(measured.pending.gap, 16)
		assert.equal(measured.runningDirect.marginTop, '16px')
		assert.equal(measured.runningDirect.gap, 12)
		assert.equal(measured.runningDirect.divider, '1')
		assert.equal(measured.runningFirst.marginTop, '0px')
		assert.equal(measured.runningFirst.gap, 12)
		assert.equal(measured.runningFirst.divider, '1')
		console.log('PASS  Cardea live seat keeps height and normal spacing in normal, first, older-history, steering, pending and running layouts')
	} finally {
		fs.rmSync(dir, { recursive: true, force: true })
	}
}

main().catch((error) => {
	console.error('FAIL ', error && error.message ? error.message : error)
	process.exitCode = 1
})
