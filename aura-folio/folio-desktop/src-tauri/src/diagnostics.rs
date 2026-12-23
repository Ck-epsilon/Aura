//! Structured operation records for the desktop shell.
//!
//! `log` predates this module and remains the low-level text trail. These
//! records add what a text line cannot: a stable operation id, a phase, and
//! machine-readable measurements. Consumers can correlate a download shown to
//! the user with the later verify/install outcome. They are local-only,
//! append-only JSON Lines and never sent over the network.
//!
//! Call sites pass only a small, fixed set of counts, versions and codes. Do
//! not pass request URLs, response bodies, tokens or arbitrary error strings
//! here (the legacy text log has its own narrower rules). The two files roll
//! at startup; this is a diagnostic slice, not yet a process-wide trace system.
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};

const EVENT_FILE: &str = "folio-operations.jsonl";
const MAX_BYTES: u64 = 2 * 1024 * 1024;

static EVENT_PATH: OnceLock<PathBuf> = OnceLock::new();
static WRITE_LOCK: Mutex<()> = Mutex::new(());
static OPERATION_SEQUENCE: AtomicU64 = AtomicU64::new(0);

pub(crate) fn init(app_data: &Path) -> PathBuf {
    let dir = app_data.join("logs");
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join(EVENT_FILE);
    if let Ok(meta) = std::fs::metadata(&path) {
        if meta.len() > MAX_BYTES {
            // Windows rename does not replace an existing destination. Drop
            // only our own previous generation so future rotations still work.
            let _ = std::fs::remove_file(dir.join("folio-operations.previous.jsonl"));
            let _ = std::fs::rename(&path, dir.join("folio-operations.previous.jsonl"));
        }
    }
    let _ = EVENT_PATH.set(path.clone());
    path
}

/// Produces an id that is unique within this process and readable across the
/// text and structured trails. It is not a secret or a user identifier.
pub(crate) fn operation_id(kind: &str) -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|time| time.as_millis())
        .unwrap_or_default();
    let sequence = OPERATION_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    format!("{kind}-{}-{millis}-{sequence}", std::process::id())
}

/// Records one state transition. `fields` should contain small, typed facts.
/// Writing is best effort: diagnostics must never be able to break the
/// operation the user asked for.
pub(crate) fn event(operation: &str, id: &str, phase: &str, fields: Value) {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|time| time.as_millis())
        .unwrap_or_default();
    let record = record(operation, id, phase, fields, timestamp as u64);
    if let Some(path) = EVENT_PATH.get() {
        // Serialize with the same lock as the append so concurrent operations
        // cannot interleave halves of a JSON line.
        let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        append(path, &record);
    }
}

fn append(path: &Path, record: &Value) {
    let Ok(mut encoded) = serde_json::to_vec(record) else {
        return;
    };
    encoded.push(b'\n');
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = file.write_all(&encoded);
    }
}

fn record(operation: &str, id: &str, phase: &str, fields: Value, timestamp: u64) -> Value {
    let mut record = Map::new();
    record.insert("v".to_string(), Value::from(1));
    record.insert("ts_ms".to_string(), Value::from(timestamp));
    record.insert("operation".to_string(), Value::from(operation));
    record.insert("id".to_string(), Value::from(id));
    record.insert("phase".to_string(), Value::from(phase));
    if let Value::Object(fields) = fields {
        for (key, value) in fields {
            record.insert(key, value);
        }
    }
    Value::Object(record)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_shape_has_correlation_phase_and_typed_fields() {
        let value = record(
            "update.download",
            "update-1-2",
            "progress",
            serde_json::json!({ "received_bytes": 4096 }),
            123,
        );
        let line = serde_json::to_string(&value).unwrap();
        let parsed: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(parsed["id"], "update-1-2");
        assert_eq!(parsed["phase"], "progress");
        assert_eq!(parsed["received_bytes"], 4096);
        assert_eq!(parsed["v"], 1);
        assert_eq!(parsed["ts_ms"], 123);
        assert!(line.ends_with('}') && !line.contains('\n'));
    }

    #[test]
    fn operation_ids_remain_distinct_within_a_process() {
        let ids: std::collections::HashSet<String> =
            (0..1000).map(|_| operation_id("update")).collect();
        assert_eq!(ids.len(), 1000);
        assert!(ids.iter().all(|id| id.starts_with("update-")));
    }

    #[test]
    fn appended_events_are_independent_json_lines_with_only_our_fields() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(EVENT_FILE);
        let first = record(
            "update.check",
            "update-1-2",
            "started",
            serde_json::json!({}),
            1,
        );
        let second = record(
            "update.download",
            "update-1-2",
            "progress",
            serde_json::json!({ "received_bytes": 10, "total_bytes": null }),
            2,
        );
        append(&path, &first);
        append(&path, &second);
        let text = std::fs::read_to_string(path).unwrap();
        let lines: Vec<Value> = text
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0]["operation"], "update.check");
        assert_eq!(lines[1]["id"], "update-1-2");
        assert_eq!(lines[1]["received_bytes"], 10);
        assert!(lines[1]["total_bytes"].is_null());
        assert!(!text.contains("Authorization"));
    }
}
