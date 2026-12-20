// AuraFolio launcher — Tauri 2 shell.
//
// Owns the dsh child process and the window: bootstrap the profile against the
// payload shipped beside the exe, spawn `dsh --profile web --no-open
// --port 0`, read the printed `dsh web: <url>` line, then navigate the window to
// it. The token stays in memory; nothing is logged.
//
// Shell lifecycle mirrors the Electron launcher: a second launch focuses the
// existing window, closing the window hides it to the tray, and only the tray's
// Quit (or an application exit) kills the dsh process tree.
#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

mod autostart;
mod bootstrap;
mod bridge;
mod dsh_setup;
mod host;
mod ipv6;
mod logging;
mod migration;
mod remote;
mod settings;
mod store;
mod updater;
mod webview_cache;
mod window_state;
mod workspace;

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

use dsh_setup::{Compatibility, KnownGood, Probe};
use remote::RemoteService;

const MAIN_WINDOW: &str = "main";
const TRAY_ID: &str = "aurafolio";
const MENU_SHOW: &str = "show";
const MENU_RESTART: &str = "restart";
const MENU_REMOTE: &str = "remote";
const MENU_CHECK_UPDATE: &str = "check-update";
const MENU_AUTO_START: &str = "auto-start";
const MENU_QUIT: &str = "quit";

const HEALTH_POLL_MS: u64 = 500;
const BACKOFF_BASE_MS: u64 = 1_000;
const BACKOFF_MAX_MS: u64 = 30_000;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static QUITTING: AtomicBool = AtomicBool::new(false);
static RUNTIME: OnceLock<Mutex<RuntimeState>> = OnceLock::new();
static REMOTE: OnceLock<RemoteService> = OnceLock::new();

/// One running dsh child. It is only installed by the launch whose generation is
/// current, so a superseded launch can never replace the newer host.
struct AgentProcess {
    child: Child,
}

struct RuntimeState {
    generation: u64,
    child: Option<AgentProcess>,
    attempts: u32,
    restart_pending: bool,
}

fn runtime() -> &'static Mutex<RuntimeState> {
    RUNTIME.get_or_init(|| {
        Mutex::new(RuntimeState {
            generation: 0,
            child: None,
            attempts: 0,
            restart_pending: false,
        })
    })
}

#[derive(Clone)]
struct LaunchConfig {
    home: PathBuf,
    resource_dir: PathBuf,
    app_data: PathBuf,
    splash_url: Arc<Mutex<Option<Url>>>,
    bridge_origin: Arc<Mutex<Option<String>>>,
    remote: RemoteService,
    cache_cleanup: Arc<webview_cache::CacheCleanup>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MenuAction {
    ShowWindow,
    RestartAgent,
    CheckUpdate,
    ToggleAutoStart,
    Quit,
}

fn menu_action(id: &str) -> Option<MenuAction> {
    match id {
        MENU_SHOW => Some(MenuAction::ShowWindow),
        MENU_RESTART => Some(MenuAction::RestartAgent),
        MENU_REMOTE => Some(MenuAction::ShowWindow),
        MENU_CHECK_UPDATE => Some(MenuAction::CheckUpdate),
        MENU_AUTO_START => Some(MenuAction::ToggleAutoStart),
        MENU_QUIT => Some(MenuAction::Quit),
        _ => None,
    }
}

pub(crate) fn log(message: &str) {
    logging::write(message);
}

/// Show a line in the splash window. The splash is the only surface before dsh
/// serves a page, so a bootstrap failure has to be legible here.
fn splash_hint(app: &AppHandle, text: &str) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let quoted = serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into());
    let _ = window.eval(&format!(
        "document.getElementById('hint') && (document.getElementById('hint').textContent = {quoted})"
    ));
}

/// Replace the splash with the "another dsh is running" page. The URL is built
/// against the captured app origin so it works with Tauri's platform-specific
/// asset origin; ports travel as a query value the static page reads on load.
fn show_busy(app: &AppHandle, config: &LaunchConfig, ports: &[u16], generation: u64) {
    if !generation_is_current(generation) {
        return;
    }
    let base = wait_for_splash(config);
    let Some(base) = base else {
        if !generation_is_current(generation) {
            return;
        }
        log("splash URL was not captured; showing the busy notice in the splash hint");
        splash_hint(
            app,
            &format!(
                "已有 dsh 在运行（端口 {}），请先退出它，再在托盘菜单选择「重新检测并启动」",
                ports_label(ports)
            ),
        );
        return;
    };
    let Ok(mut target) = base.join("busy.html") else {
        log("failed to build the busy page URL");
        return;
    };
    target.set_query(Some(&format!("ports={}", ports_label(ports))));
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if !generation_is_current(generation) {
            return;
        }
        if let Some(window) = handle.get_webview_window(MAIN_WINDOW) {
            if let Err(err) = window.navigate(target) {
                log(&format!("navigate to busy page failed: {err}"));
            }
        }
    });
}

/// The first page load is asynchronous. A notice shown immediately after a
/// launch failure has to wait briefly for its own asset origin to be known.
fn wait_for_splash(config: &LaunchConfig) -> Option<Url> {
    for _ in 0..20 {
        if let Some(url) = config.splash_url.lock().unwrap().clone() {
            return Some(url);
        }
        thread::sleep(Duration::from_millis(50));
    }
    None
}

fn show_reconnect(
    app: &AppHandle,
    config: &LaunchConfig,
    generation: u64,
    attempt: u32,
    delay_ms: u64,
) {
    if !generation_is_current(generation) {
        return;
    }
    let Some(base) = wait_for_splash(config) else {
        if !generation_is_current(generation) {
            return;
        }
        log("splash URL was not captured; showing the reconnect notice in the splash");
        splash_hint(app, "dsh 已退出，AuraFolio 正在按退避策略重新启动它");
        return;
    };
    let Ok(mut target) = base.join("reconnect.html") else {
        log("failed to build the reconnect page URL");
        return;
    };
    target.set_query(Some(&format!("attempt={attempt}&delay={delay_ms}")));
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if !generation_is_current(generation) {
            return;
        }
        if let Some(window) = handle.get_webview_window(MAIN_WINDOW) {
            if let Err(err) = window.navigate(target) {
                log(&format!("navigate to reconnect page failed: {err}"));
            }
        }
        show_main_window(&handle);
    });
}

fn ports_label(ports: &[u16]) -> String {
    ports
        .iter()
        .map(u16::to_string)
        .collect::<Vec<_>>()
        .join(", ")
}

fn generation_is_current(generation: u64) -> bool {
    runtime().lock().unwrap().generation == generation
}

fn show_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        log("window is not available yet; ignoring show request");
        return;
    };
    if window.is_minimized().unwrap_or(false) {
        if let Err(err) = window.unminimize() {
            log(&format!("unminimize failed: {err}"));
        }
    }
    if let Err(err) = window.show() {
        log(&format!("show window failed: {err}"));
    }
    if let Err(err) = window.set_focus() {
        log(&format!("focus window failed: {err}"));
    }
}

