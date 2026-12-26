import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import test from 'node:test'
import path from 'node:path'
import { apply, OPERATOR_CANCEL_ROUTE, OPERATOR_ROUTE, OPERATOR_WAIT_ROUTE, ROUTE, SPEECH_ROUTE, SPEECH_OUTPUT_ROUTE } from '../index.js'

const OPERATOR_WORKSPACE = path.resolve(import.meta.dirname, '..')

function fakeRequest(method, body, token) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  return {
    method,
    headers: token === undefined ? {} : { 'x-folio-dafeiyu-token': token },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

function fakeResponse() {
  return {
    status: null,
    headers: {},
    headersSent: false,
    writableEnded: false,
    body: '',
    setHeader(name, value) { this.headers[name] = value },
    writeHead(status, headers = {}) {
      this.status = status
      Object.assign(this.headers, headers)
      this.headersSent = true
    },
    end(body = '') {
      this.body += body
      this.writableEnded = true
    },
    json() { return JSON.parse(this.body) },
  }
}

function harness({ token = 'a'.repeat(32), selection, stream, speechController, textToSpeech, sessionController, workspaceController, tools } = {}) {
  const previous = process.env.FOLIO_DAFEIYU_TOKEN
  process.env.FOLIO_DAFEIYU_TOKEN = token
  const routes = new Map()
  let chatCalls = 0
  const ctx = {
    webServer: { register(value) { routes.set(value.path, value); return () => {} } },
    effect(run) { return run() },
    get(key) {
      if (key === 'speechController') return speechController
      if (key === 'textToSpeech') return textToSpeech
      if (key === 'sessionController') return sessionController
      if (key === 'workspaceController') return workspaceController
      if (key === 'tools') return tools
      return undefined
    },
    agentDefaultModel: {
      currentSelection() {
        return selection ?? { provider: 'test-provider', model: 'test-model', reasoningEffort: 'low' }
      },
    },
    llm: {
      stream(options) {
        chatCalls += 1
        if (stream) return stream(options)
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: '咕噜，' }
          yield { type: 'text-delta', index: 0, text: '我记住啦。' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
  }
  apply(ctx)
  process.env.FOLIO_DAFEIYU_TOKEN = previous
  if (previous === undefined) delete process.env.FOLIO_DAFEIYU_TOKEN
  return { route: routes.get(ROUTE), routes, ctx, chatCalls: () => chatCalls }
}

test('registers only when Folio supplied a launch token', () => {
  const previous = process.env.FOLIO_DAFEIYU_TOKEN
  delete process.env.FOLIO_DAFEIYU_TOKEN
  let registered = false
  apply({
    webServer: { register() { registered = true; return () => {} } },
    effect(run) { return run() },
    llm: {}, agentDefaultModel: {},
  })
  process.env.FOLIO_DAFEIYU_TOKEN = previous
  if (previous === undefined) delete process.env.FOLIO_DAFEIYU_TOKEN
  assert.equal(registered, false)
})

test('uses a stateless one-shot call with the default model routing', async () => {
  let seen
  const { route } = harness({ stream(options) { seen = options; return (async function* () {
    yield { type: 'reasoning-delta', index: 0, text: '思考不进入答复' }
    yield { type: 'text-delta', index: 0, text: '记得。' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })() } })
  assert.equal(route.path, ROUTE)
  assert.equal(route.auth, 'anonymous')
  const req = fakeRequest('POST', { system: '你叫大肥鱼。', user: '你还记得我吗？' }, 'a'.repeat(32))
  const res = fakeResponse()
  await route.handler(req, res)
  assert.equal(res.status, 200)
  assert.deepEqual(res.json(), { reply: '记得。' })
  assert.equal(seen.provider, 'test-provider')
  assert.equal(seen.model, 'test-model')
  assert.equal(seen.reasoningEffort, 'low')
  assert.equal(seen.system, '你叫大肥鱼。')
  assert.deepEqual(seen.messages, [{ role: 'user', content: [{ type: 'text', text: '你还记得我吗？' }] }])
  assert.equal('sessionId' in seen, false)
  assert.equal('tools' in seen, false)
  assert.equal(seen.signal instanceof AbortSignal, true)
})

test('rejects a missing or wrong token before reading the body', async () => {
  const { route } = harness()
  for (const token of [undefined, 'b'.repeat(32), 'short']) {
    const res = fakeResponse()
    await route.handler(fakeRequest('POST', { system: 'x', user: '你好' }, token), res)
    assert.equal(res.status, 401)
    assert.match(res.json().error, /只有本机 Folio/)
  }
})

test('round-trips a POST and refuses other methods or malformed bodies', async () => {
  const { route } = harness()
  const get = fakeResponse()
  await route.handler(fakeRequest('GET', undefined, 'a'.repeat(32)), get)
  assert.equal(get.status, 405)
  assert.equal(get.headers.Allow, 'POST')

  const bad = fakeResponse()
  await route.handler(fakeRequest('POST', { system: 'x' }, 'a'.repeat(32)), bad)
  assert.equal(bad.status, 400)
})

test('surfaces an aborted stream instead of returning a partial reply', async () => {
  const { route } = harness({ stream() { return (async function* () {
    yield { type: 'text-delta', index: 0, text: '半句话' }
    yield { type: 'finish', reason: { kind: 'aborted', failure: { message: '已取消' } } }
  })() } })
  const res = fakeResponse()
  await route.handler(fakeRequest('POST', { system: 'x', user: '你好' }, 'a'.repeat(32)), res)
  assert.equal(res.status, 502)
  assert.match(res.json().error, /已取消/)
  assert.equal('reply' in res.json(), false)
})

test('reports a missing default model without calling the model', async () => {
  const { route } = harness({ selection: {} })
  const res = fakeResponse()
  await route.handler(fakeRequest('POST', { system: 'x', user: '你好' }, 'a'.repeat(32)), res)
  assert.equal(res.status, 503)
  assert.match(res.json().error, /默认模型/)
})

test('speech status uses the official catalog and not the chat model', async () => {
  let read = 0
  let transcript
  const catalog = {
    providers: [{ id: 'test-asr', name: '官方测试识别', location: 'host-local', languages: ['auto'], preparation: { phase: 'ready' } }],
    selection: { mode: 'auto', providerId: 'test-asr', language: 'auto' },
    maxAudioBytes: 4 * 1024 * 1024,
    maxDurationSeconds: 120,
  }
  const { routes, chatCalls } = harness({
    speechController: {
      catalog() { read += 1; return catalog },
      async transcribe(request, signal) {
        transcript = { request, signal }
        return { text: '咕噜，我听见啦。', audioSeconds: 1.25, inferenceSeconds: 0.4 }
      },
    },
  })
  const route = routes.get(SPEECH_ROUTE)
  assert.equal(route.auth, 'anonymous')
  const status = fakeResponse()
  await route.handler(fakeRequest('GET', undefined, 'a'.repeat(32)), status)
  assert.equal(status.status, 200)
  assert.deepEqual(status.json(), { available: true, ...catalog })
  assert.equal(read, 1)
  assert.equal(chatCalls(), 0)

  const result = fakeResponse()
  await route.handler(fakeRequest('POST', {
    audioBase64: 'UklGRg==', providerId: 'test-asr', language: 'auto',
  }, 'a'.repeat(32)), result)
  assert.equal(result.status, 200)
  assert.deepEqual(result.json(), { text: '咕噜，我听见啦。', audioSeconds: 1.25, inferenceSeconds: 0.4 })
  assert.deepEqual(transcript.request, { audioBase64: 'UklGRg==', providerId: 'test-asr', language: 'auto' })
  assert.equal(transcript.signal instanceof AbortSignal, true)
  assert.equal(chatCalls(), 0)
})

test('speech is optional: text chat still works when the official controller is absent', async () => {
  const { route, routes, chatCalls } = harness()
  const status = fakeResponse()
  await routes.get(SPEECH_ROUTE).handler(fakeRequest('GET', undefined, 'a'.repeat(32)), status)
  assert.deepEqual(status.json(), { available: false, reason: 'DSH 官方语音输入插件尚未启用' })
  const post = fakeResponse()
  await routes.get(SPEECH_ROUTE).handler(fakeRequest('POST', { audioBase64: 'UklGRg==' }, 'a'.repeat(32)), post)
  assert.equal(post.status, 503)
  assert.equal(post.json().code, 'speech-unavailable')
  assert.equal(chatCalls(), 0)

  const chat = fakeResponse()
  await route.handler(fakeRequest('POST', { system: '你是大肥鱼。', user: '你好' }, 'a'.repeat(32)), chat)
  assert.equal(chat.status, 200)
  assert.equal(chatCalls(), 1)
})

test('speech errors keep the official classification and bad input never calls it', async () => {
  let calls = 0
  let shouldThrow = true
  const { routes } = harness({
    speechController: {
      catalog() { return { providers: [], selection: { mode: 'auto', providerId: 'x', language: 'auto' }, maxAudioBytes: 46, maxDurationSeconds: 1 } },
      async transcribe() {
        calls += 1
        if (shouldThrow) throw Object.assign(new Error('WAV is invalid'), { code: 'speech/invalid-audio', details: { reason: 'bad wave' } })
        return { text: 'ok', audioSeconds: 0.1, inferenceSeconds: 0.1 }
      },
    },
  })
  const route = routes.get(SPEECH_ROUTE)
  for (const [method, body, status] of [
    ['PUT', undefined, 405],
    ['POST', { audioBase64: '' }, 400],
    ['POST', { audioBase64: 'abc', providerId: 7 }, 400],
  ]) {
    const res = fakeResponse()
    await route.handler(fakeRequest(method, body, 'a'.repeat(32)), res)
    assert.equal(res.status, status)
    assert.equal(calls, 0)
  }
  const rejected = fakeResponse()
  await route.handler(fakeRequest('POST', { audioBase64: 'abc' }, 'a'.repeat(32)), rejected)
  assert.equal(rejected.status, 400)
  assert.equal(rejected.json().code, 'speech/invalid-audio')
  assert.equal(calls, 1)
  shouldThrow = false
  const accepted = fakeResponse()
  await route.handler(fakeRequest('POST', { audioBase64: 'abc' }, 'a'.repeat(32)), accepted)
  assert.equal(accepted.status, 200)
  assert.equal(accepted.json().text, 'ok')
  assert.equal(calls, 2)
})

test('speech route checks the Folio token before reading a request', async () => {
  let called = 0
  const { routes } = harness({
    speechController: {
      catalog() { called += 1; return {} },
      async transcribe() { called += 1; return { text: 'no' } },
    },
  })
  const route = routes.get(SPEECH_ROUTE)
  for (const method of ['GET', 'POST']) {
    const res = fakeResponse()
    await route.handler(fakeRequest(method, { audioBase64: 'abc' }, 'wrong-token'), res)
    assert.equal(res.status, 401)
    assert.equal(called, 0)
  }
})

function voiceProvider(overrides = {}) {
  return {
    id: 'deepseek-tts',
    name: 'DeepSeek',
    location: 'cloud',
    audio: { encoding: 'pcm-s16le', sampleRate: 24000 },
    maxCharacters: 5000,
    voices: ['stella', 'tide'],
    voice: 'stella',
    availability: { phase: 'ready' },
    ...overrides,
  }
}

test('voice output reads the official textToSpeech state and returns only transient PCM', async () => {
  const provider = voiceProvider()
  const pcm = new Uint8Array([0, 0, 1, 0, 255, 127])
  let resolveRequest
  let synthesis
  let synthesisCalls = 0
  const service = {
    snapshot() { return { selected: provider.id, providers: [provider] } },
    resolve(request) { resolveRequest = request; return { request, provider } },
    async *synthesize(spec, signal) {
      synthesisCalls += 1
      synthesis = { spec, signal }
      yield pcm.slice(0, 2)
      yield pcm.slice(2)
    },
  }
  const { routes, chatCalls } = harness({ textToSpeech: service })
  const route = routes.get(SPEECH_OUTPUT_ROUTE)
  assert.equal(route.path, SPEECH_OUTPUT_ROUTE)
  assert.equal(route.auth, 'anonymous')

  const status = fakeResponse()
  await route.handler(fakeRequest('GET', undefined, 'a'.repeat(32)), status)
  assert.equal(status.status, 200)
  assert.deepEqual(status.json(), {
    available: true,
    provider: {
      id: 'deepseek-tts',
      name: 'DeepSeek',
      maxCharacters: 5000,
      voices: ['stella', 'tide'],
      voice: 'stella',
      sampleRate: 24000,
      availability: { phase: 'ready' },
    },
  })

  const answer = fakeResponse()
  await route.handler(fakeRequest('POST', { text: '你好，大肥鱼。' }, 'a'.repeat(32)), answer)
  assert.equal(answer.status, 200)
  assert.deepEqual(answer.json(), {
    audioBase64: Buffer.from(pcm).toString('base64'),
    sampleRate: 24000,
  })
  assert.deepEqual(resolveRequest, { text: '你好，大肥鱼。' })
  assert.equal(synthesisCalls, 1)
  assert.equal(synthesis.spec.request, resolveRequest)
  assert.equal(synthesis.signal instanceof AbortSignal, true)
  assert.equal(synthesis.signal.aborted, false)
  assert.equal(chatCalls(), 0)
})

test('voice output is optional: no official TTS service leaves text chat working', async () => {
  const { route, routes, chatCalls } = harness()
  const voice = routes.get(SPEECH_OUTPUT_ROUTE)
  const status = fakeResponse()
  await voice.handler(fakeRequest('GET', undefined, 'a'.repeat(32)), status)
  assert.equal(status.status, 200)
  assert.deepEqual(status.json(), { available: false, reason: 'official-plugin-disabled' })
  const post = fakeResponse()
  await voice.handler(fakeRequest('POST', { text: '你好' }, 'a'.repeat(32)), post)
  assert.equal(post.status, 503)
  assert.equal(post.json().code, 'speech-output-unavailable')
  assert.equal(chatCalls(), 0)

  const chat = fakeResponse()
  await route.handler(fakeRequest('POST', { system: '你是大肥鱼。', user: '你好' }, 'a'.repeat(32)), chat)
  assert.equal(chat.status, 200)
  assert.equal(chatCalls(), 1)
})

test('voice output validates input and keeps the official provider error code', async () => {
  let snapshotCalls = 0
  let resolveCalls = 0
  let synthesisCalls = 0
  const service = {
    snapshot() {
      snapshotCalls += 1
      return { selected: 'deepseek-tts', providers: [voiceProvider({ maxCharacters: 7 })] }
    },
    resolve(request) {
      resolveCalls += 1
      return request
    },
    async *synthesize() {
      synthesisCalls += 1
      throw Object.assign(new Error('This account is not signed in'), { code: 'sign-in-required' })
    },
  }
  const { routes, chatCalls } = harness({ textToSpeech: service })
  const route = routes.get(SPEECH_OUTPUT_ROUTE)
  for (const [method, body, status] of [
    ['PUT', { text: '你好' }, 405],
    ['POST', {}, 400],
    ['POST', { text: '   ' }, 400],
    ['POST', { text: '12345678' }, 400],
  ]) {
    const res = fakeResponse()
    await route.handler(fakeRequest(method, body, 'a'.repeat(32)), res)
    assert.equal(res.status, status)
  }
  assert.equal(snapshotCalls, 1)
  assert.equal(resolveCalls, 0)
  assert.equal(synthesisCalls, 0)

  const rejected = fakeResponse()
  await route.handler(fakeRequest('POST', { text: '你好。' }, 'a'.repeat(32)), rejected)
  assert.equal(rejected.status, 502)
  assert.equal(rejected.json().code, 'sign-in-required')
  assert.equal('audioBase64' in rejected.json(), false)
  assert.equal(resolveCalls, 1)
  assert.equal(synthesisCalls, 1)
  assert.equal(chatCalls(), 0)

  const unconfigured = harness({
    textToSpeech: {
      snapshot() { return { selected: '', providers: [] } },
      resolve() { throw new Error('must not be called') },
    },
  })
  const missing = fakeResponse()
  await unconfigured.routes.get(SPEECH_OUTPUT_ROUTE).handler(
    fakeRequest('POST', { text: '你好' }, 'a'.repeat(32)),
    missing,
  )
  assert.equal(missing.status, 503)
  assert.equal(missing.json().code, 'service-unavailable')
  const missingStatus = fakeResponse()
  await unconfigured.routes.get(SPEECH_OUTPUT_ROUTE).handler(
    fakeRequest('GET', undefined, 'a'.repeat(32)),
    missingStatus,
  )
  assert.deepEqual(missingStatus.json(), { available: false, reason: 'provider-not-configured' })
})

test('voice output checks the Folio token before reading or synthesizing', async () => {
  let looked = 0
  const service = {
    snapshot() { looked += 1; return { selected: 'deepseek-tts', providers: [voiceProvider()] } },
    resolve() { looked += 1; throw new Error('must not be called') },
  }
  const { routes } = harness({ textToSpeech: service })
  const route = routes.get(SPEECH_OUTPUT_ROUTE)
  for (const method of ['GET', 'POST']) {
    const res = fakeResponse()
    await route.handler(fakeRequest(method, { text: '你好' }, 'wrong-token'), res)
    assert.equal(res.status, 401)
    assert.equal(looked, 0)
  }
})

test('operator runs one read-only task in a real DSH session and returns its final message', async () => {
  let createdWith
  let renamed
  let prompted
  let waitedWith
  const controller = {
    async create(request) {
      createdWith = request
      return { sessionId: 'session-operator-test' }
    },
    async rename(request) {
      renamed = request
      return { title: request.title, seq: 1 }
    },
    async prompt(request, signal) {
      prompted = { request, signal }
      return { accepted: true }
    },
    async wait(request, signal) {
      waitedWith = { request, signal }
      return {
        reason: 'idle',
        state: { cursor: 9, active: true, running: false, queue: [], pendingInput: [] },
        output: {
          truncated: false,
          records: [{
            type: 'event',
            event: {
              type: 'assistant/message',
              data: { message: { content: [{ type: 'thinking', text: '内部推理' }, { type: 'text', text: '只读检查完成。' }] } },
            },
          }],
        },
      }
    },
  }
  const { routes } = harness({
    sessionController: controller,
    workspaceController: {
      async initializeDefault() {
        return { workspace: { workspaceId: 'workspace-operator-test', path: OPERATOR_WORKSPACE, title: '改过名字的工作区' } }
      },
    },
  })
  const route = routes.get(OPERATOR_ROUTE)
  assert.ok(route)
  const result = fakeResponse()
  await route.handler(fakeRequest('POST', { text: '看看当前工作区里有什么' }, 'a'.repeat(32)), result)
  assert.equal(result.status, 200)
  assert.deepEqual(result.json(), {
    sessionId: 'session-operator-test',
    status: 'replied',
    reply: '只读检查完成。',
    truncated: false,
  })
  assert.deepEqual(createdWith, { workspaceId: 'workspace-operator-test' })
  assert.match(renamed.title, /^大肥鱼代办 · /)
  assert.equal(prompted.request.sessionId, 'session-operator-test')
  assert.equal(prompted.request.mode, 'queue')
  assert.match(prompted.request.content[0].text, /看看当前工作区里有什么/)
  assert.match(prompted.request.content[0].text, /只读代办 MVP/)
  assert.match(prompted.request.content[0].text, /宿主层会拒绝其他工具/)
  assert.match(prompted.request.content[0].text, /不要请求放权/)
  assert.ok(prompted.signal instanceof AbortSignal)
  assert.equal(waitedWith.request.sessionId, 'session-operator-test')
  assert.ok(waitedWith.signal instanceof AbortSignal)
})

test('operator exposes input-required and waiting states without pretending success', async () => {
  const controller = {
    async create() { return { sessionId: 'session-operator-test' } },
    async prompt() { return { accepted: true } },
    async wait() {
      return {
        reason: 'input-required',
        state: { cursor: 4, active: true, running: true, queue: [], pendingInput: ['approval'] },
        output: { truncated: false, records: [] },
      }
    },
  }
  const { routes } = harness({
    sessionController: controller,
    workspaceController: {
      async initializeDefault() { return { workspace: { workspaceId: 'workspace-operator-test', path: OPERATOR_WORKSPACE } } },
    },
  })
  const res = fakeResponse()
  await routes.get(OPERATOR_ROUTE).handler(
    fakeRequest('POST', { text: '帮我处理文件' }, 'a'.repeat(32)),
    res,
  )
  assert.equal(res.status, 200)
  assert.deepEqual(res.json(), {
    sessionId: 'session-operator-test',
    status: 'input-required',
    reply: '',
    truncated: false,
  })
})

test('operator wait continues only a Host-issued session and returns the next outcome', async () => {
  let waits = 0
  const controller = {
    async create() { return { sessionId: 'session-operator-wait' } },
    async prompt() { return { accepted: true } },
    async wait(request) {
      assert.equal(request.sessionId, 'session-operator-wait')
      waits += 1
      if (waits === 1) {
        return { reason: 'waiting', state: {}, output: { truncated: false, records: [] } }
      }
      return {
        reason: 'idle',
        state: { cursor: 2, active: true, running: false, queue: [], pendingInput: [] },
        output: {
          truncated: false,
          records: [{
            type: 'event',
            event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '等到了，只读完成。' }] } } },
          }],
        },
      }
    },
  }
  const { routes } = harness({
    sessionController: controller,
    workspaceController: {
      async initializeDefault() { return { workspace: { workspaceId: 'workspace-operator-wait', path: OPERATOR_WORKSPACE } } },
    },
  })
  const first = fakeResponse()
  await routes.get(OPERATOR_ROUTE).handler(
    fakeRequest('POST', { text: '帮我检查一下' }, 'a'.repeat(32)),
    first,
  )
  assert.equal(first.json().status, 'waiting')

  const unknown = fakeResponse()
  await routes.get(OPERATOR_WAIT_ROUTE).handler(
    fakeRequest('POST', { sessionId: 'not-issued-by-this-host' }, 'a'.repeat(32)),
    unknown,
  )
  assert.equal(unknown.status, 404)
  assert.equal(unknown.json().code, 'operator-session-unknown')
  assert.equal(waits, 1)

  const next = fakeResponse()
  await routes.get(OPERATOR_WAIT_ROUTE).handler(
    fakeRequest('POST', { sessionId: 'session-operator-wait' }, 'a'.repeat(32)),
    next,
  )
  assert.equal(next.status, 200)
  assert.deepEqual(next.json(), {
    sessionId: 'session-operator-wait',
    status: 'replied',
    reply: '等到了，只读完成。',
    truncated: false,
  })
  assert.equal(waits, 2)
})

