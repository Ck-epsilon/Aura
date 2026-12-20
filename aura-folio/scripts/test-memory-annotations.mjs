// Real MemoryEngine + actual memory apply() + real HTTP listener; no mocked storage.
// Covers reader sidecar atomicity/corruption, HTTP limits, tool parity, recall cache
// invalidation after forget, restore, and byte-for-byte immutability of the source ledger.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const here = import.meta.dirname
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-annotations-'))
const root = path.join(tmp, 'memory-root'), home = path.join(tmp, 'home')
fs.mkdirSync(root); fs.mkdirSync(home)
process.env.AURAFOLIO_MEMORY_ROOT = root; process.env.DSH_HOME = home
const mod = await import(pathToFileURL(path.join(here, '../packages/memory/index.js')).href)
const { apply, __memoryInternals: I } = mod
let passed = 0
const ok = (label, condition, detail) => { assert.ok(condition, label + (detail === undefined ? '' : ' ' + JSON.stringify(detail))); passed++; console.log('PASS', label) }
const eq = (label, a, b) => { assert.deepEqual(a, b, label); passed++; console.log('PASS', label) }
const cwd = 'E:\\isolated-tests\\annotations-project'
const idWorkspace = 'w-annotations'
const tools = new Map(), listeners = new Map(), disposers = []
let handler
apply({
  webServer: { register(route) { handler = route.handler; assert.equal(route.kind, 'prefix'); assert.equal(route.path, '/auraf-memory'); return () => {} } },
  workspaceRegistry: { get(id) { return id === idWorkspace ? { id, path: cwd, title: '旁注测试' } : undefined } },
  tools: { register(tool) { tools.set(tool.name, tool) } },
  effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
  on(event, fn) { listeners.set(event, fn) },
  get() { return undefined },
})
ok('real apply registered route and three memory tools', typeof handler === 'function' && ['memory_search', 'memory_fetch', 'memory_status'].every(n => tools.has(n)))
const engine = I.engineFor(cwd)
const old = ['第一条 alphaonly 关于方案与取舍的原文，memoryneedle 可检索。', '第二条 betaonly 记录界面与构建，memoryneedle 可检索。', '第三条 gammaonly 记录隐私与权限，memoryneedle 可检索。', '第四条 deltaonly 记录发布与回滚，memoryneedle 可检索。']
const rows = old.map((text, i) => engine.append({ role: i % 2 ? 'assistant' : 'user', text, sessionId: 'base', ts: 1700000000000 + i }))
for (let n = 0; n < 85; n++) engine.append({ role: 'assistant', text: 'recentneedle bulk record ' + n + ' padding for the eighty-record overview window', sessionId: 'bulk', ts: 1700000100000 + n })
engine.flush()
const r1 = rows[0].id, r2 = rows[1].id, r3 = rows[2].id, r4 = rows[3].id
const hashTree = () => Object.fromEntries(['journal.jsonl', ...fs.readdirSync(engine.blocksDir).map(n => 'blocks/' + n)].map(n => [n, crypto.createHash('sha256').update(fs.readFileSync(path.join(engine.dir, n))).digest('hex')]))
let baseHashes = hashTree()
const blank = I.annotations(engine)
eq('missing sidecar reads as an empty v1 reader layer', [blank.pins, blank.notes, blank.forgotten], [{}, {}, {}])
const file = I.annotationFile(engine)

