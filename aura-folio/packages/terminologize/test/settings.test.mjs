import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'

import { apply } from '../index.js'

const defaultSelection = {
  provider: 'default-provider',
  model: 'base',
  reasoningEffort: 'high',
}

function modelInfo(provider, model) {
  const known = {
    'default-provider/base': {
      name: 'Base Model',
      inputModalities: ['text'],
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
    },
    'vision-provider/flash': {
      name: 'DeepSeek-V4.1-Flash',
      inputModalities: ['text', 'image'],
      reasoning: {
        efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }],
        defaultEffort: 'high',
      },
    },
    'vision-provider/other': {
      name: 'Other Vision Model',
      inputModalities: ['text', 'image'],
      reasoning: { efforts: [{ id: 'high', name: 'High' }] },
    },
  }
  const found = known[`${provider}/${model}`]
  if (!found) throw new Error(`unknown model ${provider}/${model}`)
  return { provider, id: model, ...found }
}

async function createApp(config, options = {}) {
  const handlers = new Map()
  const streamCalls = []
  const editorCalls = []
  const state = { config: structuredClone(config ?? {}) }
  const editor = {
    async edit(_entry, change) {
      const next = await change(structuredClone(state.config), {})
      state.config = structuredClone(next)
      editorCalls.push(state.config)
    },
  }
  const ctx = {
    effect(callback) {
      callback()
    },
    get(name) {
      if (name === 'configEditor') return options.writable === false ? undefined : editor
      return undefined
    },
    fiber: options.writable === false ? undefined : { entry: { options: { id: 'auraf-terminologize' } } },
    agentDefaultModel: {
      currentSelection: () => ({ ...defaultSelection }),
    },
    webServer: {
      register(route) {
        handlers.set(route.path, route.handler)
        return () => {}
      },
    },
    attachments: {
      async admitPromptContent(parts) {
        return parts.map((part) => ({
          type: 'image',
          attachment: { attachmentId: 'sha256:test', mediaType: part.mediaType, bytes: 1, width: 1, height: 1 },
        }))
      },
    },
    llm: {
      listProviders: () => [
        { id: 'default-provider', name: 'Default Provider' },
        { id: 'vision-provider', name: 'Vision Provider' },
        { id: 'broken-provider', name: 'Broken Provider' },
      ],
      async listModels(provider) {
        if (provider === 'broken-provider') throw new Error('provider listing failed')
        if (provider === 'default-provider') return [{ id: 'base', name: 'Base Model' }]
        if (provider === 'vision-provider') {
          return [{ id: 'flash', name: 'DeepSeek-V4.1-Flash' }, { id: 'other', name: 'Other Vision Model' }]
        }
        return []
      },
      async resolveModelInfo(provider, model) {
        return modelInfo(provider, model)
      },
      async *stream(request) {
        streamCalls.push(request)
        const stage = request.system.includes('第一阶段 reframe') ? 'reframe' : 'sharpen'
        const marker = new RegExp(`<<<AURAF_TERMINOLOGIZE_[0-9a-f]+_${stage.toUpperCase()}_(OPEN|CLOSE)>>>`, 'g')
        const [open, close] = request.system.match(marker)
        const text = `${open}\n${stage === 'reframe' ? '中间稿' : '最终稿'}\n${close}`
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }

  apply(ctx, config)
  const server = createServer((req, res) => {
    const handler = handlers.get(new URL(req.url ?? '/', 'http://127.0.0.1').pathname)
    if (!handler) {
      res.writeHead(404)
      res.end()
      return
    }
    void handler(req, res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`

  async function jsonRequest(method, path, body) {
    const response = await fetch(`${base}${path}`, {
      method,
      ...(body === undefined ? {} : {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    })
    return { status: response.status, body: await response.json() }
  }

  async function termRequest(text, images) {
    const response = await fetch(`${base}/auraf-terminologize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, ...(images ? { images } : {}) }),
    })
    const raw = await response.text()
    return {
      status: response.status,
      events: raw.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)),
    }
  }

  return {
    state,
    streamCalls,
    editorCalls,
    settingsGet: () => jsonRequest('GET', '/auraf-terminologize/settings'),
    settingsPost: (body) => jsonRequest('POST', '/auraf-terminologize/settings', body),
    termRequest,
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}

test('settings expose the shared default, available models, efforts, and degraded providers', async () => {
  const app = await createApp({})
  try {
    const response = await app.settingsGet()
    assert.equal(response.status, 200)
    assert.deepEqual(response.body.saved, { model: null, reasoningEffort: null })
    assert.deepEqual(response.body.default, defaultSelection)
    assert.deepEqual(response.body.effective, defaultSelection)
    assert.equal(response.body.writable, true)
    const providers = response.body.groups.map((group) => group.id)
    assert.deepEqual(providers, ['default-provider', 'vision-provider'])
    const flash = response.body.groups[1].models.find((model) => model.id === 'flash')
    assert.deepEqual(flash.reasoning.efforts.map((effort) => effort.id), ['low', 'high', 'max'])
    assert.equal(response.body.failures.some((failure) => failure.provider === 'broken-provider'), true)
  } finally {
    app.close()
  }
})

