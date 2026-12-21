// AuraFolio launcher — phone-facing helper behind Caddy.
//
// The helper is deliberately a small HTTP server of its own. Caddy terminates
// the public entry and forwards `/__aura/*` here; a phone can only reach dsh
// after this module exchanges the scan credential for the official session
// cookie. Keeping it separate from the launcher bridge means the phone never
// sees the bridge token and the QR never carries the dsh startup token.
use std::error::Error as StdError;
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tiny_http::{Header, Request, Response};

use super::{
    lock_or_recover, now_ms, percent_decode, percent_encode_component, smart_candidates,
    HelperInfo, LanCandidate, SmartCandidate,
};
use crate::store;

const DEVICE_HEADERS: [&str; 12] = [
    "user-agent",
    "accept-language",
    "sec-ch-ua",
    "sec-ch-ua-mobile",
    "sec-ch-ua-platform",
    "sec-ch-ua-platform-version",
    "sec-ch-ua-model",
    "sec-ch-ua-arch",
    "sec-ch-ua-full-version-list",
    "dpr",
    "device-memory",
    "viewport-width",
];

const JSON_TYPE: &str = "application/json; charset=utf-8";
const TEXT_TYPE: &str = "text/plain; charset=utf-8";
const HTML_TYPE: &str = "text/html; charset=utf-8";
const PAIRING_REQUIRED: &str = "需要 AuraFolio 生成的二维码。";
const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(8);
const UNREAD_BODY_LIMIT: usize = 64 * 1024;

/// One request against the loopback helper. The tiny_http request is consumed
/// by the caller once this value has been built, so no request borrow can leak
/// into the network calls below.
struct HttpReply {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl HttpReply {
    fn new(status: u16) -> Self {
        Self {
            status,
            headers: Vec::new(),
            body: Vec::new(),
        }
    }

    fn header(mut self, name: &str, value: impl Into<String>) -> Self {
        self.headers.push((name.to_string(), value.into()));
        self
    }

    fn body(mut self, body: impl Into<Vec<u8>>) -> Self {
        self.body = body.into();
        self
    }

    fn json(status: u16, value: &Value) -> Self {
        let body = serde_json::to_vec(value)
            .unwrap_or_else(|_| b"{\"error\":\"serialization failed\"}".to_vec());
        Self::new(status)
            .header("content-type", JSON_TYPE)
            .body(body)
    }

    fn text(status: u16, value: &str) -> Self {
        Self::new(status)
            .header("content-type", TEXT_TYPE)
            .body(value.as_bytes().to_vec())
    }

    fn html(status: u16, value: String) -> Self {
        Self::new(status)
            .header("content-type", HTML_TYPE)
            .body(value.into_bytes())
    }

    fn into_response(self) -> Response<Cursor<Vec<u8>>> {
        let mut response = Response::from_data(self.body).with_status_code(self.status);
        for (name, value) in self.headers {
            let value = safe_header_value(&value);
            if let Ok(header) = Header::from_bytes(name.as_bytes(), value.as_bytes()) {
                response.add_header(header);
            }
        }
        response
    }
}

/// Header values reach tiny_http as ASCII. Cookies and redirects are expected
/// to be ASCII already; folding anything else keeps a malformed upstream value
/// from taking the phone route down or splitting the response.
fn safe_header_value(value: &str) -> String {
    value
        .chars()
        .map(|ch| {
            if ch == '\t' || (' '..='~').contains(&ch) {
                ch
            } else {
                '?'
            }
        })
        .collect()
}

struct HelperSnapshot {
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

fn helper_snapshot(info: &Arc<Mutex<HelperInfo>>) -> HelperSnapshot {
    let guard = lock_or_recover(info);
    HelperSnapshot {
        pairing: guard.pairing.clone(),
        upstream_port: guard.upstream_port,
        upstream_token: guard.upstream_token.clone(),
        mode: guard.mode.clone(),
        lan: guard.lan.clone(),
        public_url: guard.public_url.clone(),
        home: guard.home.clone(),
        app_data: guard.app_data.clone(),
        paired_at: guard.paired_at.clone(),
        last_request_at: guard.last_request_at.clone(),
    }
}

pub(super) fn handle_request(mut request: Request, info: Arc<Mutex<HelperInfo>>) {
    let reply = match build_reply(&mut request, &info) {
        Ok(reply) => reply,
        Err(error) => {
            crate::log(&format!("remote: helper error: {error}"));
            HttpReply::text(500, "").body(Vec::new())
        }
    };
    if let Err(error) = request.respond(reply.into_response()) {
        crate::log(&format!("remote: helper response failed: {error}"));
    }
}

fn build_reply(request: &mut Request, info: &Arc<Mutex<HelperInfo>>) -> Result<HttpReply, String> {
    let method = request.method().as_str().to_string();
    let target = request.url().to_string();
    let (path, query_raw) = match target.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (target.as_str(), None),
    };
    let query = Query::parse(query_raw.unwrap_or(""));
    let state = helper_snapshot(info);

