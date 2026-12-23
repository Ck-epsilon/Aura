//! File operations whose authority is bound to an open kernel object rather
//! than a path checked a moment earlier.
//!
//! The bridge path checks decide *what* the caller asked for, but on Windows
//! they are not sufficient authorization for the later I/O: a directory
//! junction can be renamed into place between check and use. Reads and stats
//! open first and verify that same handle's final path against the canonical
//! path that passed policy. External open holds a verified target pin for the
//! launcher call. The launcher still receives a pathname, so the pin cannot
//! constrain how the eventual application opens or reloads that path; see
//! `open_external`. Non-Windows builds keep their path-based read/stat/open.

#[cfg(windows)]
mod platform {
    use std::ffi::{OsStr, OsString};
    use std::fs::{File, Metadata};
    use std::io::{self, Read};
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::fs::MetadataExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, RawHandle};
    use std::path::{Path, PathBuf};
    use std::ptr;

    use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, GetFinalPathNameByHandleW, FILE_GENERIC_READ, FILE_READ_ATTRIBUTES,
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, SYNCHRONIZE,
        VOLUME_NAME_DOS,
    };

    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;

    fn containment_error(message: &'static str) -> io::Error {
        io::Error::new(io::ErrorKind::PermissionDenied, message)
    }

    fn wide_null(path: &OsStr) -> Vec<u16> {
        let mut wide: Vec<u16> = path.encode_wide().collect();
        wide.push(0);
        wide
    }

    fn final_path(file: &File) -> io::Result<PathBuf> {
        let mut buffer = vec![0u16; 512];
        loop {
            let written = unsafe {
                GetFinalPathNameByHandleW(
                    file.as_raw_handle() as HANDLE,
                    buffer.as_mut_ptr(),
                    buffer.len() as u32,
                    VOLUME_NAME_DOS,
                )
            };
            if written == 0 {
                return Err(io::Error::last_os_error());
            }
            if written as usize >= buffer.len() {
                buffer.resize(written as usize + 1, 0);
                continue;
            }
            buffer.truncate(written as usize);
            return Ok(PathBuf::from(OsString::from_wide(&buffer)));
        }
    }

    /// Compare the spelling the filesystem returned with the canonical path
    /// produced before the operation. Both are verbatim paths on Windows.
    /// Keep the comparison exact: even on a case-sensitive NTFS directory two
    /// names differing only by case can be different objects, and an alias is
    /// not the path policy authorized. Canonical paths already carry the
    /// filesystem's on-disk spelling.
    fn same_final_path(actual: &Path, expected: &Path) -> bool {
        let actual: Vec<_> = actual.components().collect();
        let expected: Vec<_> = expected.components().collect();
        actual.len() == expected.len()
            && actual
                .iter()
                .zip(expected.iter())
                .all(|(a, b)| a.as_os_str() == b.as_os_str())
    }

    fn verify_file(file: &File, expected: &Path, allow_reparse_point: bool) -> io::Result<()> {
        let metadata = file.metadata()?;
        if !allow_reparse_point && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(containment_error(
                "opened file remained a reparse point after validation",
            ));
        }
        let actual = final_path(file)?;
        if !same_final_path(&actual, expected) {
            return Err(containment_error(
                "file handle resolved outside the validated canonical path",
            ));
        }
        Ok(())
    }

    fn open_for_stat(expected: &Path) -> io::Result<File> {
        let wide = wide_null(expected.as_os_str());
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                FILE_READ_ATTRIBUTES | SYNCHRONIZE,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS,
                ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { File::from_raw_handle(handle as RawHandle) })
    }

    pub(super) fn read_file(expected: &Path) -> io::Result<Vec<u8>> {
        let mut file = File::open(expected)?;
        // `expected` is the canonical target returned by check_read. Following
        // its final reparse point (if the file itself was a valid internal
        // link) is allowed, but the resulting handle must still be that path.
        verify_file(&file, expected, true)?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        Ok(bytes)
    }

    pub(super) fn file_metadata(expected: &Path) -> io::Result<Metadata> {
        let file = open_for_stat(expected)?;
        verify_file(&file, expected, true)?;
        file.metadata()
    }

    /// Hold the verified target without delete sharing for the duration of
    /// the launcher call. A compatible read/write open still succeeds in the
    /// tested case, while replacing or removing the target or renaming its
    /// immediate parent fails. A consumer requesting delete access or
    /// incompatible sharing can be refused. The launcher accepts a path, not
    /// this handle; it is dropped when the launcher returns, which does not
    /// mean the external application has opened or will keep using the file.
    pub(super) fn pin_for_external_open(expected: &Path) -> io::Result<File> {
        let wide = wide_null(expected.as_os_str());
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                FILE_GENERIC_READ | SYNCHRONIZE,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                ptr::null(),
                OPEN_EXISTING,
                0,
                ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let file = unsafe { File::from_raw_handle(handle as RawHandle) };
        verify_file(&file, expected, true)?;
        if !file.metadata()?.is_file() {
            return Err(containment_error(
                "external-open target is no longer a regular file",
            ));
        }
        Ok(file)
    }

    pub(super) fn with_external_open_pin<T>(
        expected: &Path,
        action: impl FnOnce() -> io::Result<T>,
    ) -> io::Result<T> {
        let _pin = pin_for_external_open(expected)?;
        action()
    }

    pub(super) fn open_external(expected: &Path) -> io::Result<()> {
        with_external_open_pin(expected, || open::that(expected))
    }
}

