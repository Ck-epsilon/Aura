//! Upgrade the official DSH CLI only after a complete, verified snapshot.
//!
//! Detection is read-only. A mutation begins only when the user presses the
//! upgrade button and only for an npm-compatible global tree at the prefix
//! that npm itself reports. The snapshot lives outside DSH_HOME and contains
//! both persistent DSH data and the complete old package tree. A failed
//! install is put back before this module returns an error.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::dsh_setup;

const DSH_PACKAGE: &str = "@deepseek-ai/dsh";
/// The exact DSH release paired with this Folio development build. A normal
/// update installs this version once from the first launch of the new Folio;
/// it never follows the mutable npm `latest` tag at runtime.
pub(crate) const PINNED_DSH_TARGET: &str = "0.4.0-rc.1";
const BACKUP_SCHEMA: u32 = 1;
// Old DSH backups and downloaded speech models are expensive user state, so
// they stay in the snapshot. Only disposable caches, logs and scratch dirs are
// omitted from the top level; same-named directories deeper in the home are
// ordinary data and are still copied.
const TOP_LEVEL_EPHEMERAL: &[&str] = &["cache", "logs", ".tmp", "tmp"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NpmInstallation {
    pub shim: PathBuf,
    pub npm: PathBuf,
    pub prefix: PathBuf,
    pub package_root: PathBuf,
    pub node: PathBuf,
    pub node_version: Version,
}

#[derive(Debug, Clone)]
pub(crate) struct UpgradePlan {
    pub current_version: Version,
    pub target_version: Version,
    pub installation: NpmInstallation,
    pub support_range: String,
}

#[derive(Debug)]
pub(crate) enum UpgradeAvailability {
    Offer(UpgradePlan),
    Unavailable(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TreeSummary {
    pub files: u64,
    pub directories: u64,
    pub links: u64,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LinkRecord {
    pub path: String,
    pub target: String,
    pub directory: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BackupManifest {
    pub schema: u32,
    pub created_at_unix_ms: u64,
    pub folio_version: String,
    pub support_range: String,
    pub dsh_home: String,
    pub from_version: String,
    pub target_version: String,
    pub install_kind: String,
    pub prefix: String,
    pub package_root: String,
    pub shim: String,
    pub node: String,
    pub node_version: String,
    pub home_summary: TreeSummary,
    pub program_summary: TreeSummary,
    pub entry_summary: TreeSummary,
    pub home_links: Vec<LinkRecord>,
    pub program_links: Vec<LinkRecord>,
    pub entry_files: Vec<String>,
    pub excluded_home_entries: Vec<String>,
    pub complete: bool,
}

#[derive(Debug)]
pub(crate) struct BackupReceipt {
    pub directory: PathBuf,
    pub manifest: BackupManifest,
}

fn plain(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            if rest.as_bytes().get(1) == Some(&b':') {
                return PathBuf::from(rest);
            }
        }
    }
    path.to_path_buf()
}

fn plain_string(path: &Path) -> String {
    plain(path).to_string_lossy().into_owned()
}

fn now_params() -> (u64, u128) {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    (elapsed.as_millis() as u64, elapsed.as_nanos())
}

fn hex(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        text.push(char::from_digit((byte >> 4) as u32, 16).unwrap_or('0'));
        text.push(char::from_digit((byte & 0x0f) as u32, 16).unwrap_or('0'));
    }
    text
}

fn rel_text(path: &Path) -> Result<String, String> {
    path.components()
        .map(|component| match component {
            std::path::Component::Normal(part) => part
                .to_str()
                .map(|value| value.to_string())
                .ok_or_else(|| "备份遇到无法以 Unicode 记录的文件名，未修改安装".to_string()),
            _ => Err("备份遇到非普通相对路径，未修改安装".to_string()),
        })
        .collect::<Result<Vec<_>, _>>()
        .map(|parts| parts.join("/"))
}

fn is_link_metadata(metadata: &fs::Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        return metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0;
    }
    #[cfg(not(windows))]
    false
}

fn is_ephemeral_top(name: &std::ffi::OsStr) -> bool {
    let Some(name) = name.to_str() else {
        return false;
    };
    TOP_LEVEL_EPHEMERAL
        .iter()
        .any(|skip| skip.eq_ignore_ascii_case(name))
}

fn same_path_text(left: &str, right: &str) -> bool {
    #[cfg(windows)]
    {
        left.eq_ignore_ascii_case(right)
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

/// A junction may expose a relative target as an absolute path after creation.
/// Compare the target it now denotes, resolving relative targets against the
/// link's own directory (the staging directory during restore).
fn link_target_matches(link: &Path, actual: &Path, expected: &str) -> bool {
    if actual.to_string_lossy() == expected {
        return true;
    }
    let parent = link.parent().unwrap_or_else(|| Path::new("."));
    let expected_path = Path::new(expected);
    let actual_absolute = if actual.is_absolute() {
        actual.to_path_buf()
    } else {
        parent.join(actual)
    };
    let expected_absolute = if expected_path.is_absolute() {
        expected_path.to_path_buf()
    } else {
        parent.join(expected_path)
    };
    if let (Ok(actual_resolved), Ok(expected_resolved)) = (
        fs::canonicalize(&actual_absolute),
        fs::canonicalize(&expected_absolute),
    ) {
        return same_path_text(
            &plain_string(&actual_resolved),
            &plain_string(&expected_resolved),
        );
    }
    same_path_text(
        plain_string(&actual_absolute).trim_end_matches(['\\', '/']),
        plain_string(&expected_absolute).trim_end_matches(['\\', '/']),
    )
}

struct TreeAccumulator {
    entries: BTreeMap<String, String>,
    files: u64,
    directories: u64,
    links: u64,
    bytes: u64,
}

impl TreeAccumulator {
    fn new() -> Self {
        Self {
            entries: BTreeMap::new(),
            files: 0,
            directories: 0,
            links: 0,
            bytes: 0,
        }
    }

    fn insert(&mut self, path: String, digest: String) -> Result<(), String> {
        if self.entries.insert(path.clone(), digest).is_some() {
            return Err(format!("备份校验遇到重复路径：{path}"));
        }
        Ok(())
    }

    fn directory(&mut self, path: String) -> Result<(), String> {
        let digest = Sha256::digest(format!("D\0{path}").as_bytes());
        self.directories += 1;
        self.insert(path, hex(&digest))
    }

    fn link(&mut self, link: &LinkRecord) -> Result<(), String> {
        let kind = if link.directory { "Ld" } else { "Lf" };
        let digest = Sha256::digest(format!("{kind}\0{}\0{}", link.path, link.target).as_bytes());
        self.links += 1;
        self.insert(link.path.clone(), hex(&digest))
    }

    fn finish(self) -> TreeSummary {
        let mut whole = Sha256::new();
        for (path, digest) in &self.entries {
            whole.update((path.len() as u64).to_le_bytes());
            whole.update(path.as_bytes());
            whole.update(digest.as_bytes());
        }
        TreeSummary {
            files: self.files,
            directories: self.directories,
            links: self.links,
            bytes: self.bytes,
            sha256: hex(&whole.finalize()),
        }
    }
}

fn hash_file(path: &Path, rel: &str) -> Result<String, String> {
    let metadata = fs::metadata(path).map_err(|error| format!("无法读取 {rel}：{error}"))?;
    let mut input = File::open(path).map_err(|error| format!("无法读取 {rel}：{error}"))?;
    let mut hasher = Sha256::new();
    hasher.update(b"F\0");
    hasher.update(rel.as_bytes());
    hasher.update(metadata.len().to_le_bytes());
    let mut buffer = [0u8; 256 * 1024];
    loop {
        let read = input
            .read(&mut buffer)
            .map_err(|error| format!("读取 {rel} 失败：{error}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex(&hasher.finalize()))
}

fn copy_regular_tree(
    src: &Path,
    dst: &Path,
    relative: &Path,
    top: bool,
    acc: &mut TreeAccumulator,
    links: &mut Vec<LinkRecord>,
) -> Result<(), String> {
    let mut entries = fs::read_dir(src)
        .map_err(|error| format!("无法读取目录 {}：{error}", plain_string(src)))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("枚举目录 {} 失败：{error}", plain_string(src)))?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let name = entry.file_name();
        if top && is_ephemeral_top(&name) {
            continue;
        }
        let path = entry.path();
        let child_relative = relative.join(&name);
        let rel = rel_text(&child_relative)?;
        let metadata =
            fs::symlink_metadata(&path).map_err(|error| format!("无法检查 {rel}：{error}"))?;
        if is_link_metadata(&metadata) {
            let target =
                fs::read_link(&path).map_err(|error| format!("无法读取链接 {rel}：{error}"))?;
            let directory = fs::metadata(&path)
                .map(|value| value.is_dir())
                .unwrap_or(false);
            let link = LinkRecord {
                path: rel,
                target: target.to_string_lossy().into_owned(),
                directory,
            };
            acc.link(&link)?;
            links.push(link);
            continue;
        }
        if metadata.is_dir() {
            acc.directory(rel.clone())?;
            let output = dst.join(&name);
            fs::create_dir(&output).map_err(|error| format!("创建备份目录 {rel} 失败：{error}"))?;
            copy_regular_tree(&path, &output, &child_relative, false, acc, links)?;
            continue;
        }
        if !metadata.is_file() {
            return Err(format!("备份遇到不支持的条目类型：{rel}；未修改安装"));
        }
        let output = dst.join(&name);
        let mut input = File::open(&path).map_err(|error| format!("无法读取 {rel}：{error}"))?;
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&output)
            .map_err(|error| format!("无法写入备份文件 {rel}：{error}"))?;
        let mut hasher = Sha256::new();
        hasher.update(b"F\0");
        hasher.update(rel.as_bytes());
        hasher.update(metadata.len().to_le_bytes());
        // Heap-allocate the copy buffer: this function recurses per directory
        // and its frame is live for every level of a deep node_modules tree.
        let mut buffer = vec![0u8; 256 * 1024];
        let mut copied = 0u64;
        loop {
            let read = input
                .read(&mut buffer)
                .map_err(|error| format!("读取 {rel} 失败：{error}"))?;
            if read == 0 {
                break;
            }
            file.write_all(&buffer[..read])
                .map_err(|error| format!("写入备份文件 {rel} 失败：{error}"))?;
            hasher.update(&buffer[..read]);
            copied += read as u64;
        }
        if copied != metadata.len() {
            return Err(format!("{rel} 在备份期间发生变化；未修改安装"));
        }
        file.sync_all()
            .map_err(|error| format!("保存备份文件 {rel} 失败：{error}"))?;
        let _ = fs::set_permissions(&output, metadata.permissions());
        acc.files += 1;
        acc.bytes += copied;
        acc.insert(rel, hex(&hasher.finalize()))?;
    }
    Ok(())
}

fn copy_tree(
    src: &Path,
    dst: &Path,
    excluded_top: &[&str],
) -> Result<(TreeSummary, Vec<LinkRecord>), String> {
    if !src.is_dir() {
        return Err(format!("需要备份的目录不存在：{}", plain_string(src)));
    }
    fs::create_dir_all(dst).map_err(|error| format!("无法创建备份目录：{error}"))?;
    let mut acc = TreeAccumulator::new();
    let mut links = Vec::new();
    // The home has a few large rebuildable directories; only root children are
    // excluded, never a nested directory with the same name.
    if excluded_top.is_empty() {
        copy_regular_tree(src, dst, Path::new(""), false, &mut acc, &mut links)?;
    } else {
        let mut entries = fs::read_dir(src)
            .map_err(|error| format!("无法读取目录 {}：{error}", plain_string(src)))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("枚举目录 {} 失败：{error}", plain_string(src)))?;
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let name = entry.file_name();
            if is_ephemeral_top(&name) {
                continue;
            }
            let path = entry.path();
            let rel = rel_text(Path::new(&name))?;
            let metadata =
                fs::symlink_metadata(&path).map_err(|error| format!("无法检查 {rel}：{error}"))?;
            if is_link_metadata(&metadata) {
                let target =
                    fs::read_link(&path).map_err(|error| format!("无法读取链接 {rel}：{error}"))?;
                let directory = fs::metadata(&path)
                    .map(|value| value.is_dir())
                    .unwrap_or(false);
                let link = LinkRecord {
                    path: rel,
                    target: target.to_string_lossy().into_owned(),
                    directory,
                };
                acc.link(&link)?;
                links.push(link);
                continue;
            }
            if metadata.is_dir() {
                acc.directory(rel)?;
                let output = dst.join(&name);
                fs::create_dir(&output).map_err(|error| format!("创建备份目录失败：{error}"))?;
                copy_regular_tree(
                    &path,
                    &output,
                    Path::new(&name),
                    false,
                    &mut acc,
                    &mut links,
                )?;
                continue;
            }
            if !metadata.is_file() {
                return Err(format!("备份遇到不支持的条目类型：{rel}；未修改安装"));
            }
            // Use the same implementation as nested files by treating this
            // single root entry as the contents of a one-entry directory.
            let single = dst.join(&name);
            let mut input =
                File::open(&path).map_err(|error| format!("无法读取 {rel}：{error}"))?;
            let mut file = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&single)
                .map_err(|error| format!("无法写入备份文件 {rel}：{error}"))?;
            let mut hasher = Sha256::new();
            hasher.update(b"F\0");
            hasher.update(rel.as_bytes());
            hasher.update(metadata.len().to_le_bytes());
            let mut buffer = vec![0u8; 256 * 1024];
            let mut copied = 0u64;
            loop {
                let read = input
                    .read(&mut buffer)
                    .map_err(|error| format!("读取 {rel} 失败：{error}"))?;
                if read == 0 {
                    break;
                }
                file.write_all(&buffer[..read])
                    .map_err(|error| format!("写入备份文件 {rel} 失败：{error}"))?;
                hasher.update(&buffer[..read]);
                copied += read as u64;
            }
            if copied != metadata.len() {
                return Err(format!("{rel} 在备份期间发生变化；未修改安装"));
            }
            file.sync_all()
                .map_err(|error| format!("保存备份文件 {rel} 失败：{error}"))?;
            let _ = fs::set_permissions(&single, metadata.permissions());
            acc.files += 1;
            acc.bytes += copied;
            acc.insert(rel, hex(&hasher.finalize()))?;
        }
    }
    Ok((acc.finish(), links))
}

