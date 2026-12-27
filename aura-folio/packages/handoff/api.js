/**
 * Authenticated HTTP face for the workspace desk.
 *
 * The browser names a registered workspace id and one of two fixed document
 * keys. It never supplies a path. Both documents are ordinary UTF-8 Markdown
 * files at the workspace root; no journal, index, sidecar or browser store is
 * written. Saves check the raw-byte revision first and atomically replace the
 * file, so an external edit is reported instead of silently overwritten.
 */
import { promises as fs } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import path from 'node:path'
import v8 from 'node:v8'
import { describeAutoBlock } from './auto-block.js'

export const DOCUMENTS = Object.freeze({
  handoff: 'HANDOFF.md',
  agents: 'AGENTS.md',
})
export const MAX_DOCUMENT_BYTES = 1024 * 1024
const MAX_BODY_BYTES = 8 * 1024 * 1024
const REVISION = /^sha256:[a-f0-9]{64}$/
const locks = new Map()

/** Read-only Host heap sample used by the client's handoff reminder. */
export function readHostHeap() {
  const stats = v8.getHeapStatistics()
  const usage = process.memoryUsage()
  return {
    usedBytes: stats.used_heap_size,
    totalBytes: stats.total_heap_size,
    limitBytes: stats.heap_size_limit,
    rssBytes: usage.rss,
    sampledAt: Date.now(),
  }
}

function fail(status, code, message, extra = {}) {
  const error = new Error(message || code)
  error.status = status
  error.code = code
  error.extra = extra
  throw error
}

function send(res, status, value) {
  const body = Buffer.from(JSON.stringify(value))
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store, max-age=0',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-auraf-handoff': '1',
  })
  res.end(body)
}

async function readJson(req) {
  const type = String(req.headers['content-type'] || '').toLowerCase()
  if (!type.startsWith('application/json')) fail(415, 'json_required', '请以 JSON 提交保存操作。')
  if (req.headers['x-auraf-handoff'] !== '1') fail(403, 'marker_required', '缺少 AuraFolio 请求标记。')
  if (Number(req.headers['content-length'] || 0) > MAX_BODY_BYTES) fail(413, 'too_large', '保存内容过大。')
  const chunks = []
  let size = 0
  try {
    for await (const chunk of req) {
      size += chunk.length
      if (size > MAX_BODY_BYTES) fail(413, 'too_large', '保存内容过大。')
      chunks.push(chunk)
    }
  } catch (error) {
    if (error && error.status) throw error
    fail(400, 'body_unreadable', '无法读取保存内容。')
  }
  if (size === 0) fail(400, 'body_required', '缺少保存内容。')
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'invalid_body', '保存内容必须是对象。')
    return value
  } catch (error) {
    if (error && error.status) throw error
    fail(400, 'invalid_json', '保存内容不是有效的 JSON。')
  }
}

function revisionOf(buffer) {
  return 'sha256:' + createHash('sha256').update(buffer).digest('hex')
}

function eolOf(raw) {
  if (!raw.includes('\r\n')) return 'lf'
  return /[\r\n]/.test(raw.replace(/\r\n/g, '')) ? 'lf' : 'crlf'
}

function normalized(raw) {
  return raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

function serialized(content, eol) {
  const lf = normalized(content)
  return eol === 'crlf' ? lf.replace(/\n/g, '\r\n') : lf
}

function decodeUtf8(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer)
  } catch (_notUtf8) {
    fail(422, 'not_utf8', '文件不是有效的 UTF-8 文本，未在编辑器中打开，也不会改写它。')
  }
}

function documentKey(value) {
  if (typeof value !== 'string' || !Object.prototype.hasOwnProperty.call(DOCUMENTS, value)) {
    fail(400, 'document_unknown', '不支持这份工作区文档。')
  }
  return value
}

function documentPath(root, key) {
  return path.join(root, DOCUMENTS[documentKey(key)])
}

function missingDocument(root, key) {
  return {
    key,
    filename: DOCUMENTS[key],
    path: documentPath(root, key),
    exists: false,
    content: '',
    eol: 'lf',
    revision: null,
    size: 0,
    modifiedAt: null,
  }
}

/**
 * Read one allowlisted document. Missing is a normal snapshot; links, folders,
 * oversized files and non-UTF-8 bytes are refused rather than normalized.
 */
