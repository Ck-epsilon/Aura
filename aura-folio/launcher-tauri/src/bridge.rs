// AuraFolio launcher — desktop bridge.
//
// The page owns a queue (`window.__aurafBridge.take()/settle(id, ok, data)`) and
// the shell must drain it: the Client has no filesystem and no taskbar. Electron
// drained that queue through `executeJavaScript`; Tauri has no cheap synchronous
// JS return path for a remote origin, so the shell runs a loopback control server
// and injects a tiny drainer into the page. Ops and payloads are the same shapes
// the Electron launcher settles, so `rail`/`settings` need no changes.
//
// Trust: loopback only, and every request must carry the token minted at start.
// A page that does not have the token cannot spend the user's filesystem.
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{UserAttentionType, WebviewWindow};

use crate::remote::RemoteService;
use crate::workspace;

/// A single write is capped like the Electron bridge; the request cap leaves
/// room for the JSON envelope and escapes around a maximum-size write.
const MAX_REQUEST_BYTES: usize = 16 * 1024 * 1024;
const MAX_WRITE_BYTES: usize = 4 * 1024 * 1024;

pub struct Bridge {
    pub port: u16,
    pub token: String,
    window: Arc<Mutex<Option<WebviewWindow>>>,
    host_origin: Arc<Mutex<Option<String>>>,
    home: PathBuf,
    app_data: PathBuf,
}

/// Drainer injected before the page's own scripts: it polls the bridge queue the
/// rail publishes, posts the batch to the shell, and settles every entry.
fn drainer_script(port: u16, token: &str) -> String {
    format!(
        r#"(function () {{
  var host = window.location.hostname;
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== 'tauri.localhost' && host !== '::1' && host !== '[::1]') return;
  window.__AURAFOLIO_DESKTOP__ = true;
  var endpoint = 'http://127.0.0.1:{port}/op';
  var token = '{token}';
  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  if (!nativeFetch) return;
  var busy = false;
  function settleAll(entries) {{
    var bridge = window.__aurafBridge;
    for (var i = 0; i < entries.length; i++) {{
      var entry = entries[i];
      try {{ bridge.settle(entry.id, entry.ok, entry.data); }} catch (_) {{}}
    }}
  }}
  function tick() {{
    if (busy) return;
    var bridge = window.__aurafBridge;
    if (!bridge || typeof bridge.take !== 'function') return;
    var ops = null;
    try {{ ops = bridge.take(); }} catch (_) {{ return; }}
    if (!ops || ops.length === 0) return;
    busy = true;
    nativeFetch(endpoint, {{
      method: 'POST',
      headers: {{ 'content-type': 'application/json', 'x-aura-token': token }},
      body: JSON.stringify({{ ops: ops }})
    }}).then(function (res) {{
      if (!res.ok) throw new Error('bridge ' + res.status);
      return res.json();
    }})
      .then(function (payload) {{ settleAll(payload.results || []); }})
      .catch(function () {{
        settleAll(ops.map(function (op) {{ return {{ id: op.id, ok: false, data: 'bridge unavailable' }}; }}));
      }})
      .then(function () {{ busy = false; }});
  }}
  setInterval(tick, 150);
  document.addEventListener('DOMContentLoaded', tick);
}})();"#
    )
}

fn random_token() -> std::io::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|err| std::io::Error::other(format!("OS random source unavailable: {err}")))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

