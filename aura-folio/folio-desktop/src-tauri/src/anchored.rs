//! File operations whose authority is bound to an open kernel object rather
//! than a path checked a moment earlier.
//!
//! The bridge's path checks remain useful for deciding *what* the caller asked
//! for, but on Windows they are not sufficient authorization for the later I/O:
//! a directory junction can be renamed into place between check and use. Reads
//! and stats below open first and verify that same handle's final path against
//! the canonical path that passed policy. Writes pin the nearest existing
//! canonical ancestor, create missing directories and the temporary file
//! relative to pinned handles, then flush and rename relative to that parent.
//! Reversing a junction therefore either opens the wrong directory (rejected
//! before any write) or cannot change what an already pinned handle resolves to.
//!
//! Scope: Windows read/stat/write and the pin held during an external-open
//! request for the desktop bridge. The external launcher still receives a
//! pathname, so the pin cannot constrain how the eventual application opens
//! or reloads that path; see `open_external`. Non-Windows builds keep their
//! path-based behaviour.

#[cfg(windows)]
mod platform {
    use std::ffi::{c_void, OsStr, OsString};
    use std::fs::{File, Metadata};
    use std::io::{self, Read, Write};
    use std::mem::{offset_of, size_of};
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::fs::MetadataExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, RawHandle};
    use std::path::{Component, Path, PathBuf};
    use std::ptr;

    use windows_sys::Wdk::Foundation::OBJECT_ATTRIBUTES;
    use windows_sys::Wdk::Storage::FileSystem::{
        FileRenameInformation, FileRenameInformationEx, NtCreateFile, NtSetInformationFile,
        FILE_CREATE, FILE_DIRECTORY_FILE, FILE_NON_DIRECTORY_FILE, FILE_OPEN_IF,
        FILE_OPEN_REPARSE_POINT, FILE_RENAME_POSIX_SEMANTICS, FILE_RENAME_REPLACE_IF_EXISTS,
        FILE_SYNCHRONOUS_IO_NONALERT,
    };
    use windows_sys::Win32::Foundation::{
        RtlNtStatusToDosError, HANDLE, INVALID_HANDLE_VALUE, STATUS_INVALID_DEVICE_REQUEST,
        STATUS_INVALID_INFO_CLASS, STATUS_INVALID_PARAMETER, STATUS_NOT_SUPPORTED,
        STATUS_VOLUME_NOT_UPGRADED, UNICODE_STRING,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FileDispositionInfo, GetFinalPathNameByHandleW, SetFileInformationByHandle,
        DELETE, FILE_ADD_FILE, FILE_ADD_SUBDIRECTORY, FILE_ATTRIBUTE_NORMAL, FILE_DISPOSITION_INFO,
        FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES,
        FILE_RENAME_INFO, FILE_RENAME_INFO_0, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        FILE_TRAVERSE, OPEN_EXISTING, SYNCHRONIZE, VOLUME_NAME_DOS,
    };
    use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const OBJ_CASE_INSENSITIVE: u32 = 0x40;
    const ERROR_INVALID_FUNCTION: u32 = 1;
    const ERROR_NOT_SUPPORTED: u32 = 50;
    const ERROR_INVALID_PARAMETER: u32 = 87;
    // IO_STATUS_BLOCK.Information returned by a successful FILE_OPEN_IF:
    // MS-FSCC "FileCreated" is 2, "FileOpened" is 1.
    const FILE_CREATED_RESULT: usize = 2;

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

    /// Open the exact canonical parent directory without following a reparse
    /// point that may have been swapped in after policy validation. The final
    /// path of this handle is checked before it becomes the I/O anchor.
    fn open_directory(expected: &Path) -> io::Result<File> {
        let wide = wide_null(expected.as_os_str());
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                FILE_LIST_DIRECTORY
                    | FILE_ADD_FILE
                    | FILE_ADD_SUBDIRECTORY
                    | FILE_TRAVERSE
                    | FILE_READ_ATTRIBUTES
                    | SYNCHRONIZE,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let file = unsafe { File::from_raw_handle(handle as RawHandle) };
        let metadata = file.metadata()?;
        if !metadata.is_dir() {
            return Err(containment_error(
                "validated write parent is no longer a directory",
            ));
        }
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(containment_error(
                "write parent became a reparse point after validation",
            ));
        }
        let actual = final_path(&file)?;
        if !same_final_path(&actual, expected) {
            return Err(containment_error(
                "write parent handle resolved outside the validated canonical path",
            ));
        }
        Ok(file)
    }

    fn nt_open_relative(directory: &File, name: &OsStr) -> io::Result<File> {
        let wide: Vec<u16> = name.encode_wide().collect();
        if wide.is_empty()
            || wide.len() > u16::MAX as usize / 2
            || wide
                .iter()
                .any(|unit| *unit == 0 || *unit == b'\\' as u16 || *unit == b'/' as u16)
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "temporary file name is not one safe component",
            ));
        }
        let unicode = UNICODE_STRING {
            Length: (wide.len() * size_of::<u16>()) as u16,
            MaximumLength: (wide.len() * size_of::<u16>()) as u16,
            Buffer: wide.as_ptr() as *mut u16,
        };
        let attributes = OBJECT_ATTRIBUTES {
            Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
            RootDirectory: directory.as_raw_handle() as HANDLE,
            ObjectName: &unicode,
            Attributes: OBJ_CASE_INSENSITIVE,
            SecurityDescriptor: ptr::null(),
            SecurityQualityOfService: ptr::null(),
        };
        let mut handle: HANDLE = ptr::null_mut();
        let mut io_status: IO_STATUS_BLOCK = unsafe { std::mem::zeroed() };
        let status = unsafe {
            NtCreateFile(
                &mut handle,
                FILE_GENERIC_READ | FILE_GENERIC_WRITE | DELETE | SYNCHRONIZE,
                &attributes,
                &mut io_status,
                ptr::null(),
                FILE_ATTRIBUTE_NORMAL,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                FILE_CREATE,
                FILE_NON_DIRECTORY_FILE | FILE_SYNCHRONOUS_IO_NONALERT | FILE_OPEN_REPARSE_POINT,
                ptr::null(),
                0,
            )
        };
        if status < 0 {
            let dos = unsafe { RtlNtStatusToDosError(status) };
            return Err(io::Error::from_raw_os_error(dos as i32));
        }
        if handle.is_null() {
            return Err(io::Error::other("NtCreateFile succeeded without a handle"));
        }
        Ok(unsafe { File::from_raw_handle(handle as RawHandle) })
    }

    /// Create (or open) one missing directory component relative to the pinned
    /// parent. A concurrent creator is inspected through its handle: a normal
    /// directory with the expected final path is accepted, while a junction,
    /// symlink, file, or differently located directory is refused.
    fn nt_create_directory_relative(
        directory: &File,
        name: &OsStr,
        expected: &Path,
    ) -> io::Result<(File, bool)> {
        let wide: Vec<u16> = name.encode_wide().collect();
        if wide.is_empty()
            || wide.len() > u16::MAX as usize / 2
            || wide
                .iter()
                .any(|unit| *unit == 0 || *unit == b'\\' as u16 || *unit == b'/' as u16)
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "directory name is not one safe component",
            ));
        }
        let unicode = UNICODE_STRING {
            Length: (wide.len() * size_of::<u16>()) as u16,
            MaximumLength: (wide.len() * size_of::<u16>()) as u16,
            Buffer: wide.as_ptr() as *mut u16,
        };
        let attributes = OBJECT_ATTRIBUTES {
            Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
            RootDirectory: directory.as_raw_handle() as HANDLE,
            ObjectName: &unicode,
            Attributes: OBJ_CASE_INSENSITIVE,
            SecurityDescriptor: ptr::null(),
            SecurityQualityOfService: ptr::null(),
        };
        let mut handle: HANDLE = ptr::null_mut();
        let mut io_status: IO_STATUS_BLOCK = unsafe { std::mem::zeroed() };
        let status = unsafe {
            NtCreateFile(
                &mut handle,
                FILE_GENERIC_READ | FILE_GENERIC_WRITE | DELETE | SYNCHRONIZE,
                &attributes,
                &mut io_status,
                ptr::null(),
                FILE_ATTRIBUTE_NORMAL,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                FILE_OPEN_IF,
                FILE_DIRECTORY_FILE | FILE_SYNCHRONOUS_IO_NONALERT | FILE_OPEN_REPARSE_POINT,
                ptr::null(),
                0,
            )
        };
        if status < 0 {
            let dos = unsafe { RtlNtStatusToDosError(status) };
            return Err(io::Error::from_raw_os_error(dos as i32));
        }
        if handle.is_null() {
            return Err(io::Error::other(
                "NtCreateFile succeeded without a directory handle",
            ));
        }
        let child = unsafe { File::from_raw_handle(handle as RawHandle) };
        let created_here = io_status.Information == FILE_CREATED_RESULT;
        let validation = (|| -> io::Result<()> {
            let metadata = child.metadata()?;
            if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            {
                return Err(containment_error(
                    "missing write directory became a file or reparse point",
                ));
            }
            let actual = final_path(&child)?;
            if !same_final_path(&actual, expected) {
                return Err(containment_error(
                    "created directory handle resolved outside the validated canonical path",
                ));
            }
            Ok(())
        })();
        if let Err(error) = validation {
            // A handle that has not reached the caller cannot be included in
            // its rollback chain. If this call created it, dispose it here;
            // an existing raced junction is only closed, never marked.
            let cleanup = if created_here {
                mark_delete(&child)
            } else {
                Ok(())
            };
            drop(child);
            return Err(cleanup_error(error, cleanup, "created directory cleanup"));
        }
        Ok((child, created_here))
    }

    /// FileRenameInformationEx is unavailable on older Windows versions and
    /// some non-NTFS filesystems. Besides invalid parameter, the underlying
    /// driver can report one of these unsupported-operation statuses (the
    /// same set Rust std retries for its Win32 rename fallback).
    pub(super) fn should_try_plain_rename(status: i32) -> bool {
        let dos = unsafe { RtlNtStatusToDosError(status) };
        matches!(
            dos,
            ERROR_INVALID_FUNCTION | ERROR_NOT_SUPPORTED | ERROR_INVALID_PARAMETER
        ) || matches!(
            status,
            STATUS_INVALID_PARAMETER
                | STATUS_INVALID_INFO_CLASS
                | STATUS_NOT_SUPPORTED
                | STATUS_VOLUME_NOT_UPGRADED
                | STATUS_INVALID_DEVICE_REQUEST
        )
    }

    fn rename_relative_inner(
        file: &File,
        directory: &File,
        name: &OsStr,
        forced_ex_status: Option<i32>,
    ) -> io::Result<()> {
        let wide: Vec<u16> = name.encode_wide().collect();
        let header = offset_of!(FILE_RENAME_INFO, FileName);
        let bytes = wide.len() * size_of::<u16>();
        let total = header + bytes;
        // A one-unit name needs only 22 bytes for its fields on x64, but the
        // FileRenameInformation type-minimum is the full 24-byte structure
        // (including its final WCHAR slot/padding). Passing 22 was observed to
        // fail with ERROR_BAD_LENGTH even for a policy-permitted asset name.
        // Keep FileNameLength exact; only the request length meets the
        // structural minimum. The rounded allocation already covers it.
        let request_bytes = total.max(size_of::<FILE_RENAME_INFO>());
        // FILE_RENAME_INFO contains a pointer-sized handle. A Vec<u64> gives
        // the variable-length header the alignment the kernel API expects.
        let words = (total + size_of::<u64>() - 1) / size_of::<u64>();
        let mut storage = vec![0u64; words];
        let base = storage.as_mut_ptr().cast::<u8>();
        let info = base.cast::<FILE_RENAME_INFO>();
        unsafe {
            ptr::write(
                ptr::addr_of_mut!((*info).Anonymous),
                FILE_RENAME_INFO_0 {
                    Flags: FILE_RENAME_REPLACE_IF_EXISTS | FILE_RENAME_POSIX_SEMANTICS,
                },
            );
            ptr::write(
                ptr::addr_of_mut!((*info).RootDirectory),
                directory.as_raw_handle() as HANDLE,
            );
            ptr::write(ptr::addr_of_mut!((*info).FileNameLength), bytes as u32);
            ptr::copy_nonoverlapping(wide.as_ptr(), base.add(header).cast::<u16>(), wide.len());
        }
        let mut io_status: IO_STATUS_BLOCK = unsafe { std::mem::zeroed() };
        let status = match forced_ex_status {
            Some(status) => status,
            None => unsafe {
                NtSetInformationFile(
                    file.as_raw_handle() as HANDLE,
                    &mut io_status,
                    base.cast::<c_void>(),
                    request_bytes as u32,
                    FileRenameInformationEx,
                )
            },
        };
        if status >= 0 {
            return Ok(());
        }
        if !should_try_plain_rename(status) {
            let dos = unsafe { RtlNtStatusToDosError(status) };
            return Err(io::Error::from_raw_os_error(dos as i32));
        }
        // Older Windows builds lack FileRenameInfoEx. Plain FileRenameInfo has
        // supported a RootDirectory-relative name since Windows 2000 and still
        // pins the destination to this directory handle.
        unsafe {
            ptr::write(
                ptr::addr_of_mut!((*info).Anonymous),
                FILE_RENAME_INFO_0 {
                    ReplaceIfExists: true,
                },
            );
        }
        let status = unsafe {
            NtSetInformationFile(
                file.as_raw_handle() as HANDLE,
                &mut io_status,
                base.cast::<c_void>(),
                request_bytes as u32,
                FileRenameInformation,
            )
        };
        if status >= 0 {
            Ok(())
        } else {
            let dos = unsafe { RtlNtStatusToDosError(status) };
            Err(io::Error::from_raw_os_error(dos as i32))
        }
    }

    fn rename_relative(file: &File, directory: &File, name: &OsStr) -> io::Result<()> {
        rename_relative_inner(file, directory, name, None)
    }

    pub(super) fn cleanup_error(
        original: io::Error,
        cleanup: io::Result<()>,
        resource: &str,
    ) -> io::Error {
        match cleanup {
            Ok(()) => original,
            Err(cleanup_error) => io::Error::new(
                original.kind(),
                format!("{original}; {resource} also failed: {cleanup_error}"),
            ),
        }
    }

    pub(super) fn mark_delete(file: &File) -> io::Result<()> {
        let info = FILE_DISPOSITION_INFO { DeleteFile: true };
        let marked = unsafe {
            SetFileInformationByHandle(
                file.as_raw_handle() as HANDLE,
                FileDispositionInfo,
                (&info as *const FILE_DISPOSITION_INFO).cast::<c_void>(),
                size_of::<FILE_DISPOSITION_INFO>() as u32,
            )
        };
        if marked == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    /// Close and delete only directories created by this call, deepest first.
    /// Handles opened for components that already existed are closed unchanged.
    /// Returned errors are refusals from delete disposition. Success means the
    /// disposition was set and our handle closed, not that the entry vanished:
    /// another full-sharing holder can keep it alive without producing an error.
    fn rollback_created_directories(chain: &mut Vec<(File, bool)>) -> Vec<io::Error> {
        let mut errors = Vec::new();
        while let Some((directory, created_here)) = chain.pop() {
            if created_here {
                if let Err(error) = mark_delete(&directory) {
                    errors.push(error);
                }
            }
            drop(directory);
        }
        errors
    }

    fn temp_name() -> io::Result<OsString> {
        let mut random = [0u8; 12];
        getrandom::fill(&mut random).map_err(|error| io::Error::other(error.to_string()))?;
        let mut name = String::from(".auraf-write-");
        for byte in random {
            use std::fmt::Write as _;
            let _ = write!(&mut name, "{byte:02x}");
        }
        name.push_str(".tmp");
        Ok(OsString::from(name))
    }

    fn anchored_replace_inner(
        path: &Path,
        bytes: &[u8],
        forced_ex_status: Option<i32>,
    ) -> io::Result<()> {
        if !path.is_absolute()
            || path
                .components()
                .any(|part| matches!(part, Component::CurDir | Component::ParentDir))
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "anchored write requires a canonical absolute path",
            ));
        }
        let parent = path.parent().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "write target has no parent")
        })?;
        let name = path.file_name().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "write target has no name")
        })?;
        let stage = |name: &str, error: io::Error| {
            io::Error::new(error.kind(), format!("anchored write {name}: {error}"))
        };
        // `check_memory_write` may authorize a new leaf below an existing
        // sidecar (and therefore missing intermediate directories). Anchor at
        // the nearest existing canonical ancestor and create/verify each missing
        // component by name relative to that pinned handle; never recreate a
        // missing path with an unchecked path-based mkdir.
        let mut anchor_path = parent.to_path_buf();
        let mut missing = Vec::new();
        let base_directory = loop {
            match open_directory(&anchor_path) {
                Ok(directory) => break directory,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    let component = anchor_path.file_name().ok_or_else(|| {
                        stage(
                            "locate existing parent",
                            io::Error::new(io::ErrorKind::NotFound, "no existing write ancestor"),
                        )
                    })?;
                    missing.push(component.to_os_string());
                    anchor_path = anchor_path
                        .parent()
                        .ok_or_else(|| {
                            stage(
                                "locate existing parent",
                                io::Error::new(
                                    io::ErrorKind::NotFound,
                                    "no existing write ancestor",
                                ),
                            )
                        })?
                        .to_path_buf();
                }
                Err(error) => return Err(stage("open parent", error)),
            }
        };
        let mut chain = vec![(base_directory, false)];
        for component in missing.into_iter().rev() {
            anchor_path.push(&component);
            match nt_create_directory_relative(&chain.last().unwrap().0, &component, &anchor_path) {
                Ok((directory, created_here)) => chain.push((directory, created_here)),
                Err(error) => {
                    let mut error = stage("create parent", error);
                    for cleanup in rollback_created_directories(&mut chain) {
                        error = cleanup_error(error, Err(cleanup), "created parent rollback");
                    }
                    return Err(error);
                }
            }
        }
        let outcome = (|| -> io::Result<()> {
            let temporary = temp_name()?;
            let directory = &chain.last().unwrap().0;
            let mut file = nt_open_relative(directory, &temporary)
                .map_err(|error| stage("create temp", error))?;
            let result = (|| {
                file.write_all(bytes)
                    .map_err(|error| stage("write temp", error))?;
                file.sync_all()
                    .map_err(|error| stage("flush temp", error))?;
                let renamed = match forced_ex_status {
                    Some(status) => rename_relative_inner(&file, directory, name, Some(status)),
                    None => rename_relative(&file, directory, name),
                };
                renamed.map_err(|error| stage("rename temp", error))
            })();
            let cleanup = if result.is_err() {
                mark_delete(&file)
            } else {
                Ok(())
            };
            drop(file);
            match result {
                Ok(()) => Ok(()),
                Err(error) => Err(cleanup_error(error, cleanup, "temporary cleanup")),
            }
        })();
        match outcome {
            Ok(()) => {
                drop(chain);
                Ok(())
            }
            Err(mut error) => {
                for cleanup in rollback_created_directories(&mut chain) {
                    error = cleanup_error(error, Err(cleanup), "created parent rollback");
                }
                Err(error)
            }
        }
    }

    fn anchored_replace(path: &Path, bytes: &[u8]) -> io::Result<()> {
        anchored_replace_inner(path, bytes, None)
    }

    #[cfg(test)]
    pub(super) fn anchored_replace_with_simulated_ex_status_for_test(
        path: &Path,
        bytes: &[u8],
        status: i32,
    ) -> io::Result<()> {
        anchored_replace_inner(path, bytes, Some(status))
    }

    pub(super) fn replace_file(expected: &Path, bytes: &[u8]) -> io::Result<()> {
        crate::store::with_write_lock(|| anchored_replace(expected, bytes))
    }

    #[cfg(test)]
    mod rollback_tests {
        use super::*;

        #[test]
        fn occupied_directory_refuses_disposition_and_is_reported() {
            let temp = tempfile::tempdir().unwrap();
            let root = std::fs::canonicalize(temp.path()).unwrap();
            let anchor = open_directory(&root).unwrap();
            let expected = root.join("created");
            let (created, created_here) =
                nt_create_directory_relative(&anchor, OsStr::new("created"), &expected).unwrap();
            assert!(created_here);
            let (already_there, created_again) =
                nt_create_directory_relative(&anchor, OsStr::new("created"), &expected).unwrap();
            assert!(!created_again);
            drop(already_there);
            std::fs::write(expected.join("blocker.txt"), b"keep").unwrap();

            let mut chain = vec![(anchor, false), (created, true)];
            let errors = rollback_created_directories(&mut chain);
            assert_eq!(
                errors.len(),
                1,
                "occupied directory must not look rolled back"
            );
            assert!(errors[0].raw_os_error().is_some(), "{:?}", errors[0]);
            assert!(chain.is_empty());
            assert_eq!(
                std::fs::read(expected.join("blocker.txt")).unwrap(),
                b"keep"
            );
        }
    }
}

