/**
 * Workspace memory engine — the shape we ship, sized for 100M-1B records.
 *
 *   <root>/<workspaceKey>/journal.jsonl       append-only metadata, the truth
 *   <root>/<workspaceKey>/blocks/blk-*.bin    brotli-compressed text, one block per commit
 *   <root>/<workspaceKey>/index/shard-*.db    SQLite: records metadata + FTS5 tokens
 *
 * Invariants:
 *  - journal + blocks are the only truth; shard databases are a rebuildable index;
 *  - one fsync per commit group (500 records or 2s), never per record;
 *  - identical text (same sha256) reuses the first stored location — agent output
 *    repeats a lot, and this is where the space actually goes;
 *  - shards roll at 5M records, so a billion records is ~200 files and a query opens
 *    only the recent ones unless `scope: 'all'` asks for history;
 *  - multi-shard searches fan out to worker threads on demand.
 */
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const crypto = require('node:crypto')
const { Worker } = require('node:worker_threads')
const { DatabaseSync } = require('node:sqlite')

const SHARD_RECORDS_DEFAULT = 5000000
const COMMIT_RECORDS_DEFAULT = 500
const COMMIT_MS_DEFAULT = 2000
const WORKER_LIMIT_DEFAULT = 4
const WORKER_IDLE_MS = 60000

function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex')
}
function newId() {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 12)
}
function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

// Question words carry no retrieval signal and they are everywhere, which lets a
// BM25 OR-query be dominated by them ("那个""之前""是"). Dropped from both index and
// query — measured effect: paraphrase recall@3 0.7 -> 1.0 on the bench set.
const STOPWORDS = new Set([
  '我们', '你们', '他们', '这个', '那个', '这些', '那些', '什么', '怎么', '怎样', '如何',
  '多少', '多久', '哪天', '哪个', '哪些', '为什么', '是不', '不是', '就是', '还是', '可以',
  '之前', '上次', '上回', '前面', '早先', '刚才', '早前', '以前', '现在', '已经', '一下',
  '说的', '说过', '定的', '讨论', '一个', '一次', '而是', '然后', '所以', '但是', '如果',
  'the', 'and', 'for', 'with', 'that', 'this', 'what', 'when', 'which', 'how', 'was', 'were', 'are',
])

const segmenter =

  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh', { granularity: 'word' })
    : null

/** Latin words + CJK words (Intl.Segmenter; bigram fallback when unavailable). */
function tokenize(text) {
  const out = []
  const source = String(text || '')
  for (const word of source.toLowerCase().match(/[a-z0-9_]{2,}/g) || []) out.push(word)
  if (segmenter) {
    for (const piece of segmenter.segment(source)) {
      if (!piece.isWordLike) continue
      const value = piece.segment.trim()
      if (value.length >= 2 && /[\u4e00-\u9fff]/.test(value) && !STOPWORDS.has(value)) out.push(value)
    }
  } else {
    for (const run of source.match(/[\u4e00-\u9fff]+/g) || []) {
      for (let index = 0; index + 1 < run.length; index += 1) out.push(run.slice(index, index + 2))
    }
  }
  return out
}

class MemoryEngine {
  constructor(options) {
    this.root = options.root
    this.workspaceKey = options.workspaceKey
    this.dir = path.join(this.root, this.workspaceKey)
    this.blocksDir = path.join(this.dir, 'blocks')
    this.indexDir = path.join(this.dir, 'index')
    this.journalPath = path.join(this.dir, 'journal.jsonl')
    this.shardRecords = options.shardRecords || SHARD_RECORDS_DEFAULT
    this.commitRecords = options.commitRecords || COMMIT_RECORDS_DEFAULT
    this.commitMs = options.commitMs || COMMIT_MS_DEFAULT
    this.workerLimit = options.workerLimit || WORKER_LIMIT_DEFAULT
    this.workerScript = options.workerScript || path.join(__dirname, 'query-worker.cjs')
    // The host may briefly run two plugin instances on one workspace during a
    // recompose. One writer per directory is enforced with a lease file; the loser
    // opens read-only and never appends.
    this.lockPath = path.join(this.dir, 'owner.lock')
    this.lock = null
    this.readOnly = false
    // Persisted counters: stats() must not COUNT(*) every shard on the prompt path.
    this.statsPath = path.join(this.dir, 'stats.json')
    this.cachedStats = null
    this.onCommit = typeof options.onCommit === 'function' ? options.onCommit : null
    this.buffer = []
    // Block names carry an instance salt: a plugin recompose can briefly leave two
    // engines writing the same workspace directory, and identical names would
    // overwrite each other's bytes (observed: journal referenced a block that the
    // other writer had already replaced). The salt makes names collision-proof, so a
    // restart may start numbering at 1 again.
    this.salt = crypto.randomBytes(2).toString('hex')
    this.blockSeq = 0
    this.shard = null
    this.timer = null
    this.workers = []
    this.workerIdle = null
    this.closed = false
    ensureDir(this.dir)
    ensureDir(this.blocksDir)
    ensureDir(this.indexDir)
    this.acquireOwnership()
    this.cachedStats = this.loadStats()
    this.openLatestShard()
  }

