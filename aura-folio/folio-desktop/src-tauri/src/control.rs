//! Native Folio outer-ledger backend.
//!
//! This module deliberately has no DSH, model, network or process-spawning
//! dependency. It reads and extends the same SQLite files as the JavaScript
//! `@aurafolio/outer-folio` control plane. Official runs and receipts are
//! observations here; this code never writes them, dispatches work, or accepts
//! a mission on the user's behalf.

use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::Duration;
use uuid::Uuid;


pub const GENESIS_HASH: &str =
    "0000000000000000000000000000000000000000000000000000000000000000";
const ROLES: [&str; 2] = ["producer", "verifier"];
const OUTCOMES: [&str; 4] = ["continue", "stop", "reject", "accept"];
const STANCES: [&str; 2] = ["supports", "refutes"];

const SCHEMA: &str = r#"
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
CREATE TABLE IF NOT EXISTS outer_events (
  mission_id TEXT NOT NULL REFERENCES missions(id),
  seq INTEGER NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (mission_id, seq)
) STRICT;
CREATE TRIGGER IF NOT EXISTS outer_events_no_update
  BEFORE UPDATE ON outer_events
  BEGIN SELECT RAISE(ABORT, 'outer ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS outer_events_no_delete
  BEFORE DELETE ON outer_events
  BEGIN SELECT RAISE(ABORT, 'outer ledger is append-only'); END;
"#;

type AppResult<T> = Result<T, FolioError>;

/// A machine-readable error returned unchanged through Tauri's invoke channel.
#[derive(Debug, Clone, Serialize)]
pub struct FolioError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

impl FolioError {
    pub(crate) fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            details: None,
        }
    }

    fn with_details(mut self, details: Value) -> Self {
        self.details = Some(details);
        self
    }
}

impl std::fmt::Display for FolioError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for FolioError {}

fn invalid(message: impl Into<String>) -> FolioError {
    FolioError::new("INVALID_ARGUMENT", message)
}

fn storage(error: rusqlite::Error) -> FolioError {
    FolioError::new("STORAGE_ERROR", error.to_string())
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

fn bool_field(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn required_text(value: &str, label: &str, max: usize) -> AppResult<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(invalid(format!("{label} must not be empty")));
    }
    if trimmed.chars().count() > max {
        return Err(invalid(format!("{label} is too long")));
    }
    Ok(trimmed.to_string())
}

fn optional_text(value: Option<&str>, label: &str, max: usize) -> AppResult<Option<String>> {
    match value {
        None => Ok(None),
        Some(text) => Ok(Some(required_text(text, label, max)?)),
    }
}

fn new_id(prefix: &str) -> String {
    format!("{prefix}_{}", Uuid::new_v4())
}

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn canonical_hash(mission_id: &str, seq: i64, at: &str, kind: &str, prev: &str, payload: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(format!("{mission_id}\n{seq}\n{at}\n{kind}\n{prev}\n{payload}").as_bytes());
    hex::encode(hash.finalize())
}

fn open_db(home: &str) -> AppResult<Connection> {
    if home.trim().is_empty() {
        return Err(invalid("home must not be empty"));
    }
    let home_path = std::path::absolute(Path::new(home)).map_err(|e| {
        FolioError::new("HOME_UNAVAILABLE", format!("cannot resolve Folio home: {home} ({e})"))
    })?;
    if home_path.exists() && !home_path.is_dir() {
        return Err(FolioError::new(
            "HOME_NOT_DIRECTORY",
            format!("Folio home is not a directory: {}", home_path.display()),
        ));
    }
    fs::create_dir_all(&home_path).map_err(|e| {
        FolioError::new(
            "HOME_UNAVAILABLE",
            format!("cannot create Folio home: {} ({e})", home_path.display()),
        )
    })?;
    let dbfile = home_path.join("folio.sqlite3");
    let existed_with_data = dbfile
        .metadata()
        .map(|m| m.is_file() && m.len() > 0)
        .unwrap_or(false);
    let conn = Connection::open(&dbfile)
        .map_err(|e| FolioError::new("HOME_UNAVAILABLE", format!("cannot open {}: {e}", dbfile.display())))?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(storage)?;
    if existed_with_data {
        let tables: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
                [],
                |row| row.get(0),
            )
            .map_err(|e| {
                FolioError::new(
                    "HOME_NOT_FOLIO",
                    format!("所选文件夹中的 folio.sqlite3 不是可读取的 Folio 数据库：{e}"),
                )
            })?;
        let has_missions: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'missions'",
                [],
                |row| row.get(0),
            )
            .map_err(storage)?;
        if tables > 0 && has_missions == 0 {
            return Err(FolioError::new(
                "HOME_NOT_FOLIO",
                "所选文件夹含其他数据库，但不是 Folio 数据文件夹；未修改它。",
            ));
        }
    }
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")
        .map_err(storage)?;
    conn.execute_batch(SCHEMA)
        .map_err(|e| FolioError::new("DB_INIT_FAILED", format!("cannot initialise Folio tables: {e}")))?;
    conn.pragma_update(None, "user_version", 1).map_err(storage)?;
    Ok(conn)
}

fn mission_row(conn: &Connection, mission_id: &str) -> AppResult<Value> {
    conn.query_row(
        "SELECT id, title, brief, workspace, created_at FROM missions WHERE id = ?1",
        params![mission_id],
        |row| {
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "title": row.get::<_, String>(1)?,
                "brief": row.get::<_, String>(2)?,
                "workspace": row.get::<_, String>(3)?,
                "created_at": row.get::<_, String>(4)?,
            }))
        },
    )
    .optional()
    .map_err(storage)?
    .ok_or_else(|| FolioError::new("MISSION_NOT_FOUND", format!("unknown mission: {mission_id}")))
}

#[derive(Debug, Clone)]
struct Event {
    seq: i64,
    at: String,
    kind: String,
    payload: String,
    prev_hash: String,
    hash: String,
    data: Value,
}

fn load_events(conn: &Connection, mission_id: &str) -> AppResult<Vec<Event>> {
    let mut stmt = conn
        .prepare(
            "SELECT seq, at, kind, payload, prev_hash, hash FROM outer_events \
             WHERE mission_id = ?1 ORDER BY seq",
        )
        .map_err(storage)?;
    let mapped = stmt
        .query_map(params![mission_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
            ))
        })
        .map_err(storage)?;
    let mut result = Vec::new();
    for row in mapped {
        let (seq, at, kind, payload, prev_hash, hash) = row.map_err(storage)?;
        let data: Value = serde_json::from_str(&payload).map_err(|e| {
            FolioError::new(
                "OUTER_LEDGER_INVALID_PAYLOAD",
                format!("ledger payload at seq {seq} is not valid JSON: {e}"),
            )
        })?;
        result.push(Event {
            seq,
            at,
            kind,
            payload,
            prev_hash,
            hash,
            data,
        });
    }
    Ok(result)
}

fn verify(conn: &Connection, mission_id: &str) -> AppResult<Value> {
    let rows = load_events(conn, mission_id)?;
    let mut prev = GENESIS_HASH.to_string();
    for (index, event) in rows.iter().enumerate() {
        if event.seq != index as i64 {
            return Ok(json!({
                "ok": false, "reason": "SEQ_NOT_CONSECUTIVE",
                "seq": event.seq, "events": rows.len(),
            }));
        }
        if event.prev_hash != prev {
            return Ok(json!({
                "ok": false, "reason": "PREV_HASH_MISMATCH",
                "seq": event.seq, "events": rows.len(),
            }));
        }
        let expected = canonical_hash(
            mission_id,
            event.seq,
            &event.at,
            &event.kind,
            &prev,
            &event.payload,
        );
        if event.hash != expected {
            return Ok(json!({
                "ok": false, "reason": "HASH_MISMATCH",
                "seq": event.seq, "events": rows.len(),
            }));
        }
        prev = event.hash.clone();
    }
    Ok(json!({"ok": true, "events": rows.len(), "headHash": prev}))
}

