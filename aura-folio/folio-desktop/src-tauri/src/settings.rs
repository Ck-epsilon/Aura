// AuraFolio launcher — shell preferences that are independent of window geometry.
//
// Electron kept `autoStart` and the IPv6 DDNS hostname in
// `window-state.json`. The Tauri shell writes geometry from resize/move events,
// so those settings live in their own small document instead. The JSON field
// names match the Electron file to keep migration and manual editing obvious.
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

const SETTINGS_FILE: &str = "settings.json";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Remote6Settings {
    pub hostname: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Settings {
    #[serde(rename = "autoStart")]
    pub auto_start: bool,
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
        assert_eq!(settings.remote6, Remote6Settings::default());
    }

    #[test]
    fn previous_complete_settings_survive_a_damaged_primary() {
        let dir = tempfile::tempdir().unwrap();
        let first = Settings {
            auto_start: true,
            remote6: Remote6Settings::default(),
        };
        first.save(dir.path()).unwrap();
        let second = Settings {
            auto_start: false,
            remote6: Remote6Settings::default(),
        };
        second.save(dir.path()).unwrap();
        fs::write(settings_path(dir.path()), b"{ interrupted").unwrap();
        assert_eq!(Settings::load(dir.path()), first);
    }
}