/// Return the webview to the local splash page while dsh restarts. The initial
/// URL is captured from the first page-load event; if that never arrived,
/// restarting still works, it just leaves the old page up until the new Host is
/// ready.
fn show_splash(app: &AppHandle, config: &LaunchConfig) {
    let Some(url) = config.splash_url.lock().unwrap().clone() else {
        log("splash URL was not captured; keeping the current page during restart");
        return;
    };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window(MAIN_WINDOW) {
            if let Err(err) = window.navigate(url) {
                log(&format!("navigate to splash failed: {err}"));
            }
        }
    });
}

/// Register `aurafolio://` and record the URLs the app was started with. URL
/// semantics are not implemented yet: like Electron, a link only brings the
/// window forward and leaves a log line.
fn init_deep_links(app: &AppHandle) {
    let deep_link = app.deep_link();
    let focus_app = app.clone();
    let _ = deep_link.on_open_url(move |event| {
        let urls = event.urls();
        if urls.is_empty() {
            return;
        }
        for url in urls {
            log(&format!("deep link ignored (not implemented): {url}"));
        }
        show_main_window(&focus_app);
    });
    match deep_link.register_all() {
        Ok(()) => log("protocol aurafolio registered"),
        Err(err) => log(&format!("protocol aurafolio registration failed: {err}")),
    }
    match deep_link.get_current() {
        Ok(Some(urls)) => {
            for url in urls {
                log(&format!("deep link ignored (not implemented): {url}"));
            }
        }
        Ok(None) => {}
        Err(err) => log(&format!("startup deep link unavailable: {err}")),
    }
}

fn setup_tray(app: &tauri::App, config: LaunchConfig) -> tauri::Result<()> {
    let app_data = config.app_data.clone();
    let show = MenuItem::with_id(app, MENU_SHOW, "显示 AuraFolio", true, None::<&str>)?;
    let restart = MenuItem::with_id(app, MENU_RESTART, "重新检测并启动", true, None::<&str>)?;
    // The remote panel lives in the rail inside the WebView. Like Electron's
    // tray item, this entry only brings that window forward.
    let remote = MenuItem::with_id(app, MENU_REMOTE, "手机远程…", true, None::<&str>)?;
    // Only NSIS installs can update in place; portable builds keep the entry
    // visible but disabled and are updated by replacing the zip.
    let (update_label, update_enabled) = updater::tray_entry(updater::is_installed());
    let check_update = MenuItem::with_id(
        app,
        MENU_CHECK_UPDATE,
        update_label,
        update_enabled,
        None::<&str>,
    )?;
    let auto_start_settings = settings::Settings::load(&app_data);
    let auto_start = CheckMenuItem::with_id(
        app,
        MENU_AUTO_START,
        "开机自启",
        true,
        auto_start_settings.auto_start,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, MENU_QUIT, "退出", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &show,
            &restart,
            &remote,
            &check_update,
            &separator,
            &auto_start,
            &quit_separator,
            &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("AuraFolio")
        .menu(&menu)
        // Right click opens the menu; left click focuses the window, matching the
        // Electron tray behaviour users already know.
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| handle_menu(app, event.id().as_ref(), &config))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    match app.default_window_icon().cloned() {
        Some(icon) => builder = builder.icon(icon),
        None => log("tray: default window icon missing; building without an icon"),
    }
    builder.build(app)?;
    app.manage(autostart::AutoStartState::new(
        auto_start,
        auto_start_settings,
        app_data,
    ));
    log("tray ready");
    Ok(())
}

fn handle_menu(app: &AppHandle, id: &str, config: &LaunchConfig) {
    if updater::is_installing() || dsh_setup::is_busy() {
        log("tray: menu action ignored while an update or DSH setup is pending");
        // The native check item may already have toggled before this event.
        // Keep it aligned with the saved value while the action is ignored.
        if let Some(state) = app.try_state::<autostart::AutoStartState>() {
            state.sync_checked();
        }
        return;
    }
    match menu_action(id) {
        Some(MenuAction::ShowWindow) => show_main_window(app),
        Some(MenuAction::RestartAgent) => {
            log("tray: restarting dsh host");
            show_main_window(app);
            show_splash(app, config);
            start_agent(app.clone(), config.clone());
        }
        Some(MenuAction::CheckUpdate) => updater::check_for_updates(app.clone(), config.clone()),
        Some(MenuAction::ToggleAutoStart) => {
            if let Some(state) = app.try_state::<autostart::AutoStartState>() {
                state.toggle(app);
            } else {
                log("autostart state unavailable");
            }
        }
        Some(MenuAction::Quit) => quit(app),
        None => log(&format!("unknown tray menu id: {id}")),
    }
}

