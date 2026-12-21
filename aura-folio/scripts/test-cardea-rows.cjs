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
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
})
const ItemRow = sandbox.__cardeaItemRow
assert.equal(typeof ItemRow, 'function')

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

assert.match(source, /\.dcg-item:not\(\[data-static\]\):hover\{/, 'only actionable rows get hover affordance')
const theme = fs.readFileSync(path.join(root, 'packages', 'theme', 'client.js'), 'utf8')
const themeHover = theme.match(/\.dcg-item[^\n]*:hover \{/g) || []
assert.equal(themeHover.length > 0, true)
assert.equal(themeHover.every((rule) => rule.startsWith('.dcg-item:not([data-static]):hover')), true)

console.log('PASS Cardea rows: static rows are non-interactive; expandable rows remain keyboard buttons')
