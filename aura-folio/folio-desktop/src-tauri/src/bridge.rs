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
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::{UserAttentionType, WebviewWindow};

use crate::remote::RemoteService;
use crate::workspace;

const MAX_REQUEST_BYTES: usize = 16 * 1024 * 1024;
const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_HEADER_COUNT: usize = 64;
const HEADER_TIMEOUT: Duration = Duration::from_secs(3);
const BODY_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_CONCURRENT_CONNECTIONS: usize = 8;

/// A permit is acquired before spawning a worker and released by its drop
/// guard, including when spawning fails or the worker returns. This bounds both
/// sockets being read and OS threads; it is not an authentication boundary.
struct ConnectionBudget {
    active: Arc<AtomicUsize>,
    limit: usize,
}

impl ConnectionBudget {
    fn new(limit: usize) -> Self {
        Self {
            active: Arc::new(AtomicUsize::new(0)),
            limit,
        }
    }

    fn try_acquire(&self) -> Option<ConnectionPermit> {
        let mut active = self.active.load(Ordering::Acquire);
        loop {
            if active >= self.limit {
                return None;
            }
            match self.active.compare_exchange_weak(
                active,
                active + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => {
                    return Some(ConnectionPermit {
                        active: self.active.clone(),
                    })
                }
                Err(changed) => active = changed,
            }
        }
    }
}

struct ConnectionPermit {
    active: Arc<AtomicUsize>,
}

