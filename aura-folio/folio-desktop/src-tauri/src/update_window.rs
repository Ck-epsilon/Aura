//! The app-owned update surface.
//!
//! Checks, confirmations, transfer progress and failures used to be native
//! Windows dialogs: visually unrelated to Folio and unable to inherit its
//! typography, paper palette or seal. This module owns one local WebView
//! window instead. The updater worker publishes immutable snapshots; the
//! local React view can only send the action IDs present in the latest
//! snapshot. Official Host pages and the main window are not event targets.
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::Mutex;

use serde::Serialize;
use tauri::window::Color;
use tauri::{
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window,
    WindowEvent,
};

pub(crate) const WINDOW: &str = "folio-updater";
pub(crate) const EVENT: &str = "folio-updater-state";
pub(crate) const ACTION_DOWNLOAD: &str = "download";
pub(crate) const ACTION_INSTALL: &str = "install";
pub(crate) const ACTION_DISMISS: &str = "dismiss";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateActionView {
    pub(crate) id: &'static str,
    pub(crate) label: &'static str,
    /// `primary` carries ink emphasis; `quiet` is the paper-coloured alternative.
    pub(crate) emphasis: &'static str,
}

pub(crate) fn action(
    id: &'static str,
    label: &'static str,
    emphasis: &'static str,
) -> UpdateActionView {
    UpdateActionView {
        id,
        label,
        emphasis,
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateView {
    pub(crate) revision: u64,
    pub(crate) stage: &'static str,
    pub(crate) current_version: String,
    pub(crate) target_version: Option<String>,
    pub(crate) heading: String,
    pub(crate) detail: String,
    /// The mirror or official origin that actually supplied a validated
    /// manifest, or installer bytes that passed signature verification. Never
    /// an attempt, a partial download, or a promise.
    pub(crate) source: Option<String>,
    pub(crate) notes: Option<String>,
    pub(crate) received_bytes: u64,
    pub(crate) total_bytes: Option<u64>,
    pub(crate) percent: Option<u8>,
    pub(crate) actions: Vec<UpdateActionView>,
}

impl UpdateView {
    pub(crate) fn new(stage: &'static str, current: &str) -> Self {
        Self {
            revision: 0,
            stage,
            current_version: current.to_string(),
            target_version: None,
            heading: String::new(),
            detail: String::new(),
            source: None,
            notes: None,
            received_bytes: 0,
            total_bytes: None,
            percent: None,
            actions: Vec::new(),
        }
    }

    pub(crate) fn with_source(mut self, source: &str) -> Self {
        self.source = Some(source.to_string());
        self
    }

    pub(crate) fn allows(&self, action: &str) -> bool {
        self.actions.iter().any(|candidate| candidate.id == action)
    }
}

struct Inner {
    revision: u64,
    view: UpdateView,
    responder: Option<Sender<String>>,
}

impl Inner {
    fn new() -> Self {
        Self {
            revision: 0,
            view: UpdateView::new("idle", ""),
            responder: None,
        }
    }

    fn replace(&mut self, responder: Option<Sender<String>>, mut view: UpdateView) -> UpdateView {
        self.revision += 1;
        view.revision = self.revision;
        self.view = view.clone();
        self.responder = responder;
        view
    }

    fn show(&mut self, view: UpdateView) -> UpdateView {
        self.replace(None, view)
    }

    fn ask(&mut self, view: UpdateView) -> (Receiver<String>, UpdateView) {
        let (sender, receiver) = mpsc::channel();
        (receiver, self.replace(Some(sender), view))
    }

    /// Consume the one outstanding choice. Only an action displayed in the
    /// current snapshot is accepted; a double click or stale view cannot
    /// become the answer to the next confirmation.
    fn dispatch(&mut self, action: &str) -> bool {
        if self.responder.is_none() || !self.view.allows(action) {
            return false;
        }
        let Some(sender) = self.responder.take() else {
            return false;
        };
        sender.send(action.to_string()).is_ok()
    }
}

pub(crate) struct UpdateUi {
    inner: Mutex<Inner>,
}

impl UpdateUi {
    pub(crate) fn new() -> Self {
        Self {
            inner: Mutex::new(Inner::new()),
        }
    }

    pub(crate) fn view(&self) -> UpdateView {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .view
            .clone()
    }

    /// Publish a busy or progress snapshot. There is deliberately no response
    /// channel during these stages, so a window close or forged action cannot
    /// bypass a confirmation.
    pub(crate) fn show(&self, app: &AppHandle, view: UpdateView) {
        let event = self
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .show(view);
        publish(app, &event);
    }

    /// Publish a decision screen and return the only channel that can resolve
    /// it. The worker blocks on this receiver; the Tauri event loop stays free
    /// to paint, focus and handle the user's click.
    pub(crate) fn ask(&self, app: &AppHandle, view: UpdateView) -> Receiver<String> {
        let (receiver, event) = self
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .ask(view);
        publish(app, &event);
        receiver
    }

    pub(crate) fn dispatch(&self, action: &str) -> bool {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .dispatch(action)
    }

    fn end_session(&self) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.responder = None;
    }
}

fn publish(app: &AppHandle, view: &UpdateView) {
    // State is addressed to this local window only. A release note must not be
    // broadcast to the official Host document or another webview.
    let _ = app.emit_to(WINDOW, EVENT, view);
}

pub(crate) fn open(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(
        app,
        WINDOW,
        WebviewUrl::App("index.html?surface=update".into()),
    )
    .title("Folio · 更新")
    .inner_size(600.0, 700.0)
    .min_inner_size(500.0, 560.0)
    .resizable(true)
    .maximizable(false)
    .decorations(false)
    .shadow(true)
    .center()
    .skip_taskbar(true)
    .background_color(Color(243, 238, 228, 255))
    .build()
    .map(|_| ())
    .map_err(|error| format!("无法打开 Folio 更新窗口：{error}"))
}

pub(crate) fn focus(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window(WINDOW) else {
        return false;
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    true
}

pub(crate) fn end_session(app: &AppHandle) {
    if let Some(ui) = app.try_state::<UpdateUi>() {
        ui.end_session();
    }
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.destroy();
    }
}

/// Intercepts window-manager closes (X, Alt+F4). A visible dismiss action takes
/// the same path as its button. During checking, download, verification and
/// installer handoff there is nothing to cancel safely, so the window stays.
pub(crate) fn on_close_request(window: &Window, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    if window.label() != WINDOW {
        return;
    }
    api.prevent_close();
    let app = window.app_handle();
    let accepted = app
        .try_state::<UpdateUi>()
        .is_some_and(|ui| ui.dispatch(ACTION_DISMISS));
    crate::log(if accepted {
        "updater: update window dismissed"
    } else {
        "updater: close ignored while an update step is in progress"
    });
}

#[tauri::command]
pub(crate) fn updater_state(
    window: WebviewWindow,
    ui: State<'_, UpdateUi>,
) -> Result<UpdateView, String> {
    if window.label() != WINDOW {
        return Err("更新状态仅对 Folio 更新窗口可见".into());
    }
    Ok(ui.view())
}

#[tauri::command]
pub(crate) fn updater_action(
    window: WebviewWindow,
    ui: State<'_, UpdateUi>,
    action: String,
) -> Result<(), String> {
    if window.label() != WINDOW {
        return Err("更新操作仅对 Folio 更新窗口开放".into());
    }
    if !ui.dispatch(&action) {
        return Err("这个更新操作现在不可用".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn confirmation() -> UpdateView {
        let mut view = UpdateView::new("available", "0.3.2");
        view.target_version = Some("0.3.3".into());
        view.actions = vec![
            action(ACTION_DOWNLOAD, "下载更新", "primary"),
            action(ACTION_DISMISS, "稍后", "quiet"),
        ];
        view
    }

    #[test]
    fn only_a_displayed_action_can_resolve_a_decision_once() {
        let mut inner = Inner::new();
        let (receiver, event) = inner.ask(confirmation());
        assert_eq!(event.revision, 1);
        assert!(!inner.dispatch(ACTION_INSTALL));
        assert!(!inner.dispatch("anything-else"));
        assert!(inner.dispatch(ACTION_DOWNLOAD));
        assert_eq!(receiver.recv().unwrap(), ACTION_DOWNLOAD);
        assert!(!inner.dispatch(ACTION_DOWNLOAD));
        assert!(!inner.dispatch(ACTION_DISMISS));
    }

    #[test]
    fn progress_and_errors_cannot_accept_a_confirmation() {
        let mut inner = Inner::new();
        let (_receiver, first) = inner.ask(confirmation());
        let busy = inner.show(UpdateView::new("downloading", "0.3.2"));
        assert!(busy.revision > first.revision);
        assert!(!busy.allows(ACTION_DOWNLOAD));
        assert!(!inner.dispatch(ACTION_DOWNLOAD));
    }

    #[test]
    fn snapshots_serialize_with_the_frontend_contract() {
        let mut inner = Inner::new();
        let (_receiver, event) = inner.ask(confirmation());
        let value = serde_json::to_value(event).unwrap();
        assert_eq!(value["stage"], "available");
        assert_eq!(value["currentVersion"], "0.3.2");
        assert_eq!(value["targetVersion"], "0.3.3");
        assert_eq!(value["actions"][0]["id"], "download");
        assert_eq!(value["actions"][0]["emphasis"], "primary");
    }

    #[test]
    fn only_an_answered_source_is_serialized_for_the_update_window() {
        let checking = UpdateView::new("checking", "0.3.5");
        assert!(serde_json::to_value(&checking).unwrap()["source"].is_null());

        let ready =
            UpdateView::new("ready", "0.3.5").with_source("gh-proxy.org · 第三方 GitHub 加速节点");
        assert_eq!(
            serde_json::to_value(&ready).unwrap()["source"],
            "gh-proxy.org · 第三方 GitHub 加速节点"
        );
        assert_eq!(ready.stage, "ready");
    }
}
