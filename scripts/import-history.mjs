#!/usr/bin/env node
/**
 * import-history — P21 phase 1: read-only inventory, candidate batches, rollback.
 *
 * Installed-after-the-fact folio workspaces have DSH history that predates
 * `.aurafolio/`. This tool turns that history into *candidate* batches:
 *
 *   --workspace <abs>            read-only listing (JSON on stdout)
 *   --workspace <abs> --batch <id>     write `.aurafolio/imports/<id>.json`
 *                                      and append `.aurafolio/imports.jsonl`
 *   --workspace <abs> --rollback <id>  delete that batch file and its ledger line
 *
 * Phase 1 does NOT extract semantics. Each batch entry carries
 * `extraction: null` / `extractionStatus: "pending"`; the stage-2 pass fills
 * `{ decisions, openQuestions, conclusions, files }` in place
 * (see docs/MEMORY-IMPORT.md).
 *
 * Storage facts this file relies on (verified against DSH 0.2.2-rc.5):
 *   - sessions live at `$DSH_HOME/sessions/<projectKey(cwd)>/<encodeSegment(id)>/`;
 *   - the project key is `--<slug>--` where `/`, `\`, `:` runs become one `-`,
 *     `[A-Za-z0-9._-]` stay literal, everything else (including `~`) becomes
 *     `~XXXX`, leading dashes are stripped, slug capped at 251 chars;
 *   - session ids are path-encoded the same way, one segment, so the directory
 *     name must be decoded back (exact inverse);
 *   - a session directory holds one *generation* named `session.jsonl[.zstd]`
 *     (v0) or `session.vN.jsonl[.zstd]`; the highest N is canonical;
 *   - titles, turn counts and last-prompt times live in the projection cache at
 *     `$DSH_HOME/storages/session_projcache/sessions/<encoded-id>.json`, so the
 *     listing never inflates a zstd artifact;
 *   - Node >= 24 can decompress zstd natively (`zlib.zstdDecompressSync`), which
 *     stage 2 uses. Session files are concatenated zstd frames (one frame per
 *     appended event batch), so a single sync call only returns the first frame.
 *
 * Safety: nothing under `$DSH_HOME` is created, modified, moved or deleted; the
 * only writes are under `<workspace>/.aurafolio/`.
 *
 * Usage: node scripts/import-history.mjs --workspace E:\path\to\project [--preview]
 *        node scripts/import-history.mjs --workspace E:\path\to\project --batch pilot-1
 *        node scripts/import-history.mjs --workspace E:\path\to\project --rollback pilot-1
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const DEFAULT_LIMIT = 50
const DEFAULT_TIME_BUDGET_MS = 10_000
const MAX_LIMIT = 1000
const MAX_BATCH_PLAN = 200
const TITLE_MAX_CHARS = 120
const BATCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const WINDOWS_RESERVED_NAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const GENERATION_PATTERN = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/

const USAGE = `import-history — P21 phase 1 (read-only inventory, candidate batches, rollback)

Usage:
  node scripts/import-history.mjs --workspace <abs path> [--preview]
  node scripts/import-history.mjs --workspace <abs path> --batch <batchId>
  node scripts/import-history.mjs --workspace <abs path> --rollback <batchId>

Options:
  --workspace <path>       target workspace (required; must exist)
  --since YYYY-MM-DD       only sessions updated on/after this local date
  --limit N                page size (default ${DEFAULT_LIMIT}) and batch size cap
  --page N                 1-based page for the listing (default 1)
  --dsh-home <path>        DSH home (default: $DSH_HOME or ~/.dsh)
  --time-budget-ms N       wall-clock ceiling for the scan (default ${DEFAULT_TIME_BUDGET_MS})
  --preview                explicit read-only mode; refuses --batch/--rollback
  --help                   show this text

Output: JSON on stdout. Errors: JSON on stderr, exit 2 (usage), 3 (state), 1 (unexpected).
`

/** A usage/validation failure (exit 2) or a state conflict (exit 3). */
class CliError extends Error {
  constructor(code, message, details = {}, exitCode = 3) {
    super(message)
    this.name = 'CliError'
    this.code = code
    this.details = details
    this.exitCode = exitCode
  }
}

const usageError = (message) => new CliError('usage', message, {}, 2)
const stateError = (code, message, details = {}) => new CliError(code, message, details, 3)

