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
 * Capture is incremental: the session/event seam hands us (session, event) and only
 * that event is examined — never the whole session log. The append is buffered by the
 * engine and becomes durable on its group commit; the per-session fence (last stored
 * seq) is advanced by the engine's commit hook, so a crash before the commit cannot
 * skip records. A journal tail at startup reconciles the fence after an unclean stop.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { MemoryEngine } = require('./engine.cjs')
import { createMemoryHandler } from './api.js'

export const name = 'aurafolio-memory'
export const inject = ['tools', 'webServer', 'workspaceRegistry']

const engines = new Map()
// Per-session glue for the context steward: whether the session has been compacted and
// the cached recall for the current question. Keyed by Session id, never by workspace.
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

/** Fence advance: only records the engine actually committed may move the fence. */
function commitFence(engine, records) {
  try {
    const state = loadCaptureState(engine) || {}
    let changed = false
    for (const record of records) {
      const sessionId = String(record.sessionId || '')
      if (sessionId === '') continue
      const seq = Number(record.turnId) || 0
      if (seq > (Number(state[sessionId]) || 0)) {
        state[sessionId] = seq
        changed = true
      }
    }
    if (changed) saveCaptureState(engine, state)
  } catch (_fenceFailed) {}
}

/** After an unclean stop, the journal may hold records newer than capture-state.json. */
function reconcileFence(engine) {
  if (engine.__fenceReconciled) return
  engine.__fenceReconciled = true
  try {
    const lines = typeof engine.readJournalTail === 'function' ? engine.readJournalTail() : []
    if (lines.length === 0) return
    const state = loadCaptureState(engine) || {}
    let changed = false
    for (const line of lines) {
      const sessionId = String(line.sessionId || '')
      const seq = Number(line.turnId) || 0
      if (sessionId === '' || seq === 0) continue
      if (seq > (Number(state[sessionId]) || 0)) {
        state[sessionId] = seq
        changed = true
      }
    }
    if (changed) saveCaptureState(engine, state)
  } catch (_reconcileFailed) {}
}

function engineFor(cwd) {
  if (engines.has(cwd)) return engines.get(cwd)
  const config = readConfig()
  const root = config.root !== '' ? config.root : path.join(cwd, '.aurafolio', 'memory')
  let engine = null
  engine = new MemoryEngine({
    root,
    workspaceKey: workspaceKey(cwd),
    onCommit: (records) => {
      commitFence(engine, records)
      countCache.delete(cwd)
    },
  })
  engines.set(cwd, engine)
  reconcileFence(engine)
  return engine
}

function workspaceOf(agent) {
  const session = agent && agent.session
  const header = session && session.header
  const cwd = header && header.cwd
  return typeof cwd === 'string' && cwd !== '' ? cwd : ''
}

function sessionIdOf(agent) {
  const session = agent && agent.session
  const header = session && session.header
  if (header && typeof header.id === 'string' && header.id !== '') return header.id
  return String((agent && agent.id) || '')
}

function log(message) {
  try {
    const dir = path.join(dshHome(), 'aurafolio')
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(path.join(dir, 'memory-debug.log'), new Date().toISOString() + ' ' + message + '\n')
  } catch (_unwritable) {}
}

