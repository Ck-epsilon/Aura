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
mod firewall;

use std::fmt::Write as _;
use std::io::Read;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use qrcodegen::{QrCode, QrCodeEcc};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tiny_http::Server;

use crate::ipv6;
use crate::owned_process::OwnedChild;

use crate::store;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

const CANCELLED: &str = "start cancelled";
const DIRECT6_TEST_POLL_MS: u64 = 1_000;
const DEFAULT_ADDRESS_WATCH_MS: u64 = 10_000;
const QR_WIDTH: u32 = 300;
const QR_QUIET_ZONE: i32 = 2;
const QR_FOREGROUND: &str = "#141416";
const QR_BACKGROUND: &str = "#ffffff";

const MIN_CADDY_BYTES: u64 = 10 * 1024 * 1024;
const MIN_CLOUDFLARED_BYTES: u64 = 20 * 1024 * 1024;
// Runtime recovery downloads an executable. Pin both identity and bytes; never
// follow a mutable release channel for an unverified binary. The digest is the
// official release checksum for cloudflared-windows-amd64.exe.
const CLOUDFLARED_VERSION: &str = "2026.11.2";
const CLOUDFLARED_WINDOWS_X64_SHA256: &str =
    "555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113";
const CADDY_WAIT_MS: u64 = 6000;
const DEFAULT_TUNNEL_TIMEOUT_MS: u64 = 45_000;
const DEFAULT_RETRY_DELAYS_MS: [u64; 3] = [5_000, 15_000, 45_000];
const DEFAULT_STABLE_RESET_MS: u64 = 30_000;
const DEFAULT_GUARD_POLL_MS: u64 = 500;
const TUNNEL_BUFFER_LIMIT: usize = 64 * 1024;

// Passed to shared call sites of `OwnedChild::spawn`, which ignores it off Windows.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

type LanProvider = Arc<dyn Fn(u16) -> Vec<LanCandidate> + Send + Sync>;
type Ipv6Detector = Arc<dyn Fn() -> ipv6::Detection + Send + Sync>;
type Ipv6Prober = Arc<dyn Fn() -> ipv6::Probe + Send + Sync>;
type Ipv6FirewallRunner = Arc<dyn Fn(&ipv6::CommandSpec, u64) -> ipv6::CommandOutput + Send + Sync>;
type LanFirewallRunner = Arc<dyn Fn(&ipv6::CommandSpec, u64) -> ipv6::CommandOutput + Send + Sync>;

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
    ipv6_detector: Option<Ipv6Detector>,
    ipv6_prober: Option<Ipv6Prober>,
    ipv6_firewall_runner: Option<Ipv6FirewallRunner>,
    lan_firewall_runner: Option<LanFirewallRunner>,
    ipv6_test_timeout_ms: u64,
    ipv6_test_poll_ms: u64,
    address_watch_ms: u64,
    app_path: Option<PathBuf>,
    direct6_hostname: String,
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
        // Executable overrides are test seams, not user configuration. A normal
        // release never reads them, even if inherited from a parent process.
        #[cfg(feature = "folio-test-harness")]
        let (caddy_override, tunnel_override, tunnel_override_args, remote_ttl_ms) = {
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
            (
                caddy_override,
                tunnel_override,
                tunnel_override_args,
                remote_ttl_ms,
            )
        };
        #[cfg(not(feature = "folio-test-harness"))]
        let (caddy_override, tunnel_override, tunnel_override_args, remote_ttl_ms) =
            (None, None, None, 0);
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
            ipv6_detector: None,
            ipv6_prober: None,
            ipv6_firewall_runner: None,
            lan_firewall_runner: None,
            ipv6_test_timeout_ms: ipv6::TEST_TIMEOUT_MS,
            ipv6_test_poll_ms: DIRECT6_TEST_POLL_MS,
            address_watch_ms: DEFAULT_ADDRESS_WATCH_MS,
            app_path: None,
            direct6_hostname: String::new(),
        }
    }

    fn bundle_key(&self) -> String {
        format!(
            "{}-{}",
            self.platform,
            if self.arch == "arm64" { "arm64" } else { "x64" }
        )
    }

    /// Deterministic defaults for unit tests that do not exercise IPv6. They
    /// never invoke PowerShell, a UAC prompt or a background watcher.
    #[cfg(test)]
    pub(crate) fn test_defaults() -> Self {
        let mut options = Self::from_env();
        options.platform = "win32".to_string();
        options.address_watch_ms = 0;
        options.ipv6_detector = Some(Arc::new(|| ipv6::unsupported_detection("win32")));
        options.ipv6_prober = Some(Arc::new(|| ipv6::Probe {
            addresses: Vec::new(),
            chosen: None,
            available: false,
            temporary: false,
            reason: "没有全局 IPv6 地址".to_string(),
            stable_count: 0,
            metadata_missing: false,
            detail_error: String::new(),
        }));
        options.ipv6_firewall_runner = Some(Arc::new(|_, _| ipv6::CommandOutput {
            code: ipv6::UAC_CANCELLED,
            stdout: String::new(),
            stderr: String::new(),
            error: String::new(),
        }));
        options.lan_firewall_runner = Some(Arc::new(|_, _| ipv6::CommandOutput {
            code: 0,
            stdout: String::new(),
            stderr: String::new(),
            error: String::new(),
        }));
        options
    }
}

#[cfg(feature = "folio-test-harness")]
fn nonempty_env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

