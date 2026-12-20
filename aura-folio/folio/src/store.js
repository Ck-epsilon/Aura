import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { projectSessionStats } from './metrics.js';
import { estimateUsageValue, loadPriceBook } from './pricing.js';

const TERMINAL = new Set(['returned', 'ended_other', 'unknown', 'failed_to_start']);
const ALLOWED = new Map([
  ['prepared', new Set(['started', 'failed_to_start', 'unknown'])],
  ['started', new Set(['enqueued', 'failed_to_start', 'unknown'])],
  ['enqueued', new Set(['returned', 'ended_other', 'unknown'])],
]);

function now() {
  return new Date().toISOString();
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex');
}

function errorRecord(error) {
  return {
    name: typeof error?.name === 'string' ? error.name : 'Error',
    ...(typeof error?.code === 'string' ? { code: error.code } : {}),
    message: String(error?.message ?? error).slice(0, 2000),
  };
}

function snapshotError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Capture stable main-database bytes and, when present, a live WAL prefix
 * without opening the source through SQLite. Reads of main and WAL are
 * interleaved and both must match their second read: combining a newer main
 * file with an older WAL prefix during a checkpoint/reset could otherwise
 * replay stale pages over newer commits. A concurrent append may also cause a
 * retry; after the bounded attempts the caller gets FOLIO_SNAPSHOT_UNSTABLE.
 * This is raw-file stability evidence, not a lock or a formal concurrency proof.
 */