fn verify_snapshot_tree(
    root: &Path,
    links: &[LinkRecord],
    links_present: bool,
) -> Result<TreeSummary, String> {
    let mut acc = TreeAccumulator::new();
    let allowed: BTreeMap<&str, &LinkRecord> = links
        .iter()
        .map(|link| (link.path.as_str(), link))
        .collect();
    let mut seen_links = BTreeSet::new();
    fn walk(
        root: &Path,
        current: &Path,
        acc: &mut TreeAccumulator,
        allowed: &BTreeMap<&str, &LinkRecord>,
        seen_links: &mut BTreeSet<String>,
        links_present: bool,
    ) -> Result<(), String> {
        let mut entries = fs::read_dir(current)
            .map_err(|error| format!("无法读回备份目录：{error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("枚举备份目录失败：{error}"))?;
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let path = entry.path();
            let rel = path
                .strip_prefix(root)
                .map_err(|_| "备份路径不属于校验根目录".to_string())?;
            let rel = rel_text(rel)?;
            let metadata = fs::symlink_metadata(&path)
                .map_err(|error| format!("无法检查备份条目 {rel}：{error}"))?;
            if is_link_metadata(&metadata) {
                let Some(link) = allowed.get(rel.as_str()) else {
                    return Err(format!("备份中出现未记录的链接：{rel}"));
                };
                if !links_present {
                    return Err(format!("备份中不应出现未记录的链接：{rel}"));
                }
                let target = fs::read_link(&path)
                    .map_err(|error| format!("无法核对恢复的链接 {rel}：{error}"))?;
                if !link_target_matches(&path, &target, &link.target) {
                    return Err(format!("恢复的链接目标不一致：{rel}"));
                }
                if !seen_links.insert(rel.clone()) {
                    return Err(format!("备份校验遇到重复链接：{rel}"));
                }
                continue;
            }
            if metadata.is_dir() {
                acc.directory(rel)?;
                walk(root, &path, acc, allowed, seen_links, links_present)?;
            } else if metadata.is_file() {
                acc.files += 1;
                acc.bytes += metadata.len();
                acc.insert(rel.clone(), hash_file(&path, &rel)?)?;
            } else {
                return Err(format!("备份中出现不支持的条目类型：{rel}"));
            }
        }
        Ok(())
    }
    walk(
        root,
        root,
        &mut acc,
        &allowed,
        &mut seen_links,
        links_present,
    )?;
    if links_present && seen_links.len() != allowed.len() {
        return Err("恢复后缺少备份清单记录的链接".to_string());
    }
    for link in links {
        acc.link(link)?;
    }
    Ok(acc.finish())
}

fn backup_root(app_data: &Path) -> PathBuf {
    app_data.join("backups").join("dsh-upgrades")
}

fn path_is_within(parent: &Path, child: &Path) -> bool {
    child == parent || child.starts_with(parent)
}

fn append_log(existing: &mut Vec<String>, label: &str, output: &Output) {
    let mut text = String::new();
    text.push_str(&String::from_utf8_lossy(&output.stdout));
    if !output.stderr.is_empty() {
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&String::from_utf8_lossy(&output.stderr));
    }
    let text = text.trim();
    let tail: String = text
        .chars()
        .rev()
        .take(1200)
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    if !tail.is_empty() {
        existing.push(format!("{label}: {tail}"));
    }
}

#[cfg(windows)]
fn quote_command_argument(value: &str) -> String {
    if value.is_empty() {
        return "\"\"".to_string();
    }
    if !value
        .chars()
        .any(|character| character.is_whitespace() || "\"&|<>^()%!".contains(character))
    {
        return value.to_string();
    }
    format!("\"{}\"", value.replace('"', "\"\""))
}

/// Run a command captured without a console window. On Windows an npm shim is
/// a batch file; `cmd /S /C` with the whole command line quoted is required.
fn command_output(
    program: &Path,
    args: &[String],
    envs: &[(&str, &str)],
) -> std::io::Result<Output> {
    let mut command;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        if program
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| {
                value.eq_ignore_ascii_case("cmd") || value.eq_ignore_ascii_case("bat")
            })
        {
            let mut line = quote_command_argument(&plain_string(program));
            for arg in args {
                line.push(' ');
                line.push_str(&quote_command_argument(arg));
            }
            command = Command::new("cmd");
            command
                .arg("/D")
                .arg("/S")
                .arg("/C")
                .raw_arg(format!("\"{line}\""));
        } else {
            command = Command::new(program);
            command.args(args);
        }
        command.creation_flags(crate::CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        command = Command::new(program);
        command.args(args);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (key, value) in envs {
        command.env(key, value);
    }
    command.output()
}

fn npm_list_owns(npm: &Path, prefix: &Path, version: &Version) -> bool {
    let output = match command_output(
        npm,
        &[
            "ls".to_string(),
            "-g".to_string(),
            "--prefix".to_string(),
            plain_string(prefix),
            "--depth=0".to_string(),
            "--json".to_string(),
        ],
        &[],
    ) {
        Ok(output) => output,
        Err(_) => return false,
    };
    let value: Value = match serde_json::from_slice(&output.stdout) {
        Ok(value) => value,
        Err(_) => return false,
    };
    value
        .get("dependencies")
        .and_then(|dependencies| dependencies.get(DSH_PACKAGE))
        .and_then(|package| package.get("version"))
        .and_then(Value::as_str)
        .and_then(|text| Version::parse(text).ok())
        .is_some_and(|found| found == *version)
}