fn append(conn: &Connection, mission_id: &str, kind: &str, data: &Value) -> AppResult<(i64, String, String)> {
    let integrity = verify(conn, mission_id)?;
    if !integrity.get("ok").and_then(Value::as_bool).unwrap_or(false) {
        let seq = integrity.get("seq").and_then(Value::as_i64).unwrap_or(-1);
        return Err(FolioError::new(
            "OUTER_LEDGER_INTEGRITY",
            format!("refusing to extend a ledger with invalid hash chain at seq {seq}"),
        )
        .with_details(integrity));
    }
    let last: Option<(i64, String)> = conn
        .query_row(
            "SELECT seq, hash FROM outer_events WHERE mission_id = ?1 ORDER BY seq DESC LIMIT 1",
            params![mission_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(storage)?;
    let (seq, prev_hash) = match last {
        Some((seq, hash)) => (seq + 1, hash),
        None => (0, GENESIS_HASH.to_string()),
    };
    let at = now_iso();
    let payload = serde_json::to_string(data).map_err(|e| invalid(format!("cannot encode event: {e}")))?;
    let hash = canonical_hash(mission_id, seq, &at, kind, &prev_hash, &payload);
    conn.execute(
        "INSERT INTO outer_events (mission_id, seq, at, kind, payload, prev_hash, hash) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![mission_id, seq, &at, kind, &payload, &prev_hash, &hash],
    )
    .map_err(|e| FolioError::new("LEDGER_WRITE_FAILED", format!("cannot append outer event: {e}")))?;
    Ok((seq, at, hash))
}

fn load_runs(conn: &Connection, mission_id: &str) -> AppResult<Vec<Value>> {
    let mut stmt = conn
        .prepare(
            "SELECT id, status, provider, model, session_id, runtime_id, created_at \
             FROM runs WHERE mission_id = ?1 ORDER BY created_at, id",
        )
        .map_err(storage)?;
    let rows = stmt
        .query_map(params![mission_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
            ))
        })
        .map_err(storage)?;
    let mut result = Vec::new();
    for row in rows {
        let (id, status, provider, model, session_id, runtime_id, created_at) = row.map_err(storage)?;
        let mut receipt_stmt = conn
            .prepare("SELECT seq FROM receipts WHERE run_id = ?1 ORDER BY seq")
            .map_err(storage)?;
        let seqs: Vec<i64> = receipt_stmt
            .query_map(params![&id], |row| row.get(0))
            .map_err(storage)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage)?;
        let last_seq = seqs.last().copied().unwrap_or(-1);
        let present: HashSet<i64> = seqs.into_iter().collect();
        let missing: Vec<i64> = (0..=last_seq).filter(|seq| !present.contains(seq)).collect();
        result.push(json!({
            "id": id, "status": status, "provider": provider, "model": model,
            "session_id": session_id, "runtime_id": runtime_id, "created_at": created_at,
            "projection": {"receipts": {
                "count": present.len(), "lastSeq": last_seq,
                "continuous": missing.is_empty(), "missing": missing,
            }}
        }));
    }
    Ok(result)
}

fn active_link_count(links: &[Value], evidence_id: &str) -> usize {
    links
        .iter()
        .filter(|link| bool_field(link, "active") && text(link, "evidenceId") == evidence_id)
        .count()
}

fn evidence_exists<'a>(evidence: &'a [Value], id: &str) -> Option<&'a Value> {
    evidence.iter().find(|item| text(item, "id") == id)
}

fn evidence_is_current(evidence: &Value, artifacts: &BTreeMap<String, Value>) -> bool {
    if text(evidence, "kind") != "file" {
        return true;
    }
    let id = text(evidence, "id");
    match artifacts.get(id) {
        None => true,
        Some(check) => text(check, "status") == "unchanged",
    }
}

fn relation_projection(
    mut relation: Value,
    links: &[Value],
    evidence: &[Value],
    artifacts: &BTreeMap<String, Value>,
) -> Value {
    let target_type = text(&relation, "targetType").to_string();
    let target_id = text(&relation, "id").to_string();
    let recorded: Vec<&Value> = links
        .iter()
        .filter(|link| {
            bool_field(link, "active")
                && text(link, "targetType") == target_type
                && text(link, "targetId") == target_id
                && evidence_exists(evidence, text(link, "evidenceId"))
                    .map(|item| bool_field(item, "active"))
                    .unwrap_or(false)
        })
        .collect();
    let active: Vec<&Value> = recorded
        .iter()
        .copied()
        .filter(|link| {
            evidence_exists(evidence, text(link, "evidenceId"))
                .map(|item| evidence_is_current(item, artifacts))
                .unwrap_or(false)
        })
        .collect();
    let count_stance = |items: &[&Value], stance: &str| {
        items.iter().filter(|link| text(link, "stance") == stance).count()
    };
    let supports = count_stance(&active, "supports");
    let refutes = count_stance(&active, "refutes");
    let recorded_supports = count_stance(&recorded, "supports");
    let recorded_refutes = count_stance(&recorded, "refutes");
    let state = if supports > 0 && refutes > 0 {
        "contested"
    } else if refutes > 0 {
        "refuted"
    } else if supports > 0 {
        "supported"
    } else if recorded_supports > 0 || recorded_refutes > 0 {
        "snapshot_unavailable"
    } else {
        "untouched"
    };
    let active_ids: Vec<&str> = active.iter().map(|link| text(link, "id")).collect();
    if let Some(object) = relation.as_object_mut() {
        object.insert(
            "counts".into(),
            json!({"supports": supports, "refutes": refutes}),
        );
        object.insert(
            "recordedCounts".into(),
            json!({"supports": recorded_supports, "refutes": recorded_refutes}),
        );
        object.insert("activeLinkIds".into(), json!(active_ids));
        object.insert("state".into(), json!(state));
    }
    relation
}

