//! Retire only profile references that earlier AuraFolio installers created.
//!
//! The running official Host owns its profile. The launcher calls this only
//! after its built-in Host discovery found no Host, before the official CLI
//! touches the profile. The migration never edits sessions, memories, credentials
//! or another package's dependency. It preserves the complete old manifest and
//! a small rollback record outside the profile before the first mutation.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};

use crate::bootstrap::PROFILE;

/// Packages which shipped with AuraFolio and were deliberately removed.
/// Adding a name here is a migration decision: it must only contain our own
/// former payload packages, never an arbitrary plugin with a similar name.
const RETIRED_PACKAGES: &[(&str, &str)] =
    &[("@aurafolio/review", "review"), ("@aurafolio/loop", "loop")];

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct MigrationReport {
    pub removed_dependencies: Vec<String>,
    pub removed_selections: Vec<String>,
    pub removed_links: Vec<String>,
    pub skipped: Vec<String>,
    pub backup: Option<PathBuf>,
}

fn now_params() -> (u64, u128) {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    (elapsed.as_millis() as u64, elapsed.as_nanos())
}

fn write_durable_new(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = OpenOptions::new().create_new(true).write(true).open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

fn replace_manifest(path: &Path, value: &Value) -> std::io::Result<()> {
    let parent = path.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "manifest has no parent")
    })?;
    let (_, nanos) = now_params();
    let temp = parent.join(format!(
        ".package.json.migration.{}.{}.tmp",
        std::process::id(),
        nanos
    ));
    let mut bytes = serde_json::to_vec_pretty(value)
        .map_err(|error| std::io::Error::other(error.to_string()))?;
    bytes.push(b'\n');
    let result = (|| {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn is_managed_retired_spec(name: &str, short: &str, spec: &Value) -> bool {
    let Some(raw) = spec.as_str() else {
        return false;
    };
    let target = raw
        .strip_prefix("link:")
        .or_else(|| raw.strip_prefix("file:"));
    if target.is_none() {
        // Registry specs did not create our package-manager junction. Leave
        // independently installed packages alone even when the name matches.
        return false;
    }
    let normalized = target
        .unwrap_or_default()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase();
    normalized.ends_with(&format!("/packages/{short}"))
        || normalized.ends_with(&format!("/packages/{name}"))
        || normalized == format!("packages/{short}")
}

#[cfg(windows)]
fn is_link_or_reparse(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    metadata.file_type().is_symlink()
        || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_link_or_reparse(metadata: &fs::Metadata) -> bool {
    metadata.file_type().is_symlink()
}

/// Remove a package-manager link without following it. Real directories and
/// files are left untouched and named in the report for manual inspection.
fn remove_managed_link(link: &Path, name: &str, report: &mut MigrationReport) {
    let metadata = match fs::symlink_metadata(link) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
        Err(error) => {
            report
                .skipped
                .push(format!("{name}: cannot inspect link: {error}"));
            return;
        }
    };
    if !is_link_or_reparse(&metadata) {
        report.skipped.push(format!(
            "{name}: node_modules entry is not a link or reparse point; left untouched"
        ));
        return;
    }
    // A package entry is a directory link. On Windows a directory junction's
    // symlink_metadata often reports a directory while remove_file is the
    // wrong API; remove_dir removes the reparse point itself, not its target.
    let result = fs::remove_dir(link);
    match result {
        Ok(()) => report.removed_links.push(name.to_string()),
        Err(error) => report
            .skipped
            .push(format!("{name}: could not remove retired link: {error}")),
    }
}

/// Inspect and, when safe, retire historical AuraFolio dependencies. An absent,
/// malformed or differently structured manifest is not rewritten. A backup
/// write failure aborts before any mutation.
pub(crate) fn migrate_retired_profile_entries(
    home: &Path,
    app_data: &Path,
) -> Result<MigrationReport, String> {
    let profile_dir = home.join("profiles").join(PROFILE);
    let manifest_path = profile_dir.join("package.json");
    let original = match fs::read(&manifest_path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(MigrationReport::default());
        }
        Err(error) => return Err(format!("无法读取 profile 清单：{error}")),
    };
    let mut manifest: Value = serde_json::from_slice(&original)
        .map_err(|error| format!("profile 清单不是有效 JSON，未做迁移：{error}"))?;
    let Some(object) = manifest.as_object_mut() else {
        return Err("profile 清单不是对象，未做迁移".to_string());
    };

    let mut report = MigrationReport::default();
    let mut removed_specs = Map::new();
    let dependencies = object
        .get_mut("dependencies")
        .and_then(Value::as_object_mut);
    if let Some(dependencies) = dependencies {
        for (name, short) in RETIRED_PACKAGES {
            let retire = dependencies
                .get(*name)
                .is_some_and(|spec| is_managed_retired_spec(name, short, spec));
            if retire {
                if let Some(spec) = dependencies.remove(*name) {
                    removed_specs.insert((*name).to_string(), spec);
                    report.removed_dependencies.push((*name).to_string());
                }
            }
        }
    }

    // A retired package can also have been listed as a bundle. Remove only its
    // exact name, and only while leaving a valid array of the other selections.
    if let Some(bundles) = object
        .get_mut("dsh")
        .and_then(Value::as_object_mut)
        .and_then(|dsh| dsh.get_mut("profile"))
        .and_then(Value::as_object_mut)
        .and_then(|profile| profile.get_mut("bundles"))
        .and_then(Value::as_array_mut)
    {
        for (name, _) in RETIRED_PACKAGES {
            let before = bundles.len();
            bundles.retain(|entry| entry.as_str() != Some(*name));
            if bundles.len() != before {
                report.removed_selections.push((*name).to_string());
            }
        }
    }

    // Inspect links even when the manifest entry was already removed by an
    // interrupted earlier migration. Only a retired package's own name is
    // considered.
    let mut link_present = Vec::new();
    for (name, short) in RETIRED_PACKAGES {
        let link = profile_dir
            .join("node_modules")
            .join("@aurafolio")
            .join(short);
        if fs::symlink_metadata(&link).is_ok() {
            link_present.push((*name, short, link));
        }
    }
    let manifest_changed =
        !report.removed_dependencies.is_empty() || !report.removed_selections.is_empty();
    if !manifest_changed && link_present.is_empty() {
        return Ok(report);
    }

    let (millis, nanos) = now_params();
    let backup_dir = app_data
        .join("backups")
        .join("profile-migration")
        .join(format!("{millis}-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&backup_dir)
        .map_err(|error| format!("无法创建 profile 迁移备份目录：{error}"))?;
    write_durable_new(&backup_dir.join("package.before.json"), &original)
        .map_err(|error| format!("无法保存 profile 清单备份，未做迁移：{error}"))?;
    let record = json!({
        "schema": 1,
        "profile": PROFILE,
        "reason": "retired-aurafolio-packages",
        "removedDependencies": removed_specs,
        "removedSelections": report.removed_selections,
        "linksObserved": link_present.iter().map(|(_, _, path)| path.to_string_lossy().to_string()).collect::<Vec<_>>(),
        "rollback": "Restore package.before.json over the profile package.json after stopping the Host; a previous signed installer can restore the matching payload links."
    });
    let record_path = backup_dir.join("migration.json");
    crate::store::write_json_atomic(&record_path, &record)
        .map_err(|error| format!("无法保存迁移记录，未做迁移：{error}"))?;

    if manifest_changed {
        replace_manifest(&manifest_path, &manifest)
            .map_err(|error| format!("无法保存清理后的 profile 清单：{error}"))?;
    }
    for (name, _, link) in &link_present {
        remove_managed_link(link, name, &mut report);
    }
    report.backup = Some(backup_dir);
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        let app_data = root.path().join("app-data");
        let profile = home.join("profiles").join(PROFILE);
        fs::create_dir_all(profile.join("node_modules").join("@aurafolio")).unwrap();
        fs::write(profile.join("keep.txt"), b"untouched").unwrap();
        (root, home, app_data)
    }

    fn manifest_for(home: &Path) -> PathBuf {
        home.join("profiles").join(PROFILE).join("package.json")
    }

    #[test]
    fn retired_dependency_is_removed_with_byte_backup_and_other_entries_preserved() {
        let (_root, home, app_data) = fixture();
        let path = manifest_for(&home);
        let original = serde_json::to_vec_pretty(&json!({
            "name": "web",
            "dependencies": {
                "@aurafolio/review": "link:C:/Users/person/AppData/Local/Folio/packages/review",
                "@aurafolio/loop": "link:C:/Users/person/AppData/Local/Folio/packages/loop",
                "@aurafolio/rail": "link:C:/Users/person/AppData/Local/Folio/packages/rail",
                "@someone/else": "link:C:/elsewhere/package"
            },
            "dsh": {"profile": {"bundles": ["@aurafolio/bundle", "@aurafolio/review", "@aurafolio/loop", "@other/bundle"]}},
            "private": {"keep": true}
        }))
        .unwrap();
        fs::write(&path, &original).unwrap();

        let report = migrate_retired_profile_entries(&home, &app_data).unwrap();
        assert_eq!(
            report.removed_dependencies,
            ["@aurafolio/review", "@aurafolio/loop"]
        );
        assert_eq!(
            report.removed_selections,
            ["@aurafolio/review", "@aurafolio/loop"]
        );
        let after: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(after["dependencies"].get("@aurafolio/review").is_none());
        assert!(after["dependencies"].get("@aurafolio/loop").is_none());
        assert_eq!(
            after["dependencies"]["@aurafolio/rail"],
            "link:C:/Users/person/AppData/Local/Folio/packages/rail"
        );
        assert_eq!(
            after["dependencies"]["@someone/else"],
            "link:C:/elsewhere/package"
        );
        assert_eq!(
            after["dsh"]["profile"]["bundles"],
            json!(["@aurafolio/bundle", "@other/bundle"])
        );
        assert_eq!(after["private"]["keep"], true);
        let backup = report.backup.unwrap();
        assert_eq!(
            fs::read(backup.join("package.before.json")).unwrap(),
            original
        );
        assert!(backup.join("migration.json").is_file());
        assert_eq!(
            fs::read(home.join("profiles").join(PROFILE).join("keep.txt")).unwrap(),
            b"untouched"
        );
    }

    #[test]
    fn registry_or_unrelated_dependencies_are_not_retired() {
        let (_root, home, app_data) = fixture();
        let path = manifest_for(&home);
        let original = json!({
            "dependencies": {
                "@aurafolio/review": "^1.0.0",
                "@mine/review": "link:C:/work/review",
                "@aurafolio/other": "link:C:/Users/person/AppData/Local/Folio/packages/review"
            }
        });
        fs::write(&path, serde_json::to_vec(&original).unwrap()).unwrap();
        let report = migrate_retired_profile_entries(&home, &app_data).unwrap();
        assert!(report.removed_dependencies.is_empty());
        let after: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(after, original);
        assert!(report.backup.is_none());
    }

    #[test]
    fn invalid_manifest_is_left_byte_for_byte_untouched() {
        let (_root, home, app_data) = fixture();
        let path = manifest_for(&home);
        fs::write(&path, b"{ original-damaged-bytes").unwrap();
        assert!(migrate_retired_profile_entries(&home, &app_data).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{ original-damaged-bytes");
    }

    #[cfg(windows)]
    #[test]
    fn retired_dangling_junction_is_removed_without_following_it() {
        let (_root, home, app_data) = fixture();
        let path = manifest_for(&home);
        fs::write(
            &path,
            serde_json::to_vec(&json!({
                "dependencies": {
                    "@aurafolio/review": "link:C:/ProgramData/AuraFolio/packages/review"
                }
            }))
            .unwrap(),
        )
        .unwrap();
        let profile = home.join("profiles").join(PROFILE);
        let missing_target = home.join("retired-target");
        fs::create_dir_all(&missing_target).unwrap();
        fs::write(missing_target.join("sentinel.txt"), b"keep").unwrap();
        let link = profile
            .join("node_modules")
            .join("@aurafolio")
            .join("review");
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&missing_target)
            .output()
            .unwrap();
        assert!(made.status.success(), "mklink /J failed");
        // Make the link dangling while keeping bytes in the former target.
        fs::remove_file(missing_target.join("sentinel.txt")).unwrap();
        fs::remove_dir(&missing_target).unwrap();
        assert!(fs::symlink_metadata(&link).is_ok());

        let report = migrate_retired_profile_entries(&home, &app_data).unwrap();
        assert_eq!(report.removed_links, ["@aurafolio/review"]);
        assert!(fs::symlink_metadata(&link).is_err());
        assert!(report.backup.is_some());
        let again = migrate_retired_profile_entries(&home, &app_data).unwrap();
        assert!(again.removed_dependencies.is_empty());
        assert!(again.removed_links.is_empty());
        assert!(again.backup.is_none());
        assert_eq!(fs::read(profile.join("keep.txt")).unwrap(), b"untouched");
    }
}