pub(crate) fn kill_process_tree(pid: u32) {
    let pid = pid.to_string();
    let mut command = Command::new("taskkill");
    command
        .args(["/PID", pid.as_str(), "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    let _ = command.status();
}

/// Kill the cmd wrapper and every dsh descendant. `taskkill /T /F` covers the
/// tree; `kill`/`wait` reap the direct child handle afterwards.
fn stop_tree(mut child: Child) {
    match child.try_wait() {
        // The handle outlives the process when dsh crashes. Never hand a stale
        // PID to taskkill: Windows may have reused it for an unrelated process.
        Ok(Some(_)) => return,
        Ok(None) => {}
        Err(err) => log(&format!("dsh process state unavailable: {err}")),
    }
    kill_process_tree(child.id());
    let _ = child.kill();
    let _ = child.wait();
}

fn stop_all_agents() {
    let child = {
        let mut state = runtime().lock().unwrap();
        state.generation = state.generation.wrapping_add(1);
        state.attempts = 0;
        state.restart_pending = false;
        state.child.take().map(|agent| agent.child)
    };
    host::clear_state();
    if let Some(remote) = REMOTE.get() {
        // An app quit is not "turn phone access off": the preference survives,
        // exactly like Electron's stopPhoneAccess('quit').
        remote.on_host_stopped("quit");
    }
    if let Some(child) = child {
        stop_tree(child);
    }
}

fn quit(app: &AppHandle) {
    if QUITTING.swap(true, Ordering::SeqCst) {
        return;
    }
    log("quit requested; stopping dsh");
    window_state::flush();
    stop_all_agents();
    app.exit(0);
}

fn backoff_delay(attempt: u32) -> u64 {
    let exponent = attempt.saturating_sub(1).min(5);
    (BACKOFF_BASE_MS * (1u64 << exponent)).min(BACKOFF_MAX_MS)
}

/// The phone helper must only ever proxy a Host on this machine. `dsh web`
/// prints a loopback URL with its startup token; extract the port and decoded
/// token without ever logging them.
fn loopback_host_endpoint(url: &Url) -> Option<(u16, String)> {
    let host = url.host_str()?;
    if !matches!(host, "127.0.0.1" | "localhost" | "::1" | "[::1]") {
        return None;
    }
    let port = url.port_or_known_default()?;
    if port == 0 {
        return None;
    }
    let token = url
        .query_pairs()
        .find(|(name, _)| name == "token")
        .map(|(_, value)| value.into_owned())
        .unwrap_or_default();
    Some((port, token))
}

/// Run a launch generation. Any older generation's child and Host state are
/// released first; a superseded thread stops before it can start another Host.
fn launch_generation(handle: AppHandle, config: LaunchConfig, generation: u64) {
    log(&format!("launching dsh host (generation {generation})"));
    thread::spawn(move || {
        let previous = {
            let mut state = runtime().lock().unwrap();
            if state.generation != generation {
                return;
            }
            let previous = state.child.take().map(|agent| agent.child);
            if previous.is_some() {
                // Clear before the tree is stopped: another launch may already be
                // installing a new host and writing its own host.json.
                host::clear_state();
            }
            // The old Host is stopping (or was already gone): stop accepting bridge
            // requests from its origin until the new Host prints its URL.
            *config.bridge_origin.lock().unwrap() = None;
            previous
        };
        // If an older Host's phone session was still up, close it before this
        // generation takes over. The generation fence in the service keeps a
        // delayed older launch thread from closing a newer session.
        config.remote.on_host_launch(generation);
        if let Some(child) = previous {
            log("stopped previous dsh host");
            stop_tree(child);
        }
        if !generation_is_current(generation) {
            return;
        }
        run_launch(handle, config, generation);
    });
}

/// Atomically start (or restart) the Host. Starting a new generation invalidates
/// any launch that is still bootstrapping; its thread notices the generation
/// change and exits without touching the new child.
fn start_agent(handle: AppHandle, config: LaunchConfig) {
    let generation = {
        let mut state = runtime().lock().unwrap();
        // A queued backoff restart owns the next launch. A manual start cancels
        // it (the generation bump invalidates the timer) and resets the ladder;
        // an in-flight automatic launch keeps its attempt count.
        if state.restart_pending {
            state.restart_pending = false;
            state.attempts = 0;
        }
        state.generation = state.generation.wrapping_add(1);
        state.generation
    };
    launch_generation(handle, config, generation);
}

/// Once dsh has printed its URL, a crash must restart it. Polling the child
/// handle is enough and avoids a separate helper process per launch.
fn monitor_host(handle: AppHandle, config: LaunchConfig, generation: u64) {
    loop {
        thread::sleep(Duration::from_millis(HEALTH_POLL_MS));
        let probe = {
            let mut state = runtime().lock().unwrap();
            if state.generation != generation {
                return;
            }
            match state.child.as_mut() {
                Some(agent) => agent
                    .child
                    .try_wait()
                    .map(|status| status.map(|s| s.code())),
                None => return,
            }
        };
        match probe {
            Ok(None) => {}
            Ok(Some(code)) => {
                log(&format!(
                    "dsh exited (code {})",
                    code.map(|code| code.to_string())
                        .unwrap_or_else(|| "unknown".into())
                ));
                recover_host(&handle, &config, generation, "exited");
                return;
            }
            Err(err) => {
                log(&format!("dsh process state unavailable: {err}"));
                recover_host(&handle, &config, generation, "process state unavailable");
                return;
            }
        }
    }
}

/// A Host crash, or a Host that never printed a usable URL, is handled in one
/// place: take ownership of this generation's child exactly once, clear the old
/// Host state, then show the reconnect page and queue a backoff restart.
fn recover_host(handle: &AppHandle, config: &LaunchConfig, generation: u64, reason: &str) {
    if QUITTING.load(Ordering::SeqCst) {
        return;
    }
    let child = {
        let mut state = runtime().lock().unwrap();
        if state.generation != generation {
            return;
        }
        let Some(agent) = state.child.take() else {
            return;
        };
        host::clear_state();
        *config.bridge_origin.lock().unwrap() = None;
        agent.child
    };
    log(&format!("dsh host stopped ({reason})"));
    config
        .remote
        .on_host_stopped_for(generation, "host restart");
    stop_tree(child);
    schedule_restart(handle, config, generation, reason);
}

fn schedule_restart(handle: &AppHandle, config: &LaunchConfig, generation: u64, reason: &str) {
    if QUITTING.load(Ordering::SeqCst) {
        return;
    }
    let (attempt, delay) = {
        let mut state = runtime().lock().unwrap();
        if state.generation != generation || state.restart_pending {
            return;
        }
        let attempt = state.attempts.saturating_add(1);
        let delay = backoff_delay(attempt);
        state.attempts = attempt;
        state.restart_pending = true;
        (attempt, delay)
    };
    log(&format!(
        "dsh {reason}; restarting in {delay}ms (attempt {attempt})"
    ));
    show_reconnect(handle, config, generation, attempt, delay);
    let timer_handle = handle.clone();
    let timer_config = config.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(delay));
        if QUITTING.load(Ordering::SeqCst) {
            return;
        }
        let next_generation = {
            let mut state = runtime().lock().unwrap();
            if state.generation != generation || !state.restart_pending || state.child.is_some() {
                return;
            }
            state.restart_pending = false;
            state.generation = state.generation.wrapping_add(1);
            state.generation
        };
        launch_generation(timer_handle, timer_config, next_generation);
    });
}

fn truncate_text(text: &str, max: usize) -> String {
    let mut chars = text.chars();
    let taken: String = chars.by_ref().take(max).collect();
    if chars.next().is_some() {
        format!("{taken}…")
    } else {
        taken
    }
}

fn dialog_result(
    handle: &AppHandle,
    title: &str,
    message: &str,
    kind: MessageDialogKind,
    buttons: MessageDialogButtons,
) -> MessageDialogResult {
    let mut builder = handle
        .dialog()
        .message(message)
        .title(title)
        .kind(kind)
        .buttons(buttons);
    if let Some(window) = handle.get_webview_window(MAIN_WINDOW) {
        builder = builder.parent(&window);
    }
    builder.blocking_show_with_result()
}

fn show_info(handle: &AppHandle, title: &str, message: &str, kind: MessageDialogKind) {
    let _ = dialog_result(handle, title, message, kind, MessageDialogButtons::Ok);
}

fn node_summary(probe: &Probe, known_good: &KnownGood) -> String {
    let current = probe
        .node_version
        .as_ref()
        .map(ToString::to_string)
        .unwrap_or_else(|| "未检测到".to_string());
    match known_good.node.as_deref() {
        Some(requirement) => format!("当前 Node {current}；DSH 要求 {requirement}"),
        None => format!("当前 Node {current}；随包元数据未声明 Node 要求"),
    }
}