test('operator cancel only acts on a Host-issued session and forwards the DSH cancel', async () => {
  const cancelled = []
  const controller = {
    async create() { return { sessionId: 'session-operator-cancel' } },
    async prompt() { return { accepted: true } },
    async wait() {
      return { reason: 'waiting', state: {}, output: { truncated: false, records: [] } }
    },
    async cancel(request) {
      cancelled.push(request)
      return { accepted: true }
    },
  }
  const { routes } = harness({
    sessionController: controller,
    workspaceController: {
      async initializeDefault() { return { workspace: { workspaceId: 'workspace-operator-cancel', path: OPERATOR_WORKSPACE } } },
    },
  })
  const first = fakeResponse()
  await routes.get(OPERATOR_ROUTE).handler(
    fakeRequest('POST', { text: '帮我检查一下' }, 'a'.repeat(32)),
    first,
  )
  assert.equal(first.json().status, 'waiting')

  const unknown = fakeResponse()
  await routes.get(OPERATOR_CANCEL_ROUTE).handler(
    fakeRequest('POST', { sessionId: 'not-issued-by-this-host' }, 'a'.repeat(32)),
    unknown,
  )
  assert.equal(unknown.status, 404)
  assert.equal(unknown.json().code, 'operator-session-unknown')
  assert.equal(cancelled.length, 0)

  const cancelledResponse = fakeResponse()
  await routes.get(OPERATOR_CANCEL_ROUTE).handler(
    fakeRequest('POST', { sessionId: 'session-operator-cancel' }, 'a'.repeat(32)),
    cancelledResponse,
  )
  assert.equal(cancelledResponse.status, 200)
  assert.deepEqual(cancelledResponse.json(), {
    sessionId: 'session-operator-cancel',
    status: 'cancelled',
    reply: '',
    truncated: false,
  })
  assert.deepEqual(cancelled, [{ sessionId: 'session-operator-cancel' }])
})

