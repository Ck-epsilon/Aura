#![allow(dead_code)] // Folio 0.3 calls only probe/classify/support_range; legacy installer helpers are not wired to any command.
                     // AuraFolio launcher — DSH compatibility gate and one-click toolchain setup.
                     //
                     // AuraFolio deliberately ships neither Node nor DSH. It inherits the DSH the
                     // user already has: same home, same `web` profile, same sessions, credentials,
                     // pstack and model settings. This module only answers two questions:
                     //
                     //   1. Is the installed DSH inside the range the shipped bundle supports?
                     //   2. If it is not, may the launcher offer to install the recommended baseline
                     //      into the *existing* DSH npm prefix, without changing Node?
                     //
                     // The supported range comes from the bundle's `engines.dsh`. `known-good.json`
                     // supplies the recommended baseline and the Node/pnpm versions that accompany
                     // it. DSH's own plugin compatibility check uses npm's
                     // `semver.satisfies(version, range, { includePrerelease: true })`; the range
                     // matcher below reproduces that, including prereleases. Node's own engines
                     // check uses npm's default semantics, so the same matcher is called with
                     // `include_prerelease = false` there.
                     //
                     // Installing is intentionally conservative: only the package version is
                     // changed, the DSH home is never touched, the three npm shims are rewritten to
                     // pin the Node that DSH already uses, and a failed install restores the previous
                     // package version and shim bytes whenever that is technically possible.
use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use semver::{Comparator, Op, Version, VersionReq};
use serde_json::Value;

use crate::bootstrap;

const DSH_PACKAGE: &str = "@deepseek-ai/dsh";
const PNPM_PACKAGE: &str = "pnpm";
const DSH_COMMAND: &str = "dsh";
const PNPM_COMMAND: &str = "pnpm";
const KNOWN_GOOD_JSON: &str = include_str!("../../../launcher/known-good.json");
const BUNDLE_MANIFEST: &str = include_str!("../../../packages/bundle/package.json");
const INSTALL_TIMEOUT: Duration = Duration::from_secs(15 * 60);

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static INSTALLING: AtomicBool = AtomicBool::new(false);
static SETUP_ACTIVE: AtomicBool = AtomicBool::new(false);

// ---------------------------------------------------------------------------
// known-good metadata and the shipped support range
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct KnownGood {
    pub dsh: String,
    pub node: Option<String>,
    pub pnpm: Option<String>,
}

fn known_good_from_json(text: &str) -> Option<KnownGood> {
    let value: Value = serde_json::from_str(text).ok()?;
    known_good_from_value(&value)
}

fn known_good_from_value(value: &Value) -> Option<KnownGood> {
    let dsh = value.get("dsh")?.as_str()?.trim();
    if dsh.is_empty() {
        return None;
    }
    let field = |name: &str| {
        value
            .get(name)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    Some(KnownGood {
        dsh: dsh.to_string(),
        node: field("node"),
        pnpm: field("pnpm"),
    })
}

fn merge_known_good(mut shipped: KnownGood, embedded: KnownGood) -> KnownGood {
    if shipped.node.is_none() {
        shipped.node = embedded.node;
    }
    if shipped.pnpm.is_none() {
        shipped.pnpm = embedded.pnpm;
    }
    shipped
}

/// Load the shipped known-good file, falling back to the copy embedded in this
/// binary when the resource is absent or malformed. Missing Node/pnpm fields in
/// an older shipped file are filled from the embedded copy.
pub(crate) fn load_known_good(resource_dir: &Path) -> Result<KnownGood, String> {
    let embedded = known_good_from_json(KNOWN_GOOD_JSON)
        .ok_or_else(|| "内置 known-good.json 无法解析".to_string())?;
    let shipped_path = resource_dir.join("known-good.json");
    if let Ok(text) = fs::read_to_string(&shipped_path) {
        match serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|value| known_good_from_value(&value))
        {
            Some(shipped) => return Ok(merge_known_good(shipped, embedded)),
            None => crate::log(&format!(
                "known-good.json at {} is invalid; using the embedded copy",
                shipped_path.display()
            )),
        }
    }
    Ok(embedded)
}

fn support_range_from_manifest(text: &str) -> Option<String> {
    let value: Value = serde_json::from_str(text).ok()?;
    value
        .get("engines")?
        .get("dsh")?
        .as_str()
        .map(str::trim)
        .filter(|range| !range.is_empty())
        .map(str::to_string)
}

/// The shipped bundle's `engines.dsh` is the single source of truth for what
/// this launcher accepts. Installed bytes win; the compile-time copy keeps a
/// source build working without bundle resources.
pub(crate) fn support_range(packages_dir: &Path) -> Result<String, String> {
    let shipped = packages_dir.join("bundle").join("package.json");
    if let Ok(text) = fs::read_to_string(&shipped) {
        if let Some(range) = support_range_from_manifest(&text) {
            return Ok(range);
        }
        crate::log(&format!(
            "{} has no engines.dsh; using the embedded bundle manifest",
            shipped.display()
        ));
    }
    support_range_from_manifest(BUNDLE_MANIFEST)
        .ok_or_else(|| "内置 bundle/package.json 缺少 engines.dsh".to_string())
}

// ---------------------------------------------------------------------------
// npm semver matching (semver crate 1.0.28 eval.rs semantics)
// ---------------------------------------------------------------------------

fn matches_impl(cmp: &Comparator, ver: &Version) -> bool {
    match cmp.op {
        Op::Exact | Op::Wildcard => matches_exact(cmp, ver),
        Op::Greater => matches_greater(cmp, ver),
        Op::GreaterEq => matches_exact(cmp, ver) || matches_greater(cmp, ver),
        Op::Less => matches_less(cmp, ver),
        Op::LessEq => matches_exact(cmp, ver) || matches_less(cmp, ver),
        Op::Tilde => matches_tilde(cmp, ver),
        Op::Caret => matches_caret(cmp, ver),
        _ => false,
    }
}

fn matches_exact(cmp: &Comparator, ver: &Version) -> bool {
    if ver.major != cmp.major {
        return false;
    }
    if let Some(minor) = cmp.minor {
        if ver.minor != minor {
            return false;
        }
    }
    if let Some(patch) = cmp.patch {
        if ver.patch != patch {
            return false;
        }
    }
    ver.pre == cmp.pre
}

fn matches_greater(cmp: &Comparator, ver: &Version) -> bool {
    if ver.major != cmp.major {
        return ver.major > cmp.major;
    }
    match cmp.minor {
        None => return false,
        Some(minor) => {
            if ver.minor != minor {
                return ver.minor > minor;
            }
        }
    }
    match cmp.patch {
        None => return false,
        Some(patch) => {
            if ver.patch != patch {
                return ver.patch > patch;
            }
        }
    }
    ver.pre > cmp.pre
}

fn matches_less(cmp: &Comparator, ver: &Version) -> bool {
    if ver.major != cmp.major {
        return ver.major < cmp.major;
    }
    match cmp.minor {
        None => return false,
        Some(minor) => {
            if ver.minor != minor {
                return ver.minor < minor;
            }
        }
    }
    match cmp.patch {
        None => return false,
        Some(patch) => {
            if ver.patch != patch {
                return ver.patch < patch;
            }
        }
    }
    ver.pre < cmp.pre
}

fn matches_tilde(cmp: &Comparator, ver: &Version) -> bool {
    if ver.major != cmp.major {
        return false;
    }
    if let Some(minor) = cmp.minor {
        if ver.minor != minor {
            return false;
        }
    }
    if let Some(patch) = cmp.patch {
        if ver.patch != patch {
            return ver.patch > patch;
        }
    }
    ver.pre >= cmp.pre
}

fn matches_caret(cmp: &Comparator, ver: &Version) -> bool {
    if ver.major != cmp.major {
        return false;
    }
    let Some(minor) = cmp.minor else {
        return true;
    };
    let Some(patch) = cmp.patch else {
        if cmp.major > 0 {
            return ver.minor >= minor;
        }
        return ver.minor == minor;
    };
    if cmp.major > 0 {
        if ver.minor != minor {
            return ver.minor > minor;
        } else if ver.patch != patch {
            return ver.patch > patch;
        }
    } else if minor > 0 {
        if ver.minor != minor {
            return false;
        } else if ver.patch != patch {
            return ver.patch > patch;
        }
    } else if ver.minor != minor || ver.patch != patch {
        return false;
    }
    ver.pre >= cmp.pre
}

fn pre_is_compatible(cmp: &Comparator, ver: &Version) -> bool {
    cmp.major == ver.major
        && cmp.minor == Some(ver.minor)
        && cmp.patch == Some(ver.patch)
        && !cmp.pre.is_empty()
}

fn is_bare_operator(token: &str) -> bool {
    matches!(token, ">=" | "<=" | ">" | "<" | "=" | "^" | "~")
}

/// npm ranges separate comparators with spaces (and optionally commas). The
/// semver crate wants commas, and rejects a bare operator followed by a space,
/// so tokenize a group before handing it over. Hyphen ranges are outside the
/// ranges this launcher ships and are not reinterpreted here.
fn normalize_range_group(group: &str) -> String {
    let tokens: Vec<&str> = group
        .split(|ch: char| ch.is_whitespace() || ch == ',')
        .filter(|token| !token.is_empty())
        .collect();
    let mut parts = Vec::new();
    let mut index = 0;
    while index < tokens.len() {
        if is_bare_operator(tokens[index]) && index + 1 < tokens.len() {
            parts.push(format!("{}{}", tokens[index], tokens[index + 1]));
            index += 2;
        } else {
            parts.push(tokens[index].to_string());
            index += 1;
        }
    }
    parts.join(", ")
}

