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

use tauri::{AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;

use crate::download_progress::{DownloadProgress, ProgressPhase, ProgressSnapshot};
use crate::launcher::Launcher;
use crate::update_window::{
    self, action, UpdateUi, UpdateView, ACTION_DISMISS, ACTION_DOWNLOAD, ACTION_INSTALL,
};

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
    if INSTALLING.load(Ordering::SeqCst) {
        return;
    }
    if CHECK_ACTIVE.swap(true, Ordering::SeqCst) {
        crate::log("updater: a check or download is already in progress");
        update_window::focus(&app);
        return;
    }
    let operation_id = crate::diagnostics::operation_id("update");
    let current = app.package_info().version.to_string();
    let installed = is_installed();
    app.state::<UpdateUi>().show(&app, checking_view(&current));
    if let Err(error) = update_window::open(&app) {
        crate::log(&format!(
            "updater: could not open the Folio update window: {error}"
        ));
        update_window::end_session(&app);
        CHECK_ACTIVE.store(false, Ordering::SeqCst);
        return;
    }

    // The updater API is async. Keep the tray handler quick by doing the whole
    // flow on a worker; `block_on` runs network work while the Tauri event loop
    // paints the app-owned window and delivers its button actions.
    thread::spawn(move || {
        if installed {
            run_update_flow(&app, &launcher, &operation_id);
        } else {
            show_error_and_wait(
                &app,
                &current,
                "安装版才能使用应用内更新",
                "当前运行的是便携版。请下载新版便携包并手动替换；这个窗口没有下载或改动任何文件。",
            );
        }
        update_window::end_session(&app);
        CHECK_ACTIVE.store(false, Ordering::SeqCst);
    });
}

fn run_update_flow(app: &AppHandle, launcher: &Arc<Launcher>, id: &str) {
    let started = std::time::Instant::now();
    let current = app.package_info().version.to_string();
    crate::diagnostics::event(
        "update.check",
        id,
        "started",
        serde_json::json!({ "running_version": env!("CARGO_PKG_VERSION") }),
    );
    crate::log(&format!("updater[{id}]: checking for updates"));
    // The plugin's default Windows hook calls `cleanup_before_exit`, which
    // clears the tray and window resources before ShellExecuteW. If the
    // installer launch then fails, install() returns Err after those resources
    // are already gone, so the error screen and rollback could not work. This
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
            crate::diagnostics::event(
                "update.check",
                id,
                "failed",
                serde_json::json!({
                    "error_class": "updater_unavailable",
                    "elapsed_ms": started.elapsed().as_millis() as u64
                }),
            );
            show_error_and_wait(
                app,
                &current,
                "更新组件不可用",
                "无法启动 Folio 更新器。请重新下载安装器；当前版本仍可继续使用。",
            );
            return;
        }
    };

    let update = match tauri::async_runtime::block_on(updater.check()) {
        Ok(update) => update,
        Err(err) => {
            crate::log(&format!("updater: check failed: {err}"));
            crate::diagnostics::event(
                "update.check",
                id,
                "failed",
                serde_json::json!({
                    "error_class": "network_or_response",
                    "elapsed_ms": started.elapsed().as_millis() as u64
                }),
            );
            show_error_and_wait(
                app,
                &current,
                "检查更新失败",
                &format!(
                    "{}\n\n当前版本继续运行，可稍后从托盘重试。",
                    error_preview(&err.to_string())
                ),
            );
            return;
        }
    };

    let Some(update) = update else {
        crate::log("updater: already up to date");
        crate::diagnostics::event(
            "update.check",
            id,
            "up_to_date",
            serde_json::json!({
                "running_version": env!("CARGO_PKG_VERSION"),
                "elapsed_ms": started.elapsed().as_millis() as u64
            }),
        );
        crate::update_badge::clear(app, "up-to-date check");
        let _ = decide(app, up_to_date_view(&current));
        return;
    };

    crate::log(&format!(
        "updater: v{} available (running v{})",
        update.version, update.current_version
    ));
    crate::diagnostics::event(
        "update.check",
        id,
        "available",
        serde_json::json!({
            "running_version": update.current_version,
            "target_version": update.version,
            "elapsed_ms": started.elapsed().as_millis() as u64
        }),
    );
    crate::update_badge::set_available(app, &update.version);
    let notes = notes_preview(update.body.as_deref().unwrap_or(""));
    let choice = decide(app, available_view(&current, &update.version, &notes));
    if choice.as_deref() != Some(ACTION_DOWNLOAD) {
        crate::log("updater: download declined");
        crate::diagnostics::event("update.download", id, "declined", serde_json::json!({}));
        return;
    }

    crate::log(&format!("updater[{id}]: downloading update"));
    let progress_app = app.clone();
    let progress_current = current.clone();
    let progress_target = update.version.clone();
    let progress = DownloadProgress::new(id.to_string(), update.version.clone(), move |snapshot| {
        let view = match snapshot.phase {
            ProgressPhase::Downloading => {
                downloading_view(&progress_current, &progress_target, &snapshot)
            }
            ProgressPhase::Verifying => {
                verifying_view(&progress_current, &progress_target, &snapshot)
            }
            ProgressPhase::Finished => return,
        };
        progress_app.state::<UpdateUi>().show(&progress_app, view);
    });
    let on_chunk = progress.reporter();
    let initial = on_chunk.snapshot();
    app.state::<UpdateUi>()
        .show(app, downloading_view(&current, &update.version, &initial));
    let on_finish = progress.reporter();
    let download = tauri::async_runtime::block_on(update.download(
        move |chunk, total| on_chunk.chunk(chunk, total),
        move || on_finish.verifying(),
    ));
    progress.settle(download.is_ok());
    let bytes = match download {
        Ok(bytes) => bytes,
        Err(err) => {
            crate::log(&format!("updater: download failed: {err}"));
            show_error_and_wait(
                app,
                &current,
                "下载更新失败",
                &format!(
                    "{}\n\n当前版本继续运行，可稍后从托盘重试。",
                    error_preview(&err.to_string())
                ),
            );
            return;
        }
    };
    crate::log(&format!(
        "updater[{id}]: download verified ({} bytes)",
        bytes.len()
    ));

    let choice = decide(app, ready_view(&current, &update.version, bytes.len()));
    if choice.as_deref() != Some(ACTION_INSTALL) {
        crate::log("updater: install declined after download");
        crate::diagnostics::event(
            "update.install",
            id,
            "declined",
            serde_json::json!({ "downloaded_bytes": bytes.len() }),
        );
        return;
    }

    app.state::<UpdateUi>()
        .show(app, installing_view(&current, &update.version));
    install_update(app, launcher, &update, &bytes, id);
}

