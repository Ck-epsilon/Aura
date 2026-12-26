// AuraFolio launcher — first-run bootstrap.
//
// The Tauri shell ships the plugin payload beside the exe (`resources/packages`)
// and must make the profile point at *those* bytes before dsh boots, otherwise
// the window opens on a profile with no AuraFolio packages (or with links into an
// older checkout). This mirrors the Electron launcher's bootstrap step, in Rust:
//
//   1. the launcher chooses the DSH home before calling `bootstrap()`,
//   2. leave the version gate to dsh_setup (one supported range, not an exact
//      known-good string),
//   3. use the shared browser `web` profile (its user layer is initialized by
//      `dsh plugin --profile web add` on first use, never by copying a template),
//   4. link every payload package whose profile `link:` target is missing or stale.
//
// Nothing here deletes user data. A failed step returns a message that the splash
// window shows verbatim; the app never pretends to be ready.
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// The browser's shipped `web` profile, shared with AuraFolio so sessions,
/// credentials, pstack and model settings stay in one place. DSH rejects
/// `--from-default-profile web` for a shipped target, so the user layer is
/// initialized by `dsh plugin add` instead of being replaced.
pub(crate) const PROFILE: &str = "web";
const BUNDLE_NAME: &str = "@aurafolio/bundle";

#[derive(Debug, Clone)]
pub struct BootstrapReport {
    pub home: PathBuf,
    pub packages_dir: PathBuf,
    pub dsh_version: String,
    pub expected_version: String,
    pub linked: Vec<String>,
    /// Total DSH plugin packages verified for this launch (bundle + children).
    pub package_count: usize,
    pub created_profile: bool,
    pub extra_plugins: Vec<String>,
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
        Self {
            step,
            detail: detail.into(),
        }
    }
}

/// Plugin payload: `resources/packages` next to the installed exe, or the repo
/// checkout when running a source build (`cargo run` / `tauri dev`).
pub fn resolve_packages_dir(resource_dir: &Path) -> Option<PathBuf> {
    let shipped = plain_cli_path(&resource_dir.join("packages"));
    if shipped.join("bundle").join("package.json").is_file() {
        return Some(shipped);
    }
    let dev = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages");
    let dev = plain_cli_path(&dev.canonicalize().ok()?);
    if dev.join("bundle").join("package.json").is_file() {
        return Some(dev);
    }
    None
}

/// Tauri's resource directory is canonicalized and therefore starts with the
/// Windows verbatim prefix (`\\?\C:\...`). The official CLI hands paths to
/// pnpm; pnpm does not accept that spelling, so pass the same absolute path
/// without the verbatim prefix. Non-Windows paths are unchanged.
pub(crate) fn plain_cli_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.as_os_str().to_string_lossy();
        if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            if rest.as_bytes().get(1) == Some(&b':') {
                return PathBuf::from(rest);
            }
        }
    }
    path.to_path_buf()
}

/// Run `dsh` through cmd: the npm shim is a `.cmd`, which `Command::new("dsh")`
/// cannot execute directly on Windows.
pub fn run_dsh(args: &[&str], home: &Path) -> Result<String, BootstrapError> {
    let mut command = Command::new("cmd");
    command
        .arg("/C")
        .arg("dsh")
        .args(args)
        .env("DSH_HOME", home)
        .env_remove("DSH_PROFILE_DIR")
        .env_remove("DSH_WEB_URL")
        .env_remove("DSH_SESSION_ID")
        .stdin(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(crate::CREATE_NO_WINDOW);
    let output = command
        .output()
        .map_err(|err| BootstrapError::new("dsh", format!("无法启动 dsh：{err}")))?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !output.status.success() {
        let detail = if stderr.is_empty() { stdout } else { stderr };
        return Err(BootstrapError::new(
            "dsh",
            format!("dsh {} 失败：{detail}", args.join(" ")),
        ));
    }
    Ok(stdout)
}

fn read_manifest(path: &Path) -> Option<serde_json::Value> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
}

