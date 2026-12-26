//! Tray-initiated in-place updates for the installed NSIS build.
//!
//! The feed and installer are fetched from the GitHub origin through measured
//! third-party GitHub acceleration endpoints first. A mirror is only a
//! transport: `tauri-plugin-updater` still checks the signed version and the
//! minisign signature with Folio's embedded public key before bytes are ready
//! to install. The official origin is always the last fallback.
//!
//! A check starts only when the user selects the tray item, and both the
//! download and the install need an explicit confirmation. Only the official
//! Host and phone-remote processes owned by this launcher are stopped; another
//! Host on the machine is left untouched.

use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use reqwest::Url;
use semver::Version;
use serde_json::Value;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::download_progress::{DownloadProgress, ProgressPhase, ProgressSnapshot};
use crate::launcher::Launcher;
use crate::update_window::{
    self, action, UpdateUi, UpdateView, ACTION_DISMISS, ACTION_DOWNLOAD, ACTION_INSTALL,
};

const NOTES_LIMIT: usize = 600;
const ERROR_LIMIT: usize = 800;
const FEED_URL: &str =
    "https://github.com/Ck-epsilon/Aura/releases/download/folio-desktop-feed/latest.json";
const RELEASE_ASSET_BASE: &str =
    "https://github.com/Ck-epsilon/Aura/releases/download/folio-desktop-feed/";
const MAX_MANIFEST_BYTES: usize = 2 * 1024 * 1024;
const MANIFEST_TIMEOUT: Duration = Duration::from_secs(12);
const MIRROR_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(60);
const OFFICIAL_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(120);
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct FeedRoute {
    id: &'static str,
    /// Shown only after this source actually supplied usable data.
    label: &'static str,
    /// `None` is the official GitHub origin. Prefixes are HTTPS origins with a
    /// trailing slash, followed by the complete official GitHub URL.
    proxy_prefix: Option<&'static str>,
}

/// Order is deliberate and based on whole-installer probes (2026-12-19, reverified
/// 2026-12-26): gh-proxy.org was faster, gh-proxy.com also matched the official
/// package. These are third-party GitHub acceleration endpoints, not GitHub
/// infrastructure or verified companies. The origin is always the last fallback.
const FEED_ROUTES: &[FeedRoute] = &[
    FeedRoute {
        id: "gh-proxy-org",
        label: "gh-proxy.org · 第三方 GitHub 加速节点",
        proxy_prefix: Some("https://gh-proxy.org/"),
    },
    FeedRoute {
        id: "gh-proxy-com",
        label: "gh-proxy.com · 第三方 GitHub 加速节点",
        proxy_prefix: Some("https://gh-proxy.com/"),
    },
    FeedRoute {
        id: "github-official",
        label: "GitHub Releases · 官方源",
        proxy_prefix: None,
    },
];