fn setup_status_summary(compatibility: &Compatibility) -> String {
    match compatibility {
        Compatibility::Supported(version) => format!("当前 DSH {version} 已通过检查"),
        Compatibility::Unsupported(version) => format!("当前 DSH {version} 不在支持范围内"),
        Compatibility::Broken(reason) => {
            format!(
                "已找到 dsh 命令，但无法读取版本：{}",
                truncate_text(reason, 400)
            )
        }
        Compatibility::Missing => "未检测到 dsh 命令".to_string(),
    }
}

fn blocked_hint(compatibility: &Compatibility, support_range: &str) -> String {
    match compatibility {
        Compatibility::Supported(_) => String::new(),
        Compatibility::Unsupported(version) => format!(
            "DSH {version} 不在支持范围 {support_range} 内。请在托盘菜单选择「重新检测并启动」。"
        ),
        Compatibility::Broken(reason) => {
            format!("无法读取 DSH 版本：{}", truncate_text(reason, 180))
        }
        Compatibility::Missing => {
            "未检测到 DSH。请先安装 Node 与 DSH，再从托盘菜单选择「重新检测并启动」。".to_string()
        }
    }
}

fn manual_install_note(
    probe: &Probe,
    known_good: &KnownGood,
    support_range: &str,
) -> Option<String> {
    let target = dsh_setup::recommended_target(known_good, support_range).ok()?;
    let prefix = probe.prefix.as_ref()?;
    Some(format!(
        "修正后可在终端运行：\n  npm install -g --prefix \"{}\" @deepseek-ai/dsh@{target}",
        prefix.display()
    ))
}

fn blocked_by_running_host(handle: &AppHandle, action: &str) -> bool {
    let others = host::find_other_hosts();
    if others.is_empty() {
        return false;
    }
    let label = ports_label(&others);
    log(&format!(
        "another dsh host appeared on port(s) {label}; cancelling {action}"
    ));
    let message = format!(
        "检测到另一个 dsh Host 正在运行（端口 {label}）。为避免影响它和共享的 DSH home，已取消{action}。\n\n请先关闭该 Host，再从托盘菜单选择「重新检测并启动」。"
    );
    show_info(
        handle,
        "DSH 设置已取消",
        &message,
        MessageDialogKind::Warning,
    );
    splash_hint(
        handle,
        &format!("检测到另一个 dsh 正在运行，已取消{action}"),
    );
    true
}

