// AuraFolio launcher — shared shell state for the desktop and the phone.
//
// The desktop bridge and the remote helper both read the same files. Keeping
// their normalization in one place matters: a phone acknowledging an item must
// remove the same id the desktop just read, and the phone's loop snapshot must
// carry exactly the fields the Electron provider exposed.
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

const UNREAD_FILE: &str = "unread.json";
const UNREAD_LIMIT: usize = 500;
const UNREAD_ID_LIMIT: usize = 128;
const LOOP_TASK_LIMIT: usize = 200;
const LOOP_TEXT_LIMIT: usize = 120;

static UNREAD_LOCK: Mutex<()> = Mutex::new(());

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) fn read_json(path: &Path) -> Option<Value> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// Replace a JSON file without letting a half-written document become visible.
/// The temporary lives beside the target so the rename stays on one volume.
pub(crate) fn write_json_atomic(path: &Path, value: &Value) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("state.json");
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp: PathBuf = path.with_file_name(format!(
        ".{file_name}.{}.{}.tmp",
        std::process::id(),
        nanos
    ));
    let bytes = serde_json::to_vec(value).map_err(|err| io::Error::other(err.to_string()))?;
    fs::write(&temp, bytes)?;
    match fs::rename(&temp, path) {
        Ok(()) => Ok(()),
        Err(err) => {
            let _ = fs::remove_file(&temp);
            Err(err)
        }
    }
}

/// `String(value || '')`: keep ordinary scalars, treat absent and falsy values
/// as empty. Object/array inputs are not meaningful for these record fields.
fn js_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::Bool(true)) => "true".to_string(),
        Some(Value::Bool(false)) | Some(Value::Null) | None => String::new(),
        Some(_) => String::new(),
    }
}

/// `Number(value) || 0`, with non-finite values folded to zero because they
/// cannot be written to JSON anyway. Integral values stay integers.
fn js_number(value: Option<&Value>) -> f64 {
    match value {
        Some(Value::Number(number)) => number.as_f64().unwrap_or(0.0),
        Some(Value::String(text)) => text.trim().parse::<f64>().unwrap_or(f64::NAN),
        Some(Value::Bool(true)) => 1.0,
        Some(Value::Bool(false)) | Some(Value::Null) | None => 0.0,
        Some(_) => f64::NAN,
    }
}

fn number_or_zero(value: Option<&Value>) -> Value {
    let value = js_number(value);
    if !value.is_finite() || value == 0.0 {
        return json!(0);
    }
    if value.fract() == 0.0 && value >= 0.0 && value <= 9_007_199_254_740_991.0 {
        return json!(value as u64);
    }
    json!(value)
}

fn timestamp_or_zero(value: Option<&Value>) -> u64 {
    let value = js_number(value);
    if value.is_finite() && value > 0.0 {
        value as u64
    } else {
        0
    }
}

fn normalize_id(raw: &str) -> Option<&str> {
    let id = raw.trim();
    if id.is_empty() || id.chars().count() > UNREAD_ID_LIMIT {
        return None;
    }
    Some(id)
}

/// Insertion-ordered, trimmed, de-duplicated, capped. This is the same shape as
/// Electron's `normalizeIds`: order is observable in the unread list.
fn normalize_ids(values: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in values {
        let Some(id) = normalize_id(&raw) else {
            continue;
        };
        if seen.insert(id.to_string()) {
            out.push(id.to_string());
            if out.len() >= UNREAD_LIMIT {
                break;
            }
        }
    }
    out
}

fn ids_from_value(value: Option<&Value>) -> Vec<String> {
    let Some(items) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    normalize_ids(items.iter().filter_map(Value::as_str).map(str::to_string))
}

fn unread_path(app_data: &Path) -> PathBuf {
    app_data.join(UNREAD_FILE)
}

fn unread_read_locked(path: &Path) -> Value {
    let document = read_json(path).unwrap_or(Value::Null);
    let unread = ids_from_value(document.get("unread"));
    let updated = timestamp_or_zero(document.get("updatedAt"));
    json!({ "unread": unread, "updatedAt": updated })
}

fn unread_write_locked(path: &Path, ids: Vec<String>) -> Value {
    let unread = normalize_ids(ids);
    let document = json!({ "unread": unread, "updatedAt": now_ms() });
    if let Err(err) = write_json_atomic(path, &document) {
        crate::log(&format!("unread write failed: {err}"));
    }
    document
}

/// Current unread state, with the same normalization the Electron provider uses.
pub(crate) fn unread_snapshot(app_data: &Path) -> Value {
    let guard = UNREAD_LOCK.lock().unwrap_or_else(|err| err.into_inner());
    let value = unread_read_locked(&unread_path(app_data));
    drop(guard);
    value
}

/// Apply `{mark, ack}` and return the new state. Marks are applied before acks,
/// matching the provider's single pass. The id lists are normalized on input and
/// again before writing, so this remains true even if both lists are large.
pub(crate) fn unread_apply(app_data: &Path, operation: &Value) -> Value {
    let guard = UNREAD_LOCK.lock().unwrap_or_else(|err| err.into_inner());
    let path = unread_path(app_data);
    let current = unread_read_locked(&path);
    let mut ids: Vec<String> = ids_from_value(current.get("unread"));
    let mut seen: HashSet<String> = ids.iter().cloned().collect();
    for id in ids_from_value(operation.get("mark")) {
        if seen.insert(id.clone()) {
            ids.push(id);
        }
    }
    for id in ids_from_value(operation.get("ack")) {
        if seen.remove(&id) {
            ids.retain(|existing| existing != &id);
        }
    }
    let value = unread_write_locked(&path, ids);
    drop(guard);
    value
}

