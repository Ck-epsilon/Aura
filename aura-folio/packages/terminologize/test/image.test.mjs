import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'

import { apply } from '../index.js'

async function runPipeline(body, options = {}) {
  const calls = []
  const admitted = []
  const handlers = new Map()
  let modelInfoRequest
  const modelInfo = options.modelInfo ?? {
    provider: 'test-provider',
    id: 'test-model',
    name: '测试视觉模型',
    inputModalities: ['text', 'image'],
  }
  const ctx = {
    effect(callback) {
      callback()
    },
    webServer: {
      register(route) {
        handlers.set(route.path, route.handler)
        return () => {}
      },
    },
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'test-provider', model: 'test-model', reasoningEffort: 'high' }),
    },
    attachments: {
      async admitPromptContent(images) {
        admitted.push(images)
        if (options.admitError) throw options.admitError
        return images.map((part, index) => ({
          type: 'image',
          attachment: {
            attachmentId: `sha256:image-${index}`,
            mediaType: part.mediaType,
            bytes: Buffer.byteLength(part.data, 'base64'),
            width: 1,
            height: 1,
            ...(part.name ? { name: part.name } : {}),
          },
        }))
      },
    },
    llm: {
      async resolveModelInfo(provider, model) {
        modelInfoRequest = { provider, model }
        if (options.resolveError) throw options.resolveError
        return modelInfo
      },
      async *stream(request) {
        calls.push(request)
        if (options.finishFailure) {
          yield { type: 'finish', reason: { kind: 'error', failure: options.finishFailure } }
          return
        }
        const stage = request.system.includes('第一阶段 reframe') ? 'reframe' : 'sharpen'
        const markerName = stage === 'reframe' ? 'REFRAME' : 'SHARPEN'
        const marker = new RegExp(`<<<AURAF_TERMINOLOGIZE_[0-9a-f]+_${markerName}_(OPEN|CLOSE)>>>`, 'g')
        const [open, close] = request.system.match(marker)
        const text = `${open}\n${stage === 'reframe' ? '中间稿' : '最终稿'}\n${close}`
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }

  apply(ctx)
  const handler = handlers.get('/auraf-terminologize')
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const { port } = server.address()
    const response = await fetch(`http://127.0.0.1:${port}/auraf-terminologize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const raw = await response.text()
    const parsed = raw.trim().split('\n').map((line) => JSON.parse(line))
    return {
      status: response.status,
      contentType: response.headers.get('content-type'),
      events: parsed,
      calls,
      admitted,
      modelInfoRequest,
    }
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

const png = { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=', name: '界面.png' }
const webp = { type: 'image', mediaType: 'image/webp', data: 'UklGRg==' }

test('images are admitted once and passed to both stages while the returned final text stays unchanged', async () => {
  const result = await runPipeline({ text: '请按截图调整布局，保留现有文案。', images: [png, webp] })
  assert.equal(result.status, 200)
  assert.match(result.contentType, /^application\/x-ndjson/)
  assert.deepEqual(result.events, [
    { type: 'phase', phase: 'reframe' },
    { type: 'phase', phase: 'sharpen' },
    { type: 'result', text: '最终稿' },
  ])
  assert.deepEqual(result.modelInfoRequest, { provider: 'test-provider', model: 'test-model' })
  assert.equal(result.admitted.length, 1)
  assert.deepEqual(result.admitted[0], [png, webp])
  assert.equal(result.calls.length, 2)
  for (const request of result.calls) {
    assert.equal(request.reasoningEffort, 'high')
    assert.equal(request.messages[0].content.length, 3)
    assert.deepEqual(request.messages[0].content[0], {
      type: 'image',
      attachment: {
        attachmentId: 'sha256:image-0',
        mediaType: 'image/png',
        bytes: Buffer.byteLength(png.data, 'base64'),
        width: 1,
        height: 1,
        name: '界面.png',
      },
    })
    assert.deepEqual(request.messages[0].content[1], {
      type: 'image',
      attachment: {
        attachmentId: 'sha256:image-1',
        mediaType: 'image/webp',
        bytes: Buffer.byteLength(webp.data, 'base64'),
        width: 1,
        height: 1,
      },
    })
    assert.equal(request.messages[0].content[2].type, 'text')
  }
})

test('a text-only request does not resolve model capabilities or touch image admission', async () => {
  const result = await runPipeline({ text: '只改文字。' })
  assert.equal(result.status, 200)
  assert.equal(result.modelInfoRequest, undefined)
  assert.equal(result.admitted.length, 0)
  assert.equal(result.calls[0].messages[0].content.length, 1)
  assert.equal(result.calls[0].messages[0].content[0].type, 'text')
})

test('an explicitly text-only default model rejects images before admitting or calling the model', async () => {
  const result = await runPipeline(
    { text: '请解释这张图。', images: [png] },
    {
      modelInfo: {
        provider: 'test-provider',
        id: 'test-model',
        name: '文本模型',
        inputModalities: ['text'],
      },
    },
  )
  assert.equal(result.status, 200)
  assert.deepEqual(result.events.map((event) => event.type), ['error'])
  assert.match(result.events[0].message, /当前术语化模型“文本模型”未声明支持图片输入/)
  assert.match(result.events[0].message, /移除图片后重试/)
  assert.match(result.events[0].message, /原生发送/)
  assert.equal(result.admitted.length, 0)
  assert.equal(result.calls.length, 0)
})

test('an unknown modality is passed through instead of being treated as known text-only', async () => {
  const result = await runPipeline(
    { text: '请解释这张图。', images: [png] },
    { modelInfo: { provider: 'test-provider', id: 'test-model', name: '未声明模态的模型' } },
  )
  assert.equal(result.status, 200)
  assert.equal(result.events.at(-1).type, 'result')
  assert.equal(result.admitted.length, 1)
  assert.equal(result.calls.length, 2)
})

test('attachment admission failures become a user-facing error without a model call', async () => {
  const error = Object.assign(new Error('Image exceeds the configured byte limit.'), { code: 'IMAGE_TOO_LARGE' })
  const result = await runPipeline({ text: '请解释这张图。', images: [png] }, { admitError: error })
  assert.equal(result.status, 200)
  assert.equal(result.events.length, 1)
  assert.equal(result.events[0].type, 'error')
  assert.match(result.events[0].message, /图片未能用于术语化：单张图片超过当前环境上限/)
  assert.match(result.events[0].message, /原稿和图片均未改动/)
  assert.match(result.events[0].message, /原生发送/)
  assert.equal(result.calls.length, 0)
})

test('image budget and provider image rejections become actionable errors', async () => {
  const budget = await runPipeline(
    { text: '请分析这张图。', images: [png] },
    { finishFailure: { code: 'IMAGE_OFFLOAD_REQUIRED', message: 'too many images' } },
  )
  assert.deepEqual(budget.events.map((event) => event.type), ['phase', 'error'])
  assert.match(budget.events.at(-1).message, /单次请求图片预算/)
  assert.match(budget.events.at(-1).message, /不会自动丢弃当前草稿图片/)

  const rejected = await runPipeline(
    { text: '请分析这张图。', images: [png] },
    { finishFailure: { code: 'UNSUPPORTED_CONTENT', message: 'pi-ai model does not support image input' } },
  )
  assert.deepEqual(rejected.events.map((event) => event.type), ['phase', 'error'])
  assert.match(rejected.events.at(-1).message, /没有接受当前草稿的图片输入/)
  assert.match(rejected.events.at(-1).message, /直接使用原生发送/)

  const providerDetail = await runPipeline(
    { text: '请分析这张图。', images: [png] },
    { finishFailure: { code: 'HTTP_400', message: 'provider rejected image payload' } },
  )
  assert.match(providerDetail.events.at(-1).message, /没有接受当前草稿的图片输入/)
})

test('unsupported image formats and oversized text are rejected before a model call', async () => {
  const invalid = await runPipeline({
    text: '请解释这张图。',
    images: [{ type: 'image', mediaType: 'image/svg+xml', data: 'PHN2Zz4=' }],
  })
  assert.equal(invalid.status, 400)
  assert.match(invalid.contentType, /^application\/json/)
  assert.match(invalid.events[0].error, /格式不受支持/)
  assert.equal(invalid.calls.length, 0)

  const longText = await runPipeline({ text: 'a'.repeat(1024 * 1024 + 1) })
  assert.equal(longText.status, 413)
  assert.match(longText.events[0].error, /草稿过长/)
  assert.equal(longText.calls.length, 0)
})