#[cfg(not(windows))]
mod platform {
    use std::fs::Metadata;
    use std::io;
    use std::path::Path;

    // Non-Windows builds keep the prior path-based bridge implementation.
    pub(super) fn read_file(expected: &Path) -> io::Result<Vec<u8>> {
        std::fs::read(expected)
    }

    pub(super) fn file_metadata(expected: &Path) -> io::Result<Metadata> {
        std::fs::metadata(expected)
    }

    pub(super) fn replace_file(expected: &Path, bytes: &[u8]) -> io::Result<()> {
        crate::store::replace_bytes_atomic(expected, bytes)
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

pub(crate) fn replace_file(expected: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    platform::replace_file(expected, bytes)
}

pub(crate) fn open_external(expected: &std::path::Path) -> std::io::Result<()> {
    platform::open_external(expected)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::workspace::{check_memory_write, check_open, check_read};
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

    fn temp_names(directory: &Path) -> Vec<String> {
        fs::read_dir(directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(".auraf-write-") || name.ends_with(".tmp"))
            .collect()
    }

    #[test]
    fn anchored_replace_smoke_reports_normal_create_and_overwrite() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join(".aurafolio");
        fs::create_dir_all(&dir).unwrap();
        let roots = vec![root.path().to_path_buf()];
        let path = check_memory_write(&roots, &dir.join("note.md")).unwrap();
        replace_file(&path, "第一版\r\n".as_bytes())
            .unwrap_or_else(|error| panic!("first anchored write: {error:?}"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "第一版\r\n");
        replace_file(&path, "second".as_bytes())
            .unwrap_or_else(|error| panic!("overwrite anchored write: {error:?}"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "second");
        let canonical = fs::canonicalize(&path).unwrap();
        assert_eq!(read_file(&canonical).unwrap(), b"second");
        let metadata = file_metadata(&canonical).unwrap();
        assert_eq!(metadata.len(), 6);
        check_read(&roots, &dir.join("note.md"))
            .unwrap_or_else(|error| panic!("check_read after anchored rename: {error}"));
    }

    #[test]
    fn anchored_write_creates_and_replaces_nested_unicode_targets() {
        let root = tempfile::tempdir().unwrap();
        let real_root = fs::canonicalize(root.path()).unwrap();
        let target = real_root.join(".aurafolio").join("新目录").join("笔记.md");
        replace_file(&target, "第一版\r\n".as_bytes()).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "第一版\r\n");
        replace_file(&target, "第二版\n".as_bytes()).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "第二版\n");
        assert_eq!(read_file(&target).unwrap(), "第二版\n".as_bytes());
        assert_eq!(
            file_metadata(&target).unwrap().len(),
            "第二版\n".len() as u64
        );
        assert!(temp_names(target.parent().unwrap()).is_empty());
    }

    #[test]
    fn anchored_write_accepts_permitted_one_unit_asset_basenames() {
        let root = tempfile::tempdir().unwrap();
        let real_root = fs::canonicalize(root.path()).unwrap();
        let assets = real_root.join(".aurafolio").join("assets");
        // The assets directory itself is also missing at the first call.
        fs::create_dir(real_root.join(".aurafolio")).unwrap();
        let roots = vec![real_root.clone()];
        // The sidecar policy permits arbitrary asset basenames. These are one
        // (or two UTF-16 code units for the BMP and surrogate-pair neighbors),
        // so the shortest previously supplied fewer bytes than the fixed
        // FileRenameInformation structural minimum.
        for name in ["a", "文", "-", "ab", "字", "笔记", "😀", "𠀀"] {
            let allowed = check_memory_write(&roots, &assets.join(name)).unwrap();
            replace_file(&allowed, b"short-asset").unwrap_or_else(|error| {
                panic!("short asset basename {name:?} must be writable: {error}")
            });
            assert_eq!(fs::read(&allowed).unwrap(), b"short-asset");
            assert_eq!(read_file(&allowed).unwrap(), b"short-asset");
            replace_file(&allowed, b"replacement").unwrap_or_else(|error| {
                panic!("short asset basename {name:?} must be replaceable: {error}")
            });
            assert_eq!(fs::read(&allowed).unwrap(), b"replacement");
            assert_eq!(file_metadata(&allowed).unwrap().len(), 11);
        }
        assert!(temp_names(&assets).is_empty(), "{:?}", temp_names(&assets));
    }

    #[test]
    fn rename_fallback_status_classifier_is_narrow() {
        use windows_sys::Win32::Foundation::{
            STATUS_ACCESS_DENIED, STATUS_DIRECTORY_NOT_EMPTY, STATUS_DISK_FULL,
            STATUS_INVALID_DEVICE_REQUEST, STATUS_INVALID_INFO_CLASS, STATUS_INVALID_PARAMETER,
            STATUS_NOT_SUPPORTED, STATUS_OBJECT_NAME_COLLISION, STATUS_SHARING_VIOLATION,
            STATUS_VOLUME_NOT_UPGRADED,
        };
        for unsupported in [
            STATUS_INVALID_PARAMETER,
            STATUS_INVALID_INFO_CLASS,
            STATUS_NOT_SUPPORTED,
            STATUS_VOLUME_NOT_UPGRADED,
            STATUS_INVALID_DEVICE_REQUEST,
        ] {
            assert!(
                platform::should_try_plain_rename(unsupported),
                "{unsupported:#x}"
            );
        }
        for genuine_failure in [
            STATUS_ACCESS_DENIED,
            STATUS_OBJECT_NAME_COLLISION,
            STATUS_SHARING_VIOLATION,
            STATUS_DISK_FULL,
            STATUS_DIRECTORY_NOT_EMPTY,
            0,
        ] {
            assert!(
                !platform::should_try_plain_rename(genuine_failure),
                "{genuine_failure:#x}"
            );
        }
    }

    #[test]
    fn simulated_unsupported_ex_statuses_drive_the_real_plain_rename_fallback() {
        use windows_sys::Win32::Foundation::{
            STATUS_INVALID_DEVICE_REQUEST, STATUS_INVALID_INFO_CLASS, STATUS_INVALID_PARAMETER,
            STATUS_NOT_SUPPORTED, STATUS_VOLUME_NOT_UPGRADED,
        };
        let root = tempfile::tempdir().unwrap();
        let real_root = fs::canonicalize(root.path()).unwrap();
        let assets = real_root.join(".aurafolio").join("assets");
        fs::create_dir_all(&assets).unwrap();
        let target = assets.join("x");
        fs::write(&target, b"original").unwrap();
        let roots = vec![real_root];
        let allowed = check_memory_write(&roots, &target).unwrap();
        let statuses = [
            STATUS_INVALID_PARAMETER,
            STATUS_INVALID_INFO_CLASS,
            STATUS_NOT_SUPPORTED,
            STATUS_VOLUME_NOT_UPGRADED,
            STATUS_INVALID_DEVICE_REQUEST,
        ];
        for (index, simulated) in statuses.into_iter().enumerate() {
            let bytes = format!("plain-relative-fallback-{index}");
            platform::anchored_replace_with_simulated_ex_status_for_test(
                &allowed,
                bytes.as_bytes(),
                simulated,
            )
            .unwrap_or_else(|error| panic!("plain fallback for {simulated:#x}: {error}"));
            assert_eq!(fs::read(&allowed).unwrap(), bytes.as_bytes());
            assert_eq!(file_metadata(&allowed).unwrap().len(), bytes.len() as u64);
        }
        assert!(temp_names(&assets).is_empty(), "{:?}", temp_names(&assets));
    }

    #[test]
    fn deleting_without_delete_access_is_reported_and_keeps_the_file() {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("held.temp");
        fs::write(&target, b"must remain while held").unwrap();
        // FileDispositionInfo requires DELETE access on the subject handle.
        // This read-only handle is refused by the kernel, so this checks that
        // mark_delete reports a real BOOL=false rather than discarding it.
        let reader = fs::File::open(&target).unwrap();
        let error = platform::mark_delete(&reader).unwrap_err();
        assert_eq!(error.raw_os_error(), Some(5), "{error}"); // ERROR_ACCESS_DENIED
        assert_eq!(fs::read(&target).unwrap(), b"must remain while held");
        drop(reader);
        fs::remove_file(&target).unwrap();
    }

    #[test]
    fn another_holder_keeps_a_disposed_object_alive_until_last_close() {
        use std::io::Read as _;
        use std::os::windows::ffi::OsStrExt;
        use std::os::windows::io::FromRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, DELETE, FILE_ATTRIBUTE_NORMAL, FILE_GENERIC_READ, FILE_GENERIC_WRITE,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, SYNCHRONIZE,
        };
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("pending.temp");
        let original = b"must remain while another holder exists";
        fs::write(&target, original).unwrap();
        let wide: Vec<u16> = target
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let raw = unsafe {
            CreateFileW(
                wide.as_ptr(),
                FILE_GENERIC_READ | FILE_GENERIC_WRITE | DELETE | SYNCHRONIZE,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                std::ptr::null_mut(),
            )
        };
        assert_ne!(raw, windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE);
        let primary = unsafe { fs::File::from_raw_handle(raw) };
        let blocker_raw = unsafe {
            CreateFileW(
                wide.as_ptr(),
                FILE_GENERIC_READ,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                std::ptr::null_mut(),
            )
        };
        assert_ne!(
            blocker_raw,
            windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE,
            "{}",
            std::io::Error::last_os_error()
        );
        let blocker = unsafe { fs::File::from_raw_handle(blocker_raw) };
        let mut blocker = blocker;
        platform::mark_delete(&primary).expect("DELETE-capable primary can be disposed");
        drop(primary);
        // Disposition succeeded, but it means delete-on-last-close. The other
        // holder still owns the object and a new open cannot bypass deletion.
        assert!(fs::File::open(&target).is_err());
        let mut observed = Vec::new();
        blocker.read_to_end(&mut observed).unwrap();
        assert_eq!(observed, original);
        drop(blocker);
        assert_eq!(
            fs::symlink_metadata(&target).unwrap_err().kind(),
            std::io::ErrorKind::NotFound
        );
    }