/// Match one npm range. The semver crate handles `||` as one expression and
/// excludes prereleases from other triplets; npm's includePrerelease mode does
/// whole-string alternation and removes that exclusion while keeping comparator
/// semantics, so this function splits on `||` and skips only the final gate.
pub(crate) fn range_matches(
    range: &str,
    version: &Version,
    include_prerelease: bool,
) -> Result<bool, String> {
    let mut groups = 0;
    for group in range.split("||") {
        let group = group.trim();
        if group.is_empty() {
            continue;
        }
        groups += 1;
        let normalized = normalize_range_group(group);
        let req = VersionReq::parse(&normalized)
            .map_err(|err| format!("无法解析版本范围 {range:?}（{group:?}）：{err}"))?;
        let mut prerelease_compatible = false;
        let mut all = true;
        for cmp in &req.comparators {
            if !matches_impl(cmp, version) {
                all = false;
                break;
            }
            if pre_is_compatible(cmp, version) {
                prerelease_compatible = true;
            }
        }
        if !all {
            continue;
        }
        if version.pre.is_empty() || include_prerelease || prerelease_compatible {
            return Ok(true);
        }
    }
    if groups == 0 {
        return Err(format!("版本范围 {range:?} 为空"));
    }
    Ok(false)
}

// ---------------------------------------------------------------------------
// versions, detection, and install planning
// ---------------------------------------------------------------------------

fn parse_version_token(token: &str) -> Option<Version> {
    let trimmed = token.trim_matches(|ch: char| {
        matches!(ch, ',' | ';' | '(' | ')' | '[' | ']' | ':' | '"' | '\'')
    });
    let candidates = [
        trimmed,
        trimmed.rsplit('@').next().unwrap_or(trimmed),
        trimmed.rsplit('/').next().unwrap_or(trimmed),
    ];
    for candidate in candidates {
        let candidate = candidate
            .strip_prefix('v')
            .or_else(|| candidate.strip_prefix('V'))
            .unwrap_or(candidate);
        if let Ok(version) = Version::parse(candidate) {
            return Some(version);
        }
    }
    None
}

/// Find a semver in version output. The first valid token is the version the
/// command is reporting; later tokens are often ancillary (for example a Node
/// version printed next to a tool version).
pub(crate) fn version_from_text(text: &str) -> Option<Version> {
    text.split_whitespace().find_map(parse_version_token)
}

#[derive(Debug, Clone)]
pub(crate) struct Toolchain {
    pub prefix: PathBuf,
    pub node: PathBuf,
    pub node_version: Version,
    pub npm_cli: PathBuf,
}

#[derive(Debug, Clone)]
pub(crate) struct Probe {
    pub shim: Option<PathBuf>,
    pub prefix: Option<PathBuf>,
    pub version: Option<Version>,
    pub version_error: Option<String>,
    pub package_version: Option<Version>,
    pub node: Option<PathBuf>,
    pub node_version: Option<Version>,
    pub npm_cli: Option<PathBuf>,
}

impl Probe {
    pub(crate) fn toolchain(&self) -> Result<Toolchain, String> {
        let prefix = self
            .prefix
            .clone()
            .ok_or_else(|| "PATH 上没有可用的 dsh，无法确定 DSH 的 npm 前缀".to_string())?;
        let node = self
            .node
            .clone()
            .ok_or_else(|| "无法定位 dsh 使用的 Node 可执行文件".to_string())?;
        let node_version = self
            .node_version
            .clone()
            .ok_or_else(|| format!("无法读取 dsh 使用的 Node 版本（{}）", node.display()))?;
        let npm_cli = self.npm_cli.clone().ok_or_else(|| {
            format!(
                "在 {} 旁找不到 Node 自带的 npm；请使用包含 npm 的 Node 安装 DSH",
                node.display()
            )
        })?;
        Ok(Toolchain {
            prefix,
            node,
            node_version,
            npm_cli,
        })
    }

    pub(crate) fn install_context(&self) -> Result<InstallContext, String> {
        let toolchain = self.toolchain()?;
        let current_package_version = self.package_version.clone().ok_or_else(|| {
            format!(
                "读不到 {} 的 package.json 版本，不能安全地备份和回滚 DSH",
                package_dir(&toolchain.prefix, DSH_PACKAGE).display()
            )
        })?;
        Ok(InstallContext {
            toolchain,
            current_package_version,
        })
    }
}

#[derive(Debug, Clone)]
pub(crate) struct InstallContext {
    pub toolchain: Toolchain,
    pub current_package_version: Version,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Compatibility {
    Supported(Version),
    Unsupported(Version),
    Missing,
    Broken(String),
}

pub(crate) fn classify(probe: &Probe, support_range: &str) -> Result<Compatibility, String> {
    if let Some(version) = &probe.version {
        if range_matches(support_range, version, true)? {
            return Ok(Compatibility::Supported(version.clone()));
        }
        return Ok(Compatibility::Unsupported(version.clone()));
    }
    if probe.shim.is_none() {
        return Ok(Compatibility::Missing);
    }
    Ok(Compatibility::Broken(
        probe
            .version_error
            .clone()
            .unwrap_or_else(|| "dsh --version 未返回可识别的版本号".to_string()),
    ))
}

#[derive(Debug, Clone)]
pub(crate) struct InstallPlan {
    pub target: Version,
    pub context: InstallContext,
}

pub(crate) fn recommended_target(
    known_good: &KnownGood,
    support_range: &str,
) -> Result<Version, String> {
    let target = Version::parse(known_good.dsh.trim()).map_err(|err| {
        format!(
            "known-good.json 的 dsh 版本 {:?} 无效：{err}",
            known_good.dsh
        )
    })?;
    if !range_matches(support_range, &target, true)? {
        return Err(format!(
            "推荐版本 {target} 不在插件支持范围 {support_range} 内；请修正随包元数据"
        ));
    }
    Ok(target)
}

fn check_node_requirement(
    probe: &Probe,
    known_good: &KnownGood,
    target: &Version,
) -> Result<(), String> {
    let Some(range) = known_good.node.as_deref() else {
        return Ok(());
    };
    let node_version = probe
        .node_version
        .as_ref()
        .ok_or_else(|| "无法读取当前 Node 版本，不能确认能否安装".to_string())?;
    if !range_matches(range, node_version, false)? {
        return Err(format!(
            "当前 Node {node_version} 不满足 DSH {target} 要求的 {range}；请先更换 Node"
        ));
    }
    Ok(())
}

pub(crate) fn plan_install(
    probe: &Probe,
    known_good: &KnownGood,
    support_range: &str,
) -> Result<InstallPlan, String> {
    let target = recommended_target(known_good, support_range)?;
    check_node_requirement(probe, known_good, &target)?;
    let context = probe.install_context()?;
    Ok(InstallPlan { target, context })
}

pub(crate) fn plan_pnpm(
    probe: &Probe,
    known_good: &KnownGood,
) -> Result<(Toolchain, Version), String> {
    let target = known_good
        .pnpm
        .as_deref()
        .ok_or_else(|| "known-good.json 未配置 pnpm 推荐版本".to_string())?;
    let target = Version::parse(target.trim())
        .map_err(|err| format!("known-good.json 的 pnpm 版本 {target:?} 无效：{err}"))?;
    check_node_requirement(probe, known_good, &target)?;
    let toolchain = probe.toolchain()?;
    Ok((toolchain, target))
}

// ---------------------------------------------------------------------------
// PATH lookup and node/npm discovery
// ---------------------------------------------------------------------------

#[cfg(windows)]
fn where_paths(name: &str) -> Vec<PathBuf> {
    use std::os::windows::process::CommandExt;
    let mut command = Command::new("where.exe");
    command
        .arg(name)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);
    let output = match command.output() {
        Ok(output) if output.status.success() => output,
        _ => return Vec::new(),
    };
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(PathBuf::from)
        .collect()
}

#[cfg(not(windows))]
fn where_paths(name: &str) -> Vec<PathBuf> {
    let Some(path) = std::env::var_os("PATH") else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for dir in std::env::split_paths(&path) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            found.push(candidate);
        }
    }
    found
}

fn extension_matches(path: &Path, extension: &str) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .map(|value| value.eq_ignore_ascii_case(extension))
        .unwrap_or(false)
}

/// `where.exe` lists `dsh`, `dsh.bat`, `dsh.cmd`, `dsh.exe` in one directory,
/// not in the order `cmd` actually resolves them. Group by directory and use
/// cmd's PATHEXT order for executable types we can launch. The extensionless
/// npm sh is a POSIX shell shim and must not win on Windows.
fn pick_executable(candidates: &[PathBuf]) -> Option<PathBuf> {
    let mut groups: Vec<(PathBuf, Vec<PathBuf>)> = Vec::new();
    for candidate in candidates {
        let parent = candidate
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_default();
        if let Some((_, paths)) = groups.iter_mut().find(|(dir, _)| *dir == parent) {
            paths.push(candidate.clone());
        } else {
            groups.push((parent, vec![candidate.clone()]));
        }
    }
    for (_, paths) in groups {
        for extension in ["com", "exe", "bat", "cmd"] {
            if let Some(path) = paths.iter().find(|path| extension_matches(path, extension)) {
                return Some(path.clone());
            }
        }
    }
    None
}

fn quoted_strings(text: &str) -> Vec<&str> {
    let mut strings = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find('"') {
        rest = &rest[start + 1..];
        let Some(end) = rest.find('"') else {
            break;
        };
        strings.push(&rest[..end]);
        rest = &rest[end + 1..];
    }
    strings
}

fn node_from_shim(shim: &Path) -> Option<PathBuf> {
    let text = fs::read_to_string(shim).ok()?;
    for quoted in quoted_strings(&text) {
        let path = PathBuf::from(quoted);
        if path.is_absolute()
            && path.is_file()
            && path
                .file_name()
                .and_then(|name| name.to_str())
                .map(|name| name.eq_ignore_ascii_case("node.exe"))
                .unwrap_or(false)
        {
            return Some(path);
        }
    }
    None
}

fn package_dir(prefix: &Path, package: &str) -> PathBuf {
    let mut path = prefix.join("node_modules");
    for part in package.split('/') {
        path.push(part);
    }
    path
}

fn package_manifest_path(prefix: &Path, package: &str) -> PathBuf {
    package_dir(prefix, package).join("package.json")
}

fn read_package_json(prefix: &Path, package: &str) -> Option<Value> {
    let text = fs::read_to_string(package_manifest_path(prefix, package)).ok()?;
    serde_json::from_str(&text).ok()
}

