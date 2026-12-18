// AuraFolio launcher — one-time import of the Electron launcher's user data.
//
// Electron stores `window-state.json` in `<appData>/aurafolio-launcher`. The
// Tauri shell has its own identifier and therefore its own app data directory,
// so without this import every existing user would look like a first launch:
// the Host would still be found in `~/.dsh`, but the window, phone-access
// preference, DDNS hostname and unread markers would all be gone.
//
// The import is additive. Existing Tauri files always win, missing files are
// normal, and a marker records completion so a later Electron launch cannot
// re-seed data over the Tauri profile. `host.json` (a PID), logs, WebView
// caches, and the cloudflared cache are deliberately not copied.
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::settings::{Remote6Settings, Settings};
use crate::store;

const ELECTRON_USER_DATA: &str = "aurafolio-launcher";
const MARKER_FILE: &str = "electron-migration.json";
const MARKER_VERSION: u64 = 1;

const WINDOW_FILE: &str = "window-state.json";
const SETTINGS_FILE: &str = "settings.json";
const REMOTE_FILE: &str = "remote-state.json";
const UNREAD_FILE: &str = "unread.json";
const EXTRA_PLUGINS_FILE: &str = "extra-plugins.json";

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct MigrationReport {
    pub(crate) imported: Vec<&'static str>,
    pub(crate) failed: Vec<&'static str>,
}

impl MigrationReport {
    fn imported(&mut self, name: &'static str) {
        self.imported.push(name);
    }

    fn failed(&mut self, name: &'static str, error: impl std::fmt::Display) {
        crate::log(&format!("electron migration: {name} not imported: {error}"));
        self.failed.push(name);
    }
}

/// Import from the Electron profile sharing this app-data parent directory.
pub(crate) fn migrate(app_data: &Path) -> MigrationReport {
    let Some(parent) = app_data.parent() else {
        return MigrationReport::default();
    };
    let source = parent.join(ELECTRON_USER_DATA);
    migrate_from(&source, app_data)
}

fn migrate_from(source: &Path, app_data: &Path) -> MigrationReport {
    let mut report = MigrationReport::default();
    // Treat any marker, even an unreadable one, as "already migrated": a file
    // the user deleted inside Tauri must never be resurrected from Electron.
    // The marker is written atomically after a clean run. Copy failures and
    // window-state read errors leave no marker so the import can retry;
    // malformed window-state content is skipped as unusable and does not
    // block later files or the marker.
    if app_data.join(MARKER_FILE).exists() || !source.is_dir() {
        return report;
    }

    let had_supported_inputs = source.join(WINDOW_FILE).is_file()
        || source.join(UNREAD_FILE).is_file()
        || source.join(EXTRA_PLUGINS_FILE).is_file();
    let state = match read_electron_window_state(source) {
        Ok(state) => state,
        Err(err) => {
            report.failed(WINDOW_FILE, err);
            None
        }
    };
    if let Some(state) = state.as_ref() {
        if state.get("autoStart").and_then(Value::as_bool) == Some(true) {
            crate::log(
                "electron migration: autoStart not imported; enable autostart in the Tauri tray",
            );
        }
        import_window_geometry(app_data, state, &mut report);
        import_settings(app_data, state, &mut report);
        import_remote_state(app_data, state, &mut report);
    }
    copy_file_if_absent(
        &source.join(UNREAD_FILE),
        &app_data.join(UNREAD_FILE),
        UNREAD_FILE,
        &mut report,
    );
    copy_file_if_absent(
        &source.join(EXTRA_PLUGINS_FILE),
        &app_data.join(EXTRA_PLUGINS_FILE),
        EXTRA_PLUGINS_FILE,
        &mut report,
    );

    if !report.imported.is_empty() {
        crate::log(&format!(
            "electron migration: imported {}",
            report.imported.join(", ")
        ));
    }
    if report.failed.is_empty() && had_supported_inputs {
        let marker = json!({
            "version": MARKER_VERSION,
            "migrated": &report.imported,
        });
        if let Err(err) = store::write_json_atomic(&app_data.join(MARKER_FILE), &marker) {
            report.failed(MARKER_FILE, err);
        }
    }
    report
}

