import assert from 'node:assert/strict'
import { test } from 'node:test'

let definition
const previousWindow = globalThis.window
globalThis.window = {
  __ModuleLoader__: {
    load(value) {
      definition = value
    },
  },
}
await import('../client.js')
if (previousWindow === undefined) delete globalThis.window
else globalThis.window = previousWindow

const client = definition.factory(() => ({}))
const {
  classifySendKey,
  consumeProgress,
  findModelOption,
  historySummary,
  imageUploadIssue,
  inputEligibility,
  modelKeyFor,
  modelLabel,
  parseModelKey,
  reasoningEffortsFor,
  requestTerminologize,
  requestTermSettings,
  saveTermSettings,
  serializeImages,
  snapshotIsCurrent,
  stagesFor,
} = client.__test

function streamResponse(chunks, init = { status: 200 }) {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)
      }
      controller.close()
    },
  }), init)
}

function eventResponse(events, options = {}) {
  const lines = events.map((event) => typeof event === 'string' ? event : JSON.stringify(event))
  return streamResponse(options.chunks || [lines.join('\n')], { status: options.status ?? 200 })
}

const eligibleInput = {
  phase: 'plain',
  draft: '请把这篇说明写得更清楚。',
  draftRev: 4,
  attachmentIds: [],
  occurrences: [],
}

test('eligibility admits a plain prompt with optional draft images, but rejects unsupported attachments and chips', () => {
  assert.equal(inputEligibility(eligibleInput), '')
  assert.equal(inputEligibility({ ...eligibleInput, attachmentIds: ['image-a'] }, [{ kind: 'image' }]), '')
  assert.match(inputEligibility(null), /尚未就绪/)
  assert.match(inputEligibility({ ...eligibleInput, phase: 'sending' }), /处理其他操作/)
  assert.match(inputEligibility({ ...eligibleInput, claim: { name: 'x' } }), /处理其他操作/)
  assert.match(inputEligibility({ ...eligibleInput, draft: '   \n' }), /先写好/)
  assert.match(inputEligibility({ ...eligibleInput, draft: '   \n', attachmentIds: ['image-a'] }, [{ kind: 'image' }]), /带图片时仍需先写好/)
  assert.match(inputEligibility({ ...eligibleInput, draft: '  /compact' }), /slash/)
  assert.match(inputEligibility({ ...eligibleInput, attachmentIds: ['a'] }), /附件尚未就绪/)
  assert.match(inputEligibility({ ...eligibleInput, attachmentIds: ['file-a'] }, [{ kind: 'file' }]), /只支持图片附件/)
  assert.match(inputEligibility({ ...eligibleInput, occurrences: [{ id: 'x' }] }), /引用/)
})

test('a snapshot is current only for the same session, revision, draft, attachments, and eligible input', () => {
  const entry = {
    sessionId: 'session-a',
    originalDraft: eligibleInput.draft,
    originalDraftRev: 4,
    originalAttachmentIds: [],
  }
  assert.equal(snapshotIsCurrent(entry, eligibleInput, 'session-a'), true)
  assert.equal(snapshotIsCurrent(entry, { ...eligibleInput, draft: '新的草稿' }, 'session-a'), false)
  assert.equal(snapshotIsCurrent(entry, { ...eligibleInput, draftRev: 5 }, 'session-a'), false)
  assert.equal(snapshotIsCurrent(entry, eligibleInput, 'session-b'), false)
  assert.equal(snapshotIsCurrent(entry, { ...eligibleInput, phase: 'plain', claim: { name: 'x' } }, 'session-a'), false)
  assert.equal(snapshotIsCurrent(entry, { ...eligibleInput, phase: 'sending' }, 'session-a'), false)
  assert.equal(snapshotIsCurrent(entry, { ...eligibleInput, attachmentIds: ['file-a'] }, 'session-a'), false)
  assert.equal(snapshotIsCurrent(entry, { ...eligibleInput, occurrences: [{ id: 'note-a' }] }, 'session-a'), false)
  assert.equal(snapshotIsCurrent(null, eligibleInput, 'session-a'), false)

  const withImage = { ...eligibleInput, attachmentIds: ['image-a'] }
  const imageEntry = { ...entry, originalAttachmentIds: ['image-a'] }
  assert.equal(snapshotIsCurrent(imageEntry, withImage, 'session-a', [{ kind: 'image' }]), true)
  assert.equal(snapshotIsCurrent(entry, withImage, 'session-a', [{ kind: 'image' }]), false)
  assert.equal(
    snapshotIsCurrent(imageEntry, { ...withImage, attachmentIds: ['image-b'] }, 'session-a', [{ kind: 'image' }]),
    false,
  )
  assert.equal(snapshotIsCurrent(imageEntry, { ...withImage, attachmentIds: [] }, 'session-a'), false)
  assert.equal(snapshotIsCurrent(imageEntry, withImage, 'session-a', [{ kind: 'file' }]), false)
})

