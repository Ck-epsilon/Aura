/* Run with Node 24: node scripts/test-handoff-auto.cjs */
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const nativeFs = require('node:fs').promises
const os = require('node:os')
const path = require('node:path')
const { Readable } = require('node:stream')
const { pathToFileURL } = require('node:url')

async function main() {
  const base = path.join(__dirname, '..', 'packages', 'handoff')
  const api = await import(pathToFileURL(path.join(base, 'api.js')).href)
  const blocks = await import(pathToFileURL(path.join(base, 'auto-block.js')).href)
  const { createAutoHandoff, buildHandoffPrompt, AUTO_MAX_HANDOFF_BYTES, visibleDialogue, transcriptText } = await import(pathToFileURL(path.join(base, 'auto.js')).href)
  const plugin = await import(pathToFileURL(path.join(base, 'index.js')).href)

  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'auraf-handoff-auto-'))
  let count = 0
  async function newRoot() {
    return fs.mkdtemp(path.join(temporary, `w${++count}-`))
  }
  const now = () => new Date('2026-12-26T06:07:08.000Z')
  let passed = 0
  async function check(name, run) {
    await run()
    passed++
    console.log('ok', passed, name)
  }

  function registryFor(root, id = 'w-test') {
    const item = { id, title: '测试项目', path: root }
    return { list: () => [item], get: (value) => value === id ? item : undefined }
  }

  function makeSession({ root, id = 'session-one', origin, delegationDepth, route } = {}) {
    const state = { events: [], messages: [] }
    const session = {
      id,
      header: { cwd: root, ...(origin ? { origin } : {}), ...(delegationDepth ? { delegationDepth } : {}) },
      state,
      get seq() { return state.events.length },
      requestHeader() { return { config: route || { provider: 'test-provider', model: 'summary-model', reasoningEffort: 'low' } } },
      deriveMessages() { return state.messages },
      readEvents(from = 0, to = state.events.length) { return Promise.resolve(state.events.slice(from, to)) },
      deriveEventMessage(event) { return event.message || null },
      append() { throw new Error('the automatic handoff must not append session events') },
    }
    session.add = (role, text, extraBlocks = [], source) => {
      const message = {
        role,
        source: source || (role === 'user' ? { kind: 'user' } : role === 'assistant' ? { kind: 'model' } : { kind: role }),
        content: [{ type: 'text', text }, ...extraBlocks],
      }
      state.messages.push(message)
      const seq = state.events.length
      state.events.push({ seq, type: role === 'user' ? 'user/message' : role === 'assistant' ? 'assistant/message' : role + '/message', data: message, message })
      return message
    }
    session.addNonMessage = (type, data = {}) => {
      const seq = state.events.length
      state.events.push({ seq, type, data })
    }
    return session
  }

  function chunksFor(text, finish = { kind: 'stop' }) {
    return [
      { type: 'text-delta', index: 0, text: text.slice(0, Math.max(1, Math.floor(text.length / 2))) },
      { type: 'text-delta', index: 0, text: text.slice(Math.max(1, Math.floor(text.length / 2))) },
      { type: 'block-end', index: 0, block: { type: 'text', text } },
      { type: 'finish', reason: finish },
    ]
  }

  function makeLlm(produce) {
    const calls = []
    return {
      calls,
      stream(options) {
        calls.push(options)
        return (async function* () {
          const produced = await produce(options, calls.length)
          for (const chunk of produced) yield chunk
        })()
      },
    }
  }

  function okLlm(value) {
    return makeLlm(async (options, call) => chunksFor(typeof value === 'function' ? await value(options, call) : value))
  }

  function invocation(session, turn, signal) {
    return { agent: { session }, turn, signal }
  }

  function request(handler, method, route, body) {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    req.method = method
    req.url = route
    req.headers = body === undefined ? {} : { 'content-type': 'application/json', 'x-auraf-handoff': '1' }
    let resolve
    const done = new Promise((yes) => { resolve = yes })
    let sent = false
    const res = {
      get headersSent() { return sent },
      setHeader() {},
      writeHead(status) { sent = true; this.status = status },
      end(buffer) {
        let json
        try { json = JSON.parse(Buffer.from(buffer).toString('utf8')) } catch (_notJson) {}
        resolve({ status: this.status, body: json })
      },
    }
    return handler(req, res).then(() => done)
  }

  try {
    await check('a verified block is replaced in place; outside bytes and a reader-edited block are preserved', async () => {
      const baseMeta = (body) => blocks.autoBlockMeta({ body, sessionId: 's', turn: 1, seq: 2, at: now() })
      const manual = '# 我的交接\n\n- 保留的手写约束\n'
      const one = blocks.applyAutoBlock(manual, '第一次自动摘要', baseMeta('第一次自动摘要'))
      assert.equal(blocks.inspectAutoBlock(one).state, 'managed')
      assert.equal(blocks.describeAutoBlock(one).state, 'managed')
      assert.ok(one.startsWith(manual + '\n'))

      const marked = one.replace('第一次自动摘要', '第一次自动摘要\n\n- 我在自动区补了一句')
      assert.equal(blocks.inspectAutoBlock(marked).state, 'invalid')
      const afterEdit = blocks.applyAutoBlock(marked, '第二份自动摘要', baseMeta('第二份自动摘要'))
      assert.match(afterEdit, /我在自动区补了一句/)
      assert.match(afterEdit, /第二份自动摘要/)
      assert.equal(blocks.inspectAutoBlock(afterEdit).body, '第二份自动摘要')
      assert.equal(afterEdit.split('<!-- aurafolio-handoff:auto:begin').length - 1, 1)
      assert.ok(afterEdit.startsWith('# 我的交接\n\n- 保留的手写约束'))

      const changedOutside = one.replace('- 保留的手写约束', '- 保留的手写约束\n- 新加的手写约束')
      const next = blocks.applyAutoBlock(changedOutside, '第二次自动摘要', baseMeta('第二次自动摘要'))
      assert.ok(next.includes('- 保留的手写约束\n- 新加的手写约束'))
      assert.match(next, /第二次自动摘要/)
      assert.equal(blocks.inspectAutoBlock(next).state, 'managed')

      const metaEdited = one.replace('"turn":1', '"turn":99')
      assert.equal(blocks.inspectAutoBlock(metaEdited).state, 'invalid')
      const afterMetaEdit = blocks.applyAutoBlock(metaEdited, '元数据被改后的新摘要', baseMeta('元数据被改后的新摘要'))
      assert.match(afterMetaEdit, /第一次自动摘要/)
      assert.match(afterMetaEdit, /元数据被改后的新摘要/)
      assert.equal(afterMetaEdit.split('<!-- aurafolio-handoff:auto:begin').length - 1, 1)
      assert.equal(blocks.inspectAutoBlock(afterMetaEdit).body, '元数据被改后的新摘要')

      const ambiguous = one + '\n<!-- aurafolio-handoff:auto:end -->\n'
      assert.throws(() => blocks.applyAutoBlock(ambiguous, '不能猜的摘要', baseMeta('不能猜的摘要')), /ambiguous or incomplete/)

      for (const whitespace of ['   ', '\t', '\uFEFF', ' \n   ', '   \n', '\n\n']) {
        const first = blocks.applyAutoBlock(whitespace, '空白旧稿后的第一份', baseMeta('空白旧稿后的第一份'))
        assert.ok(first.startsWith(whitespace), 'initialization must keep existing whitespace bytes')
        assert.equal(blocks.inspectAutoBlock(first).state, 'managed', JSON.stringify(whitespace))
        assert.equal(blocks.inspectAutoBlock(first).body, '空白旧稿后的第一份')
        const second = blocks.applyAutoBlock(first, '空白旧稿后的第二份', baseMeta('空白旧稿后的第二份'))
        assert.ok(second.startsWith(whitespace), 'replacement must keep existing whitespace bytes')
        assert.equal(blocks.inspectAutoBlock(second).state, 'managed')
        assert.equal(blocks.inspectAutoBlock(second).body, '空白旧稿后的第二份')
        assert.equal(second.split('<!-- aurafolio-handoff:auto:begin').length - 1, 1)
      }
    })

    await check('user-source prose includes official generated follow-ups by design and is labeled without claiming human authorship', async () => {
      const timelineNotice = 'Continue task tree "release" from its saved progress. Preserve other user pauses and recheck blockers.'
      const entries = visibleDialogue([
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Ship the fix.' }] },
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: timelineNotice }] },
        { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'EXCLUDED_RUNTIME_CONTEXT' }] },
        { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'Implemented.' }] },
      ])
      assert.deepEqual(entries, [
        { role: 'user', text: 'Ship the fix.' },
        { role: 'user', text: timelineNotice },
        { role: 'assistant', text: 'Implemented.' },
      ])
      const transcript = transcriptText(entries)
      assert.match(transcript, /\[用户来源\]\nContinue task tree "release"/)
      assert.equal(transcript.includes('[用户]\n'), false)
      assert.equal(transcript.includes('EXCLUDED_RUNTIME_CONTEXT'), false)
    })

    const firstRoot = await newRoot()
    const firstSession = makeSession({ root: firstRoot })
    firstSession.state.messages.push(
      { role: 'system', content: [{ type: 'text', text: 'SECRET_SYSTEM_PROMPT' }] },
      { role: 'developer', content: [{ type: 'text', text: 'SECRET_DEVELOPER_TEXT' }] },
      { role: 'tool', content: [{ type: 'text', text: 'SECRET_TOOL_OUTPUT' }] },
      { role: 'user', source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: 'SECRET_AGENT_RULES' }] },
      { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'SECRET_RUNTIME_CONTEXT' }] },
      { role: 'user', content: [{ type: 'text', text: 'SECRET_UNSOURCED_USER_TEXT' }] },
    )
    firstSession.add('user', '请把自动交接做出来，保留已有约束。')
    firstSession.add('assistant', '已经实现并运行了定向测试。', [
      { type: 'reasoning', text: 'SECRET_REASONING_BLOCK' },
      { type: 'tool-call', id: 'call-1', name: 'SECRET_TOOL_NAME', arguments: { secret: 'SECRET_TOOL_ARGUMENT' } },
    ])
    const firstBody = '# 交接\n\n## 已完成\n- 已经实现并运行定向测试。\n'
    const firstLlm = okLlm(firstBody)
    const firstAuto = createAutoHandoff({ llm: firstLlm, workspaceRegistry: registryFor(firstRoot), now })
    let firstStatus
    await check('a completed ordinary turn writes HANDOFF.md with a verified block and no session side effects', async () => {
      const before = firstSession.seq
      await firstAuto.onTurnStopping(invocation(firstSession, 1))
      assert.equal(firstSession.seq, before)
      const raw = await fs.readFile(path.join(firstRoot, 'HANDOFF.md'), 'utf8')
      const parsed = blocks.inspectAutoBlock(raw)
      assert.equal(parsed.state, 'managed')
      assert.equal(parsed.body, firstBody.trim())
      assert.equal(parsed.meta.session, 'session-one')
      assert.equal(parsed.meta.turn, 1)
      assert.equal(parsed.meta.seq, 2)
      assert.equal(parsed.meta.at, now().toISOString())
      assert.deepEqual((await fs.readdir(firstRoot)).sort(), ['HANDOFF.md'])
      assert.equal(blocks.describeAutoBlock(raw).state, 'managed')
      assert.equal(firstLlm.calls.length, 1)
      const options = firstLlm.calls[0]
      assert.equal(options.provider, 'test-provider')
      assert.equal(options.model, 'summary-model')
      assert.equal(options.reasoningEffort, 'low')
      assert.equal(options.maxTokens, 8192)
      assert.equal('tools' in options, false)
      assert.equal('sessionId' in options, false)
      assert.match(options.system, /只输出交接正文/)
      assert.match(options.system, /不要把这类通知写成用户的明确要求/)
      assert.equal(options.messages.length, 1)
      const prompt = options.messages[0].content[0].text
      assert.match(prompt, /请把自动交接做出来/)
      assert.match(prompt, /已经实现并运行了定向测试/)
      for (const secret of [
        'SECRET_SYSTEM_PROMPT', 'SECRET_DEVELOPER_TEXT', 'SECRET_TOOL_OUTPUT', 'SECRET_REASONING_BLOCK',
        'SECRET_TOOL_ARGUMENT', 'SECRET_AGENT_RULES', 'SECRET_RUNTIME_CONTEXT', 'SECRET_UNSOURCED_USER_TEXT',
      ]) {
        assert.equal(prompt.includes(secret), false, 'non-visible text leaked: ' + secret)
      }
      firstStatus = firstAuto.statusFor(firstRoot)
      assert.equal(firstStatus.state, 'updated')
      assert.equal(firstStatus.turn, 1)
    })

    await check('the next natural turn summarizes only new dialogue with the prior automatic block', async () => {
      firstSession.addNonMessage('turn/end', { turn: 1, reason: { kind: 'stop' } })
      firstSession.add('user', '第二轮才出现的新要求。')
      firstSession.add('assistant', '第二轮的新结果。')
      const secondLlm = okLlm('# 交接\n\n## 下一步\n- 完成第二轮。\n')
      const secondAuto = createAutoHandoff({ llm: secondLlm, workspaceRegistry: registryFor(firstRoot), now })
      await secondAuto.onTurnStopping(invocation(firstSession, 2))
      const raw = await fs.readFile(path.join(firstRoot, 'HANDOFF.md'), 'utf8')
      const parsed = blocks.inspectAutoBlock(raw)
      assert.equal(parsed.state, 'managed')
      assert.equal(parsed.meta.turn, 2)
      assert.equal(parsed.meta.seq, firstSession.seq)
      assert.match(parsed.body, /完成第二轮/)
      const prompt = secondLlm.calls[0].messages[0].content[0].text
      assert.match(prompt, /第二轮才出现的新要求/)
      assert.match(prompt, /第二轮的新结果/)
      assert.ok(prompt.includes('## 已完成\n- 已经实现并运行定向测试。'))
      assert.equal(prompt.includes('请把自动交接做出来'), false)
      assert.equal(prompt.includes('已经实现并运行了定向测试'), false)
    })

    await check('a different ordinary session reviews the prior block and replaces it rather than appending duplicates', async () => {
      const other = makeSession({ root: firstRoot, id: 'session-two' })
      other.add('user', '另一个会话的要求。')
      other.add('assistant', '另一个会话的结果。')
      const llm = okLlm('# 交接\n\n## 来源\n- 另一个会话。\n')
      const auto = createAutoHandoff({ llm, workspaceRegistry: registryFor(firstRoot), now })
      await auto.onTurnStopping(invocation(other, 1))
      const raw = await fs.readFile(path.join(firstRoot, 'HANDOFF.md'), 'utf8')
      assert.equal(raw.split('<!-- aurafolio-handoff:auto:begin').length - 1, 1)
      assert.equal(blocks.inspectAutoBlock(raw).meta.session, 'session-two')
      assert.match(llm.calls[0].messages[0].content[0].text, /另一个会话的要求/)
      assert.match(llm.calls[0].messages[0].content[0].text, /完成第二轮/)
    })

    const excludedRoot = await newRoot()
    await check('subagents, side conversations, delegated sessions and unregistered cwds never write or call the model', async () => {
      let llm = okLlm('SHOULD NOT BE WRITTEN')
      let auto = createAutoHandoff({ llm, workspaceRegistry: registryFor(excludedRoot), now })
      const cases = [
        makeSession({ root: excludedRoot, id: 'sub', origin: 'subagent' }),
        makeSession({ root: excludedRoot, id: 'side', origin: 'side' }),
        makeSession({ root: excludedRoot, id: 'depth', delegationDepth: 2 }),
        makeSession({ root: path.join(excludedRoot, 'somewhere-else'), id: 'outside' }),
      ]
      for (const session of cases) {
        session.add('user', 'excluded work')
        session.add('assistant', 'excluded result')
        await auto.onTurnStopping(invocation(session, 1))
      }
      assert.equal(llm.calls.length, 0)
      assert.deepEqual(await fs.readdir(excludedRoot), [])
      // A normal top-level fork (rewind or branched conversation) is still eligible.
      const fork = makeSession({ root: excludedRoot, id: 'fork', origin: 'rewind' })
      fork.add('user', 'fork work')
      fork.add('assistant', 'fork result')
      await auto.onTurnStopping(invocation(fork, 1))
      assert.equal(llm.calls.length, 1)
      assert.equal(blocks.inspectAutoBlock(await fs.readFile(path.join(excludedRoot, 'HANDOFF.md'), 'utf8')).meta.turn, 1)
    })

    await check('the official current working directory, not the immutable header, selects the handoff workspace', async () => {
      const rootA = await newRoot()
      const rootB = await newRoot()
      const outside = await newRoot()
      const itemA = { id: 'workspace-a', title: 'A', path: rootA }
      const itemB = { id: 'workspace-b', title: 'B', path: rootB }
      const registry = {
        list: () => [itemA, itemB],
        get: (id) => [itemA, itemB].find((item) => item.id === id),
      }
      const session = makeSession({ root: rootA, id: 'moved-working-directory' })
      session.add('user', '在 B 中继续的工作。')
      session.add('assistant', 'B 中的结果。')
      let directory = rootB
      let remoteHost = false
      const workingDirectory = {
        get(asked) {
          assert.equal(asked, session)
          return directory
        },
        host(asked) {
          assert.equal(asked, session)
          return remoteHost ? { id: 'remote-host', cwd: directory } : undefined
        },
      }
      const llm = okLlm('# B 的自动交接\n\n- 跟随当前工作目录。\n')
      const auto = createAutoHandoff({ llm, workspaceRegistry: registry, workingDirectory, now })
      await auto.onTurnStopping(invocation(session, 1))
      assert.deepEqual(await fs.readdir(rootA), [], 'the original header directory must not receive the draft')
      const rawB = await fs.readFile(path.join(rootB, 'HANDOFF.md'), 'utf8')
      assert.equal(blocks.inspectAutoBlock(rawB).state, 'managed')
      assert.equal(blocks.inspectAutoBlock(rawB).meta.session, 'moved-working-directory')

      directory = outside
      session.add('user', '当前目录尚未登记。')
      session.add('assistant', '不能回退到旧 header 写入。')
      await auto.onTurnStopping(invocation(session, 2))
      assert.equal(llm.calls.length, 1)
      assert.equal(blocks.inspectAutoBlock(await fs.readFile(path.join(rootB, 'HANDOFF.md'), 'utf8')).meta.turn, 1)
      assert.deepEqual(await fs.readdir(outside), [])

      directory = rootB
      remoteHost = true
      session.add('user', '相同的远端路径也不能冒充本地工作区。')
      session.add('assistant', '远端结果。')
      await auto.onTurnStopping(invocation(session, 3))
      assert.equal(llm.calls.length, 1)
      assert.equal(blocks.inspectAutoBlock(await fs.readFile(path.join(rootB, 'HANDOFF.md'), 'utf8')).meta.turn, 1)
    })

    await check('a dialogue appended after the incremental snapshot stays for the next boundary instead of being skipped', async () => {
      const root = await newRoot()
      const session = makeSession({ root, id: 'incremental-race' })
      session.add('user', '第一轮请求')
      session.add('assistant', '第一轮回答')
      const llm = okLlm((options, call) => '## 第 ' + call + ' 份交接\n\n- 仍可继续。\n')
      const auto = createAutoHandoff({ llm, workspaceRegistry: registryFor(root), now })
      await auto.onTurnStopping(invocation(session, 1))

      session.add('user', '第二轮请求')
      session.add('assistant', '第二轮回答')
      const boundary = session.seq
      const originalReadEvents = session.readEvents
      let injected = false
      session.readEvents = async (...args) => {
        const snapshot = await originalReadEvents(...args)
        if (!injected) {
          injected = true
          session.add('user', 'SNAPSHOT_RACE_MUST_NOT_BE_SKIPPED')
        }
        return snapshot
      }
      await auto.onTurnStopping(invocation(session, 2))
      const second = llm.calls[1].messages[0].content[0].text
      assert.match(second, /第二轮请求/)
      assert.match(second, /第二轮回答/)
      assert.equal(second.includes('SNAPSHOT_RACE_MUST_NOT_BE_SKIPPED'), false)
      const afterSecond = blocks.inspectAutoBlock(await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8'))
      assert.equal(afterSecond.meta.seq, boundary, 'pin the exclusive upper boundary before awaiting readEvents')
      assert.equal(session.seq, boundary + 1)

      session.add('assistant', '第三轮回答')
      await auto.onTurnStopping(invocation(session, 3))
      assert.equal(llm.calls.length, 3)
      assert.match(llm.calls[2].messages[0].content[0].text, /SNAPSHOT_RACE_MUST_NOT_BE_SKIPPED/)
      assert.match(llm.calls[2].messages[0].content[0].text, /第三轮回答/)
    })

    await check('an allowed long previous auto draft reaches the next prompt in full; long manual background is explicitly clipped', async () => {
      const root = await newRoot()
      const session = makeSession({ root, id: 'long-existing' })
      session.add('user', '第一轮请求')
      session.add('assistant', '第一轮回答')
      const middle = 'LONG_PREVIOUS_MIDDLE_UNIQUE'
      const previous = 'A'.repeat(8500) + middle + 'B'.repeat(24576 - 8500 - middle.length)
      assert.equal(Buffer.byteLength(previous), 24576)
      const meta = blocks.autoBlockMeta({ body: previous, sessionId: 'long-existing', turn: 1, seq: 2, at: now() })
      await fs.writeFile(path.join(root, 'HANDOFF.md'), blocks.applyAutoBlock('# 手写背景\n\n- 保留这一行。\n', previous, meta))

      session.add('user', '第二轮新增请求')
      session.add('assistant', '第二轮新增回答')
      const llm = okLlm('# 更新后的自动交接\n\n- 已合并新进展。\n')
      const auto = createAutoHandoff({ llm, workspaceRegistry: registryFor(root), now })
      await auto.onTurnStopping(invocation(session, 2))
      const sent = llm.calls[0].messages[0].content[0].text
      assert.ok(sent.includes(previous), 'a body allowed by the 24 KiB limit must not be shortened as the next draft')
      assert.ok(sent.includes(middle))
      assert.match(sent, /第二轮新增回答/)
      assert.equal(sent.includes('…（中间内容已省略）…'), false)
      const updatedRaw = await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8')
      const updated = blocks.inspectAutoBlock(updatedRaw)
      assert.equal(updated.state, 'managed')
      assert.equal(updated.body, '# 更新后的自动交接\n\n- 已合并新进展。')
      assert.ok(updatedRaw.includes('- 保留这一行。'))

      const manual = 'M'.repeat(5500) + 'LONG_MANUAL_MIDDLE_UNIQUE' + 'M'.repeat(1000) + 'N'.repeat(11200)
      const clipped = buildHandoffPrompt({ transcript: '[助手]\n新回答', manual })
      assert.equal(clipped.includes('LONG_MANUAL_MIDDLE_UNIQUE'), false)
      assert.match(clipped, /…（中间内容已省略）…/)
      assert.ok(clipped.includes('\n' + 'M'.repeat(4800) + '\n…（中间内容已省略）…\n' + 'N'.repeat(11200) + '\n'))
    })

    const manualRoot = await newRoot()
    await fs.writeFile(path.join(manualRoot, 'HANDOFF.md'), '# 我自己的记录\r\n\r\n- 这条一定保留。\r\n')
    const manualSession = makeSession({ root: manualRoot, id: 'manual-session' })
    manualSession.add('user', '新增工作。')
    manualSession.add('assistant', '新结果。')
    await check('first use beside a hand-written file appends without altering its text, and keeps CRLF', async () => {
      const llm = okLlm('# 自动交接\n\n- 新结果。\n')
      const auto = createAutoHandoff({ llm, workspaceRegistry: registryFor(manualRoot), now })
      await auto.onTurnStopping(invocation(manualSession, 1))
      assert.match(llm.calls[0].messages[0].content[0].text, /这条一定保留/)
      const rawBytes = await fs.readFile(path.join(manualRoot, 'HANDOFF.md'))
      const raw = rawBytes.toString('utf8')
      assert.ok(raw.startsWith('# 我自己的记录\r\n\r\n- 这条一定保留。\r\n'))
      assert.equal(raw.replace(/\r\n/g, '').includes('\n'), false)
      assert.equal(raw.replace(/\r\n/g, '').includes('\r'), false)
      const parsed = blocks.inspectAutoBlock(raw.replace(/\r\n/g, '\n'))
      assert.equal(parsed.state, 'managed')
      assert.equal(parsed.body, '# 自动交接\n\n- 新结果。')
    })

    await check('mixed existing newlines keep the prose but normalize as the shared save path documents', async () => {
      const root = await newRoot()
      const file = path.join(root, 'HANDOFF.md')
      await fs.writeFile(file, '# 手写记录\r\n第二行\n第三行\r最后一行')
      const session = makeSession({ root, id: 'mixed-eol-session' })
      session.add('user', '混合换行也保留文字。')
      session.add('assistant', '已记录。')
      const llm = okLlm('# 自动交接\n\n- 文字不丢。\n')
      const auto = createAutoHandoff({ llm, workspaceRegistry: registryFor(root), now })
      await auto.onTurnStopping(invocation(session, 1))
      const raw = await fs.readFile(file, 'utf8')
      assert.ok(raw.startsWith('# 手写记录\n第二行\n第三行\n最后一行\n\n'))
      assert.equal(raw.includes('\r'), false)
      assert.equal(blocks.inspectAutoBlock(raw).state, 'managed')
      assert.match(llm.calls[0].messages[0].content[0].text, /# 手写记录\n第二行\n第三行\n最后一行/)
    })

    await check('editing inside the automatic block keeps the edited prose and the next update appends a fresh block', async () => {
      const file = path.join(manualRoot, 'HANDOFF.md')
      const before = await fs.readFile(file, 'utf8')
      await fs.writeFile(file, before.replace('- 新结果。', '- 我修改了新结果。'))
      assert.equal(blocks.inspectAutoBlock((await fs.readFile(file, 'utf8')).replace(/\r\n/g, '\n')).state, 'invalid')
      const llm = okLlm('# 再次自动交接\n\n- 更新后的结果。\n')
      const auto = createAutoHandoff({ llm, workspaceRegistry: registryFor(manualRoot), now })
      await auto.onTurnStopping(invocation(manualSession, 2))
      const raw = await fs.readFile(file, 'utf8')
      assert.match(raw, /我修改了新结果/)
      assert.match(raw, /# 再次自动交接/)
      assert.equal(raw.split('<!-- aurafolio-handoff:auto:begin').length - 1, 1)
      assert.equal(blocks.inspectAutoBlock(raw.replace(/\r\n/g, '\n')).state, 'managed')
      assert.ok(raw.startsWith('# 我自己的记录\r\n\r\n- 这条一定保留。\r\n'))
    })

    await check('a user edit during generation wins; the automatic candidate is discarded and reported as skipped', async () => {
      const root = await newRoot()
      const file = path.join(root, 'HANDOFF.md')
      await fs.writeFile(file, '# 原稿\n')
      const session = makeSession({ root, id: 'race-session' })
      session.add('user', '会与保存发生竞争的工作。')
      session.add('assistant', '候选摘要已经准备好。')
      const llm = makeLlm(async () => {
        await fs.writeFile(file, '# 用户刚刚保存的版本\n')
        return chunksFor('# 不应覆盖的候选\n')
      })
      const auto = createAutoHandoff({ llm, workspaceRegistry: registryFor(root), now })
      await auto.onTurnStopping(invocation(session, 1))
      assert.equal(await fs.readFile(file, 'utf8'), '# 用户刚刚保存的版本\n')
      assert.equal(auto.statusFor(root).state, 'skipped')
      assert.match(auto.statusFor(root).message, /文件在自动整理期间被修改/)
    })

    await check('provider failure, bad finish, empty text and timeout leave the old file intact and never reject the turn', async () => {
      const failures = [
        { name: 'throw', llm: makeLlm(async () => { throw new Error('provider exploded') }), text: 'provider exploded' },
        { name: 'max-tokens', llm: makeLlm(async () => chunksFor('部分输出', { kind: 'max-tokens' })), text: '达到输出长度上限' },
        { name: 'empty', llm: okLlm(' \n '), text: '没有返回交接正文' },
        { name: 'after-finish', llm: makeLlm(async () => [...chunksFor('已结束的正文'), { type: 'text-delta', index: 0, text: '尾巴' }]), text: '结束标记后' },
      ]
      for (const failure of failures) {
        const root = await newRoot()
        const file = path.join(root, 'HANDOFF.md')
        await fs.writeFile(file, '# 原有内容 ' + failure.name + '\n')
        const session = makeSession({ root, id: 'failure-' + failure.name })
        session.add('user', '失败测试')
        session.add('assistant', '结果')
        const auto = createAutoHandoff({ llm: failure.llm, workspaceRegistry: registryFor(root), now })
        await assert.doesNotReject(() => auto.onTurnStopping(invocation(session, 1)))
        assert.equal(await fs.readFile(file, 'utf8'), '# 原有内容 ' + failure.name + '\n')
        assert.equal(auto.statusFor(root).state, 'failed')
        assert.match(auto.statusFor(root).message, new RegExp(failure.text))
        assert.deepEqual((await fs.readdir(root)).sort(), ['HANDOFF.md'])
      }

      const root = await newRoot()
      const file = path.join(root, 'HANDOFF.md')
      await fs.writeFile(file, '# 超时前\n')
      const session = makeSession({ root, id: 'timeout-session' })
      session.add('user', '慢请求')
      session.add('assistant', '慢结果')
      let releaseLate
      const lateGate = new Promise((resolve) => { releaseLate = resolve })
      const llm = makeLlm(async () => {
        await lateGate
        return chunksFor('# 太晚的结果\n')
      })
      const auto = createAutoHandoff({ llm, workspaceRegistry: registryFor(root), now, timeoutMs: 15 })
      const started = Date.now()
      await assert.doesNotReject(() => auto.onTurnStopping(invocation(session, 1)))
      const elapsed = Date.now() - started
      assert.ok(elapsed < 500, `timeout did not bound the turn wait: ${elapsed}ms`)
      assert.equal(await fs.readFile(file, 'utf8'), '# 超时前\n')
      assert.equal(auto.statusFor(root).state, 'failed')
      assert.match(auto.statusFor(root).message, /超时/)
      releaseLate()
      await new Promise((resolve) => setTimeout(resolve, 40))
      assert.equal(await fs.readFile(file, 'utf8'), '# 超时前\n', 'a late stream chunk must not lead to a write')
      assert.equal(llm.calls.length, 1)
    })

    await check('automatic output is limited to 24 KiB and an over-budget HANDOFF candidate is refused intact', async () => {
      const tooLongRoot = await newRoot()
      const tooLongFile = path.join(tooLongRoot, 'HANDOFF.md')
      await fs.writeFile(tooLongFile, '# 旧稿 before body cap\n')
      const tooLongSession = makeSession({ root: tooLongRoot, id: 'body-cap-session' })
      tooLongSession.add('user', '生成一份过长候选')
      tooLongSession.add('assistant', '候选已返回')
      const tooLongLlm = okLlm('x'.repeat(blocks.MAX_AUTO_BODY_BYTES + 1))
      const tooLongAuto = createAutoHandoff({ llm: tooLongLlm, workspaceRegistry: registryFor(tooLongRoot), now })
      await tooLongAuto.onTurnStopping(invocation(tooLongSession, 1))
      assert.equal(await fs.readFile(tooLongFile, 'utf8'), '# 旧稿 before body cap\n')
      assert.equal(tooLongAuto.statusFor(tooLongRoot).state, 'failed')
      assert.match(tooLongAuto.statusFor(tooLongRoot).message, /24 KiB/)

      const atCapRoot = await newRoot()
      const atCapSession = makeSession({ root: atCapRoot, id: 'body-at-cap-session' })
      atCapSession.add('user', '生成正好在上限内的候选')
      atCapSession.add('assistant', '候选已返回')
      const atCapBody = 'y'.repeat(blocks.MAX_AUTO_BODY_BYTES)
      const atCapAuto = createAutoHandoff({ llm: okLlm(atCapBody), workspaceRegistry: registryFor(atCapRoot), now })
      await atCapAuto.onTurnStopping(invocation(atCapSession, 1))
      const atCapRaw = await fs.readFile(path.join(atCapRoot, 'HANDOFF.md'), 'utf8')
      assert.ok(Buffer.byteLength(atCapRaw, 'utf8') < AUTO_MAX_HANDOFF_BYTES)
      assert.equal(blocks.inspectAutoBlock(atCapRaw).body.length, blocks.MAX_AUTO_BODY_BYTES)

      const fullRoot = await newRoot()
      const fullFile = path.join(fullRoot, 'HANDOFF.md')
      const manualPrefix = '# 接近预算的手写交接\n\n'
      const manualPadding = 'z'.repeat(AUTO_MAX_HANDOFF_BYTES - Buffer.byteLength(manualPrefix, 'utf8'))
      const original = manualPrefix + manualPadding
      await fs.writeFile(fullFile, original)
      const fullSession = makeSession({ root: fullRoot, id: 'file-cap-session' })
      fullSession.add('user', '这时不能再追加自动区块')
      fullSession.add('assistant', '候选很小但会发现总预算不够')
      const fullLlm = okLlm('# 小交接\n\n- 仍可能超过文件预算。\n')
      const fullAuto = createAutoHandoff({ llm: fullLlm, workspaceRegistry: registryFor(fullRoot), now })
      await fullAuto.onTurnStopping(invocation(fullSession, 1))
      assert.equal(await fs.readFile(fullFile, 'utf8'), original)
      assert.equal(fullAuto.statusFor(fullRoot).state, 'failed')
      assert.match(fullAuto.statusFor(fullRoot).message, /60 KiB/)
      assert.equal(fullLlm.calls.length, 1)
    })

    await check('two concurrent sessions in one workspace serialize instead of dropping the later completed turn', async () => {
      const root = await newRoot()
      const first = makeSession({ root, id: 'concurrent-first' })
      first.add('user', '并发甲的请求')
      first.add('assistant', '并发甲的结果')
      const second = makeSession({ root, id: 'concurrent-second' })
      second.add('user', '并发乙的请求')
      second.add('assistant', '并发乙的结果')
      let releaseFirst
      const firstGate = new Promise((resolve) => { releaseFirst = resolve })
      let firstStartedResolve
      const firstStarted = new Promise((resolve) => { firstStartedResolve = resolve })
      const llm = makeLlm(async (options) => {
        const prompt = options.messages[0].content[0].text
        if (prompt.includes('并发甲的请求')) {
          firstStartedResolve()
          await firstGate
          return chunksFor('# 甲交接\n\n- 先完成。\n')
        }
        assert.match(prompt, /并发乙的请求/)
        assert.match(prompt, /# 甲交接/)
        return chunksFor('# 乙交接\n\n- 后完成且不能丢。\n')
      })
      const auto = createAutoHandoff({ llm, workspaceRegistry: registryFor(root), now })
      const firstRun = auto.onTurnStopping(invocation(first, 1))
      await firstStarted
      const secondRun = auto.onTurnStopping(invocation(second, 1))
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(llm.calls.length, 1, 'the second session must wait for the workspace lane')
      releaseFirst()
      await Promise.all([firstRun, secondRun])
      assert.equal(llm.calls.length, 2, 'the queued turn must not be dropped')
      const raw = await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8')
      const parsed = blocks.inspectAutoBlock(raw)
      assert.equal(parsed.state, 'managed')
      assert.equal(parsed.meta.session, 'concurrent-second')
      assert.match(parsed.body, /后完成且不能丢/)
      assert.equal(auto.statusFor(root).state, 'updated')
    })

    await check('cancelling a queued turn returns promptly without letting a later turn bypass the active lane', async () => {
      const root = await newRoot()
      const first = makeSession({ root, id: 'queued-cancel-first' })
      first.add('user', '正在生成的前序工作。')
      first.add('assistant', '前序结果。')
      const second = makeSession({ root, id: 'queued-cancel-second' })
      second.add('user', '已排队但将取消的工作。')
      second.add('assistant', '不会被采用的结果。')
      const third = makeSession({ root, id: 'queued-cancel-third' })
      third.add('user', '后来者必须仍按顺序等待。')
      third.add('assistant', '后来者的结果。')
      let releaseFirst
      const firstGate = new Promise((resolve) => { releaseFirst = resolve })
      let firstStartedResolve
      const firstStarted = new Promise((resolve) => { firstStartedResolve = resolve })
      const llm = makeLlm(async (options) => {
        if (options.messages[0].content[0].text.includes('正在生成的前序工作')) {
          firstStartedResolve()
          await firstGate
          return chunksFor('# 被取消的前序\n\n- 不应写入。\n')
        }
        assert.match(options.messages[0].content[0].text, /后来者必须仍按顺序等待/)
        return chunksFor('# 第三轮交接\n\n- 只能在前序释放后写入。\n')
      })
      const auto = createAutoHandoff({ llm, workspaceRegistry: registryFor(root), now })
      const firstAbort = new AbortController()
      const firstRun = auto.onTurnStopping(invocation(first, 1, firstAbort.signal))
      await firstStarted
      const secondAbort = new AbortController()
      const secondRun = auto.onTurnStopping(invocation(second, 1, secondAbort.signal))
      secondAbort.abort()
      const promptlyCancelled = await Promise.race([
        secondRun.then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 250)),
      ])
      assert.equal(promptlyCancelled, true, 'a queued cancellation must not wait for the active provider call')
      assert.equal(llm.calls.length, 1)
      assert.equal(auto.statusFor(root).state, 'cancelled')

      const thirdRun = auto.onTurnStopping(invocation(third, 1))
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(llm.calls.length, 1, 'the later turn stays behind the reserved predecessor lane')
      firstAbort.abort()
      releaseFirst()
      await Promise.all([firstRun, secondRun, thirdRun])
      assert.equal(llm.calls.length, 2)
      const parsed = blocks.inspectAutoBlock(await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8'))
      assert.equal(parsed.state, 'managed')
      assert.equal(parsed.meta.session, 'queued-cancel-third')
      assert.equal(auto.statusFor(root).state, 'updated')
    })

    await check('an aborted turn is a cancellation, not a write or a provider call', async () => {
      const root = await newRoot()
      const session = makeSession({ root, id: 'cancelled-session' })
      session.add('user', '不应摘要')
      session.add('assistant', '不应写入')
      const llm = okLlm('不应调用')
      const auto = createAutoHandoff({ llm, workspaceRegistry: registryFor(root), now })
      const controller = new AbortController()
      controller.abort()
      await auto.onTurnStopping(invocation(session, 1, controller.signal))
      assert.equal(llm.calls.length, 0)
      assert.equal(auto.statusFor(root).state, 'cancelled')
      assert.deepEqual(await fs.readdir(root), [])
    })

    await check('an abort during generation or before the atomic save leaves no candidate behind', async () => {
      const root = await newRoot()
      const session = makeSession({ root, id: 'aborted-during-stream' })
      session.add('user', '生成时取消')
      session.add('assistant', '不应写入')
      const controller = new AbortController()
      const llm = makeLlm(async () => {
        controller.abort()
        return chunksFor('# 不应写入的交接\n')
      })
      const auto = createAutoHandoff({ llm, workspaceRegistry: registryFor(root), now })
      await auto.onTurnStopping(invocation(session, 1, controller.signal))
      assert.equal(llm.calls.length, 1)
      assert.equal(auto.statusFor(root).state, 'cancelled')
      assert.deepEqual(await fs.readdir(root), [])

      const stubbornRoot = await newRoot()
      const stubbornSession = makeSession({ root: stubbornRoot, id: 'stubborn-stream' })
      stubbornSession.add('user', '流忽略取消时也必须及时停')
      stubbornSession.add('assistant', '不应写入')
      const stubbornAbort = new AbortController()
      let pulled = 0
      const stubbornLlm = {
        calls: 0,
        stream() {
          this.calls++
          return {
            [Symbol.asyncIterator]() {
              return {
                next() {
                  pulled++
                  if (pulled === 1) stubbornAbort.abort()
                  if (pulled > 8) return Promise.resolve({ done: true })
                  return Promise.resolve({ done: false, value: { type: 'text-delta', index: 0, text: 'x' } })
                },
                return() { return Promise.resolve({ done: true }) },
              }
            },
          }
        },
      }
      const stubbornAuto = createAutoHandoff({ llm: stubbornLlm, workspaceRegistry: registryFor(stubbornRoot), now })
      await stubbornAuto.onTurnStopping(invocation(stubbornSession, 1, stubbornAbort.signal))
      assert.equal(stubbornLlm.calls, 1)
      assert.equal(pulled, 1, 'a stream ignoring abort must not keep yielding after cancellation')
      assert.equal(stubbornAuto.statusFor(stubbornRoot).state, 'cancelled')
      assert.deepEqual(await fs.readdir(stubbornRoot), [])

      const saveRoot = await newRoot()
      const saveFile = path.join(saveRoot, 'HANDOFF.md')
      await fs.writeFile(saveFile, '# 保存前的旧稿\n')
      const snapshot = await api.readDocument(saveRoot, 'handoff')
      const saveAbort = new AbortController()
      saveAbort.abort()
      await assert.rejects(
        api.saveDocument(saveRoot, 'handoff', { content: '# 取消的候选\n', revision: snapshot.revision }, { signal: saveAbort.signal }),
        (error) => error.code === 'AUTO_HANDOFF_CANCELLED',
      )
      assert.equal(await fs.readFile(saveFile, 'utf8'), '# 保存前的旧稿\n')
      assert.deepEqual((await fs.readdir(saveRoot)).sort(), ['HANDOFF.md'])

      const midAbort = new AbortController()
      const originalOpen = nativeFs.open
      let wroteBeforeCancel = 0
      nativeFs.open = async (...args) => {
        const handle = await originalOpen.apply(nativeFs, args)
        const writeFile = handle.writeFile.bind(handle)
        handle.writeFile = async (...writeArgs) => {
          wroteBeforeCancel++
          const written = await writeFile(...writeArgs)
          midAbort.abort()
          return written
        }
        return handle
      }
      try {
        await assert.rejects(
          api.saveDocument(saveRoot, 'handoff', { content: '# 写到一半取消的候选\n', revision: snapshot.revision }, { signal: midAbort.signal }),
          (error) => error.code === 'AUTO_HANDOFF_CANCELLED',
        )
      } finally {
        nativeFs.open = originalOpen
      }
      assert.equal(wroteBeforeCancel, 1)
      assert.equal(midAbort.signal.aborted, true)
      assert.equal(await fs.readFile(saveFile, 'utf8'), '# 保存前的旧稿\n', 'a cancellation after the temp-file write must not replace the old file')
      assert.deepEqual((await fs.readdir(saveRoot)).sort(), ['HANDOFF.md'], 'the cancelled temporary file must be removed')
    })

    await check('a session with only a default model selection can still be summarized', async () => {
      const root = await newRoot()
      const session = makeSession({ root, id: 'fallback-session' })
      session.requestHeader = () => ({ config: {} })
      session.add('user', '使用默认模型。')
      session.add('assistant', '默认模型的结果。')
      const llm = okLlm('# 默认模型交接')
      const auto = createAutoHandoff({
        llm, workspaceRegistry: registryFor(root), now,
        defaultModel: { currentSelection: () => ({ provider: 'default-provider', model: 'default-model', reasoningEffort: 'high' }) },
      })
      await auto.onTurnStopping(invocation(session, 1))
      assert.equal(llm.calls.length, 1)
      assert.equal(llm.calls[0].provider, 'default-provider')
      assert.equal(llm.calls[0].model, 'default-model')
      assert.equal(llm.calls[0].reasoningEffort, 'high')
      assert.match(await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8'), /默认模型交接/)
    })

    await check('the GET view reports managed/manual state and the last automatic run; conflicts carry fresh auto metadata', async () => {
      const root = await newRoot()
      const session = makeSession({ root, id: 'api-session' })
      session.add('user', 'API 读取测试')
      session.add('assistant', '已完成 API 读取测试。')
      const llm = okLlm('# 交接\n\n- API 读取测试通过。\n')
      const registry = registryFor(root, 'api-workspace')
      const auto = createAutoHandoff({ llm, workspaceRegistry: registry, now })
      await auto.onTurnStopping(invocation(session, 1))
      const handler = api.createHandoffHandler({ workspaceRegistry: registry, autoStatus: auto.statusFor })
      const response = await request(handler, 'GET', '/auraf-handoff/documents?workspace=api-workspace')
      assert.equal(response.status, 200)
      const handoff = response.body.documents.find((doc) => doc.key === 'handoff')
      const agents = response.body.documents.find((doc) => doc.key === 'agents')
      assert.equal(handoff.auto.state, 'managed')
      assert.equal(handoff.auto.turn, 1)
      assert.equal(handoff.auto.sessionId, 'api-session')
      assert.equal(handoff.auto.run.state, 'updated')
      assert.equal('auto' in agents, false)

      const edited = handoff.content.replace('API 读取测试通过。', '我手动改了自动摘要。')
      const saved = await request(handler, 'POST', '/auraf-handoff/save', {
        workspace: 'api-workspace', document: 'handoff', content: edited, revision: handoff.revision,
      })
      assert.equal(saved.status, 200)
      assert.equal(saved.body.document.auto.state, 'manual')
      assert.equal(saved.body.document.auto.editedAuto, true)
      await assert.rejects(
        api.saveDocument(root, 'handoff', { content: 'missing revision', revision: 'sha256:' + '0'.repeat(64) }),
        (error) => error.status === 409 && error.extra.document.auto.state === 'manual' && error.extra.document.auto.editedAuto === true,
      )
    })

    await check('the plugin registers the public turn-stopping hook and serves the same API through the Host handler', async () => {
      const root = await newRoot()
      const registry = registryFor(root, 'plugin-workspace')
      const session = makeSession({ root: path.join(root, 'header-only-directory'), id: 'plugin-session' })
      session.add('user', '通过安装入口测试。')
      session.add('assistant', '入口已写入。')
      const llm = okLlm('# 插件入口自动交接\n\n- 成功。\n')
      let listener
      let registered
      const ctx = {
        llm,
        workspaceRegistry: registry,
        webServer: { register(options) { registered = options; return () => {} } },
        on(name, callback) { assert.equal(name, 'agent/turn-stopping'); listener = callback },
        effect(callback) { return callback() },
        get(name) {
          if (name !== 'workingDirectory') return undefined
          return { get(asked) { assert.equal(asked, session); return root } }
        },
      }
      plugin.apply(ctx)
      assert.deepEqual(plugin.inject, ['webServer', 'workspaceRegistry', 'llm'])
      assert.equal(typeof listener, 'function')
      assert.equal(registered.kind, 'prefix')
      assert.equal(registered.path, '/auraf-handoff')
      await listener(invocation(session, 1))
      assert.equal(blocks.inspectAutoBlock(await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8')).state, 'managed')
      const response = await request(registered.handler, 'GET', '/auraf-handoff/documents?workspace=plugin-workspace')
      assert.equal(response.body.documents.find((doc) => doc.key === 'handoff').auto.run.state, 'updated')
    })

    await check('DSH 0.4 workspace lookup resolves by session id and its default environment directory', async () => {
      const root = await newRoot()
      const staleCwd = await newRoot()
      const session = makeSession({ root: staleCwd, id: 'v3-session' })
      session.add('user', '验证 rc.1 工作区归属。')
      session.add('assistant', '已用 resolveBySession 和 mainDirectory。')
      const llm = okLlm('# rc.1\n\n- 工作区按会话归属和默认环境目录定位。\n')
      const looks = []
      const registry = {
        resolveBySession(id) {
          looks.push(id)
          return { id: 'w3', title: 'v3 workspace', defaultEnvironmentId: 'env3' }
        },
        environments: {
          mainDirectory(id) {
            assert.equal(id, 'env3')
            return root
          },
        },
        list() { throw new Error('rc.1 must not choose the workspace by header cwd') },
      }
      const auto = createAutoHandoff({ llm, workspaceRegistry: registry, now })
      await auto.onTurnStopping(invocation(session, 1))
      assert.deepEqual(looks, ['v3-session'])
      assert.match(await fs.readFile(path.join(root, 'HANDOFF.md'), 'utf8'), /工作区按会话归属和默认环境目录定位/)
      await assert.rejects(() => fs.access(path.join(staleCwd, 'HANDOFF.md')))
    })

    console.log(`\n${passed} automatic handoff checks passed`)
  } finally {
    await fs.rm(temporary, { recursive: true, force: true })
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
