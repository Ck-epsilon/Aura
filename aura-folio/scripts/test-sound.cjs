'use strict'

// Sound-cue contract for AuraFolio.
//
// Runs the real core client in a Node VM with a fake Web Audio graph and the
// real rail client's clocked tracker with fake timers. This proves scheduling,
// preferences and event rules as data. It is NOT a speaker audition.
// docs/SOUND.md records the separate, one-off Chrome settings-component and
// Web Audio scheduling check, including what that check does not cover.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
const coreCode = fs.readFileSync(path.join(root, 'packages/core/client.js'), 'utf8')
const railCode = fs.readFileSync(path.join(root, 'packages/rail/client.js'), 'utf8')
const settingsCode = fs.readFileSync(path.join(root, 'packages/settings/client.js'), 'utf8')

function createStorage(initial) {
  const data = new Map()
  if (initial) {
    for (const [key, value] of Object.entries(initial)) data.set(key, typeof value === 'string' ? value : JSON.stringify(value))
  }
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  }
}

function createAudio(options = {}) {
  const audio = { instances: [], hook: {
    constructorThrows: options.constructorThrows === true,
    resumeThrows: options.resumeThrows === true,
    resumeRejects: options.resumeRejects === true,
    resumeDeferred: options.resumeDeferred === true,
  } }
  audio.pendingResumes = []
  class Param {
    constructor() { this.value = 0; this.events = [] }
    cancelScheduledValues(time) { this.events.push({ type: 'cancel', time }) }
    setValueAtTime(value, time) { this.events.push({ type: 'set', value, time }); this.value = value; return this }
    linearRampToValueAtTime(value, time) { this.events.push({ type: 'linear', value, time }); return this }
    setTargetAtTime(value, time, tau) { this.events.push({ type: 'target', value, time, tau }); return this }
  }
  class Gain {
    constructor(ctx) { this.ctx = ctx; this.gain = new Param(); this.connections = []; this.disconnectCount = 0 }
    connect(target) { this.connections.push(target); return target }
    disconnect() { this.disconnectCount += 1; return this }
  }
  class Oscillator {
    constructor(ctx) { this.ctx = ctx; this.type = 'sine'; this.frequency = new Param(); this.connections = []; this.stopCalls = []; this.startedAt = null; this.disconnectCount = 0; this.onended = null }
    connect(target) { this.connections.push(target); return target }
    disconnect() { this.disconnectCount += 1; return this }
    start(time) { this.startedAt = time }
    stop(time) { this.stopCalls.push(time) }
  }
  class FakeAudioContext {
    constructor(ctorOptions) {
      if (audio.hook.constructorThrows) throw new Error('AudioContext constructor blocked')
      this.ctorOptions = ctorOptions
      this.state = options.initialState || 'suspended'
      this.currentTime = 10
      this.destination = { destination: true }
      this.gains = []
      this.oscillators = []
      this.resumeCalls = 0
      this.closeCalls = 0
      audio.instances.push(this)
    }
    createGain() { const node = new Gain(this); this.gains.push(node); return node }
    createOscillator() { const node = new Oscillator(this); this.oscillators.push(node); return node }
    resume() {
      this.resumeCalls += 1
      if (audio.hook.resumeThrows) throw new Error('AudioContext resume blocked')
      if (audio.hook.resumeRejects) return Promise.reject(new Error('AudioContext resume rejected'))
      if (audio.hook.resumeDeferred) {
        return new Promise((resolve) => {
          audio.pendingResumes.push(() => { this.state = 'running'; resolve() })
        })
      }
      this.state = 'running'
      return Promise.resolve()
    }
    close() { this.closeCalls += 1; this.state = 'closed'; return Promise.resolve() }
  }
  audio.AudioContext = FakeAudioContext
  return audio
}

function loadCore(options = {}) {
  let definition = null
  const storage = createStorage(options.stored)
  const listeners = new Map()
  const document = {
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn) },
    removeEventListener(type, fn) { if (listeners.has(type)) listeners.get(type).delete(fn) },
    querySelector: () => null,
    querySelectorAll: () => [],
    dispatchEvent: () => true,
  }
  const window = {
    localStorage: storage,
    __ModuleLoader__: { load(spec) { definition = spec } },
  }
  if (options.audio) window.AudioContext = options.audio.AudioContext
  const sandbox = {
    window, document, console, setTimeout, clearTimeout, setInterval, clearInterval,
    navigator: { userAgent: 'node-vm-test' },
  }
  vm.createContext(sandbox)
  vm.runInContext(coreCode, sandbox, { filename: 'packages/core/client.js' })
  assert.equal(definition && definition.id, '@aurafolio/core')
  const provided = {}
  const disposers = []
  definition.factory().apply({
    provide(name, value) { provided[name] = value },
    effect(fn) {
      const stop = fn()
      if (typeof stop === 'function') disposers.push(stop)
    },
  })
  const service = provided.aurafolio
  return {
    service, prefs: service.prefs, sounds: service.sounds, audio: options.audio, storage, listeners, document,
    dispatch(type) { for (const fn of listeners.get(type) || []) fn({ type }) },
    dispose() { while (disposers.length) disposers.pop()() },
  }
}

const near = (actual, expected, tolerance = 1e-8) => assert.ok(Math.abs(actual - expected) <= tolerance, String(actual) + ' ≈ ' + String(expected))
const frequencies = (list) => list.map((osc) => osc.frequency.events.find((event) => event.type === 'set').value)

function analyseCue(oscillators) {
  const groups = new Map()
  for (const osc of oscillators) {
    const frequencyEvent = osc.frequency.events.find((event) => event.type === 'set')
    const key = Math.round(frequencyEvent.time * 1e6)
    if (!groups.has(key)) groups.set(key, { start: frequencyEvent.time, frequencies: [], gains: [], oscillators: [] })
    const group = groups.get(key)
    group.frequencies.push(frequencyEvent.value)
    group.gains.push(osc.connections[0].gain.events.find((event) => event.type === 'linear').value)
    group.oscillators.push(osc)
  }
  const ordered = [...groups.values()].sort((a, b) => a.start - b.start)
  for (const group of ordered) {
    const paired = group.frequencies.map((frequency, index) => ({ frequency, peak: group.gains[index] })).sort((a, b) => a.frequency - b.frequency)
    group.frequencies = paired.map((item) => item.frequency)
    group.gains = paired.map((item) => item.peak)
  }
  const start = ordered[0].start
  return {
    groups: ordered,
    fundamentals: ordered.map((group) => group.frequencies[0]),
    starts: ordered.map((group) => group.start - start),
    partialRatios: ordered.map((group) => group.frequencies.map((frequency) => frequency / group.frequencies[0])),
    peaks: ordered.flatMap((group) => group.gains),
    duration: Math.max(...oscillators.map((osc) => osc.stopCalls[0])) - start,
    raw: oscillators,
  }
}

