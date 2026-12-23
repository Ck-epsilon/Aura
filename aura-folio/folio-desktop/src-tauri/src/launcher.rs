//! Folio desktop supervisor.
//!
//! The official `dsh web` process remains the only owner of chats, tools,
//! permissions, plugins and sessions. This module only checks prerequisites,
//! lets the official CLI link the bundled Folio packages, starts *one* Host it
//! owns, and hands its printed loopback URL to the WebView. A Host that was
//! already running is never killed or modified.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};
use url::Url;

use crate::bridge::Bridge;
use crate::owned_process::OwnedChild;
use crate::remote::RemoteService;
use crate::{bootstrap, dsh_setup, host};

pub const WINDOW: &str = "main";
const HOST_START_TIMEOUT: Duration = Duration::from_secs(90);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LauncherView {
    pub phase: String,
    pub title: String,
    pub detail: String,
    pub dsh_version: Option<String>,
    pub home: Option<String>,
    pub profile: String,
    pub port: Option<u16>,
    pub plugin_count: usize,
    pub can_retry: bool,
    pub existing_host: bool,
    pub shell_version: String,
}

impl LauncherView {
    fn new() -> Self {
        Self {
            phase: "checking".into(),
            title: "正在检查运行环境".into(),
            detail: "正在确认官方 DSH 与随包的 Folio 增强…".into(),
            dsh_version: None,
            home: None,
            profile: bootstrap::PROFILE.into(),
            port: None,
            plugin_count: 0,
            can_retry: false,
            existing_host: false,
            shell_version: env!("CARGO_PKG_VERSION").into(),
        }
    }
}

struct HostProcess {
    child: OwnedChild,
}

struct Inner {
    generation: u64,
    view: LauncherView,
    host: Option<HostProcess>,
    splash_url: Option<Url>,
    exiting: bool,
}

pub struct Launcher {
    app: AppHandle,
    inner: Mutex<Inner>,
    host_origin: Arc<Mutex<Option<String>>>,
    app_data: PathBuf,
    resource_dir: PathBuf,
    home: PathBuf,
    remote: RemoteService,
}

impl Launcher {
    pub fn new(
        app: AppHandle,
        bridge: &Bridge,
        app_data: PathBuf,
        resource_dir: PathBuf,
        home: PathBuf,
        remote: RemoteService,
    ) -> Self {
        let host_origin = bridge.origin_handle();
        Self {
            app,
            inner: Mutex::new(Inner {
                generation: 0,
                view: LauncherView::new(),
                host: None,
                splash_url: None,
                exiting: false,
            }),
            host_origin,
            app_data,
            resource_dir,
            home,
            remote,
        }
    }

    pub fn view(&self) -> LauncherView {
        self.inner.lock().unwrap().view.clone()
    }

    pub fn set_home(&self, view: &mut LauncherView) {
        view.home = Some(self.home.to_string_lossy().to_string());
    }

    fn update(&self, generation: u64, change: impl FnOnce(&mut LauncherView)) -> bool {
        let mut inner = self.inner.lock().unwrap();
        if inner.generation != generation || inner.exiting {
            return false;
        }
        change(&mut inner.view);
        true
    }

    fn fail(&self, generation: u64, title: &str, detail: impl Into<String>) {
        // A failed CLI command can echo several hundred characters of command
        // line. Keep the actionable error visible without letting a giant
        // paragraph push the Retry control off the small startup card.
        let detail = detail.into();
        let detail = if detail.chars().count() > 1800 {
            format!("{}…", detail.chars().take(1800).collect::<String>())
        } else {
            detail
        };
        let changed = self.update(generation, |view| {
            view.phase = "error".into();
            view.title = title.into();
            view.detail = detail;
            view.can_retry = true;
            view.existing_host = false;
            view.port = None;
        });
        if changed {
            let detail = self.view().detail;
            crate::log(&format!("launch stopped: {title}: {detail}"));
            self.return_to_shell();
        }
    }