impl Bridge {
    /// Bind the loopback control port before the window exists, so the drainer
    /// script can carry the real port. The window is attached right after build.
    pub fn prepare(
        home: PathBuf,
        app_data: PathBuf,
        remote: RemoteService,
    ) -> std::io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let port = listener.local_addr()?.port();
        let token = random_token()?;
        let host_origin = Arc::new(Mutex::new(None));
        let bridge = Self {
            port,
            token: token.clone(),
            window: Arc::new(Mutex::new(None)),
            host_origin: host_origin.clone(),
            home,
            app_data,
        };
        let shared = Arc::new(BridgeState {
            token,
            home: bridge.home.clone(),
            app_data: bridge.app_data.clone(),
            window: bridge.window.clone(),
            host_origin,
            remote,
        });
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let state = shared.clone();
                std::thread::spawn(move || {
                    let _ = serve(state, stream);
                });
            }
        });
        Ok(bridge)
    }

    pub fn attach(&self, window: WebviewWindow) {
        *self.window.lock().unwrap() = Some(window);
    }

    /// The Host origin becomes known only after dsh prints its URL. The bridge
    /// reads this shared slot on every request, so requests from any other page
    /// in the WebView (or from another local process that learned the port) are
    /// rejected even if they somehow obtained the token.
    pub fn origin_handle(&self) -> Arc<Mutex<Option<String>>> {
        self.host_origin.clone()
    }

    pub fn initialization_script(&self) -> String {
        drainer_script(self.port, &self.token)
    }
}

struct BridgeState {
    token: String,
    home: PathBuf,
    app_data: PathBuf,
    window: Arc<Mutex<Option<WebviewWindow>>>,
    host_origin: Arc<Mutex<Option<String>>>,
    remote: RemoteService,
}

fn read_request(
    stream: &mut TcpStream,
) -> std::io::Result<(String, Vec<(String, String)>, Vec<u8>)> {
    stream.set_read_timeout(Some(std::time::Duration::from_secs(10)))?;
    let mut raw = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        let n = stream.read(&mut buf)?;
        if n == 0 {
            break;
        }
        raw.extend_from_slice(&buf[..n]);
        if let Some(pos) = find_header_end(&raw) {
            let head = String::from_utf8_lossy(&raw[..pos]).to_string();
            let mut lines = head.split("\r\n");
            let request_line = lines.next().unwrap_or_default().to_string();
            let mut headers = Vec::new();
            for line in lines {
                if let Some((key, value)) = line.split_once(':') {
                    headers.push((key.trim().to_ascii_lowercase(), value.trim().to_string()));
                }
            }
            let length = headers
                .iter()
                .find(|(k, _)| k == "content-length")
                .and_then(|(_, v)| v.parse::<usize>().ok())
                .unwrap_or(0);
            if length > MAX_REQUEST_BYTES {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "request body too large",
                ));
            }
            let body_start = pos + 4;
            let mut body = raw[body_start..].to_vec();
            while body.len() < length {
                let n = stream.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                body.extend_from_slice(&buf[..n]);
            }
            return Ok((request_line, headers, body));
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::InvalidData,
        "incomplete request",
    ))
}

fn find_header_end(raw: &[u8]) -> Option<usize> {
    raw.windows(4).position(|w| w == b"\r\n\r\n")
}

