//! Closing the *window* is a user intent, not an implementation detail.
//!
//! The close button is part of every document (Folio's recovery page and the
//! official Host page), so this decision lives at the native window boundary.
//! Only an explicit choice to exit may end the process; cancelling the prompt
//! always leaves the window open. Tray "退出 Folio", updater handoff and
//! `app.exit` never pass through this function.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::{AppHandle, Manager, Window, WindowEvent};
use tauri_plugin_dialog::DialogExt;

use crate::diagnostics;
use crate::launcher::{Launcher, WINDOW};
use crate::settings::{CloseAction, Preferences};

static PROMPT_ACTIVE: AtomicBool = AtomicBool::new(false);

/// Runs on the window-event dispatch path. Returning only after
/// `prevent_close` means a remembered action can act immediately; Ask defers
/// the native dialog to a worker because TaskDialog blocks its calling thread.
pub(crate) fn on_close_request(event: &WindowEvent, window: &Window) {
    let WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    if window.label() != WINDOW {
        return;
    }
    let app = window.app_handle();
    let (Some(preferences), Some(launcher)) = (
        app.try_state::<Arc<Preferences>>(),
        app.try_state::<Arc<Launcher>>(),
    ) else {
        return;
    };
    match preferences.close_action() {
        CloseAction::Exit => {
            diagnostics::event(
                "shell.close",
                &diagnostics::operation_id("close"),
                "exit",
                serde_json::json!({ "remembered": true }),
            );
        }
        CloseAction::MinimizeToTray => {
            api.prevent_close();
            hide_to_tray(&app, "remembered");
        }
        CloseAction::Ask => {
            api.prevent_close();
            if PROMPT_ACTIVE.swap(true, Ordering::SeqCst) {
                return;
            }
            let app = app.clone();
            let preferences = Arc::clone(&preferences);
            let launcher = Arc::clone(&launcher);
            #[cfg(windows)]
            let parent = window.hwnd().ok().map(|hwnd| hwnd.0 as isize);
            #[cfg(not(windows))]
            let parent = None;
            std::thread::spawn(move || {
                let _guard = PromptGuard;
                let Some(outcome) = prompt(parent) else {
                    diagnostics::event(
                        "shell.close",
                        &diagnostics::operation_id("close"),
                        "cancelled",
                        serde_json::json!({ "remembered": false }),
                    );
                    return;
                };
                let action = outcome.action;
                if outcome.remember {
                    if let Err(error) = preferences.set_close_action(action) {
                        crate::log(&format!("close prompt: could not save preference: {error}"));
                        diagnostics::event(
                            "shell.close",
                            &diagnostics::operation_id("close"),
                            "preference.save_failed",
                            serde_json::json!({ "remembered": true }),
                        );
                        let _ = app
                            .dialog()
                            .message(format!(
                                "无法保存你的选择，因此这次不会关闭或隐藏窗口。\n\n{error}"
                            ))
                            .title("Folio · 无法记住关窗选择")
                            .kind(tauri_plugin_dialog::MessageDialogKind::Error)
                            .buttons(tauri_plugin_dialog::MessageDialogButtons::Ok)
                            .blocking_show();
                        return;
                    }
                }
                match action {
                    CloseAction::MinimizeToTray => {
                        crate::log("close prompt: minimize to tray");
                        hide_to_tray(
                            &app,
                            if outcome.remember {
                                "remembered"
                            } else {
                                "once"
                            },
                        );
                    }
                    CloseAction::Exit => {
                        crate::log("close prompt: exit Folio");
                        diagnostics::event(
                            "shell.close",
                            &diagnostics::operation_id("close"),
                            "exit",
                            serde_json::json!({
                                "remembered": outcome.remember
                            }),
                        );
                        launcher.shutdown();
                        app.exit(0);
                    }
                    CloseAction::Ask => unreachable!("the dialog only returns a concrete action"),
                }
            });
        }
    }
}

fn hide_to_tray(app: &AppHandle, source: &str) {
    if let Some(window) = app.get_webview_window(WINDOW) {
        if let Err(error) = window.hide() {
            crate::log(&format!("hide to tray failed: {error}"));
            return;
        }
    }
    diagnostics::event(
        "shell.close",
        &diagnostics::operation_id("close"),
        "hidden",
        serde_json::json!({ "source": source }),
    );
}