    if path == "/" && query.has("p") {
        if !pairing_matches(&state, &query) {
            return Ok(HttpReply::text(403, PAIRING_REQUIRED));
        }
        return Ok(HttpReply::new(302)
            .header(
                "location",
                format!(
                    "/__aura/claim?p={}",
                    percent_encode_component(&state.pairing)
                ),
            )
            .header("cache-control", "no-store")
            .header("referrer-policy", "no-referrer"));
    }

    if path == "/__aura/ping" {
        return Ok(HttpReply::new(204)
            .header("cache-control", "no-store")
            .header("access-control-allow-origin", "*"));
    }

    if path == "/__aura/smart" {
        if !pairing_matches(&state, &query) {
            return Ok(HttpReply::text(403, PAIRING_REQUIRED));
        }
        let candidates = smart_candidates(&state.mode, &state.lan, &state.public_url);
        let page = smart_page(&candidates, &state.pairing);
        return Ok(HttpReply::html(200, page)
            .header("cache-control", "no-store")
            .header("referrer-policy", "no-referrer"));
    }

    if path == "/__aura/claim" {
        if method != "GET" && method != "HEAD" {
            return Ok(HttpReply::text(405, "method"));
        }
        if !pairing_matches(&state, &query) {
            return Ok(HttpReply::text(403, PAIRING_REQUIRED));
        }
        state.paired_at.store(now_ms(), Ordering::SeqCst);
        let cookie = request_cookie(request);
        if cookie_valid(state.upstream_port, &cookie) {
            state.last_request_at.store(now_ms(), Ordering::SeqCst);
            return Ok(HttpReply::new(303)
                .header("location", "/")
                .header("cache-control", "no-store")
                .header("referrer-policy", "no-referrer"));
        }
        if state.upstream_token.is_empty() {
            return Ok(HttpReply::text(503, "dsh token 不可用"));
        }
        let device_headers = collect_device_headers(request);
        return match token_login(state.upstream_port, &state.upstream_token, &device_headers) {
            Ok(cookies) => {
                state.last_request_at.store(now_ms(), Ordering::SeqCst);
                let mut reply = HttpReply::new(303)
                    .header("location", "/")
                    .header("cache-control", "no-store")
                    .header("referrer-policy", "no-referrer");
                for cookie in cookies {
                    reply = reply.header("set-cookie", cookie);
                }
                Ok(reply)
            }
            Err(error) => {
                crate::log(&format!("remote: official login failed: {error}"));
                Ok(HttpReply::text(502, "官方登录失败"))
            }
        };
    }

    if path == "/__aura/unread" || path == "/__aura/loop" || path == "/__aura/candidates" {
        let cookie = request_cookie(request);
        if !cookie_valid(state.upstream_port, &cookie) {
            return Ok(HttpReply::json(401, &json!({ "error": "unauthenticated" }))
                .header("cache-control", "no-store"));
        }
        state.last_request_at.store(now_ms(), Ordering::SeqCst);
        if path == "/__aura/unread" {
            return serve_unread(request, &state);
        }
        if path == "/__aura/loop" {
            let payload = store::loop_snapshot(&state.home);
            return Ok(HttpReply::json(200, &payload)
                .header("cache-control", "no-store")
                .header("referrer-policy", "no-referrer"));
        }
        let candidates: Vec<Value> = smart_candidates(&state.mode, &state.lan, &state.public_url)
            .into_iter()
            .map(|item| {
                json!({
                    "kind": item.kind,
                    "label": item.label,
                    "url": item.url,
                    "priority": item.priority,
                })
            })
            .collect();
        return Ok(HttpReply::json(
            200,
            &json!({ "candidates": candidates, "mode": state.mode }),
        )
        .header("cache-control", "no-store")
        .header("referrer-policy", "no-referrer"));
    }