fn manifest_dependencies(
    manifest: &serde_json::Value,
) -> serde_json::Map<String, serde_json::Value> {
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
fn link_is_current(
    spec: Option<&serde_json::Value>,
    package_dir: &Path,
    profile_dir: &Path,
) -> bool {
    let Some(raw) = spec.and_then(|v| v.as_str()) else {
        return false;
    };
    let Some(target) = raw
        .strip_prefix("link:")
        .or_else(|| raw.strip_prefix("file:"))
    else {
        return false;
    };
    let target = if target == "~" {
        std::env::var_os("USERPROFILE")
            .map(PathBuf::from)
            .unwrap_or_default()
    } else {
        PathBuf::from(target)
    };
    let resolved = if target.is_absolute() {
        target
    } else {
        profile_dir.join(target)
    };
    let Ok(want) = std::fs::canonicalize(package_dir) else {
        return false;
    };
    let Ok(got) = std::fs::canonicalize(&resolved) else {
        return false;
    };
    want.to_string_lossy()
        .eq_ignore_ascii_case(&got.to_string_lossy())
}

fn package_entries(packages_dir: &Path) -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(packages_dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let manifest = dir.join("package.json");
        let Ok(text) = std::fs::read_to_string(&manifest) else {
            continue;
        };
        let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) else {
            continue;
        };
        let Some(name) = json.get("name").and_then(|v| v.as_str()) else {
            continue;
        };
        // Only DSH plugin packages participate in the profile. The repository
        // also carries an unrelated experimental `@aurafolio/folio` v0 package
        // with `engines.node`; linking that outside the official Host would
        // make the payload depend on which checkout happened to be bundled.
        if json
            .get("engines")
            .and_then(|value| value.get("dsh"))
            .and_then(|value| value.as_str())
            .is_none()
        {
            continue;
        }
        out.push((name.to_string(), dir));
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

#[derive(Debug, Default, PartialEq, Eq)]
struct ExtraPluginsPlan {
    packages: Vec<(String, PathBuf)>,
    skipped: Vec<String>,
}

/// Read the optional `extra-plugins.json` files. Missing files are normal; bad
/// JSON, non-arrays and non-string entries are ignored so one malformed entry
/// cannot break the bundled payload. A relative entry resolves against the
/// directory of the file that declares it (Electron resolved it against the
/// working directory, which made the result depend on how the app was started).
/// Bundled packages always win over an extra with the same package name.
fn collect_extra_plugins(
    extra_files: &[PathBuf],
    bundled: &[(String, PathBuf)],
) -> ExtraPluginsPlan {
    let bundled_names: HashSet<&str> = bundled.iter().map(|(name, _)| name.as_str()).collect();
    let mut accepted_names = HashSet::new();
    let mut seen_dirs = HashSet::new();
    let mut plan = ExtraPluginsPlan::default();

    for file in extra_files {
        let text = match std::fs::read_to_string(file) {
            Ok(text) => text,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => {
                crate::log(&format!(
                    "extra plugins: {} unreadable: {err}",
                    file.display()
                ));
                continue;
            }
        };
        let parsed: serde_json::Value = match serde_json::from_str(&text) {
            Ok(value) => value,
            Err(_) => {
                crate::log(&format!(
                    "extra plugins: {} is not valid JSON; skipped",
                    file.display()
                ));
                continue;
            }
        };
        let serde_json::Value::Array(entries) = parsed else {
            crate::log(&format!(
                "extra plugins: {} is not an array; skipped",
                file.display()
            ));
            continue;
        };
        let base_dir = file.parent().unwrap_or_else(|| Path::new("."));
        for entry in entries {
            let Some(raw) = entry.as_str() else {
                crate::log(&format!(
                    "extra plugins: ignoring non-string entry in {}",
                    file.display()
                ));
                continue;
            };
            if raw.is_empty() {
                continue;
            }
            let raw_path = Path::new(raw);
            let dir = if raw_path.is_absolute() {
                raw_path.to_path_buf()
            } else {
                base_dir.join(raw_path)
            };
            if !seen_dirs.insert(extra_path_key(&dir)) {
                continue;
            }
            if !dir.join("package.json").is_file() {
                crate::log(&format!(
                    "extra plugin skipped (no package.json): {}",
                    dir.display()
                ));
                plan.skipped.push(raw.to_string());
                continue;
            }
            let Some(name) = manifest_package_name(&dir) else {
                crate::log(&format!(
                    "extra plugin skipped (invalid package.json): {}",
                    dir.display()
                ));
                plan.skipped.push(raw.to_string());
                continue;
            };
            if bundled_names.contains(name.as_str()) {
                crate::log(&format!(
                    "extra plugin skipped (bundled package already present): {name} ({})",
                    dir.display()
                ));
                plan.skipped.push(raw.to_string());
                continue;
            }
            if !accepted_names.insert(name.clone()) {
                crate::log(&format!(
                    "extra plugin skipped (duplicate package name): {name} ({})",
                    dir.display()
                ));
                plan.skipped.push(raw.to_string());
                continue;
            }
            plan.packages.push((name, dir));
        }
    }
    plan
}

fn manifest_package_name(dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(dir.join("package.json")).ok()?;
    let json: serde_json::Value = serde_json::from_str(&text).ok()?;
    json.get("name")
        .and_then(serde_json::Value::as_str)
        .filter(|name| !name.is_empty())
        .map(str::to_string)
}

/// Resolve `.` and `..` without touching the filesystem. This lets two
/// spellings of the same non-existent path still deduplicate; existing paths
/// go through `canonicalize` for symlink and case handling.
fn lexical_normalize(path: &Path) -> PathBuf {
    use std::path::Component;

    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => match normalized.components().next_back() {
                Some(Component::Normal(_)) => {
                    normalized.pop();
                }
                Some(Component::RootDir) => {}
                Some(Component::Prefix(_) | Component::ParentDir | Component::CurDir) | None => {
                    normalized.push(component.as_os_str());
                }
            },
            other => normalized.push(other.as_os_str()),
        }
    }
    normalized
}