struct PromptGuard;
impl Drop for PromptGuard {
    fn drop(&mut self) {
        PROMPT_ACTIVE.store(false, Ordering::SeqCst);
    }
}

/// Forget a remembered close action. The tray calls this to restore the only
/// escape hatch from a choice made weeks ago.
pub(crate) fn reset_choice(preferences: &Preferences) -> Result<(), String> {
    preferences
        .set_close_action(CloseAction::Ask)
        .map_err(|error| error.to_string())?;
    diagnostics::event(
        "shell.close",
        &diagnostics::operation_id("close"),
        "ask_restored",
        serde_json::json!({}),
    );
    crate::log("tray: close prompt restored");
    Ok(())
}

struct PromptOutcome {
    action: CloseAction,
    remember: bool,
}

#[cfg(windows)]
fn prompt(parent: Option<isize>) -> Option<PromptOutcome> {
    use windows_sys::Win32::UI::Controls::{
        TaskDialogIndirect, TASKDIALOGCONFIG, TASKDIALOGCONFIG_0, TASKDIALOG_BUTTON,
        TDF_ALLOW_DIALOG_CANCELLATION, TDF_POSITION_RELATIVE_TO_WINDOW, TD_INFORMATION_ICON,
    };

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    const MINIMIZE: i32 = 101;
    const EXIT: i32 = 102;
    let title = wide("Folio");
    let instruction = wide("关闭 Folio 窗口？");
    let content = wide(
        "最小化到托盘：Folio 和它启动的官方 DSH、手机远程会继续在后台运行，需要时从托盘图标回到窗口。\n\n\
         退出 Folio：结束窗口，并停止由 Folio 启动的官方 DSH 与手机远程。\n\n\
         关闭本提示或按 Esc 会留在当前窗口。",
    );
    let verification = wide("记住我的选择（可在托盘菜单中重新询问）");
    let minimize_text = wide("最小化到托盘");
    let exit_text = wide("退出 Folio");
    let buttons = [
        TASKDIALOG_BUTTON {
            nButtonID: MINIMIZE,
            pszButtonText: minimize_text.as_ptr(),
        },
        TASKDIALOG_BUTTON {
            nButtonID: EXIT,
            pszButtonText: exit_text.as_ptr(),
        },
    ];

    let mut config = TASKDIALOGCONFIG::default();
    config.cbSize = std::mem::size_of::<TASKDIALOGCONFIG>() as u32;
    config.hwndParent = parent.map_or(std::ptr::null_mut(), |value| value as _);
    config.dwFlags = TDF_ALLOW_DIALOG_CANCELLATION | TDF_POSITION_RELATIVE_TO_WINDOW;
    config.pszWindowTitle = title.as_ptr();
    config.Anonymous1 = TASKDIALOGCONFIG_0 {
        pszMainIcon: TD_INFORMATION_ICON,
    };
    config.pszMainInstruction = instruction.as_ptr();
    config.pszContent = content.as_ptr();
    config.cButtons = buttons.len() as u32;
    config.pButtons = buttons.as_ptr();
    config.nDefaultButton = MINIMIZE;
    config.pszVerificationText = verification.as_ptr();

    let mut button = 0;
    let mut checked = 0;
    // SAFETY: the config's strings and button array outlive this blocking call;
    // Windows only reads them while TaskDialogIndirect is running. All other
    // fields are zero-initialized by TASKDIALOGCONFIG::default.
    let result =
        unsafe { TaskDialogIndirect(&config, &mut button, std::ptr::null_mut(), &mut checked) };
    if result < 0 {
        crate::log(&format!("close prompt failed (HRESULT {result:#x})"));
        return None;
    }
    let action = match button {
        MINIMIZE => CloseAction::MinimizeToTray,
        EXIT => CloseAction::Exit,
        _ => return None,
    };
    Some(PromptOutcome {
        action,
        remember: checked != 0,
    })
}

#[cfg(not(windows))]
fn prompt(_parent: Option<isize>) -> Option<PromptOutcome> {
    None
}