async function coreTests() {
  // 1 · Preference defaults, old snapshots, clamping and storage.
  {
    const env = loadCore()
    assert.equal(JSON.stringify(env.prefs.get()), JSON.stringify({ motion: true, railLayers: 6, sound: true, soundVolume: 60 }))
    env.prefs.set({ sound: false, soundVolume: 37 })
    assert.equal(env.prefs.get().sound, false)
    assert.equal(env.prefs.get().soundVolume, 37)
    assert.equal(JSON.parse(env.storage.data.get('aurafolio.prefs')).soundVolume, 37)
    env.prefs.set({ sound: 'yes', soundVolume: 101 })
    assert.equal(env.prefs.get().sound, false)
    assert.equal(env.prefs.get().soundVolume, 37)
    env.prefs.set({ soundVolume: 0 })
    assert.equal(env.prefs.get().soundVolume, 0, 'zero is a valid explicit mute')
    env.prefs.set({ soundVolume: 100 })
    assert.equal(env.prefs.get().soundVolume, 100)
    env.prefs.set({ soundVolume: 60, sound: true })
    env.dispose()

    const old = loadCore({ stored: { 'aurafolio.prefs': { motion: false, railLayers: 4, anOldKey: true } } })
    assert.equal(old.prefs.get().sound, true, 'older prefs snapshot gets the sound default')
    assert.equal(old.prefs.get().soundVolume, 60)
    old.dispose()

    const corrupt = loadCore({ stored: { 'aurafolio.prefs': { sound: false, soundVolume: 9.5 } } })
    assert.equal(corrupt.prefs.get().sound, false)
    assert.equal(corrupt.prefs.get().soundVolume, 60, 'non-integer volume falls back to default')
    corrupt.dispose()
  }

  // 2 · Before a gesture nothing auto-plays or queues. A gesture unlocks, then
  // a real play schedules the three-note mallet graph.
  {
    const audio = createAudio()
    const env = loadCore({ audio })
    assert.equal(env.sounds.supported(), true)
    assert.equal(env.sounds.play('complete'), false)
    assert.equal(audio.instances.length, 0, 'automatic play must not construct a context before a gesture')
    env.dispatch('pointerdown')
    assert.equal(audio.instances.length, 1, 'capture pointerdown creates/unlocks the shared context')
    const ctx = audio.instances[0]
    assert.equal(ctx.state, 'running')
    assert.equal(ctx.oscillators.length, 0, 'no event was queued behind the first gesture')
    assert.equal(env.sounds.play('decision'), true)
    assert.equal(ctx.oscillators.length, 9, '3 notes × 3 partials')
    env.dispose()
    assert.equal(ctx.state, 'closed', 'dispose closes the shared context')
    assert.equal(ctx.oscillators.every((osc) => osc.stopCalls.length >= 1), true, 'dispose stops the active cue')
    env.dispatch('pointerdown')
    assert.equal(audio.instances.length, 1, 'dispose removes the gesture listeners')
  }

  // 2b · Muted preferences neither create nor resume a context on a gesture.
  // Volume zero is also silence for this purpose; preview still audits explicitly.
  {
    const offAudio = createAudio()
    const off = loadCore({ audio: offAudio })
    off.prefs.set({ sound: false })
    off.dispatch('pointerdown')
    off.dispatch('keydown')
    assert.equal(offAudio.instances.length, 0, 'sound off does not allocate audio on a gesture')
    assert.equal(off.sounds.unlock(), false)
    off.prefs.set({ sound: true })
    off.dispatch('pointerdown')
    assert.equal(offAudio.instances.length, 1, 'turning sound on lets the next gesture unlock')
    off.dispose()

    const zeroAudio = createAudio()
    const zero = loadCore({ audio: zeroAudio })
    zero.prefs.set({ soundVolume: 0 })
    zero.dispatch('pointerdown')
    assert.equal(zeroAudio.instances.length, 0, 'zero volume does not allocate audio on a gesture')
    assert.equal(zero.sounds.preview('decision'), false)
    assert.equal(zeroAudio.instances.length, 0, 'a zero-volume preview does not allocate audio either')
    zero.prefs.set({ soundVolume: 25 })
    zero.dispatch('keydown')
    assert.equal(zeroAudio.instances.length, 1)
    zero.dispose()
  }

  // 3 · Cue design: root-fifth-octave vs root-tritone-octave, same mallet bar.
  {
    const audio = createAudio()
    const env = loadCore({ audio })
    env.prefs.set({ soundVolume: 100 })
    env.sounds.unlock()
    const ctx = audio.instances[0]
    assert.equal(env.sounds.play('complete'), true)
    const complete = analyseCue(ctx.oscillators.slice())
    assert.equal(complete.groups.length, 3)
    near(complete.fundamentals[0], 293.6647679174076, 1e-8)
    near(complete.fundamentals[1], 440.4971518761114, 1e-8)
    near(complete.fundamentals[2], 587.3295358348151, 1e-8)
    near(complete.fundamentals[1] / complete.fundamentals[0], 1.5, 1e-9, 'complete has a 3:2 fifth')
    near(complete.fundamentals[2] / complete.fundamentals[0], 2, 1e-9, 'complete lands on the octave')
    complete.starts.forEach((value, index) => near(value, [0, 0.125, 0.245][index], 1e-8))
    near(complete.duration, 1.385, 1e-6)

    const mark = ctx.oscillators.length
    assert.equal(env.sounds.play('decision'), true)
    const decision = analyseCue(ctx.oscillators.slice(mark))
    assert.equal(decision.groups.length, 3)
    near(decision.fundamentals[0], 293.6647679174076, 1e-8)
    near(decision.fundamentals[1], 415.3046975799451, 1e-8)
    near(decision.fundamentals[2], 587.3295358348151, 1e-8)
    near(decision.fundamentals[1] / decision.fundamentals[0], Math.SQRT2, 1e-9, 'decision middle is a tritone above the root')
    near(decision.fundamentals[2] / decision.fundamentals[1], Math.SQRT2, 1e-9, 'and a tritone below the octave')
    decision.starts.forEach((value, index) => near(value, [0, 0.090, 0.190][index], 1e-8))
    near(decision.duration, 0.91, 1e-6)
    assert.ok(decision.duration < complete.duration - 0.4, 'decision is markedly shorter, not just transposed')
    assert.ok(decision.starts[1] < complete.starts[1], 'decision also starts its middle note sooner')
    for (const cue of [complete, decision]) {
      for (const ratios of cue.partialRatios) {
        near(ratios[0], 1, 1e-9)
        near(ratios[1], 3.94, 1e-6)
        near(ratios[2], 9.2, 1e-6)
      }
      for (const osc of cue.raw) {
        assert.equal(osc.type, 'sine')
        assert.ok(osc.stopCalls.length > 0 && Number.isFinite(osc.stopCalls[0]))
        const envelope = osc.connections[0].gain.events
        assert.equal(envelope[0].type, 'set')
        assert.equal(envelope[0].value, 0)
        assert.equal(envelope[1].type, 'linear')
        near(envelope[1].time - envelope[0].time, 0.004, 1e-9)
        assert.ok(envelope[1].value > 0)
        assert.equal(envelope.at(-1).type, 'linear')
        assert.equal(envelope.at(-1).value, 0, 'each partial releases to silence')
        assert.ok(envelope.some((event) => event.type === 'target' && event.value === 0))
      }
    }
    assert.ok(complete.peaks.every((peak) => peak <= 0.27))
    assert.ok(decision.peaks.every((peak) => peak <= 0.26))
    // Worst-case coherent sum of every partial peak. It is a conservative bound
    // on overlap: both stay below full scale even at the 100% preference.
    assert.ok(complete.peaks.reduce((a, b) => a + b, 0) < 1)
    assert.ok(decision.peaks.reduce((a, b) => a + b, 0) < 1)
    assert.ok(decision.peaks.reduce((a, b) => a + b, 0) > complete.peaks.reduce((a, b) => a + b, 0), 'decision is the slightly brighter variant')
    assert.equal(ctx.gains[0].gain.events.at(-1).value, 1, '100% volume is a unity master gain')
    env.dispose()
  }

  // 4 · Sound off / volume zero gate automatic cues; preview still lets the
  // user audition while the switch is off. The switch cuts a ringing cue.
  {
    const audio = createAudio()
    const env = loadCore({ audio })
    env.sounds.unlock()
    const ctx = audio.instances[0]
    env.prefs.set({ soundVolume: 100 })
    assert.equal(env.sounds.play('complete'), true)
    const output = ctx.gains[1]
    env.prefs.set({ sound: false })
    assert.ok(output.gain.events.some((event) => event.type === 'target' && event.value === 0), 'turning sound off fades the active cue')
    const afterCut = ctx.oscillators.length
    assert.equal(env.sounds.play('complete'), false)
    assert.equal(ctx.oscillators.length, afterCut)
    assert.equal(env.sounds.preview('decision'), true, 'preview ignores the sound switch')
    assert.equal(ctx.oscillators.length, afterCut + 9)
    env.prefs.set({ soundVolume: 0 })
    const master = ctx.gains[0]
    assert.equal(master.gain.events.at(-1).type, 'target')
    assert.equal(master.gain.events.at(-1).value, 0)
    assert.equal(env.sounds.play('complete'), false)
    assert.equal(env.sounds.preview('complete'), false)
    env.prefs.set({ soundVolume: 25 })
    assert.equal(master.gain.events.at(-1).value, 0.25)
    env.prefs.set({ sound: true })
    assert.equal(env.sounds.play('complete'), true)
    assert.equal(master.gain.events.at(-1).value, 0.25, 'play re-applies the current linear amplitude')
    env.prefs.set({ soundVolume: 100 })
    const previousLast = ctx.oscillators.at(-1)
    const beforeCut = previousLast.stopCalls.length
    assert.equal(env.sounds.play('complete'), true)
    assert.ok(previousLast.stopCalls.length >= beforeCut + 1, 'a new cue cuts the voice that was still ringing')
    env.dispose()
  }

  // 4b · When every oscillator reports its natural end, its nodes disconnect
  // and the old voice is no longer treated as active.
  {
    const audio = createAudio()
    const env = loadCore({ audio })
    env.sounds.unlock()
    assert.equal(env.sounds.play('decision'), true)
    const ctx = audio.instances[0]
    const oscillators = ctx.oscillators.slice()
    assert.equal(oscillators.length, 9)
    const partialGains = [...new Set(oscillators.map((osc) => osc.connections[0]))]
    const output = partialGains[0].connections[0]
    for (const osc of oscillators) osc.onended()
    assert.ok(oscillators.every((osc) => osc.disconnectCount === 1))
    assert.ok(partialGains.every((gain) => gain.disconnectCount === 1))
    assert.equal(output.disconnectCount, 1, 'the last natural end disconnects the voice output')
    const stopsBeforeNextPlay = oscillators.map((osc) => osc.stopCalls.length)
    assert.equal(env.sounds.play('complete'), true)
    assert.ok(oscillators.every((osc, index) => osc.stopCalls.length === stopsBeforeNextPlay[index]),
      'a naturally ended voice is no longer cut as though it were still active')
    env.dispose()
  }

  // 5 · No Web Audio, blocked constructors and blocked resume stay harmless.
  {
    const unsupported = loadCore()
    assert.equal(unsupported.sounds.supported(), false)
    assert.equal(unsupported.sounds.play('complete'), false)
    assert.equal(unsupported.sounds.preview('decision'), false)
    assert.equal(unsupported.sounds.unlock(), false)
    unsupported.dispose()

    const blockedAudio = createAudio({ constructorThrows: true })
    const blocked = loadCore({ audio: blockedAudio })
    assert.equal(blocked.sounds.preview('complete'), false)
    assert.equal(blocked.sounds.supported(), false, 'a failed constructor marks audio unavailable')
    assert.doesNotThrow(() => blocked.sounds.play('complete'))
    blocked.dispose()

    const throwsAudio = createAudio({ resumeThrows: true })
    const resumeBlocked = loadCore({ audio: throwsAudio })
    assert.equal(resumeBlocked.sounds.unlock(), true, 'unlock reports that an attempt was possible')
    assert.equal(resumeBlocked.sounds.preview('complete'), false)
    assert.equal(resumeBlocked.sounds.supported(), true, 'a resume throw is recoverable, not a construction failure')
    assert.equal(throwsAudio.instances[0].state, 'suspended')
    resumeBlocked.dispose()

    const rejectsAudio = createAudio({ resumeRejects: true })
    const resumeRejected = loadCore({ audio: rejectsAudio })
    assert.equal(resumeRejected.sounds.unlock(), true)
    assert.equal(resumeRejected.sounds.preview('complete'), true, 'preview reports that it requested resume')
    assert.equal(resumeRejected.sounds.play('complete'), false, 'a suspended context never schedules a saved cue')
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(rejectsAudio.instances[0].oscillators.length, 0, 'a rejected resume never plays after the gesture')
    assert.equal(resumeRejected.sounds.supported(), true, 'a resume rejection is recoverable, not a construction failure')
    assert.equal(rejectsAudio.instances[0].state, 'suspended')
    resumeRejected.dispose()

    const deferredAudio = createAudio({ resumeDeferred: true })
    const deferred = loadCore({ audio: deferredAudio })
    assert.equal(deferred.sounds.preview('decision'), true, 'preview reports the pending resume request')
    assert.equal(deferredAudio.pendingResumes.length, 1)
    deferred.prefs.set({ sound: false })
    deferredAudio.pendingResumes.shift()()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(deferredAudio.instances[0].state, 'running')
    assert.equal(deferredAudio.instances[0].oscillators.length, 0, 'turning sound off before resume settles withdraws the preview')
    deferred.dispose()

    const offAudio = createAudio({ resumeDeferred: true })
    const off = loadCore({ audio: offAudio })
    off.prefs.set({ sound: false })
    assert.equal(off.sounds.preview('complete'), true, 'preview is still allowed when sound was already off')
    offAudio.pendingResumes.shift()()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(offAudio.instances[0].oscillators.length, 9, 'explicit preview while off still plays after resume')
    off.dispose()

    const zeroAudio = createAudio({ resumeDeferred: true })
    const zeroPending = loadCore({ audio: zeroAudio })
    assert.equal(zeroPending.sounds.preview('decision'), true)
    zeroPending.prefs.set({ soundVolume: 0 })
    zeroAudio.pendingResumes.shift()()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(zeroAudio.instances[0].oscillators.length, 0, 'zero volume withdraws a pending preview too')
    zeroPending.dispose()
  }

  // 6 · Unknown kinds do not throw or touch the graph.
  {
    const env = loadCore({ audio: createAudio() })
    env.sounds.unlock()
    const count = env.audio.instances[0].oscillators.length
    assert.equal(env.sounds.play('nope'), false)
    assert.equal(env.sounds.preview('__proto__'), false)
    assert.equal(env.audio.instances[0].oscillators.length, count)
    env.dispose()
  }
  await Promise.resolve(await Promise.resolve())
}