fn install_update(
    app: &AppHandle,
    launcher: &Arc<Launcher>,
    update: &tauri_plugin_updater::Update,
    bytes: &[u8],
    id: &str,
) {
    if INSTALLING.swap(true, Ordering::SeqCst) {
        crate::diagnostics::event(
            "update.install",
            id,
            "skipped",
            serde_json::json!({ "reason": "already_installing" }),
        );
        return;
    }
    if launcher.is_exiting() {
        INSTALLING.store(false, Ordering::SeqCst);
        crate::log("updater: install aborted because the application is already quitting");
        crate::diagnostics::event(
            "update.install",
            id,
            "skipped",
            serde_json::json!({ "reason": "exiting" }),
        );
        return;
    }

    HANDOFF_STARTED.store(false, Ordering::SeqCst);
    crate::log("updater: installer launch starting");
    crate::diagnostics::event(
        "update.install",
        id,
        "handoff_started",
        serde_json::json!({
            "downloaded_bytes": bytes.len(),
            "target_version": update.version
        }),
    );
    match update.install(bytes) {
        // On Windows the plugin exits this process after launching the NSIS
        // installer successfully. Keep this branch for completeness.
        Ok(()) => {
            crate::diagnostics::event(
                "update.install",
                id,
                "launcher_returned",
                serde_json::json!({ "target_version": update.version }),
            );
            crate::log("updater: installer launched; waiting for application exit");
        }
        Err(err) => {
            crate::log(&format!("updater: install failed: {err}"));
            let rollback_attempted = HANDOFF_STARTED.swap(false, Ordering::SeqCst);
            crate::diagnostics::event(
                "update.install",
                id,
                "failed",
                serde_json::json!({
                    "target_version": update.version,
                    "error_class": "installer_launch_or_extract",
                    "rollback_attempted": rollback_attempted
                }),
            );
            // The installer was not launched, so any extracted package this
            // attempt left behind is safe to remove now. Startup cleanup also
            // covers a successful install, where the plugin exits the process.
            cleanup_update_dirs(app, "install failed");
            if rollback_attempted {
                rollback_host(launcher);
            }
            INSTALLING.store(false, Ordering::SeqCst);
            show_error_and_wait(
                app,
                &app.package_info().version.to_string(),
                "更新安装失败",
                &install_failure_message(rollback_attempted, &err.to_string()),
            );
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

fn install_failure_message(rollback_attempted: bool, error: &str) -> String {
    let outcome = if rollback_attempted {
        "当前版本会继续运行，已请求重新启动 Folio 启动的官方 DSH；如果尚未恢复，可稍后从托盘重试。"
    } else {
        "当前版本会继续运行。Folio 启动的官方 DSH 没有被停止，可稍后从托盘重试。"
    };
    format!("{}\n\n{outcome}", error_preview(error))
}

fn decide(app: &AppHandle, view: UpdateView) -> Option<String> {
    app.state::<UpdateUi>().ask(app, view).recv().ok()
}

fn show_error_and_wait(app: &AppHandle, current: &str, heading: &str, detail: &str) {
    crate::log(&format!("updater: user-visible error: {heading}"));
    let _ = decide(app, error_view(current, heading, detail));
}

fn checking_view(current: &str) -> UpdateView {
    let mut view = UpdateView::new("checking", current);
    view.heading = "正在核对更新".into();
    view.detail = "正在读取官方发布通道中的版本和更新说明。不会在后台自动检查。".into();
    view
}

fn up_to_date_view(current: &str) -> UpdateView {
    let mut view = UpdateView::new("up-to-date", current);
    view.heading = "已是最新版本".into();
    view.detail = format!("当前运行的 Folio v{current} 已是发布通道上的最新版本。");
    view.actions = vec![action(ACTION_DISMISS, "完成", "primary")];
    view
}

fn available_view(current: &str, target: &str, notes: &str) -> UpdateView {
    let mut view = UpdateView::new("available", current);
    view.target_version = Some(target.to_string());
    view.heading = format!("发现新版本 v{target}");
    view.detail =
        "发布通道报告了可用版本，但更新包还没有下载，也还没有验签。只有你确认后才会开始。".into();
    view.notes = (!notes.is_empty()).then(|| notes.to_string());
    view.actions = vec![
        action(ACTION_DOWNLOAD, "下载更新", "primary"),
        action(ACTION_DISMISS, "稍后", "quiet"),
    ];
    view
}

fn downloading_view(current: &str, target: &str, progress: &ProgressSnapshot) -> UpdateView {
    let mut view = UpdateView::new("downloading", current);
    view.target_version = Some(target.to_string());
    view.heading = format!("正在下载 Folio v{target}");
    view.detail = match progress.total {
        Some(_) => format!(
            "正在通过 HTTPS 接收 v{target} 的更新包。下载完成后会先用 Folio 内嵌公钥校验签名，再由你决定是否安装。"
        ),
        None => format!(
            "发布通道没有提供 v{target} 的总大小，因此不显示百分比。下载完成后会先校验签名，再由你决定是否安装。"
        ),
    };
    view.received_bytes = progress.received;
    view.total_bytes = progress.total;
    view.percent = progress.percent;
    view
}

fn verifying_view(current: &str, target: &str, progress: &ProgressSnapshot) -> UpdateView {
    let mut view = UpdateView::new("verifying", current);
    view.target_version = Some(target.to_string());
    view.heading = "正在校验更新签名".into();
    view.detail = "只有通过 Folio 内嵌公钥验证的更新，才会进入安装确认；当前版本尚未改动。".into();
    view.received_bytes = progress.received;
    view.total_bytes = progress.total;
    view
}

fn ready_view(current: &str, target: &str, bytes: usize) -> UpdateView {
    let mut view = UpdateView::new("ready", current);
    view.target_version = Some(target.to_string());
    view.heading = format!("Folio v{target} 已通过签名校验");
    view.detail = "更新已下载并通过签名验证。\n\n继续安装会退出当前界面，停止 Folio 启动的官方 DSH 与手机远程，运行安装器，然后重新打开新版本。\n\n你的 DSH home 与现有会话不会被删除。".into();
    view.received_bytes = bytes as u64;
    view.percent = Some(100);
    view.actions = vec![
        action(ACTION_INSTALL, "立即重启并安装", "primary"),
        action(ACTION_DISMISS, "稍后", "quiet"),
    ];
    view
}

fn installing_view(current: &str, target: &str) -> UpdateView {
    let mut view = UpdateView::new("installing", current);
    view.target_version = Some(target.to_string());
    view.heading = "正在启动安装器".into();
    view.detail =
        "Folio 会先退出自己启动的 DSH 与手机远程，再把进程交给系统安装器。若启动失败，会回到这里并说明。"
            .into();
    view
}

fn error_view(current: &str, heading: &str, detail: &str) -> UpdateView {
    let mut view = UpdateView::new("error", current);
    view.heading = heading.to_string();
    view.detail = detail.to_string();
    view.actions = vec![action(ACTION_DISMISS, "关闭", "primary")];
    view
}

/// Release notes are supplied by the update feed. Strip markup before showing
/// them in Folio's update screen and keep the result short enough to read.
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
    fn update_views_expose_only_the_choice_they_are_asking_for() {
        let checking = checking_view("0.3.2");
        assert_eq!(checking.stage, "checking");
        assert!(checking.actions.is_empty());

        let latest = up_to_date_view("0.3.2");
        assert!(latest.allows(ACTION_DISMISS));
        assert!(!latest.allows(ACTION_DOWNLOAD));
        assert!(latest.detail.contains("v0.3.2"));

        let available = available_view("0.3.2", "0.3.3", "修复了更新窗口的视觉语言");
        assert_eq!(available.target_version.as_deref(), Some("0.3.3"));
        assert!(available.allows(ACTION_DOWNLOAD));
        assert!(available.allows(ACTION_DISMISS));
        assert!(!available.allows(ACTION_INSTALL));
        assert_eq!(available.notes.as_deref(), Some("修复了更新窗口的视觉语言"));
        assert!(available.detail.contains("还没有下载"));

        let ready = ready_view("0.3.2", "0.3.3", 1536);
        assert!(ready.allows(ACTION_INSTALL));
        assert!(ready.allows(ACTION_DISMISS));
        assert!(!ready.allows(ACTION_DOWNLOAD));
        assert_eq!(ready.received_bytes, 1536);
        assert_eq!(ready.percent, Some(100));
        assert!(ready.detail.contains("官方 DSH 与手机远程"));
        assert!(ready.detail.contains("现有会话不会被删除"));

        let installing = installing_view("0.3.2", "0.3.3");
        assert!(installing.actions.is_empty());
        let error = error_view("0.3.2", "下载更新失败", "签名校验未通过。");
        assert!(error.allows(ACTION_DISMISS));
        assert!(!error.allows(ACTION_DOWNLOAD));
        assert_eq!(error.heading, "下载更新失败");
    }

    #[test]
    fn transfer_views_distinguish_measured_progress_from_verification() {
        let downloading = ProgressSnapshot {
            phase: ProgressPhase::Downloading,
            received: 1_572_864,
            total: Some(3_145_728),
            percent: Some(50),
        };
        let view = downloading_view("0.3.2", "0.3.3", &downloading);
        assert_eq!(view.stage, "downloading");
        assert_eq!(view.received_bytes, 1_572_864);
        assert_eq!(view.total_bytes, Some(3_145_728));
        assert_eq!(view.percent, Some(50));
        assert!(view.actions.is_empty());

        let unknown = ProgressSnapshot {
            total: None,
            percent: None,
            ..downloading
        };
        let view = downloading_view("0.3.2", "0.3.3", &unknown);
        assert_eq!(view.percent, None);
        assert!(view.detail.contains("不显示百分比"));

        let verifying = ProgressSnapshot {
            phase: ProgressPhase::Verifying,
            received: 3_145_728,
            total: Some(3_145_728),
            percent: Some(100),
        };
        let view = verifying_view("0.3.2", "0.3.3", &verifying);
        assert_eq!(view.stage, "verifying");
        assert_eq!(view.received_bytes, 3_145_728);
        assert_eq!(view.percent, None);
        assert!(view.actions.is_empty());
        assert!(view.detail.contains("当前版本尚未改动"));
    }

    #[test]
    fn error_preview_is_bounded() {
        let long = "x".repeat(ERROR_LIMIT + 50);
        assert_eq!(error_preview(&long).chars().count(), ERROR_LIMIT);
    }

    #[test]
    fn install_failure_message_does_not_claim_a_requested_recovery_finished() {
        let retried = install_failure_message(true, "installer refused");
        assert!(retried.contains("已请求重新启动"));
        assert!(!retried.contains("已恢复"));
        assert!(!retried.contains("没有被停止"));

        let untouched = install_failure_message(false, "installer refused");
        assert!(untouched.contains("官方 DSH 没有被停止"));
        assert!(!untouched.contains("已请求重新启动"));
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
