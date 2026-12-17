// AuraFolio launcher — first-run bootstrap.
//
// The Tauri shell ships the plugin payload beside the exe (`resources/packages`)
// and must make the profile point at *those* bytes before dsh boots, otherwise
// the window opens on a profile with no AuraFolio packages (or with links into an
// older checkout). This mirrors the Electron launcher's bootstrap step, in Rust:
//
//   1. choose a DSH home (the user's `~/.dsh` when present, so login and sessions
//      survive the switch to the installed app; otherwise an app-owned home),
//   2. version gate against known-good.json (a warning, never a block),
//   3. create the profile from the shipped web template on first run,
//   4. link every payload package whose profile `link:` target is missing or stale.
//
// Nothing here deletes user data. A failed step returns a message that the splash
// window shows verbatim; the app never pretends to be ready.
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Known-good dsh version, embedded so the gate works even when the resource
/// directory is missing (a source build without `bundle.resources`).
const KNOWN_GOOD_JSON: &str = include_str!("../../launcher/known-good.json");
const PROFILE: &str = "aurafolio";
const BUNDLE_NAME: &str = "@aurafolio/bundle";

#[derive(Debug, Clone)]
pub struct BootstrapReport {
    pub home: PathBuf,
    pub packages_dir: PathBuf,
    pub dsh_version: String,
    pub expected_version: String,
    pub linked: Vec<String>,
    pub created_profile: bool,
}

#[derive(Debug)]
pub struct BootstrapError {
    pub step: &'static str,
    pub detail: String,
}

impl std::fmt::Display for BootstrapError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.step, self.detail)
    }
}

impl BootstrapError {
    fn new(step: &'static str, detail: impl Into<String>) -> Self {
        Self { step, detail: detail.into() }
    }
}

/// `~/.dsh` when it exists (it is what the user's login and sessions live in),
/// otherwise the app-owned home under APPDATA. `AURAFOLIO_HOME` overrides both.
pub fn resolve_home(app_home: &Path) -> PathBuf {
    if let Some(value) = std::env::var_os("AURAFOLIO_HOME") {
        return PathBuf::from(value);
    }
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let shared = PathBuf::from(profile).join(".dsh");
        if shared.is_dir() {
            return shared;
        }
    }
    app_home.to_path_buf()
}

/// Plugin payload: `resources/packages` next to the installed exe, or the repo
/// checkout when running a source build (`cargo run` / `tauri dev`).
pub fn resolve_packages_dir(resource_dir: &Path) -> Option<PathBuf> {
    let shipped = resource_dir.join("packages");
    if shipped.join("bundle").join("package.json").is_file() {
        return Some(shipped);
    }
    let dev = Path::new(env!("CARGO_MANIFEST_DIR")).join("../packages");
    let dev = dev.canonicalize().ok()?;
    if dev.join("bundle").join("package.json").is_file() {
        return Some(dev);
    }
    None
}

pub fn resolve_known_good(resource_dir: &Path) -> String {
    let shipped = resource_dir.join("known-good.json");
    if let Ok(text) = std::fs::read_to_string(&shipped) {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(version) = json.get("dsh").and_then(|v| v.as_str()) {
                return version.to_string();
            }
        }
    }
    serde_json::from_str::<serde_json::Value>(KNOWN_GOOD_JSON)
        .ok()
        .and_then(|json| json.get("dsh").and_then(|v| v.as_str()).map(str::to_string))
        .unwrap_or_else(|| "unknown".into())
}

/// Run `dsh` through cmd: the npm shim is a `.cmd`, which `Command::new("dsh")`
/// cannot execute directly on Windows.
pub fn run_dsh(args: &[&str], home: &Path) -> Result<String, BootstrapError> {
    let output = Command::new("cmd")
        .arg("/C")
        .arg("dsh")
        .args(args)
        .env("DSH_HOME", home)
        .stdin(Stdio::null())
        .output()
        .map_err(|err| BootstrapError::new("dsh", format!("无法启动 dsh：{err}")))?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !output.status.success() {
        let detail = if stderr.is_empty() { stdout } else { stderr };
        return Err(BootstrapError::new("dsh", format!("dsh {} 失败：{detail}", args.join(" "))));
    }
    Ok(stdout)
}

fn read_manifest(path: &Path) -> Option<serde_json::Value> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
}

fn manifest_dependencies(manifest: &serde_json::Value) -> serde_json::Map<String, serde_json::Value> {
    manifest
        .get("dependencies")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default()
}

/// `dsh.profile.bundles` is what actually selects the AuraFolio UI. A linked
/// dependency alone is not enough: the user can unselect the bundle in the plugin
/// manager while every dependency stays correctly linked.
fn manifest_selects_bundle(manifest: &serde_json::Value, name: &str) -> bool {
    manifest
        .get("dsh")
        .and_then(|v| v.get("profile"))
        .and_then(|v| v.get("bundles"))
        .and_then(|v| v.as_array())
        .map(|bundles| bundles.iter().any(|bundle| bundle.as_str() == Some(name)))
        .unwrap_or(false)
}

/// Compare a profile `link:`/`file:` spec with the payload directory it must point
/// at. A registry spec or a different real path is stale: loading those bytes would
/// run an older AuraFolio against this shell.
fn link_is_current(spec: Option<&serde_json::Value>, package_dir: &Path, profile_dir: &Path) -> bool {
    let Some(raw) = spec.and_then(|v| v.as_str()) else { return false };
    let Some(target) = raw.strip_prefix("link:").or_else(|| raw.strip_prefix("file:")) else {
        return false;
    };
    let target = if target == "~" {
        std::env::var_os("USERPROFILE").map(PathBuf::from).unwrap_or_default()
    } else {
        PathBuf::from(target)
    };
    let resolved = if target.is_absolute() { target } else { profile_dir.join(target) };
    let Ok(want) = std::fs::canonicalize(package_dir) else { return false };
    let Ok(got) = std::fs::canonicalize(&resolved) else { return false };
    want.to_string_lossy().eq_ignore_ascii_case(&got.to_string_lossy())
}