test('operator does not report idle-without-reply as completion', async () => {
  const { routes } = harness({
    sessionController: {
      async create() { return { sessionId: 'session-operator-idle' } },
      async prompt() { return { accepted: true } },
      async wait() {
        return {
          reason: 'idle',
          state: { cursor: 7, active: false, running: false, queue: null, pendingInput: [] },
          output: { truncated: false, records: [] },
        }
      },
    },
    workspaceController: {
      async initializeDefault() { return { workspace: { workspaceId: 'workspace-operator-test', path: OPERATOR_WORKSPACE } } },
    },
  })
  const result = fakeResponse()
  await routes.get(OPERATOR_ROUTE).handler(
    fakeRequest('POST', { text: '帮我检查一下' }, 'a'.repeat(32)),
    result,
  )
  assert.equal(result.status, 200)
  assert.deepEqual(result.json(), {
    sessionId: 'session-operator-idle',
    status: 'ended-without-reply',
    reply: '',
    truncated: false,
  })
})

test('operator does not report interrupted or tool-call fragments as a final reply', async () => {
  const cases = [
    {
      label: 'interrupted',
      data: {
        interrupted: true,
        message: { content: [{ type: 'text', text: '我先查看一下文件，稍后汇报。' }] },
      },
    },
    {
      label: 'tool-call',
      data: {
        message: {
          content: [
            { type: 'text', text: '先看一下。' },
            { type: 'tool-call', id: 'call-1', name: 'read', arguments: {} },
          ],
        },
      },
    },
  ]
  for (const entry of cases) {
    const { routes } = harness({
      sessionController: {
        async create() { return { sessionId: 'session-operator-fragment' } },
        async prompt() { return { accepted: true } },
        async wait() {
          return {
            reason: 'idle',
            state: { cursor: 3, active: true, running: false, queue: [], pendingInput: [] },
            output: {
              truncated: false,
              records: [
                { type: 'event', event: { type: 'assistant/message', data: entry.data } },
                {
                  type: 'event',
                  event: {
                    type: 'assistant/message',
                    data: { message: { content: [{ type: 'text', text: '上一轮的旧文字。' }] } },
                  },
                },
              ],
            },
          }
        },
      },
      workspaceController: {
        async initializeDefault() { return { workspace: { workspaceId: 'workspace-operator-fragment', path: OPERATOR_WORKSPACE } } },
      },
    })
    const res = fakeResponse()
    await routes.get(OPERATOR_ROUTE).handler(
      fakeRequest('POST', { text: '查看文件' }, 'a'.repeat(32)),
      res,
    )
    assert.equal(res.status, 200, entry.label)
    assert.equal(res.json().status, 'ended-without-reply', entry.label)
    assert.equal(res.json().reply, '', entry.label)
  }
})

