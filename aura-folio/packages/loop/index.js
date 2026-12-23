/**
 * AuraFolio loop — session-scoped `/loop`, ported from Claude Code's semantics.
 *
 * One task = "re-run this prompt in this session, at this interval, while the
 * session is open". The prompt is delivered as a user-role message between turns
 * (never mid-response), so permissions and approvals follow the session's normal
 * rules — but its source is `schedule`, the same MessageSource kind the official
 * dsh-schedule uses, never the direct-human `user` source.
 *
 * Host-contract rules this file obeys (learned from dsh-long-crusade and
 * dsh-goal-round-driver):
 *   - a profile-linked bundle has no node_modules of its own, so ONLY Node
 *     built-ins are imported; Host contracts arrive through `ctx` services;
 *   - `Agent.followup()` takes a user-role message, which is
 *     `{id, role, content, source}` frozen (dsh-llm's `createUserMessage` is that
 *     plus a fresh uuid). User-role messages may carry any producer's source kind;
 *     `schedule` is merge-extensible and already handled by official clients.
 *
 * Spec: docs/LOOP-SPEC.md. There is deliberately NO on/off switch: a loop exists
 * because someone asked for one and stops because someone stopped it. An idle
 * plugin with no tasks costs one timer tick and does nothing.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'aurafolio-loop'
export const inject = ['agents', 'commands', 'tools']

/** Claude Code's floor: cron granularity is one minute. */
export const MIN_INTERVAL_MS = 60_000
export const MAX_TASKS_PER_SESSION = 50
/** A forgotten repeat expires after 30 days (Claude Code's rule). */
export const EXPIRE_MS = 30 * 24 * 60 * 60 * 1000
const TICK_MS = 1000

const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }

/** Claude Code's built-in maintenance prompt, in the documented order. */
export const MAINTENANCE_PROMPT = [
  '这是一次例行维护。按顺序处理，能做的直接做，做完用一两句汇报：',
  '1. 继续当前对话里任何未完成的工作；',
  '2. 处理当前分支的 Pull Request：评审意见、失败的 CI、合并冲突；',
  '3. 在没有其他待办时做清理：查找 bug、简化代码。',
  '推送或删除任何东西之前，按本会话既定的权限与审批规则走。',
].join('\n')

/** `loop.md` 超过这个字节数就截断（Claude Code 的 25,000 字节上限）。 */
export const LOOP_MD_MAX_BYTES = 25_000
/** 动态间隔的合法范围（Claude Code：1 分钟到 1 小时）。 */
export const DYNAMIC_MIN_MS = 60_000
export const DYNAMIC_MAX_MS = 3_600_000

/** Clamp one model-chosen delay into the documented window. */
export function clampDelay(seconds) {
  const ms = Math.round(Number(seconds) * 1000)
  if (!Number.isFinite(ms)) return DYNAMIC_MIN_MS
  return Math.min(DYNAMIC_MAX_MS, Math.max(DYNAMIC_MIN_MS, ms))
}
const UNIT_WORDS = { second: 's', minute: 'm', hour: 'h', day: 'd' }

/**
 * Parse the interval out of `/loop 5m do X` or `/loop do X every 2 hours`.
 *
 * Seconds round UP to the one-minute floor; anything with a sub-minute oddity is
 * reported back with the value actually used, never silently changed.
 *
 * @param {string} raw
 * @returns {{ ms: number, note: string, rest: string } | null}
 */
export function parseInterval(raw) {
  const input = String(raw || '')
  const lead = input.match(/^\s*(\d+(?:\.\d+)?)\s*(s|m|h|d)\b/i)
  if (lead) {
    return withUnit(Number(lead[1]), lead[2].toLowerCase(), input.slice(lead[0].length), lead[0].trim())
  }
  const trail = input.match(/\bevery\s+(\d+)\s+(second|minute|hour|day)s?\b/i)
  if (trail) {
    const unit = UNIT_WORDS[trail[2].toLowerCase()]
    const rest = (input.slice(0, trail.index) + input.slice(trail.index + trail[0].length)).replace(/\s{2,}/g, ' ').trim()
    return withUnit(Number(trail[1]), unit, rest, trail[0].trim())
  }
  return null
}

function withUnit(value, unit, rest, spoken) {
  const factor = UNIT_MS[unit]
  if (!Number.isFinite(value) || value <= 0 || factor === undefined) return null
  const wanted = Math.round(value * factor)
  const ms = Math.max(MIN_INTERVAL_MS, Math.round(wanted / 60_000) * 60_000)
  const note = ms === wanted ? '' : `你给的是 ${spoken}，实际按 ${formatInterval(ms)} 运行（cron 粒度 1 分钟）`
  return { ms, note, rest: String(rest || '').trim() }
}

