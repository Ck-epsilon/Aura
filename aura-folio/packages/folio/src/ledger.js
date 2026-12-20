import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { fail, requireText } from './errors.js'

const SCHEMA_VERSION = 1

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * Stable JSON for hashing. Objects are key-sorted at every depth; undefined
 * object properties are omitted at every depth (as JSON.stringify would).
 */
export function canonicalJson(value) {
  if (value === null) return 'null'
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('canonicalJson cannot encode a non-finite number')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry === undefined ? null : entry)).join(',')}]`
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  throw new TypeError(`canonicalJson cannot encode ${typeof value}`)
}

function eventHash({ projectId, seq, id, type, at, actor, data, prevHash }) {
  return sha256(`${prevHash}\n${canonicalJson({ projectId, seq, id, type, at, actor, data })}`)
}

function eventFromRow(row) {
  return {
    projectId: row.project_id,
    seq: row.seq,
    id: row.event_id,
    type: row.type,
    at: row.at,
    actor: JSON.parse(row.actor_json),
    data: JSON.parse(row.data_json),
    prevHash: row.prev_hash,
    hash: row.hash,
  }
}

/**
 * SQLite-backed, append-only event ledger. State is deliberately absent from
 * this class: a projection is rebuilt by folding events, so a stale or edited
 * projection cannot become a second authority.
 */
export class FolioLedger {
  /** @param {string} filePath absolute path, or ':memory:' for a disposable bench */
  constructor(filePath) {
    if (typeof filePath !== 'string' || filePath.trim() === '') {
      fail('LEDGER_PATH_REQUIRED', 'The ledger needs a file path or :memory:')
    }
    if (filePath !== ':memory:') {
      const parent = path.dirname(path.resolve(filePath))
      mkdirSync(parent, { recursive: true })
    }
    this.filePath = filePath
    this.db = new DatabaseSync(filePath)
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA synchronous = FULL')
    this.#migrate()
  }

  #migrate() {
    const current = this.db.prepare('PRAGMA user_version').get().user_version
    if (current > SCHEMA_VERSION) {
      fail('LEDGER_TOO_NEW', 'This ledger was written by a newer schema', {
        found: current,
        supported: SCHEMA_VERSION,
      })
    }
    if (current === 0) {
      this.db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE events (
          project_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          event_id TEXT NOT NULL UNIQUE,
          type TEXT NOT NULL,
          at TEXT NOT NULL,
          actor_json TEXT NOT NULL,
          data_json TEXT NOT NULL,
          prev_hash TEXT NOT NULL,
          hash TEXT NOT NULL,
          PRIMARY KEY (project_id, seq)
        );
        CREATE TABLE provider_events (
          provider_event_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          intent_id TEXT NOT NULL
        );
        CREATE TRIGGER events_no_update BEFORE UPDATE ON events
        BEGIN
          SELECT RAISE(ABORT, 'events are append-only');
        END;
        CREATE TRIGGER events_no_delete BEFORE DELETE ON events
        BEGIN
          SELECT RAISE(ABORT, 'events are append-only');
        END;
        PRAGMA user_version = ${SCHEMA_VERSION};
        COMMIT;
      `)
    } else if (current !== SCHEMA_VERSION) {
      fail('LEDGER_MIGRATION_REQUIRED', 'No migration path is available for this ledger version', {
        found: current,
        supported: SCHEMA_VERSION,
      })
    }
  }

  /** @returns {Array<Record<string, any>>} */
  list(projectId) {
    requireText(projectId, 'projectId', 200)
    return this.db
      .prepare('SELECT * FROM events WHERE project_id = ? ORDER BY seq ASC')
      .all(projectId)
      .map(eventFromRow)
  }

  hasProject(projectId) {
    return Boolean(
      this.db.prepare('SELECT 1 AS found FROM events WHERE project_id = ? LIMIT 1').get(projectId),
    )
  }

  /**
   * Run callback inside BEGIN IMMEDIATE. The callback receives this project's
   * current event list plus guarded append/dedupe helpers. The transaction is
   * committed only after the callback and every append succeed.
   *
   * @template T
   * @param {string} projectId
   * @param {(tx: {events: Array<Record<string, any>>, append: (draft: Record<string, any>) => Record<string, any>, seenProviderEvent: (id: string) => boolean, rememberProviderEvent: (id: string, intentId: string) => void}) => T} callback
   * @returns {T}
   */
  transact(projectId, callback) {
    requireText(projectId, 'projectId', 200)
    if (this.inTransaction) fail('LEDGER_NESTED_TRANSACTION', 'A ledger transaction is already open')
    this.db.exec('BEGIN IMMEDIATE')
    this.inTransaction = true
    try {
      const events = this.list(projectId)
      const tx = {
        events,
        append: (draft) => {
          const previous = events.at(-1)
          const seq = previous ? previous.seq + 1 : 1
          const prevHash = previous ? previous.hash : ''
          const base = {
            projectId,
            seq,
            id: draft.id ?? `evt_${randomUUID()}`,
            type: requireText(draft.type, 'event.type', 120),
            at: requireText(draft.at, 'event.at', 80),
            actor: draft.actor ?? { kind: 'system', id: 'folio' },
            data: draft.data ?? {},
            prevHash,
          }
          const stored = {
            ...base,
            hash: eventHash(base),
          }
          this.db
            .prepare(
              `INSERT INTO events
                (project_id, seq, event_id, type, at, actor_json, data_json, prev_hash, hash)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              stored.projectId,
              stored.seq,
              stored.id,
              stored.type,
              stored.at,
              JSON.stringify(stored.actor),
              JSON.stringify(stored.data),
              stored.prevHash,
              stored.hash,
            )
          events.push(stored)
          return stored
        },
        seenProviderEvent: (id) =>
          Boolean(
            this.db
              .prepare('SELECT 1 AS found FROM provider_events WHERE provider_event_id = ?')
              .get(id),
          ),
        rememberProviderEvent: (id, intentId) => {
          this.db
            .prepare(
              'INSERT OR IGNORE INTO provider_events (provider_event_id, project_id, intent_id) VALUES (?, ?, ?)',
            )
            .run(requireText(id, 'providerEventId', 300), projectId, intentId)
        },
      }
      const result = callback(tx)
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // Preserve the first error. SQLite may already have rolled back.
      }
      throw error
    } finally {
      this.inTransaction = false
    }
  }

  /**
   * Recompute every link. This detects accidental edits to stored rows; it is
   * not a signature against a writer who can rewrite the whole database.
   */
  verify(projectId) {
    const events = this.list(projectId)
    let previous = ''
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]
      if (event.seq !== index + 1 || event.prevHash !== previous) {
        return { valid: false, count: events.length, reason: `broken link at seq ${event.seq}` }
      }
      if (event.hash !== eventHash(event)) {
        return { valid: false, count: events.length, reason: `hash mismatch at seq ${event.seq}` }
      }
      previous = event.hash
    }
    return { valid: true, count: events.length }
  }

  close() {
    if (this.inTransaction) fail('LEDGER_TX_OPEN', 'Cannot close a ledger during a transaction')
    this.db.close()
  }
}
