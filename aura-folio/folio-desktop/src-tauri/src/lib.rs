//! Folio desktop: a Tauri 2 launcher for the official DSH Web Host.
//!
//! React renders the local startup/recovery surface and Folio's own update
//! window. Once the official Host is ready the main WebView is navigated to its
//! loopback origin; Folio's enhancements there are ordinary DSH plugins loaded
//! by that Host, never a second UI or runtime built into this crate.

mod anchored;
mod autostart;
mod bootstrap;
mod bridge;
mod close_prompt;
mod dafeiyu;
mod diagnostics;
mod download_progress;
mod dsh_setup;
mod dsh_upgrade;
mod external_links;
mod host;
mod host_memory;
mod ipv6;
mod launcher;
mod owned_process;
mod profile_defaults;
mod profile_migration;
mod remote;
mod settings;
mod store;
mod test_harness;
mod update_badge;
mod update_window;
mod updater;
mod window_chrome;
mod workspace;

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use launcher::{Launcher, LauncherView};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

use settings::Preferences;

// Passed to shared call sites of `OwnedChild::spawn`, which ignores it off Windows.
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
fn launcher_start_upgrade(state: State<'_, Arc<Launcher>>) -> Result<(), String> {
    state.begin_upgrade()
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
fn setup_tray(
    app: &tauri::App,
    launcher: &Arc<Launcher>,
    preferences: &Arc<Preferences>,
    log_dir: &Path,
) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "显示 Folio", true, None::<&str>)?;
    let pet_enabled = app
        .try_state::<Arc<dafeiyu::Dafeiyu>>()
        .map(|pet| pet.enabled())
        .unwrap_or(true);
    let show_dafeiyu = CheckMenuItem::with_id(
        app,
        "show-dafeiyu",
        "显示大肥鱼（桌宠开关）",
        true,
        pet_enabled,
        None::<&str>,
    )?;
    if let Some(pet) = app.try_state::<Arc<dafeiyu::Dafeiyu>>() {
        pet.attach_tray_item(show_dafeiyu.clone());
    }
    let pet_toggle_item = show_dafeiyu.clone();
    #[cfg(feature = "folio-test-harness")]
    let tray_test_item = show_dafeiyu.clone();
    let remote = MenuItem::with_id(app, "remote", "手机远程…", true, None::<&str>)?;
    let startup_available = autostart::available();
    let startup_checked = startup_available
        && std::env::current_exe()
            .map(|exe| autostart::is_enabled(&exe))
            .unwrap_or(false);
    let auto_start = CheckMenuItem::with_id(
        app,
        "auto-start",
        if startup_available {
            "开机自动启动"
        } else {
            "开机自动启动（仅安装版）"
        },
        startup_available,
        startup_checked,
        None::<&str>,
    )?;
    let reask_close =
        MenuItem::with_id(app, "reask-close", "关闭窗口时重新询问", true, None::<&str>)?;
    let diagnostics = MenuItem::with_id(app, "diagnostics", "打开诊断日志…", true, None::<&str>)?;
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
    let menu = Menu::with_items(
        app,
        &[
            &show,
            &show_dafeiyu,
            &remote,
            &auto_start,
            &reask_close,
            &diagnostics,
            &separator,
            &check_update,
            &quit,
        ],
    )?;
    let update_launcher = launcher.clone();
    let tray_preferences = preferences.clone();
    let tray_log_dir = log_dir.to_path_buf();
    let mut builder = TrayIconBuilder::with_id("folio")
        .tooltip("Folio")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "show" | "remote" => show_main_window(app),
            "show-dafeiyu" => dafeiyu::toggle_from_tray(app, &pet_toggle_item),
            "auto-start" => toggle_auto_start(app, &auto_start, &tray_preferences),
            "reask-close" => match close_prompt::reset_choice(&tray_preferences) {
                Ok(()) => {
                    let _ = app
                        .dialog()
                        .message("以后关闭窗口时会重新询问。")
                        .title("Folio")
                        .kind(tauri_plugin_dialog::MessageDialogKind::Info)
                        .buttons(tauri_plugin_dialog::MessageDialogButtons::Ok)
                        .show(|_| {});
                }
                Err(error) => show_tray_error(
                    app,
                    "无法恢复关窗询问",
                    &format!("设置没有改动，请稍后再试。\n\n{error}"),
                ),
            },
            "diagnostics" => {
                if let Err(error) = open::that(&tray_log_dir) {
                    show_tray_error(
                        app,
                        "无法打开诊断日志",
                        &format!(
                            "请手动查看日志目录：\n{}\n\n{error}",
                            tray_log_dir.display()
                        ),
                    );
                }
            }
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
    #[cfg(feature = "folio-test-harness")]
    dafeiyu::install_test_tray_toggle(app.handle().clone(), tray_test_item);
    log("tray ready: show, phone remote, startup choice, close-behavior reset, local diagnostics, manual signed updates, quit");
    Ok(())
}

