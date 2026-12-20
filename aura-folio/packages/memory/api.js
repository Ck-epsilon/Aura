/**
 * Same-origin, authenticated HTTP face of the workspace memory ledger.
 *
 * The browser never supplies a filesystem path: it names a registered workspace
 * id and the Host resolves that id through workspaceRegistry. WebServer's default
 * auth applies (a live authenticated Peer is required, including remote pages).
 * Mutations additionally require a JSON content type and a custom marker header,
 * so a cross-site HTML form cannot pin, annotate, or forget a record.
 */
const MAX_BODY = 64 * 1024
const MAX_NOTE = 4000

function send(res, status, value, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(value))
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store, max-age=0',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-auraf-memory': '1',
    ...extraHeaders,
  })
  res.end(body)
}

function fail(status, code, message) {
  const error = new Error(message || code)
  error.status = status
  error.code = code
  throw error
}

async function readJson(req) {
  const type = String(req.headers['content-type'] || '').toLowerCase()
  if (!type.startsWith('application/json')) fail(415, 'json_required', '请以 JSON 提交记忆操作。')
  if (req.headers['x-auraf-memory'] !== '1') fail(403, 'marker_required', '缺少 AuraFolio 请求标记。')
  const declared = Number(req.headers['content-length'] || 0)
  if (declared > MAX_BODY) fail(413, 'too_large', '操作内容超过 64 KiB。')
  const chunks = []
  let size = 0
  try {
    for await (const chunk of req) {
      size += chunk.length
      if (size > MAX_BODY) fail(413, 'too_large', '操作内容超过 64 KiB。')
      chunks.push(chunk)
    }
  } catch (error) {
    if (error && error.status) throw error
    fail(400, 'body_unreadable', '无法读取操作内容。')
  }
  if (size === 0) fail(400, 'body_required', '缺少操作内容。')
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'invalid_body', '操作内容必须是对象。')
    return value
  } catch (error) {
    if (error && error.status) throw error
    fail(400, 'invalid_json', '操作内容不是有效的 JSON。')
  }
}

