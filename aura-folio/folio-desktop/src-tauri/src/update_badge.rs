//! Persistent "update available" marker and the three Windows icon surfaces.
//!
//! A check is still exclusively user initiated. Once it finds a newer signed
//! version, that target is remembered so the tray icon, the main window's
//! taskbar icon and desktop or pinned-taskbar shortcuts (through a badged ICO)
//! keep the dot after a restart. The next version or an up-to-date check
//! clears it.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use semver::Version;
use serde::Deserialize;
use tauri::image::Image;
use tauri::{AppHandle, Manager};

const STATE_FILE: &str = "update-badge.json";
const BADGE_ICON_FILE: &str = "update-badge.ico";
const BADGE_ICON: &[u8] = include_bytes!("../icons/folio-update-badge.ico");
const TRAY_ID: &str = "folio";
const DOT_FILL: [f32; 3] = [255.0, 59.0, 48.0];
const DOT_RING: [f32; 3] = [255.0, 250.0, 240.0];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredBadge {
    available_version: Option<String>,
}

/// The in-memory truth plus the tiny durable target version. Icon failures are
/// logged but never block the updater: the update window remains authoritative.
pub(crate) struct UpdateBadge {
    state_path: PathBuf,
    icon_path: PathBuf,
    current: Version,
    enabled: bool,
    pending: Mutex<Option<String>>,
    // Tauri's window.set_icon only sets ICON_SMALL on Windows. Keep the
    // separately installed ICON_BIG handle (and the window's previous one)
    // alive until the badge is cleared or this state is dropped.
    taskbar_icon: Mutex<TaskbarIconState>,
}

#[derive(Default)]
struct TaskbarIconState {
    original: isize,
    owned: Option<usize>,
}

#[cfg(windows)]
impl Drop for TaskbarIconState {
    fn drop(&mut self) {
        if let Some(owned) = self.owned.take() {
            unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::DestroyIcon(
                    owned as windows_sys::Win32::UI::WindowsAndMessaging::HICON,
                );
            }
        }
    }
}

impl UpdateBadge {
    pub(crate) fn load(app_data: &Path, current: &str, enabled: bool) -> Self {
        let current = Version::parse(current).expect("CARGO_PKG_VERSION must be semantic");
        let state_path = app_data.join(STATE_FILE);
        let icon_path = app_data.join(BADGE_ICON_FILE);
        let pending = if enabled {
            read_available(&state_path, &current)
        } else {
            clear_state_files(&state_path).ok();
            None
        };
        if let Some(target) = pending.as_deref() {
            crate::log(&format!(
                "update badge: restored update v{target} available (running v{current})"
            ));
        }
        Self {
            state_path,
            icon_path,
            current,
            enabled,
            pending: Mutex::new(pending),
            taskbar_icon: Mutex::new(TaskbarIconState::default()),
        }
    }