    Ok(HttpReply::new(404).header("content-type", TEXT_TYPE))
}

fn pairing_matches(state: &HelperSnapshot, query: &Query) -> bool {
    !state.pairing.is_empty() && query.get("p") == Some(state.pairing.as_str())
}

struct Query {
    entries: Vec<(String, String)>,
}

impl Query {
    fn parse(raw: &str) -> Self {
        let mut entries = Vec::new();
        for part in raw.split('&') {
            if part.is_empty() {
                continue;
            }
            let (name, value) = match part.split_once('=') {
                Some((name, value)) => (name, value),
                None => (part, ""),
            };
            entries.push((percent_decode(name), percent_decode(value)));
        }
        Self { entries }
    }

    fn has(&self, name: &str) -> bool {
        self.entries.iter().any(|(entry, _)| entry == name)
    }

    fn get(&self, name: &str) -> Option<&str> {
        self.entries
            .iter()
            .find(|(entry, _)| entry == name)
            .map(|(_, value)| value.as_str())
    }
}

fn request_header_values<'a>(request: &'a Request, name: &str) -> Vec<&'a str> {
    request
        .headers()
        .iter()
        .filter(|header| header.field.as_str().as_str().eq_ignore_ascii_case(name))
        .map(|header| header.value.as_str())
        .collect()
}

fn request_cookie(request: &Request) -> String {
    request_header_values(request, "cookie").join("; ")
}

/// Node joins duplicate device hints with ", ". The browser normally sends one
/// of each, but keeping the same join keeps token login indistinguishable from
/// the Electron helper for unusual clients.
fn collect_device_headers(request: &Request) -> Vec<(String, String)> {
    let mut result = Vec::new();
    for name in DEVICE_HEADERS {
        let values: Vec<&str> = request_header_values(request, name)
            .into_iter()
            .filter(|value| !value.is_empty())
            .collect();
        if !values.is_empty() {
            result.push((name.to_string(), values.join(", ")));
        }
    }
    result
}

fn serve_unread(request: &mut Request, state: &HelperSnapshot) -> Result<HttpReply, String> {
    let method = request.method().as_str().to_string();
    if method == "GET" {
        return Ok(unread_reply(200, &store::unread_snapshot(&state.app_data)));
    }
    if method != "POST" {
        return Ok(unread_reply(405, &json!({ "error": "method" })));
    }

    let raw = match read_body_limited(request, UNREAD_BODY_LIMIT) {
        Ok(raw) => raw,
        Err(BodyError::TooLarge) => {
            // Electron drops the request at >64 KiB, which leaves a phone
            // guessing whether its update landed. A protocol error is safer.
            return Ok(unread_reply(413, &json!({ "error": "request too large" })));
        }
        Err(BodyError::Read(error)) => {
            return Err(format!("could not read unread request body: {error}"));
        }
    };
    let text = String::from_utf8_lossy(&raw);
    let body: Value = if raw.is_empty() {
        json!({})
    } else {
        match serde_json::from_str(&text) {
            Ok(value) => value,
            Err(error) => {
                return Ok(unread_reply(
                    400,
                    &json!({ "error": truncate_chars(&error.to_string(), 100) }),
                ));
            }
        }
    };
    if body.is_null() {
        // Match the JavaScript object-literal evaluation in Electron.
        return Ok(unread_reply(
            400,
            &json!({ "error": "Cannot read properties of null (reading 'mark')" }),
        ));
    }
    let (mark, ack) = match &body {
        Value::Object(map) => (
            map.get("mark").cloned().unwrap_or(Value::Null),
            map.get("ack").cloned().unwrap_or(Value::Null),
        ),
        _ => (Value::Null, Value::Null),
    };
    match store::unread_apply(&state.app_data, &json!({ "mark": mark, "ack": ack })) {
        Ok(applied) => Ok(unread_reply(200, &applied)),
        Err(_) => Ok(unread_reply(
            500,
            &json!({ "error": "unread store write failed" }),
        )),
    }
}