fn assess_independence(producer: &Value, verifier: &Value, runs: &[Value]) -> Value {
    let by_id = |id: &str| runs.iter().find(|run| text(run, "id") == id);
    let producer_run = producer
        .get("runId")
        .and_then(Value::as_str)
        .and_then(by_id);
    let verifier_run = verifier
        .get("runId")
        .and_then(Value::as_str)
        .and_then(by_id);
    let mut reasons: Vec<&str> = Vec::new();
    if text(producer, "role") != "producer" {
        reasons.push("UPSTREAM_IS_NOT_PRODUCER");
    }
    if text(verifier, "role") != "verifier" {
        reasons.push("CHECKER_IS_NOT_VERIFIER");
    }
    let producer_attached = producer.get("runId").and_then(Value::as_str).is_some();
    let verifier_attached = verifier.get("runId").and_then(Value::as_str).is_some();
    if !producer_attached {
        reasons.push("PRODUCER_RUN_NOT_ATTACHED");
    } else if producer_run.is_none() {
        reasons.push("PRODUCER_RUN_NOT_IN_MISSION");
    }
    if !verifier_attached {
        reasons.push("VERIFIER_RUN_NOT_ATTACHED");
    } else if verifier_run.is_none() {
        reasons.push("VERIFIER_RUN_NOT_IN_MISSION");
    }
    if text(producer, "id") == text(verifier, "id") {
        reasons.push("SAME_ASSIGNMENT");
    }
    if let (Some(producer_run), Some(verifier_run)) = (producer_run, verifier_run) {
        if text(producer_run, "id") == text(verifier_run, "id") {
            reasons.push("SAME_RUN");
        }
        if text(producer_run, "session_id") == text(verifier_run, "session_id") {
            reasons.push("SAME_SESSION");
        }
        if text(producer_run, "runtime_id") == text(verifier_run, "runtime_id") {
            reasons.push("SAME_RUNTIME");
        }
    }
    let mut tags: Vec<&str> = Vec::new();
    if reasons.is_empty() {
        tags.extend([
            "separate_role",
            "separate_assignment",
            "separate_session",
            "separate_runtime",
        ]);
        if let (Some(producer_run), Some(verifier_run)) = (producer_run, verifier_run) {
            if text(producer_run, "model") != text(verifier_run, "model") {
                tags.push("different_model");
            }
            if text(producer_run, "provider") != text(verifier_run, "provider") {
                tags.push("different_provider");
            }
        }
    }
    json!({
        "producerAssignmentId": producer.get("id").cloned().unwrap_or(Value::Null),
        "verifierAssignmentId": verifier.get("id").cloned().unwrap_or(Value::Null),
        "producerRunId": producer_run.and_then(|run| run.get("id")).cloned().unwrap_or(Value::Null),
        "verifierRunId": verifier_run.and_then(|run| run.get("id")).cloned().unwrap_or(Value::Null),
        "qualified": reasons.is_empty(),
        "reasons": reasons, "tags": tags,
        "note": if reasons.is_empty() {
            "角色、分配、会话与运行时均分离；这只说明最低身份条件，不代表核验结论为真。"
        } else {
            "尚不满足独立核验的最低身份条件。"
        }
    })
}

fn project_assignments(assignments: &[Value], runs: &[Value]) -> Vec<Value> {
    let by_id = |id: &str| assignments.iter().find(|item| text(item, "id") == id);
    let run_by_id = |id: &str| runs.iter().find(|run| text(run, "id") == id);
    assignments
        .iter()
        .map(|assignment| {
            let mut projected = assignment.clone();
            let run = assignment
                .get("runId")
                .and_then(Value::as_str)
                .and_then(run_by_id);
            let dependencies: Vec<Option<&Value>> = assignment
                .get("dependsOn")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .map(|dep| dep.as_str().and_then(by_id))
                        .collect()
                })
                .unwrap_or_default();
            let dep_run = |dep: &Option<&Value>| {
                dep.and_then(|item| item.get("runId"))
                    .and_then(Value::as_str)
                    .and_then(run_by_id)
            };
            let mut blocked_by = Value::Null;
            let state = if let Some(run) = run {
                format!("run_{}", text(run, "status"))
            } else if let Some(dep) = dependencies.iter().find(|dep| {
                dep.and_then(|item| item.get("runId"))
                    .and_then(Value::as_str)
                    .is_none()
            }) {
                blocked_by = dep
                    .and_then(|item| item.get("id"))
                    .cloned()
                    .unwrap_or(Value::Null);
                "waiting_for_dependency".to_string()
            } else if let Some(dep) = dependencies
                .iter()
                .find(|dep| dep_run(dep).map(|run| text(run, "status") == "unknown").unwrap_or(false))
            {
                blocked_by = dep
                    .and_then(|item| item.get("id"))
                    .cloned()
                    .unwrap_or(Value::Null);
                "blocked_upstream_unknown".to_string()
            } else if let Some(dep) = dependencies
                .iter()
                .find(|dep| dep_run(dep).map(|run| text(run, "status") != "returned").unwrap_or(false))
            {
                blocked_by = dep
                    .and_then(|item| item.get("id"))
                    .cloned()
                    .unwrap_or(Value::Null);
                "blocked_upstream_not_returned".to_string()
            } else {
                "ready_to_dispatch".to_string()
            };
            let independence: Vec<Value> = if text(assignment, "role") == "verifier" {
                dependencies
                    .iter()
                    .filter_map(|dep| dep.map(|producer| assess_independence(producer, assignment, runs)))
                    .collect()
            } else {
                Vec::new()
            };
            let independent_identity = if text(assignment, "role") == "verifier" {
                json!(!independence.is_empty()
                    && independence.iter().all(|item| bool_field(item, "qualified")))
            } else {
                Value::Null
            };
            if let Some(object) = projected.as_object_mut() {
                object.insert("runStatus".into(), run.map(|r| json!(text(r, "status"))).unwrap_or(Value::Null));
                object.insert("state".into(), json!(state));
                object.insert("blockedBy".into(), blocked_by);
                object.insert("independence".into(), json!(independence));
                object.insert("independentIdentity".into(), independent_identity);
            }
            projected
        })
        .collect()
}