// Harness reminders are delivered as user-role messages. They are context scaffolding,
// not memory: storing them makes every later recall surface system-reminder blobs
// instead of the actual conversation.
const SCAFFOLD_BLOCK = /<system-reminder>[\s\S]*?<\/system-reminder>/g
function cleanText(text) {
  return String(text || '')
    .replace(SCAFFOLD_BLOCK, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Text of one message body: string or content-block array. */
function textOfContent(content) {
  if (typeof content === 'string') return cleanText(content)
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    if (typeof part.text === 'string') parts.push(part.text)
    else if (part.type === 'tool_use' || part.type === 'tool_result') parts.push('[' + part.type + ']')
  }
  return cleanText(parts.join('\n'))
}

/**
 * Reader annotations are deliberately a sidecar, never an edit of the journal.
 * A forgotten id is suppressed by every read path (search, fetch, recall, UI);
 * the append-only source bytes remain on disk and the interface says so.
 */
function annotationFile(engine) { return path.join(engine.dir, 'annotations.json') }
function annotations(engine) {
  const blank = { version: 1, updatedAt: 0, pins: {}, notes: {}, forgotten: {} }
  const file = annotationFile(engine)
  let parsed
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (error) {
    if (error && error.code === 'ENOENT') return blank
    throw new Error('memory annotations are unreadable: ' + ((error && error.message) || 'invalid file'))
  }
  if (!parsed || parsed.version !== 1 || !parsed.pins || !parsed.notes || !parsed.forgotten || typeof parsed.pins !== 'object' || typeof parsed.notes !== 'object' || typeof parsed.forgotten !== 'object') {
    throw new Error('memory annotations have an unsupported shape')
  }
  return parsed
}
function writeAnnotations(engine, next) {
  next.version = 1
  next.updatedAt = Date.now()
  const file = annotationFile(engine)
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp'
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2))
    fs.renameSync(tmp, file)
  } catch (error) {
    try { fs.unlinkSync(tmp) } catch (_noTemp) {}
    throw error
  }
}
function isForgotten(engine, id) { return Object.prototype.hasOwnProperty.call(annotations(engine).forgotten, String(id)) }
function annotate(record, ann) {
  const note = ann.notes[record.id]
  return { ...record, annotations: { pinned: Boolean(ann.pins[record.id]), note: note && typeof note.text === 'string' ? note.text : '', noteAt: note ? note.updatedAt || 0 : 0 } }
}
/** One recall per triggering user message, scoped to the recent shards. */
function recallFor(engine, text) {
  try {
    const hits = engine.syncSearch(text.slice(0, 400), { scope: 'recent', limit: 8 })
    const ann = annotations(engine)
    const recalled = []
    for (const hit of hits) {
      if (ann.forgotten[hit.id]) continue
      const record = engine.fetch(hit.id)
      const raw = record && record.text ? record.text.replace(/\s+/g, ' ').trim() : ''
      if (raw === '' || raw.startsWith('<system-reminder')) continue
      recalled.push({ id: hit.id, text: raw.slice(0, 220) })
      if (recalled.length >= 3) break
    }
    return { hits: recalled, at: Date.now() }
  } catch (_recallFailed) { return { hits: [], at: Date.now() } }
}

function cwdOfArgs(args) {
  for (const value of args) {
    const header = value && value.header
    if (header && typeof header.cwd === 'string' && header.cwd !== '') return header.cwd
  }
  return ''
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
  const state = sessionState.get(sessionIdOf(agent)) || {}
  let ann
  try { ann = annotations(engine) } catch (_brokenAnnotations) {
    // Never fall back to a blank suppression map here: a corrupt sidecar must
    // not turn a previously forgotten cached passage back into model context.
    return state.compacted || state.recall
      ? '工作区记忆的旁注暂时不可读。在恢复旁注文件之前，不会显示或自动召回历史原文。'
      : ''
  }
  let count = 0
  const cached = countCache.get(cwd)
  if (cached && Date.now() - cached.at < 30000) count = cached.records
  else {
    try {
      count = engine.stats().records
      countCache.set(cwd, { records: count, at: Date.now() })
    } catch (_statsFailed) {}
  }
  const hidden = Object.keys(ann.forgotten).length
  const visible = Math.max(0, count - hidden)
  if (visible === 0 && !state.compacted && !state.recall) return ''
  const lines = []
  lines.push('工作区记忆：' + visible + ' 条可检索原文已落盘（原始账本只追加；忘掉的条目不在这里出现）。')
  lines.push('需要早前细节时用 memory_search(query, scope:"all")，以原文为准，不要凭摘要或印象推断。')
  if (state.compacted) {
    lines.push('本会话发生过上下文压缩：更早的消息已不在窗口里，但它们仍在记忆库里。')
  }
  const recall = state.recall
  if (recall && Array.isArray(recall.hits) && recall.hits.length > 0 && Date.now() - recall.at < HINT_TTL_MS) {
    // Filter at projection time too: a cached recall must not resurrect an id
    // forgotten after the search that produced it.
    const shown = recall.hits.filter((hit) => !ann.forgotten[hit.id])
    if (shown.length > 0) {
      lines.push('与当前问题可能相关的历史原文（检索命中，非摘要）：')
      shown.forEach((hit, index) => lines.push('  ' + (index + 1) + ') ' + hit.text))
    }
  }
  return lines.join('\n')
}

