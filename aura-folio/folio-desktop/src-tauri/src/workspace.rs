// Registered-workspace read/open scopes for the legacy desktop bridge.
//
// The page never names a trusted root: roots come only from dsh's persisted
// workspace registry (`<DSH_HOME>/storages/workspace.json`). Opening or
// reading a transcript path is limited to a registered workspace. There is
// no memory write scope: handoff files use the authenticated Host API.
// Existing links and junctions are resolved before that check, so a link inside
// a workspace cannot redirect a file operation outside it. Everything is
// fail-closed: an unreadable registry or unresolvable link refuses the request.
use std::fs;
use std::path::{Component, Path, PathBuf};

const WORKSPACE_UNIT: &str = "workspace";
const WORKSPACE_VERSION_MIN: u64 = 2;
const WORKSPACE_VERSION_MAX: u64 = 3;
const NO_ROOTS: &str = "no registered workspace roots (fail-closed)";

/// `open` is an explicit allowlist of display/data/source types, not a
/// blacklist of known script extensions. The OS default app may open these in
/// an editor or a browser, but the list excludes Windows executable shortcuts,
/// installers, script-host and macro-enabled document types. HTML/SVG remain
/// active browser content and are not claimed to be inert.
const OPENABLE_EXTENSIONS: &[&str] = &[
    // Plain text, data, and source files normally viewed in an editor.
    "txt",
    "md",
    "markdown",
    "mdx",
    "csv",
    "tsv",
    "log",
    "json",
    "jsonl",
    "ndjson",
    "yaml",
    "yml",
    "toml",
    "ini",
    "cfg",
    "conf",
    "properties",
    "xml",
    "html",
    "htm",
    "xhtml",
    "css",
    "scss",
    "less",
    "rs",
    "go",
    "ts",
    "tsx",
    "jsx",
    "c",
    "h",
    "cc",
    "cpp",
    "cxx",
    "hpp",
    "hh",
    "cs",
    "java",
    "kt",
    "swift",
    "dart",
    "sql",
    "graphql",
    "gql",
    "proto",
    "vue",
    "svelte",
    // Still images.
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "bmp",
    "ico",
    "svg",
    // Document formats without executable/macro extensions.
    "pdf",
    "docx",
    "xlsx",
    "pptx",
    "odt",
    "ods",
    "odp",
];

/// Read the writable roots out of dsh's own workspace registry.
///
/// The registry is a storage-json unit (`unit.name == "workspace"`). Version 2
/// stores one `path` on each workspace record. DSH 0.4 stores version 3: each
/// workspace names a `defaultEnvironmentId`, and the environment owns the
/// ordered directory resources. A missing, foreign or malformed store is an
/// error; callers treat that as "no trusted roots" and refuse.
pub fn load_roots(store_path: &Path) -> Result<Vec<PathBuf>, String> {
    let text = fs::read_to_string(store_path).map_err(|error| error.to_string())?;
    let document: serde_json::Value =
        serde_json::from_str(&text).map_err(|error| error.to_string())?;
    let Some(document) = document.as_object() else {
        return Err("workspace store is not an object".into());
    };
    let Some(unit) = document.get("unit").and_then(serde_json::Value::as_object) else {
        return Err("workspace store has a foreign unit header".into());
    };
    if unit.get("name").and_then(serde_json::Value::as_str) != Some(WORKSPACE_UNIT) {
        return Err("workspace store has a foreign unit header".into());
    }
    let version = unit.get("version").and_then(serde_json::Value::as_u64);
    if !matches!(version, Some(WORKSPACE_VERSION_MIN..=WORKSPACE_VERSION_MAX)) {
        return Err(format!(
            "workspace store has an unsupported version: {}",
            version.map_or_else(|| "missing".to_string(), |value| value.to_string())
        ));
    }
    let Some(tables) = document
        .get("tables")
        .and_then(serde_json::Value::as_object)
    else {
        return Err("workspace store has no workspaces table".into());
    };
    let Some(table) = tables
        .get("workspaces")
        .and_then(serde_json::Value::as_object)
    else {
        return Err("workspace store has no workspaces table".into());
    };
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut add_root = |candidate: &str| {
        if !fully_qualified(candidate) {
            return;
        }
        let Some(resolved) = resolve_absolute(Path::new(candidate)) else {
            return;
        };
        if !roots.iter().any(|root| same_path(root, &resolved)) {
            roots.push(resolved);
        }
    };
    let environments = if version == Some(3) {
        Some(
            tables
                .get("environments")
                .and_then(serde_json::Value::as_object)
                .ok_or_else(|| "workspace store has no environments table".to_string())?,
        )
    } else {
        None
    };
    for record in table.values() {
        if let Some(environments) = environments {
            let Some(environment_id) = record
                .get("defaultEnvironmentId")
                .and_then(serde_json::Value::as_str)
            else {
                continue;
            };
            let Some(resources) = environments
                .get(environment_id)
                .and_then(|environment| environment.get("resources"))
                .and_then(serde_json::Value::as_array)
            else {
                continue;
            };
            for resource in resources {
                if resource.get("kind").and_then(serde_json::Value::as_str) == Some("dir") {
                    if let Some(candidate) =
                        resource.get("path").and_then(serde_json::Value::as_str)
                    {
                        add_root(candidate);
                    }
                }
            }
        } else if let Some(candidate) =
            record.get("path").and_then(serde_json::Value::as_str)
        {
            add_root(candidate);
        }
    }
    Ok(roots)
}