pub(crate) fn show_tray_error(app: &AppHandle, title: &str, message: &str) {
    show_tray_message(
        app,
        title,
        message,
        tauri_plugin_dialog::MessageDialogKind::Error,
    );
}

fn show_tray_message(
    app: &AppHandle,
    title: &str,
    message: &str,
    kind: tauri_plugin_dialog::MessageDialogKind,
) {
    let _ = app
        .dialog()
        .message(message)
        .title(format!("Folio · {title}"))
        .kind(kind)
        .buttons(tauri_plugin_dialog::MessageDialogButtons::Ok)
        .show(|_| {});
}

/// Muda's Windows CheckMenuItem toggles its stored state *before* delivering the
/// menu event, so `is_checked()` here is already the requested state. Inverting
/// it again would undo every click. After the call the Run key (and readback)
/// remains the truth; success updates the auxiliary JSON preference best-effort.
fn toggle_auto_start(app: &AppHandle, item: &CheckMenuItem<tauri::Wry>, preferences: &Preferences) {
    let desired = item.is_checked().unwrap_or(false);
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(error) => {
            let _ = item.set_checked(!desired);
            show_tray_error(
                app,
                "无法更改开机启动",
                &format!("没有读取到当前安装路径，注册表未改动。\n\n{error}"),
            );
            return;
        }
    };
    let operation = autostart::set_enabled(&exe, desired);
    // The API result alone is not the truth: enabling writes one value before
    // clearing another. Read back both cases and use what Windows actually has.
    let effective = autostart::is_enabled(&exe);
    let reached_requested_state = effective == desired;
    let outcome = startup_outcome(operation.is_ok(), desired, effective);
    let _ = item.set_checked(effective);
    let saved = preferences.set_auto_start(effective);
    diagnostics::event(
        "shell.autostart",
        &diagnostics::operation_id("startup"),
        outcome,
        serde_json::json!({
            "requested": desired,
            "effective": effective,
            "operation_reported_error": operation.is_err(),
            "preference_saved": saved.is_ok()
        }),
    );
    log(&format!(
        "tray: startup outcome={outcome}, requested={desired}, effective={effective}, preference_saved={}",
        saved.is_ok()
    ));
    if let Err(error) = &operation {
        log(&format!("tray: startup operation error: {error}"));
    }
    if let Err(error) = saved {
        log(&format!(
            "tray: startup preference mirror not saved: {error}"
        ));
    }

    let state = if effective { "开启" } else { "关闭" };
    match operation {
        Ok(()) if reached_requested_state => {}
        Ok(()) => show_tray_error(
            app,
            "开机启动更改未确认",
            &format!(
                "Windows 调用返回成功，但回读开机启动仍为{state}，没有确认达到请求状态。\n\n当前状态以回读为准；请稍后重试。"
            ),
        ),
        Err(error) if reached_requested_state => show_tray_message(
            app,
            "开机启动已更改，但有警告",
            &format!(
                "回读确认开机启动已{state}。\n\n但 Windows 对这次修改返回了错误：\n{error}\n\n当前状态以回读为准；如果之后开机启动不符合这里的显示，请在托盘重新切换。"
            ),
            tauri_plugin_dialog::MessageDialogKind::Warning,
        ),
        Err(error) => show_tray_error(
            app,
            "无法更改开机启动",
            &format!("Windows 没有接受这次更改，开机启动当前回读为{state}。\n\n{error}"),
        ),
    }
}