export function createMemoryHandler(deps) {
  const { workspaceRegistry, engineFor, annotations, writeAnnotations, annotate, log } = deps
  function workspaceOfId(id) {
    if (typeof id !== 'string' || id.length < 1 || id.length > 160) fail(400, 'workspace_required', '缺少有效的项目标识。')
    let workspace
    try { workspace = workspaceRegistry.get(id) } catch (_noGet) { workspace = undefined }
    if (!workspace) fail(404, 'workspace_unknown', '这个项目不在当前工作区登记中。')
    const cwd = String(workspace.path || '')
    if (cwd === '' || typeof cwd !== 'string') fail(404, 'workspace_unknown', '项目目录不可用。')
    return { id: String(workspace.id || id), title: String(workspace.title || cwd.split(/[\\/]/).filter(Boolean).pop() || '项目'), cwd }
  }
  function counts(engine, ann) {
    const stats = engine.stats()
    const forgotten = Object.keys(ann.forgotten).length
    return { total: stats.records, visible: Math.max(0, stats.records - forgotten), pinned: Object.keys(ann.pins).length, notes: Object.keys(ann.notes).length, forgotten, shards: stats.shards }
  }
  function overview(engine, workspace) {
    const ann = annotations(engine)
    const records = engine.readJournal()
    const items = []
    const seen = new Set()
    // Pins are visible even when the record is older than the recent window.
    const pinIds = Object.keys(ann.pins).sort((a, b) => Number(ann.pins[b]) - Number(ann.pins[a]))
    for (const id of pinIds) {
      if (ann.forgotten[id]) continue
      const record = engine.fetch(id)
      if (record) { items.push(annotate(record, ann)); seen.add(id) }
    }
    let recent = 0
    for (let index = records.length - 1; index >= 0 && recent < 80; index -= 1) {
      const id = records[index].id
      if (ann.forgotten[id] || seen.has(id)) continue
      const record = engine.fetch(id)
      if (!record) continue
      items.push(annotate(record, ann)); seen.add(id); recent += 1
    }
    return { workspace: { id: workspace.id, title: workspace.title }, counts: counts(engine, ann), items }
  }
  // Recovery is a deliberate, separate view: forgotten records never appear in
  // the ordinary overview, search, raw read or automatic recall. This list is
  // the one place the reader can see what was set aside and restore it.
  function forgotten(engine, workspace) {
    const ann = annotations(engine)
    const items = []
    for (const id of Object.keys(ann.forgotten)) {
      const record = engine.fetch(id)
      if (record) items.push({ ...annotate(record, ann), forgotten: true })
    }
    items.sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0))
    return { workspace: { id: workspace.id, title: workspace.title }, counts: counts(engine, ann), items }
  }
  async function search(engine, url) {
    const query = String(url.searchParams.get('q') || '').trim().slice(0, 400)
    if (query === '') return { query: '', items: [] }
    const ann = annotations(engine)
    const requested = Math.max(1, Math.min(80, Number(url.searchParams.get('limit')) || 30))
    const scope = url.searchParams.get('scope') === 'recent' ? 'recent' : 'all'
    const rows = engine.syncSearch(query, { scope, limit: requested + Object.keys(ann.forgotten).length })
    const pinned = []
    const other = []
    for (const row of rows) {
      if (ann.forgotten[row.id]) continue
      const record = engine.fetch(row.id)
      if (!record) continue
      const value = annotate(record, ann)
      if (value.annotations.pinned) pinned.push(value)
      else other.push(value)
      if (pinned.length + other.length >= requested) break
    }
    return { query, scope, items: pinned.concat(other) }
  }
  return async function handle(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://auraf.invalid')
      if (!url.pathname.startsWith('/auraf-memory')) fail(404, 'not_found', 'Not found')
      const op = url.pathname.slice('/auraf-memory'.length).replace(/\/+$/, '') || '/'
      if (req.method === 'GET' && op === '/overview') {
        const workspace = workspaceOfId(url.searchParams.get('workspace'))
        return send(res, 200, overview(engineFor(workspace.cwd), workspace))
      }
      if (req.method === 'GET' && op === '/forgotten') {
        const workspace = workspaceOfId(url.searchParams.get('workspace'))
        return send(res, 200, forgotten(engineFor(workspace.cwd), workspace))
      }
      if (req.method === 'GET' && op === '/search') {
        const workspace = workspaceOfId(url.searchParams.get('workspace'))
        const payload = await search(engineFor(workspace.cwd), url)
        const ann = annotations(engineFor(workspace.cwd))
        return send(res, 200, { ...payload, counts: counts(engineFor(workspace.cwd), ann) })
      }
      if (req.method === 'GET' && op === '/raw') {
        const workspace = workspaceOfId(url.searchParams.get('workspace'))
        const id = String(url.searchParams.get('id') || '')
        if (id === '' || id.length > 200) fail(400, 'id_required', '缺少记忆编号。')
        const engine = engineFor(workspace.cwd)
        const record = engine.fetch(id)
        if (!record) fail(404, 'record_missing', '这条记忆不存在。')
        const ann = annotations(engine)
        if (ann.forgotten[id]) fail(410, 'record_forgotten', '这条记忆已选择不再记起；只追加的本地原账本仍保留历史字节。')
        return send(res, 200, annotate(record, ann))
      }
      if (req.method === 'POST' && op === '/action') {
        const value = await readJson(req)
        const workspace = workspaceOfId(value.workspace)
        const id = typeof value.id === 'string' ? value.id : ''
        const action = String(value.action || '')
        if (id === '' || id.length > 200) fail(400, 'id_required', '缺少记忆编号。')
        const engine = engineFor(workspace.cwd)
        const record = engine.fetch(id)
        if (!record) fail(404, 'record_missing', '这条记忆不存在。')
        const ann = annotations(engine)
        const now = Date.now()
        if (action === 'pin') {
          if (ann.forgotten[id]) fail(409, 'record_forgotten', '已忘掉的记忆不能置顶。')
          ann.pins[id] = now
        } else if (action === 'unpin') {
          delete ann.pins[id]
        } else if (action === 'note') {
          if (ann.forgotten[id]) fail(409, 'record_forgotten', '已忘掉的记忆不能补充注记。')
          if (typeof value.text !== 'string') fail(400, 'note_required', '补充内容必须是文字。')
          const text = value.text.replace(/\r\n/g, '\n').trim()
          if (text.length > MAX_NOTE) fail(413, 'note_too_long', '补充最多 4000 字。')
          if (text === '') delete ann.notes[id]
          else ann.notes[id] = { text, updatedAt: now }
        } else if (action === 'forget') {
          ann.forgotten[id] = now
          delete ann.pins[id]
          delete ann.notes[id]
        } else if (action === 'restore') {
          delete ann.forgotten[id]
        } else fail(400, 'action_unknown', '不支持这个记忆操作。')
        writeAnnotations(engine, ann)
        const latest = annotations(engine)
        return send(res, 200, { ok: true, id, action, annotations: annotate(record, latest).annotations, forgotten: Boolean(latest.forgotten[id]), counts: counts(engine, latest) })
      }
      if (req.method !== 'GET' && req.method !== 'POST') {
        res.setHeader('allow', 'GET, POST')
        fail(405, 'method_not_allowed', 'Method not allowed')
      }
      fail(404, 'not_found', 'Not found')
    } catch (error) {
      const status = Number(error && error.status) || 500
      const code = (error && error.code) || 'memory_unavailable'
      if (status >= 500) { try { log('ledger API failure: ' + String((error && error.stack) || error)) } catch (_logFailed) {} }
      if (!res.headersSent) send(res, status, { error: code, message: status >= 500 ? '记忆服务暂时不可用，请稍后再试。' : String((error && error.message) || code) })
      else try { res.end() } catch (_ended) {}
    }
  }
}