fn respond(stream: &mut TcpStream, status: &str, body: &str, allow_origin: Option<&str>) {
    let cors = allow_origin
        .map(|origin| {
            format!(
                "Access-Control-Allow-Origin: {origin}\r\nVary: Origin\r\nAccess-Control-Allow-Headers: content-type, x-aura-token\r\nAccess-Control-Allow-Methods: POST, OPTIONS\r\n"
            )
        })
        .unwrap_or_default();
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{cors}Connection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn origin_allowed(request_origin: Option<&str>, host_origin: Option<&str>) -> bool {
    request_origin.map_or(true, |origin| host_origin == Some(origin))
}

fn token_matches(provided: &str, expected: &str) -> bool {
    let provided = provided.as_bytes();
    let expected = expected.as_bytes();
    if provided.len() != expected.len() {
        return false;
    }
    provided
        .iter()
        .zip(expected)
        .fold(0u8, |diff, (a, b)| diff | (a ^ b))
        == 0
}

fn serve(state: Arc<BridgeState>, mut stream: TcpStream) -> std::io::Result<()> {
    let (request_line, headers, body) = read_request(&mut stream)?;
    let method = request_line.split_whitespace().next().unwrap_or_default();
    let path = request_line
        .split_whitespace()
        .nth(1)
        .unwrap_or_default()
        .split('?')
        .next()
        .unwrap_or_default();
    let request_origin = headers
        .iter()
        .find(|(k, _)| k == "origin")
        .map(|(_, v)| v.as_str());
    let host_origin = state.host_origin.lock().unwrap().clone();
    let host_origin = host_origin.as_deref();
    let origin_ok = origin_allowed(request_origin, host_origin);
    let cors_origin = if origin_ok { request_origin } else { None };
    if method == "OPTIONS" {
        if origin_ok {
            respond(&mut stream, "204 No Content", "", cors_origin);
        } else {
            respond(&mut stream, "403 Forbidden", r#"{"results":[]}"#, None);
        }
        return Ok(());
    }
    if !origin_ok {
        respond(&mut stream, "403 Forbidden", r#"{"results":[]}"#, None);
        return Ok(());
    }
    if method != "POST" || path != "/op" {
        respond(
            &mut stream,
            "404 Not Found",
            r#"{"results":[]}"#,
            cors_origin,
        );
        return Ok(());
    }
    let authorized = headers
        .iter()
        .find(|(k, _)| k == "x-aura-token")
        .map(|(_, v)| token_matches(v, &state.token))
        .unwrap_or(false);
    if !authorized {
        respond(
            &mut stream,
            "401 Unauthorized",
            r#"{"results":[]}"#,
            cors_origin,
        );
        return Ok(());
    }
    let payload: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
    let ops = payload
        .get("ops")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut results = Vec::with_capacity(ops.len());
    for op in ops {
        let id = op.get("id").cloned().unwrap_or_default();
        let (ok, data) = dispatch(&state, &op);
        results.push(serde_json::json!({ "id": id, "ok": ok, "data": data }));
    }
    respond(
        &mut stream,
        "200 OK",
        &serde_json::json!({ "results": results }).to_string(),
        cors_origin,
    );
    Ok(())
}

fn read_json(path: &Path) -> Option<serde_json::Value> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
}

fn write_json(path: &Path, value: &serde_json::Value) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(value).unwrap_or_default())?;
    std::fs::rename(tmp, path)
}

fn unread_state(state: &BridgeState) -> serde_json::Value {
    crate::store::unread_snapshot(&state.app_data)
}

fn unread_apply(state: &BridgeState, op: &serde_json::Value) -> serde_json::Value {
    crate::store::unread_apply(&state.app_data, op)
}

fn review_dir(state: &BridgeState) -> PathBuf {
    state.home.join("aurafolio")
}

fn review_read(state: &BridgeState) -> serde_json::Value {
    let dir = review_dir(state);
    let cfg = read_json(&dir.join("review.json")).unwrap_or_default();
    let mut reviews = Vec::new();
    if let Ok(text) = std::fs::read_to_string(dir.join("reviews.jsonl")) {
        let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
        for line in lines.iter().rev().take(20).rev() {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(line) {
                reviews.push(value);
            }
        }
    }
    serde_json::json!({
        "enabled": cfg.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true),
        "auto": cfg.get("auto").and_then(|v| v.as_bool()).unwrap_or(true),
        "minIntervalMs": cfg.get("minIntervalMs").and_then(|v| v.as_u64()).filter(|v| *v > 0).unwrap_or(60000),
        "reviews": reviews,
    })
}

fn review_set(state: &BridgeState, enabled: bool) -> serde_json::Value {
    let current = review_read(state);
    let next = serde_json::json!({
        "enabled": enabled,
        "auto": current.get("auto").and_then(|v| v.as_bool()).unwrap_or(true),
        "minIntervalMs": current.get("minIntervalMs").and_then(|v| v.as_u64()).unwrap_or(60000),
    });
    if write_json(&review_dir(state).join("review.json"), &next).is_err() {
        return review_read(state);
    }
    review_read(state)
}