/// The phone-facing loop snapshot. Only the fields the Electron provider
/// forwards are kept; the raw file can contain much more private scheduler data.
pub(crate) fn loop_snapshot(home: &Path) -> Value {
    let path = home.join("aurafolio").join("loop-tasks.json");
    let mut tasks = Vec::new();
    if let Some(Value::Array(items)) = read_json(&path) {
        for task in items.iter().take(LOOP_TASK_LIMIT) {
            let Some(task) = task.as_object() else {
                continue;
            };
            let text = |key: &str| -> String {
                js_text(task.get(key))
                    .chars()
                    .take(LOOP_TEXT_LIMIT)
                    .collect()
            };
            tasks.push(json!({
                "id": text("id"),
                "sessionId": text("sessionId"),
                "dynamic": task.get("dynamic") == Some(&Value::Bool(true)),
                "intervalMs": number_or_zero(task.get("intervalMs")),
                "nextRunAt": number_or_zero(task.get("nextRunAt")),
                "runs": number_or_zero(task.get("runs")),
                "awaitingDelay": task.get("awaitingDelay") == Some(&Value::Bool(true)),
                "prompt": text("prompt"),
                "lastDelayReason": text("lastDelayReason"),
            }));
        }
    }
    json!({ "tasks": tasks })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!(
            "auraf-store-{name}-{}-{}",
            std::process::id(),
            now_ms()
        ));
        fs::create_dir_all(&base).unwrap();
        base
    }

    #[test]
    fn unread_keeps_insertion_order_and_normalizes_ids() {
        let dir = temp_dir("order");
        fs::write(
            dir.join(UNREAD_FILE),
            r#"{"unread":[" b ","a","b","", "x"],"updatedAt":42}"#,
        )
        .unwrap();
        let value = unread_snapshot(&dir);
        assert_eq!(value["unread"], json!(["b", "a", "x"]));
        assert_eq!(value["updatedAt"], 42);

        let next = unread_apply(
            &dir,
            &json!({"mark":["c"," a "], "ack":["b"]}),
        );
        assert_eq!(next["unread"], json!(["a", "x", "c"]));
        assert!(next["updatedAt"].as_u64().unwrap() > 42);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn unread_ignores_long_ids_and_caps_the_list() {
        let dir = temp_dir("cap");
        let long = "a".repeat(UNREAD_ID_LIMIT + 1);
        let mut items: Vec<Value> = (0..520).map(|index| json!(index.to_string())).collect();
        items.push(json!(long));
        fs::write(
            dir.join(UNREAD_FILE),
            serde_json::to_vec(&json!({"unread": items})).unwrap(),
        )
        .unwrap();
        let value = unread_snapshot(&dir);
        assert_eq!(value["unread"].as_array().unwrap().len(), UNREAD_LIMIT);
        assert_eq!(value["unread"][0], "0");
    }

    #[test]
    fn corrupted_unread_becomes_empty_state() {
        let dir = temp_dir("corrupt");
        fs::write(dir.join(UNREAD_FILE), "{not json").unwrap();
        let value = unread_snapshot(&dir);
        assert_eq!(value, json!({"unread": [], "updatedAt": 0}));
    }

    #[test]
    fn loop_snapshot_sanitizes_and_caps_tasks() {
        let dir = temp_dir("loop");
        fs::create_dir_all(dir.join("aurafolio")).unwrap();
        let prompt = "p".repeat(LOOP_TEXT_LIMIT + 20);
        let mut tasks: Vec<Value> = (0..205)
            .map(|index| json!({"id": index, "sessionId": "s", "prompt": prompt, "secret": "no"}))
            .collect();
        tasks.push(json!("not-an-object"));
        fs::write(
            dir.join("aurafolio").join("loop-tasks.json"),
            serde_json::to_vec(&json!(tasks)).unwrap(),
        )
        .unwrap();
        let value = loop_snapshot(&dir);
        let items = value["tasks"].as_array().unwrap();
        assert_eq!(items.len(), LOOP_TASK_LIMIT);
        assert_eq!(items[0]["id"], "0");
        assert_eq!(items[0]["dynamic"], false);
        assert_eq!(items[0]["awaitingDelay"], false);
        assert_eq!(items[0]["intervalMs"], 0);
        assert_eq!(items[0]["prompt"].as_str().unwrap().len(), LOOP_TEXT_LIMIT);
        assert!(items[0].get("secret").is_none());
    }

    #[test]
    fn loop_snapshot_accepts_numbers_as_js_would() {
        let dir = temp_dir("numbers");
        fs::create_dir_all(dir.join("aurafolio")).unwrap();
        let tasks = json!([
            {"id": 7, "sessionId": true, "dynamic": true, "intervalMs": "1200", "nextRunAt": "0", "runs": null, "awaitingDelay": true, "prompt": 5, "lastDelayReason": false}
        ]);
        fs::write(
            dir.join("aurafolio").join("loop-tasks.json"),
            serde_json::to_vec(&tasks).unwrap(),
        )
        .unwrap();
        let value = loop_snapshot(&dir);
        let task = &value["tasks"][0];
        assert_eq!(task["id"], "7");
        assert_eq!(task["sessionId"], "true");
        assert_eq!(task["dynamic"], true);
        assert_eq!(task["intervalMs"], 1200);
        assert_eq!(task["nextRunAt"], 0);
        assert_eq!(task["runs"], 0);
        assert_eq!(task["awaitingDelay"], true);
        assert_eq!(task["prompt"], "5");
        assert_eq!(task["lastDelayReason"], "");
    }
}
