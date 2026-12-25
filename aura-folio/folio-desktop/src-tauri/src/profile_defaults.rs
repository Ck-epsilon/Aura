//! Folio's default-on official tools are applied once per profile.
//!
//! DSH represents a disabled optional bundle by removing it from
//! `dsh.profile.bundles`. There is no separate disabled tombstone. A small
//! app-data ledger lets Folio add the two official bundles for existing users
//! once, and then respect every later removal as the user's choice.

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::bootstrap;

pub(crate) const DEFAULT_BUNDLES: &[&str] = &[
    "@deepseek-ai/dsh-timeline",
    "@deepseek-ai/dsh-experimental-session-search",
];
const LEDGER_NAME: &str = "dsh-default-bundles-v1.json";

#[derive(Debug, Default, Serialize, Deserialize)]
struct Ledger {
    schema: u32,
    homes: BTreeMap<String, Record>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    applied_at_unix_ms: u64,
    added: Vec<String>,
    before: Vec<String>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct DefaultsReport {
    pub applied: bool,
    pub added: Vec<String>,
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn ledger_path(app_data: &Path) -> PathBuf {
    app_data.join(LEDGER_NAME)
}

fn read_ledger(path: &Path) -> Result<Ledger, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Ledger {
                schema: 1,
                homes: BTreeMap::new(),
            })
        }
        Err(error) => return Err(format!("无法读取 Folio 默认插件记录：{error}")),
    };
    let ledger: Ledger = serde_json::from_slice(&bytes)
        .map_err(|error| format!("Folio 默认插件记录损坏，未改写 profile：{error}"))?;
    if ledger.schema != 1 {
        return Err("Folio 默认插件记录版本不受支持，未改写 profile".to_string());
    }
    Ok(ledger)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "目标文件没有父目录".to_string())?;
    let temp = parent.join(format!(
        ".{}.folio-{}-{}.tmp",
        path.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("write"),
        std::process::id(),
        now_millis()
    ));
    let result = (|| {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map_err(|error| error.to_string())
}

fn home_key(home: &Path) -> String {
    let canonical = fs::canonicalize(home).unwrap_or_else(|_| home.to_path_buf());
    let text = canonical.to_string_lossy().replace('/', "\\");
    #[cfg(windows)]
    return text.to_ascii_lowercase();
    #[cfg(not(windows))]
    text
}

fn selected_bundles(manifest: &Value) -> Result<Vec<String>, String> {
    let bundles = manifest
        .get("dsh")
        .and_then(|value| value.get("profile"))
        .and_then(|value| value.get("bundles"))
        .and_then(Value::as_array)
        .ok_or_else(|| {
            "DSH profile 清单没有可识别的 dsh.profile.bundles 列表，未改写它".to_string()
        })?;
    Ok(bundles
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect())
}

/// Apply the two official optional bundles once per DSH_HOME. If the ledger
/// already has this home, return without reading or writing the profile. This
/// is what makes a later user removal stick across Folio's next start.
pub(crate) fn apply_once(home: &Path, app_data: &Path) -> Result<DefaultsReport, String> {
    fs::create_dir_all(app_data)
        .map_err(|error| format!("无法创建 Folio 应用数据目录：{error}"))?;
    let ledger_file = ledger_path(app_data);
    let mut ledger = read_ledger(&ledger_file)?;
    let key = home_key(home);
    if ledger.homes.contains_key(&key) {
        return Ok(DefaultsReport::default());
    }
    let profile_dir = home.join("profiles").join(bootstrap::PROFILE);
    let manifest_path = profile_dir.join("package.json");
    let original =
        fs::read(&manifest_path).map_err(|error| format!("无法读取 DSH profile 清单：{error}"))?;
    let mut manifest: Value = serde_json::from_slice(&original)
        .map_err(|error| format!("DSH profile 清单不是有效 JSON，未改写它：{error}"))?;
    let before = selected_bundles(&manifest)?;
    let mut after = before.clone();
    let mut added = Vec::new();
    for bundle in DEFAULT_BUNDLES {
        if !after.iter().any(|selected| selected == bundle) {
            after.push((*bundle).to_string());
            added.push((*bundle).to_string());
        }
    }
    if !added.is_empty() {
        let bundles = manifest
            .get_mut("dsh")
            .and_then(|value| value.get_mut("profile"))
            .and_then(|value| value.get_mut("bundles"))
            .and_then(Value::as_array_mut)
            .ok_or_else(|| "DSH profile 的 bundles 不是列表，未改写它".to_string())?;
        for bundle in DEFAULT_BUNDLES {
            if added.iter().any(|name| name == bundle) {
                bundles.push(Value::String((*bundle).to_string()));
            }
        }
        let mut bytes = serde_json::to_vec_pretty(&manifest)
            .map_err(|error| format!("无法编码 DSH profile 清单：{error}"))?;
        bytes.push(b'\n');
        write_atomic(&manifest_path, &bytes)
            .map_err(|error| format!("无法保存已启用默认插件的 DSH profile：{error}"))?;
    }
    ledger.homes.insert(
        key,
        Record {
            applied_at_unix_ms: now_millis(),
            added: added.clone(),
            before,
        },
    );
    let bytes = serde_json::to_vec_pretty(&ledger)
        .map_err(|error| format!("无法编码 Folio 默认插件记录：{error}"))?;
    write_atomic(&ledger_file, &bytes)
        .map_err(|error| format!("默认插件已处理，但无法记录一次性选择，未启动 Host：{error}"))?;
    Ok(DefaultsReport {
        applied: true,
        added,
    })
}

/// Undo the ledger entry made during a preparation that was rolled back.
/// Other DSH_HOMEs in the same app-data ledger are preserved. Callers only use
/// this after the home snapshot has actually been put back.
pub(crate) fn retire_once(home: &Path, app_data: &Path) -> Result<bool, String> {
    let ledger_file = ledger_path(app_data);
    let mut ledger = read_ledger(&ledger_file)?;
    if ledger.homes.remove(&home_key(home)).is_none() {
        return Ok(false);
    }
    let bytes = serde_json::to_vec_pretty(&ledger)
        .map_err(|error| format!("无法编码 Folio 默认插件记录：{error}"))?;
    write_atomic(&ledger_file, &bytes)
        .map_err(|error| format!("无法撤销 Folio 默认插件一次性记录：{error}"))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let base = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("folio-profile-defaults-tests");
        fs::create_dir_all(&base).unwrap();
        let temp = tempfile::Builder::new()
            .prefix("case-")
            .tempdir_in(base)
            .unwrap();
        let home = temp.path().join("home");
        let app_data = temp.path().join("app");
        let profile = home.join("profiles").join(bootstrap::PROFILE);
        fs::create_dir_all(&profile).unwrap();
        fs::write(
            profile.join("package.json"),
            serde_json::to_vec(&json!({
                "name": "web-profile",
                "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@aurafolio/bundle"] } },
                "settings": { "untouched": true }
            }))
            .unwrap(),
        )
        .unwrap();
        (temp, home, app_data)
    }

    fn bundles(home: &Path) -> Vec<String> {
        let manifest: Value = serde_json::from_slice(
            &fs::read(
                home.join("profiles")
                    .join(bootstrap::PROFILE)
                    .join("package.json"),
            )
            .unwrap(),
        )
        .unwrap();
        selected_bundles(&manifest).unwrap()
    }

    #[test]
    fn adds_both_official_bundles_once_without_touching_other_manifest_fields() {
        let (_temp, home, app_data) = setup();
        let first = apply_once(&home, &app_data).unwrap();
        assert!(first.applied);
        assert_eq!(
            first.added,
            DEFAULT_BUNDLES
                .iter()
                .map(|v| v.to_string())
                .collect::<Vec<_>>()
        );
        assert_eq!(
            bundles(&home),
            vec![
                "@deepseek-ai/dsh-base",
                "@aurafolio/bundle",
                "@deepseek-ai/dsh-timeline",
                "@deepseek-ai/dsh-experimental-session-search"
            ]
        );
        let manifest: Value = serde_json::from_slice(
            &fs::read(
                home.join("profiles")
                    .join(bootstrap::PROFILE)
                    .join("package.json"),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(manifest["settings"]["untouched"], json!(true));
        let second = apply_once(&home, &app_data).unwrap();
        assert!(!second.applied);
        assert!(second.added.is_empty());
    }

    #[test]
    fn respects_a_user_removal_after_the_one_time_default() {
        let (_temp, home, app_data) = setup();
        apply_once(&home, &app_data).unwrap();
        let path = home
            .join("profiles")
            .join(bootstrap::PROFILE)
            .join("package.json");
        let mut manifest: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        manifest["dsh"]["profile"]["bundles"]
            .as_array_mut()
            .unwrap()
            .retain(|value| value.as_str() != Some(DEFAULT_BUNDLES[0]));
        fs::write(&path, serde_json::to_vec_pretty(&manifest).unwrap()).unwrap();
        let report = apply_once(&home, &app_data).unwrap();
        assert!(!report.applied);
        assert!(!bundles(&home).iter().any(|name| name == DEFAULT_BUNDLES[0]));
    }

    #[test]
    fn existing_selections_are_kept_and_never_duplicated() {
        let (_temp, home, app_data) = setup();
        let path = home
            .join("profiles")
            .join(bootstrap::PROFILE)
            .join("package.json");
        let mut manifest: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        manifest["dsh"]["profile"]["bundles"] = json!([
            "@deepseek-ai/dsh-timeline",
            "someone/earlier",
            "@deepseek-ai/dsh-experimental-session-search"
        ]);
        fs::write(&path, serde_json::to_vec_pretty(&manifest).unwrap()).unwrap();
        let report = apply_once(&home, &app_data).unwrap();
        assert!(report.applied);
        assert!(report.added.is_empty());
        assert_eq!(bundles(&home).len(), 3);
        assert_eq!(bundles(&home)[0], "@deepseek-ai/dsh-timeline");
    }

    #[test]
    fn malformed_selection_is_not_rewritten() {
        let (_temp, home, app_data) = setup();
        let path = home
            .join("profiles")
            .join(bootstrap::PROFILE)
            .join("package.json");
        fs::write(&path, b"{}").unwrap();
        assert!(apply_once(&home, &app_data).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{}");
        assert!(!app_data.join(LEDGER_NAME).exists());
    }

    #[test]
    fn a_rolled_back_first_run_record_allows_the_defaults_to_be_applied_again() {
        let (_temp, home, app_data) = setup();
        assert!(apply_once(&home, &app_data).unwrap().applied);
        assert!(retire_once(&home, &app_data).unwrap());
        assert!(!retire_once(&home, &app_data).unwrap());
        assert!(apply_once(&home, &app_data).unwrap().applied);
        assert_eq!(
            bundles(&home)
                .iter()
                .filter(|name| *name == DEFAULT_BUNDLES[0])
                .count(),
            1
        );
    }

    #[test]
    fn retiring_one_rollback_record_preserves_another_homes_record() {
        let (temp, home, app_data) = setup();
        let other_home = temp.path().join("other-home");
        let other_profile = other_home.join("profiles").join(bootstrap::PROFILE);
        fs::create_dir_all(&other_profile).unwrap();
        fs::copy(
            home.join("profiles")
                .join(bootstrap::PROFILE)
                .join("package.json"),
            other_profile.join("package.json"),
        )
        .unwrap();
        apply_once(&home, &app_data).unwrap();
        apply_once(&other_home, &app_data).unwrap();
        assert!(retire_once(&home, &app_data).unwrap());
        let ledger = read_ledger(&ledger_path(&app_data)).unwrap();
        assert!(!ledger.homes.contains_key(&home_key(&home)));
        assert!(ledger.homes.contains_key(&home_key(&other_home)));
        assert!(!apply_once(&other_home, &app_data).unwrap().applied);
    }
}