fn node_in_shim(text: &str, shim_dir: &Path) -> Option<PathBuf> {
    for candidate in text.split('"') {
        let candidate = candidate.trim();
        let lower = candidate.to_ascii_lowercase();
        if !(lower.ends_with("node.exe") || lower.ends_with("/node") || lower == "node") {
            continue;
        }
        if candidate.contains('%') {
            continue;
        }
        let path = Path::new(candidate);
        let resolved = if path.is_absolute() {
            path.to_path_buf()
        } else {
            shim_dir.join(path)
        };
        if resolved.is_file() {
            if let Ok(path) = fs::canonicalize(resolved) {
                return Some(path);
            }
        }
    }
    dsh_setup::which("node").and_then(|path| fs::canonicalize(path).ok())
}

fn node_version(node: &Path) -> Option<Version> {
    let output = command_output(node, &["--version".to_string()], &[]).ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    dsh_setup::version_from_text(&text)
}

/// Confirm the npm ownership of the observed custom prefix. Seeing a directory
/// named node_modules alone is not evidence that npm may rewrite it.
pub(crate) fn detect_npm_installation(shim: &Path, version: &Version) -> Option<NpmInstallation> {
    let shim = fs::canonicalize(shim).ok()?;
    let extension = shim
        .extension()
        .and_then(|value| value.to_str())?
        .to_ascii_lowercase();
    if extension != "cmd" && extension != "bat" {
        return None;
    }
    let text = String::from_utf8_lossy(&fs::read(&shim).ok()?).into_owned();
    let package_root = fs::canonicalize(
        shim.parent()?
            .join("node_modules")
            .join("@deepseek-ai")
            .join("dsh"),
    )
    .ok()?;
    let manifest: Value =
        serde_json::from_slice(&fs::read(package_root.join("package.json")).ok()?).ok()?;
    if manifest.get("name").and_then(Value::as_str) != Some(DSH_PACKAGE) {
        return None;
    }
    let manifest_version = Version::parse(manifest.get("version")?.as_str()?).ok()?;
    if manifest_version != *version {
        return None;
    }
    let scope_dir = package_root.parent()?;
    let modules = scope_dir.parent()?;
    let prefix = modules.parent()?;
    if scope_dir.file_name()?.to_str()? != "@deepseek-ai"
        || !modules
            .file_name()?
            .to_str()?
            .eq_ignore_ascii_case("node_modules")
    {
        return None;
    }
    let shim_dir = shim.parent()?;
    if fs::canonicalize(shim_dir).ok()? != fs::canonicalize(prefix).ok()? {
        return None;
    }
    let npm = dsh_setup::which("npm").and_then(|path| fs::canonicalize(path).ok())?;
    if !npm_list_owns(&npm, prefix, version) {
        return None;
    }
    let node = node_in_shim(&text, shim_dir)?;
    let node_version = node_version(&node)?;
    Some(NpmInstallation {
        shim,
        npm,
        prefix: fs::canonicalize(prefix).ok()?,
        package_root,
        node,
        node_version,
    })
}

fn query_package(npm: &Path, spec: &str) -> Result<(Version, Option<String>), String> {
    let output = command_output(
        npm,
        &[
            "view".to_string(),
            format!("{DSH_PACKAGE}@{spec}"),
            "version".to_string(),
            "engines".to_string(),
            "--json".to_string(),
        ],
        &[("npm_config_update_notifier", "false"), ("NO_COLOR", "1")],
    )
    .map_err(|error| format!("无法查询 DSH 发布通道：{error}"))?;
    if !output.status.success() {
        let mut lines = Vec::new();
        append_log(&mut lines, "npm view", &output);
        return Err(format!(
            "无法查询 DSH 的发布信息（{spec}）：{}",
            lines.join("；")
        ));
    }
    parse_latest_view(&output.stdout)
}

fn query_latest(npm: &Path) -> Result<(Version, Option<String>), String> {
    query_package(npm, "latest")
}

fn parse_latest_view(bytes: &[u8]) -> Result<(Version, Option<String>), String> {
    let value: Value = serde_json::from_slice(bytes)
        .map_err(|error| format!("DSH 发布通道返回了无法解析的内容：{error}"))?;
    let version = value
        .get("version")
        .and_then(Value::as_str)
        .and_then(|text| Version::parse(text).ok())
        .ok_or_else(|| "DSH latest 发布通道没有可识别的版本".to_string())?;
    let node = value
        .pointer("/engines/node")
        .and_then(Value::as_str)
        .or_else(|| value.get("engines.node").and_then(Value::as_str))
        .map(str::to_string);
    Ok((version, node))
}

/// Read-only: inspect the official latest channel, the existing installation,
/// and the target's Node engine before offering a one-click update.
pub(crate) fn availability(
    version: &Version,
    shim: Option<&Path>,
    support_range: &str,
) -> Result<UpgradeAvailability, String> {
    let Some(shim) = shim else {
        return Ok(UpgradeAvailability::Unavailable(
            "没有找到可识别的 dsh 命令入口。Folio 不会猜测安装位置或改动任何文件。".to_string(),
        ));
    };
    let Some(installation) = detect_npm_installation(shim, version) else {
        return Ok(UpgradeAvailability::Unavailable(
            "这个 dsh 入口不属于 npm 在当前自定义前缀确认管理的全局安装，或来自桌面内置/源码/其他包管理器。Folio 不会自动改动它；请用原安装方式手动更新，未修改任何文件。".to_string(),
        ));
    };
    let (target, node_requirement) = query_latest(&installation.npm)?;
    if target <= *version {
        return Ok(UpgradeAvailability::Unavailable(format!(
            "当前 DSH {version} 不在 Folio 支持的范围内，而 latest 发布通道没有比它更新的版本（最新为 {target}）。Folio 没有自动跨发布通道或降级，未修改安装。"
        )));
    }
    if !dsh_setup::range_matches(support_range, &target, true)? {
        return Ok(UpgradeAvailability::Unavailable(format!(
            "当前 DSH {version} 不在 Folio 支持的范围内；latest 的 {target} 也不满足 Folio 的 DSH 兼容范围 {support_range}。请先更新 Folio，未修改安装。"
        )));
    }
    if let Some(requirement) = &node_requirement {
        if !dsh_setup::range_matches(requirement, &installation.node_version, false)? {
            return Ok(UpgradeAvailability::Unavailable(format!(
                "DSH {target} 要求 Node {requirement}，而当前入口使用 Node {}。请先通过原方式更新 Node；Folio 未修改安装。",
                installation.node_version
            )));
        }
    }
    Ok(UpgradeAvailability::Offer(UpgradePlan {
        current_version: version.clone(),
        target_version: target,
        installation,
        support_range: support_range.to_string(),
    }))
}

/// Inspect a particular exact release instead of the mutable npm `latest`
/// tag. This is the path Folio uses for a pinned follow-up release: the target
/// version is fixed by the shipped build, while npm still supplies its Node
/// engine requirement.
pub(crate) fn availability_for_target(
    version: &Version,
    shim: Option<&Path>,
    support_range: &str,
    target: &Version,
) -> Result<UpgradeAvailability, String> {
    let Some(shim) = shim else {
        return Ok(UpgradeAvailability::Unavailable(
            "没有找到可识别的 dsh 命令入口。Folio 不会猜测安装位置或改动任何文件。".to_string(),
        ));
    };
    let Some(installation) = detect_npm_installation(shim, version) else {
        return Ok(UpgradeAvailability::Unavailable(
            "这个 dsh 入口不属于 npm 在当前自定义前缀确认管理的全局安装，或来自桌面内置/源码/其他包管理器。Folio 不会自动改动它；请用原安装方式手动更新，未修改任何文件。".to_string(),
        ));
    };
    if *target <= *version {
        return Ok(UpgradeAvailability::Unavailable(format!(
            "为本次更新锁定的 DSH 版本是 {target}，当前是 {version}；Folio 不会自动降级，未修改安装。"
        )));
    }
    if !dsh_setup::range_matches(support_range, target, true)? {
        return Err(format!(
            "锁定的 DSH {target} 不满足这版 Folio 的兼容范围 {support_range}"
        ));
    }
    let (resolved, node_requirement) = query_package(&installation.npm, &target.to_string())?;
    if resolved != *target {
        return Err(format!(
            "npm 返回的版本是 {resolved}，不是 Folio 锁定的 {target}；未修改安装"
        ));
    }
    if let Some(requirement) = &node_requirement {
        if !dsh_setup::range_matches(requirement, &installation.node_version, false)? {
            return Ok(UpgradeAvailability::Unavailable(format!(
                "DSH {target} 要求 Node {requirement}，而当前入口使用 Node {}。Folio 未修改安装。",
                installation.node_version
            )));
        }
    }
    Ok(UpgradeAvailability::Offer(UpgradePlan {
        current_version: version.clone(),
        target_version: target.clone(),
        installation,
        support_range: support_range.to_string(),
    }))
}

fn unique_backup_directory(root: &Path) -> Result<(PathBuf, PathBuf), String> {
    fs::create_dir_all(root).map_err(|error| format!("无法创建备份目录：{error}"))?;
    let (millis, nanos) = now_params();
    for attempt in 0..100u32 {
        let label = format!("dsh-{millis}-{attempt}");
        let final_dir = root.join(label);
        if final_dir.exists() {
            continue;
        }
        let stage = root.join(format!(".incoming-{}-{nanos}", std::process::id()));
        match fs::create_dir(&stage) {
            Ok(()) => return Ok((stage, final_dir)),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("无法创建临时备份目录：{error}")),
        }
    }
    Err("无法分配唯一的备份目录".to_string())
}

fn write_manifest(path: &Path, manifest: &BackupManifest) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(manifest)
        .map_err(|error| format!("无法编码备份清单：{error}"))?;
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)
        .map_err(|error| format!("无法写入备份清单：{error}"))?;
    file.write_all(&bytes)
        .map_err(|error| format!("无法写入备份清单：{error}"))?;
    file.write_all(b"\n")
        .map_err(|error| format!("无法写入备份清单：{error}"))?;
    file.sync_all()
        .map_err(|error| format!("保存备份清单失败：{error}"))
}

