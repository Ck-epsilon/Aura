//! Size the Node heap for the Host that Folio starts.
//!
//! Node's default old-space limit leaves little room when several large
//! sessions are open. Give the Host a predictable share of physical RAM while
//! leaving most of the machine to Windows, WebView2, terminals and other apps.
//! `--max-old-space-size` is a ceiling, not a reservation. A caller-supplied
//! heap flag in `NODE_OPTIONS` is authoritative and is never replaced.

const MIB: u64 = 1024 * 1024;
const HOST_HEAP_PERCENT: u64 = 40;
const HOST_HEAP_STEP_MIB: u64 = 256;
const HOST_HEAP_MAX_MIB: u64 = 16 * 1024;
const HOST_HEAP_FLAGS: [&str; 2] = ["--max-old-space-size", "--max_old_space_size"];

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct HostHeapOptions {
    pub(crate) limit_mib: u64,
    pub(crate) total_mib: u64,
    pub(crate) node_options: String,
}

/// Build the child-only `NODE_OPTIONS` when physical RAM is available and the
/// user has not already chosen a heap limit.
pub(crate) fn host_heap_options() -> Option<HostHeapOptions> {
    let inherited = std::env::var("NODE_OPTIONS").ok();
    host_heap_options_for(inherited.as_deref(), total_physical_memory_bytes())
}

fn host_heap_options_for(
    inherited: Option<&str>,
    total_physical_bytes: Option<u64>,
) -> Option<HostHeapOptions> {
    let total_physical_bytes = total_physical_bytes?;
    let total_mib = total_physical_bytes / MIB;
    let limit_mib = recommended_heap_limit_mib(total_physical_bytes)?;
    let inherited = inherited.unwrap_or_default().trim();
    if has_explicit_heap_limit(inherited) {
        return None;
    }
    let node_options = if inherited.is_empty() {
        format!("--max-old-space-size={limit_mib}")
    } else {
        format!("{inherited} --max-old-space-size={limit_mib}")
    };
    Some(HostHeapOptions {
        limit_mib,
        total_mib,
        node_options,
    })
}

/// Give the Host 40% of physical RAM, rounded down to 256 MiB, capped at
/// 16 GiB. Returning `None` keeps Node's own default rather than guessing on
/// unexpectedly small or unreadable systems.
pub(crate) fn recommended_heap_limit_mib(total_physical_bytes: u64) -> Option<u64> {
    let total_mib = total_physical_bytes / MIB;
    if total_mib == 0 {
        return None;
    }
    let budget_mib = total_mib.saturating_mul(HOST_HEAP_PERCENT) / 100;
    if budget_mib < HOST_HEAP_STEP_MIB {
        return None;
    }
    let stepped_mib = budget_mib / HOST_HEAP_STEP_MIB * HOST_HEAP_STEP_MIB;
    Some(stepped_mib.min(HOST_HEAP_MAX_MIB))
}

fn has_explicit_heap_limit(node_options: &str) -> bool {
    node_options.split_whitespace().any(|raw| {
        let argument = raw.trim_matches(|ch| ch == '"' || ch == '\'');
        HOST_HEAP_FLAGS.iter().any(|flag| {
            argument == *flag
                || argument
                    .strip_prefix(flag)
                    .is_some_and(|rest| rest.starts_with('='))
        })
    })
}

#[cfg(windows)]
fn total_physical_memory_bytes() -> Option<u64> {
    use std::mem::size_of;
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

    let mut status = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: `status` is a valid, correctly sized MEMORYSTATUSEX for the
    // duration of the call and is initialized before passing its pointer.
    if unsafe { GlobalMemoryStatusEx(&mut status) } == 0 {
        return None;
    }
    (status.ullTotalPhys > 0).then_some(status.ullTotalPhys)
}

#[cfg(not(windows))]
fn total_physical_memory_bytes() -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    const GIB: u64 = 1024 * MIB;

    #[test]
    fn derives_a_bounded_share_of_physical_memory() {
        assert_eq!(recommended_heap_limit_mib(0), None);
        assert_eq!(recommended_heap_limit_mib(512 * MIB), None);
        assert_eq!(recommended_heap_limit_mib(1 * GIB), Some(256));
        assert_eq!(recommended_heap_limit_mib(4 * GIB), Some(1536));
        assert_eq!(recommended_heap_limit_mib(8 * GIB), Some(3072));
        assert_eq!(recommended_heap_limit_mib(16 * GIB), Some(6400));
        assert_eq!(recommended_heap_limit_mib(32 * GIB), Some(13056));
        assert_eq!(recommended_heap_limit_mib(64 * GIB), Some(16 * 1024));
        assert_eq!(recommended_heap_limit_mib(256 * GIB), Some(16 * 1024));
    }

    #[test]
    fn adds_the_heap_flag_to_an_existing_node_options() {
        let none = host_heap_options_for(None, Some(16 * GIB)).unwrap();
        assert_eq!(none.limit_mib, 6400);
        assert_eq!(none.total_mib, 16384);
        assert_eq!(none.node_options, "--max-old-space-size=6400");

        let inherited =
            host_heap_options_for(Some("  --trace-warnings  "), Some(16 * GIB)).unwrap();
        assert_eq!(
            inherited.node_options,
            "--trace-warnings --max-old-space-size=6400"
        );
    }

    #[test]
    fn respects_an_explicit_heap_flag_and_never_duplicates_it() {
        for explicit in [
            "--max-old-space-size=8192",
            "--max-old-space-size 8192",
            "--max_old_space_size=8192",
            "--trace-warnings \"--max-old-space-size=8192\"",
        ] {
            assert!(
                host_heap_options_for(Some(explicit), Some(16 * GIB)).is_none(),
                "{explicit}"
            );
        }
        assert!(
            host_heap_options_for(Some("--max-old-space-size-hint=8192"), Some(16 * GIB)).is_some()
        );
    }

    #[test]
    fn unavailable_memory_keeps_node_default() {
        assert!(host_heap_options_for(None, None).is_none());
        assert!(host_heap_options_for(Some("--trace-warnings"), None).is_none());
        assert!(host_heap_options_for(Some("--max-old-space-size=8192"), Some(0)).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn reads_total_physical_memory_on_windows() {
        assert!(total_physical_memory_bytes().unwrap_or(0) > 0);
    }
}