test('operator installs a Host-level read-only tool guard for its own session only', async () => {
  let guard
  const { routes } = harness({
    tools: { guard(fn) { guard = fn; return () => {} } },
    sessionController: {
      async create() { return { sessionId: 'session-operator-guard' } },
      async prompt() { return { accepted: true } },
      async wait() {
        return {
          reason: 'idle',
          state: { cursor: 1, active: true, running: false, queue: [], pendingInput: [] },
          output: {
            truncated: false,
            records: [{
              type: 'event',
              event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '只读完成。' }] } } },
            }],
          },
        }
      },
    },
    workspaceController: {
      async initializeDefault() { return { workspace: { workspaceId: 'workspace-operator-test', path: OPERATOR_WORKSPACE } } },
    },
  })
  assert.equal(typeof guard, 'function')
  const result = fakeResponse()
  await routes.get(OPERATOR_ROUTE).handler(
    fakeRequest('POST', { text: '读一下工作区' }, 'a'.repeat(32)),
    result,
  )
  assert.equal(result.status, 200)
  const allowed = [
    ['read', { file_path: path.join(OPERATOR_WORKSPACE, 'index.js') }],
    ['glob', { pattern: '**/*.js', path: OPERATOR_WORKSPACE }],
    ['grep', { pattern: 'operator', path: OPERATOR_WORKSPACE }],
    ['glob', { pattern: '*.js' }],
    ['grep', { pattern: 'operator' }],
  ]
  for (const [name, args] of allowed) {
    assert.equal(guard({ agent: { id: 'session-operator-guard' }, name, arguments: args }), undefined)
  }
  const denied = guard({ agent: { id: 'session-operator-guard' }, name: 'pwsh', arguments: {} })
  assert.match(denied.reason, /宿主层已拒绝工具「pwsh」/)
  assert.equal(denied.info.code, 'operator-read-only-tool')
  const escaped = guard({
    agent: { id: 'session-operator-guard' },
    name: 'read',
    arguments: { file_path: path.resolve(OPERATOR_WORKSPACE, '..', '..', 'README.md') },
  })
  assert.equal(escaped.info.code, 'operator-workspace-only')
  const missingPath = guard({ agent: { id: 'session-operator-guard' }, name: 'read', arguments: {} })
  assert.equal(missingPath.info.code, 'operator-workspace-only')
  assert.equal(guard({ agent: { id: 'some-other-session' }, name: 'pwsh', arguments: {} }), undefined)
})

