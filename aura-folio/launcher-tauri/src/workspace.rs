// Workspace write scopes, mirrored from `launcher/workspace-scope.js`.
//
// The page never names a trusted root: roots come only from dsh's persisted
// workspace registry (`<DSH_HOME>/storages/workspace.json`). Writes are limited
// to a registered workspace's `.aurafolio/` sidecar and its root `AGENTS.md`;
// opening a transcript path is limited to a registered workspace. Everything is
// fail-closed: an unreadable registry yields no roots and refuses both.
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

/// Extensions whose default handler runs code rather than displaying content.
/// `open` must never hand one of these to the OS.
pub const EXECUTABLE_EXTENSIONS: &[&str] = &[
    "exe", "com", "bat", "cmd", "ps1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "msi", "msc",
    "cpl", "scr", "pif", "lnk", "sh", "command", "jar", "app",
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

/// Validate one file-bridge write. The only writable tree is a registered
/// workspace's `.aurafolio/` sidecar (sidecars may sit in a subdirectory of the
/// root) plus that root's single `AGENTS.md`.
pub fn check_memory_write(roots: &[PathBuf], target: &Path) -> Result<PathBuf, String> {
    if roots.is_empty() {
        return Err(NO_ROOTS.into());
    }
    let resolved = resolve_absolute(target).ok_or_else(|| MEMORY_HINT.to_string())?;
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
                return Ok(resolved);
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
            return Ok(resolved);
        }
    }
    Err(MEMORY_HINT.into())
}

/// Validate an `open` request: an absolute existing-or-not path inside a
/// registered workspace that the OS would display, not execute.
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
    if let Some(extension) = resolved.extension().and_then(OsStr::to_str) {
        let extension = extension.to_lowercase();
        if EXECUTABLE_EXTENSIONS.contains(&extension.as_str()) {
            return Err(format!("refusing to open an executable: .{extension}"));
        }
    }
    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::{check_memory_write, check_open, load_roots, within_root};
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
}