fn read_manifest(dir: &Path) -> Result<BackupManifest, String> {
    let bytes = fs::read(dir.join("manifest.json"))
        .map_err(|error| format!("无法读取备份清单：{error}"))?;
    let manifest: BackupManifest =
        serde_json::from_slice(&bytes).map_err(|error| format!("备份清单无法解析：{error}"))?;
    if manifest.schema != BACKUP_SCHEMA || !manifest.complete {
        return Err("备份清单版本不兼容或尚未完成".to_string());
    }
    Ok(manifest)
}

/// Copy persistent state and the complete old package tree into a new staging
/// directory, read both back, and only then publish the backup atomically.
pub(crate) fn create_backup(
    home: &Path,
    app_data: &Path,
    plan: &UpgradePlan,
    folio_version: &str,
    support_range: &str,
) -> Result<BackupReceipt, String> {
    let home = fs::canonicalize(home).map_err(|error| format!("无法解析 DSH_HOME：{error}"))?;
    let app_data =
        fs::canonicalize(app_data).map_err(|error| format!("无法解析 Folio 数据目录：{error}"))?;
    let root = backup_root(&app_data);
    if path_is_within(&home, &root) {
        return Err("备份目录位于 DSH_HOME 内，无法保证快照不递归自身；未修改安装".to_string());
    }
    let (stage, final_dir) = unique_backup_directory(&root)?;
    let cleanup = |stage: &Path| {
        let _ = fs::remove_dir_all(stage);
    };
    let staged = (|| -> Result<BackupReceipt, String> {
        let (home_summary, home_links) =
            copy_tree(&home, &stage.join("home"), TOP_LEVEL_EPHEMERAL)?;
        let home_readback = verify_snapshot_tree(&stage.join("home"), &home_links, false)?;
        if home_summary != home_readback {
            return Err("DSH 数据备份的读回校验不一致；未修改安装".to_string());
        }
        let (program_summary, program_links) =
            copy_tree(&plan.installation.package_root, &stage.join("program"), &[])?;
        let program_readback = verify_snapshot_tree(&stage.join("program"), &program_links, false)?;
        if program_summary != program_readback {
            return Err("DSH 程序备份的读回校验不一致；未修改安装".to_string());
        }
        // npm emits shell, cmd and PowerShell launchers. They are tiny, but
        // leaving the PowerShell entry at the new target would make rollback
        // incomplete even though Folio itself starts the cmd shim.
        let entry_dir = stage.join("entry");
        fs::create_dir(&entry_dir).map_err(|error| format!("无法创建入口备份：{error}"))?;
        let shim_name = plan
            .installation
            .shim
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| "DSH 入口没有可记录的文件名".to_string())?;
        let shim_stem = Path::new(shim_name)
            .file_stem()
            .and_then(|name| name.to_str())
            .ok_or_else(|| "DSH 入口没有可记录的名称".to_string())?;
        let mut entry_files = Vec::new();
        for extension in ["", "cmd", "bat", "ps1"] {
            let name = if extension.is_empty() {
                shim_stem.to_string()
            } else {
                format!("{shim_stem}.{extension}")
            };
            let source = plan.installation.prefix.join(&name);
            if !source.is_file() {
                continue;
            }
            let expected =
                fs::read(&source).map_err(|error| format!("无法读取 DSH 入口 {name}：{error}"))?;
            let destination = entry_dir.join(&name);
            fs::write(&destination, &expected)
                .map_err(|error| format!("无法备份 DSH 入口 {name}：{error}"))?;
            if fs::read(&destination).map_err(|error| format!("无法读回 DSH 入口备份：{error}"))?
                != expected
            {
                return Err("DSH 入口备份的读回校验不一致；未修改安装".to_string());
            }
            entry_files.push(name);
        }
        if entry_files.is_empty()
            || !entry_files.iter().any(|name| {
                fs::canonicalize(
                    plan.installation
                        .shim
                        .parent()
                        .unwrap_or(&plan.installation.prefix)
                        .join(name),
                )
                .ok()
                .as_ref()
                    == Some(&plan.installation.shim)
            })
        {
            return Err("未能完整备份 DSH 的有效入口；未修改安装".to_string());
        }
        let entry_summary = verify_snapshot_tree(&entry_dir, &[], false)?;
        if entry_summary.files != entry_files.len() as u64 {
            return Err("DSH 入口备份的文件清单不一致；未修改安装".to_string());
        }
        let (millis, _) = now_params();
        let manifest = BackupManifest {
            schema: BACKUP_SCHEMA,
            created_at_unix_ms: millis,
            folio_version: folio_version.to_string(),
            support_range: support_range.to_string(),
            dsh_home: plain_string(&home),
            from_version: plan.current_version.to_string(),
            target_version: plan.target_version.to_string(),
            install_kind: "npm-global-prefix".to_string(),
            prefix: plain_string(&plan.installation.prefix),
            package_root: plain_string(&plan.installation.package_root),
            shim: plain_string(&plan.installation.shim),
            node: plain_string(&plan.installation.node),
            node_version: plan.installation.node_version.to_string(),
            home_summary,
            program_summary,
            entry_summary,
            home_links,
            program_links,
            entry_files,
            excluded_home_entries: TOP_LEVEL_EPHEMERAL
                .iter()
                .map(|entry| (*entry).to_string())
                .collect(),
            complete: true,
        };
        write_manifest(&stage.join("manifest.json"), &manifest)?;
        let written = read_manifest(&stage)?;
        if written.from_version != manifest.from_version
            || written.home_summary != manifest.home_summary
            || written.program_summary != manifest.program_summary
            || written.entry_summary != manifest.entry_summary
        {
            return Err("备份清单读回校验不一致；未修改安装".to_string());
        }
        fs::rename(&stage, &final_dir)
            .map_err(|error| format!("无法将已校验的备份落成正式目录：{error}"))?;
        Ok(BackupReceipt {
            directory: final_dir.clone(),
            manifest: written,
        })
    })();
    if staged.is_err() {
        cleanup(&stage);
    }
    staged
}

fn remove_tree_at(path: &Path) -> Result<(), String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("无法检查旧路径：{error}")),
    };
    let result = if is_link_metadata(&metadata) {
        fs::remove_dir(path).or_else(|_| fs::remove_file(path))
    } else if metadata.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    };
    result.map_err(|error| format!("无法替换旧文件：{error}"))
}

#[cfg(windows)]
fn create_directory_link(link: &Path, target: &str) -> std::io::Result<()> {
    match std::os::windows::fs::symlink_dir(target, link) {
        Ok(()) => Ok(()),
        Err(first) => {
            use std::os::windows::process::CommandExt;
            let target_path = Path::new(target);
            let resolved = if target_path.is_absolute() {
                target_path.to_path_buf()
            } else {
                link.parent()
                    .unwrap_or_else(|| Path::new("."))
                    .join(target_path)
            };
            let output = Command::new("cmd")
                .arg("/D")
                .arg("/C")
                .arg("mklink")
                .arg("/J")
                .arg(link)
                .arg(resolved)
                .stdin(Stdio::null())
                .creation_flags(crate::CREATE_NO_WINDOW)
                .output()?;
            if output.status.success() {
                Ok(())
            } else {
                Err(std::io::Error::new(
                    std::io::ErrorKind::Other,
                    format!("{first}; junction creation also failed"),
                ))
            }
        }
    }
}

fn restore_links(root: &Path, links: &[LinkRecord]) -> Result<(), String> {
    for link in links {
        let destination = link
            .path
            .split('/')
            .filter(|part| !part.is_empty())
            .fold(root.to_path_buf(), |path, part| path.join(part));
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建链接父目录 {}：{error}", link.path))?;
        }
        remove_tree_at(&destination)?;
        #[cfg(windows)]
        let created = if link.directory {
            create_directory_link(&destination, &link.target)
        } else {
            std::os::windows::fs::symlink_file(&link.target, &destination)
        };
        #[cfg(not(windows))]
        let created = {
            if link.directory {
                std::os::unix::fs::symlink(&link.target, &destination)
            } else {
                std::os::unix::fs::symlink(&link.target, &destination)
            }
        };
        created.map_err(|error| format!("无法恢复链接 {}：{error}", link.path))?;
    }
    Ok(())
}

fn copy_snapshot_tree(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|error| format!("无法创建恢复目录：{error}"))?;
    for entry in fs::read_dir(src).map_err(|error| format!("无法读取恢复快照：{error}"))? {
        let entry = entry.map_err(|error| format!("读取恢复快照失败：{error}"))?;
        let metadata = fs::symlink_metadata(entry.path())
            .map_err(|error| format!("检查恢复快照失败：{error}"))?;
        let destination = dst.join(entry.file_name());
        if metadata.is_dir() {
            copy_snapshot_tree(&entry.path(), &destination)?;
        } else if metadata.is_file() {
            fs::copy(entry.path(), &destination)
                .map_err(|error| format!("复制恢复快照文件失败：{error}"))?;
        } else {
            return Err("恢复快照中出现不支持的条目".to_string());
        }
    }
    Ok(())
}