test('operator guard resolves links before allowing a file inside the workspace', async () => {
  const parent = mkdtempSync(path.join(tmpdir(), 'dafeiyu-guard-'))
  const root = path.join(parent, 'workspace')
  const outside = path.join(parent, 'outside')
  mkdirSync(root)
  mkdirSync(outside)
  writeFileSync(path.join(root, 'inside.txt'), 'ok')
  writeFileSync(path.join(outside, 'secret.txt'), 'not for the operator')
  symlinkSync(outside, path.join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
  try {
    let guard
    const { routes } = harness({
      tools: { guard(fn) { guard = fn; return () => {} } },
      sessionController: {
        async create() { return { sessionId: 'session-operator-link' } },
        async prompt() { return { accepted: true } },
        async wait() {
          return {
            reason: 'idle',
            state: { cursor: 1, active: true, running: false, queue: [], pendingInput: [] },
            output: {
              truncated: false,
              records: [{
                type: 'event',
                event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '只读完成。' }] } } },
              }],
            },
          }
        },
      },
      workspaceController: {
        async initializeDefault() { return { workspace: { workspaceId: 'workspace-operator-link', path: root } } },
      },
    })
    const result = fakeResponse()
    await routes.get(OPERATOR_ROUTE).handler(
      fakeRequest('POST', { text: '读一下工作区' }, 'a'.repeat(32)),
      result,
    )
    assert.equal(result.status, 200)
    const read = (filePath) => guard({
      agent: { id: 'session-operator-link' },
      name: 'read',
      arguments: { file_path: filePath },
    })
    assert.equal(read(path.join(root, 'inside.txt')), undefined)
    assert.equal(read(path.join(root, 'escape', 'secret.txt')).info.code, 'operator-workspace-only')
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})

