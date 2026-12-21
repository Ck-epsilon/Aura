// AuraFolio launcher — shared shell state for the desktop and the phone.
//
// The desktop bridge and the remote helper both read the same files. Keeping
// their normalization in one place matters: a phone acknowledging an item must
// remove the same id the desktop just read, and the phone's loop snapshot must
// carry exactly the fields the Electron provider exposed.
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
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
/// Serialize read-backup-replace sequences inside this process. Readers still
/// rely on replacement, not on this lock, because the page, the tray thread and
/// the remote listener can overlap.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

#[cfg(test)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum StoreFault {
    BackupTempWrite,
    PrimaryTempWrite,
}

#[cfg(test)]
thread_local! {
    static NEXT_STORE_FAULT: std::cell::Cell<Option<StoreFault>> =
        const { std::cell::Cell::new(None) };
}

#[cfg(test)]
struct StoreFaultGuard;

#[cfg(test)]
impl Drop for StoreFaultGuard {
    fn drop(&mut self) {
        NEXT_STORE_FAULT.with(|slot| slot.set(None));
    }
}

#[cfg(test)]
fn arm_store_fault(point: StoreFault) -> StoreFaultGuard {
    NEXT_STORE_FAULT.with(|slot| slot.set(Some(point)));
    StoreFaultGuard
}

#[cfg(test)]
fn inject_store_fault(point: StoreFault) -> io::Result<()> {
    let armed = NEXT_STORE_FAULT.with(|slot| {
        if slot.get() == Some(point) {
            slot.set(None);
            true
        } else {
            false
        }
    });
    if armed {
        Err(io::Error::other(format!("injected store fault: {point:?}")))
    } else {
        Ok(())
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) fn read_json(path: &Path) -> Option<Value> {
    match fs::read_to_string(path) {
        Ok(text) => match serde_json::from_str(&text) {
            Ok(value) => return Some(value),
            Err(_) => {}
        },
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(_) => {}
    }
    let backup = backup_path(path);
    fs::read_to_string(backup)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
}

fn backup_path(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("state.json");
    path.with_file_name(format!(".{name}.bak"))
}

fn temp_beside(path: &Path, tag: &str) -> io::Result<(PathBuf, fs::File)> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("state.json");
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp: PathBuf = path.with_file_name(format!(
        ".{file_name}.{tag}.{}.{}.tmp",
        std::process::id(),
        nanos
    ));
    let file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temp)?;
    Ok((temp, file))
}

/// Preserve the last complete document before replacing it. A corrupt primary
/// file must never replace a good backup. The backup is written and flushed
/// through its own temporary before either visible name changes.
fn preserve_valid_previous(path: &Path) -> io::Result<()> {
    let previous = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    };
    if serde_json::from_slice::<Value>(&previous).is_err() {
        return Ok(());
    }
    let backup = backup_path(path);
    let (temp, mut file) = temp_beside(path, "backup")?;
    let result = (|| {
        #[cfg(test)]
        inject_store_fault(StoreFault::BackupTempWrite)?;
        file.write_all(&previous)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, &backup)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

/// Replace a JSON file without letting a half-written document become visible.
/// The new bytes are flushed before the same-volume rename. A complete
/// previous document remains available as a hidden sibling backup if the
/// visible file later becomes unreadable.
pub(crate) fn write_json_atomic(path: &Path, value: &Value) -> io::Result<()> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|err| err.into_inner());
    let bytes = serde_json::to_vec(value).map_err(|err| io::Error::other(err.to_string()))?;
    preserve_valid_previous(path)?;
    let (temp, mut file) = temp_beside(path, "write")?;
    let result = (|| {
        #[cfg(test)]
        inject_store_fault(StoreFault::PrimaryTempWrite)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

/// Replace a non-JSON document (for example a workspace note) without exposing
/// a truncated write. Unlike JSON state there is no implicit backup: callers
/// that need a backup must create one explicitly with their own semantics.
pub(crate) fn replace_bytes_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    with_write_lock(|| {
        let (temp, mut file) = temp_beside(path, "replace")?;
        let result = (|| {
            file.write_all(bytes)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&temp, path)
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temp);
        }
        result
    })
}

/// Serialize the bridge's handle-anchored replacement with the store's other
/// writes to app data. The anchored implementation needs the same guard even
/// though it does not use `temp_beside`.
pub(crate) fn with_write_lock<T>(operation: impl FnOnce() -> io::Result<T>) -> io::Result<T> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|err| err.into_inner());
    operation()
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