/* ------------------------------------------------------------------ */
/* DSH path encoding (mirrors dsh-session-persistence-jsonl/format.ts) */
/* ------------------------------------------------------------------ */

/** Encode one session id / path segment exactly like DSH `encodeSegment`. */
export function encodeSegment(raw) {
  if (typeof raw !== 'string' || raw.length === 0) throw new Error('cannot encode an empty path segment')
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    const ch = raw[i]
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
    else out += '~' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

/** Decode one path segment; exact inverse of {@link encodeSegment}. */
export function decodeSegment(segment) {
  if (segment === '~002E') return '.'
  if (segment === '~002E~002E') return '..'
  return segment.replace(/~([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
}

/** Encode a workspace cwd into the DSH sessions subdirectory name. */
export function projectKey(cwd) {
  if (typeof cwd !== 'string' || cwd.length === 0) throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i)
    const ch = cwd[i]
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  const slug = readable.replace(/^-+/, '') || 'root'
  return `--${slug.slice(0, 251)}--`
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

const BOOLEAN_FLAGS = new Set(['preview', 'help'])
const VALUE_FLAGS = new Set(['workspace', 'since', 'limit', 'page', 'batch', 'rollback', 'dsh-home', 'time-budget-ms'])

function parseArgv(argv) {
  const args = { preview: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === '-h') {
      args.help = true
      continue
    }
    if (!token.startsWith('--')) throw usageError(`unexpected argument: ${token}`)
    let name = token.slice(2)
    let value
    const eq = name.indexOf('=')
    if (eq >= 0) {
      value = name.slice(eq + 1)
      name = name.slice(0, eq)
    }
    if (BOOLEAN_FLAGS.has(name)) {
      if (value !== undefined) throw usageError(`--${name} takes no value`)
      args[name] = true
      continue
    }
    if (!VALUE_FLAGS.has(name)) throw usageError(`unknown option: --${name}`)
    if (value === undefined) {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) throw usageError(`--${name} needs a value`)
      value = next
      i++
    }
    if (args[name] !== undefined) throw usageError(`--${name} given more than once`)
    args[name] = value
  }
  return args
}

function integerOption(raw, name, min, max) {
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw usageError(`--${name} must be an integer in [${min}, ${max}], got ${JSON.stringify(raw)}`)
  }
  return value
}

function validateSince(raw) {
  if (raw === undefined) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw usageError(`--since must be YYYY-MM-DD, got ${JSON.stringify(raw)}`)
  const parsed = new Date(`${raw}T00:00:00`)
  if (Number.isNaN(parsed.getTime()) || localDateString(parsed.getTime()) !== raw) {
    throw usageError(`--since is not a real calendar date: ${raw}`)
  }
  return raw
}

function validateBatchId(raw) {
  if (typeof raw !== 'string' || !BATCH_ID_PATTERN.test(raw)) {
    throw usageError('batch id must match [A-Za-z0-9][A-Za-z0-9._-]{0,63} (no path separators)')
  }
  if (raw.endsWith('.') || WINDOWS_RESERVED_NAMES.test(raw)) {
    throw usageError(`batch id is not a portable file name: ${raw}`)
  }
  return raw
}

function resolveWorkspace(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') throw usageError('--workspace is required')
  const resolved = path.resolve(raw)
  let stat
  try {
    stat = fs.statSync(resolved)
  } catch {
    throw stateError('workspace-not-found', `workspace does not exist: ${resolved}`)
  }
  if (!stat.isDirectory()) throw stateError('workspace-not-found', `workspace is not a directory: ${resolved}`)
  return resolved
}

/* ------------------------------------------------------------------ */
/* Time budget and small helpers                                       */
/* ------------------------------------------------------------------ */

function createClock(budgetMs) {
  const start = performance.now()
  return {
    budgetMs,
    expired: () => performance.now() - start >= budgetMs,
    elapsedMs: () => Math.round(performance.now() - start),
  }
}

function localDateString(ms) {
  const date = new Date(ms)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const iso = (ms) => new Date(ms).toISOString()

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function firstLine(text) {
  if (typeof text !== 'string') return null
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed) return trimmed
  }
  return null
}

function trimmedTitle(value) {
  if (typeof value !== 'string') return null
  const line = firstLine(value)
  if (!line) return null
  return line.length > TITLE_MAX_CHARS ? line.slice(0, TITLE_MAX_CHARS) : line
}