test('operator workspaceWrite opt-in allows only in-workspace edit/write without escalation', async () => {
  const parent = mkdtempSync(path.join(tmpdir(), 'dafeiyu-write-'))
  const root = path.join(parent, 'workspace')
  mkdirSync(root)
  writeFileSync(path.join(root, 'existing.txt'), 'before')
  try {
    let guard
    let created = 0
    let settled = false
    const prompts = []
    const { routes } = harness({
      tools: { guard(fn) { guard = fn; return () => {} } },
      sessionController: {
        async create() {
          created += 1
          return { sessionId: `session-operator-write-${created}` }
        },
        async prompt(request) {
          prompts.push(request.content[0].text)
          return { accepted: true }
        },
        async wait() {
          return {
            reason: settled ? 'idle' : 'timeout',
            state: { cursor: 1, active: true, running: false, queue: [], pendingInput: [] },
            output: {
              truncated: false,
              records: [{
                type: 'event',
                event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '改好了。' }] } } },
              }],
            },
          }
        },
      },
      workspaceController: {
        async initializeDefault() { return { workspace: { workspaceId: 'workspace-operator-write', path: root } } },
      },
    })
    const readOnly = fakeResponse()
    await routes.get(OPERATOR_ROUTE).handler(
      fakeRequest('POST', { text: '改一下文件' }, 'a'.repeat(32)),
      readOnly,
    )
    assert.equal(readOnly.status, 200)
    assert.doesNotMatch(prompts[0], /明确允许你修改默认工作区内/)
    assert.equal(guard({
      agent: { id: 'session-operator-write-1' },
      name: 'write',
      arguments: { file_path: path.join(root, 'new.txt'), content: 'new' },
    }).info.code, 'operator-read-only-tool')

    const writable = fakeResponse()
    await routes.get(OPERATOR_ROUTE).handler(
      fakeRequest('POST', { text: '改一下文件', workspaceWrite: true }, 'a'.repeat(32)),
      writable,
    )
    assert.equal(writable.status, 200)
    assert.equal(writable.json().status, 'waiting')
    assert.match(prompts[1], /明确允许你修改默认工作区内/)
    const id = 'session-operator-write-2'
    assert.equal(guard({
      agent: { id },
      name: 'write',
      arguments: { file_path: path.join(root, 'new.txt'), content: 'new' },
    }), undefined)
    assert.equal(guard({
      agent: { id },
      name: 'edit',
      arguments: { file_path: path.join(root, 'existing.txt'), old_string: 'before', new_string: 'after' },
    }), undefined)
    const outside = guard({
      agent: { id },
      name: 'write',
      arguments: { file_path: path.join(parent, 'outside.txt'), content: 'no' },
    })
    assert.equal(outside.info.code, 'operator-workspace-only')
    const escalation = guard({
      agent: { id },
      name: 'write',
      arguments: {
        file_path: path.join(root, 'new.txt'),
        content: 'no',
        sandbox_permissions: 'danger-full-access',
      },
    })
    assert.equal(escalation.info.code, 'operator-escalation-denied')
    assert.equal(guard({ agent: { id }, name: 'apply_patch', arguments: {} }).info.code, 'operator-workspace-edit-tools')

    settled = true
    const finished = fakeResponse()
    await routes.get(OPERATOR_WAIT_ROUTE).handler(
      fakeRequest('POST', { sessionId: id }, 'a'.repeat(32)),
      finished,
    )
    assert.equal(finished.status, 200)
    assert.equal(finished.json().status, 'replied')
    assert.equal(guard({
      agent: { id },
      name: 'write',
      arguments: { file_path: path.join(root, 'new.txt'), content: 'new' },
    }).info.code, 'operator-read-only-tool')
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})