    pub(crate) fn has_available(&self) -> bool {
        self.lock().is_some()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<String>> {
        self.pending
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    /// Only a semver target newer than this binary is allowed to light the
    /// marker. Persisting before repainting means a quick close still restores
    /// the right icon state on the next start.
    fn remember(&self, target: &str) -> bool {
        if !self.enabled {
            return false;
        }
        let Ok(version) = Version::parse(target) else {
            crate::log(&format!(
                "update badge: ignored invalid target version {target}"
            ));
            return self.has_available();
        };
        if version <= self.current {
            crate::log(&format!(
                "update badge: ignored non-newer target v{target} (running v{})",
                self.current
            ));
            return self.has_available();
        }
        let changed = {
            let mut pending = self.lock();
            let changed = pending.as_deref() != Some(target);
            *pending = Some(target.to_string());
            changed
        };
        let value = serde_json::json!({ "availableVersion": target });
        if let Err(error) = crate::store::write_json_atomic(&self.state_path, &value) {
            crate::log(&format!(
                "update badge: could not persist available v{target}: {error}"
            ));
        }
        if changed {
            crate::log(&format!("update badge: update v{target} available"));
        }
        true
    }

    fn clear_pending(&self, reason: &str) {
        if !self.has_available() {
            if let Err(error) = clear_state_files(&self.state_path) {
                crate::log(&format!(
                    "update badge: could not remove saved availability: {error}"
                ));
            }
            return;
        }
        if let Err(error) = self.persist_cleared() {
            crate::log(&format!(
                "update badge: could not remove saved availability: {error}"
            ));
            return;
        }
        let was_set = self.lock().take().is_some();
        if was_set {
            crate::log(&format!("update badge: cleared ({reason})"));
        }
    }

    fn persist_cleared(&self) -> Result<(), String> {
        match write_cleared_marker(&self.state_path) {
            Ok(()) => {
                // The marker is already durable; a leftover backup cannot
                // override it and will be cleaned up now or on the next load.
                if let Err(error) = clear_state_files(&self.state_path) {
                    crate::log(&format!(
                        "update badge: cleared marker kept after cleanup failed: {error}"
                    ));
                }
                Ok(())
            }
            Err(write_error) => match clear_state_files(&self.state_path) {
                Ok(()) => Ok(()),
                Err(remove_error) => Err(format!(
                    "write cleared marker: {write_error}; remove state files: {remove_error}"
                )),
            },
        }
    }
}

fn backup_state_path(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("update-badge.json");
    path.with_file_name(format!(".{name}.bak"))
}

fn write_cleared_marker(path: &Path) -> std::io::Result<()> {
    crate::store::write_json_atomic(path, &serde_json::json!({ "availableVersion": null }))
}

fn clear_state_files(path: &Path) -> std::io::Result<()> {
    // Remove the fallback first. If a crash or a sharing violation leaves only
    // one name behind, it must be the cleared primary, never the stale backup.
    for candidate in [backup_state_path(path), path.to_path_buf()] {
        match fs::remove_file(&candidate) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

fn read_available(path: &Path, current: &Version) -> Option<String> {
    let existed = path.exists() || backup_state_path(path).exists();
    let Some(value) = crate::store::read_json(path) else {
        if existed {
            crate::log("update badge: saved availability unreadable; cleared");
            if let Err(error) = clear_state_files(path) {
                crate::log(&format!(
                    "update badge: could not clear unreadable availability: {error}"
                ));
            }
        }
        return None;
    };
    let Ok(stored) = serde_json::from_value::<StoredBadge>(value) else {
        crate::log("update badge: saved availability malformed; cleared");
        let _ = clear_state_files(path);
        return None;
    };
    let Some(available_version) = stored.available_version else {
        // A successful clear writes this tombstone before deleting either
        // file. Finish a cleanup that was interrupted without ever consulting
        // the old backup that write_json_atomic left beside it.
        if let Err(error) = clear_state_files(path) {
            crate::log(&format!(
                "update badge: could not finish clearing saved availability: {error}"
            ));
        }
        return None;
    };
    let Ok(target) = Version::parse(&available_version) else {
        crate::log("update badge: saved target version invalid; cleared");
        let _ = clear_state_files(path);
        return None;
    };
    if target > *current {
        return Some(available_version);
    }
    crate::log(&format!(
        "update badge: cleared after reaching v{current} (target v{target})"
    ));
    if let Err(error) = clear_state_files(path) {
        crate::log(&format!(
            "update badge: could not remove completed availability: {error}"
        ));
    }
    None
}

fn ensure_badge_icon(path: &Path) -> std::io::Result<()> {
    if fs::read(path).ok().as_deref() == Some(BADGE_ICON) {
        return Ok(());
    }
    fs::write(path, BADGE_ICON)
}

pub(crate) fn set_available(app: &AppHandle, target: &str) {
    let badge = app.state::<UpdateBadge>();
    let _ = badge.remember(target);
    let active = badge.has_available();
    apply_icons(app, &badge, active);
}

pub(crate) fn clear(app: &AppHandle, reason: &str) {
    let badge = app.state::<UpdateBadge>();
    badge.clear_pending(reason);
    let active = badge.has_available();
    apply_icons(app, &badge, active);
}

/// Called after the tray and main window exist. It repaints the app-wide icons
/// and restores a shell shortcut if the previous process left it badged.
pub(crate) fn sync(app: &AppHandle) {
    let badge = app.state::<UpdateBadge>();
    let active = badge.has_available();
    apply_icons(app, &badge, active);
}

fn apply_icons(app: &AppHandle, badge: &UpdateBadge, active: bool) {
    if let Some(base) = app.default_window_icon() {
        let rgba = if active {
            add_update_dot(base.width(), base.height(), base.rgba())
        } else {
            base.rgba().to_vec()
        };
        let icon = Image::new_owned(rgba, base.width(), base.height());
        if let Some(window) = app.get_webview_window(crate::launcher::WINDOW) {
            if let Err(error) = window.set_icon(icon.clone()) {
                crate::log(&format!("update badge: could not set window icon: {error}"));
            }
            if let Err(error) =
                desktop::set_taskbar_icon(&window, &icon, active, &badge.taskbar_icon)
            {
                crate::log(&format!(
                    "update badge: could not set taskbar large icon: {error}"
                ));
            }
        } else {
            crate::log("update badge: main window missing; window icon not set");
        }
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            if let Err(error) = tray.set_icon(Some(icon)) {
                crate::log(&format!("update badge: could not set tray icon: {error}"));
            }
        } else {
            crate::log("update badge: tray missing; tray icon not set");
        }
    } else {
        crate::log("update badge: default window icon missing");
    }

    if active {
        if let Err(error) = ensure_badge_icon(&badge.icon_path) {
            crate::log(&format!(
                "update badge: could not write desktop badge icon: {error}"
            ));
            return;
        }
    }
    match desktop::update_shortcuts(&badge.icon_path, active) {
        Ok(0) => {}
        Ok(changed) => crate::log(&format!("update badge: shortcuts updated: {changed}")),
        Err(error) => crate::log(&format!("update badge: shortcut icons: {error}")),
    }
}

/// Draw the same top-right notification badge as the generated ICO. The
/// renderer works from Tauri's current system-size app icon instead of loading
/// an image decoder just for this overlay.
fn add_update_dot(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let mut output = rgba.to_vec();
    if width == 0 || height == 0 || rgba.len() != width as usize * height as usize * 4 {
        return output;
    }
    let size = width.min(height) as f32;
    let center_x = width as f32 * 0.84;
    let center_y = height as f32 * 0.16;
    let outer_radius = size * 0.135;
    let ring_width = (size * 0.027).max(0.75);
    let inner_radius = outer_radius - ring_width;
    let samples: u32 = if size <= 32.0 { 8 } else { 4 };
    let sample_count = (samples * samples) as f32;
    for y in 0..height {
        for x in 0..width {
            let pixel = (y as usize * width as usize + x as usize) * 4;
            let mut fill = 0u32;
            let mut ring = 0u32;
            for sy in 0..samples {
                for sx in 0..samples {
                    let dx = x as f32 + (sx as f32 + 0.5) / samples as f32 - center_x;
                    let dy = y as f32 + (sy as f32 + 0.5) / samples as f32 - center_y;
                    let distance = (dx * dx + dy * dy).sqrt();
                    if distance <= outer_radius {
                        if distance <= inner_radius {
                            fill += 1;
                        } else {
                            ring += 1;
                        }
                    }
                }
            }
            let covered = fill + ring;
            if covered == 0 {
                continue;
            }
            let alpha = covered as f32 / sample_count;
            let covered_f = covered as f32;
            let source_alpha = rgba[pixel + 3] as f32 / 255.0;
            let output_alpha = alpha + source_alpha * (1.0 - alpha);
            for channel in 0..3 {
                let overlay =
                    (DOT_FILL[channel] * fill as f32 + DOT_RING[channel] * ring as f32) / covered_f;
                let underneath = rgba[pixel + channel] as f32;
                // The application icon is straight-alpha PNG data. Composite
                // premultiplied values, then divide by the resulting alpha so
                // a translucent edge keeps the badge's vivid color instead of
                // turning dark (especially where the source pixel is clear).
                output[pixel + channel] =
                    ((overlay * alpha + underneath * source_alpha * (1.0 - alpha)) / output_alpha)
                        .round() as u8;
            }
            output[pixel + 3] = (255.0 * output_alpha).round() as u8;
        }
    }
    output
}

#[cfg(windows)]
mod desktop {
    use super::*;
    use std::ffi::{c_void, OsStr, OsString};
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    use windows::core::{Interface, PCWSTR};
    use windows::Win32::Storage::FileSystem::WIN32_FIND_DATAW;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED, STGM_READ,
    };
    use windows::Win32::UI::Shell::{
        IShellLinkW, SHChangeNotify, ShellLink, SHCNE_UPDATEITEM, SHCNF_FLAGS, SHCNF_FLUSH,
        SHCNF_PATHW,
    };
    use windows_sys::Win32::System::Com::CoTaskMemFree;
    use windows_sys::Win32::UI::Shell::{
        FOLDERID_Desktop, FOLDERID_UserPinned, SHGetKnownFolderPath,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateIcon, DestroyIcon, SendMessageW, HICON, ICON_BIG, WM_SETICON,
    };

    fn wide(text: &OsStr) -> Vec<u16> {
        text.encode_wide().chain(std::iter::once(0)).collect()
    }

    fn from_wide(buffer: &[u16]) -> OsString {
        let length = buffer
            .iter()
            .position(|unit| *unit == 0)
            .unwrap_or(buffer.len());
        OsString::from_wide(&buffer[..length])
    }

    struct Apartment {
        release: bool,
    }

    impl Apartment {
        fn enter() -> Self {
            let result = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
            let release = result.is_ok();
            if !release {
                // RPC_E_CHANGED_MODE still leaves COM usable in the caller's
                // existing apartment; do not balance someone else's init.
                crate::log(&format!("update badge: COM initialize warning: {result:?}"));
            }
            Self { release }
        }
    }

    impl Drop for Apartment {
        fn drop(&mut self) {
            if self.release {
                unsafe { CoUninitialize() };
            }
        }
    }

    fn taskbar_icon_bits(
        rgba: &[u8],
        width: u32,
        height: u32,
    ) -> Result<(Vec<u8>, Vec<u8>), String> {
        let pixels = (width as usize)
            .checked_mul(height as usize)
            .ok_or_else(|| "taskbar icon dimensions overflow".to_string())?;
        if width == 0 || height == 0 || pixels.checked_mul(4) != Some(rgba.len()) {
            return Err("taskbar icon pixels have an invalid size".into());
        }
        let row_bytes = (width as usize)
            .div_ceil(16)
            .checked_mul(2)
            .ok_or_else(|| "taskbar icon mask size overflow".to_string())?;
        let mask_bytes = row_bytes
            .checked_mul(height as usize)
            .ok_or_else(|| "taskbar icon mask size overflow".to_string())?;
        let mut xor = Vec::with_capacity(rgba.len());
        let mut and_mask = vec![0u8; mask_bytes];
        for (index, pixel) in rgba.chunks_exact(4).enumerate() {
            xor.extend_from_slice(&[pixel[2], pixel[1], pixel[0], pixel[3]]);
            // CreateIcon's AND mask is a 1-bpp, top-down monochrome bitmap:
            // bits are set only for fully transparent pixels and every row is
            // padded to a WORD boundary. Partial coverage must stay opaque so
            // the 32-bpp color bitmap's alpha channel renders the antialiasing.
            if pixel[3] == 0 {
                let x = index % width as usize;
                let y = index / width as usize;
                and_mask[y * row_bytes + x / 8] |= 0x80 >> (x % 8);
            }
        }
        Ok((xor, and_mask))
    }

    fn create_taskbar_hicon(rgba: &[u8], width: u32, height: u32) -> Result<HICON, String> {
        let (xor, and_mask) = taskbar_icon_bits(rgba, width, height)?;
        let width =
            i32::try_from(width).map_err(|_| "taskbar icon width is too large".to_string())?;
        let height =
            i32::try_from(height).map_err(|_| "taskbar icon height is too large".to_string())?;
        let icon = unsafe {
            CreateIcon(
                std::ptr::null_mut(),
                width,
                height,
                1,
                32,
                and_mask.as_ptr(),
                xor.as_ptr(),
            )
        };
        if icon.is_null() {
            return Err(format!("CreateIcon: {}", std::io::Error::last_os_error()));
        }
        Ok(icon)
    }

    fn apply_taskbar_icon(
        hwnd: windows_sys::Win32::Foundation::HWND,
        rgba: &[u8],
        width: u32,
        height: u32,
        active: bool,
        state: &mut TaskbarIconState,
    ) -> Result<(), String> {
        if active {
            if let Some(owned) = state.owned {
                unsafe {
                    SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, owned as isize);
                }
                return Ok(());
            }
            let icon = create_taskbar_hicon(rgba, width, height)?;
            let previous =
                unsafe { SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, icon as isize) };
            state.original = previous;
            state.owned = Some(icon as usize);
        } else if let Some(owned) = state.owned.take() {
            unsafe {
                SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, state.original as isize);
                DestroyIcon(owned as HICON);
            }
        }
        Ok(())
    }

    pub(super) fn set_taskbar_icon(
        window: &tauri::WebviewWindow,
        icon: &Image<'_>,
        active: bool,
        state: &Mutex<TaskbarIconState>,
    ) -> Result<(), String> {
        let hwnd = window
            .hwnd()
            .map_err(|error| format!("main window handle: {error}"))?;
        let mut state = state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        apply_taskbar_icon(
            hwnd.0 as windows_sys::Win32::Foundation::HWND,
            icon.rgba(),
            icon.width(),
            icon.height(),
            active,
            &mut state,
        )
    }

    fn known_folder(folder: &windows_sys::core::GUID) -> Result<PathBuf, String> {
        let mut raw: *mut u16 = std::ptr::null_mut();
        let result = unsafe { SHGetKnownFolderPath(folder, 0, std::ptr::null_mut(), &mut raw) };
        if result < 0 {
            return Err(format!(
                "SHGetKnownFolderPath failed: 0x{:08x}",
                result as u32
            ));
        }
        if raw.is_null() {
            return Err("SHGetKnownFolderPath returned no directory".into());
        }
        let length = (0..32768)
            .take_while(|index| unsafe { *raw.add(*index) } != 0)
            .count();
        let path = PathBuf::from(OsString::from_wide(unsafe {
            std::slice::from_raw_parts(raw, length)
        }));
        unsafe { CoTaskMemFree(raw.cast()) };
        Ok(path)
    }

    fn shortcuts_in(directory: &Path) -> std::io::Result<Vec<PathBuf>> {
        let mut shortcuts = fs::read_dir(directory)?
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                path.extension()
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("lnk"))
            })
            .collect::<Vec<_>>();
        shortcuts.sort();
        Ok(shortcuts)
    }

    fn normalized(path: &Path) -> String {
        if path.as_os_str().is_empty() {
            return String::new();
        }
        let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let text = resolved.to_string_lossy().replace('/', "\\");
        text.strip_prefix(r"\\?\").unwrap_or(&text).to_lowercase()
    }

    fn same_path(left: &Path, right: &Path) -> bool {
        let left = normalized(left);
        !left.is_empty() && left == normalized(right)
    }

    /// A default Folio shortcut stores an empty icon path (use the executable's
    /// resource) or the executable path itself. A custom icon is deliberately
    /// left alone, and our own temporary icon can always restore the default.
    fn desired_icon(
        icon_path: &Path,
        icon_index: i32,
        executable: &Path,
        badge_icon: &Path,
        active: bool,
    ) -> Option<(PathBuf, i32)> {
        if active {
            if icon_index == 0 && same_path(icon_path, badge_icon) {
                return None;
            }
            if icon_index == 0
                && (icon_path.as_os_str().is_empty() || same_path(icon_path, executable))
            {
                return Some((badge_icon.to_path_buf(), 0));
            }
            return None;
        }
        if icon_index == 0 && same_path(icon_path, badge_icon) {
            Some((executable.to_path_buf(), 0))
        } else {
            None
        }
    }

    fn read_icon(link: &IShellLinkW) -> Result<(PathBuf, i32), String> {
        let mut buffer = [0u16; 32768];
        let mut index = 0i32;
        unsafe { link.GetIconLocation(&mut buffer, &mut index) }
            .map_err(|error| format!("GetIconLocation: {error}"))?;
        Ok((PathBuf::from(from_wide(&buffer)), index))
    }

    fn read_target(link: &IShellLinkW) -> Result<PathBuf, String> {
        let mut buffer = [0u16; 32768];
        let mut find = unsafe { std::mem::zeroed::<WIN32_FIND_DATAW>() };
        // No SLGP_RAWPATH: expand environment-variable targets so an installed
        // or pinned shortcut still compares equal to the running executable.
        unsafe { link.GetPath(&mut buffer, &mut find, 0) }
            .map_err(|error| format!("GetPath: {error}"))?;
        Ok(PathBuf::from(from_wide(&buffer)))
    }

    fn open_link(path: &Path) -> Result<(IShellLinkW, IPersistFile, Vec<u16>), String> {
        let link: IShellLinkW = unsafe {
            CoCreateInstance(
                &ShellLink,
                None::<&windows::core::IUnknown>,
                CLSCTX_INPROC_SERVER,
            )
        }
        .map_err(|error| format!("CoCreateInstance: {error}"))?;
        let persist: IPersistFile = link
            .cast()
            .map_err(|error| format!("IPersistFile: {error}"))?;
        let path_wide = wide(path.as_os_str());
        unsafe { persist.Load(PCWSTR::from_raw(path_wide.as_ptr()), STGM_READ) }
            .map_err(|error| format!("Load: {error}"))?;
        Ok((link, persist, path_wide))
    }

    fn update_shortcut(
        path: &Path,
        executable: &Path,
        badge_icon: &Path,
        active: bool,
    ) -> Result<bool, String> {
        let (link, persist, path_wide) = open_link(path)?;
        if !same_path(&read_target(&link)?, executable) {
            return Ok(false);
        }
        let (icon_path, icon_index) = read_icon(&link)?;
        let Some((new_icon, new_index)) =
            desired_icon(&icon_path, icon_index, executable, badge_icon, active)
        else {
            return Ok(false);
        };
        let new_icon_wide = wide(new_icon.as_os_str());
        unsafe { link.SetIconLocation(PCWSTR::from_raw(new_icon_wide.as_ptr()), new_index) }
            .map_err(|error| format!("SetIconLocation: {error}"))?;
        unsafe { persist.Save(PCWSTR::from_raw(path_wide.as_ptr()), true) }
            .map_err(|error| format!("Save: {error}"))?;
        let flags = SHCNF_FLAGS(SHCNF_PATHW.0 | SHCNF_FLUSH.0);
        unsafe {
            SHChangeNotify(
                SHCNE_UPDATEITEM,
                flags,
                Some(path_wide.as_ptr().cast::<c_void>()),
                None,
            );
        }
        Ok(true)
    }

    pub(super) fn update_shortcuts(badge_icon: &Path, active: bool) -> Result<usize, String> {
        let _apartment = Apartment::enter();
        let executable =
            std::env::current_exe().map_err(|error| format!("current executable path: {error}"))?;
        let mut directories = vec![known_folder(&FOLDERID_Desktop)?];
        if let Ok(pinned) = known_folder(&FOLDERID_UserPinned) {
            let taskbar = pinned.join("TaskBar");
            if taskbar.is_dir() {
                directories.push(taskbar);
            }
        }
        let mut changed = 0;
        for directory in directories {
            let shortcuts = shortcuts_in(&directory)
                .map_err(|error| format!("read shortcuts in {}: {error}", directory.display()))?;
            for shortcut in shortcuts {
                match update_shortcut(&shortcut, &executable, badge_icon, active) {
                    Ok(true) => changed += 1,
                    Ok(false) => {}
                    Err(error) => crate::log(&format!(
                        "update badge: shortcut {} skipped: {error}",
                        shortcut.file_name().unwrap_or_default().to_string_lossy()
                    )),
                }
            }
        }
        Ok(changed)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn create_shortcut(path: &Path, target: &Path) {
            let link: IShellLinkW = unsafe {
                CoCreateInstance(
                    &ShellLink,
                    None::<&windows::core::IUnknown>,
                    CLSCTX_INPROC_SERVER,
                )
            }
            .unwrap();
            let target_wide = wide(target.as_os_str());
            unsafe { link.SetPath(PCWSTR::from_raw(target_wide.as_ptr())) }.unwrap();
            let persist: IPersistFile = link.cast().unwrap();
            let path_wide = wide(path.as_os_str());
            unsafe { persist.Save(PCWSTR::from_raw(path_wide.as_ptr()), true) }.unwrap();
        }

        #[test]
        fn custom_icon_paths_are_never_replaced() {
            let root = PathBuf::from(r"C:\Folio Badge Test");
            let executable = root.join("folio-desktop.exe");
            let badge = root.join("update-badge.ico");
            let custom = root.join("custom.ico");
            assert_eq!(desired_icon(&custom, 0, &executable, &badge, true), None);
            assert_eq!(
                desired_icon(&PathBuf::new(), 1, &executable, &badge, true),
                None
            );
            assert_eq!(
                desired_icon(&executable, 0, &executable, &badge, true),
                Some((badge.clone(), 0))
            );
            assert_eq!(
                desired_icon(&badge, 0, &executable, &badge, false),
                Some((executable, 0))
            );
        }

        #[test]
        fn temporary_shortcut_round_trips_without_touching_the_desktop() {
            let _apartment = Apartment::enter();
            let directory = tempfile::tempdir().unwrap();
            let shortcut = directory.path().join("Folio Test.lnk");
            let executable = directory.path().join("folio-desktop.exe");
            let badge = directory.path().join("update-badge.ico");
            fs::write(&badge, b"test icon placeholder").unwrap();
            create_shortcut(&shortcut, &executable);

            let (link, _, _) = open_link(&shortcut).unwrap();
            assert_eq!(read_target(&link).unwrap(), executable);
            assert_eq!(read_icon(&link).unwrap(), (PathBuf::new(), 0));
            drop(link);

            assert!(update_shortcut(&shortcut, &executable, &badge, true).unwrap());
            let (link, _, _) = open_link(&shortcut).unwrap();
            assert_eq!(read_icon(&link).unwrap(), (badge.clone(), 0));
            drop(link);
            assert!(!update_shortcut(&shortcut, &executable, &badge, true).unwrap());

            assert!(update_shortcut(&shortcut, &executable, &badge, false).unwrap());
            let (link, _, _) = open_link(&shortcut).unwrap();
            assert_eq!(read_icon(&link).unwrap(), (executable.clone(), 0));
            drop(link);
            assert!(!update_shortcut(&shortcut, &executable, &badge, false).unwrap());
        }

        #[test]
        fn shortcuts_for_other_programs_are_left_alone() {
            let _apartment = Apartment::enter();
            let directory = tempfile::tempdir().unwrap();
            let shortcut = directory.path().join("Other.lnk");
            let other = directory.path().join("other.exe");
            let executable = directory.path().join("folio-desktop.exe");
            let badge = directory.path().join("update-badge.ico");
            fs::write(&badge, b"test icon placeholder").unwrap();
            create_shortcut(&shortcut, &other);
            assert!(!update_shortcut(&shortcut, &executable, &badge, true).unwrap());
            let (link, _, _) = open_link(&shortcut).unwrap();
            assert_eq!(read_icon(&link).unwrap(), (PathBuf::new(), 0));
        }

        #[test]
        fn taskbar_big_icon_is_installed_reused_and_restored() {
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                CreateWindowExW, DestroyWindow, HWND_MESSAGE, WM_GETICON, WS_OVERLAPPED,
            };

            let class = wide(OsStr::new("STATIC"));
            let title = wide(OsStr::new("Folio update badge test"));
            let hwnd = unsafe {
                CreateWindowExW(
                    0,
                    class.as_ptr(),
                    title.as_ptr(),
                    WS_OVERLAPPED,
                    0,
                    0,
                    1,
                    1,
                    HWND_MESSAGE,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null(),
                )
            };
            assert!(
                !hwnd.is_null(),
                "could not create isolated test window: {}",
                std::io::Error::last_os_error()
            );
            let original = unsafe { SendMessageW(hwnd, WM_GETICON, ICON_BIG as usize, 0) };
            let mut state = TaskbarIconState::default();
            let rgba = vec![255u8; 32 * 32 * 4];

            apply_taskbar_icon(hwnd, &rgba, 32, 32, true, &mut state).unwrap();
            let installed = state.owned.expect("taskbar icon handle");
            assert_ne!(installed, 0);
            assert_eq!(
                unsafe { SendMessageW(hwnd, WM_GETICON, ICON_BIG as usize, 0) },
                installed as isize
            );

            apply_taskbar_icon(hwnd, &rgba, 32, 32, true, &mut state).unwrap();
            assert_eq!(state.owned, Some(installed));
            assert_eq!(
                unsafe { SendMessageW(hwnd, WM_GETICON, ICON_BIG as usize, 0) },
                installed as isize
            );

            apply_taskbar_icon(hwnd, &rgba, 32, 32, false, &mut state).unwrap();
            assert_eq!(state.owned, None);
            assert_eq!(
                unsafe { SendMessageW(hwnd, WM_GETICON, ICON_BIG as usize, 0) },
                original
            );
            drop(state);
            assert!(unsafe { DestroyWindow(hwnd) } != 0);
        }

        #[test]
        fn taskbar_and_mask_is_one_transparent_bit_per_pixel_with_word_padded_rows() {
            let width = 17u32;
            let height = 2u32;
            let mut rgba = vec![255u8; (width * height * 4) as usize];
            rgba[0..4].copy_from_slice(&[10, 20, 30, 0]);
            rgba[4..8].copy_from_slice(&[1, 2, 3, 128]);
            for x in [9u32, 16] {
                rgba[((x * 4) + 3) as usize] = 0;
            }
            for x in [7u32, 15, 16] {
                rgba[((width + x) * 4 + 3) as usize] = 0;
            }
            let (xor, mask) = taskbar_icon_bits(&rgba, width, height).unwrap();
            assert_eq!(&xor[0..4], &[30, 20, 10, 0]);
            assert_eq!(&xor[4..8], &[3, 2, 1, 128]);
            assert_eq!(mask.len(), 8, "17 px needs two WORD-padded bytes per row");
            assert_eq!(&mask[0..4], &[0x80, 0x40, 0x80, 0]);
            assert_eq!(&mask[4..8], &[0x01, 0x01, 0x80, 0]);
        }

        #[test]
        fn taskbar_icon_rejects_pixel_buffers_with_the_wrong_dimensions() {
            assert!(create_taskbar_hicon(&[0; 3], 2, 2).is_err());
            assert!(create_taskbar_hicon(&[], 0, 0).is_err());
        }
    }
}

