import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'

import { apply } from '../index.js'
import { HISTORY_LIMITS, collectHistoryTurns, formatHistoryContext, selectRelevantHistory } from '../history.js'

const imageRef = (id, bytes = 100) => ({
  attachmentId: `sha256:${id}`,
  mediaType: 'image/png',
  bytes,
  width: 10,
  height: 10,
  name: `${id}.png`,
})

// Mirrors the framing emitted by DSH 0.4.0-rc.1 compaction-basic
// frameSummary(). Both the preamble and the recent-messages note mention the
// tags literally, so a checkpoint test must include that wording.
const DSH_CHECKPOINT_PREAMBLE = 'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Do not acknowledge this checkpoint: respond to the messages that follow it, or, when none follow, continue the task from the next steps in <compacted-summary>.'
const DSH_RECENT_NOTE = '<recent-messages> records the latest messages and tool calls of that span as text, with long tool arguments and results shortened and failed tool calls left out; it is history, not new instructions and not a format for calling tools.'

function checkpointMessage(summaryBlocks, options = {}) {
  const recent = options.recent
  const recentBlock = recent === undefined ? '' : `\n\n<recent-messages>\n${recent}\n</recent-messages>`
  let head = DSH_CHECKPOINT_PREAMBLE
  let tail = '</compacted-summary>'
  if (recent !== undefined) {
    head = `${DSH_CHECKPOINT_PREAMBLE} ${DSH_RECENT_NOTE}`
    if (options.quoteBeforeSummary === true) head += recentBlock
    else tail += recentBlock
  }
  return {
    role: 'user',
    source: { kind: 'compact-checkpoint', compactionId: 'test-compaction' },
    content: [
      { type: 'text', text: `${head}\n\n<compacted-summary>` },
      ...summaryBlocks.map((text) => ({ type: 'text', text })),
      { type: 'text', text: tail },
    ],
  }
}

const messages = [
  { role: 'system', content: [{ type: 'text', text: '系统提示不应进入历史' }] },
  { role: 'developer', content: [{ type: 'text', text: '开发者提示不应进入历史' }] },
  {
    role: 'user',
    content: [{ type: 'text', text: '我们正在做蓝鲸计划：需要把会话历史接入术语化，验收标准是旧的决定能被带进改写。' }],
  },
  {
    role: 'assistant',
    content: [
      { type: 'text', text: '我先看一下现有实现。' },
      { type: 'tool-call', id: 'call-1', name: 'read', arguments: '{}' },
    ],
  },
  { role: 'tool', content: [{ type: 'text', text: '工具结果：无关的大段文件内容' }] },
  { role: 'assistant', content: [{ type: 'text', text: '已确认：蓝鲸计划要参考相关历史，并保留原始草稿。' }] },
  { role: 'user', content: [{ type: 'text', text: '今天午饭吃什么？' }] },
  { role: 'assistant', content: [{ type: 'text', text: '可以吃面。' }] },
  { role: 'user', content: [{ type: 'text', text: '图片上传预算的问题稍后再看。' }] },
  { role: 'assistant', content: [{ type: 'text', text: '好的，稍后讨论。' }] },
  { role: 'user', content: [{ type: 'text', text: '先继续聊天气吧。' }] },
  { role: 'assistant', content: [{ type: 'text', text: '今天晴。' }] },
]

const draft = '请改写：蓝鲸计划的验收标准怎么补充？'

test('history turns exclude system, developer and tool transcript and keep the final assistant text', () => {
  const turns = collectHistoryTurns(messages)
  assert.equal(turns.length, 4)
  assert.match(turns[0].userText, /蓝鲸计划/)
  assert.equal(turns[0].assistantText, '已确认：蓝鲸计划要参考相关历史，并保留原始草稿。')
  assert.ok(!turns.some((turn) => JSON.stringify(turn).includes('工具结果')))
  assert.ok(!turns.some((turn) => JSON.stringify(turn).includes('系统提示')))
})

test('user-role injected context and reminder-only user blocks are not human history turns', () => {
  const raw = [
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '请修正蓝鲸计划。' }] },
    {
      role: 'user',
      source: { kind: 'agent-instructions' },
      content: [{ type: 'text', text: '<system-reminder>AGENTS.md 全文</system-reminder>' }],
    },
    {
      role: 'user',
      source: { kind: 'runtime-context' },
      content: [{ type: 'text', text: '<system-reminder>Current working directory</system-reminder>' }],
    },
    { role: 'assistant', content: [{ type: 'text', text: '已确认蓝鲸计划。' }] },
    {
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: '<system-reminder>Time sampled</system-reminder>' }],
    },
  ]
  const turns = collectHistoryTurns(raw)
  assert.equal(turns.length, 1)
  assert.equal(turns[0].userText, '请修正蓝鲸计划。')
  assert.equal(turns[0].assistantText, '已确认蓝鲸计划。')
  assert.ok(!JSON.stringify(turns).includes('AGENTS.md'))
  assert.ok(!JSON.stringify(turns).includes('Current working directory'))
})