test('operator cancel failure still revokes the one-task write grant', async () => {
  let guard
  const { routes } = harness({
    tools: { guard(fn) { guard = fn; return () => {} } },
    sessionController: {
      async create() { return { sessionId: 'session-operator-cancel-fail' } },
      async prompt() { return { accepted: true } },
      async wait() {
        return { reason: 'timeout', state: {}, output: { truncated: false, records: [] } }
      },
      async cancel() { throw new Error('cancel failed') },
    },
    workspaceController: {
      async initializeDefault() { return { workspace: { workspaceId: 'workspace-operator-cancel-fail', path: OPERATOR_WORKSPACE } } },
    },
  })
  const started = fakeResponse()
  await routes.get(OPERATOR_ROUTE).handler(
    fakeRequest('POST', { text: '改一下文件', workspaceWrite: true }, 'a'.repeat(32)),
    started,
  )
  assert.equal(started.status, 200)
  assert.equal(started.json().status, 'waiting')
  const writeCall = () => guard({
    agent: { id: 'session-operator-cancel-fail' },
    name: 'write',
    arguments: { file_path: path.join(OPERATOR_WORKSPACE, 'new.txt'), content: 'new' },
  })
  assert.equal(writeCall(), undefined)

  const failed = fakeResponse()
  await routes.get(OPERATOR_CANCEL_ROUTE).handler(
    fakeRequest('POST', { sessionId: 'session-operator-cancel-fail' }, 'a'.repeat(32)),
    failed,
  )
  assert.equal(failed.status, 502)
  assert.match(failed.json().error, /cancel failed/)
  assert.equal(writeCall().info.code, 'operator-read-only-tool')
})

