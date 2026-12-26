//! Compile-time seams for isolated desktop smoke tests.
//!
//! None of these environment switches exist in the default build. The optional
//! `folio-test-harness` Cargo feature is for disposable test installers; a
//! signed release candidate must be built without it. In a harness build both
//! explicit roots are mandatory and must be absolute, so forgetting one fails
//! closed instead of silently touching the person's application data.

use std::path::{Path, PathBuf};

#[cfg(feature = "folio-test-harness")]
pub(crate) const PARALLEL_HOST_ENV: &str = "FOLIO_TEST_ALLOW_CONCURRENT_HOST";
#[cfg(feature = "folio-test-harness")]
pub(crate) const APP_DATA_ENV: &str = "FOLIO_TEST_APP_DATA_DIR";
#[cfg(feature = "folio-test-harness")]
pub(crate) const TEMP_DIR_ENV: &str = "FOLIO_TEST_TEMP_DIR";
#[cfg(feature = "folio-test-harness")]
pub(crate) const WEBVIEW_DATA_ENV: &str = "FOLIO_TEST_WEBVIEW_DATA_DIR";

/// True only in a harness build which explicitly asks to skip the two Host
/// discovery checks. Default and release builds compile this to `false`.
pub(crate) fn allow_parallel_host() -> bool {
    #[cfg(feature = "folio-test-harness")]
    {
        std::env::var_os(PARALLEL_HOST_ENV).is_some_and(|value| !value.is_empty())
    }
    #[cfg(not(feature = "folio-test-harness"))]
    {
        false
    }
}

#[cfg(feature = "folio-test-harness")]
fn required_absolute(name: &str) -> Result<PathBuf, String> {
    let raw = std::env::var_os(name)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("隔离测试构建必须显式设置 {name}"))?;
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err(format!("{name} 必须是绝对路径"));
    }
    Ok(path)
}

/// Resolve the root used for logs, unread, remote state, settings and updater
/// state. Production ignores every override variable at compile time.
pub(crate) fn app_data_root(default: PathBuf) -> Result<PathBuf, String> {
    #[cfg(feature = "folio-test-harness")]
    {
        let root = required_absolute(APP_DATA_ENV)?;
        if root == default {
            return Err(format!("{APP_DATA_ENV} 不能等于真实应用数据目录"));
        }
        return Ok(crate::bootstrap::plain_cli_path(&root));
    }
    #[cfg(not(feature = "folio-test-harness"))]
    {
        Ok(default)
    }
}

/// Root for cleaning only AuraFolio updater output. Tauri's updater itself
/// respects the harness process's TMP/TEMP variables; the smoke runner pins
/// those as well. This seam covers the cleanup scan in this crate.
pub(crate) fn temp_root(_default: PathBuf) -> Result<PathBuf, String> {
    #[cfg(feature = "folio-test-harness")]
    {
        return required_absolute(TEMP_DIR_ENV);
    }
    #[cfg(not(feature = "folio-test-harness"))]
    {
        Ok(_default)
    }
}

/// Resolve the shared DSH home. A harness may never fall back to the person's
/// real `~/.dsh`: the explicit directory must be absolute, exist (or be
/// creatable), and not resolve to the normal home through a symlink.
pub(crate) fn home_root(_app_data: &Path) -> Result<PathBuf, String> {
    #[cfg(feature = "folio-test-harness")]
    {
        let root = required_absolute("DSH_HOME")?;
        std::fs::create_dir_all(&root)
            .map_err(|error| format!("无法创建隔离 DSH_HOME：{error}"))?;
        let root = std::fs::canonicalize(&root)
            .map_err(|error| format!("无法解析隔离 DSH_HOME：{error}"))?;
        if let Some(profile) = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
        {
            if let Ok(profile) = std::fs::canonicalize(profile) {
                let real = profile.join(".dsh");
                if root == real || root.starts_with(&real) {
                    return Err("DSH_HOME 不能指向真实的 ~/.dsh".to_string());
                }
            }
        }
        return Ok(crate::bootstrap::plain_cli_path(&root));
    }
    #[cfg(not(feature = "folio-test-harness"))]
    {
        Ok(crate::launcher::choose_home(_app_data))
    }
}

