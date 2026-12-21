'use strict'

/**
 * Render the real AuraFolio tool cards without a browser. This guards what the
 * user can inspect after expanding: complete shell input and complete patches,
 * distinct labels, and no file-open action fabricated from a patch tool name.
 */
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
  window: { __ModuleLoader__: { load(value) { definition = value } } },
  console,
}
vm.createContext(sandbox)
vm.runInContext(fs.readFileSync(path.join(root, 'packages', 'tools', 'client.js'), 'utf8'), sandbox, {
  filename: 'packages/tools/client.js',
})
assert.equal(definition.id, '@aurafolio/tools')
const plugin = definition.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
})
const registered = new Map()
plugin.apply({
  slots: {
    inject(_name, callback) { return callback() },
    register(options, component) {
      registered.set(options.key, component)
      return () => registered.delete(options.key)
    },
  },
})
assert.deepEqual([...registered.keys()].sort(), ['apply_patch', 'bash', 'edit', 'pwsh', 'read', 'write'])

function block(args, text, extra) {
  return {
    args: { text(key) { return args[key] } },
    content: [{ type: 'text', text: text || '' }],
    isError: false,
    callTime: 1000,
    time: 1250,
    ...extra,
  }
}

function render(toolName, expanded, blockValue, extra) {
  const component = registered.get(toolName)
  assert.equal(typeof component, 'function', 'missing card for ' + toolName)
  return renderToStaticMarkup(React.createElement(component, {
    toolName,
    block: blockValue,
    phase: 'result',
    cwd: 'C:\\work',
    useDisclosure: () => ({ expanded, toggle() {} }),
    ...extra,
  }))
}

const longTail = '--tail-marker-' + 'z'.repeat(24)
const secondLine = 'printf second-line-marker'
const command = 'echo ' + 'x'.repeat(180) + ' ' + longTail + '\n' + secondLine
const commandBlock = block({ command }, 'COMMAND_OUTPUT')
const collapsedCommand = render('bash', false, commandBlock)
assert.match(collapsedCommand, />终端</)
assert.match(collapsedCommand, /…/)
assert.equal(collapsedCommand.includes(longTail), false, 'collapsed header stays bounded')
assert.equal(collapsedCommand.includes(secondLine), false, 'collapsed body hides command')
assert.equal(collapsedCommand.includes('COMMAND_OUTPUT'), false)

const expandedCommand = render('bash', true, commandBlock)
assert.equal(expandedCommand.includes(longTail), true, 'expanded header reveals the command tail')
assert.equal(expandedCommand.includes(secondLine), true, 'expanded view reveals every command line')
assert.equal(expandedCommand.includes('COMMAND_OUTPUT'), true, 'expanded view retains the result')
assert.match(expandedCommand, /role="region"[^>]*aria-label="完整命令"|aria-label="完整命令"[^>]*role="region"/)
assert.match(expandedCommand, /tabindex="0"/i, 'long input can be scrolled from the keyboard')
assert.match(expandedCommand, />终端</)

const patch = [
  '*** Begin Patch',
  '*** Update File: src/old.ts',
  '*** Move to: src/new.ts',
  '@@',
  '-const oldValue = 1',
  '+const newValue = 2',
  '*** Add File: docs/new.md',
  '+hello',
  '*** Delete File: src/gone.ts',
  '*** End Patch',
].join('\n')
let openCalls = 0
const patchBlock = block({ input: patch }, 'PATCH_OUTPUT')
const collapsedPatch = render('apply_patch', false, patchBlock, { openFile: () => { openCalls += 1 } })
assert.match(collapsedPatch, />补丁</)
assert.equal(collapsedPatch.includes('>写入<'), false)
assert.match(collapsedPatch, /title="src\/old\.ts → src\/new\.ts、docs\/new\.md 等 3 个文件"/)
assert.equal(collapsedPatch.includes('*** Begin Patch'), false)
assert.equal(openCalls, 0)

const expandedPatch = render('apply_patch', true, patchBlock, { openFile: () => { openCalls += 1 } })
assert.equal(expandedPatch.includes('*** Begin Patch'), true)
assert.equal(expandedPatch.includes('*** Delete File: src/gone.ts'), true, 'full patch including later files is inspectable')
assert.equal(expandedPatch.includes('PATCH_OUTPUT'), true)
assert.match(expandedPatch, /aria-label="完整补丁"/)
assert.equal(expandedPatch.includes('title="apply_patch"'), false, 'tool name is not fabricated as a file path')
assert.equal(openCalls, 0, 'patch card does not open a nonexistent target')

const pendingPatch = render('apply_patch', true, block({}, '', { content: [] }), { phase: 'start' })
assert.match(pendingPatch, />补丁</)
assert.match(pendingPatch, />应用中…</)
const failedPatch = render('apply_patch', true, block({ input: patch }, '', { isError: true, content: [] }))
assert.equal(failedPatch.includes('补丁失败'), true)
assert.equal(failedPatch.includes('>写入<'), false)

const editBlock = block({ file_path: 'C:\\work\\src\\a.ts', old_string: 'old', new_string: 'new' }, 'EDIT_OUTPUT')
const editHtml = render('edit', true, editBlock, { openFile: () => { openCalls += 1 } })
assert.match(editHtml, />编辑</)
assert.equal(editHtml.includes('完整补丁'), false)
assert.equal(openCalls, 0, 'opening requires a user click, not rendering')
assert.equal(editHtml.includes('title="src/a.ts"'), true)
assert.equal(editHtml.includes('旧文本'), true)
assert.equal(editHtml.includes('新文本'), true)

const writeHtml = render('write', true, block({ file_path: 'C:\\work\\src\\b.ts' }, 'WRITE_OUTPUT'))
assert.match(writeHtml, />写入</)
assert.equal(writeHtml.includes('完整补丁'), false)

console.log('PASS tool card rendering: complete command/patch, distinct semantics, no fake open target')