function createClock() {
  let now = 0
  let next = 1
  const timers = new Map()
  return {
    now: () => now,
    setTimeout(fn, ms) { const id = next++; timers.set(id, { at: now + Math.max(0, Number(ms) || 0), fn }); return id },
    clearTimeout(id) { timers.delete(id) },
    advance(ms) {
      const until = now + ms
      for (;;) {
        let chosen = null
        for (const [id, timer] of timers) {
          if (timer.at > until) continue
          if (!chosen || timer.at < chosen.timer.at || (timer.at === chosen.timer.at && id < chosen.id)) chosen = { id, timer }
        }
        if (!chosen) break
        timers.delete(chosen.id)
        now = chosen.timer.at
        chosen.timer.fn()
      }
      now = until
    },
    pending: () => timers.size,
  }
}

function loadRail(globals = {}) {
  let spec = null
  const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, key: () => null, length: 0 }
  const sandbox = {
    window: { localStorage: storage, __ModuleLoader__: { load(value) { spec = value } } },
    console, setTimeout, clearTimeout, setInterval, clearInterval, document: {},
  }
  if (globals.performance) sandbox.performance = globals.performance
  vm.createContext(sandbox)
  vm.runInContext(railCode, sandbox, { filename: 'packages/rail/client.js' })
  const ReactStub = {
    createElement: () => null,
    useState: () => [null, () => {}],
    useRef: () => ({ current: null }),
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  }
  spec.factory((name) => {
    if (name === 'react') return ReactStub
    throw new Error('unexpected require ' + name)
  })
  return sandbox.window.__aurafCues
}

