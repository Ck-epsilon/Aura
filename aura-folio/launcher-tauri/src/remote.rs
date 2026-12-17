// AuraFolio launcher — phone access.
//
// Caddy fronts dsh with a loopback helper. The helper serves the QR entry,
// exchanges dsh's startup token for the official session cookie exactly once,
// and exposes the same JSON routes the Electron helper did. The QR never carries
// the startup token.
//
// The core is kept independent of Tauri so it can be exercised without a
// window: the Electron tests drove a real Caddy and a mock upstream, and this
// module grows the same seams (binary overrides, LAN provider, timers).
mod helper;

use std::fmt::Write as _;
use std::io::Read;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use qrcodegen::{QrCode, QrCodeEcc};
use serde::Serialize;
use serde_json::{json, Value};
use tiny_http::Server;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use crate::store;

const CANCELLED: &str = "start cancelled";
const IPV6_NOT_PORTED: &str = "Tauri 版尚未移植 IPv6 直连";
const QR_WIDTH: u32 = 300;
const QR_QUIET_ZONE: i32 = 2;
const QR_FOREGROUND: &str = "#141416";
const QR_BACKGROUND: &str = "#ffffff";

const MIN_CADDY_BYTES: u64 = 10 * 1024 * 1024;
const MIN_CLOUDFLARED_BYTES: u64 = 20 * 1024 * 1024;
const CADDY_WAIT_MS: u64 = 6000;
const DEFAULT_TUNNEL_TIMEOUT_MS: u64 = 45_000;
const DEFAULT_RETRY_DELAYS_MS: [u64; 3] = [5_000, 15_000, 45_000];
const DEFAULT_STABLE_RESET_MS: u64 = 30_000;
const DEFAULT_GUARD_POLL_MS: u64 = 500;
const TUNNEL_BUFFER_LIMIT: usize = 64 * 1024;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

type LanProvider = Arc<dyn Fn(u16) -> Vec<LanCandidate> + Send + Sync>;

#[derive(Clone)]
pub(crate) struct RemoteOptions {
    platform: String,
    arch: String,
    caddy_override: Option<PathBuf>,
    caddy_binary: Option<PathBuf>,
    tunnel_override: Option<PathBuf>,
    tunnel_override_args: Option<Vec<String>>,
    tunnel_binary: Option<PathBuf>,
    tunnel_args: Option<Vec<String>>,
    retry_delays_ms: Vec<u64>,
    stable_reset_ms: u64,
    tunnel_timeout_ms: u64,
    remote_ttl_ms: u64,
    guard_poll_ms: u64,
    lan_provider: Option<LanProvider>,
}

impl RemoteOptions {
    fn from_env() -> Self {
        let platform = match std::env::consts::OS {
            "windows" => "win32",
            "macos" => "darwin",
            other => other,
        }
        .to_string();
        let arch = if std::env::consts::ARCH == "aarch64" {
            "arm64"
        } else {
            "x64"
        }
        .to_string();
        let caddy_override = nonempty_env("AURAFOLIO_CADDY").map(PathBuf::from);
        let tunnel_override = nonempty_env("AURAFOLIO_TUNNEL_CMD").map(PathBuf::from);
        let tunnel_override_args = tunnel_override.as_ref().map(|_| {
            std::env::var("AURAFOLIO_TUNNEL_ARGS")
                .ok()
                .filter(|raw| !raw.trim().is_empty())
                .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
                .unwrap_or_default()
        });
        let remote_ttl_ms = std::env::var("AURAFOLIO_REMOTE_TTL_MS")
            .ok()
            .and_then(|raw| raw.trim().parse::<f64>().ok())
            .filter(|value| value.is_finite() && *value > 0.0)
            .map(|value| value as u64)
            .unwrap_or(0);
        Self {
            platform,
            arch,
            caddy_override,
            caddy_binary: None,
            tunnel_override,
            tunnel_override_args,
            tunnel_binary: None,
            tunnel_args: None,
            retry_delays_ms: DEFAULT_RETRY_DELAYS_MS.to_vec(),
            stable_reset_ms: DEFAULT_STABLE_RESET_MS,
            tunnel_timeout_ms: DEFAULT_TUNNEL_TIMEOUT_MS,
            remote_ttl_ms,
            guard_poll_ms: DEFAULT_GUARD_POLL_MS,
            lan_provider: None,
        }
    }

    fn bundle_key(&self) -> String {
        format!(
            "{}-{}",
            self.platform,
            if self.arch == "arm64" { "arm64" } else { "x64" }
        )
    }
}

fn nonempty_env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

#[derive(Clone, Default)]
struct Prefs {
    remote_pref: bool,
    remote_mode: String,
    remote_pairing: String,
    remote_lan_port: u16,
}

impl Prefs {
    fn load(app_data: &Path) -> Self {
        let mut prefs = Self::default();
        let Some(value) = store::read_json(&app_data.join("remote-state.json")) else {
            return prefs;
        };
        prefs.remote_pref = value
            .get("remotePref")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        prefs.remote_mode = value
            .get("remoteMode")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let pairing = value
            .get("remotePairing")
            .and_then(Value::as_str)
            .unwrap_or("");
        prefs.remote_pairing = if valid_pairing(pairing) {
            pairing.to_string()
        } else {
            String::new()
        };
        prefs.remote_lan_port = value
            .get("remoteLanPort")
            .and_then(Value::as_u64)
            .filter(|port| *port > 0 && *port < 65_536)
            .map(|port| port as u16)
            .unwrap_or(0);
        prefs
    }

    fn save(&self, app_data: &Path) -> std::io::Result<()> {
        store::write_json_atomic(
            &app_data.join("remote-state.json"),
            &json!({
                "remotePref": self.remote_pref,
                "remoteMode": self.remote_mode,
                "remotePairing": self.remote_pairing,
                "remoteLanPort": self.remote_lan_port,
            }),
        )
    }
}

#[derive(Clone)]
struct HostInfo {
    port: u16,
    token: String,
    /// The launcher's own Host generation. The service never starts a session
    /// for a Host that has already been replaced, and a stale monitor thread
    /// cannot stop the session belonging to a newer Host.
    generation: u64,
}

#[derive(Clone)]
struct Session {
    port: u16,
    token: String,
    mode: String,
    pairing: String,
    lan_port: u16,
}

struct StartSpec {
    mode: String,
    port: u16,
    token: String,
    pairing: String,
    lan_port: u16,
}

struct HelperInfo {
    pairing: String,
    upstream_port: u16,
    upstream_token: String,
    mode: String,
    lan: Vec<LanCandidate>,
    public_url: String,
    home: PathBuf,
    app_data: PathBuf,
    paired_at: Arc<AtomicU64>,
    last_request_at: Arc<AtomicU64>,
}

struct HelperHandle {
    port: u16,
    server: Arc<Server>,
    info: Arc<Mutex<HelperInfo>>,
}

#[derive(Clone, Serialize)]
struct LanCandidate {
    kind: String,
    label: String,
    address: String,
    url: String,
    priority: i64,
}

#[derive(Clone, Serialize)]
struct SmartCandidate {
    kind: String,
    label: String,
    url: String,
    priority: i64,
}

struct State {
    host: Option<HostInfo>,
    phase: String,
    mode: String,
    pairing: String,
    session: Option<Session>,
    helper: Option<HelperHandle>,
    caddy: Option<Child>,
    tunnel: Option<Child>,
    listener_port: u16,
    public_url: String,
    smart_entry: String,
    qr: String,
    lan: Vec<LanCandidate>,
    started_at: u64,
    expires_at: u64,
    last_error: String,
    failure_count: u64,
    reconnect_attempt: u64,
    retry_exhausted: bool,
    retry_at: u64,
    previous_url: String,
    url_changed: bool,
    address_changed: bool,
    address_warning: String,
    resume_error: String,
    generation: u64,
}

impl State {
    fn new() -> Self {
        Self {
            host: None,
            phase: "idle".to_string(),
            mode: String::new(),
            pairing: String::new(),
            session: None,
            helper: None,
            caddy: None,
            tunnel: None,
            listener_port: 0,
            public_url: String::new(),
            smart_entry: String::new(),
            qr: String::new(),
            lan: Vec::new(),
            started_at: 0,
            expires_at: 0,
            last_error: String::new(),
            failure_count: 0,
            reconnect_attempt: 0,
            retry_exhausted: false,
            retry_at: 0,
            previous_url: String::new(),
            url_changed: false,
            address_changed: false,
            address_warning: String::new(),
            resume_error: String::new(),
            generation: 0,
        }
    }

    fn active(&self) -> bool {
        self.helper.is_some()
            && self.caddy.is_some()
            && (!self.public_url.is_empty() || !self.smart_entry.is_empty())
    }
}

struct Core {
    home: PathBuf,
    app_data: PathBuf,
    resource_dir: PathBuf,
    options: RemoteOptions,
    prefs: Mutex<Prefs>,
    state: Mutex<State>,
    op: Mutex<()>,
    stop_epoch: AtomicU64,
    retry_epoch: AtomicU64,
    stable_epoch: AtomicU64,
    paired_at: Arc<AtomicU64>,
    last_request_at: Arc<AtomicU64>,
}

#[derive(Clone)]
pub struct RemoteService {
    core: Arc<Core>,
}

#[derive(Clone, Copy)]
enum GuardKind {
    Caddy,
    Tunnel,
}