const server = http.createServer((req, res) => { handler(req, res).catch(error => { res.statusCode = 500; res.end(String(error)) }) })
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + server.address().port + '/auraf-memory'
const get = async (op, query = {}) => { const r = await fetch(base + op + '?' + new URLSearchParams(query)); let body; try { body = await r.json() } catch {} return { status: r.status, headers: r.headers, body } }
const post = (value, headers = {}) => fetch(base + '/action', { method: 'POST', headers: { 'content-type': 'application/json', 'x-auraf-memory': '1', ...headers }, body: typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value) })
const act = async (id, action, extra = {}) => { const r = await post({ workspace: idWorkspace, id, action, ...extra }); return { status: r.status, body: await r.json() } }
const overview = async () => (await get('/overview', { workspace: idWorkspace })).body
const agent = { id: 's-recall', header: { id: 's-recall', cwd }, session: { header: { id: 's-recall', cwd } } }
try {
  let r = await get('/overview', { workspace: idWorkspace })
  ok('overview returns 89 source records and private response headers', r.status === 200 && r.body.counts.total === 89 && r.body.counts.visible === 89 && r.body.items.length === 80 && r.headers.get('cache-control') === 'no-store, max-age=0' && r.headers.get('x-content-type-options') === 'nosniff' && r.headers.get('referrer-policy') === 'no-referrer' && r.headers.get('x-auraf-memory') === '1', r.body.counts)
  eq('a missing annotation sidecar is not created by reads', fs.existsSync(file), false)

  let a = await act(r1, 'pin'); ok('pin accepts JSON + marker and returns matching annotation', a.status === 200 && a.body.ok && a.body.annotations.pinned === true && a.body.counts.pinned === 1, a)
  a = await act(r1, 'note', { text: '\r\n第一条的旁注\r\n  第二行保留  \r\n' }); ok('note normalizes newlines/trim and does not increase record total', a.status === 200 && a.body.annotations.note === '第一条的旁注\n  第二行保留' && a.body.counts.total === 89 && a.body.counts.notes === 1, a.body.annotations)
  let ov = await overview()
  ok('oldest pinned record is included ahead of recent 80 and shows both annotations', ov.items[0].id === r1 && ov.items[0].annotations.pinned === true && ov.items[0].annotations.note === '第一条的旁注\n  第二行保留' && ov.items.length === 81 && ov.items.filter(x => x.id === r1).length === 1)
  let raw = await get('/raw', { workspace: idWorkspace, id: r1 }); ok('raw includes separate annotations alongside exact original text', raw.status === 200 && raw.body.text === old[0] && raw.body.annotations.note === '第一条的旁注\n  第二行保留')
  ok('successful sidecar writes are atomic and leave no temporary files', fs.readdirSync(engine.dir).filter(n => n.startsWith('annotations.json.') && n.endsWith('.tmp')).length === 0 && fs.existsSync(file))
  const validBytes = fs.readFileSync(file)
  const realRename = fs.renameSync
  fs.renameSync = (from, to) => { if (path.resolve(to) === path.resolve(file)) throw new Error('injected rename failure'); return realRename(from, to) }
  let failed = false
  try { I.writeAnnotations(engine, { version: 1, updatedAt: 0, pins: {}, notes: {}, forgotten: { injected: 1 } }) } catch (e) { failed = /injected/.test(e.message) }
  finally { fs.renameSync = realRename }
  ok('injected atomic rename failure throws, keeps prior bytes, and cleans its temp file', failed && fs.readFileSync(file).equals(validBytes) && fs.readdirSync(engine.dir).filter(n => n.startsWith('annotations.json.') && n.endsWith('.tmp')).length === 0)

  a = await act(r1, 'forget'); ok('forget clears pin and note and reports suppression counts', a.status === 200 && a.body.forgotten === true && a.body.annotations.pinned === false && a.body.annotations.note === '' && a.body.counts.visible === 88 && a.body.counts.pinned === 0 && a.body.counts.notes === 0 && a.body.counts.forgotten === 1, a.body.counts)
  r = await get('/raw', { workspace: idWorkspace, id: r1 }); ok('raw read refuses forgotten id with 410 and explicit non-deletion wording', r.status === 410 && r.body.error === 'record_forgotten' && r.body.message.includes('仍保留历史字节'))
  r = await get('/search', { workspace: idWorkspace, q: 'memoryneedle', scope: 'all', limit: '10' }); ok('search never returns a forgotten id', r.status === 200 && r.body.items.length === 3 && r.body.items.every(x => x.id !== r1))
  ov = await overview(); ok('ordinary overview hides forgotten record even when memory is only pinned item', ov.items.every(x => x.id !== r1) && ov.counts.total === 89 && ov.counts.visible === 88)
  let list = await get('/forgotten', { workspace: idWorkspace }); ok('deliberate recovery list contains original full text and only forgotten ids', list.status === 200 && list.body.items.length === 1 && list.body.items[0].id === r1 && list.body.items[0].forgotten === true && list.body.items[0].text === old[0] && list.body.items[0].annotations.pinned === false)

  a = await act(r1, 'pin'); ok('forgotten record refuses pin', a.status === 409 && a.body.error === 'record_forgotten')
  a = await act(r1, 'note', { text: 'cannot attach while forgotten' }); ok('forgotten record refuses note', a.status === 409 && a.body.error === 'record_forgotten')
  a = await act(r1, 'restore'); ok('restore makes record visible again but does not invent old pin/note', a.status === 200 && a.body.forgotten === false && a.body.counts.forgotten === 0 && a.body.annotations.pinned === false && a.body.annotations.note === '')
  raw = await get('/raw', { workspace: idWorkspace, id: r1 }); ok('restored raw text is the original bytes decoded exactly', raw.status === 200 && raw.body.text === old[0])
  a = await act(r1, 'pin'); assert.equal(a.status, 200)
  a = await act(r2, 'pin'); assert.equal(a.status, 200)
  a = await act(r2, 'note', { text: '第二条的更正：仍不改写原文。' }); ok('second record carries separate pinned note', a.status === 200 && a.body.annotations.pinned === true && a.body.annotations.note === '第二条的更正：仍不改写原文。')
  r = await get('/search', { workspace: idWorkspace, q: 'memoryneedle', scope: 'all', limit: '2' }); ok('search places pinned visible result first and respects limit', r.status === 200 && r.body.items.length === 2 && r.body.items[0].id === r2 && r.body.items[0].annotations.pinned === true, r.body.items.map(x => x.id))
  a = await act(r1, 'forget'); assert.equal(a.status, 200)
  let t = await tools.get('memory_search').execute({ query: 'memoryneedle', scope: 'all', limit: 2 }, { agent })
  ok('memory_search tool over-fetches, drops forgotten id and preserves caller limit', t.hits.length === 2 && t.hits.every(h => h.id !== r1), t.hits.map(h => h.id))
  const fetched = await tools.get('memory_fetch').execute({ id: r2 }, { agent })
  ok('memory_fetch tool wraps visible original with same annotations', fetched.text === old[1] && fetched.annotations.pinned === true && fetched.annotations.note === '第二条的更正：仍不改写原文。')
  const hiddenFetch = await tools.get('memory_fetch').execute({ id: r1 }, { agent })
  ok('memory_fetch tool fails closed for forgotten id without raw text', hiddenFetch.text === '' && hiddenFetch.forgotten === true)
  let status = await tools.get('memory_status').execute({}, { agent })
  ok('memory_status reports same visible/pinned/notes/forgotten counts as API', status.records === 89 && status.visible === 88 && status.pinned === 1 && status.notes === 1 && status.forgotten === 1, status)

  // Limits, malformed requests, and hostile identifiers on a real HTTP socket.
  const withoutMarker = await post({ workspace: idWorkspace, id: r2, action: 'unpin' }, { 'x-auraf-memory': '' }); eq('missing marker is refused', withoutMarker.status, 403)
  const wrongType = await post({ workspace: idWorkspace }, { 'content-type': 'text/plain' }); eq('non-JSON content type is refused', wrongType.status, 415)
  eq('empty body is refused', (await post('')).status, 400)
  eq('malformed JSON is refused', (await post('{broken')).status, 400)
  eq('JSON array body is refused', (await post('[]')).status, 400)
  eq('body above 64 KiB is refused before parse', (await post(JSON.stringify({ x: 'a'.repeat(70 * 1024) }))).status, 413)
  a = await act(r2, 'explode'); ok('unknown action is refused without changing state', a.status === 400 && a.body.error === 'action_unknown' && (await overview()).counts.pinned === 1)
  a = await act(r2, 'note', { text: '界'.repeat(4001) }); ok('4001-character note is refused', a.status === 413 && a.body.error === 'note_too_long')
  a = await act(r2, 'note', { text: 42 }); ok('non-string note is refused', a.status === 400 && a.body.error === 'note_required')
  r = await get('/raw', { workspace: idWorkspace, id: '../../annotations' }); ok('path-like memory id is just an unknown id', r.status === 404 && r.body.error === 'record_missing')
  r = await get('/raw', { workspace: idWorkspace, id: 'x'.repeat(201) }); ok('overlong memory id is rejected', r.status === 400 && r.body.error === 'id_required')
  r = await get('/overview', { workspace: '../outside' }); ok('unknown workspace id is not resolved as path', r.status === 404 && r.body.error === 'workspace_unknown')
  eq('unknown route is 404', (await get('/not-a-route', { workspace: idWorkspace })).status, 404)
  let rr = await fetch(base + '/overview', { method: 'PUT' }); ok('method is limited and advertises Allow', rr.status === 405 && rr.headers.get('allow') === 'GET, POST')
  a = await act(r2, 'note', { text: '界'.repeat(4000) }); ok('exactly 4000-character note is accepted', a.status === 200 && a.body.annotations.note.length === 4000)
  a = await act(r2, 'note', { text: ' \r\n\t ' }); ok('blank note deletes rather than storing empty annotation', a.status === 200 && a.body.annotations.note === '' && a.body.counts.notes === 0)

  // Cached automatic recall and every model tool must agree after forget.
  a = await act(r3, 'note', { text: '第三条旁注用于缓存测试' }); assert.equal(a.status, 200)
  eq('journal and every original block remain byte-for-byte identical across reader annotations', hashTree(), baseHashes)
  const capture = listeners.get('session/event')
  capture({ header: { id: 's-recall', cwd }, id: 's-recall' }, { type: 'user/message', seq: 501, data: { content: '之前我们讨论过 memoryneedle 的方案吗？' } })
  engine.flush()
  baseHashes = hashTree() // the one new source record comes from actual session capture, not a reader action
  let hint = I.buildHint(agent)
  ok('captured trigger computes a cached recall from visible original passages', hint.includes('betaonly') && hint.includes('deltaonly') && !hint.includes('alphaonly'), hint.slice(0, 600))
  a = await act(r2, 'forget'); assert.equal(a.status, 200)
  a = await act(r3, 'forget'); assert.equal(a.status, 200)
  hint = I.buildHint(agent)
  ok('cached recall projected after later forget drops newly hidden passages immediately', !hint.includes('betaonly') && !hint.includes('gammaonly') && hint.includes('deltaonly') && hint.includes('可检索原文已落盘'), hint.slice(0, 500))
  t = await tools.get('memory_search').execute({ query: 'memoryneedle', scope: 'all', limit: 1 }, { agent })
  ok('tool result budget still met when multiple top hits are suppressed', t.hits.length === 1 && ![r1, r2, r3].includes(t.hits[0].id), t.hits)
  status = await tools.get('memory_status').execute({}, { agent })
  ok('status after three forgotten records stays consistent', status.records === 90 && status.visible === 87 && status.pinned === 0 && status.notes === 0 && status.forgotten === 3, status)

  // Valid source ledger is immutable across all the above reader actions.
  eq('journal and every original block remain byte-for-byte identical', hashTree(), baseHashes)

  // Corruption is explicit and fails closed, including previously cached model context.
  const saved = fs.readFileSync(file)
  fs.writeFileSync(file, '{ not valid json')
  assert.throws(() => I.annotations(engine), /unreadable/)
  r = await get('/overview', { workspace: idWorkspace }); ok('corrupt sidecar produces explicit generic 500 on reads', r.status === 500 && r.body.error === 'memory_unavailable' && !JSON.stringify(r.body).includes('alphaonly'))
  eq('corrupt sidecar also fails raw reads explicitly', (await get('/raw', { workspace: idWorkspace, id: r4 })).status, 500)
  eq('corrupt sidecar fails search explicitly', (await get('/search', { workspace: idWorkspace, q: 'memoryneedle' })).status, 500)
  eq('corrupt sidecar fails writes explicitly', (await act(r4, 'pin')).status, 500)
  hint = I.buildHint(agent)
  ok('cached recall fails closed on corrupt sidecar: no original markers and a readable warning', hint.includes('旁注暂时不可读') && !['alphaonly', 'betaonly', 'gammaonly', 'deltaonly', 'recentneedle'].some(x => hint.includes(x)), hint)
  for (const name of ['memory_search', 'memory_fetch', 'memory_status']) {
    let threw = false
    try { await tools.get(name).execute(name === 'memory_search' ? { query: 'memoryneedle', scope: 'all' } : name === 'memory_fetch' ? { id: r4 } : {}, { agent }) } catch (_) { threw = true }
    ok(name + ' surfaces corrupt reader state instead of returning blank suppression', threw)
  }
  ok('failed reads/writes do not silently overwrite corrupt sidecar or source ledger', fs.readFileSync(file, 'utf8') === '{ not valid json' && JSON.stringify(hashTree()) === JSON.stringify(baseHashes))
  fs.writeFileSync(file, saved)
  ok('restoring the exact sidecar bytes restores access to ordinary original text', (await get('/raw', { workspace: idWorkspace, id: r4 })).status === 200)
  eq('all clean valid sidecar bytes were recoverable after corruption', I.annotations(engine).forgotten && Object.keys(I.annotations(engine).forgotten).length, 3)
  fs.writeFileSync(path.join(here, '../docs/evidence/2026-12-20-memory-annotations.json'), JSON.stringify({ passed, generatedAt: new Date().toISOString(), engine: 'real MemoryEngine, real apply(), real HTTP listener', tempDataRemoved: true, journalBlocksUnchanged: true }, null, 2) + '\n')
  console.log('MEMORY_ANNOTATIONS_ALL_PASS checks=' + passed)
} finally {
  await new Promise(resolve => server.close(resolve))
  for (const dispose of disposers.reverse()) { try { dispose() } catch {} }
  fs.rmSync(tmp, { recursive: true, force: true })
}
