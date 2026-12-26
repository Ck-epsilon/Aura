'use strict'

// Render the real settings section with a tiny React hook stub. This verifies
// the approved single-theme appearance as a DOM tree, not just as source text:
// one identity card, no interactive controls or handlers, and no studio service.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
const settingsCode = fs.readFileSync(path.join(root, 'packages/settings/client.js'), 'utf8')

let definition = null
const style = { id: '', textContent: '', remove() { this.removed = true } }
const ReactStub = {
  createElement(type, props, ...children) { return { type, props: props || {}, children } },
  useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
  useEffect() {},
}
const sandbox = {
  window: { __ModuleLoader__: { load(value) { definition = value } } },
  document: {
    head: { appendChild() {} },
    createElement: () => style,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  },
  console,
  setTimeout,
  clearTimeout,
}
vm.createContext(sandbox)
vm.runInContext(settingsCode, sandbox, { filename: 'packages/settings/client.js' })
assert.equal(definition && definition.id, '@aurafolio/settings')

const prefs = {
  value: { motion: true, sound: true, soundVolume: 60, railLayers: 6 },
  get() { return this.value },
  subscribe() { return () => {} },
  set() {},
}
const sounds = { supported: () => false, preview: () => false, unlock: () => true }
let Component = null
let slot = null
const plugin = definition.factory((name) => {
  if (name === 'react') return ReactStub
  throw new Error('unexpected require ' + name)
})

// Provider injection must only request services that still exist. A leftover
// aurafolioTheme requirement would prevent this whole settings sheet loading.
assert.deepEqual(Array.from(plugin.inject), ['aurafolio', 'slots', 'locale'])
assert.equal(plugin.inject.includes('aurafolioTheme'), false)
assert.equal(plugin.inject.includes('studio'), false)
plugin.apply({
  locale: { register() {}, bind() { return () => 'AuraFolio' } },
  effect(fn) { fn() },
  slots: {
    inject(_name, fn) { fn() },
    register(meta, component) { slot = meta; Component = component },
  },
  aurafolio: { prefs, sounds, version: '0.3.3' },
})
assert.equal(typeof Component, 'function')
const payload = slot.inject()
assert.deepEqual(Object.keys(payload).sort(), ['prefs', 'sounds', 'version'])
assert.equal(payload.prefs, prefs)
assert.equal(payload.sounds, sounds)
assert.equal('studio' in payload, false)

function all(node, found = []) {
  if (Array.isArray(node)) { for (const child of node) all(child, found); return found }
  if (!node || typeof node !== 'object') return found
  found.push(node)
  for (const child of node.children || []) all(child, found)
  return found
}
function text(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(text).join('')
  if (!node || typeof node !== 'object') return ''
  return (node.children || []).map(text).join('')
}

const page = Component(payload)
const nodes = all(page)
assert.equal(nodes.find((node) => node.props.className === 'auraf-set').props['data-auraf-settings'], '301')

const groups = nodes.filter((node) => node.props.className === 'auraf-set-studies')
assert.equal(groups.length, 1, 'appearance must have one theme group')
const group = groups[0]
assert.equal(group.props.role, 'group')
assert.equal(group.props['aria-label'], '唯一主题：构成主义')
assert.equal(group.children.length, 1, 'the group must contain only the single identity card')

const card = group.children[0]
assert.equal(card.type, 'div', 'the identity card must not be a button or link')
assert.equal(card.props.className, 'auraf-study auraf-study-constructivist auraf-single-theme')
assert.equal(card.props['data-single-theme'], 'constructivist')
assert.equal(card.props.role, undefined)
assert.equal(card.props.tabIndex, undefined)
assert.equal(card.props['aria-pressed'], undefined)
for (const handler of ['onClick', 'onKeyDown', 'onKeyUp', 'onMouseDown', 'href']) {
  assert.equal(card.props[handler], undefined, `identity card must not carry ${handler}`)
}
assert.equal(text(card), '构CONSTRUCTIVIST构成主义CONSTRUCTIVIST工业黑、骨白与朱砂红，合成一座可操作的纪念碑。唯一主题')

const appearance = all(page).find((node) => node.type === 'section' && node.props['aria-labelledby'] === 'auraf-appearance-title')
assert.ok(appearance, 'appearance section missing')
for (const node of all(appearance)) {
  assert.ok(!['button', 'a', 'input', 'select', 'textarea', 'summary'].includes(node.type), `interactive theme control found: ${node.type}`)
  assert.ok(!['button', 'link', 'tab'].includes(node.props.role), `interactive theme role found: ${node.props.role}`)
  for (const key of ['onClick', 'onKeyDown', 'onKeyUp', 'onMouseDown', 'tabIndex', 'aria-pressed', 'href']) {
    assert.equal(node.props[key], undefined, `appearance leaves must not carry ${key}`)
  }
}
assert.equal(text(all(appearance).find((node) => node.props.className === 'auraf-set-lede')), '构成主义是唯一主题。只随官方「浅色 / 深色」切换，不再挑选皮肤。')
assert.equal(text(all(appearance).find((node) => node.props.className === 'auraf-study-mark')), '唯一主题')
assert.equal(text(all(appearance).find((node) => node.props['aria-hidden'] === 'true')), '构CONSTRUCTIVIST')
assert.equal(all(page).filter((node) => node.props['data-single-theme'] !== undefined).length, 1, 'exactly one single-theme identity card must render')
assert.equal(text(all(page).find((node) => node.props['data-diagnostic'] === 'study')), '构成主义 / CONSTRUCTIVIST')

// The surrounding settings functionality still rendered: motion, thickness,
// sound controls and diagnostics all remain reachable in the same sheet.
const buttonLabels = all(page).filter((node) => node.type === 'button').map((node) => node.props['aria-label'] || text(node))
for (const label of ['减少纸叠厚度', '增加纸叠厚度', '提示音音量']) {
  assert.ok(all(page).some((node) => node.props['aria-label'] === label), `settings control missing: ${label}`)
}
assert.ok(buttonLabels.includes('打开交接与规则'), 'handoff control missing from the sheet')
assert.equal(text(all(page).find((node) => node.props['data-diagnostic'] === 'sound')), 'Web Audio 不可用')

console.log('PASS single-theme UI: rendered settings has one non-interactive Constructivist div card in a labelled group, exact copy/aria, static diagnostics, no studio service/prop, and the other settings controls remain present.')