fn package_entries(packages_dir: &Path) -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(packages_dir) else { return out };
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let manifest = dir.join("package.json");
        let Ok(text) = std::fs::read_to_string(&manifest) else { continue };
        let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) else { continue };
        let Some(name) = json.get("name").and_then(|v| v.as_str()) else { continue };
        out.push((name.to_string(), dir));
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

pub fn bootstrap(home: &Path, packages_dir: &Path, expected_version: &str) -> Result<BootstrapReport, BootstrapError> {
    std::fs::create_dir_all(home)
        .map_err(|err| BootstrapError::new("home", format!("无法创建 {}：{err}", home.display())))?;

    let expected_version = expected_version.to_string();
    let dsh_version = run_dsh(&["--version"], home).unwrap_or_default();
    if !dsh_version.is_empty()
        && !expected_version.is_empty()
        && expected_version != "unknown"
        && !dsh_version.starts_with(&expected_version)
    {
        // A warning, not a block: the launcher must still open on a slightly newer
        // dsh (the npm `latest` can move), and the splash reports the mismatch.
        crate::log(&format!(
            "dsh {dsh_version} differs from known-good {expected_version}"
        ));
    }

    let profile_dir = home.join("profiles").join(PROFILE);
    let mut created_profile = false;
    if !profile_dir.join("package.json").is_file() {
        run_dsh(&["--profile", PROFILE, "--from-default-profile", "web", "--dump-config"], home)
            .map_err(|err| BootstrapError::new("profile", format!("创建 profile 失败：{err}")))?;
        created_profile = true;
    }

    let packages = package_entries(packages_dir);
    if packages.is_empty() {
        return Err(BootstrapError::new(
            "packages",
            format!("{} 下没有可安装的插件包", packages_dir.display()),
        ));
    }

    let Some((_, bundle_dir)) = packages.iter().find(|(name, _)| name == BUNDLE_NAME) else {
        return Err(BootstrapError::new(
            "packages",
            format!("AuraFolio 安装包内缺少 {BUNDLE_NAME}，无法加载界面。"),
        ));
    };
    let bundle_dir = bundle_dir.clone();

    let profile_json = profile_dir.join("package.json");
    let manifest = read_manifest(&profile_json);
    let dependencies = manifest
        .as_ref()
        .map(manifest_dependencies)
        .unwrap_or_default();
    let bundle_selected = manifest
        .as_ref()
        .map(|value| manifest_selects_bundle(value, BUNDLE_NAME))
        .unwrap_or(false);
    let mut stale: Vec<PathBuf> = Vec::new();
    for (name, dir) in &packages {
        if !link_is_current(dependencies.get(name), dir, &profile_dir) {
            stale.push(dir.clone());
        }
    }
    let mut install_dirs = stale;
    if !bundle_selected && !install_dirs.iter().any(|dir| dir == &bundle_dir) {
        // Re-adding the bundle directory makes `dsh plugin add` select it again.
        install_dirs.push(bundle_dir);
    }

    let mut linked = Vec::new();
    if !install_dirs.is_empty() {
        let mut args: Vec<String> = vec![
            "plugin".into(),
            "--profile".into(),
            PROFILE.into(),
            "add".into(),
        ];
        args.extend(install_dirs.iter().map(|dir| dir.to_string_lossy().to_string()));
        let borrowed: Vec<&str> = args.iter().map(String::as_str).collect();
        run_dsh(&borrowed, home).map_err(|err| {
            // The common clean-machine failure is a missing pnpm; dsh reports it and
            // the splash shows these words, not a generic "runtime failed".
            BootstrapError::new("install", format!("安装插件失败：{err}"))
        })?;
        linked = install_dirs
            .iter()
            .map(|dir| dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default())
            .collect();

        // `dsh plugin add` selects the bundle it installs, but the bundle selection
        // is the one thing that decides whether any AuraFolio UI loads at all.
        // Verify it instead of trusting a successful package-manager run.
        let Some(manifest) = read_manifest(&profile_json) else {
            return Err(BootstrapError::new(
                "bundle",
                "AuraFolio 插件已安装，但无法读取 DSH profile 清单。",
            ));
        };
        if !manifest_selects_bundle(&manifest, BUNDLE_NAME) {
            return Err(BootstrapError::new(
                "bundle",
                "AuraFolio 插件已安装，但未在 DSH profile 中启用 @aurafolio/bundle。",
            ));
        }
    }

    Ok(BootstrapReport {
        home: home.to_path_buf(),
        packages_dir: packages_dir.to_path_buf(),
        dsh_version,
        expected_version,
        linked,
        created_profile,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_only_the_exact_bundle_name() {
        let manifest = serde_json::json!({
            "dsh": { "profile": { "bundles": ["@aurafolio/rail", "@aurafolio/bundle"] } }
        });
        assert!(manifest_selects_bundle(&manifest, BUNDLE_NAME));
        assert!(!manifest_selects_bundle(&manifest, "@aurafolio/other"));
        assert!(!manifest_selects_bundle(&serde_json::json!({}), BUNDLE_NAME));
        assert!(!manifest_selects_bundle(
            &serde_json::json!({ "dsh": { "profile": { "bundles": [] } } }),
            BUNDLE_NAME
        ));
    }
}
