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
const { classifySendKey, consumeProgress, inputEligibility, snapshotIsCurrent, stagesFor } = client.__test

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

test('eligibility only admits a plain, unclaimed, non-empty prompt without structured chips', () => {
  assert.equal(inputEligibility(eligibleInput), '')
  assert.match(inputEligibility(null), /尚未就绪/)
  assert.match(inputEligibility({ ...eligibleInput, phase: 'sending' }), /处理其他操作/)
  assert.match(inputEligibility({ ...eligibleInput, claim: { name: 'x' } }), /处理其他操作/)
  assert.match(inputEligibility({ ...eligibleInput, draft: '   \n' }), /先写好/)
  assert.match(inputEligibility({ ...eligibleInput, draft: '  /compact' }), /slash/)
  assert.match(inputEligibility({ ...eligibleInput, attachmentIds: ['a'] }), /附件/)
  assert.match(inputEligibility({ ...eligibleInput, occurrences: [{ id: 'x' }] }), /引用/)
})

test('a snapshot is current only for the same session, revision, draft, and eligible input', () => {
  const entry = { sessionId: 'session-a', originalDraft: eligibleInput.draft, originalDraftRev: 4 }
  assert.equal(snapshotIsCurrent(entry, eligibleInput, 'session-a'), true)
  assert.equal(snapshotIsCurrent(entry, { ...eligibleInput, draft: '新的草稿' }, 'session-a'), false)
  assert.equal(snapshotIsCurrent(entry, { ...eligibleInput, draftRev: 5 }, 'session-a'), false)
  assert.equal(snapshotIsCurrent(entry, eligibleInput, 'session-b'), false)
  assert.equal(snapshotIsCurrent(entry, { ...eligibleInput, phase: 'plain', claim: { name: 'x' } }, 'session-a'), false)
  assert.equal(snapshotIsCurrent(entry, { ...eligibleInput, phase: 'sending' }, 'session-a'), false)
  assert.equal(snapshotIsCurrent(entry, { ...eligibleInput, attachmentIds: ['file-a'] }, 'session-a'), false)
  assert.equal(snapshotIsCurrent(entry, { ...eligibleInput, occurrences: [{ id: 'note-a' }] }, 'session-a'), false)
  assert.equal(snapshotIsCurrent(null, eligibleInput, 'session-a'), false)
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