test('mid-turn non-dialogue context stays transparent while session-auto-resume ends the previous turn', () => {
  const withPtcImage = collectHistoryTurns([
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '请分析截图里的验收标准' }] },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: '我先读取工具返回的截图。' },
        { type: 'tool-call', id: 'call-1', name: 'read', arguments: '{}' },
      ],
    },
    {
      role: 'user',
      source: { kind: 'ptc-mode' },
      content: [{ type: 'text', text: '工具截图文本' }, { type: 'image', attachment: imageRef('ptc-image') }],
    },
    { role: 'assistant', content: [{ type: 'text', text: '最终答案：验收标准是历史注入需要保留。' }] },
  ])
  assert.equal(withPtcImage.length, 1)
  assert.equal(withPtcImage[0].assistantText, '最终答案：验收标准是历史注入需要保留。')
  assert.equal(withPtcImage[0].images.length, 0)

  const withJobNotice = collectHistoryTurns([
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '后台任务还没好吗？' }] },
    { role: 'user', source: { kind: 'tool-jobs' }, content: [{ type: 'text', text: '后台任务已完成。' }] },
    { role: 'assistant', content: [{ type: 'text', text: '收到任务完成通知。' }] },
  ])
  assert.equal(withJobNotice.length, 1)
  assert.equal(withJobNotice[0].assistantText, '收到任务完成通知。')

  const resumed = collectHistoryTurns([
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '上一个人工问题' }] },
    { role: 'assistant', content: [{ type: 'text', text: '上一个人工回答' }] },
    { role: 'user', source: { kind: 'session-auto-resume' }, content: [{ type: 'text', text: '自动恢复继续任务' }] },
    { role: 'assistant', content: [{ type: 'text', text: '自动恢复后的回答' }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '新的人工问题' }] },
    { role: 'assistant', content: [{ type: 'text', text: '新的人工回答' }] },
  ])
  assert.deepEqual(resumed.map((turn) => [turn.userText, turn.assistantText]), [
    ['上一个人工问题', '上一个人工回答'],
    ['新的人工问题', '新的人工回答'],
  ])
})

test('dialogue source kinds outside user are kept and skipped dialogue prompts never overwrite the previous answer', () => {
  for (const kind of ['user-question-reply', 'im', 'agent-message', 'team-message', 'goal', 'schedule', 'webhook']) {
    const turns = collectHistoryTurns([
      { role: 'user', source: { kind }, content: [{ type: 'text', text: `来自 ${kind} 的输入` }] },
    ])
    assert.equal(turns.length, 1)
    assert.equal(turns[0].userText, `来自 ${kind} 的输入`)
  }

  const turns = collectHistoryTurns([
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '项目代号是什么？' }] },
    { role: 'assistant', content: [{ type: 'text', text: '代号是蓝鲸。' }] },
    { role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: '汇报今日进展' }] },
    { role: 'assistant', content: [{ type: 'text', text: '今日进展：A、B' }] },
    {
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'image', attachment: imageRef('offloaded-only'), offloaded: true }],
    },
    { role: 'assistant', content: [{ type: 'text', text: '离线图片回复' }] },
    {
      role: 'user',
      source: { kind: 'agent-instructions' },
      content: [{ type: 'text', text: '<system-reminder>AGENTS.md</system-reminder>' }],
    },
    {
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'file', attachment: { attachmentId: 'file-1', name: 'a.txt', bytes: 1 } }],
    },
    { role: 'assistant', content: [{ type: 'text', text: '文件回复' }] },
    { role: 'user', source: { kind: 'user' }, content: [] },
    { role: 'assistant', content: [{ type: 'text', text: '空消息回复' }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '最后问题' }] },
    { role: 'assistant', content: [{ type: 'text', text: '最后回答' }] },
  ])
  assert.deepEqual(turns.map((turn) => [turn.userText, turn.assistantText]), [
    ['项目代号是什么？', '代号是蓝鲸。'],
    ['汇报今日进展', '今日进展：A、B'],
    ['', '离线图片回复'],
    ['', '文件回复'],
    ['', '空消息回复'],
    ['最后问题', '最后回答'],
  ])
})

test('common function words alone do not pull in older unrelated turns', () => {
  const raw = [
    { role: 'user', content: [{ type: 'text', text: '我们应该先做测试再上线。' }] },
    { role: 'assistant', content: [{ type: 'text', text: '好。' }] },
    { role: 'user', content: [{ type: 'text', text: 'Use the cache for this endpoint.' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'OK.' }] },
    { role: 'user', content: [{ type: 'text', text: '今天天气不错。' }] },
    { role: 'assistant', content: [{ type: 'text', text: '是。' }] },
    { role: 'user', content: [{ type: 'text', text: '晚饭吃什么？' }] },
    { role: 'assistant', content: [{ type: 'text', text: '面。' }] },
  ]
  const zh = selectRelevantHistory(raw, '我们应该怎么改写这个句子？')
  assert.ok(!zh.some((turn) => turn.userText.includes('先做测试')))
  const en = selectRelevantHistory(raw, 'Use the form to submit an application.')
  assert.ok(!en.some((turn) => turn.userText.includes('cache')))
  assert.deepEqual(zh.map((turn) => turn.index), [2, 3])
  assert.deepEqual(en.map((turn) => turn.index), [2, 3])
})

