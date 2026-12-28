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
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};
use url::Url;

use crate::bridge::Bridge;
use crate::owned_process::OwnedChild;
use crate::remote::RemoteService;
use crate::{bootstrap, dsh_setup, dsh_upgrade, host, host_memory};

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
    pub upgrade: Option<UpgradeOfferView>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpgradeOfferView {
    pub current_version: String,
    pub target_version: String,
    pub install_label: String,
    pub prefix: String,
    pub backup_root: String,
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
            upgrade: None,
        }
    }
}

struct HostProcess {
    child: OwnedChild,
}

struct UpgradeContext {
    plan: dsh_upgrade::UpgradePlan,
    receipt: dsh_upgrade::BackupReceipt,
    defaults_recorded: bool,
    _generation: UpgradeGenerationGuard,
}

struct UpgradeGenerationGuard {
    owner: Arc<Launcher>,
}

impl Drop for UpgradeGenerationGuard {
    fn drop(&mut self) {
        // The guard travels through every preparation step (including early
        // returns and unwinding) and is dropped once the new Host is ready,
        // before its long-lived monitor starts.
        self.owner.finish_upgrade_generation();
    }
}

struct Inner {
    generation: u64,
    view: LauncherView,
    host: Option<HostProcess>,
    splash_url: Option<Url>,
    exiting: bool,
    upgrading: bool,
    pending_upgrade: Option<dsh_upgrade::UpgradePlan>,
}

