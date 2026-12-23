// Contract for the loop capability (packages/loop/index.js).
//
// Pure decisions (interval parsing, prompt precedence, coalescing, paused
// gating) are tested directly. Command and scheduler behaviour is exercised
// through apply() with a stub Host ctx, a fake clock and fake interval handles,
// so no live Host/profile is touched.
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
  const ok = (name, value) => push(name, Boolean(value), true)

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
  push('interval with no prompt has an empty rest', parseInterval('30m   ').rest, '')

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
  push('a paused task does nothing even when due', planTick({ ...due, paused: true }, 5_000, 'idle').action, 'none')
  push('a paused task is never made pending', planTick({ ...due, paused: true }, 5_000, 'busy').action, 'none')
  push('a paused task is not dropped with its session', planTick({ ...due, paused: true }, 5_000, 'missing').action, 'none')
  push('limits are the documented ones', [MIN_INTERVAL_MS, MAX_TASKS_PER_SESSION, EXPIRE_MS], [60_000, 50, 30 * 86_400_000])

  // ── Command-level coverage: stub ctx, fake clock, isolated DSH_HOME ─────────
  const homeBackup = process.env.DSH_HOME
  const realSetInterval = globalThis.setInterval
  const realClearInterval = globalThis.clearInterval
  const realDateNow = Date.now
  let clock = 1_700_000_000_000
  const intervals = []
  globalThis.setInterval = (fn, ms) => {
    const handle = { fn, ms, cleared: false }
    intervals.push(handle)
    return handle
  }
  globalThis.clearInterval = (handle) => {
    if (handle && typeof handle === 'object') handle.cleared = true
  }
  Date.now = () => clock

  const created = []
  const newTemp = (prefix) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    created.push(dir)
    return dir
  }
  const makeCtx = (getAgent) => {
    const tools = new Map()
    const commands = new Map()
    const disposers = []
    return {
      ctx: {
        agents: { get: getAgent },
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
      },
      tools,
      commands,
      dispose() {
        while (disposers.length > 0) {
          try {
            disposers.pop()()
          } catch (_dispose) {}
        }
      },
    }
  }

  const agents = new Map()
  const injected = []
  let active = null
  let scheduler = null
  let home = ''
  let project = ''
  const mkAgent = (id, cwd) => {
    const agent = {
      id,
      status: 'idle',
      session: { header: { cwd } },
      followup(msg) {
        injected.push({ sessionId: id, msg })
      },
    }
    agents.set(id, agent)
    return agent
  }
  const boot = (nextHome, nextProject) => {
    if (active) active.dispose()
    home = nextHome
    if (nextProject !== undefined) project = nextProject
    process.env.DSH_HOME = home
    active = makeCtx((id) => agents.get(id))
    apply(active.ctx, {})
    scheduler = intervals[intervals.length - 1]
    return active
  }
  const freshWorld = (prefix) => {
    agents.clear()
    injected.length = 0
    const h = newTemp('auraf-loop-' + prefix + '-home-')
    const p = newTemp('auraf-loop-' + prefix + '-proj-')
    const agent = mkAgent('s1', p)
    boot(h, p)
    return { home: h, project: p, agent }
  }
  const tasksFile = () => path.join(home, 'aurafolio', 'loop-tasks.json')
  const readTasks = () => {
    try {
      return JSON.parse(fs.readFileSync(tasksFile(), 'utf8'))
    } catch (_missing) {
      return []
    }
  }
  const invoke = (raw, sessionId = 's1') =>
    active.commands.get('loop').handler({
      rawInput: raw,
      agent: { id: sessionId, session: { header: { cwd: project } } },
    })
  const tick = () => scheduler.fn()
  const idOf = (result) => {
    const match = /循环已建：([0-9a-f]{8})\b/.exec((result && result.text) || '')
    return match ? match[1] : ''
  }
  const taskById = (id) => readTasks().find((task) => task.id === id)

  try {
    // Empty prompt: `/loop 30m` is accepted and keeps the existing fallbacks.
    {
      clock = 1_700_000_000_000
      const base = clock
      const w = freshWorld('create')
      const fixed = invoke('30m')
      push('fixed interval without prompt is accepted', fixed.kind, 'success')
      const fixedId = idOf(fixed)
      const fixedTask = taskById(fixedId)
      push('omitted prompt is stored as empty', fixedTask && fixedTask.prompt, '')
      push('omitted-prompt task is fixed', fixedTask && fixedTask.dynamic, false)
      push('omitted-prompt task schedules one interval out', fixedTask && fixedTask.nextRunAt, base + 30 * 60_000)
      ok('receipt explains loop.md/maintenance fallback', fixed.text.includes('loop.md') && fixed.text.includes('维护提示词'))

      const spaced = invoke('30m   ')
      push('whitespace-only prompt after an interval is accepted', spaced.kind, 'success')
      const spacedTask = taskById(idOf(spaced))
      push('whitespace-only prompt is stored as empty', spacedTask && spacedTask.prompt, '')
      push('whitespace-only prompt keeps the interval', spacedTask && spacedTask.intervalMs, 30 * 60_000)

      const everyEmpty = invoke('every 2 hours')
      push('interval without prompt via trailing every is accepted', everyEmpty.kind, 'success')
      const everyEmptyTask = taskById(idOf(everyEmpty))
      push('trailing every without prompt is empty', everyEmptyTask && everyEmptyTask.prompt, '')
      push('trailing every without prompt is fixed', everyEmptyTask && everyEmptyTask.dynamic, false)
      push('trailing every without prompt keeps 2h', everyEmptyTask && everyEmptyTask.intervalMs, 2 * 3_600_000)

      const custom = invoke('30m custom prompt')
      push('fixed custom prompt still succeeds', custom.kind, 'success')
      const customTask = taskById(idOf(custom))
      push('fixed custom prompt is preserved', customTask && customTask.prompt, 'custom prompt')
      push('fixed custom prompt stays fixed', customTask && customTask.dynamic, false)

      const dynamic = invoke('check the deploy')
      push('dynamic prompt without interval still succeeds', dynamic.kind, 'success')
      const dynamicTask = taskById(idOf(dynamic))
      push('dynamic prompt is preserved', dynamicTask && dynamicTask.prompt, 'check the deploy')
      push('dynamic task stays dynamic', dynamicTask && dynamicTask.dynamic, true)
      push('dynamic first arm is one minute', dynamicTask && dynamicTask.nextRunAt, base + DYNAMIC_MIN_MS)

      const trailing = invoke('check CI every 2 hours')
      push('trailing every with prompt still succeeds', trailing.kind, 'success')
      const trailingTask = taskById(idOf(trailing))
      push('trailing every keeps its prompt', trailingTask && trailingTask.prompt, 'check CI')
      push('trailing every stays fixed', trailingTask && trailingTask.dynamic, false)

      const beforeBlank = readTasks().length
      const blank = invoke('   \t  ')
      push('whitespace-only /loop is an empty command', blank.kind, 'success')
      push('whitespace-only /loop creates nothing', readTasks().length, beforeBlank)
      ok('whitespace-only /loop lists the existing tasks', blank.text.includes('循环任务'))

      const beforeControl = readTasks().length
      push('pause without an id is an error', invoke('pause').kind, 'error')
      push('resume without an id is an error', invoke('resume   ').kind, 'error')
      push('pause/resume without ids create nothing', readTasks().length, beforeControl)
      push('pause of an unknown id is an error', invoke('pause deadbeef').kind, 'error')
      push('resume of an unknown id is an error', invoke('resume deadbeef').kind, 'error')
      push('empty command with tasks does not create one', readTasks().length, beforeControl)
      void w
    }

    // Fallback precedence at run time + truthful provenance.
    {
      clock = 1_700_000_000_000
      const base = clock
      const w = freshWorld('fallback')
      const createdResult = invoke('30m')
      const id = idOf(createdResult)
      push('empty-prompt loop is created for fallback test', createdResult.kind, 'success')
      tick()
      push('not due yet injects nothing', injected.length, 0)
      clock = base + 30 * 60_000
      tick()
      push('empty prompt runs once at the interval', injected.length, 1)
      const message = injected[0] && injected[0].msg
      push('loop injection has role user', message && message.role, 'user')
      push('loop injection source is the supported schedule kind', message && message.source, { kind: 'schedule' })
      push('loop injection source is not direct human user', message && message.source.kind === 'user', false)
      push('loop injection is frozen', Object.isFrozen(message), true)
      push('empty prompt with no loop.md uses maintenance', message && message.content[0].text, MAINTENANCE_PROMPT)
      const afterFirst = taskById(id)
      push('fixed run reschedules from delivery', afterFirst.nextRunAt, clock + 30 * 60_000)
      push('fixed run count increments', afterFirst.runs, 1)

      const projectMd = path.join(w.project, '.aurafolio', 'loop.md')
      fs.mkdirSync(path.dirname(projectMd), { recursive: true })
      fs.writeFileSync(projectMd, 'project loop body', 'utf8')
      clock = afterFirst.nextRunAt
      tick()
      push('project loop.md is used when prompt is omitted', injected[1] && injected[1].msg.content[0].text, 'project loop body')

      const userMd = path.join(w.home, 'aurafolio', 'loop.md')
      fs.mkdirSync(path.dirname(userMd), { recursive: true })
      fs.writeFileSync(userMd, 'user loop body', 'utf8')
      fs.writeFileSync(projectMd, 'project loop body v2', 'utf8')
      clock = taskById(id).nextRunAt
      tick()
      push('project loop.md wins over user loop.md', injected[2] && injected[2].msg.content[0].text, 'project loop body v2')

      fs.rmSync(projectMd)
      clock = taskById(id).nextRunAt
      tick()
      push('user loop.md is the next fallback', injected[3] && injected[3].msg.content[0].text, 'user loop body')

      const customResult = invoke('30m explicit wins')
      const customId = idOf(customResult)
      clock = taskById(customId).nextRunAt
      tick()
      ok(
        'explicit prompt still wins over loop.md',
        injected.slice(4).some((entry) => entry.msg.content[0].text === 'explicit wins'),
      )

      fs.writeFileSync(userMd, 'x'.repeat(LOOP_MD_MAX_BYTES + 100), 'utf8')
      const beforeClip = injected.length
      clock = taskById(id).nextRunAt
      tick()
      const clipInjection = injected
        .slice(beforeClip)
        .find((entry) => entry.msg.content[0].text !== 'explicit wins')
      push(
        'loop.md is clipped at the documented ceiling at run time',
        clipInjection ? Buffer.byteLength(clipInjection.msg.content[0].text, 'utf8') : -1,
        LOOP_MD_MAX_BYTES,
      )
    }

    // Paused fixed task: persisted, inert (no pending/expiry/drop), resume re-arms.
    {
      clock = 1_700_000_000_000
      const base = clock
      const w = freshWorld('pause')
      const createdResult = invoke('30m')
      const id = idOf(createdResult)
      const initial = taskById(id)
      clock = base + 5 * 60_000
      const pauseAt = clock
      push('pause by id succeeds', invoke(`pause ${id}`).kind, 'success')
      let saved = taskById(id)
      push('paused state is persisted', saved.paused, true)
      push('pausedAt is persisted', saved.pausedAt, pauseAt)
      ok(
        'paused task keeps the read-only status consumer fields',
        ['id', 'sessionId', 'dynamic', 'intervalMs', 'nextRunAt', 'runs', 'awaitingDelay', 'prompt', 'lastDelayReason'].every(
          (key) => key in saved,
        ),
      )
      const pausedList = invoke('list')
      ok('list visibly says paused', pausedList.text.includes('已暂停'))
      push('paused list shows no misleading next-run time', pausedList.text.includes('下次'), false)
      const emptyPaused = invoke('')
      ok('empty /loop also visibly says paused', emptyPaused.text.includes('已暂停'))
      push('empty paused listing also omits next-run time', emptyPaused.text.includes('下次'), false)

      clock = base + 31 * 60_000
      w.agent.status = 'busy'
      tick()
      push('paused task never becomes pending', invoke('list').text.includes('等待回合结束'), false)

      clock = base + EXPIRE_MS + 10 * 24 * 60 * 60 * 1000
      tick()
      tick()
      push('paused task never injects', injected.length, 0)
      saved = taskById(id)
      push('paused task survives its old expiry', Boolean(saved), true)
      push('paused task remains paused past expiry', saved && saved.paused, true)

      agents.delete('s1')
      tick()
      push('paused task is not dropped for a missing session', Boolean(taskById(id)), true)

      mkAgent('s1', w.project)
      boot(w.home)
      const reloaded = taskById(id)
      push('pause state survives Host reload', reloaded && reloaded.paused, true)
      const reloadedList = invoke('list')
      ok('reloaded task still lists as paused', reloadedList.text.includes('已暂停'))
      push('reloaded paused task has no next-run label', reloadedList.text.includes('下次'), false)
      tick()
      push('reloaded paused task stays quiet', injected.length, 0)
      push('reloaded paused task is not deleted', Boolean(taskById(id)), true)

      const resumeAt = clock
      const resumeResult = invoke(`resume ${id}`)
      push('resume by id succeeds', resumeResult.kind, 'success')
      saved = taskById(id)
      push('resume clears paused', saved.paused, false)
      push('resume clears pausedAt', saved.pausedAt, 0)
      push('resume re-arms fixed task one interval from now', saved.nextRunAt, resumeAt + 30 * 60_000)
      push('pause freezes the expiry clock', saved.expiresAt, initial.expiresAt + (resumeAt - pauseAt))
      ok('resumed list shows a next run again', invoke('list').text.includes('下次'))

      const beforeResume = injected.length
      tick()
      push('resume does not inject immediately', injected.length, beforeResume)
      clock = resumeAt + 30 * 60_000 - 1
      tick()
      push('resumed fixed task waits the full interval', injected.length, beforeResume)
      clock = resumeAt + 30 * 60_000
      tick()
      push('resumed fixed task injects at its new due time', injected.length, beforeResume + 1)
      tick()
      push('a second tick does not duplicate the run', injected.length, beforeResume + 1)
      saved = taskById(id)
      push('resumed fixed task run count', saved.runs, 1)
      push('resumed fixed task reschedules from delivery', saved.nextRunAt, clock + 30 * 60_000)

      clock += 5 * 60_000
      const nextBefore = taskById(id).nextRunAt
      push('resume on a running task is success', invoke(`resume ${id}`).kind, 'success')
      push('resume on a running task does not re-arm', taskById(id).nextRunAt, nextBefore)
      push('pause on an active task succeeds', invoke(`pause ${id}`).kind, 'success')
      const pausedAtBefore = taskById(id).pausedAt
      clock += 60_000
      push('pause on an already paused task is success', invoke(`pause ${id}`).kind, 'success')
      push('re-pausing does not move pausedAt', taskById(id).pausedAt, pausedAtBefore)
    }

    // Paused dynamic task, loop_delay, and dynamic resume arming.
    {
      clock = 1_700_000_000_000
      const base = clock
      freshWorld('dynamic')
      const createdResult = invoke('watch the deploy')
      const id = idOf(createdResult)
      let saved = taskById(id)
      push('dynamic task first arm is one minute', saved.nextRunAt, base + DYNAMIC_MIN_MS)
      push('dynamic task starts not awaiting a delay', saved.awaitingDelay, false)

      clock = base + DYNAMIC_MIN_MS
      tick()
      push('dynamic task injects once', injected.length, 1)
      const firstText = injected[0].msg.content[0].text
      ok('dynamic injection includes the prompt', firstText.startsWith('watch the deploy'))
      ok('dynamic injection includes the delay instruction', firstText.includes('loop_delay'))
      saved = taskById(id)
      push('dynamic run awaits a model delay', saved.awaitingDelay, true)
      push('dynamic run arms the ceiling while awaiting a delay', saved.nextRunAt, clock + DYNAMIC_MAX_MS)
      push('dynamic run count increments', saved.runs, 1)

      clock += 1000
      const pauseAt = clock
      invoke(`pause ${id}`)
      saved = taskById(id)
      push('pausing a dynamic task clears awaitingDelay', saved.awaitingDelay, false)
      push('dynamic pause is persisted', saved.paused, true)
      const ceilingBefore = saved.nextRunAt
      const delayWhilePaused = active.tools.get('loop_delay').execute({ seconds: 420, reason: 'stale' }, { agent: { id: 's1' } })
      push('loop_delay ignores paused dynamic tasks', delayWhilePaused.ok, false)
      push('loop_delay cannot move a paused task', taskById(id).nextRunAt, ceilingBefore)

      clock = pauseAt + EXPIRE_MS + 60_000
      tick()
      push('paused dynamic task does not inject', injected.length, 1)
      push('paused dynamic task stays persisted', Boolean(taskById(id)), true)

      const resumeAt = clock
      push('resuming a dynamic task succeeds', invoke(`resume ${id}`).kind, 'success')
      saved = taskById(id)
      push('dynamic resume re-arms at one minute from now', saved.nextRunAt, resumeAt + DYNAMIC_MIN_MS)
      push('dynamic resume clears awaitingDelay', saved.awaitingDelay, false)
      push('dynamic resume clears paused', saved.paused, false)
      tick()
      push('dynamic resume does not run immediately', injected.length, 1)
      clock = resumeAt + DYNAMIC_MIN_MS
      tick()
      push('resumed dynamic task runs at its new first arm', injected.length, 2)
      saved = taskById(id)
      push('resumed dynamic run awaits its next delay', saved.awaitingDelay, true)
      push('resumed dynamic run count increments', saved.runs, 2)

      const delayNow = clock
      const delayOk = active.tools.get('loop_delay').execute({ seconds: 300, reason: 'watch again' }, { agent: { id: 's1' } })
      push('loop_delay works after resume', delayOk.ok, true)
      saved = taskById(id)
      push('loop_delay stores the delay from now', saved.nextRunAt, delayNow + 5 * 60_000)
      push('loop_delay stores its reason', saved.lastDelayReason, 'watch again')
      push('loop_delay clears awaitingDelay', saved.awaitingDelay, false)
      ok('loop_delay receipt names the delay', delayOk.next.includes('5m'))

      clock = delayNow + 1000
      invoke(`pause ${id}`)
      clock = delayNow + 60 * 60_000
      const secondResumeAt = clock
      invoke(`resume ${id}`)
      saved = taskById(id)
      push('dynamic resume discards a stale chosen delay', saved.nextRunAt, secondResumeAt + DYNAMIC_MIN_MS)
      push('pause/resume preserves the last delay reason', saved.lastDelayReason, 'watch again')
    }

    // Pause clears a pending wait; busy other sessions are unaffected.
    {
      clock = 1_700_000_000_000
      const base = clock
      const w = freshWorld('busy')
      const s2 = mkAgent('s2', w.project)
      const first = invoke('30m first', 's1')
      invoke('30m second', 's2')
      const id = idOf(first)
      clock = base + 30 * 60_000
      w.agent.status = 'busy'
      s2.status = 'idle'
      tick()
      push('busy due task waits without injecting', injected.filter((entry) => entry.sessionId === 's1').length, 0)
      ok('busy due task becomes pending', invoke('list', 's1').text.includes('等待回合结束'))
      push('idle other-session task still injects', injected.filter((entry) => entry.sessionId === 's2').length, 1)
      push('pause of a pending task succeeds', invoke(`pause ${id}`, 's1').kind, 'success')
      const afterPause = invoke('list', 's1').text
      ok('pending task now shows paused', afterPause.includes('已暂停'))
      push('pausing clears the pending indicator', afterPause.includes('等待回合结束'), false)
      push('paused after pending is persisted', taskById(id).paused, true)
      w.agent.status = 'idle'
      const before = injected.length
      clock = base + 31 * 60_000
      tick()
      push('paused formerly pending task does not inject', injected.length, before)
    }

    // pause/resume are session-scoped; stop all stays global.
    {
      clock = 1_700_000_000_000
      freshWorld('scope')
      mkAgent('s2', project)
      const p1 = idOf(invoke('30m one', 's1'))
      const p2 = idOf(invoke('30m two', 's1'))
      const q1 = idOf(invoke('30m three', 's2'))
      const byId = () => Object.fromEntries(readTasks().map((task) => [task.id, task]))

      push('pause cannot touch another session task by id', invoke(`pause ${p1}`, 's2').kind, 'error')
      push('cross-session pause leaves the task running', byId()[p1].paused, false)
      push('resume cannot touch another session task by id', invoke(`resume ${q1}`, 's1').kind, 'error')

      push('pause all succeeds', invoke('pause all', 's2').kind, 'success')
      let tasks = byId()
      push('pause all pauses the calling-session task', tasks[q1].paused, true)
      push('pause all leaves other-session tasks active', tasks[p1].paused, false)

      push('session pause all succeeds', invoke('pause all', 's1').kind, 'success')
      tasks = byId()
      push('session pause all pauses its two tasks', [tasks[p1].paused, tasks[p2].paused], [true, true])
      push('session pause all leaves the other session paused only', tasks[q1].paused, true)

      const pausedAtP1 = byId()[p1].pausedAt
      clock += 60_000
      push('pause all again succeeds', invoke('pause all', 's1').kind, 'success')
      push('pause all does not move an already-paused pausedAt', byId()[p1].pausedAt, pausedAtP1)

      const resumeClock = clock
      const resumeAll = invoke('resume all', 's1')
      tasks = byId()
      push('resume all resumes only calling-session tasks', [tasks[p1].paused, tasks[p2].paused, tasks[q1].paused], [false, false, true])
      push(
        'resume all re-arms fixed tasks from now',
        [tasks[p1].nextRunAt, tasks[p2].nextRunAt],
        [resumeClock + 30 * 60_000, resumeClock + 30 * 60_000],
      )
      ok('resume all receipt names two resumed tasks', resumeAll.text.includes('2 个'))

      const beforeNext = byId()[p1].nextRunAt
      clock += 5 * 60_000
      push('resume on a running task is success', invoke(`resume ${p1}`, 's1').kind, 'success')
      push('resume on a running task does not re-arm', byId()[p1].nextRunAt, beforeNext)
      push('pause of an unknown id is an error', invoke('pause ffffffff', 's1').kind, 'error')
      push('resume of an unknown id is an error', invoke('resume ffffffff', 's1').kind, 'error')

      const stopAll = invoke('stop all', 's2')
      push('stop all still succeeds across sessions', stopAll.kind, 'success')
      push('stop all removes every task including paused ones', readTasks().length, 0)
      ok('stop all keeps its global receipt', stopAll.text.includes('已停止全部 3 个循环'))
    }
  } finally {
    if (active) active.dispose()
    Date.now = realDateNow
    globalThis.setInterval = realSetInterval
    globalThis.clearInterval = realClearInterval
    if (homeBackup === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = homeBackup
    for (const dir of created.reverse()) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch (_cleanup) {}
    }
  }

  for (const c of cases) {
    console.log((c.pass ? 'PASS' : 'FAIL') + '  ' + c.name + '  actual=' + JSON.stringify(c.actual))
  }
  const failed = cases.filter((c) => !c.pass)
  console.log(failed.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failed.length)
  process.exit(failed.length === 0 ? 0 : 1)
})()
