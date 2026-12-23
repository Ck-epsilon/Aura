//! Per-user Windows startup registration for an installed Folio.
//!
//! The registry is the source of truth for whether startup is armed. A
//! preference file is useful for remembering a close action, but it cannot
//! make Windows launch anything; reporting the preference as success after a
//! failed registry write would be a lie. Portable builds are never registered
//! because their executable path is not a stable installation location.

use std::path::Path;

pub(crate) const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const STARTUP_APPROVED_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
pub(crate) const RUN_VALUE: &str = "Folio Desktop";

pub(crate) fn available() -> bool {
    cfg!(windows) && crate::updater::is_installed()
}

/// Startup state as observed outside Folio: both the value and the executable
/// it launches must match this installation. Windows Settings and Task Manager
/// can keep the Run value while recording a separate approval flag that stops
/// it launching, so an odd flag byte (the known 0x03 disabled state) is not
/// reported as enabled. A stale value from a moved build is not enabled either.
pub(crate) fn is_enabled(exe: &Path) -> bool {
    #[cfg(windows)]
    {
        let Some(command) = startup_command(exe) else {
            return false;
        };
        if !read_hkcu_run_value(RUN_KEY, RUN_VALUE)
            .is_some_and(|stored| eq_ignore_ascii_case(&stored, &command))
        {
            return false;
        }
        match registry::read_binary(STARTUP_APPROVED_KEY, RUN_VALUE) {
            Ok(approval) => startup_approval_allows(approval.as_deref()),
            Err(_) => false,
        }
    }
    #[cfg(not(windows))]
    {
        let _ = exe;
        false
    }
}

/// Changes the operating system setting. The caller updates its visible
/// check mark only after this returns `Ok`.
pub(crate) fn set_enabled(exe: &Path, enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let command = if enabled {
            Some(startup_command(exe).ok_or_else(|| "无法读取当前程序路径".to_string())?)
        } else {
            None
        };
        write_hkcu_run_value(RUN_KEY, RUN_VALUE, command.as_deref())?;
        if enabled {
            // Merely recreating the Run value does not re-enable an entry that
            // Task Manager disabled. Removing our approval record lets Windows
            // apply its default enabled state to the new value.
            registry::write(STARTUP_APPROVED_KEY, RUN_VALUE, None).map_err(|error| {
                format!("启动项已写入，但未能清除 Windows 的启动禁用记录：{error}")
            })?;
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (exe, enabled);
        Err("开机启动目前仅支持 Windows 安装版".to_string())
    }
}

/// Quotes the executable path and removes the extended-length prefix that
/// `current_exe()` may return. The Run key stores a normal Win32 command line.
pub(crate) fn startup_command(exe: &Path) -> Option<Vec<u16>> {
    let mut units: Vec<u16> = exe.as_os_str().encode_wide().collect();
    const VERBATIM: [u16; 4] = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
    if units.starts_with(&VERBATIM) {
        units.drain(..4);
        const UNC: [u16; 4] = [b'U' as u16, b'N' as u16, b'C' as u16, b'\\' as u16];
        if units.starts_with(&UNC) {
            units.splice(..4, [b'\\' as u16, b'\\' as u16]);
        }
    }
    if units.is_empty() {
        return None;
    }
    let mut command = Vec::with_capacity(units.len() + 2);
    command.push(b'"' as u16);
    command.extend(units);
    command.push(b'"' as u16);
    Some(command)
}

/// `StartupApproved\Run` uses an undocumented 12-byte record whose low bit in
/// the first byte is the disable flag: even (commonly 0x02/0x06) allowed, odd
/// (commonly 0x03) disabled. Absence means allowed; empty/unreadable records
/// stay conservatively off.
fn startup_approval_allows(record: Option<&[u8]>) -> bool {
    match record {
        None => true,
        Some(bytes) => bytes.first().is_some_and(|byte| byte & 1 == 0),
    }
}

fn eq_ignore_ascii_case(left: &[u16], right: &[u16]) -> bool {
    left.len() == right.len()
        && left.iter().zip(right).all(|(a, b)| {
            let a = if (b'A' as u16..=b'Z' as u16).contains(a) {
                a + 32
            } else {
                *a
            };
            let b = if (b'A' as u16..=b'Z' as u16).contains(b) {
                b + 32
            } else {
                *b
            };
            a == b
        })
}