/// Check the installed DSH against the shipped range. A compatible version is
/// accepted as-is: only an out-of-range, missing, or broken toolchain gets a
/// dialog. A one-click install rewrites only the npm package and its `dsh`
/// launcher shims; the DSH home and the user's web profile are never touched.
fn ensure_supported_dsh(
    handle: &AppHandle,
    home: &Path,
    known_good: &KnownGood,
    support_range: &str,
    log_dir: &Path,
    generation: u64,
) -> Option<Probe> {
    let mut probe = dsh_setup::probe(home);
    if !generation_is_current(generation) {
        return None;
    }
    let compatibility = match dsh_setup::classify(&probe, support_range) {
        Ok(compatibility) => compatibility,
        Err(err) => {
            let message = format!("无法读取 DSH 兼容信息：{err}");
            log(&message);
            splash_hint(handle, "DSH 兼容信息无效");
            show_info(
                handle,
                "DSH 兼容检查失败",
                &message,
                MessageDialogKind::Error,
            );
            return None;
        }
    };
    if let Compatibility::Supported(version) = &compatibility {
        log(&format!(
            "dsh {version} detected; supported range {support_range} (recommended {})",
            known_good.dsh
        ));
        if version.to_string() != known_good.dsh {
            log(&format!(
                "dsh {version} is supported by {support_range}; keeping it (recommended baseline {})",
                known_good.dsh
            ));
        }
        return Some(probe);
    }

    let Some(_setup) = dsh_setup::begin_setup() else {
        log("dsh setup already active; aborting this launch");
        if generation_is_current(generation) {
            splash_hint(handle, "另一个 DSH 设置操作正在进行，请稍候");
        }
        return None;
    };
    if !generation_is_current(generation) {
        return None;
    }
    show_main_window(handle);

    let plan_result = match &compatibility {
        Compatibility::Unsupported(_) | Compatibility::Broken(_) => {
            Some(dsh_setup::plan_install(&probe, known_good, support_range))
        }
        _ => None,
    };
    let lowering = match (&compatibility, &plan_result) {
        (Compatibility::Unsupported(current), Some(Ok(plan))) => current > &plan.target,
        _ => false,
    };
    let install_label = match &plan_result {
        Some(Ok(plan)) => {
            if matches!(&compatibility, Compatibility::Broken(_)) {
                Some(format!("重新安装 DSH {}", plan.target))
            } else if lowering {
                Some(format!("降级到 DSH {}", plan.target))
            } else {
                Some(format!("安装 DSH {}", plan.target))
            }
        }
        _ => None,
    };
    let recommended = dsh_setup::recommended_target(known_good, support_range)
        .map(|version| version.to_string())
        .unwrap_or_else(|_| known_good.dsh.clone());
    let node_line = node_summary(&probe, known_good);
    let plan_error = match &plan_result {
        Some(Err(reason)) => Some(reason.as_str()),
        _ => None,
    };

    let (title, kind, message) = match &compatibility {
        Compatibility::Unsupported(version) => {
            let mut text = format!(
                "当前 DSH {version} 不在 AuraFolio 支持范围 {support_range} 内。\n\n推荐基线：{recommended}\n{node_line}"
            );
            if lowering {
                text.push_str("\n\n注意：推荐基线低于当前版本，下面的安装会降级 DSH。");
            }
            if let Some(plan) = plan_result.as_ref().and_then(|result| result.as_ref().ok()) {
                text.push_str(&format!(
                    "\n\n一键安装会借助现有 Node，把 DSH 写入现有 npm 前缀 {}，并重建 dsh 启动脚本。\n它不会下载 Node，也不会改动你的 DSH home、web profile、会话、凭据、pstack 或模型设置；安装前会备份，失败时回滚。需要联网。",
                    plan.context.toolchain.prefix.display()
                ));
            } else if let Some(reason) = plan_error {
                text.push_str(&format!("\n\n无法一键安装：{reason}"));
                if let Some(note) = manual_install_note(&probe, known_good, support_range) {
                    text.push_str(&format!(
                        "\n\n{note}\n完成后从托盘菜单选择「重新检测并启动」。"
                    ));
                } else {
                    text.push_str("\n\n请修正后从托盘菜单选择「重新检测并启动」。");
                }
            }
            ("DSH 版本不受支持", MessageDialogKind::Warning, text)
        }
        Compatibility::Broken(reason) => {
            let mut text = format!(
                "已找到 dsh 命令，但无法读取版本：{}\n\n支持范围：{support_range}\n推荐基线：{recommended}\n{node_line}",
                truncate_text(reason, 700)
            );
            if let Some(plan) = plan_result.as_ref().and_then(|result| result.as_ref().ok()) {
                text.push_str(&format!(
                    "\n\n点击下方按钮会借助现有 Node，重新安装 DSH {} 到现有 npm 前缀 {}，并重建 dsh 启动脚本。\n它不会下载 Node，也不会改动你的 DSH home、web profile、会话、凭据、pstack 或模型设置；安装前会备份，失败时回滚。需要联网。",
                    plan.target,
                    plan.context.toolchain.prefix.display()
                ));
            } else if let Some(reason) = plan_error {
                text.push_str(&format!("\n\n无法一键安装：{reason}"));
                if let Some(note) = manual_install_note(&probe, known_good, support_range) {
                    text.push_str(&format!(
                        "\n\n{note}\n完成后从托盘菜单选择「重新检测并启动」。"
                    ));
                } else {
                    text.push_str("\n\n请修正后从托盘菜单选择「重新检测并启动」。");
                }
            }
            ("DSH 版本检查失败", MessageDialogKind::Warning, text)
        }
        Compatibility::Missing => {
            let mut text = format!(
                "AuraFolio 不随包提供 Node 或 DSH，因此当前无法启动。\n\n支持范围：{support_range}\n推荐基线：{recommended}\n{node_line}"
            );
            if let Ok(target) = dsh_setup::recommended_target(known_good, support_range) {
                text.push_str(&format!(
                    "\n\n安装满足要求的 Node 后，可在终端运行：\n  npm install -g @deepseek-ai/dsh@{target}"
                ));
            }
            text.push_str(
                "\n\n安装后从托盘菜单选择「重新检测并启动」。AuraFolio 会沿用你的 DSH home（默认 ~/.dsh）与现有 web profile，继续共用会话、凭据与模型设置，不会建立独立 profile。",
            );
            ("需要先安装 DSH", MessageDialogKind::Info, text)
        }
        Compatibility::Supported(_) => unreachable!("supported DSH returns above"),
    };

    let buttons = match &install_label {
        Some(label) => MessageDialogButtons::OkCancelCustom(label.clone(), "稍后".to_string()),
        None => MessageDialogButtons::Ok,
    };
    let result = dialog_result(handle, title, &message, kind, buttons);
    let install_requested = matches!(
        (&result, &install_label),
        (MessageDialogResult::Custom(label), Some(expected)) if label == expected
    );
    if !install_requested {
        let hint = blocked_hint(&compatibility, support_range);
        log(&format!("dsh setup not started: {hint}"));
        splash_hint(handle, &hint);
        return None;
    }
    let Some(Ok(plan)) = plan_result else {
        return None;
    };
    if !generation_is_current(generation) {
        return None;
    }
    if blocked_by_running_host(handle, "安装 DSH") {
        return None;
    }
    if !generation_is_current(generation) {
        return None;
    }

    log(&format!(
        "dsh install requested: {} -> {} in {}",
        plan.context.current_package_version,
        plan.target,
        plan.context.toolchain.prefix.display()
    ));
    splash_hint(handle, &format!("正在安装 DSH {}…", plan.target));
    match dsh_setup::install_dsh(&plan.context, known_good, support_range, log_dir) {
        Ok(outcome) => {
            log(&format!("dsh install completed: {}", outcome.version));
            splash_hint(handle, "正在重新检查 DSH…");
            probe = dsh_setup::probe(home);
            if !generation_is_current(generation) {
                return None;
            }
            let compatibility = match dsh_setup::classify(&probe, support_range) {
                Ok(compatibility) => compatibility,
                Err(err) => {
                    let message = format!("无法读取安装后的 DSH 兼容信息：{err}");
                    log(&message);
                    show_info(
                        handle,
                        "安装后检查未通过",
                        &message,
                        MessageDialogKind::Error,
                    );
                    splash_hint(handle, "安装后无法检查 DSH 版本");
                    return None;
                }
            };
            if let Compatibility::Supported(version) = &compatibility {
                log(&format!("dsh install verified: {version}"));
                return Some(probe);
            }
            let message = format!(
                "DSH {} 已安装，但重新检查仍未通过。\n\n{}\n\n支持范围：{support_range}\n\n请查看启动器日志；修正后可从托盘菜单选择「重新检测并启动」。",
                outcome.version,
                setup_status_summary(&compatibility)
            );
            log(&format!(
                "dsh install verification failed after install: {}",
                setup_status_summary(&compatibility)
            ));
            show_info(
                handle,
                "安装后检查未通过",
                &message,
                MessageDialogKind::Error,
            );
            splash_hint(handle, &blocked_hint(&compatibility, support_range));
            None
        }
        Err(err) => {
            log(&format!("dsh install failed: {err}"));
            let message = format!(
                "安装 DSH {} 失败。\n\n{}\n\n启动器日志与安装日志已保留。",
                plan.target,
                truncate_text(&err.to_string(), 1600)
            );
            show_info(handle, "DSH 安装失败", &message, MessageDialogKind::Error);
            splash_hint(
                handle,
                &format!("DSH 安装失败 — {}", truncate_text(&err.message, 180)),
            );
            None
        }
    }
}