fn project_mission(
    mission: &Value,
    events: &[Event],
    runs: &[Value],
    artifacts: &BTreeMap<String, Value>,
) -> Value {
    // Requirements are read in the order the person wrote them; ids are random.
    let mut criteria: Vec<Value> = Vec::new();
    let mut hypotheses: BTreeMap<String, Value> = BTreeMap::new();
    let mut evidence: BTreeMap<String, Value> = BTreeMap::new();
    let mut links: BTreeMap<String, Value> = BTreeMap::new();
    let mut judgments: Vec<Value> = Vec::new();
    let mut assignments: BTreeMap<String, Value> = BTreeMap::new();
    let mut ordered = events.to_vec();
    ordered.sort_by_key(|event| event.seq);
    for event in &ordered {
        let data = &event.data;
        let created = data
            .get("createdAt")
            .and_then(Value::as_str)
            .unwrap_or(&event.at);
        match event.kind.as_str() {
            "criterion/added" => {
                let id = text(data, "criterionId");
                criteria.push(
                    json!({
                        "targetType": "criterion", "id": id,
                        "text": data.get("text").cloned().unwrap_or(Value::Null),
                        "createdAt": created,
                    }),
                );
            }
            "hypothesis/recorded" => {
                let id = text(data, "hypothesisId");
                hypotheses.insert(
                    id.to_string(),
                    json!({
                        "targetType": "hypothesis", "id": id,
                        "statement": data.get("statement").cloned().unwrap_or(Value::Null),
                        "createdAt": created,
                    }),
                );
            }
            "evidence/registered" => {
                let id = text(data, "evidenceId");
                evidence.insert(
                    id.to_string(),
                    json!({
                        "id": id,
                        "title": data.get("title").cloned().unwrap_or(Value::Null),
                        "kind": data.get("kind").cloned().unwrap_or(Value::Null),
                        "source": data.get("source").cloned().unwrap_or(Value::Null),
                        "registeredAt": data.get("registeredAt").and_then(Value::as_str).unwrap_or(&event.at),
                        "registeredBy": data.get("registeredBy").cloned().unwrap_or(Value::Null),
                        "active": true, "retractedAt": null, "retractionRationale": null,
                    }),
                );
            }
            "evidence/linked" => {
                let id = text(data, "linkId");
                links.insert(
                    id.to_string(),
                    json!({
                        "id": id, "evidenceId": data.get("evidenceId").cloned().unwrap_or(Value::Null),
                        "targetType": data.get("targetType").cloned().unwrap_or(Value::Null),
                        "targetId": data.get("targetId").cloned().unwrap_or(Value::Null),
                        "stance": data.get("stance").cloned().unwrap_or(Value::Null),
                        "rationale": data.get("rationale").cloned().unwrap_or(Value::Null),
                        "assessedBy": data.get("assessedBy").cloned().unwrap_or(Value::Null),
                        "createdAt": created, "createdSeq": event.seq,
                        "active": true, "retractedAt": null, "retractionRationale": null,
                    }),
                );
            }
            "evidence/link-retracted" => {
                if let Some(link) = links.get_mut(text(data, "linkId")).and_then(Value::as_object_mut) {
                    link.insert("active".into(), json!(false));
                    link.insert("retractedAt".into(), json!(data.get("retractedAt").and_then(Value::as_str).unwrap_or(&event.at)));
                    link.insert("retractionRationale".into(), data.get("rationale").cloned().unwrap_or(Value::Null));
                }
            }
            "evidence/retracted" => {
                if let Some(item) = evidence.get_mut(text(data, "evidenceId")).and_then(Value::as_object_mut) {
                    item.insert("active".into(), json!(false));
                    item.insert("retractedAt".into(), json!(data.get("retractedAt").and_then(Value::as_str).unwrap_or(&event.at)));
                    item.insert("retractionRationale".into(), data.get("rationale").cloned().unwrap_or(Value::Null));
                }
            }
            "judgment/recorded" => {
                let mut judgment = data.clone();
                if let Some(object) = judgment.as_object_mut() {
                    object.insert("seq".into(), json!(event.seq));
                }
                judgments.push(judgment);
            }
            "assignment/created" => {
                let id = text(data, "assignmentId");
                assignments.insert(
                    id.to_string(),
                    json!({
                        "id": id, "role": data.get("role").cloned().unwrap_or(Value::Null),
                        "brief": data.get("brief").cloned().unwrap_or(Value::Null),
                        "dependsOn": data.get("dependsOn").cloned().unwrap_or_else(|| json!([])),
                        "targetRefs": data.get("targetRefs").cloned().unwrap_or_else(|| json!([])),
                        "createdAt": created, "runId": null, "attachedAt": null,
                    }),
                );
            }
            "assignment/run-attached" => {
                if let Some(item) = assignments.get_mut(text(data, "assignmentId")).and_then(Value::as_object_mut) {
                    item.insert("runId".into(), data.get("runId").cloned().unwrap_or(Value::Null));
                    item.insert("attachedAt".into(), json!(data.get("attachedAt").and_then(Value::as_str).unwrap_or(&event.at)));
                }
            }
            _ => {}
        }
    }
    let link_list: Vec<Value> = links.values().cloned().collect();
    let evidence_list: Vec<Value> = evidence.values().cloned().collect();
    let criterion_list: Vec<Value> = criteria
        .iter()
        .cloned()
        .map(|item| relation_projection(item.clone(), &link_list, &evidence_list, artifacts))
        .collect();
    let hypothesis_list: Vec<Value> = hypotheses
        .values()
        .map(|item| relation_projection(item.clone(), &link_list, &evidence_list, artifacts))
        .collect();
    let mut blocking = Vec::new();
    let mut ready_count = 0usize;
    for item in &criterion_list {
        let supports = item["counts"]["supports"].as_u64().unwrap_or(0);
        let refutes = item["counts"]["refutes"].as_u64().unwrap_or(0);
        let recorded_supports = item["recordedCounts"]["supports"].as_u64().unwrap_or(0);
        if supports > 0 && refutes == 0 {
            ready_count += 1;
        } else {
            let reason = if refutes > 0 {
                "ACTIVE_REFUTATION_RECORDED"
            } else if recorded_supports > 0 {
                "EVIDENCE_SNAPSHOT_NOT_CURRENT"
            } else {
                "NO_ACTIVE_SUPPORT"
            };
            blocking.push(json!({
                "criterionId": text(item, "id"), "reason": reason,
                "supports": supports, "refutes": refutes,
                "recordedCounts": item["recordedCounts"].clone(),
            }));
        }
    }
    let ready_for_acceptance = !criterion_list.is_empty() && blocking.is_empty();
    let decision = judgments.last().cloned();
    let is_accept = decision
        .as_ref()
        .map(|item| text(item, "outcome") == "accept")
        .unwrap_or(false);
    let review_kinds = [
        "criterion/added",
        "hypothesis/recorded",
        "evidence/registered",
        "evidence/linked",
        "evidence/link-retracted",
        "evidence/retracted",
        "assignment/created",
        "assignment/run-attached",
    ];
    let review_items: Vec<Value> = if is_accept {
        let cutoff = decision.as_ref().and_then(|item| item.get("seq")).and_then(Value::as_i64).unwrap_or(i64::MAX);
        ordered
            .iter()
            .filter(|event| event.seq > cutoff && review_kinds.contains(&event.kind.as_str()))
            .map(|event| json!({"seq": event.seq, "kind": event.kind}))
            .collect()
    } else {
        Vec::new()
    };
    let mut evidence_list = evidence_list;
    for item in &mut evidence_list {
        let id = text(item, "id").to_string();
        let is_active_file = bool_field(item, "active") && text(item, "kind") == "file";
        if let Some(object) = item.as_object_mut() {
            object.insert(
                "snapshotCheck".into(),
                if is_active_file {
                    artifacts.get(&id).cloned().unwrap_or(Value::Null)
                } else {
                    Value::Null
                },
            );
        }
        if let Some(object) = item.as_object_mut() {
            object.insert("activeLinks".into(), json!(active_link_count(&link_list, &id)));
        }
    }
    let default_decision = Value::Null;
    let decision_ref = decision.as_ref().unwrap_or(&default_decision);
    let mission_status = if decision.is_some() {
        text(decision_ref, "outcome")
    } else {
        "undecided"
    };
    let acceptance = if is_accept {
        json!({
            "judgmentId": decision_ref.get("judgmentId").cloned().unwrap_or(Value::Null),
            "seq": decision_ref.get("seq").cloned().unwrap_or(Value::Null),
            "at": decision_ref.get("createdAt").cloned().unwrap_or(Value::Null),
            "acceptedWithOpenItems": bool_field(decision_ref, "acceptedWithOpenItems"),
            "needsReview": !ready_for_acceptance || !review_items.is_empty(),
            "reviewItemsAfterAcceptance": review_items,
        })
    } else {
        Value::Null
    };
    let run_list: Vec<Value> = runs
        .iter()
        .map(|run| {
            let receipts = run.get("projection").map(|projection| {
                let item = &projection["receipts"];
                json!({
                    "count": item["count"].clone(), "lastSeq": item["lastSeq"].clone(),
                    "continuous": item["continuous"].clone(), "missing": item["missing"].clone(),
                })
            });
            json!({
                "id": text(run, "id"), "status": text(run, "status"),
                "provider": text(run, "provider"), "model": text(run, "model"),
                "sessionId": text(run, "session_id"), "runtimeId": text(run, "runtime_id"),
                "createdAt": text(run, "created_at"), "receipts": receipts,
            })
        })
        .collect();
    json!({
        "mission": {
            "id": text(mission, "id"), "title": text(mission, "title"),
            "brief": text(mission, "brief"), "workspace": text(mission, "workspace"),
            "createdAt": text(mission, "created_at"),
        },
        "criteria": criterion_list,
        "hypotheses": hypothesis_list,
        "evidence": evidence_list,
        "links": link_list,
        "judgments": judgments,
        "assignments": project_assignments(&assignments.values().cloned().collect::<Vec<_>>(), runs),
        "assessment": {
            "readyForAcceptance": ready_for_acceptance,
            "criteriaCount": criterion_list.len(), "readyCount": ready_count,
            "blocking": blocking,
            "meaning": "只表示按已记录关系可供人工裁决；不是自动通过，也不是事实为真的证明。",
        },
        "decision": decision,
        "missionStatus": mission_status,
        "acceptance": acceptance,
        "runs": run_list,
    })
}

