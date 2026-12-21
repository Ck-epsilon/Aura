//! Supervised child processes whose assigned job is tied to the launcher.
//!
//! Ordinary [`Child`] handles only represent the direct child. A forced
//! termination of the launcher closes those handles without running any
//! cleanup, leaving Host/Caddy/tunnel descendants alive. On Windows each
//! supervised child is therefore assigned to its own kill-on-close Job Object.
//! The job handle lives in this wrapper: a clean exit, unwinding panic or an
//! external `TerminateProcess` closes it, and the kernel terminates every
//! process still in that job. Preparation failures attempt to terminate and
//! reap a still-suspended child (with bounded cleanup and a combined error if
//! termination is refused); unwinding does the same without a report channel.
//! Abrupt owner death between `CreateProcess` and job assignment can leave that
//! not-yet-authorized child suspended as an orphan (it cannot execute), because
//! assignment is not performed atomically by a process-creation attribute here.
//! Non-Windows builds retain the ordinary Child behavior; no Windows
//! process-lifetime guarantee is claimed there.
//!
//! The launcher itself is deliberately not placed in a job. The updater opens
//! its signed installer through the Windows shell and exits; that installer is
//! not an owned runtime child and must remain outside kill-on-close semantics.

use std::io;
use std::ops::{Deref, DerefMut};
use std::process::{Child, Command};

#[cfg(windows)]
use std::ffi::c_void;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_NO_MORE_FILES, HANDLE, INVALID_HANDLE_VALUE,
};
#[cfg(windows)]
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
};
#[cfg(windows)]
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
#[cfg(windows)]
use windows_sys::Win32::System::Threading::{
    OpenProcess, OpenThread, ResumeThread, CREATE_SUSPENDED, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
    THREAD_SUSPEND_RESUME,
};

pub(crate) struct OwnedChild {
    child: Child,
    #[cfg(windows)]
    job: JobHandle,
}

impl OwnedChild {
    /// Spawn a child and attach it to a fresh non-breakaway kill-on-close
    /// job before its primary thread is allowed to execute. On Windows,
    /// `creation_flags` is the complete caller flag policy and is set together
    /// with `CREATE_SUSPENDED` in one `creation_flags` call (which replaces,
    /// rather than adds to, earlier flags). Do not call `creation_flags` on the
    /// command yourself; the command must not later be spawned directly.
    /// Non-Windows ignores `creation_flags` and uses ordinary `Command::spawn`.
    pub fn spawn(command: &mut Command, _creation_flags: u32) -> io::Result<Self> {
        #[cfg(windows)]
        {
            Self::spawn_suspended_then_supervised(command, _creation_flags, |_| Ok(()))
        }
        #[cfg(not(windows))]
        Ok(Self {
            child: command.spawn()?,
        })
    }

    /// Stop the entire owned tree and reap its root. Existing process-tree
    /// cleanup remains best-effort; the job also covers descendants that
    /// outlive their direct parent.
    #[cfg(windows)]
    pub fn terminate_tree(&mut self) {
        // If termination fails, still try the root handle. Dropping the
        // wrapper later closes the job and gives the kernel another chance to
        // terminate every process still assigned to it.
        unsafe {
            TerminateJobObject(self.job.0, 1);
        }
        let _ = terminate_and_reap(&mut self.child);
    }

    #[cfg(not(windows))]
    pub fn terminate_tree(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }

    #[cfg(windows)]
    fn spawn_suspended_then_supervised(
        command: &mut Command,
        creation_flags: u32,
        before_assignment: impl FnOnce(u32) -> io::Result<()>,
    ) -> io::Result<Self> {
        // Prepare the job before creating anything. The caller's complete flag
        // policy is installed exactly once here: CommandExt::creation_flags
        // replaces earlier flags, so a separate caller call would be lost.
        let job = JobHandle::create()?;
        command.creation_flags(creation_flags | CREATE_SUSPENDED);
        let child = command.spawn()?;
        let mut pending = SpawnGuard { child: Some(child) };
        let pid = pending.child.as_ref().expect("pending child").id();
        let prepared = (|| -> io::Result<()> {
            before_assignment(pid)?;
            job.assign(pid)?;
            resume_primary_thread(pid)?;
            Ok(())
        })();
        match prepared {
            Ok(()) => Ok(Self {
                child: pending.child.take().expect("supervised child"),
                job,
            }),
            Err(error) => {
                // Closing the job also asks the kernel to terminate a root
                // that was assigned before a later failure. Regardless, try
                // TerminateProcess and wait for a bounded time even while the
                // child is still suspended; never wait forever on kill refusal.
                drop(job);
                let cleanup = terminate_and_reap(pending.child.as_mut().expect("pending child"));
                pending.child.take();
                // Never return this child as a successfully supervised one if
                // preparation fails. Surface a bounded cleanup refusal rather
                // than hiding it; the process handle is closed in every case.
                Err(join_cleanup_error(error, cleanup))
            }
        }
    }
}