fn read_package_version(prefix: &Path, package: &str) -> Option<Version> {
    read_package_json(prefix, package)
        .and_then(|value| {
            value
                .get("version")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .and_then(|version| Version::parse(version.trim()).ok())
}

fn package_bin(prefix: &Path, package: &str, command: &str) -> Option<String> {
    let manifest = read_package_json(prefix, package)?;
    match manifest.get("bin")? {
        Value::String(bin) => {
            let basename = package.rsplit('/').next().unwrap_or(package);
            if command == basename || command == package {
                Some(bin.trim().to_string())
            } else {
                None
            }
        }
        Value::Object(bins) => bins
            .get(command)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|bin| !bin.is_empty())
            .map(str::to_string),
        _ => None,
    }
}

fn npm_cli_for_node(node: &Path) -> Option<PathBuf> {
    let dir = node.parent()?;
    [
        dir.join("node_modules")
            .join("npm")
            .join("bin")
            .join("npm-cli.js"),
        dir.join("..")
            .join("lib")
            .join("node_modules")
            .join("npm")
            .join("bin")
            .join("npm-cli.js"),
    ]
    .into_iter()
    .find(|path| path.is_file())
}

fn command_text(command: &mut Command) -> Result<String, String> {
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    let output = command
        .stdin(Stdio::null())
        .output()
        .map_err(|err| format!("无法启动命令：{err}"))?;
    if !output.status.success() {
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = if stderr.trim().is_empty() {
            stdout.trim()
        } else {
            stderr.trim()
        };
        return Err(format!("命令退出码 {:?}：{detail}", output.status.code()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn probe_node_version(node: &Path) -> Result<Version, String> {
    let mut command = Command::new(node);
    command.arg("--version");
    let text = command_text(&mut command)?;
    version_from_text(&text).ok_or_else(|| format!("无法解析 {node:?} --version 的输出：{text:?}"))
}

pub(crate) fn probe_pnpm() -> PnpmProbe {
    let shim = pick_executable(&where_paths(PNPM_COMMAND));
    let mut command = Command::new("cmd");
    command.args(["/C", PNPM_COMMAND, "--version"]);
    match command_text(&mut command) {
        Ok(text) => match version_from_text(&text) {
            Some(version) => PnpmProbe {
                shim,
                version: Some(version),
                error: None,
            },
            None => PnpmProbe {
                shim,
                version: None,
                error: Some(format!("无法解析 pnpm --version 的输出：{text:?}")),
            },
        },
        Err(error) => PnpmProbe {
            shim,
            version: None,
            error: Some(error),
        },
    }
}

#[derive(Debug, Clone)]
pub(crate) struct PnpmProbe {
    pub shim: Option<PathBuf>,
    pub version: Option<Version>,
    pub error: Option<String>,
}

impl PnpmProbe {
    pub(crate) fn available(&self) -> bool {
        self.version.is_some()
    }

    pub(crate) fn missing(&self) -> bool {
        self.shim.is_none() && self.version.is_none()
    }
}

/// Probe the installed DSH. `home` is only used for `dsh --version`, exactly as
/// the Host will use it, so custom home configuration is reflected here.
pub(crate) fn probe(home: &Path) -> Probe {
    let shim = pick_executable(&where_paths(DSH_COMMAND));
    let prefix = shim
        .as_deref()
        .and_then(Path::parent)
        .map(Path::to_path_buf);
    let package_version = prefix
        .as_deref()
        .and_then(|prefix| read_package_version(prefix, DSH_PACKAGE));

    let (version, version_error) = match bootstrap::run_dsh(&["--version"], home) {
        Ok(text) => {
            let version = version_from_text(&text);
            let error = if version.is_none() {
                Some(format!(
                    "无法解析 dsh --version 的输出：{}",
                    truncate(text.trim(), 300)
                ))
            } else {
                None
            };
            (version, error)
        }
        Err(err) => (None, Some(err.detail)),
    };

    let node = shim
        .as_deref()
        .and_then(node_from_shim)
        .or_else(|| pick_executable(&where_paths("node")));
    let node_version = node
        .as_deref()
        .and_then(|node| probe_node_version(node).ok());
    let npm_cli = node.as_deref().and_then(npm_cli_for_node);

    Probe {
        shim,
        prefix,
        version,
        version_error,
        package_version,
        node,
        node_version,
        npm_cli,
    }
}

// ---------------------------------------------------------------------------
// npm invocation and shim writing
// ---------------------------------------------------------------------------

#[derive(Debug, Default)]
struct NpmRun {
    stdout: String,
    stderr: String,
}

impl NpmRun {
    fn summary(&self, max: usize) -> String {
        let mut text = String::new();
        if !self.stderr.trim().is_empty() {
            text.push_str(self.stderr.trim());
        }
        if !self.stdout.trim().is_empty() {
            if !text.is_empty() {
                text.push('\n');
            }
            text.push_str(self.stdout.trim());
        }
        truncate(&text, max)
    }
}

fn truncate(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        return text.to_string();
    }
    text.chars().skip(count - max).collect()
}

fn npm_install_args(prefix: &Path, spec: &str) -> Vec<String> {
    vec![
        "install".into(),
        "--global".into(),
        "--prefix".into(),
        prefix.to_string_lossy().to_string(),
        "--no-audit".into(),
        "--no-fund".into(),
        spec.into(),
    ]
}

fn npm_uninstall_args(prefix: &Path, package: &str) -> Vec<String> {
    vec![
        "uninstall".into(),
        "--global".into(),
        "--prefix".into(),
        prefix.to_string_lossy().to_string(),
        "--no-audit".into(),
        "--no-fund".into(),
        package.into(),
    ]
}

fn npm_rebuild_args(prefix: &Path, packages: &[String]) -> Vec<String> {
    vec![
        "rebuild".into(),
        "--global".into(),
        "--prefix".into(),
        prefix.to_string_lossy().to_string(),
        format!("--allow-scripts={}", packages.join(",")),
    ]
}

/// npm 11.19+ skips dependency lifecycle scripts that were not explicitly
/// approved, but prints the exact `--allow-scripts=<names>` list in its warning.
/// Reuse that list instead of hard-coding packages: DSH's native helper deps can
/// change with every release. Names are passed as one argv entry, never through
/// a shell.
fn skipped_install_scripts(run: &NpmRun) -> Vec<String> {
    for text in [&run.stderr, &run.stdout] {
        let Some(flag) = text.find("--allow-scripts=") else {
            continue;
        };
        let prefix = &text[..flag];
        if !prefix.contains("npm warn install-scripts")
            || !prefix.contains("not yet covered by allowScripts")
        {
            continue;
        }
        let rest = &text[flag + "--allow-scripts=".len()..];
        let list = rest
            .split(|c: char| c.is_whitespace() || matches!(c, '`' | '\'' | '"' | '(' | ')'))
            .next()
            .unwrap_or("");
        let mut names = Vec::new();
        for name in list.split(',') {
            let name = name.trim();
            if name.is_empty()
                || name.len() > 214
                || !name.chars().all(|c| {
                    c.is_ascii_alphanumeric()
                        || matches!(c, '@' | '/' | '_' | '.' | '-' | '+' | '|' | '~')
                })
            {
                continue;
            }
            if !names.iter().any(|existing| existing == name) {
                names.push(name.to_string());
            }
        }
        if !names.is_empty() {
            return names;
        }
    }
    Vec::new()
}

fn npm_says_install_scripts_were_skipped(run: &NpmRun) -> bool {
    [&run.stderr, &run.stdout]
        .iter()
        .any(|text| text.contains("not yet covered by allowScripts"))
}

fn npm_execute(
    toolchain: &Toolchain,
    args: &[String],
    label: &str,
    log_dir: &Path,
) -> Result<NpmRun, String> {
    fs::create_dir_all(log_dir)
        .map_err(|err| format!("无法创建安装日志目录 {}：{err}", log_dir.display()))?;
    let stdout_path = log_dir.join(format!("{label}.stdout.log"));
    let stderr_path = log_dir.join(format!("{label}.stderr.log"));
    let stdout_file = fs::File::create(&stdout_path)
        .map_err(|err| format!("无法创建 {}：{err}", stdout_path.display()))?;
    let stderr_file = fs::File::create(&stderr_path)
        .map_err(|err| format!("无法创建 {}：{err}", stderr_path.display()))?;

    let mut command = Command::new(&toolchain.node);
    command
        .arg(&toolchain.npm_cli)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout_file))
        .stderr(Stdio::from(stderr_file))
        .env("NO_COLOR", "1")
        .env("npm_config_update_notifier", "false");
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    let mut child = command.spawn().map_err(|err| {
        format!(
            "无法启动 npm（{} {}）：{err}",
            toolchain.node.display(),
            toolchain.npm_cli.display()
        )
    })?;
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if started.elapsed() >= INSTALL_TIMEOUT {
                    crate::kill_process_tree(child.id());
                    let _ = child.kill();
                    let _ = child.wait();
                    let run = read_npm_logs(&stdout_path, &stderr_path);
                    return Err(format!(
                        "npm 安装超过 {} 分钟，已终止。{}",
                        INSTALL_TIMEOUT.as_secs() / 60,
                        run.summary(1200)
                    ));
                }
                thread::sleep(Duration::from_millis(200));
            }
            Err(err) => {
                crate::kill_process_tree(child.id());
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("等待 npm 退出失败：{err}"));
            }
        }
    };

    let run = read_npm_logs(&stdout_path, &stderr_path);
    if !status.success() {
        return Err(npm_failure(status, &run));
    }
    Ok(run)
}

fn read_npm_logs(stdout_path: &Path, stderr_path: &Path) -> NpmRun {
    NpmRun {
        stdout: fs::read_to_string(stdout_path).unwrap_or_default(),
        stderr: fs::read_to_string(stderr_path).unwrap_or_default(),
    }
}