fn digest_file(path: &Path) -> io::Result<(String, u64)> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    // Keep the streaming buffer on the heap. Tauri IPC commands can run on
    // worker threads with a much smaller stack than Rust's test threads; a
    // 1 MiB local array overflowed that stack in the signed release build.
    let mut buffer = vec![0u8; 64 * 1024];
    let mut bytes: u64 = 0;
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hash.update(&buffer[..read]);
        bytes += read as u64;
    }
    Ok((hex::encode(hash.finalize()), bytes))
}

fn check_artifact(evidence: &Value) -> Value {
    let source = &evidence["source"];
    let path = text(source, "path");
    let recorded_sha = text(source, "sha256");
    match digest_file(Path::new(path)) {
        Ok((sha, bytes)) => json!({
            "status": if sha == recorded_sha && source["bytes"].as_u64() == Some(bytes) {
                "unchanged"
            } else { "changed" },
            "recordedSha256": recorded_sha, "currentSha256": sha, "currentBytes": bytes,
        }),
        Err(error) => json!({
            "status": "missing_or_unreadable", "recordedSha256": recorded_sha,
            "currentSha256": null, "error": error.to_string(),
        }),
    }
}

fn get_mission_conn(conn: &Connection, mission_id: &str) -> AppResult<Value> {
    let mission = mission_row(conn, mission_id)?;
    let events = load_events(conn, mission_id)?;
    let runs = load_runs(conn, mission_id)?;
    let recorded = project_mission(&mission, &events, &runs, &BTreeMap::new());
    let mut artifacts = BTreeMap::new();
    if let Some(items) = recorded["evidence"].as_array() {
        for evidence in items {
            if bool_field(evidence, "active") && text(evidence, "kind") == "file" {
                artifacts.insert(text(evidence, "id").to_string(), check_artifact(evidence));
            }
        }
    }
    let mut projection = project_mission(&mission, &events, &runs, &artifacts);
    let inspection: Vec<Value> = projection["evidence"]
        .as_array()
        .unwrap_or(&Vec::new())
        .iter()
        .filter(|item| bool_field(item, "active") && item["snapshotCheck"].is_object())
        .map(|item| {
            let mut check = item["snapshotCheck"].as_object().cloned().unwrap_or_default();
            check.insert("evidenceId".into(), json!(text(item, "id")));
            check.insert("path".into(), json!(text(&item["source"], "path")));
            Value::Object(check)
        })
        .collect();
    let integrity = verify(conn, mission_id)?;
    let head_hash = events
        .last()
        .map(|event| event.hash.clone())
        .unwrap_or_else(|| GENESIS_HASH.to_string());
    if let Some(object) = projection.as_object_mut() {
        object.insert(
            "ledger".into(),
            json!({"events": events.len(), "headHash": head_hash, "integrity": integrity}),
        );
        object.insert("artifactInspection".into(), json!(inspection));
    }
    Ok(projection)
}

fn immediate(conn: &mut Connection) -> AppResult<rusqlite::Transaction<'_>> {
    conn.transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage)
}

/// Open or create a local Folio home without changing any mission. The folder
/// picker uses this to verify the selected directory before entering the UI.
pub fn list_missions(home: &str) -> AppResult<Value> {
    let conn = open_db(home)?;
    let mut stmt = conn
        .prepare("SELECT id FROM missions ORDER BY created_at DESC, id")
        .map_err(storage)?;
    let ids: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .map_err(storage)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(storage)?;
    let mut result = Vec::new();
    for id in ids {
        let mission = get_mission_conn(&conn, &id)?;
        let status = text(&mission, "missionStatus");
        let ledger_events = mission["ledger"]["events"].as_u64().unwrap_or(0);
        let integrity_ok = mission["ledger"]["integrity"]["ok"].as_bool().unwrap_or(false);
        result.push(json!({
            "id": id, "title": text(&mission["mission"], "title"),
            "createdAt": text(&mission["mission"], "createdAt"), "status": status,
            "criteria": mission["criteria"].as_array().map(Vec::len).unwrap_or(0),
            "hypotheses": mission["hypotheses"].as_array().map(Vec::len).unwrap_or(0),
            "evidence": mission["evidence"].as_array().map(|items| items.iter().filter(|item| bool_field(item, "active")).count()).unwrap_or(0),
            "runs": mission["runs"].as_array().map(Vec::len).unwrap_or(0),
            "links": mission["links"].as_array().map(|items| items.iter().filter(|item| bool_field(item, "active")).count()).unwrap_or(0),
            "assignments": mission["assignments"].as_array().map(Vec::len).unwrap_or(0),
            "ledgerEvents": ledger_events, "integrityOk": integrity_ok,
        }));
    }
    Ok(Value::Array(result))
}

pub fn get_mission(home: &str, mission_id: &str) -> AppResult<Value> {
    if mission_id.trim().is_empty() {
        return Err(invalid("missionId must not be empty"));
    }
    let conn = open_db(home)?;
    get_mission_conn(&conn, mission_id)
}

#[allow(clippy::too_many_arguments)]
pub fn create_mission(
    home: &str,
    title: &str,
    brief: &str,
    workspace: &str,
    criteria: &[String],
) -> AppResult<Value> {
    let title = required_text(title, "title", 500)?;
    let brief = required_text(brief, "brief", 100_000)?;
    let workspace = required_text(workspace, "workspace", 4000)?;
    let mut clean_criteria = Vec::new();
    for (index, criterion) in criteria.iter().enumerate() {
        clean_criteria.push(required_text(criterion, &format!("criterion {}", index + 1), 4000)?);
    }
    let mut conn = open_db(home)?;
    let mission_id = new_id("mis");
    let created_at = now_iso();
    let tx = immediate(&mut conn)?;
    tx.execute(
        "INSERT INTO missions (id, title, brief, workspace, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![&mission_id, &title, &brief, &workspace, &created_at],
    )
    .map_err(storage)?;
    append(
        &tx,
        &mission_id,
        "mission/opened",
        &json!({"missionId": mission_id, "title": title, "brief": brief, "workspace": workspace, "createdAt": created_at}),
    )?;
    for criterion in clean_criteria {
        let criterion_id = new_id("crit");
        append(
            &tx,
            &mission_id,
            "criterion/added",
            &json!({"criterionId": criterion_id, "text": criterion, "createdAt": now_iso()}),
        )?;
    }
    tx.commit().map_err(storage)?;
    get_mission_conn(&conn, &mission_id)
}

pub fn add_criterion(home: &str, mission_id: &str, value: &str) -> AppResult<Value> {
    let value = required_text(value, "text", 4000)?;
    let mut conn = open_db(home)?;
    let criterion_id = new_id("crit");
    let tx = immediate(&mut conn)?;
    mission_row(&tx, mission_id)?;
    append(
        &tx, mission_id, "criterion/added",
        &json!({"criterionId": criterion_id, "text": value, "createdAt": now_iso()}),
    )?;
    tx.commit().map_err(storage)?;
    get_mission_conn(&conn, mission_id)
}

pub fn add_hypothesis(home: &str, mission_id: &str, value: &str) -> AppResult<Value> {
    let value = required_text(value, "statement", 4000)?;
    let mut conn = open_db(home)?;
    let hypothesis_id = new_id("hyp");
    let tx = immediate(&mut conn)?;
    mission_row(&tx, mission_id)?;
    append(
        &tx, mission_id, "hypothesis/recorded",
        &json!({"hypothesisId": hypothesis_id, "statement": value, "createdAt": now_iso()}),
    )?;
    tx.commit().map_err(storage)?;
    get_mission_conn(&conn, mission_id)
}