fn extra_path_key(path: &Path) -> String {
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| lexical_normalize(path));
    let key = resolved.to_string_lossy().replace('/', "\\");
    #[cfg(windows)]
    let key = key.to_ascii_lowercase();
    key
}

pub fn bootstrap(
    home: &Path,
    packages_dir: &Path,
    expected_version: &str,
    extra_files: &[PathBuf],
) -> Result<BootstrapReport, BootstrapError> {
    std::fs::create_dir_all(home).map_err(|err| {
        BootstrapError::new("home", format!("无法创建 {}：{err}", home.display()))
    })?;

    let expected_version = expected_version.to_string();
    let dsh_version = run_dsh(&["--version"], home).unwrap_or_default();

    let profile_dir = home.join("profiles").join(PROFILE);
    let profile_existed = profile_dir.join("package.json").is_file();
    // Do not create the profile explicitly. `dsh plugin add` below initializes
    // a missing user layer from the shipped `web` template, and leaves an
    // existing layer (pstack, model settings, plugin selection) untouched.

    let mut packages = package_entries(packages_dir);
    if packages.is_empty() {
        return Err(BootstrapError::new(
            "packages",
            format!("{} 下没有可安装的插件包", packages_dir.display()),
        ));
    }
    let extra_plan = collect_extra_plugins(extra_files, &packages);
    let extra_plugins = extra_plan
        .packages
        .iter()
        .map(|(name, _)| name.clone())
        .collect();
    packages.extend(extra_plan.packages);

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
        args.extend(
            install_dirs
                .iter()
                .map(|dir| dir.to_string_lossy().to_string()),
        );
        let borrowed: Vec<&str> = args.iter().map(String::as_str).collect();
        run_dsh(&borrowed, home).map_err(|err| {
            // The common clean-machine failure is a missing pnpm; dsh reports it and
            // the splash shows these words, not a generic "runtime failed".
            BootstrapError::new("install", format!("安装插件失败：{err}"))
        })?;
        linked = install_dirs
            .iter()
            .map(|dir| {
                dir.file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default()
            })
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
        package_count: packages.len(),
        created_profile: !profile_existed,
        extra_plugins,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn write_package(root: &Path, relative: &str, name: &str) -> PathBuf {
        let dir = root.join(relative);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("package.json"),
            serde_json::to_vec(&json!({ "name": name })).unwrap(),
        )
        .unwrap();
        dir
    }

    #[test]
    fn selects_only_the_exact_bundle_name() {
        let manifest = serde_json::json!({
            "dsh": { "profile": { "bundles": ["@aurafolio/rail", "@aurafolio/bundle"] } }
        });
        assert!(manifest_selects_bundle(&manifest, BUNDLE_NAME));
        assert!(!manifest_selects_bundle(&manifest, "@aurafolio/other"));
        assert!(!manifest_selects_bundle(
            &serde_json::json!({}),
            BUNDLE_NAME
        ));
        assert!(!manifest_selects_bundle(
            &serde_json::json!({ "dsh": { "profile": { "bundles": [] } } }),
            BUNDLE_NAME
        ));
    }

    #[test]
    fn extra_plugins_resolve_relative_paths_and_keep_bundled_packages_first() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let bundled_dir = write_package(root, "plugins/bundle", BUNDLE_NAME);
        write_package(root, "plugins/alpha", "alpha");
        write_package(root, "plugins/alpha-copy", "alpha");
        write_package(root, "plugins/beta", "beta");
        write_package(root, "plugins/gamma", "gamma");
        write_package(root, "plugins/clashing-bundle", BUNDLE_NAME);
        let bad_dir = root.join("plugins/bad");
        std::fs::create_dir_all(&bad_dir).unwrap();
        std::fs::write(bad_dir.join("package.json"), b"{ not json").unwrap();

        let app_dir = root.join("app");
        std::fs::create_dir_all(&app_dir).unwrap();
        let resource_file = app_dir.join("extra-plugins.json");
        std::fs::write(
            &resource_file,
            serde_json::to_vec(&json!([
                "../plugins/alpha",
                "../plugins/alpha-copy",
                "../plugins/clashing-bundle",
                "../plugins/missing",
                "",
                5,
                null,
                "../plugins/beta",
                "../plugins/beta",
                "../plugins/bad"
            ]))
            .unwrap(),
        )
        .unwrap();
        let user_dir = root.join("user");
        std::fs::create_dir_all(&user_dir).unwrap();
        let user_file = user_dir.join("extra-plugins.json");
        std::fs::write(
            &user_file,
            serde_json::to_vec(&json!([
                root.join("plugins/alpha").to_string_lossy(),
                "../plugins/gamma",
                "../plugins/gamma"
            ]))
            .unwrap(),
        )
        .unwrap();

        let bundled = vec![(BUNDLE_NAME.to_string(), bundled_dir)];
        let plan = collect_extra_plugins(&[resource_file, user_file], &bundled);
        let names: Vec<&str> = plan
            .packages
            .iter()
            .map(|(name, _)| name.as_str())
            .collect();
        assert_eq!(names, vec!["alpha", "beta", "gamma"]);
        for (index, relative) in ["alpha", "beta", "gamma"].into_iter().enumerate() {
            let expected = std::fs::canonicalize(root.join("plugins").join(relative)).unwrap();
            let actual = std::fs::canonicalize(&plan.packages[index].1).unwrap();
            assert_eq!(actual, expected);
        }
        // alpha-copy (duplicate name), clashing-bundle (bundled wins), missing
        // and bad (invalid manifest) are all reported; repeated paths and
        // non-string entries are ignored without being treated as packages.
        assert_eq!(plan.skipped.len(), 4);
    }

    #[test]
    fn malformed_extra_plugin_files_do_not_block_later_files() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        write_package(root, "plugins/delta", "delta");
        let invalid = root.join("invalid.json");
        std::fs::write(&invalid, b"{").unwrap();
        let not_array = root.join("not-array.json");
        std::fs::write(&not_array, br#"{"not":"an array"}"#).unwrap();
        let valid = root.join("valid.json");
        std::fs::write(
            &valid,
            serde_json::to_vec(&json!([root.join("plugins/delta").to_string_lossy()])).unwrap(),
        )
        .unwrap();

        let plan =
            collect_extra_plugins(&[root.join("missing.json"), invalid, not_array, valid], &[]);
        assert_eq!(plan.packages.len(), 1);
        assert_eq!(plan.packages[0].0, "delta");
        assert!(plan.skipped.is_empty());
    }
}