test('the two stages show waiting, running, done, and failed without inventing an intermediate draft', () => {
  assert.deepEqual(stagesFor('working', 'reframe').map((stage) => stage.name), ['补全需求', '细化任务'])
  assert.deepEqual(stagesFor('working', 'reframe').map(({ id, state }) => ({ id, state })), [
    { id: 'reframe', state: 'active' },
    { id: 'sharpen', state: 'pending' },
  ])
  assert.deepEqual(stagesFor('working', 'sharpen').map(({ id, state }) => ({ id, state })), [
    { id: 'reframe', state: 'done' },
    { id: 'sharpen', state: 'active' },
  ])
  assert.deepEqual(stagesFor('done', 'sharpen').map((state) => state.state), ['done', 'done'])
  assert.deepEqual(stagesFor('error', 'reframe').map((state) => state.state), ['error', 'pending'])
  assert.deepEqual(stagesFor('error', 'sharpen').map((state) => state.state), ['done', 'error'])
})

test('send keys accept Enter and Ctrl/Meta+Enter but never Shift+Enter, AltGraph, or an IME composition', () => {
  const key = (extra = {}) => ({
    key: 'Enter',
    code: 'Enter',
    altKey: false,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    keyCode: 13,
    ...extra,
  })
  assert.equal(classifySendKey(key()), true)
  assert.equal(classifySendKey(key({ ctrlKey: true })), true)
  assert.equal(classifySendKey(key({ metaKey: true })), true)
  assert.equal(classifySendKey(key({ shiftKey: true })), false)
  assert.equal(classifySendKey(key({ altKey: true })), false)
  assert.equal(classifySendKey(key({ ctrlKey: true, metaKey: true })), false)
  assert.equal(classifySendKey(key({ isComposing: true })), false)
  assert.equal(classifySendKey(key({ keyCode: 229 })), false)
  assert.equal(classifySendKey(key({ nativeEvent: { isComposing: true } })), false)
  assert.equal(classifySendKey(key({ getModifierState: (name) => name === 'AltGraph' })), false)
  assert.equal(classifySendKey(key({ key: 'a', code: 'KeyA' })), false)
})

test('NDJSON progress is decoded across arbitrary chunk boundaries and reports each phase', async () => {
  const raw = [
    JSON.stringify({ type: 'phase', phase: 'reframe' }),
    JSON.stringify({ type: 'phase', phase: 'sharpen' }),
    JSON.stringify({ type: 'result', text: '最终稿，保留排版。\n第二行' }),
  ].join('\n')
  const bytes = new TextEncoder().encode(raw)
  const firstChineseByte = Buffer.byteLength(raw.slice(0, raw.indexOf('最终稿')), 'utf8')
  const cut = firstChineseByte + 1
  const chunks = [bytes.slice(0, 1), bytes.slice(1, cut), bytes.slice(cut, cut + 1), bytes.slice(cut + 1)]
  const phases = []
  const result = await consumeProgress(streamResponse(chunks), (phase) => phases.push(phase))
  assert.equal(result, '最终稿，保留排版。\n第二行')
  assert.deepEqual(phases, ['reframe', 'sharpen'])
})

