//! Frameless Folio window chrome.
//!
//! The local React shell renders its own controls in `WindowChrome.jsx`. Once
//! the WebView navigates to the official Host, that React document is gone, so
//! this small injected companion paints the same three controls above the
//! official page. It does not draw a title bar or change the page's content.
//!
//! The companion is injected only into the loopback official Host document.
//! Its window actions are the ordinary Tauri minimize / toggle-maximize /
//! close operations. `capabilities/official-window-controls.json` grants those
//! operations—and nothing else—to that loopback origin.

const CHROME_CSS: &str = include_str!("window_chrome/chrome.css");
const CHROME_JS: &str = include_str!("window_chrome/chrome.js");

/// Script appended to the launcher WebView initialisation script.
pub fn initialization_script() -> String {
    let css = serde_json::to_string(CHROME_CSS).expect("window chrome CSS is valid JSON");
    CHROME_JS.replace("__FOLIO_CHROME_CSS__", &css)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frameless_companion_has_real_controls_and_native_drag_css() {
        let script = initialization_script();
        assert!(!script.contains("__FOLIO_CHROME_CSS__"));
        assert!(script.contains("'plugin:window|' + command"));
        assert!(script.contains("buttons.minimize = addButton('minimize'"));
        assert!(script.contains("buttons.maximize = addButton('toggleMaximize'"));
        assert!(script.contains("buttons.close = addButton('close'"));
        assert!(script.contains("windowInvoke('is_maximized')"));
        assert!(script.contains("data-folio-window-action"));
        assert!(script.contains("data-tauri-drag-region"));
    }

    #[test]
    fn official_chrome_leaves_a_clear_gutter_and_does_not_add_a_bar() {
        let script = initialization_script();
        assert!(CHROME_CSS.contains("padding-right: 160px !important"));
        assert!(CHROME_CSS.contains("margin-right: 144px !important"));
        assert!(CHROME_CSS.contains("background: transparent !important"));
        assert!(CHROME_CSS.contains("inset: 10px 8px auto auto !important"));
        assert!(CHROME_CSS.contains("pointer-events: none !important"));
        assert!(CHROME_CSS.contains("pointer-events: auto !important"));
        assert!(CHROME_CSS.contains("html[data-folio-window-no-header] .folio-shell-drag-fallback"));
        assert!(CHROME_CSS.contains("inset: 0 140px auto 0 !important"));
        assert!(script.contains("data-folio-window-no-header"));
        assert!(script.contains("dragFallback.setAttribute('data-tauri-drag-region', 'deep')"));
    }

    #[test]
    fn local_react_shell_is_not_given_a_second_set_of_controls() {
        let script = initialization_script();
        assert!(script.contains("tauri.localhost"));
        assert!(script.contains("'1420'"));
        assert!(script.contains("data-folio-window-chrome"));
    }
}