fn restore_program_tree(plan: &UpgradePlan, backup_dir: &Path) -> Result<(), String> {
    let manifest = read_manifest(backup_dir)?;
    let snapshot = backup_dir.join("program");
    let current_target = &plan.installation.package_root;
    let entry_dir = backup_dir.join("entry");
    if verify_snapshot_tree(&entry_dir, &[], false)? != manifest.entry_summary {
        return Err("备份中的旧程序入口校验不一致，无法恢复".to_string());
    }
    if manifest.entry_files.is_empty()
        || manifest.entry_files.iter().any(|name| {
            Path::new(name).components().count() != 1
                || Path::new(name).file_name().and_then(|part| part.to_str()) != Some(name.as_str())
        })
    {
        return Err("备份清单中的旧程序入口清单无效，拒绝恢复".to_string());
    }
    let before = verify_snapshot_tree(&snapshot, &manifest.program_links, false)?;
    if before != manifest.program_summary {
        return Err("备份中的旧程序快照校验不一致，无法恢复".to_string());
    }
    remove_tree_at(current_target)?;
    if let Some(parent) = current_target.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("无法创建旧程序恢复目录：{error}"))?;
    }
    copy_snapshot_tree(&snapshot, current_target)?;
    restore_links(current_target, &manifest.program_links)?;
    let restored_summary = verify_snapshot_tree(current_target, &manifest.program_links, true)?;
    if restored_summary != manifest.program_summary {
        return Err("旧程序恢复后的读回校验不一致".to_string());
    }
    let entry_parent = plan
        .installation
        .shim
        .parent()
        .ok_or_else(|| "DSH 入口没有父目录".to_string())?;
    for name in &manifest.entry_files {
        let expected = fs::read(entry_dir.join(name))
            .map_err(|error| format!("无法读取备份的 DSH 入口 {name}：{error}"))?;
        let destination = entry_parent.join(name);
        fs::copy(entry_dir.join(name), &destination)
            .map_err(|error| format!("无法恢复 DSH 入口 {name}：{error}"))?;
        let restored = fs::read(&destination)
            .map_err(|error| format!("无法重新读取恢复后的 DSH 入口 {name}：{error}"))?;
        if restored != expected {
            return Err(format!("恢复后的 DSH 入口 {name} 与备份不一致"));
        }
    }
    if !manifest.entry_files.iter().any(|name| {
        fs::canonicalize(entry_parent.join(name)).ok().as_ref() == Some(&plan.installation.shim)
    }) {
        return Err("恢复后的 DSH 有效入口不在备份清单中".to_string());
    }
    Ok(())
}