/* ------------------------------------------------------------------ */
/* DSH session store (read-only)                                       */
/* ------------------------------------------------------------------ */

function dshPaths(dshHome) {
  const sessionsRoot = path.join(dshHome, 'sessions')
  return {
    home: dshHome,
    sessionsRoot,
    cacheDir: path.join(dshHome, 'storages', 'session_projcache', 'sessions'),
  }
}

/**
 * Scan one project directory. Only directory entries and file stats are read;
 * no JSONL artifact is opened. When the clock expires the scan stops and
 * `scanComplete` becomes false, so callers can label a partial answer.
 */
function scanSessions({ projectDir, clock }) {
  const sessions = []
  let entries
  try {
    entries = fs.readdirSync(projectDir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return { sessions, scanned: 0, emptyDirs: 0, unreadable: 0, scanComplete: true, projectExists: false }
    }
    throw error
  }
  let scanned = 0
  let emptyDirs = 0
  let unreadable = 0
  let scanComplete = true
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (clock.expired()) {
      scanComplete = false
      break
    }
    scanned++
    const sessionDir = path.join(projectDir, entry.name)
    let files
    try {
      files = fs.readdirSync(sessionDir, { withFileTypes: true })
    } catch {
      unreadable++
      continue
    }
    let best = null
    for (const file of files) {
      if (!file.isFile()) continue
      const match = GENERATION_PATTERN.exec(file.name)
      if (!match) continue
      const version = match[1] === undefined ? 0 : Number(match[1])
      const zstd = match[2] === '.zstd'
      if (
        best === null ||
        version > best.version ||
        (version === best.version && zstd && !best.zstd)
      ) {
        best = { name: file.name, version, zstd }
      }
    }
    if (best === null) {
      emptyDirs++
      continue
    }
    let stat
    try {
      stat = fs.statSync(path.join(sessionDir, best.name))
    } catch {
      unreadable++
      continue
    }
    sessions.push({
      key: entry.name,
      id: decodeSegment(entry.name),
      sessionDir,
      fileName: best.name,
      formatVersion: best.version,
      bytes: stat.size,
      mtimeMs: stat.mtimeMs,
      cache: null,
    })
  }
  return { sessions, scanned, emptyDirs, unreadable, scanComplete, projectExists: true }
}

/**
 * Attach our own metadata from the projection cache. A missing cache entry is
 * normal (cache is not the source of truth); a time-budget stop is reported.
 */
function attachMetadata(sessions, cacheDir, clock) {
  let metadataComplete = true
  let cacheHits = 0
  let cacheMisses = 0
  for (const session of sessions) {
    if (clock.expired()) {
      metadataComplete = false
      break
    }
    let record = null
    try {
      record = JSON.parse(fs.readFileSync(path.join(cacheDir, `${session.key}.json`), 'utf8')).record ?? null
    } catch {
      record = null
    }
    if (record === null) {
      cacheMisses++
      continue
    }
    cacheHits++
    session.cache = record
  }
  return { metadataComplete, cacheHits, cacheMisses }
}

/** Derive the public fields of one session from the cache record. */
function describeSession(session) {
  const rows = session.cache?.rows ?? {}
  let title = trimmedTitle(rows.title?.val)
  let titleSource = title === null ? 'none' : 'cache'
  if (title === null) {
    const prompt = trimmedTitle(rows.titleInput?.val?.first?.text)
    if (prompt !== null) {
      title = prompt
      titleSource = 'first-prompt'
    }
  }
  const lastPromptAt = finiteNumber(rows.sessionListMetadata?.val?.lastPromptAt)
  const turns = finiteNumber(rows.sessionStats?.val?.turns)
  const prompts = finiteNumber(rows.titleInput?.val?.count)
  let approxMessages
  let approxMessagesSource
  if (turns !== null) {
    approxMessages = turns * 2
    approxMessagesSource = 'turns'
  } else if (prompts !== null) {
    approxMessages = prompts * 2
    approxMessagesSource = 'prompts'
  } else {
    approxMessages = 0
    approxMessagesSource = 'unknown'
  }
  return {
    key: session.key,
    id: session.id,
    title,
    titleSource,
    updatedAtMs: lastPromptAt ?? session.mtimeMs,
    approxMessages,
    approxMessagesSource,
    blank: rows.sessionListMetadata?.val?.blank === true,
    formatVersion: session.formatVersion,
    fileName: session.fileName,
    bytes: session.bytes,
  }
}