    fn return_to_shell(&self) {
        let target = self.inner.lock().unwrap().splash_url.clone();
        let Some(target) = target else { return };
        let handle = self.app.clone();
        let _ = self.app.run_on_main_thread(move || {
            if let Some(window) = handle.get_webview_window(WINDOW) {
                if let Err(err) = window.navigate(target) {
                    crate::log(&format!("could not return to Folio shell: {err}"));
                }
            }
        });
    }

    pub fn start(self: &Arc<Self>) {
        let generation = {
            let mut inner = self.inner.lock().unwrap();
            if inner.exiting || inner.host.is_some() {
                return;
            }
            inner.generation = inner.generation.wrapping_add(1);
            let mut view = LauncherView::new();
            self.set_home(&mut view);
            inner.view = view;
            inner.generation
        };
        *self.host_origin.lock().unwrap() = None;
        let launcher = self.clone();
        thread::spawn(move || launcher.run(generation));
    }

    fn run(self: Arc<Self>, generation: u64) {
        crate::log(&format!(
            "starting Folio {} launch {generation}",
            env!("CARGO_PKG_VERSION")
        ));

        // Check before touching any profile byte. Discovery failure is not
        // permission to start a competing Host.
        if !crate::test_harness::allow_parallel_host() {
            match host::try_find_hosts() {
                Ok(ports) if !ports.is_empty() => {
                    let port = ports[0];
                    if self.update(generation, |view| {
                        view.phase = "existingHost".into();
                        view.title = "已有官方 DSH 在运行".into();
                        view.detail = "Folio 没有接管、修改或重启这个 Host。它可能没有加载本次增强；请先使用原来的官方入口，关闭后再重试。".into();
                        view.can_retry = true;
                        view.existing_host = true;
                        view.port = Some(port);
                    }) {
                        crate::log(&format!("existing official Host on loopback port {port}; no profile or process touched"));
                    }
                    return;
                }
                Ok(_) => {}
                Err(err) => {
                    self.fail(
                        generation,
                        "无法确认当前 DSH 状态",
                        format!(
                            "为避免干扰正在使用的会话，Folio 没有修改配置或启动第二个 Host。{err}"
                        ),
                    );
                    return;
                }
            }
        } else {
            crate::log("test isolation override active: concurrent Host discovery skipped");
        }

        // Host discovery above found no running Host. Retire only references
        // created by our own earlier payload before the official CLI links the
        // current packages. Any backup failure aborts before profile mutation.
        match crate::profile_migration::migrate_retired_profile_entries(&self.home, &self.app_data)
        {
            Ok(report)
                if !report.removed_dependencies.is_empty()
                    || !report.removed_selections.is_empty()
                    || !report.removed_links.is_empty() =>
            {
                crate::log(&format!(
                    "profile migration: removed {} retired dependencies, {} selections, {} links; {} items need attention",
                    report.removed_dependencies.len(),
                    report.removed_selections.len(),
                    report.removed_links.len(),
                    report.skipped.len()
                ));
            }
            Ok(report) => {
                for skipped in report.skipped {
                    crate::log(&format!("profile migration: {skipped}"));
                }
            }
            Err(error) => {
                self.fail(generation, "无法安全清理旧的 Folio 插件引用", error);
                return;
            }
        }

        if !self.update(generation, |view| {
            view.phase = "preparing".into();
            view.title = "正在准备 Folio 增强".into();
            view.detail = "通过官方 DSH 插件机制核对并链接 Folio 的界面与工具。".into();
        }) {
            return;
        }

        let Some(packages_dir) = bootstrap::resolve_packages_dir(&self.resource_dir) else {
            self.fail(
                generation,
                "Folio 资源不完整",
                "找不到随包的官方 DSH 插件目录。请重新安装 Folio，或从完整仓库运行开发版。",
            );
            return;
        };
        let expected_version = env!("CARGO_PKG_VERSION");
        let compatibility = dsh_setup::classify(
            &dsh_setup::probe(&self.home),
            &match dsh_setup::support_range(&packages_dir) {
                Ok(range) => range,
                Err(err) => {
                    self.fail(generation, "Folio 插件清单不可读", err);
                    return;
                }
            },
        );
        let version = match compatibility {
            Ok(dsh_setup::Compatibility::Supported(version)) => version,
            Ok(dsh_setup::Compatibility::Unsupported(version)) => {
                self.fail(
                    generation,
                    "当前官方 DSH 版本不兼容",
                    format!("检测到 {version}；这包 Folio 需要官方 DSH >=0.3.0-rc.1 <0.4.0。Folio 没有改动安装或已有 Host。"),
                );
                return;
            }
            Ok(dsh_setup::Compatibility::Missing) => {
                self.fail(generation, "没有找到官方 DSH", "请先在当前 Windows 用户下安装兼容的官方 DSH（>=0.3.0-rc.1 <0.4.0），并确认终端中的 dsh 可用，然后重试。");
                return;
            }
            Ok(dsh_setup::Compatibility::Broken(detail)) => {
                self.fail(
                    generation,
                    "官方 DSH 无法正常运行",
                    format!("dsh --version 检查失败：{detail}"),
                );
                return;
            }
            Err(err) => {
                self.fail(generation, "无法读取兼容范围", err);
                return;
            }
        };
        let version = version.to_string();
        if !self.update(generation, |view| view.dsh_version = Some(version.clone())) {
            return;
        }

        let report = match bootstrap::bootstrap(&self.home, &packages_dir, expected_version, &[]) {
            Ok(report) => report,
            Err(err) => {
                self.fail(
                    generation,
                    "Folio 插件没有准备好",
                    format!(
                        "官方 DSH 的插件命令未能完成（{}）：{}。未启动 Host。",
                        err.step, err.detail
                    ),
                );
                return;
            }
        };
        crate::log(&format!(
            "official profile ready: {} linked entries, {} created",
            report.linked.len(),
            report.created_profile
        ));
        if !self.update(generation, |view| {
            view.phase = "starting".into();
            view.title = "正在启动官方 DSH Host".into();
            view.detail = "由官方 Host 加载官方界面、Folio 增强和当前会话。".into();
            view.plugin_count = report.package_count;
            view.home = Some(report.home.to_string_lossy().to_string());
        }) {
            return;
        }

        // A Host may have appeared while the official CLI was linking. Never
        // start a second one in normal mode.
        if !crate::test_harness::allow_parallel_host() {
            match host::try_find_hosts() {
                Ok(ports) if ports.is_empty() => {}
                Ok(ports) => {
                    self.fail(
                        generation,
                        "官方 Host 刚刚被另一个入口启动",
                        format!(
                            "检测到本机 loopback 端口 {}，Folio 没有启动第二个 Host。",
                            ports[0]
                        ),
                    );
                    return;
                }
                Err(err) => {
                    self.fail(generation, "无法再次确认 Host 状态", err);
                    return;
                }
            }
        }

        self.spawn_host(generation);
    }

