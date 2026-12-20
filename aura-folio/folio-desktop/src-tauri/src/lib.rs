//! Folio desktop: a Tauri 2 launcher for the official DSH Web Host.
//!
//! React renders only the local startup/recovery surface. Once the official
//! Host is ready the same WebView is navigated to its loopback origin; Folio's
//! enhancements are ordinary DSH plugins loaded by that Host, never a second UI
//! or runtime built into this crate.

mod bootstrap;
mod bridge;
mod dsh_setup;
mod host;
mod ipv6;
mod launcher;
mod remote;
mod settings;
mod store;
mod updater;
mod window_chrome;
mod workspace;

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use launcher::{Launcher, LauncherView};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};

#[cfg(windows)]
pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static LOG_PATH: OnceLock<PathBuf> = OnceLock::new();

fn init_logging(app_data: &Path) -> PathBuf {
    let dir = app_data.join("logs");
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("folio-launcher.log");
    let _ = LOG_PATH.set(path.clone());
    if let Ok(meta) = std::fs::metadata(&path) {
        if meta.len() > 2 * 1024 * 1024 {
            let _ = std::fs::rename(&path, dir.join("folio-launcher.previous.log"));
        }
    }
    dir
}

/// Durable, intentionally tiny launcher log. Callers must never pass a Host URL,
/// startup token, bridge token or user message content to this function.
pub(crate) fn log(message: &str) {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|time| time.as_secs())
        .unwrap_or_default();
    eprintln!("[folio {stamp}] {message}");
    if let Some(path) = LOG_PATH.get() {
        use std::io::Write;
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
        {
            let clean: String = message.chars().take(1000).collect();
            let _ = writeln!(file, "[{stamp}] {clean}");
        }
    }
}

/// Windows APIs used by the official-CLI compatibility module to stop an npm
/// install it started. Normal launcher startup never calls that installation
/// path; it only probes and links plugins through the official CLI.
#[cfg(windows)]
pub(crate) fn kill_process_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    let mut command = std::process::Command::new("taskkill");
    command
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);
    let _ = command.status();
}

#[tauri::command]
fn launcher_status(state: State<'_, Arc<Launcher>>) -> LauncherView {
    state.view()
}

#[tauri::command]
fn launcher_shell_ready(state: State<'_, Arc<Launcher>>, url: String) -> Result<(), String> {
    state.shell_ready(&url)
}

#[tauri::command]
fn launcher_retry(state: State<'_, Arc<Launcher>>) -> Result<(), String> {
    state.retry()
}

#[tauri::command]
fn launcher_open_existing(state: State<'_, Arc<Launcher>>) -> Result<(), String> {
    state.open_existing()
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(launcher::WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Native tray entry for the Folio shell. The phone-remote controls live in
/// the Folio rail inside the official UI; this item only brings that window
/// forward. Update checks are manual, installed-build only and run a signed
/// Tauri updater flow with separate download and install confirmations.
fn setup_tray(app: &tauri::App, launcher: &Arc<Launcher>) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "显示 Folio", true, None::<&str>)?;
    let remote = MenuItem::with_id(app, "remote", "手机远程…", true, None::<&str>)?;
    let (update_label, update_enabled) = updater::tray_entry(updater::is_installed());
    let check_update = MenuItem::with_id(
        app,
        "check-update",
        update_label,
        update_enabled,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "退出 Folio", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &remote, &check_update, &separator, &quit])?;
    let update_launcher = launcher.clone();
    let mut builder = TrayIconBuilder::with_id("folio")
        .tooltip("Folio")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "show" | "remote" => show_main_window(app),
            "check-update" => {
                if updater::is_installing() {
                    log("tray: update check ignored while an install is active");
                } else {
                    updater::check_for_updates(app.clone(), update_launcher.clone());
                }
            }
            "quit" => {
                if let Some(state) = app.try_state::<Arc<Launcher>>() {
                    state.shutdown();
                }
                app.exit(0);
            }
            other => log(&format!("unknown tray menu id: {other}")),
        })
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
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    log("tray ready: show, phone remote, manual signed updates, quit");
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let app_data = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("folio-launcher"));
            let resource_dir = app.path().resource_dir()?;
            let log_dir = init_logging(&app_data);
            let home = launcher::choose_home(&app_data);
            log(&format!(
                "starting Folio {}; log directory set",
                env!("CARGO_PKG_VERSION")
            ));
            log(&format!(
                "app data: {}; resources: {}",
                app_data.display(),
                resource_dir.display()
            ));

            let remote =
                remote::RemoteService::new(home.clone(), app_data.clone(), resource_dir.clone());
            let bridge = bridge::Bridge::prepare(home.clone(), app_data.clone(), remote.clone())
                .map_err(|err| format!("could not start the narrow Folio desktop bridge: {err}"))?;
            let initialization_script = format!(
                "{}\n{}",
                bridge.initialization_script(),
                window_chrome::initialization_script()
            );
            let window = WebviewWindowBuilder::new(
                app,
                launcher::WINDOW,
                WebviewUrl::App("index.html".into()),
            )
            .title("Folio")
            .inner_size(1280.0, 820.0)
            .min_inner_size(920.0, 640.0)
            .center()
            // Folio has always been frameless. Both the local React shell
            // and the official Host document carry the three custom
            // controls; the Host header stays draggable by its own blank
            // areas. Keep native edge resizing and maximized work areas.
            .decorations(false)
            .shadow(false)
            .initialization_script(&initialization_script)
            .build()?;
            bridge.attach(window);
            let launcher = Arc::new(Launcher::new(
                app.handle().clone(),
                &bridge,
                app_data,
                resource_dir,
                home,
                remote,
            ));
            app.manage(launcher.clone());
            updater::cleanup_update_dirs(app.handle(), "startup");
            setup_tray(app, &launcher)?;
            let _ = log_dir;
            launcher.start();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            launcher_status,
            launcher_shell_ready,
            launcher_retry,
            launcher_open_existing
        ])
        .build(tauri::generate_context!())
        .expect("could not build the Folio launcher");

    app.run(|app, event| {
        if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
            if let Some(launcher) = app.try_state::<Arc<Launcher>>() {
                launcher.shutdown();
            }
        }
    });
}