test('NDJSON accepts a final line without a newline and ignores blank separator lines', async () => {
  const result = await consumeProgress(eventResponse([
    JSON.stringify({ type: 'phase', phase: 'reframe' }),
    '',
    JSON.stringify({ type: 'result', text: '最终稿' }),
  ]))
  assert.equal(result, '最终稿')
})

test('NDJSON keeps server error messages and rejects half-open streams with no result', async () => {
  await assert.rejects(
    consumeProgress(eventResponse([{ type: 'phase', phase: 'reframe' }, { type: 'error', message: '模型拒绝了这次请求' }])),
    /模型拒绝了这次请求/,
  )
  await assert.rejects(
    consumeProgress(eventResponse([{ type: 'phase', phase: 'reframe' }])),
    /没有返回最终稿/,
  )
  await assert.rejects(
    consumeProgress(eventResponse([{ type: 'error' }])),
    /术语化失败/,
  )
})

test('NDJSON rejects malformed lines, empty results, and non-2xx responses without losing the reason', async () => {
  await assert.rejects(consumeProgress(eventResponse(['{not json'])), /无法解析/)
  await assert.rejects(
    consumeProgress(eventResponse([{ type: 'result', text: '  \n' }])),
    /没有返回最终稿/,
  )
  await assert.rejects(consumeProgress(new Response(null, { status: 200 })), /没有返回内容/)
  await assert.rejects(
    consumeProgress(eventResponse([{ error: '请求过大' }], { status: 413 })),
    /请求过大/,
  )
  await assert.rejects(consumeProgress(new Response('网关失败', { status: 502 })), /本地服务返回 502/)
})

test('draft images are serialized without releasing them and mismatched results fail clearly', async () => {
  const requested = []
  const image = { type: 'image', mediaType: 'image/png', data: 'AA==', name: '界面.png' }
  const images = await serializeImages(async (ids) => {
    requested.push([...ids])
    return { attachments: [image] }
  }, ['image-a'])
  assert.deepEqual(requested, [['image-a']])
  assert.deepEqual(images, [image])
  await assert.rejects(serializeImages(undefined, ['image-a']), /无法读取当前图片附件/)
  await assert.rejects(serializeImages(async () => ({ attachments: [] }), ['image-a']), /图片附件未能完整读取/)
  await assert.rejects(
    serializeImages(async () => ({ attachments: [{ type: 'file', receiptId: 'x' }] }), ['image-a']),
    /图片附件未能完整读取/,
  )
})