/// A fully-qualified path, the way `workspace-scope.js` means it: absolute with
/// its own drive/UNC root, never `\foo`, `/foo` or `C:relative`.
fn fully_qualified(candidate: &str) -> bool {
    if candidate.is_empty() {
        return false;
    }
    Path::new(candidate).is_absolute()
}

/// Resolve a path lexically (no symlink following), matching `path.resolve` for
/// the inputs the bridge uses. Drive-relative Windows paths are refused rather
/// than guessed at.
fn resolve_absolute(input: &Path) -> Option<PathBuf> {
    let joined = if input.is_absolute() {
        input.to_path_buf()
    } else {
        let mut components = input.components();
        if matches!(components.next(), Some(Component::Prefix(_))) {
            return None;
        }
        std::env::current_dir().ok()?.join(input)
    };
    normalize_lexical(&joined)
}

fn normalize_lexical(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() {
        return None;
    }
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => out.push(prefix.as_os_str()),
            Component::RootDir => out.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                // Clamp at the root, like path.resolve: `C:\..\x` is `C:\x`.
                if matches!(out.components().last(), Some(Component::Normal(_))) {
                    out.pop();
                }
            }
            Component::Normal(segment) => out.push(segment),
        }
    }
    out.is_absolute().then_some(out)
}

/// Component keys in which Windows comparisons are case-insensitive, matching
/// `comparablePath` in the Electron launcher.
fn component_keys(path: &Path) -> Vec<String> {
    path.components()
        .map(|component| {
            let text = component.as_os_str().to_string_lossy();
            #[cfg(windows)]
            {
                text.to_lowercase()
            }
            #[cfg(not(windows))]
            {
                text.into_owned()
            }
        })
        .collect()
}

fn same_path(first: &Path, second: &Path) -> bool {
    component_keys(first) == component_keys(second)
}

/// Does any registered root contain `target`? Lexical only; `..` has already
/// been resolved by `resolve_absolute`.
pub fn within_root(roots: &[PathBuf], target: &Path) -> bool {
    let Some(target) = resolve_absolute(target) else {
        return false;
    };
    let target_keys = component_keys(&target);
    roots.iter().any(|root| {
        let Some(root) = resolve_absolute(root) else {
            return false;
        };
        let root_keys = component_keys(&root);
        target_keys.len() >= root_keys.len()
            && target_keys
                .iter()
                .zip(&root_keys)
                .all(|(target, root)| target == root)
    })
}