enum ReconnectPlan {
    None,
    Retry { delay_ms: u64, attempt: u64 },
    Exhausted { attempt: u64 },
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn lock_or_recover<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

fn normalize_mode(mode: &str) -> String {
    match mode {
        "direct6" => "direct6",
        "auto" => "auto",
        "lan" => "lan",
        _ => "tunnel",
    }
    .to_string()
}

fn valid_pairing(value: &str) -> bool {
    value.len() == 36
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn random_pairing() -> Result<String, String> {
    let mut bytes = [0u8; 18];
    getrandom::fill(&mut bytes).map_err(|error| format!("无法生成配对码：{error}"))?;
    let mut pairing = String::with_capacity(36);
    for byte in bytes {
        let _ = write!(&mut pairing, "{byte:02x}");
    }
    Ok(pairing)
}

fn valid_lan_port(value: u64) -> u16 {
    if value > 0 && value < 65_536 {
        value as u16
    } else {
        0
    }
}

fn default_tunnel_args(port: u16) -> Vec<String> {
    vec![
        "tunnel".to_string(),
        "--url".to_string(),
        format!("http://127.0.0.1:{port}"),
        "--no-autoupdate".to_string(),
    ]
}

impl RemoteService {
    pub fn new(home: PathBuf, app_data: PathBuf, resource_dir: PathBuf) -> Self {
        Self::with_options(home, app_data, resource_dir, RemoteOptions::from_env())
    }

    pub(crate) fn with_options(
        home: PathBuf,
        app_data: PathBuf,
        resource_dir: PathBuf,
        options: RemoteOptions,
    ) -> Self {
        let prefs = Prefs::load(&app_data);
        Self {
            core: Arc::new(Core {
                home,
                app_data,
                resource_dir,
                options,
                prefs: Mutex::new(prefs),
                state: Mutex::new(State::new()),
                op: Mutex::new(()),
                stop_epoch: AtomicU64::new(0),
                retry_epoch: AtomicU64::new(0),
                stable_epoch: AtomicU64::new(0),
                paired_at: Arc::new(AtomicU64::new(0)),
                last_request_at: Arc::new(AtomicU64::new(0)),
            }),
        }
    }

    fn lock_op(&self) -> MutexGuard<'_, ()> {
        lock_or_recover(&self.core.op)
    }

    fn stop_epoch(&self) -> u64 {
        self.core.stop_epoch.load(Ordering::SeqCst)
    }

    fn snapshot_from(&self, state: &State) -> Value {
        let candidates = smart_candidates(&state.mode, &state.lan, &state.public_url);
        json!({
            "active": state.active(),
            "phase": state.phase,
            "mode": state.mode,
            "address": "",
            "url": state.smart_entry,
            "pairing": state.pairing,
            "smart": state.smart_entry,
            "capabilities": { "auto": true, "lan": true, "smart": true },
            "lan": state.lan.iter().map(|item| json!({
                "address": item.address,
                "url": item.url,
                "label": item.label,
            })).collect::<Vec<_>>(),
            "candidates": candidates.iter().map(|item| json!({
                "kind": item.kind,
                "url": item.url,
                "label": item.label,
            })).collect::<Vec<_>>(),
            "qr": if state.smart_entry.is_empty() { "" } else { state.qr.as_str() },
            "expiresAt": state.expires_at,
            "startedAt": state.started_at,
            "lastRequestAt": self.core.last_request_at.load(Ordering::SeqCst),
            "pairedAt": self.core.paired_at.load(Ordering::SeqCst),
            "lastError": state.last_error,
            "reconnectAttempt": state.reconnect_attempt,
            "retryExhausted": state.retry_exhausted,
            "retryAt": state.retry_at,
            "addressChanged": state.address_changed,
            "addressChangedFrom": "",
            "addressChangedTo": "",
            "addressTemporary": false,
            "addressReason": "",
            "addressWarning": state.address_warning,
            "hostname": "",
            "urlChanged": state.url_changed,
            "localPort": state.listener_port,
        })
    }

    fn snapshot_now(&self) -> Value {
        let state = lock_or_recover(&self.core.state);
        self.snapshot_from(&state)
    }

    /// The renderer's one status read. Electron's main merged the saved
    /// preference, its auto-resume error, and the platform into the remote
    /// snapshot; the Tauri bridge does the same here so the rail needs no
    /// special case.
    pub fn status(&self) -> Value {
        let (snapshot, resume_error) = {
            let state = lock_or_recover(&self.core.state);
            (self.snapshot_from(&state), state.resume_error.clone())
        };
        let (pref, saved_mode) = {
            let prefs = lock_or_recover(&self.core.prefs);
            (prefs.remote_pref, prefs.remote_mode.clone())
        };
        let mut snapshot = snapshot;
        if let Value::Object(map) = &mut snapshot {
            map.insert("pref".to_string(), json!(pref));
            map.insert("savedMode".to_string(), json!(saved_mode));
            map.insert("resumeError".to_string(), json!(resume_error));
            map.insert("platform".to_string(), json!(self.core.options.platform));
        }
        snapshot
    }

    fn error_status(&self, message: impl Into<String>) -> Value {
        let mut value = self.status();
        if let Value::Object(map) = &mut value {
            map.insert("error".to_string(), json!(message.into()));
        }
        value
    }

    fn prefs_snapshot(&self) -> Prefs {
        lock_or_recover(&self.core.prefs).clone()
    }

    fn update_prefs(&self, change: impl FnOnce(&mut Prefs) -> bool) {
        let mut prefs = lock_or_recover(&self.core.prefs);
        if change(&mut prefs) {
            if let Err(error) = prefs.save(&self.core.app_data) {
                crate::log(&format!("remote preference write failed: {error}"));
            }
        }
    }

    fn persist_pairing(&self, pairing: &str) {
        if !valid_pairing(pairing) {
            return;
        }
        self.update_prefs(|prefs| {
            if prefs.remote_pairing == pairing {
                return false;
            }
            prefs.remote_pairing = pairing.to_string();
            true
        });
    }

    /// Mirrors Electron's `markPhoneAccessEnabled` plus `rememberPairing` and
    /// `rememberLanPort` after a successful start.
    fn mark_started_prefs(&self, snapshot: &Value) {
        let pairing = snapshot
            .get("pairing")
            .and_then(Value::as_str)
            .unwrap_or("");
        let mode = snapshot.get("mode").and_then(Value::as_str).unwrap_or("");
        let phase = snapshot
            .get("phase")
            .and_then(Value::as_str)
            .unwrap_or("");
        let port = snapshot
            .get("localPort")
            .and_then(Value::as_u64)
            .map(valid_lan_port)
            .unwrap_or(0);
        let mark = !mode.is_empty() && phase != "disconnected";
        if mark {
            let mut state = lock_or_recover(&self.core.state);
            state.resume_error.clear();
        }
        if !valid_pairing(pairing) && port == 0 && !mark {
            return;
        }
        self.update_prefs(|prefs| {
            let mut changed = false;
            if valid_pairing(pairing) && prefs.remote_pairing != pairing {
                prefs.remote_pairing = pairing.to_string();
                changed = true;
            }
            if port > 0 && prefs.remote_lan_port != port {
                prefs.remote_lan_port = port;
                changed = true;
            }
            if mark {
                let mode = normalize_mode(mode);
                if !prefs.remote_pref {
                    prefs.remote_pref = true;
                    changed = true;
                }
                if prefs.remote_mode != mode {
                    prefs.remote_mode = mode;
                    changed = true;
                }
            }
            changed
        });
    }

    fn mark_retry_connected(&self, snapshot: &Value) {
        if snapshot.get("phase").and_then(Value::as_str) != Some("connected") {
            return;
        }
        let mode = snapshot.get("mode").and_then(Value::as_str).unwrap_or("");
        let mode = normalize_mode(mode);
        {
            let mut state = lock_or_recover(&self.core.state);
            state.resume_error.clear();
        }
        self.update_prefs(|prefs| {
            let mut changed = false;
            if !prefs.remote_pref {
                prefs.remote_pref = true;
                changed = true;
            }
            if prefs.remote_mode != mode {
                prefs.remote_mode = mode;
                changed = true;
            }
            changed
        });
    }

    fn mark_auto_success(&self, snapshot: &Value) {
        let pairing = snapshot
            .get("pairing")
            .and_then(Value::as_str)
            .unwrap_or("");
        let port = snapshot
            .get("localPort")
            .and_then(Value::as_u64)
            .map(valid_lan_port)
            .unwrap_or(0);
        {
            let mut state = lock_or_recover(&self.core.state);
            state.resume_error.clear();
        }
        self.update_prefs(|prefs| {
            let mut changed = false;
            if valid_pairing(pairing) && prefs.remote_pairing != pairing {
                prefs.remote_pairing = pairing.to_string();
                changed = true;
            }
            if port > 0 && prefs.remote_lan_port != port {
                prefs.remote_lan_port = port;
                changed = true;
            }
            changed
        });
    }

    /// Host ready. The service remembers the loopback port and token; the
    /// token is never logged. `generation` is the launcher Host generation that
    /// printed this URL.
    pub fn set_host(&self, port: u16, token: String, generation: u64) {
        let _op = self.lock_op();
        let mut state = lock_or_recover(&self.core.state);
        if state
            .host
            .as_ref()
            .map(|host| host.generation > generation)
            .unwrap_or(false)
        {
            return;
        }
        state.host = Some(HostInfo {
            port,
            token,
            generation,
        });
        drop(state);
    }

    /// A new Host launch is about to replace an older one. Stop only a session
    /// that belongs to an older generation; a delayed launch thread must never
    /// tear down the session of a newer Host that has already started.
    pub fn on_host_launch(&self, generation: u64) -> Option<Value> {
        let _op = self.lock_op();
        let replace = {
            let state = lock_or_recover(&self.core.state);
            matches!(state.host.as_ref(), Some(host) if host.generation < generation)
        };
        if !replace {
            return None;
        }
        self.core.stop_epoch.fetch_add(1, Ordering::SeqCst);
        self.stop_locked("host restart", true);
        Some(self.status())
    }

    /// A Host generation stopped. A stale generation cannot stop a session
    /// belonging to a newer Host, and a generation that never reached ready
    /// has nothing to stop.
    pub fn on_host_stopped_for(&self, generation: u64, reason: &str) -> Option<Value> {
        let _op = self.lock_op();
        let matches = {
            let state = lock_or_recover(&self.core.state);
            state
                .host
                .as_ref()
                .map(|host| host.generation == generation)
                .unwrap_or(false)
        };
        if !matches {
            return None;
        }
        self.core.stop_epoch.fetch_add(1, Ordering::SeqCst);
        self.stop_locked(reason, true);
        Some(self.status())
    }

    pub fn on_host_stopped(&self, reason: &str) -> Value {
        self.core.stop_epoch.fetch_add(1, Ordering::SeqCst);
        let _op = self.lock_op();
        self.stop_locked(reason, true);
        self.status()
    }

    pub fn stop(&self, reason: &str) -> Value {
        self.core.stop_epoch.fetch_add(1, Ordering::SeqCst);
        let _op = self.lock_op();
        self.stop_locked(reason, false);
        self.status()
    }

    pub fn start(&self, requested_mode: &str) -> Value {
        let entry_epoch = self.stop_epoch();
        let _op = self.lock_op();
        if self.stop_epoch() != entry_epoch {
            return self.error_status(CANCELLED);
        }
        let wanted = normalize_mode(requested_mode);
        if wanted == "direct6" {
            return self.error_status(IPV6_NOT_PORTED);
        }
        let now = now_ms();
        let reusable = {
            let state = lock_or_recover(&self.core.state);
            state.phase == "connected"
                && !state.smart_entry.is_empty()
                && state.mode == wanted
                && state.caddy.is_some()
                && state.helper.is_some()
                && (state.expires_at == 0 || now < state.expires_at)
        };
        if reusable {
            let snapshot = self.snapshot_now();
            self.mark_started_prefs(&snapshot);
            return snapshot;
        }
        let host = {
            let state = lock_or_recover(&self.core.state);
            state.host.clone()
        };
        let Some(host) = host else {
            return self.error_status("dsh 还没有就绪，请稍后再试");
        };
        let prefs = self.prefs_snapshot();
        let spec = StartSpec {
            mode: wanted,
            port: host.port,
            token: host.token,
            pairing: prefs.remote_pairing,
            lan_port: prefs.remote_lan_port,
        };
        match self.start_locked(spec, entry_epoch) {
            Ok(()) => {
                let snapshot = self.snapshot_now();
                self.mark_started_prefs(&snapshot);
                snapshot
            }
            Err(error) => self.error_status(error),
        }
    }

    pub fn auto_resume(&self) {
        let entry_epoch = self.stop_epoch();
        let _op = self.lock_op();
        if self.stop_epoch() != entry_epoch {
            return;
        }
        let prefs = self.prefs_snapshot();
        if !prefs.remote_pref {
            return;
        }
        let mode = match prefs.remote_mode.as_str() {
            "tunnel" | "direct6" | "lan" | "auto" => prefs.remote_mode.clone(),
            _ => return,
        };
        let (active, phase, host) = {
            let state = lock_or_recover(&self.core.state);
            (state.active(), state.phase.clone(), state.host.clone())
        };
        if active || phase == "reconnecting" {
            return;
        }
        let Some(host) = host else {
            return;
        };
        if mode == "direct6" {
            let message = format!("自动恢复失败：{IPV6_NOT_PORTED}");
            {
                let mut state = lock_or_recover(&self.core.state);
                state.resume_error = message.clone();
            }
            crate::log(&format!("remote: auto-resume direct6 skipped ({IPV6_NOT_PORTED})"));
            return;
        }
        let spec = StartSpec {
            mode,
            port: host.port,
            token: host.token,
            pairing: prefs.remote_pairing,
            lan_port: prefs.remote_lan_port,
        };
        match self.start_locked(spec, entry_epoch) {
            Ok(()) => {
                let snapshot = self.snapshot_now();
                self.mark_auto_success(&snapshot);
                let url_up = snapshot
                    .get("url")
                    .and_then(Value::as_str)
                    .map(|url| !url.is_empty())
                    .unwrap_or(false);
                crate::log(&format!(
                    "remote: auto-resumed {} {}",
                    snapshot.get("mode").and_then(Value::as_str).unwrap_or(""),
                    if url_up { "up" } else { "(reconnecting)" }
                ));
            }
            Err(error) => {
                if error == CANCELLED || self.stop_epoch() != entry_epoch {
                    return;
                }
                let message = format!("自动恢复失败：{error}");
                {
                    let mut state = lock_or_recover(&self.core.state);
                    state.resume_error = message.clone();
                }
                crate::log(&format!("remote: auto-resume failed: {message}"));
            }
        }
    }

    pub fn retry(&self) -> Value {
        let entry_epoch = self.stop_epoch();
        let _op = self.lock_op();
        if self.stop_epoch() != entry_epoch {
            return self.snapshot_now();
        }
        let has_session = {
            let state = lock_or_recover(&self.core.state);
            state.session.is_some()
        };
        if !has_session {
            return self.error_status("没有可恢复的连接");
        }
        self.core.retry_epoch.fetch_add(1, Ordering::SeqCst);
        self.core.stable_epoch.fetch_add(1, Ordering::SeqCst);
        {
            let mut state = lock_or_recover(&self.core.state);
            state.retry_at = 0;
            state.failure_count = 0;
            state.reconnect_attempt = 0;
            state.retry_exhausted = false;
            state.last_error.clear();
            state.phase = "reconnecting".to_string();
        }
        match self.reconnect_now_locked(entry_epoch) {
            Ok(()) => {
                let snapshot = self.snapshot_now();
                self.mark_retry_connected(&snapshot);
                snapshot
            }
            Err(error) if error == CANCELLED => self.snapshot_now(),
            Err(error) => {
                self.schedule_reconnect_locked(&error);
                self.snapshot_now()
            }
        }
    }

    pub fn revoke(&self) -> Value {
        let _op = self.lock_op();
        let credentials = {
            let state = lock_or_recover(&self.core.state);
            state
                .session
                .as_ref()
                .map(|session| (session.port, session.token.clone()))
        };
        let revoked = match credentials {
            Some((port, token)) => helper::revoke_devices(port, &token),
            None => json!({ "ok": false, "removed": [], "failed": [], "error": "not running" }),
        };
        let failed = revoked.get("ok") == Some(&Value::Bool(false));
        self.update_prefs(|prefs| {
            if prefs.remote_pairing.is_empty() {
                return false;
            }
            prefs.remote_pairing.clear();
            true
        });
        self.stop_locked("revoke", false);
        let message = if failed {
            "配对已重置；部分官方设备未能退出，请在设置 → 远程连接中确认"
        } else {
            "配对已吊销，下次启动会生成新二维码"
        };
        {
            let mut state = lock_or_recover(&self.core.state);
            state.resume_error = message.to_string();
        }
        self.status()
    }

    pub fn ack(&self) -> Value {
        {
            let mut state = lock_or_recover(&self.core.state);
            state.address_changed = false;
            state.address_warning.clear();
        }
        self.status()
    }

    pub fn ipv6_start(&self) -> Value {
        let message = IPV6_NOT_PORTED;
        {
            let mut state = lock_or_recover(&self.core.state);
            state.resume_error = message.to_string();
        }
        let pref = self.prefs_snapshot().remote_pref;
        json!({
            "ok": false,
            "phase": "failed",
            "platform": self.core.options.platform,
            "detection": null,
            "failure": {
                "code": "not-ported",
                "message": message,
                "hint": "请改用隧道、自动或局域网模式。",
            },
            "firewall": null,
            "pref": pref,
        })
    }

    pub fn ipv6_status(&self) -> Value {
        let snapshot = self.snapshot_now();
        let pref = self.prefs_snapshot().remote_pref;
        let remote_status = self.status();
        json!({
            "ok": true,
            "pref": pref,
            "phase": "idle",
            "remote": snapshot,
            "remoteStatus": remote_status,
        })
    }

    pub fn ipv6_stop(&self) -> Value {
        // Tauri never runs the IPv6 mode; only a pending test would be cleared.
        let remote_status = self.status();
        json!({ "ok": true, "phase": "idle", "remoteStatus": remote_status })
    }

    pub fn ipv6_detect(&self) -> Value {
        json!({
            "ok": false,
            "error": "Tauri 版尚未移植 IPv6 直连检测",
            "platform": self.core.options.platform,
        })
    }

    pub fn ipv6_firewall_revoke(&self) -> Value {
        json!({ "ok": false, "error": "Tauri 版尚未移植 IPv6 防火墙撤销" })
    }

    fn check_cancelled(&self, entry_epoch: u64) -> Result<(), String> {
        if self.stop_epoch() != entry_epoch {
            Err(CANCELLED.to_string())
        } else {
            Ok(())
        }
    }

    fn start_locked(&self, spec: StartSpec, entry_epoch: u64) -> Result<(), String> {
        let wanted = normalize_mode(&spec.mode);
        if wanted == "direct6" {
            return Err(IPV6_NOT_PORTED.to_string());
        }
        self.check_cancelled(entry_epoch)?;
        self.stop_locked("restart", false);
        self.check_cancelled(entry_epoch)?;
        let pairing = if valid_pairing(&spec.pairing) {
            spec.pairing.clone()
        } else {
            random_pairing()?
        };
        {
            let mut state = lock_or_recover(&self.core.state);
            state.session = Some(Session {
                port: spec.port,
                token: spec.token.clone(),
                mode: wanted.clone(),
                pairing: pairing.clone(),
                lan_port: 0,
            });
            state.phase = "starting".to_string();
            state.mode = wanted.clone();
            state.pairing = pairing.clone();
            state.public_url.clear();
            state.smart_entry.clear();
            state.qr.clear();
            state.lan.clear();
            state.started_at = 0;
            state.expires_at = 0;
            state.last_error.clear();
            state.failure_count = 0;
            state.reconnect_attempt = 0;
            state.retry_exhausted = false;
            state.retry_at = 0;
            state.previous_url.clear();
            state.url_changed = false;
            state.address_changed = false;
            state.address_warning.clear();
        }
        self.core.paired_at.store(0, Ordering::SeqCst);
        self.core.last_request_at.store(0, Ordering::SeqCst);
        self.persist_pairing(&pairing);
        if let Err(error) = self.check_cancelled(entry_epoch) {
            self.stop_locked("start cancelled", false);
            return Err(error);
        }

        let caddy_binary = match self.resolve_caddy() {
            Ok(path) => path,
            Err(error) => {
                self.stop_locked("start failed", false);
                return Err(error);
            }
        };

        let info = Arc::new(Mutex::new(HelperInfo {
            pairing: pairing.clone(),
            upstream_port: spec.port,
            upstream_token: spec.token.clone(),
            mode: wanted.clone(),
            lan: Vec::new(),
            public_url: String::new(),
            home: self.core.home.clone(),
            app_data: self.core.app_data.clone(),
            paired_at: self.core.paired_at.clone(),
            last_request_at: self.core.last_request_at.clone(),
        }));
        let handle = match self.start_helper(info.clone()) {
            Ok(handle) => handle,
            Err(error) => {
                self.stop_locked("start failed", false);
                return Err(error);
            }
        };
        let helper_port = handle.port;
        {
            let mut state = lock_or_recover(&self.core.state);
            state.helper = Some(handle);
        }
        if let Err(error) = self.check_cancelled(entry_epoch) {
            self.stop_locked("start cancelled", false);
            return Err(error);
        }

        let listener_port = match free_port(wanted != "tunnel", spec.lan_port) {
            Ok(port) => port,
            Err(error) => {
                self.stop_locked("start failed", false);
                return Err(error);
            }
        };
        {
            let mut state = lock_or_recover(&self.core.state);
            state.listener_port = listener_port;
            if let Some(session) = state.session.as_mut() {
                session.lan_port = listener_port;
            }
        }

        if let Err(error) = fs_create_dir(&self.core.app_data) {
            self.stop_locked("start failed", false);
            return Err(format!("无法写入远程配置：{error}"));
        }
        let config_path = self.core.app_data.join("remote-caddy.json");
        let listen = if wanted == "tunnel" {
            format!("127.0.0.1:{listener_port}")
        } else {
            format!(":{listener_port}")
        };
        let config = caddy_config(&listen, helper_port, spec.port);
        let config_bytes = match serde_json::to_vec_pretty(&config) {
            Ok(bytes) => bytes,
            Err(error) => {
                self.stop_locked("start failed", false);
                return Err(format!("无法生成远程配置：{error}"));
            }
        };
        if let Err(error) = std::fs::write(&config_path, config_bytes) {
            self.stop_locked("start failed", false);
            return Err(format!("无法写入远程配置：{error}"));
        }

        let caddy = match self.launch_caddy(
            &caddy_binary,
            &config_path,
            listener_port,
            entry_epoch,
        ) {
            Ok(child) => child,
            Err(error) => {
                self.stop_locked("start failed", false);
                if error == CANCELLED {
                    return Err(error);
                }
                return Err(error);
            }
        };
        if let Err(error) = self.check_cancelled(entry_epoch) {
            let mut caddy = caddy;
            kill_child(&mut caddy);
            self.stop_locked("start cancelled", false);
            return Err(error);
        }
        let caddy_pid = caddy.id();
        let generation = {
            let mut state = lock_or_recover(&self.core.state);
            state.caddy = Some(caddy);
            state.generation
        };
        self.spawn_guard(GuardKind::Caddy, generation, caddy_pid, entry_epoch);

        let lan = match wanted.as_str() {
            "lan" | "auto" => self.lan_candidates(listener_port),
            _ => Vec::new(),
        };
        let public_url = if wanted == "lan" {
            lan.first().map(|item| item.url.clone()).unwrap_or_default()
        } else {
            String::new()
        };
        {
            let mut state = lock_or_recover(&self.core.state);
            state.lan = lan.clone();
            state.public_url = public_url.clone();
            if wanted == "lan" && public_url.is_empty() {
                state.last_error = "未发现局域网地址".to_string();
            }
        }
        {
            let mut info = lock_or_recover(&info);
            info.lan = lan.clone();
            info.public_url = public_url.clone();
        }
        match wanted.as_str() {
            "lan" => crate::log(&format!(
                "remote: LAN proxy on :{listener_port}{}",
                if public_url.is_empty() {
                    " (no LAN address)".to_string()
                } else {
                    format!(" for {public_url}")
                }
            )),
            "auto" => {
                let urls: Vec<&str> = lan.iter().map(|item| item.url.as_str()).collect();
                crate::log(&format!(
                    "remote: LAN candidates {}",
                    if urls.is_empty() {
                        "(none)".to_string()
                    } else {
                        urls.join(", ")
                    }
                ));
            }
            _ => crate::log(&format!("remote: proxy on 127.0.0.1:{listener_port}")),
        }
        if let Err(error) = self.check_cancelled(entry_epoch) {
            self.stop_locked("start cancelled", false);
            return Err(error);
        }

        let started_at = now_ms();
        let expires_at = if self.core.options.remote_ttl_ms > 0 {
            started_at.saturating_add(self.core.options.remote_ttl_ms)
        } else {
            0
        };
        let ttl_generation = {
            let mut state = lock_or_recover(&self.core.state);
            state.started_at = started_at;
            state.expires_at = expires_at;
            state.generation
        };
        if self.core.options.remote_ttl_ms > 0 {
            self.spawn_ttl_timer(ttl_generation, self.core.options.remote_ttl_ms);
        }

        if wanted == "tunnel" || wanted == "auto" {
            match self.launch_tunnel(listener_port, entry_epoch) {
                Ok((mut tunnel, url)) => {
                    if let Err(error) = self.check_cancelled(entry_epoch) {
                        kill_child(&mut tunnel);
                        self.stop_locked("start cancelled", false);
                        return Err(error);
                    }
                    let tunnel_pid = tunnel.id();
                    let generation = {
                        let mut state = lock_or_recover(&self.core.state);
                        state.tunnel = Some(tunnel);
                        state.public_url = url.clone();
                        state.generation
                    };
                    self.spawn_guard(GuardKind::Tunnel, generation, tunnel_pid, entry_epoch);
                    {
                        let mut info = lock_or_recover(&info);
                        info.public_url = url.clone();
                    }
                    crate::log(&format!("remote: tunnel up {url}"));
                }
                Err(error) if error == CANCELLED => {
                    self.stop_locked("start cancelled", false);
                    return Err(error);
                }
                Err(error) => {
                    let reason = format!("cloudflared 启动失败：{error}");
                    self.schedule_reconnect_locked(&reason);
                    if wanted == "auto" && !lan.is_empty() {
                        {
                            let mut state = lock_or_recover(&self.core.state);
                            refresh_entry(&mut state);
                            state.qr = qr_svg(&state.smart_entry);
                        }
                        crate::log("remote: tunnel unavailable; LAN-only entry");
                    } else if wanted == "auto" {
                        {
                            let mut state = lock_or_recover(&self.core.state);
                            state.last_error = "未发现局域网地址，且隧道不可用".to_string();
                        }
                    }
                    return Ok(());
                }
            }
        }

        if let Err(error) = self.check_cancelled(entry_epoch) {
            self.stop_locked("start cancelled", false);
            return Err(error);
        }
        {
            let mut state = lock_or_recover(&self.core.state);
            refresh_entry(&mut state);
            state.qr = qr_svg(&state.smart_entry);
            state.phase = "connected".to_string();
            state.failure_count = 0;
            state.reconnect_attempt = 0;
            state.retry_exhausted = false;
            state.retry_at = 0;
        }
        self.core.stable_epoch.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    fn stop_locked(&self, reason: &str, clear_host: bool) {
        self.core.stable_epoch.fetch_add(1, Ordering::SeqCst);
        self.core.retry_epoch.fetch_add(1, Ordering::SeqCst);
        let (helper, caddy, tunnel, had_public) = {
            let mut state = lock_or_recover(&self.core.state);
            if clear_host {
                state.host = None;
            }
            state.generation = state.generation.wrapping_add(1);
            let helper = state.helper.take();
            let caddy = state.caddy.take();
            let tunnel = state.tunnel.take();
            let had_public = !state.public_url.is_empty();
            state.phase = "idle".to_string();
            state.mode.clear();
            state.pairing.clear();
            state.session = None;
            state.listener_port = 0;
            state.public_url.clear();
            state.smart_entry.clear();
            state.qr.clear();
            state.lan.clear();
            state.started_at = 0;
            state.expires_at = 0;
            state.last_error.clear();
            state.failure_count = 0;
            state.reconnect_attempt = 0;
            state.retry_exhausted = false;
            state.retry_at = 0;
            state.previous_url.clear();
            state.url_changed = false;
            state.address_changed = false;
            state.address_warning.clear();
            if reason == "user" || reason == "host restart" {
                state.resume_error.clear();
            }
            (helper, caddy, tunnel, had_public)
        };
        if let Some(helper) = helper {
            helper.server.unblock();
            drop(helper);
        }
        if let Some(mut caddy) = caddy {
            kill_child(&mut caddy);
        }
        if let Some(mut tunnel) = tunnel {
            kill_child(&mut tunnel);
        }
        let _ = std::fs::remove_file(self.core.app_data.join("remote-caddy.json"));
        self.core.paired_at.store(0, Ordering::SeqCst);
        self.core.last_request_at.store(0, Ordering::SeqCst);
        if reason == "user" {
            self.update_prefs(|prefs| {
                if !prefs.remote_pref {
                    return false;
                }
                prefs.remote_pref = false;
                true
            });
        }
        if had_public {
            crate::log(&format!("remote: stopped ({reason})"));
        }
    }

    fn close_proxy_locked(&self) {
        let (helper, caddy, tunnel) = {
            let mut state = lock_or_recover(&self.core.state);
            let helper = state.helper.take();
            let caddy = state.caddy.take();
            let tunnel = state.tunnel.take();
            state.listener_port = 0;
            state.public_url.clear();
            state.qr.clear();
            state.pairing.clear();
            state.lan.clear();
            state.smart_entry.clear();
            (helper, caddy, tunnel)
        };
        if let Some(helper) = helper {
            helper.server.unblock();
            drop(helper);
        }
        if let Some(mut caddy) = caddy {
            kill_child(&mut caddy);
        }
        if let Some(mut tunnel) = tunnel {
            kill_child(&mut tunnel);
        }
        let _ = std::fs::remove_file(self.core.app_data.join("remote-caddy.json"));
    }

    fn schedule_reconnect_locked(&self, reason: &str) {
        self.core.stable_epoch.fetch_add(1, Ordering::SeqCst);
        let (plan, helper_info) = {
            let mut state = lock_or_recover(&self.core.state);
            if state.session.is_none() {
                return;
            }
            let reason = if reason.is_empty() {
                "连接已断开"
            } else {
                reason
            };
            state.last_error = reason.to_string();
            state.phase = "reconnecting".to_string();
            if !state.public_url.is_empty() {
                state.previous_url = state.public_url.clone();
            }
            state.public_url.clear();
            state.qr.clear();
            state.failure_count = state.failure_count.saturating_add(1);
            let delays = if self.core.options.retry_delays_ms.is_empty() {
                DEFAULT_RETRY_DELAYS_MS.to_vec()
            } else {
                self.core.options.retry_delays_ms.clone()
            };
            let plan = reconnect_plan(state.failure_count, &delays);
            let helper_info = state.helper.as_ref().map(|handle| handle.info.clone());
            (plan, helper_info)
        };
        match plan {
            ReconnectPlan::Retry { delay_ms, attempt } => {
                if let Some(info) = helper_info {
                    let mut info = lock_or_recover(&info);
                    info.public_url.clear();
                }
                let epoch = {
                    let mut state = lock_or_recover(&self.core.state);
                    state.reconnect_attempt = attempt;
                    state.retry_at = now_ms().saturating_add(delay_ms);
                    let epoch = self.core.retry_epoch.fetch_add(1, Ordering::SeqCst) + 1;
                    let count = if self.core.options.retry_delays_ms.is_empty() {
                        DEFAULT_RETRY_DELAYS_MS.len()
                    } else {
                        self.core.options.retry_delays_ms.len()
                    };
                    crate::log(&format!(
                        "remote: {}; retry {}/{} in {}ms",
                        state.last_error, attempt, count, delay_ms
                    ));
                    epoch
                };
                self.spawn_retry_timer(delay_ms, epoch, self.stop_epoch());
            }
            other => {
                let attempt = match other {
                    ReconnectPlan::Exhausted { attempt } => attempt,
                    ReconnectPlan::Retry { attempt, .. } => attempt,
                    ReconnectPlan::None => state_attempt(&self.core.state),
                };
                let last_error = {
                    let mut state = lock_or_recover(&self.core.state);
                    state.phase = "disconnected".to_string();
                    state.retry_exhausted = true;
                    state.reconnect_attempt = attempt;
                    state.retry_at = 0;
                    state.last_error.clone()
                };
                crate::log(&format!(
                    "remote: {last_error}; retry budget exhausted"
                ));
                self.close_proxy_locked();
            }
        }
    }

    fn reconnect_now_locked(&self, entry_epoch: u64) -> Result<(), String> {
        if self.check_cancelled(entry_epoch).is_err() {
            return Err(CANCELLED.to_string());
        }
        let (session, has_caddy, has_helper, listener_port, mode) = {
            let mut state = lock_or_recover(&self.core.state);
            let Some(session) = state.session.clone() else {
                return Err("没有可恢复的连接".to_string());
            };
            state.phase = "reconnecting".to_string();
            (
                session,
                state.caddy.is_some(),
                state.helper.is_some(),
                state.listener_port,
                state.mode.clone(),
            )
        };
        if mode == "direct6" {
            return Err(IPV6_NOT_PORTED.to_string());
        }
        if !has_caddy || !has_helper || listener_port == 0 {
            let spec = StartSpec {
                mode: session.mode,
                port: session.port,
                token: session.token,
                pairing: session.pairing,
                lan_port: session.lan_port,
            };
            return self.start_locked(spec, entry_epoch);
        }
        if mode == "lan" {
            // LAN mode has no tunnel to rebuild. If Caddy and the helper are
            // still alive, the listener never went away; just settle the phase.
            {
                let mut state = lock_or_recover(&self.core.state);
                refresh_entry(&mut state);
                state.qr = qr_svg(&state.smart_entry);
                state.phase = "connected".to_string();
                state.retry_at = 0;
                state.reconnect_attempt = 0;
                state.retry_exhausted = false;
                state.last_error.clear();
            }
            self.mark_stable_soon();
            return Ok(());
        }
        if let Some(mut old) = {
            let mut state = lock_or_recover(&self.core.state);
            state.tunnel.take()
        } {
            kill_child(&mut old);
        }
        self.check_cancelled(entry_epoch)?;
        let (mut tunnel, url) = self.launch_tunnel(listener_port, entry_epoch)?;
        if let Err(error) = self.check_cancelled(entry_epoch) {
            kill_child(&mut tunnel);
            return Err(error);
        }
        let tunnel_pid = tunnel.id();
        let (generation, helper_info) = {
            let mut state = lock_or_recover(&self.core.state);
            state.url_changed = !state.previous_url.is_empty() && state.previous_url != url;
            state.tunnel = Some(tunnel);
            state.public_url = url.clone();
            refresh_entry(&mut state);
            state.qr = qr_svg(&state.smart_entry);
            state.phase = "connected".to_string();
            state.reconnect_attempt = 0;
            state.retry_exhausted = false;
            state.last_error.clear();
            state.retry_at = 0;
            (
                state.generation,
                state.helper.as_ref().map(|handle| handle.info.clone()),
            )
        };
        if let Some(info) = helper_info {
            let mut info = lock_or_recover(&info);
            info.public_url = url.clone();
        }
        self.spawn_guard(GuardKind::Tunnel, generation, tunnel_pid, entry_epoch);
        self.mark_stable_soon();
        let changed = {
            let state = lock_or_recover(&self.core.state);
            state.url_changed
        };
        crate::log(&format!(
            "remote: tunnel reconnected {url}{}",
            if changed {
                " (new URL; rescan required)"
            } else {
                ""
            }
        ));
        Ok(())
    }

    fn mark_stable_soon(&self) {
        let epoch = self.core.stable_epoch.fetch_add(1, Ordering::SeqCst) + 1;
        let delay = self.core.options.stable_reset_ms;
        let service = self.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(delay));
            let _op = service.lock_op();
            if service.core.stable_epoch.load(Ordering::SeqCst) != epoch {
                return;
            }
            let mut state = lock_or_recover(&service.core.state);
            if state.phase != "connected" {
                return;
            }
            state.failure_count = 0;
            state.reconnect_attempt = 0;
            drop(state);
            crate::log("remote: connection stable; retry budget reset");
        });
    }

    fn spawn_retry_timer(&self, delay_ms: u64, retry_epoch: u64, stop_epoch: u64) {
        let service = self.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(delay_ms));
            let _op = service.lock_op();
            if service.core.retry_epoch.load(Ordering::SeqCst) != retry_epoch {
                return;
            }
            if service.stop_epoch() != stop_epoch {
                return;
            }
            {
                let mut state = lock_or_recover(&service.core.state);
                state.retry_at = 0;
            }
            let entry_epoch = service.stop_epoch();
            match service.reconnect_now_locked(entry_epoch) {
                Ok(()) => {}
                Err(error) if error == CANCELLED => {}
                Err(error) => service.schedule_reconnect_locked(&error),
            }
        });
    }

    fn spawn_ttl_timer(&self, generation: u64, ttl_ms: u64) {
        let service = self.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(ttl_ms));
            let _op = service.lock_op();
            {
                let state = lock_or_recover(&service.core.state);
                if state.generation != generation || state.expires_at == 0 {
                    return;
                }
            }
            service.stop_locked("expired", false);
        });
    }

    fn spawn_guard(&self, kind: GuardKind, generation: u64, pid: u32, stop_epoch: u64) {
        let service = self.clone();
        let poll = self.core.options.guard_poll_ms.max(1);
        thread::spawn(move || loop {
            thread::sleep(Duration::from_millis(poll));
            let status = {
                let mut state = lock_or_recover(&service.core.state);
                if state.generation != generation {
                    return;
                }
                let child = match kind {
                    GuardKind::Caddy => state.caddy.as_mut(),
                    GuardKind::Tunnel => state.tunnel.as_mut(),
                };
                let Some(child) = child else {
                    return;
                };
                if child.id() != pid {
                    return;
                }
                match child.try_wait() {
                    Ok(Some(status)) => Some(status),
                    Ok(None) => None,
                    Err(error) => {
                        drop(state);
                        crate::log(&format!("remote: process guard failed: {error}"));
                        return;
                    }
                }
            };
            if let Some(status) = status {
                service.handle_guard_exit(kind, generation, pid, status, stop_epoch);
                return;
            }
        });
    }

    fn handle_guard_exit(
        &self,
        kind: GuardKind,
        generation: u64,
        pid: u32,
        status: ExitStatus,
        stop_epoch: u64,
    ) {
        let _op = self.lock_op();
        if self.stop_epoch() != stop_epoch {
            return;
        }
        let removed = {
            let mut state = lock_or_recover(&self.core.state);
            if state.generation != generation {
                return;
            }
            let child = match kind {
                GuardKind::Caddy => state.caddy.as_mut(),
                GuardKind::Tunnel => state.tunnel.as_mut(),
            };
            let Some(child) = child else {
                return;
            };
            if child.id() != pid {
                return;
            }
            match kind {
                GuardKind::Caddy => state.caddy.take(),
                GuardKind::Tunnel => state.tunnel.take(),
            }
            .is_some()
        };
        if !removed {
            return;
        }
        let code = exit_code_label(&status);
        let reason = match kind {
            GuardKind::Caddy => format!("Caddy 已退出（{code}）"),
            GuardKind::Tunnel => format!("cloudflared 已退出（code {code}）"),
        };
        crate::log(&format!("remote: {reason}"));
        self.schedule_reconnect_locked(&reason);
    }

    fn resolve_caddy(&self) -> Result<PathBuf, String> {
        if let Some(path) = &self.core.options.caddy_override {
            if usable_file(path, 1) {
                return Ok(path.clone());
            }
            return Err(format!("AURAFOLIO_CADDY 不可用：{}", path.display()));
        }
        if let Some(path) = &self.core.options.caddy_binary {
            if usable_file(path, 1) {
                return Ok(path.clone());
            }
            return Err(format!("AURAFOLIO_CADDY 不可用：{}", path.display()));
        }
        for candidate in self.bundled_candidates("caddy", "caddy") {
            if usable_file(&candidate, MIN_CADDY_BYTES) {
                return Ok(candidate);
            }
        }
        Err(format!(
            "未找到 Caddy（resources/caddy/{}）；先运行 node scripts/prepare-caddy.cjs",
            self.core.options.bundle_key()
        ))
    }

    fn resolve_cloudflared(&self) -> Result<PathBuf, String> {
        if let Some(path) = &self.core.options.tunnel_binary {
            if usable_file(path, 1) {
                return Ok(path.clone());
            }
            return Err(format!(
                "未找到 cloudflared（resources/cloudflared/{}）；先运行 node scripts/prepare-cloudflared.cjs",
                self.core.options.bundle_key()
            ));
        }
        for candidate in self.bundled_candidates("cloudflared", "cloudflared") {
            if usable_file(&candidate, MIN_CLOUDFLARED_BYTES) {
                crate::log(&format!(
                    "remote: using bundled cloudflared ({})",
                    candidate.display()
                ));
                return Ok(candidate);
            }
        }
        let cached = self.core.app_data.join("tools").join(binary_name("cloudflared"));
        if usable_file(&cached, MIN_CLOUDFLARED_BYTES) {
            crate::log(&format!(
                "remote: using cached cloudflared ({})",
                cached.display()
            ));
            return Ok(cached);
        }
        Err(format!(
            "未找到 cloudflared（resources/cloudflared/{}）；先运行 node scripts/prepare-cloudflared.cjs",
            self.core.options.bundle_key()
        ))
    }

    fn bundled_candidates(&self, kind: &str, base: &str) -> Vec<PathBuf> {
        let key = self.core.options.bundle_key();
        let name = binary_name(base);
        let mut candidates = vec![
            self.core.resource_dir.join(kind).join(&key).join(&name),
            self.core
                .resource_dir
                .join("resources")
                .join(kind)
                .join(&key)
                .join(&name),
            self.core
                .resource_dir
                .join("launcher")
                .join("assets")
                .join(kind)
                .join(&key)
                .join(&name),
        ];
        if let Ok(exe) = std::env::current_exe() {
            for ancestor in exe.ancestors().skip(1).take(8) {
                candidates.push(ancestor.join("resources").join(kind).join(&key).join(&name));
                candidates.push(
                    ancestor
                        .join("launcher")
                        .join("assets")
                        .join(kind)
                        .join(&key)
                        .join(&name),
                );
                candidates.push(
                    ancestor
                        .join("assets")
                        .join(kind)
                        .join(&key)
                        .join(&name),
                );
                candidates.push(
                    ancestor
                        .join("aura-folio")
                        .join("launcher")
                        .join("assets")
                        .join(kind)
                        .join(&key)
                        .join(&name),
                );
            }
        }
        let mut unique: Vec<PathBuf> = Vec::new();
        for candidate in candidates {
            if !unique.contains(&candidate) {
                unique.push(candidate);
            }
        }
        unique
    }

    fn lan_candidates(&self, port: u16) -> Vec<LanCandidate> {
        let mut list = match &self.core.options.lan_provider {
            Some(provider) => provider(port),
            None => default_lan_candidates(port),
        };
        // Injected providers get the same ordering promise as the built-in
        // interface scan: real LAN beats virtual adapters, then address order.
        list.sort_by(|left, right| {
            right
                .priority
                .cmp(&left.priority)
                .then_with(|| left.address.cmp(&right.address))
        });
        list
    }

    fn tunnel_command(&self, port: u16) -> Result<(PathBuf, Vec<String>), String> {
        if let Some(binary) = &self.core.options.tunnel_override {
            return Ok((
                binary.clone(),
                self.core
                    .options
                    .tunnel_override_args
                    .clone()
                    .unwrap_or_default(),
            ));
        }
        if let Some(binary) = &self.core.options.tunnel_binary {
            return Ok((
                binary.clone(),
                self.core
                    .options
                    .tunnel_args
                    .clone()
                    .unwrap_or_else(|| default_tunnel_args(port)),
            ));
        }
        let binary = self.resolve_cloudflared()?;
        Ok((binary, default_tunnel_args(port)))
    }

    fn launch_tunnel(&self, port: u16, entry_epoch: u64) -> Result<(Child, String), String> {
        self.check_cancelled(entry_epoch)?;
        let (binary, args) = self.tunnel_command(port)?;
        self.check_cancelled(entry_epoch)?;
        let mut child = self.spawn_tunnel(&binary, &args, entry_epoch)?;
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let buffer = Arc::new(Mutex::new(Vec::new()));
        let output_thread = stdout.map(|stdout| spawn_output_reader(stdout, buffer.clone()));
        let error_thread = stderr.map(|stderr| spawn_output_reader(stderr, buffer.clone()));
        let deadline = Instant::now() + Duration::from_millis(self.core.options.tunnel_timeout_ms);
        let outcome: Result<String, String>;
        loop {
            let found = {
                let guard = lock_or_recover(&buffer);
                let text = String::from_utf8_lossy(&guard);
                find_tunnel_url(&text)
            };
            if let Some(url) = found {
                outcome = Ok(url);
                break;
            }
            if self.stop_epoch() != entry_epoch {
                outcome = Err(CANCELLED.to_string());
                break;
            }
            match child.try_wait() {
                Ok(Some(status)) => {
                    outcome = Err(format!(
                        "cloudflared exited with {}",
                        exit_code_label(&status)
                    ));
                    break;
                }
                Ok(None) => {}
                Err(error) => {
                    outcome = Err(error.to_string());
                    break;
                }
            }
            if Instant::now() >= deadline {
                outcome = Err("tunnel did not report a URL".to_string());
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        match outcome {
            Ok(url) => {
                drop(output_thread);
                drop(error_thread);
                Ok((child, url))
            }
            Err(error) => {
                kill_child(&mut child);
                if let Some(handle) = output_thread {
                    let _ = handle.join();
                }
                if let Some(handle) = error_thread {
                    let _ = handle.join();
                }
                Err(error)
            }
        }
    }

    fn spawn_tunnel(
        &self,
        binary: &Path,
        args: &[String],
        entry_epoch: u64,
    ) -> Result<Child, String> {
        let mut attempt = 0;
        loop {
            self.check_cancelled(entry_epoch)?;
            let mut command = Command::new(binary);
            command.args(args);
            command.stdin(Stdio::null());
            command.stdout(Stdio::piped());
            command.stderr(Stdio::piped());
            hide_command(&mut command);
            match command.spawn() {
                Ok(child) => return Ok(child),
                Err(error) if tunnel_busy(&error) && attempt < 5 => {
                    attempt += 1;
                    thread::sleep(Duration::from_millis(900));
                }
                Err(error) => return Err(error.to_string()),
            }
        }
    }

    fn launch_caddy(
        &self,
        binary: &Path,
        config: &Path,
        port: u16,
        entry_epoch: u64,
    ) -> Result<Child, String> {
        let mut command = Command::new(binary);
        command.arg("run").arg("--config").arg(config);
        command.stdin(Stdio::null());
        command.stdout(Stdio::null());
        command.stderr(Stdio::null());
        hide_command(&mut command);
        let mut child = command
            .spawn()
            .map_err(|error| format!("Caddy 启动失败：{error}"))?;
        let deadline = Instant::now() + Duration::from_millis(CADDY_WAIT_MS);
        loop {
            if self.stop_epoch() != entry_epoch {
                kill_child(&mut child);
                return Err(CANCELLED.to_string());
            }
            match child.try_wait() {
                Ok(Some(status)) => {
                    return Err(format!("Caddy 退出（{}）", exit_code_label(&status)))
                }
                Ok(None) => {}
                Err(error) => {
                    kill_child(&mut child);
                    return Err(format!("Caddy 启动失败：{error}"));
                }
            }
            let address = SocketAddr::from(([127, 0, 0, 1], port));
            if TcpStream::connect_timeout(&address, Duration::from_millis(200)).is_ok() {
                return Ok(child);
            }
            if Instant::now() >= deadline {
                kill_child(&mut child);
                return Err("本机代理启动超时".to_string());
            }
            thread::sleep(Duration::from_millis(50));
        }
    }

    fn start_helper(&self, info: Arc<Mutex<HelperInfo>>) -> Result<HelperHandle, String> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .map_err(|error| format!("无法启动远程 helper：{error}"))?;
        let port = listener
            .local_addr()
            .map_err(|error| format!("无法启动远程 helper：{error}"))?
            .port();
        let server = Server::from_listener(listener, None)
            .map_err(|error| format!("无法启动远程 helper：{error}"))?;
        let server = Arc::new(server);
        let info_for_loop = info.clone();
        let server_for_loop = server.clone();
        thread::spawn(move || {
            for request in server_for_loop.incoming_requests() {
                let request_info = info_for_loop.clone();
                thread::spawn(move || helper::handle_request(request, request_info));
            }
        });
        Ok(HelperHandle {
            port,
            server,
            info,
        })
    }
}

