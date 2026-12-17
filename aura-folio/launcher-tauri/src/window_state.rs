// AuraFolio launcher — remembered window geometry.
//
// Electron keeps `window-state.json` in userData and saves bounds 400 ms after
// the last resize/move. This is the Tauri equivalent: logical (DPI-independent)
// outer position and inner size, a debounced background writer, and a repair
// step for a position that no longer lands on any attached monitor.
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender, SyncSender};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{Monitor, PhysicalPosition, PhysicalSize, WebviewWindow, Window};

const STATE_FILE: &str = "window-state.json";
const DEFAULT_WIDTH: f64 = 1280.0;
const DEFAULT_HEIGHT: f64 = 880.0;
const MIN_WIDTH: f64 = 960.0;
const MIN_HEIGHT: f64 = 640.0;
const MAX_DIMENSION: f64 = 16_384.0;
const MAX_COORDINATE: f64 = 1_000_000.0;
const SAVE_DEBOUNCE: Duration = Duration::from_millis(400);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WindowState {
    pub width: f64,
    pub height: f64,
    pub x: Option<f64>,
    pub y: Option<f64>,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            width: DEFAULT_WIDTH,
            height: DEFAULT_HEIGHT,
            x: None,
            y: None,
        }
    }
}

impl WindowState {
    fn bounded_dimension(value: f64, fallback: f64, minimum: f64) -> f64 {
        if value.is_finite() && value > 0.0 {
            value.clamp(minimum, MAX_DIMENSION)
        } else {
            fallback
        }
    }

    fn bounded_coordinate(value: Option<f64>) -> Option<f64> {
        value.filter(|value| value.is_finite() && value.abs() <= MAX_COORDINATE)
    }

    fn normalized(self) -> Self {
        let width = Self::bounded_dimension(self.width, DEFAULT_WIDTH, MIN_WIDTH);
        let height = Self::bounded_dimension(self.height, DEFAULT_HEIGHT, MIN_HEIGHT);
        let x = Self::bounded_coordinate(self.x);
        let y = Self::bounded_coordinate(self.y);
        // A half-position cannot be applied; treat it like no saved position.
        let (x, y) = if x.is_some() && y.is_some() {
            (x, y)
        } else {
            (None, None)
        };
        Self {
            width,
            height,
            x,
            y,
        }
    }
}

fn state_path(app_data: &Path) -> PathBuf {
    app_data.join(STATE_FILE)
}

/// Load the remembered geometry, falling back to Electron's defaults when the
/// file is absent or malformed. A bad file must never prevent the app starting.
pub(crate) fn load(app_data: &Path) -> WindowState {
    let path = state_path(app_data);
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(_) => return WindowState::default(),
    };
    match serde_json::from_str::<WindowState>(&text) {
        Ok(state) => state.normalized(),
        Err(err) => {
            crate::log(&format!(
                "window state unreadable ({err}); using the default geometry"
            ));
            WindowState::default()
        }
    }
}

fn save(app_data: &Path, state: &WindowState) {
    let path = state_path(app_data);
    let Some(parent) = path.parent() else {
        return;
    };
    if let Err(err) = fs::create_dir_all(parent) {
        crate::log(&format!("window state directory failed: {err}"));
        return;
    }
    let body = match serde_json::to_vec_pretty(&state.clone().normalized()) {
        Ok(body) => body,
        Err(err) => {
            crate::log(&format!("window state encode failed: {err}"));
            return;
        }
    };
    let tmp = path.with_extension("json.tmp");
    if let Err(err) = fs::write(&tmp, body) {
        crate::log(&format!("window state write failed: {err}"));
        return;
    }
    if let Err(err) = fs::rename(&tmp, &path) {
        crate::log(&format!("window state rename failed: {err}"));
        let _ = fs::remove_file(&tmp);
    }
}

enum Message {
    Update(WindowState),
    Flush(SyncSender<()>),
}

static SENDER: OnceLock<Mutex<Sender<Message>>> = OnceLock::new();