/// Resolve a path for a file operation. Existing links are followed to their
/// real target. A not-yet-created leaf is appended to its canonical existing
/// ancestor, which catches a junction in any parent. An existing but dangling
/// link is refused rather than treated as a new file (opening it could follow
/// it outside the workspace).
fn canonical_target(path: &Path) -> Option<PathBuf> {
    let mut current = path.to_path_buf();
    let mut missing = Vec::new();
    loop {
        match fs::symlink_metadata(&current) {
            Ok(_) => {
                let mut resolved = fs::canonicalize(&current).ok()?;
                for segment in missing.iter().rev() {
                    resolved.push(segment);
                }
                return Some(resolved);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                missing.push(current.file_name()?.to_os_string());
                if !current.pop() {
                    return None;
                }
            }
            Err(_) => return None,
        }
    }
}

fn canonical_within_root(roots: &[PathBuf], target: &Path) -> Option<PathBuf> {
    canonical_location(roots, target).map(|(root, relative)| root.join(relative))
}

/// Resolve a target and return both its real path and that path relative to
/// the canonical registered root that contains it.
fn canonical_location(roots: &[PathBuf], target: &Path) -> Option<(PathBuf, PathBuf)> {
    let resolved = canonical_target(target)?;
    roots.iter().find_map(|root| {
        let real_root = fs::canonicalize(root).ok()?;
        let relative = resolved.strip_prefix(&real_root).ok()?.to_path_buf();
        Some((real_root, relative))
    })
}