fn state_attempt(state: &Mutex<State>) -> u64 {
    lock_or_recover(state).reconnect_attempt
}

fn reconnect_plan(failures: u64, delays: &[u64]) -> ReconnectPlan {
    if failures == 0 {
        return ReconnectPlan::None;
    }
    let delays = if delays.is_empty() {
        &DEFAULT_RETRY_DELAYS_MS[..]
    } else {
        delays
    };
    let count = delays.len() as u64;
    if failures > count {
        ReconnectPlan::Exhausted { attempt: count }
    } else {
        ReconnectPlan::Retry {
            delay_ms: delays[(failures as usize).min(delays.len()) - 1],
            attempt: failures,
        }
    }
}

fn smart_candidates(mode: &str, lan: &[LanCandidate], public_url: &str) -> Vec<SmartCandidate> {
    let mut list: Vec<SmartCandidate> = lan
        .iter()
        .map(|item| SmartCandidate {
            kind: item.kind.clone(),
            label: item.label.clone(),
            url: item.url.clone(),
            priority: item.priority,
        })
        .collect();
    if !public_url.is_empty() && (mode == "auto" || mode == "tunnel") {
        list.push(SmartCandidate {
            kind: "tunnel".to_string(),
            label: "公网隧道".to_string(),
            url: public_url.to_string(),
            priority: 1,
        });
    }
    list
}