/// Called while the caller holds a `SetupGuard`. It explains the bootstrap
/// failure, offers pnpm only when the command is genuinely absent, and verifies
/// that pnpm becomes runnable before returning true.
fn handle_pnpm_install(
    handle: &AppHandle,
    probe: &Probe,
    known_good: &KnownGood,
    pnpm: &dsh_setup::PnpmProbe,
    bootstrap_detail: &str,
    log_dir: &Path,
    generation: u64,
) -> bool {
    show_main_window(handle);
    let detail = truncate_text(bootstrap_detail, 700);
    if !pnpm.missing() {
        let error = pnpm
            .error
            .clone()
            .unwrap_or_else(|| "pnpm --version 没有返回版本".to_string());
        let message = format!(
            "DSH 插件安装失败：{detail}\n\n同时检测到 pnpm 命令，但它无法正常运行：{}\n\n无法用一键安装修复 PATH 上更早的 pnpm。请手动修复或重新安装 pnpm，然后从托盘菜单选择「重新检测并启动」。",
            truncate_text(&error, 700)
        );
        show_info(handle, "pnpm 无法运行", &message, MessageDialogKind::Error);
        splash_hint(handle, "pnpm 无法运行，请修复后重新检测并启动");
        return false;
    }

    let (toolchain, target) = match dsh_setup::plan_pnpm(probe, known_good) {
        Ok(value) => value,
        Err(reason) => {
            let message = format!(
                "DSH 插件安装失败：{detail}\n\nDSH 的插件管理需要 pnpm，但 PATH 上没有找到 pnpm，而且当前无法自动安装：{reason}\n\n请安装 pnpm 后，从托盘菜单选择「重新检测并启动」。"
            );
            show_info(
                handle,
                "需要安装 pnpm",
                &message,
                MessageDialogKind::Warning,
            );
            splash_hint(
                handle,
                "启动需要 pnpm，安装后从托盘菜单选择「重新检测并启动」",
            );
            return false;
        }
    };
    let install_label = format!("安装 pnpm {target}");
    let message = format!(
        "DSH 插件安装失败：{detail}\n\nDSH 的插件管理需要 pnpm，但 PATH 上没有找到 pnpm。\n\n推荐版本：{target}\n安装位置：现有 DSH npm 前缀 {}\n{}\n\n一键安装只新增 pnpm 包与 pnpm 启动脚本，不会下载 Node，也不会改动 DSH home、web profile、会话或设置；需要联网。",
        toolchain.prefix.display(),
        node_summary(probe, known_good)
    );
    let result = dialog_result(
        handle,
        "需要安装 pnpm",
        &message,
        MessageDialogKind::Warning,
        MessageDialogButtons::OkCancelCustom(install_label.clone(), "稍后".to_string()),
    );
    let accepted = matches!(result, MessageDialogResult::Custom(label) if label == install_label);
    if !accepted {
        log("pnpm setup declined");
        splash_hint(
            handle,
            "启动需要 pnpm。安装后从托盘菜单选择「重新检测并启动」",
        );
        return false;
    }
    if !generation_is_current(generation) {
        return false;
    }
    if blocked_by_running_host(handle, "安装 pnpm") {
        return false;
    }
    if !generation_is_current(generation) {
        return false;
    }

    log(&format!("pnpm install requested: {target}"));
    splash_hint(handle, &format!("正在安装 pnpm {target}…"));
    match dsh_setup::install_pnpm(&toolchain, &target, known_good.node.as_deref(), log_dir) {
        Ok(outcome) => {
            log(&format!("pnpm install completed: {}", outcome.version));
            splash_hint(handle, "正在检查 pnpm…");
            let after = dsh_setup::probe_pnpm();
            if after.available() {
                crate::log(&format!(
                    "pnpm {} is available after install",
                    after
                        .version
                        .as_ref()
                        .map(ToString::to_string)
                        .unwrap_or_default()
                ));
                true
            } else {
                let reason = after
                    .error
                    .unwrap_or_else(|| "pnpm --version 没有返回版本".to_string());
                let message = format!(
                    "pnpm {} 已安装，但重新检测仍无法运行：{}\n\n请检查 PATH 与启动器日志，然后从托盘菜单选择「重新检测并启动」。",
                    outcome.version,
                    truncate_text(&reason, 800)
                );
                show_info(
                    handle,
                    "pnpm 安装后检查未通过",
                    &message,
                    MessageDialogKind::Error,
                );
                splash_hint(handle, "pnpm 已安装但无法运行，请检查后重新检测并启动");
                false
            }
        }
        Err(err) => {
            log(&format!("pnpm install failed: {err}"));
            let message = format!(
                "安装 pnpm {target} 失败。\n\n{}\n\n启动器日志与安装日志已保留。",
                truncate_text(&err.to_string(), 1600)
            );
            show_info(handle, "pnpm 安装失败", &message, MessageDialogKind::Error);
            splash_hint(
                handle,
                &format!("pnpm 安装失败 — {}", truncate_text(&err.message, 180)),
            );
            false
        }
    }
}

