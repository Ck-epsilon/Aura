/**
 * Query worker: opens one shard database read-only and answers one query. Spawned
 * only when a search has to touch more than one shard (dynamic fan-out), then kept
 * warm for a minute.
 *
 * worker_threads does not have `process.send` — messages go through `parentPort`.
 */
const { parentPort } = require('node:worker_threads')
const { DatabaseSync } = require('node:sqlite')

parentPort.on('message', (request) => {
  try {
    const db = new DatabaseSync(request.dbPath)
    const rows = db
      .prepare('SELECT rowid, bm25(mem_fts) AS score FROM mem_fts WHERE mem_fts MATCH ? ORDER BY rank LIMIT ?')
      .all(request.match, Math.max(request.limit * 4, 20))
    const out = []
    const lookup = db.prepare('SELECT id, ts, sessionId, role FROM records WHERE rowid = ?')
    for (const row of rows) {
      const meta = lookup.get(Number(row.rowid))
      if (!meta) continue
      const ts = Number(meta.ts)
      if (request.from > 0 && ts < request.from) continue
      if (request.to > 0 && ts > request.to) continue
      out.push({ id: meta.id, ts, sessionId: meta.sessionId, role: meta.role, score: Number(row.score) })
    }
    db.close()
    parentPort.postMessage({ ok: true, rows: out })
  } catch (error) {
    parentPort.postMessage({ ok: false, error: String((error && error.message) || error) })
  }
})