/**
 * Which prompt one iteration runs, as data: an explicit prompt wins, then the
 * project's `loop.md`, then the user's, then the built-in maintenance prompt.
 * Read every iteration so editing `loop.md` applies to the next run.
 *
 * @param {string} explicit  the prompt the task was created with ('' when omitted)
 * @param {Array<{scope: string, path: string, text: string}>} docs  loop.md candidates, project first
 * @returns {{ text: string, source: 'prompt'|'loop.md'|'maintenance' }}
 */
export function resolvePrompt(explicit, docs) {
  const own = String(explicit || '').trim()
  if (own !== '') return { text: own, source: 'prompt' }
  for (const doc of Array.isArray(docs) ? docs : []) {
    const text = String((doc && doc.text) || '').trim()
    if (text === '') continue
    const bytes = Buffer.byteLength(text, 'utf8')
    const clipped = bytes > LOOP_MD_MAX_BYTES ? Buffer.from(text, 'utf8').subarray(0, LOOP_MD_MAX_BYTES).toString('utf8') : text
    return { text: clipped, source: 'loop.md' }
  }
  return { text: MAINTENANCE_PROMPT, source: 'maintenance' }
}

/** `90_000` → `1m30s`, for receipts. */
export function formatInterval(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0) / 1000)
  if (total < 60) return total + 's'
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes < 60) return seconds === 0 ? minutes + 'm' : minutes + 'm' + seconds + 's'
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? hours + 'h' : hours + 'h' + rest + 'm'
}

/**
 * What this tick should do for one task, as data. Pure, so the coalescing and
 * expiry rules are testable without a Host.
 *
 * @param {{ nextRunAt: number, expiresAt: number, pending: boolean, paused?: boolean }} task
 * @param {number} now
 * @param {'idle'|'busy'|'missing'} agentState
 * @returns {{ action: 'inject'|'wait'|'drop'|'none', reason?: string }}
 */
export function planTick(task, now, agentState) {
  if (!task) return { action: 'none' }
  // Paused tasks are inert: not even a missing session may drop them. They are
  // deliberately checked before every other rule.
  if (task.paused === true) return { action: 'none' }
  if (agentState === 'missing') return { action: 'drop', reason: '会话已不在' }
  if (now < task.nextRunAt && !task.pending) return { action: 'none' }
  // Busy means the current turn owns the session: wait for its end, then deliver
  // once. Missed intervals never stack — the next run is rescheduled from delivery.
  if (agentState === 'busy') return { action: 'wait', reason: '回合进行中，结束后补一次' }
  return { action: 'inject' }
}

/**
 * One frozen user-role message, shaped like dsh-llm's createUserMessage.
 * `schedule` is the official MessageSource kind for scheduled followups; it is
 * not direct human input (`kind: 'user'`).
 */
function userMessage(text) {
  const message = {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: String(text) }],
    source: { kind: 'schedule' },
  }
  return Object.freeze(message)
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (_missingOrBroken) {
    return fallback
  }
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(value), 'utf8')
    fs.renameSync(tmp, file)
  } catch (_unwritable) {
    /* a Host without a writable home still runs: tasks are then memory-only */
  }
}

