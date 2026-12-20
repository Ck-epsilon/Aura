//! The real, signed release channel for Folio Desktop.
//!
//! GitHub Releases serves the manifest and installer. Two measured third-party
//! GitHub acceleration endpoints are tried first, followed by the official
//! origin. A mirror is only a transport choice: `tauri-plugin-updater` still
//! compares signed versions and verifies the minisign signature with the
//! embedded public key before any bytes can become ready to install.
//!
//! This module owns that transport fallback and the observable state machine.
//! The interface can show which source actually answered and never installs
//! implicitly.

use reqwest::Url;
use semver::Version;
use serde::Serialize;
use serde_json::Value;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

pub const CHANNEL_NAME: &str = "GitHub Releases · folio-desktop-feed";
pub const FEED_URL: &str =
    "https://github.com/Ck-epsilon/Aura/releases/download/folio-desktop-feed/latest.json";
pub const RELEASE_URL: &str =
    "https://github.com/Ck-epsilon/Aura/releases/tag/folio-desktop-feed";
const RELEASE_ASSET_BASE: &str =
    "https://github.com/Ck-epsilon/Aura/releases/download/folio-desktop-feed/";
const MAX_MANIFEST_BYTES: usize = 2 * 1024 * 1024;
const MANIFEST_TIMEOUT: Duration = Duration::from_secs(12);
const MIRROR_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(60);
const OFFICIAL_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Clone, Copy, Debug)]
struct FeedRoute {
    #[allow(dead_code)] // Route identity is asserted in updater tests.
    id: &'static str,
    /// Shown only after this source actually supplied usable data.
    label: &'static str,
    /// `None` is the official GitHub origin. Prefixes are HTTPS origins with a
    /// trailing slash, followed by the complete official GitHub URL.
    proxy_prefix: Option<&'static str>,
}