test('saving a specific model and effort persists it and future term requests use that selection', async () => {
  const first = await createApp({})
  try {
    const response = await first.settingsPost({
      model: { provider: 'vision-provider', model: 'flash' },
      reasoningEffort: 'max',
    })
    assert.equal(response.status, 200)
    assert.deepEqual(response.body.saved, {
      model: { provider: 'vision-provider', model: 'flash' },
      reasoningEffort: 'max',
    })
    assert.deepEqual(response.body.effective, {
      provider: 'vision-provider',
      model: 'flash',
      reasoningEffort: 'max',
    })
    assert.deepEqual(first.state.config, {
      model: { provider: 'vision-provider', model: 'flash' },
      reasoningEffort: 'max',
    })
  } finally {
    first.close()
  }

  const restarted = await createApp(first.state.config)
  try {
    const term = await restarted.termRequest('请整理这段需求。')
    assert.equal(term.status, 200)
    assert.deepEqual(term.events.map((event) => event.type), ['phase', 'phase', 'result'])
    assert.equal(restarted.streamCalls.length, 2)
    for (const call of restarted.streamCalls) {
      assert.equal(call.provider, 'vision-provider')
      assert.equal(call.model, 'flash')
      assert.equal(call.reasoningEffort, 'max')
    }
  } finally {
    restarted.close()
  }
})

test('model changes clear no effort silently, unsupported effort is rejected, and clearing restores defaults', async () => {
  const app = await createApp({ model: { provider: 'vision-provider', model: 'flash' }, reasoningEffort: 'max' })
  try {
    const rejected = await app.settingsPost({
      model: { provider: 'vision-provider', model: 'other' },
      reasoningEffort: 'max',
    })
    assert.equal(rejected.status, 400)
    assert.match(rejected.body.error, /不支持推理强度“max”/)
    assert.equal(app.editorCalls.length, 0)

    const unknown = await app.settingsPost({
      model: { provider: 'vision-provider', model: 'missing' },
      reasoningEffort: 'max',
    })
    assert.equal(unknown.status, 400)
    assert.match(unknown.body.error, /不可用/)
    assert.equal(app.editorCalls.length, 0)

    const cleared = await app.settingsPost({ model: null, reasoningEffort: null })
    assert.equal(cleared.status, 200)
    assert.deepEqual(cleared.body.saved, { model: null, reasoningEffort: null })
    assert.deepEqual(app.state.config, {})
  } finally {
    app.close()
  }
})

test('a reasoning-only override keeps the shared default route and passes its effort to the stages', async () => {
  const app = await createApp({ reasoningEffort: 'low' })
  try {
    const before = await app.settingsGet()
    assert.deepEqual(before.body.effective, { ...defaultSelection, reasoningEffort: 'low' })
    const term = await app.termRequest('请整理这段需求。')
    assert.equal(term.status, 200)
    assert.equal(app.streamCalls[0].provider, 'default-provider')
    assert.equal(app.streamCalls[0].model, 'base')
    assert.equal(app.streamCalls[0].reasoningEffort, 'low')

    const invalid = await app.settingsPost({ model: null, reasoningEffort: 'max' })
    assert.equal(invalid.status, 400)
    assert.match(invalid.body.error, /不支持推理强度“max”/)
  } finally {
    app.close()
  }
})

test('settings are read-only without a config editor and invalid saved config fails closed', async () => {
  const readOnly = await createApp({}, { writable: false })
  try {
    const response = await readOnly.settingsGet()
    assert.equal(response.status, 200)
    assert.equal(response.body.writable, false)
    const save = await readOnly.settingsPost({ model: null, reasoningEffort: null })
    assert.equal(save.status, 503)
  } finally {
    readOnly.close()
  }

  const invalid = await createApp({ model: { provider: 'vision-provider' } })
  try {
    const settings = await invalid.settingsGet()
    assert.equal(settings.status, 200)
    assert.match(settings.body.configError, /provider 和 model/)
    const term = await invalid.termRequest('请整理这段需求。')
    assert.equal(term.status, 200)
    assert.equal(term.events.at(-1).type, 'error')
    assert.match(term.events.at(-1).message, /术语化模型配置无效/)
    assert.equal(invalid.streamCalls.length, 0)
  } finally {
    invalid.close()
  }
})

test('a custom image-capable model is preflighted for both reasoning and image support', async () => {
  const app = await createApp({
    model: { provider: 'vision-provider', model: 'flash' },
    reasoningEffort: 'max',
  })
  try {
    const term = await app.termRequest('请看图。', [{ type: 'image', mediaType: 'image/png', data: 'AA==', name: '图.png' }])
    assert.equal(term.status, 200)
    assert.deepEqual(term.events.map((event) => event.type), ['phase', 'phase', 'result'])
    assert.equal(app.streamCalls[0].provider, 'vision-provider')
    assert.equal(app.streamCalls[0].reasoningEffort, 'max')
  } finally {
    app.close()
  }
})