function captureSnapshotBytes(file) {
  const walFile = `${file}-wal`;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    let main;
    try {
      main = readFileSync(file);
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw snapshotError('FOLIO_DATABASE_MISSING', `no Folio database to inspect at ${file}; read-only commands do not create or initialize a home`);
      }
      throw error;
    }
    let wal = null;
    try {
      wal = readFileSync(walFile);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    let after;
    try {
      after = readFileSync(file);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (!main.equals(after)) continue;
    let walAfter = null;
    try {
      walAfter = readFileSync(walFile);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (wal === null ? walAfter === null : walAfter !== null && wal.equals(walAfter)) {
      return { main: after, wal: walAfter };
    }
  }
  throw snapshotError('FOLIO_SNAPSHOT_UNSTABLE', 'the database changed while a private read snapshot was being captured; retry after writes settle');
}

/**
 * Folio's own durable record. Official conversations remain DSH's; receipts are
 * a digest-protected observation mirror, never a replacement session store.
 */
export class FolioStore {
  #snapshotDirectory;
  #pricingDirectory;

  constructor(file, { snapshotDirectory = null, pricingDirectory = path.dirname(file) } = {}) {
    this.#snapshotDirectory = snapshotDirectory;
    this.#pricingDirectory = pricingDirectory;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      this.file = file;
      this.db = new DatabaseSync(file);
      this.db.exec('PRAGMA foreign_keys = ON');
      this.db.exec('PRAGMA journal_mode = WAL');
      this.#migrate();
    } catch (error) {
      try { this.db?.close(); } catch { /* preserve the constructor failure */ }
      try { this.#removeSnapshotDirectory(); } catch { /* preserve the constructor failure */ }
      throw error;
    }
  }

  /**
   * Open an isolated, disposable SQLite image for a command that only reads
   * existing state. The source is read as ordinary files (main database and
   * any WAL), never through SQLite. Journal-mode setup, migrations, triggers
   * and even an accidental write can therefore touch only this private copy.
   * This is not an encrypted store, a lock or a point-in-time guarantee across
   * unrelated files. Only SQLite bytes are copied: usage projections still
   * read pricing.json from the original home, just as they did before. close()
   * removes the copy on its normal path; an abrupt process exit can leave it
   * in the operating system's temporary directory.
   */
  static snapshot(file) {
    const target = path.resolve(file);
    const directory = mkdtempSync(path.join(tmpdir(), 'folio-read-snapshot-'));
    const copy = path.join(directory, 'folio.sqlite3');
    let store;
    try {
      const { main, wal } = captureSnapshotBytes(target);
      writeFileSync(copy, main, { flag: 'wx', mode: 0o600 });
      if (wal !== null) writeFileSync(`${copy}-wal`, wal, { flag: 'wx', mode: 0o600 });
      store = new FolioStore(copy, { snapshotDirectory: directory, pricingDirectory: path.dirname(target) });
      return store;
    } catch (error) {
      try { store?.close(); } catch { /* preserve the snapshot failure */ }
      try { rmSync(directory, { recursive: true, force: true }); } catch { /* preserve the snapshot failure */ }
      throw error;
    }
  }

  #removeSnapshotDirectory() {
    const directory = this.#snapshotDirectory;
    if (directory === null) return;
    this.#snapshotDirectory = null;
    rmSync(directory, { recursive: true, force: true });
  }

  #migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS missions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        brief TEXT NOT NULL,
        workspace TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        mission_id TEXT NOT NULL REFERENCES missions(id),
        session_id TEXT NOT NULL UNIQUE,
        runtime_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        message_id TEXT,
        duplicate_count INTEGER NOT NULL DEFAULT 0,
        server_name TEXT,
        server_version TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS run_transitions (
        run_id TEXT NOT NULL REFERENCES runs(id),
        ordinal INTEGER NOT NULL,
        at TEXT NOT NULL,
        from_status TEXT,
        to_status TEXT NOT NULL,
        detail TEXT NOT NULL,
        PRIMARY KEY (run_id, ordinal)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS receipts (
        run_id TEXT NOT NULL REFERENCES runs(id),
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        event_time INTEGER NOT NULL,
        received_at TEXT NOT NULL,
        digest TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY (run_id, seq)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS run_transitions_no_update
        BEFORE UPDATE ON run_transitions
        BEGIN SELECT RAISE(ABORT, 'run transitions are append-only'); END;
      CREATE TRIGGER IF NOT EXISTS run_transitions_no_delete
        BEFORE DELETE ON run_transitions
        BEGIN SELECT RAISE(ABORT, 'run transitions are append-only'); END;
      CREATE TRIGGER IF NOT EXISTS receipts_no_update
        BEFORE UPDATE ON receipts
        BEGIN SELECT RAISE(ABORT, 'DSH receipts are append-only'); END;
      CREATE TRIGGER IF NOT EXISTS receipts_no_delete
        BEFORE DELETE ON receipts
        BEGIN SELECT RAISE(ABORT, 'DSH receipts are append-only'); END;
      PRAGMA user_version = 1;
    `);
  }

  close() {
    try {
      this.db.close();
    } finally {
      this.#removeSnapshotDirectory();
    }
  }

  #transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  createRun({ title, brief, workspace, provider, model }) {
    if (!title?.trim() || !brief?.trim()) throw new TypeError('title and brief must not be empty');
    const at = now();
    const missionId = `mis_${randomUUID()}`;
    const runId = `run_${randomUUID()}`;
    const runtimeId = `rt_${randomUUID()}`;
    const sessionId = `ses_folio_${randomUUID().replaceAll('-', '')}`;
    return this.#transaction(() => {
      this.db.prepare(
        'INSERT INTO missions (id, title, brief, workspace, created_at) VALUES (?, ?, ?, ?, ?)',
      ).run(missionId, title.trim(), brief, workspace, at);
      this.db.prepare(`
        INSERT INTO runs (id, mission_id, session_id, runtime_id, provider, model, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'prepared', ?)
      `).run(runId, missionId, sessionId, runtimeId, provider, model, at);
      this.db.prepare(`
        INSERT INTO run_transitions (run_id, ordinal, at, from_status, to_status, detail)
        VALUES (?, 1, ?, NULL, 'prepared', '{}')
      `).run(runId, at);
      return { id: runId, missionId, runtimeId, sessionId, status: 'prepared', createdAt: at };
    });
  }

  /**
   * Reserve another independent run identity under an existing outer mission.
   * This only creates Folio's own pending work record; a real executor can
   * later claim it without conflating the two run sessions.
   */
  createRunForMission(missionId, { provider, model }) {
    const mission = this.db.prepare('SELECT id FROM missions WHERE id = ?').get(missionId);
    if (!mission) throw new Error(`unknown mission: ${missionId}`);
    if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model) {
      throw new TypeError('provider and model must not be empty');
    }
    const at = now();
    const runId = `run_${randomUUID()}`;
    const runtimeId = `rt_${randomUUID()}`;
    const sessionId = `ses_folio_${randomUUID().replaceAll('-', '')}`;
    return this.#transaction(() => {
      this.db.prepare(`
        INSERT INTO runs (id, mission_id, session_id, runtime_id, provider, model, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'prepared', ?)
      `).run(runId, missionId, sessionId, runtimeId, provider, model, at);
      this.db.prepare(`
        INSERT INTO run_transitions (run_id, ordinal, at, from_status, to_status, detail)
        VALUES (?, 1, ?, NULL, 'prepared', '{}')
      `).run(runId, at);
      return { id: runId, missionId, runtimeId, sessionId, status: 'prepared', createdAt: at };
    });
  }

  transition(runId, toStatus, detail = {}) {
    return this.#transaction(() => {
      const row = this.db.prepare('SELECT status FROM runs WHERE id = ?').get(runId);
      if (!row) throw new Error(`unknown run: ${runId}`);
      if (!ALLOWED.get(row.status)?.has(toStatus)) {
        throw new Error(`invalid Folio run transition: ${row.status} -> ${toStatus}`);
      }
      const at = now();
      const ordinal = this.db.prepare(
        'SELECT COALESCE(MAX(ordinal), 0) + 1 AS n FROM run_transitions WHERE run_id = ?',
      ).get(runId).n;
      this.db.prepare(`
        INSERT INTO run_transitions (run_id, ordinal, at, from_status, to_status, detail)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(runId, ordinal, at, row.status, toStatus, JSON.stringify(detail));
      if (TERMINAL.has(toStatus)) {
        this.db.prepare('UPDATE runs SET status = ?, finished_at = ? WHERE id = ?').run(toStatus, at, runId);
      } else {
        this.db.prepare('UPDATE runs SET status = ? WHERE id = ?').run(toStatus, runId);
      }
      return toStatus;
    });
  }

  markStarted(runId, serverInfo, messageId = null) {
    this.db.prepare(`
      UPDATE runs SET started_at = COALESCE(started_at, ?), server_name = ?, server_version = ?,
        message_id = COALESCE(?, message_id) WHERE id = ?
    `).run(now(), serverInfo?.name ?? null, serverInfo?.version ?? null, messageId, runId);
    return this.transition(runId, 'started', { serverInfo: serverInfo ?? null });
  }

  markEnqueued(runId, messageId) {
    if (typeof messageId !== 'string' || !messageId) throw new TypeError('official messageId is required');
    this.db.prepare('UPDATE runs SET message_id = ? WHERE id = ?').run(messageId, runId);
    return this.transition(runId, 'enqueued', { messageId });
  }

  /**
   * Append one official session event notification. Repeated identical frames
   * are counted but not stored twice; conflicting reuse of a seq is rejected.
   */
  appendReceipt(runId, event) {
    if (!Number.isSafeInteger(event?.seq) || event.seq < 0 || typeof event?.type !== 'string') {
      throw new TypeError('invalid official session event envelope');
    }
    const payload = JSON.stringify(event);
    const sha256 = digest(payload);
    return this.#transaction(() => {
      const previous = this.db.prepare(
        'SELECT digest FROM receipts WHERE run_id = ? AND seq = ?',
      ).get(runId, event.seq);
      if (previous) {
        if (previous.digest !== sha256) {
          throw new Error(`receipt conflict for run ${runId}, seq ${event.seq}`);
        }
        this.db.prepare('UPDATE runs SET duplicate_count = duplicate_count + 1 WHERE id = ?').run(runId);
        return { stored: false, duplicate: true, seq: event.seq };
      }
      this.db.prepare(`
        INSERT INTO receipts (run_id, seq, type, event_time, received_at, digest, payload)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(runId, event.seq, event.type, event.time, now(), sha256, payload);
      return { stored: true, duplicate: false, seq: event.seq, digest: sha256 };
    });
  }

  #receipts(runId) {
    return this.db.prepare('SELECT seq, payload FROM receipts WHERE run_id = ? ORDER BY seq').all(runId)
      .map((row) => JSON.parse(row.payload));
  }

  #project(run, events) {
    const seqs = new Set(events.map((event) => event.seq));
    const last = events.at(-1)?.seq ?? -1;
    const missing = [];
    for (let seq = 0; seq <= last; seq += 1) if (!seqs.has(seq)) missing.push(seq);
    let finalText = null;
    let title = null;
    let usage = null;
    let toolCalls = 0;
    let toolResults = 0;
    let toolFailures = 0;
    let turnEnd = null;
    let policy = {};
    for (const event of events) {
      const data = event.data ?? {};
      if (event.type === 'assistant/message') {
        const text = (data.message?.content ?? [])
          .filter((block) => block?.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text)
          .join('');
        if (text) finalText = text;
        if (data.usage) usage = data.usage;
      } else if (event.type === 'session/title' && typeof data.title === 'string') {
        title = data.title;
      } else if (event.type === 'tool/call') {
        toolCalls += 1;
      } else if (event.type === 'tool/result') {
        toolResults += 1;
        if (data.message?.isError === true || data.error) toolFailures += 1;
      } else if (event.type === 'turn/end') {
        turnEnd = data;
      } else if (event.type === 'permission/preset') {
        policy = { ...policy, preset: data.preset };
      } else if (event.type === 'sandbox/mode') {
        policy = { ...policy, sandbox: data.mode };
      } else if (event.type === 'approval/policy') {
        policy = { ...policy, approval: data.policy };
      }
    }
    let priceBook = null;
    let pricingLoadError = null;
    try {
      priceBook = loadPriceBook(this.#pricingDirectory);
    } catch (error) {
      pricingLoadError = error;
    }
    return {
      finalText,
      officialTitle: title,
      turnEnd,
      usage,
      sessionStats: projectSessionStats(run.session_id, events),
      usageValue: estimateUsageValue(events, priceBook, { loadError: pricingLoadError }),
      toolCalls,
      toolResults,
      toolFailures,
      effectivePolicy: Object.keys(policy).length ? policy : null,
      receipts: {
        count: events.length,
        lastSeq: last,
        duplicatesIgnored: run.duplicate_count,
        continuous: missing.length === 0,
        missing,
      },
    };
  }

  getRun(runId, { includeReceipts = false } = {}) {
    const run = this.db.prepare(`
      SELECT runs.*, missions.title, missions.brief, missions.workspace, missions.created_at AS mission_created_at
      FROM runs JOIN missions ON missions.id = runs.mission_id WHERE runs.id = ?
    `).get(runId);
    if (!run) return null;
    const events = this.#receipts(runId);
    const transitions = this.db.prepare(
      'SELECT ordinal, at, from_status, to_status, detail FROM run_transitions WHERE run_id = ? ORDER BY ordinal',
    ).all(runId).map((row) => ({ ...row, detail: JSON.parse(row.detail) }));
    return {
      ...run,
      projection: this.#project(run, events),
      transitions,
      ...(includeReceipts ? { receipts: events } : {}),
    };
  }

  listRuns() {
    return this.db.prepare(`
      SELECT runs.id, runs.status, runs.created_at, runs.finished_at, runs.provider, runs.model,
        runs.message_id, missions.title
      FROM runs JOIN missions ON missions.id = runs.mission_id
      ORDER BY runs.created_at DESC
    `).all();
  }
}

export { errorRecord };