fn refresh_entry(state: &mut State) {
    if state.pairing.is_empty() {
        state.smart_entry.clear();
        return;
    }
    let suffix = if state.mode == "auto" || state.mode == "direct6" {
        format!("/__aura/smart?p={}", state.pairing)
    } else {
        format!("/__aura/claim?p={}", state.pairing)
    };
    let base = if state.mode == "auto" {
        if !state.public_url.is_empty() {
            state.public_url.clone()
        } else {
            state
                .lan
                .first()
                .map(|item| item.url.clone())
                .unwrap_or_default()
        }
    } else if state.mode == "direct6" {
        String::new()
    } else {
        state.public_url.clone()
    };
    state.smart_entry = if base.is_empty() {
        String::new()
    } else {
        format!("{base}{suffix}")
    };
}

fn caddy_config(listen: &str, helper_port: u16, upstream_port: u16) -> Value {
    let upstream = format!("127.0.0.1:{upstream_port}");
    let helper_upstream = format!("127.0.0.1:{helper_port}");
    let rewrite = json!({
        "handler": "headers",
        "response": {
            "deferred": true,
            "replace": {
                "Set-Cookie": [
                    {
                        "search_regexp": r"(?i)(.*);\s*Domain=[^;]+(.*)$",
                        "replace": "${1}${2}",
                    },
                    {
                        "search_regexp": r"(?i)SameSite=Strict",
                        "replace": "SameSite=Lax",
                    },
                ],
                "Location": [
                    {
                        "search_regexp": format!(r"^https?://127\.0\.0\.1:{upstream_port}/?$"),
                        "replace": "/",
                    },
                    {
                        "search_regexp": format!(r"^https?://127\.0\.0\.1:{upstream_port}(/.*)$"),
                        "replace": "${1}",
                    },
                ],
            },
        },
    });
    let proxy = |with_headers: bool| {
        if with_headers {
            json!({
                "handler": "reverse_proxy",
                "upstreams": [{ "dial": upstream }],
                "headers": {
                    "request": {
                        "set": {
                            "Host": [upstream],
                            "Origin": [format!("http://{upstream}")],
                        },
                    },
                },
            })
        } else {
            json!({
                "handler": "reverse_proxy",
                "upstreams": [{ "dial": upstream }],
            })
        }
    };
    json!({
        "admin": { "disabled": true },
        "logging": { "logs": { "default": { "level": "ERROR" } } },
        "apps": {
            "http": {
                "servers": {
                    "aurafolio": {
                        "listen": [listen],
                        "routes": [
                            {
                                "match": [{ "path": ["/__aura/*"] }],
                                "handle": [{
                                    "handler": "reverse_proxy",
                                    "upstreams": [{ "dial": helper_upstream }],
                                }],
                            },
                            {
                                "match": [{ "path": ["/"], "query": { "p": ["*"] } }],
                                "handle": [{
                                    "handler": "reverse_proxy",
                                    "upstreams": [{ "dial": helper_upstream }],
                                }],
                            },
                            { "handle": [rewrite, proxy(true)] },
                        ],
                    },
                },
            },
        },
    })
}

