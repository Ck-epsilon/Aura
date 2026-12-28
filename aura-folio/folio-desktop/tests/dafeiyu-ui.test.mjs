import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createServer } from 'vite'

const ROOT = path.resolve(import.meta.dirname, '..')
const CHROME_CANDIDATES = [
  process.env.FOLIO_TEST_CHROME,
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean)
const chromePath = CHROME_CANDIDATES.find((candidate) => existsSync(candidate))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function freePort() {
  const server = createNetServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

const mockInitScript = String.raw`
(() => {
  const scenario = new URLSearchParams(location.search).get('scenario') || 'operator'
  const clone = (value) => JSON.parse(JSON.stringify(value))
  const review = window.__review = {
    calls: [], enabledChanges: [], operatorArgs: null, waitArgs: null, sent: null,
    state: {
      profile: { version: 1, name: '大肥鱼' },
      messages: [],
      voiceOutputEnabled: scenario === 'draft',
      sizePercent: 80,
      enabled: true,
      proactiveGreetingEnabled: false,
      memoryPath: 'E:/isolated/dafeiyu/memory.json',
      limits: { name: 24, message: 2000 },
    },
  }
  let callbackId = 0
  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: 'dafeiyu' },
      currentWebview: { label: 'dafeiyu', windowLabel: 'dafeiyu' },
    },
    transformCallback(callback) {
      callbackId += 1
      window.__dafeiyuTestCallbacks = window.__dafeiyuTestCallbacks || {}
      window.__dafeiyuTestCallbacks[callbackId] = callback
      return callbackId
    },
    unregisterCallback() {},
    convertFileSrc(value) { return value },
    invoke(cmd, args = {}) {
      review.calls.push({ cmd, args })
      const state = () => clone(review.state)
      if (cmd === 'plugin:event|listen') return Promise.resolve(1)
      if (cmd === 'plugin:event|unlisten') return Promise.resolve()
      if (cmd === 'dafeiyu_state') return Promise.resolve(state())
      if (cmd === 'dafeiyu_take_disable_request') return Promise.resolve(false)
      if (cmd === 'dafeiyu_speech_status') return Promise.resolve({ available: false, reason: 'test-asr' })
      if (cmd === 'dafeiyu_speech_output_status') return Promise.resolve({ available: false, reason: 'official-plugin-disabled' })
      if (cmd === 'dafeiyu_set_hit_region') return Promise.resolve()
      if (cmd === 'dafeiyu_set_enabled') {
        review.state.enabled = args.enabled
        review.enabledChanges.push(args.enabled)
        return Promise.resolve(state())
      }
      if (cmd === 'dafeiyu_speak') {
        return Promise.resolve({ ok: false, error: 'test provider unavailable', code: 'provider-unavailable' })
      }
      if (cmd === 'dafeiyu_operator') {
        review.operatorArgs = args
        return new Promise((resolve) => {
          review.deliverOperator = (outcome) => resolve(outcome)
        })
      }
      if (cmd === 'dafeiyu_operator_wait') {
        review.waitArgs = args
        return Promise.resolve({ ok: true, status: 'replied', reply: '检查完成', sessionId: args.sessionId })
      }
      if (cmd === 'dafeiyu_send') {
        review.sent = args.text
        return new Promise((resolve) => {
          review.deliverSend = (reply) => {
            review.state.messages.push(
              { role: 'user', text: args.text },
              { role: 'assistant', text: reply },
            )
            resolve(state())
          }
        })
      }
      if (cmd === 'dafeiyu_greet') return Promise.resolve({ state: state(), greeting: '你好' })
      return Promise.resolve(null)
    },
  }
})();
`

test('DafeiyuApp keeps in-flight operator and draft state across close confirmation', {
  skip: chromePath ? false : 'No Chromium/Chrome/Edge executable found for the UI behavior test',
  timeout: 90_000,
}, async () => {
  const profile = mkdtempSync(path.join(tmpdir(), 'dafeiyu-ui-test-'))
  const vite = await createServer({
    root: ROOT,
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0, strictPort: false },
  })
  let chrome
  let ws
  try {
    await vite.listen()
    const viteUrl = vite.resolvedUrls.local[0]
    const debugPort = await freePort()
    chrome = spawn(chromePath, [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--window-size=420,680',
      'about:blank',
    ], { stdio: 'ignore' })
    let target
    for (let attempt = 0; attempt < 100 && !target; attempt += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
        target = list.find((item) => item.type === 'page')
      } catch {}
      if (!target) await sleep(100)
    }
    assert.ok(target, 'headless browser opened a debug target')
    ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', reject, { once: true })
    })
    let nextId = 1
    const pending = new Map()
    const browserMessages = []
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      if (message.method === 'Runtime.exceptionThrown') {
        browserMessages.push(message.params?.exceptionDetails?.text || 'browser exception')
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
        browserMessages.push(message.params.args?.map((arg) => arg.value ?? arg.description).join(' '))
      }
      if (!message.id || !pending.has(message.id)) return
      const { resolve, reject } = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) reject(new Error(JSON.stringify(message.error)))
      else resolve(message.result)
    })
    function send(method, params = {}) {
      const id = nextId++
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        ws.send(JSON.stringify({ id, method, params }))
      })
    }
    async function evaluate(expression) {
      const result = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      })
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'evaluation failed')
      return result.result.value
    }
    async function waitFor(expression, timeoutMs = 8000) {
      const start = Date.now()
      let last
      while (Date.now() - start < timeoutMs) {
        last = await evaluate(expression)
        if (last) return last
        await sleep(80)
      }
      throw new Error(`waitFor timeout: ${expression} (last=${JSON.stringify(last)})`)
    }
    async function click(selector) {
      const clicked = await evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)})
        if (!element) return false
        element.click()
        return true
      })()`)
      assert.equal(clicked, true, `clicked ${selector}`)
      await sleep(80)
    }
    async function fill(selector, value) {
      await evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)})
        const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, ${JSON.stringify(value)})
        element.dispatchEvent(new Event('input', { bubbles: true }))
      })()`)
      await sleep(80)
    }
    async function openScenario(scenario) {
      await send('Page.addScriptToEvaluateOnNewDocument', { source: mockInitScript })
      await send('Page.navigate', { url: `${viteUrl}index.html?surface=dafeiyu&scenario=${scenario}` })
      try {
        await waitFor("Boolean(document.querySelector('.pet-tap'))", 15_000)
      } catch (error) {
        const diagnostic = await evaluate("({ href: location.href, title: document.title, text: document.body?.innerText || '' })")
        throw new Error(`${error.message}; page=${JSON.stringify(diagnostic)}; browser=${browserMessages.join(' | ')}`)
      }
    }

    // F-04: an operator result arrives while the close confirmation is open.
    await send('Page.enable')
    await send('Runtime.enable')
    await openScenario('operator')
    await click('.pet-tap')
    await waitFor("Boolean(document.querySelector('.operator-button'))")
    await click('.operator-button')
    await waitFor("document.querySelector('.operator-button').classList.contains('is-on')")
    await fill('.compose-input', '帮我看一下工作区')
    await waitFor("!document.querySelector('.send-button').disabled")
    await click('.send-button')
    await waitFor("typeof window.__review.deliverOperator === 'function'")
    await click('.pet-tap')
    await waitFor("Boolean(document.querySelector('.hide-button'))")
    await click('.hide-button')
    await waitFor("Boolean(document.querySelector('.disable-confirm'))")
    await evaluate("window.__review.deliverOperator({ ok: true, status: 'waiting', sessionId: 'sess-test-1', reply: '检查还在继续' })")
    await sleep(250)
    assert.equal(await evaluate("document.querySelectorAll('.disable-confirm').length"), 1)
    await click('.disable-confirm .primary-button')
    await waitFor("!document.querySelector('.disable-confirm')")
    await waitFor("document.querySelector('.operator-wait-row') !== null")
    const afterCancel = await evaluate(`({
      operatorOn: document.querySelector('.operator-button').classList.contains('is-on'),
      waitButtons: [...document.querySelectorAll('.operator-wait-button')].map((button) => button.textContent.trim()),
      compose: document.querySelector('.compose-input').value,
      enabledChanges: window.__review.enabledChanges,
    })`)
    assert.equal(afterCancel.operatorOn, false)
    assert.deepEqual(afterCancel.waitButtons, ['再等一分钟', '取消代办'])
    assert.equal(afterCancel.compose, '')
    assert.deepEqual(afterCancel.enabledChanges, [])
    await click('.operator-wait-button')
    await waitFor("window.__review.waitArgs !== null")
    assert.deepEqual(await evaluate('window.__review.waitArgs'), { sessionId: 'sess-test-1' })

    // F-01/F-05: confirm disable while a normal reply is in flight, deliver it
    // after disable, reopen through the state-refresh path and inspect the draft.
    await send('Page.navigate', { url: `${viteUrl}index.html?surface=dafeiyu&scenario=draft` })
    await waitFor("Boolean(document.querySelector('.pet-tap'))", 15_000)
    await click('.pet-tap')
    await waitFor("Boolean(document.querySelector('.compose-input'))")
    await fill('.compose-input', '待回复的消息')
    await waitFor("!document.querySelector('.send-button').disabled")
    await click('.send-button')
    await waitFor("typeof window.__review.deliverSend === 'function'")
    await click('.pet-tap')
    await waitFor("Boolean(document.querySelector('.hide-button'))")
    await click('.hide-button')
    await waitFor("Boolean(document.querySelector('.disable-confirm'))")
    await click('.disable-confirm .danger-button')
    await waitFor("window.__review.enabledChanges.includes(false)")
    await evaluate("window.__review.deliverSend('迟到的回复')")
    await sleep(400)
    const afterLateReply = await evaluate(`({
      enabled: window.__review.state.enabled,
      bubble: document.querySelector('.pet-speech')?.innerText || null,
      speakCalls: window.__review.calls.filter((call) => call.cmd === 'dafeiyu_speak').length,
      composeInDom: document.querySelector('.compose-input')?.value ?? null,
    })`)
    assert.equal(afterLateReply.enabled, false)
    assert.equal(afterLateReply.bubble, null)
    assert.equal(afterLateReply.speakCalls, 0)
    assert.equal(afterLateReply.composeInDom, null)
    await evaluate("window.__review.state.enabled = true; window.dispatchEvent(new Event('focus')); true")
    await waitFor("document.querySelector('.dafeiyu-app')?.dataset.petEnabled === 'true' && Boolean(document.querySelector('.pet-tap'))")
    await click('.pet-tap')
    await waitFor("Boolean(document.querySelector('.compose-input'))")
    const afterReopen = await evaluate(`({
      compose: document.querySelector('.compose-input').value,
      chat: document.querySelector('.pet-chat')?.innerText || '',
      speakCalls: window.__review.calls.filter((call) => call.cmd === 'dafeiyu_speak').length,
    })`)
    assert.equal(afterReopen.compose, '')
    assert.match(afterReopen.chat, /待回复的消息/)
    assert.match(afterReopen.chat, /迟到的回复/)
    assert.equal(afterReopen.speakCalls, 0)
  } finally {
    try { ws?.close() } catch {}
    try { chrome?.kill() } catch {}
    await vite.close().catch(() => undefined)
    await sleep(200)
    try { rmSync(profile, { recursive: true, force: true }) } catch {}
  }
})
