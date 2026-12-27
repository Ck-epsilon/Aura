import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  CALL_CONNECTED,
  CALL_DIALING,
  CALL_IDLE,
  IDLE_CALL,
  callElapsedSeconds,
  callStatusText,
  connectCallSession,
  hangUpCallSession,
  startCallSession,
} from '../src/dafeiyu/petCall.js'
import {
  HITMASK_RESOLUTION,
  buildWindowRegion,
} from '../src/dafeiyu/petHitRegion.js'
import { maskFromAlpha } from '../src/dafeiyu/petHitmask.js'
import {
  WAKE_SEQUENCE,
  localDateKey,
  nightKeyFor,
  readAwakeNightKey,
  shouldStartSleep,
  writeAwakeNightKey,
} from '../src/dafeiyu/petSleep.js'
import {
  SPEECH_BUBBLE_TTL_MS,
  asyncResultDisposition,
  createVisibleEffectQueue,
  fallbackGreeting,
  greetingAlreadyShown,
  localGreetingPeriod,
  localTimeLabel,
  markGreetingShown,
  speechBubbleShouldClose,
} from '../src/dafeiyu/petUi.js'

test('midnight sleep and sticky wake follow the local-time rules', () => {
  const lateEvening = new Date(2026, 11, 27, 23, 59, 59)
  const midnight = new Date(2026, 11, 28, 0, 0, 0)
  const earlyMorning = new Date(2026, 11, 28, 6, 59, 0)
  const morning = new Date(2026, 11, 28, 7, 0, 0)
  const nextMidnight = new Date(2026, 11, 29, 0, 0, 0)
  assert.equal(nightKeyFor(lateEvening), null)
  assert.equal(nightKeyFor(midnight), localDateKey(midnight))
  assert.equal(nightKeyFor(earlyMorning), localDateKey(earlyMorning))
  assert.equal(nightKeyFor(morning), null)
  assert.equal(shouldStartSleep(midnight, ''), localDateKey(midnight))
  assert.equal(shouldStartSleep(midnight, localDateKey(midnight)), null)
  assert.equal(shouldStartSleep(nextMidnight, localDateKey(midnight)), localDateKey(nextMidnight))
  assert.equal(shouldStartSleep(morning, ''), null)
  assert.deepEqual(WAKE_SEQUENCE, ['wake', 'stretch'])
  const store = new Map()
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }
  writeAwakeNightKey(storage, localDateKey(midnight))
  assert.equal(readAwakeNightKey(storage), localDateKey(midnight))
})

test('call session dials, connects once, and hangup invalidates stale attempts', () => {
  const preCall = { reaction: 'idle', optionsOpen: true, speechBubble: '旧气泡', sendError: '' }
  const dialing = startCallSession(IDLE_CALL, preCall, 1000, 1)
  assert.equal(dialing.phase, CALL_DIALING)
  assert.equal(startCallSession(dialing, preCall, 1100, 2), dialing)
  assert.equal(connectCallSession(dialing, 99, 2000), dialing)
  const connected = connectCallSession(dialing, 1, 1800)
  assert.equal(connected.phase, CALL_CONNECTED)
  assert.equal(callElapsedSeconds(connected, 4800), 3)
  assert.equal(callStatusText(connected), '通话中')
  const hungUp = hangUpCallSession(connected)
  assert.equal(hungUp.phase, CALL_IDLE)
  assert.equal(hungUp.attempt, 2)
  assert.equal(hungUp.preCall, null)
  assert.equal(connectCallSession(hungUp, 1, 5000), hungUp)
})

test('window hit region covers only silhouette spans and visible controls', () => {
  const viewport = { width: 200, height: 200 }
  const mask = {
    resolution: 4,
    rows: [[[0, 2]], [], [], []],
  }
  const regions = buildWindowRegion({
    mask,
    spriteRect: { left: 100, top: 50, width: 80, height: 80 },
    controls: [],
    viewport,
  })
  assert.deepEqual(regions, [[0.5, 0.25, 0.7, 0.35]])
  const withControl = buildWindowRegion({
    mask,
    spriteRect: { left: 100, top: 50, width: 80, height: 80 },
    controls: [{ left: 10, top: 150, width: 80, height: 30 }],
    viewport,
  })
  assert.equal(withControl.length, 2)
  assert.deepEqual(withControl[1], [0.05, 0.75, 0.45, 0.9])
  const moved = buildWindowRegion({
    mask,
    spriteRect: { left: 0, top: 0, width: 80, height: 80 },
    controls: [],
    viewport,
  })
  assert.notDeepEqual(moved, regions)
  const scaled = buildWindowRegion({
    mask,
    spriteRect: { left: 0, top: 0, width: 160, height: 160 },
    controls: [],
    viewport,
  })
  assert.deepEqual(scaled, [[0, 0, 0.4, 0.2]])
  assert.deepEqual(buildWindowRegion({
    mask: { resolution: 4, rows: [[], [], [], []] },
    spriteRect: { left: 100, top: 50, width: 80, height: 80 },
    controls: [],
    viewport,
  }), [])
})