fn qr_svg(text: &str) -> String {
    if text.is_empty() {
        return String::new();
    }
    let Ok(qr) = QrCode::encode_text(text, QrCodeEcc::Medium) else {
        return String::new();
    };
    let size = qr.size();
    let total = size + QR_QUIET_ZONE * 2;
    let mut path = String::new();
    for y in 0..size {
        for x in 0..size {
            if qr.get_module(x, y) {
                let _ = write!(
                    &mut path,
                    "M{},{}h1v1h-1z",
                    x + QR_QUIET_ZONE,
                    y + QR_QUIET_ZONE
                );
            }
        }
    }
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{width}" viewBox="0 0 {total} {total}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="{background}"/><path d="{path}" fill="{foreground}"/></svg>"#,
        width = QR_WIDTH,
        total = total,
        background = QR_BACKGROUND,
        foreground = QR_FOREGROUND,
        path = path,
    )
}

fn scan_segment(address: &str) -> Vec<u16> {
    address
        .split('.')
        .filter_map(|part| part.parse::<u16>().ok())
        .collect()
}

fn lan_score(address: &str) -> i64 {
    let parts = scan_segment(address);
    if parts.len() != 4 {
        return 0;
    }
    if parts[0] == 198 && (18..=31).contains(&parts[1]) {
        return -1;
    }
    if parts[0] == 192 && parts[1] == 168 {
        return 30;
    }
    if parts[0] == 10 {
        return 20;
    }
    if parts[0] == 172 && (16..=31).contains(&parts[1]) {
        return 10;
    }
    0
}

fn default_lan_candidates(port: u16) -> Vec<LanCandidate> {
    let mut list = Vec::new();
    let Ok(interfaces) = if_addrs::get_if_addrs() else {
        return list;
    };
    for interface in interfaces {
        let IpAddr::V4(address) = interface.ip() else {
            continue;
        };
        if address.is_loopback() {
            continue;
        }
        let text = address.to_string();
        let score = lan_score(&text);
        if score < 0 {
            continue;
        }
        list.push(LanCandidate {
            kind: "lan".to_string(),
            label: format!("局域网 · {}", interface.name),
            url: format!("http://{text}:{port}"),
            address: text,
            priority: score,
        });
    }
    list
}

fn free_port(ipv6: bool, preferred: u16) -> Result<u16, String> {
    let address = |port: u16| {
        if ipv6 {
            SocketAddr::new(IpAddr::V6(Ipv6Addr::UNSPECIFIED), port)
        } else {
            SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port)
        }
    };
    let listen = |port: u16| -> std::io::Result<u16> {
        let listener = TcpListener::bind(address(port))?;
        listener
            .local_addr()
            .map(|address| address.port())
            .map_err(|error| std::io::Error::other(error.to_string()))
    };
    match listen(preferred) {
        Ok(port) => Ok(port),
        Err(error)
            if preferred > 0 && error.kind() == std::io::ErrorKind::AddrInUse =>
        {
            listen(0).map_err(|error| format!("无法选择监听端口：{error}"))
        }
        Err(error) => Err(format!("无法选择监听端口：{error}")),
    }
}

fn fs_create_dir(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(path)
}

fn binary_name(base: &str) -> String {
    if cfg!(windows) || std::env::consts::OS == "windows" {
        format!("{base}.exe")
    } else {
        base.to_string()
    }
}

fn usable_file(path: &Path, min_bytes: u64) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() || metadata.len() < min_bytes {
        return false;
    }
    #[cfg(unix)]
    {
        if metadata.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    true
}

fn hide_command(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = command;
    }
}

fn kill_child(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn exit_code_label(status: &ExitStatus) -> String {
    status
        .code()
        .map(|code| code.to_string())
        .unwrap_or_else(|| "null".to_string())
}

fn tunnel_busy(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::PermissionDenied
        || matches!(error.raw_os_error(), Some(32) | Some(33))
}

fn spawn_output_reader<R: Read + Send + 'static>(
    mut reader: R,
    buffer: Arc<Mutex<Vec<u8>>>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut chunk = [0u8; 4096];
        loop {
            match reader.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(count) => {
                    let mut buffer = lock_or_recover(&buffer);
                    if buffer.len() < TUNNEL_BUFFER_LIMIT {
                        let room = TUNNEL_BUFFER_LIMIT - buffer.len();
                        buffer.extend_from_slice(&chunk[..count.min(room)]);
                    }
                }
            }
        }
    })
}

fn find_tunnel_url(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let needle = "https://";
    let mut cursor = 0;
    while let Some(offset) = lower[cursor..].find(needle) {
        let start = cursor + offset;
        let mut index = start + needle.len();
        let label_start = index;
        let bytes = lower.as_bytes();
        while index < bytes.len() {
            let byte = bytes[index];
            if byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-' {
                index += 1;
            } else {
                break;
            }
        }
        if index > label_start && lower[index..].starts_with(".trycloudflare.com") {
            let end = index + ".trycloudflare.com".len();
            return Some(text[start..end].to_string());
        }
        cursor = start + needle.len();
    }
    None
}