fn run_launch(handle: AppHandle, config: LaunchConfig, generation: u64) {
    if let Some(pid) = host::cleanup_stale() {
        log(&format!("reaped stale dsh pid {pid}"));
    }
    if !generation_is_current(generation) {
        return;
    }
    let others = host::find_other_hosts();
    if !generation_is_current(generation) {
        return;
    }
    if !others.is_empty() {
        let label = ports_label(&others);
        log(&format!(
            "another dsh host is running on port(s) {label}; not starting a second one"
        ));
        show_busy(&handle, &config, &others, generation);
        return;
    }
    let Some(packages_dir) = bootstrap::resolve_packages_dir(&config.resource_dir) else {
        let message = "找不到插件目录（resources/packages），无法启动";
        if generation_is_current(generation) {
            log(message);
            splash_hint(&handle, message);
            show_info(
                &handle,
                "AuraFolio 配置错误",
                message,
                MessageDialogKind::Error,
            );
        }
        return;
    };
    let known_good = match dsh_setup::load_known_good(&config.resource_dir) {
        Ok(known_good) => known_good,
        Err(err) => {
            if generation_is_current(generation) {
                let message = format!("无法读取随包 known-good.json：{err}");
                log(&message);
                splash_hint(&handle, &message);
                show_info(
                    &handle,
                    "AuraFolio 配置错误",
                    &message,
                    MessageDialogKind::Error,
                );
            }
            return;
        }
    };
    let support_range = match dsh_setup::support_range(&packages_dir) {
        Ok(support_range) => support_range,
        Err(err) => {
            if generation_is_current(generation) {
                let message = format!("无法读取随包支持的 DSH 区间：{err}");
                log(&message);
                splash_hint(&handle, &message);
                show_info(
                    &handle,
                    "AuraFolio 配置错误",
                    &message,
                    MessageDialogKind::Error,
                );
            }
            return;
        }
    };
    log(&format!("dsh home: {}", config.home.display()));
    splash_hint(&handle, "正在检查 DSH…");
    if !generation_is_current(generation) {
        return;
    }
    let setup_log_dir = config.app_data.join("setup-logs");
    let Some(probe) = ensure_supported_dsh(
        &handle,
        &config.home,
        &known_good,
        &support_range,
        &setup_log_dir,
        generation,
    ) else {
        return;
    };
    let expected_version = known_good.dsh.clone();
    if !generation_is_current(generation) {
        return;
    }
    splash_hint(&handle, "正在检查插件…");
    if !generation_is_current(generation) {
        return;
    }

    let extra_files = [
        config.resource_dir.join("extra-plugins.json"),
        config.app_data.join("extra-plugins.json"),
    ];
    let mut bootstrap_result =
        bootstrap::bootstrap(&config.home, &packages_dir, &expected_version, &extra_files);
    let mut setup_guard: Option<dsh_setup::SetupGuard> = None;
    let bootstrap_step = bootstrap_result.as_ref().err().map(|err| err.step);
    let bootstrap_detail = bootstrap_result
        .as_ref()
        .err()
        .map(|err| err.detail.clone())
        .unwrap_or_default();
    if bootstrap_step == Some("install") {
        let pnpm = dsh_setup::probe_pnpm();
        if !pnpm.available() {
            if let Some(guard) = dsh_setup::begin_setup() {
                setup_guard = Some(guard);
                if !generation_is_current(generation) {
                    return;
                }
                if !handle_pnpm_install(
                    &handle,
                    &probe,
                    &known_good,
                    &pnpm,
                    &bootstrap_detail,
                    &setup_log_dir,
                    generation,
                ) {
                    return;
                }
                bootstrap_result = bootstrap::bootstrap(
                    &config.home,
                    &packages_dir,
                    &expected_version,
                    &extra_files,
                );
            } else {
                log("pnpm setup not started: another DSH setup is active");
            }
        }
    }
    drop(setup_guard);
    let report = match bootstrap_result {
        Ok(report) => report,
        Err(err) => {
            if generation_is_current(generation) {
                log(&format!("bootstrap failed: {err}"));
                let message = format!("启动失败 — {}", truncate_text(&err.to_string(), 1200));
                splash_hint(&handle, &message);
                show_info(&handle, "DSH 启动失败", &message, MessageDialogKind::Error);
            }
            return;
        }
    };
    if !generation_is_current(generation) {
        return;
    }
    if !report.linked.is_empty() {
        log(&format!("linked packages: {}", report.linked.join(", ")));
    }
    if !report.extra_plugins.is_empty() {
        log(&format!(
            "extra plugins: {}",
            report.extra_plugins.join(", ")
        ));
    }
    log(&format!("packages: {}", report.packages_dir.display()));
    if report.created_profile {
        log("initialized profile on first run");
    }
    if !report.dsh_version.is_empty() && report.dsh_version != report.expected_version {
        log(&format!(
            "dsh {} (known-good {})",
            report.dsh_version, report.expected_version
        ));
    }
    splash_hint(&handle, "正在启动 dsh…");
    if !generation_is_current(generation) {
        return;
    }

    let mut child = match Command::new("cmd")
        .args([
            "/C",
            "dsh",
            "--profile",
            bootstrap::PROFILE,
            "--no-open",
            "--port",
            "0",
        ])
        .env("DSH_HOME", &report.home)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(err) => {
            if generation_is_current(generation) {
                log(&format!("spawn failed: {err}"));
                splash_hint(&handle, &format!("无法启动 dsh：{err}"));
            }
            return;
        }
    };

    // The Host logs through stderr. In the windowed release build there is no
    // console, so mirror Electron and keep those diagnostics in launcher.log.
    if let Some(stderr) = child.stderr.take() {
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let line = line.trim_end();
                if line.is_empty() {
                    continue;
                }
                let capped: String = line.chars().take(400).collect();
                log(&format!("dsh: {capped}"));
            }
        });
    }

    let Some(stdout) = child.stdout.take() else {
        stop_tree(child);
        if generation_is_current(generation) {
            log("dsh stdout pipe unavailable");
            splash_hint(&handle, "无法读取 dsh 的启动输出");
        }
        return;
    };
    {
        let mut state = runtime().lock().unwrap();
        if state.generation != generation {
            drop(state);
            stop_tree(child);
            return;
        }
        let pid = child.id();
        state.child = Some(AgentProcess { child });
        host::write_current(pid);
    }
    let monitor_handle = handle.clone();
    let monitor_config = config.clone();
    thread::spawn(move || monitor_host(monitor_handle, monitor_config, generation));

    let mut reader = BufReader::new(stdout);
    let mut found: Option<String> = None;
    for line in (&mut reader).lines().map_while(Result::ok) {
        if !generation_is_current(generation) {
            return;
        }
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("dsh web: ") {
            let url = rest.trim();
            if url.starts_with("http://") || url.starts_with("https://") {
                found = Some(url.to_string());
                break;
            }
        }
    }

    if !generation_is_current(generation) {
        return;
    }
    let Some(url) = found else {
        log("dsh did not print a startup URL");
        recover_host(&handle, &config, generation, "did not print a startup URL");
        return;
    };
    // Keep reading the pipe after the startup URL: closing it while dsh still
    // logs would make the Host hit a broken pipe. The URL line can carry the
    // startup token, so later lines are drained without being logged.
    thread::spawn(move || for _ in reader.lines().map_while(Result::ok) {});
    let Ok(parsed) = url.parse::<Url>() else {
        log("dsh printed a URL that does not parse");
        recover_host(
            &handle,
            &config,
            generation,
            "printed an unparseable startup URL",
        );
        return;
    };
    let origin = parsed.origin().ascii_serialization();
    if origin == "null" {
        log("dsh printed a URL without a usable origin");
        recover_host(
            &handle,
            &config,
            generation,
            "printed a URL without a usable origin",
        );
        return;
    }
    let endpoint = loopback_host_endpoint(&parsed);
    if endpoint.is_none() {
        log("dsh startup URL is not loopback; phone remote unavailable");
    }
    let origin_slot = config.bridge_origin.clone();
    {
        let mut state = runtime().lock().unwrap();
        if state.generation != generation || state.restart_pending || state.child.is_none() {
            return;
        }
        state.attempts = 0;
        *origin_slot.lock().unwrap() = Some(origin.clone());
        if let Some((port, token)) = endpoint {
            config.remote.set_host(port, token, generation);
        }
    }
    log("dsh ready; opening window");

    let navigation_handle = handle.clone();
    let expected_origin = origin;
    let cache_cleanup = config.cache_cleanup.clone();
    thread::spawn(move || {
        if !cache_cleanup.wait(webview_cache::CACHE_NAVIGATION_WAIT) {
            log("webview cache cleanup did not finish; opening the host anyway");
        }
        let nav_handle = navigation_handle.clone();
        let _ = navigation_handle.run_on_main_thread(move || {
            if !generation_is_current(generation) {
                return;
            }
            if origin_slot.lock().unwrap().as_deref() != Some(expected_origin.as_str()) {
                return;
            }
            if let Some(window) = nav_handle.get_webview_window(MAIN_WINDOW) {
                if let Err(err) = window.navigate(parsed) {
                    log(&format!("navigate failed: {err}"));
                }
            }
        });
    });

    // The page loads first so its status poll reports the resumed connection
    // instead of an idle flash. The service re-checks the saved preference and
    // the generation before starting anything.
    let auto_remote = config.remote.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(1_500));
        if QUITTING.load(Ordering::SeqCst) || !generation_is_current(generation) {
            return;
        }
        auto_remote.auto_resume();
    });
}