test('alpha masks produce compact horizontal click runs', () => {
  const resolution = 4
  const alpha = new Uint8Array(resolution * resolution)
  alpha[0] = 255
  alpha[1] = 255
  alpha[2] = 20
  alpha[4] = 255
  alpha[7] = 255
  alpha[15] = 100
  const mask = maskFromAlpha(alpha, resolution, 32)
  assert.deepEqual(mask.rows[0], [[0, 2]])
  assert.deepEqual(mask.rows[1], [[0, 1], [3, 4]])
  assert.deepEqual(mask.rows[2], [])
  assert.deepEqual(mask.rows[3], [[3, 4]])
  assert.equal(HITMASK_RESOLUTION, 64)
})

test('speech bubbles expire after 10 seconds and greeting is bounded to once per day', () => {
  assert.equal(SPEECH_BUBBLE_TTL_MS, 10_000)
  assert.equal(speechBubbleShouldClose(1000, 10_999), false)
  assert.equal(speechBubbleShouldClose(1000, 11_000), true)
  const evening = new Date(2026, 11, 27, 21, 19, 0)
  assert.equal(localGreetingPeriod(evening), '晚上')
  assert.match(localTimeLabel(evening), /晚上 21:19/)
  assert.match(fallbackGreeting('大肥鱼', evening), /大肥鱼/)
  assert.match(fallbackGreeting('大肥鱼', evening), /鲸鲸~/)
  const store = new Map()
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }
  assert.equal(greetingAlreadyShown(storage, evening), false)
  markGreetingShown(storage, evening)
  assert.equal(greetingAlreadyShown(storage, evening), true)
  assert.equal(greetingAlreadyShown(storage, new Date(2026, 11, 28, 9, 0, 0)), false)
  assert.deepEqual(asyncResultDisposition({ enabled: true, confirming: false }), { visible: true, defer: false })
  assert.deepEqual(asyncResultDisposition({ enabled: true, confirming: true }), { visible: false, defer: true })
  assert.deepEqual(asyncResultDisposition({ enabled: false, confirming: false }), { visible: false, defer: false })
  assert.deepEqual(asyncResultDisposition({ enabled: false, confirming: true }), { visible: false, defer: false })
  const queue = createVisibleEffectQueue()
  const direct = queue.offer({ bubble: '直接显示' }, { enabled: true, confirming: false })
  assert.equal(direct.visible, true)
  assert.equal(direct.defer, false)
  const deferred = queue.offer({ bubble: '取消后回放' }, { enabled: true, confirming: true })
  assert.deepEqual(deferred, { visible: false, defer: true })
  queue.offer({ bubble: '第二个结果' }, { enabled: true, confirming: true })
  assert.deepEqual(queue.drain(), [{ bubble: '取消后回放' }, { bubble: '第二个结果' }])
  assert.deepEqual(queue.drain(), [])
  queue.offer({ bubble: '确认关闭则丢弃' }, { enabled: true, confirming: true })
  queue.clear()
  assert.deepEqual(queue.drain(), [])
  const discarded = queue.offer({ bubble: '已关闭' }, { enabled: false, confirming: false })
  assert.deepEqual(discarded, { visible: false, defer: false })
  assert.deepEqual(queue.drain(), [])
})

test('desktop settings source no longer renders or edits the core personality prompt', async () => {
  const source = await readFile(
    new URL('../src/dafeiyu/DafeiyuApp.jsx', import.meta.url),
    'utf8',
  )
  assert.doesNotMatch(source, /dafeiyu-personality/)
  assert.doesNotMatch(source, /性格/)
  assert.doesNotMatch(source, /personality/)
})
