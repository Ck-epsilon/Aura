// AuraFolio launcher — "auto start" tray preference.
//
// Electron stored `autoStart` in `window-state.json` and wrote it even when the
// OS login-item call failed. The Tauri shell keeps its own preference in
// `settings.json` and deliberately uses the package's product name
// (`AuraFolio Tauri`), so enabling it never overwrites the Electron entry while
// both builds are installed side by side.
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use tauri::menu::CheckMenuItem;
use tauri::{AppHandle, Wry};
#[cfg(not(windows))]
use tauri_plugin_autostart::ManagerExt;

use crate::settings::Settings;

pub(crate) struct AutoStartState {
    item: CheckMenuItem<Wry>,
    settings: Mutex<Settings>,
    app_data: PathBuf,
}

impl AutoStartState {
    pub(crate) fn new(item: CheckMenuItem<Wry>, settings: Settings, app_data: PathBuf) -> Self {
        Self {
            item,
            settings: Mutex::new(settings),
            app_data,
        }
    }

    pub(crate) fn toggle(&self, app: &AppHandle) {
        let enabled = !lock_settings(&self.settings).auto_start;
        let outcome = commit_auto_start(
            enabled,
            &self.settings,
            &self.app_data,
            |desired| sync_os_auto_start(app, desired),
            |desired| {
                self.item
                    .set_checked(desired)
                    .map_err(|error| error.to_string())
            },
        );
        if let Some(error) = outcome.os_error {
            crate::log(&format!("autostart update failed: {error}"));
        } else if enabled {
            crate::log("autostart enabled");
        } else {
            crate::log("autostart disabled");
        }
        if let Some(error) = outcome.save_error {
            crate::log(&format!("autostart save failed: {error}"));
        }
        if let Some(error) = outcome.checked_error {
            crate::log(&format!("autostart checkbox update failed: {error}"));
        }
    }

    /// Put the native check mark back to the stored preference. A tray event
    /// that is ignored (an update installation is pending) must not leave the
    /// menu showing the opposite of what is saved.
    pub(crate) fn sync_checked(&self) {
        let enabled = lock_settings(&self.settings).auto_start;
        if let Err(error) = self.item.set_checked(enabled) {
            crate::log(&format!("autostart checkbox update failed: {error}"));
        }
    }
}

/// Apply the preference through the OS. The autostart plugin's Windows
/// implementation uses auto-launch's default `Dynamic` mode, which writes
/// HKLM first and only falls back to HKCU when access is denied. Running the
/// app elevated would therefore create a machine-wide login item that a
/// non-elevated disable/uninstall cannot remove. Build auto-launch directly
/// with `CurrentUser` on Windows; the plugin keeps handling other platforms.
fn sync_os_auto_start(app: &AppHandle, desired: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe().map_err(|error| error.to_string())?;
        let launcher = windows_auto_launch(&app.package_info().name, &exe.display().to_string())?;
        if desired {
            launcher.enable()
        } else {
            launcher.disable()
        }
        .map_err(|error| error.to_string())
    }
    #[cfg(not(windows))]
    {
        let manager = app.autolaunch();
        if desired {
            manager.enable()
        } else {
            manager.disable()
        }
        .map_err(|error| error.to_string())
    }
}

#[cfg(windows)]
fn windows_auto_launch(app_name: &str, app_path: &str) -> Result<auto_launch::AutoLaunch, String> {
    use auto_launch::{AutoLaunchBuilder, WindowsEnableMode};

    let mut builder = AutoLaunchBuilder::new();
    builder
        .set_app_name(app_name)
        .set_app_path(app_path)
        .set_windows_enable_mode(WindowsEnableMode::CurrentUser);
    builder.build().map_err(|error| error.to_string())
}

fn lock_settings(settings: &Mutex<Settings>) -> MutexGuard<'_, Settings> {
    settings
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug, PartialEq, Eq)]
struct AutoStartCommit {
    os_error: Option<String>,
    save_error: Option<String>,
    checked_error: Option<String>,
}

