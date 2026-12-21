//! Tray-initiated in-place updates for the installed NSIS build.
//!
//! The feed is a static minisign-signed manifest on GitHub. A check starts only
//! when the user selects the tray item, and both the download and the install
//! need an explicit confirmation. Only the official Host and phone-remote processes
//! owned by this launcher are stopped; another Host on the machine is left
//! untouched.

use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;

use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

use crate::launcher::Launcher;

const UPDATE_TITLE: &str = "Folio 更新";
const NOTES_LIMIT: usize = 600;
const ERROR_LIMIT: usize = 800;
#[cfg(windows)]
const WINDOWS_REPARSE_POINT: u32 = 0x400;

static CHECK_ACTIVE: AtomicBool = AtomicBool::new(false);
static INSTALLING: AtomicBool = AtomicBool::new(false);
/// Set by the updater's pre-launch hook once this launcher's Host has been
/// stopped. A failed install then knows that the Host must be restored.
static HANDOFF_STARTED: AtomicBool = AtomicBool::new(false);

/// The tray entry and its enabled state. Portable builds have no uninstaller
/// and must not promise an in-place update; they update by replacing the zip.
pub(crate) fn tray_entry(installed: bool) -> (&'static str, bool) {
    if installed {
        ("检查更新…", true)
    } else {
        ("检查更新…（仅安装版）", false)
    }
}

/// Installed NSIS builds put `uninstall.exe` beside `aurafolio.exe`. This is
/// the same distinction the Electron launcher uses for its NSIS-only entry.
pub(crate) fn is_installed() -> bool {
    std::env::current_exe()
        .map(|exe| is_installed_at(&exe))
        .unwrap_or(false)
}

fn is_installed_at(exe: &Path) -> bool {
    if !exe
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
    {
        return false;
    }
    exe.parent()
        .map(|dir| dir.join("uninstall.exe").is_file())
        .unwrap_or(false)
}

pub(crate) fn is_installing() -> bool {
    INSTALLING.load(Ordering::SeqCst)
}

/// Remove temporary directories left by earlier update installs.
///
/// The updater plugin extracts the installer under the system temp directory
/// and hands it to Windows with `ShellExecuteW`, then exits without removing
/// the directory. Scan only names created by this app (`<name>-<version>-
/// updater-*`), never unrelated temp data, and never follow links or Windows
/// reparse points.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CleanupReport {
    pub removed: usize,
    pub failed: usize,
}

pub(crate) fn cleanup_stale_update_dirs(temp_root: &Path, app_name: &str) -> CleanupReport {
    let mut report = CleanupReport::default();
    if app_name.trim().is_empty() {
        return report;
    }
    let prefix = format!("{app_name}-");
    let entries = match fs::read_dir(temp_root) {
        Ok(entries) => entries,
        Err(_) => {
            // A missing temp directory is normal; an unreadable one must not
            // prevent the launcher from starting.
            return report;
        }
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with(&prefix) || !name.contains("-updater-") {
            continue;
        }
        let path = entry.path();
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(err) => {
                crate::log(&format!(
                    "updater: could not inspect stale update entry {name}: {err}"
                ));
                report.failed += 1;
                continue;
            }
        };
        if metadata.file_type().is_symlink() || is_reparse_point(&metadata) {
            crate::log(&format!(
                "updater: leaving link or reparse point named {name} in the temp directory"
            ));
            continue;
        }
        let result = if metadata.is_dir() {
            fs::remove_dir_all(&path)
        } else if metadata.is_file() {
            fs::remove_file(&path)
        } else {
            // Sockets, devices and other special entries are not updater
            // output and are left alone.
            continue;
        };
        match result {
            Ok(()) => report.removed += 1,
            Err(err) => {
                crate::log(&format!(
                    "updater: could not remove stale update entry {name}: {err}"
                ));
                report.failed += 1;
            }
        }
    }
    report
}

#[cfg(windows)]
fn is_reparse_point(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    metadata.file_attributes() & WINDOWS_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_metadata: &fs::Metadata) -> bool {
    false
}