export async function readDocument(root, rawKey) {
  const key = documentKey(rawKey)
  const target = documentPath(root, key)
  let stat
  try {
    stat = await fs.lstat(target)
  } catch (error) {
    if (error && error.code === 'ENOENT') return missingDocument(root, key)
    throw error
  }
  if (stat.isSymbolicLink()) fail(409, 'unsafe_file', '这份文档是符号链接，Folio 不会读取或改写链接目标。')
  if (!stat.isFile()) fail(409, 'unsafe_file', '这份文档的位置不是普通文件，Folio 不会改写它。')
  if (stat.size > MAX_DOCUMENT_BYTES) fail(413, 'too_large', '文件超过 1 MiB，未在编辑器中打开。')
  const buffer = await fs.readFile(target)
  if (buffer.length > MAX_DOCUMENT_BYTES) fail(413, 'too_large', '文件超过 1 MiB，未在编辑器中打开。')
  const raw = decodeUtf8(buffer)
  return {
    key,
    filename: DOCUMENTS[key],
    path: target,
    exists: true,
    content: normalized(raw),
    eol: eolOf(raw),
    revision: revisionOf(buffer),
    size: buffer.length,
    modifiedAt: stat.mtime.toISOString(),
  }
}

async function locked(key, operation) {
  const previous = locks.get(key) || Promise.resolve()
  const result = previous.catch(() => {}).then(operation)
  const guard = result.catch(() => {})
  locks.set(key, guard)
  try {
    return await result
  } finally {
    if (locks.get(key) === guard) locks.delete(key)
  }
}

async function inspectForSave(root, key) {
  try {
    return await readDocument(root, key)
  } catch (error) {
    if (error && error.code === 'ENOENT') return missingDocument(root, key)
    throw error
  }
}

/**
 * Replace one document after checking its exact byte revision. The temporary
 * file lives beside the target, is flushed before rename, and is removed on
 * every failure. A second revision check while holding the per-file queue
 * narrows the external-edit race before the atomic replacement.
 */
export async function saveDocument(root, rawKey, input, options = {}) {
  const key = documentKey(rawKey)
  if (!input || typeof input !== 'object') fail(400, 'invalid_body', '保存内容必须是对象。')
  if (typeof input.content !== 'string') fail(400, 'content_required', '文档内容必须是文字。')
  if (input.revision !== null && (typeof input.revision !== 'string' || !REVISION.test(input.revision))) {
    fail(400, 'revision_required', '缺少有效的文件版本。请重新读取后再保存。')
  }
  const target = documentPath(root, key)
  const queueKey = process.platform === 'win32' ? target.toLowerCase() : target
  const signal = options && options.signal
  const checkCancelled = () => {
    if (!signal || !signal.aborted) return
    const error = new Error('保存已取消，未写入文件。')
    error.code = 'AUTO_HANDOFF_CANCELLED'
    throw error
  }
  checkCancelled()
  return locked(queueKey, async () => {
    checkCancelled()
    const current = await inspectForSave(root, key)
    checkCancelled()
    const actualRevision = current.exists ? current.revision : null
    if (input.revision !== actualRevision) {
      fail(409, 'conflict', '磁盘上的文件已经变化，请先决定保留哪一份。', { document: withAutoDescription({ path: root }, current) })
    }
    const eol = current.exists ? current.eol : 'lf'
    const content = normalized(input.content)
    const bytes = Buffer.from(serialized(content, eol), 'utf8')
    if (bytes.length > MAX_DOCUMENT_BYTES) fail(413, 'too_large', '保存后的文档超过 1 MiB，未写入文件。')
    const mode = current.exists ? ((await fs.stat(target)).mode & 0o777) : 0o666
    checkCancelled()
    const temporary = path.join(root, '.' + DOCUMENTS[key] + '.' + process.pid + '.' + randomBytes(6).toString('hex') + '.tmp')
    let handle
    try {
      checkCancelled()
      handle = await fs.open(temporary, 'wx', mode)
      checkCancelled()
      await handle.writeFile(bytes)
      checkCancelled()
      await handle.sync()
      checkCancelled()
      await handle.close()
      handle = undefined
      checkCancelled()
      const latest = await inspectForSave(root, key)
      if ((latest.exists ? latest.revision : null) !== actualRevision) {
        fail(409, 'conflict', '磁盘上的文件刚刚又被修改，请先决定保留哪一份。', { document: withAutoDescription({ path: root }, latest) })
      }
      checkCancelled()
      await fs.rename(temporary, target)
    } finally {
      if (handle) await handle.close().catch(() => {})
      await fs.unlink(temporary).catch(() => {})
    }
    return {
      key,
      filename: DOCUMENTS[key],
      path: target,
      exists: true,
      content,
      eol,
      revision: revisionOf(bytes),
      size: bytes.length,
      modifiedAt: new Date().toISOString(),
    }
  })
}