fn npm_failure(status: ExitStatus, run: &NpmRun) -> String {
    let code = status
        .code()
        .map(|code| code.to_string())
        .unwrap_or_else(|| "unknown".to_string());
    let summary = run.summary(1200);
    if summary.is_empty() {
        format!("npm 安装失败（退出码 {code}）")
    } else {
        format!("npm 安装失败（退出码 {code}）：{summary}")
    }
}

fn npm_install(
    toolchain: &Toolchain,
    spec: &str,
    label: &str,
    log_dir: &Path,
) -> Result<NpmRun, String> {
    let args = npm_install_args(&toolchain.prefix, spec);
    let first = npm_execute(toolchain, &args, label, log_dir)?;
    let allow = skipped_install_scripts(&first);
    if allow.is_empty() {
        if npm_says_install_scripts_were_skipped(&first) {
            return Err(format!(
                "npm 跳过了依赖的安装脚本，但输出里没有可用的 --allow-scripts 列表；无法确认原生组件已安装。{}",
                first.summary(800)
            ));
        }
        return Ok(first);
    }
    crate::log(&format!(
        "npm skipped install scripts for {}; approving those packages once and rebuilding",
        allow.join(",")
    ));
    let rebuild = npm_execute(
        toolchain,
        &npm_rebuild_args(&toolchain.prefix, &allow),
        &format!("{label}-scripts"),
        log_dir,
    )
    .map_err(|err| format!("npm 包已写入，但执行被跳过的依赖安装脚本失败：{err}"))?;
    if npm_says_install_scripts_were_skipped(&rebuild) {
        return Err(format!(
            "npm rebuild 后仍有依赖安装脚本被跳过：{}",
            rebuild.summary(800)
        ));
    }
    let mut combined = first;
    combined.stdout.push('\n');
    combined.stdout.push_str(&rebuild.stdout);
    combined.stderr.push('\n');
    combined.stderr.push_str(&rebuild.stderr);
    Ok(combined)
}

fn npm_uninstall(
    toolchain: &Toolchain,
    package: &str,
    label: &str,
    log_dir: &Path,
) -> Result<NpmRun, String> {
    let args = npm_uninstall_args(&toolchain.prefix, package);
    npm_execute(toolchain, &args, label, log_dir)
}

fn node_run_version(
    toolchain: &Toolchain,
    package: &str,
    bin_relative: &str,
) -> Result<Version, String> {
    let bin = package_dir(&toolchain.prefix, package).join(bin_relative);
    let mut command = Command::new(&toolchain.node);
    command.arg(&bin).arg("--version");
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    let output = command
        .stdin(Stdio::null())
        .output()
        .map_err(|err| format!("无法运行 {} --version：{err}", bin.display()))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let detail = if stderr.trim().is_empty() {
            stdout.trim()
        } else {
            stderr.trim()
        };
        return Err(format!(
            "{} --version 失败（退出码 {:?}）：{detail}",
            bin.display(),
            output.status.code()
        ));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    version_from_text(&text).ok_or_else(|| {
        format!(
            "无法解析 {} --version 的输出：{}",
            bin.display(),
            truncate(text.trim(), 300)
        )
    })
}

fn shim_paths(prefix: &Path, command: &str) -> [PathBuf; 3] {
    [
        prefix.join(command),
        prefix.join(format!("{command}.cmd")),
        prefix.join(format!("{command}.ps1")),
    ]
}

fn percent_escape(value: &str) -> String {
    value.replace('%', "%%")
}

fn single_quote_powershell(value: &str) -> String {
    value.replace('\'', "''")
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn relative_bin_for_shim(prefix: &Path, bin: &Path, command: &str) -> Result<String, String> {
    let relative = bin.strip_prefix(prefix).map_err(|_| {
        format!(
            "{command} 的 bin 路径 {} 不在 npm 前缀 {} 内",
            bin.display(),
            prefix.display()
        )
    })?;
    let parts: Vec<String> = relative
        .components()
        .filter_map(|component| match component {
            std::path::Component::Normal(part) => Some(part.to_string_lossy().to_string()),
            std::path::Component::CurDir => None,
            _ => Some("..".to_string()),
        })
        .collect();
    Ok(parts.join("/"))
}

fn write_launcher_shims(
    prefix: &Path,
    command: &str,
    node: &Path,
    bin: &Path,
) -> Result<(), String> {
    let bin_relative = relative_bin_for_shim(prefix, bin, command)?;
    let bin_for_cmd = bin_relative.replace('/', "\\");
    let node_text = node.to_string_lossy();
    let node_cmd = percent_escape(&node_text);
    let node_ps = single_quote_powershell(&node_text);

    let mut cmd_text = String::new();
    cmd_text.push_str("@ECHO off\r\n");
    cmd_text.push_str(&format!("\"{node_cmd}\" \"%~dp0{bin_for_cmd}\" %*\r\n"));

    let mut ps_text = String::new();
    ps_text.push_str(&format!(
        "& '{node_ps}' \"$PSScriptRoot\\{bin_for_cmd}\" @args\r\n"
    ));
    let mut ps_bytes = vec![0xEF, 0xBB, 0xBF];
    ps_bytes.extend_from_slice(ps_text.as_bytes());

    let posix_text = format!(
        "#!/bin/sh\nexec {node} \"$(dirname \"$0\")/{bin_relative}\" \"$@\"\n",
        node = shell_quote(&node_text)
    );

    let [sh_path, cmd_path, ps1_path] = shim_paths(prefix, command);
    fs::write(&sh_path, posix_text)
        .map_err(|err| format!("无法写入 {}：{err}", sh_path.display()))?;
    fs::write(&cmd_path, cmd_text.as_bytes())
        .map_err(|err| format!("无法写入 {}：{err}", cmd_path.display()))?;
    fs::write(&ps1_path, ps_bytes)
        .map_err(|err| format!("无法写入 {}：{err}", ps1_path.display()))?;
    Ok(())
}

fn write_package_shims(
    prefix: &Path,
    package: &str,
    command: &str,
    node: &Path,
    bin_relative: &str,
) -> Result<(), String> {
    let bin = package_dir(prefix, package).join(bin_relative);
    write_launcher_shims(prefix, command, node, &bin)
}

struct ShimSnapshot {
    files: Vec<(PathBuf, Option<Vec<u8>>)>,
}

impl ShimSnapshot {
    fn capture(prefix: &Path, command: &str) -> Result<Self, String> {
        let mut files = Vec::new();
        for path in shim_paths(prefix, command) {
            match fs::read(&path) {
                Ok(bytes) => files.push((path, Some(bytes))),
                Err(err) if err.kind() == io::ErrorKind::NotFound => files.push((path, None)),
                Err(err) => return Err(format!("无法读取现有 shim {}：{err}", path.display())),
            }
        }
        Ok(Self { files })
    }

    fn restore(&self) -> Result<(), String> {
        let mut errors = Vec::new();
        for (path, content) in &self.files {
            let result = match content {
                Some(bytes) => fs::write(path, bytes),
                None => match fs::remove_file(path) {
                    Ok(()) => Ok(()),
                    Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
                    Err(err) => Err(err),
                },
            };
            if let Err(err) = result {
                errors.push(format!("{}：{err}", path.display()));
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("；"))
        }
    }
}

// ---------------------------------------------------------------------------
// install orchestration with verification and rollback
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Rollback {
    NotNeeded,
    Restored,
    Failed(String),
}

#[derive(Debug)]
pub(crate) struct InstallError {
    pub message: String,
    pub rollback: Rollback,
}

impl InstallError {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            rollback: Rollback::NotNeeded,
        }
    }

    fn with_rollback(message: impl Into<String>, rollback: Rollback) -> Self {
        Self {
            message: message.into(),
            rollback,
        }
    }
}

impl fmt::Display for InstallError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.message)?;
        match &self.rollback {
            Rollback::NotNeeded => Ok(()),
            Rollback::Restored => write!(f, "。安装前的包版本与启动器已恢复"),
            Rollback::Failed(detail) => write!(f, "。回滚未能完成：{detail}"),
        }
    }
}

#[derive(Debug)]
pub(crate) struct InstallOutcome {
    pub version: Version,
}

struct InstallGuard;

impl InstallGuard {
    fn enter() -> Result<Self, InstallError> {
        if INSTALLING.swap(true, Ordering::SeqCst) {
            return Err(InstallError::new("已有另一个 DSH/pnpm 安装正在进行"));
        }
        Ok(Self)
    }
}

impl Drop for InstallGuard {
    fn drop(&mut self) {
        INSTALLING.store(false, Ordering::SeqCst);
    }
}

pub(crate) struct SetupGuard;

impl Drop for SetupGuard {
    fn drop(&mut self) {
        SETUP_ACTIVE.store(false, Ordering::SeqCst);
    }
}

/// Block tray actions while the compatibility dialog is open as well as while
/// an install is running, so a second launch cannot race the user's choice.
pub(crate) fn begin_setup() -> Option<SetupGuard> {
    if INSTALLING.load(Ordering::SeqCst) {
        return None;
    }
    if SETUP_ACTIVE.swap(true, Ordering::SeqCst) {
        return None;
    }
    Some(SetupGuard)
}

pub(crate) fn is_busy() -> bool {
    INSTALLING.load(Ordering::SeqCst) || SETUP_ACTIVE.load(Ordering::SeqCst)
}

trait InstallOps {
    fn npm_install(
        &self,
        toolchain: &Toolchain,
        spec: &str,
        label: &str,
        log_dir: &Path,
    ) -> Result<NpmRun, String>;

    fn npm_uninstall(
        &self,
        toolchain: &Toolchain,
        package: &str,
        label: &str,
        log_dir: &Path,
    ) -> Result<NpmRun, String>;

    fn cli_version(
        &self,
        toolchain: &Toolchain,
        package: &str,
        bin_relative: &str,
    ) -> Result<Version, String>;
}

struct RealOps;

impl InstallOps for RealOps {
    fn npm_install(
        &self,
        toolchain: &Toolchain,
        spec: &str,
        label: &str,
        log_dir: &Path,
    ) -> Result<NpmRun, String> {
        npm_install(toolchain, spec, label, log_dir)
    }

