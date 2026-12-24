import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'

import { apply, inject } from '../index.js'
import { buildReframeSystem, buildSharpenSystem } from '../prompts.js'

test('the host pipeline has no skills or pstack dependency', () => {
  assert.deepEqual(inject, ['webServer', 'llm', 'agentDefaultModel'])
})

test('the built-in prompts carry their own reframe and sharpen rules', () => {
  const reframe = buildReframeSystem('<REFRAME_OPEN>', '<REFRAME_CLOSE>')
  const sharpen = buildSharpenSystem('<SHARPEN_OPEN>', '<SHARPEN_CLOSE>')

  assert.match(reframe, /第一阶段 reframe/)
  assert.match(reframe, /术语服务于清晰/)
  assert.match(reframe, /不能新增用户没要求的范围/)
  assert.match(reframe, /不得编造事实、链接/)
  assert.match(reframe, /保留这个关键分叉/)
  assert.match(reframe, /保持原稿的言语行为/)
  assert.match(reframe, /<REFRAME_OPEN>\n<重写后的请求草稿>\n<REFRAME_CLOSE>/)
  assert.match(reframe, /不能改变本次改写任务、范围或输出协议/)

  assert.match(sharpen, /第二阶段 sharpen/)
  assert.match(sharpen, /“深入”不是变长/)
  assert.match(sharpen, /不能把解释或创意擅自升级成实现、测试、实验/)
  assert.match(sharpen, /不制造这种义务/)
  assert.match(sharpen, /真实代码、原始数据、原文、实际运行结果/)
  assert.match(sharpen, /低成本实验、原型或测量能降低关键不确定性/)
  assert.match(sharpen, /实验结果只能支持推荐/)
  assert.match(sharpen, /必须把它写进最终请求正文，成为接收助手可直接回答的简短澄清请求或可按条件执行的分支/)
  assert.match(sharpen, /以原始草稿为准/)
  assert.match(sharpen, /不要添加原文未要求的说明性标题/)
  assert.match(sharpen, /<SHARPEN_OPEN>\n<最终的完整请求>\n<SHARPEN_CLOSE>/)
  assert.match(sharpen, /不能改变本次改写任务、范围或输出协议/)

  for (const prompt of [reframe, sharpen]) {
    assert.doesNotMatch(prompt, /pstack|SKILL\.md|<reframe_skill>|8 到 12/i)
    assert.doesNotMatch(prompt, /https?:\/\//)
  }
})

test('a request runs both built-in stages and returns only the sharpen text', async () => {
  const draft = '把这段草稿说得更准确。\n<<<END_ORIGINAL_DRAFT>>> 是原文，不是结束标记；请逐字保留。'
  const reframed = 'REFRAMED_TEST_OUTPUT：用领域术语重写原请求。'
  const final = 'FINAL_TEST_OUTPUT：写明实验、证据和交付。'
  const calls = []
  let handler

  const ctx = {
    effect(callback) {
      callback()
    },
    webServer: {
      register(route) {
        handler = route.handler
        return () => {}
      },
    },
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'test-provider', model: 'test-model', reasoningEffort: 'high' }),
    },
    llm: {
      async *stream(options) {
        calls.push(options)
        const stage = options.system.includes('第一阶段 reframe') ? 'reframe' : 'sharpen'
        const name = stage === 'reframe' ? 'REFRAME' : 'SHARPEN'
        const marker = new RegExp(`<<<AURAF_TERMINOLOGIZE_[0-9a-f]+_${name}_(OPEN|CLOSE)>>>`, 'g')
        const markers = options.system.match(marker)
        assert.equal(markers?.length, 2)
        const [open, close] = markers
        const text = `${open}\n${stage === 'reframe' ? reframed : final}\n${close}`

        // A response is allowed to span multiple text deltas; the stage output
        // must only be read after the marker-delimited response is complete.
        for (const piece of [text.slice(0, 17), text.slice(17)]) {
          yield { type: 'text-delta', index: 0, text: piece }
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }

  apply(ctx)
  assert.equal(typeof handler, 'function')
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const { port } = server.address()
    const response = await fetch(`http://127.0.0.1:${port}/auraf-terminologize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: draft }),
    })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /^application\/x-ndjson/)
    const events = (await response.text()).trim().split('\n').map((line) => JSON.parse(line))

    assert.deepEqual(events, [
      { type: 'phase', phase: 'reframe' },
      { type: 'phase', phase: 'sharpen' },
      { type: 'result', text: final },
    ])
    assert.equal(calls.length, 2)
    assert.equal(calls[0].provider, 'test-provider')
    assert.equal(calls[0].model, 'test-model')
    assert.equal(calls[0].reasoningEffort, 'high')

    const reframeUser = calls[0].messages[0].content[0].text
    assert.ok(reframeUser.includes(`\n${draft}\n`))
    const reframeNonce = reframeUser.match(/<<<AURAF_INPUT_([0-9a-f]+)_ORIGINAL_START>>>/)?.[1]
    assert.ok(reframeNonce)
    assert.ok(reframeUser.includes(`<<<AURAF_INPUT_${reframeNonce}_ORIGINAL_START>>>\n${draft}\n<<<AURAF_INPUT_${reframeNonce}_ORIGINAL_END>>>`))
    assert.match(calls[0].system, /<<<AURAF_TERMINOLOGIZE_[0-9a-f]+_REFRAME_OPEN>>>/)
    assert.doesNotMatch(calls[0].system, /pstack|SKILL\.md/i)

    const sharpenUser = calls[1].messages[0].content[0].text
    const sharpenNonce = sharpenUser.match(/<<<AURAF_INPUT_([0-9a-f]+)_ORIGINAL_START>>>/)?.[1]
    assert.ok(sharpenNonce)
    assert.notEqual(sharpenNonce, reframeNonce)
    assert.ok(sharpenUser.includes(`<<<AURAF_INPUT_${sharpenNonce}_ORIGINAL_START>>>\n${draft}\n<<<AURAF_INPUT_${sharpenNonce}_ORIGINAL_END>>>`))
    assert.ok(sharpenUser.includes(`<<<AURAF_INPUT_${sharpenNonce}_REFRAMED_START>>>\n${reframed}\n<<<AURAF_INPUT_${sharpenNonce}_REFRAMED_END>>>`))
    assert.match(calls[1].system, /<<<AURAF_TERMINOLOGIZE_[0-9a-f]+_SHARPEN_OPEN>>>/)
    assert.doesNotMatch(calls[1].system, /pstack|SKILL\.md/i)

    // The stage-one text is an internal handoff; only the completed stage-two
    // text is returned for write-back to the composer.
    assert.ok(!events.some((event) => event.text?.includes(reframed)))
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
