/*
 * Run with Node 24: node scripts/test-handoff-client.cjs
 *
 * A small hook runtime drives the real handoff component without a DOM. It is
 * deliberately not a React implementation: it checks state/effect ordering,
 * deferred requests and the rendered props for the flows that previously lost
 * an in-flight edit or attached one workspace's draft to another.
 */
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { TextEncoder } = require('node:util')

const source = fs.readFileSync(path.join(__dirname, '..', 'packages', 'handoff', 'client.js'), 'utf8')
const revision = (digit) => 'sha256:' + digit.repeat(64)
const tick = () => new Promise((resolve) => setImmediate(resolve))
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

function createHooks() {
  let active = null
  const dirty = new Set()
  const sameDeps = (left, right) => Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Object.is(value, right[index]))
  const mark = (instance) => { dirty.add(instance) }
  const React = {
    createElement(type, props, ...children) { return { type, props: props || {}, children } },
    useState(initial) {
      const instance = active
      const index = instance.index++
      if (!Object.prototype.hasOwnProperty.call(instance.hooks, index)) instance.hooks[index] = typeof initial === 'function' ? initial() : initial
      const set = (value) => {
        if (instance.unmounted) return
        const next = typeof value === 'function' ? value(instance.hooks[index]) : value
        if (Object.is(next, instance.hooks[index])) return
        instance.hooks[index] = next
        mark(instance)
      }
      return [instance.hooks[index], set]
    },
    useRef(initial) {
      const instance = active
      const index = instance.index++
      if (!Object.prototype.hasOwnProperty.call(instance.hooks, index)) instance.hooks[index] = { current: initial }
      return instance.hooks[index]
    },
    useEffect(effect, deps) {
      active.pendingEffects.push({ index: active.index++, effect, deps })
    },
  }

  function mount(Component, props) {
    const instance = { hooks: [], effects: [], pendingEffects: [], index: 0, props, element: null, unmounted: false }
    const controller = {
      get element() { return instance.element },
      invalidate() { mark(instance) },
      flush() {
        let guard = 0
        while (dirty.size) {
          if (++guard > 100) throw new Error('handoff hook runtime did not settle')
          const next = [...dirty]
          dirty.clear()
          for (const current of next) {
            if (current.unmounted) continue
            active = current
            current.index = 0
            current.pendingEffects = []
            try { current.element = Component(current.props) } finally { active = null }
            for (const item of current.pendingEffects) {
              const previous = current.effects[item.index]
              if (previous && item.deps !== undefined && sameDeps(previous.deps, item.deps)) continue
              if (previous && typeof previous.cleanup === 'function') previous.cleanup()
              const cleanup = item.effect()
              current.effects[item.index] = { deps: item.deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined }
            }
          }
        }
      },
      unmount() {
        instance.unmounted = true
        for (const slot of instance.effects) if (slot && typeof slot.cleanup === 'function') slot.cleanup()
        instance.effects = []
      },
    }
    mark(instance)
    controller.flush()
    return controller
  }
  return { React, mount }
}

function visit(node, callback) {
  if (node === null || node === undefined || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const child of node) visit(child, callback); return }
  callback(node)
  for (const child of node.children || []) visit(child, callback)
}
function findAll(root, predicate) {
  const found = []
  visit(root, (node) => { if (predicate(node)) found.push(node) })
  return found
}
function findOne(root, predicate) {
  const found = findAll(root, predicate)
  assert.equal(found.length, 1, 'expected exactly one matching rendered element')
  return found[0]
}
function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (!node || typeof node !== 'object') return ''
  return (node.children || []).map(textOf).join('')
}
function byClass(root, className) {
  return findAll(root, (node) => String((node.props && node.props.className) || '').split(/\s+/).includes(className))
}
function button(root, label) {
  return findOne(root, (node) => node.type === 'button' && textOf(node) === label)
}
const textarea = (root) => findOne(root, (node) => node.type === 'textarea')
const select = (root) => findOne(root, (node) => node.type === 'select')
const stateText = (root) => textOf(findOne(root, (node) => String((node.props && node.props.className) || '').split(/\s+/).includes('auraf-handoff-state'))).trim()

function document(key, content, revisionValue, eol = 'lf', auto) {
  const base = content === null
    ? { key, filename: key === 'handoff' ? 'HANDOFF.md' : 'AGENTS.md', path: 'fixture/' + key, exists: false, content: '', eol: 'lf', revision: null, size: 0, modifiedAt: null }
    : { key, filename: key === 'handoff' ? 'HANDOFF.md' : 'AGENTS.md', path: 'fixture/' + key, exists: true, content, eol, revision: revisionValue, size: Buffer.byteLength(content), modifiedAt: '2026-12-22T00:00:00.000Z' }
  return auto === undefined ? base : { ...base, auto }
}

function createWorld({ items, documentsFor, save, startSession, memory }) {
  const state = { items: items.map((item) => ({ ...item })) }
  const requests = []
  const selectedPanels = []
  const windowListeners = new Map()
  const hooks = createHooks()
  const sandbox = {
    window: {
      __ModuleLoader__: { load(spec) { sandbox.spec = spec } },
      addEventListener(name, handler) {
        if (!windowListeners.has(name)) windowListeners.set(name, [])
        windowListeners.get(name).push(handler)
      },
      removeEventListener(name, handler) {
        windowListeners.set(name, (windowListeners.get(name) || []).filter((item) => item !== handler))
      },
    },
    document: {
      head: { appendChild() {} },
      createElement() { return { style: {} } },
      getElementById() { return null },
      addEventListener() {},
      removeEventListener() {},
    },
    fetch: async (url, options) => {
      const request = { url, options: options || {}, body: options && options.body ? JSON.parse(options.body) : null }
      requests.push(request)
      if (url.startsWith('/auraf-handoff/documents')) {
        const id = new URL(url, 'http://fixture.invalid').searchParams.get('workspace')
        return response({ workspace: { id, title: id, path: 'fixture/' + id }, documents: await documentsFor(id) })
      }
      if (url === '/auraf-handoff/memory') {
        return response(typeof memory === 'function' ? await memory() : (memory || { memory: { usedBytes: 0, limitBytes: 1 } }))
      }
      if (url === '/auraf-handoff/save' && save) return save(request.body, request)
      throw new Error('unexpected fixture request ' + url)
    },
    TextEncoder,
    setTimeout,
    clearTimeout,
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: 'packages/handoff/client.js' })
  const React = hooks.React
  const plugin = sandbox.spec.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected require: ' + name)
  })
  let Panel = null
  let Overlay = null
  plugin.apply({
    layout: { selectPanel(id) { selectedPanels.push(id) } },
    effect(effect) { effect() },
    slots: {
      inject(_name, handler) { handler() },
      register(_definition, component) {
        if (typeof component !== 'function') return
        if (component.name === 'HandoffPanel') Panel = component
        if (component.name === 'HeapAlert') Overlay = component
      },
    },
  })
  assert.equal(typeof Panel, 'function', 'real handoff panel was registered')
  assert.equal(typeof Overlay, 'function', 'real heap alert was registered')
  const panel = hooks.mount(Panel, { useWorkspaces: () => state.items, ...(startSession ? { startSession } : {}) })
  return { state, requests, selectedPanels, panel, windowListeners, hooks, Panel, Overlay, sandbox }
}

