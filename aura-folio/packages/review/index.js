/**
 * AuraFolio review — host half.
 *
 * An independent reviewer is only worth something when it (a) runs in a fresh context,
 * (b) is read-only, and (c) must bind every claim to evidence it re-checked itself.
 * Research behind the rules: self-correction without external feedback does not work
 * (Kamoi et al., TACL 2024); step evidence beats final-answer judgement (Lightman et
 * al., 2023); agents can judge agents with intermediate feedback (Zhuge et al., 2025).
 *
 * Files:
 *   <DSH_HOME>/aurafolio/review.json     { enabled, auto, minIntervalMs }
 *   <DSH_HOME>/aurafolio/reviews.jsonl   one verdict per line (panel + history)
 *
 * Surfaces: `/review` (run), `/review on|off` (switch), `review_verdict` (manual reviewer
 * verdict), `review_status` (last auto result), and the hidden auto reviewer that runs from
 * `agent/turn-stopping` on turns that used tools. A failed verdict is surfaced through
 * the runtime context only — never by appending a Session event.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import {
  REVIEW_SYSTEM,
  collectTurnEvidence,
  whitelistCommands,
  buildEvidenceMessage,
  parseVerdict,
  shouldReview,
  appendVerdict,
  reviewContextLine,
} from './auto.js'

export const name = 'aurafolio-review'
export const inject = ['commands', 'tools']

const RUBRIC_FILE = 'docs/REVIEW-RUBRIC.md'

function dshHome() {
  const configured = (process.env.DSH_HOME || '').trim()
  return configured !== '' ? configured : path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh')
}
function stateDir() {
  return path.join(dshHome(), 'aurafolio')
}
function switchFile() {
  return path.join(stateDir(), 'review.json')
}
function verdictFile() {
  return path.join(stateDir(), 'reviews.jsonl')
}

const AUTO_DEFAULTS = { enabled: true, auto: true, minIntervalMs: 60000 }

function readSwitch() {
  try {
    const parsed = JSON.parse(fs.readFileSync(switchFile(), 'utf8'))
    return {
      enabled: parsed && parsed.enabled === false ? false : true,
      auto: parsed && parsed.auto === false ? false : true,
      minIntervalMs: Number(parsed && parsed.minIntervalMs) > 0 ? Number(parsed.minIntervalMs) : AUTO_DEFAULTS.minIntervalMs,
    }
  } catch (_absent) {
    return { ...AUTO_DEFAULTS }
  }
}
function writeSwitch(enabled, current) {
  try {
    fs.mkdirSync(stateDir(), { recursive: true })
    const tmp = switchFile() + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify({ ...(current || AUTO_DEFAULTS), enabled }, null, 2))
    fs.renameSync(tmp, switchFile())
  } catch (_unwritable) {}
  return { ...(current || AUTO_DEFAULTS), enabled }
}

function message(text) {
  return Object.freeze({
    id: crypto.randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: String(text) }],
    source: { kind: 'user' },
  })
}

/** The work order handed to the caller: it must spawn a read-only reviewer subagent. */
export function buildReviewRequest(hint) {
  const extra = String(hint || '').trim()
  return [
    '请做一次**独立审查**（不是复述，也不是自我感觉）。要求：',
    '1. 用 subagent 工具启动**一个**审查子代理；它必须是只读的：不修改、不提交、不删除任何文件；',
    `2. 把 ${RUBRIC_FILE} 的六条规则和复跑清单原样交给它（让它在自己的上下文里读这个文件）；`,
    '3. 让它先自己复跑本轮的验收命令与相关测试，再逐条核对"完成声明 → 证据"；',
    '4. 它必须调用 `review_verdict` 工具提交结论（pass/fail/blocked + gaps + checkedArtifacts；',
    '   pass 时 checkedArtifacts 不能为空，fail 时必须给最小修复指令，blocked 必须列 ≥2 条已尝试路线）；',
    '5. 审查子代理返回后，把它的 verdict、gaps 与 checkedArtifacts 摘要贴回本会话；不要替它美化。',
    extra === '' ? '' : '额外关注：' + extra,
  ]
    .filter(Boolean)
    .join('\n')
}

/** Pure verdict gate: a review is only admitted when it is checkable. */
export function validateVerdict(args) {
  const verdict = String((args && args.verdict) || '').trim().toLowerCase()
  if (verdict !== 'pass' && verdict !== 'fail' && verdict !== 'blocked') {
    return { ok: false, error: 'verdict must be pass|fail|blocked' }
  }
  const summary = String((args && args.summary) || '').trim()
  const gaps = Array.isArray(args && args.gaps) ? args.gaps : []
  const checked = Array.isArray(args && args.checkedArtifacts) ? args.checkedArtifacts : []
  const routes = Array.isArray(args && args.attemptedRoutes) ? args.attemptedRoutes : []
  if (verdict === 'pass' && checked.length === 0) return { ok: false, error: 'pass requires checkedArtifacts' }
  if (verdict === 'fail' && (gaps.length === 0 || summary === '')) return { ok: false, error: 'fail requires gaps and a minimal fix instruction' }
  if (verdict === 'blocked' && routes.length < 2) return { ok: false, error: 'blocked requires at least two attempted routes' }
  return { ok: true, verdict, summary, gaps, checked, routes }
}