fn unread_reply(status: u16, body: &Value) -> HttpReply {
    HttpReply::json(status, body)
        .header("cache-control", "no-store")
        .header("referrer-policy", "no-referrer")
}

fn truncate_chars(value: &str, limit: usize) -> String {
    value.chars().take(limit).collect()
}

enum BodyError {
    TooLarge,
    Read(String),
}

fn read_body_limited(request: &mut Request, limit: usize) -> Result<Vec<u8>, BodyError> {
    if let Some(length) = request.body_length() {
        if length > limit {
            return Err(BodyError::TooLarge);
        }
    }
    let reader = request.as_reader();
    let mut body = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                if body.len().saturating_add(count) > limit {
                    return Err(BodyError::TooLarge);
                }
                body.extend_from_slice(&chunk[..count]);
            }
            Err(error) => return Err(BodyError::Read(error.to_string())),
        }
    }
    Ok(body)
}

fn upstream_agent() -> ureq::Agent {
    // Node's http.request sends no User-Agent unless the caller supplies one.
    // An empty Agent user agent keeps the local requests clearly non-browser
    // while source device headers, when present, still override it.
    ureq::AgentBuilder::new()
        .timeout(UPSTREAM_TIMEOUT)
        .redirects(0)
        .user_agent("")
        .build()
}

fn upstream_host(port: u16) -> String {
    format!("127.0.0.1:{port}")
}

pub(super) fn cookie_valid(port: u16, cookie: &str) -> bool {
    if port == 0 || cookie.is_empty() {
        return false;
    }
    let host = upstream_host(port);
    let url = format!("http://{host}/");
    let result = upstream_agent()
        .get(&url)
        .set("Host", &host)
        .set("Cookie", cookie)
        .set("Accept-Encoding", "identity")
        .call();
    match result {
        Ok(response) => response.status() == 200,
        // ureq only turns >=400 into a status error; any other transport
        // failure (including a timeout) means the session is not usable.
        Err(_) => false,
    }
}