fn worker(app_data: PathBuf, receiver: Receiver<Message>) {
    let mut pending: Option<WindowState> = None;
    loop {
        if let Some(state) = pending.take() {
            // Wait for the quiet period. A newer update resets the timer; a
            // flush writes what is pending immediately.
            match receiver.recv_timeout(SAVE_DEBOUNCE) {
                Ok(Message::Update(next)) => pending = Some(next),
                Ok(Message::Flush(ack)) => {
                    save(&app_data, &state);
                    let _ = ack.send(());
                }
                Err(mpsc::RecvTimeoutError::Timeout) => save(&app_data, &state),
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    save(&app_data, &state);
                    return;
                }
            }
        } else {
            match receiver.recv() {
                Ok(Message::Update(state)) => pending = Some(state),
                Ok(Message::Flush(ack)) => {
                    let _ = ack.send(());
                }
                Err(_) => return,
            }
        }
    }
}

/// Start the geometry writer. Events recorded before this returns are not lost
/// once the sender exists; setup calls this before building the window.
pub(crate) fn init(app_data: PathBuf) {
    if SENDER.get().is_some() {
        return;
    }
    let (sender, receiver) = mpsc::channel();
    if SENDER.set(Mutex::new(sender)).is_ok() {
        thread::spawn(move || worker(app_data, receiver));
    }
}

/// Queue the latest bounds. The worker collapses bursts (drag/resize) into one
/// write 400 ms later.
pub(crate) fn record(state: WindowState) {
    let Some(sender) = SENDER.get() else {
        return;
    };
    let _ = sender
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .send(Message::Update(state.normalized()));
}

/// Wait until queued geometry is on disk. Called when the window hides to the
/// tray and on quit so the final size/position survives a quick exit.
pub(crate) fn flush() {
    let Some(sender) = SENDER.get() else {
        return;
    };
    let (ack_sender, ack_receiver) = mpsc::sync_channel(1);
    let sent = sender
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .send(Message::Flush(ack_sender))
        .is_ok();
    if sent {
        let _ = ack_receiver.recv_timeout(Duration::from_secs(2));
    }
}

pub(crate) trait WindowGeometry {
    fn geometry_minimized(&self) -> tauri::Result<bool>;
    fn geometry_scale(&self) -> tauri::Result<f64>;
    fn geometry_size(&self) -> tauri::Result<PhysicalSize<u32>>;
    fn geometry_position(&self) -> tauri::Result<PhysicalPosition<i32>>;
    fn geometry_monitors(&self) -> tauri::Result<Vec<Monitor>>;
    fn geometry_center(&self) -> tauri::Result<()>;
}

impl WindowGeometry for Window {
    fn geometry_minimized(&self) -> tauri::Result<bool> {
        self.is_minimized()
    }

    fn geometry_scale(&self) -> tauri::Result<f64> {
        self.scale_factor()
    }

    fn geometry_size(&self) -> tauri::Result<PhysicalSize<u32>> {
        self.inner_size()
    }

    fn geometry_position(&self) -> tauri::Result<PhysicalPosition<i32>> {
        self.outer_position()
    }

    fn geometry_monitors(&self) -> tauri::Result<Vec<Monitor>> {
        self.available_monitors()
    }

    fn geometry_center(&self) -> tauri::Result<()> {
        self.center()
    }
}

impl WindowGeometry for WebviewWindow {
    fn geometry_minimized(&self) -> tauri::Result<bool> {
        self.is_minimized()
    }

    fn geometry_scale(&self) -> tauri::Result<f64> {
        self.scale_factor()
    }

    fn geometry_size(&self) -> tauri::Result<PhysicalSize<u32>> {
        self.inner_size()
    }

    fn geometry_position(&self) -> tauri::Result<PhysicalPosition<i32>> {
        self.outer_position()
    }

    fn geometry_monitors(&self) -> tauri::Result<Vec<Monitor>> {
        self.available_monitors()
    }

    fn geometry_center(&self) -> tauri::Result<()> {
        self.center()
    }
}

