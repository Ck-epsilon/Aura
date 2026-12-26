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

/// A sign-in attempt may leave Folio only for the same destinations official
/// Desktop allows: HTTPS, or plain HTTP on a loopback host, never credentials.
/// The Host builds this URL; the page-side watcher only adds its theme.
fn account_browser_target(raw: &str) -> Option<String> {
    let url = Url::parse(raw).ok()?;
    let loopback = matches!(
        url.host_str(),
        Some("localhost" | "127.0.0.1" | "::1" | "[::1]")
    );
    let allowed = url.scheme() == "https" || (url.scheme() == "http" && loopback);
    if !allowed || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    Some(url.as_str().to_owned())
}

fn launch_external(target: String) -> std::io::Result<()> {
    std::thread::Builder::new()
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
        })
        .map(|_| ())
}

/// Open a user-triggered HTTP(S) link without blocking Tauri's event loop.
pub(crate) fn open_in_browser(url: &Url) {
    let Some(target) = browser_target(url) else {
        crate::log("external link blocked: only http(s) URLs with a host are opened");
        return;
    };
    if let Err(error) = launch_external(target) {
        crate::log(&format!(
            "could not start the external-link browser handoff: {}",
            error.kind()
        ));
    }
}

/// Hand one official account authorization URL to the default browser.
pub(crate) fn open_account_browser(raw: &str) -> Result<(), &'static str> {
    let Some(target) = account_browser_target(raw) else {
        crate::log("account browser handoff blocked: invalid login destination");
        return Err("invalid account sign-in URL");
    };
    launch_external(target).map_err(|error| {
        crate::log(&format!(
            "could not start the account browser handoff: {}",
            error.kind()
        ));
        "could not start account browser handoff"
    })
}

#[cfg(test)]
mod tests {
    use super::{account_browser_target, browser_target};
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

    #[test]
    fn account_handoff_only_allows_https_or_loopback_http_without_credentials() {
        for source in [
            "https://platform.deepseek.com/dsh/authorize?state=s&theme=dark",
            "https://example.com/authorize?theme=light#start",
            "http://localhost:43123/dsh/authorize?state=s",
            "http://127.0.0.1:43123/dsh/authorize?state=s",
            "http://[::1]:43123/dsh/authorize?state=s",
        ] {
            assert!(
                account_browser_target(source).is_some(),
                "expected official account destination to pass: {source}"
            );
        }
        for source in [
            "http://example.com/authorize",
            "http://localhost.example.com/authorize",
            "https://user:secret@example.com/authorize",
            "https://user@example.com/authorize",
            "javascript:alert(1)",
            "file:///C:/Windows/System32/calc.exe",
            "about:blank",
            "data:text/html,hello",
            "not a URL",
            "",
        ] {
            assert!(
                account_browser_target(source).is_none(),
                "expected account destination to be refused: {source}"
            );
        }
    }
}