    fn spawn_host(self: &Arc<Self>, generation: u64) {
        // Fence any older phone session before this generation's Host starts.
        // The saved phone-access preference is kept; this only closes a live
        // session attached to the previous Host.
        self.remote.on_host_launch(generation);
        let mut command = Command::new("cmd");
        command
            .arg("/C")
            .arg("dsh")
            .args([
                "--profile",
                bootstrap::PROFILE,
                "--host",
                "127.0.0.1",
                "--port",
                "0",
                "--no-open",
            ])
            .env("DSH_HOME", &self.home)
            .env_remove("DSH_PROFILE_DIR")
            .env_remove("DSH_WEB_URL")
            .env_remove("DSH_SESSION_ID")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // Reserve the host slot before spawning, while holding the same lock
        // used by shutdown and updater handoff. A stop either wins the lock
        // first (so no child is created) or finds the new process in
        // `inner.host` and stops its whole tree. Checking after a separate
        // spawn leaves a window in which killing only cmd.exe orphans dsh.
        let stdout;
        let stderr;
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.generation != generation || inner.exiting {
                return;
            }
            let mut child = match OwnedChild::spawn(&mut command, crate::CREATE_NO_WINDOW) {
                Ok(child) => child,
                Err(err) => {
                    drop(inner);
                    self.fail(
                        generation,
                        "官方 DSH 未能启动",
                        format!("无法创建官方 DSH 进程：{err}"),
                    );
                    return;
                }
            };
            stdout = child.stdout.take().expect("piped stdout");
            stderr = child.stderr.take().expect("piped stderr");
            inner.host = Some(HostProcess { child });
        }
        crate::log("spawned launcher-owned official dsh web host");

