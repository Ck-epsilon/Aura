// AuraFolio launcher — clear the WebView2 caches that can serve stale Host
// assets while keeping the user's cookies and localStorage.
//
// Electron does this through `session.defaultSession.clearCache()` plus
// `clearStorageData({ storages: ['serviceworkers', 'cachestorage', 'indexdb'] })`.
// WebView2 exposes the same subset through `ICoreWebView2Profile2::
// ClearBrowsingData`; cookies and web storage are deliberately not in the mask.
// The first Host page navigation waits for the result (bounded), so a slow
// clear cannot load yesterday's bundle and a stuck clear cannot hide the Host.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

/// Upper bound for the first Host navigation. A completed cleanup releases the
/// waiter immediately; this only covers a callback that never arrives.
pub(crate) const CACHE_NAVIGATION_WAIT: Duration = Duration::from_millis(3_000);

/// DISK_CACHE (0x100) + CACHE_STORAGE (0x10) + INDEXED_DB (0x2) +
/// SERVICE_WORKERS (0x8000). Cookies (0x40) and LOCAL_STORAGE (0x4) are absent.
#[cfg(any(windows, test))]
pub(crate) const SELECTIVE_CACHE_MASK: i32 = 0x8112;

pub(crate) struct CacheCleanup {
    done: Mutex<bool>,
    ready: Condvar,
    scheduled: AtomicBool,
}

impl CacheCleanup {
    pub(crate) fn new() -> Self {
        Self {
            done: Mutex::new(false),
            ready: Condvar::new(),
            scheduled: AtomicBool::new(false),
        }
    }

    fn claim_schedule(&self) -> bool {
        !self.scheduled.swap(true, Ordering::SeqCst)
    }

    pub(crate) fn finish(&self) {
        let mut done = self
            .done
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *done = true;
        self.ready.notify_all();
    }

    #[cfg(test)]
    fn is_done(&self) -> bool {
        *self
            .done
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Wait until the cleanup callback ran or the bound elapsed. Returns
    /// whether cleanup completed before the deadline.
    pub(crate) fn wait(&self, timeout: Duration) -> bool {
        let done = self
            .done
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (done, _) = self
            .ready
            .wait_timeout_while(done, timeout, |done| !*done)
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *done
    }
}

/// Queue the one-time cleanup on the webview's UI thread. Scheduling may fail
/// if the webview is already gone; callers still start the Host in that case.
pub(crate) fn schedule(window: &tauri::WebviewWindow, cleanup: Arc<CacheCleanup>) {
    if !cleanup.claim_schedule() {
        return;
    }
    #[cfg(windows)]
    {
        let state = cleanup.clone();
        if let Err(err) = window.with_webview(move |webview| {
            clear_selective(webview, state);
        }) {
            crate::log(&format!("webview cache cleanup could not be queued: {err}"));
            cleanup.finish();
        }
    }
    #[cfg(not(windows))]
    {
        crate::log("webview cache cleanup skipped: only the Windows WebView2 backend is supported");
        cleanup.finish();
    }
}

#[cfg(windows)]
fn selective_cache_kinds(
) -> webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_BROWSING_DATA_KINDS {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE,
        COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE, COREWEBVIEW2_BROWSING_DATA_KINDS_INDEXED_DB,
        COREWEBVIEW2_BROWSING_DATA_KINDS_SERVICE_WORKERS,
    };
    let kinds = COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE
        | COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE
        | COREWEBVIEW2_BROWSING_DATA_KINDS_INDEXED_DB
        | COREWEBVIEW2_BROWSING_DATA_KINDS_SERVICE_WORKERS;
    debug_assert_eq!(kinds.0, SELECTIVE_CACHE_MASK);
    kinds
}

#[cfg(windows)]
fn clear_selective(webview: tauri::webview::PlatformWebview, cleanup: Arc<CacheCleanup>) {
    use webview2_com::ClearBrowsingDataCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Profile2, ICoreWebView2_13};
    use windows_core::Interface;

    let controller = webview.controller();
    let callback_state = cleanup.clone();
    let result = unsafe {
        (|| -> windows_core::Result<()> {
            let profile = controller
                .CoreWebView2()?
                .cast::<ICoreWebView2_13>()?
                .Profile()?
                .cast::<ICoreWebView2Profile2>()?;
            let handler = ClearBrowsingDataCompletedHandler::create(Box::new(move |result| {
                match result {
                        Ok(()) => crate::log(&format!(
                            "webview cache cleared (disk cache, cache storage, indexedDB, service workers; mask {SELECTIVE_CACHE_MASK:#x})"
                        )),
                        Err(err) => crate::log(&format!("cache clear failed: {err}")),
                    }
                callback_state.finish();
                Ok(())
            }));
            profile.ClearBrowsingData(selective_cache_kinds(), &handler)
        })()
    };
    if let Err(err) = result {
        crate::log(&format!("cache clear failed: {err}"));
        cleanup.finish();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selective_mask_matches_the_electron_storage_subset() {
        let mask = SELECTIVE_CACHE_MASK;
        assert_eq!(mask, 0x8112);
        for included in [0x100, 0x10, 0x2, 0x8000] {
            assert_ne!(mask & included, 0, "{included:#x} should be cleared");
        }
        for excluded in [0x40, 0x4, 0x1, 0x8, 0x200, 0x400, 0x2000, 0x4000] {
            assert_eq!(mask & excluded, 0, "{excluded:#x} must be preserved");
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_api_flags_match_the_documented_mask() {
        assert_eq!(selective_cache_kinds().0, SELECTIVE_CACHE_MASK);
    }

    #[test]
    fn cleanup_wait_is_bounded_and_released_by_finish() {
        let cleanup = CacheCleanup::new();
        assert!(!cleanup.wait(Duration::from_millis(10)));
        assert!(!cleanup.is_done());

        let cleanup = Arc::new(CacheCleanup::new());
        let waiting = cleanup.clone();
        let handle = std::thread::spawn(move || waiting.wait(Duration::from_secs(1)));
        std::thread::sleep(Duration::from_millis(20));
        cleanup.finish();
        assert!(handle.join().unwrap());
        assert!(cleanup.is_done());
        assert!(cleanup.wait(Duration::from_millis(10)));
    }

    #[test]
    fn scheduling_is_claimed_only_once() {
        let cleanup = CacheCleanup::new();
        assert!(cleanup.claim_schedule());
        assert!(!cleanup.claim_schedule());
    }
}