function loadSettings(env) {
  let definition = null
  const style = { id: '', textContent: '', remove() {} }
  const ReactStub = {
    createElement(type, props, ...children) { return { type, props: props || {}, children } },
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
    useEffect() {},
  }
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    document: {
      head: { appendChild() {} }, createElement: () => style, getElementById: () => null,
      querySelector: () => null, querySelectorAll: () => [],
    },
    console, setTimeout, clearTimeout,
  }
  vm.createContext(sandbox)
  vm.runInContext(settingsCode, sandbox, { filename: 'packages/settings/client.js' })
  assert.equal(definition && definition.id, '@aurafolio/settings')
  let Component = null
  let slot = null
  definition.factory((name) => {
    if (name === 'react') return ReactStub
    throw new Error('unexpected require ' + name)
  }).apply({
    locale: { register() {}, bind() { return () => 'AuraFolio' } },
    effect(fn) { fn() },
    slots: {
      inject(_name, fn) { fn() },
      register(meta, component) { slot = meta; Component = component },
    },
    aurafolio: { prefs: env.prefs, sounds: env.sounds, version: '0.3.3' },
    aurafolioTheme: {
      getStudy: () => 'redfield',
      studies: [
        { id: 'redfield', name: '朱砂动势', latin: 'Redfield', note: '' },
        { id: 'stone', name: '石序', latin: 'Stone', note: '' },
      ],
      subscribe: () => () => {}, setStudy() {},
    },
  })
  assert.equal(typeof Component, 'function')
  const payload = slot.inject()
  return { render: () => Component(payload) }
}

function findTreeNode(node, predicate) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findTreeNode(child, predicate)
      if (found) return found
    }
    return null
  }
  if (!node || typeof node !== 'object') return null
  if (predicate(node)) return node
  for (const child of node.children || []) {
    const found = findTreeNode(child, predicate)
    if (found) return found
  }
  return null
}