fn startup_outcome(operation_ok: bool, desired: bool, effective: bool) -> &'static str {
    match (operation_ok, effective == desired) {
        (true, true) if effective => "enabled",
        (true, true) => "disabled",
        (true, false) => "ineffective",
        (false, true) => "completed_with_warning",
        (false, false) => "failed",
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // A harness may run beside a live Folio. Its isolated data root already
    // keeps the two instances apart; the production build still forwards a
    // second launch to the one existing window.
    #[cfg(not(feature = "folio-test-harness"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        show_main_window(app);
    }));
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            app.manage(update_window::UpdateUi::new());
            let default_app_data = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("folio-launcher"));
            let app_data = test_harness::app_data_root(default_app_data)
                .map_err(|error| format!("测试数据根无效：{error}"))?;
            let resource_dir = app.path().resource_dir()?;
            let log_dir = init_logging(&app_data);
            let _events_path = diagnostics::init(&app_data);
            let home = test_harness::home_root(&app_data)
                .map_err(|error| format!("测试会话根无效：{error}"))?;
            let webview_data = test_harness::webview_data_root()
                .map_err(|error| format!("测试 WebView 数据根无效：{error}"))?;
            log(&format!(
                "starting Folio {}; log directory set",
                env!("CARGO_PKG_VERSION")
            ));
            log(&format!(
                "app data: {}; resources: {}",
                app_data.display(),
                resource_dir.display()
            ));
            // Dafeiyu's chat and speech requests create direct reqwest clients
            // before any update check runs. Install the process-wide provider
            // at startup so a missing one panics the async command silently.
            updater::ensure_tls_provider();

            let remote =
                remote::RemoteService::new(home.clone(), app_data.clone(), resource_dir.clone());
            let bridge = bridge::Bridge::prepare(home.clone(), app_data.clone(), remote.clone())
                .map_err(|err| format!("could not start the narrow Folio desktop bridge: {err}"))?;
            let initialization_script = format!(
                "{}\n{}",
                bridge.initialization_script(),
                window_chrome::initialization_script()
            );
            let mut window_builder = WebviewWindowBuilder::new(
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
            .on_new_window(|url, _features| {
                external_links::open_in_browser(&url);
                tauri::webview::NewWindowResponse::Deny
            });
            if let Some(directory) = webview_data {
                window_builder = window_builder.data_directory(directory);
            }
            let window = window_builder.build()?;
            bridge.attach(window);
            let preferences = Arc::new(Preferences::load(app_data.clone()));
            let dafeiyu_token = dafeiyu::new_token()
                .map_err(|error| format!("无法准备大肥鱼的对话通道：{error}"))?;
            let pet = Arc::new(
                dafeiyu::Dafeiyu::new(app_data.join("dafeiyu"), dafeiyu_token.clone())
                    .map_err(|error| format!("无法准备大肥鱼：{error}"))?,
            );
            let update_badge = update_badge::UpdateBadge::load(
                &app_data,
                env!("CARGO_PKG_VERSION"),
                updater::is_installed(),
            );
            let launcher = Arc::new(Launcher::new(
                app.handle().clone(),
                &bridge,
                app_data,
                resource_dir,
                home,
                remote,
                dafeiyu_token,
            ));
            app.manage(preferences.clone());
            app.manage(pet);
            app.manage(update_badge);
            app.manage(launcher.clone());
            updater::cleanup_update_dirs(app.handle(), "startup");
            setup_tray(app, &launcher, &preferences, &log_dir)?;
            if app.state::<Arc<dafeiyu::Dafeiyu>>().enabled() {
                if let Err(error) = dafeiyu::open(app.handle()) {
                    log(&format!("could not open 大肥鱼 at startup: {error}"));
                }
            }
            update_badge::sync(app.handle());
            launcher.start();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            launcher_status,
            launcher_shell_ready,
            launcher_retry,
            launcher_start_upgrade,
            launcher_open_existing,
            update_window::updater_state,
            update_window::updater_action,
            dafeiyu::dafeiyu_state,
            dafeiyu::dafeiyu_save_profile,
            dafeiyu::dafeiyu_send,
            dafeiyu::dafeiyu_greet,
            dafeiyu::dafeiyu_operator,
            dafeiyu::dafeiyu_operator_wait,
            dafeiyu::dafeiyu_operator_cancel,
            dafeiyu::dafeiyu_clear_memory,
            dafeiyu::dafeiyu_set_voice_output,
            dafeiyu::dafeiyu_set_size,
            dafeiyu::dafeiyu_set_enabled,
            dafeiyu::dafeiyu_set_proactive_greeting,
            dafeiyu::dafeiyu_take_disable_request,
            dafeiyu::dafeiyu_set_hit_region,
            dafeiyu::dafeiyu_speech_status,
            dafeiyu::dafeiyu_transcribe,
            dafeiyu::dafeiyu_speech_output_status,
            dafeiyu::dafeiyu_speak
        ])
        .on_window_event(|window, event| {
            if window.label() == update_window::WINDOW {
                update_window::on_close_request(window, event);
            } else if window.label() == dafeiyu::WINDOW {
                dafeiyu::on_close_request(window, event);
            } else {
                close_prompt::on_close_request(event, window);
            }
        })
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

#[cfg(test)]
mod tests {
    use super::startup_outcome;

    #[test]
    fn startup_outcome_prefers_readback_over_the_api_result() {
        assert_eq!(startup_outcome(true, true, true), "enabled");
        assert_eq!(startup_outcome(true, false, false), "disabled");
        assert_eq!(startup_outcome(true, true, false), "ineffective");
        assert_eq!(startup_outcome(false, true, true), "completed_with_warning");
        assert_eq!(
            startup_outcome(false, false, false),
            "completed_with_warning"
        );
        assert_eq!(startup_outcome(false, true, false), "failed");
        assert_eq!(startup_outcome(false, false, true), "failed");
    }
}
