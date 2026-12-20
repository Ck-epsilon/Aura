// Workspace write scopes, mirrored from `launcher/workspace-scope.js`.
//
// The page never names a trusted root: roots come only from dsh's persisted
// workspace registry (`<DSH_HOME>/storages/workspace.json`). Writes are limited
// to a registered workspace's `.aurafolio/` sidecar and its root `AGENTS.md`;
// opening or reading a transcript path is limited to a registered workspace.
// Existing links and junctions are resolved before that check, so a link inside
// a workspace cannot redirect a file operation outside it. Everything is
// fail-closed: an unreadable registry or unresolvable link refuses the request.
use std::ffi::OsStr;
use std::fs;
use std::path::{Component, Path, PathBuf};

const WORKSPACE_UNIT: &str = "workspace";
const WORKSPACE_VERSION: u64 = 2;
const MEMORY_DIR: &str = ".aurafolio";
const MEMORY_ASSETS: &str = "assets";
const MEMORY_EXTENSIONS: &[&str] = &["md", "json", "jsonl", "txt"];
const PROTOCOL_FILE: &str = "AGENTS.md";
const NO_ROOTS: &str = "no registered workspace roots (fail-closed)";
const MEMORY_HINT: &str =
    "path is outside the memory scope: only <registered workspace>/.aurafolio/** (md, json, jsonl, txt or assets) and <workspace>/AGENTS.md are writable";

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
/// The registry is a storage-json unit (`unit.name == "workspace"`, version 2)
/// with records under `tables.workspaces`. A missing, foreign or malformed store
/// is an error; callers treat that as "no trusted roots" and refuse.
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
    if unit.get("version").and_then(serde_json::Value::as_u64) != Some(WORKSPACE_VERSION) {
        let version = unit.get("version").cloned().unwrap_or_default();
        return Err(format!(
            "workspace store has an unsupported version: {version}"
        ));
    }
    let Some(table) = document
        .get("tables")
        .and_then(serde_json::Value::as_object)
        .and_then(|tables| tables.get("workspaces"))
        .and_then(serde_json::Value::as_object)
    else {
        return Err("workspace store has no workspaces table".into());
    };
    let mut roots: Vec<PathBuf> = Vec::new();
    for record in table.values() {
        let Some(candidate) = record.get("path").and_then(serde_json::Value::as_str) else {
            continue;
        };
        if !fully_qualified(candidate) {
            continue;
        }
        let Some(resolved) = resolve_absolute(Path::new(candidate)) else {
            continue;
        };
        if !roots.iter().any(|root| same_path(root, &resolved)) {
            roots.push(resolved);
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

fn is_directory(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|metadata| metadata.is_dir())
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
/// write and open. The root itself may be a registered link, but an alias inside
/// it must not redirect a sidecar write or executable open to another target.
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

/// Validate one file-bridge write. The only writable tree is a registered
/// workspace's `.aurafolio/` sidecar (sidecars may sit in a subdirectory of the
/// root) plus that root's single `AGENTS.md`.
pub fn check_memory_write(roots: &[PathBuf], target: &Path) -> Result<PathBuf, String> {
    if roots.is_empty() {
        return Err(NO_ROOTS.into());
    }
    let resolved = resolve_absolute(target).ok_or_else(|| MEMORY_HINT.to_string())?;
    if !within_root(roots, &resolved) {
        return Err(MEMORY_HINT.into());
    }
    refuse_links_below_root(roots, &resolved)?;
    let components: Vec<Component<'_>> = resolved.components().collect();
    if let Some(index) = components.iter().rposition(|component| {
        matches!(
            component,
            Component::Normal(segment) if *segment == OsStr::new(MEMORY_DIR)
        )
    }) {
        let mut base = PathBuf::new();
        for component in &components[..index] {
            base.push(component.as_os_str());
        }
        let rest = &components[index + 1..];
        if base.is_absolute()
            && !rest.is_empty()
            && is_directory(&base)
            && within_root(roots, &base)
        {
            let is_asset = matches!(rest.first(), Some(Component::Normal(segment)) if *segment == OsStr::new(MEMORY_ASSETS))
                && rest.len() > 1;
            let extension = resolved
                .extension()
                .and_then(OsStr::to_str)
                .map(str::to_lowercase);
            let allowed_extension = extension
                .as_deref()
                .is_some_and(|ext| MEMORY_EXTENSIONS.contains(&ext));
            if is_asset || allowed_extension {
                return canonical_memory_write(roots, &resolved);
            }
        }
    }

    let parent = resolved.parent();
    let protocol_name = resolved.file_name().and_then(OsStr::to_str);
    if let (Some(parent), Some(name)) = (parent, protocol_name) {
        let is_protocol = if cfg!(windows) {
            name.to_lowercase() == PROTOCOL_FILE.to_lowercase()
        } else {
            name == PROTOCOL_FILE
        };
        if is_protocol && roots.iter().any(|root| same_path(root, parent)) && is_directory(parent) {
            return canonical_memory_write(roots, &resolved);
        }
    }
    Err(MEMORY_HINT.into())
}

/// Re-apply the whole write policy to the real location. Merely being inside a
/// registered root is insufficient: an alias under `.aurafolio` must not point
/// at unrelated files in that workspace.
fn canonical_memory_write(roots: &[PathBuf], resolved: &Path) -> Result<PathBuf, String> {
    let (real_root, relative) = canonical_location(roots, resolved)
        .ok_or_else(|| "path does not resolve inside the registered workspaces".to_string())?;
    let real = real_root.join(&relative);
    let components: Vec<Component<'_>> = relative.components().collect();
    let name = components.first().and_then(|component| match component {
        Component::Normal(name) => Some(*name),
        _ => None,
    });
    let is_protocol =
        components.len() == 1 && name.is_some_and(|name| path_name_eq(name, PROTOCOL_FILE));
    let sidecar = components
        .iter()
        .rposition(|component| matches!(component, Component::Normal(name) if *name == OsStr::new(MEMORY_DIR)))
        .and_then(|index| {
            let rest = &components[index + 1..];
            if rest.is_empty() {
                return None;
            }
            let asset = matches!(rest.first(), Some(Component::Normal(name)) if *name == OsStr::new(MEMORY_ASSETS))
                && rest.len() > 1;
            let extension_allowed = real
                .extension()
                .and_then(OsStr::to_str)
                .map(str::to_lowercase)
                .is_some_and(|extension| MEMORY_EXTENSIONS.contains(&extension.as_str()));
            (asset || extension_allowed).then_some(())
        })
        .is_some();
    if is_protocol || sidecar {
        Ok(real)
    } else {
        Err(MEMORY_HINT.into())
    }
}

fn path_name_eq(first: &OsStr, second: &str) -> bool {
    if cfg!(windows) {
        first.to_string_lossy().to_lowercase() == second.to_lowercase()
    } else {
        first == OsStr::new(second)
    }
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
    use super::{check_memory_write, check_open, check_read, load_roots, within_root};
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
            r#"{"unit":{"name":"workspace","version":3},"tables":{}}"#,
        )
        .unwrap();
        assert!(load_roots(&store).is_err());
    }

    #[test]
    fn memory_scope_allows_only_sidecars_and_protocol_file() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let roots = vec![root.path().to_path_buf()];
        fs::create_dir_all(root.path().join(".aurafolio")).unwrap();
        fs::create_dir_all(root.path().join("sub")).unwrap();
        fs::create_dir_all(outside.path().join(".aurafolio")).unwrap();

        assert!(check_memory_write(&roots, &root.path().join(".aurafolio/dossier.md")).is_ok());
        assert!(check_memory_write(&roots, &root.path().join(".aurafolio/assets/pic.png")).is_ok());
        assert!(check_memory_write(&roots, &root.path().join("sub/.aurafolio/x.json")).is_ok());
        assert!(check_memory_write(&roots, &root.path().join("AGENTS.md")).is_ok());

        assert!(check_memory_write(&roots, &root.path().join("README.md")).is_err());
        assert!(check_memory_write(&roots, &root.path().join("sub/AGENTS.md")).is_err());
        assert!(check_memory_write(&roots, &root.path().join(".aurafolio/tool.exe")).is_err());
        assert!(check_memory_write(&roots, &root.path().join(".aurafolio/assets")).is_err());
        assert!(check_memory_write(&roots, &outside.path().join(".aurafolio/evil.md")).is_err());
        assert!(check_memory_write(&[], &root.path().join(".aurafolio/dossier.md")).is_err());

        let escaped = root
            .path()
            .join(".aurafolio")
            .join("..")
            .join("..")
            .join(outside.path().file_name().unwrap())
            .join(".aurafolio")
            .join("evil.md");
        assert!(check_memory_write(&roots, &escaped).is_err());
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
        assert!(check_memory_write(&roots, &hta).is_ok());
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
    fn directory_junction_cannot_escape_read_write_or_stat_scope() {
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
        assert!(check_memory_write(&roots, &escaped).is_err());
        let source = outside.path().join(".aurafolio").join("evil.md");
        fs::create_dir_all(source.parent().unwrap()).unwrap();
        assert!(check_memory_write(&roots, &link.join(".aurafolio").join("evil.md")).is_err());
        assert!(!source.exists());

        let missing = link.join("missing.txt");
        assert!(check_read(&roots, &missing).is_err());
        let _ = fs::remove_dir(&link);

        // An alias that stays inside the same workspace must not widen the
        // sidecar-only write policy or launder an executable's extension.
        let original = root.path().join("package.json");
        fs::write(&original, "original").unwrap();
        fs::create_dir_all(root.path().join(".aurafolio")).unwrap();
        let internal = root.path().join(".aurafolio").join("alias");
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&internal)
            .arg(root.path())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .expect("invoke mklink for internal alias");
        assert!(status.success(), "test setup needs an internal junction");
        let alias_error = check_memory_write(&roots, &internal.join("package.json")).unwrap_err();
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