function publicSession(session, importedIds, withDate) {
  const view = {
    id: session.id,
    title: session.title,
    titleSource: session.titleSource,
    updatedAt: iso(session.updatedAtMs),
    approxMessages: session.approxMessages,
    approxMessagesSource: session.approxMessagesSource,
    formatVersion: session.formatVersion,
    bytes: session.bytes,
    blank: session.blank,
    imported: importedIds.has(session.id),
  }
  if (withDate) view.date = localDateString(session.updatedAtMs)
  return view
}

function planBatches(eligible, batchSize) {
  const batches = []
  let batchesTruncated = false
  for (let offset = 0; offset < eligible.length; offset += batchSize) {
    if (batches.length >= MAX_BATCH_PLAN) {
      batchesTruncated = true
      break
    }
    const chunk = eligible.slice(offset, offset + batchSize)
    batches.push({
      index: batches.length + 1,
      count: chunk.length,
      firstUpdatedAt: iso(chunk[0].updatedAtMs),
      lastUpdatedAt: iso(chunk[chunk.length - 1].updatedAtMs),
      firstSessionId: chunk[0].id,
      lastSessionId: chunk[chunk.length - 1].id,
    })
  }
  return { batches, batchesTruncated }
}

/* ------------------------------------------------------------------ */
/* `.aurafolio` ledger (the only writable area)                        */
/* ------------------------------------------------------------------ */

function sidecarPaths(workspace) {
  const sidecar = path.join(workspace, '.aurafolio')
  return {
    sidecar,
    ledger: path.join(sidecar, 'imports.jsonl'),
    importsDir: path.join(sidecar, 'imports'),
  }
}

function readLedger(ledgerFile) {
  if (!fs.existsSync(ledgerFile)) return { exists: false, records: [], lines: [] }
  const raw = fs.readFileSync(ledgerFile, 'utf8')
  const lines = raw.split('\n')
  const records = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue
    let record
    try {
      record = JSON.parse(line)
    } catch {
      throw stateError('ledger-malformed', `imports.jsonl line ${i + 1} is not valid JSON`, { line: i + 1 })
    }
    if (record === null || typeof record !== 'object' || typeof record.batchId !== 'string') {
      throw stateError('ledger-malformed', `imports.jsonl line ${i + 1} is not a batch record`, { line: i + 1 })
    }
    records.push(record)
  }
  return { exists: true, records, lines }
}

/** Session ids already committed by earlier batches (idempotency source). */
function collectImportedIds(records, importsDir, warnings) {
  const imported = new Set()
  for (const record of records) {
    if (Array.isArray(record.sessionIds)) {
      for (const id of record.sessionIds) if (typeof id === 'string') imported.add(id)
      continue
    }
    let recovered = false
    try {
      if (!BATCH_ID_PATTERN.test(record.batchId)) throw new Error('unsafe batch id')
      const file = path.join(importsDir, `${record.batchId}.json`)
      const batch = JSON.parse(fs.readFileSync(file, 'utf8'))
      for (const session of batch.sessions ?? []) {
        if (typeof session.sessionId === 'string') imported.add(session.sessionId)
      }
      recovered = true
    } catch {
      recovered = false
    }
    if (!recovered) {
      warnings.push(`ledger record ${record.batchId} has no sessionIds and its batch file is unreadable; its sessions may be offered again`)
    }
  }
  return imported
}

function existingBatches(records) {
  return records.map((record) => ({
    batchId: record.batchId,
    generatedAt: record.generatedAt ?? null,
    sessionCount: Array.isArray(record.sessionIds) ? record.sessionIds.length : finiteNumber(record.sessionCount) ?? null,
    file: record.file ?? null,
  }))
}

/* ------------------------------------------------------------------ */
/* Commands                                                            */
/* ------------------------------------------------------------------ */

function gatherSessions({ workspace, dshHome, clock }) {
  const paths = dshPaths(dshHome)
  const projectDir = path.join(paths.sessionsRoot, projectKey(workspace))
  const scan = scanSessions({ projectDir, clock })
  const metadata = attachMetadata(scan.sessions, paths.cacheDir, clock)
  const sessions = scan.sessions.map(describeSession)
  return { paths, projectDir, scan, metadata, sessions }
}

