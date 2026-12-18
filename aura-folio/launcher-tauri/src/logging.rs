// AuraFolio launcher — file logging for a windowed release build.
//
// A GUI-subsystem binary has no console, so stderr is not a usable record of a
// failed bootstrap or a dsh crash. Mirror the Electron launcher: append to
// `launcher.log` under the app's data directory and rotate at 5 MB. The console
// copy is still kept so debug/test runs and redirected stderr remain useful.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const LOG_FILE: &str = "launcher.log";
const MAX_BYTES: u64 = 5 * 1024 * 1024;

static LOG_PATH: OnceLock<PathBuf> = OnceLock::new();
static LOG_WRITE: Mutex<()> = Mutex::new(());
static LOG_BYTES: Mutex<Option<u64>> = Mutex::new(None);

/// Remember where the log lives and make sure the directory exists. Called once
/// during setup, before any launch thread can log.
pub fn init(app_data: &Path) {
    let _ = fs::create_dir_all(app_data);
    let _ = LOG_PATH.set(app_data.join(LOG_FILE));
}

fn utc_hms_from_secs(secs: u64) -> String {
    let day = secs % 86_400;
    format!(
        "{:02}:{:02}:{:02}",
        day / 3_600,
        (day % 3_600) / 60,
        day % 60
    )
}

fn timestamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    utc_hms_from_secs(secs)
}

fn rotated_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(".1");
    PathBuf::from(name)
}

/// Append one already-formatted line. `bytes` caches the current file size so
/// the normal path costs no metadata call. A failed append is returned to the
/// caller, which ignores it: logging must never break the launcher.
fn append_line(
    path: &Path,
    line: &str,
    bytes: &mut Option<u64>,
    max_bytes: u64,
) -> std::io::Result<()> {
    let current = bytes.unwrap_or_else(|| fs::metadata(path).map(|meta| meta.len()).unwrap_or(0));
    if current > max_bytes {
        let rotated = rotated_path(path);
        // Renaming over an existing file fails on Windows; remove yesterday's
        // rotated log first so rotation keeps working instead of growing forever.
        let _ = fs::remove_file(&rotated);
        let _ = fs::rename(path, &rotated);
        *bytes = Some(0);
    } else {
        *bytes = Some(current);
    }
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(line.as_bytes())?;
    *bytes = Some(bytes.unwrap_or(0) + line.len() as u64);
    Ok(())
}

/// Write one launcher log line. `message` may contain user/Host text; callers
/// must keep tokens and credentials out of it.
pub fn write(message: &str) {
    let _ = std::io::stderr().write_all(format!("[aurafolio] {message}\n").as_bytes());
    let Some(path) = LOG_PATH.get() else {
        return;
    };
    let line = format!("[{}] {}\n", timestamp(), message);
    let _guard = LOG_WRITE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut bytes = LOG_BYTES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let _ = append_line(path, &line, &mut bytes, MAX_BYTES);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_utc_time_of_day() {
        assert_eq!(utc_hms_from_secs(0), "00:00:00");
        assert_eq!(utc_hms_from_secs(3_661), "01:01:01");
        assert_eq!(utc_hms_from_secs(86_399), "23:59:59");
        assert_eq!(utc_hms_from_secs(86_400), "00:00:00");
    }

    #[test]
    fn rotates_by_size_and_keeps_new_lines() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(LOG_FILE);
        fs::write(&path, b"old log").unwrap();
        let mut bytes = None;

        append_line(&path, "new\n", &mut bytes, 4).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "new\n");
        assert_eq!(fs::read_to_string(rotated_path(&path)).unwrap(), "old log");

        // The cached size is already at the limit, not over it: one more line
        // appends without another rotation.
        append_line(&path, "more\n", &mut bytes, 4).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "new\nmore\n");
    }
}