    fn npm_uninstall(
        &self,
        toolchain: &Toolchain,
        package: &str,
        label: &str,
        log_dir: &Path,
    ) -> Result<NpmRun, String> {
        npm_uninstall(toolchain, package, label, log_dir)
    }

    fn cli_version(
        &self,
        toolchain: &Toolchain,
        package: &str,
        bin_relative: &str,
    ) -> Result<Version, String> {
        node_run_version(toolchain, package, bin_relative)
    }
}

fn restore_after_failure(
    context: &InstallContext,
    snapshot: &ShimSnapshot,
    previous: Option<&Version>,
    ops: &dyn InstallOps,
    log_dir: &Path,
    rollback_label: &str,
) -> Rollback {
    let package_ok = match previous {
        Some(previous) => {
            if read_package_version(&context.toolchain.prefix, DSH_PACKAGE).as_ref()
                == Some(previous)
            {
                true
            } else {
                match ops.npm_install(
                    &context.toolchain,
                    &format!("{DSH_PACKAGE}@{previous}"),
                    rollback_label,
                    log_dir,
                ) {
                    Ok(_) => {
                        read_package_version(&context.toolchain.prefix, DSH_PACKAGE).as_ref()
                            == Some(previous)
                    }
                    Err(err) => {
                        crate::log(&format!("dsh rollback package install failed: {err}"));
                        false
                    }
                }
            }
        }
        None => match ops.npm_uninstall(&context.toolchain, DSH_PACKAGE, rollback_label, log_dir) {
            Ok(_) => read_package_version(&context.toolchain.prefix, DSH_PACKAGE).is_none(),
            Err(err) => {
                crate::log(&format!("dsh rollback uninstall failed: {err}"));
                false
            }
        },
    };
    let shim_result = snapshot.restore();
    if let Err(err) = &shim_result {
        crate::log(&format!("dsh rollback shim restore failed: {err}"));
    }
    match (package_ok, shim_result) {
        (true, Ok(())) => Rollback::Restored,
        (package_ok, shim_result) => {
            let mut details = Vec::new();
            if !package_ok {
                details.push("DSH npm 包未能回到安装前版本".to_string());
            }
            if let Err(err) = shim_result {
                details.push(format!("shim 未能恢复：{err}"));
            }
            Rollback::Failed(details.join("；"))
        }
    }
}

fn verify_package(context: &InstallContext, target: &Version) -> Result<String, String> {
    let installed = read_package_version(&context.toolchain.prefix, DSH_PACKAGE);
    if installed.as_ref() != Some(target) {
        return Err(format!(
            "安装后的 DSH 包版本是 {}，不是目标 {target}",
            installed
                .map(|version| version.to_string())
                .unwrap_or_else(|| "未知".to_string())
        ));
    }
    package_bin(&context.toolchain.prefix, DSH_PACKAGE, DSH_COMMAND)
        .ok_or_else(|| "安装后的 DSH package.json 中缺少 dsh bin".to_string())
}

fn check_installed_node_requirement(
    toolchain: &Toolchain,
    node_requirement: Option<&str>,
) -> Result<(), String> {
    if let Some(range) = node_requirement {
        if !range_matches(range, &toolchain.node_version, false)? {
            return Err(format!(
                "当前 Node {} 不满足要求的 {range}",
                toolchain.node_version
            ));
        }
    }
    Ok(())
}

fn install_dsh_with(
    context: &InstallContext,
    known_good: &KnownGood,
    support_range: &str,
    log_dir: &Path,
    ops: &dyn InstallOps,
) -> Result<InstallOutcome, InstallError> {
    let target = recommended_target(known_good, support_range).map_err(InstallError::new)?;
    check_installed_node_requirement(&context.toolchain, known_good.node.as_deref())
        .map_err(InstallError::new)?;
    let _guard = InstallGuard::enter()?;
    let snapshot = match ShimSnapshot::capture(&context.toolchain.prefix, DSH_COMMAND) {
        Ok(snapshot) => snapshot,
        Err(err) => return Err(InstallError::new(err)),
    };
    crate::log(&format!(
        "dsh install: installing {DSH_PACKAGE}@{target} into {} with {} (current {})",
        context.toolchain.prefix.display(),
        context.toolchain.node.display(),
        context.current_package_version
    ));

    let spec = format!("{DSH_PACKAGE}@{target}");
    let run = match ops.npm_install(&context.toolchain, &spec, "dsh-install", log_dir) {
        Ok(run) => run,
        Err(err) => {
            crate::log(&format!("dsh install npm failed: {err}"));
            let rollback = restore_after_failure(
                context,
                &snapshot,
                Some(&context.current_package_version),
                ops,
                log_dir,
                "dsh-install-rollback",
            );
            return Err(InstallError::with_rollback(err, rollback));
        }
    };
    if let Some(summary) = Some(run.summary(800)).filter(|text| !text.is_empty()) {
        crate::log(&format!("dsh install npm output: {summary}"));
    }

    if let Err(err) = verify_package(context, &target) {
        crate::log(&format!("dsh install verification failed: {err}"));
        let rollback = restore_after_failure(
            context,
            &snapshot,
            Some(&context.current_package_version),
            ops,
            log_dir,
            "dsh-install-rollback",
        );
        return Err(InstallError::with_rollback(err, rollback));
    }
    let bin = match package_bin(&context.toolchain.prefix, DSH_PACKAGE, DSH_COMMAND) {
        Some(bin) => bin,
        None => {
            let rollback = restore_after_failure(
                context,
                &snapshot,
                Some(&context.current_package_version),
                ops,
                log_dir,
                "dsh-install-rollback",
            );
            return Err(InstallError::with_rollback(
                "安装后的 DSH 缺少 dsh bin",
                rollback,
            ));
        }
    };
    if let Err(err) = write_package_shims(
        &context.toolchain.prefix,
        DSH_PACKAGE,
        DSH_COMMAND,
        &context.toolchain.node,
        &bin,
    ) {
        crate::log(&format!("dsh install shim write failed: {err}"));
        let rollback = restore_after_failure(
            context,
            &snapshot,
            Some(&context.current_package_version),
            ops,
            log_dir,
            "dsh-install-rollback",
        );
        return Err(InstallError::with_rollback(err, rollback));
    }

    match ops.cli_version(&context.toolchain, DSH_PACKAGE, &bin) {
        Ok(version) if version == target => {
            crate::log(&format!("dsh install: {target} installed and verified"));
            Ok(InstallOutcome { version })
        }
        Ok(version) => {
            let message = format!("安装后 dsh --version 返回 {version}，不是目标 {target}");
            crate::log(message.as_str());
            let rollback = restore_after_failure(
                context,
                &snapshot,
                Some(&context.current_package_version),
                ops,
                log_dir,
                "dsh-install-rollback",
            );
            Err(InstallError::with_rollback(message, rollback))
        }
        Err(err) => {
            crate::log(&format!("dsh install CLI verification failed: {err}"));
            let rollback = restore_after_failure(
                context,
                &snapshot,
                Some(&context.current_package_version),
                ops,
                log_dir,
                "dsh-install-rollback",
            );
            Err(InstallError::with_rollback(err, rollback))
        }
    }
}

pub(crate) fn install_dsh(
    context: &InstallContext,
    known_good: &KnownGood,
    support_range: &str,
    log_dir: &Path,
) -> Result<InstallOutcome, InstallError> {
    install_dsh_with(context, known_good, support_range, log_dir, &RealOps)
}

fn install_pnpm_with(
    toolchain: &Toolchain,
    target: &Version,
    node_requirement: Option<&str>,
    log_dir: &Path,
    ops: &dyn InstallOps,
) -> Result<InstallOutcome, InstallError> {
    check_installed_node_requirement(toolchain, node_requirement).map_err(InstallError::new)?;
    let _guard = InstallGuard::enter()?;
    let previous = read_package_version(&toolchain.prefix, PNPM_PACKAGE);
    let snapshot =
        ShimSnapshot::capture(&toolchain.prefix, PNPM_COMMAND).map_err(InstallError::new)?;
    crate::log(&format!(
        "pnpm install: installing {PNPM_PACKAGE}@{target} into {} with {}",
        toolchain.prefix.display(),
        toolchain.node.display()
    ));
    let spec = format!("{PNPM_PACKAGE}@{target}");
    let run = match ops.npm_install(toolchain, &spec, "pnpm-install", log_dir) {
        Ok(run) => run,
        Err(err) => {
            let rollback =
                restore_pnpm_after_failure(toolchain, &snapshot, previous.as_ref(), ops, log_dir);
            return Err(InstallError::with_rollback(err, rollback));
        }
    };
    if let Some(summary) = Some(run.summary(800)).filter(|text| !text.is_empty()) {
        crate::log(&format!("pnpm install npm output: {summary}"));
    }
    let installed = read_package_version(&toolchain.prefix, PNPM_PACKAGE);
    if installed.as_ref() != Some(target) {
        let message = format!(
            "安装后的 pnpm 包版本是 {}，不是目标 {target}",
            installed
                .map(|version| version.to_string())
                .unwrap_or_else(|| "未知".to_string())
        );
        let rollback =
            restore_pnpm_after_failure(toolchain, &snapshot, previous.as_ref(), ops, log_dir);
        return Err(InstallError::with_rollback(message, rollback));
    }
    let Some(bin) = package_bin(&toolchain.prefix, PNPM_PACKAGE, PNPM_COMMAND) else {
        let rollback =
            restore_pnpm_after_failure(toolchain, &snapshot, previous.as_ref(), ops, log_dir);
        return Err(InstallError::with_rollback(
            "安装后的 pnpm 缺少 pnpm bin",
            rollback,
        ));
    };
    if let Err(err) = write_package_shims(
        &toolchain.prefix,
        PNPM_PACKAGE,
        PNPM_COMMAND,
        &toolchain.node,
        &bin,
    ) {
        let rollback =
            restore_pnpm_after_failure(toolchain, &snapshot, previous.as_ref(), ops, log_dir);
        return Err(InstallError::with_rollback(err, rollback));
    }
    match ops.cli_version(toolchain, PNPM_PACKAGE, &bin) {
        Ok(version) if version == *target => {
            crate::log(&format!("pnpm install: {target} installed and verified"));
            Ok(InstallOutcome { version })
        }
        Ok(version) => {
            let message = format!("安装后 pnpm --version 返回 {version}，不是目标 {target}");
            let rollback =
                restore_pnpm_after_failure(toolchain, &snapshot, previous.as_ref(), ops, log_dir);
            Err(InstallError::with_rollback(message, rollback))
        }
        Err(err) => {
            let rollback =
                restore_pnpm_after_failure(toolchain, &snapshot, previous.as_ref(), ops, log_dir);
            Err(InstallError::with_rollback(err, rollback))
        }
    }
}