function previewCommand({ workspace, dshHome, since, limit, page, clock }) {
  const gathered = gatherSessions({ workspace, dshHome, clock })
  const { importsDir, ledger: ledgerFile } = sidecarPaths(workspace)
  const ledger = readLedger(ledgerFile)
  const warnings = []
  const importedIds = collectImportedIds(ledger.records, importsDir, warnings)

  const matched = since === null ? gathered.sessions : gathered.sessions.filter((s) => localDateString(s.updatedAtMs) >= since)
  matched.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id))
  const eligible = matched.filter((s) => !importedIds.has(s.id) && !s.blank)
  if (!gathered.scan.projectExists) {
    warnings.push(`no DSH sessions directory for this workspace: ${gathered.projectDir}`)
  }
  const start = (page - 1) * limit
  const pageSessions = matched.slice(start, start + limit).map((s) => publicSession(s, importedIds, true))
  const pageCount = Math.max(1, Math.ceil(matched.length / limit))
  const times = matched.map((s) => s.updatedAtMs)
  const plan = planBatches(eligible, limit)

  let truncatedBy = null
  if (!gathered.scan.scanComplete || !gathered.metadata.metadataComplete) truncatedBy = 'time'
  else if (page < pageCount) truncatedBy = 'limit'

  return {
    command: 'preview',
    workspace,
    generatedAt: iso(Date.now()),
    source: {
      dshHome,
      projectDir: gathered.projectDir,
      projectKey: projectKey(workspace),
      exists: gathered.scan.projectExists,
    },
    since,
    pagination: { page, limit, pageCount, pageStart: start },
    sessions: pageSessions,
    total: matched.length,
    earliest: times.length ? iso(Math.min(...times)) : null,
    latest: times.length ? iso(Math.max(...times)) : null,
    counts: {
      onDisk: gathered.sessions.length,
      matched: matched.length,
      imported: matched.filter((s) => importedIds.has(s.id)).length,
      blank: matched.filter((s) => s.blank).length,
      eligible: eligible.length,
      withoutTitle: matched.filter((s) => s.title === null).length,
      withoutCount: matched.filter((s) => s.approxMessagesSource === 'unknown').length,
    },
    batches: plan.batches,
    batchesTruncated: plan.batchesTruncated,
    existingBatches: existingBatches(ledger.records),
    truncated: truncatedBy !== null,
    truncatedBy,
    scan: {
      complete: gathered.scan.scanComplete,
      metadataComplete: gathered.metadata.metadataComplete,
      cacheHits: gathered.metadata.cacheHits,
      cacheMisses: gathered.metadata.cacheMisses,
      emptySessionDirs: gathered.scan.emptyDirs,
      unreadableSessionDirs: gathered.scan.unreadable,
      timeBudgetMs: clock.budgetMs,
      durationMs: clock.elapsedMs(),
    },
    warnings,
  }
}