fn loop_read(state: &BridgeState) -> serde_json::Value {
    crate::store::loop_snapshot(&state.home)
}

/// Workspace roots for this operation. A missing or malformed registry means no
/// trusted roots, never a fallback to a path the page supplied.
fn workspace_roots(state: &BridgeState) -> Vec<PathBuf> {
    let store = state.home.join("storages").join("workspace.json");
    match workspace::load_roots(&store) {
        Ok(roots) => roots,
        Err(error) => {
            static WARNED: OnceLock<()> = OnceLock::new();
            if WARNED.set(()).is_ok() {
                crate::log(&format!(
                    "workspace roots unavailable ({error}); bridge writes refused (fail-closed)"
                ));
            }
            Vec::new()
        }
    }
}

fn file_read(op: &serde_json::Value) -> (bool, serde_json::Value) {
    let Some(target) = op.get("path").and_then(|value| value.as_str()) else {
        return (false, serde_json::json!("missing path"));
    };
    if target.is_empty() {
        return (false, serde_json::json!("missing path"));
    }
    match std::fs::read(target) {
        // Electron asks for `utf8`, which replaces invalid sequences rather than
        // throwing; keep that shape so an odd file is still readable.
        Ok(bytes) => (
            true,
            serde_json::Value::String(String::from_utf8_lossy(&bytes).into_owned()),
        ),
        Err(error) => (false, serde_json::json!(error.to_string())),
    }
}

fn file_stat(op: &serde_json::Value) -> (bool, serde_json::Value) {
    let Some(target) = op.get("path").and_then(|value| value.as_str()) else {
        return (false, serde_json::json!("missing path"));
    };
    if target.is_empty() {
        return (false, serde_json::json!("missing path"));
    }
    match std::fs::metadata(target) {
        Ok(metadata) => {
            let mtime_ms = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_secs_f64() * 1000.0)
                .unwrap_or(0.0);
            (
                true,
                serde_json::json!({
                    "exists": true,
                    "bytes": metadata.len(),
                    "mtimeMs": mtime_ms,
                }),
            )
        }
        // `stat` answers "does this exist"; a missing or unreadable target is a
        // successful query, exactly like the Electron bridge's swallowed error.
        Err(_) => (
            true,
            serde_json::json!({ "exists": false, "bytes": 0, "mtimeMs": 0 }),
        ),
    }
}

