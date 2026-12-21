'use strict'

/**
 * Run the real Rail browser client against a controllable version of its
 * desktop bridge. Unread intents are optimistic on screen, but a rejected
 * store write must remain pending, survive a reload, and win over an older
 * authoritative answer. The bridge's Rust/HTTP rejection paths are covered by
 * cargo tests; here `enqueue` rejects or resolves exactly like `bridge.settle`.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
const code = fs.readFileSync(path.join(root, 'packages', 'rail', 'client.js'), 'utf8')
const UNSEEN = 'auraf.unread.v2'
const MIGRATED = 'auraf.unread.shared'
const SEEDED = 'auraf.unread.legacy-seeded.v1'
const PENDING = 'auraf.unread.pending.v1'
const INTENT = 'auraf.unread.intent.v1.'
const LEGACY_INTENT = 'auraf.unread.migrated.v1.'
const LEGACY_READY = 'auraf.unread.migrated.ready.v1'
const RETRY_MS = 30000
const noop = () => {}

function makeStorage(initial) {
  const data = new Map(Object.entries(initial || {}))
  return {
    getItem: (key) => (data.has(String(key)) ? data.get(String(key)) : null),
    setItem: (key, value) => data.set(String(key), String(value)),
    removeItem: (key) => data.delete(String(key)),
    key: (index) => Array.from(data.keys())[index] || null,
    get length() { return data.size },
  }
}

function makeFlakyStorage(initial) {
  const base = makeStorage(initial)
  const gate = {
    reads: false,
    removes: false,
    blockIntentWrites: false,
    blockMigrationWrites: false,
    blockLegacyRemove: false,
    failOnce: new Set(),
  }
  return {
    gate,
    getItem: (key) => {
      if (gate.reads) throw new Error('storage read unavailable')
      return base.getItem(key)
    },
    setItem: (key, value) => {
      if (gate.blockIntentWrites && String(key).startsWith(INTENT)) throw new Error('storage write unavailable')
      if (gate.blockMigrationWrites && String(key).startsWith(LEGACY_INTENT)) throw new Error('storage write unavailable')
      base.setItem(key, value)
    },
    removeItem: (key) => {
      if (gate.blockLegacyRemove && key === PENDING) throw new Error('legacy key removal unavailable')
      if (gate.removes || gate.failOnce.has(key)) {
        gate.failOnce.delete(key)
        throw new Error('storage remove unavailable')
      }
      base.removeItem(key)
    },
    key: (index) => {
      if (gate.reads) throw new Error('storage enumeration unavailable')
      return base.key(index)
    },
    get length() {
      if (gate.reads) throw new Error('storage length unavailable')
      return base.length
    },
  }
}

function makeLocks() {
  const tails = new Map()
  const state = { active: 0, maxActive: 0, requests: 0 }
  return {
    state,
    request(name, callback) {
      state.requests += 1
      const previous = tails.get(name) || Promise.resolve()
      const run = previous.then(async () => {
        state.active += 1
        state.maxActive = Math.max(state.maxActive, state.active)
        try {
          return await callback()
        } finally {
          state.active -= 1
        }
      })
      tails.set(name, run.then(noop, noop))
      return run
    },
  }
}

function makeClock(start) {
  const clock = { now: start || 1000000 }
  class ClockDate extends Date {
    static now() { return clock.now }
  }
  return { clock, ClockDate }
}

function makeElement() {
  return {
    style: {},
    dataset: {},
    classList: { add: noop, remove: noop, contains: () => false },
    setAttribute: noop,
    removeAttribute: noop,
    appendChild: noop,
    removeChild: noop,
    remove: noop,
    addEventListener: noop,
    removeEventListener: noop,
  }
}

function createClient(storage, ClockDate, transport, options) {
  const desktop = !options || options.desktop !== false
  let definition
  let timerSeq = 0
  const timers = new Map()
  const setTimer = (fn, ms) => {
    const id = (timerSeq += 1)
    timers.set(id, { fn, ms })
    return id
  }
  const clearTimer = (id) => timers.delete(id)
  const window = {
    localStorage: storage,
    __AURAFOLIO_DESKTOP__: desktop,
    __ModuleLoader__: { load: (spec) => { definition = spec } },
    addEventListener: noop,
    removeEventListener: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
  }
  const document = {
    visibilityState: 'visible',
    title: '',
    body: makeElement(),
    head: { appendChild: noop },
    createElement: makeElement,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: noop,
    removeEventListener: noop,
  }
  const sandbox = {
    window,
    document,
    console: { log: noop, warn: noop, error: noop },
    setTimeout: setTimer,
    clearTimeout: clearTimer,
    setInterval: () => 0,
    clearInterval: noop,
    navigator: { userAgent: 'test' },
    Date: ClockDate,
  }
  if (options && options.locks) sandbox.navigator.locks = options.locks
  if (!options || options.abortController !== false) sandbox.AbortController = AbortController
  if (options && typeof options.fetch === 'function') sandbox.fetch = options.fetch
  vm.createContext(sandbox)
  vm.runInContext(code, sandbox, { filename: 'packages/rail/client.js' })
  assert.equal(definition.id, '@aurafolio/rail')
  const ReactStub = {
    createElement: () => null,
    useState: () => [null, noop],
    useRef: () => ({ current: null }),
    useEffect: noop,
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  }
  const plugin = definition.factory((name) => {
    if (name === 'react') return ReactStub
    throw new Error('unexpected require ' + name)
  })
  const ctx = {
    aurafolio: {
      features: { register: noop },
      prefs: { get: () => ({ remotePanel: true }), subscribe: () => noop },
      version: 'test',
      formatRelative: () => '',
    },
    slots: {
      inject: (_name, callback) => {
        const dispose = callback()
        return typeof dispose === 'function' ? dispose : noop
      },
      register: () => noop,
    },
    uiWorkspace: {
      openSession: noop,
      archiveSession: async () => {},
      pickDirectory: async () => null,
      startSession: noop,
    },
    workspaces: {
      rename: async () => {},
      delete: async () => {},
      insertSessionBefore: async () => {},
      create: async () => {},
    },
    layout: { selectPanel: noop, panelInfo: { get: () => ({ activePanelId: null }), subscribe: () => noop } },
    remote: {},
    inject: noop,
    effect: (effect) => {
      const dispose = effect()
      if (typeof dispose === 'function') dispose()
      return noop
    },
  }
  plugin.apply(ctx)
  const store = window.__aurafUnreadStore
  assert.equal(typeof store, 'object')
  // Rail normally owns this object and calls the real Tauri command here. Keep
  // the same enqueue contract but let each test decide when and how it settles.
  // A null transport leaves the real queue wrapper in place for one test below.
  if (transport && window.__aurafBridge) window.__aurafBridge.enqueue = (op, timeoutMs) => transport(op, timeoutMs)
  const fireTimers = () => {
    const ready = Array.from(timers.values())
    timers.clear()
    for (const timer of ready) timer.fn()
  }
  return { store, bridge: window.__aurafBridge, fireTimers }
}

const visible = (store) => JSON.stringify(Array.from(store.read()))
const pending = (store) => JSON.stringify(store.pending())
const ops = (calls) => JSON.stringify(calls)
const parse = (raw) => JSON.parse(raw)
function journal(storage) {
  const records = []
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index)
    if (!key) continue
    const committedLegacy = storage.getItem(LEGACY_READY) === '1' && key.startsWith(LEGACY_INTENT)
    if (!key.startsWith(INTENT) && !committedLegacy) continue
    const record = parse(storage.getItem(key))
    if (record && typeof record.id === 'string' && record.id && typeof record.wanted === 'boolean') {
      records.push({ key, ...record })
    }
  }
  records.sort((first, second) => first.order - second.order || (first.key < second.key ? -1 : first.key > second.key ? 1 : 0))
  const latest = new Map()
  for (const record of records) latest.set(record.id, record.wanted)
  const result = { mark: [], ack: [] }
  for (const [id, wanted] of latest) (wanted ? result.mark : result.ack).push(id)
  return result
}

function memoryServer(initial) {
  let unread = Array.from(initial || [])
  return {
    get unread() { return Array.from(unread) },
    setUnread(next) { unread = Array.from(next) },
    handle(op) {
      if (op.op === 'unread-read') return Promise.resolve({ unread: Array.from(unread) })
      if (op.op !== 'unread-apply') throw new Error('unexpected bridge operation ' + op.op)
      for (const id of op.mark || []) {
        if (typeof id === 'string' && id !== '' && !unread.includes(id)) unread.push(id)
      }
      if ((op.ack || []).length > 0) {
        const ack = new Set(op.ack)
        unread = unread.filter((id) => !ack.has(id))
      }
      return Promise.resolve({ unread: Array.from(unread) })
    },
  }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

const turn = () => new Promise((resolve) => setImmediate(resolve))
async function until(predicate, label) {
  for (let i = 0; i < 100; i += 1) {
    if (predicate()) return
    await turn()
  }
  throw new Error('timed out waiting for ' + label)
}

const cases = []
async function test(name, fn) {
  await fn()
  cases.push(name)
  console.log('PASS  ' + name)
}

async function main() {
  await test('legacy local marks migrate before the first read and confirm only after success', async () => {
    const storage = makeStorage({ [UNSEEN]: JSON.stringify(['legacy']) })
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    const calls = []
    const { store } = createClient(storage, ClockDate, (op, timeoutMs) => {
      calls.push(op)
      assert.equal(timeoutMs, 4000)
      return server.handle(op)
    })
    assert.equal(visible(store), JSON.stringify(['legacy']), 'offline mirror is visible immediately')
    assert.equal(pending(store), JSON.stringify({ mark: ['legacy'], ack: [] }), 'migration is an ordinary durable intent')
    assert.equal(journal(storage).mark[0], 'legacy')
    assert.equal(storage.getItem(PENDING), null, 'the legacy whole-map journal is consumed')
    assert.equal(storage.getItem(SEEDED), '1', 'the one-time copy is recorded separately')
    assert.equal(storage.getItem(MIGRATED), null)

    await store.hydrate()
    assert.equal(ops(calls), JSON.stringify([{ op: 'unread-apply', mark: ['legacy'], ack: [] }]))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['legacy']))
    assert.equal(visible(store), JSON.stringify(['legacy']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(storage.getItem(MIGRATED), '1')
    assert.equal(storage.getItem(SEEDED), '1')
    assert.equal(store.retryAt(), 0)
    assert.equal(clock.now, 1000000)
  })

  await test('a rejection keeps intent, clicks during backoff coalesce, and retry adopts the confirmed set', async () => {
    const storage = makeStorage({})
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    const calls = []
    let reject = true
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      if (reject) {
        reject = false
        return Promise.reject(new Error('helper unavailable'))
      }
      return server.handle(op)
    })

    await store.mark(['a'])
    assert.equal(calls.length, 1)
    assert.equal(ops(calls), JSON.stringify([{ op: 'unread-apply', mark: ['a'], ack: [] }]))
    assert.equal(visible(store), JSON.stringify(['a']), 'optimistic dot remains')
    assert.equal(pending(store), JSON.stringify({ mark: ['a'], ack: [] }), 'failed write is still owed')
    assert.equal(journal(storage).mark[0], 'a')
    assert.equal(storage.getItem(MIGRATED), null, 'failed migration is not marked complete')
    assert.equal(store.retryAt(), clock.now + RETRY_MS)

    await store.clear(['a'])
    await store.mark(['b'])
    assert.equal(calls.length, 1, 'new clicks do not bypass the retry gate')
    assert.equal(visible(store), JSON.stringify(['b']))
    assert.equal(pending(store), JSON.stringify({ mark: ['b'], ack: ['a'] }), 'latest intent per id is retained')
    assert.equal(JSON.stringify(parse(storage.getItem(UNSEEN))), JSON.stringify(['b']))
    assert.equal(journal(storage).ack[0], 'a')

    clock.now += RETRY_MS - 1
    await store.hydrate()
    assert.equal(calls.length, 1)
    assert.equal(visible(store), JSON.stringify(['b']), 'a gated hydrate does not overwrite optimistic state')

    clock.now += 1
    await store.hydrate()
    assert.equal(calls.length, 2)
    assert.equal(calls[1].op, 'unread-apply', 'pending intent is flushed before the periodic read')
    assert.equal(ops(calls[1].ack), JSON.stringify(['a']))
    assert.equal(ops(calls[1].mark), JSON.stringify(['b']))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['b']))
    assert.equal(visible(store), JSON.stringify(['b']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(storage.getItem(MIGRATED), '1')
    assert.equal(store.retryAt(), 0)

    server.setUnread(['remote'])
    await store.hydrate()
    assert.equal(calls.length, 3)
    assert.equal(calls[2].op, 'unread-read')
    assert.equal(visible(store), JSON.stringify(['remote']), 'clean reads still adopt another client changes')
  })

  await test('a slow response cannot erase a newer opposite intent or a click made while it was in flight', async () => {
    const storage = makeStorage({ [MIGRATED]: '1' })
    const { ClockDate } = makeClock()
    const server = memoryServer([])
    const gates = [deferred(), deferred()]
    const calls = []
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      const gate = gates[calls.length - 1]
      if (!gate) throw new Error('unexpected extra unread request')
      return gate.promise.then(() => server.handle(op))
    })

    const first = store.mark(['a', 'b'])
    await until(() => calls.length === 1, 'first unread-apply')
    assert.equal(JSON.stringify(calls[0]), JSON.stringify({ op: 'unread-apply', mark: ['a', 'b'], ack: [] }))

    const opposite = store.clear(['a'])
    const added = store.mark(['c'])
    assert.equal(visible(store), JSON.stringify(['b', 'c']))
    assert.equal(pending(store), JSON.stringify({ mark: ['b', 'c'], ack: ['a'] }))

    gates[0].resolve()
    await until(() => calls.length === 2, 'follow-up unread-apply')
    assert.equal(calls[1].op, 'unread-apply')
    assert.equal(ops(calls[1].mark), JSON.stringify(['c']), 'only intents absent from the first snapshot are resent')
    assert.equal(ops(calls[1].ack), JSON.stringify(['a']), 'opposite intent survives the older mark confirmation')
    assert.equal(visible(store), JSON.stringify(['b', 'c']), 'newer local intent wins over the first response')
    assert.notEqual(pending(store), JSON.stringify({ mark: [], ack: [] }))

    gates[1].resolve()
    await Promise.all([first, opposite, added])
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['b', 'c']))
    assert.equal(visible(store), JSON.stringify(['b', 'c']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(calls.length, 2)
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
  })

  await test('a failed ack survives a client reload and is applied before reading the newer shared set', async () => {
    const storage = makeStorage({ [UNSEEN]: JSON.stringify(['old']), [MIGRATED]: '1' })
    const clock = makeClock()
    const server = memoryServer(['old'])
    const failedCalls = []
    const { store: first } = createClient(storage, clock.ClockDate, (op) => {
      failedCalls.push(op)
      return Promise.reject(new Error('store busy'))
    })
    await first.clear(['old'])
    assert.equal(visible(first), JSON.stringify([]))
    assert.equal(pending(first), JSON.stringify({ mark: [], ack: ['old'] }))
    assert.equal(JSON.stringify(journal(storage).ack), JSON.stringify(['old']))
    assert.equal(JSON.stringify(parse(storage.getItem(UNSEEN))), JSON.stringify([]))
    assert.equal(failedCalls.length, 1)

    // Meanwhile another surface wrote an unrelated result. The restarted client
    // must deliver its ack, not lose it to a clean GET of this newer snapshot.
    server.setUnread(['old', 'remote-new'])
    const reloadedCalls = []
    const { store: second } = createClient(storage, clock.ClockDate, (op) => {
      reloadedCalls.push(op)
      return server.handle(op)
    })
    assert.equal(visible(second), JSON.stringify([]), 'optimistic ack still visible before the request')
    assert.equal(pending(second), JSON.stringify({ mark: [], ack: ['old'] }))
    await second.hydrate()
    assert.equal(reloadedCalls.length, 1)
    assert.equal(reloadedCalls[0].op, 'unread-apply')
    assert.equal(ops(reloadedCalls[0].ack), JSON.stringify(['old']))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['remote-new']))
    assert.equal(visible(second), JSON.stringify(['remote-new']))
    assert.equal(pending(second), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
  })

  await test('a malformed success is treated as failure and a later confirmation clears the intent', async () => {
    const storage = makeStorage({ [MIGRATED]: '1' })
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    const calls = []
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      if (calls.length === 1) return Promise.resolve({})
      return server.handle(op)
    })
    await store.mark(['x'])
    assert.equal(calls.length, 1)
    assert.equal(visible(store), JSON.stringify(['x']))
    assert.equal(pending(store), JSON.stringify({ mark: ['x'], ack: [] }), 'resolved transport without a snapshot is not success')
    assert.equal(store.retryAt(), clock.now + RETRY_MS)
    clock.now += RETRY_MS
    await store.hydrate()
    assert.equal(calls.length, 2)
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['x']))
    assert.equal(visible(store), JSON.stringify(['x']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
  })

  await test('the real desktop bridge rejects on ok:false and the queued click succeeds on the next retry', async () => {
    const storage = makeStorage({ [MIGRATED]: '1' })
    const { clock, ClockDate } = makeClock()
    const { store, bridge } = createClient(storage, ClockDate, null)
    const first = store.mark(['a'])
    let queued
    await until(() => {
      queued = bridge.take()
      return queued.length > 0
    }, 'real bridge unread-apply')
    assert.equal(queued.length, 1)
    assert.equal(queued[0].op, 'unread-apply')
    assert.equal(ops(queued[0].mark), JSON.stringify(['a']))
    bridge.settle(queued[0].id, false, 'unread store write failed')
    await first
    assert.equal(visible(store), JSON.stringify(['a']))
    assert.equal(pending(store), JSON.stringify({ mark: ['a'], ack: [] }))
    assert.equal(store.retryAt(), clock.now + RETRY_MS)

    clock.now += RETRY_MS
    const retried = store.hydrate()
    queued = []
    await until(() => {
      queued = bridge.take()
      return queued.length > 0
    }, 'real bridge retry')
    assert.equal(queued.length, 1)
    assert.equal(queued[0].op, 'unread-apply')
    bridge.settle(queued[0].id, true, { unread: ['a'] })
    await retried
    assert.equal(visible(store), JSON.stringify(['a']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(store.retryAt(), 0)
  })

  await test('a phone POST HTTP 500 is a rejection, not success, and its queued click is retried over fetch', async () => {
    const storage = makeStorage({ [MIGRATED]: '1' })
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    const calls = []
    let fail = true
    const fetchFake = (url, init) => {
      calls.push({ url, init })
      if (fail) {
        return Promise.resolve({
          ok: false,
          status: 500,
          json: () => Promise.resolve({ error: 'unread store write failed' }),
        })
      }
      const body = JSON.parse(init.body)
      return server.handle({ op: 'unread-apply', mark: body.mark, ack: body.ack }).then((payload) => ({
        ok: true,
        status: 200,
        json: () => Promise.resolve(payload),
      }))
    }
    const { store, bridge } = createClient(storage, ClockDate, null, { desktop: false, fetch: fetchFake })
    assert.equal(bridge, undefined, 'phone pages do not expose a desktop bridge')
    await store.mark(['phone'])
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/__aura/unread')
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].init.credentials, 'same-origin')
    assert.equal(calls[0].init.headers['content-type'], 'application/json')
    assert.equal(ops(JSON.parse(calls[0].init.body)), JSON.stringify({ mark: ['phone'], ack: [] }))
    assert.equal(visible(store), JSON.stringify(['phone']))
    assert.equal(pending(store), JSON.stringify({ mark: ['phone'], ack: [] }))
    assert.equal(store.retryAt(), clock.now + RETRY_MS)

    fail = false
    clock.now += RETRY_MS
    await store.hydrate()
    assert.equal(calls.length, 2)
    assert.equal(calls[1].init.method, 'POST', 'retry sends the owed intent before any read')
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['phone']))
    assert.equal(visible(store), JSON.stringify(['phone']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
  })

  await test('a reload before confirmation never reseeds already-confirmed shared marks', async () => {
    const storage = makeStorage({ [UNSEEN]: JSON.stringify(['a']) })
    const clock = makeClock()
    const server = memoryServer([])
    const firstGate = deferred()
    const firstCalls = []
    let firstRequests = 0
    const { store: first } = createClient(storage, clock.ClockDate, (op) => {
      firstCalls.push(op)
      firstRequests += 1
      if (firstRequests === 1) return firstGate.promise.then(() => server.handle(op))
      return Promise.reject(new Error('second write failed'))
    })
    assert.equal(storage.getItem(SEEDED), '1')
    assert.equal(storage.getItem(MIGRATED), null)
    assert.equal(pending(first), JSON.stringify({ mark: ['a'], ack: [] }))

    const started = first.hydrate()
    await until(() => firstCalls.length === 1, 'first migration write')
    const added = first.mark(['b'])
    assert.equal(pending(first), JSON.stringify({ mark: ['a', 'b'], ack: [] }))
    firstGate.resolve()
    await Promise.all([started, added])
    assert.equal(firstCalls.length, 2)
    assert.equal(ops(firstCalls[0].mark), JSON.stringify(['a']))
    assert.equal(ops(firstCalls[1].mark), JSON.stringify(['b']))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['a']), 'second write failed')
    assert.equal(visible(first), JSON.stringify(['a', 'b']))
    assert.equal(pending(first), JSON.stringify({ mark: ['b'], ack: [] }))
    assert.equal(storage.getItem(MIGRATED), null, 'other pending intent delays the confirmation flag')
    assert.equal(JSON.stringify(journal(storage).mark), JSON.stringify(['b']))

    // Another surface acknowledges a. The old client's mirror still says a and b,
    // and b's write is still owed. Reloading must carry only b, not re-mark a.
    server.setUnread([])
    const reloadCalls = []
    const { store: second } = createClient(storage, clock.ClockDate, (op) => {
      reloadCalls.push(op)
      return server.handle(op)
    })
    assert.equal(visible(second), JSON.stringify(['a', 'b']), 'local mirror is still optimistically visible')
    assert.equal(pending(second), JSON.stringify({ mark: ['b'], ack: [] }), 'only the copied journal is reloaded')
    await second.hydrate()
    assert.equal(reloadCalls.length, 1)
    assert.equal(reloadCalls[0].op, 'unread-apply')
    assert.equal(ops(reloadCalls[0].mark), JSON.stringify(['b']))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['b']))
    assert.equal(visible(second), JSON.stringify(['b']))
    assert.equal(pending(second), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(storage.getItem(MIGRATED), '1')
  })

  await test('a stalled phone fetch times out, aborts, and releases the unread queue for retry', async () => {
    const storage = makeStorage({ [MIGRATED]: '1' })
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    const calls = []
    let aborts = 0
    const fetchFake = (url, init) => {
      calls.push({ url, init })
      if (calls.length === 1) {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            aborts += 1
            reject(new Error('aborted'))
          }, { once: true })
        })
      }
      const body = JSON.parse(init.body)
      return server.handle({ op: 'unread-apply', mark: body.mark, ack: body.ack }).then((payload) => ({
        ok: true,
        status: 200,
        json: () => Promise.resolve(payload),
      }))
    }
    const { store, fireTimers } = createClient(storage, ClockDate, null, { desktop: false, fetch: fetchFake })
    const first = store.mark(['stalled'])
    await until(() => calls.length === 1, 'stalled phone request')
    let settled = false
    first.then(() => { settled = true })
    await turn()
    assert.equal(settled, false, 'the request is still waiting for the server')

    const startedAt = clock.now
    clock.now += 4000
    fireTimers()
    await first
    assert.equal(aborts, 1, 'the timeout aborts the in-flight fetch')
    assert.equal(calls.length, 1)
    assert.equal(visible(store), JSON.stringify(['stalled']))
    assert.equal(pending(store), JSON.stringify({ mark: ['stalled'], ack: [] }))
    assert.equal(store.retryAt(), clock.now + RETRY_MS, 'failure time starts the normal backoff')
    assert.ok(clock.now - startedAt >= 4000)

    clock.now += RETRY_MS
    const retried = store.hydrate()
    await until(() => calls.length === 2, 'retry after stalled phone request')
    assert.equal(calls[1].init.method, 'POST')
    assert.equal(ops(JSON.parse(calls[1].init.body).mark), JSON.stringify(['stalled']))
    await retried
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['stalled']))
    assert.equal(visible(store), JSON.stringify(['stalled']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
  })

  await test('a stalled response body still times out and recovers when AbortController is unavailable', async () => {
    const storage = makeStorage({ [MIGRATED]: '1' })
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    let calls = 0
    const fetchFake = (url, init) => {
      calls += 1
      assert.equal(init.signal, undefined, 'no signal is attached without AbortController')
      if (calls === 1) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => new Promise(() => {}),
        })
      }
      const body = JSON.parse(init.body)
      return server.handle({ op: 'unread-apply', mark: body.mark, ack: body.ack }).then((payload) => ({
        ok: true,
        status: 200,
        json: () => Promise.resolve(payload),
      }))
    }
    const { store, fireTimers } = createClient(storage, ClockDate, null, {
      desktop: false,
      fetch: fetchFake,
      abortController: false,
    })
    const first = store.mark(['body-hang'])
    await until(() => calls === 1, 'response with a stalled body')
    clock.now += 4000
    fireTimers()
    await first
    assert.equal(calls, 1)
    assert.equal(visible(store), JSON.stringify(['body-hang']))
    assert.equal(pending(store), JSON.stringify({ mark: ['body-hang'], ack: [] }))
    assert.equal(store.retryAt(), clock.now + RETRY_MS)

    clock.now += RETRY_MS
    const retried = store.hydrate()
    await until(() => calls === 2, 'retry after a stalled body')
    await retried
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['body-hang']))
    assert.equal(visible(store), JSON.stringify(['body-hang']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
  })

  await test('the round-12 whole-map journal is migrated into ordered intents before any write', async () => {
    const storage = makeStorage({
      [PENDING]: JSON.stringify({ mark: ['m', 'x', 'x'], ack: ['x', 'n', ''] }),
      [MIGRATED]: '1',
    })
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    const calls = []
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      return server.handle(op)
    })
    assert.equal(storage.getItem(PENDING), null)
    assert.equal(pending(store), JSON.stringify({ mark: ['m'], ack: ['x', 'n'] }))
    await store.hydrate()
    assert.equal(calls.length, 1)
    assert.equal(ops(calls[0].mark), JSON.stringify(['m']))
    assert.equal(ops(calls[0].ack), JSON.stringify(['x', 'n']))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
  })

  await test('one tab delivering its mark also delivers another tab\'s failed intent without erasing it', async () => {
    const storage = makeStorage()
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    const callsA = []
    const { store: first } = createClient(storage, ClockDate, (op) => {
      callsA.push(op)
      if (op.op === 'unread-read') return server.handle(op)
      return Promise.reject(new Error('tab A write failed'))
    })
    await first.mark(['a'])
    assert.equal(pending(first), JSON.stringify({ mark: ['a'], ack: [] }))
    assert.equal(journal(storage).mark[0], 'a', 'the failed intent is in its own durable record')
    assert.equal(first.retryAt(), clock.now + RETRY_MS)

    const callsB = []
    const { store: second } = createClient(storage, ClockDate, (op) => {
      callsB.push(op)
      return server.handle(op)
    })
    assert.equal(pending(second), JSON.stringify({ mark: ['a'], ack: [] }), 'new tab reads the owed intent')
    await second.mark(['b'])
    assert.equal(callsB.length, 1)
    assert.equal(ops(callsB[0].mark), JSON.stringify(['a', 'b']))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['a', 'b']))
    assert.equal(pending(second), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))

    // A's memory still remembers its failed write. Before retrying it must
    // reread the shared record log, notice B already confirmed it, and only GET.
    clock.now += RETRY_MS
    await first.hydrate()
    assert.equal(callsA.length, 2)
    assert.equal(callsA[1].op, 'unread-read')
    assert.equal(pending(first), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(visible(first), JSON.stringify(['a', 'b']))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['a', 'b']))
  })

  await test('a new intent made in another tab during an in-flight write survives and is drained next', async () => {
    const storage = makeStorage()
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    const firstGate = deferred()
    const callsB = []
    const { store: second } = createClient(storage, ClockDate, (op) => {
      callsB.push(op)
      if (callsB.length === 1) return firstGate.promise.then(() => server.handle(op))
      return server.handle(op)
    })
    const sendingB = second.mark(['b'])
    await until(() => callsB.length === 1, 'first tab in-flight write')

    const callsA = []
    const { store: first } = createClient(storage, ClockDate, (op) => {
      callsA.push(op)
      if (op.op === 'unread-read') return server.handle(op)
      return Promise.reject(new Error('tab A write failed'))
    })
    await first.mark(['c'])
    assert.equal(callsA.length, 1)
    assert.equal(ops(callsA[0].mark), JSON.stringify(['b', 'c']), 'A also observes B\'s still-unconfirmed intent')
    assert.equal(pending(first), JSON.stringify({ mark: ['b', 'c'], ack: [] }))

    firstGate.resolve()
    await sendingB
    assert.equal(callsB.length, 2)
    assert.equal(ops(callsB[0].mark), JSON.stringify(['b']), 'only the first snapshot is sent while it is in flight')
    assert.equal(ops(callsB[1].mark), JSON.stringify(['c']), 'the later intent from the other tab is picked up')
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['b', 'c']))
    assert.equal(pending(second), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))

    clock.now += RETRY_MS
    await first.hydrate()
    assert.equal(callsA.length, 2)
    assert.equal(callsA[1].op, 'unread-read')
    assert.equal(visible(first), JSON.stringify(['b', 'c']))
    assert.equal(pending(first), JSON.stringify({ mark: [], ack: [] }))
  })

  await test('a newer acknowledgement in another tab dominates an older failed mark and clears both records', async () => {
    const storage = makeStorage()
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    const callsA = []
    const { store: first } = createClient(storage, ClockDate, (op) => {
      callsA.push(op)
      if (op.op === 'unread-read') return server.handle(op)
      return Promise.reject(new Error('tab A write failed'))
    })
    await first.mark(['a'])
    const callsB = []
    const { store: second } = createClient(storage, ClockDate, (op) => {
      callsB.push(op)
      return server.handle(op)
    })
    assert.equal(visible(second), JSON.stringify(['a']))
    await second.clear(['a'])
    assert.equal(callsB.length, 1)
    assert.equal(ops(callsB[0]), JSON.stringify({ op: 'unread-apply', mark: [], ack: ['a'] }))
    assert.equal(JSON.stringify(server.unread), JSON.stringify([]))
    assert.equal(visible(second), JSON.stringify([]))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(pending(second), JSON.stringify({ mark: [], ack: [] }))

    clock.now += RETRY_MS
    await first.hydrate()
    assert.equal(callsA.length, 2)
    assert.equal(callsA[1].op, 'unread-read')
    assert.equal(visible(first), JSON.stringify([]))
    assert.equal(pending(first), JSON.stringify({ mark: [], ack: [] }))
  })

  await test('a storage read outage after a failed write does not discard the in-memory intent', async () => {
    const storage = makeFlakyStorage()
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    const calls = []
    let failWrites = true
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      if (failWrites && op.op === 'unread-apply') return Promise.reject(new Error('write failed'))
      return server.handle(op)
    })
    await store.mark(['a'])
    assert.equal(pending(store), JSON.stringify({ mark: ['a'], ack: [] }))
    assert.equal(journal(storage).mark[0], 'a')

    failWrites = false
    storage.gate.reads = true
    clock.now += RETRY_MS
    await store.hydrate()
    assert.equal(calls.length, 2)
    assert.equal(calls[1].op, 'unread-apply', 'the in-memory journal record still has to be flushed')
    assert.equal(ops(calls[1].mark), JSON.stringify(['a']))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['a']))
    assert.equal(visible(store), JSON.stringify(['a']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    storage.gate.reads = false
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
  })

  await test('a failed journal cleanup reports failure, retains the intent, and converges after retry', async () => {
    const storage = makeFlakyStorage()
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    const calls = []
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      return server.handle(op)
    })
    storage.gate.removes = true
    await store.mark(['a'])
    assert.equal(calls.length, 1)
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['a']), 'server applied the write')
    assert.equal(visible(store), JSON.stringify(['a']))
    assert.equal(pending(store), JSON.stringify({ mark: ['a'], ack: [] }), 'unconfirmed local record stays owed')
    assert.equal(store.retryAt(), clock.now + RETRY_MS, 'cleanup failure is a failed write, not a success')
    assert.equal(journal(storage).mark[0], 'a')

    storage.gate.removes = false
    clock.now += RETRY_MS
    await store.hydrate()
    assert.equal(calls.length, 2)
    assert.equal(calls[1].op, 'unread-apply', 'idempotent apply is retried because confirmation was not recorded')
    assert.equal(ops(calls[1].mark), JSON.stringify(['a']))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['a']))
    assert.equal(visible(store), JSON.stringify(['a']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
  })

  await test('Web Locks lets an older in-flight mark finish before the other tab sends the newer acknowledgement', async () => {
    const storage = makeStorage()
    const { clock, ClockDate } = makeClock()
    const locks = makeLocks()
    const server = memoryServer([])
    const firstGate = deferred()
    const callsA = []
    const { store: first } = createClient(storage, ClockDate, (op) => {
      callsA.push(op)
      if (callsA.length === 1) return firstGate.promise.then(() => server.handle(op))
      return server.handle(op)
    }, { locks })
    const sendingA = first.mark(['x'])
    await until(() => callsA.length === 1, 'older mark in flight')
    assert.equal(JSON.stringify(server.unread), JSON.stringify([]), 'the older request has not reached the server yet')

    const callsB = []
    const { store: second } = createClient(storage, ClockDate, (op) => {
      callsB.push(op)
      return server.handle(op)
    }, { locks })
    assert.equal(visible(second), JSON.stringify(['x']))
    const sendingB = second.clear(['x'])
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(callsB.length, 0, 'the newer tab waits instead of overtaking the in-flight snapshot')
    assert.equal(pending(second), JSON.stringify({ mark: [], ack: ['x'] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: ['x'] }))

    firstGate.resolve()
    await Promise.all([sendingA, sendingB])
    assert.equal(callsA.length, 2)
    assert.equal(ops(callsA[0]), JSON.stringify({ op: 'unread-apply', mark: ['x'], ack: [] }))
    assert.equal(ops(callsA[1]), JSON.stringify({ op: 'unread-apply', mark: [], ack: ['x'] }))
    assert.equal(callsB.length, 0, 'the first tab drained the newer intent after its older response')
    assert.equal(JSON.stringify(server.unread), JSON.stringify([]))
    assert.equal(visible(first), JSON.stringify([]))
    assert.equal(visible(second), JSON.stringify([]))
    assert.equal(pending(first), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(pending(second), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(locks.state.maxActive, 1, 'the same-origin critical section is never held by two tabs at once')
    assert.equal(locks.state.requests, 4, 'two serialized startup tasks plus the mark and clear tasks all took the same lock')
    void clock
  })

  await test('legacy migration keeps the old journal until all staged records commit, then retries without waiting for reload', async () => {
    const legacy = JSON.stringify({ mark: ['m'], ack: ['n'] })
    const storage = makeFlakyStorage({ [PENDING]: legacy, [MIGRATED]: '1', [SEEDED]: '1' })
    storage.gate.blockMigrationWrites = true
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    const calls = []
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      return server.handle(op)
    })
    assert.equal(storage.getItem(PENDING), legacy, 'failed staging never deletes the source journal')
    assert.notEqual(storage.getItem(LEGACY_READY), '1')
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }), 'uncommitted staging is not visible as pending')
    assert.equal(visible(store), JSON.stringify([]))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
    await store.hydrate()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].op, 'unread-read', 'with no committed staging the read cannot pretend the old writes were flushed')
    assert.equal(JSON.stringify(server.unread), JSON.stringify([]))

    storage.gate.blockMigrationWrites = false
    await store.hydrate()
    assert.equal(calls.length, 2)
    assert.equal(calls[1].op, 'unread-apply')
    assert.equal(ops(calls[1].mark), JSON.stringify(['m']))
    assert.equal(ops(calls[1].ack), JSON.stringify(['n']))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['m']))
    assert.equal(storage.getItem(PENDING), null)
    assert.equal(storage.getItem(LEGACY_READY), '1')
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
    void clock
  })

  await test('a committed migration whose legacy-key removal failed never resurrects a cleared mark on reload', async () => {
    const old = JSON.stringify({ mark: ['x'] })
    const storage = makeFlakyStorage({ [PENDING]: old })
    storage.gate.blockLegacyRemove = true
    const { clock, ClockDate } = makeClock()
    const server = memoryServer(['x'])
    const calls = []
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      return server.handle(op)
    })
    assert.equal(storage.getItem(LEGACY_READY), '1')
    assert.equal(storage.getItem(PENDING), old, 'the unremoved source is retained as backup only')
    assert.equal(visible(store), JSON.stringify(['x']))
    await store.clear(['x'])
    assert.equal(JSON.stringify(server.unread), JSON.stringify([]))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))

    // A refresh in the same tab must also ignore the old key while READY exists.
    await store.hydrate()
    assert.equal(calls.length, 2)
    assert.equal(calls[1].op, 'unread-read')
    assert.equal(JSON.stringify(server.unread), JSON.stringify([]))
    assert.equal(visible(store), JSON.stringify([]))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))

    storage.gate.blockLegacyRemove = false
    const reloadCalls = []
    const { store: reloaded } = createClient(storage, ClockDate, (op) => {
      reloadCalls.push(op)
      return server.handle(op)
    })
    assert.equal(storage.getItem(PENDING), null, 'a later init may now clean up the backup')
    assert.equal(visible(reloaded), JSON.stringify([]))
    assert.equal(pending(reloaded), JSON.stringify({ mark: [], ack: [] }))
    await reloaded.hydrate()
    assert.equal(reloadCalls.length, 1)
    assert.equal(reloadCalls[0].op, 'unread-read')
    assert.equal(JSON.stringify(server.unread), JSON.stringify([]))
    void clock
  })

  await test('a partial cleanup failure never deletes the newer acknowledgement and reverts to the older mark', async () => {
    const storage = makeFlakyStorage()
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    const calls = []
    let failFirst = true
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      if (failFirst) {
        failFirst = false
        return Promise.reject(new Error('first mark failed'))
      }
      return server.handle(op)
    })
    await store.mark(['x'])
    assert.equal(pending(store), JSON.stringify({ mark: ['x'], ack: [] }))
    const oldKey = Array.from({ length: storage.length }, (_, index) => storage.key(index)).find((key) => key.startsWith(INTENT))
    assert.ok(oldKey)
    storage.gate.failOnce.add(oldKey)
    clock.now += RETRY_MS
    await store.clear(['x'])
    assert.equal(calls.length, 2)
    assert.equal(ops(calls[1]), JSON.stringify({ op: 'unread-apply', mark: [], ack: ['x'] }))
    assert.equal(JSON.stringify(server.unread), JSON.stringify([]), 'the newer acknowledgement reached the server')
    assert.equal(visible(store), JSON.stringify([]))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: ['x'] }), 'partial deletion must leave the newer desired intent')
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: ['x'] }))
    assert.equal(store.retryAt(), clock.now + RETRY_MS)

    clock.now += RETRY_MS
    await store.hydrate()
    assert.equal(calls.length, 3)
    assert.equal(ops(calls[2]), JSON.stringify({ op: 'unread-apply', mark: [], ack: ['x'] }), 'retry repeats the ack, never the stale mark')
    assert.equal(JSON.stringify(server.unread), JSON.stringify([]))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
  })

  await test('a new intent that could not be persisted is written to storage when it recovers', async () => {
    const storage = makeFlakyStorage()
    storage.gate.blockIntentWrites = true
    const { clock, ClockDate } = makeClock()
    const server = memoryServer([])
    const calls = []
    let failFirst = true
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      if (failFirst) {
        failFirst = false
        return Promise.reject(new Error('write failed'))
      }
      return server.handle(op)
    })
    await store.mark(['a'])
    assert.equal(pending(store), JSON.stringify({ mark: ['a'], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }), 'in-memory fallback was not durable yet')
    storage.gate.blockIntentWrites = false
    clock.now += RETRY_MS
    await store.hydrate()
    assert.equal(calls.length, 2)
    assert.equal(calls[1].op, 'unread-apply')
    assert.equal(ops(calls[1].mark), JSON.stringify(['a']))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['a']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
  })

  await test('two lock-capable tabs serialize startup migration and converge on one cleared legacy intent', async () => {
    const storage = makeStorage({ [PENDING]: JSON.stringify({ mark: ['x'] }) })
    const { clock, ClockDate } = makeClock()
    const locks = makeLocks()
    const server = memoryServer([])
    const callsA = []
    const callsB = []
    const { store: first } = createClient(storage, ClockDate, (op) => {
      callsA.push(op)
      return server.handle(op)
    }, { locks })
    const { store: second } = createClient(storage, ClockDate, (op) => {
      callsB.push(op)
      return server.handle(op)
    }, { locks })
    await Promise.all([first.hydrate(), second.hydrate()])
    assert.equal(storage.getItem(PENDING), null)
    assert.equal(storage.getItem(LEGACY_READY), '1')
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['x']))
    assert.equal(visible(first), JSON.stringify(['x']))
    assert.equal(visible(second), JSON.stringify(['x']))
    assert.equal(pending(first), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(pending(second), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(callsA.length + callsB.length, 2, 'one tab applies legacy x and the other only reads the confirmed set')
    assert.equal(callsA.filter((op) => op.op === 'unread-apply').length + callsB.filter((op) => op.op === 'unread-apply').length, 1)
    assert.equal(locks.state.maxActive, 1)

    await second.clear(['x'])
    assert.equal(JSON.stringify(server.unread), JSON.stringify([]))
    assert.equal(pending(first), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(pending(second), JSON.stringify({ mark: [], ack: [] }))
    // Even if the old source reappeared as a stale backup, READY means it can
    // never be interpreted as a new mark by a later tab.
    storage.setItem(PENDING, JSON.stringify({ mark: ['x'] }))
    const laterCalls = []
    const { store: later } = createClient(storage, ClockDate, (op) => {
      laterCalls.push(op)
      return server.handle(op)
    }, { locks })
    assert.equal(pending(later), JSON.stringify({ mark: [], ack: [] }))
    await later.hydrate()
    assert.equal(laterCalls.length, 1)
    assert.equal(laterCalls[0].op, 'unread-read')
    assert.equal(storage.getItem(PENDING), null)
    assert.equal(JSON.stringify(server.unread), JSON.stringify([]))
    assert.equal(visible(later), JSON.stringify([]))
    assert.equal(pending(later), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(locks.state.maxActive, 1)
    void clock
  })

  await test('a storage read outage during deferred startup never reseeds confirmed marks from the stale mirror', async () => {
    const storage = makeFlakyStorage({
      [UNSEEN]: JSON.stringify(['x']),
      [MIGRATED]: '1',
      [SEEDED]: '1',
    })
    const { clock, ClockDate } = makeClock()
    const locks = makeLocks()
    const calls = []
    const server = memoryServer([])
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      return server.handle(op)
    }, { locks })
    // The mirror was read before initialization took the lock. Make both the
    // journal and both flags unreadable while the deferred startup task runs.
    storage.gate.reads = true
    storage.gate.blockIntentWrites = true
    await turn()
    await turn()
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(calls.length, 0)
    assert.equal(visible(store), JSON.stringify(['x']), 'the last offline mirror remains visible during the outage')

    storage.gate.reads = false
    storage.gate.blockIntentWrites = false
    await store.hydrate()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].op, 'unread-read', 'no unread-apply may be manufactured from the already confirmed mirror')
    assert.equal(JSON.stringify(server.unread), JSON.stringify([]))
    assert.equal(visible(store), JSON.stringify([]))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(storage.getItem(MIGRATED), '1')
    assert.equal(storage.getItem(SEEDED), '1')
    void clock
  })

  await test('a rejected lock request falls back to per-tab startup and still seeds the old local mark', async () => {
    const storage = makeStorage({ [UNSEEN]: JSON.stringify(['old']) })
    const { clock, ClockDate } = makeClock()
    const calls = []
    const server = memoryServer([])
    let requests = 0
    const locks = {
      request() {
        requests += 1
        return Promise.reject(new Error('lock denied'))
      },
    }
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      return server.handle(op)
    }, { locks })
    await turn()
    await turn()
    assert.equal(requests, 1)
    assert.equal(store.retryAt(), 0, 'an unusable lock manager must not put unread work in a backoff loop')
    assert.equal(pending(store), JSON.stringify({ mark: ['old'], ack: [] }))
    assert.equal(JSON.stringify(journal(storage).mark), JSON.stringify(['old']))
    assert.equal(storage.getItem(SEEDED), '1')
    assert.equal(calls.length, 0)
    await store.hydrate()
    assert.ok(requests >= 2)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].op, 'unread-apply')
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['old']))
    assert.equal(visible(store), JSON.stringify(['old']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(store.retryAt(), 0)
    void clock
  })

  await test('deferred startup notifies an already subscribed view when durable pending repairs the mirror', async () => {
    const key = INTENT + '1.seed'
    const storage = makeStorage({
      [UNSEEN]: JSON.stringify([]),
      [MIGRATED]: '1',
      [SEEDED]: '1',
      [key]: JSON.stringify({ id: 'x', wanted: true, order: 1 }),
    })
    const { clock, ClockDate } = makeClock()
    const locks = makeLocks()
    const calls = []
    const server = memoryServer([])
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      return server.handle(op)
    }, { locks })
    let notifications = 0
    const unsubscribe = store.subscribe(() => { notifications += 1 })
    assert.equal(visible(store), JSON.stringify([]), 'the stale offline mirror is read before the queued startup')
    await store.hydrate()
    unsubscribe()
    assert.equal(notifications, 1, 'the deferred overlay wakes a view that rendered before startup')
    assert.equal(visible(store), JSON.stringify(['x']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['x']))
    assert.equal(calls.length, 1)
    assert.equal(calls[0].op, 'unread-apply')
    void clock
  })

  await test('an unseeded legacy mark survives a persistent read outage and blocked hydrate until recovery', async () => {
    const storage = makeFlakyStorage({ [UNSEEN]: JSON.stringify(['old']) })
    const { clock, ClockDate } = makeClock()
    const locks = makeLocks()
    const calls = []
    const server = memoryServer([])
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      return server.handle(op)
    }, { locks })
    storage.gate.reads = true
    await turn()
    await turn()
    assert.equal(visible(store), JSON.stringify(['old']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(calls.length, 0)

    const duringOutage = await store.hydrate()
    assert.equal(duringOutage, false, 'hydrate must defer while flags and staging cannot be inspected')
    assert.equal(calls.length, 0, 'no authoritative read may overwrite the unseeded mirror')
    assert.equal(visible(store), JSON.stringify(['old']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))

    storage.gate.reads = false
    await store.hydrate()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].op, 'unread-apply')
    assert.equal(JSON.stringify(calls[0].mark), JSON.stringify(['old']))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['old']))
    assert.equal(visible(store), JSON.stringify(['old']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(storage.getItem(MIGRATED), '1')
    assert.equal(storage.getItem(SEEDED), '1')
    void clock
  })

  await test('a mark made during a read/write outage stays pending and joins the recovered legacy mark', async () => {
    const storage = makeFlakyStorage({ [UNSEEN]: JSON.stringify(['old']) })
    const { clock, ClockDate } = makeClock()
    const locks = makeLocks()
    const calls = []
    const server = memoryServer([])
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      return server.handle(op)
    }, { locks })
    storage.gate.reads = true
    storage.gate.blockIntentWrites = true
    await turn()
    await turn()
    const marked = await store.mark(['new'])
    assert.equal(marked, false)
    assert.equal(calls.length, 0)
    assert.equal(visible(store), JSON.stringify(['old', 'new']))
    assert.equal(pending(store), JSON.stringify({ mark: ['new'], ack: [] }), 'only new is a known intent; old is still an unreadable legacy mirror')

    storage.gate.reads = false
    storage.gate.blockIntentWrites = false
    await store.hydrate()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].op, 'unread-apply')
    assert.deepEqual(Array.from(calls[0].mark).sort(), ['new', 'old'])
    assert.deepEqual(Array.from(server.unread).sort(), ['new', 'old'])
    assert.deepEqual(Array.from(store.read()).sort(), ['new', 'old'])
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(storage.getItem(MIGRATED), '1')
    void clock
  })

  await test('a mirror read failure at module start is retried before fallback seeding or adoption', async () => {
    const storage = makeFlakyStorage({ [UNSEEN]: JSON.stringify(['old']) })
    storage.gate.reads = true
    const { clock, ClockDate } = makeClock()
    const calls = []
    const server = memoryServer([])
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      return server.handle(op)
    })
    assert.equal(visible(store), JSON.stringify([]))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(calls.length, 0)
    storage.gate.reads = false
    assert.equal(storage.getItem(UNSEEN), JSON.stringify(['old']), 'the unread snapshot was never overwritten with a guessed empty set')
    await store.hydrate()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].op, 'unread-apply')
    assert.equal(JSON.stringify(calls[0].mark), JSON.stringify(['old']))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['old']))
    assert.equal(visible(store), JSON.stringify(['old']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(storage.getItem(MIGRATED), '1')
    assert.equal(storage.getItem(SEEDED), '1')
    void clock
  })

  await test('an offline new mark is merged after a failed initial mirror read without overwriting the legacy mark', async () => {
    const storage = makeFlakyStorage({ [UNSEEN]: JSON.stringify(['old']) })
    storage.gate.reads = true
    storage.gate.blockIntentWrites = true
    const { clock, ClockDate } = makeClock()
    const calls = []
    const server = memoryServer([])
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      return server.handle(op)
    })
    const marked = await store.mark(['new'])
    assert.equal(marked, false)
    assert.equal(calls.length, 0)
    assert.equal(visible(store), JSON.stringify(['new']))
    assert.equal(pending(store), JSON.stringify({ mark: ['new'], ack: [] }))
    storage.gate.reads = false
    storage.gate.blockIntentWrites = false
    assert.equal(storage.getItem(UNSEEN), JSON.stringify(['old']), 'the unknown on-disk mirror was left untouched during the outage')
    await store.hydrate()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].op, 'unread-apply')
    assert.deepEqual(Array.from(calls[0].mark).sort(), ['new', 'old'])
    assert.deepEqual(Array.from(server.unread).sort(), ['new', 'old'])
    assert.deepEqual(Array.from(store.read()).sort(), ['new', 'old'])
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(storage.getItem(MIGRATED), '1')
    assert.equal(storage.getItem(SEEDED), '1')
    void clock
  })

  await test('a short initial read failure recovers before locked startup and still seeds the legacy mirror', async () => {
    const storage = makeFlakyStorage({ [UNSEEN]: JSON.stringify(['old']) })
    storage.gate.reads = true
    const { clock, ClockDate } = makeClock()
    const locks = makeLocks()
    const calls = []
    const server = memoryServer([])
    const { store } = createClient(storage, ClockDate, (op) => {
      calls.push(op)
      return server.handle(op)
    }, { locks })
    assert.equal(visible(store), JSON.stringify([]), 'the failed module-start read cannot expose the old mark yet')
    storage.gate.reads = false
    await store.hydrate()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].op, 'unread-apply')
    assert.equal(JSON.stringify(calls[0].mark), JSON.stringify(['old']))
    assert.equal(JSON.stringify(server.unread), JSON.stringify(['old']))
    assert.equal(visible(store), JSON.stringify(['old']))
    assert.equal(pending(store), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(JSON.stringify(journal(storage)), JSON.stringify({ mark: [], ack: [] }))
    assert.equal(storage.getItem(MIGRATED), '1')
    assert.equal(storage.getItem(SEEDED), '1')
    assert.equal(locks.state.maxActive, 1)
    void clock
  })

  console.log('ALL PASS (' + cases.length + ')')
}

main().catch((error) => {
  console.error('FAIL  ' + (error && error.stack || error))
  process.exitCode = 1
})