pub(crate) fn cleanup_update_dirs(app: &AppHandle, reason: &str) {
    let root = match crate::test_harness::temp_root(std::env::temp_dir()) {
        Ok(root) => root,
        Err(error) => {
            crate::log(&format!("updater: cleanup skipped: {error}"));
            return;
        }
    };
    let report = cleanup_stale_update_dirs(&root, &app.package_info().name);
    if report.removed > 0 {
        crate::log(&format!(
            "updater: removed {} stale temporary update director{} ({reason})",
            report.removed,
            if report.removed == 1 { "y" } else { "ies" }
        ));
    }
    if report.failed > 0 {
        crate::log(&format!(
            "updater: {} stale temporary update entr{} could not be removed ({reason})",
            report.failed,
            if report.failed == 1 { "y" } else { "ies" }
        ));
    }
}

pub(crate) fn check_for_updates(app: AppHandle, launcher: Arc<Launcher>) {
    if !is_installed() {
        show_error(
            &app,
            "当前不是安装版，无法使用应用内更新。请下载新版便携包并手动替换。",
        );
        return;
    }
    if INSTALLING.load(Ordering::SeqCst) {
        return;
    }
    if CHECK_ACTIVE.swap(true, Ordering::SeqCst) {
        crate::log("updater: a check or download is already in progress");
        return;
    }

    // The updater API is async and dialogs must not run on the main thread.
    // Keep the tray handler quick by doing the whole user flow on a worker
    // thread; `block_on` runs the network work while the Tauri event loop
    // continues to service dialogs.
    thread::spawn(move || {
        run_update_flow(&app, &launcher);
        CHECK_ACTIVE.store(false, Ordering::SeqCst);
    });
}

fn run_update_flow(app: &AppHandle, launcher: &Arc<Launcher>) {
    crate::log("updater: checking for updates");
    // The plugin's default Windows hook calls `cleanup_before_exit`, which
    // clears the tray and window resources before ShellExecuteW. If the
    // installer launch then fails, install() returns Err after those resources
    // are already gone, so the error dialog and rollback could not work. This
    // hook stops only the processes owned by this launcher and leaves the UI
    // intact until the installer has actually been launched. A successful
    // launch exits the process immediately afterwards.
    let lifecycle = launcher.clone();
    let updater = match app
        .updater_builder()
        .on_before_exit(move || before_install_exit(&lifecycle))
        .build()
    {
        Ok(updater) => updater,
        Err(err) => {
            crate::log(&format!("updater: plugin unavailable: {err}"));
            show_error(&app, "更新组件不可用。请重新下载安装器。");
            return;
        }
    };

    let update = match tauri::async_runtime::block_on(updater.check()) {
        Ok(update) => update,
        Err(err) => {
            crate::log(&format!("updater: check failed: {err}"));
            show_error(
                app,
                &format!(
                    "检查更新失败。\n\n{}\n\n当前版本继续运行，可稍后从托盘重试。",
                    error_preview(&err.to_string())
                ),
            );
            return;
        }
    };

    let Some(update) = update else {
        crate::log("updater: already up to date");
        app.dialog()
            .message(format!(
                "当前已是最新版本（v{}）。",
                app.package_info().version
            ))
            .title(UPDATE_TITLE)
            .kind(MessageDialogKind::Info)
            .buttons(MessageDialogButtons::Ok)
            .blocking_show();
        return;
    };

    crate::log(&format!(
        "updater: v{} available (running v{})",
        update.version, update.current_version
    ));
    let notes = notes_preview(update.body.as_deref().unwrap_or(""));
    let mut message = format!(
        "当前版本：v{}\n可用版本：v{}\n",
        update.current_version, update.version
    );
    if !notes.is_empty() {
        message.push_str("\n更新说明：\n");
        message.push_str(&notes);
        message.push('\n');
    }
    message
        .push_str("\n下载与安装只会在你确认后进行。安装前会退出 Folio 启动的官方 DSH 与手机远程。");

    if !confirm(app, &message, "下载更新", "稍后") {
        crate::log("updater: download declined");
        return;
    }

    crate::log("updater: downloading update");
    let bytes = match tauri::async_runtime::block_on(update.download(|_, _| {}, || {})) {
        Ok(bytes) => bytes,
        Err(err) => {
            crate::log(&format!("updater: download failed: {err}"));
            show_error(
                app,
                &format!(
                    "下载更新失败。\n\n{}\n\n当前版本继续运行，可稍后从托盘重试。",
                    error_preview(&err.to_string())
                ),
            );
            return;
        }
    };
    crate::log(&format!(
        "updater: download complete ({} bytes)",
        bytes.len()
    ));

    let prompt = format!(
        "Folio v{} 已下载完成并通过签名校验。\n\n继续安装会退出当前界面，停止 Folio 启动的官方 DSH 与手机远程，运行安装器，然后重新打开新版本。DSH home 与现有会话不会被删除。\n\n继续安装？",
        update.version
    );
    if !confirm(app, &prompt, "立即重启并安装", "稍后") {
        crate::log("updater: install declined after download");
        return;
    }

    install_update(app, launcher, &update, &bytes);
}