fn restore_pnpm_after_failure(
    toolchain: &Toolchain,
    snapshot: &ShimSnapshot,
    previous: Option<&Version>,
    ops: &dyn InstallOps,
    log_dir: &Path,
) -> Rollback {
    let package_ok = match previous {
        Some(previous) => {
            if read_package_version(&toolchain.prefix, PNPM_PACKAGE).as_ref() == Some(previous) {
                true
            } else {
                match ops.npm_install(
                    toolchain,
                    &format!("{PNPM_PACKAGE}@{previous}"),
                    "pnpm-install-rollback",
                    log_dir,
                ) {
                    Ok(_) => {
                        read_package_version(&toolchain.prefix, PNPM_PACKAGE).as_ref()
                            == Some(previous)
                    }
                    Err(err) => {
                        crate::log(&format!("pnpm rollback install failed: {err}"));
                        false
                    }
                }
            }
        }
        None => {
            if !package_dir(&toolchain.prefix, PNPM_PACKAGE).exists() {
                true
            } else {
                match ops.npm_uninstall(toolchain, PNPM_PACKAGE, "pnpm-install-rollback", log_dir) {
                    Ok(_) => read_package_version(&toolchain.prefix, PNPM_PACKAGE).is_none(),
                    Err(err) => {
                        crate::log(&format!("pnpm rollback uninstall failed: {err}"));
                        false
                    }
                }
            }
        }
    };
    let shim_result = snapshot.restore();
    if let Err(err) = &shim_result {
        crate::log(&format!("pnpm rollback shim restore failed: {err}"));
    }
    match (package_ok, shim_result) {
        (true, Ok(())) => Rollback::Restored,
        (package_ok, shim_result) => {
            let mut details = Vec::new();
            if !package_ok {
                details.push("pnpm npm 包未能回到安装前状态".to_string());
            }
            if let Err(err) = shim_result {
                details.push(format!("shim 未能恢复：{err}"));
            }
            Rollback::Failed(details.join("；"))
        }
    }
}