#[cfg(not(windows))]
mod platform {
    use std::fs::Metadata;
    use std::io;
    use std::path::Path;

    // Non-Windows builds keep their path-based read/stat/open behavior.
    pub(super) fn read_file(expected: &Path) -> io::Result<Vec<u8>> {
        std::fs::read(expected)
    }

    pub(super) fn file_metadata(expected: &Path) -> io::Result<Metadata> {
        std::fs::metadata(expected)
    }

    pub(super) fn open_external(expected: &Path) -> io::Result<()> {
        open::that(expected)
    }
}

pub(crate) fn read_file(expected: &std::path::Path) -> std::io::Result<Vec<u8>> {
    platform::read_file(expected)
}

pub(crate) fn file_metadata(expected: &std::path::Path) -> std::io::Result<std::fs::Metadata> {
    platform::file_metadata(expected)
}

pub(crate) fn open_external(expected: &std::path::Path) -> std::io::Result<()> {
    platform::open_external(expected)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::workspace::{check_open, check_read};
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};

    /// A directory junction needs explicit removal. `remove_dir` removes the
    /// link itself and never walks into its target; a panic guard keeps a
    /// failed assertion from stranding a link in the workspace temp folder.
    struct Junction(PathBuf);
    impl Drop for Junction {
        fn drop(&mut self) {
            let _ = fs::remove_dir(&self.0);
        }
    }

    fn make_junction(link: &Path, target: &Path) -> Junction {
        assert!(!link.exists(), "junction path must not exist: {link:?}");
        let status = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("invoke mklink for adversarial directory swap");
        assert!(status.success(), "test setup needs a directory junction");
        Junction(link.to_path_buf())
    }

    #[test]
    fn external_open_pin_is_live_during_opener_and_released_after_success() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("folder");
        fs::create_dir(&folder).unwrap();
        let note = folder.join("note.txt");
        fs::write(&note, b"inside-original").unwrap();
        let roots = vec![root.path().to_path_buf()];
        let allowed = check_open(&roots, note.to_str().unwrap()).unwrap();

        let moved_file = folder.join("moved.txt");
        let moved_folder = root.path().join("moved-folder");
        let mut opener_ran = false;
        super::platform::with_external_open_pin(&allowed, || {
            opener_ran = true;
            // A compatible read/write opener still works during the call.
            fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&allowed)
                .expect("compatible app access must remain available during the call");
            assert!(fs::rename(&allowed, &moved_file).is_err());
            assert!(fs::remove_file(&allowed).is_err());
            assert!(
                fs::rename(&folder, &moved_folder).is_err(),
                "the pinned handle must also prevent renaming the immediate parent"
            );
            assert_eq!(fs::read(&note).unwrap(), b"inside-original");
            assert!(!moved_file.exists());
            assert!(!moved_folder.exists());
            Ok(())
        })
        .expect("the injected opener action succeeds");
        assert!(opener_ran, "the wrapper must invoke its opener action");

        fs::rename(&folder, &moved_folder)
            .expect("the pin must be released with the launcher call");
        assert_eq!(
            fs::read(moved_folder.join("note.txt")).unwrap(),
            b"inside-original"
        );
    }

    #[test]
    fn external_open_pin_is_released_when_the_opener_returns_an_error() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("folder");
        fs::create_dir(&folder).unwrap();
        let note = folder.join("note.txt");
        fs::write(&note, b"inside-original").unwrap();
        let roots = vec![root.path().to_path_buf()];
        let allowed = check_open(&roots, note.to_str().unwrap()).unwrap();

        let error = super::platform::with_external_open_pin::<()>(&allowed, || {
            assert!(fs::rename(&allowed, folder.join("moved.txt")).is_err());
            Err(std::io::Error::other("injected opener error"))
        })
        .unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::Other);
        assert_eq!(error.to_string(), "injected opener error");

        let moved_folder = root.path().join("moved-folder");
        fs::rename(&folder, &moved_folder).expect("an opener error must still release the pin");
        assert_eq!(
            fs::read(moved_folder.join("note.txt")).unwrap(),
            b"inside-original"
        );
    }

    #[test]
    fn stale_external_open_authorization_cannot_invoke_the_opener() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let notes = root.path().join("notes");
        fs::create_dir(&notes).unwrap();
        let inside_note = notes.join("note.txt");
        fs::write(&inside_note, b"inside-original").unwrap();
        let roots = vec![root.path().to_path_buf()];
        let allowed = check_open(&roots, inside_note.to_str().unwrap()).unwrap();

        let outside_note = outside.path().join("note.txt");
        fs::write(&outside_note, b"outside-secret-material").unwrap();
        let held = root.path().join("held-original");
        fs::rename(&notes, &held).unwrap();
        let _junction = make_junction(&notes, outside.path());

        // Counterfactual: after the check, the path now names the outside
        // file. The production wrapper uses this pinned-action helper, so a
        // rejected pin returns before an opener callback could run.
        assert_eq!(fs::read(&allowed).unwrap(), b"outside-secret-material");
        let mut opener_called = false;
        let error = super::platform::with_external_open_pin(&allowed, || {
            opener_called = true;
            Ok(())
        })
        .unwrap_err();
        assert!(
            !opener_called,
            "a stale path must not reach the opener action"
        );
        assert_eq!(error.kind(), std::io::ErrorKind::PermissionDenied);
        assert!(error.to_string().contains("validated canonical path"));
        assert_eq!(fs::read(&outside_note).unwrap(), b"outside-secret-material");
        assert_eq!(fs::read(held.join("note.txt")).unwrap(), b"inside-original");
    }

    #[test]
    fn stale_read_and_stat_authorization_cannot_follow_a_reversed_junction() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let notes = root.path().join("notes");
        fs::create_dir(&notes).unwrap();
        let inside_note = notes.join("note.md");
        fs::write(&inside_note, b"inside-original").unwrap();
        let roots = vec![root.path().to_path_buf()];

        // The path that check_read authorizes before the junction is swapped.
        let allowed = check_read(&roots, &inside_note).unwrap();

        let outside_note = outside.path().join("note.md");
        fs::write(&outside_note, b"outside-secret-material").unwrap();
        let held = root.path().join("held-original");
        fs::rename(&notes, &held).unwrap();
        let _junction = make_junction(&notes, outside.path());

        // Counterfactual: the former path-based tail reads and exposes the
        // outside file after the same successful check. The real junction
        // makes this a fixture of the actual TOCTOU, not a mocked error.
        assert_eq!(fs::read(&allowed).unwrap(), b"outside-secret-material");
        assert_eq!(fs::metadata(&allowed).unwrap().len(), 23);

        let read_error = read_file(&allowed).unwrap_err();
        assert_eq!(read_error.kind(), std::io::ErrorKind::PermissionDenied);
        assert!(read_error.to_string().contains("validated canonical path"));
        let stat_error = file_metadata(&allowed).unwrap_err();
        assert_eq!(stat_error.kind(), std::io::ErrorKind::PermissionDenied);
        assert!(stat_error.to_string().contains("validated canonical path"));
        assert_eq!(fs::read(&outside_note).unwrap(), b"outside-secret-material");
        assert_eq!(fs::read(&inside_note).unwrap(), b"outside-secret-material");
        assert_eq!(fs::read(held.join("note.md")).unwrap(), b"inside-original");
    }
}
