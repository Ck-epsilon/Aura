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
    home: PathBuf,
    app_data: PathBuf,
}

/// Drainer injected before the page's own scripts: it polls the bridge queue the
/// rail publishes, posts the batch to the shell, and settles every entry.
fn drainer_script(port: u16, token: &str) -> String {
    format!(
        r#"(function () {{
  window.__AURAFOLIO_DESKTOP__ = true;
  var endpoint = 'http://127.0.0.1:{port}/op';
  var token = '{token}';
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
    fetch(endpoint, {{
      method: 'POST',
      headers: {{ 'content-type': 'application/json', 'x-aura-token': token }},
      body: JSON.stringify({{ ops: ops }})
    }}).then(function (res) {{ return res.json(); }})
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

fn random_token() -> String {
    use std::hash::{Hash, Hasher};
    use std::time::{SystemTime, UNIX_EPOCH};
    let mut out = String::with_capacity(48);
    for round in 0..3u64 {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
            .hash(&mut hasher);
        std::process::id().hash(&mut hasher);
        round.hash(&mut hasher);
        out.push_str(&format!("{:016x}", hasher.finish()));
    }
    out
}

impl Bridge {
    /// Bind the loopback control port before the window exists, so the drainer
    /// script can carry the real port. The window is attached right after build.
    pub fn prepare(home: PathBuf, app_data: PathBuf) -> std::io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let port = listener.local_addr()?.port();
        let token = random_token();
        let bridge = Self {
            port,
            token: token.clone(),
            window: Arc::new(Mutex::new(None)),
            home,
            app_data,
        };
        let shared = Arc::new(BridgeState {
            token,
            home: bridge.home.clone(),
            app_data: bridge.app_data.clone(),
            window: bridge.window.clone(),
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

    pub fn initialization_script(&self) -> String {
        drainer_script(self.port, &self.token)
    }
}

struct BridgeState {
    token: String,
    home: PathBuf,
    app_data: PathBuf,
    window: Arc<Mutex<Option<WebviewWindow>>>,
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

fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: content-type, x-aura-token\r\nAccess-Control-Allow-Methods: POST, OPTIONS\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn serve(state: Arc<BridgeState>, mut stream: TcpStream) -> std::io::Result<()> {
    let (request_line, headers, body) = read_request(&mut stream)?;
    let method = request_line.split_whitespace().next().unwrap_or_default();
    if method == "OPTIONS" {
        respond(&mut stream, "204 No Content", "");
        return Ok(());
    }
    if method != "POST" || !request_line.contains("/op") {
        respond(&mut stream, "404 Not Found", r#"{"results":[]}"#);
        return Ok(());
    }
    let authorized = headers
        .iter()
        .find(|(k, _)| k == "x-aura-token")
        .map(|(_, v)| v == &state.token)
        .unwrap_or(false);
    if !authorized {
        respond(&mut stream, "401 Unauthorized", r#"{"results":[]}"#);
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
    respond(&mut stream, "200 OK", &serde_json::json!({ "results": results }).to_string());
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