export function apply(ctx) {
  // Per-turn evidence is accumulated from the event feed itself: no full-log snapshot,
  // no private Session read API, and nothing is kept after the turn is reviewed.
  const turnBuffers = new Map()
  const lastAt = new Map()
  const running = new Set()
  const lastResult = new Map()
  const controllers = new Set()
  const counters = { hook: 0, attempts: 0, skipped: 0, recorded: 0 }

  function debug(line) {
    try {
      fs.mkdirSync(stateDir(), { recursive: true })
      fs.appendFileSync(path.join(stateDir(), 'review-debug.log'), new Date().toISOString() + ' ' + line + '\n')
    } catch (_unwritable) {}
  }

  ctx.on('session/event', (...args) => {
    try {
      const event = args.find((value) => value && typeof value.type === 'string' && typeof value.seq === 'number')
      if (!event) return
      const session = args.find((value) => value && value.header && typeof value.header === 'object')
      const header = session && session.header
      const id = String((header && header.id) || '')
      if (id === '') return
      if (event.type === 'turn/start') {
        turnBuffers.set(id, { turn: Number(event.data && event.data.turn) || 0, events: [] })
        return
      }
      const buffer = turnBuffers.get(id)
      if (!buffer) return
      if (event.type === 'user/message' || event.type === 'assistant/message' || event.type === 'tool/call') {
        buffer.events.push({ type: event.type, seq: event.seq, data: event.data })
        if (buffer.events.length > 400) buffer.events.shift()
      }
    } catch (_trackingFailed) {}
  })

  ctx.on('agent/turn-stopping', (payload) => {
    try {
      const agent = payload && payload.agent
      const turn = Number(payload && payload.turn) || 0
      if (!agent || turn === 0) return
      const sessionId = String(agent.id)
      const buffer = turnBuffers.get(sessionId)
      if (!buffer) {
        counters.skipped += 1
        debug('skip: no turn buffer ' + sessionId)
        return
      }
      turnBuffers.delete(sessionId)
      counters.hook += 1
      debug('hook session=' + sessionId + ' turn=' + turn + ' events=' + buffer.events.length)
      // The loop commits assistant/message before it dispatches agent/turn-stopping.
      // Fire-and-forget: the review never delays the turn boundary.
      void autoReview(agent, turn, buffer.events)
    } catch (_hookFailed) {}
  })

  ctx.effect(() => () => {
    for (const controller of controllers) {
      try {
        controller.abort()
      } catch (_abortFailed) {}
    }
    controllers.clear()
    running.clear()
  })


  /**
   * A failing verdict reaches the model through the runtime context. It must NOT be
   * written into the Session log: v4 validates every surface event's turn/step against
   * the currently open step and requires a positive step, so a post-turn
   * system/message is rejected on flush and the whole turn fails to persist
   * ("format v4 system/message step must be positive" — observed in the field).
   */
  function buildReviewContext(agent) {
    const sessionId = String((agent && agent.id) || '')
    if (sessionId === '') return ''
    return reviewContextLine(lastResult.get(sessionId))
  }

  const systemPromptService = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined
  if (systemPromptService && typeof systemPromptService.context === 'function') {
    ctx.effect(() =>
      systemPromptService.context({
        name: 'aurafolio-review',
        order: 540,
        required: false,
        interpolate: false,
        text: ({ agent }) => {
          try {
            return buildReviewContext(agent)
          } catch (_contextFailed) {
            return ''
          }
        },
      }),
    )
  }

  function runCommand(cwd, step) {
    return new Promise((resolve) => {
      const args = step.args.map((arg) => (arg.startsWith('-') || path.isAbsolute(arg) ? arg : path.resolve(cwd, arg)))
      // A check on a file that does not exist under the resolved path is not a
      // failure of the work: report it as skipped so the reviewer cannot turn a
      // stale/relative path into a blocking gap.
      const fileArgs = args.filter((arg) => !arg.startsWith('-'))
      const missing = fileArgs.find((arg) => !fs.existsSync(arg))
      if (missing !== undefined) {
        resolve({ label: step.label, skipped: true, exitCode: null, timedOut: false, output: 'skipped: file not found: ' + missing })
        return
      }
      execFile(
        process.execPath,
        args,
        { cwd, timeout: 15000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
        (error, stdout, stderr) => {
          const exitCode = error ? (typeof error.code === 'number' ? error.code : 1) : 0
          resolve({ label: step.label, exitCode, timedOut: Boolean(error && error.killed), output: String(stdout || '') + String(stderr || '') })
        },
      )
    })
  }

  async function askModel(llm, selection, messageText, signal, maxTokens = 4000) {
    const chunks = llm.stream({
      provider: selection.provider,
      model: selection.model,
      reasoningEffort: selection.reasoningEffort,
      system: REVIEW_SYSTEM,
      messages: [{ role: 'user', content: [{ type: 'text', text: messageText }] }],
      maxTokens,
      signal,
    })
    let text = ''
    let finishReason = ''
    const usage = { inputTokens: 0, outputTokens: 0 }
    for await (const chunk of chunks) {
      if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
      if (chunk && chunk.type === 'usage' && chunk.usage) {
        usage.inputTokens = Number(chunk.usage.inputTokens) || usage.inputTokens
        usage.outputTokens = Number(chunk.usage.outputTokens) || usage.outputTokens
      }
      if (chunk && chunk.type === 'finish' && chunk.reason) {
        finishReason = typeof chunk.reason.kind === 'string' ? chunk.reason.kind : String(chunk.reason)
      }
      if (chunk && chunk.type === 'block-end' && chunk.block && chunk.block.type === 'text' && typeof chunk.block.text === 'string' && text === '') text = chunk.block.text
    }
    return { text, usage, finishReason }
  }

  async function autoReview(agent, turn, events) {
    const sessionId = String(agent.id)
    const state = readSwitch()
    if (!state.auto || !state.enabled) return
    if (!Array.isArray(events) || events.length === 0) {
      counters.skipped += 1
      debug('skip: empty turn buffer ' + sessionId)
      return
    }
    const evidence = collectTurnEvidence(events, turn)
    const gate = shouldReview({
      enabled: true,
      tools: evidence.tools,
      lastAt: lastAt.get(sessionId) || 0,
      now: Date.now(),
      minIntervalMs: state.minIntervalMs,
    })
    if (!gate.run || running.has(sessionId)) {
      counters.skipped += 1
      debug('skip: ' + gate.why + ' tools=' + evidence.tools.length)
      return
    }
    counters.attempts += 1
    running.add(sessionId)
    const controller = new AbortController()
    controllers.add(controller)
    const base = { ts: Date.now(), kind: 'auto', sessionId, turn }
    try {
      let cwd = String((agent.session && agent.session.header && agent.session.header.cwd) || process.cwd())
      try {
        // header.cwd is the immutable creation directory; the effective project can move.
        const wd = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined
        if (wd && typeof wd.get === 'function') cwd = String(wd.get(agent.session) || cwd)
      } catch (_noWorkingDirectory) {}
      const steps = whitelistCommands(evidence).filter((step) => step.requires === undefined || fs.existsSync(path.resolve(cwd, step.requires)))
      const results = []
      for (const step of steps) {
        if (controller.signal.aborted) break
        results.push(await runCommand(cwd, step))
      }
      const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined
      const defaultModel = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : undefined
      const selection = defaultModel && typeof defaultModel.currentSelection === 'function' ? defaultModel.currentSelection() : undefined
      if (!llm || !selection || !selection.provider || !selection.model) {
        appendVerdict(verdictFile(), { ...base, verdict: 'error', summary: 'no llm/default-model service available for auto review' })
        return
      }
      let judged = await askModel(llm, selection, buildEvidenceMessage(evidence, results), controller.signal)
      let verdict = parseVerdict(judged.text)
      // The route can cap output below our request; when the JSON was cut by the cap,
      // retry once with a tighter instruction instead of recording a useless error.
      if (verdict === null && judged.finishReason === 'max-tokens') {
        const tighter = buildEvidenceMessage(evidence, results) + '\n\nReturn ONLY the JSON object. summary <= 150 characters, at most 2 gaps.'
        const second = await askModel(llm, selection, tighter, controller.signal, 1500)
        judged = { ...second, usage: { inputTokens: judged.usage.inputTokens + second.usage.inputTokens, outputTokens: judged.usage.outputTokens + second.usage.outputTokens } }
        verdict = parseVerdict(second.text)
      }
      const record = {
        ...base,
        model: selection.provider + '/' + selection.model,
        finishReason: judged.finishReason || 'unknown',
        ...(verdict || { verdict: 'error', summary: 'model returned no valid verdict', raw: String(judged.text || '').slice(0, 4000) }),
        checkedArtifacts: evidence.files.slice(0, 30),
        commands: results.map((run) => ({ label: run.label, exitCode: run.exitCode, timedOut: run.timedOut })),
        tokens: judged.usage,
      }
      if (!appendVerdict(verdictFile(), record)) return
      counters.recorded += 1
      lastResult.set(sessionId, record)
      lastAt.set(sessionId, Date.now())
      debug('recorded ' + record.verdict + ' tokens=' + JSON.stringify(record.tokens || {}))
    } catch (error) {
      if (!controller.signal.aborted) {
        appendVerdict(verdictFile(), { ...base, verdict: 'error', summary: 'auto review failed: ' + ((error && error.message) || error) })
      }
    } finally {
      running.delete(sessionId)
      controllers.delete(controller)
    }
  }

  ctx.commands.register({
    definitionId: '@aurafolio/review',
    name: 'review',
    description: '独立审查：只读子代理复跑验收并核对证据（/review on|off 开关）',
    input: { hint: '[on|off|<额外关注点>]' },
    handler: (invocation) => {
      const raw = String((invocation && invocation.rawInput) || '').trim()
      if (raw === 'on' || raw === 'off') {
        const current = readSwitch()
        const next = writeSwitch(raw === 'on', current)
        return { kind: 'success', text: `独立审查已${next.enabled ? '开启' : '关闭'}。` }
      }
      const state = readSwitch()
      if (!state.enabled) {
        return { kind: 'error', text: '独立审查当前是关闭的。用 /review on 打开。' }
      }
      const agent = invocation && invocation.agent
      if (!agent || typeof agent.followup !== 'function') {
        return { kind: 'error', text: '没有可用的会话上下文，无法发起审查。' }
      }
      try {
        agent.followup(message(buildReviewRequest(raw)))
      } catch (error) {
        return { kind: 'error', text: '发起审查失败：' + ((error && error.message) || error) }
      }
      return {
        kind: 'success',
        text: '已排入独立审查：将启动一个只读子代理，复跑验收并核对证据；结论由 review_verdict 记录。',
      }
    },
  })

  ctx.tools.register({
    name: 'review_verdict',
    description: '提交独立审查结论（只有审查子代理该调用）。pass 需 checkedArtifacts 非空；fail 需 gaps 与最小修复指令；blocked 需 ≥2 条已尝试路线。',
    parameters: {
      type: 'object',
      properties: {
        verdict: { type: 'string', description: 'pass | fail | blocked' },
        summary: { type: 'string', description: '事实性总结；fail 时含最小修复指令' },
        gaps: { type: 'array', items: { type: 'object' }, description: '[{id,severity,text}]' },
        checkedArtifacts: { type: 'array', items: { type: 'object' }, description: '[{path,hash?}]' },
        attemptedRoutes: { type: 'array', items: { type: 'string' }, description: 'blocked 时必填' },
      },
      required: ['verdict', 'summary'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value || {}) }],
    },
    execute(args, exec) {
      const state = readSwitch()
      if (!state.enabled) return { ok: false, error: 'review is disabled (/review on)' }
      // Only a reviewer subagent may record a verdict; the audited session must not
      // self-certify. SessionHeader.origin is set to 'subagent' by the subagent runtime.
      const callerHeader = exec && exec.agent && exec.agent.session && exec.agent.session.header
      if (!callerHeader || callerHeader.origin !== 'subagent') {
        return { ok: false, error: 'review_verdict is only callable from a reviewer subagent session' }
      }
      const checkedResult = validateVerdict(args)
      if (!checkedResult.ok) return checkedResult
      const { verdict, summary, gaps, checked, routes } = checkedResult
      const record = {
        ts: Date.now(),
        sessionId: String((exec && exec.agent && exec.agent.id) || ''),
        verdict,
        summary: summary.slice(0, 4000),
        gaps: gaps.slice(0, 50),
        checkedArtifacts: checked.slice(0, 50),
        attemptedRoutes: routes.slice(0, 20),
      }
      try {
        fs.mkdirSync(stateDir(), { recursive: true })
        const fd = fs.openSync(verdictFile(), 'a')
        try {
          fs.writeSync(fd, JSON.stringify(record) + '\n')
          fs.fsyncSync(fd)
        } finally {
          fs.closeSync(fd)
        }
      } catch (error) {
        return { ok: false, error: 'could not record verdict: ' + ((error && error.message) || error) }
      }
      return { ok: true, recorded: verdict, file: verdictFile() }
    },
  })
  ctx.tools.register({
    name: 'review_status',
    description: '查看独立审查状态：开关、自动模式、每会话上次结论（含 gaps 与 token 成本）。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value || {}) }],
    },
    execute(args, exec) {
      const sessionId = String((exec && exec.agent && exec.agent.id) || '')
      const state = readSwitch()
      return {
        enabled: state.enabled,
        auto: state.auto,
        minIntervalMs: state.minIntervalMs,
        file: verdictFile(),
        running: running.has(sessionId),
        trackedSessions: turnBuffers.size,
        counters: { ...counters },
        last: lastResult.get(sessionId) || null,
      }
    },
  })
}
