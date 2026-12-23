// AuraFolio launcher — shell preferences that are independent of window geometry.
//
// Electron kept `autoStart` and the IPv6 DDNS hostname in
// `window-state.json`. The Tauri shell writes geometry from resize/move events,
// so those settings live in their own small document instead. The JSON field
// names match the Electron file to keep migration and manual editing obvious.
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

const SETTINGS_FILE: &str = "settings.json";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Remote6Settings {
    pub hostname: String,
}

/// What the window's close button does. `Ask` is deliberately distinct from
/// both remembered actions: closing the prompt (or choosing cancel) must not
/// turn into an accidental preference.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum CloseAction {
    Exit,
    MinimizeToTray,
    #[default]
    #[serde(other)]
    Ask,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Settings {
    #[serde(rename = "autoStart")]
    pub auto_start: bool,
    #[serde(rename = "closeAction")]
    pub close_action: CloseAction,
    pub remote6: Remote6Settings,
}

impl Settings {
    pub(crate) fn load(app_data: &Path) -> Self {
        let path = settings_path(app_data);
        match crate::store::read_json(&path) {
            Some(value) => match serde_json::from_value::<Settings>(value) {
                Ok(settings) => settings,
                Err(err) => {
                    crate::log(&format!("settings malformed ({err}); using defaults"));
                    Self::default()
                }
            },
            None => {
                if path.exists() {
                    crate::log("settings and previous copy unreadable; using defaults");
                }
                Self::default()
            }
        }
    }

    pub(crate) fn save(&self, app_data: &Path) -> std::io::Result<()> {
        let value =
            serde_json::to_value(self).map_err(|err| std::io::Error::other(err.to_string()))?;
        crate::store::write_json_atomic(&settings_path(app_data), &value)
    }
}

/// The in-memory owner of the settings document. Shell actions and a pending
/// close prompt share this value; every mutation is persisted before it can
/// affect the window or the tray check mark.
pub(crate) struct Preferences {
    inner: Mutex<Settings>,
    app_data: PathBuf,
}

impl Preferences {
    pub(crate) fn load(app_data: PathBuf) -> Self {
        let settings = Settings::load(&app_data);
        Self {
            inner: Mutex::new(settings),
            app_data,
        }
    }

    pub(crate) fn close_action(&self) -> CloseAction {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .close_action
    }

    pub(crate) fn set_close_action(&self, action: CloseAction) -> std::io::Result<()> {
        let mut settings = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let previous = settings.close_action;
        settings.close_action = action;
        let saved = settings.save(&self.app_data);
        if saved.is_err() {
            settings.close_action = previous;
        }
        saved
    }

    pub(crate) fn set_auto_start(&self, enabled: bool) -> std::io::Result<()> {
        let mut settings = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let previous = settings.auto_start;
        settings.auto_start = enabled;
        let saved = settings.save(&self.app_data);
        if saved.is_err() {
            settings.auto_start = previous;
        }
        saved
    }
}

pub(crate) fn settings_path(app_data: &Path) -> PathBuf {
    app_data.join(SETTINGS_FILE)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn settings_use_the_electron_field_names_and_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Settings {
            auto_start: true,
            close_action: CloseAction::MinimizeToTray,
            remote6: Remote6Settings {
                hostname: "folio.example.test".to_string(),
            },
        };
        settings.save(dir.path()).unwrap();
        let stored: serde_json::Value =
            serde_json::from_slice(&fs::read(settings_path(dir.path())).unwrap()).unwrap();
        assert_eq!(
            stored,
            json!({
                "autoStart": true,
                "closeAction": "minimize-to-tray",
                "remote6": { "hostname": "folio.example.test" }
            })
        );
        assert_eq!(Settings::load(dir.path()), settings);
    }

    #[test]
    fn missing_or_malformed_settings_fall_back_to_defaults() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(Settings::load(dir.path()), Settings::default());

        fs::write(settings_path(dir.path()), b"{ this is not json").unwrap();
        assert_eq!(Settings::load(dir.path()), Settings::default());

        // Older/hand-written files may contain only one of the fields; unknown
        // fields are ignored and absent fields take their defaults.
        fs::write(
            settings_path(dir.path()),
            br#"{"autoStart": true, "unknown": 1}"#,
        )
        .unwrap();
        let settings = Settings::load(dir.path());
        assert!(settings.auto_start);
        assert_eq!(settings.close_action, CloseAction::Ask);
        assert_eq!(settings.remote6, Remote6Settings::default());

        fs::write(
            settings_path(dir.path()),
            br#"{"closeAction":"exit","autoStart":false}"#,
        )
        .unwrap();
        assert_eq!(Settings::load(dir.path()).close_action, CloseAction::Exit);
        fs::write(
            settings_path(dir.path()),
            br#"{"closeAction":"from-a-future-version","autoStart":true,"remote6":{"hostname":"keep.example.test"}}"#,
        )
        .unwrap();
        let future = Settings::load(dir.path());
        assert_eq!(future.close_action, CloseAction::Ask);
        assert!(future.auto_start);
        assert_eq!(future.remote6.hostname, "keep.example.test");
    }

    #[test]
    fn previous_complete_settings_survive_a_damaged_primary() {
        let dir = tempfile::tempdir().unwrap();
        let first = Settings {
            auto_start: true,
            close_action: CloseAction::Exit,
            remote6: Remote6Settings::default(),
        };
        first.save(dir.path()).unwrap();
        let second = Settings {
            auto_start: false,
            close_action: CloseAction::MinimizeToTray,
            remote6: Remote6Settings::default(),
        };
        second.save(dir.path()).unwrap();
        fs::write(settings_path(dir.path()), b"{ interrupted").unwrap();
        assert_eq!(Settings::load(dir.path()), first);
    }

    #[test]
    fn remembered_close_action_is_persisted_before_it_becomes_current() {
        let dir = tempfile::tempdir().unwrap();
        let preferences = Preferences::load(dir.path().to_path_buf());
        assert_eq!(preferences.close_action(), CloseAction::Ask);
        preferences
            .set_close_action(CloseAction::MinimizeToTray)
            .unwrap();
        assert_eq!(
            Settings::load(dir.path()).close_action,
            CloseAction::MinimizeToTray
        );
        preferences.set_close_action(CloseAction::Exit).unwrap();
        assert_eq!(Settings::load(dir.path()).close_action, CloseAction::Exit);
        preferences.set_close_action(CloseAction::Ask).unwrap();
        assert_eq!(preferences.close_action(), CloseAction::Ask);
    }

    #[test]
    fn a_failed_save_does_not_claim_or_remember_a_new_close_action() {
        let dir = tempfile::tempdir().unwrap();
        let not_a_directory = dir.path().join("blocked");
        fs::write(&not_a_directory, b"occupied").unwrap();
        let preferences = Preferences::load(not_a_directory);
        assert!(preferences.set_close_action(CloseAction::Exit).is_err());
        assert_eq!(preferences.close_action(), CloseAction::Ask);
        assert!(preferences.set_auto_start(true).is_err());
        assert!(!preferences.inner.lock().unwrap().auto_start);
    }
}