fn install_update(
    app: &AppHandle,
    launcher: &Arc<Launcher>,
    update: &tauri_plugin_updater::Update,
    bytes: &[u8],
) {
    if INSTALLING.swap(true, Ordering::SeqCst) {
        return;
    }
    if launcher.is_exiting() {
        INSTALLING.store(false, Ordering::SeqCst);
        crate::log("updater: install aborted because the application is already quitting");
        return;
    }

    HANDOFF_STARTED.store(false, Ordering::SeqCst);
    crate::log("updater: installer launch starting");
    match update.install(bytes) {
        // On Windows the plugin exits this process after launching the NSIS
        // installer successfully. Keep this branch for completeness.
        Ok(()) => crate::log("updater: installer launched; waiting for application exit"),
        Err(err) => {
            crate::log(&format!("updater: install failed: {err}"));
            // The installer was not launched, so any extracted package this
            // attempt left behind is safe to remove now. Startup cleanup also
            // covers a successful install, where the plugin exits the process.
            cleanup_update_dirs(app, "install failed");
            let restored = HANDOFF_STARTED.swap(false, Ordering::SeqCst);
            if restored {
                rollback_host(launcher);
            }
            INSTALLING.store(false, Ordering::SeqCst);
            show_error(app, &install_failure_message(restored, &err.to_string()));
        }
    }
}

/// Runs after the updater has verified and extracted the package, immediately
/// before ShellExecuteW. Claim the exit path just like the tray Quit action,
/// then stop only this launcher's Host and phone remote. Marking the launcher
/// as exiting keeps monitor/recovery threads from starting a new Host while
/// the installer is handed the process.
fn before_install_exit(launcher: &Arc<Launcher>) {
    if HANDOFF_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    if !launcher.prepare_update_install() {
        crate::log("updater: exit already in progress before the installer launched");
        return;
    }
    crate::log("updater: stopped launcher-owned official Host and phone remote before install");
}

fn rollback_host(launcher: &Arc<Launcher>) {
    crate::log("updater: install failed; restarting the official Host");
    if !launcher.resume_after_failed_update() {
        crate::log("updater: Host was already exiting or restored; no second restart scheduled");
    }
}

fn install_failure_message(restored: bool, error: &str) -> String {
    let outcome = if restored {
        "当前版本会继续运行，Folio 启动的官方 DSH 已恢复。可稍后从托盘重试。"
    } else {
        "当前版本会继续运行。Folio 启动的官方 DSH 没有被停止，可稍后从托盘重试。"
    };
    format!("更新安装失败。\n\n{}\n\n{outcome}", error_preview(error))
}

fn confirm(app: &AppHandle, message: &str, accept: &str, decline: &str) -> bool {
    app.dialog()
        .message(message)
        .title(UPDATE_TITLE)
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom(
            accept.to_string(),
            decline.to_string(),
        ))
        .blocking_show()
}

fn show_error(app: &AppHandle, message: &str) {
    crate::log(&format!("updater: user-visible error: {message}"));
    app.dialog()
        .message(message)
        .title(UPDATE_TITLE)
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::Ok)
        .blocking_show();
}

/// Release notes are supplied by the update feed. Strip markup before showing
/// them in a native dialog and keep the result short enough to read.
fn notes_preview(notes: &str) -> String {
    let mut visible = String::with_capacity(notes.len());
    let mut in_tag = false;
    for ch in notes.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => visible.push(ch),
            _ => {}
        }
    }
    let visible = visible.replace('\r', "");
    let collapsed = visible.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(NOTES_LIMIT).collect()
}