fn unique_restore_path(parent: &Path, label: &str) -> Result<PathBuf, String> {
    let (millis, nanos) = now_params();
    for attempt in 0..100u32 {
        let candidate = parent.join(format!(
            ".folio-{label}-{}-{millis}-{nanos}-{attempt}",
            std::process::id()
        ));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err("无法分配唯一的恢复临时目录".to_string())
}

/// Put the complete pre-upgrade home back only after building and verifying a
/// sibling replacement. The old home is renamed aside, so a failed final
/// rename leaves the current home recoverable instead of half-restored.
fn restore_home_tree(
    home: &Path,
    backup_dir: &Path,
    manifest: &BackupManifest,
) -> Result<(), String> {
    let snapshot = backup_dir.join("home");
    let before = verify_snapshot_tree(&snapshot, &manifest.home_links, false)?;
    if before != manifest.home_summary {
        return Err("备份中的 DSH 数据快照校验不一致，无法恢复".to_string());
    }
    let home = fs::canonicalize(home).map_err(|error| format!("无法解析 DSH_HOME：{error}"))?;
    if !plain_string(&home).eq_ignore_ascii_case(&manifest.dsh_home) {
        return Err("备份清单属于另一个 DSH_HOME，拒绝覆盖".to_string());
    }
    let parent = home
        .parent()
        .ok_or_else(|| "DSH_HOME 没有父目录，无法安全替换".to_string())?;
    let stage = unique_restore_path(parent, "restore")?;
    let staged = (|| -> Result<(), String> {
        copy_snapshot_tree(&snapshot, &stage)?;
        restore_links(&stage, &manifest.home_links)?;
        let restored = verify_snapshot_tree(&stage, &manifest.home_links, true)?;
        if restored != manifest.home_summary {
            return Err("重建的 DSH 数据快照未通过读回校验".to_string());
        }
        Ok(())
    })();
    if let Err(error) = staged {
        let _ = fs::remove_dir_all(&stage);
        return Err(error);
    }
    let aside = unique_restore_path(parent, "before-restore")?;
    if let Err(error) = fs::rename(&home, &aside) {
        let _ = fs::remove_dir_all(&stage);
        return Err(format!("无法暂存当前 DSH 数据：{error}"));
    }
    if let Err(error) = fs::rename(&stage, &home) {
        let _ = fs::remove_dir_all(&stage);
        return match fs::rename(&aside, &home) {
            Ok(()) => Err(format!(
                "无法放回已校验的 DSH 数据快照：{error}；原数据已放回原位"
            )),
            Err(second) => Err(format!(
                "无法放回已校验的 DSH 数据快照：{error}；原数据暂存于 {}，放回也失败：{second}",
                plain_string(&aside)
            )),
        };
    }
    if let Err(error) = fs::remove_dir_all(&aside) {
        crate::log(&format!(
            "DSH rollback restored the old home, but could not remove {}: {error}",
            plain_string(&aside)
        ));
    }
    Ok(())
}

fn rollback_upgrade_with(
    plan: &UpgradePlan,
    home: &Path,
    receipt: &BackupReceipt,
    probe: impl Fn(&Path) -> Option<Version>,
    on_home_restored: impl FnOnce(),
) -> Result<(), String> {
    let manifest = read_manifest(&receipt.directory)?;
    if manifest.from_version != plan.current_version.to_string()
        || manifest.target_version != plan.target_version.to_string()
        || !plain_string(&plan.installation.package_root)
            .eq_ignore_ascii_case(&manifest.package_root)
    {
        return Err("备份清单与本次升级不一致，拒绝覆盖".to_string());
    }
    let home_snapshot =
        verify_snapshot_tree(&receipt.directory.join("home"), &manifest.home_links, false)?;
    if home_snapshot != manifest.home_summary {
        return Err("备份中的 DSH 数据快照校验不一致，拒绝恢复".to_string());
    }
    let program_snapshot = verify_snapshot_tree(
        &receipt.directory.join("program"),
        &manifest.program_links,
        false,
    )?;
    if program_snapshot != manifest.program_summary {
        return Err("备份中的旧程序快照校验不一致，拒绝恢复".to_string());
    }
    restore_program_tree(plan, &receipt.directory)?;
    restore_home_tree(home, &receipt.directory, &manifest)?;
    on_home_restored();
    match probe(home) {
        Some(version) if version == plan.current_version => Ok(()),
        Some(version) => Err(format!(
            "旧程序与数据文件已放回，但真实入口仍报告 {version}，不是升级前的 {}",
            plan.current_version
        )),
        None => Err(format!(
            "旧程序与数据文件已放回，但真实入口没有报告升级前的 {}",
            plan.current_version
        )),
    }
}

/// Restore both the old package and persistent DSH state from a verified
/// backup, then re-probe the real entry. Used only before a new Host becomes
/// ready; once the user has an open new Host its later writes are not rolled
/// back automatically. `on_home_restored` runs after the old DSH tree has
/// actually been reinstated (even if the subsequent probe is inconsistent).
pub(crate) fn rollback_upgrade(
    plan: &UpgradePlan,
    home: &Path,
    receipt: &BackupReceipt,
    on_home_restored: impl FnOnce(),
) -> Result<(), String> {
    rollback_upgrade_with(
        plan,
        home,
        receipt,
        |home| dsh_setup::probe(home).version,
        on_home_restored,
    )
}

fn npm_install_args(plan: &UpgradePlan) -> Vec<String> {
    let package = format!("{DSH_PACKAGE}@{}", plan.target_version);
    vec![
        "install".to_string(),
        "--global".to_string(),
        "--prefix".to_string(),
        plain_string(&plan.installation.prefix),
        "--no-audit".to_string(),
        "--no-fund".to_string(),
        // npm 11.19+ hides the install-scripts warning below warn; that
        // warning is the only source of the --allow-scripts list we need for
        // the rebuild below. Do not pass --loglevel=error here again.
        "--loglevel=warn".to_string(),
        package,
    ]
}

fn install_target(plan: &UpgradePlan) -> Result<(bool, Vec<String>), String> {
    let args = npm_install_args(plan);
    let output = command_output(
        &plan.installation.npm,
        &args,
        &[
            ("npm_config_update_notifier", "false"),
            ("NO_COLOR", "1"),
            ("CI", "1"),
        ],
    )
    .map_err(|error| format!("无法启动 npm：{error}"))?;
    let mut success = output.status.success();
    let mut log = Vec::new();
    append_log(&mut log, "npm install", &output);
    if success {
        let allow = skipped_install_scripts(&output);
        if !allow.is_empty() {
            let rebuild_args = vec![
                "rebuild".to_string(),
                "--global".to_string(),
                "--prefix".to_string(),
                plain_string(&plan.installation.prefix),
                format!("--allow-scripts={}", allow.join(",")),
            ];
            let rebuild = command_output(
                &plan.installation.npm,
                &rebuild_args,
                &[
                    ("npm_config_update_notifier", "false"),
                    ("NO_COLOR", "1"),
                    ("CI", "1"),
                ],
            )
            .map_err(|error| format!("无法启动 npm rebuild：{error}"))?;
            success = rebuild.status.success();
            append_log(&mut log, "npm rebuild", &rebuild);
            if success && npm_says_install_scripts_were_skipped(&rebuild) {
                success = false;
                log.push("npm rebuild 后仍有依赖安装脚本被跳过".to_string());
            }
        } else if npm_says_install_scripts_were_skipped(&output) {
            success = false;
            log.push("npm 跳过了依赖安装脚本，但输出中没有可用的 --allow-scripts 列表".to_string());
        }
    }
    Ok((success, log))
}

/// npm 11.19+ skips dependency lifecycle scripts unless they are explicitly
/// approved, but prints the exact `--allow-scripts=<names>` list in its
/// warning. Reuse that list instead of hard-coding native package names: the
/// dependency set can change with every DSH release.
fn skipped_install_scripts(output: &Output) -> Vec<String> {
    for bytes in [&output.stderr, &output.stdout] {
        let text = String::from_utf8_lossy(bytes);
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

fn npm_says_install_scripts_were_skipped(output: &Output) -> bool {
    [&output.stderr, &output.stdout]
        .iter()
        .any(|bytes| String::from_utf8_lossy(bytes).contains("not yet covered by allowScripts"))
}

fn record_failure(backup_dir: &Path, detail: &str) {
    let (millis, _) = now_params();
    let text = format!("{millis}\n{detail}\n");
    let _ = OpenOptions::new()
        .create(true)
        .append(true)
        .open(backup_dir.join("failure.txt"))
        .and_then(|mut file| file.write_all(text.as_bytes()));
}

fn after_program_restore(
    plan: &UpgradePlan,
    home: &Path,
    receipt: &BackupReceipt,
    detail: String,
    probe: &impl Fn(&Path) -> Option<Version>,
) -> String {
    match restore_program_tree(plan, &receipt.directory) {
        Ok(()) => match probe(home) {
            Some(version) if version == plan.current_version => format!(
                "{detail}。已恢复旧的 DSH 程序，真实入口重探为 {version}；安装阶段只恢复旧程序，没有回滚 DSH 数据。已校验的备份保留在 {}。",
                plain_string(&receipt.directory)
            ),
            Some(version) => format!(
                "{detail}。旧程序文件已放回，但真实入口仍报告 {version}，不是升级前的 {}。安装阶段只恢复旧程序，没有回滚 DSH 数据。已校验的备份保留在 {}。",
                plan.current_version,
                plain_string(&receipt.directory)
            ),
            None => format!(
                "{detail}。旧程序文件已放回，但真实入口没有报告版本，未能确认恢复到 {}。安装阶段只恢复旧程序，没有回滚 DSH 数据。已校验的备份保留在 {}。",
                plan.current_version,
                plain_string(&receipt.directory)
            ),
        },
        Err(error) => format!(
            "{detail}。自动恢复旧 DSH 程序失败：{error}。安装阶段不会自动回滚 DSH 数据。已校验的备份仍保留在 {}。",
            plain_string(&receipt.directory)
        ),
    }
}

fn blocked_recovery(detail: &str, blocker: &str, receipt: &BackupReceipt) -> String {
    format!(
        "{detail}。{blocker}。为避免覆盖另一个官方 Host 可能正在使用的程序或数据，Folio 没有自动恢复旧 DSH 程序，也没有回滚 DSH 数据。已校验的备份保留在 {}。",
        plain_string(&receipt.directory)
    )
}

fn apply_upgrade_with(
    home: &Path,
    app_data: &Path,
    plan: &UpgradePlan,
    support_range: &str,
    mut progress: impl FnMut(&str, &str),
    install: impl FnOnce(&UpgradePlan) -> Result<(bool, Vec<String>), String>,
    probe: impl Fn(&Path) -> Option<Version>,
    mut recovery_gate: impl FnMut() -> Result<(), String>,
) -> Result<BackupReceipt, String> {
    progress("backup", "正在备份 DSH 数据与旧程序，尚未修改安装");
    let receipt = create_backup(
        home,
        app_data,
        plan,
        env!("CARGO_PKG_VERSION"),
        support_range,
    )?;
    progress("install", "备份已校验完成，正在通过原 npm 前缀安装目标 DSH");
    let (success, log) = match install(plan) {
        Ok(result) => result,
        Err(error) => {
            let detail = format!("无法完成 npm 安装：{error}");
            record_failure(&receipt.directory, &detail);
            return Err(match recovery_gate() {
                Ok(()) => after_program_restore(plan, home, &receipt, detail, &probe),
                Err(blocker) => {
                    let detail = blocked_recovery(&detail, &blocker, &receipt);
                    record_failure(&receipt.directory, &detail);
                    detail
                }
            });
        }
    };
    if !success {
        let detail = format!("npm 安装目标版本失败：{}", log.join("；"));
        record_failure(&receipt.directory, &detail);
        return Err(match recovery_gate() {
            Ok(()) => after_program_restore(plan, home, &receipt, detail, &probe),
            Err(blocker) => {
                let detail = blocked_recovery(&detail, &blocker, &receipt);
                record_failure(&receipt.directory, &detail);
                detail
            }
        });
    }
    progress("verify", "安装已完成，正在从真实 dsh 入口核对版本");
    let observed = probe(home);
    if observed.as_ref() != Some(&plan.target_version) {
        let detail = format!(
            "npm 返回成功，但 dsh --version 显示 {}，不是目标 {}。{}",
            observed
                .as_ref()
                .map(ToString::to_string)
                .unwrap_or_else(|| "无法识别的版本".to_string()),
            plan.target_version,
            log.join("；")
        );
        record_failure(&receipt.directory, &detail);
        return match recovery_gate() {
            Err(blocker) => {
                let detail = blocked_recovery(&detail, &blocker, &receipt);
                record_failure(&receipt.directory, &detail);
                Err(detail)
            }
            Ok(()) => match rollback_upgrade_with(plan, home, &receipt, &probe, || {}) {
                Ok(()) => Err(format!(
                    "{detail}。已自动恢复旧的 DSH 程序与数据，并重探确认入口为 {}。备份保留在 {}。",
                    plan.current_version,
                    plain_string(&receipt.directory)
                )),
                Err(error) => Err(format!(
                    "{detail}。自动恢复未能完成：{error}。已校验的备份仍保留在 {}。",
                    plain_string(&receipt.directory)
                )),
            },
        };
    }
    progress("verified", "新 DSH 版本已通过真实入口确认");
    Ok(receipt)
}

/// Execute one already-confirmed upgrade. Call `recovery_gate` before every
/// automatic restore; rejection leaves the changed files and backup in place.
/// When allowed, an installation failure restores the old program, and a
/// version-check failure restores both program and DSH state. The backup always
/// remains complete for manual recovery.
pub(crate) fn apply_upgrade(
    home: &Path,
    app_data: &Path,
    plan: &UpgradePlan,
    support_range: &str,
    progress: impl FnMut(&str, &str),
    recovery_gate: impl FnMut() -> Result<(), String>,
) -> Result<BackupReceipt, String> {
    apply_upgrade_with(
        home,
        app_data,
        plan,
        support_range,
        progress,
        install_target,
        |home| dsh_setup::probe(home).version,
        recovery_gate,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_file(path: &Path, text: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, text.as_bytes()).unwrap();
    }

    fn crlf(text: &str) -> String {
        text.replace('\n', "\r\n")
    }

    fn setup() -> (tempfile::TempDir, UpgradePlan, PathBuf, PathBuf) {
        let base = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("folio-dsh-upgrade-tests");
        fs::create_dir_all(&base).unwrap();
        let temp = tempfile::Builder::new()
            .prefix("case-")
            .tempdir_in(base)
            .unwrap();
        let root = fs::canonicalize(temp.path()).unwrap();
        let home = root.join("home");
        let app_data = root.join("app_data");
        let prefix = root.join("prefix");
        let package_root = prefix.join("node_modules").join("@deepseek-ai").join("dsh");
        let shim = prefix.join("dsh.cmd");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&app_data).unwrap();
        write_file(
            &package_root.join("package.json"),
            r#"{"name":"@deepseek-ai/dsh","version":"0.3.0-rc.1"}"#,
        );
        write_file(&package_root.join("lib").join("bin.js"), "old-bin");
        write_file(&shim, &crlf("@echo old shim"));
        write_file(&home.join("probe-version.txt"), "0.3.0-rc.1");
        write_file(
            &home.join("sessions").join("existing.json"),
            "saved session",
        );
        write_file(
            &home.join("profiles").join("web").join("package.json"),
            "{}",
        );

        let current = Version::parse("0.3.0-rc.1").unwrap();
        let target = Version::parse("0.3.0-rc.4").unwrap();
        let plan = UpgradePlan {
            current_version: current,
            target_version: target,
            installation: NpmInstallation {
                shim,
                npm: root.join("npm.cmd"),
                prefix,
                package_root,
                node: root.join("node.exe"),
                node_version: Version::parse("24.22.3").unwrap(),
            },
            support_range: ">=0.3.0-rc.1 <0.4.0".to_string(),
        };
        (temp, plan, home, app_data)
    }

    fn probe_fixture(home: &Path) -> Option<Version> {
        let text = fs::read_to_string(home.join("probe-version.txt")).ok()?;
        Version::parse(text.trim()).ok()
    }

    fn backup_directories(app_data: &Path) -> Vec<PathBuf> {
        let mut dirs = fs::read_dir(app_data.join("backups").join("dsh-upgrades"))
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| path.is_dir())
            .collect::<Vec<_>>();
        dirs.sort();
        dirs
    }

    fn write_version(plan: &UpgradePlan, home: &Path, version: &str) {
        write_file(
            &plan.installation.package_root.join("package.json"),
            &format!(r#"{{"name":"@deepseek-ai/dsh","version":"{version}"}}"#),
        );
        write_file(&home.join("probe-version.txt"), version);
    }

    fn make_junction(link: &Path, target: &Path) {
        let output = Command::new("cmd")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "mklink /J failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[test]
    fn backup_excludes_only_root_ephemeral_directories_and_never_follows_a_junction() {
        let (_temp, plan, home, app_data) = setup();
        let root = home.parent().unwrap();
        write_file(&home.join("logs").join("ignored.txt"), "ignored");
        write_file(&home.join("cache").join("ignored.bin"), "ignored");
        write_file(&home.join(".tmp").join("ignored.txt"), "ignored");
        write_file(&home.join("tmp").join("ignored.txt"), "ignored");
        write_file(&home.join("backups").join("archive.json"), "old backup");
        write_file(&home.join("speech-to-text").join("model.bin"), "model");
        write_file(&home.join("nested").join("logs").join("keep.txt"), "kept");
        write_file(&home.join("attachments").join("large.bin"), "attachment");
        let outside = root.join("outside");
        write_file(&outside.join("secret.txt"), "must not be copied");
        make_junction(&home.join("linked"), &outside);

        let receipt = create_backup(&home, &app_data, &plan, "0.3.4", &plan.support_range).unwrap();
        let backup = &receipt.directory;
        assert!(backup.starts_with(app_data.join("backups").join("dsh-upgrades")));
        assert!(backup.join("home/sessions/existing.json").is_file());
        assert_eq!(
            fs::read_to_string(backup.join("home/nested/logs/keep.txt")).unwrap(),
            "kept"
        );
        assert!(!backup.join("home/logs").exists());
        assert!(!backup.join("home/cache").exists());
        assert!(!backup.join("home/.tmp").exists());
        assert!(!backup.join("home/tmp").exists());
        assert_eq!(
            fs::read_to_string(backup.join("home/backups/archive.json")).unwrap(),
            "old backup"
        );
        assert_eq!(
            fs::read_to_string(backup.join("home/speech-to-text/model.bin")).unwrap(),
            "model"
        );
        assert!(!backup.join("home/linked/secret.txt").exists());
        assert!(backup.join("program/lib/bin.js").is_file());
        assert!(backup.join("entry/dsh.cmd").is_file());
        let manifest = &receipt.manifest;
        assert!(manifest.complete);
        assert_eq!(manifest.schema, BACKUP_SCHEMA);
        assert_eq!(manifest.home_summary.links, 1);
        assert_eq!(manifest.home_links[0].path, "linked");
        assert!(!manifest.excluded_home_entries.is_empty());
        assert_eq!(
            fs::read_to_string(home.join("sessions/existing.json")).unwrap(),
            "saved session"
        );
        assert!(home.join("linked/secret.txt").is_file());
        assert_eq!(backup_directories(&app_data).len(), 1);
    }

    #[test]
    fn backup_restores_every_npm_shim_and_rejects_a_tampered_entry() {
        let (_temp, plan, home, app_data) = setup();
        let prefix = &plan.installation.prefix;
        write_file(&prefix.join("dsh"), "#!/bin/sh\nold sh");
        write_file(&prefix.join("dsh.ps1"), "old powershell shim");
        let receipt = create_backup(&home, &app_data, &plan, "0.3.4", &plan.support_range).unwrap();
        assert_eq!(receipt.manifest.entry_files, ["dsh", "dsh.cmd", "dsh.ps1"]);
        assert_eq!(receipt.manifest.entry_summary.files, 3);

        write_version(&plan, &home, "0.3.0-rc.4");
        write_file(&prefix.join("dsh"), "#!/bin/sh\nnew sh");
        write_file(&plan.installation.shim, &crlf("@echo new shim"));
        write_file(&prefix.join("dsh.ps1"), "new powershell shim");
        rollback_upgrade_with(
            &plan,
            &home,
            &receipt,
            |_| Some(plan.current_version.clone()),
            || {},
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(prefix.join("dsh")).unwrap(),
            "#!/bin/sh\nold sh"
        );
        assert_eq!(
            fs::read_to_string(&plan.installation.shim).unwrap(),
            crlf("@echo old shim")
        );
        assert_eq!(
            fs::read_to_string(prefix.join("dsh.ps1")).unwrap(),
            "old powershell shim"
        );

        write_file(
            &plan.installation.package_root.join("lib/bin.js"),
            "must remain untouched",
        );
        write_file(&plan.installation.shim, &crlf("@echo newer shim"));
        fs::write(receipt.directory.join("entry").join("dsh.ps1"), "tampered").unwrap();
        let error = rollback_upgrade_with(
            &plan,
            &home,
            &receipt,
            |_| Some(plan.current_version.clone()),
            || {},
        )
        .unwrap_err();
        assert!(error.contains("旧程序入口校验不一致"), "{error}");
        assert_eq!(
            fs::read_to_string(plan.installation.package_root.join("lib/bin.js")).unwrap(),
            "must remain untouched"
        );
        assert_eq!(
            fs::read_to_string(&plan.installation.shim).unwrap(),
            crlf("@echo newer shim")
        );
    }

    #[test]
    fn a_failed_install_restores_the_old_program_and_reprobes_it() {
        let (_temp, plan, home, app_data) = setup();
        let package_root = plan.installation.package_root.clone();
        let error = apply_upgrade_with(
            &home,
            &app_data,
            &plan,
            &plan.support_range,
            |_, _| {},
            |plan| {
                write_file(
                    &plan.installation.package_root.join("package.json"),
                    r#"{"name":"@deepseek-ai/dsh","version":"0.3.0-rc.4"}"#,
                );
                write_file(
                    &plan.installation.package_root.join("lib/bin.js"),
                    "new half",
                );
                write_file(&plan.installation.shim, &crlf("@echo new shim"));
                Ok((false, vec!["simulated npm failure".to_string()]))
            },
            |home| probe_fixture(home),
            || Ok(()),
        )
        .unwrap_err();
        assert!(error.contains("已恢复旧的 DSH 程序"), "{error}");
        assert!(error.contains("真实入口重探为 0.3.0-rc.1"), "{error}");
        assert_eq!(
            fs::read_to_string(package_root.join("lib/bin.js")).unwrap(),
            "old-bin"
        );
        assert_eq!(
            fs::read_to_string(&plan.installation.shim).unwrap(),
            crlf("@echo old shim")
        );
        assert_eq!(
            fs::read_to_string(home.join("sessions/existing.json")).unwrap(),
            "saved session"
        );
        let backups = backup_directories(&app_data);
        assert_eq!(backups.len(), 1);
        let failure = fs::read_to_string(backups[0].join("failure.txt")).unwrap();
        assert!(failure.contains("simulated npm failure"));
    }

    #[test]
    fn a_failed_install_does_not_restore_when_recovery_is_blocked() {
        let (_temp, plan, home, app_data) = setup();
        let package_root = plan.installation.package_root.clone();
        let error = apply_upgrade_with(
            &home,
            &app_data,
            &plan,
            &plan.support_range,
            |_, _| {},
            |plan| {
                write_file(
                    &plan.installation.package_root.join("lib/bin.js"),
                    "new half",
                );
                write_file(&plan.installation.shim, &crlf("@echo new shim"));
                Ok((false, vec!["simulated npm failure".to_string()]))
            },
            |home| probe_fixture(home),
            || Err("检测到本机 loopback 端口 3080".to_string()),
        )
        .unwrap_err();
        assert!(
            error.contains("没有自动恢复旧 DSH 程序，也没有回滚 DSH 数据"),
            "{error}"
        );
        assert!(error.contains("检测到本机 loopback 端口 3080"), "{error}");
        assert_eq!(
            fs::read_to_string(package_root.join("lib/bin.js")).unwrap(),
            "new half"
        );
        assert_eq!(
            fs::read_to_string(&plan.installation.shim).unwrap(),
            crlf("@echo new shim")
        );
        assert_eq!(
            fs::read_to_string(home.join("sessions/existing.json")).unwrap(),
            "saved session"
        );
        let backups = backup_directories(&app_data);
        assert_eq!(backups.len(), 1);
        let failure = fs::read_to_string(backups[0].join("failure.txt")).unwrap();
        assert!(failure.contains("simulated npm failure"), "{failure}");
        assert!(failure.contains("loopback 端口 3080"), "{failure}");
    }

    #[test]
    fn a_wrong_post_install_probe_restores_program_and_home_then_reports_the_restore() {
        let (_temp, plan, home, app_data) = setup();
        let old_shim = fs::read(&plan.installation.shim).unwrap();
        let error = apply_upgrade_with(
            &home,
            &app_data,
            &plan,
            &plan.support_range,
            |_, _| {},
            |plan| {
                write_file(
                    &plan.installation.package_root.join("package.json"),
                    r#"{"name":"@deepseek-ai/dsh","version":"0.3.0-rc.4"}"#,
                );
                write_file(&plan.installation.shim, &crlf("@echo new shim"));
                write_file(&home.join("probe-version.txt"), "0.3.0-rc.2");
                write_file(&home.join("new-version-only.txt"), "migrated data");
                Ok((true, vec![]))
            },
            |home| probe_fixture(home),
            || Ok(()),
        )
        .unwrap_err();
        assert!(error.contains("已自动恢复旧的 DSH 程序与数据"), "{error}");
        assert!(error.contains("重探确认入口为 0.3.0-rc.1"), "{error}");
        assert_eq!(
            fs::read_to_string(&plan.installation.package_root.join("package.json")).unwrap(),
            r#"{"name":"@deepseek-ai/dsh","version":"0.3.0-rc.1"}"#
        );
        assert_eq!(fs::read(&plan.installation.shim).unwrap(), old_shim);
        assert_eq!(
            fs::read_to_string(home.join("probe-version.txt")).unwrap(),
            "0.3.0-rc.1"
        );
        assert!(!home.join("new-version-only.txt").exists());
        assert_eq!(
            fs::read_to_string(home.join("sessions/existing.json")).unwrap(),
            "saved session"
        );
    }

    #[test]
    fn a_wrong_post_install_probe_keeps_program_and_home_when_recovery_is_blocked() {
        let (_temp, plan, home, app_data) = setup();
        let error = apply_upgrade_with(
            &home,
            &app_data,
            &plan,
            &plan.support_range,
            |_, _| {},
            |plan| {
                write_file(
                    &plan.installation.package_root.join("package.json"),
                    r#"{"name":"@deepseek-ai/dsh","version":"0.3.0-rc.4"}"#,
                );
                write_file(&plan.installation.shim, &crlf("@echo new shim"));
                write_file(&home.join("probe-version.txt"), "0.3.0-rc.2");
                write_file(&home.join("new-version-only.txt"), "migrated data");
                Ok((true, vec![]))
            },
            |home| probe_fixture(home),
            || Err("无法再次确认官方 Host 状态：probe unavailable".to_string()),
        )
        .unwrap_err();
        assert!(
            error.contains("没有自动恢复旧 DSH 程序，也没有回滚 DSH 数据"),
            "{error}"
        );
        assert!(error.contains("probe unavailable"), "{error}");
        assert_eq!(
            fs::read_to_string(&plan.installation.package_root.join("package.json")).unwrap(),
            r#"{"name":"@deepseek-ai/dsh","version":"0.3.0-rc.4"}"#
        );
        assert_eq!(
            fs::read_to_string(&plan.installation.shim).unwrap(),
            crlf("@echo new shim")
        );
        assert_eq!(
            fs::read_to_string(home.join("probe-version.txt")).unwrap(),
            "0.3.0-rc.2"
        );
        assert_eq!(
            fs::read_to_string(home.join("new-version-only.txt")).unwrap(),
            "migrated data"
        );
        assert_eq!(
            fs::read_to_string(home.join("sessions/existing.json")).unwrap(),
            "saved session"
        );
    }

    #[test]
    fn success_requires_the_actual_probe_to_report_the_target_version() {
        let (_temp, plan, home, app_data) = setup();
        let receipt = apply_upgrade_with(
            &home,
            &app_data,
            &plan,
            &plan.support_range,
            |_, _| {},
            |plan| {
                write_version(plan, &home, "0.3.0-rc.4");
                write_file(&plan.installation.shim, &crlf("@echo new shim"));
                Ok((true, vec![]))
            },
            |home| probe_fixture(home),
            || Ok(()),
        )
        .unwrap();
        assert!(receipt.manifest.complete);
        assert_eq!(probe_fixture(&home).unwrap().to_string(), "0.3.0-rc.4");
        assert!(receipt.directory.join("manifest.json").is_file());
        assert!(backup_directories(&app_data).contains(&receipt.directory));
    }

    #[test]
    fn rollback_restores_old_home_and_links_and_removes_new_state() {
        let (_temp, plan, home, app_data) = setup();
        let root = home.parent().unwrap().to_path_buf();
        let linked = root.join("linked-target");
        write_file(&linked.join("keep.txt"), "linked content");
        make_junction(&home.join("linked"), &linked);
        write_file(&home.join("backups/archive.json"), "old backup");
        write_file(&home.join("speech-to-text/model.bin"), "old model");
        let receipt = create_backup(&home, &app_data, &plan, "0.3.4", &plan.support_range).unwrap();
        write_file(
            &home.join("sessions/existing.json"),
            "changed by new version",
        );
        write_file(&home.join("sessions/new.json"), "new");
        write_file(
            &home.join("backups/archive.json"),
            "backup changed by new version",
        );
        write_file(
            &home.join("speech-to-text/model.bin"),
            "model changed by new version",
        );
        fs::remove_dir(&home.join("linked")).unwrap_or_else(|_| {
            let _ = Command::new("cmd")
                .args(["/D", "/C", "rmdir"])
                .arg(home.join("linked"))
                .status();
        });
        write_version(&plan, &home, "0.3.0-rc.4");

        let mut saw_restored_home = false;
        rollback_upgrade_with(
            &plan,
            &home,
            &receipt,
            |_| Some(plan.current_version.clone()),
            || {
                assert!(!home.join("sessions/new.json").exists());
                saw_restored_home = true;
            },
        )
        .unwrap();
        assert!(saw_restored_home);
        assert_eq!(
            fs::read_to_string(home.join("sessions/existing.json")).unwrap(),
            "saved session"
        );
        assert!(!home.join("sessions/new.json").exists());
        assert_eq!(probe_fixture(&home).unwrap(), plan.current_version);
        assert_eq!(
            fs::read_to_string(&plan.installation.package_root.join("lib/bin.js")).unwrap(),
            "old-bin"
        );
        assert_eq!(
            fs::read_to_string(home.join("linked/keep.txt")).unwrap(),
            "linked content"
        );
        assert_eq!(
            fs::read_to_string(home.join("backups/archive.json")).unwrap(),
            "old backup"
        );
        assert_eq!(
            fs::read_to_string(home.join("speech-to-text/model.bin")).unwrap(),
            "old model"
        );
    }

    #[test]
    fn a_tampered_snapshot_is_rejected_before_program_or_home_is_touched() {
        let (_temp, plan, home, app_data) = setup();
        let receipt = create_backup(&home, &app_data, &plan, "0.3.4", &plan.support_range).unwrap();
        write_version(&plan, &home, "0.3.0-rc.4");
        write_file(
            &receipt.directory.join("home/sessions/existing.json"),
            "tampered",
        );
        let mut touched_restored_home = false;
        let error = rollback_upgrade_with(
            &plan,
            &home,
            &receipt,
            |_| Some(plan.current_version.clone()),
            || touched_restored_home = true,
        )
        .unwrap_err();
        assert!(error.contains("校验不一致"), "{error}");
        assert!(!touched_restored_home);
        assert_eq!(probe_fixture(&home).unwrap().to_string(), "0.3.0-rc.4");
        assert_eq!(
            fs::read_to_string(home.join("sessions/existing.json")).unwrap(),
            "saved session"
        );
    }

    #[test]
    fn a_non_cmd_shim_never_qualifies_for_automatic_npm_upgrade() {
        let (_temp, plan, _home, _app_data) = setup();
        let alternative = plan.installation.shim.with_extension("ps1");
        write_file(&alternative, "not a cmd shim");
        assert!(detect_npm_installation(&alternative, &plan.current_version).is_none());
    }

    #[test]
    fn a_relative_link_target_matches_the_absolute_junction_target_it_denotes() {
        let (_temp, _plan, home, _app_data) = setup();
        let stage = home.parent().unwrap().join("stage");
        let target = stage.join("linked-target");
        fs::create_dir_all(&target).unwrap();
        let link = stage.join("linked");
        assert!(link_target_matches(
            &link,
            Path::new("linked-target"),
            "linked-target"
        ));
        assert!(link_target_matches(&link, &target, "linked-target"));
        assert!(!link_target_matches(&link, &target, "elsewhere"));
    }

    #[test]
    fn npm_view_latest_shape_keeps_the_node_engine_requirement() {
        let nested = br#"{
          "version": "0.3.0-rc.5",
          "engines": { "node": "^24.22.3 || >=26.13.1" }
        }"#;
        let (version, node) = parse_latest_view(nested).unwrap();
        assert_eq!(version.to_string(), "0.3.0-rc.5");
        assert_eq!(node.as_deref(), Some("^24.22.3 || >=26.13.1"));
        assert!(parse_latest_view(br#"{"version":"0.3.0-rc.5"}"#)
            .unwrap()
            .1
            .is_none());
    }

    #[cfg(windows)]
    #[test]
    fn command_output_handles_a_batch_path_with_spaces_and_a_quoted_argument() {
        let (_temp, _plan, home, _app_data) = setup();
        let folder = home.parent().unwrap().join("dir with spaces");
        let script = folder.join("fake npm.cmd");
        write_file(
            &script,
            &crlf("@echo off\necho FIRST=%~1\necho SECOND=%~2\nexit /b 7"),
        );
        let output =
            command_output(&script, &["one".to_string(), "two words".to_string()], &[]).unwrap();
        assert_eq!(output.status.code(), Some(7));
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(stdout.contains("FIRST=one"), "{stdout}");
        assert!(stdout.contains("SECOND=two words"), "{stdout}");
    }

    #[test]
    fn deep_directory_trees_do_not_overflow_the_backup_worker_stack() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("folio-dsh-upgrade-tests");
        fs::create_dir_all(&base).unwrap();
        let temp = tempfile::Builder::new()
            .prefix("deep-")
            .tempdir_in(base)
            .unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        let mut directory = source.clone();
        for index in 0..12 {
            directory = directory.join(format!("level-{index:02}"));
            fs::create_dir(&directory).unwrap();
            fs::write(directory.join("payload.txt"), format!("level {index}")).unwrap();
        }
        let destination = temp.path().join("destination");
        let (summary, links) = copy_tree(&source, &destination, &[]).unwrap();
        assert_eq!(summary.files, 12);
        assert_eq!(summary.links, 0);
        assert_eq!(summary.directories, 12);
        assert!(links.is_empty());
        let deepest = (0..12).fold(destination, |path, index| {
            path.join(format!("level-{index:02}"))
        });
        assert_eq!(
            fs::read_to_string(deepest.join("payload.txt")).unwrap(),
            "level 11"
        );
    }

    #[test]
    fn npm_install_keeps_install_script_warnings_visible() {
        let (_temp, plan, _home, _app_data) = setup();
        let args = npm_install_args(&plan);
        assert!(args.contains(&"--loglevel=warn".to_string()));
        assert!(!args.iter().any(|arg| arg == "--loglevel=error"));
        let expected = format!("@deepseek-ai/dsh@{}", plan.target_version);
        assert_eq!(
            args.last().map(String::as_str),
            Some(expected.as_str())
        );
    }

    #[cfg(windows)]
    #[test]
    fn npm_install_script_warning_yields_the_exact_allow_list_or_fails() {
        let status = Command::new("cmd")
            .args(["/D", "/C", "exit 0"])
            .status()
            .unwrap();
        let warning = "npm warn install-scripts 1 packages have install scripts not yet covered by allowScripts:\n\
npm warn install-scripts   node-pty@1.2.0-beta.15 (install: node scripts/prebuild.js)\n\
npm warn install-scripts Run `npm install -g --allow-scripts=node-pty` to allow these scripts once";
        let output = Output {
            status,
            stdout: Vec::new(),
            stderr: warning.as_bytes().to_vec(),
        };
        assert_eq!(skipped_install_scripts(&output), vec!["node-pty".to_string()]);
        assert!(npm_says_install_scripts_were_skipped(&output));

        let malformed = "npm warn install-scripts 1 packages have install scripts not yet covered by allowScripts:\n";
        let output = Output {
            status: Command::new("cmd")
                .args(["/D", "/C", "exit 0"])
                .status()
                .unwrap(),
            stdout: Vec::new(),
            stderr: malformed.as_bytes().to_vec(),
        };
        assert!(skipped_install_scripts(&output).is_empty());
        assert!(npm_says_install_scripts_were_skipped(&output));
    }
}