function workspaceDirectory(registry, workspace) {
  if (workspace && typeof workspace.defaultEnvironmentId === 'string'
    && registry && registry.environments && typeof registry.environments.mainDirectory === 'function') {
    return registry.environments.mainDirectory(workspace.defaultEnvironmentId)
  }
  return workspace && typeof workspace.path === 'string' ? workspace.path : ''
}

function workspaceOfId(registry, id) {
  if (typeof id !== 'string' || id.length < 1 || id.length > 160) fail(400, 'workspace_required', '缺少有效的项目标识。')
  let workspace
  try {
    workspace = registry.get(id)
  } catch (_noGet) {
    workspace = undefined
  }
  if (!workspace) fail(404, 'workspace_unknown', '这个项目不在当前工作区登记中。')
  const declared = String(workspaceDirectory(registry, workspace) || '')
  if (declared === '' || !path.isAbsolute(declared)) fail(404, 'workspace_unknown', '项目目录不可用。')
  const cwd = path.resolve(declared)
  const title = String(workspace.title || path.basename(cwd) || '项目')
  return { id: String(workspace.id || id), title, path: cwd }
}

async function inspectDocument(root, key) {
  const filename = DOCUMENTS[key]
  const pathOfDocument = documentPath(root, key)
  try {
    const stat = await fs.lstat(pathOfDocument).catch((error) => {
      if (error && error.code === 'ENOENT') return null
      throw error
    })
    if (stat && stat.isSymbolicLink()) fail(409, 'unsafe_file', '这份文档是符号链接，Folio 不会读取或改写链接目标。')
    if (stat && !stat.isFile()) fail(409, 'unsafe_file', '这份文档的位置不是普通文件，Folio 不会改写它。')
    return await readDocument(root, key)
  } catch (error) {
    if (!error || !error.status) throw error
    return { key, filename, path: pathOfDocument, exists: null, error: { code: error.code, message: error.message } }
  }
}

function withAutoDescription(workspace, document, autoStatus) {
  if (!document || document.key !== 'handoff') return document
  const auto = typeof document.content === 'string'
    ? describeAutoBlock(document.content)
    : { state: 'unavailable' }
  if (typeof autoStatus === 'function') {
    try {
      const run = autoStatus(workspace.path)
      if (run) auto.run = run
    } catch (_statusFailed) {}
  }
  return { ...document, auto }
}

export function createHandoffHandler({ workspaceRegistry, autoStatus }) {
  async function workspaceOfRequest(id) {
    const workspace = workspaceOfId(workspaceRegistry, id)
    let stat
    try {
      stat = await fs.lstat(workspace.path)
    } catch (_missing) {
      fail(404, 'workspace_unknown', '项目目录不可用。')
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) fail(404, 'workspace_unknown', '项目目录不可用。')
    return { id: workspace.id, title: workspace.title, path: workspace.path }
  }

  return async function handle(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://auraf.invalid')
      if (!url.pathname.startsWith('/auraf-handoff')) fail(404, 'not_found', 'Not found')
      const op = url.pathname.slice('/auraf-handoff'.length).replace(/\/+$/, '') || '/'
      if (req.method === 'GET' && op === '/memory') {
        return send(res, 200, { memory: readHostHeap() })
      }
      if (req.method === 'GET' && op === '/documents') {
        const workspace = await workspaceOfRequest(url.searchParams.get('workspace'))
        const documents = await Promise.all(Object.keys(DOCUMENTS).map(async (key) => (
          withAutoDescription(workspace, await inspectDocument(workspace.path, key), autoStatus)
        )))
        return send(res, 200, { workspace, documents })
      }
      if (req.method === 'POST' && op === '/save') {
        const value = await readJson(req)
        const workspace = await workspaceOfRequest(value.workspace)
        const document = await saveDocument(workspace.path, value.document, { content: value.content, revision: value.revision })
        return send(res, 200, { ok: true, workspace, document: withAutoDescription(workspace, document, autoStatus) })
      }
      if (req.method !== 'GET' && req.method !== 'POST') {
        res.setHeader('allow', 'GET, POST')
        fail(405, 'method_not_allowed', 'Method not allowed')
      }
      fail(404, 'not_found', 'Not found')
    } catch (error) {
      const status = Number(error && error.status) || 500
      const code = (error && error.code) || 'handoff_unavailable'
      if (!res.headersSent) {
        send(res, status, {
          error: code,
          message: status >= 500 ? '工作区文件服务暂时不可用，请稍后再试。' : String((error && error.message) || code),
          ...((error && error.extra) || {}),
        })
      } else {
        try { res.end() } catch (_ended) {}
      }
    }
  }
}