test('the request body includes images when present and keeps text-only requests unchanged', async () => {
  const bodies = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body))
    return eventResponse([{ type: 'result', text: '最终稿' }])
  }
  try {
    const image = { type: 'image', mediaType: 'image/png', data: 'AA==', name: '界面.png' }
    assert.equal(
      await requestTerminologize('请参考图片。', [image], new AbortController().signal, undefined, 'session-a'),
      '最终稿',
    )
    assert.deepEqual(bodies[0], { text: '请参考图片。', sessionId: 'session-a', images: [image] })
    assert.equal(await requestTerminologize('纯文字。', [], new AbortController().signal), '最终稿')
    assert.deepEqual(bodies[1], { text: '纯文字。' })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('progress context events carry selected history counts and format the dialog summary', async () => {
  const contexts = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => eventResponse([
    {
      type: 'context',
      history: {
        messages: 5,
        images: 1,
        recentTurns: 2,
        relevantTurns: 1,
        summary: 1,
        omittedImages: 2,
        imageOmission: 'provider',
      },
    },
    { type: 'phase', phase: 'reframe' },
    { type: 'phase', phase: 'sharpen' },
    { type: 'result', text: '最终稿' },
  ])
  try {
    const finalText = await requestTerminologize(
      '请补充缩写。',
      [],
      new AbortController().signal,
      undefined,
      'session-a',
      (history) => contexts.push(history),
    )
    assert.equal(finalText, '最终稿')
    assert.deepEqual(contexts, [{
      messages: 5,
      images: 1,
      recentTurns: 2,
      relevantTurns: 1,
      summary: 1,
      omittedImages: 2,
      imageOmission: 'provider',
    }])
    assert.equal(
      historySummary({
        messages: 5,
        images: 1,
        recentTurns: 2,
        relevantTurns: 1,
        summary: 1,
        omittedImages: 2,
        imageOmission: 'provider',
      }),
      '本次会参考当前会话中 5 条历史消息（含最近 2 轮与 1 轮相关旧消息，含 1 张历史图片），以及较早会话的自动压缩摘要。另有 2 张历史图片未附带（当前模型或提供方的图片限制）。',
    )
    assert.equal(
      historySummary({ messages: 2, images: 0, recentTurns: 1, relevantTurns: 0, summary: 0, omittedImages: 1, imageOmission: 'model' }),
      '本次会参考当前会话中 2 条历史消息（含最近 1 轮）。另有 1 张历史图片未附带（当前术语化模型不支持或未确认支持图片）。',
    )
    assert.equal(
      historySummary({ messages: 0, images: 0, recentTurns: 0, relevantTurns: 0, summary: 1, omittedImages: 0 }),
      '本次会参考当前会话中较早会话的自动压缩摘要。',
    )
    assert.equal(historySummary({ messages: 4, images: 1 }), '本次会参考当前会话中 4 条相关历史消息（含 1 张历史图片）。')
    assert.equal(historySummary({ messages: 2, images: 0 }), '本次会参考当前会话中 2 条相关历史消息。')
    assert.equal(historySummary(null), '')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('sending waits for every tracked image upload to become ready', () => {
  const input = { ...eligibleInput, attachmentIds: ['image-a'] }
  const attachments = [{ id: 'image-a', kind: 'image' }]
  assert.equal(imageUploadIssue(input, attachments, {}), '')
  assert.equal(imageUploadIssue(input, attachments, { 'image-a': { status: 'ready' } }), '')
  assert.match(
    imageUploadIssue(input, attachments, { 'image-a': { status: 'uploading' } }),
    /仍在上传.*完成后才能发送/,
  )
  assert.match(
    imageUploadIssue(input, attachments, { 'image-a': { status: 'error' } }),
    /上传失败.*移除并重新添加图片/,
  )
  assert.match(
    imageUploadIssue(input, attachments, { 'image-a': { status: 'error', reason: 'IMAGE_TOO_LARGE' } }),
    /上传失败/,
  )
  assert.equal(imageUploadIssue({ ...eligibleInput, attachmentIds: [] }, [], { 'image-a': { status: 'uploading' } }), '')
})

test('model option keys round-trip and model metadata resolves labels and reasoning levels', () => {
  const route = { provider: 'provider/a', model: 'model"b' }
  const key = modelKeyFor(route)
  assert.deepEqual(parseModelKey(key), route)
  assert.equal(parseModelKey('not-json'), null)
  assert.equal(parseModelKey(''), null)
  const groups = [{
    id: 'provider/a',
    name: 'Provider A',
    models: [{
      id: 'model"b',
      name: 'Model B',
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'max', name: 'Max' }] },
    }],
  }]
  assert.equal(findModelOption(groups, route)?.model.name, 'Model B')
  assert.equal(modelLabel(route, groups), 'Model B · Provider A')
  assert.equal(modelLabel({ provider: 'gone', model: 'missing' }, groups), 'missing · gone')
  assert.deepEqual(reasoningEffortsFor(groups, route).map((item) => item.id), ['low', 'max'])
  assert.deepEqual(reasoningEffortsFor(groups, null), [])
})

test('settings requests keep the GET and POST wire contracts', async () => {
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null })
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    assert.deepEqual(await requestTermSettings(), { ok: true })
    assert.deepEqual(await saveTermSettings({
      model: { provider: 'deepseek-account', model: 'deepseek-flash' },
      reasoningEffort: 'max',
    }), { ok: true })
    assert.equal(calls[0].url, '/auraf-terminologize/settings')
    assert.equal(calls[0].method, 'GET')
    assert.equal(calls[0].body, null)
    assert.equal(calls[1].method, 'POST')
    assert.deepEqual(calls[1].body, {
      model: { provider: 'deepseek-account', model: 'deepseek-flash' },
      reasoningEffort: 'max',
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

function createHookRuntime() {
  let states = []
  let refs = []
  let effects = []
  let stateIndex = 0
  let refIndex = 0
  let effectIndex = 0
  let queuedEffects = []
  let active = null
  let tree = null

  function render() {
    stateIndex = 0
    refIndex = 0
    effectIndex = 0
    queuedEffects = []
    tree = active()
    const toRun = queuedEffects
    queuedEffects = []
    for (const effect of toRun) {
      const cleanup = effect.fn()
      effects[effect.index] = {
        deps: effect.deps,
        cleanup: typeof cleanup === 'function' ? cleanup : undefined,
      }
    }
    return tree
  }

  return {
    React: {
      createElement(type, props, ...children) {
        return { type, props: props || {}, children: children.flat(Infinity) }
      },
      useState(initial) {
        const index = stateIndex++
        if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
        const setState = (value) => {
          const next = typeof value === 'function' ? value(states[index]) : value
          if (Object.is(next, states[index])) return
          states[index] = next
          render()
        }
        return [states[index], setState]
      },
      useRef(initial) {
        const index = refIndex++
        if (!(index in refs)) refs[index] = { current: initial }
        return refs[index]
      },
      useEffect(fn, deps) {
        const index = effectIndex++
        const previous = effects[index]
        const changed = !previous
          || deps === undefined
          || previous.deps === undefined
          || previous.deps.length !== deps.length
          || deps.some((dep, position) => !Object.is(dep, previous.deps[position]))
        if (changed) queuedEffects.push({ index, fn, deps })
      },
    },
    mount(component) {
      active = component
      return render()
    },
    latest() {
      return tree
    },
  }
}

function treeText(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(treeText).join('')
  if (typeof node === 'object') return (node.children ?? []).map(treeText).join('')
  return ''
}

test('settings page shows provider and model directory failures returned by the Host', async () => {
  const originalFetch = globalThis.fetch
  const hooks = createHookRuntime()
  const tested = definition.factory((name) => {
    if (name === 'react') return hooks.React
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return { Button: 'button' }
    return {}
  })
  const failures = [
    { provider: 'broken-provider', message: '目录不可用' },
    { provider: 'provider-a', model: 'model-b', message: '模型信息无效' },
    { provider: 'provider-a', model: 'model-c', message: '超时' },
    { provider: 'provider-a', model: 'model-d', message: '失败4' },
    { provider: 'provider-a', model: 'model-e', message: '失败5' },
    { provider: 'provider-a', model: 'model-f', message: '失败6' },
  ]
  globalThis.fetch = async (url) => {
    assert.equal(url, '/auraf-terminologize/settings')
    return new Response(JSON.stringify({
      saved: { model: null, reasoningEffort: null },
      configError: null,
      default: { provider: 'provider-a', model: 'model-a', reasoningEffort: 'high' },
      effective: { provider: 'provider-a', model: 'model-a', reasoningEffort: 'high' },
      writable: true,
      groups: [{ id: 'provider-a', name: 'Provider A', models: [{ id: 'model-a', name: 'Model A' }] }],
      failures,
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    hooks.mount(tested.__test.TerminologizeSettingsPage)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const text = treeText(hooks.latest())
    assert.match(text, /部分提供方或模型的目录读取失败，下拉列表可能不完整/)
    assert.match(text, /broken-provider：目录不可用/)
    assert.match(text, /provider-a \/ model-b：模型信息无效/)
    assert.match(text, /另有 1 项未显示/)
    assert.doesNotMatch(text, /失败6/)
    assert.match(text, /当前生效：Model A · Provider A · 推理强度 high/)
  } finally {
    globalThis.fetch = originalFetch
  }
})