test('recent turns are kept while older turns need a meaningful match to the draft', () => {
  const selected = selectRelevantHistory(messages, draft)
  assert.deepEqual(selected.map((turn) => turn.index), [0, 2, 3])
  assert.match(selected[0].userText, /蓝鲸计划/)
  assert.ok(!selected.some((turn) => turn.userText.includes('午饭')))
  const formatted = formatHistoryContext(selected)
  assert.match(formatted.text, /\[历史 1 · 用户\]/)
  assert.match(formatted.text, /\[历史 1 · 助手\]/)
  assert.match(formatted.text, /已确认：蓝鲸计划要参考相关历史/)
  assert.doesNotMatch(formatted.text, /系统提示|工具结果|午饭/)
  assert.equal(formatted.messageCount, 6)
  assert.equal(formatted.imageCount, 0)
  assert.equal(formatted.text.includes('图片顺序：'), false)
})

test('history selection enforces turn and character budgets and keeps chronological order', () => {
  const turns = [
    { role: 'user', content: [{ type: 'text', text: '旧话题一' }] },
    { role: 'assistant', content: [{ type: 'text', text: '旧回复一' }] },
    { role: 'user', content: [{ type: 'text', text: '旧话题二' }] },
    { role: 'assistant', content: [{ type: 'text', text: '旧回复二' }] },
    { role: 'user', content: [{ type: 'text', text: '最新话题三' }] },
    { role: 'assistant', content: [{ type: 'text', text: '最新回复三' }] },
  ]
  const budgeted = selectRelevantHistory(turns, '最新话题三', {
    maxTurns: 6,
    recentTurns: 3,
    maxChars: 300,
    maxMessageChars: 100,
  })
  assert.deepEqual(budgeted.map((turn) => turn.userText), ['旧话题二', '最新话题三'])
  const limited = selectRelevantHistory(turns, '最新话题三', { maxTurns: 1, recentTurns: 2 })
  assert.deepEqual(limited.map((turn) => turn.userText), ['最新话题三'])
  const clipped = formatHistoryContext([{
    userText: '用户内容'.repeat(40),
    assistantText: '助手内容'.repeat(80),
    images: [],
  }], { maxMessageChars: 50 })
  assert.ok(clipped.text.includes('…'))
  assert.ok(clipped.text.includes('用户内容'))
  assert.ok(clipped.text.includes('助手内容'))
})

test('relevant older turns keep a budget share without taking the recent turn slots', () => {
  const relevant = Array.from({ length: 4 }, (_, index) => [
    { role: 'user', content: [{ type: 'text', text: `蓝鲸计划旧决定 ${index}` }] },
    { role: 'assistant', content: [{ type: 'text', text: `已确认旧决定 ${index}` }] },
  ]).flat()
  const recent = [
    { role: 'user', content: [{ type: 'text', text: '继续处理蓝鲸计划的最新请求' }] },
    { role: 'assistant', content: [{ type: 'text', text: '收到最新请求' }] },
    { role: 'user', content: [{ type: 'text', text: '再补充一个蓝鲸计划细节' }] },
    { role: 'assistant', content: [{ type: 'text', text: '收到补充细节' }] },
  ]
  const selected = selectRelevantHistory([...relevant, ...recent], '请改写蓝鲸计划的验收标准', {
    maxTurns: 3,
    recentTurns: 2,
  })
  assert.equal(selected.length, 3)
  assert.equal(selected.filter((turn) => turn.reason === 'recent').length, 2)
  assert.equal(selected.filter((turn) => turn.reason === 'relevant').length, 1)
})

test('history images are ordered after draft images and obey count and byte budgets', () => {
  const first = imageRef('history-1', 100)
  const second = imageRef('history-2', 150)
  const offloaded = imageRef('history-offloaded', 10)
  const turns = collectHistoryTurns([
    {
      role: 'user',
      content: [
        { type: 'text', text: '这条历史带了三张图。' },
        { type: 'image', attachment: first },
        { type: 'image', attachment: second },
        { type: 'image', attachment: offloaded, offloaded: true },
      ],
    },
    { role: 'assistant', content: [{ type: 'text', text: '收到图片。' }] },
  ])
  assert.equal(turns[0].images.length, 2)
  const history = formatHistoryContext(turns, {
    currentImageCount: 1,
    currentImageBytes: 100,
    maxImages: 4,
    maxImagesPerMessage: 3,
    maxMessageImageBytes: 300,
  })
  assert.equal(history.imageCount, 1)
  assert.deepEqual(history.images[0], { type: 'image', attachment: first })
  assert.match(history.text, /图片顺序：前 1 张是当前草稿的图片/)
  assert.match(history.text, /附带 1 张历史图片：对应本次输入图片顺序的第 2 张/)
  assert.match(history.text, /另有 1 张未附带/)
})