fn percent_encode_component(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(byte as char);
        } else {
            let _ = write!(&mut out, "%{byte:02X}");
        }
    }
    out
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = (bytes[index + 1] as char).to_digit(16);
            let low = (bytes[index + 2] as char).to_digit(16);
            if let (Some(high), Some(low)) = (high, low) {
                out.push(((high << 4) | low) as u8);
                index += 3;
                continue;
            }
        }
        if bytes[index] == b'+' {
            out.push(b' ');
        } else {
            out.push(bytes[index]);
        }
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write as _;

    struct RemoteHarness {
        service: RemoteService,
        home: PathBuf,
        app_data: PathBuf,
    }

    impl RemoteHarness {
        fn new(name: &str, options: RemoteOptions) -> Self {
            let home = temp_dir(name);
            let app_data = home.join("appdata");
            let service = RemoteService::with_options(
                home.clone(),
                app_data.clone(),
                home.clone(),
                options,
            );
            Self {
                service,
                home,
                app_data,
            }
        }
    }

    impl Drop for RemoteHarness {
        fn drop(&mut self) {
            self.service.stop("test cleanup");
            let _ = fs::remove_dir_all(&self.home);
        }
    }

    #[derive(Default)]
    struct MockLog {
        logins: u32,
        api_calls: Vec<(String, Value)>,
    }

    struct MockDsh {
        port: u16,
        log: Arc<Mutex<MockLog>>,
        server: Arc<Server>,
        worker: Option<thread::JoinHandle<()>>,
    }

    impl MockDsh {
        fn start() -> Self {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            let server = Arc::new(Server::from_listener(listener, None).unwrap());
            let log = Arc::new(Mutex::new(MockLog::default()));
            let worker_server = server.clone();
            let worker_log = log.clone();
            let worker = thread::spawn(move || {
                for request in worker_server.incoming_requests() {
                    serve_mock(request, port, worker_log.clone());
                }
            });
            Self {
                port,
                log,
                server,
                worker: Some(worker),
            }
        }

        fn logins(&self) -> u32 {
            lock_or_recover(&self.log).logins
        }

        fn api_calls(&self) -> Vec<(String, Value)> {
            lock_or_recover(&self.log).api_calls.clone()
        }
    }

    impl Drop for MockDsh {
        fn drop(&mut self) {
            self.server.unblock();
            if let Some(worker) = self.worker.take() {
                let _ = worker.join();
            }
        }
    }

    fn mock_header(request: &tiny_http::Request, name: &str) -> Option<String> {
        request
            .headers()
            .iter()
            .find(|header| header.field.as_str().as_str().eq_ignore_ascii_case(name))
            .map(|header| header.value.as_str().to_string())
    }

    fn mock_respond(
        request: tiny_http::Request,
        status: u16,
        headers: Vec<(String, String)>,
        body: String,
    ) {
        let mut response = tiny_http::Response::from_data(body.into_bytes())
            .with_status_code(status);
        for (name, value) in headers {
            if let Ok(header) =
                tiny_http::Header::from_bytes(name.as_bytes(), value.as_bytes())
            {
                response.add_header(header);
            }
        }
        let _ = request.respond(response);
    }

    fn serve_mock(mut request: tiny_http::Request, port: u16, log: Arc<Mutex<MockLog>>) {
        let original = request.url().to_string();
        let (path, query) = original
            .split_once('?')
            .unwrap_or((original.as_str(), ""));
        let expected_host = format!("127.0.0.1:{port}");
        let expected_origin = format!("http://{expected_host}");
        let host = mock_header(&request, "host");
        let origin = mock_header(&request, "origin");
        if host.as_deref() != Some(expected_host.as_str())
            || origin
                .as_deref()
                .is_some_and(|value| value != expected_origin.as_str())
        {
            mock_respond(
                request,
                403,
                vec![("content-type".into(), "text/plain".into())],
                format!("upstream saw rewritten headers wrong: host={host:?} origin={origin:?}"),
            );
            return;
        }
        let cookie = mock_header(&request, "cookie").unwrap_or_default();
        let authenticated = cookie.split(';').any(|part| part.trim() == "sess=1");
        if path == "/"
            && query.split('&').any(|part| part == "token=T")
            && !authenticated
        {
            lock_or_recover(&log).logins += 1;
            mock_respond(
                request,
                303,
                vec![
                    ("location".into(), "./".into()),
                    (
                        "set-cookie".into(),
                        "sess=1; Domain=127.0.0.1; Path=/; HttpOnly; SameSite=Strict"
                            .into(),
                    ),
                ],
                String::new(),
            );
            return;
        }
        if !authenticated {
            mock_respond(
                request,
                401,
                vec![("content-type".into(), "text/plain".into())],
                "auth required".into(),
            );
            return;
        }
        if path == "/redir" {
            mock_respond(
                request,
                302,
                vec![("location".into(), format!("http://{expected_host}/foo"))],
                String::new(),
            );
            return;
        }
        if path == "/ws" {
            let upgrade = mock_header(&request, "upgrade").unwrap_or_default();
            let connection = mock_header(&request, "connection").unwrap_or_default();
            if !upgrade.eq_ignore_ascii_case("websocket")
                || !connection.to_ascii_lowercase().contains("upgrade")
            {
                mock_respond(
                    request,
                    400,
                    vec![("content-type".into(), "text/plain".into())],
                    "websocket upgrade required".into(),
                );
                return;
            }
            let accept = tiny_http::Header::from_bytes(
                &b"Sec-WebSocket-Accept"[..],
                &b"s3pPLMBiTxaQ9kYGzzhZRbK+xOo="[..],
            )
            .unwrap();
            let response = tiny_http::Response::empty(101).with_header(accept);
            let mut stream = request.upgrade("websocket", response);
            thread::spawn(move || {
                let mut buffer = [0u8; 512];
                loop {
                    match stream.read(&mut buffer) {
                        Ok(0) | Err(_) => break,
                        Ok(count) => {
                            if stream.write_all(&buffer[..count]).is_err()
                                || stream.flush().is_err()
                            {
                                break;
                            }
                        }
                    }
                }
            });
            return;
        }
        if path.starts_with("/api/") {
            let mut raw = String::new();
            if request.as_reader().read_to_string(&mut raw).is_err() {
                mock_respond(
                    request,
                    400,
                    vec![("content-type".into(), "text/plain".into())],
                    "bad body".into(),
                );
                return;
            }
            let payload: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            let method = payload
                .get("method")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            lock_or_recover(&log)
                .api_calls
                .push((method.clone(), payload.clone()));
            let result = match method.as_str() {
                "deviceHub/list" => json!({
                    "ok": true,
                    "value": {
                        "currentDeviceId": "phone-current",
                        "devices": [
                            { "id": "phone-current", "kind": "phone" },
                            { "id": "phone-old", "kind": "phone" },
                            { "id": "tablet-1", "kind": "tablet" },
                        ],
                    },
                }),
                "deviceHub/requestLogout" => json!({
                    "ok": payload
                        .pointer("/payload/args/deviceId")
                        .and_then(Value::as_str)
                        == Some("phone-old"),
                }),
                _ => json!({ "ok": false, "error": { "code": "unknown" } }),
            };
            mock_respond(
                request,
                200,
                vec![("content-type".into(), "application/json".into())],
                json!({ "result": result }).to_string(),
            );
            return;
        }
        mock_respond(
            request,
            200,
            vec![
                ("content-type".into(), "text/html; charset=utf-8".into()),
                (
                    "set-cookie".into(),
                    "probe=1; Domain=127.0.0.1; Path=/; SameSite=Strict".into(),
                ),
            ],
            "<!doctype html><html><body>app ok</body></html>".into(),
        );
    }

    struct PhoneReply {
        status: u16,
        headers: Vec<(String, String)>,
        body: String,
    }

    impl PhoneReply {
        fn header(&self, name: &str) -> Option<&str> {
            self.headers
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| value.as_str())
        }

        fn cookies(&self) -> Vec<&str> {
            self.headers
                .iter()
                .filter(|(key, _)| key == "set-cookie")
                .map(|(_, value)| value.as_str())
                .collect()
        }
    }

    fn phone_agent() -> ureq::Agent {
        ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(5))
            .redirects(0)
            .build()
    }

    fn phone_call(
        agent: &ureq::Agent,
        port: u16,
        method: &str,
        path: &str,
        headers: &[(&str, &str)],
        body: Option<&str>,
    ) -> PhoneReply {
        let url = format!("http://127.0.0.1:{port}{path}");
        let mut request = agent
            .request(method, &url)
            .set("Host", "phone.example")
            .set("Origin", "http://phone.example")
            .set("Connection", "close");
        for (name, value) in headers {
            request = request.set(name, value);
        }
        let outcome = match body {
            Some(body) => request.send_string(body),
            None => request.call(),
        };
        let response = match outcome {
            Ok(response) | Err(ureq::Error::Status(_, response)) => response,
            Err(error) => panic!("phone request failed: {error}"),
        };
        let status = response.status();
        let mut collected = Vec::new();
        for name in response.headers_names() {
            for value in response.all(&name) {
                collected.push((name.to_ascii_lowercase(), value.to_string()));
            }
        }
        let body = response.into_string().unwrap_or_default();
        PhoneReply {
            status,
            headers: collected,
            body,
        }
    }

    fn wait_until(timeout: Duration, mut condition: impl FnMut() -> bool) -> bool {
        let deadline = Instant::now() + timeout;
        loop {
            if condition() {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            thread::sleep(Duration::from_millis(20));
        }
    }

    fn test_lan_provider() -> LanProvider {
        Arc::new(|port| {
            vec![LanCandidate {
                kind: "lan".into(),
                label: "局域网 · test".into(),
                address: "192.168.1.9".into(),
                url: format!("http://192.168.1.9:{port}"),
                priority: 30,
            }]
        })
    }

    fn tunnel_pid(service: &RemoteService) -> Option<u32> {
        lock_or_recover(&service.core.state)
            .tunnel
            .as_ref()
            .map(|child| child.id())
    }

    fn caddy_pid(service: &RemoteService) -> Option<u32> {
        lock_or_recover(&service.core.state)
            .caddy
            .as_ref()
            .map(|child| child.id())
    }

    fn kill_tunnel(service: &RemoteService) -> Option<u32> {
        let mut state = lock_or_recover(&service.core.state);
        let child = state.tunnel.as_mut()?;
        let pid = child.id();
        child.kill().ok()?;
        Some(pid)
    }

    fn kill_caddy(service: &RemoteService) -> Option<u32> {
        let mut state = lock_or_recover(&service.core.state);
        let child = state.caddy.as_mut()?;
        let pid = child.id();
        child.kill().ok()?;
        Some(pid)
    }

    fn temp_dir(name: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!(
            "auraf-remote-{name}-{}-{}",
            std::process::id(),
            now_ms()
        ));
        fs::create_dir_all(&base).unwrap();
        base
    }

    fn test_options() -> RemoteOptions {
        RemoteOptions {
            platform: if cfg!(windows) {
                "win32".to_string()
            } else if cfg!(target_os = "macos") {
                "darwin".to_string()
            } else {
                "linux".to_string()
            },
            arch: "x64".to_string(),
            caddy_override: None,
            caddy_binary: Some(dev_caddy_path()),
            tunnel_override: None,
            tunnel_override_args: None,
            tunnel_binary: None,
            tunnel_args: None,
            retry_delays_ms: vec![120, 240],
            stable_reset_ms: 300,
            tunnel_timeout_ms: 3_000,
            remote_ttl_ms: 0,
            guard_poll_ms: 25,
            lan_provider: None,
        }
    }

    fn dev_asset(kind: &str, base: &str) -> PathBuf {
        let key = if cfg!(windows) {
            "win32-x64"
        } else if cfg!(target_os = "macos") {
            "darwin-x64"
        } else {
            "linux-x64"
        };
        let name = binary_name(base);
        let mut candidates = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            for ancestor in exe.ancestors().skip(1).take(8) {
                candidates.push(
                    ancestor
                        .join("launcher")
                        .join("assets")
                        .join(kind)
                        .join(key)
                        .join(&name),
                );
                candidates.push(
                    ancestor
                        .join("aura-folio")
                        .join("launcher")
                        .join("assets")
                        .join(kind)
                        .join(key)
                        .join(&name),
                );
            }
        }
        candidates
            .into_iter()
            .find(|candidate| candidate.exists())
            .unwrap_or_else(|| {
                PathBuf::from(format!("missing-asset-{kind}-{key}-{name}"))
            })
    }

    fn dev_caddy_path() -> PathBuf {
        dev_asset("caddy", "caddy")
    }

    #[test]
    fn caddy_helper_and_official_session_flow_end_to_end() {
        let mock = MockDsh::start();
        let options = RemoteOptions {
            lan_provider: Some(test_lan_provider()),
            ..test_options()
        };
        let harness = RemoteHarness::new("caddy-end-to-end", options);
        let service = &harness.service;
        service.set_host(mock.port, "T".to_string(), 1);
        crate::store::unread_apply(&harness.app_data, &json!({ "mark": ["seed-1"] }));
        let loop_dir = harness.home.join("aurafolio");
        fs::create_dir_all(&loop_dir).unwrap();
        fs::write(
            loop_dir.join("loop-tasks.json"),
            serde_json::to_vec(&json!([{
                "id": "loop-1",
                "sessionId": "session-1",
                "dynamic": false,
                "intervalMs": 60000,
                "nextRunAt": 12345,
                "runs": 2,
                "awaitingDelay": false,
                "prompt": "check the build",
                "lastDelayReason": "short",
                "privateField": "must not be forwarded",
            }]))
            .unwrap(),
        )
        .unwrap();

        let snapshot = service.start("lan");
        assert_eq!(snapshot["phase"], "connected", "{snapshot}");
        assert_eq!(snapshot["active"], true);
        let port = snapshot["localPort"].as_u64().unwrap() as u16;
        let pairing = snapshot["pairing"].as_str().unwrap().to_string();
        assert_eq!(pairing.len(), 36);
        let expected_entry = format!(
            "http://192.168.1.9:{port}/__aura/claim?p={pairing}"
        );
        assert_eq!(snapshot["url"], expected_entry, "{snapshot}");
        assert!(snapshot["qr"]
            .as_str()
            .is_some_and(|qr| qr.starts_with("<svg ")));
        assert_eq!(snapshot["candidates"][0]["kind"], "lan");
        assert!(harness.app_data.join("remote-caddy.json").exists());

        let agent = phone_agent();
        let ping = phone_call(&agent, port, "GET", "/__aura/ping", &[], None);
        assert_eq!(ping.status, 204);
        assert_eq!(ping.header("access-control-allow-origin"), Some("*"));
        assert_eq!(ping.header("cache-control"), Some("no-store"));
        assert!(ping.body.is_empty());

        let smart_path = format!("/__aura/smart?p={pairing}");
        let smart = phone_call(&agent, port, "GET", &smart_path, &[], None);
        assert_eq!(smart.status, 200, "{}", smart.body);
        assert!(smart.body.contains("/__aura/claim?p="));
        assert!(smart.body.contains("/__aura/ping"));
        assert!(smart.body.contains("AuraFolio 连接"));
        let wrong_smart =
            phone_call(&agent, port, "GET", "/__aura/smart?p=wrong", &[], None);
        assert_eq!(wrong_smart.status, 403);
        assert_eq!(wrong_smart.body, "需要 AuraFolio 生成的二维码。");

        let claim_path = format!("/__aura/claim?p={pairing}");
        let legacy_path = format!("/?p={pairing}");
        let legacy = phone_call(&agent, port, "GET", &legacy_path, &[], None);
        assert_eq!(legacy.status, 302);
        assert_eq!(legacy.header("location"), Some(claim_path.as_str()));

        let wrong_method = phone_call(
            &agent,
            port,
            "POST",
            &claim_path,
            &[("content-type", "application/json")],
            Some("{}"),
        );
        assert_eq!(wrong_method.status, 405);
        assert_eq!(wrong_method.body, "method");

        let claim = phone_call(&agent, port, "GET", &claim_path, &[], None);
        assert_eq!(claim.status, 303, "{}", claim.body);
        assert_eq!(claim.header("location"), Some("/"));
        assert_eq!(claim.cookies().len(), 1);
        let cookie_header = claim.cookies()[0].to_string();
        assert!(cookie_header.starts_with("sess=1;"));
        assert!(!cookie_header.contains("Domain="));
        assert!(cookie_header.contains("SameSite=Lax"));
        assert!(!cookie_header.contains("SameSite=Strict"));
        let cookie = cookie_header.split(';').next().unwrap().to_string();
        assert_eq!(mock.logins(), 1);

        let claim_again =
            phone_call(&agent, port, "GET", &claim_path, &[("cookie", &cookie)], None);
        assert_eq!(claim_again.status, 303);
        assert_eq!(claim_again.header("location"), Some("/"));
        assert!(claim_again.cookies().is_empty());
        assert_eq!(mock.logins(), 1);

        let anonymous = phone_call(&agent, port, "GET", "/", &[], None);
        assert_eq!(anonymous.status, 401);
        assert_eq!(anonymous.body, "auth required");

        let root = phone_call(&agent, port, "GET", "/", &[("cookie", &cookie)], None);
        assert_eq!(root.status, 200, "{}", root.body);
        assert!(root.body.contains("app ok"));
        let probe = root.cookies().join(" | ");
        assert!(probe.contains("probe=1"), "{probe}");
        assert!(!probe.contains("Domain="), "{probe}");
        assert!(probe.contains("SameSite=Lax"), "{probe}");
        assert!(!probe.contains("SameSite=Strict"), "{probe}");

        let redirected =
            phone_call(&agent, port, "GET", "/redir", &[("cookie", &cookie)], None);
        assert_eq!(redirected.status, 302);
        assert_eq!(redirected.header("location"), Some("/foo"));

        let candidates_denied =
            phone_call(&agent, port, "GET", "/__aura/candidates", &[], None);
        assert_eq!(candidates_denied.status, 401);
        assert_eq!(
            candidates_denied.header("content-type"),
            Some("application/json; charset=utf-8")
        );
        assert_eq!(candidates_denied.header("cache-control"), Some("no-store"));
        assert_eq!(
            serde_json::from_str::<Value>(&candidates_denied.body).unwrap()["error"],
            "unauthenticated"
        );

        let candidates = phone_call(
            &agent,
            port,
            "GET",
            "/__aura/candidates",
            &[("cookie", &cookie)],
            None,
        );
        assert_eq!(candidates.status, 200);
        let candidates_json: Value = serde_json::from_str(&candidates.body).unwrap();
        assert_eq!(candidates_json["mode"], "lan");
        let candidate_list = candidates_json["candidates"].as_array().unwrap();
        assert_eq!(candidate_list.len(), 1);
        assert_eq!(candidate_list[0]["kind"], "lan");
        assert_eq!(
            candidate_list[0]["url"],
            format!("http://192.168.1.9:{port}")
        );

        let unread_denied = phone_call(&agent, port, "GET", "/__aura/unread", &[], None);
        assert_eq!(unread_denied.status, 401);
        let unread = phone_call(
            &agent,
            port,
            "GET",
            "/__aura/unread",
            &[("cookie", &cookie)],
            None,
        );
        assert_eq!(unread.status, 200);
        let unread_json: Value = serde_json::from_str(&unread.body).unwrap();
        assert_eq!(unread_json["unread"], json!(["seed-1"]));
        assert!(unread_json["updatedAt"].as_u64().unwrap() > 0);

        let marked = phone_call(
            &agent,
            port,
            "POST",
            "/__aura/unread",
            &[
                ("cookie", &cookie),
                ("content-type", "application/json"),
            ],
            Some(r#"{"mark":["phone-a"],"ack":["seed-1"]}"#),
        );
        assert_eq!(marked.status, 200, "{}", marked.body);
        let marked_json: Value = serde_json::from_str(&marked.body).unwrap();
        assert_eq!(marked_json["unread"], json!(["phone-a"]));
        assert_eq!(
            crate::store::unread_snapshot(&harness.app_data)["unread"],
            json!(["phone-a"])
        );

        let loop_tasks = phone_call(
            &agent,
            port,
            "GET",
            "/__aura/loop",
            &[("cookie", &cookie)],
            None,
        );
        assert_eq!(loop_tasks.status, 200);
        let loop_json: Value = serde_json::from_str(&loop_tasks.body).unwrap();
        assert_eq!(loop_json["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(loop_json["tasks"][0]["id"], "loop-1");
        assert_eq!(loop_json["tasks"][0]["intervalMs"], 60000);
        assert!(loop_json["tasks"][0].get("privateField").is_none());

        let status = service.status();
        assert_eq!(status["pref"], true);
        assert!(status["pairedAt"].as_u64().unwrap() > 0);
        assert!(status["lastRequestAt"].as_u64().unwrap() > 0);

        let reused = service.start("lan");
        assert_eq!(reused["phase"], "connected");
        assert_eq!(reused["localPort"], snapshot["localPort"]);
        assert_eq!(reused["url"], snapshot["url"]);

        let revoked = service.revoke();
        assert_eq!(revoked["phase"], "idle");
        assert_eq!(revoked["active"], false);
        assert_eq!(revoked["pairing"], "");
        assert_eq!(
            revoked["resumeError"],
            "配对已吊销，下次启动会生成新二维码"
        );
        assert!(Prefs::load(&harness.app_data).remote_pairing.is_empty());
        assert!(!harness.app_data.join("remote-caddy.json").exists());
        let calls = mock.api_calls();
        assert_eq!(calls.len(), 2, "{calls:?}");
        assert_eq!(calls[0].0, "deviceHub/list");
        assert_eq!(calls[0].1["type"], "client-request");
        let rpc_id = calls[0].1["rpcId"].as_str().unwrap();
        assert_eq!(rpc_id.len(), 36);
        assert_eq!(calls[0].1["payload"]["args"], json!({}));
        assert_eq!(calls[1].0, "deviceHub/requestLogout");
        assert_eq!(
            calls[1].1["payload"]["args"]["deviceId"],
            "phone-old"
        );
        assert_eq!(mock.logins(), 2);

        drop(agent);
        let closed = wait_until(Duration::from_secs(3), || {
            TcpStream::connect_timeout(
                &SocketAddr::from(([127, 0, 0, 1], port)),
                Duration::from_millis(100),
            )
            .is_err()
        });
        assert!(closed, "Caddy kept listening after revoke");
    }

    #[test]
    fn caddy_proxies_websocket_upgrade_and_echo_through_root_route() {
        let mock = MockDsh::start();
        let options = RemoteOptions {
            lan_provider: Some(test_lan_provider()),
            ..test_options()
        };
        let harness = RemoteHarness::new("caddy-websocket", options);
        let service = &harness.service;
        service.set_host(mock.port, "T".to_string(), 1);
        let snapshot = service.start("lan");
        assert_eq!(snapshot["phase"], "connected", "{snapshot}");
        let port = snapshot["localPort"].as_u64().unwrap() as u16;
        let pairing = snapshot["pairing"].as_str().unwrap().to_string();

        let claim = phone_call(
            &phone_agent(),
            port,
            "GET",
            &format!("/__aura/claim?p={pairing}"),
            &[],
            None,
        );
        assert_eq!(claim.status, 303, "{}", claim.body);
        let cookie = claim.cookies()[0].split(';').next().unwrap().to_string();
        assert_eq!(cookie, "sess=1");

        let mut stream =
            TcpStream::connect(SocketAddr::from(([127, 0, 0, 1], port))).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        stream
            .set_write_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let request = format!(
            "GET /ws HTTP/1.1\r\n\
             Host: phone.example\r\n\
             Origin: http://phone.example\r\n\
             Cookie: {cookie}\r\n\
             Connection: Upgrade\r\n\
             Upgrade: websocket\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             Sec-WebSocket-Version: 13\r\n\r\n"
        );
        stream.write_all(request.as_bytes()).unwrap();
        let mut head = Vec::new();
        let mut byte = [0u8; 1];
        while !head.ends_with(b"\r\n\r\n") {
            stream.read_exact(&mut byte).unwrap();
            head.push(byte[0]);
            assert!(head.len() < 8192, "response headers never ended");
        }
        let head = String::from_utf8(head).unwrap();
        let lower = head.to_ascii_lowercase();
        assert!(head.starts_with("HTTP/1.1 101"), "{head}");
        assert!(lower.contains("upgrade: websocket"), "{head}");
        assert!(lower.contains("connection: upgrade"), "{head}");
        assert!(
            lower.contains("sec-websocket-accept: s3pplmbitxaq9kygzzhzrbk+xoo="),
            "{head}"
        );

        let payload = b"ping through caddy";
        stream.write_all(payload).unwrap();
        let mut echoed = vec![0u8; payload.len()];
        stream.read_exact(&mut echoed).unwrap();
        assert_eq!(echoed, payload);
    }

    #[test]
    fn qr_svg_renders_a_300px_code_with_quiet_zone() {
        let svg = qr_svg("http://192.168.1.2:4444/__aura/claim?p=abc");
        assert!(svg.starts_with("<svg "));
        assert!(svg.contains(r#"width="300""#));
        assert!(svg.contains(QR_BACKGROUND));
        assert!(svg.contains(QR_FOREGROUND));
        assert!(svg.contains("viewBox=\"0 0 "));
        assert!(!svg.contains("NaN"));
        assert_eq!(qr_svg(""), "");
    }

    #[test]
    fn tunnel_url_scan_ignores_noise_and_keeps_case_insensitive_host() {
        let text = "noise\nINF |  https://AbC-123.trycloudflare.com  |\nmore";
        assert_eq!(
            find_tunnel_url(text).as_deref(),
            Some("https://AbC-123.trycloudflare.com")
        );
        assert_eq!(find_tunnel_url("https://not-a-tunnel.example"), None);
        assert_eq!(find_tunnel_url("https://.trycloudflare.com"), None);
        assert_eq!(find_tunnel_url(""), None);
    }

    #[test]
    fn reconnect_plan_matches_electron_delays() {
        let delays = [5_000u64, 15_000, 45_000];
        assert!(matches!(reconnect_plan(0, &delays), ReconnectPlan::None));
        match reconnect_plan(1, &delays) {
            ReconnectPlan::Retry { delay_ms, attempt } => {
                assert_eq!((delay_ms, attempt), (5_000, 1));
            }
            _ => panic!("expected retry"),
        }
        match reconnect_plan(3, &delays) {
            ReconnectPlan::Retry { delay_ms, attempt } => {
                assert_eq!((delay_ms, attempt), (45_000, 3));
            }
            _ => panic!("expected retry"),
        }
        match reconnect_plan(4, &delays) {
            ReconnectPlan::Exhausted { attempt } => assert_eq!(attempt, 3),
            _ => panic!("expected exhaustion"),
        }
        // An empty configured list falls back to the Electron defaults.
        assert!(matches!(
            reconnect_plan(1, &[]),
            ReconnectPlan::Retry { delay_ms: 5_000, .. }
        ));
    }

    #[test]
    fn cookie_rewrites_match_electron_patterns() {
        assert_eq!(
            helper::clean_cookie_header("sid=abc; Path=/; Domain=.example.com; HttpOnly; SameSite=Strict"),
            "sid=abc; Path=/; HttpOnly; SameSite=Lax"
        );
        assert_eq!(
            helper::clean_cookie_header("a=1; domain=example.com; samesite=strict"),
            "a=1; SameSite=Lax"
        );
    }

    #[test]
    fn browser_cookie_headers_dedupe_by_name_and_keep_first_position() {
        let cookies = helper::browser_cookie_headers(&[
            "a=1; Path=/".to_string(),
            "b=2; Path=/".to_string(),
            "a=3; Path=/".to_string(),
        ]);
        assert_eq!(
            cookies,
            vec!["a=3; Path=/".to_string(), "b=2; Path=/".to_string()]
        );
    }

    #[test]
    fn caddy_config_has_all_three_routes_and_rewrites() {
        let config = caddy_config("127.0.0.1:1234", 5555, 3080);
        assert_eq!(config["admin"]["disabled"], true);
        assert_eq!(
            config["apps"]["http"]["servers"]["aurafolio"]["listen"],
            json!(["127.0.0.1:1234"])
        );
        let routes = config["apps"]["http"]["servers"]["aurafolio"]["routes"]
            .as_array()
            .unwrap();
        assert_eq!(routes.len(), 3);
        assert_eq!(routes[0]["match"][0]["path"], json!(["/__aura/*"]));
        assert!(routes[0]["handle"][0]["upstreams"][0]["dial"]
            .as_str()
            .unwrap()
            .ends_with(":5555"));
        assert_eq!(routes[1]["match"][0]["query"]["p"], json!(["*"]));
        let replace = &routes[2]["handle"][0]["response"]["replace"];
        assert!(replace["Set-Cookie"][0]["search_regexp"]
            .as_str()
            .unwrap()
            .contains("Domain="));
        assert_eq!(replace["Location"][0]["replace"], "/");
        assert!(replace["Location"][1]["search_regexp"]
            .as_str()
            .unwrap()
            .contains("3080"));
        assert_eq!(routes[2]["handle"][1]["headers"]["request"]["set"]["Host"], json!(["127.0.0.1:3080"]));
        assert_eq!(routes[2]["handle"][1]["headers"]["request"]["set"]["Origin"], json!(["http://127.0.0.1:3080"]));
    }

    #[test]
    fn lan_scoring_and_order_match_electron() {
        assert_eq!(lan_score("198.18.0.1"), -1);
        assert_eq!(lan_score("198.31.9.9"), -1);
        assert_eq!(lan_score("192.168.1.2"), 30);
        assert_eq!(lan_score("10.1.2.3"), 20);
        assert_eq!(lan_score("172.20.0.1"), 10);
        assert_eq!(lan_score("8.8.8.8"), 0);
        assert_eq!(lan_score("not-an-ip"), 0);

        let provider: LanProvider = Arc::new(|port| {
            vec![
                LanCandidate {
                    kind: "lan".into(),
                    label: "局域网 · eth0".into(),
                    address: "10.0.0.2".into(),
                    url: format!("http://10.0.0.2:{port}"),
                    priority: 20,
                },
                LanCandidate {
                    kind: "lan".into(),
                    label: "局域网 · wlan".into(),
                    address: "192.168.1.9".into(),
                    url: format!("http://192.168.1.9:{port}"),
                    priority: 30,
                },
            ]
        });
        let options = test_options();
        let _ = options;
        let home = temp_dir("lan-context");
        let app_data = home.join("appdata");
        let mut options = test_options();
        options.lan_provider = Some(provider);
        // Exercise the provider seam through a service; no Caddy is started.
        let service = RemoteService::with_options(home.clone(), app_data, home.clone(), options);
        let list = service.lan_candidates(4444);
        assert_eq!(list[0].address, "192.168.1.9");
        let smart = smart_candidates("auto", &list, "");
        assert_eq!(smart.len(), 2);
        assert_eq!(smart[0].kind, "lan");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn pairing_and_prefs_round_trip() {
        assert!(valid_pairing("0123456789abcdef0123456789abcdef0123"));
        assert!(!valid_pairing("0123456789ABCDEF0123456789abcdef0123"));
        assert!(!valid_pairing("short"));
        let pairing = random_pairing().unwrap();
        assert!(valid_pairing(&pairing));
        let home = temp_dir("prefs");
        let mut prefs = Prefs::default();
        prefs.remote_pref = true;
        prefs.remote_mode = "auto".into();
        prefs.remote_pairing = pairing.clone();
        prefs.remote_lan_port = 4444;
        prefs.save(&home).unwrap();
        let loaded = Prefs::load(&home);
        assert!(loaded.remote_pref);
        assert_eq!(loaded.remote_mode, "auto");
        assert_eq!(loaded.remote_pairing, pairing);
        assert_eq!(loaded.remote_lan_port, 4444);
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn output_reader_caps_the_buffer() {
        let data = vec![b'x'; TUNNEL_BUFFER_LIMIT + 1000];
        let buffer = Arc::new(Mutex::new(Vec::new()));
        let handle = spawn_output_reader(std::io::Cursor::new(data), buffer.clone());
        handle.join().unwrap();
        assert_eq!(lock_or_recover(&buffer).len(), TUNNEL_BUFFER_LIMIT);
    }

    #[test]
    fn tunnel_guard_reconnects_and_rebuilds_after_caddy_exit() {
        let mock = MockDsh::start();
        let options = RemoteOptions {
            lan_provider: Some(test_lan_provider()),
            tunnel_override: Some(PathBuf::from("node")),
            tunnel_override_args: Some(vec![
                "-e".to_string(),
                "console.log('https://fake-tunnel.trycloudflare.com'); setTimeout(() => {}, 60000)"
                    .to_string(),
            ]),
            tunnel_timeout_ms: 5_000,
            retry_delays_ms: vec![200, 400],
            stable_reset_ms: 5_000,
            guard_poll_ms: 20,
            ..test_options()
        };
        let harness = RemoteHarness::new("tunnel-guard", options);
        let service = &harness.service;
        service.set_host(mock.port, "T".to_string(), 1);

        let snapshot = service.start("auto");
        assert_eq!(snapshot["phase"], "connected", "{snapshot}");
        let port = snapshot["localPort"].as_u64().unwrap() as u16;
        let pairing = snapshot["pairing"].as_str().unwrap().to_string();
        assert_eq!(
            snapshot["url"],
            format!("https://fake-tunnel.trycloudflare.com/__aura/smart?p={pairing}")
        );
        let candidates = snapshot["candidates"].as_array().unwrap();
        assert!(candidates
            .iter()
            .any(|item| item["kind"] == "tunnel"
                && item["url"] == "https://fake-tunnel.trycloudflare.com"));
        assert!(candidates.iter().any(|item| item["kind"] == "lan"));
        assert_eq!(snapshot["lastError"], "");

        let agent = phone_agent();
        let smart_path = format!("/__aura/smart?p={pairing}");
        let smart = phone_call(&agent, port, "GET", &smart_path, &[], None);
        assert_eq!(smart.status, 200);
        assert!(smart.body.contains("https://fake-tunnel.trycloudflare.com"));

        let first_tunnel = tunnel_pid(service).expect("tunnel child");
        let first_caddy = caddy_pid(service).expect("Caddy child");
        assert_eq!(kill_tunnel(service), Some(first_tunnel));
        let reconnected = wait_until(Duration::from_secs(8), || {
            tunnel_pid(service).is_some_and(|pid| pid != first_tunnel)
                && service.status()["phase"] == "connected"
        });
        assert!(reconnected, "tunnel did not reconnect: {}", service.status());
        assert_eq!(caddy_pid(service), Some(first_caddy));
        assert_eq!(service.status()["pairing"], pairing);
        assert_eq!(
            service.status()["url"],
            format!("https://fake-tunnel.trycloudflare.com/__aura/smart?p={pairing}")
        );
        assert_eq!(service.status()["lastError"], "");

        let second_tunnel = tunnel_pid(service).expect("reconnected tunnel child");
        assert_eq!(kill_caddy(service), Some(first_caddy));
        let rebuilt = wait_until(Duration::from_secs(8), || {
            caddy_pid(service).is_some_and(|pid| pid != first_caddy)
                && tunnel_pid(service).is_some_and(|pid| pid != second_tunnel)
                && service.status()["phase"] == "connected"
        });
        assert!(rebuilt, "Caddy did not rebuild: {}", service.status());
        let status = service.status();
        assert_eq!(status["pairing"], pairing);
        assert_eq!(
            status["url"],
            format!("https://fake-tunnel.trycloudflare.com/__aura/smart?p={pairing}")
        );
        let new_port = status["localPort"].as_u64().unwrap() as u16;
        let ping = phone_call(&agent, new_port, "GET", "/__aura/ping", &[], None);
        assert_eq!(ping.status, 204);
        let smart = phone_call(
            &agent,
            new_port,
            "GET",
            &smart_path,
            &[],
            None,
        );
        assert_eq!(smart.status, 200);
        assert!(smart.body.contains("https://fake-tunnel.trycloudflare.com"));
    }

    #[test]
    fn failed_tunnel_uses_lan_then_exhausts_and_manual_retry_restarts() {
        let mock = MockDsh::start();
        let options = RemoteOptions {
            lan_provider: Some(test_lan_provider()),
            tunnel_override: Some(PathBuf::from("node")),
            tunnel_override_args: Some(vec![
                "-e".to_string(),
                "process.exit(1)".to_string(),
            ]),
            tunnel_timeout_ms: 2_000,
            retry_delays_ms: vec![180, 300],
            stable_reset_ms: 5_000,
            guard_poll_ms: 20,
            ..test_options()
        };
        let harness = RemoteHarness::new("tunnel-failure", options);
        let service = &harness.service;
        service.set_host(mock.port, "T".to_string(), 1);

        let snapshot = service.start("auto");
        assert_eq!(snapshot["phase"], "reconnecting", "{snapshot}");
        assert_eq!(snapshot["active"], true);
        assert_eq!(snapshot["retryExhausted"], false);
        assert_eq!(snapshot["reconnectAttempt"], 1);
        let port = snapshot["localPort"].as_u64().unwrap() as u16;
        let pairing = snapshot["pairing"].as_str().unwrap().to_string();
        assert_eq!(
            snapshot["url"],
            format!("http://192.168.1.9:{port}/__aura/smart?p={pairing}")
        );
        assert!(snapshot["lastError"]
            .as_str()
            .is_some_and(|error| error.contains("cloudflared")));
        let candidates = snapshot["candidates"].as_array().unwrap();
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0]["kind"], "lan");

        let agent = phone_agent();
        let smart = phone_call(
            &agent,
            port,
            "GET",
            &format!("/__aura/smart?p={pairing}"),
            &[],
            None,
        );
        assert_eq!(smart.status, 200);
        assert!(smart.body.contains("http://192.168.1.9"));
        assert_eq!(mock.logins(), 0);

        let exhausted = wait_until(Duration::from_secs(10), || {
            service.status()["phase"] == "disconnected"
        });
        let status = service.status();
        assert!(exhausted, "{status}");
        assert_eq!(status["retryExhausted"], true);
        assert_eq!(status["active"], false);
        assert_eq!(status["localPort"], 0);
        assert_eq!(status["retryAt"], 0);
        assert_eq!(status["reconnectAttempt"], 2);
        assert_eq!(status["url"], "");
        assert!(status["candidates"].as_array().unwrap().is_empty());
        assert!(status["lastError"]
            .as_str()
            .is_some_and(|error| error.contains("cloudflared")));
        let cleaned = wait_until(Duration::from_secs(3), || {
            !harness.app_data.join("remote-caddy.json").exists()
                && TcpStream::connect_timeout(
                    &SocketAddr::from(([127, 0, 0, 1], port)),
                    Duration::from_millis(100),
                )
                .is_err()
        });
        assert!(
            cleaned,
            "Caddy kept listening after the retry budget ran out: {}",
            service.status()
        );

        let retried = service.retry();
        assert_eq!(retried["phase"], "reconnecting", "{retried}");
        assert_eq!(retried["active"], true);
        assert_eq!(retried["retryExhausted"], false);
        assert!(retried["localPort"].as_u64().unwrap() > 0);
        assert!(retried["url"]
            .as_str()
            .is_some_and(|url| url.starts_with("http://192.168.1.9:")));
    }

    #[test]
    fn missing_caddy_reports_an_error_without_a_session() {
        let missing = std::env::temp_dir().join(format!(
            "auraf-absent-caddy-{}.exe",
            now_ms()
        ));
        assert!(!missing.exists());
        let options = RemoteOptions {
            caddy_binary: Some(missing),
            lan_provider: Some(test_lan_provider()),
            ..test_options()
        };
        let harness = RemoteHarness::new("missing-caddy", options);
        let service = &harness.service;
        service.set_host(3080, "unused".to_string(), 1);
        let snapshot = service.start("lan");
        assert_eq!(snapshot["phase"], "idle", "{snapshot}");
        assert_eq!(snapshot["active"], false);
        assert_eq!(snapshot["localPort"], 0);
        assert_eq!(snapshot["pairing"], "");
        assert!(snapshot["error"]
            .as_str()
            .is_some_and(|error| error.contains("AURAFOLIO_CADDY 不可用")));
        assert_eq!(service.status()["pref"], false);
        assert!(!harness.app_data.join("remote-caddy.json").exists());
    }

    #[test]
    fn claim_maps_missing_token_and_official_login_failure() {
        let mock = MockDsh::start();
        {
            let options = RemoteOptions {
                lan_provider: Some(test_lan_provider()),
                ..test_options()
            };
            let harness = RemoteHarness::new("claim-no-token", options);
            let service = &harness.service;
            service.set_host(mock.port, String::new(), 1);
            let snapshot = service.start("lan");
            assert_eq!(snapshot["phase"], "connected", "{snapshot}");
            let port = snapshot["localPort"].as_u64().unwrap() as u16;
            let pairing = snapshot["pairing"].as_str().unwrap();
            let agent = phone_agent();
            let denied = phone_call(
                &agent,
                port,
                "GET",
                "/__aura/claim?p=wrong",
                &[],
                None,
            );
            assert_eq!(denied.status, 403);
            let claim = phone_call(
                &agent,
                port,
                "GET",
                &format!("/__aura/claim?p={pairing}"),
                &[],
                None,
            );
            assert_eq!(claim.status, 503);
            assert_eq!(claim.body, "dsh token 不可用");
            assert!(claim.cookies().is_empty());
        }
        {
            let options = RemoteOptions {
                lan_provider: Some(test_lan_provider()),
                ..test_options()
            };
            let harness = RemoteHarness::new("claim-bad-token", options);
            let service = &harness.service;
            service.set_host(mock.port, "WRONG-SECRET-TOKEN".to_string(), 1);
            let snapshot = service.start("lan");
            assert_eq!(snapshot["phase"], "connected", "{snapshot}");
            let port = snapshot["localPort"].as_u64().unwrap() as u16;
            let pairing = snapshot["pairing"].as_str().unwrap();
            let agent = phone_agent();
            let claim = phone_call(
                &agent,
                port,
                "GET",
                &format!("/__aura/claim?p={pairing}"),
                &[],
                None,
            );
            assert_eq!(claim.status, 502);
            assert_eq!(claim.body, "官方登录失败");
            assert!(!claim.body.contains("WRONG-SECRET-TOKEN"));
            assert!(claim.cookies().is_empty());
        }
        assert_eq!(mock.logins(), 0);
    }

    #[test]
    fn host_generations_fence_stale_launch_and_stop_events() {
        let harness = RemoteHarness::new("host-generation", test_options());
        let service = &harness.service;
        service.set_host(3080, "first".to_string(), 5);
        service.set_host(3081, "stale".to_string(), 4);
        let host = lock_or_recover(&service.core.state).host.clone().unwrap();
        assert_eq!(host.port, 3080);
        assert_eq!(host.token, "first");
        assert_eq!(host.generation, 5);

        assert!(service
            .on_host_stopped_for(4, "host restart")
            .is_none());
        assert!(lock_or_recover(&service.core.state).host.is_some());
        assert!(service.on_host_launch(5).is_none());
        assert!(lock_or_recover(&service.core.state).host.is_some());

        let stopped = service.on_host_stopped_for(5, "host restart").unwrap();
        assert_eq!(stopped["phase"], "idle");
        assert!(lock_or_recover(&service.core.state).host.is_none());
        assert!(service
            .on_host_stopped_for(5, "host restart")
            .is_none());

        service.set_host(3080, "new".to_string(), 6);
        let restarted = service.on_host_launch(7).unwrap();
        assert_eq!(restarted["phase"], "idle");
        assert!(lock_or_recover(&service.core.state).host.is_none());
    }
}