pub fn add_file_evidence(
    home: &str,
    mission_id: &str,
    title: &str,
    file_path: &str,
    note: Option<&str>,
) -> AppResult<Value> {
    let title = required_text(title, "title", 500)?;
    let note = optional_text(note, "note", 20_000)?;
    let supplied = required_text(file_path, "path", 4000)?;
    let absolute: PathBuf = std::path::absolute(Path::new(&supplied)).map_err(|e| {
        FolioError::new("EVIDENCE_FILE_UNAVAILABLE", format!("cannot resolve evidence file: {supplied} ({e})"))
    })?;
    let absolute_text = absolute.to_string_lossy().to_string();
    let metadata = fs::metadata(&absolute).map_err(|e| {
        FolioError::new("EVIDENCE_FILE_UNAVAILABLE", format!("cannot read evidence file: {absolute_text} ({e})"))
    })?;
    if !metadata.is_file() {
        return Err(FolioError::new(
            "EVIDENCE_FILE_UNAVAILABLE",
            format!("cannot read evidence file: {absolute_text} (not a regular file)"),
        ));
    }
    let (sha256, bytes) = digest_file(&absolute).map_err(|e| {
        FolioError::new("EVIDENCE_FILE_UNAVAILABLE", format!("cannot read evidence file: {absolute_text} ({e})"))
    })?;
    let modified = metadata
        .modified()
        .map(|time| DateTime::<Utc>::from(time).to_rfc3339_opts(SecondsFormat::Millis, true))
        .unwrap_or_else(|_| now_iso());
    let mut conn = open_db(home)?;
    let evidence_id = new_id("evd");
    let registered_at = now_iso();
    let tx = immediate(&mut conn)?;
    mission_row(&tx, mission_id)?;
    append(
        &tx, mission_id, "evidence/registered",
        &json!({
            "evidenceId": evidence_id, "title": title, "note": note, "kind": "file",
            "registeredAt": registered_at, "registeredBy": "local-user",
            "source": {"type": "file_snapshot", "path": absolute_text, "sha256": sha256, "bytes": bytes, "modifiedAt": modified},
        }),
    )?;
    tx.commit().map_err(storage)?;
    get_mission_conn(&conn, mission_id)
}

pub fn add_human_evidence(
    home: &str,
    mission_id: &str,
    title: &str,
    statement: &str,
    note: Option<&str>,
) -> AppResult<Value> {
    let title = required_text(title, "title", 500)?;
    let statement = required_text(statement, "statement", 20_000)?;
    let note = optional_text(note, "note", 20_000)?;
    let mut conn = open_db(home)?;
    let evidence_id = new_id("evd");
    let registered_at = now_iso();
    let tx = immediate(&mut conn)?;
    mission_row(&tx, mission_id)?;
    append(
        &tx, mission_id, "evidence/registered",
        &json!({
            "evidenceId": evidence_id, "title": title, "note": note, "kind": "human_attestation",
            "registeredAt": registered_at, "registeredBy": "local-user",
            "source": {"type": "human_attestation", "statement": statement},
        }),
    )?;
    tx.commit().map_err(storage)?;
    get_mission_conn(&conn, mission_id)
}

pub fn link_evidence(
    home: &str,
    mission_id: &str,
    evidence_id: &str,
    target_type: &str,
    target_id: &str,
    stance: &str,
    rationale: &str,
) -> AppResult<Value> {
    if !matches!(target_type, "criterion" | "hypothesis") {
        return Err(invalid("targetType must be criterion or hypothesis"));
    }
    if !STANCES.contains(&stance) {
        return Err(invalid("stance must be supports or refutes"));
    }
    let rationale = required_text(rationale, "rationale", 20_000)?;
    let mut conn = open_db(home)?;
    let link_id = new_id("lnk");
    let tx = immediate(&mut conn)?;
    let state = get_mission_conn(&tx, mission_id)?;
    let evidence = state["evidence"]
        .as_array()
        .and_then(|items| items.iter().find(|item| text(item, "id") == evidence_id))
        .ok_or_else(|| FolioError::new("EVIDENCE_NOT_FOUND", format!("unknown evidence in mission: {evidence_id}")))?;
    if !bool_field(evidence, "active") {
        return Err(FolioError::new("EVIDENCE_RETRACTED", format!("evidence was retracted: {evidence_id}")));
    }
    let target_key = if target_type == "criterion" { "criteria" } else { "hypotheses" };
    let target_exists = state[target_key]
        .as_array()
        .map(|items| items.iter().any(|item| text(item, "id") == target_id))
        .unwrap_or(false);
    if !target_exists {
        return Err(FolioError::new("TARGET_NOT_FOUND", format!("unknown {target_type} in mission: {target_id}")));
    }
    let duplicate = state["links"]
        .as_array()
        .map(|items| {
            items.iter().any(|link| {
                bool_field(link, "active")
                    && text(link, "evidenceId") == evidence_id
                    && text(link, "targetType") == target_type
                    && text(link, "targetId") == target_id
                    && text(link, "stance") == stance
            })
        })
        .unwrap_or(false);
    if duplicate {
        return Err(FolioError::new("DUPLICATE_LINK", "this active evidence-to-target assessment already exists"));
    }
    append(
        &tx, mission_id, "evidence/linked",
        &json!({
            "linkId": link_id, "evidenceId": evidence_id, "targetType": target_type,
            "targetId": target_id, "stance": stance, "rationale": rationale,
            "createdAt": now_iso(), "assessedBy": {"kind": "local_user_record", "authentication": "none"},
        }),
    )?;
    tx.commit().map_err(storage)?;
    get_mission_conn(&conn, mission_id)
}

pub fn retract_link(home: &str, mission_id: &str, link_id: &str, rationale: &str) -> AppResult<Value> {
    let rationale = required_text(rationale, "rationale", 20_000)?;
    let mut conn = open_db(home)?;
    let tx = immediate(&mut conn)?;
    let state = get_mission_conn(&tx, mission_id)?;
    let link = state["links"]
        .as_array()
        .and_then(|items| items.iter().find(|item| text(item, "id") == link_id))
        .ok_or_else(|| FolioError::new("LINK_NOT_FOUND", format!("unknown link: {link_id}")))?;
    if !bool_field(link, "active") {
        return Err(FolioError::new("LINK_ALREADY_RETRACTED", format!("link already retracted: {link_id}")));
    }
    append(
        &tx, mission_id, "evidence/link-retracted",
        &json!({"linkId": link_id, "rationale": rationale, "retractedAt": now_iso()}),
    )?;
    tx.commit().map_err(storage)?;
    get_mission_conn(&conn, mission_id)
}

pub fn retract_evidence(home: &str, mission_id: &str, evidence_id: &str, rationale: &str) -> AppResult<Value> {
    let rationale = required_text(rationale, "rationale", 20_000)?;
    let mut conn = open_db(home)?;
    let tx = immediate(&mut conn)?;
    let state = get_mission_conn(&tx, mission_id)?;
    let evidence = state["evidence"]
        .as_array()
        .and_then(|items| items.iter().find(|item| text(item, "id") == evidence_id))
        .ok_or_else(|| FolioError::new("EVIDENCE_NOT_FOUND", format!("unknown evidence: {evidence_id}")))?;
    if !bool_field(evidence, "active") {
        return Err(FolioError::new("EVIDENCE_ALREADY_RETRACTED", format!("evidence already retracted: {evidence_id}")));
    }
    append(
        &tx, mission_id, "evidence/retracted",
        &json!({"evidenceId": evidence_id, "rationale": rationale, "retractedAt": now_iso()}),
    )?;
    tx.commit().map_err(storage)?;
    get_mission_conn(&conn, mission_id)
}