#[cfg(windows)]
struct SpawnGuard {
    child: Option<Child>,
}

// This guard exists immediately after CreateProcess returns. A hook panic (or
// any future panic in preparation) unwinds through Drop rather than leaking a
// suspended child. The normal error path takes the child to report cleanup.
#[cfg(windows)]
impl Drop for SpawnGuard {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = terminate_and_reap(&mut child);
        }
    }
}

#[cfg(windows)]
fn terminate_and_reap(child: &mut Child) -> io::Result<()> {
    let kill_error = child.kill().err();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return Ok(()),
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Ok(None) => {
                let kill_detail = kill_error
                    .map(|error| format!("termination failed: {error}; "))
                    .unwrap_or_default();
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    format!("{kill_detail}child {} did not exit within 2 s", child.id()),
                ));
            }
            Err(error) => return Err(error),
        }
    }
}

#[cfg(windows)]
fn join_cleanup_error(original: io::Error, cleanup: io::Result<()>) -> io::Error {
    match cleanup {
        Ok(()) => original,
        Err(cleanup) => io::Error::new(
            original.kind(),
            format!("{original}; failed to terminate and reap child: {cleanup}"),
        ),
    }
}

impl Deref for OwnedChild {
    type Target = Child;

    fn deref(&self) -> &Self::Target {
        &self.child
    }
}

impl DerefMut for OwnedChild {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.child
    }
}

#[cfg(windows)]
struct JobHandle(HANDLE);

// The handle is owned exclusively by this wrapper and only used for
// kernel-handle operations, which may be called from different threads.
#[cfg(windows)]
unsafe impl Send for JobHandle {}

#[cfg(windows)]
impl JobHandle {
    fn create() -> io::Result<Self> {
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return Err(io::Error::last_os_error());
            }

            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast::<c_void>(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) == 0
            {
                let error = io::Error::last_os_error();
                CloseHandle(job);
                return Err(error);
            }
            Ok(Self(job))
        }
    }

    fn assign(&self, pid: u32) -> io::Result<()> {
        unsafe {
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if process.is_null() {
                return Err(io::Error::last_os_error());
            }
            let assigned = AssignProcessToJobObject(self.0, process);
            let error = io::Error::last_os_error();
            CloseHandle(process);
            if assigned == 0 {
                return Err(error);
            }
            Ok(())
        }
    }
}

#[cfg(windows)]
impl Drop for JobHandle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

#[cfg(windows)]
struct ThreadHandle(HANDLE);

#[cfg(windows)]
impl Drop for ThreadHandle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

/// A new Windows process starts suspended with exactly its primary thread.
/// The child is still held, so its PID cannot be reused while the ToolHelp
/// snapshot locates its threads. If that snapshot does not contain exactly one
/// thread, refuse without resuming any of them. Once the process is assigned
/// to the job, resuming that sole thread lets no child code run before the
/// assignment and therefore no descendant can escape it.
#[cfg(windows)]
fn resume_primary_thread(pid: u32) -> io::Result<()> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let result = (|| -> io::Result<()> {
        let mut entry: THREADENTRY32 = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
        if unsafe { Thread32First(snapshot, &mut entry) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut threads = Vec::new();
        loop {
            if entry.th32OwnerProcessID == pid {
                let thread = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID) };
                if thread.is_null() {
                    return Err(io::Error::last_os_error());
                }
                threads.push(ThreadHandle(thread));
            }
            if unsafe { Thread32Next(snapshot, &mut entry) } == 0 {
                let error = io::Error::last_os_error();
                if error.raw_os_error() != Some(ERROR_NO_MORE_FILES as i32) {
                    return Err(error);
                }
                break;
            }
        }
        if threads.len() != 1 {
            return Err(io::Error::other(format!(
                "suspended child {pid} had {} threads, expected exactly one primary thread",
                threads.len()
            )));
        }
        let previous = unsafe { ResumeThread(threads[0].0) };
        if previous == u32::MAX {
            return Err(io::Error::last_os_error());
        }
        if previous != 1 {
            return Err(io::Error::other(format!(
                "new suspended child {pid} had unexpected suspend count {previous}"
            )));
        }
        Ok(())
    })();
    unsafe {
        CloseHandle(snapshot);
    }
    result
}