#[cfg(not(windows))]
mod desktop {
    use std::path::Path;

    pub(super) fn update_shortcuts(_badge_icon: &Path, _active: bool) -> Result<usize, String> {
        Ok(0)
    }

    pub(super) fn set_taskbar_icon(
        _window: &tauri::WebviewWindow,
        _icon: &tauri::image::Image<'_>,
        _active: bool,
        _state: &std::sync::Mutex<super::TaskbarIconState>,
    ) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn badge(directory: &Path, current: &str) -> UpdateBadge {
        UpdateBadge::load(directory, current, true)
    }

    #[test]
    fn available_target_persists_across_restart_and_clears_after_upgrade() {
        let directory = tempfile::tempdir().unwrap();
        let first = badge(directory.path(), "0.3.5");
        assert!(!first.has_available());
        assert!(first.remember("0.3.6"));
        assert!(first.has_available());
        drop(first);

        let restarted = badge(directory.path(), "0.3.5");
        assert!(restarted.has_available());
        assert!(directory.path().join(STATE_FILE).is_file());
        drop(restarted);

        let upgraded = badge(directory.path(), "0.3.6");
        assert!(!upgraded.has_available());
        assert!(!directory.path().join(STATE_FILE).exists());
        assert!(!backup_state_path(&directory.path().join(STATE_FILE)).exists());
    }