fn transport_timed_out(error: &ureq::Transport) -> bool {
    let mut source: Option<&(dyn StdError + 'static)> = StdError::source(error);
    while let Some(current) = source {
        if let Some(io) = current.downcast_ref::<std::io::Error>() {
            if matches!(
                io.kind(),
                std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
            ) {
                return true;
            }
        }
        source = current.source();
    }
    false
}

fn official_login_transport_error(error: &ureq::Transport) -> String {
    if transport_timed_out(error) {
        "official login timeout".to_string()
    } else {
        // Never format the Transport itself: its Display includes the request
        // URL, which carries the dsh startup token.
        format!("official login failed ({})", error.kind())
    }
}

fn device_api_transport_error(error: &ureq::Transport) -> String {
    if transport_timed_out(error) {
        "device API timeout".to_string()
    } else {
        format!("device API failed ({})", error.kind())
    }
}

/// Exchange the dsh startup token for the official session cookie. Only a
/// redirect with at least one Set-Cookie counts; transport errors must never
/// surface the URL that contains the token.
pub(super) fn token_login(
    port: u16,
    token: &str,
    source_headers: &[(String, String)],
) -> Result<Vec<String>, String> {
    let host = upstream_host(port);
    let url = format!("http://{host}/?token={}", percent_encode_component(token));
    let agent = upstream_agent();
    let mut request = agent
        .get(&url)
        .set("Host", &host)
        .set("Accept-Encoding", "identity");
    for (name, value) in source_headers {
        request = request.set(name, value);
    }
    let response = match request.call() {
        Ok(response) => response,
        Err(ureq::Error::Status(code, _)) => {
            return Err(format!("official login failed: HTTP {code}"));
        }
        Err(ureq::Error::Transport(error)) => {
            return Err(official_login_transport_error(&error));
        }
    };
    let status = response.status();
    let cookies = browser_cookie_headers(response.all("set-cookie"));
    if (300..400).contains(&status) && !cookies.is_empty() {
        Ok(cookies)
    } else {
        Err(format!("official login failed: HTTP {status}"))
    }
}

/// Strip the Domain attribute and relax SameSite=Strict for a cookie handed to
/// the phone browser. This mirrors the Electron regexes, but scans attributes
/// instead of compiling a regex at runtime.
pub(super) fn clean_cookie_header(value: &str) -> String {
    let without_domain = remove_domain_attributes(value);
    replace_samesite_strict(&without_domain)
}

fn remove_domain_attributes(input: &str) -> String {
    const PATTERN: &[u8] = b"domain=";
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b';' {
            let mut name_start = index + 1;
            while name_start < bytes.len()
                && (bytes[name_start] == b' ' || bytes[name_start] == b'\t')
            {
                name_start += 1;
            }
            let pattern_end = name_start + PATTERN.len();
            if pattern_end < bytes.len()
                && bytes[name_start..pattern_end].eq_ignore_ascii_case(PATTERN)
                && bytes[pattern_end] != b';'
            {
                let mut next = pattern_end;
                while next < bytes.len() && bytes[next] != b';' {
                    next += 1;
                }
                index = next;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}

fn replace_samesite_strict(input: &str) -> String {
    const PATTERN: &[u8] = b"samesite=strict";
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() + 8);
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b';' {
            let mut name_start = index + 1;
            while name_start < bytes.len()
                && (bytes[name_start] == b' ' || bytes[name_start] == b'\t')
            {
                name_start += 1;
            }
            let pattern_end = name_start + PATTERN.len();
            if pattern_end <= bytes.len()
                && bytes[name_start..pattern_end].eq_ignore_ascii_case(PATTERN)
            {
                out.extend_from_slice(b"; SameSite=Lax");
                index = pattern_end;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}

/// Keep one Set-Cookie per cookie name, last value wins, first position stays.
/// Node's Map does exactly this in the Electron helper.
pub(super) fn browser_cookie_headers<T: AsRef<str>>(
    cookies: impl IntoIterator<Item = T>,
) -> Vec<String> {
    let mut by_name: Vec<(String, String)> = Vec::new();
    for cookie in cookies {
        let value = cookie.as_ref();
        if value.is_empty() {
            continue;
        }
        let name = value.split('=').next().unwrap_or("").trim().to_string();
        if name.is_empty() {
            continue;
        }
        let cleaned = clean_cookie_header(value);
        if let Some(existing) = by_name.iter_mut().find(|(existing, _)| *existing == name) {
            existing.1 = cleaned;
        } else {
            by_name.push((name, cleaned));
        }
    }
    by_name.into_iter().map(|(_, value)| value).collect()
}

/// POST an official client-request RPC through the agent's loopback API. The
/// response body is parsed even for non-2xx responses, like the Electron
/// helper, because the official endpoint reports failures in JSON.
fn api_call(port: u16, cookie: &str, method: &str, args: &Value) -> Result<Value, String> {
    let host = upstream_host(port);
    let rpc_id = random_uuid_v4()?;
    let payload = json!({
        "type": "client-request",
        "rpcId": rpc_id,
        "method": method,
        "payload": { "args": args },
    });
    let body = serde_json::to_string(&payload)
        .map_err(|error| format!("device API request encode failed: {error}"))?;
    let url = format!("http://{host}/api/{method}");
    let result = upstream_agent()
        .post(&url)
        .set("Host", &host)
        .set("Origin", &format!("http://{host}"))
        .set("Cookie", cookie)
        .set("Content-Type", "application/json")
        .send_string(&body);
    let response = match result {
        Ok(response) => response,
        Err(ureq::Error::Status(_, response)) => response,
        Err(ureq::Error::Transport(error)) => {
            return Err(device_api_transport_error(&error));
        }
    };
    let raw = response
        .into_string()
        .map_err(|error| format!("device API response read failed: {error}"))?;
    let parsed: Value = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
    if parsed.is_null() {
        return Err("Cannot read properties of null (reading 'result')".to_string());
    }
    Ok(parsed.get("result").cloned().unwrap_or(Value::Null))
}

fn random_uuid_v4() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|error| format!("无法生成 RPC id：{error}"))?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Ok(format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0],
        bytes[1],
        bytes[2],
        bytes[3],
        bytes[4],
        bytes[5],
        bytes[6],
        bytes[7],
        bytes[8],
        bytes[9],
        bytes[10],
        bytes[11],
        bytes[12],
        bytes[13],
        bytes[14],
        bytes[15]
    ))
}