function settingsTests() {
  // Re-enabling sound inside the settings control must unlock during that same
  // trusted event. A separate later gesture would otherwise lose the next cue.
  {
    const audio = createAudio()
    const env = loadCore({ audio })
    env.prefs.set({ sound: false })
    const page = loadSettings(env)
    const control = findTreeNode(page.render(), (node) =>
      node.props && node.props.label === '提示音' && typeof node.props.onChange === 'function')
    assert.ok(control, 'the 提示音 switch is rendered')
    assert.equal(control.props.checked, false)
    assert.equal(audio.instances.length, 0)
    control.props.onChange(true)
    assert.equal(env.prefs.get().sound, true)
    assert.equal(audio.instances.length, 1, 'turning sound on allocates the context in the control event')
    assert.equal(audio.instances[0].state, 'running')
    assert.equal(env.sounds.play('decision'), true, 'a later automatic cue can use that context')
    env.dispose()
  }
  {
    const audio = createAudio()
    const env = loadCore({ audio })
    env.prefs.set({ soundVolume: 0 })
    const page = loadSettings(env)
    const slider = findTreeNode(page.render(), (node) =>
      node.type === 'input' && node.props['aria-label'] === '提示音音量')
    assert.ok(slider, 'the volume slider is rendered')
    assert.equal(slider.props.value, 0)
    slider.props.onChange({ target: { value: '25' } })
    assert.equal(env.prefs.get().soundVolume, 25)
    assert.equal(audio.instances.length, 1, 'raising volume from zero unlocks in the slider event')
    assert.equal(audio.instances[0].state, 'running')
    assert.equal(env.sounds.play('complete'), true, 'a later automatic cue can use that context')
    env.dispose()
  }
}

function sampleStatus(running, pending, failed) {
  return { running, pendingInteraction: pending, completionUnread: failed === true, completionFailed: failed === true }
}
const ask = (key, kind = 'question') => ({ key, kind, sessionId: 's1' })
const map = (entries) => new Map(Object.entries(entries))

function trackerSetup(options = {}) {
  const cues = loadRail()
  assert.equal(typeof cues.createTracker, 'function')
  assert.equal(cues.armMs, 2000)
  assert.equal(cues.settleMs, 2000)
  assert.equal(cues.cooldownMs, 900)
  const clock = createClock()
  const out = []
  const tracker = cues.createTracker({
    play: (kind) => { out.push({ kind, at: clock.now() }); return true },
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, now: clock.now,
    ...options,
  })
  tracker.start()
  return { cues, clock, out, tracker }
}