/// Refuse every symbolic-link/junction component below the registered root for
/// open. The root itself may be a registered link, but an alias inside it must
/// not redirect an opened file or change the type checked by the allowlist.
fn refuse_links_below_root(roots: &[PathBuf], lexical: &Path) -> Result<(), String> {
    let target_keys = component_keys(lexical);
    let (root, root_len) = roots
        .iter()
        .find_map(|root| {
            let root_keys = component_keys(root);
            (target_keys.len() >= root_keys.len()
                && target_keys.iter().zip(&root_keys).all(|(a, b)| a == b))
            .then_some((root, root_keys.len()))
        })
        .ok_or_else(|| "path is outside the registered workspaces".to_string())?;
    let mut current = root.clone();
    for component in lexical.components().skip(root_len) {
        current.push(component.as_os_str());
        match fs::symlink_metadata(&current) {
            Ok(metadata) => {
                #[cfg(windows)]
                let linked = {
                    use std::os::windows::fs::MetadataExt;
                    metadata.file_type().is_symlink() || metadata.file_attributes() & 0x400 != 0
                };
                #[cfg(not(windows))]
                let linked = metadata.file_type().is_symlink();
                if linked {
                    return Err("path traverses a link inside a registered workspace".into());
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            Err(_) => return Err("path components cannot be inspected safely".into()),
        }
    }
    Ok(())
}

/// Validate a read or stat request against the real filesystem location.
/// Registered workspaces are readable; everything else, including a symlink
/// escape, is refused. `stat` must call this before reporting existence.
pub fn check_read(roots: &[PathBuf], target: &Path) -> Result<PathBuf, String> {
    if roots.is_empty() {
        return Err(NO_ROOTS.into());
    }
    if !target.is_absolute() {
        return Err("path must be absolute".into());
    }
    let lexical = resolve_absolute(target).ok_or_else(|| "path must be absolute".to_string())?;
    if !within_root(roots, &lexical) {
        return Err("path is outside the registered workspaces".into());
    }
    canonical_within_root(roots, &lexical)
        .ok_or_else(|| "path does not resolve inside the registered workspaces".into())
}

fn openable_extension(path: &Path) -> Option<String> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    // Exact extension only: Windows trims trailing dots/spaces and treats a
    // colon as an alternate stream, so none of those spellings is allowlisted.
    OPENABLE_EXTENSIONS
        .contains(&extension.as_str())
        .then_some(extension)
}

/// Validate an `open` request: an absolute existing-or-not path inside a
/// registered workspace whose final name is an explicitly allowed, non-active
/// display type. Unknown extensions fail closed (for example .hta, .lnk,
/// .js, .bat, .ps1, .msi, .docm, or any new shell-executed type).
pub fn check_open(roots: &[PathBuf], target: &str) -> Result<PathBuf, String> {
    if target.is_empty() {
        return Err("missing path".into());
    }
    if !fully_qualified(target) {
        return Err("path must be absolute".into());
    }
    let resolved = resolve_absolute(Path::new(target)).ok_or_else(|| "path must be absolute")?;
    if !within_root(roots, &resolved) {
        return Err("path is outside the registered workspaces".into());
    }
    refuse_links_below_root(roots, &resolved)?;
    if openable_extension(&resolved).is_none() {
        return Err("opening this file type is not allowed; only allowlisted document, data, source, or image types are permitted".into());
    }
    let real = canonical_within_root(roots, &resolved)
        .ok_or_else(|| "path does not resolve inside the registered workspaces".to_string())?;
    // Check the real target as well as the requested name. An internal link
    // called notes.txt must not launder a payload.exe target. The allowlist is
    // re-applied to the canonical name, and directories are not opened.
    if real.is_dir() || openable_extension(&real).is_none() {
        return Err("the real target is a directory or a disallowed file type".into());
    }
    Ok(real)
}

#[cfg(test)]
mod tests {
    use super::{check_open, check_read, load_roots, within_root};
    use serde_json::json;
    use std::fs;
    use std::path::{Path, PathBuf};

    fn write_store(home: &Path, roots: &[&Path]) -> PathBuf {
        let store = home.join("storages").join("workspace.json");
        fs::create_dir_all(store.parent().unwrap()).unwrap();
        let mut table = serde_json::Map::new();
        for (index, root) in roots.iter().enumerate() {
            table.insert(
                format!("w{index}"),
                json!({ "path": root.to_string_lossy() }),
            );
        }
        fs::write(
            &store,
            serde_json::to_vec(&json!({
                "unit": { "name": "workspace", "version": 2 },
                "tables": { "workspaces": table }
            }))
            .unwrap(),
        )
        .unwrap();
        store
    }

    #[test]
    fn loads_registered_roots_and_ignores_bad_records() {
        let home = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let store = home.path().join("storages").join("workspace.json");
        fs::create_dir_all(store.parent().unwrap()).unwrap();
        fs::write(
            &store,
            serde_json::to_vec(&json!({
                "unit": { "name": "workspace", "version": 2 },
                "tables": { "workspaces": {
                    "one": { "path": root.path() },
                    "relative": { "path": "relative/path" },
                    "missing": { "path": 42 }
                } }
            }))
            .unwrap(),
        )
        .unwrap();
        let roots = load_roots(&store).expect("valid registry");
        assert_eq!(roots.len(), 1);
        assert!(roots[0].is_absolute());
        assert!(within_root(&roots, root.path()));

        fs::write(
            &store,
            r#"{"unit":{"name":"other","version":2},"tables":{}}"#,
        )
        .unwrap();
        assert!(load_roots(&store).is_err());
        fs::write(
            &store,
            r#"{"unit":{"name":"workspace","version":4},"tables":{}}"#,
        )
        .unwrap();
        assert!(load_roots(&store).is_err());
    }

    #[test]
    fn loads_v3_workspace_environment_directories() {
        let home = tempfile::tempdir().unwrap();
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let store = home.path().join("storages").join("workspace.json");
        fs::create_dir_all(store.parent().unwrap()).unwrap();
        fs::write(
            &store,
            serde_json::to_vec(&json!({
                "unit": { "name": "workspace", "version": 3 },
                "tables": {
                    "workspaces": {
                        "one": {
                            "title": "one",
                            "defaultEnvironmentId": "env-one",
                            "sessionIds": []
                        },
                        "missing-environment": { "defaultEnvironmentId": "absent" }
                    },
                    "environments": {
                        "env-one": { "resources": [
                            { "kind": "dir", "path": first.path() },
                            { "kind": "dir", "path": second.path() },
                            { "kind": "remote", "path": "not-a-local-directory" }
                        ] },
                        "unused": { "resources": [{ "kind": "dir", "path": second.path() }] }
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();
        let roots = load_roots(&store).expect("valid v3 registry");
        assert_eq!(roots.len(), 2);
        assert!(within_root(&roots, first.path()));
        assert!(within_root(&roots, second.path()));
        assert!(!within_root(&roots, Path::new("not-a-local-directory")));
    }

    #[test]
    fn open_scope_refuses_outside_and_executables() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let roots = vec![root.path().to_path_buf()];
        let inside = root.path().join("notes.html");
        fs::write(&inside, "ok").unwrap();

        assert!(check_open(&roots, inside.to_str().unwrap()).is_ok());
        let hta = root
            .path()
            .join(".aurafolio")
            .join("assets")
            .join("report.hta");
        fs::create_dir_all(hta.parent().unwrap()).unwrap();
        fs::write(&hta, "fixture-not-executed").unwrap();
        assert!(check_open(&roots, hta.to_str().unwrap())
            .unwrap_err()
            .contains("file type is not allowed"));
        assert!(check_open(
            &roots,
            root.path()
                .join(".aurafolio")
                .join("assets")
                .join("REPORT.HTA")
                .to_str()
                .unwrap()
        )
        .is_err());
        assert!(check_open(&roots, outside.path().join("x.html").to_str().unwrap()).is_err());
        assert!(check_open(&roots, "notes.html").is_err());
        assert!(check_open(&roots, "").is_err());
        assert!(check_open(&roots, root.path().join("run.bat").to_str().unwrap()).is_err());
        assert!(check_open(&roots, root.path().join("shortcut.lnk").to_str().unwrap()).is_err());
    }

    #[test]
    fn roots_are_normalized_before_scope_check() {
        let home = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let store = write_store(home.path(), &[root.path()]);
        let roots = load_roots(&store).unwrap();
        let weird = root.path().join("sub").join("..").join("file.md");
        assert!(within_root(&roots, &weird));
    }

    #[cfg(windows)]
    #[test]
    fn directory_junction_cannot_escape_read_or_open_scope() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "not workspace data").unwrap();
        let link = root.path().join("escape");
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(outside.path())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .expect("invoke mklink");
        assert!(status.success(), "test setup needs a directory junction");
        let roots = vec![root.path().to_path_buf()];
        let escaped = link.join("secret.txt");

        assert!(
            within_root(&roots, &escaped),
            "the lexical check is deliberately weaker"
        );
        assert!(
            check_read(&roots, &escaped).is_err(),
            "read/stat must resolve the junction"
        );
        assert!(check_open(&roots, escaped.to_str().unwrap()).is_err());

        let missing = link.join("missing.txt");
        assert!(check_read(&roots, &missing).is_err());
        let _ = fs::remove_dir(&link);

        // An internal alias must not launder a disallowed target through open.
        let original = root.path().join("package.json");
        fs::write(&original, "original").unwrap();
        let internal = root.path().join("alias");
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&internal)
            .arg(root.path())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .expect("invoke mklink for internal alias");
        assert!(status.success(), "test setup needs an internal junction");
        let alias_error =
            check_open(&roots, internal.join("package.json").to_str().unwrap()).unwrap_err();
        assert!(alias_error.contains("traverses a link"), "{alias_error}");
        assert_eq!(fs::read_to_string(&original).unwrap(), "original");
        let payload = root.path().join("payload.exe");
        fs::write(&payload, "fixture-not-executed").unwrap();
        let alias = root.path().join("notes.txt");
        match std::os::windows::fs::symlink_file(&payload, &alias) {
            Ok(()) => {
                assert!(
                    check_open(&roots, alias.to_str().unwrap())
                        .unwrap_err()
                        .contains("traverses a link"),
                    "a .txt link must not be opened or launder payload.exe"
                );
                assert!(
                    check_read(&roots, &alias).is_ok(),
                    "read remains root-scoped"
                );
            }
            Err(error)
                if error.kind() == std::io::ErrorKind::PermissionDenied
                    || matches!(error.raw_os_error(), Some(5) | Some(1314)) =>
            {
                // Unprivileged Windows test accounts may not create file links.
            }
            Err(error) => panic!("unexpected file-link setup error: {error}"),
        }
        assert!(check_open(&roots, root.path().join("payload.exe.").to_str().unwrap()).is_err());
        let _ = fs::remove_file(&alias);
        let _ = fs::remove_dir(&internal);
    }
}