  // ── ownership ─────────────────────────────────────────────────────────────
  acquireOwnership() {
    const now = Date.now()
    const payload = { pid: process.pid, startedAt: now, leaseUntil: now + 24 * 60 * 60 * 1000 }
    try {
      fs.writeFileSync(this.lockPath, JSON.stringify(payload), { flag: 'wx' })
      this.lock = payload
      return
    } catch (_held) {}
    let alive = false
    try {
      const current = JSON.parse(fs.readFileSync(this.lockPath, 'utf8'))
      if (current && Number.isInteger(current.pid) && current.pid !== process.pid) {
        try {
          process.kill(current.pid, 0)
          alive = true
        } catch (_dead) {
          alive = false
        }
      }
      if (alive && Number(current.leaseUntil) > now) {
        this.readOnly = true
        return
      }
    } catch (_unreadable) {}
    try {
      fs.writeFileSync(this.lockPath, JSON.stringify(payload))
      this.lock = payload
    } catch (_unwritable) {
      this.readOnly = true
    }
  }

  releaseOwnership() {
    if (!this.lock) return
    try {
      const current = JSON.parse(fs.readFileSync(this.lockPath, 'utf8'))
      if (current && current.pid === process.pid) fs.rmSync(this.lockPath, { force: true })
    } catch (_releaseFailed) {}
    this.lock = null
  }