#[cfg(windows)]
mod registry {
    use std::ptr;
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_INVALID_DATA, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW,
        RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE, REG_BINARY,
        REG_OPTION_NON_VOLATILE, REG_SZ,
    };

    struct Key(HKEY);

    impl Drop for Key {
        fn drop(&mut self) {
            // SAFETY: `self.0` was returned by a successful RegOpen/Create.
            unsafe {
                RegCloseKey(self.0);
            }
        }
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn open(subkey: &str, access: u32) -> Result<Key, u32> {
        let name = wide(subkey);
        let mut handle = ptr::null_mut();
        // SAFETY: all pointers refer to live locals; `name` is NUL terminated.
        let status =
            unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, name.as_ptr(), 0, access, &mut handle) };
        if status == ERROR_SUCCESS {
            Ok(Key(handle))
        } else {
            Err(status)
        }
    }

    /// Reads one string value. `None` covers missing, non-string, and
    /// unreadable values; callers only need to know it is not the live entry.
    pub(super) fn read(subkey: &str, value_name: &str) -> Option<Vec<u16>> {
        let key = open(subkey, KEY_QUERY_VALUE).ok()?;
        let name = wide(value_name);
        let mut kind = 0u32;
        let mut bytes = 0u32;
        // SAFETY: querying the size with a null data pointer is documented.
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                name.as_ptr(),
                ptr::null(),
                &mut kind,
                ptr::null_mut(),
                &mut bytes,
            )
        };
        if status != ERROR_SUCCESS || kind != REG_SZ || bytes == 0 || bytes % 2 != 0 {
            return None;
        }
        let mut data = vec![0u16; (bytes / 2) as usize];
        // SAFETY: `data` is writable for exactly `bytes` bytes and the key is live.
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                name.as_ptr(),
                ptr::null(),
                &mut kind,
                data.as_mut_ptr().cast::<u8>(),
                &mut bytes,
            )
        };
        if status != ERROR_SUCCESS || kind != REG_SZ {
            return None;
        }
        data.truncate((bytes / 2) as usize);
        while data.last() == Some(&0) {
            data.pop();
        }
        Some(data)
    }

    /// Read an approval record without interpreting its version or timestamp.
    /// A missing key/value means Windows has no override. Other access or
    /// format errors are returned so the caller can stay conservatively off.
    pub(super) fn read_binary(subkey: &str, value_name: &str) -> Result<Option<Vec<u8>>, u32> {
        let key = match open(subkey, KEY_QUERY_VALUE) {
            Ok(key) => key,
            Err(ERROR_FILE_NOT_FOUND) => return Ok(None),
            Err(status) => return Err(status),
        };
        let name = wide(value_name);
        let mut kind = 0u32;
        let mut bytes = 0u32;
        // SAFETY: querying the size with a null data pointer is documented.
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                name.as_ptr(),
                ptr::null(),
                &mut kind,
                ptr::null_mut(),
                &mut bytes,
            )
        };
        if status == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if status != ERROR_SUCCESS || kind != REG_BINARY {
            return Err(if status == ERROR_SUCCESS {
                ERROR_INVALID_DATA
            } else {
                status
            });
        }
        if bytes == 0 {
            return Ok(Some(Vec::new()));
        }
        let mut data = vec![0u8; bytes as usize];
        // SAFETY: `data` is writable for `bytes` bytes and the key is live.
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                name.as_ptr(),
                ptr::null(),
                &mut kind,
                data.as_mut_ptr(),
                &mut bytes,
            )
        };
        if status != ERROR_SUCCESS {
            return Err(status);
        }
        if kind != REG_BINARY {
            return Err(ERROR_INVALID_DATA);
        }
        data.truncate(bytes as usize);
        Ok(Some(data))
    }

    pub(super) fn write(
        subkey: &str,
        value_name: &str,
        command: Option<&[u16]>,
    ) -> Result<(), String> {
        let name = wide(subkey);
        if let Some(command) = command {
            let mut handle = ptr::null_mut();
            // SAFETY: pointers are valid for the call; the key is closed by Key.
            let status = unsafe {
                RegCreateKeyExW(
                    HKEY_CURRENT_USER,
                    name.as_ptr(),
                    0,
                    ptr::null(),
                    REG_OPTION_NON_VOLATILE,
                    KEY_SET_VALUE,
                    ptr::null(),
                    &mut handle,
                    ptr::null_mut(),
                )
            };
            if status != ERROR_SUCCESS {
                return Err(format!("无法打开开机启动注册表项（错误 {status}）"));
            }
            let key = Key(handle);
            let value_name = wide(value_name);
            // REG_SZ includes the terminating NUL in its byte length.
            let mut data: Vec<u16> = command.to_vec();
            data.push(0);
            // SAFETY: `data` is a properly aligned, NUL-terminated UTF-16 string.
            let status = unsafe {
                RegSetValueExW(
                    key.0,
                    value_name.as_ptr(),
                    0,
                    REG_SZ,
                    data.as_ptr().cast::<u8>(),
                    (data.len() * 2) as u32,
                )
            };
            if status == ERROR_SUCCESS {
                Ok(())
            } else {
                Err(format!("无法写入开机启动设置（错误 {status}）"))
            }
        } else {
            let key = match open(subkey, KEY_SET_VALUE) {
                Ok(key) => key,
                Err(status) if status == ERROR_FILE_NOT_FOUND => return Ok(()),
                Err(status) => return Err(format!("无法打开开机启动注册表项（错误 {status}）")),
            };
            let value_name = wide(value_name);
            // SAFETY: the key is live and the name is NUL terminated.
            let status = unsafe { RegDeleteValueW(key.0, value_name.as_ptr()) };
            if status == ERROR_SUCCESS || status == ERROR_FILE_NOT_FOUND {
                Ok(())
            } else {
                Err(format!("无法关闭开机启动（错误 {status}）"))
            }
        }
    }
}