fn read_electron_window_state(source: &Path) -> io::Result<Option<Value>> {
    let path = source.join(WINDOW_FILE);
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err),
    };
    match serde_json::from_str::<Value>(&text) {
        Ok(value) if value.is_object() => Ok(Some(value)),
        Ok(_) => {
            crate::log("electron migration: window-state.json is not an object; skipped");
            Ok(None)
        }
        Err(err) => {
            crate::log(&format!(
                "electron migration: window-state.json malformed; skipped ({err})"
            ));
            Ok(None)
        }
    }
}

fn import_window_geometry(app_data: &Path, state: &Value, report: &mut MigrationReport) {
    let destination = app_data.join(WINDOW_FILE);
    if destination.exists() {
        return;
    }
    let width = finite_number(state.get("width"));
    let height = finite_number(state.get("height"));
    let (Some(width), Some(height)) = (width, height) else {
        return;
    };
    let mut geometry = serde_json::Map::new();
    geometry.insert("width".to_string(), width);
    geometry.insert("height".to_string(), height);
    if let (Some(x), Some(y)) = (finite_number(state.get("x")), finite_number(state.get("y"))) {
        geometry.insert("x".to_string(), x);
        geometry.insert("y".to_string(), y);
    }
    if let Err(err) = store::write_json_atomic(&destination, &Value::Object(geometry)) {
        report.failed(WINDOW_FILE, err);
        return;
    }
    report.imported(WINDOW_FILE);
}

fn import_settings(app_data: &Path, state: &Value, report: &mut MigrationReport) {
    let destination = app_data.join(SETTINGS_FILE);
    if destination.exists() {
        return;
    }
    let hostname = state
        .pointer("/remote6/hostname")
        .and_then(Value::as_str)
        .map(str::to_string);
    if hostname.is_none() {
        return;
    }
    let settings = Settings {
        // Electron's `autoStart` is a login item for the Electron executable.
        // Importing it would register a second login item pointing at the
        // Tauri build while the Electron one remains. This setting is
        // deliberately not copied; the user enables it once in the Tauri tray.
        auto_start: false,
        remote6: Remote6Settings {
            hostname: hostname.unwrap_or_default(),
        },
    };
    let value = match serde_json::to_value(&settings) {
        Ok(value) => value,
        Err(err) => {
            report.failed(SETTINGS_FILE, err);
            return;
        }
    };
    if let Err(err) = store::write_json_atomic(&destination, &value) {
        report.failed(SETTINGS_FILE, err);
        return;
    }
    report.imported(SETTINGS_FILE);
}

fn import_remote_state(app_data: &Path, state: &Value, report: &mut MigrationReport) {
    let destination = app_data.join(REMOTE_FILE);
    if destination.exists() {
        return;
    }
    let keys = [
        "remotePref",
        "remoteMode",
        "remotePairing",
        "remoteLanPort",
        "direct6",
    ];
    if !keys.iter().any(|key| state.get(*key).is_some()) {
        return;
    }
    let remote_pref = state
        .get("remotePref")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let direct6 = state
        .get("direct6")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mode = match state.get("remoteMode") {
        Some(Value::String(mode)) if is_remote_mode(mode) => mode.as_str(),
        // Electron's older shape had remotePref+direct6 and no remoteMode.
        // Its auto-resume fallback treated that as direct6; import the
        // effective mode so Tauri's auto-resume sees the same intent.
        None if remote_pref && direct6 => "direct6",
        _ => "",
    };
    let pairing = state
        .get("remotePairing")
        .and_then(Value::as_str)
        .filter(|pairing| valid_pairing(pairing))
        .unwrap_or("");
    let remote = json!({
        "remotePref": remote_pref,
        "remoteMode": mode,
        "remotePairing": pairing,
        "remoteLanPort": state.get("remoteLanPort").and_then(lan_port).unwrap_or(0),
        "direct6": direct6,
    });
    if let Err(err) = store::write_json_atomic(&destination, &remote) {
        report.failed(REMOTE_FILE, err);
        return;
    }
    report.imported(REMOTE_FILE);
}

fn is_remote_mode(value: &str) -> bool {
    matches!(value, "tunnel" | "auto" | "lan" | "direct6")
}