fn main() {
    tauri::Builder::default()
        // Register first: the plugin has to hand a second launch to this instance
        // before any other setup runs.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            log("second instance launched; focusing the existing window");
            show_main_window(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
        // Non-Windows uses this plugin's manager. Windows calls auto-launch
        // directly with CurrentUser mode; see autostart.rs.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let handle = app.handle().clone();
            let resource_dir = app
                .path()
                .resource_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let app_data = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let app_home = app_data.join("dsh-home");
            logging::init(&app_data);
            // Import the Electron profile before anything reads window state,
            // settings, remote state, unread markers or extra plugins.
            migration::migrate(&app_data);
            updater::cleanup_update_dirs(&handle, "startup");
            init_deep_links(&handle);
            window_state::init(app_data.clone());
            let saved_window = window_state::load(&app_data);
            log(&format!(
                "starting AuraFolio Tauri v{}",
                env!("CARGO_PKG_VERSION")
            ));
            let legacy_home = app_data
                .parent()
                .map(|parent| parent.join("AuraFolio").join("dsh-home"));
            let home = bootstrap::resolve_home(
                &app_home,
                legacy_home.as_deref(),
                host::find_other_hosts().is_empty(),
            );
            // host.json lives with the app's own data, not the shared DSH home.
            host::init(&app_data);
            let remote = RemoteService::new(home.clone(), app_data.clone(), resource_dir.clone());
            let _ = REMOTE.set(remote.clone());
            let bridge = bridge::Bridge::prepare(home.clone(), app_data.clone(), remote.clone())?;
            let bridge_origin = bridge.origin_handle();

            // The first successful page load is the local splash; remember its URL
            // so the tray's restart can navigate back to it.
            let splash_url = Arc::new(Mutex::new(None));
            let splash_capture = splash_url.clone();
            let mut builder =
                WebviewWindowBuilder::new(app, MAIN_WINDOW, WebviewUrl::App("index.html".into()))
                    .title("AuraFolio")
                    .inner_size(saved_window.width, saved_window.height)
                    .min_inner_size(960.0, 640.0)
                    // Marks the page as the desktop surface before its own scripts run:
                    // the rail installs `window.__aurafBridge` only there, and the phone
                    // page must keep falling back to the proxy routes. The drainer lets
                    // the shell answer that queue over a token-guarded loopback port.
                    .initialization_script(bridge.initialization_script())
                    .on_page_load(move |_window, payload| {
                        if payload.event() != PageLoadEvent::Started {
                            return;
                        }
                        let url = payload.url();
                        if !(url.path().ends_with("index.html") || url.path() == "/") {
                            return;
                        }
                        let mut slot = splash_capture.lock().unwrap();
                        if slot.is_none() {
                            *slot = Some(url.clone());
                        }
                    });
            if let (Some(x), Some(y)) = (saved_window.x, saved_window.y) {
                builder = builder.position(x, y);
            }
            let window = builder.build()?;
            // A monitor may have been unplugged since the position was saved.
            window_state::ensure_visible(&window);
            // Windows may clamp an off-screen position while creating the window
            // (winit's position can be outside every monitor). Persist what the
            // window manager actually gave us so the next launch does not have to
            // correct the same bad file again.
            if let Some(state) = window_state::capture(&window) {
                window_state::record(state);
            }
            let cache_cleanup = Arc::new(webview_cache::CacheCleanup::new());
            webview_cache::schedule(&window, cache_cleanup.clone());
            bridge.attach(window);

            let config = LaunchConfig {
                home,
                resource_dir,
                app_data,
                splash_url,
                bridge_origin,
                remote,
                cache_cleanup,
            };
            if let Err(err) = setup_tray(app, config.clone()) {
                // A tray failure must not prevent the window from opening; this
                // mirrors Electron's "tray failed" log-only path.
                log(&format!("tray setup failed: {err}"));
            }
            start_agent(handle, config);
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != MAIN_WINDOW {
                return;
            }
            match event {
                WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                    if let Some(state) = window_state::capture(window) {
                        window_state::record(state);
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    if let Some(state) = window_state::capture(window) {
                        window_state::record(state);
                    }
                    window_state::flush();
                    if !QUITTING.load(Ordering::SeqCst) {
                        // Close means "hide to tray", as in the Electron launcher.
                        api.prevent_close();
                        if let Err(err) = window.hide() {
                            log(&format!("hide window to tray failed: {err}"));
                        } else {
                            log("window hidden to tray");
                        }
                    } else if updater::is_installing() {
                        // The updater owns the exit while the installer is being
                        // handed over. Do not let a close request exit the process
                        // before ShellExecuteW has launched the installer.
                        api.prevent_close();
                        log("window close ignored while an update installation is pending");
                    }
                }
                WindowEvent::Destroyed => window_state::flush(),
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building AuraFolio")
        .run(|app, event| match event {
            RunEvent::ExitRequested { api, .. } => {
                // Losing the last window is not how this app quits: the tray owns
                // the lifecycle. Programmatic exits (tray Quit) set QUITTING first.
                if (updater::is_installing() || !QUITTING.load(Ordering::SeqCst))
                    && app.get_webview_window(MAIN_WINDOW).is_some()
                {
                    api.prevent_exit();
                }
            }
            RunEvent::Exit => {
                // Covers exits that did not go through the tray (OS shutdown,
                // programmatic exit): never leave a dsh tree behind.
                window_state::flush();
                stop_all_agents();
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_menu_ids_map_to_actions() {
        assert_eq!(menu_action("show"), Some(MenuAction::ShowWindow));
        assert_eq!(menu_action("restart"), Some(MenuAction::RestartAgent));
        assert_eq!(menu_action("remote"), Some(MenuAction::ShowWindow));
        assert_eq!(menu_action("check-update"), Some(MenuAction::CheckUpdate));
        assert_eq!(menu_action("auto-start"), Some(MenuAction::ToggleAutoStart));
        assert_eq!(menu_action("quit"), Some(MenuAction::Quit));
        assert_eq!(menu_action("not-a-menu-item"), None);
    }

    #[test]
    fn retry_backoff_doubles_and_caps() {
        assert_eq!(backoff_delay(1), BACKOFF_BASE_MS);
        assert_eq!(backoff_delay(2), 2_000);
        assert_eq!(backoff_delay(3), 4_000);
        assert_eq!(backoff_delay(4), 8_000);
        assert_eq!(backoff_delay(5), 16_000);
        assert_eq!(backoff_delay(6), BACKOFF_MAX_MS);
        assert_eq!(backoff_delay(100), BACKOFF_MAX_MS);
    }

    #[test]
    fn phone_helper_accepts_loopback_host_urls_only() {
        let local = Url::parse("http://127.0.0.1:3080/?token=a%2Bb").unwrap();
        assert_eq!(
            loopback_host_endpoint(&local),
            Some((3080, "a+b".to_string()))
        );
        let named = Url::parse("http://localhost:4010/").unwrap();
        assert_eq!(loopback_host_endpoint(&named), Some((4010, String::new())));
        let v6 = Url::parse("http://[::1]:4020/?token=t").unwrap();
        assert_eq!(loopback_host_endpoint(&v6), Some((4020, "t".to_string())));
        let remote = Url::parse("http://192.168.1.9:3080/?token=secret").unwrap();
        assert_eq!(loopback_host_endpoint(&remote), None);
        let lan_named = Url::parse("http://dsh.lan:3080/?token=secret").unwrap();
        assert_eq!(loopback_host_endpoint(&lan_named), None);
    }
}
