/**
 * AuraFolio memory — host half.
 *
 * Storage location is the user's choice, resolved in this order:
 *   1. AURAFOLIO_MEMORY_ROOT environment variable
 *   2. <DSH_HOME>/aurafolio/memory.json  { "root": "E:/memory" }
 *   3. <workspace>/.aurafolio/memory      (default: follows the project)
 * Under the chosen root each workspace gets its own subdirectory, so one external
 * disk can hold several projects' memories side by side.
 *
 * Every turn is captured from the `session/event` seam; the engine groups commits
 * (500 records or 2s), compresses text in brotli blocks, dedupes by sha256 and keeps
 * a rebuildable FTS5 index per shard. Whole-text recall is `memory_search`; exact
 * text is `memory_fetch`; `memory_status` reports where it lives and how big it is.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { MemoryEngine } = require('./engine.cjs')

export const name = 'aurafolio-memory'
export const inject = ['tools']

const engines = new Map()
// Per-session glue for the context steward: whether the session has been compacted,
// the latest user text (to decide whether a recall is warranted) and the cached recall.
const sessionState = new Map()
const RECALL_TRIGGER =
  /(之前|上次|上回|前面|早先|刚才|早前|历史|以前|那个方案|我们(?:不是)?(?:说|定|讨论|聊)过|提醒过|提到过|before|earlier|last time|we (?:discussed|decided|said))/i
const HINT_TTL_MS = 5 * 60 * 1000
const countCache = new Map() // cwd -> { records, at }

function dshHome() {
  const configured = (process.env.DSH_HOME || '').trim()
  return configured !== '' ? configured : path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh')
}

function readConfig() {
  const env = (process.env.AURAFOLIO_MEMORY_ROOT || '').trim()
  if (env !== '') return { root: path.resolve(env), source: 'env' }
  const file = path.join(dshHome(), 'aurafolio', 'memory.json')
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed && typeof parsed.root === 'string' && parsed.root.trim() !== '') {
      return { root: path.resolve(parsed.root), source: 'config:' + file }
    }
  } catch (_absentOrBroken) {
    /* falls through to the workspace default */
  }
  return { root: '', source: 'workspace' }
}

function workspaceKey(cwd) {
  return crypto.createHash('sha1').update(cwd).digest('hex').slice(0, 12)
}

function engineFor(cwd) {
  if (engines.has(cwd)) return engines.get(cwd)
  const config = readConfig()
  const root = config.root !== '' ? config.root : path.join(cwd, '.aurafolio', 'memory')
  const engine = new MemoryEngine({ root, workspaceKey: workspaceKey(cwd) })
  engines.set(cwd, engine)
  return engine
}

function workspaceOf(agent) {
  const session = agent && agent.session
  const header = session && session.header
  const cwd = header && header.cwd
  return typeof cwd === 'string' && cwd !== '' ? cwd : ''
}

function log(message) {
  try {
    const dir = path.join(dshHome(), 'aurafolio')
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(path.join(dir, 'memory-debug.log'), new Date().toISOString() + ' ' + message + '\n')
  } catch (_unwritable) {}
}

/** Temporary instrumentation: learn the session/event payload shape from reality. */
let seenEvents = 0

