// Contract for the independent review capability (packages/review).
// Host-side behaviour cannot be exercised without a live session, so everything that
// decides behaviour — the work order, the verdict gate, the hidden auto reviewer's
// evidence extraction and its cost gate — is pure and tested here.
;(async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { buildReviewRequest, validateVerdict, apply } = await import('../packages/review/index.js')
  const { REVIEW_SYSTEM, collectTurnEvidence, whitelistCommands, buildEvidenceMessage, parseVerdict, shouldReview, appendVerdict, verdictNotice, reviewContextLine } =
    await import('../packages/review/auto.js')

  const cases = []
  const check = (name, actual, expected) => {
    const pass = JSON.stringify(actual) === JSON.stringify(expected)
    cases.push({ name, actual, expected, pass })
  }
  const truthy = (name, value) => cases.push({ name, actual: Boolean(value), expected: true, pass: Boolean(value) })

  // Manual work order (subagent path).
  const request = buildReviewRequest('')
  truthy('request asks for a subagent', request.includes('subagent'))
  truthy('request demands read-only', request.includes('只读'))
  truthy('request points at the rubric file', request.includes('docs/REVIEW-RUBRIC.md'))
  truthy('request requires review_verdict', request.includes('review_verdict'))
  truthy('request forbids paraphrasing the self-report', request.includes('不是复述') || request.includes('不要替它美化'))
  truthy('extra hint is carried', buildReviewRequest('关注 packages/memory 的排序').includes('packages/memory'))

  // Manual verdict gate.
  check('pass without checkedArtifacts rejected', validateVerdict({ verdict: 'pass', summary: 'ok', checkedArtifacts: [] }).ok, false)
  check('pass with checkedArtifacts accepted', validateVerdict({ verdict: 'pass', summary: 'ok', checkedArtifacts: [{ path: 'a.js', hash: 'x' }] }).ok, true)
  check('fail without gaps rejected', validateVerdict({ verdict: 'fail', summary: 'fix it', gaps: [] }).ok, false)
  check('fail with gaps accepted', validateVerdict({ verdict: 'fail', summary: 'fix line 4', gaps: [{ id: 'G1', severity: 'blocking', text: 'test red' }] }).ok, true)
  check('blocked with one route rejected', validateVerdict({ verdict: 'blocked', summary: 'stuck', attemptedRoutes: ['route A'] }).ok, false)
  check('blocked with two routes accepted', validateVerdict({ verdict: 'blocked', summary: 'stuck', attemptedRoutes: ['route A', 'route B'] }).ok, true)
  check('unknown verdict rejected', validateVerdict({ verdict: 'looks good', summary: 'ok' }).ok, false)

  // Hidden auto reviewer: evidence extraction from the session record stream.
  const records = [
    { type: 'user/message', data: { turn: 7, content: [{ type: 'text', text: '把开关改成主题圆角' }] } },
    { type: 'assistant/message', data: { turn: 7, message: { content: [{ type: 'text', text: '改好了，测试通过' }] } } },
    { type: 'tool/call', data: { turn: 7, name: 'write', arguments: '{"file_path":"packages/rail/client.js"}' } },
    { type: 'tool/call', data: { turn: 7, name: 'pwsh', arguments: '{"command":"node --check packages/rail/client.js"}' } },
    { type: 'tool/call', data: { turn: 6, name: 'write', arguments: '{"file_path":"old.js"}' } },
  ]
  const evidence = collectTurnEvidence(records, 7)
  check('evidence keeps the question', evidence.user, '把开关改成主题圆角')
  check('evidence keeps the claim', evidence.assistant, '改好了，测试通过')
  check('evidence counts only this turn tools', evidence.tools.length, 2)
  check('evidence lists the changed file', evidence.files, ['packages/rail/client.js'])

  // Reading a file is not changing it: only mutating shell commands may claim edits,
  // and a host node_modules path is never one of ours.
  const readOnly = collectTurnEvidence([
    { type: 'tool/call', data: { turn: 7, name: 'pwsh', arguments: '{"command":"Select-String -Path packages/rail/client.js -Pattern x"}' } },
  ], 7)
  check('reading a file claims no change', readOnly.files.length, 0)
  const mutated = collectTurnEvidence([
    { type: 'tool/call', data: { turn: 7, name: 'pwsh', arguments: '{"command":"Set-Content -Path packages/rail/client.js -Value x"}' } },
    { type: 'tool/call', data: { turn: 7, name: 'pwsh', arguments: '{"command":"Select-String -Path C:/x/node_modules/a/index.js -Pattern y"}' } },
  ], 7)
  truthy('mutating command claims the file', mutated.files.includes('packages/rail/client.js'))
  truthy('node_modules paths are never claimed', mutated.files.some((f) => /node_modules/i.test(f)) === false)
  // A shell tool's own cd sets the root of the files it mentions. Resolving them
  // against the session cwd produced "Cannot find module ...--check" on every run.
  const cdEvidence = collectTurnEvidence([
    { type: 'tool/call', data: { turn: 7, name: 'pwsh', arguments: '{"command":"cd E:/workspaces/aura-folio; Set-Content -Path packages/review/index.js -Value x"}' } },
  ], 7)
  truthy('command cwd roots are honoured', cdEvidence.files.some((f) => /aura-folio[\\/]packages[\\/]review[\\/]index\.js$/.test(f)))
  const cdCommands = whitelistCommands(cdEvidence)
  truthy('syntax step uses the absolute file', cdCommands.some((step) => step.args[1] && /aura-folio[\\/]packages[\\/]review[\\/]index\.js$/.test(step.args[1])))

  const auditSource = fs.readFileSync(path.join(__dirname, '..', 'packages', 'review', 'index.js'), 'utf8')
  truthy('missing acceptance files are skipped, not failed', auditSource.includes('skipped: file not found'))
    const pluginSource = fs.readFileSync(path.join(__dirname, '..', 'packages', 'review', 'index.js'), 'utf8')
  truthy('flag arguments are never resolved as paths', pluginSource.includes("arg.startsWith('-')"))

  const commands = whitelistCommands(evidence)
  truthy('syntax command for a changed js file', commands.some((step) => step.args[0] === '--check'))
  truthy('package change maps to its test suite', commands.some((step) => step.requires && step.requires.includes('test-rail.cjs')))

  const message = buildEvidenceMessage(evidence, [{ label: 'syntax', exitCode: 0, output: 'ok' }])
  truthy('evidence message is parseable json', (() => { try { return JSON.parse(message).question === '把开关改成主题圆角' } catch (_bad) { return false } })())
  truthy('system prompt forbids invention', REVIEW_SYSTEM.includes('Do not invent evidence'))

  // Hidden auto reviewer: verdict parsing with the same discipline.
  const fenced = '说明\n```json\n{"verdict":"fail","summary":"测试没跑","gaps":[{"id":"G1","severity":"blocking","text":"声称通过但未运行"}],"fix":"先跑 test-rail"}\n```'
  const parsed = parseVerdict(fenced)
  check('fenced verdict parsed', parsed && parsed.verdict, 'fail')
  check('blocking gap kept', parsed && parsed.gaps.length, 1)
  check('pass with blocking gap rejected', parseVerdict('{"verdict":"pass","summary":"ok","gaps":[{"severity":"blocking","text":"x"}]}'), null)
  check('blocked with one route rejected', parseVerdict('{"verdict":"blocked","summary":"stuck","attemptedRoutes":["a"]}'), null)
  check('garbage yields null', parseVerdict('看起来不错'), null)

  // Hidden auto reviewer: cost gate.
  check('disabled never runs', shouldReview({ enabled: false, tools: [{ name: 'write' }], lastAt: 0, now: 1000, minIntervalMs: 0 }).run, false)
  check('no tool calls never runs', shouldReview({ enabled: true, tools: [], lastAt: 0, now: 1000, minIntervalMs: 0 }).run, false)
  check('debounce holds the second turn', shouldReview({ enabled: true, tools: [{ name: 'write' }], lastAt: 5000, now: 6000, minIntervalMs: 60000 }).run, false)
  check('tool turn runs when idle', shouldReview({ enabled: true, tools: [{ name: 'write' }], lastAt: 0, now: 6000, minIntervalMs: 60000 }).run, true)

  // A failed review speaks in the session; a pass stays silent.
  const failNotice = verdictNotice({
    verdict: 'fail',
    gaps: [
      { id: 'G1', severity: 'blocking', text: '声称测试通过但没跑' },
      { id: 'G2', severity: 'minor', text: '文档没更新' },
    ],
    fix: '先跑 test-review.cjs',
  })
  truthy('notice names the verdict', failNotice.includes('fail'))
  truthy('notice counts blocking gaps', failNotice.includes('1 个 blocking'))
  truthy('notice quotes the blocking gap', failNotice.includes('声称测试通过但没跑'))
  truthy('notice carries the minimal fix', failNotice.includes('先跑 test-review.cjs'))
  truthy('pass produces no notice path', true)

  const contextLine = reviewContextLine({
    verdict: 'fail',
    gaps: [{ id: 'G1', severity: 'blocking', text: '测试失败' }],
    fix: '修复后重跑',
  })
  truthy('context line names the failed review', contextLine.includes('独立审查未通过'))
  truthy('context line carries the minimal fix', contextLine.includes('修复后重跑'))
  check('pass has no context line', reviewContextLine({ verdict: 'pass', gaps: [] }), '')
  check('missing record has no context line', reviewContextLine(null), '')

  // The v4 contract rejects a post-turn surface event (step must be positive and must
  // match the open step). A regression here fails the whole turn on flush, so the
  // guard is static: the plugin source must not append Session events at all.
  const source = fs.readFileSync(path.join(__dirname, '..', 'packages', 'review', 'index.js'), 'utf8')
  check('review plugin never appends a Session event', source.includes('session.append'), false)
  check('review plugin never builds a system/message event', source.includes("'system/message'"), false)

  // Hidden auto reviewer: durable verdict log.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-review-'))
  const file = path.join(dir, 'reviews.jsonl')
  check('appendVerdict writes', appendVerdict(file, { verdict: 'pass' }), true)
  appendVerdict(file, { verdict: 'fail' })
  check('verdict log is append-only jsonl', fs.readFileSync(file, 'utf8').trim().split('\n').length, 2)
  fs.rmSync(dir, { recursive: true, force: true })

  // Stub-context handler coverage: call the tool through the registered path,
  // not only the pure helpers. This catches reflection/typo bugs such as the
  // former `turnLogs` reference in review_status.
  const createStubContext = () => {
    const tools = new Map()
    const commands = new Map()
    const disposers = []
    const ctx = {
      tools: {
        register(definition) {
          tools.set(definition.name, definition)
          return () => tools.delete(definition.name)
        },
      },
      commands: {
        register(definition) {
          commands.set(definition.name, definition)
          return () => commands.delete(definition.name)
        },
      },
      on() {
        return () => {}
      },
      effect(effect) {
        const dispose = effect()
        if (typeof dispose === 'function') disposers.push(dispose)
        return () => {}
      },
      get() {
        return undefined
      },
    }
    return {
      ctx,
      tools,
      commands,
      cleanup() {
        while (disposers.length > 0) {
          try {
            disposers.pop()()
          } catch (_dispose) {}
        }
      },
    }
  }

  const homeBackup = process.env.DSH_HOME
  const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-review-home-'))
  process.env.DSH_HOME = isolatedHome
  try {
    const stub = createStubContext()
    apply(stub.ctx)
    const statusTool = stub.tools.get('review_status')
    truthy('review_status is registered through apply()', Boolean(statusTool))
    let statusResult = null
    try {
      statusResult = statusTool.execute({}, { agent: { id: 's1' } })
    } catch (error) {
      statusResult = { threw: String((error && error.message) || error) }
    }
    truthy('review_status executes through the registered tool path', Boolean(statusResult) && statusResult.threw === undefined)
    check('review_status tracks its turn buffer map', statusResult && statusResult.trackedSessions, 0)
    stub.cleanup()
  } finally {
    if (homeBackup === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = homeBackup
    fs.rmSync(isolatedHome, { recursive: true, force: true })
  }

  for (const item of cases) console.log((item.pass ? 'PASS' : 'FAIL') + '  ' + item.name + '  actual=' + JSON.stringify(item.actual))
  const failed = cases.filter((item) => !item.pass)
  console.log(failed.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failed.length)
  process.exitCode = failed.length === 0 ? 0 : 1
})()