fn error_preview(error: &str) -> String {
    error
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(ERROR_LIMIT)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn portable_builds_do_not_get_an_enabled_entry() {
        assert_eq!(tray_entry(false), ("检查更新…（仅安装版）", false));
        assert_eq!(tray_entry(true), ("检查更新…", true));
    }

    #[test]
    fn install_detection_requires_an_uninstaller_beside_the_exe() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("folio-desktop.exe");
        assert!(!is_installed_at(&exe));

        fs::write(dir.path().join("uninstall.exe"), b"stub").unwrap();
        assert!(is_installed_at(&exe));
        assert!(!is_installed_at(&dir.path().join("folio-desktop.bin")));
        assert!(!is_installed_at(dir.path()));
    }

    #[test]
    fn release_notes_are_markup_stripped_and_bounded() {
        assert_eq!(
            notes_preview("<p>修复 <b>更新</b>\n流程</p>"),
            "修复 更新 流程"
        );
        let long = "a".repeat(NOTES_LIMIT + 50);
        assert_eq!(notes_preview(&long).chars().count(), NOTES_LIMIT);
    }

    #[test]
    fn error_preview_is_bounded() {
        let long = "x".repeat(ERROR_LIMIT + 50);
        assert_eq!(error_preview(&long).chars().count(), ERROR_LIMIT);
    }

    #[test]
    fn install_failure_message_matches_what_was_stopped() {
        let stopped = install_failure_message(true, "installer refused");
        assert!(stopped.contains("官方 DSH 已恢复"));
        assert!(!stopped.contains("没有被停止"));

        let untouched = install_failure_message(false, "installer refused");
        assert!(untouched.contains("官方 DSH 没有被停止"));
        assert!(!untouched.contains("已恢复"));
    }

    #[test]
    fn tauri_config_version_matches_the_crate_version() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(config["version"], env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn release_config_enables_updater_artifacts() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.release.conf.json")).unwrap();
        assert_eq!(config["bundle"]["createUpdaterArtifacts"], true);
    }

    #[test]
    fn updater_config_stays_on_the_signed_github_feed() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = &config["plugins"]["updater"];
        assert_eq!(
            updater["endpoints"][0],
            "https://github.com/Ck-epsilon/Aura/releases/download/folio-desktop-feed/latest.json"
        );
        assert_eq!(updater["requireSignedVersion"], true);
        assert_eq!(updater["windows"]["installMode"], "passive");
        assert!(updater["pubkey"]
            .as_str()
            .is_some_and(|key| !key.is_empty()));
    }

    #[test]
    fn stale_update_cleanup_removes_only_this_apps_installer_directories() {
        let dir = tempfile::tempdir().unwrap();
        let own = dir.path().join("AuraFolio Tauri-0.1.1-updater-abc123");
        fs::create_dir_all(own.join("nested")).unwrap();
        fs::write(own.join("AuraFolio Tauri_0.1.1_x64-setup.exe"), b"payload").unwrap();

        let unrelated = dir.path().join("Clash Verge-2.6.0-updater-other");
        fs::create_dir(&unrelated).unwrap();
        let not_updater = dir.path().join("AuraFolio Tauri-0.1.1-something");
        fs::create_dir(&not_updater).unwrap();
        let other_prefix = dir.path().join("AuraFolio-0.1.1-updater-other");
        fs::create_dir(&other_prefix).unwrap();

        let report = cleanup_stale_update_dirs(dir.path(), "AuraFolio Tauri");
        assert_eq!(
            report,
            CleanupReport {
                removed: 1,
                failed: 0
            }
        );
        assert!(!own.exists());
        assert!(unrelated.is_dir());
        assert!(not_updater.is_dir());
        assert!(other_prefix.is_dir());
    }

    #[test]
    fn stale_update_cleanup_removes_matching_files_and_tolerates_missing_roots() {
        let dir = tempfile::tempdir().unwrap();
        let own_file = dir
            .path()
            .join("AuraFolio Tauri-0.1.2-updater-standalone.tmp");
        fs::write(&own_file, b"stale").unwrap();
        let report = cleanup_stale_update_dirs(dir.path(), "AuraFolio Tauri");
        assert_eq!(report.removed, 1);
        assert!(!own_file.exists());
        assert_eq!(
            cleanup_stale_update_dirs(&dir.path().join("missing"), "AuraFolio Tauri"),
            CleanupReport::default()
        );
        assert_eq!(
            cleanup_stale_update_dirs(dir.path(), "  "),
            CleanupReport::default()
        );
    }
}