impl Drop for ConnectionPermit {
    fn drop(&mut self) {
        self.active.fetch_sub(1, Ordering::Release);
    }
}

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
  // The official account client reads dshDesktop once, in its synchronous
  // apply(), to choose Desktop's system-browser sign-in. Other official
  // clients also treat mere presence as the full Electron bridge and change
  // or hide their web UI. Folio only provides the account handoff, so expose
  // the marker just while the official account package applies, then remove
  // it before ordinary page code can observe it. The native side of the
  // handoff is the `account-browser-open` operation below.
  if (host !== 'tauri.localhost') {{
    (function () {{
      var accountId = '@deepseek-ai/dsh-client-ui-settings-account';
      function hideUnsupportedOnboarding(ctx) {{
        // Turning on the account package's sign-in mode also constructs its
        // separate Desktop onboarding, which requires the Electron-only
        // dshOnboarding bridge. Folio does not provide that feature. Present
        // its config form as unavailable for this one apply call so the
        // controller stays hidden and makes no settings writes.
        var forms = ctx.configForms;
        if (!forms || typeof forms.get !== 'function') return null;
        var originalGet = forms.get;
        var originalDescriptor = Object.getOwnPropertyDescriptor(forms, 'get');
        var unavailable = {{
          getSnapshot: function () {{
            return {{
              status: 'unavailable',
              value: undefined,
              base: undefined,
              user: undefined,
              revision: undefined,
              writable: false
            }};
          }},
          subscribe: function () {{ return function () {{}}; }},
          mutate: function () {{ return Promise.resolve(false); }}
        }};
        var scopedGet = function (name) {{
          return name === 'ui-settings-account'
            ? unavailable
            : originalGet.call(forms, name);
        }};
        function restore() {{
          if (originalDescriptor) Object.defineProperty(forms, 'get', originalDescriptor);
          else delete forms.get;
        }};
        try {{
          Object.defineProperty(forms, 'get', {{
            value: scopedGet,
            writable: true,
            enumerable: originalDescriptor ? originalDescriptor.enumerable : false,
            configurable: true
          }});
          // Cordis wraps method reads in a traceable proxy, so this cannot be
          // an identity check. Probe the one namespace whose behavior matters.
          if (forms.get('ui-settings-account') !== unavailable) {{
            restore();
            return null;
          }}
        }} catch (_installFailed) {{
          try {{ restore(); }} catch (_restoreFailed) {{}}
          return null;
        }}
        return restore;
      }}
      function wrapAccountApply(exports) {{
        if (!exports || typeof exports.apply !== 'function') return;
        var apply = exports.apply;
        exports.apply = function (ctx) {{
          var restoreOnboarding = null;
          try {{
            try {{ restoreOnboarding = hideUnsupportedOnboarding(ctx); }} catch (_onboardingGuard) {{}}
            if (restoreOnboarding === null) return apply.call(this, ctx);
            Object.defineProperty(window, 'dshDesktop', {{
              value: Object.freeze({{}}),
              enumerable: false,
              writable: false,
              configurable: true
            }});
            return apply.call(this, ctx);
          }} finally {{
            if (restoreOnboarding) {{
              try {{ restoreOnboarding(); }} catch (_restoreOnboarding) {{}}
            }}
            try {{ delete window.dshDesktop; }} catch (_restoreDesktopMode) {{}}
          }}
        }};
      }}
      function wrapAccountRegistration(registration) {{
        if (!registration || registration.id !== accountId
          || typeof registration.factory !== 'function') return registration;
        var factory = registration.factory;
        return Object.assign({{}}, registration, {{
          factory: function (require) {{
            var exports = factory.call(this, require);
            try {{ wrapAccountApply(exports); }} catch (_wrapFailed) {{}}
            return exports;
          }}
        }});
      }}
      function patchLoader(loader) {{
        if (!loader || loader.__aurafScopedAccountLoader) return;
        var load = loader.load;
        if (typeof load !== 'function') return;
        var patchedLoad = function (registration) {{
          var wrapped = registration;
          try {{ wrapped = wrapAccountRegistration(registration); }} catch (_wrapFailed) {{}}
          return load.call(this, wrapped);
        }};
        // The module system replaces load() once its queue switches to live
        // registration, so keep wrapping whatever implementation is installed.
        Object.defineProperty(loader, 'load', {{
          configurable: true,
          enumerable: true,
          get: function () {{ return patchedLoad; }},
          set: function (nextLoad) {{
            if (typeof nextLoad === 'function') load = nextLoad;
          }}
        }});
        Object.defineProperty(loader, '__aurafScopedAccountLoader', {{ value: true }});
      }}
      if (window.__ModuleLoader__) {{
        patchLoader(window.__ModuleLoader__);
      }} else {{
        Object.defineProperty(window, '__ModuleLoader__', {{
          configurable: true,
          get: function () {{ return undefined; }},
          set: function (value) {{
            Object.defineProperty(window, '__ModuleLoader__', {{
              value: value,
              writable: true,
              enumerable: true,
              configurable: true
            }});
            patchLoader(value);
          }}
        }});
      }}
    }})();
  }}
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
        let budget = ConnectionBudget::new(MAX_CONCURRENT_CONNECTIONS);
        std::thread::Builder::new()
            .name("auraf-bridge-accept".into())
            .spawn(move || {
                for stream in listener.incoming().flatten() {
                    let Some(permit) = budget.try_acquire() else {
                        // Shed load without blocking the accept loop on an
                        // untrusted client or queueing an unbounded backlog.
                        let _ = stream.shutdown(Shutdown::Both);
                        continue;
                    };
                    let state = shared.clone();
                    let _ = std::thread::Builder::new()
                        .name("auraf-bridge-request".into())
                        .spawn(move || {
                            let _permit = permit;
                            let _ = serve(state, stream);
                        });
                }
            })
            .map_err(|error| {
                std::io::Error::new(
                    error.kind(),
                    format!("could not start bridge accept thread: {error}"),
                )
            })?;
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

#[derive(Clone, Copy)]
struct RequestLimits {
    max_header_bytes: usize,
    max_headers: usize,
    max_body_bytes: usize,
    header_timeout: Duration,
    body_timeout: Duration,
}

impl RequestLimits {
    fn production() -> Self {
        Self {
            max_header_bytes: MAX_HEADER_BYTES,
            max_headers: MAX_HEADER_COUNT,
            max_body_bytes: MAX_REQUEST_BYTES,
            header_timeout: HEADER_TIMEOUT,
            body_timeout: BODY_TIMEOUT,
        }
    }
}

#[derive(Debug)]
enum RequestProblem {
    HeaderTooLarge,
    TooManyHeaders,
    BodyTooLarge,
    Malformed,
    Incomplete,
    Timeout,
    Io,
}

impl From<std::io::Error> for RequestProblem {
    fn from(_error: std::io::Error) -> Self {
        Self::Io
    }
}