/// Order is deliberate and based on this network's repeated whole-installer
/// probes (2026-12-19): gh-proxy.org was faster, gh-proxy.com also matched the
/// official SHA-256. These are third-party community proxies, not GitHub
/// infrastructure or verified companies. The origin is always the last resort.
const FEED_ROUTES: &[FeedRoute] = &[
    FeedRoute {
        id: "gh-proxy-org",
        label: "gh-proxy.org · 第三方加速节点",
        proxy_prefix: Some("https://gh-proxy.org/"),
    },
    FeedRoute {
        id: "gh-proxy-com",
        label: "gh-proxy.com · 第三方加速节点",
        proxy_prefix: Some("https://gh-proxy.com/"),
    },
    FeedRoute {
        id: "github-official",
        label: "GitHub Releases · 官方源",
        proxy_prefix: None,
    },
];

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableUpdate {
    pub version: String,
    pub notes: String,
    pub date: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateError {
    /// check | download | install
    pub stage: String,
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateView {
    /// idle | checking | up_to_date | available | downloading | ready | installing | error
    pub phase: String,
    pub current_version: String,
    pub channel: String,
    pub feed_url: String,
    pub release_url: String,
    /// The source that actually supplied the selected manifest (or every
    /// reachable manifest, for an up-to-date result). Never a promise that all
    /// configured mirrors were reachable.
    pub feed_source: Option<String>,
    /// The source that actually supplied installer bytes which passed the
    /// updater's signature check. Cleared for each new download attempt.
    pub download_source: Option<String>,
    pub available: Option<AvailableUpdate>,
    pub progress: DownloadProgress,
    pub checked_at: Option<String>,
    pub error: Option<UpdateError>,
    /// Signature/version binding is performed by the updater crate. The flag is
    /// only set after `download` returns verified bytes.
    pub signature_verified: bool,
}

struct Inner {
    view: UpdateView,
    /// Kept in memory until the person explicitly presses install. It is never
    /// written next to user data or automatically executed.
    pending: Option<Update>,
    bytes: Option<Vec<u8>>,
}

pub struct UpdateManager {
    inner: Mutex<Inner>,
}

impl UpdateManager {
    pub fn new(current_version: String) -> Self {
        Self {
            inner: Mutex::new(Inner {
                view: UpdateView {
                    phase: "idle".into(),
                    current_version,
                    channel: CHANNEL_NAME.into(),
                    feed_url: FEED_URL.into(),
                    release_url: RELEASE_URL.into(),
                    feed_source: None,
                    download_source: None,
                    available: None,
                    progress: DownloadProgress::default(),
                    checked_at: None,
                    error: None,
                    signature_verified: false,
                },
                pending: None,
                bytes: None,
            }),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        // A panic while mutating presentation state must not permanently brick
        // the updater. Pending bytes and phases are simple owned values.
        self.inner.lock().unwrap_or_else(|poison| poison.into_inner())
    }

    fn snapshot(&self) -> UpdateView {
        self.lock().view.clone()
    }
}

fn utc_now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn fail(manager: &UpdateManager, stage: &str, code: &str, prefix: &str, error: impl std::fmt::Display) -> UpdateView {
    let mut inner = manager.lock();
    inner.view.phase = "error".into();
    inner.view.checked_at = Some(utc_now());
    inner.view.error = Some(UpdateError {
        stage: stage.into(),
        code: code.into(),
        message: format!("{prefix}：{error}"),
        retryable: true,
    });
    inner.view.clone()
}

fn manifest_url(route: &FeedRoute) -> String {
    match route.proxy_prefix {
        Some(prefix) => format!("{prefix}{FEED_URL}"),
        None => FEED_URL.to_string(),
    }
}

/// The updater plugin enables reqwest's shared `rustls-no-provider` feature,
/// so direct manifest requests must install the same ring provider it uses.
/// Idempotent: another part of the process may already have installed one.
#[allow(deprecated)] // Match the ring provider used by the pinned updater plugin; no new TLS stack.
fn ensure_tls_provider() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

/// Installer URLs are derived locally from the validated version, never copied
/// from the (unsigned) manifest. A mirror can therefore choose which transport
/// carries a package, but cannot redirect the updater to arbitrary content.
fn download_url_for(route: &FeedRoute, version: &str) -> Result<Url, String> {
    let parsed = Version::parse(version).map_err(|error| format!("更新版本号无效：{error}"))?;
    let asset = format!("Folio_{parsed}_x64-setup.exe");
    let official = format!("{RELEASE_ASSET_BASE}{asset}");
    let target = match route.proxy_prefix {
        Some(prefix) => format!("{prefix}{official}"),
        None => official,
    };
    let url = Url::parse(&target).map_err(|error| format!("更新包地址无效：{error}"))?;
    if url.scheme() != "https" {
        return Err("拒绝非 HTTPS 的更新包地址".into());
    }
    Ok(url)
}

/// Fetch one manifest with strict size/type checks. A 200 response is not
/// enough: stale mirrors and parked domains have returned HTML or plain text.
/// JSON only becomes an update after `Updater::restore_update` validates it.
async fn fetch_manifest_json(client: &reqwest::Client, url: &str) -> Result<Value, String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|error| format!("网络错误：{error}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("HTTP {status}"));
    }
    if let Some(kind) = response.headers().get(reqwest::header::CONTENT_TYPE).and_then(|value| value.to_str().ok()) {
        if kind.to_ascii_lowercase().contains("text/html") {
            return Err("返回了网页，不是更新清单".into());
        }
    }
    if response.content_length().is_some_and(|length| length > MAX_MANIFEST_BYTES as u64) {
        return Err("更新清单超过大小上限".into());
    }
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| format!("读取更新清单失败：{error}"))? {
        if bytes.len().saturating_add(chunk.len()) > MAX_MANIFEST_BYTES {
            return Err("更新清单超过大小上限".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return Err("更新清单为空".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| format!("返回内容不是有效的 JSON 更新清单（{} 字节）", bytes.len()))
}

#[tauri::command]
pub fn update_status(manager: tauri::State<'_, UpdateManager>) -> UpdateView {
    manager.snapshot()
}

/// Checks the feed. `automatic` is only a label reported to the interface:
/// an automatic check never downloads or installs anything. Checks are
/// coalesced while another check/download/install is in flight.
#[tauri::command(rename_all = "camelCase")]
pub async fn update_check(app: AppHandle, automatic: bool) -> UpdateView {
    let manager = app.state::<UpdateManager>();
    {
        let mut inner = manager.lock();
        if matches!(inner.view.phase.as_str(), "checking" | "downloading" | "installing") {
            return inner.view.clone();
        }
        inner.view.phase = "checking".into();
        inner.view.error = None;
        inner.view.available = None;
        inner.view.progress = DownloadProgress::default();
        inner.view.signature_verified = false;
        inner.view.checked_at = None;
        inner.view.feed_source = None;
        inner.view.download_source = None;
        inner.pending = None;
        inner.bytes = None;
    }

    let checked = async {
        ensure_tls_provider();
        let updater = app
            .updater_builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|error| format!("{error}"))?;
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(MANIFEST_TIMEOUT)
            .user_agent(format!("Folio-Desktop/{} update-check", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|error| format!("无法创建更新检查连接：{error}"))?;
        let mut failures: Vec<String> = Vec::new();
        let mut reachable_current: Option<String> = None;

        // A valid newer manifest may be used immediately. A valid
        // "not newer" manifest is not enough on its own: several mirrors are
        // cached with a short TTL, so continue to later routes (including the
        // official origin) before reporting that everything is current.
        for route in FEED_ROUTES {
            let url = manifest_url(route);
            let raw = match fetch_manifest_json(&client, &url).await {
                Ok(value) => value,
                Err(error) => {
                    failures.push(format!("{}：{error}", route.label));
                    continue;
                }
            };
            match updater.restore_update(raw) {
                Ok(Some(mut update)) => {
                    update.timeout = Some(if route.proxy_prefix.is_some() {
                        MIRROR_DOWNLOAD_TIMEOUT
                    } else {
                        OFFICIAL_DOWNLOAD_TIMEOUT
                    });
                    return Ok((Some(update), route.label.to_string()));
                }
                Ok(None) => {
                    if reachable_current.is_none() {
                        reachable_current = Some(route.label.to_string());
                    }
                }
                Err(error) => failures.push(format!("{}：清单不适用于本机更新（{error}）", route.label)),
            }
        }
        if let Some(source) = reachable_current {
            return Ok((None, source));
        }
        Err(format!("所有更新源都未返回可用清单。{}", failures.join("；")))
    }
    .await;

    match checked {
        Ok((Some(update), source)) => {
            let available = AvailableUpdate {
                version: update.version.clone(),
                notes: update.body.clone().unwrap_or_default(),
                date: update.date.map(|date| date.to_string()),
            };
            let mut inner = manager.lock();
            inner.pending = Some(update);
            inner.view.available = Some(available);
            inner.view.phase = "available".into();
            inner.view.feed_source = Some(source);
            inner.view.checked_at = Some(utc_now());
            inner.view.error = None;
            inner.view.clone()
        }
        Ok((None, source)) => {
            let mut inner = manager.lock();
            inner.view.phase = "up_to_date".into();
            inner.view.feed_source = Some(source);
            inner.view.checked_at = Some(utc_now());
            inner.view.error = None;
            inner.view.clone()
        }
        Err(error) => fail(
            &manager,
            "check",
            "UPDATE_CHECK_FAILED",
            if automatic { "自动检查未完成" } else { "无法连接更新源" },
            error,
        ),
    }
}

/// Downloads and verifies an available installer into memory. It never starts
/// an installer; only `update_install` does that after a separate explicit click.
#[tauri::command]
pub async fn update_download(app: AppHandle) -> UpdateView {
    ensure_tls_provider();
    let manager = app.state::<UpdateManager>();
    let pending = {
        let mut inner = manager.lock();
        let allowed = inner.pending.is_some()
            && inner.bytes.is_none()
            && (inner.view.phase == "available"
                || (inner.view.phase == "error"
                    && inner.view.error.as_ref().map(|e| e.stage.as_str()) == Some("download")));
        if !allowed {
            return inner.view.clone();
        }
        inner.view.phase = "downloading".into();
        inner.view.error = None;
        inner.view.progress = DownloadProgress::default();
        inner.view.signature_verified = false;
        inner.view.download_source = None;
        inner.pending.clone().expect("checked above")
    };

    let mut failures: Vec<String> = Vec::new();
    let mut verified: Option<(Vec<u8>, &'static str)> = None;
    for route in FEED_ROUTES {
        let mut candidate = pending.clone();
        let url = match download_url_for(route, &candidate.version) {
            Ok(url) => url,
            Err(error) => {
                failures.push(format!("{}：{error}", route.label));
                continue;
            }
        };
        candidate.download_url = url;
        candidate.timeout = Some(if route.proxy_prefix.is_some() {
            MIRROR_DOWNLOAD_TIMEOUT
        } else {
            OFFICIAL_DOWNLOAD_TIMEOUT
        });
        // A failed mirror may have delivered bytes that look like progress but
        // did not pass verification. Never add those bytes to a retry.
        {
            let mut inner = manager.lock();
            inner.view.progress = DownloadProgress::default();
            inner.view.signature_verified = false;
            inner.view.download_source = None;
        }
        let result = candidate
            .download(
                |chunk_len, content_length| {
                    let mut inner = manager.lock();
                    if inner.view.phase != "downloading" {
                        return;
                    }
                    inner.view.progress.downloaded =
                        inner.view.progress.downloaded.saturating_add(chunk_len as u64);
                    inner.view.progress.total = content_length;
                    inner.view.progress.percent = content_length.filter(|total| *total > 0).map(|total| {
                        (((inner.view.progress.downloaded.min(total)) * 100) / total).min(100) as u8
                    });
                },
                || {},
            )
            .await;
        match result {
            // `Update::download` returns bytes only after its signature/version
            // verification against the embedded public key has succeeded.
            Ok(bytes) => {
                verified = Some((bytes, route.label));
                break;
            }
            Err(error) => failures.push(format!("{}：{error}", route.label)),
        }
    }

    match verified {
        Some((bytes, source)) => {
            let mut inner = manager.lock();
            let length = bytes.len() as u64;
            inner.bytes = Some(bytes);
            inner.view.progress = DownloadProgress {
                downloaded: length,
                total: Some(length),
                percent: Some(100),
            };
            inner.view.signature_verified = true;
            inner.view.download_source = Some(source.to_string());
            inner.view.phase = "ready".into();
            inner.view.error = None;
            inner.view.clone()
        }
        None => fail(
            &manager,
            "download",
            "UPDATE_DOWNLOAD_FAILED",
            "已尝试镜像与官方源，更新包仍未通过下载或签名校验（未安装任何内容）",
            failures.join("；"),
        ),
    }
}

/// Launches the signed NSIS updater after an explicit click. On Windows a
/// successful launch exits this process; Tauri's `/UPDATE /R` arguments let the
/// installer restart the new version with Folio's original launch arguments.
#[tauri::command]
pub fn update_install(app: AppHandle) -> UpdateView {
    let manager = app.state::<UpdateManager>();
    let (update, bytes) = {
        let mut inner = manager.lock();
        if inner.view.phase != "ready" || !inner.view.signature_verified {
            return inner.view.clone();
        }
        let Some(update) = inner.pending.clone() else {
            return inner.view.clone();
        };
        let Some(bytes) = inner.bytes.take() else {
            return inner.view.clone();
        };
        inner.view.phase = "installing".into();
        inner.view.error = None;
        (update, bytes)
    };

    match update.install(&bytes) {
        Ok(()) => manager.snapshot(),
        Err(error) => {
            let mut inner = manager.lock();
            inner.bytes = Some(bytes);
            drop(inner);
            fail(
                &manager,
                "install",
                "UPDATE_INSTALL_FAILED",
                "无法启动更新安装程序",
                error,
            )
        }
    }
}

/// Small tests for the observable state invariants that do not need a window
/// or network. Real check/download/signature/install/restart is exercised by
/// the acceptance topology against the public GitHub feed.
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fresh_manager_is_idle_and_never_claims_verification() {
        let manager = UpdateManager::new("0.1.0".into());
        let view = manager.snapshot();
        assert_eq!(view.phase, "idle");
        assert_eq!(view.current_version, "0.1.0");
        assert!(!view.signature_verified);
        assert!(view.error.is_none());
        assert!(view.feed_url.starts_with("https://github.com/Ck-epsilon/Aura/releases/"));
        assert!(view.feed_source.is_none());
        assert!(view.download_source.is_none());
    }

    #[test]
    fn install_refuses_when_nothing_was_downloaded() {
        // State is public only through the manager; reproduce the guard used
        // by update_install without needing a running Tauri application.
        let manager = UpdateManager::new("0.1.0".into());
        let inner = manager.lock();
        assert!(inner.pending.is_none());
        assert!(inner.bytes.is_none());
        assert!(inner.view.phase != "ready");
        assert!(!inner.view.signature_verified);
    }

    #[test]
    fn error_record_keeps_a_recoverable_stage() {
        let manager = UpdateManager::new("0.1.0".into());
        let view = fail(&manager, "check", "UPDATE_CHECK_FAILED", "测试", "network unavailable");
        assert_eq!(view.phase, "error");
        let error = view.error.expect("error must be visible");
        assert_eq!(error.stage, "check");
        assert!(error.retryable);
        assert!(error.message.contains("network unavailable"));
        assert!(!view.signature_verified);
    }

    #[test]
    fn mirrors_are_first_and_the_official_origin_is_always_the_last_fallback() {
        assert_eq!(FEED_ROUTES.len(), 3);
        assert_eq!(FEED_ROUTES.last().unwrap().id, "github-official");
        assert!(FEED_ROUTES[..2].iter().all(|route| route.proxy_prefix.is_some()));
        for route in FEED_ROUTES {
            let url = Url::parse(&manifest_url(route)).unwrap();
            assert_eq!(url.scheme(), "https");
            assert!(manifest_url(route).ends_with(FEED_URL));
            assert!(!route.label.contains("官方") || route.id == "github-official");
            assert!(!route.label.contains("公司"), "do not claim verified company ownership");
        }
        assert_eq!(manifest_url(&FEED_ROUTES[0]), format!("https://gh-proxy.org/{FEED_URL}"));
        assert_eq!(manifest_url(&FEED_ROUTES[2]), FEED_URL);
    }

    #[test]
    fn installer_url_is_derived_from_signed_version_not_from_mirror_manifest_json() {
        // The malicious-looking field is intentionally irrelevant to our URL
        // builder: only the version parsed by updater::restore_update is used.
        let _hostile_manifest = serde_json::json!({
            "version": "0.1.4",
            "platforms": {"windows-x86_64": {
                "url": "https://attacker.invalid/payload.exe",
                "signature": "not-trusted-here"
            }}
        });
        let official = download_url_for(&FEED_ROUTES[2], "0.1.4").unwrap();
        assert_eq!(
            official.as_str(),
            "https://github.com/Ck-epsilon/Aura/releases/download/folio-desktop-feed/Folio_0.1.4_x64-setup.exe"
        );
        let mirrored = download_url_for(&FEED_ROUTES[1], "0.1.4").unwrap();
        assert_eq!(mirrored.origin().ascii_serialization(), "https://gh-proxy.com");
        assert!(mirrored.as_str().ends_with("/Folio_0.1.4_x64-setup.exe"));
        assert!(!mirrored.as_str().contains("attacker.invalid"));
        assert!(download_url_for(&FEED_ROUTES[2], "../payload").is_err());
        assert!(download_url_for(&FEED_ROUTES[2], "0.1.4-rc.1").unwrap().as_str().ends_with("Folio_0.1.4-rc.1_x64-setup.exe"));
    }

    fn spawn_http(response_body: &'static str, content_type: &'static str, status: &'static str) -> (String, std::thread::JoinHandle<()>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut request = [0_u8; 2048];
            let _ = stream.read(&mut request);
            let headers = format!(
                "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                response_body.len()
            );
            stream.write_all(headers.as_bytes()).unwrap();
            stream.write_all(response_body.as_bytes()).unwrap();
            stream.flush().unwrap();
        });
        (format!("http://{address}/latest.json"), handle)
    }

    #[test]
    fn an_html_200_is_rejected_then_a_real_json_manifest_is_accepted_from_the_next_endpoint() {
        ensure_tls_provider();
        let (html_url, html_server) = spawn_http(
            "<!doctype html><title>Cloudflare Registrar</title>",
            "text/html; charset=utf-8",
            "200 OK",
        );
        let manifest = r#"{"version":"0.1.4","notes":"signed release","pub_date":"2026-12-19T00:00:00Z","platforms":{}}"#;
        let (json_url, json_server) = spawn_http(manifest, "application/octet-stream", "200 OK");
        let client = reqwest::Client::builder().timeout(Duration::from_secs(3)).build().unwrap();

        let (html, json) = tauri::async_runtime::block_on(async {
            let html = fetch_manifest_json(&client, &html_url).await;
            let json = fetch_manifest_json(&client, &json_url).await;
            (html, json)
        });
        html_server.join().unwrap();
        json_server.join().unwrap();
        assert!(html.unwrap_err().contains("网页"));
        let json = json.unwrap();
        assert_eq!(json["version"], "0.1.4");
        assert_eq!(json["notes"], "signed release");
    }

    #[test]
    fn non_success_and_non_json_200_responses_are_reported_as_errors_not_updates() {
        ensure_tls_provider();
        let (missing_url, missing_server) = spawn_http("missing", "text/plain", "404 Not Found");
        let (text_url, text_server) = spawn_http("not an update", "text/plain", "200 OK");
        let client = reqwest::Client::builder().timeout(Duration::from_secs(3)).build().unwrap();
        let (missing, text) = tauri::async_runtime::block_on(async {
            let missing = fetch_manifest_json(&client, &missing_url).await;
            let text = fetch_manifest_json(&client, &text_url).await;
            (missing, text)
        });
        missing_server.join().unwrap();
        text_server.join().unwrap();
        assert!(missing.unwrap_err().contains("404"));
        assert!(text.unwrap_err().contains("不是有效的 JSON"));
    }
}