/// Apply the requested preference to the OS, the in-memory/disk preference and
/// the native check mark. Every step is attempted even if an earlier one
/// failed: the tray state must match what was requested, and an OS failure
/// must not make the checkbox silently fall back. This mirrors Electron's
/// `applyAutoStart`, which writes `autoStart` regardless of the login-item call.
fn commit_auto_start<F, G>(
    desired: bool,
    settings: &Mutex<Settings>,
    app_data: &Path,
    sync_os: F,
    sync_checked: G,
) -> AutoStartCommit
where
    F: FnOnce(bool) -> Result<(), String>,
    G: FnOnce(bool) -> Result<(), String>,
{
    let os_error = sync_os(desired).err();
    let save_error = {
        let mut current = lock_settings(settings);
        current.auto_start = desired;
        current.save(app_data).err().map(|error| error.to_string())
    };
    let checked_error = sync_checked(desired).err();
    AutoStartCommit {
        os_error,
        save_error,
        checked_error,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::Remote6Settings;
    use std::fs;

    fn store() -> Mutex<Settings> {
        Mutex::new(Settings {
            auto_start: false,
            remote6: Remote6Settings {
                hostname: "phone.example.test".to_string(),
            },
        })
    }

    #[test]
    fn successful_toggle_updates_os_settings_and_check_mark() {
        let dir = tempfile::tempdir().unwrap();
        let settings = store();
        let mut os_calls = Vec::new();
        let mut checked_calls = Vec::new();
        let outcome = commit_auto_start(
            true,
            &settings,
            dir.path(),
            |desired| {
                os_calls.push(desired);
                Ok(())
            },
            |desired| {
                checked_calls.push(desired);
                Ok(())
            },
        );
        assert_eq!(
            outcome,
            AutoStartCommit {
                os_error: None,
                save_error: None,
                checked_error: None,
            }
        );
        assert_eq!(os_calls, vec![true]);
        assert_eq!(checked_calls, vec![true]);
        assert!(lock_settings(&settings).auto_start);
        let stored = Settings::load(dir.path());
        assert!(stored.auto_start);
        assert_eq!(stored.remote6.hostname, "phone.example.test");
    }

    #[test]
    fn os_failure_still_saves_and_checks_the_requested_state() {
        let dir = tempfile::tempdir().unwrap();
        let settings = store();
        let mut checked_calls = Vec::new();
        let outcome = commit_auto_start(
            true,
            &settings,
            dir.path(),
            |_| Err("registry denied".to_string()),
            |desired| {
                checked_calls.push(desired);
                Ok(())
            },
        );
        assert_eq!(outcome.os_error.as_deref(), Some("registry denied"));
        assert_eq!(outcome.save_error, None);
        assert_eq!(outcome.checked_error, None);
        assert_eq!(checked_calls, vec![true]);
        assert!(lock_settings(&settings).auto_start);
        assert!(Settings::load(dir.path()).auto_start);
    }

    #[test]
    fn save_and_checkbox_failures_do_not_drop_other_steps() {
        let dir = tempfile::tempdir().unwrap();
        let blocker = dir.path().join("not-a-directory");
        fs::write(&blocker, b"x").unwrap();
        let settings = store();
        let mut os_calls = Vec::new();
        let mut checked_calls = Vec::new();
        let outcome = commit_auto_start(
            true,
            &settings,
            &blocker,
            |desired| {
                os_calls.push(desired);
                Ok(())
            },
            |desired| {
                checked_calls.push(desired);
                Err("menu disposed".to_string())
            },
        );
        assert_eq!(outcome.os_error, None);
        assert!(outcome.save_error.is_some());
        assert_eq!(outcome.checked_error.as_deref(), Some("menu disposed"));
        assert_eq!(os_calls, vec![true]);
        assert_eq!(checked_calls, vec![true]);
        // The in-memory preference still follows the request, so the next
        // toggle does not try to "enable" an already-enabled item.
        assert!(lock_settings(&settings).auto_start);
    }

    #[cfg(windows)]
    #[test]
    fn windows_autostart_is_scoped_to_the_current_user() {
        use auto_launch::{AutoLaunch, WindowsEnableMode};

        let name = "AuraFolio Tauri";
        let path = r"C:\Users\example\AppData\Local\Programs\AuraFolio Tauri\aurafolio.exe";
        let built = windows_auto_launch(name, path).unwrap();
        let args: [&str; 0] = [];
        assert_eq!(
            built,
            AutoLaunch::new(name, path, WindowsEnableMode::CurrentUser, &args)
        );
    }
}