pub(crate) fn install_pnpm(
    toolchain: &Toolchain,
    target: &Version,
    node_requirement: Option<&str>,
    log_dir: &Path,
) -> Result<InstallOutcome, InstallError> {
    install_pnpm_with(toolchain, target, node_requirement, log_dir, &RealOps)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn v(text: &str) -> Version {
        Version::parse(text).unwrap()
    }

    /// Install guards are process-wide in production; serialize tests that
    /// exercise them so the test runner's threads cannot see each other's
    /// in-flight install.
    fn serial_install_test() -> std::sync::MutexGuard<'static, ()> {
        static LOCK: Mutex<()> = Mutex::new(());
        LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    #[test]
    fn dsh_range_uses_npm_include_prerelease_semantics() {
        let range = ">=0.3.0-rc.1 <0.4.0";
        for accepted in [
            "0.3.0-rc.1",
            "0.3.0-rc.4",
            "0.3.0",
            "0.3.1-rc.1",
            "0.3.1",
            "0.4.0-rc.1",
        ] {
            assert!(
                range_matches(range, &v(accepted), true).unwrap(),
                "{accepted} should satisfy {range} with includePrerelease"
            );
        }
        for rejected in ["0.2.2-rc.5", "0.4.0"] {
            assert!(
                !range_matches(range, &v(rejected), true).unwrap(),
                "{rejected} should not satisfy {range}"
            );
        }
        assert!(!range_matches(range, &v("0.4.0-rc.1"), false).unwrap());
        assert!(range_matches(range, &v("0.3.0-rc.4"), false).unwrap());
        assert!(range_matches(range, &v("0.3.0"), false).unwrap());
    }

    #[test]
    fn node_engine_alternation_matches_its_meaning() {
        let range = "^24.22.3 || >=26.13.1";
        for (version, expected) in [
            ("24.15.0", false),
            ("24.22.3", true),
            ("24.99.0", true),
            ("25.0.0", false),
            ("26.13.0", false),
            ("26.13.1", true),
            ("27.0.0", true),
        ] {
            assert_eq!(
                range_matches(range, &v(version), false).unwrap(),
                expected,
                "Node {version}"
            );
        }
        assert!(range_matches("^0.2.3 || ^1.2.0", &v("0.9.0"), false).is_ok());
        assert!(range_matches("not a range", &v("1.0.0"), true).is_err());
    }

    #[test]
    fn versions_are_extracted_from_real_command_output() {
        assert_eq!(version_from_text("0.3.0-rc.1\r\n"), Some(v("0.3.0-rc.1")));
        assert_eq!(version_from_text("v24.22.3\r\n"), Some(v("24.22.3")));
        assert_eq!(
            version_from_text("dsh 0.3.1 (node v24.22.3)"),
            Some(v("0.3.1"))
        );
        assert_eq!(
            version_from_text("node version dsh/0.3.0-rc.1"),
            Some(v("0.3.0-rc.1"))
        );
        assert_eq!(version_from_text("no version here"), None);
    }

    #[test]
    fn known_good_merges_shipped_and_embedded_fields() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(
            temp.path().join("known-good.json"),
            br#"{"dsh":"0.3.1","node":"^24.22.3 || >=26.13.1"}"#,
        )
        .unwrap();
        let loaded = load_known_good(temp.path()).unwrap();
        assert_eq!(loaded.dsh, "0.3.1");
        assert_eq!(loaded.node.as_deref(), Some("^24.22.3 || >=26.13.1"));
        assert!(loaded.pnpm.is_some());
        let fallback = load_known_good(&temp.path().join("missing")).unwrap();
        assert_eq!(fallback.dsh, "0.3.0-rc.4");
    }

    #[test]
    fn support_range_prefers_the_shipped_bundle_manifest() {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir_all(temp.path().join("bundle")).unwrap();
        fs::write(
            temp.path().join("bundle/package.json"),
            br#"{"engines":{"dsh":">=1.2.3 <2.0.0"}}"#,
        )
        .unwrap();
        assert_eq!(support_range(temp.path()).unwrap(), ">=1.2.3 <2.0.0");
        assert_eq!(
            support_range(&temp.path().join("missing")).unwrap(),
            ">=0.3.0-rc.1 <0.4.0"
        );
    }

    #[test]
    fn classification_only_blocks_versions_outside_the_range() {
        let base = Probe {
            shim: Some(PathBuf::from("dsh.cmd")),
            prefix: None,
            version: Some(v("0.3.1")),
            version_error: None,
            package_version: None,
            node: None,
            node_version: None,
            npm_cli: None,
        };
        assert_eq!(
            classify(&base, ">=0.3.0-rc.1 <0.4.0").unwrap(),
            Compatibility::Supported(v("0.3.1"))
        );
        let mut unsupported = base.clone();
        unsupported.version = Some(v("0.4.0"));
        assert_eq!(
            classify(&unsupported, ">=0.3.0-rc.1 <0.4.0").unwrap(),
            Compatibility::Unsupported(v("0.4.0"))
        );
        let mut missing = base.clone();
        missing.shim = None;
        missing.version = None;
        assert_eq!(
            classify(&missing, ">=0.3.0-rc.1 <0.4.0").unwrap(),
            Compatibility::Missing
        );
        let mut broken = base.clone();
        broken.version = None;
        broken.version_error = Some("exited 1".into());
        assert_eq!(
            classify(&broken, ">=0.3.0-rc.1 <0.4.0").unwrap(),
            Compatibility::Broken("exited 1".into())
        );
        assert!(classify(&base, "not a range").is_err());
    }

    #[test]
    fn one_click_install_requires_the_target_and_node_to_be_compatible() {
        let known_good = KnownGood {
            dsh: "0.3.0-rc.4".into(),
            node: Some("^24.22.3 || >=26.13.1".into()),
            pnpm: Some("11.22.0".into()),
        };
        assert_eq!(
            recommended_target(&known_good, ">=0.3.0-rc.1 <0.4.0").unwrap(),
            v("0.3.0-rc.4")
        );
        let mut out_of_range = known_good.clone();
        out_of_range.dsh = "0.4.0".into();
        assert!(recommended_target(&out_of_range, ">=0.3.0-rc.1 <0.4.0").is_err());
        let mut invalid = known_good.clone();
        invalid.dsh = "not-a-version".into();
        assert!(recommended_target(&invalid, ">=0.3.0-rc.1 <0.4.0").is_err());
    }

    #[test]
    fn npm_commands_pin_the_detected_prefix() {
        let prefix = Path::new(r"E:\some prefix\node_global");
        let install = npm_install_args(prefix, "@deepseek-ai/dsh@0.3.0-rc.1");
        assert_eq!(install[0], "install");
        assert_eq!(install[1], "--global");
        assert_eq!(install[2], "--prefix");
        assert_eq!(install[3], prefix.to_string_lossy());
        assert!(install.contains(&"--no-audit".to_string()));
        assert!(install.contains(&"--no-fund".to_string()));
        assert_eq!(install.last().unwrap(), "@deepseek-ai/dsh@0.3.0-rc.1");
        let remove = npm_uninstall_args(prefix, "pnpm");
        assert_eq!(remove[0], "uninstall");
        assert_eq!(remove.last().unwrap(), "pnpm");
    }

    #[test]
    fn npm_skipped_script_warning_becomes_an_exact_rebuild_approval() {
        let run = NpmRun {
            stdout: "changed 664 packages in 3m\n".into(),
            stderr: [
                "npm warn deprecated node-domexception@1.0.0: Use your platform's native DOMException instead",
                "npm warn install-scripts 4 packages have install scripts not yet covered by allowScripts:",
                "npm warn install-scripts   @deepseek-ai/dsh-subprocess-local@0.3.0-rc.1 (postinstall: node scripts/ensure-spawn-helper.mjs)",
                "npm warn install-scripts   koffi@3.1.1 (install: node ./cnoke.cjs -P . -D src/koffi --prebuild --release)",
                "npm warn install-scripts   node-pty@1.2.0-beta.15 (install: node scripts/prebuild.js || node-gyp rebuild; postinstall: node scripts/post-install.js)",
                "npm warn install-scripts   protobufjs@7.6.6 (postinstall: node scripts/postinstall)",
                "npm warn install-scripts",
                "npm warn install-scripts Run `npm install -g --allow-scripts=@deepseek-ai/dsh-subprocess-local,koffi,node-pty,protobufjs` to allow these scripts once, or `npm config set allow-scripts=@deepseek-ai/dsh-subprocess-local,koffi,node-pty,protobufjs --location=user` to allow them for all global installs.",
            ]
            .join("\n"),
        };
        let allow = skipped_install_scripts(&run);
        assert_eq!(
            allow,
            [
                "@deepseek-ai/dsh-subprocess-local",
                "koffi",
                "node-pty",
                "protobufjs"
            ]
        );
        assert!(npm_says_install_scripts_were_skipped(&run));

        let prefix = Path::new(r"E:\some prefix\node_global");
        let args = npm_rebuild_args(prefix, &allow);
        assert_eq!(args[0], "rebuild");
        assert_eq!(args[1], "--global");
        assert_eq!(args[2], "--prefix");
        assert_eq!(args[3], prefix.to_string_lossy());
        assert_eq!(
            args[4],
            "--allow-scripts=@deepseek-ai/dsh-subprocess-local,koffi,node-pty,protobufjs"
        );
        assert_eq!(args.len(), 5);
    }

    #[test]
    fn npm_install_without_the_script_policy_warning_is_not_rebuilt() {
        let run = NpmRun {
            stdout: "added 1 package in 2s\n".into(),
            stderr: "npm warn deprecated node-domexception@1.0.0\n".into(),
        };
        assert!(skipped_install_scripts(&run).is_empty());
        assert!(!npm_says_install_scripts_were_skipped(&run));

        let unreadable = NpmRun {
            stdout: String::new(),
            stderr: "npm warn install-scripts 1 packages have install scripts not yet covered by allowScripts:\n"
                .into(),
        };
        assert!(skipped_install_scripts(&unreadable).is_empty());
        assert!(npm_says_install_scripts_were_skipped(&unreadable));
    }

    #[test]
    fn command_selection_uses_where_directory_order_and_pathext_order() {
        let dir1 = Path::new(r"C:\first");
        let dir2 = Path::new(r"C:\second");
        assert_eq!(
            pick_executable(&[
                dir1.join("dsh"),
                dir1.join("dsh.bat"),
                dir1.join("dsh.cmd"),
                dir1.join("dsh.exe"),
            ]),
            Some(dir1.join("dsh.exe"))
        );
        // A later directory with .exe must not beat an earlier directory whose
        // executable is a .cmd; cmd resolves by PATH directory first.
        assert_eq!(
            pick_executable(&[dir1.join("dsh.cmd"), dir2.join("dsh.exe")]),
            Some(dir1.join("dsh.cmd"))
        );
        assert_eq!(pick_executable(&[dir1.join("dsh")]), None);
    }

    #[test]
    fn node_is_read_from_our_shim_or_found_on_path() {
        let temp = tempfile::tempdir().unwrap();
        let node_dir = temp.path().join("node with space");
        fs::create_dir_all(&node_dir).unwrap();
        let node = node_dir.join("node.exe");
        fs::write(&node, b"fake").unwrap();
        let shim = temp.path().join("dsh.cmd");
        fs::write(
            &shim,
            format!(
                "@ECHO off\r\n\"{}\" \"%~dp0node_modules\\@deepseek-ai\\dsh\\lib\\bin.js\" %*\r\n",
                node.display()
            ),
        )
        .unwrap();
        assert_eq!(node_from_shim(&shim), Some(node.clone()));
        // The stock npm shim resolves node from PATH, and the extensionless
        // POSIX shim has no .cmd node path.
        fs::write(&shim, "@ECHO off\r\n\"node\" \"%~dp0x.js\" %*\r\n").unwrap();
        assert_eq!(node_from_shim(&shim), None);
    }

    #[test]
    fn package_bins_and_versions_are_read_from_the_npm_layout() {
        let temp = tempfile::tempdir().unwrap();
        let package = package_dir(temp.path(), DSH_PACKAGE);
        fs::create_dir_all(&package).unwrap();
        fs::write(
            package.join("package.json"),
            br#"{"name":"@deepseek-ai/dsh","version":"0.3.0-rc.1","bin":{"dsh":"lib/bin.js"}}"#,
        )
        .unwrap();
        assert_eq!(
            read_package_version(temp.path(), DSH_PACKAGE),
            Some(v("0.3.0-rc.1"))
        );
        assert_eq!(
            package_bin(temp.path(), DSH_PACKAGE, "dsh").as_deref(),
            Some("lib/bin.js")
        );

        let single = temp.path().join("single");
        fs::create_dir_all(single.join("node_modules/one")).unwrap();
        fs::write(
            single.join("node_modules/one/package.json"),
            br#"{"name":"one","version":"1.0.0","bin":"cli.js"}"#,
        )
        .unwrap();
        assert_eq!(
            package_bin(&single, "one", "one").as_deref(),
            Some("cli.js")
        );
        assert_eq!(package_bin(&single, "one", "other"), None);
    }

    #[test]
    fn shims_are_written_for_cmd_powershell_and_posix_with_pinned_node() {
        let temp = tempfile::tempdir().unwrap();
        let prefix = temp.path().join("prefix");
        fs::create_dir_all(&prefix).unwrap();
        let node = temp.path().join("node folder").join("node.exe");
        fs::create_dir_all(node.parent().unwrap()).unwrap();
        fs::write(&node, b"fake").unwrap();
        let bin = prefix
            .join("node_modules")
            .join("@deepseek-ai")
            .join("dsh")
            .join("lib")
            .join("bin.js");
        write_launcher_shims(&prefix, "dsh", &node, &bin).unwrap();

        let cmd = fs::read_to_string(prefix.join("dsh.cmd")).unwrap();
        assert!(cmd.starts_with("@ECHO off\r\n"));
        assert!(cmd.contains(&format!("\"{}\"", node.display())));
        assert!(cmd.contains(r#"%~dp0node_modules\@deepseek-ai\dsh\lib\bin.js"#));

        let psx = fs::read(prefix.join("dsh.ps1")).unwrap();
        assert_eq!(&psx[..3], &[0xEF, 0xBB, 0xBF]);
        let ps = String::from_utf8(psx[3..].to_vec()).unwrap();
        assert!(ps.contains("$PSScriptRoot\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js"));
        assert!(ps.contains("node.exe'"));

        let sh = fs::read_to_string(prefix.join("dsh")).unwrap();
        assert!(sh.starts_with("#!/bin/sh\n"));
        assert!(!sh.contains("\r\n"));
        assert!(sh.contains("node_modules/@deepseek-ai/dsh/lib/bin.js"));
    }

    #[test]
    fn shim_snapshot_restores_bytes_and_removes_new_files() {
        let temp = tempfile::tempdir().unwrap();
        let prefix = temp.path();
        fs::write(prefix.join("dsh"), b"old-sh").unwrap();
        fs::write(prefix.join("dsh.cmd"), b"old-cmd").unwrap();
        let snapshot = ShimSnapshot::capture(prefix, "dsh").unwrap();
        fs::write(prefix.join("dsh"), b"new-sh").unwrap();
        fs::write(prefix.join("dsh.cmd"), b"new-cmd").unwrap();
        fs::write(prefix.join("dsh.ps1"), b"new-ps").unwrap();
        snapshot.restore().unwrap();
        assert_eq!(fs::read(prefix.join("dsh")).unwrap(), b"old-sh");
        assert_eq!(fs::read(prefix.join("dsh.cmd")).unwrap(), b"old-cmd");
        assert!(!prefix.join("dsh.ps1").exists());
    }

    fn install_fixture(
        target: &str,
        old: &str,
    ) -> (tempfile::TempDir, InstallContext, KnownGood, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let prefix = temp.path().join("prefix");
        let package = package_dir(&prefix, DSH_PACKAGE);
        fs::create_dir_all(&package).unwrap();
        fs::write(
            package.join("package.json"),
            format!(
                r#"{{"name":"@deepseek-ai/dsh","version":"{old}","bin":{{"dsh":"lib/bin.js"}}}}"#
            ),
        )
        .unwrap();
        fs::write(prefix.join("dsh.cmd"), b"old shim").unwrap();
        fs::create_dir_all(package.join("lib")).unwrap();
        fs::write(package.join("lib/bin.js"), b"// fake dsh").unwrap();
        let context = InstallContext {
            toolchain: Toolchain {
                prefix: prefix.clone(),
                node: temp.path().join("node.exe"),
                node_version: v("24.22.3"),
                npm_cli: temp.path().join("npm-cli.js"),
            },
            current_package_version: v(old),
        };
        let known_good = KnownGood {
            dsh: target.into(),
            node: Some("^24.22.3 || >=26.13.1".into()),
            pnpm: Some("11.22.0".into()),
        };
        let log_dir = temp.path().join("logs");
        (temp, context, known_good, log_dir)
    }

    struct FakeOps {
        calls: Mutex<Vec<String>>,
        cli_fails: bool,
    }

    impl FakeOps {
        fn new() -> Self {
            Self {
                calls: Mutex::new(Vec::new()),
                cli_fails: false,
            }
        }
    }

    fn write_version(prefix: &Path, package: &str, version: &str, with_bin: bool) {
        let manifest = if with_bin {
            format!(
                r#"{{"version":"{version}","bin":{{"dsh":"lib/bin.js","pnpm":"bin/pnpm.mjs"}}}}"#
            )
        } else {
            format!(r#"{{"version":"{version}"}}"#)
        };
        let path = package_manifest_path(prefix, package);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, manifest).unwrap();
    }

    impl InstallOps for FakeOps {
        fn npm_install(
            &self,
            toolchain: &Toolchain,
            spec: &str,
            _label: &str,
            _log_dir: &Path,
        ) -> Result<NpmRun, String> {
            self.calls.lock().unwrap().push(spec.to_string());
            let (package, version) = spec.rsplit_once('@').unwrap();
            let version = version.trim_start_matches('@');
            write_version(&toolchain.prefix, package, version, true);
            Ok(NpmRun::default())
        }

        fn npm_uninstall(
            &self,
            toolchain: &Toolchain,
            package: &str,
            _label: &str,
            _log_dir: &Path,
        ) -> Result<NpmRun, String> {
            self.calls
                .lock()
                .unwrap()
                .push(format!("uninstall {package}"));
            let dir = package_dir(&toolchain.prefix, package);
            if dir.exists() {
                fs::remove_dir_all(dir).unwrap();
            }
            Ok(NpmRun::default())
        }

        fn cli_version(
            &self,
            toolchain: &Toolchain,
            package: &str,
            _bin_relative: &str,
        ) -> Result<Version, String> {
            if self.cli_fails {
                return Err("fake CLI failure".into());
            }
            read_package_version(&toolchain.prefix, package)
                .ok_or_else(|| "no package version".into())
        }
    }

    #[test]
    fn install_succeeds_only_after_package_and_cli_verification() {
        let _serial = serial_install_test();
        let (_temp, context, known_good, log_dir) = install_fixture("0.3.0-rc.1", "0.2.2-rc.5");
        let ops = FakeOps::new();
        let outcome =
            install_dsh_with(&context, &known_good, ">=0.3.0-rc.1 <0.4.0", &log_dir, &ops).unwrap();
        assert_eq!(outcome.version, v("0.3.0-rc.1"));
        assert_eq!(
            read_package_version(&context.toolchain.prefix, DSH_PACKAGE),
            Some(v("0.3.0-rc.1"))
        );
        let shim = fs::read_to_string(context.toolchain.prefix.join("dsh.cmd")).unwrap();
        assert!(shim.contains("node_modules\\@deepseek-ai\\dsh\\lib\\bin.js"));
        assert!(shim.contains("node.exe"));
        assert_eq!(
            ops.calls.lock().unwrap().as_slice(),
            ["@deepseek-ai/dsh@0.3.0-rc.1"]
        );
    }

    #[test]
    fn install_refuses_a_node_below_the_shipped_requirement() {
        let (_temp, mut context, known_good, log_dir) = install_fixture("0.3.0-rc.1", "0.2.2-rc.5");
        context.toolchain.node_version = v("24.15.0");
        let ops = FakeOps::new();
        let err = install_dsh_with(&context, &known_good, ">=0.3.0-rc.1 <0.4.0", &log_dir, &ops)
            .unwrap_err();
        assert!(err.message.contains("Node 24.15.0"), "{err}");
        assert_eq!(err.rollback, Rollback::NotNeeded);
        assert!(ops.calls.lock().unwrap().is_empty());
    }

    #[test]
    #[cfg(windows)]
    #[ignore = "real npm network install into an isolated prefix; set AURAFOLIO_TEST_NODE and AURAFOLIO_TEST_NPM_CLI"]
    fn real_npm_install_into_an_isolated_prefix_runs_dsh_install_scripts() {
        let _serial = serial_install_test();
        let node = PathBuf::from(
            std::env::var("AURAFOLIO_TEST_NODE").expect("AURAFOLIO_TEST_NODE is not set"),
        );
        let npm_cli = PathBuf::from(
            std::env::var("AURAFOLIO_TEST_NPM_CLI").expect("AURAFOLIO_TEST_NPM_CLI is not set"),
        );
        let node_version = probe_node_version(&node).expect("read the test Node version");
        let temp = tempfile::tempdir().unwrap();
        // Keep npm's cache beside the isolated prefix: this test must not touch
        // the user's npm cache, and may run from a restricted workspace.
        let cache = temp.path().join("npm-cache");
        fs::create_dir_all(&cache).unwrap();
        std::env::set_var("npm_config_cache", &cache);
        let prefix = temp.path().join("prefix");
        let package = package_dir(&prefix, DSH_PACKAGE);
        fs::create_dir_all(&package).unwrap();
        fs::create_dir_all(package.join("lib")).unwrap();
        fs::write(
            package.join("package.json"),
            r#"{"name":"@deepseek-ai/dsh","version":"0.2.2-rc.5","bin":{"dsh":"lib/bin.js"}}"#,
        )
        .unwrap();
        fs::write(package.join("lib/bin.js"), b"// previous dsh").unwrap();
        fs::write(prefix.join("dsh.cmd"), b"old shim").unwrap();
        let context = InstallContext {
            toolchain: Toolchain {
                prefix: prefix.clone(),
                node,
                node_version,
                npm_cli,
            },
            current_package_version: v("0.2.2-rc.5"),
        };
        let known_good = KnownGood {
            dsh: "0.3.0-rc.4".into(),
            node: Some("^24.22.3 || >=26.13.1".into()),
            pnpm: Some("11.22.0".into()),
        };
        let log_dir = temp.path().join("logs");
        let outcome = install_dsh_with(
            &context,
            &known_good,
            ">=0.3.0-rc.1 <0.4.0",
            &log_dir,
            &RealOps,
        )
        .unwrap_or_else(|err| panic!("isolated real install failed: {err}"));
        assert_eq!(outcome.version, v("0.3.0-rc.4"));

        let install_err = fs::read_to_string(log_dir.join("dsh-install.stderr.log")).unwrap();
        assert!(
            install_err.contains("not yet covered by allowScripts"),
            "the npm install-scripts warning was not captured:\n{install_err}"
        );
        let script_log =
            fs::read_to_string(log_dir.join("dsh-install-scripts.stdout.log")).unwrap();
        assert!(
            script_log.contains("rebuilt dependencies successfully"),
            "npm rebuild output:\n{script_log}"
        );
        let build = prefix
            .join("node_modules")
            .join("@deepseek-ai")
            .join("dsh")
            .join("node_modules")
            .join("node-pty")
            .join("build");
        assert!(
            build.is_dir(),
            "the approved node-pty install script did not produce {}",
            build.display()
        );
        assert!(prefix.join("dsh.cmd").is_file());
    }

    #[test]
    fn failed_verification_restores_the_previous_package_and_shims() {
        let _serial = serial_install_test();
        let (_temp, context, known_good, log_dir) = install_fixture("0.3.0-rc.1", "0.2.2-rc.5");
        let mut ops = FakeOps::new();
        ops.cli_fails = true;
        let err = install_dsh_with(&context, &known_good, ">=0.3.0-rc.1 <0.4.0", &log_dir, &ops)
            .unwrap_err();
        assert_eq!(err.rollback, Rollback::Restored, "{err}");
        assert_eq!(
            read_package_version(&context.toolchain.prefix, DSH_PACKAGE),
            Some(v("0.2.2-rc.5"))
        );
        assert_eq!(
            fs::read(context.toolchain.prefix.join("dsh.cmd")).unwrap(),
            b"old shim"
        );
        assert_eq!(
            ops.calls.lock().unwrap().as_slice(),
            ["@deepseek-ai/dsh@0.3.0-rc.1", "@deepseek-ai/dsh@0.2.2-rc.5"]
        );
    }

    #[test]
    fn a_failed_install_keeps_the_previous_state_when_npm_did_not_change_it() {
        let _serial = serial_install_test();
        struct FailingOps;
        impl InstallOps for FailingOps {
            fn npm_install(
                &self,
                _toolchain: &Toolchain,
                _spec: &str,
                _label: &str,
                _log_dir: &Path,
            ) -> Result<NpmRun, String> {
                Err("network down".into())
            }
            fn npm_uninstall(
                &self,
                _toolchain: &Toolchain,
                _package: &str,
                _label: &str,
                _log_dir: &Path,
            ) -> Result<NpmRun, String> {
                Err("network down".into())
            }
            fn cli_version(
                &self,
                _toolchain: &Toolchain,
                _package: &str,
                _bin_relative: &str,
            ) -> Result<Version, String> {
                Ok(v("0.2.2-rc.5"))
            }
        }
        let (_temp, context, known_good, log_dir) = install_fixture("0.3.0-rc.1", "0.2.2-rc.5");
        let err = install_dsh_with(
            &context,
            &known_good,
            ">=0.3.0-rc.1 <0.4.0",
            &log_dir,
            &FailingOps,
        )
        .unwrap_err();
        assert!(err.message.contains("network down"));
        assert_eq!(err.rollback, Rollback::Restored);
        assert_eq!(
            read_package_version(&context.toolchain.prefix, DSH_PACKAGE),
            Some(v("0.2.2-rc.5"))
        );
        assert_eq!(
            fs::read(context.toolchain.prefix.join("dsh.cmd")).unwrap(),
            b"old shim"
        );
    }

    #[test]
    fn pnpm_rollback_removes_a_fresh_package_when_verification_fails() {
        let _serial = serial_install_test();
        let temp = tempfile::tempdir().unwrap();
        let prefix = temp.path().join("prefix");
        let toolchain = Toolchain {
            prefix: prefix.clone(),
            node: temp.path().join("node.exe"),
            node_version: v("24.22.3"),
            npm_cli: temp.path().join("npm-cli.js"),
        };
        let mut ops = FakeOps::new();
        ops.cli_fails = true;
        let err = install_pnpm_with(
            &toolchain,
            &v("11.22.0"),
            Some("^24.22.3 || >=26.13.1"),
            &temp.path().join("logs"),
            &ops,
        )
        .unwrap_err();
        assert_eq!(err.rollback, Rollback::Restored, "{err}");
        assert!(!package_dir(&prefix, PNPM_PACKAGE).exists());
    }
}