#[cfg(all(test, windows))]
impl OwnedChild {
    /// Read the kernel's own list of processes assigned to this job. Tests use
    /// it to prove that a descendant exists before and disappears after the
    /// job handle is released.
    fn active_process_ids(&self) -> Vec<u32> {
        #[repr(C)]
        struct ProcessIdList {
            assigned: u32,
            count: u32,
            ids: [usize; 64],
        }

        use windows_sys::Win32::System::JobObjects::{
            JobObjectBasicProcessIdList, QueryInformationJobObject,
        };

        let mut list = ProcessIdList {
            assigned: 0,
            count: 0,
            ids: [0; 64],
        };
        let mut returned = 0u32;
        let ok = unsafe {
            QueryInformationJobObject(
                self.job.0,
                JobObjectBasicProcessIdList,
                (&mut list as *mut ProcessIdList).cast::<c_void>(),
                std::mem::size_of::<ProcessIdList>() as u32,
                &mut returned,
            )
        };
        if ok == 0 {
            return Vec::new();
        }
        list.ids[..list.count as usize]
            .iter()
            .map(|pid| *pid as u32)
            .collect()
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::process::Stdio;
    use std::thread;
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{WaitForSingleObject, PROCESS_SYNCHRONIZE};

    const HIDDEN: u32 = 0x0800_0000;

    fn wait_handles(handles: &[HANDLE]) -> bool {
        handles
            .iter()
            .all(|handle| unsafe { WaitForSingleObject(*handle, 5_000) == WAIT_OBJECT_0 })
    }

    fn marker_command(root: &std::path::Path) -> (Command, std::path::PathBuf) {
        let script = root.join("write-marker.cmd");
        let marker = root.join("started.txt");
        std::fs::write(&script, "@echo started>\"%~dp0started.txt\"\r\n")
            .expect("prepare marker script");
        let mut command = Command::new("cmd");
        command
            .args(["/D", "/C"])
            .arg(&script)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        (command, marker)
    }

    #[test]
    fn child_cannot_execute_during_the_pre_assignment_gap() {
        let root = tempfile::tempdir().expect("test tempdir");
        let (mut command, marker) = marker_command(root.path());
        let mut child = OwnedChild::spawn_suspended_then_supervised(&mut command, HIDDEN, |_| {
            // A running cmd would write this almost immediately. Hold the gap
            // long enough that successful execution before assignment is
            // deterministic rather than a scheduler timing accident.
            thread::sleep(Duration::from_millis(250));
            if marker.exists() {
                return Err(io::Error::other(
                    "child executed before it was assigned to the job",
                ));
            }
            Ok(())
        })
        .expect("spawn suspended, assign and resume");

        assert!(child.active_process_ids().contains(&child.id()));
        let deadline = Instant::now() + Duration::from_secs(5);
        while !marker.exists() && Instant::now() < deadline {
            if let Some(status) = child.try_wait().expect("query resumed child") {
                panic!("resumed child exited {status} without marker {:?}", marker);
            }
            thread::sleep(Duration::from_millis(20));
        }
        let contents = std::fs::read_to_string(&marker).unwrap_or_else(|error| {
            panic!(
                "resumed child wrote no marker {:?}: {error}; entries {:?}",
                marker,
                std::fs::read_dir(root.path())
                    .expect("read tempdir")
                    .collect::<Vec<_>>()
            )
        });
        assert_eq!(contents.trim(), "started");
    }

    #[test]
    fn pre_assignment_failure_reaps_the_still_suspended_child() {
        let root = tempfile::tempdir().expect("test tempdir");
        let (mut command, marker) = marker_command(root.path());
        let mut process = std::ptr::null_mut();
        let error = OwnedChild::spawn_suspended_then_supervised(&mut command, HIDDEN, |pid| {
            process = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
            if process.is_null() {
                return Err(io::Error::last_os_error());
            }
            Err(io::Error::other("injected pre-assignment refusal"))
        })
        .err()
        .expect("pre-assignment refusal must fail spawn");

        assert!(
            !process.is_null(),
            "open suspended child for liveness check"
        );
        assert_eq!(error.kind(), io::ErrorKind::Other);
        assert!(error
            .to_string()
            .contains("injected pre-assignment refusal"));
        assert_eq!(
            unsafe { WaitForSingleObject(process, 0) },
            WAIT_OBJECT_0,
            "spawn failure left the child alive"
        );
        assert!(!marker.exists(), "a refused child was resumed and executed");
        unsafe {
            CloseHandle(process);
        }
    }

    #[test]
    fn panicking_preparation_reaps_the_still_suspended_child() {
        let root = tempfile::tempdir().expect("test tempdir");
        let (mut command, marker) = marker_command(root.path());
        let mut process = std::ptr::null_mut();
        let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _ = OwnedChild::spawn_suspended_then_supervised(
                &mut command,
                HIDDEN,
                |pid| -> io::Result<()> {
                    process = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
                    if process.is_null() {
                        return Err(io::Error::last_os_error());
                    }
                    panic!("injected preparation panic");
                },
            );
        }));

        assert!(caught.is_err(), "the preparation hook must have panicked");
        assert!(
            !process.is_null(),
            "open suspended child for liveness check"
        );
        assert_eq!(
            unsafe { WaitForSingleObject(process, 0) },
            WAIT_OBJECT_0,
            "unwinding left the child alive"
        );
        assert!(
            !marker.exists(),
            "a panicking preparation resumed the child"
        );
        unsafe {
            CloseHandle(process);
        }
    }

    #[test]
    fn cleanup_refusal_does_not_replace_the_original_error_kind() {
        let original = io::Error::from_raw_os_error(5);
        let combined = join_cleanup_error(
            original,
            Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "child did not exit within 2 s",
            )),
        );
        assert_eq!(combined.kind(), io::ErrorKind::PermissionDenied);
        let message = combined.to_string();
        assert!(
            message.contains("failed to terminate and reap child"),
            "{message}"
        );
        assert!(message.contains("did not exit within 2 s"), "{message}");
    }

    #[test]
    fn closing_the_owner_kills_descendants_even_without_a_graceful_stop() {
        let mut command = Command::new("cmd");
        command.args(["/D", "/C", "ping -n 30 127.0.0.1 >nul"]);
        let child = OwnedChild::spawn(&mut command, HIDDEN).expect("spawn supervised cmd");
        let root = child.id();

        // cmd hosts ping as a separate process; wait for both to be present in
        // the job before taking process handles for a race-free liveness check.
        let deadline = Instant::now() + Duration::from_secs(5);
        let pids = loop {
            let pids = child.active_process_ids();
            if pids.iter().any(|pid| *pid != root) {
                break pids;
            }
            assert!(
                Instant::now() < deadline,
                "cmd did not start its ping descendant in the job: {pids:?}"
            );
            thread::sleep(Duration::from_millis(20));
        };
        let handles: Vec<HANDLE> = pids
            .iter()
            .map(|pid| unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, *pid) })
            .collect();
        assert!(handles.iter().all(|handle| !handle.is_null()));
        for handle in &handles {
            assert_eq!(unsafe { WaitForSingleObject(*handle, 0) }, WAIT_TIMEOUT);
        }

        // Dropping is what Windows also does for every open handle when the
        // launcher is forcibly terminated. No cleanup method is called here.
        drop(child);
        let all_stopped = wait_handles(&handles);
        for handle in handles {
            unsafe {
                CloseHandle(handle);
            }
        }
        assert!(
            all_stopped,
            "a process survived release of the kill-on-close job"
        );
    }
}