fn valid_pairing(value: &str) -> bool {
    value.len() == 36
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn finite_number(value: Option<&Value>) -> Option<Value> {
    let value = value?;
    let number = value.as_f64()?;
    number.is_finite().then(|| value.clone())
}

fn lan_port(value: &Value) -> Option<u64> {
    if let Some(port) = value.as_u64() {
        return (port > 0 && port < 65_536).then_some(port);
    }
    let number = value.as_f64()?;
    if number.is_finite() && number.fract() == 0.0 && number > 0.0 && number < 65_536.0 {
        Some(number as u64)
    } else {
        None
    }
}

fn copy_file_if_absent(
    source: &Path,
    destination: &Path,
    name: &'static str,
    report: &mut MigrationReport,
) {
    if destination.exists() || !source.is_file() {
        return;
    }
    if let Err(err) = atomic_copy(source, destination) {
        report.failed(name, err);
        return;
    }
    report.imported(name);
}

fn atomic_copy(source: &Path, destination: &Path) -> io::Result<()> {
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent)?;
    }
    let file_name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("migrated");
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp: PathBuf = destination.with_file_name(format!(
        ".{file_name}.{}.{}.migration.tmp",
        std::process::id(),
        nanos
    ));
    if let Err(err) = fs::copy(source, &temp) {
        let _ = fs::remove_file(&temp);
        return Err(err);
    }
    match fs::rename(&temp, destination) {
        Ok(()) => Ok(()),
        Err(err) => {
            let _ = fs::remove_file(&temp);
            Err(err)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, value: &Value) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, serde_json::to_vec(value).unwrap()).unwrap();
    }

    fn electron_window_state() -> Value {
        json!({
            "x": 640,
            "y": 280,
            "width": 1280,
            "height": 880,
            "autoStart": true,
            "remotePref": true,
            "remoteMode": "direct6",
            "remotePairing": "0123456789abcdef0123456789abcdef0123",
            "remoteLanPort": 43123,
            "direct6": true,
            "remote6": { "hostname": "folio.example.test" },
        })
    }

    #[test]
    fn imports_all_supported_files_and_records_one_marker() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("aurafolio-launcher");
        let app_data = dir.path().join("dev.aurafolio.desktop");
        write(&source.join(WINDOW_FILE), &electron_window_state());
        write(
            &source.join(UNREAD_FILE),
            &json!({"unread": ["session-a"], "updatedAt": 12}),
        );
        write(
            &source.join(EXTRA_PLUGINS_FILE),
            &json!(["C:\\plugins\\one"]),
        );

        let report = migrate_from(&source, &app_data);
        assert_eq!(
            report.imported,
            vec![
                "window-state.json",
                "settings.json",
                "remote-state.json",
                "unread.json",
                "extra-plugins.json"
            ]
        );
        assert!(report.failed.is_empty());

        let geometry: Value =
            serde_json::from_str(&fs::read_to_string(app_data.join(WINDOW_FILE)).unwrap()).unwrap();
        assert_eq!(
            geometry,
            json!({"width": 1280, "height": 880, "x": 640, "y": 280})
        );
        let settings: Value =
            serde_json::from_str(&fs::read_to_string(app_data.join(SETTINGS_FILE)).unwrap())
                .unwrap();
        assert_eq!(
            settings,
            json!({"autoStart": false, "remote6": {"hostname": "folio.example.test"}})
        );
        let remote: Value =
            serde_json::from_str(&fs::read_to_string(app_data.join(REMOTE_FILE)).unwrap()).unwrap();
        assert_eq!(remote["remotePref"], true);
        assert_eq!(remote["remoteMode"], "direct6");
        assert_eq!(remote["remoteLanPort"], 43123);
        assert_eq!(remote["direct6"], true);
        assert_eq!(remote["remotePairing"].as_str().unwrap().len(), 36);
        assert_eq!(
            fs::read_to_string(app_data.join(UNREAD_FILE)).unwrap(),
            fs::read_to_string(source.join(UNREAD_FILE)).unwrap()
        );
        assert_eq!(
            fs::read_to_string(app_data.join(EXTRA_PLUGINS_FILE)).unwrap(),
            fs::read_to_string(source.join(EXTRA_PLUGINS_FILE)).unwrap()
        );

        let marker: Value =
            serde_json::from_str(&fs::read_to_string(app_data.join(MARKER_FILE)).unwrap()).unwrap();
        assert_eq!(marker["version"], MARKER_VERSION);
        assert_eq!(marker["migrated"].as_array().unwrap().len(), 5);

        // A second run after the marker is a no-op, even for newly changed
        // Tauri files.
        fs::write(
            app_data.join(SETTINGS_FILE),
            br#"{"autoStart":false,"remote6":{"hostname":"changed.test"}}"#,
        )
        .unwrap();
        let second = migrate_from(&source, &app_data);
        assert_eq!(second, MigrationReport::default());
        let settings_after: Value =
            serde_json::from_str(&fs::read_to_string(app_data.join(SETTINGS_FILE)).unwrap())
                .unwrap();
        assert_eq!(settings_after["autoStart"], false);
        assert_eq!(settings_after["remote6"]["hostname"], "changed.test");
    }

    #[test]
    fn existing_tauri_files_win_over_electron_data() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("aurafolio-launcher");
        let app_data = dir.path().join("dev.aurafolio.desktop");
        write(&source.join(WINDOW_FILE), &electron_window_state());
        write(&source.join(UNREAD_FILE), &json!({"unread": ["electron"]}));
        write(
            &app_data.join(SETTINGS_FILE),
            &json!({"autoStart": false, "remote6": {"hostname": ""}}),
        );
        write(
            &app_data.join(UNREAD_FILE),
            &json!({"unread": ["tauri"], "updatedAt": 99}),
        );

        let report = migrate_from(&source, &app_data);
        assert_eq!(
            report.imported,
            vec!["window-state.json", "remote-state.json"]
        );
        assert!(report.failed.is_empty());
        let settings: Value =
            serde_json::from_str(&fs::read_to_string(app_data.join(SETTINGS_FILE)).unwrap())
                .unwrap();
        assert_eq!(settings["autoStart"], false);
        let unread: Value =
            serde_json::from_str(&fs::read_to_string(app_data.join(UNREAD_FILE)).unwrap()).unwrap();
        assert_eq!(unread["unread"], json!(["tauri"]));
        assert!(app_data.join(MARKER_FILE).is_file());
    }

    #[test]
    fn a_profile_without_electron_user_data_is_a_no_op() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("missing-electron-profile");
        let app_data = dir.path().join("dev.aurafolio.desktop");
        assert_eq!(migrate_from(&source, &app_data), MigrationReport::default());
        assert!(!app_data.join(MARKER_FILE).exists());
    }

    #[test]
    fn malformed_window_state_does_not_prevent_unread_import() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("aurafolio-launcher");
        let app_data = dir.path().join("dev.aurafolio.desktop");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join(WINDOW_FILE), b"{not json").unwrap();
        write(&source.join(UNREAD_FILE), &json!({"unread": ["session-a"]}));

        let report = migrate_from(&source, &app_data);
        assert_eq!(report.imported, vec!["unread.json"]);
        assert!(report.failed.is_empty());
        assert!(app_data.join(MARKER_FILE).is_file());
        assert!(!app_data.join(WINDOW_FILE).exists());
    }

    #[test]
    fn unreadable_window_state_defers_the_marker_and_keeps_other_imports() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("aurafolio-launcher");
        let app_data = dir.path().join("dev.aurafolio.desktop");
        fs::create_dir_all(source.join(WINDOW_FILE)).unwrap();
        write(&source.join(UNREAD_FILE), &json!({"unread": ["session-a"]}));

        // Reading a directory fails with a non-NotFound error. The unread data
        // can still be imported, but the marker must wait for a successful
        // window-state read so a later retry can import it.
        let report = migrate_from(&source, &app_data);
        assert_eq!(report.imported, vec!["unread.json"]);
        assert_eq!(report.failed, vec![WINDOW_FILE]);
        assert!(app_data.join(UNREAD_FILE).is_file());
        assert!(!app_data.join(MARKER_FILE).exists());

        fs::remove_dir(source.join(WINDOW_FILE)).unwrap();
        write(&source.join(WINDOW_FILE), &electron_window_state());
        let retry = migrate_from(&source, &app_data);
        assert!(retry.failed.is_empty());
        assert!(retry.imported.contains(&WINDOW_FILE));
        assert!(retry.imported.contains(&SETTINGS_FILE));
        assert!(retry.imported.contains(&REMOTE_FILE));
        assert!(app_data.join(WINDOW_FILE).is_file());
        assert!(app_data.join(SETTINGS_FILE).is_file());
        assert!(app_data.join(REMOTE_FILE).is_file());
        assert!(app_data.join(MARKER_FILE).is_file());
    }

    #[test]
    fn geometry_requires_numeric_width_and_height_and_only_keeps_valid_bounds() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("aurafolio-launcher");
        let app_data = dir.path().join("dev.aurafolio.desktop");
        write(
            &source.join(WINDOW_FILE),
            &json!({"x": 10, "width": "wide", "height": 700}),
        );
        let report = migrate_from(&source, &app_data);
        assert!(report.imported.is_empty());
        assert!(!app_data.join(WINDOW_FILE).exists());

        fs::remove_file(app_data.join(MARKER_FILE)).ok();
        write(
            &source.join(WINDOW_FILE),
            &json!({"x": 10, "width": 1200, "height": 700}),
        );
        let report = migrate_from(&source, &app_data);
        assert_eq!(report.imported, vec!["window-state.json"]);
        let geometry: Value =
            serde_json::from_str(&fs::read_to_string(app_data.join(WINDOW_FILE)).unwrap()).unwrap();
        assert_eq!(geometry, json!({"width": 1200, "height": 700}));
    }

    #[test]
    fn electron_auto_start_is_never_imported() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("aurafolio-launcher");
        let app_data = dir.path().join("dev.aurafolio.desktop");
        write(
            &source.join(WINDOW_FILE),
            &json!({"width": 1000, "height": 700, "autoStart": true}),
        );
        let report = migrate_from(&source, &app_data);
        assert_eq!(report.imported, vec!["window-state.json"]);
        assert!(!app_data.join(SETTINGS_FILE).exists());
        assert!(app_data.join(MARKER_FILE).is_file());
    }

    #[test]
    fn legacy_direct6_shape_is_normalized_and_invalid_remote_values_are_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("aurafolio-launcher");
        let app_data = dir.path().join("dev.aurafolio.desktop");
        write(
            &source.join(WINDOW_FILE),
            &json!({
                "width": 1000,
                "height": 700,
                "remotePref": true,
                "direct6": true,
                "remotePairing": "not-a-pairing",
                "remoteLanPort": 70_000,
            }),
        );
        let report = migrate_from(&source, &app_data);
        assert_eq!(
            report.imported,
            vec!["window-state.json", "remote-state.json"]
        );
        let remote: Value =
            serde_json::from_str(&fs::read_to_string(app_data.join(REMOTE_FILE)).unwrap()).unwrap();
        assert_eq!(remote["remoteMode"], "direct6");
        assert_eq!(remote["remotePairing"], "");
        assert_eq!(remote["remoteLanPort"], 0);
        assert_eq!(remote["remotePref"], true);
        assert_eq!(remote["direct6"], true);
    }

    #[test]
    fn invalid_modes_are_not_imported_and_do_not_trigger_the_legacy_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("aurafolio-launcher");
        let app_data = dir.path().join("dev.aurafolio.desktop");
        write(
            &source.join(WINDOW_FILE),
            &json!({
                "width": 1000,
                "height": 700,
                "remotePref": true,
                "remoteMode": "bogus",
                "direct6": true,
            }),
        );
        let report = migrate_from(&source, &app_data);
        assert_eq!(
            report.imported,
            vec!["window-state.json", "remote-state.json"]
        );
        let remote: Value =
            serde_json::from_str(&fs::read_to_string(app_data.join(REMOTE_FILE)).unwrap()).unwrap();
        assert_eq!(remote["remoteMode"], "");
    }

    #[test]
    fn an_unreadable_or_damaged_marker_prevents_importing_again() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("aurafolio-launcher");
        let app_data = dir.path().join("dev.aurafolio.desktop");
        write(
            &source.join(WINDOW_FILE),
            &json!({
                "width": 1000,
                "height": 700,
                "remotePref": true,
                "remoteMode": "auto",
            }),
        );
        fs::create_dir_all(&app_data).unwrap();
        fs::write(app_data.join(MARKER_FILE), b"{not json").unwrap();
        let report = migrate_from(&source, &app_data);
        assert_eq!(report, MigrationReport::default());
        assert!(!app_data.join(WINDOW_FILE).exists());
        assert!(!app_data.join(REMOTE_FILE).exists());
    }

    #[test]
    fn an_empty_electron_directory_defers_the_marker() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("aurafolio-launcher");
        let app_data = dir.path().join("dev.aurafolio.desktop");
        fs::create_dir_all(&source).unwrap();
        let report = migrate_from(&source, &app_data);
        assert_eq!(report, MigrationReport::default());
        assert!(!app_data.join(MARKER_FILE).exists());
    }
}