        let (tx, rx) = mpsc::channel::<Result<Url, String>>();
        thread::spawn(move || {
            let mut lines = BufReader::new(stdout).lines();
            while let Some(Ok(line)) = lines.next() {
                if let Some(raw) = line.trim().strip_prefix("dsh web: ") {
                    let parsed = raw.trim().parse::<Url>();
                    let result = match parsed {
                        Ok(url) if is_loopback_http(&url) => Ok(url),
                        Ok(_) => Err("官方 Host 没有返回本机 loopback 地址".into()),
                        Err(err) => Err(format!("官方 Host 打印的地址无法解析：{err}")),
                    };
                    let _ = tx.send(result);
                    break;
                }
            }
            // Keep the pipe open and drain without logging: later lines can
            // contain startup material and the Host must not hit a broken pipe.
            for _ in lines.map_while(Result::ok) {}
        });
        let log_dir = self.app_data.join("logs");
        thread::spawn(move || {
            let mut recent: VecDeque<String> = VecDeque::with_capacity(12);
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let clean = redact_host_output(&line);
                if clean.is_empty() {
                    continue;
                }
                if recent.len() == 12 {
                    recent.pop_front();
                }
                recent.push_back(clean.chars().take(400).collect());
            }
            // Write the final sanitized lines only after the pipe closes. This
            // keeps routine Host stderr off the UI's startup hot path while
            // retaining the failure tail for diagnosis.
            if !recent.is_empty() {
                let _ = std::fs::create_dir_all(&log_dir);
                let text: Vec<String> = recent.into_iter().collect();
                let _ = std::fs::write(log_dir.join("host-stderr.log"), text.join("\n"));
            }
        });

        let deadline = std::time::Instant::now() + HOST_START_TIMEOUT;
        let received = loop {
            if !self.update(generation, |_| {}) {
                self.stop_owned_for(generation);
                return;
            }
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                break Err(
                    "等待官方 Host 报告启动地址超过 90 秒。已停止本启动器拥有的进程。".into(),
                );
            }
            match rx.recv_timeout(remaining.min(Duration::from_millis(200))) {
                Ok(result) => break result,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => break Err(
                    "官方 Host 在报告启动地址前已退出。请查看 Folio 日志或重新打开官方 DSH 检查。"
                        .into(),
                ),
            }
        };
        let url = match received {
            Ok(url) => url,
            Err(err) => {
                self.stop_owned_for(generation);
                self.fail(generation, "官方 Host 未能就绪", err);
                return;
            }
        };

        let origin = url.origin().ascii_serialization();
        let port = url.port_or_known_default().unwrap_or(0);
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.generation != generation || inner.exiting || inner.host.is_none() {
                drop(inner);
                self.stop_owned_for(generation);
                return;
            }
            *self.host_origin.lock().unwrap() = Some(origin.clone());
            if let Some((port, token)) = loopback_host_endpoint(&url) {
                self.remote.set_host(port, token, generation);
            } else {
                crate::log(
                    "official Host URL did not include a usable loopback phone-remote endpoint",
                );
            }
            inner.view.phase = "ready".into();
            inner.view.title = "官方 DSH 已就绪".into();
            inner.view.detail = "正在进入官方界面；Folio 的增强由同一个 Host 加载。".into();
            inner.view.port = Some(port);
            inner.view.can_retry = false;
        }
        crate::log(&format!(
            "official Host reported ready on loopback port {port}; opening official UI"
        ));

        let handle = self.app.clone();
        let target = url.clone();
        let app = self.clone();
        let _ = self.app.run_on_main_thread(move || {
            if !app.update(generation, |_| {}) {
                return;
            }
            if app.host_origin.lock().unwrap().as_deref() != Some(origin.as_str()) {
                return;
            }
            let Some(window) = handle.get_webview_window(WINDOW) else {
                return;
            };
            if let Err(err) = window.navigate(target) {
                drop(window);
                app.fail(
                    generation,
                    "无法打开官方界面",
                    format!("官方 Host 已启动，但 WebView 导航失败：{err}"),
                );
            }
        });
        // Let the page load first so its phone-remote panel reports the resumed
        // session instead of an idle flash. The service re-checks preference
        // and generation before starting anything.
        let auto_remote = self.remote.clone();
        let auto_app = self.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(1500));
            if auto_app.owns_generation(generation) {
                auto_remote.auto_resume();
            }
        });
        self.monitor(generation);
    }

    fn monitor(self: &Arc<Self>, generation: u64) {
        loop {
            thread::sleep(Duration::from_millis(250));
            let status = {
                let mut inner = self.inner.lock().unwrap();
                if inner.generation != generation || inner.exiting {
                    return;
                }
                let Some(host) = inner.host.as_mut() else {
                    return;
                };
                match host.child.try_wait() {
                    Ok(Some(status)) => {
                        inner.host = None;
                        Some(Ok(status.code()))
                    }
                    Ok(None) => None,
                    Err(err) => {
                        inner.host = None;
                        Some(Err(err.to_string()))
                    }
                }
            };
            let Some(status) = status else { continue };
            *self.host_origin.lock().unwrap() = None;
            self.remote.on_host_stopped_for(generation, "host restart");
            let detail = match status {
                Ok(Some(code)) => format!("Folio 启动的官方 Host 已退出（退出码 {code}）。当前会话窗口已断开；重新打开 Folio 会再次启动自己拥有的 Host。"),
                Ok(None) => "Folio 启动的官方 Host 已退出。重新打开 Folio 会再次启动自己拥有的 Host。".into(),
                Err(err) => format!("无法读取官方 Host 的进程状态：{err}"),
            };
            self.fail(generation, "官方 Host 已停止", detail);
            return;
        }
    }

    /// Take the owned Host. A generation-scoped stop is only a cleanup for
    /// that launch: a delayed waiter from an older generation must never take
    /// or kill a replacement launched by updater rollback or Retry.
    fn take_owned(&self, only_generation: Option<u64>) -> Option<HostProcess> {
        let mut inner = self.inner.lock().unwrap();
        if let Some(generation) = only_generation {
            if inner.generation != generation || inner.exiting {
                return None;
            }
        }
        let host = inner.host.take();
        if host.is_some() {
            *self.host_origin.lock().unwrap() = None;
        }
        host
    }

    fn stop_host(&self, host: Option<HostProcess>) {
        if let Some(mut host) = host {
            // An app quit is not "turn phone access off": the preference stays
            // saved and a later owned Host can resume it. Only this launcher's
            // generation is addressed.
            self.remote.on_host_stopped("quit");
            match host.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => {}
                Err(err) => crate::log(&format!("owned host state unavailable: {err}")),
            }
            host.child.terminate_tree();
            crate::log("stopped launcher-owned official Host tree");
        }
    }

    fn stop_owned(&self) {
        self.stop_host(self.take_owned(None));
    }

    fn stop_owned_for(&self, generation: u64) {
        self.stop_host(self.take_owned(Some(generation)));
    }

    pub fn retry(self: &Arc<Self>) -> Result<(), String> {
        let allowed = {
            let inner = self.inner.lock().unwrap();
            inner.view.can_retry && inner.host.is_none() && !inner.exiting
        };
        if !allowed {
            return Err("当前状态没有可重试的启动".into());
        }
        self.start();
        Ok(())
    }

    pub fn shell_ready(&self, href: &str) -> Result<(), String> {
        let url = Url::parse(href).map_err(|_| "Folio 页面地址无法解析".to_string())?;
        let local = match url.scheme() {
            "tauri" | "asset" | "about" => true,
            "http" | "https" => matches!(
                url.host_str(),
                Some("127.0.0.1" | "localhost" | "tauri.localhost" | "::1")
            ),
            _ => false,
        };
        if !local {
            return Err("只接受 Folio 本地壳页面".into());
        }
        self.inner.lock().unwrap().splash_url = Some(url);
        Ok(())
    }

    pub fn open_existing(&self) -> Result<(), String> {
        let view = self.view();
        if !view.existing_host {
            return Err("没有已确认的循环地址".into());
        }
        let port = view
            .port
            .ok_or_else(|| "没有可用的 Host 端口".to_string())?;
        open::that(format!("http://127.0.0.1:{port}/"))
            .map_err(|err| format!("无法打开默认浏览器：{err}"))
    }

    pub fn shutdown(&self) {
        {
            let mut inner = self.inner.lock().unwrap();
            inner.exiting = true;
            inner.generation = inner.generation.wrapping_add(1);
        }
        self.stop_owned();
        crate::log("Folio launcher exiting; owned Host stopped if present");
    }

    /// Updater pre-launch hook. Claim the exit path so no monitor/recovery can
    /// restart this generation, then stop only the Host and phone tunnel owned
    /// by this launcher. The official installer and an existing Host are never
    /// stopped here. Returns whether this call performed the handoff.
    pub fn prepare_update_install(&self) -> bool {
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.exiting {
                return false;
            }
            inner.exiting = true;
            inner.generation = inner.generation.wrapping_add(1);
        }
        self.stop_owned();
        crate::log("updater handoff: stopped launcher-owned official Host and phone remote");
        true
    }

    /// The installer did not launch. Re-open the same local shell and let the
    /// normal supervisor create a fresh Host generation. Existing external Hosts
    /// are still detected read-only exactly as on every other launch.
    pub fn resume_after_failed_update(self: &Arc<Self>) -> bool {
        {
            let mut inner = self.inner.lock().unwrap();
            if !inner.exiting {
                return false;
            }
            inner.exiting = false;
        }
        crate::log("updater rollback: relaunching the official Host supervisor");
        self.start();
        true
    }

    pub fn is_exiting(&self) -> bool {
        self.inner.lock().unwrap().exiting
    }

    fn owns_generation(&self, generation: u64) -> bool {
        let inner = self.inner.lock().unwrap();
        inner.generation == generation && !inner.exiting && inner.host.is_some()
    }
}

