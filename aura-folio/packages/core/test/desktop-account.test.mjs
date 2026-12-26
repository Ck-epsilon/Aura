import assert from 'node:assert/strict'
import { test } from 'node:test'

let definition
const previousWindow = globalThis.window
globalThis.window = {
  __ModuleLoader__: { load(value) { definition = value } },
}
await import('../client.js')
if (previousWindow === undefined) delete globalThis.window
else globalThis.window = previousWindow

const { desktopLoginAttempt, createDesktopAccountBrowser } = definition.factory(() => ({})).__test

const authorizeUrl = 'https://platform.deepseek.com/dsh/authorize?state=a%20b&lang=zh_CN&theme=light#welcome'
const waiting = (id = 'attempt-1', url = authorizeUrl) => ({
  view: {
    status: 'signed-out',
    links: { usageUrl: 'https://platform.deepseek.com/usage', topUpUrl: 'https://platform.deepseek.com/top-up' },
    attempt: { id, phase: 'waiting-browser', authorizeUrl: url, expiresAt: 123456 },
  },
  failed: false,
})
const atPhase = (id, phase) => ({
  view: {
    status: 'signed-out',
    links: { usageUrl: 'https://platform.deepseek.com/usage', topUpUrl: 'https://platform.deepseek.com/top-up' },
    attempt: { id, phase },
  },
  failed: false,
})
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

test('only a waiting browser attempt is handed off, with the official theme parameter while preserving the link', () => {
  const dark = desktopLoginAttempt(waiting(), 'dark')
  assert.equal(dark.id, 'attempt-1')
  const url = new URL(dark.url)
  assert.equal(url.searchParams.get('state'), 'a b')
  assert.equal(url.searchParams.get('lang'), 'zh_CN')
  assert.equal(url.searchParams.get('theme'), 'dark')
  assert.equal(url.hash, '#welcome')

  assert.equal(new URL(desktopLoginAttempt(waiting('attempt-2', 'https://example.test/start?theme=light'), 'light').url).searchParams.get('theme'), 'light')
  for (const state of [
    undefined,
    {},
    { view: undefined },
    { view: { attempt: null } },
    atPhase('a', 'initializing'),
    atPhase('a', 'exchanging'),
    atPhase('a', 'succeeded'),
    atPhase('a', 'cancelled'),
    atPhase('a', 'expired'),
    atPhase('a', 'failed'),
    { view: { attempt: { id: 'a', phase: 'waiting-browser' } } },
    { view: { attempt: { id: 'a', phase: 'waiting-browser', authorizeUrl: ':not-a-url' } } },
    { view: { attempt: { phase: 'waiting-browser', authorizeUrl } } },
  ]) {
    assert.equal(desktopLoginAttempt(state, 'light'), null)
  }
})

test('the native handoff is sent once per attempt, not for snapshots of the same attempt', async () => {
  const calls = []
  let scheme = 'light'
  const watcher = createDesktopAccountBrowser({
    readBridge: () => ({
      enqueue(request, timeoutMs) { calls.push({ ...request, timeoutMs }); return Promise.resolve('opened') },
    }),
    colorScheme: () => scheme,
  })
  watcher.observe(waiting())
  watcher.observe(waiting())
  assert.deepEqual(calls, [{
    op: 'account-browser-open',
    url: 'https://platform.deepseek.com/dsh/authorize?state=a+b&lang=zh_CN&theme=light#welcome',
    timeoutMs: 15000,
  }])

  watcher.observe(atPhase('attempt-1', 'exchanging'))
  watcher.observe(atPhase('attempt-1', 'failed'))
  assert.equal(calls.length, 1)

  scheme = 'dark'
  watcher.observe(waiting('attempt-2', 'https://platform.deepseek.com/dsh/authorize?state=next'))
  assert.equal(calls.length, 2)
  assert.equal(new URL(calls[1].url).searchParams.get('theme'), 'dark')
  watcher.observe(waiting('attempt-2', 'https://platform.deepseek.com/dsh/authorize?state=next'))
  assert.equal(calls.length, 2)
  watcher.dispose()
})

test('a bridge that arrives after the snapshot catches up once, and a terminal attempt is not opened late', async () => {
  let bridge
  const calls = []
  const watcher = createDesktopAccountBrowser({
    readBridge: () => bridge,
    colorScheme: () => 'light',
    retryMs: 2,
  })
  watcher.observe(waiting())
  watcher.observe(waiting())
  bridge = { enqueue(op) { calls.push(op); return Promise.resolve('opened') } }
  await delay(15)
  assert.equal(calls.length, 1)

  let lateBridge
  const lateCalls = []
  const late = createDesktopAccountBrowser({
    readBridge: () => lateBridge,
    colorScheme: () => 'light',
    retryMs: 2,
  })
  late.observe(waiting('attempt-cancelled'))
  late.observe(atPhase('attempt-cancelled', 'cancelled'))
  lateBridge = { enqueue(op) { lateCalls.push(op); return Promise.resolve('opened') } }
  await delay(15)
  assert.equal(lateCalls.length, 0)
  watcher.dispose()
  late.dispose()
})

test('a rejected native handoff is swallowed like official Desktop and is not retried for the same attempt', async () => {
  const calls = []
  const watcher = createDesktopAccountBrowser({
    readBridge: () => ({ enqueue(op) { calls.push(op); return Promise.reject(new Error('bridge timeout')) } }),
    colorScheme: () => 'light',
  })
  watcher.observe(waiting())
  await Promise.resolve()
  watcher.observe(waiting())
  assert.equal(calls.length, 1)
  watcher.dispose()
})

test('a queued handoff is aborted when its attempt ends or the watcher is disposed', () => {
  const signals = []
  const watcher = createDesktopAccountBrowser({
    readBridge: () => ({
      enqueue(op, timeoutMs, signal) {
        signals.push(signal)
        return new Promise(() => {})
      },
    }),
    colorScheme: () => 'light',
  })
  watcher.observe(waiting('attempt-cancelled'))
  assert.equal(signals.length, 1)
  assert.equal(signals[0].aborted, false)

  watcher.observe(atPhase('attempt-cancelled', 'cancelled'))
  assert.equal(signals[0].aborted, true)

  watcher.observe(waiting('attempt-expired'))
  watcher.observe(atPhase('attempt-expired', 'expired'))
  watcher.observe(waiting('attempt-disposed'))
  assert.equal(signals.length, 3)
  watcher.dispose()
  assert.equal(signals[1].aborted, true)
  assert.equal(signals[2].aborted, true)
})