impl RequestProblem {
    fn rejection(&self) -> Option<(&'static str, &'static str)> {
        match self {
            Self::HeaderTooLarge | Self::TooManyHeaders => {
                Some(("431 Request Header Fields Too Large", r#"{"results":[]}"#))
            }
            Self::BodyTooLarge => Some(("413 Payload Too Large", r#"{"results":[]}"#)),
            Self::Malformed => Some(("400 Bad Request", r#"{"results":[]}"#)),
            Self::Incomplete => Some(("400 Bad Request", r#"{"results":[]}"#)),
            Self::Timeout => Some(("408 Request Timeout", r#"{"results":[]}"#)),
            Self::Io => None,
        }
    }
}

#[derive(Debug)]
struct RequestHead {
    request_line: String,
    headers: Vec<(String, String)>,
    body_prefix: Vec<u8>,
}

fn arm_timeout(stream: &mut TcpStream, deadline: Instant) -> Result<(), RequestProblem> {
    let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
        return Err(RequestProblem::Timeout);
    };
    if remaining.is_zero() {
        return Err(RequestProblem::Timeout);
    }
    stream.set_read_timeout(Some(remaining))?;
    Ok(())
}

fn read_head(
    stream: &mut TcpStream,
    limits: RequestLimits,
    deadline: Instant,
) -> Result<RequestHead, RequestProblem> {
    let mut raw = Vec::with_capacity(limits.max_header_bytes.min(4096));
    let mut buf = [0u8; 4096];
    loop {
        arm_timeout(stream, deadline)?;
        let n = match stream.read(&mut buf) {
            Ok(n) => n,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                return Err(RequestProblem::Timeout)
            }
            Err(error) => return Err(error.into()),
        };
        if n == 0 {
            return Err(RequestProblem::Incomplete);
        }
        raw.extend_from_slice(&buf[..n]);
        if let Some(pos) = find_header_end(&raw) {
            let head_end = pos + 4;
            if head_end > limits.max_header_bytes {
                return Err(RequestProblem::HeaderTooLarge);
            }
            let body_prefix = raw[head_end..].to_vec();
            let head = std::str::from_utf8(&raw[..pos]).map_err(|_| RequestProblem::Malformed)?;
            let mut lines = head.split("\r\n");
            let request_line = lines.next().ok_or(RequestProblem::Malformed)?;
            let mut parts = request_line.split_ascii_whitespace();
            if parts.next().is_none()
                || parts.next().is_none()
                || parts.next().is_none()
                || parts.next().is_some()
            {
                return Err(RequestProblem::Malformed);
            }
            let version = request_line
                .split_ascii_whitespace()
                .nth(2)
                .unwrap_or_default();
            if version != "HTTP/1.1" && version != "HTTP/1.0" {
                return Err(RequestProblem::Malformed);
            }
            let mut headers = Vec::new();
            for line in lines {
                if headers.len() >= limits.max_headers {
                    return Err(RequestProblem::TooManyHeaders);
                }
                if line.starts_with([' ', '\t']) {
                    return Err(RequestProblem::Malformed);
                }
                let (name, value) = line.split_once(':').ok_or(RequestProblem::Malformed)?;
                if name.is_empty() || !name.bytes().all(is_header_name_byte) {
                    return Err(RequestProblem::Malformed);
                }
                if value
                    .bytes()
                    .any(|byte| (byte < b' ' && byte != b'\t') || byte == 0x7f)
                {
                    return Err(RequestProblem::Malformed);
                }
                headers.push((name.to_ascii_lowercase(), value.trim().to_owned()));
            }
            return Ok(RequestHead {
                request_line: request_line.to_owned(),
                headers,
                body_prefix,
            });
        }
        if raw.len() >= limits.max_header_bytes {
            return Err(RequestProblem::HeaderTooLarge);
        }
    }
}

fn is_header_name_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte)
}

fn declared_body_length(
    headers: &[(String, String)],
    maximum: usize,
) -> Result<usize, RequestProblem> {
    let mut length = None;
    for (name, value) in headers {
        if name == "transfer-encoding" {
            // This bridge only accepts a length-delimited, single request.
            return Err(RequestProblem::Malformed);
        }
        if name == "content-length" {
            if length.is_some() {
                return Err(RequestProblem::Malformed);
            }
            let parsed = value
                .parse::<usize>()
                .map_err(|_| RequestProblem::Malformed)?;
            if parsed > maximum {
                return Err(RequestProblem::BodyTooLarge);
            }
            length = Some(parsed);
        }
    }
    Ok(length.unwrap_or(0))
}

fn read_body(
    stream: &mut TcpStream,
    mut body: Vec<u8>,
    expected: usize,
    deadline: Instant,
) -> Result<Vec<u8>, RequestProblem> {
    let mut buf = [0u8; 16 * 1024];
    while body.len() < expected {
        arm_timeout(stream, deadline)?;
        let n = match stream.read(&mut buf) {
            Ok(n) => n,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                return Err(RequestProblem::Timeout)
            }
            Err(error) => return Err(error.into()),
        };
        if n == 0 {
            return Err(RequestProblem::Incomplete);
        }
        body.extend_from_slice(&buf[..n]);
    }
    body.truncate(expected);
    Ok(body)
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
    // Deny before the Host origin is known and deny a missing Origin. A bearer
    // token is a separate check; it never makes an unknown caller trusted.
    matches!((request_origin, host_origin), (Some(origin), Some(host)) if origin == host)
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
    let limits = RequestLimits::production();
    stream.set_write_timeout(Some(BODY_TIMEOUT))?;
    let head = match read_head(&mut stream, limits, Instant::now() + limits.header_timeout) {
        Ok(head) => head,
        Err(problem) => {
            if let Some((status, body)) = problem.rejection() {
                respond(&mut stream, status, body, None);
            }
            return Ok(());
        }
    };
    let RequestHead {
        request_line,
        headers,
        body_prefix,
    } = head;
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
    let expected = match declared_body_length(&headers, limits.max_body_bytes) {
        Ok(expected) => expected,
        Err(problem) => {
            if let Some((status, body)) = problem.rejection() {
                respond(&mut stream, status, body, cors_origin);
            }
            return Ok(());
        }
    };
    let body = match read_body(
        &mut stream,
        body_prefix,
        expected,
        Instant::now() + limits.body_timeout,
    ) {
        Ok(body) => body,
        Err(problem) => {
            if let Some((status, body)) = problem.rejection() {
                respond(&mut stream, status, body, cors_origin);
            }
            return Ok(());
        }
    };
    let payload: serde_json::Value = match serde_json::from_slice(&body) {
        Ok(payload) => payload,
        Err(_) => {
            respond(
                &mut stream,
                "400 Bad Request",
                r#"{"results":[]}"#,
                cors_origin,
            );
            return Ok(());
        }
    };
    let ops = payload
        .get("ops")
        .and_then(|v| v.as_array())
        .map(Vec::as_slice)
        .unwrap_or(&[]);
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

fn unread_state(state: &BridgeState) -> serde_json::Value {
    crate::store::unread_snapshot(&state.app_data)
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
                    "workspace roots unavailable ({error}); workspace file operations refused (fail-closed)"
                ));
            }
            Vec::new()
        }
    }
}

fn file_read(roots: &[PathBuf], op: &serde_json::Value) -> (bool, serde_json::Value) {
    let Some(target) = op.get("path").and_then(|value| value.as_str()) else {
        return (false, serde_json::json!("missing path"));
    };
    if target.is_empty() {
        return (false, serde_json::json!("missing path"));
    }
    let target = match workspace::check_read(roots, Path::new(target)) {
        Ok(path) => path,
        Err(error) => return (false, serde_json::json!(error)),
    };
    match crate::anchored::read_file(&target) {
        // Electron asks for `utf8`, which replaces invalid sequences rather than
        // throwing; keep that shape so an odd file is still readable.
        Ok(bytes) => (
            true,
            serde_json::Value::String(String::from_utf8_lossy(&bytes).into_owned()),
        ),
        Err(error) => (false, serde_json::json!(error.to_string())),
    }
}

fn file_stat(roots: &[PathBuf], op: &serde_json::Value) -> (bool, serde_json::Value) {
    let Some(target) = op.get("path").and_then(|value| value.as_str()) else {
        return (false, serde_json::json!("missing path"));
    };
    if target.is_empty() {
        return (false, serde_json::json!("missing path"));
    }
    // Scope first: a denied path says why. Only an allowed path may reveal
    // existence, size or modification time.
    let target = match workspace::check_read(roots, Path::new(target)) {
        Ok(path) => path,
        Err(error) => return (false, serde_json::json!(error)),
    };
    match crate::anchored::file_metadata(&target) {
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

fn open_op(state: &BridgeState, op: &serde_json::Value) -> (bool, serde_json::Value) {
    let target = op
        .get("path")
        .and_then(|value| value.as_str())
        .unwrap_or("");
    let roots = workspace_roots(state);
    match workspace::check_open(&roots, target) {
        Ok(path) => match crate::anchored::open_external(&path) {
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
        "unread-apply" => match crate::store::unread_apply(&state.app_data, op) {
            Ok(applied) => (true, applied),
            Err(error) => (false, serde_json::json!(error.to_string())),
        },
        "loop-read" => (true, loop_read(state)),
        "open" => open_op(state, op),
        "account-browser-open" => {
            let Some(url) = op.get("url").and_then(|value| value.as_str()) else {
                return (false, serde_json::json!("missing account browser URL"));
            };
            match crate::external_links::open_account_browser(url) {
                Ok(()) => (true, serde_json::json!("opened")),
                Err(error) => (false, serde_json::json!(error)),
            }
        }
        "read" => file_read(&workspace_roots(state), op),
        "stat" => file_stat(&workspace_roots(state), op),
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
        dispatch, origin_allowed, random_token, read_body, read_head, token_matches, BridgeState,
        ConnectionBudget, RequestLimits, RequestProblem, MAX_HEADER_BYTES, MAX_HEADER_COUNT,
        MAX_REQUEST_BYTES,
    };
    use crate::remote::RemoteService;
    use std::fs;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;
    use std::time::Instant;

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

    #[test]
    fn unread_bridge_rejects_an_unpersisted_write() {
        let home = tempfile::tempdir().unwrap();
        let state = test_state(home.path());
        let (ok, saved) = dispatch(
            &state,
            &serde_json::json!({ "op": "unread-apply", "mark": ["saved"] }),
        );
        assert!(ok);
        assert_eq!(saved["unread"], serde_json::json!(["saved"]));

        fs::create_dir(state.app_data.join(".unread.json.bak")).unwrap();
        let (ok, error) = dispatch(
            &state,
            &serde_json::json!({ "op": "unread-apply", "mark": ["not-persisted"] }),
        );
        assert!(!ok, "bridge reported a failed write as applied");
        assert!(
            error.as_str().is_some_and(|message| !message.is_empty()),
            "bridge error payload should be readable: {error}"
        );
        let (ok, snapshot) = dispatch(&state, &serde_json::json!({ "op": "unread-read" }));
        assert!(ok);
        assert_eq!(snapshot["unread"], serde_json::json!(["saved"]));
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
    fn file_bridge_reads_stats_and_refuses_writes() {
        let home = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        write_registry(home.path(), root.path());
        let state = test_state(home.path());
        let handoff = root.path().join("HANDOFF.md");
        let handoff_text = handoff.to_string_lossy().to_string();
        fs::write(&handoff, "hello").unwrap();

        let (ok, data) = dispatch(
            &state,
            &serde_json::json!({ "op": "write", "path": handoff_text.as_str(), "data": "hello" }),
        );
        assert!(!ok);
        assert!(data.as_str().unwrap().contains("write"));
        assert_eq!(fs::read_to_string(&handoff).unwrap(), "hello");

        let (ok, data) = dispatch(
            &state,
            &serde_json::json!({ "op": "read", "path": handoff_text.as_str() }),
        );
        assert!(ok, "{data}");
        assert_eq!(data, serde_json::json!("hello"));

        let (ok, data) = dispatch(
            &state,
            &serde_json::json!({ "op": "stat", "path": handoff_text.as_str() }),
        );
        assert!(ok);
        assert_eq!(data["exists"], serde_json::json!(true));
        assert_eq!(data["bytes"], serde_json::json!(5));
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

        let untrusted = outside.path().join("evil.md");
        let (ok, _) = dispatch(
            &state,
            &serde_json::json!({ "op": "write", "path": untrusted.to_string_lossy(), "data": "x" }),
        );
        assert!(!ok);
        assert!(!untrusted.exists());

        // Reads and stats have the same registered-workspace scope as opens.
        // Denials report no existence, size, mtime, or contents.
        let outside_file = outside.path().join("outside.txt");
        fs::write(&outside_file, "outside").unwrap();
        let outside_file_text = outside_file.to_string_lossy().to_string();
        let (ok, data) = dispatch(
            &state,
            &serde_json::json!({ "op": "read", "path": outside_file_text }),
        );
        assert!(!ok);
        assert_ne!(data, serde_json::json!("outside"));
        assert!(data
            .as_str()
            .unwrap()
            .contains("outside the registered workspaces"));
        let (ok, data) = dispatch(
            &state,
            &serde_json::json!({ "op": "stat", "path": outside_file_text }),
        );
        assert!(!ok);
        assert!(data.get("exists").is_none());

        let (ok, data) = dispatch(
            &state,
            &serde_json::json!({ "op": "exec", "path": handoff_text.as_str() }),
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
        assert!(data.as_str().unwrap().contains("file type is not allowed"));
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

    fn exchange(port: u16, request: &[u8], close_write: bool) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect to bridge");
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        stream
            .set_write_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        stream.write_all(request).unwrap();
        if close_write {
            stream.shutdown(std::net::Shutdown::Write).unwrap();
        }
        let mut response = Vec::new();
        let _ = stream.read_to_end(&mut response);
        String::from_utf8_lossy(&response).into_owned()
    }

    fn authorized_head(port: u16, token: &str, origin: &str, length: usize) -> String {
        format!(
            "POST /op HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: {origin}\r\nx-aura-token: {token}\r\nContent-Type: application/json\r\nContent-Length: {length}\r\nConnection: close\r\n"
        )
    }

    #[test]
    fn bridge_rejects_unbounded_or_incomplete_requests_without_waiting_for_a_body() {
        let home = tempfile::tempdir().unwrap();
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

        // A header block is bounded even when the peer never supplies its end.
        let mut oversized = b"POST /op HTTP/1.1\r\nHost: local\r\nX-Fill: ".to_vec();
        assert!(oversized.len() < MAX_HEADER_BYTES);
        // Exactly the limit: all bytes are consumed before the 431 response, so
        // Windows cannot turn an unread tail into a reset that truncates it.
        oversized.resize(MAX_HEADER_BYTES, b'a');
        let response = exchange(bridge.port, &oversized, false);
        assert!(response.starts_with("HTTP/1.1 431"), "{response}");

        let mut many = b"POST /op HTTP/1.1\r\nHost: local\r\n".to_vec();
        for index in 0..=MAX_HEADER_COUNT {
            many.extend_from_slice(format!("X-{index}: a\r\n").as_bytes());
        }
        many.extend_from_slice(b"\r\n");
        let response = exchange(bridge.port, &many, false);
        assert!(response.starts_with("HTTP/1.1 431"), "{response}");

        let response = exchange(bridge.port, b"POST /op\r\n\r\n", false);
        assert!(
            response.starts_with("HTTP/1.1 400 Bad Request"),
            "{response}"
        );

        // Authentication and origin checks happen from the head alone: a valid
        // Content-Length alone must not cause a 16 MiB allocation or body wait.
        let unauthenticated = format!(
            "POST /op HTTP/1.1\r\nHost: local\r\nOrigin: {origin}\r\nContent-Length: {}\r\n\r\n",
            MAX_REQUEST_BYTES + 1
        );
        let response = exchange(bridge.port, unauthenticated.as_bytes(), false);
        assert!(
            response.starts_with("HTTP/1.1 401 Unauthorized"),
            "{response}"
        );

        let head = authorized_head(bridge.port, &bridge.token, origin, MAX_REQUEST_BYTES + 1);
        let response = exchange(bridge.port, format!("{head}\r\n").as_bytes(), false);
        assert!(
            response.starts_with("HTTP/1.1 413 Payload Too Large"),
            "{response}"
        );

        // Unsupported framing, ambiguous lengths and malformed JSON are rejected
        // rather than silently treated as an empty operation batch.
        let chunked = format!(
            "POST /op HTTP/1.1\r\nHost: local\r\nOrigin: {origin}\r\nx-aura-token: {}\r\nTransfer-Encoding: chunked\r\n\r\n",
            bridge.token
        );
        let response = exchange(bridge.port, chunked.as_bytes(), false);
        assert!(
            response.starts_with("HTTP/1.1 400 Bad Request"),
            "{response}"
        );

        let mut duplicate = authorized_head(bridge.port, &bridge.token, origin, 2);
        duplicate.push_str("Content-Length: 2\r\n\r\n{}");
        let response = exchange(bridge.port, duplicate.as_bytes(), false);
        assert!(
            response.starts_with("HTTP/1.1 400 Bad Request"),
            "{response}"
        );

        let invalid_json = authorized_head(bridge.port, &bridge.token, origin, 3);
        let response = exchange(
            bridge.port,
            format!("{invalid_json}\r\nbad").as_bytes(),
            false,
        );
        assert!(
            response.starts_with("HTTP/1.1 400 Bad Request"),
            "{response}"
        );

        let truncated_head = authorized_head(bridge.port, &bridge.token, origin, 100);
        let response = exchange(
            bridge.port,
            format!("{truncated_head}\r\n{{\"ops\":[]}}").as_bytes(),
            true,
        );
        assert!(
            response.starts_with("HTTP/1.1 400 Bad Request"),
            "{response}"
        );
    }

    #[test]
    fn bridge_header_and_body_read_deadlines_expire_on_idle_sockets() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let header_reader = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let limits = RequestLimits {
                max_header_bytes: MAX_HEADER_BYTES,
                max_headers: MAX_HEADER_COUNT,
                max_body_bytes: MAX_REQUEST_BYTES,
                header_timeout: Duration::from_millis(60),
                body_timeout: Duration::from_millis(60),
            };
            read_head(&mut stream, limits, Instant::now() + limits.header_timeout)
        });
        let mut client = TcpStream::connect(address).unwrap();
        client
            .write_all(b"POST /op HTTP/1.1\r\nHost: local")
            .unwrap();
        let result = header_reader.join().unwrap();
        assert!(matches!(result, Err(RequestProblem::Timeout)), "{result:?}");
        drop(client);

        // Progress cannot extend the deadline indefinitely: one byte per tick
        // still reaches the overall header deadline rather than resetting it.
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let trickle_reader = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let limits = RequestLimits {
                max_header_bytes: MAX_HEADER_BYTES,
                max_headers: MAX_HEADER_COUNT,
                max_body_bytes: MAX_REQUEST_BYTES,
                header_timeout: Duration::from_millis(150),
                body_timeout: Duration::from_millis(150),
            };
            read_head(&mut stream, limits, Instant::now() + limits.header_timeout)
        });
        let mut client = TcpStream::connect(address).unwrap();
        for byte in b"POST /op HTTP/1.1\r\nHost: local\r\nX-Slow: aaaaaaaaaaaaaaa" {
            if client.write_all(&[*byte]).is_err() {
                break;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        let result = trickle_reader.join().unwrap();
        assert!(matches!(result, Err(RequestProblem::Timeout)), "{result:?}");
        drop(client);

        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let body_reader = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            read_body(
                &mut stream,
                Vec::new(),
                64,
                Instant::now() + Duration::from_millis(60),
            )
        });
        let _client = TcpStream::connect(address).unwrap();
        let result = body_reader.join().unwrap();
        assert!(matches!(result, Err(RequestProblem::Timeout)), "{result:?}");
    }

    #[test]
    fn connection_budget_is_fixed_and_each_drop_returns_its_slot() {
        let budget = ConnectionBudget::new(2);
        let first = budget.try_acquire().expect("first slot");
        let second = budget.try_acquire().expect("second slot");
        assert!(budget.try_acquire().is_none());
        drop(first);
        let replacement = budget.try_acquire().expect("released slot");
        assert!(budget.try_acquire().is_none());
        drop((second, replacement));
        assert_eq!(budget.active.load(std::sync::atomic::Ordering::Acquire), 0);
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

        let handoff = root.path().join("HANDOFF.md");
        let handoff_text = handoff.to_string_lossy().to_string();
        fs::write(&handoff, "via http").unwrap();
        let body = serde_json::json!({
            "ops": [
                { "id": "w1", "op": "write", "path": handoff_text, "data": "via http" },
                { "id": "r1", "op": "read", "path": handoff_text },
                { "id": "s1", "op": "stat", "path": handoff_text }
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
        assert_eq!(results[0]["ok"], serde_json::json!(false));
        assert!(results[0]["data"].as_str().unwrap().contains("write"));
        assert_eq!(results[1]["ok"], serde_json::json!(true), "{}", results[1]);
        assert_eq!(results[1]["data"], serde_json::json!("via http"));
        assert_eq!(results[2]["data"]["exists"], serde_json::json!(true));
        assert_eq!(fs::read_to_string(&handoff).unwrap(), "via http");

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
        // A local client can omit Origin. An otherwise valid bearer token does
        // not turn that missing trust signal into permission.
        let no_origin = post(bridge.port, Some(&bridge.token), None, r#"{"ops":[]}"#);
        assert!(
            no_origin.starts_with("HTTP/1.1 403 Forbidden"),
            "{no_origin}"
        );
        assert!(!no_origin.contains("Access-Control-Allow-Origin"));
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
        assert!(!origin_allowed(None, None));
        assert!(!origin_allowed(None, Some("http://127.0.0.1:1234")));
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