/// Current geometry in logical pixels. Minimized windows report the taskbar
/// position/size, exactly the case Electron skips; never save that.
pub(crate) fn capture<W: WindowGeometry>(window: &W) -> Option<WindowState> {
    if window.geometry_minimized().unwrap_or(false) {
        return None;
    }
    let scale = window.geometry_scale().ok()?;
    if !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    let size = window.geometry_size().ok()?.to_logical::<f64>(scale);
    let position = window.geometry_position().ok()?.to_logical::<f64>(scale);
    Some(
        WindowState {
            width: size.width,
            height: size.height,
            x: Some(position.x),
            y: Some(position.y),
        }
        .normalized(),
    )
}

fn position_on_screen(x: i32, y: i32, monitors: &[(i32, i32, u32, u32)]) -> bool {
    monitors.iter().any(|(mx, my, width, height)| {
        let x = i64::from(x);
        let y = i64::from(y);
        let left = i64::from(*mx);
        let top = i64::from(*my);
        x >= left
            && x < left + i64::from(*width)
            && y >= top
            && y < top + i64::from(*height)
    })
}

/// A monitor may have been unplugged since the position was saved. If the
/// window's top-left is on no attached monitor, center it on the primary one.
pub(crate) fn ensure_visible<W: WindowGeometry>(window: &W) {
    let Ok(position) = window.geometry_position() else {
        return;
    };
    let Ok(monitors) = window.geometry_monitors() else {
        return;
    };
    let rects: Vec<(i32, i32, u32, u32)> = monitors
        .iter()
        .map(|monitor| {
            let position = monitor.position();
            let size = monitor.size();
            (position.x, position.y, size.width, size.height)
        })
        .collect();
    if rects.is_empty() || position_on_screen(position.x, position.y, &rects) {
        return;
    }
    crate::log(&format!(
        "saved window position ({}, {}) is off-screen; centering",
        position.x, position.y
    ));
    if let Err(err) = window.geometry_center() {
        crate::log(&format!("window center failed: {err}"));
        return;
    }
    if let Some(state) = capture(window) {
        record(state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_bad_state_falls_back_to_defaults() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(dir.path()), WindowState::default());

        fs::write(state_path(dir.path()), b"not json").unwrap();
        assert_eq!(load(dir.path()), WindowState::default());
    }

    #[test]
    fn loads_and_clamps_saved_geometry() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            state_path(dir.path()),
            br#"{"width": 400, "height": 20000, "x": -1920.0, "y": 200.0}"#,
        )
        .unwrap();
        let state = load(dir.path());
        assert_eq!(state.width, MIN_WIDTH);
        assert_eq!(state.height, MAX_DIMENSION);
        assert_eq!(state.x, Some(-1920.0));
        assert_eq!(state.y, Some(200.0));

        fs::write(
            state_path(dir.path()),
            br#"{"width": 1280, "height": 880, "x": 10.0}"#,
        )
        .unwrap();
        let half = load(dir.path());
        assert_eq!(half.x, None);
        assert_eq!(half.y, None);
    }

    #[test]
    fn saved_file_is_replaced_and_read_back() {
        let dir = tempfile::tempdir().unwrap();
        let state = WindowState {
            width: 1280.0,
            height: 880.0,
            x: Some(120.0),
            y: Some(80.0),
        };
        save(dir.path(), &state);
        assert_eq!(load(dir.path()), state);

        let moved = WindowState {
            x: Some(-200.0),
            y: Some(40.0),
            ..state.clone()
        };
        save(dir.path(), &moved);
        assert_eq!(load(dir.path()), moved);
    }

    #[test]
    fn detects_off_screen_positions() {
        let monitors = [(0, 0, 1920, 1080), (-1920, 0, 1920, 1080)];
        assert!(position_on_screen(10, 10, &monitors));
        assert!(position_on_screen(-1900, 200, &monitors));
        assert!(!position_on_screen(5000, 10, &monitors));
        assert!(!position_on_screen(10, 1080, &monitors));
        assert!(!position_on_screen(10, 10, &[]));
    }
}
