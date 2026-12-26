//! Hand ordinary web links to the user's default browser.
//!
//! The official DSH account settings use `<a target="_blank">` links. Folio
//! builds its WebView with `WebviewWindowBuilder::new`, whose Tauri default is
//! to deny new windows when no handler is installed. This handler turns a
//! deliberate HTTP(S) link into a browser handoff; it never creates another
//! Folio window and never forwards non-web schemes to the Windows shell.

use url::Url;

fn browser_target(url: &Url) -> Option<String> {
    if matches!(url.scheme(), "http" | "https") && url.host_str().is_some() {
        Some(url.as_str().to_owned())
    } else {
        None
    }
}

/// Open a user-triggered HTTP(S) link without blocking Tauri's event loop.
pub(crate) fn open_in_browser(url: &Url) {
    let Some(target) = browser_target(url) else {
        crate::log("external link blocked: only http(s) URLs with a host are opened");
        return;
    };
    let spawned = std::thread::Builder::new()
        .name("folio-external-link".into())
        .spawn(move || {
            if let Err(error) = open::that_detached(target) {
                // The launcher error can contain the full target URL, which
                // may carry account data. Log only its category.
                crate::log(&format!(
                    "could not open external link in the system browser: {}",
                    error.kind()
                ));
            }
        });
    if let Err(error) = spawned {
        crate::log(&format!(
            "could not start the external-link browser handoff: {}",
            error.kind()
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::browser_target;
    use url::Url;

    #[test]
    fn keeps_http_and_https_targets_intact() {
        for (source, expected) in [
            (
                "https://platform.deepseek.com/",
                "https://platform.deepseek.com/",
            ),
            (
                "https://platform.deepseek.com/usage?period=month#today",
                "https://platform.deepseek.com/usage?period=month#today",
            ),
            ("http://localhost:8080/docs", "http://localhost:8080/docs"),
            ("HTTPS://Example.COM/A%20B", "https://example.com/A%20B"),
        ] {
            let url = Url::parse(source).unwrap();
            assert_eq!(browser_target(&url).as_deref(), Some(expected), "{source}");
        }
    }

    #[test]
    fn refuses_non_web_schemes() {
        for source in [
            "javascript:alert(1)",
            "file:///C:/Windows/System32/calc.exe",
            "mailto:user@example.com",
            "data:text/html,hello",
            "tauri://localhost/index.html",
            "ms-settings:privacy",
            "about:blank",
        ] {
            if let Ok(url) = Url::parse(source) {
                assert!(browser_target(&url).is_none(), "{source}");
            }
        }
    }
}