fn js_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(value) => value.as_f64().map(|value| value != 0.0).unwrap_or(false),
        Value::String(value) => !value.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// Sign every other phone out through the official Device Hub, then forget the
/// local pairing. The launcher core calls this before dropping its session so
/// the startup token is still available.
pub(super) fn revoke_devices(upstream_port: u16, upstream_token: &str) -> Value {
    if upstream_port == 0 || upstream_token.is_empty() {
        return json!({ "ok": false, "removed": [], "failed": [], "error": "not running" });
    }
    match revoke_devices_inner(upstream_port, upstream_token) {
        Ok(value) => value,
        Err(error) => json!({ "ok": false, "removed": [], "failed": [], "error": error }),
    }
}

fn revoke_devices_inner(upstream_port: u16, upstream_token: &str) -> Result<Value, String> {
    let cookies = token_login(upstream_port, upstream_token, &[])?;
    let cookie = cookies
        .iter()
        .map(|item| item.split(';').next().unwrap_or(""))
        .collect::<Vec<_>>()
        .join("; ");
    let listed = api_call(upstream_port, &cookie, "deviceHub/list", &json!({}))?;
    if listed.get("ok").and_then(Value::as_bool) != Some(true) {
        let error = listed
            .pointer("/error/code")
            .filter(|value| js_truthy(value))
            .cloned()
            .unwrap_or_else(|| json!("list failed"));
        return Ok(json!({ "ok": false, "removed": [], "failed": [], "error": error }));
    }
    let current = listed.pointer("/value/currentDeviceId");
    let devices = listed
        .pointer("/value/devices")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut removed = Vec::new();
    let mut failed = Vec::new();
    for device in devices {
        if device.is_null() || device.get("kind").and_then(Value::as_str) != Some("phone") {
            continue;
        }
        let id = device.get("id");
        if id == current {
            continue;
        }
        // JavaScript drops an undefined property when serializing; mirror that
        // for the malformed object case.
        let args = match id {
            Some(id) => json!({ "deviceId": id }),
            None => json!({}),
        };
        let outcome = api_call(upstream_port, &cookie, "deviceHub/requestLogout", &args)?;
        let outcome_ok = outcome.get("ok").and_then(Value::as_bool) == Some(true);
        let id_value = id.cloned().unwrap_or(Value::Null);
        if outcome_ok {
            removed.push(id_value);
        } else {
            failed.push(id_value);
        }
    }
    Ok(json!({ "ok": failed.is_empty(), "removed": removed, "failed": failed }))
}

fn html_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            other => out.push(other),
        }
    }
    out
}

fn escape_json_for_html(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '<' => out.push_str("\\u003c"),
            '>' => out.push_str("\\u003e"),
            '&' => out.push_str("\\u0026"),
            other => out.push(other),
        }
    }
    out
}

#[derive(Serialize)]
struct SmartPageData<'a> {
    pair: &'a str,
    candidates: &'a [SmartCandidate],
}