    #[test]
    fn cleanup_refusal_is_surfaced_without_replacing_the_original_error_kind() {
        let unchanged = platform::cleanup_error(
            std::io::Error::new(std::io::ErrorKind::WriteZero, "original failure"),
            Ok(()),
            "temporary cleanup",
        );
        assert_eq!(unchanged.kind(), std::io::ErrorKind::WriteZero);
        assert_eq!(unchanged.to_string(), "original failure");

        let combined = platform::cleanup_error(
            std::io::Error::new(std::io::ErrorKind::WriteZero, "original failure"),
            Err(std::io::Error::from_raw_os_error(5)),
            "temporary cleanup",
        );
        assert_eq!(combined.kind(), std::io::ErrorKind::WriteZero);
        let message = combined.to_string();
        assert!(message.contains("original failure"), "{message}");
        assert!(
            message.contains("temporary cleanup also failed"),
            "{message}"
        );
        assert!(message.contains("os error 5"), "{message}");
    }

    #[test]
    fn failed_rename_removes_its_handle_relative_temporary() {
        let root = tempfile::tempdir().unwrap();
        let real_root = fs::canonicalize(root.path()).unwrap();
        let sidecar = real_root.join(".aurafolio");
        fs::create_dir(&sidecar).unwrap();
        // Replacing a directory with a file must fail. The temp file has
        // already been written and flushed at that point, so this exercises
        // handle-based cleanup rather than a failure before temp creation.
        let directory_target = sidecar.join("cannot-replace-directory.md");
        fs::create_dir(&directory_target).unwrap();
        let error = replace_file(&directory_target, b"must not land").unwrap_err();
        assert!(
            error.to_string().contains("rename temp"),
            "expected rename-stage failure, got: {error}"
        );
        assert!(directory_target.is_dir());
        assert!(
            temp_names(&sidecar).is_empty(),
            "{:?}",
            temp_names(&sidecar)
        );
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
        let sidecar = root.path().join(".aurafolio");
        fs::create_dir(&sidecar).unwrap();
        let inside_note = sidecar.join("note.txt");
        fs::write(&inside_note, b"inside-original").unwrap();
        let roots = vec![root.path().to_path_buf()];
        let allowed = check_open(&roots, inside_note.to_str().unwrap()).unwrap();

        let outside_note = outside.path().join("note.txt");
        fs::write(&outside_note, b"outside-secret-material").unwrap();
        let held = root.path().join("held-original");
        fs::rename(&sidecar, &held).unwrap();
        let _junction = make_junction(&sidecar, outside.path());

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
        let sidecar = root.path().join(".aurafolio");
        fs::create_dir(&sidecar).unwrap();
        let inside_note = sidecar.join("note.md");
        fs::write(&inside_note, b"inside-original").unwrap();
        let roots = vec![root.path().to_path_buf()];

        // This is the path the old bridge would read/stat after check_read.
        let allowed = check_read(&roots, &inside_note).unwrap();

        let outside_note = outside.path().join("note.md");
        fs::write(&outside_note, b"outside-secret-material").unwrap();
        let held = root.path().join("held-original");
        fs::rename(&sidecar, &held).unwrap();
        let _junction = make_junction(&sidecar, outside.path());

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

    #[test]
    fn stale_write_authorization_cannot_replace_through_a_reversed_junction() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let sidecar = root.path().join(".aurafolio");
        fs::create_dir(&sidecar).unwrap();
        fs::write(sidecar.join("normal.md"), b"normal-stays").unwrap();
        let roots = vec![root.path().to_path_buf()];
        let requested = sidecar.join("note.md");
        let allowed = check_memory_write(&roots, &requested).unwrap();

        let held = root.path().join("held-original");
        fs::rename(&sidecar, &held).unwrap();
        let _junction = make_junction(&sidecar, outside.path());

        // Counterfactual: pass the unchanged, once-validated path to the
        // former path-based store helper. It creates and replaces the target
        // in the outside directory by following the junction.
        crate::store::replace_bytes_atomic(&allowed, b"legacy-path-escaped").unwrap();
        let outside_note = outside.path().join("note.md");
        assert_eq!(fs::read(&outside_note).unwrap(), b"legacy-path-escaped");

        // The new tail rejects the swapped parent before creating a temp file.
        let error = replace_file(&allowed, b"anchored-attempt").unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::PermissionDenied);
        assert!(error.to_string().contains("anchored write open parent"));
        assert_eq!(fs::read(&outside_note).unwrap(), b"legacy-path-escaped");
        assert!(temp_names(outside.path()).is_empty());
        assert_eq!(fs::read(held.join("normal.md")).unwrap(), b"normal-stays");
        assert!(!held.join("note.md").exists());
    }

    #[test]
    fn missing_parent_creation_rejects_a_racing_junction_before_writing() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let real_root = fs::canonicalize(root.path()).unwrap();
        let target = real_root.join(".aurafolio").join("nested").join("note.md");
        fs::create_dir(outside.path().join("nested")).unwrap();
        // The junction occupies the first missing component after validation.
        let _junction = make_junction(&real_root.join(".aurafolio"), outside.path());

        let error = replace_file(&target, b"must-not-escape").unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::PermissionDenied);
        assert!(error.to_string().contains("validated canonical path"));
        assert!(!outside.path().join("nested").join("note.md").exists());
        assert!(temp_names(&outside.path().join("nested")).is_empty());
    }

    #[test]
    fn failed_write_rolls_back_nested_directories_created_by_the_call() {
        let root = tempfile::tempdir().unwrap();
        let real_root = fs::canonicalize(root.path()).unwrap();
        let sidecar = real_root.join(".aurafolio");
        fs::create_dir(&sidecar).unwrap();
        let target = sidecar
            .join("new")
            .join("deeper")
            .join("deepest")
            .join("note.md");
        let error = platform::anchored_replace_with_simulated_ex_status_for_test(
            &target,
            b"must-not-land",
            windows_sys::Win32::Foundation::STATUS_ACCESS_DENIED,
        )
        .unwrap_err();
        let message = error.to_string();
        assert!(message.contains("anchored write rename temp"), "{message}");
        assert!(!message.contains("also failed"), "{message}");
        assert!(!target.exists());
        assert!(!sidecar.join("new").exists());
        assert!(
            fs::read_dir(&sidecar).unwrap().next().is_none(),
            "the call's newly created nested directories should all be gone"
        );

        // Rollback leaves the pinned ancestor usable for a later real write.
        replace_file(&target, b"retry-landed").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"retry-landed");
        assert!(sidecar.join("new").join("deeper").join("deepest").is_dir());
    }

    #[test]
    fn failed_write_preserves_preexisting_ancestors_and_their_contents() {
        let root = tempfile::tempdir().unwrap();
        let real_root = fs::canonicalize(root.path()).unwrap();
        let existing = real_root.join(".aurafolio").join("existing");
        fs::create_dir_all(existing.join("kept-empty")).unwrap();
        fs::write(existing.join("sentinel.txt"), b"keep-this").unwrap();
        let target = existing.join("new").join("leaf").join("note.md");
        let error = platform::anchored_replace_with_simulated_ex_status_for_test(
            &target,
            b"must-not-land",
            windows_sys::Win32::Foundation::STATUS_ACCESS_DENIED,
        )
        .unwrap_err();
        let message = error.to_string();
        assert!(message.contains("anchored write rename temp"), "{message}");
        assert!(!message.contains("also failed"), "{message}");
        assert!(!existing.join("new").exists());
        assert!(existing.join("kept-empty").is_dir());
        assert_eq!(
            fs::read(existing.join("sentinel.txt")).unwrap(),
            b"keep-this"
        );
        let mut names: Vec<_> = fs::read_dir(&existing)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        names.sort();
        assert_eq!(names, ["kept-empty", "sentinel.txt"]);
    }
}
