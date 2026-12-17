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
use std::sync::{Arc, Mutex};
use tauri::{UserAttentionType, WebviewWindow};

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
    pub fn prepare(home: PathBuf, app_data: PathBuf) -> std::io::Result<Self> {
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
}

fn read_request(stream: &mut TcpStream) -> std::io::Result<(String, Vec<(String, String)>, Vec<u8>)> {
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
            if length > 4 * 1024 * 1024 {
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
    Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "incomplete request"))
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
        respond(&mut stream, "404 Not Found", r#"{"results":[]}"#, cors_origin);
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
    let ops = payload.get("ops").and_then(|v| v.as_array()).cloned().unwrap_or_default();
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

fn unread_path(state: &BridgeState) -> PathBuf {
    state.app_data.join("unread.json")
}

fn unread_state(state: &BridgeState) -> serde_json::Value {
    let mut unread: Vec<String> = read_json(&unread_path(state))
        .and_then(|json| json.get("unread").and_then(|v| v.as_array()).cloned())
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty() && s.len() <= 128)
                .collect()
        })
        .unwrap_or_default();
    unread.sort();
    unread.dedup();
    unread.truncate(500);
    let updated = read_json(&unread_path(state))
        .and_then(|json| json.get("updatedAt").and_then(|v| v.as_u64()))
        .unwrap_or(0);
    serde_json::json!({ "unread": unread, "updatedAt": updated })
}

fn unread_apply(state: &BridgeState, op: &serde_json::Value) -> serde_json::Value {
    let mut current = unread_state(state);
    let mut set: Vec<String> = current
        .get("unread")
        .and_then(|v| v.as_array())
        .map(|items| items.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let ids = |key: &str| -> Vec<String> {
        op.get(key)
            .and_then(|v| v.as_array())
            .map(|items| items.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default()
    };
    for id in ids("mark") {
        let id = id.trim().to_string();
        if !id.is_empty() && !set.contains(&id) {
            set.push(id);
        }
    }
    let ack = ids("ack");
    set.retain(|id| !ack.contains(id));
    set.truncate(500);
    set.sort();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    current = serde_json::json!({ "unread": set, "updatedAt": now });
    let _ = write_json(&unread_path(state), &current);
    current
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
    let tasks = read_json(&review_dir(state).join("loop-tasks.json"))
        .and_then(|v| v.as_array().cloned())
        .map(|items| items.into_iter().take(200).collect::<Vec<_>>())
        .unwrap_or_default();
    serde_json::json!({ "tasks": tasks })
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
            review_set(state, op.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true)),
        ),
        // Not ported yet, and the page must hear that plainly instead of waiting
        // for a timeout: phone access moved out of the shell, and opening a
        // transcript path needs the workspace-root guard the Electron shell had.
        other => (
            false,
            serde_json::json!(format!("{other} 尚未在 Tauri 版移植")),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::{origin_allowed, random_token, token_matches};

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
