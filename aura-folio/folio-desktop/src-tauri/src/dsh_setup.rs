// AuraFolio launcher — DSH compatibility gate.
//
// Folio deliberately ships neither Node nor DSH. It inherits the installation
// the user already has and answers one question: is its version inside the
// range the shipped bundle supports?
//
// The range comes from the bundle's `engines.dsh`, and the matcher reproduces
// npm's `semver.satisfies(..., { includePrerelease: true })` semantics,
// including prereleases. Probe/classify only read; they never install, replace,
// or modify DSH or the user's home.
use std::fs;
use std::path::{Path, PathBuf};

use semver::{Comparator, Op, Version, VersionReq};
use serde_json::Value;

use crate::bootstrap;

const DSH_COMMAND: &str = "dsh";
const BUNDLE_MANIFEST: &str = include_str!("../../../packages/bundle/package.json");

// ---------------------------------------------------------------------------
// The shipped support range
// ---------------------------------------------------------------------------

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
// Version parsing, probe, and compatibility classification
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
pub(crate) struct Probe {
    pub shim: Option<PathBuf>,
    pub version: Option<Version>,
    pub version_error: Option<String>,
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

// ---------------------------------------------------------------------------
// Read-only DSH probe
// ---------------------------------------------------------------------------

/// Resolve a command directly from PATH in cmd's order: directories from first
/// to last, and within each directory the usual COM/EXE/BAT/CMD extension
/// precedence. The extensionless npm sh is a POSIX shell shim and must not win
/// on Windows. Scanning the inherited PATH avoids relying on whether a child
/// `where.exe` happens to inherit a usable environment.
fn find_executable(name: &str, path: &std::ffi::OsStr) -> Option<PathBuf> {
    #[cfg(windows)]
    if let Ok(current) = std::env::current_dir() {
        for extension in ["com", "exe", "bat", "cmd"] {
            let candidate = current.join(format!("{name}.{extension}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    for dir in std::env::split_paths(path) {
        #[cfg(windows)]
        {
            for extension in ["com", "exe", "bat", "cmd"] {
                let candidate = dir.join(format!("{name}.{extension}"));
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
        #[cfg(not(windows))]
        {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Package-manager work must use the executable in the user's current PATH,
/// never an assumed default install prefix.
pub(crate) fn which(name: &str) -> Option<PathBuf> {
    find_executable(name, &std::env::var_os("PATH")?)
}

fn truncate(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        return text.to_string();
    }
    text.chars().skip(count - max).collect()
}

/// Probe the installed DSH. `home` is only used for `dsh --version`, exactly as
/// the Host will use it, so custom home configuration is reflected here.
pub(crate) fn probe(home: &Path) -> Probe {
    let shim = which(DSH_COMMAND);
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
    Probe {
        shim,
        version,
        version_error,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(text: &str) -> Version {
        Version::parse(text).unwrap()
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
            version: Some(v("0.3.1")),
            version_error: None,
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

    #[cfg(windows)]
    #[test]
    fn executable_lookup_prefers_directories_then_cmd_extension_order() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("folio-dsh-setup-tests");
        fs::create_dir_all(&base).unwrap();
        let temp = tempfile::Builder::new()
            .prefix("lookup-")
            .tempdir_in(&base)
            .unwrap();
        let first = temp.path().join("first");
        let second = temp.path().join("second");
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&second).unwrap();
        fs::write(first.join("tool.exe"), b"").unwrap();
        fs::write(first.join("tool.cmd"), b"").unwrap();
        fs::write(second.join("tool.bat"), b"").unwrap();
        let path = format!("{};{}", first.display(), second.display());
        assert_eq!(
            find_executable("tool", std::ffi::OsStr::new(&path)).unwrap(),
            first.join("tool.exe")
        );
        fs::remove_file(first.join("tool.exe")).unwrap();
        assert_eq!(
            find_executable("tool", std::ffi::OsStr::new(&path)).unwrap(),
            first.join("tool.cmd")
        );
        fs::remove_file(first.join("tool.cmd")).unwrap();
        assert_eq!(
            find_executable("tool", std::ffi::OsStr::new(&path)).unwrap(),
            second.join("tool.bat")
        );
        assert!(find_executable("missing", std::ffi::OsStr::new(&path)).is_none());
    }
}