pub struct Launcher {
    app: AppHandle,
    inner: Mutex<Inner>,
    upgrade_done: Condvar,
    host_origin: Arc<Mutex<Option<String>>>,
    dafeiyu_token: String,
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
        dafeiyu_token: String,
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
                upgrading: false,
                pending_upgrade: None,
            }),
            upgrade_done: Condvar::new(),
            host_origin,
            dafeiyu_token,
            app_data,
            resource_dir,
            home,
            remote,
        }
    }

    pub fn view(&self) -> LauncherView {
        self.inner.lock().unwrap().view.clone()
    }

    /// The loopback origin of the Host this launcher spawned. The existing-Host
    /// path never writes here, so the pet's token is only ever sent to a Host
    /// whose environment this process owns.
    pub fn host_origin(&self) -> Option<String> {
        self.host_origin.lock().unwrap().clone()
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
            view.upgrade = None;
        });
        if changed {
            let detail = self.view().detail;
            crate::log(&format!("launch stopped: {title}: {detail}"));
            self.return_to_shell();
        }
    }

    fn automatic_rollback_gate_from_probe(probe: Result<Vec<u16>, String>) -> Result<(), String> {
        match probe {
            Ok(ports) if ports.is_empty() => Ok(()),
            Ok(ports) => Err(format!(
                "检测到本机 loopback 端口 {}，可能仍有另一个官方 Host 正在运行",
                ports[0]
            )),
            Err(error) => Err(format!("无法再次确认官方 Host 状态：{error}")),
        }
    }

    fn automatic_rollback_gate() -> Result<(), String> {
        if crate::test_harness::allow_parallel_host() {
            return Ok(());
        }
        Self::automatic_rollback_gate_from_probe(host::try_find_hosts())
    }

    /// A failure after an upgrade must not strand the user with a new DSH
    /// whose Folio setup failed. Recheck Host state before changing anything
    /// back: if another Host is present or cannot be ruled out, leave the new
    /// files and verified backup intact. Otherwise roll back both sides from
    /// that backup and put the concrete outcome in the error shown to the user.
    fn fail_with_upgrade_rollback(
        &self,
        generation: u64,
        title: &str,
        detail: impl Into<String>,
        upgrade: Option<&UpgradeContext>,
    ) {
        let detail = detail.into();
        let Some(upgrade) = upgrade else {
            self.fail(generation, title, detail);
            return;
        };
        if let Err(blocker) = Self::automatic_rollback_gate() {
            let detail = format!(
                "{detail}。{blocker}。为避免覆盖另一个官方 Host 可能正在使用的数据，Folio 没有自动恢复升级前快照。新的 DSH 程序与此前完成的配置准备已经写入；已校验的备份保留在 {}。请确认并关闭任何官方 Host 后重试。",
                upgrade.receipt.directory.to_string_lossy()
            );
            self.fail(generation, "未自动恢复升级前的 DSH", detail);
            return;
        }
        self.update(generation, |view| {
            view.phase = "upgrading".into();
            view.title = "正在恢复升级前的官方 DSH".into();
            view.detail =
                "升级后的准备步骤失败，正在把已校验的程序与 DSH 数据快照放回原位。".into();
            view.can_retry = false;
        });
        let mut retired_defaults = None;
        let restored =
            dsh_upgrade::rollback_upgrade(&upgrade.plan, &self.home, &upgrade.receipt, || {
                if upgrade.defaults_recorded {
                    retired_defaults = Some(crate::profile_defaults::retire_once(
                        &self.home,
                        &self.app_data,
                    ));
                }
            });
        let ledger_note = match retired_defaults {
            Some(Ok(true)) => " 已撤销本次升级写入的默认插件一次性记录。".to_string(),
            Some(Ok(false)) => String::new(),
            Some(Err(error)) => format!(
                " 但本次升级写入的默认插件一次性记录未能撤销（{error}）；下次升级成功后可能不会再次自动启用这两个插件。"
            ),
            None => String::new(),
        };
        let detail = match &restored {
            Ok(()) => format!(
                "{detail}。已自动恢复升级前的 DSH 程序与数据，真实入口重探为 {}。{ledger_note}备份保留在 {}。",
                upgrade.plan.current_version,
                upgrade.receipt.directory.to_string_lossy()
            ),
            Err(error) => format!(
                "{detail}。自动恢复未能完成：{error}。{ledger_note}已校验的备份保留在 {}。",
                upgrade.receipt.directory.to_string_lossy()
            ),
        };
        self.update(generation, |view| {
            view.dsh_version = restored
                .is_ok()
                .then(|| upgrade.plan.current_version.to_string());
        });
        self.fail(generation, title, detail);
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
            if inner.exiting || inner.host.is_some() || inner.upgrading {
                return;
            }
            inner.generation = inner.generation.wrapping_add(1);
            let mut view = LauncherView::new();
            self.set_home(&mut view);
            inner.view = view;
            inner.pending_upgrade = None;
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

        // Check the installed version before the official CLI can touch the
        // profile. A lower version may be offered a verified one-click upgrade;
        // all other outcomes remain read-only until the user acts.
        let Some(packages_dir) = bootstrap::resolve_packages_dir(&self.resource_dir) else {
            self.fail(
                generation,
                "Folio 资源不完整",
                "找不到随包的官方 DSH 插件目录。请重新安装 Folio，或从完整仓库运行开发版。",
            );
            return;
        };
        let support_range = match dsh_setup::support_range(&packages_dir) {
            Ok(range) => range,
            Err(err) => {
                self.fail(generation, "Folio 插件清单不可读", err);
                return;
            }
        };
        let probe = dsh_setup::probe(&self.home);
        let compatibility = dsh_setup::classify(&probe, &support_range);
        let version = match compatibility {
            Ok(dsh_setup::Compatibility::Supported(version)) => version,
            Ok(dsh_setup::Compatibility::Unsupported(version)) => {
                if !self.update(generation, |view| {
                    view.dsh_version = Some(version.to_string());
                }) {
                    return;
                }
                // A new Folio release can pin a concrete DSH version. The
                // first launch after a Folio update reaches this branch when
                // the old DSH is outside the new support range and installs it
                // without a second user decision. The ordinary npm `latest`
                // lookup below remains only for the legacy manual-offer path.
                let pinned = semver::Version::parse(dsh_upgrade::PINNED_DSH_TARGET)
                    .expect("the shipped pinned DSH version is a valid semver");
                if version < pinned {
                    match dsh_upgrade::availability_for_target(
                        &version,
                        probe.shim.as_deref(),
                        &support_range,
                        &pinned,
                    ) {
                        Ok(dsh_upgrade::UpgradeAvailability::Offer(plan)) => {
                            crate::log(&format!(
                                "starting pinned DSH update {version} -> {} while booting Folio {}",
                                plan.target_version,
                                env!("CARGO_PKG_VERSION")
                            ));
                            let mut inner = self.inner.lock().unwrap();
                            if inner.generation != generation || inner.exiting {
                                return;
                            }
                            inner.view.phase = "upgrade".into();
                            inner.view.title = format!(
                                "正在自动准备 DSH {}",
                                plan.target_version
                            );
                            inner.view.detail = format!(
                                "这版 Folio 固定使用 DSH {}。将先校验并备份 DSH 数据和旧程序，再在同一 npm 前缀安装并核对真实入口。",
                                plan.target_version
                            );
                            inner.view.can_retry = false;
                            inner.view.existing_host = false;
                            inner.view.port = None;
                            inner.view.upgrade = None;
                            inner.pending_upgrade = Some(plan);
                            drop(inner);
                            if let Err(error) = self.begin_upgrade() {
                                self.fail(
                                    generation,
                                    "无法开始自动升级官方 DSH",
                                    error,
                                );
                            }
                            return;
                        }
                        Ok(dsh_upgrade::UpgradeAvailability::Unavailable(reason)) => {
                            self.fail(
                                generation,
                                "无法自动升级到配套的官方 DSH",
                                format!(
                                    "当前 DSH {version} 不在这版 Folio 的支持范围 {support_range} 内；锁定的 {} 当前不可安装：{reason}",
                                    dsh_upgrade::PINNED_DSH_TARGET
                                ),
                            );
                            return;
                        }
                        Err(err) => {
                            self.fail(
                                generation,
                                "无法查询配套的官方 DSH",
                                format!(
                                    "当前 DSH {version} 不在这版 Folio 的支持范围 {support_range} 内；读取锁定目标 {} 的信息失败：{err}",
                                    dsh_upgrade::PINNED_DSH_TARGET
                                ),
                            );
                            return;
                        }
                    }
                }
                match dsh_upgrade::availability(&version, probe.shim.as_deref(), &support_range) {
                    Ok(dsh_upgrade::UpgradeAvailability::Offer(plan)) => {
                        let offer = UpgradeOfferView {
                            current_version: plan.current_version.to_string(),
                            target_version: plan.target_version.to_string(),
                            install_label: "npm 全局安装".into(),
                            prefix: plan.installation.prefix.to_string_lossy().into_owned(),
                            backup_root: self
                                .app_data
                                .join("backups")
                                .join("dsh-upgrades")
                                .to_string_lossy()
                                .into_owned(),
                        };
                        let detail = format!(
                            "当前版本 {version}，Folio 需要 {support_range}。已确认这是 npm 管理的自定义前缀安装。升级会先备份 DSH 持久数据与旧程序，再安装官方 latest {}。快照不包含 DSH_HOME 顶层的缓存、日志与临时目录；若自动恢复，这些排除项不会还原，当前内容会被移除。安装本身失败时只自动恢复旧程序，不回滚 DSH 数据；安装完成后的版本核对，或 Host 就绪前的启动准备失败时，会从已校验的备份恢复旧程序与数据。若发现另一个官方 Host 正在运行或无法确认其状态，为避免干扰它可能正在写入的数据，不会自动恢复，而是保留新程序与备份并停止。Host 就绪后的写入不自动回退。",
                            plan.target_version
                        );
                        let mut inner = self.inner.lock().unwrap();
                        if inner.generation != generation || inner.exiting {
                            return;
                        }
                        inner.view.phase = "upgrade".into();
                        inner.view.title = "可以备份并升级官方 DSH".into();
                        inner.view.detail = detail;
                        inner.view.can_retry = false;
                        inner.view.existing_host = false;
                        inner.view.port = None;
                        inner.view.upgrade = Some(offer);
                        inner.pending_upgrade = Some(plan);
                    }
                    Ok(dsh_upgrade::UpgradeAvailability::Unavailable(reason)) => {
                        self.fail(
                            generation,
                            "当前官方 DSH 版本不兼容",
                            format!("检测到 {version}；这包 Folio 需要官方 DSH {support_range}。{reason}"),
                        );
                    }
                    Err(err) => {
                        self.fail(
                            generation,
                            "无法查询可用的 DSH 升级",
                            format!(
                                "检测到 {version} 不在 Folio 支持的 {support_range} 内，但读取官方 latest 发布通道失败：{err}。没有改动安装，可以重试。"
                            ),
                        );
                    }
                }
                return;
            }
            Ok(dsh_setup::Compatibility::Missing) => {
                self.fail(generation, "没有找到官方 DSH", format!("请先在当前 Windows 用户下安装兼容的官方 DSH（{support_range}），并确认终端中的 dsh 可用，然后重试。"));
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

        self.continue_launch(generation, packages_dir, None);
    }

    /// Everything after the read-only version check: retire old Folio
    /// references, ask the official CLI to link the bundle, then start Host.
    fn continue_launch(
        self: &Arc<Self>,
        generation: u64,
        packages_dir: PathBuf,
        mut upgrade: Option<UpgradeContext>,
    ) {
        // Retire only references created by our own earlier payload before the
        // official CLI links the current packages. Any backup failure aborts
        // before profile mutation.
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
                self.fail_with_upgrade_rollback(
                    generation,
                    "无法安全清理旧的 Folio 插件引用",
                    error,
                    upgrade.as_ref(),
                );
                return;
            }
        }

        if !self.update(generation, |view| {
            view.phase = "preparing".into();
            view.title = "正在准备 Folio 增强".into();
            view.detail = "通过官方 DSH 插件机制核对并链接 Folio 的界面与工具。".into();
            view.upgrade = None;
            view.can_retry = false;
        }) {
            return;
        }

        let expected_version = env!("CARGO_PKG_VERSION");
        let report = match bootstrap::bootstrap(&self.home, &packages_dir, expected_version, &[]) {
            Ok(report) => report,
            Err(err) => {
                self.fail_with_upgrade_rollback(
                    generation,
                    "Folio 插件没有准备好",
                    format!(
                        "官方 DSH 的插件命令未能完成（{}）：{}。未启动 Host。",
                        err.step, err.detail
                    ),
                    upgrade.as_ref(),
                );
                return;
            }
        };
        crate::log(&format!(
            "official profile ready: {} linked entries, {} created",
            report.linked.len(),
            report.created_profile
        ));
        let defaults = match crate::profile_defaults::apply_once(&self.home, &self.app_data) {
            Ok(defaults) => defaults,
            Err(error) => {
                self.fail_with_upgrade_rollback(
                    generation,
                    "无法启用 Folio 默认插件",
                    error,
                    upgrade.as_ref(),
                );
                return;
            }
        };
        if defaults.applied {
            if let Some(context) = upgrade.as_mut() {
                context.defaults_recorded = true;
            }
            crate::log(&format!(
                "Folio default official bundles applied once: {} added, {} already selected",
                defaults.added.len(),
                crate::profile_defaults::DEFAULT_BUNDLES.len() - defaults.added.len()
            ));
        } else {
            crate::log("Folio default official bundles: one-time choice already recorded");
        }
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
                    let detail = match upgrade.as_ref() {
                        Some(upgrade) => format!(
                            "检测到本机 loopback 端口 {}，Folio 没有启动第二个 Host。新的 DSH 程序与此前完成的配置准备已经写入；为避免覆盖另一个 Host 可能正在使用的数据，Folio 没有自动恢复升级前快照。已校验的备份保留在 {}。请关闭该 Host 后重试。",
                            ports[0],
                            upgrade.receipt.directory.to_string_lossy()
                        ),
                        None => format!(
                            "检测到本机 loopback 端口 {}，Folio 没有启动第二个 Host。",
                            ports[0]
                        ),
                    };
                    self.fail(generation, "官方 Host 刚刚被另一个入口启动", detail);
                    return;
                }
                Err(err) => {
                    let detail = match upgrade.as_ref() {
                        Some(upgrade) => format!(
                            "无法再次确认官方 Host 状态：{err}。新的 DSH 程序与此前完成的配置准备已经写入；在不能排除另一个 Host 正在使用数据时，Folio 没有自动恢复升级前快照。已校验的备份保留在 {}。请确认并关闭任何官方 Host 后重试。",
                            upgrade.receipt.directory.to_string_lossy()
                        ),
                        None => err,
                    };
                    self.fail(generation, "无法再次确认 Host 状态", detail);
                    return;
                }
            }
        }

        self.spawn_host(generation, upgrade);
    }

    fn spawn_host(self: &Arc<Self>, generation: u64, upgrade: Option<UpgradeContext>) {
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
            .env("FOLIO_DAFEIYU_TOKEN", &self.dafeiyu_token)
            .env_remove("DSH_PROFILE_DIR")
            .env_remove("DSH_WEB_URL")
            .env_remove("DSH_SESSION_ID");
        if let Some(heap) = host_memory::host_heap_options() {
            command.env("NODE_OPTIONS", &heap.node_options);
            crate::log(&format!(
                "official Host Node heap limit set to {} MiB from {} MiB physical RAM",
                heap.limit_mib, heap.total_mib
            ));
        }
        command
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
                    self.fail_with_upgrade_rollback(
                        generation,
                        "官方 DSH 未能启动",
                        format!("无法创建官方 DSH 进程：{err}"),
                        upgrade.as_ref(),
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
                self.fail_with_upgrade_rollback(
                    generation,
                    "官方 Host 未能就绪",
                    err,
                    upgrade.as_ref(),
                );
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
        // Once the new Host is ready, later failures are ordinary Host exits.
        // Do not replace data the user may already be writing in this version.
        drop(upgrade);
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
            inner.view.can_retry && inner.host.is_none() && !inner.exiting && !inner.upgrading
        };
        if !allowed {
            return Err("当前状态没有可重试的启动".into());
        }
        self.start();
        Ok(())
    }

    /// This is the only mutating entry point for the official DSH installation.
    /// The page calls it only after the user presses the upgrade button.
    pub fn begin_upgrade(self: &Arc<Self>) -> Result<(), String> {
        let packages_dir = bootstrap::resolve_packages_dir(&self.resource_dir)
            .ok_or_else(|| "找不到随包的 Folio 插件目录".to_string())?;
        let (generation, plan) = {
            let mut inner = self.inner.lock().unwrap();
            if inner.exiting {
                return Err("Folio 正在退出".into());
            }
            if inner.upgrading {
                return Err("DSH 升级已经进行中".into());
            }
            if inner.host.is_some() || inner.view.phase != "upgrade" {
                return Err("当前没有可执行的 DSH 升级".into());
            }
            let Some(plan) = inner.pending_upgrade.take() else {
                return Err("当前没有可执行的 DSH 升级".into());
            };
            inner.upgrading = true;
            inner.view.phase = "upgrading".into();
            inner.view.title = "正在备份并升级官方 DSH".into();
            inner.view.detail = "先备份 DSH 持久数据与旧程序，尚未修改安装。".into();
            inner.view.can_retry = false;
            (inner.generation, plan)
        };
        crate::log(&format!(
            "DSH upgrade requested: {} -> {} via npm prefix {}",
            plan.current_version,
            plan.target_version,
            plan.installation.prefix.to_string_lossy()
        ));
        let launcher = self.clone();
        thread::spawn(move || launcher.run_upgrade(generation, plan, packages_dir));
        Ok(())
    }

    fn run_upgrade(
        self: Arc<Self>,
        generation: u64,
        plan: dsh_upgrade::UpgradePlan,
        packages_dir: PathBuf,
    ) {
        let generation_guard = UpgradeGenerationGuard {
            owner: self.clone(),
        };
        // The offer was made after Host discovery. Re-check both facts right
        // before the first byte is written; anything else is a read-only stop.
        if !crate::test_harness::allow_parallel_host() {
            match host::try_find_hosts() {
                Ok(ports) if ports.is_empty() => {}
                Ok(ports) => {
                    self.fail(
                        generation,
                        "升级前发现官方 Host 已启动",
                        format!(
                            "检测到本机 loopback 端口 {}。Folio 没有备份或修改安装，请关闭该 Host 后重试。",
                            ports[0]
                        ),
                    );
                    return;
                }
                Err(err) => {
                    self.fail(
                        generation,
                        "升级前无法确认 Host 状态",
                        format!("为免在 DSH 写入数据时备份，Folio 没有修改安装。{err}"),
                    );
                    return;
                }
            }
        }
        let now = dsh_setup::probe(&self.home);
        if now.version.as_ref() != Some(&plan.current_version) {
            self.fail(
                generation,
                "DSH 版本在确认后发生了变化",
                format!(
                    "当前入口报告的版本不是升级前确认的 {}。Folio 没有备份或修改安装，请重新检测。",
                    plan.current_version
                ),
            );
            return;
        }
        let result = dsh_upgrade::apply_upgrade(
            &self.home,
            &self.app_data,
            &plan,
            &plan.support_range,
            |stage, detail| {
                let title = match stage {
                    "backup" => "正在备份 DSH 数据与旧程序",
                    "install" => "正在安装官方 DSH 目标版本",
                    "verify" => "正在核对新 DSH 版本",
                    _ => "正在完成 DSH 升级",
                };
                self.update(generation, |view| {
                    view.phase = "upgrading".into();
                    view.title = title.into();
                    view.detail = detail.into();
                });
            },
            Self::automatic_rollback_gate,
        );
        match result {
            Ok(receipt) => {
                crate::log(&format!(
                    "DSH upgraded {} -> {}; verified backup retained at {} ({} files, {} bytes, sha256 {})",
                    plan.current_version,
                    plan.target_version,
                    receipt.directory.to_string_lossy(),
                    receipt.manifest.home_summary.files + receipt.manifest.program_summary.files,
                    receipt.manifest.home_summary.bytes + receipt.manifest.program_summary.bytes,
                    receipt.manifest.home_summary.sha256
                ));
                if !self.update(generation, |view| {
                    view.dsh_version = Some(plan.target_version.to_string());
                    view.upgrade = None;
                }) {
                    return;
                }
                self.continue_launch(
                    generation,
                    packages_dir,
                    // Dropping this context at Host readiness releases the
                    // upgrade guard before the long-lived monitor begins.
                    Some(UpgradeContext {
                        plan,
                        receipt,
                        defaults_recorded: false,
                        _generation: generation_guard,
                    }),
                );
            }
            Err(error) => {
                self.fail(generation, "DSH 升级未完成", error);
            }
        }
    }

    fn finish_upgrade_generation(&self) {
        // Only one upgrade worker can exist while `upgrading` is true, and
        // beginning another requires this flag to be cleared first. Even when
        // shutdown has already advanced the generation, the worker must clear
        // it and wake waiters or window close/updater handoff could wait forever.
        let mut inner = self.inner.lock().unwrap();
        inner.upgrading = false;
        drop(inner);
        self.upgrade_done.notify_all();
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
        let waiting = {
            let mut inner = self.inner.lock().unwrap();
            inner.exiting = true;
            inner.generation = inner.generation.wrapping_add(1);
            inner.upgrading
        };
        self.stop_owned();
        if waiting {
            crate::log("waiting for the protected DSH upgrade transaction to finish before exit");
            let mut inner = self.inner.lock().unwrap();
            while inner.upgrading {
                inner = self.upgrade_done.wait(inner).unwrap();
            }
        }
        crate::log("Folio launcher exiting; owned Host stopped if present");
    }

    /// Updater pre-launch hook. Claim the exit path so no monitor/recovery can
    /// restart this generation, then stop only the Host and phone tunnel owned
    /// by this launcher. The official installer and an existing Host are never
    /// stopped here. Returns whether this call performed the handoff.
    pub fn prepare_update_install(&self) -> bool {
        let waiting = {
            let mut inner = self.inner.lock().unwrap();
            if inner.exiting {
                return false;
            }
            if inner.upgrading {
                true
            } else {
                inner.exiting = true;
                inner.generation = inner.generation.wrapping_add(1);
                false
            }
        };
        if waiting {
            crate::log("updater handoff is waiting for the protected DSH upgrade to finish");
            let mut inner = self.inner.lock().unwrap();
            while inner.upgrading {
                inner = self.upgrade_done.wait(inner).unwrap();
            }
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

    #[test]
    fn automatic_rollback_requires_a_completed_probe_with_no_host() {
        assert!(Launcher::automatic_rollback_gate_from_probe(Ok(Vec::new())).is_ok());
        let detected = Launcher::automatic_rollback_gate_from_probe(Ok(vec![3080])).unwrap_err();
        assert!(detected.contains("loopback 端口 3080"), "{detected}");
        assert!(detected.contains("另一个官方 Host"), "{detected}");
        let unknown =
            Launcher::automatic_rollback_gate_from_probe(Err("host probe was inconclusive".into()))
                .unwrap_err();
        assert!(unknown.contains("无法再次确认官方 Host 状态"), "{unknown}");
        assert!(unknown.contains("host probe was inconclusive"), "{unknown}");
    }
}