function batchCommand({ workspace, dshHome, since, batchId, limit, clock }) {
  const gathered = gatherSessions({ workspace, dshHome, clock })
  if (!gathered.scan.scanComplete) {
    throw stateError(
      'scan-incomplete',
      `workspace scan hit the ${clock.budgetMs}ms time budget; a batch must cover every session. Narrow with --since or raise --time-budget-ms.`,
      { timeBudgetMs: clock.budgetMs, scanned: gathered.scan.scanned },
    )
  }
  const { importsDir, ledger: ledgerFile } = sidecarPaths(workspace)
  const ledger = readLedger(ledgerFile)
  if (ledger.records.some((record) => record.batchId === batchId)) {
    throw stateError('batch-exists', `batch ${batchId} is already recorded in imports.jsonl`, { batchId })
  }
  const warnings = []
  const importedIds = collectImportedIds(ledger.records, importsDir, warnings)
  if (!gathered.scan.projectExists) {
    warnings.push(`no DSH sessions directory for this workspace: ${gathered.projectDir}`)
  }

  const matched = since === null ? gathered.sessions : gathered.sessions.filter((s) => localDateString(s.updatedAtMs) >= since)
  matched.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id))
  const eligible = matched.filter((s) => !importedIds.has(s.id) && !s.blank)
  const selected = eligible.slice(0, limit)

  if (selected.length === 0) {
    return {
      command: 'batch',
      batchId,
      workspace,
      generatedAt: iso(Date.now()),
      created: false,
      reason: eligible.length === 0 ? 'no-eligible-sessions' : 'selection-empty',
      counts: { matched: matched.length, eligible: 0, imported: importedIds.size, blank: matched.filter((s) => s.blank).length },
      existingBatches: existingBatches(ledger.records),
      warnings,
      durationMs: clock.elapsedMs(),
    }
  }

  const generatedAt = iso(Date.now())
  const batchFile = path.join(importsDir, `${batchId}.json`)
  if (fs.existsSync(batchFile)) {
    throw stateError('batch-exists', `batch file already exists: ${batchFile}`, { batchId, batchFile })
  }
  fs.mkdirSync(importsDir, { recursive: true })

  const batch = {
    version: 1,
    kind: 'aurafolio.history-import-batch',
    batchId,
    workspace,
    generatedAt,
    stage: 1,
    source: {
      dshHome,
      sessionsRoot: gathered.paths.sessionsRoot,
      projectDir: gathered.projectDir,
      projectKey: projectKey(workspace),
    },
    notes: 'Phase-1 candidates only. Stage 2 fills each session.extraction with {decisions, openQuestions, conclusions, files}; see docs/MEMORY-IMPORT.md.',
    sessions: selected.map((session) => ({
      sessionId: session.id,
      title: session.title,
      date: localDateString(session.updatedAtMs),
      updatedAt: iso(session.updatedAtMs),
      approxMessages: session.approxMessages,
      approxMessagesSource: session.approxMessagesSource,
      sourceGeneration: session.formatVersion,
      sourceFile: session.fileName,
      extraction: null,
      extractionStatus: 'pending',
    })),
  }

  const tempFile = `${batchFile}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tempFile, `${JSON.stringify(batch, null, 2)}\n`)
  fs.renameSync(tempFile, batchFile)

  const record = {
    type: 'aurafolio.history-import-batch',
    version: 1,
    batchId,
    generatedAt,
    workspace,
    sessionCount: batch.sessions.length,
    file: `.aurafolio/imports/${batchId}.json`,
    sessionIds: batch.sessions.map((session) => session.sessionId),
  }
  try {
    fs.appendFileSync(ledgerFile, `${JSON.stringify(record)}\n`)
  } catch (error) {
    fs.rmSync(batchFile, { force: true })
    throw error
  }

  const remaining = eligible.length - selected.length
  return {
    command: 'batch',
    batchId,
    workspace,
    generatedAt,
    created: true,
    batchFile,
    ledger: ledgerFile,
    sessionCount: batch.sessions.length,
    firstUpdatedAt: batch.sessions[0].updatedAt,
    lastUpdatedAt: batch.sessions[batch.sessions.length - 1].updatedAt,
    eligibleRemaining: remaining,
    counts: {
      matched: matched.length,
      eligible: eligible.length,
      selected: selected.length,
      imported: importedIds.size,
      blank: matched.filter((s) => s.blank).length,
      withoutTitle: selected.filter((s) => s.title === null).length,
    },
    metadataComplete: gathered.metadata.metadataComplete,
    existingBatches: existingBatches([...ledger.records, record]),
    warnings,
    durationMs: clock.elapsedMs(),
  }
}

function rollbackCommand({ workspace, batchId }) {
  const startedAt = performance.now()
  const { importsDir, ledger: ledgerFile } = sidecarPaths(workspace)
  const ledger = readLedger(ledgerFile)
  const matches = ledger.records.filter((record) => record.batchId === batchId)
  if (matches.length === 0) {
    throw stateError('batch-not-found', `batch ${batchId} is not recorded in ${ledgerFile}`, {
      batchId,
      knownBatches: ledger.records.map((record) => record.batchId),
    })
  }

  const batchFile = path.join(importsDir, `${batchId}.json`)
  if (path.dirname(batchFile) !== path.resolve(importsDir)) {
    throw stateError('invalid-batch-id', 'refusing to delete outside the imports directory', { batchId })
  }

  const sessionIds = new Set()
  for (const record of matches) {
    if (Array.isArray(record.sessionIds)) for (const id of record.sessionIds) if (typeof id === 'string') sessionIds.add(id)
  }

  const keptLines = []
  let removedRecords = 0
  for (const line of ledger.lines) {
    if (!line.trim()) {
      keptLines.push(line)
      continue
    }
    const record = JSON.parse(line)
    if (record.batchId === batchId) {
      removedRecords++
      continue
    }
    keptLines.push(line)
  }

  // Delete the batch file first: if the ledger rewrite then fails, the record
  // still exists and a retry can finish (with batchFiles:0), so the state
  // stays recoverable. The reverse order could orphan a file nothing indexes.
  let batchFileRemoved = false
  if (fs.existsSync(batchFile)) {
    fs.rmSync(batchFile)
    batchFileRemoved = true
  }
  const tempFile = `${ledgerFile}.rollback.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tempFile, keptLines.join('\n'))
  fs.renameSync(tempFile, ledgerFile)

  const remainingRecords = ledger.records.filter((record) => record.batchId !== batchId)
  const remainingIds = new Set()
  for (const record of remainingRecords) {
    if (Array.isArray(record.sessionIds)) for (const id of record.sessionIds) if (typeof id === 'string') remainingIds.add(id)
  }

  return {
    command: 'rollback',
    batchId,
    workspace,
    removed: {
      ledgerRecords: removedRecords,
      batchFiles: batchFileRemoved ? 1 : 0,
      sessionIds: sessionIds.size,
    },
    batchFile,
    ledger: ledgerFile,
    remaining: {
      batches: remainingRecords.length,
      sessions: remainingIds.size,
    },
    sourceSessionsTouched: false,
    durationMs: Math.round(performance.now() - startedAt),
  }
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