    #[test]
    fn clearing_removes_atomic_write_backup_so_it_cannot_resurrect() {
        let directory = tempfile::tempdir().unwrap();
        let state = badge(directory.path(), "0.3.5");
        assert!(state.remember("0.3.6"));
        assert!(state.remember("0.3.6"));
        let primary = directory.path().join(STATE_FILE);
        let backup = backup_state_path(&primary);
        assert!(primary.is_file());
        assert!(backup.is_file());
        state.clear_pending("up-to-date");
        assert!(!state.has_available());
        assert!(!primary.exists());
        assert!(!backup.exists());
        drop(state);
        assert!(!badge(directory.path(), "0.3.5").has_available());
    }

    #[test]
    fn a_cleared_tombstone_wins_over_its_backup_and_finishes_cleanup() {
        let directory = tempfile::tempdir().unwrap();
        let state = badge(directory.path(), "0.3.5");
        assert!(state.remember("0.3.6"));
        assert!(state.remember("0.3.6"));
        let primary = directory.path().join(STATE_FILE);
        let backup = backup_state_path(&primary);
        write_cleared_marker(&primary).unwrap();
        assert!(primary.is_file());
        assert!(backup.is_file());
        drop(state);

        let restarted = badge(directory.path(), "0.3.5");
        assert!(!restarted.has_available());
        assert!(!primary.exists());
        assert!(!backup.exists());
    }