/// The QR landing page. It probes every candidate and navigates to the fastest
/// reachable one, preserving the final claim pairing. The markup and script are
/// the same as `lan.js`; only JSON-in-script escaping is added.
pub(super) fn smart_page(candidates: &[SmartCandidate], pair: &str) -> String {
    let data = SmartPageData { pair, candidates };
    let data = escape_json_for_html(
        &serde_json::to_string(&data)
            .unwrap_or_else(|_| "{\"pair\":\"\",\"candidates\":[]}".to_string()),
    );
    let items = candidates
        .iter()
        .map(|item| {
            format!(
                "<li data-url=\"{}\"><span class=\"dot\"></span><span class=\"kind\">{}</span><span class=\"state\">检测中…</span></li>",
                html_escape(&item.url),
                html_escape(&item.label)
            )
        })
        .collect::<String>();

    const CSS: &str = r#"
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
background:#141210;color:#ece8e2;font:14px/1.6 ui-sans-serif,system-ui,"Segoe UI",sans-serif}
main{width:min(420px,88vw)}
h1{font-size:16px;font-weight:600;margin:0 0 4px}
p{color:#a49c92;font-size:12.5px;margin:0 0 16px}
ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
li{display:flex;align-items:center;gap:9px;padding:9px 11px;border:1px solid #2c2822;border-radius:9px;background:#1b1815}
.dot{width:8px;height:8px;border-radius:50%;background:#544c42;flex:none}
li[data-state="ok"] .dot{background:#34c759}
li[data-state="fail"] .dot{background:#c0392b;opacity:.55}
li[data-state="best"]{border-color:#3d6f9e;background:#17202a}
.kind{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.state{color:#8b857c;font-size:11.5px;font-variant-numeric:tabular-nums}
li[data-state="ok"] .state{color:#9dcaff}
#hint{margin-top:14px;font-size:11.5px;color:#8b857c}
"#;

    const SCRIPT: &str = r#"
  var timeoutMs = 1400;
  var best = null;
  var done = false;
  var currentOrigin = location.origin;
  function probe(item) {
    var started = Date.now();
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, timeoutMs);
    var url = item.url.replace(/\/+$/, '') + '/__aura/ping';
    return fetch(url, { mode: 'no-cors', cache: 'no-store', signal: controller.signal })
      .then(function () { clearTimeout(timer); return Date.now() - started; })
      .catch(function () { clearTimeout(timer); return null; });
  }
  function mark(item, state, note) {
    var node = document.querySelector('li[data-url="' + item.url + '"]');
    if (!node) return;
    node.setAttribute('data-state', state);
    var label = node.querySelector('.state');
    if (label) label.textContent = note;
  }
  function decide() {
    var pending = config.candidates.map(function (item) {
      return probe(item).then(function (ms) { return { item: item, ms: ms }; });
    });
    Promise.all(pending).then(function (results) {
      var reachable = results.filter(function (entry) { return entry.ms !== null; });
      reachable.sort(function (a, b) {
        if (a.ms !== b.ms) return a.ms - b.ms;
        return (b.item.priority || 0) - (a.item.priority || 0);
      });
      reachable.forEach(function (entry) { mark(entry.item, 'ok', entry.ms + ' ms'); });
      results.forEach(function (entry) { if (entry.ms === null) mark(entry.item, 'fail', '不可达'); });
      if (reachable.length === 0) {
        // A secure page cannot probe http LAN addresses (mixed content / Private
        // Network Access). Say so instead of blaming the network.
        var secure = location.protocol === 'https:';
        var triedLan = config.candidates.some(function (item) { return item.kind === 'lan'; });
        document.getElementById('hint').textContent = secure && triedLan
          ? '浏览器不允许 https 页面探测局域网地址；在家请用局域网二维码，或保持页面打开后再切网。'
          : '三条线路都不可达。确认手机与本机在同一网络，或重开一次二维码。';
        return;
      }
      best = reachable[0].item;
      mark(best, 'best', '已选中');
      done = true;
      var target = best.url.replace(/\/+$/, '') + '/__aura/claim?p=' + encodeURIComponent(config.pair);
      if (best.url === currentOrigin) target = '/__aura/claim?p=' + encodeURIComponent(config.pair);
      document.getElementById('hint').textContent = '正在连接 ' + best.label.replace(/^[^·]+· /, '') + '…';
      setTimeout(function () { location.replace(target); }, 120);
    });
  }
  decide();
  window.addEventListener('online', function () { if (!done) decide(); });
"#;

    let mut html = String::with_capacity(6000 + data.len() + items.len());
    html.push_str("<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">\n");
    html.push_str("<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n");
    html.push_str("<title>");
    html.push_str(&html_escape("AuraFolio 连接"));
    html.push_str("</title>\n<style>");
    html.push_str(CSS);
    html.push_str("</style></head><body><main>\n");
    html.push_str("<h1>正在选择最快的线路</h1>\n");
    html.push_str("<p>同一台手机，同一个二维码：局域网优先，其次 IPv6，最后公网隧道。</p>\n");
    html.push_str("<ul id=\"list\">");
    html.push_str(&items);
    html.push_str("</ul>\n");
    html.push_str("<div id=\"hint\">切换网络后如果页面停了，回到这个地址即可自动重选。</div>\n");
    html.push_str("</main>\n<script>\n(function () {\n  var config = ");
    html.push_str(&data);
    html.push_str(";\n");
    html.push_str(SCRIPT);
    html.push_str("})();\n</script></body></html>");
    html
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unread_write_failure_is_a_server_error_and_keeps_the_saved_set() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path().join("appdata");
        store::unread_apply(&app_data, &json!({ "mark": ["saved"] })).unwrap();
        std::fs::create_dir(app_data.join(".unread.json.bak")).unwrap();
        let state = HelperSnapshot {
            pairing: "pair".into(),
            upstream_port: 1,
            upstream_token: "token".into(),
            mode: "lan".into(),
            lan: Vec::new(),
            public_url: String::new(),
            home: dir.path().to_path_buf(),
            app_data: app_data.clone(),
            paired_at: Arc::new(AtomicU64::new(0)),
            last_request_at: Arc::new(AtomicU64::new(0)),
        };
        let mut request: Request = tiny_http::TestRequest::new()
            .with_method(tiny_http::Method::Post)
            .with_body(r#"{"mark":["not-persisted"]}"#)
            .into();
        let reply = serve_unread(&mut request, &state).unwrap();
        assert_eq!(reply.status, 500);
        let body: Value = serde_json::from_slice(&reply.body).unwrap();
        assert_eq!(body, json!({ "error": "unread store write failed" }));
        assert_eq!(
            store::unread_snapshot(&state.app_data)["unread"],
            json!(["saved"])
        );
    }

    #[test]
    fn cookie_cleaning_removes_domains_and_relaxes_samesite() {
        assert_eq!(
            clean_cookie_header("sid=abc; Path=/; Domain=.example.com; HttpOnly; SameSite=Strict"),
            "sid=abc; Path=/; HttpOnly; SameSite=Lax"
        );
        assert_eq!(
            clean_cookie_header("a=1; domain=example.com; samesite=strict"),
            "a=1; SameSite=Lax"
        );
        assert_eq!(clean_cookie_header("a=1;Domain=x;Path=/"), "a=1;Path=/");
    }

    #[test]
    fn browser_cookie_headers_dedupe_by_name_and_keep_first_position() {
        let cookies = browser_cookie_headers(&[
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
    fn smart_page_escapes_script_data_and_keeps_the_electron_template() {
        let page = smart_page(
            &[SmartCandidate {
                kind: "lan".into(),
                label: "局域网 · eth<0>".into(),
                url: "http://192.168.1.2:4444".into(),
                priority: 30,
            }],
            "0123456789abcdef0123456789abcdef0123",
        );
        assert!(page.contains("<title>AuraFolio 连接</title>"));
        assert!(page.contains("局域网 · eth&lt;0&gt;"));
        assert!(page.contains("\"pair\":\"0123456789abcdef0123456789abcdef0123\""));
        assert!(page.contains("/__aura/ping"));
        assert!(!page.contains("</script>\n"));
        assert!(page.contains("replace(/\\/+$/, '')"));
    }

    #[test]
    fn query_parsing_matches_url_search_params() {
        let query = Query::parse("p=a+b%2Fc&flag&empty=&p=second");
        assert_eq!(query.get("p"), Some("a b/c"));
        assert!(query.has("flag"));
        assert!(query.has("empty"));
        assert_eq!(query.get("missing"), None);
    }

    #[test]
    fn uuid_v4_shape() {
        let id = random_uuid_v4().unwrap();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert!(matches!(&id[19..20], "8" | "9" | "a" | "b"));
    }
}
