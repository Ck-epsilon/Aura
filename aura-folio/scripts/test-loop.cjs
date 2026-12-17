// Contract for the loop capability's pure decisions (packages/loop/index.js).
//
// The Host side cannot be exercised without a restart, so everything that decides
// behaviour — interval parsing, rounding, the one-minute floor, coalescing, expiry
// — is a pure function and is tested here.
(async () => {
  const {
    parseInterval,
    formatInterval,
    planTick,
    resolvePrompt,
    clampDelay,
    MAINTENANCE_PROMPT,
    MIN_INTERVAL_MS,
    MAX_TASKS_PER_SESSION,
    EXPIRE_MS,
    DYNAMIC_MIN_MS,
    DYNAMIC_MAX_MS,
    LOOP_MD_MAX_BYTES,
    apply,
  } = await import('../packages/loop/index.js')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')

  const cases = []
  const push = (name, actual, expected) =>
    cases.push({ name, actual, expected, pass: JSON.stringify(actual) === JSON.stringify(expected) })

  // Interval parsing
  push('5m', parseInterval('5m check the deploy').ms, 5 * 60_000)
  push('5m keeps the prompt', parseInterval('5m check the deploy').rest, 'check the deploy')
  push('2h', parseInterval('2h 巡检').ms, 2 * 3_600_000)
  push('1d', parseInterval('1d 日报').ms, 86_400_000)
  push('seconds round up to the one-minute floor', parseInterval('30s check').ms, MIN_INTERVAL_MS)
  push('7m rounds to the nearest minute', parseInterval('7m check').ms, 7 * 60_000)
  push('rounding is reported, not silent', parseInterval('90s check').note.length > 0, true)
  push('trailing "every 2 hours"', parseInterval('check CI every 2 hours').ms, 2 * 3_600_000)
  push('trailing every keeps the prompt', parseInterval('check CI every 2 hours').rest, 'check CI')
  push('no interval is null', parseInterval('check the deploy'), null)
  push('zero interval is null', parseInterval('0m check'), null)

  // Formatting
  push('format 90s', formatInterval(90_000), '1m30s')
  push('format 5m', formatInterval(5 * 60_000), '5m')
  push('format 2h', formatInterval(2 * 3_600_000), '2h')

  // Which prompt runs (M2): explicit > project loop.md > user loop.md > maintenance
  push('explicit prompt wins', resolvePrompt('do X', [{ text: 'md' }]).source, 'prompt')
  push('project loop.md wins over user', resolvePrompt('', [{ text: 'project' }, { text: 'user' }]).text, 'project')
  push('blank loop.md falls through', resolvePrompt('', [{ text: '   ' }, { text: 'user' }]).text, 'user')
  push('nothing → maintenance', resolvePrompt('', []).text === MAINTENANCE_PROMPT, true)
  push(
    'loop.md is truncated at the documented ceiling',
    Buffer.byteLength(resolvePrompt('', [{ text: 'x'.repeat(LOOP_MD_MAX_BYTES + 100) }]).text, 'utf8') <= LOOP_MD_MAX_BYTES,
    true,
  )

  // Dynamic delay clamp (M2)
  push('delay below the floor clamps up', clampDelay(1), DYNAMIC_MIN_MS)
  push('delay above the ceiling clamps down', clampDelay(99_999), DYNAMIC_MAX_MS)
  push('a sane delay passes through', clampDelay(300), 5 * 60_000)
  push('garbage becomes the floor', clampDelay('nope'), DYNAMIC_MIN_MS)

  // Scheduling decisions
  const due = { nextRunAt: 1_000, expiresAt: 9_000_000, pending: false }
  push('not due yet does nothing', planTick({ ...due, nextRunAt: 9_000 }, 5_000, 'idle').action, 'none')
  push('due + idle injects', planTick(due, 5_000, 'idle').action, 'inject')
  push('due + busy waits instead of interrupting', planTick(due, 5_000, 'busy').action, 'wait')
  push('waiting again does not stack', planTick({ ...due, pending: true }, 5_000, 'busy').action, 'wait')
  push('pending delivers on idle', planTick({ ...due, pending: true }, 5_000, 'idle').action, 'inject')
  push('a vanished session is dropped', planTick(due, 5_000, 'missing').action, 'drop')
  push('limits are the documented ones', [MIN_INTERVAL_MS, MAX_TASKS_PER_SESSION, EXPIRE_MS], [60_000, 50, 30 * 86_400_000])

  // Stub-context command coverage: go through apply() and the registered /loop
  // handler. `/loop 5m` without a prompt used to throw a ReferenceError on the
  // undefined `interval` identifier before it could return its usage error.
  const homeBackup = process.env.DSH_HOME
  const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-loop-home-'))
  process.env.DSH_HOME = isolatedHome
  try {
    const tools = new Map()
    const commands = new Map()
    const disposers = []
    const ctx = {
      agents: { get: () => undefined },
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
      effect(effect) {
        const dispose = effect()
        if (typeof dispose === 'function') disposers.push(dispose)
        return () => {}
      },
    }
    apply(ctx, {})
    const loop = commands.get('loop')
    push('loop command registers through apply()', Boolean(loop), true)
    let errorResult = null
    let errorThrown = null
    try {
      errorResult = loop.handler({ rawInput: '5m', agent: { id: 'loop-test' } })
    } catch (error) {
      errorThrown = String((error && error.message) || error)
    }
    push('missing prompt after an interval returns an error, not an exception', errorThrown, null)
    push('missing prompt error names the missing prompt', errorResult && errorResult.kind, 'error')
    const created = loop.handler({ rawInput: '5m check the deploy', agent: { id: 'loop-test' } })
    push('a valid interval command still creates a loop', created && created.kind, 'success')
    while (disposers.length > 0) {
      try {
        disposers.pop()()
      } catch (_dispose) {}
    }
  } finally {
    if (homeBackup === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = homeBackup
    fs.rmSync(isolatedHome, { recursive: true, force: true })
  }

  for (const c of cases) {
    console.log((c.pass ? 'PASS' : 'FAIL') + '  ' + c.name + '  actual=' + JSON.stringify(c.actual))
  }
  const failed = cases.filter((c) => !c.pass)
  console.log(failed.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failed.length)
  process.exit(failed.length === 0 ? 0 : 1)
})()