fn atomic_write(target: &Path, data: &str) -> std::io::Result<()> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let counter = COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp = target.with_file_name(format!(
        ".aurafolio.{}.{nanos}.{counter}.tmp",
        std::process::id()
    ));
    let result = (|| {
        std::fs::write(&temp, data.as_bytes())?;
        std::fs::rename(&temp, target)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

fn file_write(state: &BridgeState, op: &serde_json::Value) -> (bool, serde_json::Value) {
    let Some(target) = op.get("path").and_then(|value| value.as_str()) else {
        return (false, serde_json::json!("missing path"));
    };
    if target.is_empty() {
        return (false, serde_json::json!("missing path"));
    }
    let roots = workspace_roots(state);
    let allowed = match workspace::check_memory_write(&roots, Path::new(target)) {
        Ok(path) => path,
        Err(error) => return (false, serde_json::json!(error)),
    };
    let data = match op.get("data") {
        None => "",
        Some(serde_json::Value::String(text)) => text.as_str(),
        Some(_) => return (false, serde_json::json!("data must be a string")),
    };
    if data.len() > MAX_WRITE_BYTES {
        return (false, serde_json::json!("file too large"));
    }
    match atomic_write(&allowed, data) {
        Ok(()) => (true, serde_json::json!(true)),
        Err(error) => (false, serde_json::json!(error.to_string())),
    }
}

fn open_op(state: &BridgeState, op: &serde_json::Value) -> (bool, serde_json::Value) {
    let target = op
        .get("path")
        .and_then(|value| value.as_str())
        .unwrap_or("");
    let roots = workspace_roots(state);
    match workspace::check_open(&roots, target) {
        Ok(path) => match open::that(&path) {
            Ok(()) => (true, serde_json::json!("opened")),
            Err(error) => (
                false,
                serde_json::json!(format!("failed to open path: {error}")),
            ),
        },
        Err(error) => (false, serde_json::json!(error)),
    }
}

fn dispatch(state: &BridgeState, op: &serde_json::Value) -> (bool, serde_json::Value) {
    let name = op.get("op").and_then(|v| v.as_str()).unwrap_or_default();
    match name {
        "flash" => {
            if let Some(window) = state.window.lock().unwrap().as_ref() {
                let _ = window.request_user_attention(Some(UserAttentionType::Informational));
            }
            (true, serde_json::json!("flashed"))
        }
        "clear" => {
            if let Some(window) = state.window.lock().unwrap().as_ref() {
                let _ = window.request_user_attention(None);
            }
            (true, serde_json::json!("cleared"))
        }
        "unread-read" => (true, unread_state(state)),
        "unread-apply" => (true, unread_apply(state, op)),
        "loop-read" => (true, loop_read(state)),
        "review-read" => (true, review_read(state)),
        "review-set" => (
            true,
            review_set(
                state,
                op.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true),
            ),
        ),
        "open" => open_op(state, op),
        "read" => file_read(op),
        "write" => file_write(state, op),
        "stat" => file_stat(op),
        "remote-status" => (true, state.remote.status()),
        "remote-start" => {
            let mode = op.get("mode").and_then(|v| v.as_str()).unwrap_or("tunnel");
            match op.get("address").and_then(|v| v.as_str()) {
                Some(address) => (true, state.remote.start_with_address(mode, Some(address))),
                None => (true, state.remote.start(mode)),
            }
        }
        "remote-stop" => (true, state.remote.stop("user")),
        "remote-retry" => (true, state.remote.retry()),
        "remote-ack" => (true, state.remote.ack()),
        "remote-revoke" => (true, state.remote.revoke()),
        "ipv6-start" => (true, state.remote.ipv6_start()),
        "ipv6-status" => (true, state.remote.ipv6_status()),
        "ipv6-stop" => (true, state.remote.ipv6_stop()),
        "ipv6-detect" => (true, state.remote.ipv6_detect()),
        "ipv6-firewall-revoke" => (true, state.remote.ipv6_firewall_revoke()),
        other => (
            false,
            serde_json::json!(format!("{other} 尚未在 Tauri 版移植")),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        dispatch, origin_allowed, random_token, token_matches, BridgeState, MAX_WRITE_BYTES,
    };
    use crate::remote::RemoteService;
    use std::fs;
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    fn test_state(home: &std::path::Path) -> BridgeState {
        BridgeState {
            token: "test".into(),
            home: home.to_path_buf(),
            app_data: home.join("appdata"),
            window: Arc::new(Mutex::new(None)),
            host_origin: Arc::new(Mutex::new(None)),
            remote: RemoteService::with_options(
                home.to_path_buf(),
                home.join("appdata"),
                home.to_path_buf(),
                crate::remote::RemoteOptions::test_defaults(),
            ),
        }
    }

    fn write_registry(home: &std::path::Path, root: &std::path::Path) {
        let store = home.join("storages").join("workspace.json");
        fs::create_dir_all(store.parent().unwrap()).unwrap();
        fs::write(
            &store,
            serde_json::json!({
                "unit": { "name": "workspace", "version": 2 },
                "tables": { "workspaces": {
                    "w1": { "path": root.to_string_lossy() }
                } }
            })
            .to_string(),
        )
        .unwrap();
    }

    #[test]
    fn file_bridge_roundtrip_and_scope() {
        let home = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        write_registry(home.path(), root.path());
        let state = test_state(home.path());
        let dossier = root.path().join(".aurafolio").join("dossier.md");
        let dossier_text = dossier.to_string_lossy().to_string();

        let (ok, data) = dispatch(
            &state,
            &serde_json::json!({ "op": "write", "path": dossier_text.as_str(), "data": "hello" }),
        );
        assert!(ok);
        assert_eq!(data, serde_json::json!(true));
        assert_eq!(fs::read_to_string(&dossier).unwrap(), "hello");

        // A second write replaces the file through the temp-file rename.
        let (ok, _) = dispatch(
            &state,
            &serde_json::json!({ "op": "write", "path": dossier_text.as_str(), "data": "next" }),
        );
        assert!(ok);
        assert_eq!(fs::read_to_string(&dossier).unwrap(), "next");

        let (ok, data) = dispatch(
            &state,
            &serde_json::json!({ "op": "read", "path": dossier_text.as_str() }),
        );
        assert!(ok);
        assert_eq!(data, serde_json::json!("next"));

        let (ok, data) = dispatch(
            &state,
            &serde_json::json!({ "op": "stat", "path": dossier_text.as_str() }),
        );
        assert!(ok);
        assert_eq!(data["exists"], serde_json::json!(true));
        assert_eq!(data["bytes"], serde_json::json!(4));
        assert!(data["mtimeMs"].as_f64().unwrap() > 0.0);

        let missing = root.path().join("nope.md").to_string_lossy().to_string();
        let (ok, _) = dispatch(
            &state,
            &serde_json::json!({ "op": "read", "path": missing.as_str() }),
        );
        assert!(!ok, "reading a missing file must fail, not fabricate");
        let (ok, data) = dispatch(
            &state,
            &serde_json::json!({ "op": "stat", "path": missing.as_str() }),
        );
        assert!(ok);
        assert_eq!(data["exists"], serde_json::json!(false));

        let agents = root.path().join("AGENTS.md");
        let agents_text = agents.to_string_lossy().to_string();
        let (ok, _) = dispatch(
            &state,
            &serde_json::json!({ "op": "write", "path": agents_text, "data": "protocol" }),
        );
        assert!(ok);
        assert_eq!(fs::read_to_string(&agents).unwrap(), "protocol");

        let outside_dossier = outside.path().join(".aurafolio").join("evil.md");
        fs::create_dir_all(outside.path().join(".aurafolio")).unwrap();
        let outside_text = outside_dossier.to_string_lossy().to_string();
        let (ok, _) = dispatch(
            &state,
            &serde_json::json!({ "op": "write", "path": outside_text, "data": "x" }),
        );
        assert!(
            !ok,
            "a .aurafolio tree outside the registered root must be refused"
        );
        assert!(!outside_dossier.exists());

        // `/read` and `/stat` stay unscoped like the Electron bridge; only writes
        // and opens are checked against the workspace registry.
        let outside_file = outside.path().join("outside.txt");
        fs::write(&outside_file, "outside").unwrap();
        let outside_file_text = outside_file.to_string_lossy().to_string();
        let (ok, data) = dispatch(
            &state,
            &serde_json::json!({ "op": "read", "path": outside_file_text }),
        );
        assert!(ok);
        assert_eq!(data, serde_json::json!("outside"));

        let big = "x".repeat(MAX_WRITE_BYTES + 1);
        let (ok, data) = dispatch(
            &state,
            &serde_json::json!({ "op": "write", "path": dossier_text.as_str(), "data": big }),
        );
        assert!(!ok);
        assert_eq!(data, serde_json::json!("file too large"));
        assert_eq!(fs::read_to_string(&dossier).unwrap(), "next");

        let (ok, data) = dispatch(
            &state,
            &serde_json::json!({ "op": "exec", "path": dossier_text.as_str() }),
        );
        assert!(!ok);
        assert!(data.as_str().unwrap().contains("exec"));

        let outside_html = outside.path().join("x.html").to_string_lossy().to_string();
        let (ok, data) = dispatch(
            &state,
            &serde_json::json!({ "op": "open", "path": outside_html }),
        );
        assert!(!ok);
        assert!(data.as_str().unwrap().contains("outside"));
        let script = root.path().join("run.bat").to_string_lossy().to_string();
        let (ok, data) = dispatch(&state, &serde_json::json!({ "op": "open", "path": script }));
        assert!(!ok);
        assert!(data.as_str().unwrap().contains("executable"));
    }

    fn post(port: u16, token: Option<&str>, origin: Option<&str>, body: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect to bridge");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut request = format!(
            "POST /op HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
            body.len()
        );
        if let Some(token) = token {
            request.push_str(&format!("x-aura-token: {token}\r\n"));
        }
        if let Some(origin) = origin {
            request.push_str(&format!("Origin: {origin}\r\n"));
        }
        request.push_str("\r\n");
        stream.write_all(request.as_bytes()).unwrap();
        stream.write_all(body.as_bytes()).unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        response
    }

    #[test]
    fn bridge_server_enforces_origin_and_handles_file_ops() {
        let home = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        write_registry(home.path(), root.path());
        let remote = RemoteService::new(
            home.path().to_path_buf(),
            home.path().join("appdata"),
            home.path().to_path_buf(),
        );
        let bridge = super::Bridge::prepare(
            home.path().to_path_buf(),
            home.path().join("appdata"),
            remote,
        )
        .expect("bridge starts");
        let origin = "http://127.0.0.1:4567";
        *bridge.origin_handle().lock().unwrap() = Some(origin.to_string());

        let dossier = root.path().join(".aurafolio").join("dossier.md");
        let dossier_text = dossier.to_string_lossy().to_string();
        let body = serde_json::json!({
            "ops": [
                { "id": "w1", "op": "write", "path": dossier_text, "data": "via http" },
                { "id": "r1", "op": "read", "path": dossier_text },
                { "id": "s1", "op": "stat", "path": dossier_text }
            ]
        })
        .to_string();
        let response = post(bridge.port, Some(&bridge.token), Some(origin), &body);
        assert!(response.starts_with("HTTP/1.1 200 OK"), "{response}");
        assert!(response.contains(&format!("Access-Control-Allow-Origin: {origin}")));
        let payload = response.split("\r\n\r\n").nth(1).expect("response body");
        let payload: serde_json::Value = serde_json::from_str(payload).expect("JSON response");
        let results = payload["results"].as_array().expect("results array");
        assert_eq!(results.len(), 3);
        assert_eq!(results[0]["ok"], serde_json::json!(true));
        assert_eq!(results[1]["ok"], serde_json::json!(true));
        assert_eq!(results[1]["data"], serde_json::json!("via http"));
        assert_eq!(results[2]["data"]["exists"], serde_json::json!(true));
        assert_eq!(fs::read_to_string(&dossier).unwrap(), "via http");

        let wrong_origin = post(
            bridge.port,
            Some(&bridge.token),
            Some("http://evil.example"),
            r#"{"ops":[]}"#,
        );
        assert!(
            wrong_origin.starts_with("HTTP/1.1 403 Forbidden"),
            "{wrong_origin}"
        );
        assert!(!wrong_origin.contains("Access-Control-Allow-Origin"));

        let no_token = post(bridge.port, None, Some(origin), r#"{"ops":[]}"#);
        assert!(
            no_token.starts_with("HTTP/1.1 401 Unauthorized"),
            "{no_token}"
        );
        let wrong_token = post(
            bridge.port,
            Some("0000000000000000000000000000000000000000000000000000000000000000"),
            Some(origin),
            r#"{"ops":[]}"#,
        );
        assert!(
            wrong_token.starts_with("HTTP/1.1 401 Unauthorized"),
            "{wrong_token}"
        );
    }

    #[test]
    fn bridge_dispatches_remote_ops_and_ipv6_ops() {
        let home = tempfile::tempdir().unwrap();
        let state = test_state(home.path());

        let (ok, status) = dispatch(&state, &serde_json::json!({ "op": "remote-status" }));
        assert!(ok);
        assert_eq!(status["phase"], serde_json::json!("idle"));
        assert_eq!(status["active"], serde_json::json!(false));

        let (ok, started) = dispatch(
            &state,
            &serde_json::json!({ "op": "remote-start", "mode": "direct6" }),
        );
        assert!(ok);
        assert_eq!(
            started["error"],
            serde_json::json!("dsh 还没有就绪，请稍后再试")
        );

        let (ok, ipv6) = dispatch(&state, &serde_json::json!({ "op": "ipv6-start" }));
        assert!(ok);
        assert_eq!(ipv6["ok"], serde_json::json!(false));
        assert_eq!(ipv6["phase"], serde_json::json!("failed"));
        assert_eq!(ipv6["failure"]["code"], serde_json::json!("host-not-ready"));
        assert_eq!(ipv6["detection"], serde_json::json!(null));
        assert_eq!(ipv6["firewall"], serde_json::json!(null));

        let (ok, detect) = dispatch(&state, &serde_json::json!({ "op": "ipv6-detect" }));
        assert!(ok);
        assert_eq!(detect["ok"], serde_json::json!(true));
        assert_eq!(detect["detection"]["supported"], serde_json::json!(false));
        assert_eq!(
            detect["failure"]["code"],
            serde_json::json!("no-default-route")
        );
        assert_eq!(detect["firewall"]["mode"], serde_json::json!("auto"));
        assert_eq!(
            detect["firewall"]["rule"],
            serde_json::json!("AuraFolio IPv6")
        );
        assert_eq!(detect["test"]["phase"], serde_json::json!("idle"));
        let (ok, firewall) = dispatch(&state, &serde_json::json!({ "op": "ipv6-firewall-revoke" }));
        assert!(ok);
        assert_eq!(firewall["ok"], serde_json::json!(false));
        assert_eq!(firewall["code"], serde_json::json!("uac-cancelled"));

        // These remain wired even when no Host session exists, so the rail gets
        // a status response instead of waiting for the bridge timeout.
        for op in ["remote-stop", "remote-retry", "remote-ack", "remote-revoke"] {
            let (ok, _) = dispatch(&state, &serde_json::json!({ "op": op }));
            assert!(ok, "{op} should be handled");
        }
        let (ok, _) = dispatch(&state, &serde_json::json!({ "op": "not-an-op" }));
        assert!(!ok);
    }

    #[test]
    fn tokens_are_unique_hex() {
        let first = random_token().expect("OS random source");
        let second = random_token().expect("OS random source");
        assert_eq!(first.len(), 64);
        assert!(first.chars().all(|ch| ch.is_ascii_hexdigit()));
        assert!(second.chars().all(|ch| ch.is_ascii_hexdigit()));
        assert_ne!(first, second);
    }

    #[test]
    fn origin_gate_is_exact() {
        assert!(origin_allowed(None, None));
        assert!(origin_allowed(
            Some("http://127.0.0.1:1234"),
            Some("http://127.0.0.1:1234")
        ));
        assert!(!origin_allowed(
            Some("http://127.0.0.1:1234"),
            Some("http://127.0.0.1:9999")
        ));
        assert!(!origin_allowed(
            Some("http://127.0.0.1:1234"),
            Some("http://localhost:1234")
        ));
        assert!(!origin_allowed(Some("http://evil.example"), None));
    }

    #[test]
    fn token_comparison_requires_exact_match() {
        assert!(token_matches("abc123", "abc123"));
        assert!(!token_matches("abc124", "abc123"));
        assert!(!token_matches("abc12", "abc123"));
    }
}