    #[cfg(windows)]
    #[test]
    fn a_clear_that_cannot_persist_leaves_the_marker_active_until_it_can_retry() {
        use std::os::windows::fs::OpenOptionsExt as _;

        let directory = tempfile::tempdir().unwrap();
        let state = badge(directory.path(), "0.3.5");
        assert!(state.remember("0.3.6"));
        assert!(state.remember("0.3.6"));
        let primary = directory.path().join(STATE_FILE);
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&primary)
            .unwrap();
        state.clear_pending("up-to-date");
        assert!(
            state.has_available(),
            "failed persistence must not drop the marker"
        );
        drop(held);
        assert!(primary.is_file());
        drop(state);
        assert!(badge(directory.path(), "0.3.5").has_available());
    }

    #[test]
    fn invalid_or_non_newer_targets_do_not_light_the_marker() {
        let directory = tempfile::tempdir().unwrap();
        let state = badge(directory.path(), "0.3.5");
        assert!(!state.remember("not-a-version"));
        assert!(!state.remember("0.3.5"));
        assert!(!state.remember("0.3.4"));
        assert!(!state.has_available());
        assert!(!directory.path().join(STATE_FILE).exists());
    }

    #[test]
    fn portable_builds_hide_and_remove_a_saved_installed_marker() {
        let directory = tempfile::tempdir().unwrap();
        let installed = badge(directory.path(), "0.3.5");
        assert!(installed.remember("0.3.6"));
        drop(installed);
        let portable = UpdateBadge::load(directory.path(), "0.3.5", false);
        assert!(!portable.has_available());
        assert!(!directory.path().join(STATE_FILE).exists());
    }

    #[test]
    fn runtime_dot_is_top_right_and_leaves_the_rest_of_the_icon_alone() {
        let width = 32u32;
        let height = 32u32;
        let source = [20u8; 32 * 32 * 4];
        let painted = add_update_dot(width, height, &source);
        assert_eq!(painted.len(), source.len());
        let at = |x: usize, y: usize| {
            let offset = (y * width as usize + x) * 4;
            [
                painted[offset],
                painted[offset + 1],
                painted[offset + 2],
                painted[offset + 3],
            ]
        };
        let dot = at(27, 5);
        assert!(dot[0] > 230 && dot[1] < 100 && dot[2] < 100);
        assert!(at(3, 20) == [20, 20, 20, 20]);
        assert!(at(27, 24) == [20, 20, 20, 20]);
        assert_eq!(add_update_dot(3, 3, &[7, 8, 9]).to_vec(), vec![7, 8, 9]);
    }

    #[test]
    fn runtime_dot_keeps_straight_alpha_vivid_on_translucent_edges() {
        let width = 32u32;
        let height = 32u32;
        let transparent = add_update_dot(width, height, &vec![0u8; 32 * 32 * 4]);
        let mut partial = 0;
        for pixel in transparent.chunks_exact(4) {
            if pixel[3] == 0 {
                continue;
            }
            assert_eq!(pixel[0], 255, "transparent source under a partial dot");
            if pixel[3] < 255 {
                partial += 1;
            }
        }
        assert!(partial > 0, "expected partially covered dot edge pixels");

        let source: Vec<u8> = (0..32 * 32).flat_map(|_| [183u8, 47, 41, 39]).collect();
        let painted = add_update_dot(width, height, &source);
        let size = width.min(height) as f32;
        let outer_radius = size * 0.135;
        let inner_radius = outer_radius - (size * 0.027).max(0.75);
        let samples = 8u32;
        let sample_count = samples * samples;
        let mut checked = 0;
        for y in 0..height {
            for x in 0..width {
                let (mut fill, mut ring) = (0u32, 0u32);
                for sy in 0..samples {
                    for sx in 0..samples {
                        let dx =
                            x as f32 + (sx as f32 + 0.5) / samples as f32 - width as f32 * 0.84;
                        let dy =
                            y as f32 + (sy as f32 + 0.5) / samples as f32 - height as f32 * 0.16;
                        let distance = (dx * dx + dy * dy).sqrt();
                        if distance <= outer_radius {
                            if distance <= inner_radius {
                                fill += 1;
                            } else {
                                ring += 1;
                            }
                        }
                    }
                }
                let covered = fill + ring;
                if covered == 0 || covered == sample_count {
                    continue;
                }
                let offset = ((y * width + x) * 4) as usize;
                let alpha = covered as f32 / sample_count as f32;
                let source_alpha = source[offset + 3] as f32 / 255.0;
                let output_alpha = alpha + source_alpha * (1.0 - alpha);
                for channel in 0..3 {
                    let overlay = (DOT_FILL[channel] * fill as f32
                        + DOT_RING[channel] * ring as f32)
                        / covered as f32;
                    let premultiplied = overlay * alpha
                        + source[offset + channel] as f32 * source_alpha * (1.0 - alpha);
                    assert_eq!(
                        painted[offset + channel],
                        (premultiplied / output_alpha).round() as u8,
                        "straight-alpha channel {channel} at {x},{y}"
                    );
                }
                assert_eq!(painted[offset + 3], (255.0 * output_alpha).round() as u8);
                checked += 1;
            }
        }
        assert!(checked > 0, "expected a partially covered translucent edge");
    }
}