/// WebView2's profile/cache is normally shared with an installed Folio. A
/// harness gets its own directory so cookies and local storage never cross.
pub(crate) fn webview_data_root() -> Result<Option<PathBuf>, String> {
    #[cfg(feature = "folio-test-harness")]
    {
        let root = required_absolute(WEBVIEW_DATA_ENV)?;
        std::fs::create_dir_all(&root)
            .map_err(|error| format!("无法创建隔离 WebView 数据根：{error}"))?;
        let root = std::fs::canonicalize(&root)
            .map_err(|error| format!("无法解析隔离 WebView 数据根：{error}"))?;
        return Ok(Some(crate::bootstrap::plain_cli_path(&root)));
    }
    #[cfg(not(feature = "folio-test-harness"))]
    {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(feature = "folio-test-harness"))]
    #[test]
    fn production_build_never_skips_host_discovery() {
        assert!(!allow_parallel_host());
        let default = PathBuf::from("C:\\Users\\person\\AppData\\Roaming\\dev.aurafolio.folio");
        assert_eq!(app_data_root(default.clone()).unwrap(), default);
        let temp = PathBuf::from("C:\\Users\\person\\AppData\\Local\\Temp");
        assert_eq!(temp_root(temp.clone()).unwrap(), temp);
    }

    #[cfg(feature = "folio-test-harness")]
    #[test]
    fn harness_roots_are_mandatory_and_absolute() {
        // This test binary runs with the feature. Avoid interfering with other
        // tests by restoring each variable before asserting its contract.
        let keys = [
            APP_DATA_ENV,
            TEMP_DIR_ENV,
            PARALLEL_HOST_ENV,
            "DSH_HOME",
            WEBVIEW_DATA_ENV,
        ];
        let saved: Vec<_> = keys
            .iter()
            .map(|key| (*key, std::env::var_os(key)))
            .collect();
        for key in keys {
            std::env::remove_var(key);
        }
        assert!(app_data_root(PathBuf::from("C:\\real")).is_err());
        assert!(temp_root(PathBuf::from("C:\\real-temp")).is_err());
        assert!(!allow_parallel_host());
        assert!(home_root(Path::new("C:\\real-app-data")).is_err());
        assert!(webview_data_root().is_err());

        std::env::set_var(APP_DATA_ENV, "relative");
        assert!(app_data_root(PathBuf::from("C:\\real")).is_err());
        std::env::set_var(APP_DATA_ENV, "C:\\isolated");
        assert_eq!(
            app_data_root(PathBuf::from("C:\\real")).unwrap(),
            PathBuf::from("C:\\isolated")
        );
        std::env::set_var(TEMP_DIR_ENV, "C:\\isolated-temp");
        assert_eq!(
            temp_root(PathBuf::from("C:\\real-temp")).unwrap(),
            PathBuf::from("C:\\isolated-temp")
        );
        std::env::set_var(PARALLEL_HOST_ENV, "1");
        assert!(allow_parallel_host());
        let isolated =
            std::env::temp_dir().join(format!("folio-harness-roots-{}", std::process::id()));
        let dsh_root = isolated.join("dsh-home");
        let webview_root = isolated.join("webview");
        std::env::set_var("DSH_HOME", &dsh_root);
        std::env::set_var(WEBVIEW_DATA_ENV, &webview_root);
        assert_eq!(
            home_root(Path::new("unused")).unwrap(),
            crate::bootstrap::plain_cli_path(&std::fs::canonicalize(&dsh_root).unwrap())
        );
        assert_eq!(
            webview_data_root().unwrap(),
            Some(crate::bootstrap::plain_cli_path(
                &std::fs::canonicalize(&webview_root).unwrap()
            ))
        );
        let _ = std::fs::remove_dir(&dsh_root);
        let _ = std::fs::remove_dir(&webview_root);
        let _ = std::fs::remove_dir(&isolated);

        for (key, value) in saved {
            match value {
                Some(value) => std::env::set_var(key, value),
                None => std::env::remove_var(key),
            }
        }
    }
}