/// The phone helper proxies only a loopback Host. Extract the ephemeral port and
/// the official startup token without logging either.
fn loopback_host_endpoint(url: &Url) -> Option<(u16, String)> {
    if !is_loopback_http(url) {
        return None;
    }
    let port = url.port_or_known_default()?;
    if port == 0 {
        return None;
    }
    let token = url
        .query_pairs()
        .find(|(name, _)| name == "token")
        .map(|(_, value)| value.into_owned())
        .unwrap_or_default();
    Some((port, token))
}

fn is_loopback_http(url: &Url) -> bool {
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        Some(url::Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        None => false,
    }
}

/// Never write startup credentials to a durable log. Redact token query values
/// and the remainder of any credential-bearing header. Work from the original
/// offsets while building a fresh string: increasing the length in place would
/// make a second credential fall outside the next scan window.
fn redact_host_output(line: &str) -> String {
    let lowered = line.to_ascii_lowercase();
    let mut output = String::with_capacity(line.len());
    let mut cursor = 0usize;
    loop {
        let query = ["token="]
            .iter()
            .filter_map(|key| lowered[cursor..].find(key).map(|at| (cursor + at, *key)))
            .next();
        let header = [
            "x-aura-token:",
            "authorization:",
            "proxy-authorization:",
            "cookie:",
            "set-cookie:",
            "x-api-key:",
        ]
        .iter()
        .filter_map(|key| lowered[cursor..].find(key).map(|at| (cursor + at, *key)))
        .min_by_key(|(at, _)| *at);
        let next = match (query, header) {
            (Some((qa, qk)), Some((ha, hk))) => {
                if qa <= ha {
                    Some((qa, qk, false))
                } else {
                    Some((ha, hk, true))
                }
            }
            (Some((qa, qk)), None) => Some((qa, qk, false)),
            (None, Some((ha, hk))) => Some((ha, hk, true)),
            (None, None) => None,
        };
        let Some((hit, key, is_header)) = next else {
            output.push_str(&line[cursor..]);
            break;
        };
        let mut value_start = hit + key.len();
        while let Some(ch) = line[value_start..].chars().next() {
            if ch.is_whitespace() {
                value_start += ch.len_utf8();
            } else {
                break;
            }
        }
        let end = if is_header {
            line.len()
        } else {
            line[value_start..]
                .find(|ch: char| {
                    ch.is_whitespace() || matches!(ch, '&' | '"' | '\'' | ')' | ',' | ';')
                })
                .map(|at| value_start + at)
                .unwrap_or(line.len())
        };
        // Keep the key and its spacing so a diagnosis still explains which
        // kind of material was removed, never a prefix of the value itself.
        output.push_str(&line[cursor..value_start]);
        output.push_str("[redacted]");
        cursor = end;
        if cursor >= line.len() {
            break;
        }
    }
    output.trim().to_string()
}