function resolveDshHome(raw) {
  const value = raw ?? process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
  const resolved = path.resolve(value)
  let stat
  try {
    stat = fs.statSync(resolved)
  } catch {
    throw stateError('dsh-home-not-found', `DSH home does not exist: ${resolved}`)
  }
  if (!stat.isDirectory()) throw stateError('dsh-home-not-found', `DSH home is not a directory: ${resolved}`)
  return resolved
}

function main() {
  const args = parseArgv(process.argv.slice(2))
  if (args.help) {
    process.stdout.write(USAGE)
    return
  }
  const workspace = resolveWorkspace(args.workspace)
  if (args.batch !== undefined && args.rollback !== undefined) throw usageError('--batch and --rollback are mutually exclusive')
  if (args.preview && (args.batch !== undefined || args.rollback !== undefined)) {
    throw usageError('--preview is read-only and cannot be combined with --batch or --rollback')
  }
  if (args.rollback !== undefined) {
    if (args.since !== undefined || args.limit !== undefined || args.page !== undefined) {
      throw usageError('--rollback only accepts --workspace, --dsh-home and the batch id')
    }
    const result = rollbackCommand({ workspace, batchId: validateBatchId(args.rollback) })
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return
  }

  const since = validateSince(args.since)
  const limit = integerOption(args.limit, 'limit', 1, MAX_LIMIT) ?? DEFAULT_LIMIT
  const page = integerOption(args.page, 'page', 1, Number.MAX_SAFE_INTEGER) ?? 1
  const dshHome = resolveDshHome(args['dsh-home'])
  const budget = integerOption(args['time-budget-ms'], 'time-budget-ms', 0, 3_600_000) ?? DEFAULT_TIME_BUDGET_MS
  const clock = createClock(budget)

  if (args.batch !== undefined && args.page !== undefined) throw usageError('--page only applies to the read-only listing')

  const result = args.batch !== undefined
    ? batchCommand({ workspace, dshHome, since, batchId: validateBatchId(args.batch), limit, clock })
    : previewCommand({ workspace, dshHome, since, limit, page, clock })
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}

function isMainModule() {
  if (!process.argv[1]) return false
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(SCRIPT_PATH)
  } catch {
    return false
  }
}

if (isMainModule()) {
  try {
    main()
  } catch (error) {
    if (error instanceof CliError) {
      process.stderr.write(`${JSON.stringify({ error: { code: error.code, message: error.message, ...error.details } })}\n`)
      process.exitCode = error.exitCode
    } else {
      process.stderr.write(`${JSON.stringify({ error: { code: 'unexpected', message: error instanceof Error ? error.message : String(error) } })}\n`)
      process.exitCode = 1
    }
  }
}