test('operator refuses missing token, bad input, and a Host without a session controller', async () => {
  let touched = 0
  const controller = {
    async create() { touched += 1; return { sessionId: 'session-test' } },
  }
  const { routes } = harness({ sessionController: controller })
  const route = routes.get(OPERATOR_ROUTE)
  const wrong = fakeResponse()
  await route.handler(fakeRequest('POST', { text: '你好' }, 'wrong-token'), wrong)
  assert.equal(wrong.status, 401)
  const get = fakeResponse()
  await route.handler(fakeRequest('GET', undefined, 'a'.repeat(32)), get)
  assert.equal(get.status, 405)
  const empty = fakeResponse()
  await route.handler(fakeRequest('POST', { text: '  ' }, 'a'.repeat(32)), empty)
  assert.equal(empty.status, 400)
  assert.equal(touched, 0)
  const missing = harness()
  const noController = fakeResponse()
  await missing.routes.get(OPERATOR_ROUTE).handler(
    fakeRequest('POST', { text: '你好' }, 'a'.repeat(32)),
    noController,
  )
  assert.equal(noController.status, 503)
  assert.equal(noController.json().code, 'operator-unavailable')
  const noWorkspace = fakeResponse()
  await harness({ sessionController: controller }).routes.get(OPERATOR_ROUTE).handler(
    fakeRequest('POST', { text: '你好' }, 'a'.repeat(32)),
    noWorkspace,
  )
  assert.equal(noWorkspace.status, 503)
  assert.equal(noWorkspace.json().code, 'operator-workspace-unavailable')
  assert.equal(touched, 0)
})