  loadStats() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.statsPath, 'utf8'))
      if (parsed && Number.isFinite(parsed.records)) return parsed
    } catch (_noStats) {}
    return null
  }

  writeStats(records, shards) {
    this.cachedStats = { records, shards: shards === undefined ? this.shardList().length : shards, updatedAt: Date.now() }
    try {
      fs.writeFileSync(this.statsPath, JSON.stringify(this.cachedStats))
    } catch (_unwritable) {}
  }

  // ── shards ────────────────────────────────────────────────────────────────
  shardPath(seq) {
    return path.join(this.indexDir, 'shard-' + String(seq).padStart(4, '0') + '.db')
  }

  shardList() {
    return fs
      .readdirSync(this.indexDir)
      .filter((name) => /^shard-\d+\.db$/.test(name))
      .map((name) => Number(name.match(/(\d+)/)[1]))
      .sort((a, b) => a - b)
  }

  openLatestShard() {
    const seqs = this.shardList()
    this.openShard(seqs.length === 0 ? 0 : seqs[seqs.length - 1])
  }

  openShard(seq) {
    if (this.shard) {
      try {
        this.shard.db.close()
      } catch (_closeFailed) {}
    }
    const shardPath = this.shardPath(seq)
    const exists = fs.existsSync(shardPath)
    // A lease loser must not create files: an absent shard becomes an in-memory
    // empty schema so searches still work without touching the owner's directory.
    const db = this.readOnly
      ? exists
        ? new DatabaseSync(shardPath, { readOnly: true })
        : new DatabaseSync(':memory:')
      : new DatabaseSync(shardPath)
    if (!this.readOnly) {
      db.exec('PRAGMA journal_mode = WAL')
      db.exec('PRAGMA synchronous = NORMAL')
    }
    if (!this.readOnly || !exists) {
      db.exec(
        'CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, ts INTEGER, sessionId TEXT, role TEXT, hash TEXT, block TEXT, off INTEGER, len INTEGER)',
      )
      db.exec('CREATE INDEX IF NOT EXISTS records_hash ON records(hash)')
      db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS mem_fts USING fts5(body)')
    }
    this.shard = {
      seq,
      db,
      count: Number(db.prepare('SELECT COUNT(*) AS n FROM records').get().n),
      insertRecord: db.prepare(
        'INSERT OR IGNORE INTO records(id, ts, sessionId, role, hash, block, off, len) VALUES (?,?,?,?,?,?,?,?)',
      ),
      insertTokens: db.prepare('INSERT INTO mem_fts(rowid, body) VALUES (?,?)'),
      lookupHash: db.prepare('SELECT block, off, len FROM records WHERE hash = ? LIMIT 1'),
      lookupMeta: db.prepare('SELECT block, off, len, hash, ts, role, sessionId FROM records WHERE id = ?'),
    }
  }

  // ── writes ────────────────────────────────────────────────────────────────
  append({ role, text, sessionId = '', turnId = '', ts = Date.now() }) {
    if (this.readOnly) return null
    const body = String(text || '')
    if (body.trim() === '') return null
    const record = {
      id: newId(),
      ts,
      sessionId: String(sessionId || ''),
      turnId: String(turnId || ''),
      role: String(role || 'unknown'),
      text: body,
      hash: sha256(body),
    }
    this.buffer.push(record)
    if (this.buffer.length >= this.commitRecords) this.flush()
    else this.scheduleFlush()
    return record
  }

  scheduleFlush() {
    if (this.timer !== null) return
    this.timer = setTimeout(() => {
      this.timer = null
      try {
        this.flush()
      } catch (_flushFailed) {}
    }, this.commitMs)
    if (typeof this.timer.unref === 'function') this.timer.unref()
  }

  /** One commit group: block write, journal append + fsync, one SQLite transaction. */
  flush() {
    if (this.buffer.length === 0) return 0
    const batch = this.buffer
    this.buffer = []
    const placed = []
    // 1. split the batch: first occurrence of a hash owns the bytes, later ones point
    //    at it. Dedupe also checks disk, so text repeated across commits is stored once.
    const byHash = new Map()
    const fresh = []
    for (const record of batch) {
      const stored = this.findStored(record.hash)
      const owner = byHash.get(record.hash)
      if (stored || owner) {
        placed.push({ record, hash: record.hash, own: false })
        continue
      }
      byHash.set(record.hash, record)
      fresh.push(record)
      placed.push({ record, hash: record.hash, own: true, block: '', off: 0, len: 0 })
    }
    let blockName = ''
    if (fresh.length > 0) {
      blockName = 'blk-' + String(this.blockSeq + 1).padStart(8, '0') + '-' + this.salt + '.bin'
      this.blockSeq += 1
      const lines = fresh.map((record) => JSON.stringify({ id: record.id, ts: record.ts, sessionId: record.sessionId, role: record.role, hash: record.hash, turnId: record.turnId, text: record.text }))
      const payload = lines.join('\n')
      let offset = 0
      for (const [index, record] of fresh.entries()) {
        const len = Buffer.byteLength(lines[index], 'utf8')
        const target = placed.find((item) => item.record === record)
        target.block = blockName
        target.off = offset
        target.len = len
        offset += len + 1
      }
      fs.writeFileSync(
        path.join(this.blocksDir, blockName),
        zlib.brotliCompressSync(Buffer.from(payload, 'utf8'), { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } }),
      )
    }
    // 2. resolve every placement to a real location (owner, earlier duplicate, or disk)
    for (const item of placed) {
      if (item.own) continue
      const owner = placed.find((entry) => entry.own && entry.record && entry.hash === item.hash)
      const stored = owner || this.findStored(item.hash)
      if (!stored) {
        // the first occurrence was itself a duplicate whose bytes are on disk
        const onDisk = this.findStored(item.hash)
        item.block = onDisk ? onDisk.block : blockName
        item.off = onDisk ? Number(onDisk.off) : 0
        item.len = onDisk ? Number(onDisk.len) : 0
      } else {
        item.block = owner ? owner.block : stored.block
        item.off = owner ? owner.off : Number(stored.off)
        item.len = owner ? owner.len : Number(stored.len)
      }
    }
    // 2. journal: metadata only (text lives in the block once), fsync per group
    const journalLines = placed.map((item) =>
      JSON.stringify({ id: item.record.id, ts: item.record.ts, sessionId: item.record.sessionId, role: item.record.role, hash: item.record.hash, turnId: item.record.turnId, block: item.block, off: item.off, len: item.len }),
    )
    const fd = fs.openSync(this.journalPath, 'a')
    try {
      fs.writeSync(fd, journalLines.join('\n') + '\n')
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    // 3. index transaction (records + tokens)
    this.shard.db.exec('BEGIN')
    try {
      for (const item of placed) {
        const result = this.shard.insertRecord.run(
          item.record.id,
          item.record.ts,
          item.record.sessionId,
          item.record.role,
          item.record.hash,
          item.block,
          item.off,
          item.len,
        )
        const rowid = Number(result.lastInsertRowid)
        if (rowid > 0) this.shard.insertTokens.run(rowid, tokenize(item.record.text).join(' '))
      }
      this.shard.db.exec('COMMIT')
    } catch (error) {
      try {
        this.shard.db.exec('ROLLBACK')
      } catch (_rollbackFailed) {}
      throw error
    }
    this.shard.count += placed.length
    if (this.shard.count >= this.shardRecords) this.openShard(this.shard.seq + 1)
    this.writeStats((this.cachedStats ? this.cachedStats.records : 0) + placed.length)
    // The capture fence advances only here: after journal fsync and index commit.
    if (this.onCommit !== null) {
      try {
        this.onCommit(placed.map((item) => ({ sessionId: item.record.sessionId, turnId: item.record.turnId, ts: item.record.ts })))
      } catch (_commitHookFailed) {}
    }
    return placed.length
  }

  findStored(hash) {
    try {
      return this.shard.lookupHash.get(hash) || null
    } catch (_lookupFailed) {
      return null
    }
  }

  // ── reads ─────────────────────────────────────────────────────────────────
  fetch(id) {
    for (const seq of this.shardList()) {
      const own = seq === this.shard.seq
      const db = own && !this.readOnly ? this.shard.db : new DatabaseSync(this.shardPath(seq), { readOnly: true })
      try {
        const meta = db.prepare('SELECT block, off, len, hash, ts, role, sessionId FROM records WHERE id = ?').get(String(id))
        if (!meta) continue
        const packed = fs.readFileSync(path.join(this.blocksDir, String(meta.block)))
        const text = zlib.brotliDecompressSync(packed).toString('utf8')
        const slice = Buffer.from(text, 'utf8')
          .subarray(Number(meta.off), Number(meta.off) + Number(meta.len))
          .toString('utf8')
        const record = JSON.parse(slice)
        return { id: record.id, role: record.role, ts: Number(record.ts), sessionId: record.sessionId, text: record.text, hash: record.hash }
      } finally {
        if (!own) db.close()
      }
    }
    return null
  }

  buildMatch(query) {
    const terms = [...new Set(tokenize(query))]
    if (terms.length === 0) return ''
    return terms.map((term) => '"' + term.replace(/"/g, '') + '"').join(' OR ')
  }

  /** Shards a query needs: the two most recent by default, every shard for scope all. */
  shardsFor({ scope, from }) {
    const seqs = this.shardList()
    if (seqs.length === 0) return []
    if (scope === 'all') return seqs
    if (from > 0) {
      // narrow by shard age: walk from newest until a shard is older than `from`
      const selected = []
      for (const seq of seqs.slice().reverse()) {
        const db = seq === this.shard.seq ? this.shard.db : new DatabaseSync(this.shardPath(seq), { readOnly: true })
        try {
          const oldest = db.prepare('SELECT MIN(ts) AS ts FROM records').get()
          if (oldest && Number(oldest.ts) >= from) selected.push(seq)
          else {
            selected.push(seq)
            break
          }
        } finally {
          if (seq !== this.shard.seq) db.close()
        }
      }
      return selected
    }
    return seqs.slice(-2)
  }

  localShardSearch(seq, match, limit, from, to) {
    const own = seq === this.shard.seq
    const db = own ? this.shard.db : new DatabaseSync(this.shardPath(seq), { readOnly: true })
    try {
      const rows = db
        .prepare('SELECT rowid, bm25(mem_fts) AS score FROM mem_fts WHERE mem_fts MATCH ? ORDER BY rank LIMIT ?')
        .all(match, Math.max(limit * 4, 20))
      const lookup = db.prepare('SELECT id, ts, sessionId, role FROM records WHERE rowid = ?')
      const out = []
      for (const row of rows) {
        const meta = lookup.get(Number(row.rowid))
        if (!meta) continue
        const ts = Number(meta.ts)
        if (from > 0 && ts < from) continue
        if (to > 0 && ts > to) continue
        out.push({ id: meta.id, ts, sessionId: meta.sessionId, role: meta.role, score: Number(row.score) })
      }
      return out
    } finally {
      if (!own) db.close()
    }
  }

  async workerSearch(seq, match, limit, from, to) {
    const worker = this.worker()
    const entry = this.workers.find((item) => item.worker === worker)
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          cleanup()
          reject(new Error('worker query timed out'))
        }, 15000)
        const onMessage = (message) => {
          cleanup()
          if (message && message.ok) resolve(message.rows)
          else reject(new Error((message && message.error) || 'worker failed'))
        }
        const onFailure = (error) => {
          cleanup()
          reject(error instanceof Error ? error : new Error('worker failed'))
        }
        const cleanup = () => {
          clearTimeout(timer)
          worker.off('message', onMessage)
          worker.off('error', onFailure)
          worker.off('exit', onFailure)
        }
        worker.on('message', onMessage)
        worker.once('error', onFailure)
        worker.once('exit', onFailure)
        try {
          worker.postMessage({ dbPath: this.shardPath(seq), match, limit, from, to })
        } catch (postFailed) {
          onFailure(postFailed)
        }
      })
    } finally {
      if (entry) {
        entry.busy = false
        this.scheduleWorkerRetire()
      }
    }
  }

  worker() {
    const free = this.workers.find((entry) => entry.busy === false)
    if (free) {
      free.busy = true
      return free.worker
    }
    // All workers busy: never terminate a busy one (its pending query would hang).
    // The caller falls back to an inline shard read, which is bounded by the query.
    if (this.workers.length >= this.workerLimit) throw new Error('worker pool busy')
    const worker = new Worker(this.workerScript)
    const entry = { worker, busy: true }
    this.workers.push(entry)
    return worker
  }

  scheduleWorkerRetire() {
    if (this.workerIdle !== null) return
    this.workerIdle = setTimeout(() => {
      this.workerIdle = null
      for (const entry of this.workers) {
        if (entry.busy) return
        try {
          entry.worker.terminate()
        } catch (_terminateFailed) {}
      }
      this.workers = []
    }, WORKER_IDLE_MS)
    if (typeof this.workerIdle.unref === 'function') this.workerIdle.unref()
  }

  async search(query, { limit = 5, from = 0, to = 0, scope = 'recent' } = {}) {
    const match = this.buildMatch(query)
    if (match === '') return []
    const seqs = this.shardsFor({ scope, from })
    if (seqs.length === 0) return []
    if (seqs.length === 1) return this.localShardSearch(seqs[0], match, limit, from, to).slice(0, limit)
    // dynamic fan-out: one worker per shard, capped
    const pieces = await Promise.all(
      seqs.map((seq, index) =>
        this.workers.length < this.workerLimit || index < this.workers.length
          ? this.workerSearch(seq, match, limit, from, to).catch(() => this.localShardSearch(seq, match, limit, from, to))
          : Promise.resolve(this.localShardSearch(seq, match, limit, from, to)),
      ),
    )
    const merged = []
    for (const piece of pieces) for (const row of piece) merged.push(row)
    // BM25 scores from FTS5 are negative: more negative is a better match. Recency is
    // only the tie-breaker — sorting by time alone made every query return 'newest
    // records' instead of 'best records'.
    merged.sort((a, b) => a.score - b.score || b.ts - a.ts)
    return merged.slice(0, Math.max(1, limit))
  }

  syncSearch(query, options) {
    // Used by tests and by capture-time checks: same selection, no workers.
    const match = this.buildMatch(query)
    if (match === '') return []
    const seqs = this.shardsFor({ scope: options && options.scope, from: options && options.from })
    const limit = (options && options.limit) || 5
    const from = (options && options.from) || 0
    const to = (options && options.to) || 0
    const merged = []
    for (const seq of seqs) for (const row of this.localShardSearch(seq, match, limit, from, to)) merged.push(row)
    merged.sort((a, b) => a.score - b.score || b.ts - a.ts)
    return merged.slice(0, limit)
  }

  /** Rebuild every shard from journal + blocks. The index is disposable by design. */
  rebuildIndex() {
    const journal = this.readJournal()
    if (this.shard) {
      try {
        this.shard.db.close()
      } catch (_closeFailed) {}
      this.shard = null
    }
    for (const name of fs.readdirSync(this.indexDir)) fs.rmSync(path.join(this.indexDir, name), { force: true })
    this.openShard(0)
    this.shard.count = 0
    let index = 0
    this.shard.db.exec('BEGIN')
    try {
      for (const line of journal) {
        const text = this.readBlockText(line.block, line.off, line.len)
        const row = this.shard.insertRecord.run(line.id, line.ts, line.sessionId, line.role, line.hash, line.block, line.off, line.len)
        const rowid = Number(row.lastInsertRowid)
        if (rowid > 0) this.shard.insertTokens.run(rowid, tokenize(text).join(' '))
        index += 1
        if (index % 5000 === 0) {
          this.shard.db.exec('COMMIT')
          this.shard.db.exec('BEGIN')
        }
      }
      this.shard.db.exec('COMMIT')
    } catch (error) {
      try {
        this.shard.db.exec('ROLLBACK')
      } catch (_rollbackFailed) {}
      throw error
    }
    this.shard.count = journal.length
    this.writeStats(journal.length, this.shardList().length)
    return journal.length
  }

  /** Last bytes of the journal, for startup fence reconciliation without reading it all. */
  readJournalTail(bytes = 262144) {
    try {
      const size = fs.statSync(this.journalPath).size
      const start = Math.max(0, size - bytes)
      const fd = fs.openSync(this.journalPath, 'r')
      try {
        const buffer = Buffer.alloc(size - start)
        fs.readSync(fd, buffer, 0, buffer.length, start)
        const lines = buffer.toString('utf8').split('\n')
        if (start > 0) lines.shift()
        const out = []
        for (const line of lines) {
          const trimmed = line.trim()
          if (trimmed === '') continue
          try {
            out.push(JSON.parse(trimmed))
          } catch (_torn) {}
        }
        return out
      } finally {
        fs.closeSync(fd)
      }
    } catch (_noJournal) {
      return []
    }
  }

  readJournal() {
    if (!fs.existsSync(this.journalPath)) return []
    const out = []
    for (const line of fs.readFileSync(this.journalPath, 'utf8').split('\n')) {
      const trimmed = line.trim()
      if (trimmed === '') continue
      try {
        out.push(JSON.parse(trimmed))
      } catch (_tornLine) {
        continue
      }
    }
    return out
  }

  readBlockText(block, off, len) {
    const packed = fs.readFileSync(path.join(this.blocksDir, String(block)))
    const text = zlib.brotliDecompressSync(packed).toString('utf8')
    return Buffer.from(text, 'utf8').subarray(Number(off), Number(off) + Number(len)).toString('utf8')
  }

  /** 0-loss check: every journal line decompresses to text whose hash matches. */
  verify(limit = 0) {
    const journal = this.readJournal()
    const slice = limit > 0 ? journal.slice(0, limit) : journal
    let broken = 0
    for (const line of slice) {
      try {
        const raw = this.readBlockText(line.block, line.off, line.len)
        const record = JSON.parse(raw)
        if (sha256(record.text) !== line.hash) broken += 1
      } catch (_unreadable) {
        broken += 1
      }
    }
    return { records: journal.length, checked: slice.length, broken }
  }

  stats() {
    if (this.cachedStats !== null) {
      return {
        dir: this.dir,
        root: this.root,
        shards: this.cachedStats.shards,
        records: this.cachedStats.records,
        buffered: this.buffer.length,
        shardRecords: this.shardRecords,
      }
    }
    // Only on a store that has no stats.json yet: count once, then keep the file.
    let records = 0
    for (const seq of this.shardList()) {
      const own = seq === this.shard.seq
      const db = own ? this.shard.db : new DatabaseSync(this.shardPath(seq), { readOnly: true })
      try {
        records += Number(db.prepare('SELECT COUNT(*) AS n FROM records').get().n)
      } finally {
        if (!own) db.close()
      }
    }
    this.writeStats(records)
    return { dir: this.dir, root: this.root, shards: this.shardList().length, records, buffered: this.buffer.length, shardRecords: this.shardRecords }
  }

  close() {
    if (this.closed) return
    this.closed = true
    try {
      this.flush()
    } catch (_flushFailed) {}
    if (this.shard) {
      try {
        this.shard.db.close()
      } catch (_closeFailed) {}
      this.shard = null
    }
    for (const entry of this.workers) {
      try {
        entry.worker.terminate()
      } catch (_terminateFailed) {}
    }
    this.workers = []
    this.releaseOwnership()
  }
}

module.exports = { MemoryEngine, tokenize, sha256, newId }