#[derive(Clone, Default)]
struct Prefs {
    remote_pref: bool,
    remote_mode: String,
    /// Session-only pairing capability. It is deliberately absent from
    /// `save`: a copied profile or backup must not grant phone access.
    remote_pairing: String,
    remote_lan_port: u16,
    direct6: bool,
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
        prefs.remote_lan_port = value
            .get("remoteLanPort")
            .and_then(Value::as_u64)
            .filter(|port| *port > 0 && *port < 65_536)
            .map(|port| port as u16)
            .unwrap_or(0);
        prefs.direct6 = value
            .get("direct6")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        // Migrate the short-lived 0.3.0 candidate format: never read the
        // capability back, and remove a legacy field on next load.
        if value.get("remotePairing").is_some() {
            if let Err(error) = prefs.save(app_data) {
                crate::log(&format!("legacy remote pairing cleanup failed: {error}"));
            }
        }
        prefs
    }

    fn save(&self, app_data: &Path) -> std::io::Result<()> {
        store::write_json_atomic(
            &app_data.join("remote-state.json"),
            &json!({
                "remotePref": self.remote_pref,
                "remoteMode": self.remote_mode,
                "remoteLanPort": self.remote_lan_port,
                "direct6": self.direct6,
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
    address: String,
    address_reason: String,
}

struct StartSpec {
    mode: String,
    port: u16,
    token: String,
    pairing: String,
    lan_port: u16,
    address: String,
    address_reason: String,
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
    caddy: Option<OwnedChild>,
    tunnel: Option<OwnedChild>,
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
    lan_only: bool,
    lan_warning: String,
    previous_url: String,
    url_changed: bool,
    address: String,
    address_temporary: bool,
    address_reason: String,
    address_changed_from: String,
    address_changed_to: String,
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
            lan_only: false,
            lan_warning: String::new(),
            previous_url: String::new(),
            url_changed: false,
            address: String::new(),
            address_temporary: false,
            address_reason: String::new(),
            address_changed_from: String::new(),
            address_changed_to: String::new(),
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

    fn lan_fallback_ready(&self) -> bool {
        // The LAN listener can exist while Windows still blocks it. Only
        // advertise LAN-only when the startup firewall step succeeded; a
        // failed approval clears this until the next start retries it.
        self.mode == "auto"
            && self.lan_warning.is_empty()
            && !self.lan.is_empty()
            && self.caddy.is_some()
            && self.helper.is_some()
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
    direct6_test: Mutex<Option<Direct6Test>>,
    direct6_epoch: AtomicU64,
}

#[derive(Clone)]
struct Direct6Test {
    phase: String,
    started_at: u64,
    deadline: u64,
    verified_at: u64,
    detection: Option<ipv6::Detection>,
    failure: Option<Value>,
    firewall: Option<Value>,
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
        let mut options = RemoteOptions::from_env();
        options.direct6_hostname = crate::settings::Settings::load(&app_data).remote6.hostname;
        Self::with_options(home, app_data, resource_dir, options)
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
                direct6_test: Mutex::new(None),
                direct6_epoch: AtomicU64::new(0),
            }),
        }
    }

    fn lock_op(&self) -> MutexGuard<'_, ()> {
        lock_or_recover(&self.core.op)
    }

    fn stop_epoch(&self) -> u64 {
        self.core.stop_epoch.load(Ordering::SeqCst)
    }

    fn direct6_epoch(&self) -> u64 {
        self.core.direct6_epoch.load(Ordering::SeqCst)
    }

    fn cancel_direct6_test(&self) {
        self.core.direct6_epoch.fetch_add(1, Ordering::SeqCst);
        *lock_or_recover(&self.core.direct6_test) = None;
    }

    fn ipv6_detection(&self) -> ipv6::Detection {
        if let Some(provider) = &self.core.options.ipv6_detector {
            provider()
        } else {
            ipv6::detect(&self.core.options.platform)
        }
    }

    fn ipv6_probe(&self) -> ipv6::Probe {
        if let Some(provider) = &self.core.options.ipv6_prober {
            provider()
        } else {
            ipv6::probe(&self.core.options.platform)
        }
    }

    fn ipv6_firewall_plan(&self) -> ipv6::FirewallPlan {
        let app_path = self
            .core
            .options
            .app_path
            .clone()
            .or_else(|| std::env::current_exe().ok())
            .unwrap_or_default();
        ipv6::firewall_plan(&self.core.options.platform, &app_path.to_string_lossy())
    }

    fn direct6_origin(&self, address: &str, port: u16) -> String {
        ipv6::direct_origin(&self.core.options.direct6_hostname, address, port)
    }

    fn run_ipv6_firewall(
        &self,
        command: &ipv6::CommandSpec,
        timeout_ms: u64,
    ) -> ipv6::CommandOutput {
        if let Some(runner) = &self.core.options.ipv6_firewall_runner {
            runner(command, timeout_ms)
        } else {
            ipv6::run_command(command, timeout_ms)
        }
    }

    fn ensure_lan_firewall(
        &self,
        caddy_binary: &Path,
    ) -> Result<firewall::LanFirewallOutcome, String> {
        let plan = firewall::plan(&self.core.options.platform, caddy_binary);
        firewall::ensure(&plan, &|command, timeout_ms| {
            if let Some(runner) = &self.core.options.lan_firewall_runner {
                runner(command, timeout_ms)
            } else {
                ipv6::run_command(command, timeout_ms)
            }
        })
    }

    fn direct6_snapshot(&self) -> Value {
        let test = lock_or_recover(&self.core.direct6_test).clone();
        let remote = self.snapshot_now();
        match test {
            Some(test) => json!({
                "phase": test.phase,
                "startedAt": test.started_at,
                "deadline": test.deadline,
                "verifiedAt": test.verified_at,
                "detection": test.detection,
                "failure": test.failure,
                "firewall": test.firewall,
                "remote": remote,
            }),
            None => json!({ "phase": "idle", "remote": remote }),
        }
    }

    fn snapshot_from(&self, state: &State) -> Value {
        let candidates = smart_candidates(&state.mode, &state.lan, &state.public_url);
        json!({
            "active": state.active(),
            "phase": state.phase,
            "mode": state.mode,
            "address": state.address,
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
            "lanOnly": state.lan_only,
            "lanWarning": state.lan_warning,
            "addressChanged": state.address_changed,
            "addressChangedFrom": state.address_changed_from,
            "addressChangedTo": state.address_changed_to,
            "addressTemporary": state.address_temporary,
            "addressReason": state.address_reason,
            "addressWarning": state.address_warning,
            "hostname": &self.core.options.direct6_hostname,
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
        // In memory only. Keeping it across reconnects within this process
        // avoids invalidating an already-scanned phone QR; it must never cross
        // a process boundary through remote-state.json.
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
        let phase = snapshot.get("phase").and_then(Value::as_str).unwrap_or("");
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
        self.cancel_direct6_test();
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
        self.cancel_direct6_test();
        self.stop_locked(reason, true);
        Some(self.status())
    }

    pub fn on_host_stopped(&self, reason: &str) -> Value {
        self.core.stop_epoch.fetch_add(1, Ordering::SeqCst);
        let _op = self.lock_op();
        self.cancel_direct6_test();
        self.stop_locked(reason, true);
        self.status()
    }

    pub fn stop(&self, reason: &str) -> Value {
        self.core.stop_epoch.fetch_add(1, Ordering::SeqCst);
        let _op = self.lock_op();
        self.cancel_direct6_test();
        self.stop_locked(reason, false);
        self.status()
    }

    pub fn start(&self, requested_mode: &str) -> Value {
        self.start_with_address(requested_mode, None)
    }

    pub fn start_with_address(&self, requested_mode: &str, address: Option<&str>) -> Value {
        let entry_epoch = self.stop_epoch();
        let _op = self.lock_op();
        if self.stop_epoch() != entry_epoch {
            return self.error_status(CANCELLED);
        }
        let wanted = normalize_mode(requested_mode);
        self.cancel_direct6_test();
        let now = now_ms();
        let mut direct6_address = String::new();
        let mut direct6_reason = String::new();
        if wanted == "direct6" {
            let host_ready = {
                let state = lock_or_recover(&self.core.state);
                state.host.is_some()
            };
            if !host_ready {
                return self.error_status("dsh 还没有就绪，请稍后再试");
            }
            if let Some(address) = address {
                let clean = ipv6::normalize_address(address);
                if !ipv6::is_global_ipv6(&clean) {
                    return self.error_status("不是可用的公网 IPv6 地址");
                }
                direct6_address = clean;
            } else {
                let detection = self.ipv6_detection();
                let Some(chosen) = detection.chosen.clone() else {
                    let failure = ipv6::detection_failure(&detection);
                    let message = failure
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("IPv6 直连不可用");
                    return self.error_status(message);
                };
                direct6_address = chosen.address;
                direct6_reason = chosen.reason;
            }
        }
        let reusable = {
            let state = lock_or_recover(&self.core.state);
            state.phase == "connected"
                && !state.smart_entry.is_empty()
                && state.mode == wanted
                && state.caddy.is_some()
                && state.helper.is_some()
                && (state.expires_at == 0 || now < state.expires_at)
                && (wanted != "direct6" || state.address == direct6_address)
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
            address: direct6_address,
            address_reason: direct6_reason,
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
            let detection = self.ipv6_detection();
            if !detection.supported {
                let failure = ipv6::detection_failure(&detection);
                let message = format!(
                    "自动恢复失败：{}",
                    failure
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("IPv6 直连不可用")
                );
                let mut state = lock_or_recover(&self.core.state);
                state.resume_error = message;
                drop(state);
                crate::log(&format!(
                    "remote: auto-resume direct6 skipped ({})",
                    detection.reason
                ));
                return;
            }
            let Some(chosen) = detection.chosen.clone() else {
                let mut state = lock_or_recover(&self.core.state);
                state.resume_error = "自动恢复失败：没有稳定的 IPv6 地址".to_string();
                drop(state);
                crate::log("remote: auto-resume direct6 skipped (no stable address)");
                return;
            };
            let spec = StartSpec {
                mode,
                port: host.port,
                token: host.token,
                pairing: prefs.remote_pairing,
                lan_port: prefs.remote_lan_port,
                address: chosen.address,
                address_reason: chosen.reason,
            };
            self.auto_resume_start(spec, entry_epoch);
            return;
        }
        let spec = StartSpec {
            mode,
            port: host.port,
            token: host.token,
            pairing: prefs.remote_pairing,
            lan_port: prefs.remote_lan_port,
            address: String::new(),
            address_reason: String::new(),
        };
        self.auto_resume_start(spec, entry_epoch);
    }

    fn auto_resume_start(&self, spec: StartSpec, entry_epoch: u64) {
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
        self.cancel_direct6_test();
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
        let stop_epoch = self.stop_epoch();
        let platform = self.core.options.platform.clone();
        let test_epoch = {
            let _op = self.lock_op();
            if self.stop_epoch() != stop_epoch {
                return self.error_status(CANCELLED);
            }
            self.cancel_direct6_test();
            let test_epoch = self.direct6_epoch();
            let host = {
                let state = lock_or_recover(&self.core.state);
                state.host.clone()
            };
            if host.is_none() {
                let failure = json!({
                    "code": "host-not-ready",
                    "message": "dsh 还没有就绪，稍后再试",
                    "hint": "等 AuraFolio 面板加载完后再启用 IPv6 直连。",
                });
                {
                    let mut state = lock_or_recover(&self.core.state);
                    state.resume_error = failure
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                }
                let prefs = self.prefs_snapshot();
                return json!({
                    "ok": false,
                    "phase": "failed",
                    "platform": platform,
                    "detection": null,
                    "failure": failure,
                    "firewall": null,
                    "pref": prefs.direct6 || prefs.remote_pref,
                });
            }
            test_epoch
        };
        // Detection runs OS commands; keep the operation lock free so a Host
        // stop/restart or quit can cancel the start while it is in progress.
        let detection = self.ipv6_detection();
        let (chosen, plan, mut firewall) = {
            let _op = self.lock_op();
            if self.stop_epoch() != stop_epoch || self.direct6_epoch() != test_epoch {
                return self.error_status(CANCELLED);
            }
            if !detection.supported {
                let failure = ipv6::detection_failure(&detection);
                let message = failure
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("IPv6 直连不可用")
                    .to_string();
                {
                    let mut state = lock_or_recover(&self.core.state);
                    state.resume_error = message;
                }
                *lock_or_recover(&self.core.direct6_test) = Some(Direct6Test {
                    phase: "failed".to_string(),
                    started_at: 0,
                    deadline: 0,
                    verified_at: 0,
                    detection: Some(detection.clone()),
                    failure: Some(failure.clone()),
                    firewall: None,
                });
                let prefs = self.prefs_snapshot();
                return json!({
                    "ok": false,
                    "phase": "failed",
                    "platform": platform,
                    "detection": detection,
                    "failure": failure,
                    "firewall": null,
                    "pref": prefs.direct6 || prefs.remote_pref,
                });
            }
            let Some(chosen) = detection.chosen.clone() else {
                let failure = ipv6::detection_failure(&detection);
                let message = failure
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("IPv6 直连不可用")
                    .to_string();
                {
                    let mut state = lock_or_recover(&self.core.state);
                    state.resume_error = message;
                }
                *lock_or_recover(&self.core.direct6_test) = Some(Direct6Test {
                    phase: "failed".to_string(),
                    started_at: 0,
                    deadline: 0,
                    verified_at: 0,
                    detection: Some(detection.clone()),
                    failure: Some(failure.clone()),
                    firewall: None,
                });
                let prefs = self.prefs_snapshot();
                return json!({
                    "ok": false,
                    "phase": "failed",
                    "platform": platform,
                    "detection": detection,
                    "failure": failure,
                    "firewall": null,
                    "pref": prefs.direct6 || prefs.remote_pref,
                });
            };
            crate::log(&format!(
                "direct6: chosen stable address {} ({}); {}",
                chosen.address, chosen.origin_label, chosen.reason
            ));
            let plan = self.ipv6_firewall_plan();
            let summary = plan.summary();
            let firewall = json!({
                "mode": summary.mode,
                "rule": summary.rule,
                "note": summary.note,
                "applied": false,
            });
            (chosen, plan, firewall)
        };
        let firewall_outcome = if plan.mode == "auto" {
            crate::log(&format!(
                "direct6: requesting firewall rule \"{}\" for {}",
                plan.rule,
                self.core
                    .options
                    .app_path
                    .clone()
                    .or_else(|| std::env::current_exe().ok())
                    .map(|path| path.to_string_lossy().into_owned())
                    .unwrap_or_default()
            ));
            // The UAC prompt can stay open for minutes. Do not hold the
            // operation lock while it waits: Host stop/restart and quit must
            // still be able to cancel this start.
            Some(ipv6::apply_firewall(&plan, &|spec, timeout| {
                self.run_ipv6_firewall(spec, timeout)
            }))
        } else {
            None
        };
        let _op = self.lock_op();
        if self.stop_epoch() != stop_epoch || self.direct6_epoch() != test_epoch {
            return self.error_status(CANCELLED);
        }
        if let Some(outcome) = &firewall_outcome {
            if !outcome.ok {
                let failure = ipv6::firewall_failure(outcome);
                let message = failure
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("防火墙规则添加失败")
                    .to_string();
                {
                    let mut state = lock_or_recover(&self.core.state);
                    state.resume_error = message;
                }
                *lock_or_recover(&self.core.direct6_test) = Some(Direct6Test {
                    phase: "failed".to_string(),
                    started_at: 0,
                    deadline: 0,
                    verified_at: 0,
                    detection: Some(detection.clone()),
                    failure: Some(failure.clone()),
                    firewall: Some(firewall.clone()),
                });
                let prefs = self.prefs_snapshot();
                return json!({
                    "ok": false,
                    "phase": "failed",
                    "platform": platform,
                    "detection": detection,
                    "failure": failure,
                    "firewall": firewall,
                    "pref": prefs.direct6,
                });
            }
            if let Some(map) = firewall.as_object_mut() {
                map.insert("applied".to_string(), json!(true));
            }
        }
        // Re-check the Host after the UAC prompt; the Host can disappear while
        // the user is deciding whether to allow the rule.
        let host = {
            let state = lock_or_recover(&self.core.state);
            state.host.clone()
        };
        let Some(host) = host else {
            let failure = json!({
                "code": "host-not-ready",
                "message": "dsh 还没有就绪，稍后再试",
                "hint": "等 AuraFolio 面板加载完后再启用 IPv6 直连。",
            });
            {
                let mut state = lock_or_recover(&self.core.state);
                state.resume_error = failure
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
            }
            *lock_or_recover(&self.core.direct6_test) = Some(Direct6Test {
                phase: "failed".to_string(),
                started_at: 0,
                deadline: 0,
                verified_at: 0,
                detection: Some(detection.clone()),
                failure: Some(failure.clone()),
                firewall: Some(firewall.clone()),
            });
            let prefs = self.prefs_snapshot();
            return json!({
                "ok": false,
                "phase": "failed",
                "platform": platform,
                "detection": detection,
                "failure": failure,
                "firewall": firewall,
                "pref": prefs.direct6,
            });
        };
        let prefs = self.prefs_snapshot();
        let spec = StartSpec {
            mode: "direct6".to_string(),
            port: host.port,
            token: host.token,
            pairing: prefs.remote_pairing,
            lan_port: prefs.remote_lan_port,
            address: chosen.address.clone(),
            address_reason: if chosen.reason.is_empty() {
                detection.address_reason.clone()
            } else {
                chosen.reason.clone()
            },
        };
        match self.start_locked(spec, stop_epoch) {
            Ok(()) => {
                if self.stop_epoch() != stop_epoch {
                    return self.error_status(CANCELLED);
                }
                let snapshot = self.snapshot_now();
                self.mark_started_prefs(&snapshot);
                {
                    let mut state = lock_or_recover(&self.core.state);
                    state.resume_error.clear();
                }
                let started_at = now_ms();
                let timeout_ms = self.core.options.ipv6_test_timeout_ms.max(1);
                let deadline = started_at.saturating_add(timeout_ms);
                {
                    *lock_or_recover(&self.core.direct6_test) = Some(Direct6Test {
                        phase: "waiting".to_string(),
                        started_at,
                        deadline,
                        verified_at: 0,
                        detection: Some(detection.clone()),
                        failure: None,
                        firewall: Some(firewall.clone()),
                    });
                }
                self.spawn_direct6_monitor(test_epoch, started_at, timeout_ms, stop_epoch);
                let prefs = self.prefs_snapshot();
                // Like Electron, expose the remote snapshot at the top level
                // (its phase/startedAt win over the test fields), while also
                // keeping a nested copy for callers that read `remote`.
                let mut payload = snapshot.clone();
                if let Some(map) = payload.as_object_mut() {
                    map.insert("ok".to_string(), json!(true));
                    map.insert("platform".to_string(), json!(platform));
                    map.insert("detection".to_string(), json!(detection));
                    map.insert("failure".to_string(), Value::Null);
                    map.insert("firewall".to_string(), firewall);
                    map.insert("pref".to_string(), json!(prefs.direct6));
                    map.insert("deadline".to_string(), json!(deadline));
                    map.insert("remote".to_string(), snapshot.clone());
                }
                payload
            }
            Err(error) => {
                if error == CANCELLED
                    || self.stop_epoch() != stop_epoch
                    || self.direct6_epoch() != test_epoch
                {
                    return self.error_status(CANCELLED);
                }
                let failure = json!({
                    "code": "proxy-start-failed",
                    "message": format!("IPv6 代理启动失败：{error}"),
                    "hint": "换一个网络/地址重试，或改用隧道模式。",
                });
                {
                    let mut state = lock_or_recover(&self.core.state);
                    state.resume_error = failure
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                }
                *lock_or_recover(&self.core.direct6_test) = Some(Direct6Test {
                    phase: "failed".to_string(),
                    started_at: 0,
                    deadline: 0,
                    verified_at: 0,
                    detection: Some(detection.clone()),
                    failure: Some(failure.clone()),
                    firewall: Some(firewall.clone()),
                });
                let prefs = self.prefs_snapshot();
                json!({
                    "ok": false,
                    "phase": "failed",
                    "platform": platform,
                    "detection": detection,
                    "failure": failure,
                    "firewall": firewall,
                    "pref": prefs.direct6,
                })
            }
        }
    }

    pub fn ipv6_status(&self) -> Value {
        let mut snapshot = self.direct6_snapshot();
        let prefs = self.prefs_snapshot();
        let pref = prefs.direct6 || prefs.remote_pref;
        let remote_status = self.status();
        if let Some(map) = snapshot.as_object_mut() {
            map.insert("ok".to_string(), json!(true));
            map.insert("pref".to_string(), json!(pref));
            map.insert("remoteStatus".to_string(), remote_status);
        }
        snapshot
    }

    pub fn ipv6_stop(&self) -> Value {
        let _op = self.lock_op();
        let running = {
            let state = lock_or_recover(&self.core.state);
            state.mode == "direct6"
        };
        self.cancel_direct6_test();
        if running {
            self.stop_locked("user", false);
        }
        let remote_status = self.status();
        json!({ "ok": true, "phase": "idle", "remoteStatus": remote_status })
    }

    pub fn ipv6_detect(&self) -> Value {
        let detection = self.ipv6_detection();
        let failure = if detection.supported {
            Value::Null
        } else {
            ipv6::detection_failure(&detection)
        };
        let chosen = match detection.chosen.clone() {
            Some(choice) => json!(choice),
            // Electron's ipv6-detect falls back to the first address with the
            // detection-level reason when no stable address was chosen. Keep
            // that diagnostic shape for bridge/preview consumers.
            None => detection
                .addresses
                .first()
                .map(|first| {
                    json!({
                        "address": first.address,
                        "iface": first.iface,
                        "suffixOrigin": first.suffix_origin,
                        "prefixOrigin": first.prefix_origin,
                        "state": first.state,
                        "skipAsSource": first.skip_as_source,
                        "metadataMissing": first.metadata_missing,
                        "reason": detection.address_reason,
                    })
                })
                .unwrap_or(Value::Null),
        };
        let plan = self.ipv6_firewall_plan();
        let prefs = self.prefs_snapshot();
        json!({
            "ok": true,
            "detection": detection,
            "chosen": chosen,
            "failure": failure,
            "pref": prefs.direct6 || prefs.remote_pref,
            "platform": self.core.options.platform,
            "firewall": plan.summary(),
            "test": self.direct6_snapshot(),
        })
    }

    pub fn ipv6_firewall_revoke(&self) -> Value {
        let plan = self.ipv6_firewall_plan();
        let result = ipv6::revoke_firewall(&plan, &|spec, timeout| {
            self.run_ipv6_firewall(spec, timeout)
        });
        serde_json::to_value(result)
            .unwrap_or_else(|_| json!({ "ok": false, "error": "撤销结果序列化失败" }))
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
                address: if wanted == "direct6" {
                    spec.address.clone()
                } else {
                    String::new()
                },
                address_reason: if wanted == "direct6" {
                    spec.address_reason.clone()
                } else {
                    String::new()
                },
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
            state.lan_only = false;
            state.lan_warning.clear();
            state.previous_url.clear();
            state.url_changed = false;
            state.address.clear();
            state.address_temporary = false;
            state.address_reason.clear();
            state.address_changed_from.clear();
            state.address_changed_to.clear();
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
        let lan = match wanted.as_str() {
            "lan" | "auto" | "direct6" => self.lan_candidates(listener_port),
            _ => Vec::new(),
        };
        let mut lan_warning = String::new();
        if matches!(wanted.as_str(), "lan" | "auto") && !lan.is_empty() {
            match self.ensure_lan_firewall(&caddy_binary) {
                Ok(outcome) => {
                    if outcome.mode == "auto" {
                        crate::log(&format!(
                            "remote: LAN firewall {} ({})",
                            if outcome.added { "added" } else { "ready" },
                            outcome.rule
                        ));
                    } else if !outcome.note.is_empty() {
                        crate::log(&format!("remote: LAN firewall: {}", outcome.note));
                    }
                }
                Err(error) if wanted == "lan" => {
                    self.stop_locked("start failed", false);
                    return Err(format!("局域网直连启动失败：{error}"));
                }
                Err(error) => {
                    lan_warning = format!("局域网备用未就绪：{error}；断开手机远程后重新开启可重试");
                    crate::log(&format!("remote: {lan_warning}"));
                }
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
        if let Err(error) = crate::store::write_json_atomic(&config_path, &config) {
            self.stop_locked("start failed", false);
            return Err(format!("无法写入远程配置：{error}"));
        }

        let caddy = match self.launch_caddy(&caddy_binary, &config_path, listener_port, entry_epoch)
        {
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

        let public_url = if wanted == "lan" {
            lan.first().map(|item| item.url.clone()).unwrap_or_default()
        } else if wanted == "direct6" {
            self.direct6_origin(&spec.address, listener_port)
        } else {
            String::new()
        };
        {
            let mut state = lock_or_recover(&self.core.state);
            state.lan = lan.clone();
            state.lan_warning = lan_warning;
            state.public_url = public_url.clone();
            if wanted == "direct6" {
                state.address = spec.address.clone();
                state.address_reason = spec.address_reason.clone();
                state.address_temporary = false;
            } else {
                state.address.clear();
                state.address_reason.clear();
                state.address_temporary = false;
            }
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
            "direct6" => crate::log(&format!(
                "remote: IPv6 proxy on :{listener_port} for {} ({}; {})",
                spec.address, public_url, spec.address_reason
            )),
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
                        state.lan_only = false;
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
            state.lan_only = false;
            state.failure_count = 0;
            state.reconnect_attempt = 0;
            state.retry_exhausted = false;
            state.retry_at = 0;
        }
        self.core.stable_epoch.fetch_add(1, Ordering::SeqCst);
        if wanted == "direct6" {
            let generation = {
                let state = lock_or_recover(&self.core.state);
                state.generation
            };
            self.spawn_address_watch(generation, entry_epoch);
        }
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
            state.lan_only = false;
            state.lan_warning.clear();
            state.previous_url.clear();
            state.url_changed = false;
            state.address.clear();
            state.address_temporary = false;
            state.address_reason.clear();
            state.address_changed_from.clear();
            state.address_changed_to.clear();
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
            state.lan_only = false;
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
        let (plan, helper_info, lan_fallback) = {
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
            let lan_fallback = state.lan_fallback_ready();
            state.lan_only = lan_fallback;
            if state.mode == "auto" {
                if lan_fallback {
                    refresh_entry(&mut state);
                    state.qr = qr_svg(&state.smart_entry);
                } else {
                    state.smart_entry.clear();
                    state.qr.clear();
                }
            } else {
                state.qr.clear();
            }
            state.failure_count = state.failure_count.saturating_add(1);
            let delays = if self.core.options.retry_delays_ms.is_empty() {
                DEFAULT_RETRY_DELAYS_MS.to_vec()
            } else {
                self.core.options.retry_delays_ms.clone()
            };
            let plan = reconnect_plan(state.failure_count, &delays);
            let helper_info = state.helper.as_ref().map(|handle| handle.info.clone());
            (plan, helper_info, lan_fallback)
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
                if lan_fallback {
                    let last_error = {
                        let mut state = lock_or_recover(&self.core.state);
                        state.phase = "connected".to_string();
                        state.retry_exhausted = true;
                        state.reconnect_attempt = attempt;
                        state.retry_at = 0;
                        state.lan_only = true;
                        state.last_error.clone()
                    };
                    crate::log(&format!(
                        "remote: {last_error}; tunnel retries exhausted; LAN fallback remains available"
                    ));
                    return;
                }
                let last_error = {
                    let mut state = lock_or_recover(&self.core.state);
                    state.phase = "disconnected".to_string();
                    state.retry_exhausted = true;
                    state.reconnect_attempt = attempt;
                    state.retry_at = 0;
                    state.last_error.clone()
                };
                crate::log(&format!("remote: {last_error}; retry budget exhausted"));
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
            let probe = self.ipv6_probe();
            let Some(choice) = probe.chosen.clone() else {
                return Err(if probe.reason.is_empty() {
                    "没有稳定的 IPv6 地址（no-stable-address）".to_string()
                } else {
                    probe.reason
                });
            };
            let old = if session.address.is_empty() {
                {
                    let state = lock_or_recover(&self.core.state);
                    state.address.clone()
                }
            } else {
                session.address.clone()
            };
            if !has_caddy || !has_helper || listener_port == 0 {
                let spec = StartSpec {
                    mode: session.mode,
                    port: session.port,
                    token: session.token,
                    pairing: session.pairing,
                    lan_port: session.lan_port,
                    address: choice.address.clone(),
                    address_reason: choice.reason.clone(),
                };
                self.start_locked(spec, entry_epoch)?;
                let changed = !old.is_empty() && old != choice.address;
                if changed {
                    let mut state = lock_or_recover(&self.core.state);
                    state.address_changed = true;
                    state.address_changed_from = old;
                    state.address_changed_to = choice.address.clone();
                }
                return Ok(());
            }
            let old = if old.is_empty() {
                choice.address.clone()
            } else {
                old
            };
            if old != choice.address {
                let new_origin = self.direct6_origin(&choice.address, listener_port);
                let helper_info = {
                    let mut state = lock_or_recover(&self.core.state);
                    state.address = choice.address.clone();
                    state.address_temporary = false;
                    state.address_reason = choice.reason.clone();
                    state.address_changed = true;
                    state.address_changed_from = old.clone();
                    state.address_changed_to = choice.address.clone();
                    state.public_url = new_origin.clone();
                    if let Some(session) = state.session.as_mut() {
                        session.address = choice.address.clone();
                        session.address_reason = choice.reason.clone();
                    }
                    refresh_entry(&mut state);
                    state.qr = qr_svg(&state.smart_entry);
                    state.helper.as_ref().map(|handle| handle.info.clone())
                };
                if let Some(info) = helper_info {
                    let mut info = lock_or_recover(&info);
                    info.public_url = new_origin;
                }
                crate::log(&format!(
                    "remote: IPv6 address changed {} -> {}; QR regenerated",
                    old, choice.address
                ));
            }
            {
                let mut state = lock_or_recover(&self.core.state);
                state.phase = "connected".to_string();
                state.reconnect_attempt = 0;
                state.retry_exhausted = false;
                state.retry_at = 0;
                state.last_error.clear();
                state.address_warning.clear();
            }
            self.mark_stable_soon();
            return Ok(());
        }
        if !has_caddy || !has_helper || listener_port == 0 {
            let spec = StartSpec {
                mode: session.mode,
                port: session.port,
                token: session.token,
                pairing: session.pairing,
                lan_port: session.lan_port,
                address: String::new(),
                address_reason: String::new(),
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
            state.lan_only = false;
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

    fn spawn_address_watch(&self, generation: u64, stop_epoch: u64) {
        let interval = self.core.options.address_watch_ms;
        if interval == 0 {
            return;
        }
        let service = self.clone();
        thread::spawn(move || loop {
            thread::sleep(Duration::from_millis(interval));
            if service.stop_epoch() != stop_epoch {
                return;
            }
            {
                let state = lock_or_recover(&service.core.state);
                if state.generation != generation || state.mode != "direct6" {
                    return;
                }
                // Match Electron's persistent interval: a transient reconnect
                // pauses the probe instead of ending the watcher, so later
                // address rotations are still noticed.
                if state.phase != "connected" || state.caddy.is_none() {
                    continue;
                }
            }
            let probe = service.ipv6_probe();
            let _op = service.lock_op();
            if service.stop_epoch() != stop_epoch {
                return;
            }
            let active = {
                let state = lock_or_recover(&service.core.state);
                if state.generation != generation || state.mode != "direct6" {
                    return;
                }
                state.phase == "connected" && state.caddy.is_some()
            };
            if !active {
                continue;
            }
            let current = {
                let state = lock_or_recover(&service.core.state);
                state.address.clone()
            };
            if current.is_empty() {
                continue;
            }
            let decision = ipv6::rotation_decision(&current, &probe.addresses);
            match decision.action.as_str() {
                "keep" => {
                    let mut state = lock_or_recover(&service.core.state);
                    state.address_temporary = false;
                    if !decision.reason.is_empty() {
                        state.address_reason = decision.reason.clone();
                    }
                    state.address_warning = if decision.reason.contains("元数据不可用") {
                        "地址元数据不可用，无法验证稳定地址".to_string()
                    } else {
                        String::new()
                    };
                }
                "vanished" => {
                    service.schedule_reconnect_locked("本机 IPv6 地址已消失");
                }
                "unavailable" => {
                    {
                        let mut state = lock_or_recover(&service.core.state);
                        state.address_warning =
                            "没有稳定的 IPv6 地址（no-stable-address）".to_string();
                    }
                    service.schedule_reconnect_locked("没有稳定的 IPv6 地址（no-stable-address）");
                }
                "rebind" => {
                    let origin = service.direct6_origin(&decision.address, {
                        let state = lock_or_recover(&service.core.state);
                        state.listener_port
                    });
                    let helper_info = {
                        let mut state = lock_or_recover(&service.core.state);
                        state.address = decision.address.clone();
                        state.address_temporary = false;
                        state.address_reason = decision.reason.clone();
                        state.address_warning.clear();
                        state.address_changed = true;
                        state.address_changed_from = current.clone();
                        state.address_changed_to = decision.address.clone();
                        state.public_url = origin.clone();
                        if let Some(session) = state.session.as_mut() {
                            session.address = decision.address.clone();
                            session.address_reason = decision.reason.clone();
                        }
                        refresh_entry(&mut state);
                        state.qr = qr_svg(&state.smart_entry);
                        state.last_error.clear();
                        state.helper.as_ref().map(|handle| handle.info.clone())
                    };
                    if let Some(info) = helper_info {
                        let mut info = lock_or_recover(&info);
                        info.public_url = origin;
                    }
                    crate::log(&format!(
                        "remote: IPv6 address changed {} -> {}; QR regenerated",
                        current, decision.address
                    ));
                }
                _ => {}
            }
        });
    }

    fn spawn_direct6_monitor(
        &self,
        test_epoch: u64,
        started_at: u64,
        timeout_ms: u64,
        stop_epoch: u64,
    ) {
        let service = self.clone();
        let poll = self.core.options.ipv6_test_poll_ms.max(1);
        thread::spawn(move || loop {
            thread::sleep(Duration::from_millis(poll));
            let _op = service.lock_op();
            if service.stop_epoch() != stop_epoch
                || service.core.direct6_epoch.load(Ordering::SeqCst) != test_epoch
            {
                return;
            }
            let phase = {
                let test = lock_or_recover(&service.core.direct6_test);
                match test.as_ref() {
                    Some(test) => test.phase.clone(),
                    None => return,
                }
            };
            if phase != "waiting" {
                return;
            }
            let paired_at = service.core.paired_at.load(Ordering::SeqCst);
            let last_request_at = service.core.last_request_at.load(Ordering::SeqCst);
            let now = now_ms();
            match ipv6::evaluate_test(started_at, paired_at, last_request_at, now, timeout_ms) {
                ipv6::TestVerdict::Idle => return,
                ipv6::TestVerdict::Waiting => {}
                ipv6::TestVerdict::Verified => {
                    let detection_label = {
                        let pending = lock_or_recover(&service.core.direct6_test);
                        pending.as_ref().and_then(|test| {
                            test.detection.as_ref().and_then(|detection| {
                                detection.chosen.as_ref().map(|chosen| {
                                    (chosen.address.clone(), chosen.origin_label.clone())
                                })
                            })
                        })
                    };
                    let verified_at = now_ms();
                    {
                        let mut test = lock_or_recover(&service.core.direct6_test);
                        if let Some(test) = test.as_mut() {
                            if test.phase != "waiting" {
                                return;
                            }
                            test.phase = "verified".to_string();
                            test.verified_at = verified_at;
                            test.failure = None;
                        }
                    }
                    {
                        let mut state = lock_or_recover(&service.core.state);
                        state.resume_error.clear();
                    }
                    service.update_prefs(|prefs| {
                        let mut changed = false;
                        if !prefs.direct6 {
                            prefs.direct6 = true;
                            changed = true;
                        }
                        if !prefs.remote_pref {
                            prefs.remote_pref = true;
                            changed = true;
                        }
                        if prefs.remote_mode != "direct6" {
                            prefs.remote_mode = "direct6".to_string();
                            changed = true;
                        }
                        changed
                    });
                    crate::log(&format!(
                        "direct6: verified by a paired request after {} ms; preference saved{}",
                        verified_at.saturating_sub(started_at),
                        detection_label
                            .map(|(address, label)| format!(" (stable {address}, {label})"))
                            .unwrap_or_default()
                    ));
                    return;
                }
                ipv6::TestVerdict::Timeout => {
                    let failure = json!({
                        "code": "timeout",
                        "message": format!("{} 秒内没有收到手机的配对请求", timeout_ms / 1000),
                        "reasons": ipv6::timeout_reasons(),
                    });
                    // Settle the proxy and preferences before publishing the
                    // terminal "timeout" phase, so a status read that observes
                    // timeout also observes remotePref=false and no proxy.
                    service.stop_locked("direct6 test timeout", false);
                    service.update_prefs(|prefs| {
                        if !prefs.remote_pref {
                            return false;
                        }
                        prefs.remote_pref = false;
                        true
                    });
                    {
                        let mut state = lock_or_recover(&service.core.state);
                        state.resume_error = format!(
                            "IPv6 测试超时：{} 秒内没有收到手机的配对请求",
                            timeout_ms / 1000
                        );
                    }
                    {
                        let mut test = lock_or_recover(&service.core.direct6_test);
                        if let Some(test) = test.as_mut() {
                            if test.phase != "waiting" {
                                return;
                            }
                            test.phase = "timeout".to_string();
                            test.failure = Some(failure.clone());
                        }
                    }
                    crate::log("direct6: test timed out; proxy stopped, remotePref cleared");
                    return;
                }
            }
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

    fn resolve_cloudflared(&self, entry_epoch: u64) -> Result<PathBuf, String> {
        if let Some(path) = &self.core.options.tunnel_binary {
            if usable_file(path, 1) {
                return Ok(path.clone());
            }
            return Err(format!(
                "未找到 cloudflared（resources/cloudflared/{}）；先运行 node scripts/prepare-cloudflared.cjs",
                self.core.options.bundle_key()
            ));
        }
        let bundled = self.bundled_candidates("cloudflared", "cloudflared");
        let cached = self
            .core
            .app_data
            .join("tools")
            .join(binary_name("cloudflared"));
        let key = self.core.options.bundle_key();
        let url = cloudflared_download_url(&self.core.options.platform, &self.core.options.arch);
        let checksum =
            cloudflared_download_sha256(&self.core.options.platform, &self.core.options.arch);
        let cancelled = || self.stop_epoch() != entry_epoch;
        ensure_cloudflared_available(
            &bundled,
            &cached,
            url.as_deref(),
            checksum,
            MIN_CLOUDFLARED_BYTES,
            &key,
            &cancelled,
        )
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
                candidates.push(ancestor.join("assets").join(kind).join(&key).join(&name));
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

    fn tunnel_command(
        &self,
        port: u16,
        entry_epoch: u64,
    ) -> Result<(PathBuf, Vec<String>), String> {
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
        let binary = self.resolve_cloudflared(entry_epoch)?;
        Ok((binary, default_tunnel_args(port)))
    }

    fn launch_tunnel(&self, port: u16, entry_epoch: u64) -> Result<(OwnedChild, String), String> {
        self.check_cancelled(entry_epoch)?;
        let (binary, args) = self.tunnel_command(port, entry_epoch)?;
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
    ) -> Result<OwnedChild, String> {
        let mut attempt = 0;
        loop {
            self.check_cancelled(entry_epoch)?;
            let mut command = Command::new(binary);
            command.args(args);
            command.stdin(Stdio::null());
            command.stdout(Stdio::piped());
            command.stderr(Stdio::piped());
            match OwnedChild::spawn(&mut command, CREATE_NO_WINDOW) {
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
    ) -> Result<OwnedChild, String> {
        let mut command = Command::new(binary);
        command.arg("run").arg("--config").arg(config);
        command.stdin(Stdio::null());
        command.stdout(Stdio::null());
        command.stderr(Stdio::null());
        let mut child = OwnedChild::spawn(&mut command, CREATE_NO_WINDOW)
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
        Ok(HelperHandle { port, server, info })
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
    } else if !public_url.is_empty() && mode == "direct6" {
        list.push(SmartCandidate {
            kind: "ipv6".to_string(),
            label: "IPv6 直连".to_string(),
            url: public_url.to_string(),
            priority: 2,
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
        state.public_url.clone()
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
        Err(error) if preferred > 0 && error.kind() == std::io::ErrorKind::AddrInUse => {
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

fn cloudflared_download_url(platform: &str, arch: &str) -> Option<String> {
    // Only the shipped Windows x64 artifact has a pinned binary digest. Other
    // platforms must use a bundled binary; refuse an unverifiable auto-download.
    if (platform, arch) != ("win32", "x64") {
        return None;
    }
    Some(format!(
        "https://github.com/cloudflare/cloudflared/releases/download/{CLOUDFLARED_VERSION}/cloudflared-windows-amd64.exe"
    ))
}

fn cloudflared_download_sha256(platform: &str, arch: &str) -> Option<&'static str> {
    ((platform, arch) == ("win32", "x64")).then_some(CLOUDFLARED_WINDOWS_X64_SHA256)
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(&mut output, "{byte:02x}");
    }
    output
}

fn ureq_error_label(error: &ureq::Error) -> String {
    match error {
        ureq::Error::Status(code, _) => format!("HTTP {code}"),
        ureq::Error::Transport(transport) => transport.to_string(),
    }
}

fn download_cloudflared(
    url: &str,
    destination: &Path,
    min_bytes: u64,
    expected_sha256: &str,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), String> {
    use std::io::Write as _;

    let parent = destination
        .parent()
        .ok_or_else(|| format!("cloudflared 缓存路径无效：{}", destination.display()))?;
    std::fs::create_dir_all(parent)
        .map_err(|error| format!("无法创建 cloudflared 缓存目录：{error}"))?;
    let mut temp_name = destination.as_os_str().to_os_string();
    temp_name.push(format!(".{}.{}.download", std::process::id(), now_ms()));
    let temp = PathBuf::from(temp_name);
    if temp.exists() {
        let _ = std::fs::remove_file(&temp);
    }

    let result = (|| -> Result<(), String> {
        if expected_sha256.len() != 64
            || !expected_sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err("下载的 cloudflared 缺少有效的 SHA-256 校验值".to_string());
        }
        if cancelled() {
            return Err(CANCELLED.to_string());
        }
        crate::log(&format!("remote: downloading cloudflared from {url}"));
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(20))
            .timeout_read(Duration::from_secs(30))
            .timeout_write(Duration::from_secs(30))
            .redirects(10)
            .build();
        let response = agent
            .get(url)
            .set(
                "User-Agent",
                concat!("AuraFolio-Tauri/", env!("CARGO_PKG_VERSION")),
            )
            .call()
            .map_err(|error| format!("下载 cloudflared 失败：{}", ureq_error_label(&error)))?;
        if response.status() != 200 {
            return Err(format!("下载 cloudflared 失败：HTTP {}", response.status()));
        }
        {
            let mut reader = response.into_reader();
            let mut file = std::fs::File::create(&temp)
                .map_err(|error| format!("无法写入 cloudflared 临时文件：{error}"))?;
            let mut buffer = [0u8; 64 * 1024];
            let mut hasher = Sha256::new();
            loop {
                if cancelled() {
                    return Err(CANCELLED.to_string());
                }
                let read = reader
                    .read(&mut buffer)
                    .map_err(|error| format!("下载 cloudflared 失败：{error}"))?;
                if read == 0 {
                    break;
                }
                hasher.update(&buffer[..read]);
                file.write_all(&buffer[..read])
                    .map_err(|error| format!("写入 cloudflared 失败：{error}"))?;
            }
            file.flush()
                .map_err(|error| format!("写入 cloudflared 失败：{error}"))?;
            file.sync_all()
                .map_err(|error| format!("同步 cloudflared 临时文件失败：{error}"))?;
            let actual = hex_lower(&hasher.finalize());
            if actual != expected_sha256.to_ascii_lowercase() {
                return Err("下载的 cloudflared SHA-256 与固定版本不匹配，已拒绝执行".to_string());
            }
        }
        if cancelled() {
            return Err(CANCELLED.to_string());
        }
        let size = std::fs::metadata(&temp)
            .map(|metadata| metadata.len())
            .unwrap_or(0);
        if size < min_bytes {
            return Err(format!(
                "下载的 cloudflared 不完整（{size} bytes < {min_bytes}）"
            ));
        }
        std::fs::rename(&temp, destination)
            .map_err(|error| format!("无法替换 cloudflared 缓存：{error}"))?;
        #[cfg(unix)]
        {
            std::fs::set_permissions(destination, std::fs::Permissions::from_mode(0o755))
                .map_err(|error| format!("无法设置 cloudflared 可执行权限：{error}"))?;
        }
        if !usable_file(destination, min_bytes) {
            return Err("下载的 cloudflared 不可用".to_string());
        }
        Ok(())
    })();

    if temp.exists() {
        let _ = std::fs::remove_file(&temp);
    }
    result?;
    crate::log("remote: cloudflared ready");
    Ok(())
}

fn ensure_cloudflared_available(
    bundled: &[PathBuf],
    cached: &Path,
    download_url: Option<&str>,
    expected_sha256: Option<&str>,
    min_bytes: u64,
    platform_key: &str,
    cancelled: &dyn Fn() -> bool,
) -> Result<PathBuf, String> {
    for candidate in bundled {
        if usable_file(candidate, min_bytes) {
            crate::log(&format!(
                "remote: using bundled cloudflared ({})",
                candidate.display()
            ));
            return Ok(candidate.clone());
        }
    }
    if usable_file(cached, min_bytes) {
        crate::log(&format!(
            "remote: using cached cloudflared ({})",
            cached.display()
        ));
        return Ok(cached.to_path_buf());
    }
    let Some(url) = download_url else {
        return Err(format!(
            "未找到 cloudflared，且没有适用于 {platform_key} 的下载地址；先运行 node scripts/prepare-cloudflared.cjs"
        ));
    };
    let Some(checksum) = expected_sha256 else {
        return Err(format!(
            "未找到 cloudflared，且 {platform_key} 没有固定 SHA-256 的可信下载；请使用随包资源"
        ));
    };
    download_cloudflared(url, cached, min_bytes, checksum, cancelled)?;
    Ok(cached.to_path_buf())
}

fn kill_child(child: &mut OwnedChild) {
    child.terminate_tree();
}

fn exit_code_label(status: &ExitStatus) -> String {
    status
        .code()
        .map(|code| code.to_string())
        .unwrap_or_else(|| "null".to_string())
}

fn tunnel_busy(error: &std::io::Error) -> bool {
    matches!(error.raw_os_error(), Some(32) | Some(33))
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
    use std::sync::atomic::{AtomicI32, AtomicUsize};

    #[test]
    fn tunnel_retry_only_treats_sharing_or_lock_conflicts_as_busy() {
        assert!(tunnel_busy(&std::io::Error::from_raw_os_error(32)));
        assert!(tunnel_busy(&std::io::Error::from_raw_os_error(33)));
        assert!(!tunnel_busy(&std::io::Error::from_raw_os_error(5)));
        assert!(!tunnel_busy(&std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "supervision setup refusal",
        )));
    }

    struct RemoteHarness {
        service: RemoteService,
        home: PathBuf,
        app_data: PathBuf,
    }

    impl RemoteHarness {
        fn new(name: &str, options: RemoteOptions) -> Self {
            let home = temp_dir(name);
            let app_data = home.join("appdata");
            let service =
                RemoteService::with_options(home.clone(), app_data.clone(), home.clone(), options);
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
        let mut response =
            tiny_http::Response::from_data(body.into_bytes()).with_status_code(status);
        for (name, value) in headers {
            if let Ok(header) = tiny_http::Header::from_bytes(name.as_bytes(), value.as_bytes()) {
                response.add_header(header);
            }
        }
        let _ = request.respond(response);
    }

    fn serve_mock(mut request: tiny_http::Request, port: u16, log: Arc<Mutex<MockLog>>) {
        let original = request.url().to_string();
        let (path, query) = original.split_once('?').unwrap_or((original.as_str(), ""));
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
        if path == "/" && query.split('&').any(|part| part == "token=T") && !authenticated {
            lock_or_recover(&log).logins += 1;
            mock_respond(
                request,
                303,
                vec![
                    ("location".into(), "./".into()),
                    (
                        "set-cookie".into(),
                        "sess=1; Domain=127.0.0.1; Path=/; HttpOnly; SameSite=Strict".into(),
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
        phone_call_at(agent, "127.0.0.1", port, method, path, headers, body)
    }

    fn phone_call_at(
        agent: &ureq::Agent,
        host: &str,
        port: u16,
        method: &str,
        path: &str,
        headers: &[(&str, &str)],
        body: Option<&str>,
    ) -> PhoneReply {
        let url = format!("http://{host}:{port}{path}");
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

    struct Direct6Fixture {
        options: RemoteOptions,
        address: Arc<Mutex<String>>,
        firewall_code: Arc<AtomicI32>,
        firewall_calls: Arc<AtomicUsize>,
    }

    fn direct6_fixture(address: &str) -> Direct6Fixture {
        let address = Arc::new(Mutex::new(address.to_string()));
        let firewall_code = Arc::new(AtomicI32::new(0));
        let firewall_calls = Arc::new(AtomicUsize::new(0));
        let detector_address = address.clone();
        let prober_address = address.clone();
        let runner_code = firewall_code.clone();
        let runner_calls = firewall_calls.clone();
        let mut options = test_options();
        options.platform = "win32".to_string();
        options.ipv6_test_timeout_ms = 5_000;
        options.ipv6_test_poll_ms = 20;
        options.address_watch_ms = 0;
        options.app_path = Some(PathBuf::from(r"C:\Program Files\AuraFolio\AuraFolio.exe"));
        options.ipv6_detector = Some(Arc::new(move || {
            let current = lock_or_recover(&detector_address).clone();
            if current.is_empty() {
                ipv6::unsupported_detection("win32")
            } else {
                ipv6::test_detection(&current)
            }
        }));
        options.ipv6_prober = Some(Arc::new(move || {
            let current = lock_or_recover(&prober_address).clone();
            if current.is_empty() {
                ipv6::Probe {
                    reason: "没有全局 IPv6 地址".to_string(),
                    ..ipv6::Probe::default()
                }
            } else {
                ipv6::test_probe(&current)
            }
        }));
        options.ipv6_firewall_runner = Some(Arc::new(move |_, _| {
            runner_calls.fetch_add(1, Ordering::SeqCst);
            ipv6::CommandOutput {
                code: runner_code.load(Ordering::SeqCst),
                stdout: String::new(),
                stderr: String::new(),
                error: String::new(),
            }
        }));
        Direct6Fixture {
            options,
            address,
            firewall_code,
            firewall_calls,
        }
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
            ipv6_detector: None,
            ipv6_prober: None,
            ipv6_firewall_runner: None,
            lan_firewall_runner: Some(Arc::new(|_, _| ipv6::CommandOutput {
                code: 0,
                stdout: String::new(),
                stderr: String::new(),
                error: String::new(),
            })),
            ipv6_test_timeout_ms: 60_000,
            ipv6_test_poll_ms: 1_000,
            address_watch_ms: 0,
            app_path: None,
            direct6_hostname: String::new(),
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
            // Tauri's test launcher places this binary under
            // target/debug/build/<crate>/<hash>/out, deeper than a plain
            // Cargo test executable. Walk far enough to reach the workspace
            // root's checked-out `aura-folio/launcher/assets` fixtures.
            for ancestor in exe.ancestors().skip(1).take(12) {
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
            .unwrap_or_else(|| PathBuf::from(format!("missing-asset-{kind}-{key}-{name}")))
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
        crate::store::unread_apply(&harness.app_data, &json!({ "mark": ["seed-1"] })).unwrap();
        let snapshot = service.start("lan");
        assert_eq!(snapshot["phase"], "connected", "{snapshot}");
        assert_eq!(snapshot["active"], true);
        let port = snapshot["localPort"].as_u64().unwrap() as u16;
        let pairing = snapshot["pairing"].as_str().unwrap().to_string();
        assert_eq!(pairing.len(), 36);
        let expected_entry = format!("http://192.168.1.9:{port}/__aura/claim?p={pairing}");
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
        let wrong_smart = phone_call(&agent, port, "GET", "/__aura/smart?p=wrong", &[], None);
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

        let claim_again = phone_call(
            &agent,
            port,
            "GET",
            &claim_path,
            &[("cookie", &cookie)],
            None,
        );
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

        let redirected = phone_call(&agent, port, "GET", "/redir", &[("cookie", &cookie)], None);
        assert_eq!(redirected.status, 302);
        assert_eq!(redirected.header("location"), Some("/foo"));

        let candidates_denied = phone_call(&agent, port, "GET", "/__aura/candidates", &[], None);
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
            &[("cookie", &cookie), ("content-type", "application/json")],
            Some(r#"{"mark":["phone-a"],"ack":["seed-1"]}"#),
        );
        assert_eq!(marked.status, 200, "{}", marked.body);
        let marked_json: Value = serde_json::from_str(&marked.body).unwrap();
        assert_eq!(marked_json["unread"], json!(["phone-a"]));
        assert_eq!(
            crate::store::unread_snapshot(&harness.app_data)["unread"],
            json!(["phone-a"])
        );

        let retired_loop = phone_call(
            &agent,
            port,
            "GET",
            "/__aura/loop",
            &[("cookie", &cookie)],
            None,
        );
        assert_eq!(retired_loop.status, 404);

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
        assert_eq!(revoked["resumeError"], "配对已吊销，下次启动会生成新二维码");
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
        assert_eq!(calls[1].1["payload"]["args"]["deviceId"], "phone-old");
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

        let mut stream = TcpStream::connect(SocketAddr::from(([127, 0, 0, 1], port))).unwrap();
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
            ReconnectPlan::Retry {
                delay_ms: 5_000,
                ..
            }
        ));
    }

    #[test]
    fn cookie_rewrites_match_electron_patterns() {
        assert_eq!(
            helper::clean_cookie_header(
                "sid=abc; Path=/; Domain=.example.com; HttpOnly; SameSite=Strict"
            ),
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
        assert_eq!(
            routes[2]["handle"][1]["headers"]["request"]["set"]["Host"],
            json!(["127.0.0.1:3080"])
        );
        assert_eq!(
            routes[2]["handle"][1]["headers"]["request"]["set"]["Origin"],
            json!(["http://127.0.0.1:3080"])
        );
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
    fn pairing_is_memory_only_and_legacy_field_is_removed() {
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
        assert!(loaded.remote_pairing.is_empty());
        assert_eq!(loaded.remote_lan_port, 4444);
        let persisted = fs::read_to_string(home.join("remote-state.json")).unwrap();
        assert!(!persisted.contains("remotePairing"));
        assert!(!persisted.contains(&pairing));

        // A file left by an earlier candidate is scrubbed, not reused.
        let mut legacy: serde_json::Value = serde_json::from_str(&persisted).unwrap();
        legacy["remotePairing"] = json!(pairing);
        fs::write(
            home.join("remote-state.json"),
            serde_json::to_vec(&legacy).unwrap(),
        )
        .unwrap();
        let migrated = Prefs::load(&home);
        assert!(migrated.remote_pairing.is_empty());
        let scrubbed = fs::read_to_string(home.join("remote-state.json")).unwrap();
        assert!(!scrubbed.contains("remotePairing"));
        assert!(!scrubbed.contains(&pairing));
        assert!(migrated.remote_pref);
        assert_eq!(migrated.remote_lan_port, 4444);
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
        assert!(candidates.iter().any(|item| item["kind"] == "tunnel"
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
        assert!(
            reconnected,
            "tunnel did not reconnect: {}",
            service.status()
        );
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
        let smart = phone_call(&agent, new_port, "GET", &smart_path, &[], None);
        assert_eq!(smart.status, 200);
        assert!(smart.body.contains("https://fake-tunnel.trycloudflare.com"));
    }

    #[test]
    fn failed_tunnel_keeps_lan_fallback_and_manual_retry_reconnects() {
        let mock = MockDsh::start();
        let options = RemoteOptions {
            lan_provider: Some(test_lan_provider()),
            tunnel_override: Some(PathBuf::from("node")),
            tunnel_override_args: Some(vec!["-e".to_string(), "process.exit(1)".to_string()]),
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
        assert_eq!(snapshot["lanOnly"], true);
        assert!(snapshot["qr"].as_str().is_some_and(|qr| !qr.is_empty()));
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
            service.status()["retryExhausted"] == true
                && service.status()["phase"] == "connected"
                && service.status()["lanOnly"] == true
        });
        let status = service.status();
        assert!(exhausted, "{status}");
        assert_eq!(status["retryExhausted"], true);
        assert_eq!(status["phase"], "connected");
        assert_eq!(status["active"], true);
        assert_eq!(status["lanOnly"], true);
        assert_eq!(status["localPort"], port);
        assert_eq!(status["retryAt"], 0);
        assert_eq!(status["reconnectAttempt"], 2);
        assert_eq!(
            status["url"],
            format!("http://192.168.1.9:{port}/__aura/smart?p={pairing}")
        );
        assert!(!status["qr"].as_str().unwrap().is_empty());
        let remaining = status["candidates"].as_array().unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0]["kind"], "lan");
        assert!(status["lastError"]
            .as_str()
            .is_some_and(|error| error.contains("cloudflared")));
        let ping = phone_call(&agent, port, "GET", "/__aura/ping", &[], None);
        assert_eq!(ping.status, 204);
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
        assert!(!smart.body.contains("trycloudflare"));
        assert!(harness.app_data.join("remote-caddy.json").exists());

        let retried = service.retry();
        assert_eq!(retried["phase"], "reconnecting", "{retried}");
        assert_eq!(retried["active"], true);
        assert_eq!(retried["retryExhausted"], false);
        assert_eq!(retried["lanOnly"], true);
        assert!(retried["localPort"].as_u64().unwrap() > 0);
        assert!(retried["url"]
            .as_str()
            .is_some_and(|url| url.starts_with("http://192.168.1.9:")));
    }

    #[test]
    fn lan_mode_stops_when_firewall_approval_is_cancelled() {
        let mock = MockDsh::start();
        let calls = Arc::new(AtomicUsize::new(0));
        let runner_calls = calls.clone();
        let options = RemoteOptions {
            platform: "win32".to_string(),
            lan_provider: Some(test_lan_provider()),
            lan_firewall_runner: Some(Arc::new(move |spec, _| {
                runner_calls.fetch_add(1, Ordering::SeqCst);
                ipv6::CommandOutput {
                    code: if spec.script.is_some() {
                        ipv6::UAC_CANCELLED
                    } else {
                        1
                    },
                    stdout: String::new(),
                    stderr: String::new(),
                    error: String::new(),
                }
            })),
            ..test_options()
        };
        let harness = RemoteHarness::new("lan-firewall-cancel", options);
        let service = &harness.service;
        service.set_host(mock.port, "T".to_string(), 1);

        let snapshot = service.start("lan");
        assert_eq!(snapshot["phase"], "idle", "{snapshot}");
        assert_eq!(snapshot["active"], false);
        assert_eq!(snapshot["localPort"], 0);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert!(snapshot["error"]
            .as_str()
            .is_some_and(|error| error.contains("局域网直连启动失败") && error.contains("UAC")));
        assert!(!harness.app_data.join("remote-caddy.json").exists());
    }

    #[test]
    fn auto_mode_keeps_tunnel_and_reports_missing_lan_firewall() {
        let mock = MockDsh::start();
        let calls = Arc::new(AtomicUsize::new(0));
        let runner_calls = calls.clone();
        let options = RemoteOptions {
            platform: "win32".to_string(),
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
            lan_firewall_runner: Some(Arc::new(move |spec, _| {
                runner_calls.fetch_add(1, Ordering::SeqCst);
                ipv6::CommandOutput {
                    code: if spec.script.is_some() {
                        ipv6::UAC_CANCELLED
                    } else {
                        1
                    },
                    stdout: String::new(),
                    stderr: String::new(),
                    error: String::new(),
                }
            })),
            ..test_options()
        };
        let harness = RemoteHarness::new("auto-firewall-cancel", options);
        let service = &harness.service;
        service.set_host(mock.port, "T".to_string(), 1);

        let snapshot = service.start("auto");
        assert_eq!(snapshot["phase"], "connected", "{snapshot}");
        assert_eq!(snapshot["active"], true);
        assert_eq!(snapshot["lanOnly"], false);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert!(snapshot["lanWarning"]
            .as_str()
            .is_some_and(|warning| warning.contains("局域网备用未就绪") && warning.contains("UAC")));
        assert!(snapshot["url"]
            .as_str()
            .is_some_and(|url| url.starts_with("https://fake-tunnel.trycloudflare.com/")));
        let candidates = snapshot["candidates"].as_array().unwrap();
        assert!(candidates.iter().any(|item| item["kind"] == "lan"));
        assert!(candidates.iter().any(|item| item["kind"] == "tunnel"));
    }

    #[test]
    fn auto_mode_without_lan_firewall_does_not_advertise_lan_only() {
        let mock = MockDsh::start();
        let calls = Arc::new(AtomicUsize::new(0));
        let runner_calls = calls.clone();
        let options = RemoteOptions {
            platform: "win32".to_string(),
            lan_provider: Some(test_lan_provider()),
            tunnel_override: Some(PathBuf::from("node")),
            tunnel_override_args: Some(vec!["-e".to_string(), "process.exit(1)".to_string()]),
            tunnel_timeout_ms: 2_000,
            retry_delays_ms: vec![180, 300],
            stable_reset_ms: 5_000,
            guard_poll_ms: 20,
            lan_firewall_runner: Some(Arc::new(move |spec, _| {
                runner_calls.fetch_add(1, Ordering::SeqCst);
                ipv6::CommandOutput {
                    code: if spec.script.is_some() {
                        ipv6::UAC_CANCELLED
                    } else {
                        1
                    },
                    stdout: String::new(),
                    stderr: String::new(),
                    error: String::new(),
                }
            })),
            ..test_options()
        };
        let harness = RemoteHarness::new("auto-firewall-cancel-tunnel-fail", options);
        let service = &harness.service;
        service.set_host(mock.port, "T".to_string(), 1);

        let snapshot = service.start("auto");
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert!(snapshot["lanWarning"]
            .as_str()
            .is_some_and(|warning| warning.contains("UAC")), "{snapshot}");

        let exhausted = wait_until(Duration::from_secs(10), || {
            service.status()["retryExhausted"] == true
                && service.status()["phase"] == "disconnected"
        });
        let status = service.status();
        assert!(exhausted, "{status}");
        assert_eq!(status["phase"], "disconnected", "{status}");
        assert_eq!(status["active"], false, "{status}");
        assert_eq!(status["localPort"], 0, "{status}");
        assert_eq!(status["lanOnly"], false, "{status}");
        assert_eq!(status["qr"], "", "{status}");
        assert_eq!(status["url"], "", "{status}");
        assert!(status["lanWarning"]
            .as_str()
            .is_some_and(|warning| warning.contains("UAC")), "{status}");
        assert!(status["lastError"]
            .as_str()
            .is_some_and(|error| error.contains("cloudflared")), "{status}");
        assert!(!harness.app_data.join("remote-caddy.json").exists());

        let before = calls.load(Ordering::SeqCst);
        let retried = service.retry();
        assert_eq!(retried["lanOnly"], false, "{retried}");
        assert!(
            calls.load(Ordering::SeqCst) > before,
            "manual retry did not run the firewall step again: {retried}"
        );
    }

    #[test]
    fn missing_caddy_reports_an_error_without_a_session() {
        let missing = std::env::temp_dir().join(format!("auraf-absent-caddy-{}.exe", now_ms()));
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
            let denied = phone_call(&agent, port, "GET", "/__aura/claim?p=wrong", &[], None);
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

        assert!(service.on_host_stopped_for(4, "host restart").is_none());
        assert!(lock_or_recover(&service.core.state).host.is_some());
        assert!(service.on_host_launch(5).is_none());
        assert!(lock_or_recover(&service.core.state).host.is_some());

        let stopped = service.on_host_stopped_for(5, "host restart").unwrap();
        assert_eq!(stopped["phase"], "idle");
        assert!(lock_or_recover(&service.core.state).host.is_none());
        assert!(service.on_host_stopped_for(5, "host restart").is_none());

        service.set_host(3080, "new".to_string(), 6);
        let restarted = service.on_host_launch(7).unwrap();
        assert_eq!(restarted["phase"], "idle");
        assert!(lock_or_recover(&service.core.state).host.is_none());
    }

    #[test]
    fn ipv6_start_checks_host_then_stops_cleanly_on_uac_cancel() {
        let Direct6Fixture {
            options,
            firewall_code,
            firewall_calls,
            ..
        } = direct6_fixture("2001:db8::1");
        let harness = RemoteHarness::new("ipv6-uac-cancel", options);
        let service = &harness.service;

        let missing = service.ipv6_start();
        assert_eq!(missing["ok"], false);
        assert_eq!(missing["phase"], "failed");
        assert_eq!(missing["failure"]["code"], "host-not-ready");
        assert_eq!(missing["detection"], Value::Null);
        assert_eq!(missing["firewall"], Value::Null);
        assert_eq!(firewall_calls.load(Ordering::SeqCst), 0);
        assert!(caddy_pid(service).is_none());

        let mock = MockDsh::start();
        service.set_host(mock.port, "T".to_string(), 1);
        firewall_code.store(ipv6::UAC_CANCELLED, Ordering::SeqCst);
        let started = service.ipv6_start();
        assert_eq!(started["ok"], false, "{started}");
        assert_eq!(started["phase"], "failed");
        assert_eq!(started["failure"]["code"], "uac-cancelled");
        assert_eq!(started["firewall"]["mode"], "auto");
        assert_eq!(started["firewall"]["applied"], false);
        assert_eq!(started["firewall"]["rule"], ipv6::FIREWALL_RULE);
        assert_eq!(firewall_calls.load(Ordering::SeqCst), 1);
        assert_eq!(started["detection"]["supported"], true);
        assert!(
            caddy_pid(service).is_none(),
            "UAC cancel must not start the proxy"
        );
        let status = service.ipv6_status();
        assert_eq!(status["phase"], "failed");
        assert_eq!(status["failure"]["code"], "uac-cancelled");
        assert_eq!(status["remote"]["active"], false);
    }

    #[test]
    fn ipv6_start_host_stop_does_not_wait_for_detection() {
        use std::sync::mpsc;

        let Direct6Fixture { mut options, .. } = direct6_fixture("2001:db8::1");
        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let release_rx = Arc::new(Mutex::new(release_rx));
        options.ipv6_detector = Some(Arc::new(move || {
            let _ = entered_tx.send(());
            let _ = lock_or_recover(&release_rx).recv();
            ipv6::test_detection("2001:db8::1")
        }));
        let harness = RemoteHarness::new("ipv6-detection-lock", options);
        let service = &harness.service;
        let mock = MockDsh::start();
        service.set_host(mock.port, "T".to_string(), 1);

        let starter = service.clone();
        let start_thread = thread::spawn(move || starter.ipv6_start());
        entered_rx
            .recv_timeout(Duration::from_secs(3))
            .expect("IPv6 start should reach detection");

        let stopper = service.clone();
        let (stopped_tx, stopped_rx) = mpsc::channel();
        let stop_thread = thread::spawn(move || {
            let result = stopper.on_host_stopped_for(1, "host restart");
            let _ = stopped_tx.send(result.is_some());
        });
        let stopped_during_detection = stopped_rx.recv_timeout(Duration::from_secs(2)).is_ok();
        let _ = release_tx.send(());
        let started = start_thread.join().unwrap();
        let _ = stop_thread.join().unwrap();

        assert!(
            stopped_during_detection,
            "Host stop must not wait for IPv6 address detection"
        );
        assert_eq!(started["error"], CANCELLED, "{started}");
        assert_eq!(service.ipv6_status()["phase"], "idle");
        assert!(caddy_pid(service).is_none());
    }

    #[test]
    fn ipv6_start_host_stop_does_not_wait_for_uac() {
        use std::sync::mpsc;

        let Direct6Fixture { mut options, .. } = direct6_fixture("2001:db8::1");
        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let release_rx = Arc::new(Mutex::new(release_rx));
        options.ipv6_firewall_runner = Some(Arc::new(move |_, _| {
            let _ = entered_tx.send(());
            let _ = lock_or_recover(&release_rx).recv();
            ipv6::CommandOutput {
                code: 0,
                stdout: String::new(),
                stderr: String::new(),
                error: String::new(),
            }
        }));
        let harness = RemoteHarness::new("ipv6-uac-lock", options);
        let service = &harness.service;
        let mock = MockDsh::start();
        service.set_host(mock.port, "T".to_string(), 1);

        let starter = service.clone();
        let start_thread = thread::spawn(move || starter.ipv6_start());
        entered_rx
            .recv_timeout(Duration::from_secs(3))
            .expect("IPv6 start should reach the firewall step");

        let stopper = service.clone();
        let (stopped_tx, stopped_rx) = mpsc::channel();
        let stop_thread = thread::spawn(move || {
            let result = stopper.on_host_stopped_for(1, "host restart");
            let _ = stopped_tx.send(result.is_some());
        });
        let stopped_during_prompt = stopped_rx.recv_timeout(Duration::from_secs(2)).is_ok();
        let _ = release_tx.send(());
        let started = start_thread.join().unwrap();
        let _ = stop_thread.join().unwrap();

        assert!(
            stopped_during_prompt,
            "Host stop must not wait for an unanswered UAC prompt"
        );
        assert_eq!(started["error"], CANCELLED, "{started}");
        assert_eq!(service.ipv6_status()["phase"], "idle");
        assert!(caddy_pid(service).is_none());
    }

    #[test]
    fn ipv6_detect_falls_back_to_the_first_address_for_diagnostics() {
        let Direct6Fixture { mut options, .. } = direct6_fixture("2001:db8::1");
        options.ipv6_detector = Some(Arc::new(|| ipv6::Detection {
            supported: false,
            addresses: vec![ipv6::AddressInfo {
                address: "2001:db8::9".to_string(),
                iface: "Ethernet".to_string(),
                suffix_origin: "random".to_string(),
                prefix_origin: "routeradvertisement".to_string(),
                state: "preferred".to_string(),
                skip_as_source: false,
                metadata_missing: false,
            }],
            chosen: None,
            address_reason: "只有临时/随机 IPv6 地址；需要稳定地址（no-stable-address）"
                .to_string(),
            reason: "no-stable-address".to_string(),
            platform: "win32".to_string(),
            ..ipv6::Detection::default()
        }));
        let harness = RemoteHarness::new("ipv6-detect-fallback", options);
        let detect = harness.service.ipv6_detect();
        assert_eq!(detect["ok"], true);
        assert_eq!(detect["chosen"]["address"], "2001:db8::9");
        assert_eq!(detect["chosen"]["iface"], "Ethernet");
        assert_eq!(detect["chosen"]["suffixOrigin"], "random");
        assert_eq!(detect["chosen"]["prefixOrigin"], "routeradvertisement");
        assert_eq!(detect["chosen"]["state"], "preferred");
        assert_eq!(detect["chosen"]["skipAsSource"], false);
        assert_eq!(detect["chosen"]["metadataMissing"], false);
        assert_eq!(
            detect["chosen"]["reason"],
            detect["detection"]["addressReason"]
        );
        assert!(detect["chosen"].get("stable").is_none());
        assert_eq!(detect["failure"]["code"], "no-stable-address");
    }

    #[test]
    fn direct6_start_serves_ipv6_phone_and_verifies_pairing() {
        let Direct6Fixture {
            options,
            firewall_calls,
            ..
        } = direct6_fixture("2001:db8::1");
        let harness = RemoteHarness::new("ipv6-verified", options);
        let service = &harness.service;
        let mock = MockDsh::start();
        service.set_host(mock.port, "T".to_string(), 1);

        let started = service.ipv6_start();
        assert_eq!(started["ok"], true, "{started}");
        assert_eq!(started["phase"], "connected");
        assert_eq!(started["active"], true);
        assert_eq!(started["mode"], "direct6");
        assert_eq!(started["address"], "2001:db8::1");
        assert!(started["qr"]
            .as_str()
            .is_some_and(|qr| qr.starts_with("<svg ")));
        assert_eq!(started["firewall"]["applied"], true);
        assert_eq!(firewall_calls.load(Ordering::SeqCst), 1);
        assert_eq!(started["remote"]["phase"], "connected");
        assert_eq!(started["remote"]["mode"], "direct6");
        assert_eq!(started["remote"]["address"], "2001:db8::1");
        let url = started["remote"]["url"].as_str().unwrap_or_default();
        assert!(
            url.starts_with("http://[2001:db8::1]:"),
            "unexpected IPv6 entry: {url}"
        );
        assert!(url.contains("/__aura/smart?p="), "{url}");
        assert!(started["remote"]["qr"]
            .as_str()
            .is_some_and(|qr| qr.starts_with("<svg ")));
        let candidates = started["remote"]["candidates"].as_array().unwrap();
        assert!(candidates
            .iter()
            .any(|item| item["kind"] == "ipv6" && item["label"] == "IPv6 直连"));
        let port = started["remote"]["localPort"].as_u64().unwrap() as u16;
        let pairing = started["remote"]["pairing"].as_str().unwrap().to_string();
        assert_eq!(service.ipv6_status()["phase"], "waiting");

        let agent = phone_agent();
        let claim_path = format!("/__aura/claim?p={pairing}");
        let claim = phone_call_at(&agent, "[::1]", port, "GET", &claim_path, &[], None);
        assert_eq!(claim.status, 303, "{}", claim.body);
        assert_eq!(claim.header("location"), Some("/"));
        assert_eq!(claim.cookies().len(), 1);

        let verified = wait_until(Duration::from_secs(3), || {
            service.ipv6_status()["phase"] == "verified"
        });
        assert!(verified, "{}", service.ipv6_status());
        let status = service.ipv6_status();
        assert_eq!(status["phase"], "verified");
        assert_eq!(status["failure"], Value::Null);
        assert!(status["verifiedAt"].as_u64().unwrap() > 0);
        assert_eq!(status["pref"], true);
        assert_eq!(status["remote"]["active"], true);
        assert_eq!(status["remote"]["address"], "2001:db8::1");
        let prefs = service.prefs_snapshot();
        assert!(prefs.direct6);
        assert!(prefs.remote_pref);
        assert_eq!(prefs.remote_mode, "direct6");

        let stopped = service.ipv6_stop();
        assert_eq!(stopped["ok"], true);
        assert_eq!(stopped["phase"], "idle");
        assert_eq!(stopped["remoteStatus"]["active"], false);
        assert_eq!(stopped["remoteStatus"]["pref"], false);
        assert_eq!(service.ipv6_status()["phase"], "idle");
    }

    #[test]
    fn direct6_start_prefers_the_configured_ddns_hostname() {
        let Direct6Fixture { mut options, .. } = direct6_fixture("2001:db8::1");
        options.direct6_hostname = "https://phone.example.test/".to_string();
        let harness = RemoteHarness::new("ipv6-hostname", options);
        let service = &harness.service;
        let mock = MockDsh::start();
        service.set_host(mock.port, "T".to_string(), 1);

        let started = service.ipv6_start();
        assert_eq!(started["ok"], true, "{started}");
        assert_eq!(started["phase"], "connected");
        let port = started["remote"]["localPort"].as_u64().unwrap();
        let prefix = format!("http://phone.example.test:{port}");
        let url = started["remote"]["url"].as_str().unwrap_or_default();
        assert!(
            url.starts_with(&format!("{prefix}/__aura/smart?p=")),
            "{url}"
        );
        // The snapshot exposes the raw setting (Electron does not normalize
        // this field); URLs use the normalized origin.
        assert_eq!(started["remote"]["hostname"], "https://phone.example.test/");
        let candidates = started["remote"]["candidates"].as_array().unwrap();
        let ipv6 = candidates
            .iter()
            .find(|item| item["kind"] == "ipv6")
            .expect("ipv6 candidate");
        assert_eq!(ipv6["url"], url.split("/__aura/").next().unwrap());
        assert!(ipv6["url"].as_str().unwrap().starts_with(&prefix));
        assert!(!service.status()["url"]
            .as_str()
            .unwrap()
            .contains("[2001:db8::1]"));
    }

    #[test]
    fn new_loads_the_ddns_hostname_from_settings() {
        let dir = tempfile::tempdir().unwrap();
        let settings = crate::settings::Settings {
            auto_start: false,
            close_action: crate::settings::CloseAction::default(),
            remote6: crate::settings::Remote6Settings {
                hostname: "phone.example.test".to_string(),
            },
        };
        settings.save(dir.path()).unwrap();
        let service = RemoteService::new(
            dir.path().to_path_buf(),
            dir.path().to_path_buf(),
            dir.path().to_path_buf(),
        );
        assert_eq!(service.core.options.direct6_hostname, "phone.example.test");
        assert_eq!(service.snapshot_now()["hostname"], "phone.example.test");
    }

    #[test]
    fn direct6_test_timeout_stops_proxy_and_clears_saved_preference() {
        let Direct6Fixture { mut options, .. } = direct6_fixture("2001:db8::1");
        options.ipv6_test_timeout_ms = 350;
        let harness = RemoteHarness::new("ipv6-timeout", options);
        let service = &harness.service;
        let mock = MockDsh::start();
        service.set_host(mock.port, "T".to_string(), 1);
        let started = service.ipv6_start();
        assert_eq!(started["ok"], true, "{started}");
        assert_eq!(started["phase"], "connected");
        assert_eq!(service.ipv6_status()["pref"], true);

        let timed_out = wait_until(Duration::from_secs(3), || {
            service.ipv6_status()["phase"] == "timeout"
        });
        assert!(timed_out, "{}", service.ipv6_status());
        let status = service.ipv6_status();
        assert_eq!(status["phase"], "timeout");
        assert_eq!(status["failure"]["code"], "timeout");
        assert_eq!(status["failure"]["reasons"].as_array().unwrap().len(), 3);
        assert!(status["failure"]["message"]
            .as_str()
            .is_some_and(|message| message.contains("秒内没有收到手机的配对请求")));
        assert_eq!(status["remote"]["active"], false);
        assert_eq!(status["remote"]["mode"], "");
        assert!(caddy_pid(service).is_none());
        let prefs = service.prefs_snapshot();
        assert!(!prefs.remote_pref, "timeout must clear remotePref");
        assert!(!prefs.direct6);
        let resumed = service.status();
        assert!(resumed["resumeError"]
            .as_str()
            .is_some_and(|error| error.starts_with("IPv6 测试超时：")));
    }

    #[test]
    fn direct6_auto_resume_reuses_the_verified_preference() {
        let Direct6Fixture { options, .. } = direct6_fixture("2001:db8::1");
        let harness = RemoteHarness::new("ipv6-auto-resume", options);
        let service = &harness.service;
        let mock = MockDsh::start();
        service.set_host(mock.port, "T".to_string(), 1);
        let started = service.ipv6_start();
        assert_eq!(started["ok"], true, "{started}");

        // A non-user stop keeps the preference, like a Host restart.
        service.stop("test pause");
        let stopped = service.status();
        assert_eq!(stopped["active"], false);
        assert_eq!(stopped["pref"], true);
        assert_eq!(stopped["savedMode"], "direct6");

        service.auto_resume();
        let resumed = service.status();
        assert_eq!(resumed["active"], true, "{resumed}");
        assert_eq!(resumed["mode"], "direct6");
        assert_eq!(resumed["address"], "2001:db8::1");
        assert_eq!(resumed["pref"], true);
        assert_eq!(service.ipv6_status()["phase"], "idle");
    }

    #[test]
    fn direct6_auto_resume_reports_detection_failure() {
        let Direct6Fixture { options, .. } = direct6_fixture("");
        let harness = RemoteHarness::new("ipv6-auto-resume-fail", options);
        let service = &harness.service;
        let mock = MockDsh::start();
        service.set_host(mock.port, "T".to_string(), 1);
        service.update_prefs(|prefs| {
            prefs.remote_pref = true;
            prefs.remote_mode = "direct6".to_string();
            true
        });

        service.auto_resume();
        let status = service.status();
        assert_eq!(status["active"], false);
        assert!(status["resumeError"]
            .as_str()
            .is_some_and(|error| error.starts_with("自动恢复失败：")));
        assert!(caddy_pid(service).is_none());
    }

    #[test]
    fn direct6_address_watcher_rebinds_and_regenerates_entry() {
        let Direct6Fixture {
            mut options,
            address,
            ..
        } = direct6_fixture("2001:db8::1");
        options.address_watch_ms = 25;
        options.ipv6_test_timeout_ms = 10_000;
        let harness = RemoteHarness::new("ipv6-watch", options);
        let service = &harness.service;
        let mock = MockDsh::start();
        service.set_host(mock.port, "T".to_string(), 1);
        let started = service.ipv6_start();
        assert_eq!(started["ok"], true, "{started}");
        let before = service.status();
        assert_eq!(before["address"], "2001:db8::1");
        let first_url = before["url"].as_str().unwrap().to_string();
        let first_qr = before["qr"].as_str().unwrap().to_string();
        let port = before["localPort"].as_u64().unwrap();

        *lock_or_recover(&address) = "2001:db8::2".to_string();
        let rebound = wait_until(Duration::from_secs(3), || {
            service.status()["address"] == "2001:db8::2"
        });
        assert!(rebound, "{}", service.status());
        let after = service.status();
        assert_eq!(after["address"], "2001:db8::2");
        assert_eq!(after["addressChanged"], true);
        assert_eq!(after["addressChangedFrom"], "2001:db8::1");
        assert_eq!(after["addressChangedTo"], "2001:db8::2");
        let new_url = after["url"].as_str().unwrap();
        assert!(new_url.starts_with("http://[2001:db8::2]:"), "{new_url}");
        assert_ne!(new_url, first_url);
        assert_ne!(after["qr"].as_str().unwrap(), first_qr);
        assert_eq!(after["active"], true);
        assert_eq!(after["localPort"], port);
        assert!(caddy_pid(service).is_some());
    }

    #[test]
    fn direct6_address_watcher_keeps_the_configured_ddns_hostname() {
        let Direct6Fixture {
            mut options,
            address,
            ..
        } = direct6_fixture("2001:db8::1");
        options.address_watch_ms = 25;
        options.ipv6_test_timeout_ms = 10_000;
        options.direct6_hostname = "https://phone.example.test/".to_string();
        let harness = RemoteHarness::new("ipv6-watch-hostname", options);
        let service = &harness.service;
        let mock = MockDsh::start();
        service.set_host(mock.port, "T".to_string(), 1);
        let started = service.ipv6_start();
        assert_eq!(started["ok"], true, "{started}");

        let before = service.status();
        assert_eq!(before["address"], "2001:db8::1");
        let port = before["localPort"].as_u64().unwrap();
        let origin = format!("http://phone.example.test:{port}");
        let first_url = before["url"].as_str().unwrap().to_string();
        assert!(
            first_url.starts_with(&format!("{origin}/__aura/smart?p=")),
            "{first_url}"
        );
        assert!(!first_url.contains("[2001:db8::1]"), "{first_url}");

        *lock_or_recover(&address) = "2001:db8::2".to_string();
        let rebound = wait_until(Duration::from_secs(3), || {
            service.status()["address"] == "2001:db8::2"
        });
        assert!(rebound, "{}", service.status());
        let after = service.status();
        assert_eq!(after["addressChanged"], true);
        assert_eq!(after["addressChangedTo"], "2001:db8::2");
        assert_eq!(after["active"], true);
        // The selected IPv6 address changed, but the published URL still uses
        // the DDNS hostname.
        assert_eq!(after["url"], first_url);
        assert!(!after["url"].as_str().unwrap().contains("[2001:db8::2]"));
    }

    #[test]
    fn direct6_address_watcher_survives_a_reconnect() {
        let Direct6Fixture {
            mut options,
            address,
            ..
        } = direct6_fixture("2001:db8::1");
        options.address_watch_ms = 25;
        options.retry_delays_ms = vec![80, 300];
        options.ipv6_test_timeout_ms = 10_000;
        let harness = RemoteHarness::new("ipv6-watch-reconnect", options);
        let service = &harness.service;
        let mock = MockDsh::start();
        service.set_host(mock.port, "T".to_string(), 1);
        let started = service.ipv6_start();
        assert_eq!(started["ok"], true, "{started}");

        // The address disappears. The watcher asks for a reconnect and the
        // service transitions to reconnecting; the watcher itself must keep
        // running while Caddy stays available for the retry.
        *lock_or_recover(&address) = String::new();
        let reconnecting = wait_until(Duration::from_secs(3), || {
            service.status()["phase"] == "reconnecting"
        });
        assert!(reconnecting, "{}", service.status());

        *lock_or_recover(&address) = "2001:db8::2".to_string();
        let resumed = wait_until(Duration::from_secs(3), || {
            let status = service.status();
            status["phase"] == "connected" && status["address"] == "2001:db8::2"
        });
        assert!(resumed, "{}", service.status());
        assert!(caddy_pid(service).is_some());

        // A rotation after the reconnect still has a watcher. Without a
        // persistent watcher this address would never be picked up.
        *lock_or_recover(&address) = "2001:db8::3".to_string();
        let rotated = wait_until(Duration::from_secs(3), || {
            service.status()["address"] == "2001:db8::3"
        });
        assert!(rotated, "{}", service.status());
        let after = service.status();
        assert_eq!(after["addressChanged"], true);
        assert_eq!(after["addressChangedFrom"], "2001:db8::2");
        assert_eq!(after["addressChangedTo"], "2001:db8::3");
        assert_eq!(after["phase"], "connected");
    }

    fn mark_cloudflared_executable(path: &Path) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut permissions = fs::metadata(path).unwrap().permissions();
            permissions.set_mode(0o755);
            fs::set_permissions(path, permissions).unwrap();
        }
        #[cfg(not(unix))]
        {
            let _ = path;
        }
    }

    fn cloudflared_fixture(path: &Path, size: usize, fill: u8) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, vec![fill; size]).unwrap();
        mark_cloudflared_executable(path);
    }

    fn serve_cloudflared_once(
        status: u16,
        headers: Vec<(String, String)>,
        body: Vec<u8>,
    ) -> (String, thread::JoinHandle<()>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = Server::from_listener(listener, None).unwrap();
        let handle = thread::spawn(move || {
            if let Ok(Some(request)) = server.recv_timeout(Duration::from_secs(10)) {
                let mut response = tiny_http::Response::from_data(body).with_status_code(status);
                for (name, value) in headers {
                    if let Ok(header) =
                        tiny_http::Header::from_bytes(name.as_bytes(), value.as_bytes())
                    {
                        response.add_header(header);
                    }
                }
                let _ = request.respond(response);
            }
        });
        (format!("http://127.0.0.1:{port}/cloudflared.exe"), handle)
    }

    fn leftover_cloudflared_downloads(directory: &Path) -> Vec<String> {
        fs::read_dir(directory)
            .map(|entries| {
                entries
                    .filter_map(|entry| {
                        let entry = entry.ok()?;
                        let name = entry.file_name().to_string_lossy().into_owned();
                        name.ends_with(".download").then_some(name)
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    #[test]
    fn cloudflared_download_is_pinned_to_one_reviewed_windows_binary() {
        assert_eq!(
            cloudflared_download_url("win32", "x64").as_deref(),
            Some("https://github.com/cloudflare/cloudflared/releases/download/2026.11.2/cloudflared-windows-amd64.exe")
        );
        assert_eq!(
            cloudflared_download_sha256("win32", "x64"),
            Some(CLOUDFLARED_WINDOWS_X64_SHA256)
        );
        assert_eq!(cloudflared_download_url("win32", "arm64"), None);
        assert_eq!(cloudflared_download_url("darwin", "arm64"), None);
        assert_eq!(cloudflared_download_url("darwin", "x64"), None);
        assert_eq!(cloudflared_download_url("linux", "x64"), None);
        assert_eq!(cloudflared_download_sha256("linux", "x64"), None);
        assert_eq!(CLOUDFLARED_VERSION, "2026.11.2");
    }

    fn cloudflared_test_digest(bytes: &[u8]) -> String {
        hex_lower(&Sha256::digest(bytes))
    }

    #[test]
    fn cloudflared_prefers_bundled_then_cached_without_a_download() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("tools").join(binary_name("cloudflared"));
        cloudflared_fixture(&cache, 64, 1);
        let bundled = dir.path().join("bundled").join(binary_name("cloudflared"));
        cloudflared_fixture(&bundled, 64, 2);
        let unreachable = "http://127.0.0.1:1/cloudflared.exe";
        let checksum = "0".repeat(64);

        let picked = ensure_cloudflared_available(
            &[bundled.clone()],
            &cache,
            Some(unreachable),
            Some(&checksum),
            64,
            "win32-x64",
            &|| false,
        )
        .unwrap();
        assert_eq!(picked, bundled);
        assert_eq!(fs::read(&picked).unwrap(), vec![2; 64]);

        let picked = ensure_cloudflared_available(
            &[dir.path().join("missing")],
            &cache,
            Some(unreachable),
            Some(&checksum),
            64,
            "win32-x64",
            &|| false,
        )
        .unwrap();
        assert_eq!(picked, cache);
        assert_eq!(fs::read(&picked).unwrap(), vec![1; 64]);
    }

    #[test]
    fn cloudflared_runtime_download_creates_the_cache_file() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("tools").join(binary_name("cloudflared"));
        let body = vec![0x5a; 80];
        let checksum = cloudflared_test_digest(&body);
        let (url, server) = serve_cloudflared_once(200, Vec::new(), body.clone());

        let picked = ensure_cloudflared_available(
            &[],
            &cache,
            Some(&url),
            Some(&checksum),
            64,
            "win32-x64",
            &|| false,
        )
        .unwrap();
        assert_eq!(picked, cache);
        assert_eq!(fs::read(&picked).unwrap(), body);
        assert!(leftover_cloudflared_downloads(cache.parent().unwrap()).is_empty());
        server.join().unwrap();
    }

    #[test]
    fn cloudflared_runtime_download_replaces_an_invalid_cache_file() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("tools").join(binary_name("cloudflared"));
        cloudflared_fixture(&cache, 4, 9);
        let body = vec![7; 96];
        let checksum = cloudflared_test_digest(&body);
        let (url, server) = serve_cloudflared_once(200, Vec::new(), body.clone());

        let picked = ensure_cloudflared_available(
            &[],
            &cache,
            Some(&url),
            Some(&checksum),
            64,
            "win32-x64",
            &|| false,
        )
        .unwrap();
        assert_eq!(picked, cache);
        assert_eq!(fs::read(&picked).unwrap(), body);
        assert!(leftover_cloudflared_downloads(cache.parent().unwrap()).is_empty());
        server.join().unwrap();
    }

    #[test]
    fn cloudflared_runtime_download_follows_redirects() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("tools").join(binary_name("cloudflared"));
        let body = vec![3; 80];
        let checksum = cloudflared_test_digest(&body);
        let (target_url, target_server) = serve_cloudflared_once(200, Vec::new(), body.clone());
        let (redirect_url, redirect_server) =
            serve_cloudflared_once(302, vec![("Location".to_string(), target_url)], Vec::new());

        let picked = ensure_cloudflared_available(
            &[],
            &cache,
            Some(&redirect_url),
            Some(&checksum),
            64,
            "win32-x64",
            &|| false,
        )
        .unwrap();
        assert_eq!(picked, cache);
        assert_eq!(fs::read(&picked).unwrap(), body);
        redirect_server.join().unwrap();
        target_server.join().unwrap();
    }

    #[test]
    fn cloudflared_runtime_download_failure_cleans_up_the_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("tools").join(binary_name("cloudflared"));
        let (url, server) = serve_cloudflared_once(404, Vec::new(), Vec::new());
        let checksum = cloudflared_test_digest(&[]);

        let error = ensure_cloudflared_available(
            &[],
            &cache,
            Some(&url),
            Some(&checksum),
            64,
            "win32-x64",
            &|| false,
        )
        .unwrap_err();
        assert!(error.contains("下载 cloudflared 失败"), "{error}");
        assert!(error.contains("404"), "{error}");
        assert!(!cache.exists());
        assert!(leftover_cloudflared_downloads(cache.parent().unwrap()).is_empty());
        server.join().unwrap();
    }

    #[test]
    fn cloudflared_runtime_download_rejects_an_incomplete_file() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("tools").join(binary_name("cloudflared"));
        let body = vec![4; 16];
        let checksum = cloudflared_test_digest(&body);
        let (url, server) = serve_cloudflared_once(200, Vec::new(), body);

        let error = ensure_cloudflared_available(
            &[],
            &cache,
            Some(&url),
            Some(&checksum),
            64,
            "win32-x64",
            &|| false,
        )
        .unwrap_err();
        assert!(error.contains("不完整"), "{error}");
        assert!(!cache.exists());
        assert!(leftover_cloudflared_downloads(cache.parent().unwrap()).is_empty());
        server.join().unwrap();
    }

    #[test]
    fn cloudflared_reports_a_missing_platform_download() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("tools").join(binary_name("cloudflared"));
        let error =
            ensure_cloudflared_available(&[], &cache, None, None, 64, "linux-x64", &|| false)
                .unwrap_err();
        assert!(error.contains("linux-x64"), "{error}");
        assert!(!cache.exists());
    }

    #[test]
    fn cloudflared_runtime_download_can_be_cancelled() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("tools").join(binary_name("cloudflared"));
        let checksum = "0".repeat(64);
        let error = ensure_cloudflared_available(
            &[],
            &cache,
            Some("http://127.0.0.1:1/cloudflared.exe"),
            Some(&checksum),
            64,
            "win32-x64",
            &|| true,
        )
        .unwrap_err();
        assert_eq!(error, CANCELLED);
        assert!(!cache.exists());
    }

    #[test]
    fn cloudflared_runtime_download_rejects_same_length_tampering_without_replacing_cache() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("tools").join(binary_name("cloudflared"));
        cloudflared_fixture(&cache, 16, 9);
        let expected_body = vec![0x5a; 80];
        let mut tampered = expected_body.clone();
        tampered[37] ^= 1;
        let checksum = cloudflared_test_digest(&expected_body);
        let (url, server) = serve_cloudflared_once(200, Vec::new(), tampered);
        let error = ensure_cloudflared_available(
            &[],
            &cache,
            Some(&url),
            Some(&checksum),
            64,
            "win32-x64",
            &|| false,
        )
        .unwrap_err();
        assert!(error.contains("SHA-256"), "{error}");
        assert_eq!(
            fs::read(&cache).unwrap(),
            vec![9; 16],
            "the unusable prior cache must not be replaced by tampered bytes"
        );
        assert!(leftover_cloudflared_downloads(cache.parent().unwrap()).is_empty());
        server.join().unwrap();
    }

    #[test]
    fn cloudflared_runtime_download_fails_closed_without_an_expected_digest() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("tools").join(binary_name("cloudflared"));
        let error = ensure_cloudflared_available(
            &[],
            &cache,
            Some("http://127.0.0.1:1/unused.exe"),
            None,
            64,
            "win32-x64",
            &|| false,
        )
        .unwrap_err();
        assert!(error.contains("固定 SHA-256"), "{error}");
        assert!(!cache.exists());
    }
}