enum ManifestSelection<T> {
    Update { update: T, source: &'static str },
    Current { sources: String },
}

struct ManifestCandidate {
    label: &'static str,
    url: String,
    /// Mirrors are reached directly so a stale system proxy cannot swallow
    /// them before TLS. The official origin keeps the system proxy policy.
    bypass_system_proxy: bool,
}

fn manifest_url(route: &FeedRoute) -> String {
    match route.proxy_prefix {
        Some(prefix) => format!("{prefix}{FEED_URL}"),
        None => FEED_URL.to_string(),
    }
}

/// Reqwest is built with its shared `rustls-no-provider` feature. Every direct
/// reqwest client (updates, the Dafeiyu chat/speech bridge) therefore needs
/// this process-wide ring provider before constructing its first client.
/// Idempotent: another part of the process may already have installed one.
#[allow(deprecated)] // Match the ring provider used by the pinned updater plugin; no new TLS stack.
pub(crate) fn ensure_tls_provider() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

/// Installer URLs are derived locally from the validated version, never copied
/// from the (unsigned) manifest. A mirror can therefore choose which transport
/// carries a package, but cannot redirect the updater to arbitrary content.
fn download_url_for(route: &FeedRoute, version: &str) -> Result<Url, String> {
    let parsed = Version::parse(version).map_err(|error| format!("更新版本号无效：{error}"))?;
    let asset = format!("Folio_{parsed}_x64-setup.exe");
    let official = format!("{RELEASE_ASSET_BASE}{asset}");
    let target = match route.proxy_prefix {
        Some(prefix) => format!("{prefix}{official}"),
        None => official,
    };
    let url = Url::parse(&target).map_err(|error| format!("更新包地址无效：{error}"))?;
    if url.scheme() != "https" {
        return Err("拒绝非 HTTPS 的更新包地址".into());
    }
    Ok(url)
}

fn configure_update_route(update: &mut Update, route: &FeedRoute) -> Result<(), String> {
    update.download_url = download_url_for(route, &update.version)?;
    update.timeout = Some(if route.proxy_prefix.is_some() {
        MIRROR_DOWNLOAD_TIMEOUT
    } else {
        OFFICIAL_DOWNLOAD_TIMEOUT
    });
    Ok(())
}

/// Build a manifest client with a bounded timeout. Mirror routes explicitly
/// clear the system/registry proxy; the official fallback retains it.
fn manifest_http_client(bypass_system_proxy: bool) -> Result<reqwest::Client, String> {
    ensure_tls_provider();
    let builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(MANIFEST_TIMEOUT);
    let builder = if bypass_system_proxy {
        builder.no_proxy()
    } else {
        builder
    };
    builder
        .user_agent(format!(
            "Folio-Desktop/{} update-check",
            env!("CARGO_PKG_VERSION")
        ))
        .build()
        .map_err(|error| format!("无法创建更新检查连接：{error}"))
}

/// Fetch one manifest with strict size/type checks. A 200 response is not
/// enough: stale mirrors and parked domains have returned HTML or plain text.
/// JSON only becomes an update after `Updater::restore_update` validates it.
async fn fetch_manifest_json(url: &str, bypass_system_proxy: bool) -> Result<Value, String> {
    let client = manifest_http_client(bypass_system_proxy)?;
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|error| format!("网络错误：{error}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("HTTP {status}"));
    }
    if let Some(kind) = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
    {
        if kind.to_ascii_lowercase().contains("text/html") {
            return Err("返回了网页，不是更新清单".into());
        }
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_MANIFEST_BYTES as u64)
    {
        return Err("更新清单超过大小上限".into());
    }
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("读取更新清单失败：{error}"))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_MANIFEST_BYTES {
            return Err("更新清单超过大小上限".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return Err("更新清单为空".into());
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| format!("返回内容不是有效的 JSON 更新清单（{} 字节）", bytes.len()))
}

/// Try the configured transports in order. A transport that returned usable but
/// not-newer JSON does not end the check: a later mirror or the official origin
/// may still have a newer release than a stale cache.
/// Report the running version as current only when every transport answered
/// with usable current JSON; any failure means the latest version is unconfirmed.
async fn select_manifest<T, F>(
    candidates: &[ManifestCandidate],
    mut classify: F,
) -> Result<ManifestSelection<T>, String>
where
    F: FnMut(Value, &'static str) -> Result<Option<T>, String>,
{
    let mut failures = Vec::new();
    let mut reachable_current: Vec<&'static str> = Vec::new();
    for candidate in candidates {
        let label = candidate.label;
        let raw = match fetch_manifest_json(&candidate.url, candidate.bypass_system_proxy).await {
            Ok(value) => value,
            Err(error) => {
                failures.push(format!("{label}：{error}"));
                continue;
            }
        };
        match classify(raw, label) {
            Ok(Some(update)) => {
                return Ok(ManifestSelection::Update {
                    update,
                    source: label,
                });
            }
            Ok(None) => reachable_current.push(label),
            Err(error) => failures.push(format!("{label}：{error}")),
        }
    }
    if !reachable_current.is_empty() {
        if failures.is_empty() {
            return Ok(ManifestSelection::Current {
                sources: reachable_current.join("、"),
            });
        }
        return Err(format!(
            "部分来源报告当前版本（{}），但其余来源失败，无法确认已是最新。{}",
            reachable_current.join("、"),
            failures.join("；")
        ));
    }
    Err(format!(
        "所有更新源都未返回可用清单。{}",
        failures.join("；")
    ))
}

async fn check_via_mirrors(
    updater: &tauri_plugin_updater::Updater,
) -> Result<ManifestSelection<Update>, String> {
    ensure_tls_provider();
    let candidates: Vec<ManifestCandidate> = FEED_ROUTES
        .iter()
        .map(|route| ManifestCandidate {
            label: route.label,
            url: manifest_url(route),
            bypass_system_proxy: route.proxy_prefix.is_some(),
        })
        .collect();
    let result = select_manifest(&candidates, |raw, label| {
        let route = FEED_ROUTES
            .iter()
            .find(|route| route.label == label)
            .ok_or_else(|| "未知的更新来源".to_string())?;
        match updater.restore_update(raw) {
            Ok(Some(mut update)) => {
                configure_update_route(&mut update, route)?;
                Ok(Some(update))
            }
            Ok(None) => Ok(None),
            Err(error) => Err(format!("清单不适用于本机更新（{error}）")),
        }
    })
    .await;
    match &result {
        Ok(ManifestSelection::Update { update, source }) => {
            crate::log(&format!(
                "updater: v{} available from {source}",
                update.version
            ));
        }
        Ok(ManifestSelection::Current { sources }) => {
            crate::log(&format!("updater: no newer release from {sources}"));
        }
        Err(error) => crate::log(&format!("updater: no usable update source: {error}")),
    }
    result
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

    let (update, feed_source) = match tauri::async_runtime::block_on(check_via_mirrors(&updater)) {
        Ok(ManifestSelection::Update { update, source }) => (update, source),
        Ok(ManifestSelection::Current { sources }) => {
            crate::diagnostics::event(
                "update.check",
                id,
                "up_to_date",
                serde_json::json!({
                    "running_version": env!("CARGO_PKG_VERSION"),
                    "manifest_source": sources,
                    "elapsed_ms": started.elapsed().as_millis() as u64
                }),
            );
            crate::update_badge::clear(app, "up-to-date check");
            let _ = decide(app, up_to_date_view(&current).with_source(&sources));
            return;
        }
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
                    error_preview(&err)
                ),
            );
            return;
        }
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
            "manifest_source": feed_source,
            "elapsed_ms": started.elapsed().as_millis() as u64
        }),
    );
    crate::update_badge::set_available(app, &update.version);
    let notes = notes_preview(update.body.as_deref().unwrap_or(""));
    let choice = decide(
        app,
        available_view(&current, &update.version, &notes).with_source(feed_source),
    );
    if choice.as_deref() != Some(ACTION_DOWNLOAD) {
        crate::log("updater: download declined");
        crate::diagnostics::event("update.download", id, "declined", serde_json::json!({}));
        return;
    }

    crate::log(&format!("updater[{id}]: downloading update"));
    ensure_tls_provider();
    let mut verified = None;
    let mut failures: Vec<String> = Vec::new();
    let inherited_no_proxy = update.no_proxy;
    for route in FEED_ROUTES {
        let mut candidate = update.clone();
        if let Err(error) = configure_update_route(&mut candidate, route) {
            failures.push(format!("{}：{error}", route.label));
            continue;
        }
        // Mirror routes connect directly so they do not depend on Clash/system
        // proxy still being alive. The official fallback inherits the builder's
        // proxy policy (including an explicit global no-proxy setting).
        candidate.no_proxy = inherited_no_proxy || route.proxy_prefix.is_some();
        let progress_app = app.clone();
        let progress_current = current.clone();
        let progress_target = update.version.clone();
        let progress =
            DownloadProgress::new(id.to_string(), update.version.clone(), move |snapshot| {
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
        crate::log(&format!(
            "updater[{id}]: downloading via {} ({})",
            route.label, route.id
        ));
        let download = tauri::async_runtime::block_on(candidate.download(
            move |chunk, total| on_chunk.chunk(chunk, total),
            move || on_finish.verifying(),
        ));
        progress.settle(download.is_ok());
        match download {
            Ok(bytes) => {
                verified = Some((bytes, route));
                break;
            }
            Err(err) => {
                let detail = error_preview(&err.to_string());
                crate::log(&format!(
                    "updater: download via {} failed: {detail}",
                    route.label
                ));
                failures.push(format!("{}：{detail}", route.label));
            }
        }
    }
    let Some((bytes, source)) = verified else {
        show_error_and_wait(
            app,
            &current,
            "下载更新失败",
            &format!(
                "已依次尝试 GitHub 加速镜像与 GitHub 官方源，更新包仍未通过下载或签名校验，未安装任何内容。\n\n{}\n\n当前版本继续运行，可稍后从托盘重试。",
                error_preview(&failures.join("；"))
            ),
        );
        return;
    };
    crate::log(&format!(
        "updater[{id}]: download verified ({} bytes via {})",
        bytes.len(),
        source.label
    ));
    crate::diagnostics::event(
        "update.download",
        id,
        "verified",
        serde_json::json!({
            "target_version": update.version,
            "downloaded_bytes": bytes.len(),
            "download_source": source.label,
            "download_source_id": source.id
        }),
    );

    let choice = decide(
        app,
        ready_view(&current, &update.version, bytes.len()).with_source(source.label),
    );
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

    app.state::<UpdateUi>().show(
        app,
        installing_view(&current, &update.version).with_source(source.label),
    );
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
    view.detail =
        "正在依次尝试 gh-proxy.org、gh-proxy.com 镜像，再回退到 GitHub 官方源。只读取版本和更新说明，不会在后台自动检查。"
            .into();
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
            "正在通过 HTTPS 接收 v{target} 的更新包，按 gh-proxy.org → gh-proxy.com → GitHub 官方源的顺序尝试。下载完成后会先用 Folio 内嵌公钥校验签名，再由你决定是否安装。"
        ),
        None => format!(
            "发布来源没有提供 v{target} 的总大小，因此不显示百分比。下载按 gh-proxy.org → gh-proxy.com → GitHub 官方源依次尝试；完成后会先校验签名，再由你决定是否安装。"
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
    fn reqwest_tls_provider_initialization_is_idempotent() {
        ensure_tls_provider();
        assert!(rustls::crypto::CryptoProvider::get_default().is_some());
        ensure_tls_provider();
        let _client = reqwest::Client::builder()
            .no_proxy()
            .build()
            .expect("a direct reqwest client needs the shared TLS provider");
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
    fn updater_config_keeps_the_signed_feed_as_the_official_fallback() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = &config["plugins"]["updater"];
        assert_eq!(updater["endpoints"][0], FEED_URL);
        assert_eq!(updater["requireSignedVersion"], true);
        assert_eq!(updater["windows"]["installMode"], "passive");
        assert!(updater["pubkey"]
            .as_str()
            .is_some_and(|key| !key.is_empty()));
    }

    #[test]
    fn mirrors_are_first_and_the_official_origin_is_always_the_last_fallback() {
        assert_eq!(FEED_ROUTES.len(), 3);
        assert_eq!(FEED_ROUTES[0].id, "gh-proxy-org");
        assert_eq!(FEED_ROUTES[1].id, "gh-proxy-com");
        assert_eq!(FEED_ROUTES.last().unwrap().id, "github-official");
        assert!(FEED_ROUTES[..2]
            .iter()
            .all(|route| route.proxy_prefix.is_some()));
        assert!(FEED_ROUTES.last().unwrap().proxy_prefix.is_none());
        for route in FEED_ROUTES {
            let url = Url::parse(&manifest_url(route)).unwrap();
            assert_eq!(url.scheme(), "https");
            assert!(manifest_url(route).ends_with(FEED_URL));
            assert!(
                !route.label.contains("公司"),
                "do not claim verified company ownership"
            );
            assert!(!route.label.contains("官方") || route.id == "github-official");
        }
        assert_eq!(
            manifest_url(&FEED_ROUTES[0]),
            format!("https://gh-proxy.org/{FEED_URL}")
        );
        assert_eq!(
            manifest_url(&FEED_ROUTES[1]),
            format!("https://gh-proxy.com/{FEED_URL}")
        );
        assert_eq!(manifest_url(&FEED_ROUTES[2]), FEED_URL);
    }

    #[test]
    fn installer_url_is_derived_from_the_signed_version_not_from_mirror_manifest_json() {
        // A mirror cannot choose the packet host: only its transport prefix is
        // added to the official asset path for the version the updater accepted.
        let official = download_url_for(&FEED_ROUTES[2], "0.3.6").unwrap();
        assert_eq!(
            official.as_str(),
            "https://github.com/Ck-epsilon/Aura/releases/download/folio-desktop-feed/Folio_0.3.6_x64-setup.exe"
        );
        let mirrored = download_url_for(&FEED_ROUTES[0], "0.3.6").unwrap();
        assert_eq!(
            mirrored.origin().ascii_serialization(),
            "https://gh-proxy.org"
        );
        assert!(mirrored.as_str().ends_with("/Folio_0.3.6_x64-setup.exe"));
        assert!(download_url_for(&FEED_ROUTES[1], "0.3.6-rc.1")
            .unwrap()
            .as_str()
            .ends_with("/Folio_0.3.6-rc.1_x64-setup.exe"));
        assert!(download_url_for(&FEED_ROUTES[2], "../../attacker.invalid/payload").is_err());
        assert!(download_url_for(&FEED_ROUTES[2], "0.3.6/../../payload").is_err());
        assert!(download_url_for(&FEED_ROUTES[2], "").is_err());
    }

    fn spawn_http(
        response_body: &'static str,
        content_type: &'static str,
        status: &'static str,
    ) -> (String, std::thread::JoinHandle<()>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut request = [0_u8; 2048];
            let _ = stream.read(&mut request);
            let headers = format!(
                "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                response_body.len()
            );
            stream.write_all(headers.as_bytes()).unwrap();
            stream.write_all(response_body.as_bytes()).unwrap();
            stream.flush().unwrap();
        });
        (format!("http://{address}/latest.json"), handle)
    }

    fn local_candidate(label: &'static str, url: String) -> ManifestCandidate {
        ManifestCandidate {
            label,
            url,
            bypass_system_proxy: true,
        }
    }

    #[test]
    fn an_html_200_is_rejected_and_the_next_manifest_source_is_used() {
        let (html_url, html_server) = spawn_http(
            "<!doctype html><title>Cloudflare Registrar</title>",
            "text/html; charset=utf-8",
            "200 OK",
        );
        let manifest = r#"{"version":"0.3.6","notes":"signed release","pub_date":"2026-12-26T00:00:00Z","platforms":{}}"#;
        let (json_url, json_server) = spawn_http(manifest, "application/octet-stream", "200 OK");
        let candidates = vec![
            local_candidate("第一个镜像", html_url),
            local_candidate("第二个镜像", json_url),
        ];
        let result = tauri::async_runtime::block_on(select_manifest(&candidates, |raw, _label| {
            Ok(Some(raw["version"].as_str().unwrap().to_string()))
        }));
        html_server.join().unwrap();
        json_server.join().unwrap();
        match result.unwrap() {
            ManifestSelection::Update { update, source } => {
                assert_eq!(update, "0.3.6");
                assert_eq!(source, "第二个镜像");
            }
            ManifestSelection::Current { .. } => panic!("the valid manifest must win"),
        }
    }

    #[test]
    fn a_valid_current_manifest_does_not_hide_a_newer_one_on_a_later_source() {
        let (current_url, current_server) = spawn_http(
            r#"{"version":"0.3.5","notes":"current","platforms":{}}"#,
            "application/json",
            "200 OK",
        );
        let (newer_url, newer_server) = spawn_http(
            r#"{"version":"0.3.6","notes":"newer","platforms":{}}"#,
            "application/json",
            "200 OK",
        );
        let candidates = vec![
            local_candidate("旧缓存的镜像", current_url),
            local_candidate("新的镜像", newer_url),
        ];
        let result = tauri::async_runtime::block_on(select_manifest(&candidates, |raw, _label| {
            let version = raw["version"].as_str().unwrap().to_string();
            Ok((version == "0.3.6").then_some(version))
        }));
        current_server.join().unwrap();
        newer_server.join().unwrap();
        match result.unwrap() {
            ManifestSelection::Update { update, source } => {
                assert_eq!(update, "0.3.6");
                assert_eq!(source, "新的镜像");
            }
            ManifestSelection::Current { .. } => panic!("the later newer manifest must win"),
        }
    }

    #[test]
    fn only_answered_current_sources_are_reported_and_bad_responses_never_mean_current() {
        let (first_url, first_server) = spawn_http(
            r#"{"version":"0.3.5","platforms":{}}"#,
            "application/json",
            "200 OK",
        );
        let (second_url, second_server) = spawn_http(
            r#"{"version":"0.3.5","platforms":{}}"#,
            "application/json",
            "200 OK",
        );
        let candidates = vec![
            local_candidate("镜像甲", first_url),
            local_candidate("镜像乙", second_url),
        ];
        let result =
            tauri::async_runtime::block_on(select_manifest(&candidates, |_raw, _label| {
                Ok(None::<String>)
            }));
        first_server.join().unwrap();
        second_server.join().unwrap();
        match result.unwrap() {
            ManifestSelection::Current { sources } => {
                assert_eq!(sources, "镜像甲、镜像乙");
            }
            ManifestSelection::Update { .. } => panic!("no update was offered"),
        }

        let (text_url, text_server) = spawn_http("not an update", "text/plain", "200 OK");
        let (missing_url, missing_server) =
            spawn_http("missing", "text/plain", "503 Service Unavailable");
        let candidates = vec![
            local_candidate("镜像甲", text_url),
            local_candidate("镜像乙", missing_url),
        ];
        let result = tauri::async_runtime::block_on(select_manifest(
            &candidates,
            |_raw, _label| -> Result<Option<String>, String> {
                panic!("invalid responses must never reach the updater comparator")
            },
        ));
        text_server.join().unwrap();
        missing_server.join().unwrap();
        let error = match result {
            Err(error) => error,
            Ok(_) => panic!("no failed transport may become an up-to-date result"),
        };
        assert!(error.contains("镜像甲"));
        assert!(error.contains("不是有效的 JSON"));
        assert!(error.contains("镜像乙"));
        assert!(error.contains("HTTP 503"));
    }

    #[test]
    fn a_current_answer_plus_a_failed_source_is_not_reported_as_up_to_date() {
        let (current_url, current_server) = spawn_http(
            r#"{"version":"0.3.5","platforms":{}}"#,
            "application/json",
            "200 OK",
        );
        let (failed_url, failed_server) =
            spawn_http("missing", "text/plain", "503 Service Unavailable");
        let candidates = vec![
            local_candidate("旧缓存的镜像", current_url),
            local_candidate("不可达的官方源", failed_url),
        ];
        let result =
            tauri::async_runtime::block_on(select_manifest(&candidates, |_raw, _label| {
                Ok(None::<String>)
            }));
        current_server.join().unwrap();
        failed_server.join().unwrap();
        let error = match result {
            Err(error) => error,
            Ok(ManifestSelection::Current { .. }) => {
                panic!("a reachable stale source must not mask a failed source as up-to-date")
            }
            Ok(ManifestSelection::Update { .. }) => panic!("no update was offered"),
        };
        assert!(error.contains("旧缓存的镜像"));
        assert!(error.contains("无法确认已是最新"));
        assert!(error.contains("不可达的官方源"));
        assert!(error.contains("HTTP 503"));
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