// Harness reminders are delivered as user-role messages. They are context scaffolding,
// not memory: storing them makes every later recall surface  + "<system-reminder>" + @"
// blobs instead of the actual conversation (observed live).
const SCAFFOLD_BLOCK = /<system-reminder>[\s\S]*?<\/system-reminder>/g
function cleanText(text) {
  return String(text || '')
    .replace(SCAFFOLD_BLOCK, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function messageText(role, content) {
  if (typeof content === 'string') return { role, text: content }
  if (!Array.isArray(content)) return null
  const parts = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    if (typeof part.text === 'string') parts.push(part.text)
    else if (part.type === 'tool_use' || part.type === 'tool_result') parts.push('[' + part.type + ']')
  }
  const text = cleanText(parts.join('\n'))
  return text === '' ? null : { role, text }
}

/**
 * Session logs arrive as records: `{type:'user/message', seq, time, data:{message?|content}}`.
 * Only user/assistant text is captured (system prompts are not memory), and only
 * records newer than the last seq we stored for that session — the payload carries
 * the whole log snapshot, so without that fence a reload would re-store everything.
 */
function messagesOf(payload) {
  const out = []
  const records = Array.isArray(payload && payload.log) ? payload.log : []
  for (const record of records) {
    const type = typeof record.type === 'string' ? record.type : ''
    if (!type.endsWith('/message')) continue
    const role = type.split('/')[0]
    if (role !== 'user' && role !== 'assistant') continue
    const data = record.data || {}
    const body = data.message !== undefined ? data.message : data
    const content = body && body.content !== undefined ? body.content : body
    const message = messageText(role, content)
    if (message) out.push({ ...message, seq: Number(record.seq) || 0, sessionId: String(data.sessionId || data.id || '') })
  }
  return out
}

function cwdOfPayload(payload) {
  const header = payload && payload.header
  if (header && typeof header.cwd === 'string' && header.cwd !== '') return header.cwd
  let found = ''
  const visit = (value, depth) => {
    if (found !== '' || !value || typeof value !== 'object' || depth > 3) return
    if (typeof value.cwd === 'string' && value.cwd !== '') {
      found = value.cwd
      return
    }
    for (const key of ['session', 'agent', 'header']) visit(value[key], depth + 1)
  }
  visit(payload, 0)
  return found
}

function statePath(engine) {
  return path.join(engine.dir, 'capture-state.json')
}

function loadCaptureState(engine) {
  try {
    return JSON.parse(fs.readFileSync(statePath(engine), 'utf8')) || {}
  } catch (_absent) {
    return {}
  }
}

function saveCaptureState(engine, state) {
  try {
    const file = statePath(engine)
    fs.writeFileSync(file + '.tmp', JSON.stringify(state))
    fs.renameSync(file + '.tmp', file)
  } catch (_unwritable) {}
}

function sessionRecord(engine) {
  return sessionState.get(engine.dir)
}

/**
 * The runtime context the model sees every step: where the memory is, and — when the
 * session has been compacted or the user's message points at earlier history — the
 * actual原文 passages instead of a summary of them. This is what keeps a long session
 * from degrading: the window stays small, the recall stays exact.
 */
function buildHint(agent) {
  const cwd = workspaceOf(agent)
  if (cwd === '') return ''
  const engine = engineFor(cwd)
  const state = sessionState.get(String((agent && agent.id) || '')) || {}
  let count = 0
  const cached = countCache.get(cwd)
  if (cached && Date.now() - cached.at < 30000) count = cached.records
  else {
    try {
      count = engine.stats().records
      countCache.set(cwd, { records: count, at: Date.now() })
    } catch (_statsFailed) {}
  }
  if (count === 0 && !state.compacted && !state.recall) return ''
  const lines = []
  lines.push('工作区记忆：' + count + ' 条原文已落盘（0 丢失，分片索引可重建）。')
  lines.push('需要早前细节时用 memory_search(query, scope:"all")，以原文为准，不要凭摘要或印象推断。')
  if (state.compacted) {
    lines.push('本会话发生过上下文压缩：更早的消息已不在窗口里，但它们仍在记忆库里。')
  }
  const recall = state.recall
  if (recall && recall.text !== '' && Date.now() - recall.at < HINT_TTL_MS) {
    lines.push('与当前问题可能相关的历史原文（检索命中，非摘要）：')
    lines.push(recall.text)
  }
  return lines.join('\n')
}

export function apply(ctx) {
  ctx.on('session/event', (payload) => {
    try {
      const cwd = cwdOfPayload(payload)
      if (cwd === '') {
        log('capture skipped: no cwd in event header')
        return
      }
      const engine = engineFor(cwd)
      const glueKey = String((payload && payload.header && payload.header.id) || engine.workspaceKey)
  const glue = sessionState.get(glueKey) || {}
      const records = Array.isArray(payload && payload.log) ? payload.log : []
      // Compaction is a session fact the model cannot see: remember it so the runtime
      // context can say "the earlier turns are still in memory, retrieve them".
      if (records.some((record) => typeof record.type === 'string' && record.type.includes('compaction'))) {
        glue.compacted = true
      }
      const headerId = String((payload && payload.header && payload.header.id) || '')
      const messages = messagesOf(payload)
      // A user message that points at earlier history earns a recall: fetch the real
      // passages now, while the model's own context still holds the question.
      const lastUser = messages.filter((message) => message.role === 'user').pop()
      if (lastUser && RECALL_TRIGGER.test(lastUser.text) && countCache.size >= 0) {
        try {
          const hits = engine.syncSearch(lastUser.text.slice(0, 400), { scope: 'all', limit: 3 })
          if (hits.length > 0) {
            const lines = hits.map((hit, index) => {
              const record = engine.fetch(hit.id)
              const raw = record && record.text ? record.text.replace(/\s+/g, ' ').trim() : ''
              if (raw === '' || raw.startsWith('<system-reminder')) return ''
              return '  ' + (index + 1) + ') ' + raw.slice(0, 220)
            })
            glue.recall = { text: lines.filter(Boolean).join('\n'), at: Date.now() }
          } else {
            glue.recall = { text: '', at: Date.now() }
          }
        } catch (_recallFailed) {
          glue.recall = { text: '', at: Date.now() }
        }
      }
      if (glue.compacted || glue.recall) sessionState.set(glueKey, glue)
      if (messages.length === 0) return
      const state = loadCaptureState(engine) || {}
      let advanced = false
      for (const message of messages) {
        const sessionId = headerId || engine.workspaceKey
        const lastSeq = Number(state[sessionId] || 0)
        if (message.seq <= lastSeq) continue
        engine.append({ role: message.role, text: message.text, sessionId, turnId: String(message.seq) })
        state[sessionId] = message.seq
        advanced = true
      }
      if (advanced) {
        saveCaptureState(engine, state)
        countCache.delete(cwd)
      }
    } catch (error) {
      log('capture failed: ' + (error && error.message))
    }
  })

  // Runtime context: projected before every request, so the hint is present exactly
  // on the step that needs it, and costs nothing when the session has no history.
  const systemPrompt = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined
  if (systemPrompt && typeof systemPrompt.context === 'function') {
    ctx.effect(() =>
      systemPrompt.context({
        name: 'aurafolio-memory',
        order: 520,
        required: false,
        interpolate: false,
        text: ({ agent }) => {
          try {
            return buildHint(agent)
          } catch (_hintFailed) {
            return ''
          }
        },
      }),
    )
  }

  ctx.effect(() => () => {
    for (const engine of engines.values()) engine.close()
    engines.clear()
  })

  ctx.tools.register({
    name: 'memory_search',
    description:
      '搜索本工作区的记忆（原文级，中英文均可）。默认只查最近两个分片；scope:"all" 查全部历史，可用 from/to（毫秒时间戳）限定时间。返回 id、时间、来源会话；全文用 memory_fetch。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索词（中文词或英文单词）' },
        limit: { type: 'integer', description: '返回条数，默认 5，最多 50' },
        scope: { type: 'string', description: '"recent"（默认）或 "all"' },
        from: { type: 'integer', description: '起始时间戳（毫秒，含）' },
        to: { type: 'integer', description: '结束时间戳（毫秒，含）' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { hits: { type: 'array', items: { type: 'object' } } },
        required: ['hits'],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify((value && value.hits) || []) }],
    },
    async execute(args, exec) {
      const cwd = workspaceOf(exec && exec.agent)
      if (cwd === '') return { hits: [] }
      const engine = engineFor(cwd)
      const hits = await engine.search(String((args && args.query) || ''), {
        limit: Math.min(50, Math.max(1, Number(args && args.limit) || 5)),
        scope: args && args.scope === 'all' ? 'all' : 'recent',
        from: Number((args && args.from) || 0),
        to: Number((args && args.to) || 0),
      })
      return { hits }
    },
  })

  ctx.tools.register({
    name: 'memory_fetch',
    description: '按 id 取回一条记忆的完整原文（0 丢失：返回的就是当时写入的字节）。',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'memory_search 返回的 id' } },
      required: ['id'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => [{ type: 'text', text: (value && value.text) || '' }],
    },
    execute(args, exec) {
      const cwd = workspaceOf(exec && exec.agent)
      if (cwd === '') return { id: '', text: '' }
      const record = engineFor(cwd).fetch(String((args && args.id) || ''))
      return record
        ? { id: record.id, role: record.role, ts: record.ts, text: record.text }
        : { id: String((args && args.id) || ''), text: '' }
    },
  })

  ctx.tools.register({
    name: 'memory_status',
    description: '报告记忆库存在哪、多大、多少条、几个分片，以及存储位置是谁决定的。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute(args, exec) {
      const cwd = workspaceOf(exec && exec.agent)
      if (cwd === '') return { dir: '', records: 0 }
      const config = readConfig()
      log('status call cwd=' + JSON.stringify(cwd) + ' hasAgent=' + Boolean(exec && exec.agent))
      const engine = engineFor(cwd)
      const stats = engine.stats()
      let bytes = 0
      try {
        const walk = (dir) => {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name)
            if (entry.isDirectory()) walk(full)
            else if (entry.isFile()) bytes += fs.statSync(full).size
          }
        }
        walk(stats.dir)
      } catch (_unreadable) {}
      return {
        root: config.root !== '' ? config.root : '(workspace default)',
        dir: stats.dir,
        source: config.source,
        shards: stats.shards,
        records: stats.records,
        buffered: stats.buffered,
        bytes,
        hint: buildHint(exec && exec.agent),
      }
    },
  })
}