fn unread_write_locked(path: &Path, ids: Vec<String>) -> io::Result<Value> {
    let unread = normalize_ids(ids);
    let document = json!({ "unread": unread, "updatedAt": now_ms() });
    write_json_atomic(path, &document).map(|()| document)
}

/// Current unread state, with the same normalization the Electron provider uses.
pub(crate) fn unread_snapshot(app_data: &Path) -> Value {
    let guard = UNREAD_LOCK.lock().unwrap_or_else(|err| err.into_inner());
    let value = unread_read_locked(&unread_path(app_data));
    drop(guard);
    value
}

/// Apply `{mark, ack}` and return the state that was persisted. Marks are
/// applied before acks, matching the provider's single pass. The id lists are
/// normalized on input and again before writing, so this remains true even if
/// both lists are large. A failed write returns an error instead of a computed
/// state that never reached disk.
pub(crate) fn unread_apply(app_data: &Path, operation: &Value) -> io::Result<Value> {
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
    let result = unread_write_locked(&path, ids);
    drop(guard);
    if let Err(err) = &result {
        crate::log(&format!("unread write failed: {err}"));
    }
    result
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

        let next = unread_apply(&dir, &json!({"mark":["c"," a "], "ack":["b"]})).unwrap();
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
    fn atomic_replace_flushes_and_recovers_the_previous_complete_json() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        write_json_atomic(&path, &json!({"generation": 1})).unwrap();
        write_json_atomic(&path, &json!({"generation": 2})).unwrap();
        assert_eq!(read_json(&path), Some(json!({"generation": 2})));

        // Simulate a damaged visible file after the replacement. The complete
        // previous document must still be readable.
        fs::write(&path, b"{ half written").unwrap();
        assert_eq!(read_json(&path), Some(json!({"generation": 1})));

        // Writing after damage must not copy the damaged primary over the
        // last good backup.
        write_json_atomic(&path, &json!({"generation": 3})).unwrap();
        assert_eq!(read_json(&path), Some(json!({"generation": 3})));
        fs::write(&path, b"not json").unwrap();
        assert_eq!(read_json(&path), Some(json!({"generation": 1})));

        let leftovers: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "temporary files left behind: {leftovers:?}"
        );
    }

    #[test]
    fn bridge_byte_replace_creates_parent_and_leaves_no_truncated_visible_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("note.md");
        replace_bytes_atomic(&path, "第一版\n".as_bytes()).unwrap();
        replace_bytes_atomic(&path, "第二版\r\n".as_bytes()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "第二版\r\n");
        let leftovers: Vec<_> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "temporary files left behind: {leftovers:?}"
        );
    }

    #[test]
    fn unread_recovers_its_previous_snapshot_after_primary_damage() {
        let dir = temp_dir("recovery");
        assert_eq!(
            unread_apply(&dir, &json!({"mark": ["first"]})).unwrap()["unread"],
            json!(["first"])
        );
        assert_eq!(
            unread_apply(&dir, &json!({"mark": ["second"]})).unwrap()["unread"],
            json!(["first", "second"])
        );
        fs::write(dir.join(UNREAD_FILE), b"{ broken").unwrap();
        let recovered = unread_snapshot(&dir);
        assert_eq!(recovered["unread"], json!(["first"]));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn unread_reports_failed_persistence_instead_of_returning_unwritten_state() {
        let dir = temp_dir("write-failure");
        let saved = unread_apply(&dir, &json!({"mark": ["saved"]})).unwrap();
        assert_eq!(saved["unread"], json!(["saved"]));

        // A directory where the backup file belongs makes the backup rename
        // fail before the primary document is replaced.
        fs::create_dir(dir.join(".unread.json.bak")).unwrap();
        let failed = unread_apply(&dir, &json!({"mark": ["not-persisted"]}));
        assert!(failed.is_err(), "a failed write must not report success");
        assert_eq!(unread_snapshot(&dir)["unread"], json!(["saved"]));
        let raw = fs::read_to_string(dir.join(UNREAD_FILE)).unwrap();
        assert!(!raw.contains("not-persisted"));
        let _ = fs::remove_dir_all(dir);
    }

    fn temporary_names(dir: &Path) -> Vec<String> {
        fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".tmp"))
            .collect()
    }

    #[test]
    fn a_failed_primary_temp_write_keeps_unread_and_recovers_the_complete_predecessor() {
        let dir = tempfile::tempdir().unwrap();
        unread_apply(dir.path(), &json!({"mark": ["first"]})).unwrap();
        unread_apply(dir.path(), &json!({"mark": ["second"]})).unwrap();
        let primary = dir.path().join(UNREAD_FILE);
        let backup = backup_path(&primary);
        let primary_before = fs::read(&primary).unwrap();
        let backup_before = fs::read(&backup).unwrap();
        let _fault = arm_store_fault(StoreFault::PrimaryTempWrite);
        let error = unread_apply(dir.path(), &json!({"mark": ["third"]}))
            .expect_err("the injected temporary-file failure must reach the caller");
        assert!(error.to_string().contains("PrimaryTempWrite"), "{error}");
        assert_eq!(fs::read(&primary).unwrap(), primary_before);
        assert_ne!(backup_before, fs::read(&backup).unwrap());
        assert_eq!(
            fs::read(&backup).unwrap(),
            primary_before,
            "the previous primary was preserved as the complete backup"
        );
        assert_eq!(
            unread_snapshot(dir.path())["unread"],
            json!(["first", "second"])
        );
        assert!(temporary_names(dir.path()).is_empty());

        fs::write(&primary, b"{ damaged after the failed write").unwrap();
        assert_eq!(
            unread_snapshot(dir.path())["unread"],
            json!(["first", "second"]),
            "the backup written before the failed attempt is a complete recoverable generation"
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_real_os_primary_rename_failure_keeps_unread_and_leaves_no_temporary() {
        use std::os::windows::fs::OpenOptionsExt;

        let dir = tempfile::tempdir().unwrap();
        unread_apply(dir.path(), &json!({"mark": ["first"]})).unwrap();
        unread_apply(dir.path(), &json!({"mark": ["second"]})).unwrap();
        let primary = dir.path().join(UNREAD_FILE);
        let backup = backup_path(&primary);
        let primary_before = fs::read(&primary).unwrap();
        // FILE_SHARE_READ | FILE_SHARE_WRITE, deliberately excluding
        // FILE_SHARE_DELETE. The ordinary reads/writes needed to build the
        // backup and new temporary still work, but Windows must refuse the
        // replacement rename with a real OS sharing error.
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(0x1 | 0x2)
            .open(&primary)
            .unwrap();
        let error = unread_apply(dir.path(), &json!({"mark": ["third"]}))
            .expect_err("Windows must refuse replacing a primary held without delete sharing");
        assert_eq!(
            error.raw_os_error(),
            Some(5),
            "Windows must reject the rename with ERROR_ACCESS_DENIED, not a test seam: {error}"
        );
        assert!(!error.to_string().contains("injected"), "{error}");
        drop(held);
        assert_eq!(fs::read(&primary).unwrap(), primary_before);
        assert_eq!(fs::read(&backup).unwrap(), primary_before);
        assert_eq!(
            unread_snapshot(dir.path())["unread"],
            json!(["first", "second"])
        );
        assert!(temporary_names(dir.path()).is_empty());

        fs::write(&primary, b"{ damaged after the failed rename").unwrap();
        assert_eq!(
            unread_snapshot(dir.path())["unread"],
            json!(["first", "second"])
        );
    }

    #[test]
    fn a_failed_backup_temp_write_preserves_both_previous_file_generations() {
        let dir = tempfile::tempdir().unwrap();
        unread_apply(dir.path(), &json!({"mark": ["first"]})).unwrap();
        unread_apply(dir.path(), &json!({"mark": ["second"]})).unwrap();
        let primary = dir.path().join(UNREAD_FILE);
        let backup = backup_path(&primary);
        let primary_before = fs::read(&primary).unwrap();
        let backup_before = fs::read(&backup).unwrap();
        let _fault = arm_store_fault(StoreFault::BackupTempWrite);
        let error = unread_apply(dir.path(), &json!({"mark": ["third"]}))
            .expect_err("the injected backup-write failure must reach the caller");
        assert!(error.to_string().contains("BackupTempWrite"), "{error}");
        assert_eq!(fs::read(&primary).unwrap(), primary_before);
        assert_eq!(fs::read(&backup).unwrap(), backup_before);
        assert_eq!(
            unread_snapshot(dir.path())["unread"],
            json!(["first", "second"])
        );
        assert!(temporary_names(dir.path()).is_empty());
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