/// Shared `~/.dsh` by default; an explicit DSH_HOME is honoured for portable
/// launches and isolated tests. No legacy-home adoption or hidden fallback to
/// an app-private copy of the user's sessions.
pub fn choose_home(app_data: &Path) -> PathBuf {
    if let Some(explicit) = std::env::var_os("DSH_HOME").filter(|value| !value.is_empty()) {
        return PathBuf::from(explicit);
    }
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .map(|home| home.join(".dsh"))
        .unwrap_or_else(|| app_data.join("dsh-home"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_loopback_host_urls() {
        for accepted in [
            "http://127.0.0.1:43123/?token=x",
            "https://[::1]:3000/",
            "http://localhost:9/",
        ] {
            assert!(is_loopback_http(&accepted.parse().unwrap()), "{accepted}");
        }
        for refused in [
            "https://example.com/",
            "file:///C:/x",
            "ftp://127.0.0.1/",
            "http://0.0.0.0:80/",
            "http://192.168.1.8/",
        ] {
            assert!(!is_loopback_http(&refused.parse().unwrap()), "{refused}");
        }
    }

    #[test]
    fn redacts_credentials_from_host_stderr() {
        assert_eq!(
            redact_host_output("open http://127.0.0.1:1/?token=abc123&x=1"),
            "open http://127.0.0.1:1/?token=[redacted]&x=1"
        );
        assert_eq!(
            redact_host_output("X-Aura-Token: secret more"),
            "X-Aura-Token: [redacted]"
        );
        assert_eq!(
            redact_host_output("a token=first b token=second"),
            "a token=[redacted] b token=[redacted]"
        );
        assert_eq!(
            redact_host_output("Cookie: dsh-auth=secret; other=more"),
            "Cookie: [redacted]"
        );
        assert!(!redact_host_output("Authorization: Bearer abc123\n").contains("abc123"));
        assert_eq!(redact_host_output("ordinary failure"), "ordinary failure");
    }
}