/** `dsh` → the Host context. `env` carries DSH_HOME so the switch file is shared. */
export function apply(ctx, config = {}) {
  const home =
    String(process.env.DSH_HOME || config.home || '').trim() ||
    path.join(os.homedir(), '.dsh')
  const dir = home ? path.join(home, 'aurafolio') : ''
  const tasksFile = dir ? path.join(dir, 'loop-tasks.json') : ''

  // No on/off switch, by design: there is nothing to switch. A loop is a task the
  // person asked for; not asking for one is the "off" state, and the scheduler
  // finds nothing to do.
  const tasks = new Map()
  const load = () => {
    const raw = tasksFile ? readJson(tasksFile, []) : []
    for (const item of Array.isArray(raw) ? raw : []) {
      const id = String(item && item.id ? item.id : '')
      const sessionId = String(item && item.sessionId ? item.sessionId : '')
      if (id === '' || sessionId === '') continue
      const paused = item.paused === true
      tasks.set(id, {
        id,
        sessionId,
        prompt: String(item.prompt || ''),
        dynamic: item.dynamic === true,
        cwd: String(item.cwd || ''),
        intervalMs: Math.max(MIN_INTERVAL_MS, Number(item.intervalMs) || MIN_INTERVAL_MS),
        note: String(item.note || ''),
        nextRunAt: Number(item.nextRunAt) || Date.now(),
        createdAt: Number(item.createdAt) || Date.now(),
        expiresAt: Number(item.expiresAt) || Date.now() + EXPIRE_MS,
        runs: Number(item.runs) || 0,
        paused,
        pausedAt: paused ? Number(item.pausedAt) || 0 : 0,
        pending: false,
        awaitingDelay: !paused && item.dynamic === true && item.awaitingDelay === true,
        lastWaitReason: '',
        lastDelayReason: String(item.lastDelayReason || ''),
      })
    }
  }
  const save = () => {
    if (!tasksFile) return
    writeJson(
      tasksFile,
      Array.from(tasks.values()).map((task) => ({
        id: task.id,
        sessionId: task.sessionId,
        prompt: task.prompt,
        dynamic: task.dynamic,
        cwd: task.cwd,
        intervalMs: task.intervalMs,
        note: task.note,
        nextRunAt: task.nextRunAt,
        createdAt: task.createdAt,
        expiresAt: task.expiresAt,
        runs: task.runs,
        paused: task.paused,
        pausedAt: task.pausedAt,
        awaitingDelay: task.awaitingDelay,
        lastDelayReason: task.lastDelayReason,
      })),
    )
  }

  load()

  const agentStateOf = (sessionId) => {
    const agent = ctx.agents && typeof ctx.agents.get === 'function' ? ctx.agents.get(sessionId) : undefined
    if (!agent) return 'missing'
    return agent.status === 'idle' ? 'idle' : 'busy'
  }

  /** loop.md candidates for one task: project first, then the user-level file. */
  const docsFor = (task) => {
    const out = []
    if (task.cwd) {
      const file = path.join(task.cwd, '.aurafolio', 'loop.md')
      try {
        out.push({ scope: 'project', path: file, text: fs.readFileSync(file, 'utf8') })
      } catch (_missingProject) {}
    }
    if (dir) {
      const file = path.join(dir, 'loop.md')
      try {
        out.push({ scope: 'user', path: file, text: fs.readFileSync(file, 'utf8') })
      } catch (_missingUser) {}
    }
    return out
  }

  const delayInstruction =
    '\n\n—— 这是动态循环：本轮结束前，调用 loop_delay(seconds, reason) 给下一轮一个延迟（60–3600 秒）与理由。'

  const describe = (task) => {
    const timing = task.paused
      ? `已暂停（/loop resume ${task.id} 恢复）`
      : `下次 ${new Date(task.nextRunAt).toLocaleTimeString('zh-CN', { hour12: false })}` +
        (task.awaitingDelay ? '（等本轮给延迟）' : '') +
        (task.pending ? '（等待回合结束）' : '')
    return (
      `${task.id} · ` +
      (task.dynamic ? '动态间隔' : '每 ' + formatInterval(task.intervalMs)) +
      ` · 已跑 ${task.runs} 轮 · ${timing}` +
      (task.lastDelayReason ? `\n    上次延迟理由：${task.lastDelayReason}` : '')
    )
  }

  const pauseTask = (task, now) => {
    task.paused = true
    task.pausedAt = now
    task.pending = false
    task.lastWaitReason = ''
    task.awaitingDelay = false
  }

  const resumeTask = (task, now) => {
    const pausedAt = Number(task.pausedAt) || 0
    // Paused time does not count against the 30-day lifetime; the expiry clock
    // resumes where it stopped instead of expiring the task immediately.
    if (pausedAt > 0 && now > pausedAt) task.expiresAt += now - pausedAt
    task.paused = false
    task.pausedAt = 0
    task.pending = false
    task.lastWaitReason = ''
    task.awaitingDelay = false
    // Re-arm from now. Fixed tasks wait one full interval; dynamic tasks behave
    // like a fresh dynamic loop (first run after one minute, then the model chooses).
    task.nextRunAt = now + (task.dynamic ? DYNAMIC_MIN_MS : task.intervalMs)
  }

  const scheduler = setInterval(() => {
    const now = Date.now()
    let changed = false
    for (const task of Array.from(tasks.values())) {
      // Pause freezes the task: no injection, pending, expiry or missing-session drop.
      if (task.paused) continue
      if (now > task.expiresAt) {
        // Existing expiry rule: a tick past expiresAt deletes the task without
        // an extra final run. Pausing freezes this clock (see resumeTask).
        tasks.delete(task.id)
        changed = true
        continue
      }
      const decision = planTick(task, now, agentStateOf(task.sessionId))
      if (decision.action === 'drop') {
        tasks.delete(task.id)
        changed = true
        continue
      }
      if (decision.action === 'wait') {
        if (!task.pending) {
          task.pending = true
          task.lastWaitReason = decision.reason || ''
          changed = true
        }
        continue
      }
      if (decision.action !== 'inject') continue
      const agent = ctx.agents.get(task.sessionId)
      // loop.md is re-read every iteration, so an edit applies to the next run.
      const resolved = resolvePrompt(task.prompt, docsFor(task))
      const text = task.dynamic ? resolved.text + delayInstruction : resolved.text
      try {
        agent.followup(userMessage(text))
      } catch (_injectFailed) {
        continue
      }
      task.runs += 1
      task.pending = false
      if (task.dynamic) {
        // The model names the next delay; if it never calls loop_delay, the loop
        // still runs — at the documented ceiling rather than silently stopping.
        task.awaitingDelay = true
        task.nextRunAt = now + DYNAMIC_MAX_MS
      } else {
        task.nextRunAt = now + task.intervalMs
      }
      changed = true
    }
    if (changed) save()
  }, TICK_MS)

  ctx.effect(() => () => clearInterval(scheduler))

  // Dynamic intervals are the model's job: the injected prompt tells it to call
  // this tool with the next delay and why. No tool import — the registry accepts a
  // plain definition (JSON Schema + render), and `exec.agent` is the caller.
  ctx.tools.register({
    name: 'loop_delay',
    description: '为动态循环设定下一轮延迟（60–3600 秒）并记录理由；仅当本会话有动态循环在等延迟时可用。',
    parameters: {
      type: 'object',
      properties: {
        seconds: { type: 'integer', description: '下一轮延迟秒数（60–3600）' },
        reason: { type: 'string', description: '为什么选这个延迟' },
      },
      required: ['seconds', 'reason'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' }, next: { type: 'string' } },
        required: ['ok', 'next'],
        additionalProperties: false,
      },
      render: (_args, value) => [
        { type: 'text', text: value && value.ok ? String(value.next) : '这个会话没有在等延迟的动态循环。' },
      ],
    },
    execute: (args, exec) => {
      const agent = exec && exec.agent
      const sessionId = String((agent && (agent.id || (agent.session && agent.session.id))) || '')
      const waiting = Array.from(tasks.values()).filter(
        (task) => task.sessionId === sessionId && task.dynamic && task.awaitingDelay && !task.paused,
      )
      if (waiting.length === 0) return { ok: false, next: '' }
      const ms = clampDelay(args && args.seconds)
      const reason = String((args && args.reason) || '').slice(0, 200)
      const now = Date.now()
      for (const task of waiting) {
        task.nextRunAt = now + ms
        task.awaitingDelay = false
        task.lastDelayReason = reason
      }
      save()
      return { ok: true, next: '下一轮 ' + formatInterval(ms) + ' 后' + (reason ? '（' + reason + '）' : '') }
    },
  })

  ctx.commands.register({
    definitionId: '@aurafolio/loop',
    name: 'loop',
    description: '会话内按间隔重复执行提示词（AuraFolio）',
    input: { hint: '[<间隔> <提示词> | pause <id|all> | resume <id|all> | stop <id|all> | list]' },
    handler: (invocation) => {
      const raw = String((invocation && invocation.rawInput) || '').trim()
      const sessionId = String((invocation && invocation.agent && invocation.agent.id) || '')
      const mine = Array.from(tasks.values()).filter((task) => task.sessionId === sessionId)

      if (raw === '') {
        return {
          kind: 'success',
          text:
            mine.length === 0
              ? '没有循环任务。用法：/loop 5m 检查部署（省略提示词则用 loop.md 或内置维护提示词）、/loop 检查部署 every 2 hours、/loop list；暂停用 /loop pause <id>'
              : ['循环任务：', ...mine.map((task) => '  ' + describe(task))].join('\n'),
        }
      }
      if (raw === 'list') {
        return { kind: 'success', text: mine.length === 0 ? '没有循环任务。' : ['循环任务：', ...mine.map((task) => '  ' + describe(task))].join('\n') }
      }
      const control = raw.match(/^(pause|resume)(?:\s+([\s\S]*))?$/i)
      if (control) {
        const action = control[1].toLowerCase()
        const target = String(control[2] || '').trim()
        if (target === '') {
          return { kind: 'error', text: `缺少任务 ID：/loop ${action} <id> 或 /loop ${action} all（仅本会话）` }
        }
        const now = Date.now()
        if (target === 'all') {
          if (mine.length === 0) return { kind: 'success', text: '本会话没有循环任务。' }
          let changedCount = 0
          for (const task of mine) {
            if (action === 'pause') {
              if (task.paused) continue
              pauseTask(task, now)
            } else {
              if (!task.paused) continue
              resumeTask(task, now)
            }
            changedCount += 1
          }
          if (changedCount > 0) save()
          const skipped = mine.length - changedCount
          return {
            kind: 'success',
            text:
              action === 'pause'
                ? `已暂停本会话的 ${changedCount} 个循环。` + (skipped > 0 ? `另 ${skipped} 个本来已暂停。` : '')
                : `已恢复本会话的 ${changedCount} 个循环。` + (skipped > 0 ? `另 ${skipped} 个本来就在运行。` : ''),
          }
        }
        const task = mine.find((item) => item.id === target)
        if (!task) {
          return {
            kind: 'error',
            text: tasks.has(target)
              ? `这个循环不属于当前会话（暂停/恢复只作用于本会话）：${target}`
              : `本会话没有这个循环：${target}`,
          }
        }
        if (action === 'pause') {
          if (task.paused) return { kind: 'success', text: `${task.id} 已经是暂停状态。` }
          pauseTask(task, now)
          save()
          return {
            kind: 'success',
            text: `已暂停 ${task.id}。暂停期间不计时、不过期、不注入；/loop resume ${task.id} 从恢复时刻重新计时。`,
          }
        }
        if (!task.paused) return { kind: 'success', text: `${task.id} 本来就在运行。` }
        resumeTask(task, now)
        save()
        return { kind: 'success', text: `已恢复 ${task.id}。${describe(task)}` }
      }
      if (/^stop\b/i.test(raw)) {
        const target = raw.slice(4).trim()
        // "stop all" is global, not per-session: the word says all. Restricting it to
        // the calling Session made it silently do nothing when the task was created
        // elsewhere, which is exactly how it "didn't take effect" once.
        if (target === '' || target === 'all') {
          const removed = tasks.size
          tasks.clear()
          save()
          return {
            kind: 'success',
            text: removed === 0 ? '没有循环任务。' : `已停止全部 ${removed} 个循环。Pending wakeup cancelled.`,
          }
        }
        const task = tasks.get(target)
        if (!task) return { kind: 'error', text: `没有这个循环：${target}` }
        tasks.delete(target)
        save()
        return { kind: 'success', text: `已停止 ${target}。Pending wakeup cancelled.` }
      }
      if (mine.length >= MAX_TASKS_PER_SESSION) {
        return { kind: 'error', text: `这个会话已经有 ${MAX_TASKS_PER_SESSION} 个循环，先停掉几个。` }
      }
      const parsed = parseInterval(raw)
      // No interval given → dynamic: the first run happens now-ish, then the model
      // names each next delay (Claude Code's "let Claude choose the interval").
      const dynamic = parsed === null
      const promptText = dynamic ? raw : parsed.rest
      const id = randomUUID().replace(/-/g, '').slice(0, 8)
      const sessionCwd = String(
        (invocation && invocation.agent && (invocation.agent.session && invocation.agent.session.header && invocation.agent.session.header.cwd)) || '',
      )
      const task = {
        id,
        sessionId,
        prompt: promptText,
        dynamic,
        cwd: sessionCwd,
        intervalMs: dynamic ? DYNAMIC_MAX_MS : parsed.ms,
        note: dynamic ? '动态间隔（每轮由模型给下一轮延迟）' : parsed.note,
        nextRunAt: Date.now() + (dynamic ? MIN_INTERVAL_MS : parsed.ms),
        createdAt: Date.now(),
        expiresAt: Date.now() + EXPIRE_MS,
        runs: 0,
        paused: false,
        pausedAt: 0,
        pending: false,
        awaitingDelay: false,
        lastWaitReason: '',
        lastDelayReason: '',
      }
      tasks.set(id, task)
      save()
      return {
        kind: 'success',
        text:
          `循环已建：${describe(task)}\n提示词：` +
          (task.prompt.trim() === ''
            ? '未指定（每轮读取项目/用户 loop.md，没有则用内置维护提示词）'
            : task.prompt.slice(0, 120)) +
          (task.note ? `\n注意：${task.note}` : ''),
      }
    },
  })
}