// Exported for the standalone persistence/tool integration checks. These are
// implementation seams, not a second public API surface for plugins.
export const __memoryInternals = { annotationFile, annotations, writeAnnotations, annotate, recallFor, buildHint, engineFor, sessionState }

export function apply(ctx) {
  // Incremental capture: only the current event is examined, never the session log.
  // The reader's ledger shares the exact same sidecar and suppression rules as
  // the model tools. No route accepts a caller-supplied directory.
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/auraf-memory',
    handler: createMemoryHandler({
      workspaceRegistry: ctx.workspaceRegistry,
      engineFor, annotations, writeAnnotations, annotate, log,
    }),
  }), 'aurafolio-memory: reader ledger API')

  ctx.on('session/event', (...args) => {
    try {
      const event = args.find((value) => value && typeof value.type === 'string' && typeof value.seq === 'number')
      if (!event) return
      const cwd = cwdOfArgs(args)
      if (cwd === '') return
      const engine = engineFor(cwd)
      const session = args.find((value) => value && value.header && typeof value.header === 'object')
      const header = session && session.header
      const sessionId = String((header && header.id) || '')
      const glueKey = sessionId || engine.workspaceKey
      const glue = sessionState.get(glueKey) || {}
      const type = event.type
      const data = event.data || {}
      if (type.includes('compaction')) glue.compacted = true
      if (type === 'user/message') {
        const text = textOfContent(data.content !== undefined ? data.content : data)
        if (text !== '') {
          engine.append({ role: 'user', text, sessionId, turnId: String(event.seq) })
          if (RECALL_TRIGGER.test(text)) glue.recall = recallFor(engine, text)
        }
      } else if (type === 'assistant/message') {
        const message = data.message !== undefined ? data.message : data
        const text = textOfContent(message.content !== undefined ? message.content : message)
        if (text !== '') engine.append({ role: 'assistant', text, sessionId, turnId: String(event.seq) })
      }
      if (glue.compacted || glue.recall) sessionState.set(glueKey, glue)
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
    sessionState.clear()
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
      const ann = annotations(engine)
      // Over-fetch so suppressed ids do not consume the caller's result budget.
      const asked = Math.min(50, Math.max(1, Number(args && args.limit) || 5))
      const found = await engine.search(String((args && args.query) || ''), {
        limit: asked + Object.keys(ann.forgotten).length,
        scope: args && args.scope === 'all' ? 'all' : 'recent',
        from: Number((args && args.from) || 0),
        to: Number((args && args.to) || 0),
      })
      return { hits: found.filter((hit) => !ann.forgotten[hit.id]).slice(0, asked) }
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
      const engine = engineFor(cwd)
      const id = String((args && args.id) || '')
      const record = engine.fetch(id)
      if (!record || isForgotten(engine, id)) return { id, text: '', forgotten: Boolean(record) }
      return { id: record.id, role: record.role, ts: record.ts, text: record.text, annotations: annotate(record, annotations(engine)).annotations }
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
      const ann = annotations(engine)
      return {
        root: config.root !== '' ? config.root : '(workspace default)',
        dir: stats.dir,
        source: config.source,
        shards: stats.shards,
        records: stats.records,
        visible: Math.max(0, stats.records - Object.keys(ann.forgotten).length),
        pinned: Object.keys(ann.pins).length,
        notes: Object.keys(ann.notes).length,
        forgotten: Object.keys(ann.forgotten).length,
        buffered: stats.buffered,
        bytes,
        hint: buildHint(exec && exec.agent),
      }
    },
  })
}