pub fn record_judgment(
    home: &str,
    mission_id: &str,
    outcome: &str,
    rationale: &str,
    acknowledge_open_items: bool,
) -> AppResult<Value> {
    if !OUTCOMES.contains(&outcome) {
        return Err(invalid(format!("unknown judgment outcome: {outcome}")));
    }
    let rationale = required_text(rationale, "rationale", 20_000)?;
    let mut conn = open_db(home)?;
    let judgment_id = new_id("jdg");
    let tx = immediate(&mut conn)?;
    let state = get_mission_conn(&tx, mission_id)?;
    let ready = bool_field(&state["assessment"], "readyForAcceptance");
    if outcome == "accept" && !ready && !acknowledge_open_items {
        return Err(
            FolioError::new(
                "ACCEPTANCE_NOT_READY",
                "acceptance needs active support for every criterion and no active refutation; a human may explicitly acknowledge open items",
            )
            .with_details(state["assessment"]["blocking"].clone()),
        );
    }
    let last_seq = state["ledger"]["events"].as_i64().unwrap_or(0) - 1;
    let last_hash = if state["ledger"]["events"].as_u64().unwrap_or(0) == 0 {
        GENESIS_HASH.to_string()
    } else {
        text(&state["ledger"], "headHash").to_string()
    };
    append(
        &tx, mission_id, "judgment/recorded",
        &json!({
            "judgmentId": judgment_id, "outcome": outcome, "rationale": rationale,
            "createdAt": now_iso(), "actor": {"kind": "local_user_record", "authentication": "none"},
            "evidenceCutoffSeq": last_seq, "evidenceHeadHash": last_hash,
            "readinessAtJudgment": {"readyForAcceptance": ready, "blocking": state["assessment"]["blocking"]},
            "acceptedWithOpenItems": outcome == "accept" && !ready,
        }),
    )?;
    tx.commit().map_err(storage)?;
    get_mission_conn(&conn, mission_id)
}

pub fn plan_assignment(
    home: &str,
    mission_id: &str,
    role: &str,
    brief: &str,
    depends_on: &[String],
    target_refs: &[String],
) -> AppResult<Value> {
    if !ROLES.contains(&role) {
        return Err(invalid("role must be producer or verifier"));
    }
    let brief = required_text(brief, "brief", 20_000)?;
    let mut conn = open_db(home)?;
    let assignment_id = new_id("asg");
    let tx = immediate(&mut conn)?;
    let state = get_mission_conn(&tx, mission_id)?;
    let assignments = state["assignments"].as_array().cloned().unwrap_or_default();
    for dep in depends_on {
        let upstream = assignments.iter().find(|item| text(item, "id") == dep).ok_or_else(|| {
            FolioError::new("ASSIGNMENT_NOT_FOUND", format!("unknown dependency: {dep}"))
        })?;
        if text(upstream, "role") != "producer" {
            return Err(FolioError::new(
                "DEPENDENCY_NOT_PRODUCER",
                format!("verifier dependencies must be producer assignments: {dep}"),
            ));
        }
    }
    let unique = |values: &[String]| -> bool {
        let set: HashSet<&str> = values.iter().map(String::as_str).collect();
        set.len() == values.len()
    };
    if !unique(depends_on) {
        return Err(FolioError::new("DUPLICATE_DEPENDENCY", "dependsOn contains duplicates"));
    }
    for target in target_refs {
        let Some((target_type, target_id)) = target.split_once(':') else {
            return Err(FolioError::new("INVALID_TARGET_REF", "target must be criterion:<id> or hypothesis:<id>"));
        };
        if target_id.is_empty() || !matches!(target_type, "criterion" | "hypothesis") {
            return Err(FolioError::new("INVALID_TARGET_REF", "target must be criterion:<id> or hypothesis:<id>"));
        }
        let key = if target_type == "criterion" { "criteria" } else { "hypotheses" };
        let found = state[key]
            .as_array()
            .map(|items| items.iter().any(|item| text(item, "id") == target_id))
            .unwrap_or(false);
        if !found {
            return Err(FolioError::new("TARGET_NOT_FOUND", format!("unknown planning target: {target}")));
        }
    }
    if !unique(target_refs) {
        return Err(FolioError::new("DUPLICATE_TARGET", "targetRefs contains duplicates"));
    }
    if role == "verifier" {
        if target_refs.is_empty() {
            return Err(FolioError::new("VERIFIER_TARGET_REQUIRED", "a verifier assignment must name at least one criterion or hypothesis"));
        }
        if depends_on.is_empty() {
            return Err(FolioError::new("VERIFIER_PRODUCER_REQUIRED", "a verifier assignment must depend on at least one producer assignment"));
        }
    }
    append(
        &tx, mission_id, "assignment/created",
        &json!({
            "assignmentId": assignment_id, "role": role, "brief": brief,
            "dependsOn": depends_on, "targetRefs": target_refs, "createdAt": now_iso(),
        }),
    )?;
    tx.commit().map_err(storage)?;
    get_mission_conn(&conn, mission_id)
}