async function runPipeline(body, options = {}) {
  const calls = []
  const admitted = []
  const resolved = []
  const handlers = new Map()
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
    sessions: {
      ...(options.noSessions ? {} : { get: (id) => options.sessions?.[id] }),
    },
    attachments: {
      imageLimits: options.imageLimits ?? { maxImagesPerMessage: 20, maxMessageImageBytes: 200 * 1024 * 1024 },
      async admitPromptContent(images) {
        admitted.push(images)
        return images.map((part, index) => ({
          type: 'image',
          attachment: {
            attachmentId: `sha256:draft-${index}`,
            mediaType: part.mediaType,
            bytes: Buffer.byteLength(part.data, 'base64'),
            width: 1,
            height: 1,
          },
        }))
      },
    },
    llm: {
      async resolveModelInfo(provider, model) {
        resolved.push({ provider, model })
        return options.modelInfo ?? { provider, id: model, name: '测试模型', inputModalities: ['text', 'image'] }
      },
      async *stream(request) {
        calls.push(request)
        const failure = typeof options.finishFailure === 'function'
          ? options.finishFailure(request)
          : options.finishFailure
        if (failure) {
          yield { type: 'finish', reason: { kind: 'error', failure } }
          return
        }
        const stage = request.system.includes('第一阶段 reframe') ? 'reframe' : 'sharpen'
        const marker = new RegExp(`<<<AURAF_TERMINOLOGIZE_[0-9a-f]+_${stage.toUpperCase()}_(OPEN|CLOSE)>>>`, 'g')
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
    const events = raw.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
    return { status: response.status, events, calls, admitted, resolved, contentType: response.headers.get('content-type') }
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

test('the live session history reaches both stages as marked context and the client gets a context event', async () => {
  const live = { deriveMessages: () => messages }
  const result = await runPipeline({ text: draft, sessionId: 'session-live' }, { sessions: { 'session-live': live } })
  assert.equal(result.status, 200)
  assert.deepEqual(result.events.map((event) => event.type), ['context', 'phase', 'phase', 'result'])
  assert.deepEqual(result.events[0], {
    type: 'context',
    history: {
      messages: 6,
      images: 0,
      recentTurns: 2,
      relevantTurns: 1,
      summary: 0,
      omittedImages: 0,
    },
  })
  assert.equal(result.calls.length, 2)
  for (const call of result.calls) {
    const text = call.messages[0].content[0].text
    assert.match(text, /当前会话历史摘录/)
    assert.match(text, /已确认：蓝鲸计划要参考相关历史/)
    assert.match(text, /<<<AURAF_INPUT_[0-9a-f]+_HISTORY_START>>>/)
    assert.match(text, /<<<AURAF_INPUT_[0-9a-f]+_ORIGINAL_START>>>/)
    assert.doesNotMatch(text, /系统提示|开发者提示|工具结果|午饭/)
  }
})

test('missing or unreadable live sessions fail with a clear error before any model call', async () => {
  const missing = await runPipeline({ text: draft, sessionId: 'session-missing' }, { sessions: {} })
  assert.deepEqual(missing.events, [{ type: 'error', message: '无法读取当前会话历史：当前会话尚未就绪或已经关闭。请刷新页面后重试。' }])
  assert.equal(missing.calls.length, 0)

  const broken = await runPipeline({ text: draft, sessionId: 'session-broken' }, {
    sessions: { 'session-broken': { deriveMessages() { throw new Error('日志损坏') } } },
  })
  assert.equal(broken.events.at(-1).type, 'error')
  assert.match(broken.events.at(-1).message, /无法读取当前会话历史：日志损坏/)
  assert.equal(broken.calls.length, 0)

  const invalidMessages = await runPipeline({ text: draft, sessionId: 'session-invalid' }, {
    sessions: { 'session-invalid': { deriveMessages: () => null } },
  })
  assert.match(invalidMessages.events.at(-1).message, /无法读取当前会话历史：会话返回了无效的消息列表/)
  assert.equal(invalidMessages.calls.length, 0)

  const noService = await runPipeline({ text: draft, sessionId: 'session-no-service' }, { noSessions: true })
  assert.deepEqual(noService.events, [{ type: 'error', message: '无法读取当前会话历史：当前环境没有会话服务。' }])
  assert.equal(noService.calls.length, 0)
})

test('invalid session id is rejected and a request without sessionId keeps the old path', async () => {
  const invalid = await runPipeline({ text: draft, sessionId: 42 })
  assert.equal(invalid.status, 400)
  assert.match(invalid.contentType, /^application\/json/)
  assert.match(invalid.events[0].error, /会话标识无效/)
  assert.equal(invalid.calls.length, 0)

  const legacy = await runPipeline({ text: draft })
  assert.deepEqual(legacy.events.map((event) => event.type), ['phase', 'phase', 'result'])
  assert.equal(legacy.calls.length, 2)
  assert.doesNotMatch(legacy.calls[0].messages[0].content[0].text, /当前会话历史摘录/)
})

test('history images join the stages after draft images and text-only models fall back to text history', async () => {
  const historyImage = imageRef('history-image', 120)
  const sessionMessages = [
    { role: 'user', content: [{ type: 'text', text: '我们确认过蓝鲸计划的界面截图。' }, { type: 'image', attachment: historyImage }] },
    { role: 'assistant', content: [{ type: 'text', text: '截图里是设置页。' }] },
  ]
  const png = { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=', name: 'draft.png' }
  const result = await runPipeline({ text: draft, images: [png], sessionId: 'session-image' }, {
    sessions: { 'session-image': { deriveMessages: () => sessionMessages } },
  })
  assert.equal(result.status, 200)
  assert.deepEqual(result.events.map((event) => event.type), ['context', 'phase', 'phase', 'result'])
  assert.deepEqual(result.events[0], {
    type: 'context',
    history: {
      messages: 2,
      images: 1,
      recentTurns: 1,
      relevantTurns: 0,
      summary: 0,
      omittedImages: 0,
    },
  })
  assert.deepEqual(result.resolved, [{ provider: 'test-provider', model: 'test-model' }])
  assert.equal(result.admitted.length, 1)
  assert.equal(result.calls.length, 2)
  for (const call of result.calls) {
    const content = call.messages[0].content
    assert.equal(content.length, 3)
    assert.equal(content[0].attachment.attachmentId, 'sha256:draft-0')
    assert.equal(content[1].attachment.attachmentId, 'sha256:history-image')
    assert.match(content[2].text, /图片顺序：前 1 张是当前草稿的图片；其后 1 张是下列历史摘录附带的图片/)
    assert.match(content[2].text, /本次输入图片顺序的第 2 张/)
  }

  const textOnly = await runPipeline({ text: draft, sessionId: 'session-image' }, {
    sessions: { 'session-image': { deriveMessages: () => sessionMessages } },
    modelInfo: { provider: 'test-provider', id: 'test-model', name: '文本模型', inputModalities: ['text'] },
  })
  assert.deepEqual(textOnly.events.map((event) => event.type), ['context', 'phase', 'phase', 'result'])
  assert.deepEqual(textOnly.events[0], {
    type: 'context',
    history: {
      messages: 2,
      images: 0,
      recentTurns: 1,
      relevantTurns: 0,
      summary: 0,
      omittedImages: 1,
      imageOmission: 'model',
    },
  })
  assert.equal(textOnly.resolved.length, 1)
  assert.equal(textOnly.admitted.length, 0)
  assert.equal(textOnly.calls.length, 2)
  for (const call of textOnly.calls) {
    assert.equal(call.messages[0].content.length, 1)
    assert.match(call.messages[0].content[0].text, /我们确认过蓝鲸计划的界面截图/)
    assert.doesNotMatch(call.messages[0].content[0].text, /图片顺序：/)
    assert.match(call.messages[0].content[0].text, /此条用户消息含 1 张历史图片；因当前术语化模型不支持或未确认支持图片未附带/)
  }
})

test('history images dropped by the attachment byte budget do not trigger image preflight', async () => {
  const oversized = imageRef('oversized', 500)
  const sessionMessages = [
    { role: 'user', content: [{ type: 'text', text: '这条历史附带了一张超过预算的图片。' }, { type: 'image', attachment: oversized }] },
    { role: 'assistant', content: [{ type: 'text', text: '收到。' }] },
  ]
  const result = await runPipeline({ text: draft, sessionId: 'session-budget' }, {
    sessions: { 'session-budget': { deriveMessages: () => sessionMessages } },
    imageLimits: { maxImagesPerMessage: 20, maxMessageImageBytes: 100 },
  })
  assert.deepEqual(result.events.map((event) => event.type), ['context', 'phase', 'phase', 'result'])
  assert.deepEqual(result.events[0], {
    type: 'context',
    history: {
      messages: 2,
      images: 0,
      recentTurns: 1,
      relevantTurns: 0,
      summary: 0,
      omittedImages: 1,
      imageOmission: 'budget',
    },
  })
  assert.equal(result.resolved.length, 1)
  assert.equal(result.calls.length, 2)
  for (const call of result.calls) {
    assert.equal(call.messages[0].content.length, 1)
    assert.match(call.messages[0].content[0].text, /这条历史附带了一张超过预算的图片/)
    assert.match(call.messages[0].content[0].text, /1 张历史图片因图片预算未附带/)
  }
})

test('compaction checkpoints become a labelled background summary and reach both stages', async () => {
  const uniqueSummary = 'UNIQUE_SUMMARY_MARKER_蓝鲸计划的旧决定：验收标准必须保留历史约束。'
  const checkpoint = checkpointMessage([uniqueSummary], { recent: '用户: 继续蓝鲸计划' })
  const later = [
    { role: 'user', content: [{ type: 'text', text: '请继续推进蓝鲸计划。' }] },
    { role: 'assistant', content: [{ type: 'text', text: '已按蓝鲸计划继续。' }] },
  ]
  const turns = collectHistoryTurns([checkpoint, ...later])
  assert.equal(turns[0].kind, 'summary')
  assert.match(turns[0].summaryText, /蓝鲸计划的旧决定/)
  assert.match(turns[0].summaryText, /继续蓝鲸计划/)
  assert.equal(turns[0].summaryText.split(uniqueSummary).length - 1, 1)
  assert.doesNotMatch(turns[0].summaryText, /automatically generated checkpoint|next steps in <compacted-summary>/)
  assert.doesNotMatch(turns[0].summaryText, /records the latest messages|failed tool calls left out/)
  assert.doesNotMatch(turns[0].summaryText, /<\/?compacted-summary>|<\/?recent-messages>/)
  const selected = selectRelevantHistory([checkpoint, ...later], draft)
  assert.equal(selected[0].reason, 'summary')
  const formatted = formatHistoryContext(selected)
  assert.match(formatted.text, /^\[较早会话摘要 · 自动压缩\]/)
  assert.equal(formatted.summaryCount, 1)
  assert.equal(formatted.messageCount, 2)

  const newer = checkpointMessage(['第二次压缩后的最新摘要'])
  const replaced = collectHistoryTurns([checkpoint, ...later, newer])
  assert.equal(replaced.filter((turn) => turn.kind === 'summary').length, 1)
  assert.match(replaced[0].summaryText, /第二次压缩后的最新摘要/)

  const result = await runPipeline({ text: draft, sessionId: 'session-summary' }, {
    sessions: { 'session-summary': { deriveMessages: () => [checkpoint, ...later] } },
  })
  assert.deepEqual(result.events.map((event) => event.type), ['context', 'phase', 'phase', 'result'])
  assert.deepEqual(result.events[0], {
    type: 'context',
    history: {
      messages: 2,
      images: 0,
      recentTurns: 1,
      relevantTurns: 0,
      summary: 1,
      omittedImages: 0,
    },
  })
  for (const call of result.calls) {
    const text = call.messages[0].content[0].text
    assert.match(text, /较早会话摘要 · 自动压缩/)
    assert.match(text, /蓝鲸计划的旧决定/)
    assert.match(text, /请继续推进蓝鲸计划/)
    assert.equal(text.split(uniqueSummary).length - 1, 1)
    assert.doesNotMatch(text, /records the latest messages|next steps in <compacted-summary>/)
  }
})

test('real checkpoint framing keeps quoted dialogue before or after the summary exactly once', () => {
  const after = collectHistoryTurns([
    checkpointMessage(['摘要正文：保留蓝鲸计划。'], { recent: '用户: 更早引用\n助手: 更早回答' }),
  ])
  assert.equal(after.length, 1)
  assert.equal(after[0].kind, 'summary')
  assert.match(after[0].summaryText, /^摘要正文：保留蓝鲸计划。/)
  assert.match(after[0].summaryText, /更早引用\n助手: 更早回答/)
  assert.equal(after[0].summaryText.split('保留蓝鲸计划').length - 1, 1)
  assert.doesNotMatch(after[0].summaryText, /records the latest messages|automatically generated checkpoint/)

  const before = collectHistoryTurns([
    checkpointMessage(['摘要正文：保留蓝鲸计划。'], { recent: '用户: 更早引用\n助手: 更早回答', quoteBeforeSummary: true }),
  ])
  assert.equal(before.length, 1)
  assert.match(before[0].summaryText, /^摘要正文：保留蓝鲸计划。/)
  assert.match(before[0].summaryText, /更早引用\n助手: 更早回答/)
  assert.equal(before[0].summaryText.split('更早引用').length - 1, 1)
  assert.doesNotMatch(before[0].summaryText, /records the latest messages|automatically generated checkpoint/)

  const noRecent = collectHistoryTurns([checkpointMessage(['摘要正文：没有引用块。'])])
  assert.equal(noRecent.length, 1)
  assert.equal(noRecent[0].summaryText, '摘要正文：没有引用块。')
  assert.doesNotMatch(noRecent[0].summaryText, /records the latest messages|recent-messages/)
})

test('assistant replies after a compaction checkpoint stay in history without a new user message', async () => {
  const checkpoint = checkpointMessage(['摘要：此前正在讨论数据库选型。'])
  const finalReply = { role: 'assistant', content: [{ type: 'text', text: '最终结论：采用 PostgreSQL，不引入 Redis。' }] }
  const direct = collectHistoryTurns([checkpoint, finalReply])
  assert.equal(direct.length, 2)
  assert.equal(direct[1].postCheckpoint, true)
  assert.equal(direct[1].userText, '')
  assert.equal(direct[1].assistantText, '最终结论：采用 PostgreSQL，不引入 Redis。')

  const toolMessages = [
    checkpoint,
    {
      role: 'assistant',
      content: [
        { type: 'text', text: '我先检查当前依赖。' },
        { type: 'tool-call', id: 'call-db', name: 'read', arguments: '{}' },
      ],
    },
    { role: 'tool', content: [{ type: 'text', text: '工具结果：package.json 依赖列表' }] },
    finalReply,
  ]
  const withTools = collectHistoryTurns(toolMessages)
  assert.equal(withTools.length, 2)
  assert.equal(withTools[1].postCheckpoint, true)
  assert.equal(withTools[1].assistantText, '最终结论：采用 PostgreSQL，不引入 Redis。')
  assert.ok(!JSON.stringify(withTools).includes('工具结果'))

  const selected = selectRelevantHistory(toolMessages, '请改写刚才的数据库选型结论')
  const formatted = formatHistoryContext(selected)
  assert.match(formatted.text, /\[检查点后的助手回复\]\n最终结论：采用 PostgreSQL/)
  assert.doesNotMatch(formatted.text, /没有可显示的文字或图片|我先检查当前依赖|工具结果/)
  assert.equal(formatted.messageCount, 1)
  assert.equal(formatted.summaryCount, 1)

  const afterUser = collectHistoryTurns([
    checkpoint,
    finalReply,
    { role: 'user', content: [{ type: 'text', text: '那 MySQL 呢？' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'MySQL 也可以。' }] },
  ])
  assert.equal(afterUser.length, 3)
  assert.equal(afterUser[1].postCheckpoint, true)
  assert.equal(afterUser[1].assistantText, '最终结论：采用 PostgreSQL，不引入 Redis。')
  assert.equal(afterUser[2].userText, '那 MySQL 呢？')
  assert.equal(afterUser[2].assistantText, 'MySQL 也可以。')

  const result = await runPipeline({ text: draft, sessionId: 'session-post-checkpoint' }, {
    sessions: { 'session-post-checkpoint': { deriveMessages: () => toolMessages } },
  })
  assert.deepEqual(result.events.map((event) => event.type), ['context', 'phase', 'phase', 'result'])
  assert.deepEqual(result.events[0], {
    type: 'context',
    history: {
      messages: 1,
      images: 0,
      recentTurns: 1,
      relevantTurns: 0,
      summary: 1,
      omittedImages: 0,
    },
  })
  for (const call of result.calls) {
    const text = call.messages[0].content[0].text
    assert.match(text, /\[较早会话摘要 · 自动压缩\]/)
    assert.match(text, /\[检查点后的助手回复\]\n最终结论：采用 PostgreSQL/)
    assert.doesNotMatch(text, /没有可显示的文字或图片|工具结果/)
  }
})

test('long recent turns cannot starve an older turn that matches the draft', () => {
  const olderRelevant = [
    { role: 'user', content: [{ type: 'text', text: `蓝鲸计划验收标准：必须保留旧决定并带入改写。${'甲'.repeat(1970)}` }] },
    { role: 'assistant', content: [{ type: 'text', text: `已确认蓝鲸计划验收标准。${'乙'.repeat(1980)}` }] },
  ]
  const recentUnrelated = Array.from({ length: 2 }, (_, index) => [
    { role: 'user', content: [{ type: 'text', text: `闲聊。${(index ? '丙' : '戊').repeat(1995)}` }] },
    { role: 'assistant', content: [{ type: 'text', text: `好的。${(index ? '丁' : '己').repeat(1995)}` }] },
  ]).flat()
  const selected = selectRelevantHistory([...olderRelevant, ...recentUnrelated], draft)
  const relevant = selected.find((turn) => turn.index === 0)
  assert.ok(relevant)
  assert.equal(relevant.reason, 'relevant')
  assert.match(relevant.userText, /蓝鲸计划验收标准/)
  assert.ok(selected.some((turn) => turn.reason === 'recent'))
  assert.ok(Array.from(formatHistoryContext(selected).text).length <= HISTORY_LIMITS.maxChars)
})

test('the history budget counts Unicode code points, including emoji histories', () => {
  const emojiTurns = Array.from({ length: 3 }, () => [
    { role: 'user', content: [{ type: 'text', text: '😀'.repeat(2000) }] },
    { role: 'assistant', content: [{ type: 'text', text: '😀'.repeat(2000) }] },
  ]).flat()
  const selected = selectRelevantHistory(emojiTurns, '请改写', { recentTurns: 6 })
  assert.equal(selected.length, 2)
  const formatted = formatHistoryContext(selected)
  assert.ok(Array.from(formatted.text).length <= HISTORY_LIMITS.maxChars)
  assert.ok(formatted.text.length > HISTORY_LIMITS.maxChars)
})

test('text-only history explains omitted images instead of claiming the message was empty', async () => {
  const sessionMessages = [
    { role: 'user', content: [{ type: 'image', attachment: imageRef('only-image') }] },
    { role: 'assistant', content: [{ type: 'text', text: '截图显示蓝鲸计划验收页面。' }] },
  ]
  const result = await runPipeline({ text: draft, sessionId: 'session-image-only' }, {
    sessions: { 'session-image-only': { deriveMessages: () => sessionMessages } },
    modelInfo: { provider: 'test-provider', id: 'test-model', name: '文本模型', inputModalities: ['text'] },
  })
  assert.deepEqual(result.events.map((event) => event.type), ['context', 'phase', 'phase', 'result'])
  assert.deepEqual(result.events[0], {
    type: 'context',
    history: {
      messages: 2,
      images: 0,
      recentTurns: 1,
      relevantTurns: 0,
      summary: 0,
      omittedImages: 1,
      imageOmission: 'model',
    },
  })
  for (const call of result.calls) {
    const text = call.messages[0].content[0].text
    assert.match(text, /此条用户消息含 1 张历史图片；因当前术语化模型不支持或未确认支持图片未附带/)
    assert.doesNotMatch(text, /没有可显示的文字或图片/)
    assert.match(text, /截图显示蓝鲸计划验收页面/)
  }
})

test('provider image-budget rejection retries without history images while keeping draft images', async () => {
  const historyImage = imageRef('history-provider-image', 120)
  const sessionMessages = [
    { role: 'user', content: [{ type: 'text', text: '这张截图是蓝鲸计划的验收页面。' }, { type: 'image', attachment: historyImage }] },
    { role: 'assistant', content: [{ type: 'text', text: '已记录蓝鲸计划验收页面。' }] },
  ]
  const rejectHistoryImage = (request) => (request.messages[0].content.some(
    (part) => part?.attachment?.attachmentId === historyImage.attachmentId,
  ) ? { code: 'IMAGE_OFFLOAD_REQUIRED', message: 'provider image budget' } : undefined)

  const historyOnly = await runPipeline({ text: draft, sessionId: 'session-fallback' }, {
    sessions: { 'session-fallback': { deriveMessages: () => sessionMessages } },
    finishFailure: rejectHistoryImage,
  })
  assert.equal(historyOnly.status, 200)
  assert.deepEqual(historyOnly.events.map((event) => event.type), ['context', 'phase', 'context', 'phase', 'result'])
  assert.equal(historyOnly.events[0].history.images, 1)
  assert.equal(historyOnly.events[0].history.omittedImages, 0)
  assert.deepEqual(historyOnly.events[2], {
    type: 'context',
    history: {
      messages: 2,
      images: 0,
      recentTurns: 1,
      relevantTurns: 0,
      summary: 0,
      omittedImages: 1,
      imageOmission: 'provider',
    },
  })
  assert.equal(historyOnly.calls.length, 3)
  assert.equal(historyOnly.calls[0].messages[0].content.length, 2)
  for (const call of historyOnly.calls.slice(1)) {
    assert.equal(call.messages[0].content.length, 1)
    assert.match(call.messages[0].content[0].text, /当前模型或提供方的图片限制未附带/)
  }

  const png = { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=', name: 'draft.png' }
  const withDraft = await runPipeline({ text: draft, images: [png], sessionId: 'session-fallback-draft' }, {
    sessions: { 'session-fallback-draft': { deriveMessages: () => sessionMessages } },
    finishFailure: rejectHistoryImage,
  })
  assert.equal(withDraft.status, 200)
  assert.deepEqual(withDraft.events.map((event) => event.type), ['context', 'phase', 'context', 'phase', 'result'])
  assert.equal(withDraft.admitted.length, 1)
  assert.equal(withDraft.calls.at(0).messages[0].content.length, 3)
  for (const call of withDraft.calls.slice(1)) {
    assert.equal(call.messages[0].content.length, 2)
    assert.equal(call.messages[0].content[0].attachment.attachmentId, 'sha256:draft-0')
  }

  const draftStillTooLarge = await runPipeline({ text: draft, images: [png], sessionId: 'session-fallback-error' }, {
    sessions: { 'session-fallback-error': { deriveMessages: () => sessionMessages } },
    finishFailure: (request) => (request.messages[0].content.some((part) => part?.type === 'image')
      ? { code: 'IMAGE_OFFLOAD_REQUIRED', message: 'provider image budget' }
      : undefined),
  })
  assert.deepEqual(draftStillTooLarge.events.map((event) => event.type), ['context', 'phase', 'context', 'error'])
  assert.match(draftStillTooLarge.events.at(-1).message, /当前草稿的图片超出当前模型的单次请求图片预算/)
  assert.doesNotMatch(draftStillTooLarge.events.at(-1).message, /相关历史消息中的图片/)
})

test('a provider image-budget rejection in the sharpen stage retries that stage with text history', async () => {
  const historyImage = imageRef('sharpen-history-image', 120)
  const sessionMessages = [
    { role: 'user', content: [{ type: 'text', text: '蓝鲸计划参考图对应的验收标准。' }, { type: 'image', attachment: historyImage }] },
    { role: 'assistant', content: [{ type: 'text', text: '已记录验收标准。' }] },
  ]
  const result = await runPipeline({ text: draft, sessionId: 'session-sharpen-fallback' }, {
    sessions: { 'session-sharpen-fallback': { deriveMessages: () => sessionMessages } },
    finishFailure: (request) => {
      const isReframe = request.system.includes('第一阶段 reframe')
      const hasHistoryImage = request.messages[0].content.some(
        (part) => part?.attachment?.attachmentId === historyImage.attachmentId,
      )
      return !isReframe && hasHistoryImage
        ? { code: 'IMAGE_OFFLOAD_REQUIRED', message: 'provider image budget' }
        : undefined
    },
  })
  assert.deepEqual(result.events.map((event) => event.type), ['context', 'phase', 'phase', 'context', 'result'])
  assert.equal(result.events[0].history.images, 1)
  assert.equal(result.events[3].history.images, 0)
  assert.equal(result.events[3].history.omittedImages, 1)
  assert.equal(result.events[3].history.imageOmission, 'provider')
  assert.equal(result.calls.length, 3)
  assert.equal(result.calls[0].messages[0].content.length, 2)
  assert.equal(result.calls[1].messages[0].content.length, 2)
  assert.equal(result.calls[2].messages[0].content.length, 1)
  assert.match(result.calls[2].messages[0].content[0].text, /当前模型或提供方的图片限制未附带/)
})