function railTests() {
  // 1 · Two-second observation, then event-only. Existing pending at arm is old.
  {
    const { clock, out, tracker } = trackerSetup()
    const old = map({ s1: sampleStatus(true, ask('old')) })
    tracker.observe(old)
    clock.advance(1999)
    assert.equal(out.length, 0)
    clock.advance(1)
    assert.equal(tracker.state().armed, true)
    tracker.observe(old)
    clock.advance(5000)
    assert.deepEqual(out, [], 'pre-existing pending/running produce no replay')
    tracker.observe(map({ s1: sampleStatus(true, ask('next')) }))
    assert.deepEqual(out.map((e) => e.kind), ['decision'])
    tracker.observe(map({ s1: sampleStatus(true, ask('next')) }))
    assert.equal(out.length, 1, 'same key is one request, not one cue per snapshot')
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(true, ask('third')) }))
    assert.equal(out.length, 1, 'a second decision inside 900 ms waits instead of being lost')
    assert.deepEqual([...tracker.state().queuedDecision], ['s1'])
    clock.advance(799)
    assert.equal(out.length, 1, 'the delayed decision still respects the 900 ms cooldown')
    clock.advance(1)
    assert.deepEqual(out, [
      { kind: 'decision', at: 7000 },
      { kind: 'decision', at: 7900 },
    ], 'a still-live request is rechecked and sounds once when the cooldown ends')
    assert.deepEqual([...tracker.state().queuedDecision], [])
    tracker.observe(map({ s1: sampleStatus(true, ask('fourth')) }))
    assert.equal(out.length, 2, 'the next new request starts its own cooldown')
    clock.advance(899)
    assert.equal(out.length, 2)
    clock.advance(1)
    assert.deepEqual(out, [
      { kind: 'decision', at: 7000 },
      { kind: 'decision', at: 7900 },
      { kind: 'decision', at: 8800 },
    ])
    clock.advance(1000)
    tracker.observe(map({ s1: sampleStatus(true, ask('fourth')) }))
    assert.equal(out.length, 3, 'unchanged pending does not repeat after cooldown')
    tracker.dispose()
  }

  // 1b · A new request that disappears or is replaced before the cooldown
  // ends is not backfilled; requests still live at the boundary share one cue.
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({}))
    clock.advance(2000)
    tracker.observe(map({ s1: sampleStatus(true, ask('first')) }))
    assert.equal(out.length, 1)
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(true, ask('gone')) }))
    assert.deepEqual([...tracker.state().queuedDecision], ['s1'])
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(true) }))
    assert.deepEqual([...tracker.state().queuedDecision], [], 'clearing the pending request cancels its delayed decision')
    clock.advance(1000)
    assert.equal(out.length, 1, 'a resolved request has nothing to replay after the cooldown')
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({}))
    clock.advance(2000)
    tracker.observe(map({ s1: sampleStatus(true, ask('first')) }))
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(true, ask('second')) }))
    clock.advance(100)
    tracker.observe(map({
      a: sampleStatus(true, ask('a-next')),
      b: sampleStatus(true, ask('b-next')),
    }))
    assert.deepEqual([...tracker.state().queuedDecision].sort(), ['a', 'b'])
    clock.advance(699)
    assert.equal(out.length, 1)
    clock.advance(1)
    assert.deepEqual(out, [
      { kind: 'decision', at: 2000 },
      { kind: 'decision', at: 2900 },
    ], 'still-live replacement requests get one delayed decision, not one per key')
    assert.deepEqual([...tracker.state().queuedDecision], [])
    clock.advance(1000)
    tracker.observe(map({
      a: sampleStatus(true, ask('a-next')),
      b: sampleStatus(true, ask('b-next')),
    }))
    assert.equal(out.length, 2, 'the delayed cue does not replay unchanged requests')
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({}))
    clock.advance(2000)
    tracker.observe(map({ s1: sampleStatus(true, ask('first')) }))
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(true, ask('second')) }))
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(true, ask('third')) }))
    clock.advance(699)
    assert.equal(out.length, 1)
    clock.advance(1)
    assert.deepEqual(out, [
      { kind: 'decision', at: 2000 },
      { kind: 'decision', at: 2900 },
    ], 'a replacement before the boundary rechecks and sounds the latest live key exactly once')
    tracker.dispose()
  }

  // 1c · Warm-up protects old reminders, but a request first seen after the
  // initial ready snapshot is new. If it is still live when warm-up ends, cue
  // then; one that clears before the boundary is never backfilled.
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({}))
    clock.advance(500)
    tracker.observe(map({ s1: sampleStatus(true, ask('during-warm-up')) }))
    clock.advance(1499)
    assert.equal(out.length, 0, 'the warm-up itself stays silent')
    clock.advance(1)
    assert.deepEqual(out, [
      { kind: 'decision', at: 2000 },
    ], 'a new request still live at the warm-up boundary cues once after it')
    tracker.observe(map({ s1: sampleStatus(true, ask('during-warm-up')) }))
    assert.equal(out.length, 1, 'the delayed cue does not repeat the same key')
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ s1: sampleStatus(true, ask('old')) }))
    clock.advance(500)
    tracker.observe(map({ s1: sampleStatus(true, ask('new')) }))
    clock.advance(1500)
    assert.deepEqual(out, [
      { kind: 'decision', at: 2000 },
    ], 'a request replacing the old baseline during warm-up cues for its new key')
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({}))
    clock.advance(500)
    tracker.observe(map({ s1: sampleStatus(true, ask('transient')) }))
    clock.advance(500)
    tracker.observe(map({}))
    clock.advance(1000)
    assert.equal(tracker.state().armed, true)
    assert.equal(out.length, 0, 'a request cleared before warm-up ends has nothing to backfill')
    assert.deepEqual([...tracker.state().queuedDecision], [])
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(null, true)
    clock.advance(3000)
    assert.equal(tracker.state().armed, false, 'warm-up cannot expire without a loaded status baseline')
    tracker.observe(map({ s1: sampleStatus(true, ask('history')) }), true)
    assert.equal(tracker.state().armed, true)
    assert.equal(out.length, 0, 'the first ready snapshot after the timer is still a baseline, not a new request')
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ s1: sampleStatus(true, ask('old')) }))
    clock.advance(500)
    tracker.observe(map({ s1: sampleStatus(true, ask('during-warm-up')) }))
    clock.advance(500)
    tracker.observe(null)
    clock.advance(1000)
    assert.equal(tracker.state().armed, true)
    assert.equal(out.length, 0, 'a missing status table during warm-up withdraws a pending decision instead of cueing the old snapshot')
    assert.deepEqual([...tracker.state().queuedDecision], [])
    tracker.observe(map({ s1: sampleStatus(true, ask('during-warm-up')) }))
    assert.equal(out.length, 0, 'the same request returning after the missing snapshot stays the baseline')
    tracker.observe(map({ s1: sampleStatus(true, ask('after-missing')) }))
    assert.deepEqual(out.map((cue) => cue.kind), ['decision'])
    tracker.dispose()
  }

  // 2 · New pending in any kind (including approval and a future kind) plus
  // simultaneous requests across Sessions still produce one decision cue.
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({}))
    clock.advance(2000)
    tracker.observe(map({
      a: sampleStatus(true, ask('q', 'question')),
      b: sampleStatus(true, ask('p', 'plan-review')),
      c: sampleStatus(false, ask('a', 'approval')),
      d: sampleStatus(false, ask('future', 'a-kind-from-a-plugin')),
    }))
    assert.deepEqual(out.map((e) => e.kind), ['decision'], 'all pending kinds, one batch, one cue')
    clock.advance(2000)
    tracker.dispose()
  }

  // 3 · List readiness delays the baseline even past the timer; no loaded
  // history is mistaken for a fresh request.
  {
    const { clock, out, tracker } = trackerSetup()
    const history = map({ s1: sampleStatus(false, ask('history')) })
    tracker.observe(history, false)
    clock.advance(3000)
    assert.equal(tracker.state().armed, false)
    clock.advance(1000)
    tracker.observe(history, true)
    assert.equal(tracker.state().armed, true)
    assert.equal(out.length, 0)
    clock.advance(50)
    tracker.observe(map({ s1: sampleStatus(false, ask('fresh')) }), true)
    assert.deepEqual(out.map((e) => e.kind), ['decision'])
    tracker.dispose()
  }

  // 4 · A stop is only a completion after the settling window; duplicate false
  // snapshots neither reset nor duplicate it. Early resume cancels and restarts.
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(2000)
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(1999)
    assert.equal(out.length, 0)
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(1)
    assert.deepEqual(out, [{ kind: 'complete', at: 4100 }])
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(2000)
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(1000)
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(500)
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(1999)
    assert.equal(out.length, 0, 'the first stop was cancelled and the second has not matured')
    clock.advance(1)
    assert.deepEqual(out, [{ kind: 'complete', at: 5600 }])
    tracker.dispose()
  }

  // 5 · Removed sessions and a missing whole status table cancel; unknown→false
  // is not a stop; a pending request on that Session wins immediately.
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(2000)
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false) }))
    tracker.observe(map({}))
    clock.advance(3000)
    assert.equal(out.length, 0, 'a removed Session does not get a completion')
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(2000)
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(1500)
    tracker.observe(null)
    assert.deepEqual([...tracker.state().due], [], 'a missing status table cancels the pending completion')
    clock.advance(3000)
    assert.equal(out.length, 0, 'a stale due cue cannot sound without a current status table')
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(3000)
    assert.equal(out.length, 0, 'returning to false after unknown does not restart the cancelled timer')
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(1999)
    assert.equal(out.length, 0)
    clock.advance(1)
    assert.deepEqual(out, [{ kind: 'complete', at: 11600 }], 'a new true→false after recovery still sounds')
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false) }))
    tracker.observe(undefined)
    clock.advance(3000)
    assert.equal(out.length, 1, 'an undefined whole table also cancels without replay')
    assert.deepEqual([...tracker.state().due], [])
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ s1: sampleStatus(undefined) }))
    clock.advance(2000)
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(3000)
    assert.equal(out.length, 0, 'unknown → false is not a running→stopped transition')
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(2000)
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(undefined) }))
    clock.advance(5000)
    assert.equal(out.length, 0, 'true → undefined is unknown, not a stop')
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(1999)
    assert.equal(out.length, 0, 'settling starts again from the next explicit false')
    clock.advance(1)
    assert.deepEqual(out, [{ kind: 'complete', at: 9100 }])
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(2000)
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(900)
    tracker.observe(map({ s1: sampleStatus(false, ask('blocking')) }))
    assert.deepEqual(out.map((e) => e.kind), ['decision'])
    clock.advance(5000)
    assert.deepEqual(out.map((e) => e.kind), ['decision'], 'the pending request cancelled the pending completion; clearing it does not backfill')
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(3000)
    assert.deepEqual(out.map((e) => e.kind), ['decision'])
    tracker.dispose()
  }

  // 5b · A whole missing status table cancels a delayed decision too; returning
  // to the same pending key is not a fresh request and cannot backfill it.
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({}))
    clock.advance(2000)
    tracker.observe(map({ s1: sampleStatus(true, ask('first')) }))
    assert.equal(out.length, 1)
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(true, ask('second')) }))
    assert.deepEqual([...tracker.state().queuedDecision], ['s1'])
    tracker.observe(null)
    assert.deepEqual([...tracker.state().queuedDecision], [], 'an unknown table cancels the queued decision')
    clock.advance(1000)
    assert.equal(out.length, 1)
    tracker.observe(map({ s1: sampleStatus(true, ask('second')) }))
    assert.equal(out.length, 1, 'the same request returning after unknown is not replayed')
    tracker.observe(map({ s1: sampleStatus(true, ask('third')) }))
    assert.equal(out.length, 2, 'a later new request still cues after recovery')
    tracker.dispose()
  }

  // 5c · A Session only present in the pending map (its running field is
  // unknown) is still fully forgotten when it disappears, including a delayed
  // request; if the same identity returns later, it is new again.
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({}))
    clock.advance(2000)
    tracker.observe(map({ ghost: sampleStatus(undefined, ask('ghost')) }))
    assert.deepEqual(out.map((cue) => cue.kind), ['decision'])
    assert.deepEqual([...tracker.state().pending], ['ghost'])
    assert.deepEqual([...tracker.state().running], [], 'unknown running is not recorded as running')
    clock.advance(100)
    tracker.observe(map({ ghost: sampleStatus(undefined, ask('ghost-next')) }))
    assert.deepEqual([...tracker.state().queuedDecision], ['ghost'])
    clock.advance(100)
    tracker.observe(map({}))
    assert.deepEqual([...tracker.state().pending], [], 'a disappeared unknown-running Session clears its pending identity')
    assert.deepEqual([...tracker.state().queuedDecision], [], 'and cancels its delayed decision')
    clock.advance(1000)
    assert.equal(out.length, 1, 'the cancelled request is not backfilled')
    tracker.observe(map({ ghost: sampleStatus(undefined, ask('ghost-next')) }))
    assert.deepEqual(out, [
      { kind: 'decision', at: 2000 },
      { kind: 'decision', at: 3200 },
    ], 'the same identity can cue again after the disappeared Session was fully forgotten')
    tracker.dispose()
  }

  // 6 · Several sessions settling together are one cue. Known failed stops do
  // not use the resolving cue; a subsequent successful stop still can.
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ a: sampleStatus(true), b: sampleStatus(true) }))
    clock.advance(2000)
    tracker.observe(map({ a: sampleStatus(false), b: sampleStatus(false) }))
    clock.advance(2000)
    assert.deepEqual(out, [{ kind: 'complete', at: 4000 }])
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(2000)
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false, null, true) }))
    clock.advance(2000)
    assert.equal(out.length, 0, 'known completionFailed is not presented as a resolving completion')
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false, null, false) }))
    clock.advance(2000)
    assert.deepEqual(out, [{ kind: 'complete', at: 6200 }])
    tracker.dispose()
  }

  // 6b · Once a settling candidate is seen failed, reading the turn may clear
  // completionFailed before its timer; that candidate stays suppressed, while
  // a later stop candidate is judged afresh.
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(2000)
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false, null, true) }))
    clock.advance(400)
    tracker.observe(map({ s1: sampleStatus(false, null, false) }))
    assert.deepEqual([...tracker.state().due], ['s1'], 'the seen-failed candidate keeps its deadline while being suppressed')
    clock.advance(1600)
    assert.equal(out.length, 0, 'reading a stop whose failure was already seen cannot turn it into completion')
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(2000)
    assert.deepEqual(out, [{ kind: 'complete', at: 6200 }], 'a new successful stop is not poisoned by the ended failed candidate')
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(2000)
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false, null, true) }))
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false, null, false) }))
    clock.advance(1900)
    assert.equal(out.length, 0, 'a failure first reported during the settling window is latched too')
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup({ settleMs: 200 })
    tracker.observe(map({ s1: sampleStatus(true), s2: sampleStatus(true) }))
    clock.advance(2000)
    tracker.observe(map({ s1: sampleStatus(true, ask('go')), s2: sampleStatus(true) }))
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(true, ask('go')), s2: sampleStatus(false) }))
    clock.advance(200)
    assert.deepEqual(out.map((cue) => cue.kind), ['decision'])
    assert.deepEqual([...tracker.state().due], ['s2'], 'the completion was re-queued behind the decision cooldown')
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(true, ask('go')), s2: sampleStatus(false, null, true) }))
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(true, ask('go')), s2: sampleStatus(false, null, false) }))
    clock.advance(400)
    assert.deepEqual(out.map((cue) => cue.kind), ['decision'], 'reading a failure during the cooldown recheck keeps it suppressed')
    assert.deepEqual([...tracker.state().due], [])
    tracker.dispose()
  }

  // 7 · A decision may replace a recent completion; completion cannot run over
  // a fresh decision. With a short settle (custom option) that precedence is testable.
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(2000)
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(2000)
    assert.deepEqual(out.map((e) => e.kind), ['complete'])
    tracker.observe(map({ s1: sampleStatus(false, ask('after-complete')) }))
    assert.deepEqual(out.map((e) => e.kind), ['complete', 'decision'], 'a new decision is allowed to replace a recent completion')
    tracker.dispose()
  }
  {
    const { clock, out, tracker } = trackerSetup({ settleMs: 200 })
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(2000)
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(false, ask('ack')) }))
    assert.deepEqual(out.map((e) => e.kind), ['decision'])
    tracker.observe(map({ s1: sampleStatus(false, ask('next-ask')) }))
    assert.equal(out.length, 1, 'a second new request inside 900 ms is coalesced')
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(50)
    tracker.observe(map({ s1: sampleStatus(false) }))
    clock.advance(200)
    assert.deepEqual(out.map((e) => e.kind), ['decision'], 'a stop settling inside the cooldown after a decision stays quiet')
    clock.advance(649)
    assert.equal(out.length, 1, 'the eligible completion waits while the decision cooldown is still active')
    clock.advance(1)
    assert.deepEqual(out, [
      { kind: 'decision', at: 2200 },
      { kind: 'complete', at: 3100 },
    ], 'completion is rechecked against the live state when the cooldown ends')
    tracker.dispose()
  }

  // 8 · Dispose clears all pending timers and stops observation.
  {
    const { clock, out, tracker } = trackerSetup()
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(2000)
    tracker.observe(map({ s1: sampleStatus(false) }))
    assert.equal(clock.pending() > 0, true)
    tracker.dispose()
    assert.equal(clock.pending(), 0)
    clock.advance(5000)
    tracker.observe(map({ s1: sampleStatus(false, ask('late')) }))
    assert.equal(out.length, 0)
  }

  // 9 · A rejected player call (locked, muted or unavailable) is not an emitted
  // cue: it neither replaces the last actual cue nor spends its cooldown.
  {
    const cues = loadRail()
    const clock = createClock()
    const calls = []
    let audible = false
    const tracker = cues.createTracker({
      play: (kind) => { calls.push({ kind, at: clock.now() }); return audible },
      setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, now: clock.now,
    })
    tracker.start()
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(2000)
    tracker.observe(map({ s1: sampleStatus(true, ask('silent')) }))
    assert.deepEqual(calls, [{ kind: 'decision', at: 2000 }])
    clock.advance(100)
    audible = true
    tracker.observe(map({ s1: sampleStatus(true, ask('audible')) }))
    assert.deepEqual(calls.map((cue) => cue.kind), ['decision', 'decision'], 'the rejected attempt did not consume the cooldown')
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(true, ask('blocked')) }))
    assert.equal(calls.length, 2, 'an accepted cue does start the cooldown')
    clock.advance(800)
    assert.deepEqual(calls, [
      { kind: 'decision', at: 2000 },
      { kind: 'decision', at: 2100 },
      { kind: 'decision', at: 3000 },
    ], 'the blocked new key gets its own attempt when the accepted cue cooldown ends')
    tracker.dispose()
  }

  // 10 · Subagent children share the official status table, but neither their
  // pending requests nor their own running→idle may sound as the user's turn.
  {
    const { cues, clock, out, tracker } = trackerSetup()
    assert.equal(typeof cues.statusFor, 'function')
    const byId = {
      main: { id: 'main', origin: 'rewind' },
      child: { id: 'child', origin: 'subagent', parentId: 'main' },
    }
    const topLevel = (statuses) => cues.statusFor(map(statuses), byId)
    const initial = topLevel({
      main: sampleStatus(true),
      child: sampleStatus(true, ask('child-ask')),
    })
    assert.deepEqual([...initial.keys()], ['main'], 'a subagent row is excluded before tracking')
    assert.equal(cues.statusFor(null, byId), null, 'unknown status stays unknown')
    assert.equal(cues.statusFor(map({ main: sampleStatus(true) }), null), null, 'without Session metadata eligibility is unknown')
    tracker.observe(initial)
    clock.advance(2000)
    tracker.observe(topLevel({
      main: sampleStatus(true),
      child: sampleStatus(false, ask('child-ask-next')),
    }))
    clock.advance(3000)
    assert.equal(out.length, 0, 'a child stopping or asking while the parent runs produces no cue')
    tracker.observe(topLevel({
      main: sampleStatus(false),
      child: sampleStatus(true, ask('another-child-ask')),
    }))
    clock.advance(1999)
    assert.equal(out.length, 0)
    clock.advance(1)
    assert.deepEqual(out, [{ kind: 'complete', at: 7000 }], 'only the ordinary Session stop produces the one completion cue')
    tracker.dispose()
  }

  // 11 · With no injected clock, cue deadlines and cooldowns use the monotonic
  // performance clock rather than a wall clock that can move backwards.
  {
    const clock = createClock()
    const cues = loadRail({ performance: { now: () => clock.now() } })
    const out = []
    const tracker = cues.createTracker({
      play: (kind) => { out.push({ kind, at: clock.now() }); return true },
      setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    })
    tracker.start()
    tracker.observe(map({ s1: sampleStatus(true) }))
    clock.advance(2000)
    tracker.observe(map({ s1: sampleStatus(true, ask('first')) }))
    assert.deepEqual(out, [{ kind: 'decision', at: 2000 }])
    clock.advance(100)
    tracker.observe(map({ s1: sampleStatus(true, ask('second')) }))
    clock.advance(799)
    assert.equal(out.length, 1, 'the monotonic clock holds the decision cooldown')
    clock.advance(1)
    assert.deepEqual(out.map((cue) => cue.kind), ['decision', 'decision'])
    tracker.dispose()

    const settleClock = createClock()
    const settleCues = loadRail({ performance: { now: () => settleClock.now() } })
    const settled = []
    const settleTracker = settleCues.createTracker({
      play: (kind) => { settled.push({ kind, at: settleClock.now() }); return true },
      setTimeout: settleClock.setTimeout, clearTimeout: settleClock.clearTimeout,
    })
    settleTracker.start()
    settleTracker.observe(map({ s1: sampleStatus(true) }))
    settleClock.advance(2000)
    settleTracker.observe(map({ s1: sampleStatus(false) }))
    settleClock.advance(1999)
    assert.equal(settled.length, 0)
    settleClock.advance(1)
    assert.deepEqual(settled, [{ kind: 'complete', at: 4000 }])
    settleTracker.dispose()
  }
}

