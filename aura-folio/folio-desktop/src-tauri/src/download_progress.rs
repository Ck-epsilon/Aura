//! Honest download measurement for the Folio update window.
//!
//! The byte counts come from `tauri-plugin-updater`'s chunk callback. They are
//! accumulated here because the callback reports only the current chunk and
//! the optional Content-Length. No total means no percentage: the window keeps
//! its indeterminate rule and shows the received bytes instead. A full bar
//! means only that bytes arrived; signature verification and installation are
//! separate phases with separate confirmation.
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::Arc;

use crate::diagnostics;

const DOWNLOADING: u8 = 0;
const VERIFYING: u8 = 1;
const FINISHED: u8 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProgressPhase {
    Downloading,
    Verifying,
    Finished,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ProgressSnapshot {
    pub(crate) phase: ProgressPhase,
    pub(crate) received: u64,
    pub(crate) total: Option<u64>,
    pub(crate) percent: Option<u8>,
}

struct Shared {
    id: String,
    version: String,
    received: AtomicU64,
    total: AtomicU64,
    phase: AtomicU8,
    last_reported: AtomicU64,
    last_painted: AtomicU64,
}

type OnChange = Arc<dyn Fn(ProgressSnapshot) + Send + Sync>;

/// Cloneable callback target. Its methods run on the updater worker; all
/// measurement is atomic and both diagnostic and view writes are bounded.
#[derive(Clone)]
pub(crate) struct ProgressReporter {
    shared: Arc<Shared>,
    on_change: OnChange,
}

impl ProgressReporter {
    pub(crate) fn chunk(&self, bytes: usize, content_length: Option<u64>) {
        if bytes == 0 {
            return;
        }
        if let Some(total) = content_length.filter(|total| *total > 0) {
            self.shared.total.store(total, Ordering::Relaxed);
        }
        let received = self
            .shared
            .received
            .fetch_add(bytes as u64, Ordering::Relaxed)
            .saturating_add(bytes as u64);
        let total = self.known_total();
        let log_bucket = match total {
            Some(total) => (percent(received, total).unwrap_or(100) as u64) + 1,
            None => 1_000 + received / (1024 * 1024),
        };
        if self
            .shared
            .last_reported
            .swap(log_bucket, Ordering::Relaxed)
            != log_bucket
        {
            diagnostics::event(
                "update.download",
                &self.shared.id,
                "progress",
                serde_json::json!({
                    "target_version": self.shared.version,
                    "received_bytes": received,
                    "total_bytes": total,
                    "percent": total.map(|total| percent(received, total).unwrap_or(100))
                }),
            );
        }
        let bucket = match total {
            Some(total) => percent(received, total).unwrap_or(100) as u64,
            None => received >> 18,
        };
        self.paint(0, total.is_some(), bucket);
    }

    /// The plugin calls this after the last chunk and before verifying the
    /// signature. It must not be reported as a completed download yet.
    pub(crate) fn verifying(&self) {
        self.shared.phase.store(VERIFYING, Ordering::Release);
        let received = self.shared.received.load(Ordering::Relaxed);
        diagnostics::event(
            "update.download",
            &self.shared.id,
            "verifying",
            serde_json::json!({
                "target_version": self.shared.version,
                "received_bytes": received,
                "total_bytes": self.known_total()
            }),
        );
        self.paint(1, true, 0);
    }

    pub(crate) fn snapshot(&self) -> ProgressSnapshot {
        let phase = match self.shared.phase.load(Ordering::Acquire) {
            DOWNLOADING => ProgressPhase::Downloading,
            VERIFYING => ProgressPhase::Verifying,
            _ => ProgressPhase::Finished,
        };
        let received = self.shared.received.load(Ordering::Relaxed);
        let total = self.known_total();
        ProgressSnapshot {
            phase,
            received,
            total,
            percent: total.and_then(|total| percent(received, total)),
        }
    }

    fn known_total(&self) -> Option<u64> {
        let total = self.shared.total.load(Ordering::Relaxed);
        (total > 0).then_some(total)
    }

    /// Paint at most once per percentage point (or per 256 KiB when the
    /// server did not provide a total). Tauri events are cheap but a browser
    /// does not need a DOM update for every network chunk.
    fn paint(&self, phase: u64, known_total: bool, bucket: u64) {
        let key = (phase << 60) | ((known_total as u64) << 62) | bucket;
        if self.shared.last_painted.swap(key, Ordering::Relaxed) != key {
            (self.on_change)(self.snapshot());
        }
    }
}

pub(crate) struct DownloadProgress {
    shared: Arc<Shared>,
    on_change: OnChange,
}

impl DownloadProgress {
    pub(crate) fn new(
        id: String,
        version: String,
        on_change: impl Fn(ProgressSnapshot) + Send + Sync + 'static,
    ) -> Self {
        let progress = Self {
            shared: Arc::new(Shared {
                id: id.clone(),
                version: version.clone(),
                received: AtomicU64::new(0),
                total: AtomicU64::new(0),
                phase: AtomicU8::new(DOWNLOADING),
                last_reported: AtomicU64::new(u64::MAX),
                last_painted: AtomicU64::new(u64::MAX),
            }),
            on_change: Arc::new(on_change),
        };
        diagnostics::event(
            "update.download",
            &id,
            "started",
            serde_json::json!({ "target_version": version }),
        );
        progress
    }

    pub(crate) fn reporter(&self) -> ProgressReporter {
        ProgressReporter {
            shared: Arc::clone(&self.shared),
            on_change: Arc::clone(&self.on_change),
        }
    }

    /// Always runs after the download future, including its error path.
    pub(crate) fn settle(&self, succeeded: bool) {
        self.shared.phase.store(FINISHED, Ordering::Release);
        let received = self.shared.received.load(Ordering::Relaxed);
        let total = self.shared.total.load(Ordering::Relaxed);
        diagnostics::event(
            "update.download",
            &self.shared.id,
            if succeeded { "completed" } else { "failed" },
            serde_json::json!({
                "target_version": self.shared.version,
                "received_bytes": received,
                "total_bytes": (total > 0).then_some(total),
                "error_class": if succeeded { None } else { Some("download_or_verification") }
            }),
        );
    }
}

pub(crate) fn percent(received: u64, total: u64) -> Option<u8> {
    (total > 0).then(|| {
        let scaled = (received as u128).min(total as u128) * 100 / total as u128;
        scaled as u8
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn recorded_progress() -> (DownloadProgress, Arc<Mutex<Vec<ProgressSnapshot>>>) {
        let snapshots = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&snapshots);
        let progress = DownloadProgress::new("update-test".into(), "9.8.7".into(), move |view| {
            sink.lock().unwrap().push(view);
        });
        (progress, snapshots)
    }

    #[test]
    fn percent_clamps_a_misbehaving_content_length() {
        assert_eq!(percent(50, 100), Some(50));
        assert_eq!(percent(150, 100), Some(100));
        assert_eq!(percent(1, 0), None);
    }

    #[test]
    fn received_bytes_accumulate_and_unknown_total_stays_unknown() {
        let (progress, snapshots) = recorded_progress();
        let reporter = progress.reporter();
        reporter.chunk(1024, None);
        reporter.chunk(2048, Some(4096));
        assert_eq!(reporter.snapshot().received, 3072);
        assert_eq!(progress.shared.total.load(Ordering::Relaxed), 4096);
        let snapshots_now = snapshots.lock().unwrap().clone();
        assert_eq!(snapshots_now.first().unwrap().total, None);
        assert_eq!(snapshots_now.last().unwrap().percent, Some(75));
        reporter.verifying();
        assert_eq!(progress.shared.phase.load(Ordering::Relaxed), VERIFYING);
        assert_eq!(
            snapshots.lock().unwrap().last().unwrap().phase,
            ProgressPhase::Verifying
        );
        progress.settle(true);
        assert_eq!(progress.shared.phase.load(Ordering::Relaxed), FINISHED);
    }

    #[test]
    fn progress_paints_are_bounded_but_every_phase_change_is_delivered() {
        let (progress, snapshots) = recorded_progress();
        let reporter = progress.reporter();
        for _ in 0..1000 {
            reporter.chunk(1, Some(1_000_000_000));
        }
        reporter.verifying();
        assert_eq!(snapshots.lock().unwrap().len(), 2);
        assert_eq!(reporter.snapshot().percent, Some(0));
    }
}