#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;
#[cfg(windows)]
fn read_hkcu_run_value(subkey: &str, value_name: &str) -> Option<Vec<u16>> {
    registry::read(subkey, value_name)
}
#[cfg(windows)]
fn write_hkcu_run_value(
    subkey: &str,
    value_name: &str,
    command: Option<&[u16]>,
) -> Result<(), String> {
    registry::write(subkey, value_name, command)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_command_quotes_paths_and_strips_extended_prefixes() {
        let normal = Path::new(r"C:\Program Files\Folio\folio.exe");
        assert_eq!(
            String::from_utf16(&startup_command(normal).unwrap()).unwrap(),
            r#""C:\Program Files\Folio\folio.exe""#
        );
        let extended = Path::new(r"\\?\C:\Users\Lin\AppData\Local\Folio\folio.exe");
        assert_eq!(
            String::from_utf16(&startup_command(extended).unwrap()).unwrap(),
            r#""C:\Users\Lin\AppData\Local\Folio\folio.exe""#
        );
        let unc = Path::new(r"\\?\UNC\server\share\folio.exe");
        assert_eq!(
            String::from_utf16(&startup_command(unc).unwrap()).unwrap(),
            r#""\\server\share\folio.exe""#
        );
    }

    #[test]
    fn command_comparison_is_case_insensitive_but_not_prefix_based() {
        let a: Vec<u16> = "exe".encode_utf16().collect();
        let b: Vec<u16> = "EXE".encode_utf16().collect();
        let c: Vec<u16> = "exe-other".encode_utf16().collect();
        assert!(eq_ignore_ascii_case(&a, &b));
        assert!(!eq_ignore_ascii_case(&a, &c));
    }

    #[test]
    fn startup_approval_flags_disable_known_and_unreadable_records() {
        assert!(startup_approval_allows(None));
        assert!(startup_approval_allows(Some(&[0x00])));
        assert!(startup_approval_allows(Some(&[
            0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
        ])));
        assert!(startup_approval_allows(Some(&[
            0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
        ])));
        assert!(!startup_approval_allows(Some(&[0x01])));
        assert!(!startup_approval_allows(Some(&[
            0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
        ])));
        assert!(!startup_approval_allows(Some(&[0x07])));
        assert!(!startup_approval_allows(Some(&[])));
    }

    #[cfg(windows)]
    #[ignore = "writes a temporary key; run outside the low-integrity workspace build"]
    #[test]
    fn registry_round_trip_only_touches_a_unique_test_key() {
        // Create a unique top-level Software key because RegCreateKeyExW only
        // creates its final component. Cleanup is scoped to this exact key.
        let subkey = format!(r"Software\AuraFolioTest-{}", std::process::id());
        let name: Vec<u16> = r"C:\Folio Test\folio.exe".encode_utf16().collect();
        registry::write(&subkey, "Startup", Some(&name)).unwrap();
        assert_eq!(registry::read(&subkey, "Startup"), Some(name.clone()));
        registry::write(&subkey, "Startup", None).unwrap();
        assert_eq!(registry::read(&subkey, "Startup"), None);
        // Idempotent removal is success, not a spurious error.
        registry::write(&subkey, "Startup", None).unwrap();
        let parent = wide_parent(&subkey);
        // SAFETY: this is our own unique, now-empty test key. Never delete a
        // shared application key that other tests or installations may own.
        let delete_status = unsafe {
            windows_sys::Win32::System::Registry::RegDeleteTreeW(
                windows_sys::Win32::System::Registry::HKEY_CURRENT_USER,
                parent.as_ptr(),
            )
        };
        assert_eq!(delete_status, windows_sys::Win32::Foundation::ERROR_SUCCESS);
    }

    #[cfg(windows)]
    fn wide_parent(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }
}