async function settle(world) {
  await tick()
  world.panel.flush()
  await tick()
  world.panel.flush()
}

async function settleOverlay(overlay) {
  await tick()
  overlay.flush()
  await tick()
  overlay.flush()
}

let passed = 0
async function check(name, run) {
  await run()
  passed++
  console.log('ok', passed, name)
}
const protectedFromUnload = (world) => (world.windowListeners.get('beforeunload') || []).length === 1
const alertsText = (root) => findAll(root, (node) => node.props && node.props.role === 'alert').map(textOf).join('\n')

async function main() {
  try {
    await check('switching never attaches A draft to B; removing A from the list keeps its dirty draft visible and protected until explicit discard', async () => {
      const world = createWorld({
        items: [{ workspaceId: 'wa', title: '项目 A' }, { workspaceId: 'wb', title: '项目 B' }],
        documentsFor: () => [document('handoff', null), document('agents', null)],
      })
      await settle(world)
      assert.equal(select(world.panel.element).props.value, 'wa')
      textarea(world.panel.element).props.onChange({ target: { value: 'ONLY PROJECT A DRAFT\n' } })
      world.panel.flush()
      assert.equal(stateText(world.panel.element), '有未保存修改')
      select(world.panel.element).props.onChange({ target: { value: 'wb' } })
      world.panel.flush()
      button(world.panel.element, '放弃草稿并切换').props.onClick()
      await settle(world)
      assert.equal(select(world.panel.element).props.value, 'wb')
      assert.equal(textarea(world.panel.element).props.value, '')
      assert.notEqual(stateText(world.panel.element), '有未保存修改')
      assert.equal(protectedFromUnload(world), false)

      select(world.panel.element).props.onChange({ target: { value: 'wa' } })
      await settle(world)
      assert.equal(textarea(world.panel.element).props.value, '', 'confirmed-discarded A draft stays gone')

      textarea(world.panel.element).props.onChange({ target: { value: 'A DRAFT BEFORE LIST CHANGE\n' } })
      world.panel.flush()
      assert.equal(protectedFromUnload(world), true)
      world.state.items = [{ workspaceId: 'wb', title: '项目 B' }]
      world.panel.invalidate()
      await settle(world)
      assert.equal(select(world.panel.element).props.value, 'wa', 'a dirty removed workspace is not silently switched away')
      assert.equal(textarea(world.panel.element).props.value, 'A DRAFT BEFORE LIST CHANGE\n')
      assert.equal(stateText(world.panel.element), '有未保存修改')
      assert.match(alertsText(world.panel.element), /已从官方列表移除/)
      assert.match(alertsText(world.panel.element), /没有写入或丢弃/)
      assert.equal(protectedFromUnload(world), true, 'the hidden-draft unload reminder stays active')
      assert.deepEqual(findAll(select(world.panel.element), (node) => node.type === 'option').map(textOf), ['项目 B', '已移出列表的工作区'])
      select(world.panel.element).props.onChange({ target: { value: 'wb' } })
      world.panel.flush()
      assert.equal(select(world.panel.element).props.value, 'wa', 'choosing another workspace cannot hide the removed dirty one')
      assert.equal(protectedFromUnload(world), true)
      button(world.panel.element, '留在这里').props.onClick()
      world.panel.flush()
      assert.equal(select(world.panel.element).props.value, 'wa')
      assert.equal(textarea(world.panel.element).props.value, 'A DRAFT BEFORE LIST CHANGE\n')
      assert.equal(protectedFromUnload(world), true)
      button(world.panel.element, '丢弃草稿并切换').props.onClick()
      await settle(world)
      assert.equal(select(world.panel.element).props.value, 'wb')
      assert.equal(textarea(world.panel.element).props.value, '')
      assert.notEqual(stateText(world.panel.element), '有未保存修改')
      assert.equal(protectedFromUnload(world), false)
      assert.equal(byClass(world.panel.element, 'auraf-handoff-alert').filter((node) => /移除|还有未保存的修改/.test(textOf(node))).length, 0)
    })

    await check('removing the last workspace with a dirty draft keeps it rendered until explicit discard', async () => {
      const world = createWorld({
        items: [{ workspaceId: 'wa', title: '项目 A' }],
        documentsFor: () => [document('handoff', null), document('agents', null)],
      })
      await settle(world)
      textarea(world.panel.element).props.onChange({ target: { value: 'LAST DIRTY DRAFT\n' } })
      world.panel.flush()
      world.state.items = []
      world.panel.invalidate()
      await settle(world)
      assert.equal(select(world.panel.element).props.value, 'wa')
      assert.equal(textarea(world.panel.element).props.value, 'LAST DIRTY DRAFT\n')
      assert.equal(stateText(world.panel.element), '有未保存修改')
      assert.match(alertsText(world.panel.element), /已从官方列表移除/)
      assert.equal(protectedFromUnload(world), true)
      assert.equal(button(world.panel.element, '丢弃草稿').props.disabled, undefined)
      button(world.panel.element, '丢弃草稿').props.onClick()
      await settle(world)
      assert.equal(select(world.panel.element).props.value, '', 'the removed workspace is closed only after explicit discard')
      assert.equal(findAll(world.panel.element, (node) => node.type === 'textarea').length, 0, 'no editor is shown when there are no workspaces')
      assert.equal(findAll(world.panel.element, (node) => String((node.props && node.props.className) || '').includes('auraf-handoff-empty')).length, 1)
      assert.equal(protectedFromUnload(world), false)
    })

    await check('reload replaces only the active document draft; another dirty document survives the reload and pending protection', async () => {
      let handoffDisk = 'HANDOFF DISK V1\n'
      const agentsDisk = 'AGENTS DISK V1\n'
      let pendingReload = null
      const serverDocuments = () => [document('handoff', handoffDisk, revision('a')), document('agents', agentsDisk, revision('b'))]
      const world = createWorld({
        items: [{ workspaceId: 'w', title: '项目' }],
        documentsFor: () => pendingReload
          ? new Promise((resolve) => { pendingReload.resolve = () => { pendingReload = null; resolve(serverDocuments()) } })
          : serverDocuments(),
      })
      await settle(world)
      button(world.panel.element, '工作区规则').props.onClick()
      world.panel.flush()
      textarea(world.panel.element).props.onChange({ target: { value: 'AGENTS DRAFT MUST SURVIVE\n' } })
      world.panel.flush()
      assert.equal(protectedFromUnload(world), true)

      button(world.panel.element, '交接').props.onClick()
      world.panel.flush()
      button(world.panel.element, '重新读取').props.onClick()
      await settle(world)
      assert.equal(findAll(world.panel.element, (node) => node.type === 'button' && textOf(node) === '丢弃草稿并重读').length, 0, 'a clean active doc reloads without asking about another document')
      assert.equal(textarea(world.panel.element).props.value, handoffDisk)
      assert.equal(findAll(world.panel.element, (node) => node.type === 'button' && /^工作区规则 · 未保存$/.test(textOf(node))).length, 1)
      assert.equal(protectedFromUnload(world), true)
      button(world.panel.element, '工作区规则 · 未保存').props.onClick()
      world.panel.flush()
      assert.equal(textarea(world.panel.element).props.value, 'AGENTS DRAFT MUST SURVIVE\n')
      button(world.panel.element, '交接').props.onClick()
      world.panel.flush()
      textarea(world.panel.element).props.onChange({ target: { value: 'HANDOFF DRAFT TO BE RELOADED\n' } })
      world.panel.flush()

      handoffDisk = 'HANDOFF DISK V2\n'
      pendingReload = {}
      button(world.panel.element, '重新读取').props.onClick()
      world.panel.flush()
      const confirmation = alertsText(world.panel.element)
      assert.match(confirmation, /重新读取 HANDOFF\.md？/)
      assert.match(confirmation, /另一份文档的草稿会保留/)
      assert.doesNotMatch(confirmation, /替换 AGENTS\.md/)
      button(world.panel.element, '丢弃草稿并重读').props.onClick()
      world.panel.flush()
      assert.equal(typeof pendingReload.resolve, 'function', 'real reload request is pending while the other draft remains protected')
      assert.equal(protectedFromUnload(world), true)
      pendingReload.resolve()
      await settle(world)
      assert.equal(textarea(world.panel.element).props.value, handoffDisk)
      assert.equal(stateText(world.panel.element), '已保存')
      assert.equal(protectedFromUnload(world), true, 'the surviving draft keeps the unload reminder active')
      button(world.panel.element, '工作区规则 · 未保存').props.onClick()
      world.panel.flush()
      assert.equal(textarea(world.panel.element).props.value, 'AGENTS DRAFT MUST SURVIVE\n', 'reload did not clear the other document draft')
      assert.equal(stateText(world.panel.element), '有未保存修改')
    })

    await check('reloading a failed document or recovering from a failed reload keeps the other draft and its protection', async () => {
      let handoffBroken = true
      let failDocuments = false
      const errorDoc = { key: 'handoff', filename: 'HANDOFF.md', path: 'fixture/handoff', error: { message: 'fixture file unreadable' }, exists: null, content: '', revision: null }
      const serverDocuments = () => [
        handoffBroken ? errorDoc : document('handoff', 'RECOVERED HANDOFF\n', revision('c')),
        document('agents', 'AGENTS DISK\n', revision('d')),
      ]
      const world = createWorld({
        items: [{ workspaceId: 'w', title: '项目' }],
        documentsFor: () => {
          if (failDocuments) throw new Error('fixture transport unavailable')
          return serverDocuments()
        },
      })
      await settle(world)
      assert.match(textOf(world.panel.element), /HANDOFF\.md 未打开/)
      button(world.panel.element, '工作区规则').props.onClick()
      world.panel.flush()
      textarea(world.panel.element).props.onChange({ target: { value: 'KEEP THIS RULE DRAFT\n' } })
      world.panel.flush()
      button(world.panel.element, '交接').props.onClick()
      world.panel.flush()
      assert.equal(findAll(world.panel.element, (node) => node.type === 'button' && textOf(node) === '丢弃草稿并重读').length, 0)
      handoffBroken = false
      button(world.panel.element, '重新读取').props.onClick()
      await settle(world)
      assert.equal(textarea(world.panel.element).props.value, 'RECOVERED HANDOFF\n')
      assert.equal(findAll(world.panel.element, (node) => node.type === 'button' && /^工作区规则 · 未保存$/.test(textOf(node))).length, 1, 'reloading an errored document did not wipe the other draft')
      assert.equal(protectedFromUnload(world), true)
      button(world.panel.element, '工作区规则 · 未保存').props.onClick()
      world.panel.flush()
      assert.equal(textarea(world.panel.element).props.value, 'KEEP THIS RULE DRAFT\n')

      failDocuments = true
      button(world.panel.element, '重新读取').props.onClick()
      world.panel.flush()
      assert.match(alertsText(world.panel.element), /重新读取 AGENTS\.md？/)
      button(world.panel.element, '丢弃草稿并重读').props.onClick()
      await settle(world)
      assert.equal(textarea(world.panel.element).props.value, 'KEEP THIS RULE DRAFT\n', 'failed reload keeps the editor draft')
      assert.equal(stateText(world.panel.element), '有未保存修改')
      assert.match(alertsText(world.panel.element), /操作没有完成/)
      assert.equal(protectedFromUnload(world), true)

      failDocuments = false
      button(world.panel.element, '交接').props.onClick()
      world.panel.flush()
      button(world.panel.element, '重新读取').props.onClick()
      await settle(world)
      assert.equal(textarea(world.panel.element).props.value, 'RECOVERED HANDOFF\n')
      assert.equal(findAll(world.panel.element, (node) => node.type === 'button' && /^工作区规则 · 未保存$/.test(textOf(node))).length, 1, 'the failed reload restored its draft cache')
      button(world.panel.element, '工作区规则 · 未保存').props.onClick()
      world.panel.flush()
      assert.equal(textarea(world.panel.element).props.value, 'KEEP THIS RULE DRAFT\n')
      assert.equal(protectedFromUnload(world), true)
    })

    await check('an error response preserves an existing draft for the other document, visibly and protected, until explicit discard or recovery', async () => {
      const agentsDraft = 'UNSAVED AGENTS DRAFT SHOWN EVEN WHEN DISK BECOMES UNREADABLE\n'
      let agentsBroken = false
      const serverDocuments = () => [
        document('handoff', 'HANDOFF CLEAN\n', revision('e')),
        agentsBroken
          ? { key: 'agents', filename: 'AGENTS.md', path: 'fixture/agents', error: { message: 'AGENTS is not a readable UTF-8 file' }, exists: null, content: '', revision: null }
          : document('agents', 'AGENTS SAVED BEFORE ERROR\n', revision('f')),
      ]
      const world = createWorld({
        items: [{ workspaceId: 'w', title: '项目' }, { workspaceId: 'other', title: '另一个项目' }],
        documentsFor: (id) => id === 'w' ? serverDocuments() : [document('handoff', 'OTHER HANDOFF\n', revision('1')), document('agents', 'OTHER AGENTS\n', revision('2'))],
        save: () => { throw new Error('the preserved read-only draft must not be saved') },
      })
      await settle(world)
      button(world.panel.element, '工作区规则').props.onClick()
      world.panel.flush()
      textarea(world.panel.element).props.onChange({ target: { value: agentsDraft } })
      world.panel.flush()
      button(world.panel.element, '交接').props.onClick()
      world.panel.flush()
      agentsBroken = true
      button(world.panel.element, '重新读取').props.onClick()
      await settle(world)

      assert.equal(findAll(world.panel.element, (node) => node.type === 'button' && textOf(node) === '丢弃草稿并重读').length, 0, 'a clean active reload does not ask to replace the other draft')
      assert.equal(findAll(world.panel.element, (node) => node.type === 'button' && textOf(node) === '工作区规则 · 未保存').length, 1, 'the error document is still marked dirty')
      assert.equal(protectedFromUnload(world), true, 'the error document draft keeps unload protection active')
      assert.equal(world.requests.filter((item) => item.url === '/auraf-handoff/save').length, 0)

      button(world.panel.element, '工作区规则 · 未保存').props.onClick()
      world.panel.flush()
      assert.match(alertsText(world.panel.element), /AGENTS\.md 未打开/)
      assert.match(alertsText(world.panel.element), /之前的未保存草稿仍保留在下方/)
      const preserved = textarea(world.panel.element)
      assert.equal(preserved.props.value, agentsDraft, 'cached content is visible rather than replaced by an empty error document')
      assert.equal(preserved.props.readOnly, true, 'an unreadable disk file is not offered as a save target')
      assert.match(textOf(world.panel.element), /未保存草稿 · 只读/)
      assert.equal(findAll(world.panel.element, (node) => node.type === 'button' && /保存 AGENTS\.md|创建 AGENTS\.md/.test(textOf(node))).length, 0)

      button(world.panel.element, '重新读取').props.onClick()
      world.panel.flush()
      assert.match(alertsText(world.panel.element), /重新读取 AGENTS\.md？/)
      assert.match(alertsText(world.panel.element), /另一份文档的草稿会保留/)
      assert.equal(protectedFromUnload(world), true)
      button(world.panel.element, '继续编辑').props.onClick()
      world.panel.flush()
      assert.equal(textarea(world.panel.element).props.value, agentsDraft)

      select(world.panel.element).props.onChange({ target: { value: 'other' } })
      world.panel.flush()
      assert.match(alertsText(world.panel.element), /切换到「另一个项目」会丢弃这里 1 份草稿/)
      assert.equal(select(world.panel.element).props.value, 'w', 'ordinary workspace switching cannot hide the preserved draft')
      assert.equal(textarea(world.panel.element).props.value, agentsDraft)
      assert.equal(protectedFromUnload(world), true)
      button(world.panel.element, '留在这里').props.onClick()
      world.panel.flush()
      assert.equal(textarea(world.panel.element).props.value, agentsDraft)

      agentsBroken = false
      button(world.panel.element, '交接').props.onClick()
      world.panel.flush()
      button(world.panel.element, '重新读取').props.onClick()
      await settle(world)
      assert.equal(findAll(world.panel.element, (node) => node.type === 'button' && /^工作区规则 · 未保存$/.test(textOf(node))).length, 1, 'a later readable response restores the preserved draft as an editable dirty draft')
      assert.equal(protectedFromUnload(world), true)
      button(world.panel.element, '工作区规则 · 未保存').props.onClick()
      world.panel.flush()
      assert.equal(textarea(world.panel.element).props.value, agentsDraft)
      assert.notEqual(textarea(world.panel.element).props.readOnly, true)
      assert.equal(stateText(world.panel.element), '有未保存修改')
      assert.equal(world.requests.filter((item) => item.url === '/auraf-handoff/save').length, 0)
    })

    await check('unmounting and remounting the panel keeps ordinary, removed-workspace, and preserved-error drafts reachable and protected', async () => {
      let removedA = false
      const waDocuments = () => [
        document('handoff', 'A HANDOFF SAVED\n', revision('3')),
        document('agents', 'A AGENTS SAVED\n', revision('4')),
      ]
      const wbDocuments = () => [
        document('handoff', 'B HANDOFF SAVED\n', revision('5')),
        document('agents', 'B AGENTS SAVED\n', revision('6')),
      ]
      const removedWorld = createWorld({
        items: [{ workspaceId: 'wa', title: '项目 A' }, { workspaceId: 'wb', title: '项目 B' }],
        documentsFor: (id) => {
          if (id === 'wa') {
            if (removedA) throw new Error('workspace was removed from the official list')
            return waDocuments()
          }
          return wbDocuments()
        },
      })
      await settle(removedWorld)
      const removedDraft = 'A AGENTS DRAFT MUST SURVIVE PANEL UNMOUNT AFTER OFFICIAL REMOVAL\n'
      button(removedWorld.panel.element, '工作区规则').props.onClick()
      removedWorld.panel.flush()
      textarea(removedWorld.panel.element).props.onChange({ target: { value: removedDraft } })
      removedWorld.panel.flush()
      removedWorld.state.items = [{ workspaceId: 'wb', title: '项目 B' }]
      removedA = true
      removedWorld.panel.invalidate()
      await settle(removedWorld)
      assert.equal(select(removedWorld.panel.element).props.value, 'wa')
      assert.equal(textarea(removedWorld.panel.element).props.value, removedDraft)
      assert.equal(protectedFromUnload(removedWorld), true)
      removedWorld.panel.unmount()
      assert.equal(protectedFromUnload(removedWorld), true, 'unmounting the panel must not remove protection for its draft cache')
      removedWorld.panel = removedWorld.hooks.mount(removedWorld.Panel, { useWorkspaces: () => removedWorld.state.items })
      assert.equal(protectedFromUnload(removedWorld), true, 'protection remains installed before the remounted panel has fetched anything')
      await settle(removedWorld)
      assert.equal(select(removedWorld.panel.element).props.value, 'wa', 'remount restores the removed workspace that still owns a draft')
      assert.equal(textarea(removedWorld.panel.element).props.value, removedDraft)
      assert.equal(stateText(removedWorld.panel.element), '有未保存修改')
      assert.match(alertsText(removedWorld.panel.element), /已从官方列表移除/)
      assert.deepEqual(findAll(select(removedWorld.panel.element), (node) => node.type === 'option').map(textOf), ['项目 B', '已移出列表的工作区'])
      assert.equal(protectedFromUnload(removedWorld), true)
      assert.equal(removedWorld.requests.filter((item) => item.url === '/auraf-handoff/save').length, 0)
      button(removedWorld.panel.element, '丢弃草稿并切换').props.onClick()
      await settle(removedWorld)
      assert.equal(select(removedWorld.panel.element).props.value, 'wb')
      assert.notEqual(textarea(removedWorld.panel.element).props.value, removedDraft)
      assert.equal(protectedFromUnload(removedWorld), false, 'only an explicit discard removes the page-level protection')

      let brokenB = false
      const listedWorld = createWorld({
        items: [{ workspaceId: 'wa', title: '项目 A' }, { workspaceId: 'wb', title: '项目 B' }],
        documentsFor: (id) => id === 'wa' ? waDocuments() : [
          document('handoff', 'B HANDOFF SAVED\n', revision('5')),
          brokenB
            ? { key: 'agents', filename: 'AGENTS.md', path: 'fixture/agents', error: { message: 'B AGENTS is not readable UTF-8' }, exists: null, content: '', revision: null }
            : document('agents', 'B AGENTS SAVED\n', revision('6')),
        ],
      })
      await settle(listedWorld)
      select(listedWorld.panel.element).props.onChange({ target: { value: 'wb' } })
      await settle(listedWorld)
      assert.equal(select(listedWorld.panel.element).props.value, 'wb')
      const listedDraft = 'B AGENTS DRAFT MUST SURVIVE PANEL UNMOUNT EVEN THOUGH B IS NOT THE FIRST PROJECT\n'
      button(listedWorld.panel.element, '工作区规则').props.onClick()
      listedWorld.panel.flush()
      textarea(listedWorld.panel.element).props.onChange({ target: { value: listedDraft } })
      listedWorld.panel.flush()
      assert.equal(protectedFromUnload(listedWorld), true)
      listedWorld.panel.unmount()
      assert.equal(protectedFromUnload(listedWorld), true)
      listedWorld.panel = listedWorld.hooks.mount(listedWorld.Panel, { useWorkspaces: () => listedWorld.state.items })
      await settle(listedWorld)
      assert.equal(select(listedWorld.panel.element).props.value, 'wb', 'remount returns to the last project instead of assigning its draft to the first one')
      assert.equal(textarea(listedWorld.panel.element).props.value, listedDraft)
      assert.equal(stateText(listedWorld.panel.element), '有未保存修改')
      assert.equal(protectedFromUnload(listedWorld), true)
      assert.equal(listedWorld.requests.filter((item) => item.url === '/auraf-handoff/save').length, 0)

      brokenB = true
      button(listedWorld.panel.element, '交接').props.onClick()
      listedWorld.panel.flush()
      button(listedWorld.panel.element, '重新读取').props.onClick()
      await settle(listedWorld)
      assert.equal(findAll(listedWorld.panel.element, (node) => node.type === 'button' && textOf(node) === '工作区规则 · 未保存').length, 1)
      listedWorld.panel.unmount()
      assert.equal(protectedFromUnload(listedWorld), true, 'the preserved error draft also keeps protection while unmounted')
      listedWorld.panel = listedWorld.hooks.mount(listedWorld.Panel, { useWorkspaces: () => listedWorld.state.items })
      await settle(listedWorld)
      assert.equal(select(listedWorld.panel.element).props.value, 'wb')
      button(listedWorld.panel.element, '工作区规则 · 未保存').props.onClick()
      listedWorld.panel.flush()
      assert.equal(textarea(listedWorld.panel.element).props.value, listedDraft)
      assert.equal(textarea(listedWorld.panel.element).props.readOnly, true)
      assert.match(alertsText(listedWorld.panel.element), /之前的未保存草稿仍保留在下方/)
      assert.equal(protectedFromUnload(listedWorld), true)
      assert.equal(listedWorld.requests.filter((item) => item.url === '/auraf-handoff/save').length, 0)
    })

    await check('typing during a save stays in the editor, remains dirty, and rebases the next save', async () => {
      const initial = document('handoff', 'base\n', revision('a'))
      const releases = []
      const world = createWorld({
        items: [{ workspaceId: 'w', title: '项目' }],
        documentsFor: () => [initial, document('agents', null)],
        save: (body) => new Promise((resolve) => { releases.push({ body, resolve }) }),
      })
      await settle(world)
      textarea(world.panel.element).props.onChange({ target: { value: 'first save\n' } })
      world.panel.flush()
      button(world.panel.element, '保存 HANDOFF.md').props.onClick()
      world.panel.flush()
      assert.equal(releases.length, 1)
      assert.equal(releases[0].body.content, 'first save\n')
      assert.equal(releases[0].body.revision, revision('a'))
      assert.equal(button(world.panel.element, '正在保存…').props.disabled, true)

      textarea(world.panel.element).props.onChange({ target: { value: 'first save\nTYPED WHILE SAVING\n' } })
      world.panel.flush()
      assert.equal(textarea(world.panel.element).props.value, 'first save\nTYPED WHILE SAVING\n')
      assert.equal(stateText(world.panel.element), '有未保存修改')

      releases[0].resolve(response({ ok: true, document: document('handoff', 'first save\n', revision('b')) }))
      await settle(world)
      assert.equal(textarea(world.panel.element).props.value, 'first save\nTYPED WHILE SAVING\n')
      assert.equal(stateText(world.panel.element), '有未保存修改')
      assert.match(textOf(byClass(world.panel.element, 'auraf-handoff-notice')[0] || { children: [] }), /保存期间的新输入/)
      const second = button(world.panel.element, '保存 HANDOFF.md')
      assert.equal(second.props.disabled, false)
      second.props.onClick()
      world.panel.flush()
      assert.equal(releases.length, 2)
      assert.equal(releases[1].body.content, 'first save\nTYPED WHILE SAVING\n')
      assert.equal(releases[1].body.revision, revision('b'), 'next save uses the revision returned for the earlier snapshot')
      releases[1].resolve(response({ ok: true, document: document('handoff', 'first save\nTYPED WHILE SAVING\n', revision('c')) }))
      await settle(world)
      assert.equal(textarea(world.panel.element).props.value, 'first save\nTYPED WHILE SAVING\n')
      assert.equal(stateText(world.panel.element), '已保存')
      assert.equal(button(world.panel.element, '保存 HANDOFF.md').props.disabled, true)
    })

    await check('CRLF editor and saved-byte budget count the bytes that a save actually writes', async () => {
      const world = createWorld({
        items: [{ workspaceId: 'w', title: '项目' }],
        documentsFor: () => [document('handoff', 'a\nb\n', revision('d'), 'crlf'), document('agents', null)],
      })
      await settle(world)
      assert.match(textOf(byClass(world.panel.element, 'auraf-handoff-count')[0]), /^6 字节/)
      assert.equal(byClass(world.panel.element, 'auraf-handoff-notice').length, 0)
    })

    await check('the 65,536-byte warning uses the saved byte count for CRLF content', async () => {
      const large = 'a'.repeat(65535) + '\n'
      const world = createWorld({
        items: [{ workspaceId: 'w', title: '项目' }],
        documentsFor: () => [document('handoff', large, revision('e'), 'crlf'), document('agents', null)],
      })
      await settle(world)
      assert.match(textOf(byClass(world.panel.element, 'auraf-handoff-count')[0]), /^65,537 字节/)
      assert.match(textOf(byClass(world.panel.element, 'auraf-handoff-notice')[0]), /每条指令链的 65,536 字节预算/)
    })

    await check('handoff awaits the public openWorkspace promise and initializes the draft through the official input service', async () => {
      const world = createWorld({
        items: [{ workspaceId: 'w', title: '项目' }],
        documentsFor: () => [document('handoff', 'saved handoff\n', revision('a')), document('agents', null)],
      })
      const starter = world.sandbox.window.__aurafHandoffStarter
      assert.equal(typeof starter, 'function')
      const opened = []
      const binding = { id: 'session-new' }
      const options = { prompt: 'read HANDOFF', whenDraftExists: 'append' }
      let initialized = null
      const sessions = { binding(id) { assert.equal(id, 'session-new'); return binding } }
      const conversation = { input: { requestDraftInitialization(gotBinding, gotOptions) {
        initialized = { binding: gotBinding, options: gotOptions }
        return 'applied'
      } } }
      const uiWorkspace = { openWorkspace(workspaceId, beforeOpen) {
        opened.push(workspaceId)
        return Promise.resolve().then(() => beforeOpen('session-new'))
      } }
      await starter(uiWorkspace, sessions, conversation)('wb', options)
      assert.deepEqual(opened, ['wb'], 'the real official navigation entry is used')
      assert.equal(initialized.binding, binding)
      assert.deepEqual(initialized.options, options, 'the prompt and append policy reach the official draft initializer unchanged')

      const blocked = starter(uiWorkspace, sessions, {
        input: { requestDraftInitialization() { return 'blocked' } },
      })('wb', options)
      await assert.rejects(blocked, /输入框现在不能写入/)

      const missingBinding = starter(uiWorkspace, { binding() { return undefined } }, conversation)('wb', options)
      await assert.rejects(missingBinding, /新会话还没有可写入的输入框/)

      let openedWithoutConversation = 0
      const missingConversation = starter({
        openWorkspace() { openedWithoutConversation++; return Promise.resolve() },
      }, sessions, null)('wb', options)
      await assert.rejects(missingConversation, /官方输入框入口/)
      assert.equal(openedWithoutConversation, 0)

      const upstream = starter({
        openWorkspace() { return Promise.reject(new Error('connect failed')) },
      }, sessions, conversation)('wb', options)
      await assert.rejects(upstream, /connect failed/, 'the official navigation rejection reaches the panel')
      assert.equal(starter({}, sessions, conversation), undefined,
        'without the public navigation entry the panel has no start function and disables handoff')
      world.panel.unmount()
    })

    await check('one-click handoff opens the selected workspace with an editable read-first prompt and never saves or auto-sends', async () => {
      const calls = []
      let finishOpening
      const world = createWorld({
        items: [{ workspaceId: 'wa', title: '项目 A' }, { workspaceId: 'wb', title: '项目 B' }],
        documentsFor: (id) => id === 'wb'
          ? [document('handoff', '# 交接\n\n下一步：验收。', revision('b')), document('agents', null)]
          : [document('handoff', null), document('agents', null)],
        startSession: (...args) => {
          calls.push(args)
          return new Promise((resolve) => { finishOpening = resolve })
        },
      })
      await settle(world)
      assert.equal(select(world.panel.element).props.value, 'wa')
      const blocked = button(world.panel.element, '交接到新会话')
      assert.equal(blocked.props.disabled, true)
      assert.match(blocked.props.title, /先让上一会话自动写入 HANDOFF\.md，或手动填写并保存/)
      blocked.props.onClick()
      world.panel.flush()
      assert.equal(calls.length, 0, 'a missing HANDOFF.md does not open a new session')

      select(world.panel.element).props.onChange({ target: { value: 'wb' } })
      await settle(world)
      const go = button(world.panel.element, '交接到新会话')
      assert.equal(go.props.disabled, false)
      go.props.onClick()
      world.panel.flush()
      assert.equal(calls.length, 1)
      assert.equal(calls[0][0], 'wb')
      assert.match(calls[0][1].prompt, /HANDOFF\.md/)
      assert.match(calls[0][1].prompt, /接着上次的工作继续/)
      // The official 'append' mode adds the reminder after an existing draft.
      // 'keep' would leave it out entirely whenever the blank already has text
      // or attachments, so the supposed handoff would carry no handoff prompt.
      assert.equal(calls[0][1].whenDraftExists, 'append')
      assert.deepEqual(Object.keys(calls[0][1]).sort(), ['prompt', 'whenDraftExists'])
      assert.equal(world.requests.filter((item) => item.url === '/auraf-handoff/save').length, 0)
      assert.equal(button(world.panel.element, '正在打开新会话…').props.disabled, true)
      assert.equal(select(world.panel.element).props.disabled, true)
      await new Promise((resolve) => setTimeout(resolve, 2600))
      world.panel.flush()
      assert.equal(button(world.panel.element, '正在打开新会话…').props.disabled, true,
        'a slow official navigation is still pending after the old 2.5s timer and cannot be clicked again')
      assert.equal(calls.length, 1)
      finishOpening()
      await settle(world)
      assert.equal(calls.length, 1)
      world.panel.unmount()
    })

    await check('one-click handoff refuses unsaved text and recovers after the official navigation promise rejects', async () => {
      const calls = []
      const dirtyWorld = createWorld({
        items: [{ workspaceId: 'w', title: '项目' }],
        documentsFor: () => [document('handoff', 'saved handoff\n', revision('a')), document('agents', null)],
        startSession: (...args) => calls.push(args),
      })
      await settle(dirtyWorld)
      textarea(dirtyWorld.panel.element).props.onChange({ target: { value: 'UNSAVED\n' } })
      dirtyWorld.panel.flush()
      const blocked = button(dirtyWorld.panel.element, '交接到新会话')
      assert.equal(blocked.props.disabled, true)
      assert.match(blocked.props.title, /未保存修改/)
      blocked.props.onClick()
      dirtyWorld.panel.flush()
      assert.equal(calls.length, 0)
      dirtyWorld.panel.unmount()

      let rejectOpening
      const failingWorld = createWorld({
        items: [{ workspaceId: 'w', title: '项目' }],
        documentsFor: () => [document('handoff', 'saved handoff\n', revision('a')), document('agents', null)],
        startSession: () => {
          calls.push('retry')
          return new Promise((resolve, reject) => { rejectOpening = reject })
        },
      })
      await settle(failingWorld)
      button(failingWorld.panel.element, '交接到新会话').props.onClick()
      failingWorld.panel.flush()
      assert.equal(button(failingWorld.panel.element, '正在打开新会话…').props.disabled, true)
      rejectOpening(new Error('official navigation failed'))
      await settle(failingWorld)
      assert.match(alertsText(failingWorld.panel.element), /没能打开新会话：official navigation failed/)
      assert.equal(button(failingWorld.panel.element, '交接到新会话').props.disabled, false)
      button(failingWorld.panel.element, '交接到新会话').props.onClick()
      failingWorld.panel.flush()
      assert.equal(calls.length, 2, 'a failed navigation is retryable exactly once per click')
      assert.equal(button(failingWorld.panel.element, '正在打开新会话…').props.disabled, true)
      failingWorld.panel.unmount()
    })

    await check('the handoff panel explains automatic, manual, edited and failed states without labeling AGENTS.md as automatic', async () => {
      const managed = createWorld({
        items: [{ workspaceId: 'w', title: '项目' }],
        documentsFor: () => [
          document('handoff', '# 交接\n\n自动摘要\n', revision('a'), 'lf', {
            state: 'managed', updatedAt: '2026-12-26T06:07:08.000Z', turn: 2, sessionId: 's', run: { state: 'updated', turn: 2 },
          }),
          document('agents', '长期约定\n', revision('b')),
        ],
      })
      await settle(managed)
      const notes = byClass(managed.panel.element, 'auraf-handoff-auto')
      assert.equal(notes.length, 1)
      assert.equal(notes[0].props.role, 'status')
      assert.match(textOf(notes[0]), /Folio 已在上一会话回答结束后自动整理第 2 轮 · 2026-12-26 06:07:08 UTC/)
      assert.match(textOf(notes[0]), /直接编辑自动区块的正文会保留为手动内容.*自动标记行由 Folio 管理/)
      assert.match(textOf(notes[0]), /下一次回答后会更新这个自动交接区块/)
      assert.match(textOf(notes[0]), /区块外文字不会被自动删改，混合换行会按保存器规则统一/)
      assert.doesNotMatch(textOf(notes[0]), /追加新的自动交接区块/)
      button(managed.panel.element, '工作区规则').props.onClick()
      managed.panel.flush()
      assert.equal(byClass(managed.panel.element, 'auraf-handoff-auto').length, 0, 'AGENTS.md is never presented as automatically written')
      managed.panel.unmount()

      const states = [
        {
          auto: { state: 'manual', editedAuto: true }, text: /自动区块被改动，当前文字已原样保留。.*尝试在文末追加自动交接区块；已有文字不会被自动删改，混合换行会按保存器规则统一。.*若自动标记已损坏，会保留原稿并提示/,
        },
        {
          auto: { state: 'manual', editedAuto: false }, text: /当前是手动交接内容。.*尝试在文末追加自动交接区块；已有文字不会被自动删改，混合换行会按保存器规则统一。/,
        },
        {
          auto: { state: 'empty', editedAuto: false }, text: /尚无内容。上一会话回答自然结束后会由 Folio 自动写入；你也可以现在手动填写并保存/,
        },
        {
          auto: { state: 'manual', editedAuto: false, run: { state: 'working', turn: 3 } },
          text: /正在把这个会话整理成交接/,
        },
        {
          auto: { state: 'managed', updatedAt: '2026-12-26T06:07:08.000Z', turn: 2, run: { state: 'failed', message: '自动整理超时，原有交接未改动。', turn: 3 } },
          text: /上一次自动交接没有写入：自动整理超时，原有交接未改动。.*下一次回答自然结束后会再试/,
        },
        {
          auto: { state: 'managed', updatedAt: '2026-12-26T06:07:08.000Z', turn: 2, run: { state: 'failed', message: '自动交接标记不完整或有歧义（automatic handoff markers are ambiguous or incomplete）；HANDOFF.md 未改动。请先修复或删除这些自动标记行。', turn: 3 } },
          text: /请先修复或删除这些自动标记行。.*请先按提示修复 HANDOFF.md；修好前下一轮也无法自动更新。/,
          absent: /下一次回答自然结束后会再试/,
        },
        {
          auto: { state: 'managed', updatedAt: '2026-12-26T06:07:08.000Z', turn: 2, run: { state: 'skipped', message: '文件在自动整理期间被修改，已保留最新内容；下一轮回答后会再更新。', turn: 3 } },
          text: /文件在自动整理期间被修改/,
        },
      ]
      for (const item of states) {
        const world = createWorld({
          items: [{ workspaceId: 'w', title: '项目' }],
          documentsFor: () => [
            item.auto.state === 'empty' ? document('handoff', null, null, 'lf', item.auto) : document('handoff', '# 交接\n', revision('c'), 'lf', item.auto),
            document('agents', null),
          ],
        })
        await settle(world)
        const note = byClass(world.panel.element, 'auraf-handoff-auto')
        assert.equal(note.length, 1)
        assert.match(textOf(note[0]), item.text)
        if (item.absent) assert.doesNotMatch(textOf(note[0]), item.absent)
        world.panel.unmount()
      }
    })

    await check('saving an edited handoff adopts the server auto description instead of claiming it is still managed', async () => {
      const original = document('handoff', '# 交接\n\n<!-- auto block -->\n', revision('a'), 'lf', {
        state: 'managed', updatedAt: '2026-12-26T06:07:08.000Z', turn: 2, run: { state: 'updated', turn: 2 },
      })
      const saves = []
      const world = createWorld({
        items: [{ workspaceId: 'w', title: '项目' }],
        documentsFor: () => [original, document('agents', null)],
        save: (body) => {
          saves.push(body)
          return Promise.resolve(response({
            ok: true,
            document: document('handoff', body.content, revision('b'), 'lf', {
              state: 'manual', editedAuto: true, run: { state: 'updated', turn: 2 },
            }),
          }))
        },
      })
      await settle(world)
      assert.match(textOf(byClass(world.panel.element, 'auraf-handoff-auto')[0]), /自动整理第 2 轮/)
      textarea(world.panel.element).props.onChange({ target: { value: '# 我改写的交接\n' } })
      world.panel.flush()
      button(world.panel.element, '保存 HANDOFF.md').props.onClick()
      await settle(world)
      assert.equal(saves.length, 1)
      assert.equal(saves[0].content, '# 我改写的交接\n')
      assert.equal(textarea(world.panel.element).props.value, '# 我改写的交接\n')
      assert.equal(stateText(world.panel.element), '已保存')
      assert.match(textOf(byClass(world.panel.element, 'auraf-handoff-auto')[0]), /自动区块被改动，当前文字已原样保留。/)
      world.panel.unmount()
    })

    await check('heap alert stays silent below the warning line and appears with handoff action at 70 percent', async () => {
      const world = createWorld({
        items: [{ workspaceId: 'w', title: '项目' }],
        documentsFor: () => [document('handoff', '# 交接\n', revision('a')), document('agents', null)],
        memory: { memory: { usedBytes: 690, limitBytes: 1000, totalBytes: 1000, rssBytes: 2000, sampledAt: 1 } },
      })
      await settle(world)
      const quiet = world.hooks.mount(world.Overlay, { openHandoff() { world.selectedPanels.push('auraf-handoff') } })
      try {
        await settleOverlay(quiet)
        assert.equal(quiet.element, null)
      } finally {
        quiet.unmount()
        world.panel.unmount()
      }

      const alertWorld = createWorld({
        items: [{ workspaceId: 'w', title: '项目' }],
        documentsFor: () => [document('handoff', '# 交接\n', revision('a')), document('agents', null)],
        memory: { memory: { usedBytes: 700 * 1024 * 1024, limitBytes: 1000 * 1024 * 1024, totalBytes: 1000 * 1024 * 1024, rssBytes: 2000, sampledAt: 1 } },
      })
      await settle(alertWorld)
      const overlay = alertWorld.hooks.mount(alertWorld.Overlay, { openHandoff() { alertWorld.selectedPanels.push('auraf-handoff') } })
      try {
        await settleOverlay(overlay)
        const alert = findOne(overlay.element, (node) => node.props && node.props['data-auraf-heap-alert'] === 'warn')
        assert.equal(alert.props.role, 'status')
        assert.match(textOf(alert), /Host 堆内存偏高/)
        assert.match(textOf(alert), /70%.*0\.7 \/ 1\.0 GiB/)
        button(overlay.element, '去交接').props.onClick()
        assert.deepEqual(alertWorld.selectedPanels, ['auraf-handoff'])
        button(overlay.element, '稍后').props.onClick()
        overlay.flush()
        assert.equal(overlay.element, null)
      } finally {
        overlay.unmount()
        alertWorld.panel.unmount()
      }
    })

    await check('heap alert raises an assertive warning at 85 percent', async () => {
      const world = createWorld({
        items: [{ workspaceId: 'w', title: '项目' }],
        documentsFor: () => [document('handoff', '# 交接\n', revision('a')), document('agents', null)],
        memory: { memory: { usedBytes: 850 * 1024 * 1024, limitBytes: 1000 * 1024 * 1024, totalBytes: 1000 * 1024 * 1024, rssBytes: 2000, sampledAt: 1 } },
      })
      await settle(world)
      const overlay = world.hooks.mount(world.Overlay, { openHandoff() {} })
      try {
        await settleOverlay(overlay)
        const alert = findOne(overlay.element, (node) => node.props && node.props['data-auraf-heap-alert'] === 'urgent')
        assert.equal(alert.props.role, 'alert')
        assert.match(textOf(alert), /Host 堆内存即将耗尽/)
        assert.match(textOf(alert), /85%/)
      } finally {
        overlay.unmount()
        world.panel.unmount()
      }
    })

    console.log(`\n${passed} client checks passed`)
  } finally {
    // No timers, servers or files are created by the hook tests.
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