pub fn attach_run(home: &str, mission_id: &str, assignment_id: &str, run_id: &str) -> AppResult<Value> {
    let mut conn = open_db(home)?;
    let tx = immediate(&mut conn)?;
    let state = get_mission_conn(&tx, mission_id)?;
    let assignments = state["assignments"].as_array().cloned().unwrap_or_default();
    let assignment = assignments
        .iter()
        .find(|item| text(item, "id") == assignment_id)
        .ok_or_else(|| FolioError::new("ASSIGNMENT_NOT_FOUND", format!("unknown assignment: {assignment_id}")))?;
    if let Some(existing) = assignment.get("runId").and_then(Value::as_str) {
        return Err(FolioError::new("ASSIGNMENT_ALREADY_ATTACHED", format!("assignment already has run: {existing}")));
    }
    if !state["runs"].as_array().map(|items| items.iter().any(|run| text(run, "id") == run_id)).unwrap_or(false) {
        return Err(FolioError::new("RUN_NOT_IN_MISSION", format!("run is not part of this mission: {run_id}")));
    }
    if assignments.iter().any(|item| item.get("runId").and_then(Value::as_str) == Some(run_id)) {
        return Err(FolioError::new("RUN_ALREADY_ATTACHED", format!("run is already assigned: {run_id}")));
    }
    append(
        &tx, mission_id, "assignment/run-attached",
        &json!({"assignmentId": assignment_id, "runId": run_id, "attachedAt": now_iso()}),
    )?;
    tx.commit().map_err(storage)?;
    get_mission_conn(&conn, mission_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn criterion<'a>(state: &'a Value, id: &str) -> &'a Value {
        state["criteria"].as_array().unwrap().iter().find(|item| item["id"] == id).unwrap()
    }
    fn evidence<'a>(state: &'a Value, id: &str) -> &'a Value {
        state["evidence"].as_array().unwrap().iter().find(|item| item["id"] == id).unwrap()
    }
    fn link<'a>(state: &'a Value, id: &str) -> &'a Value {
        state["links"].as_array().unwrap().iter().find(|item| item["id"] == id).unwrap()
    }

    #[test]
    fn file_digest_streams_without_a_large_worker_stack_allocation() {
        // Regression for the signed 0.1.0 GUI crashing with 0xc00000fd when
        // registering its first file. Tauri's worker stack is smaller than a
        // unit-test thread's; this must work with only 512 KiB.
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("stream.bin");
        let original: Vec<u8> = (0..(2 * 1024 * 1024 + 17)).map(|n| (n % 251) as u8).collect();
        let expected = hex::encode(Sha256::digest(&original));
        fs::write(&path, &original).unwrap();
        let (hash, bytes) = std::thread::Builder::new()
            .stack_size(512 * 1024)
            .spawn(move || digest_file(&path))
            .unwrap().join().unwrap().unwrap();
        assert_eq!(hash, expected);
        assert_eq!(bytes, original.len() as u64);
    }

    #[test]
    fn native_ledger_lifecycle_preserves_history_and_checks_files() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("folio-home");
        let home = home.to_string_lossy().to_string();
        let artifact = temp.path().join("measurement.txt");
        let original = b"independent measurement: 42\n";
        fs::write(&artifact, original).unwrap();
        let artifact = artifact.to_string_lossy().to_string();

        assert!(list_missions(&home).unwrap().as_array().unwrap().is_empty());
        let state = create_mission(&home, "Verify a probe", "Local outer-control test", &home, &["Measurement is reproducible".into(), "Limits are recorded".into()]).unwrap();
        let mission_id = state["mission"]["id"].as_str().unwrap().to_string();
        let text_in_order: Vec<&str> = state["criteria"].as_array().unwrap().iter().map(|item| item["text"].as_str().unwrap()).collect();
        assert_eq!(text_in_order, vec!["Measurement is reproducible", "Limits are recorded"]);
        let criterion_a = state["criteria"][0]["id"].as_str().unwrap().to_string();
        let criterion_b = state["criteria"][1]["id"].as_str().unwrap().to_string();
        assert_eq!(state["missionStatus"], "undecided");
        assert_eq!(state["ledger"]["integrity"]["ok"], true);
        assert_eq!(state["assessment"]["readyForAcceptance"], false);

        let state = add_hypothesis(&home, &mission_id, "The difference comes from sampling.").unwrap();
        let hypothesis_id = state["hypotheses"][0]["id"].as_str().unwrap().to_string();
        let state = add_file_evidence(&home, &mission_id, "Raw measurement", &artifact, Some("Created by the test, not a model run.")).unwrap();
        let file_id = state["evidence"][0]["id"].as_str().unwrap().to_string();
        let expected_hash = hex::encode(Sha256::digest(original));
        assert_eq!(state["evidence"][0]["source"]["sha256"], expected_hash);
        assert_eq!(evidence(&state, &file_id)["snapshotCheck"]["status"], "unchanged");
        let state = add_human_evidence(&home, &mission_id, "Limit note", "The test covers one local file.", None).unwrap();
        let human_id = state["evidence"].as_array().unwrap().iter().find(|item| item["kind"] != "file").unwrap()["id"].as_str().unwrap().to_string();

        let mut state = link_evidence(&home, &mission_id, &file_id, "criterion", &criterion_a, "supports", "The file records the result.").unwrap();
        let first_link = state["links"][0]["id"].as_str().unwrap().to_string();
        assert_eq!(criterion(&state, &criterion_a)["state"], "supported");
        assert_eq!(criterion(&state, &criterion_a)["counts"]["supports"], 1);
        let duplicate = link_evidence(&home, &mission_id, &file_id, "criterion", &criterion_a, "supports", "again").unwrap_err();
        assert_eq!(duplicate.code, "DUPLICATE_LINK");
        let not_ready = record_judgment(&home, &mission_id, "accept", "Try to accept too early", false).unwrap_err();
        assert_eq!(not_ready.code, "ACCEPTANCE_NOT_READY");

        // A modified artifact stays in the ledger as recorded evidence, but must
        // stop contributing active support until its bytes match again.
        fs::write(&artifact, b"changed after registration").unwrap();
        state = get_mission(&home, &mission_id).unwrap();
        assert_eq!(evidence(&state, &file_id)["snapshotCheck"]["status"], "changed");
        assert_eq!(criterion(&state, &criterion_a)["state"], "snapshot_unavailable");
        assert_eq!(state["assessment"]["readyForAcceptance"], false);
        fs::write(&artifact, original).unwrap();
        state = link_evidence(&home, &mission_id, &human_id, "hypothesis", &hypothesis_id, "refutes", "The recorded limit does not prove the explanation.").unwrap();
        assert_eq!(state["hypotheses"][0]["state"], "refuted");

        state = retract_link(&home, &mission_id, &first_link, "The first assessment is superseded.").unwrap();
        assert_eq!(link(&state, &first_link)["active"], false);
        assert_eq!(link(&state, &first_link)["retractionRationale"], "The first assessment is superseded.");
        state = link_evidence(&home, &mission_id, &file_id, "criterion", &criterion_a, "supports", "Reassessed against the restored bytes.").unwrap();
        let second_link = state["links"].as_array().unwrap().iter().find(|item| item["id"] != first_link && item["active"] == true && item["evidenceId"] == file_id).unwrap()["id"].as_str().unwrap().to_string();
        assert_ne!(first_link, second_link);
        state = link_evidence(&home, &mission_id, &human_id, "criterion", &criterion_b, "supports", "The recorded scope states its limits.").unwrap();
        assert_eq!(state["assessment"]["readyForAcceptance"], true);
        assert_eq!(state["assessment"]["readyCount"], 2);
        assert_eq!(state["assessment"]["blocking"].as_array().unwrap().len(), 0);

        state = record_judgment(&home, &mission_id, "accept", "Human accepts with both criteria visibly supported.", false).unwrap();
        assert_eq!(state["missionStatus"], "accept");
        assert_eq!(state["acceptance"]["needsReview"], false);
        assert_eq!(state["acceptance"]["acceptedWithOpenItems"], false);
        assert_eq!(state["judgments"].as_array().unwrap().len(), 1);

        state = add_hypothesis(&home, &mission_id, "A new open question arrives after acceptance.").unwrap();
        assert_eq!(state["acceptance"]["needsReview"], true);
        assert_eq!(state["acceptance"]["reviewItemsAfterAcceptance"].as_array().unwrap().len(), 1);
        assert_eq!(state["acceptance"]["reviewItemsAfterAcceptance"][0]["kind"], "hypothesis/recorded");

        let before_restart = state["ledger"]["events"].as_u64().unwrap();
        let reopened = get_mission(&home, &mission_id).unwrap();
        assert_eq!(reopened["ledger"]["events"].as_u64().unwrap(), before_restart);
        let listed = list_missions(&home).unwrap();
        assert_eq!(listed[0]["id"], mission_id);
        assert_eq!(listed[0]["status"], "accept");
        assert_eq!(listed[0]["criteria"], 2);
        assert_eq!(listed[0]["evidence"], 2);
        assert_eq!(listed[0]["integrityOk"], true);

        // Verify detection of direct database tampering, rather than only the
        // happy path. The append-only triggers first reject ordinary writes.
        let conn = open_db(&home).unwrap();
        let append_only = conn.execute("UPDATE outer_events SET payload = '{}' WHERE mission_id = ?1", params![mission_id]).unwrap_err();
        assert!(append_only.to_string().contains("append-only"));
        conn.execute_batch("DROP TRIGGER outer_events_no_update;").unwrap();
        conn.execute("UPDATE outer_events SET payload = '{}' WHERE mission_id = ?1 AND seq = 1", params![mission_id]).unwrap();
        let corrupted = get_mission(&home, &mission_id).unwrap();
        assert_eq!(corrupted["ledger"]["integrity"]["ok"], false);
        assert_eq!(list_missions(&home).unwrap()[0]["integrityOk"], false);
        drop(conn);

        let snapshot: Vec<Value> = reopened["criteria"].as_array().unwrap().iter().map(|item| json!({"id": item["id"], "text": item["text"]})).collect();
        fs::write(&artifact, b"probe").unwrap();
        assert_eq!(snapshot.len(), 2);
        assert!(artifact.to_lowercase().ends_with("measurement.txt"));
    }
}