// Source-level UI contract: the controls exist with stable hooks and the
// service wiring exposes both gates. settingsTests() exercises the real
// settings event handlers with a tiny hook/renderer stub.
assert.ok(settingsCode.includes("inject: () => ({ prefs: ctx.aurafolio.prefs, studio: ctx.aurafolioTheme, sounds: ctx.aurafolio.sounds"))
assert.ok(settingsCode.includes("data-sound-preview': 'decision'"))
assert.ok(settingsCode.includes("data-sound-preview': 'complete'"))
assert.ok(settingsCode.includes("'aria-label': '提示音音量'"))
assert.ok(settingsCode.includes("prefs.set({ sound: next })"))
assert.ok(settingsCode.includes("prefs.set({ soundVolume: next })"))
assert.ok(settingsCode.includes('refreshSoundAvailability'))
assert.ok(settingsCode.includes('unlockSoundControl()'))
assert.ok(settingsCode.includes('不是成功回执'))
assert.ok(railCode.includes("inject: () => ({ sounds: ctx.aurafolio && ctx.aurafolio.sounds })"))
assert.ok(railCode.includes('const cueStatus = React.useMemo(() => cueStatusFor(sessionStatus, byId)'))
assert.ok(railCode.includes('cueTrackerRef.current.observe(cueStatus, listReady)'))

;(async () => {
  await coreTests()
  settingsTests()
  railTests()
  console.log('PASS sound: core preferences gate a synthesized 3-note × 3-partial mallet pair; D4–A4–D5 (1–5–8) vs D4–G♯4–D5 (1–♯4–8), gesture unlock (including enabling in settings), no queued stale cue, dispose, and rail warm-up/decision/settle/cooldown/missing-snapshot cleanup rules.')
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
