// AuraFolio launcher — dsh Host detection and stale-host cleanup.
//
// dsh Hosts are machine-wide exclusive: a second Host on the same machine makes
// `/api/session/create` answer 403, so the window opens but no conversation can
// start. This module mirrors the Electron launcher's protection:
//
//   * find_other_hosts scans dsh node processes and the ports they listen on,
//   * host.json records the cmd wrapper we spawned so a crashed launcher can
//     reap only its own leftover tree on the next launch.
//
// Cleanup is deliberately narrow: a recorded pid is killed only when its current
// command line still contains both dsh and `--profile web`. A reused pid
// must never let us kill an unrelated process.
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use crate::bootstrap::PROFILE;

const STATE_FILE: &str = "host.json";

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static STATE_PATH: OnceLock<PathBuf> = OnceLock::new();

/// Remember where host.json lives. Called once during setup, before any launch
/// thread can write or clean up the file.
pub fn init(app_data: &Path) {
    let _ = STATE_PATH.set(app_data.join(STATE_FILE));
}

fn state_path() -> Option<&'static Path> {
    STATE_PATH.get().map(PathBuf::as_path)
}

fn read_state() -> Option<serde_json::Value> {
    let path = state_path()?;
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
}

/// Persist the pid of the cmd wrapper that currently owns the Host. The wrapper
/// waits for dsh, so its pid identifies the process tree rather than just the
/// npm shim.
pub fn write_current(pid: u32) {
    let Some(path) = state_path() else { return };
    write_state(path, pid);
}

fn write_state(path: &Path, pid: u32) {
    let Some(parent) = path.parent() else { return };
    let body = serde_json::json!({
        "pid": pid,
        "startedAt": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
        "profile": PROFILE,
    });
    if let Err(err) = std::fs::create_dir_all(parent) {
        crate::log(&format!("host state directory failed: {err}"));
        return;
    }
    let tmp = path.with_extension("json.tmp");
    if let Err(err) = std::fs::write(&tmp, serde_json::to_vec(&body).unwrap_or_default()) {
        crate::log(&format!("host state write failed: {err}"));
        return;
    }
    if let Err(err) = std::fs::rename(&tmp, path) {
        crate::log(&format!("host state rename failed: {err}"));
        let _ = std::fs::remove_file(&tmp);
    }
}

/// Remove host.json. Called when we stop our own Host, not when another Host is
/// detected: we never own another launcher's state file.
pub fn clear_state() {
    if let Some(path) = state_path() {
        let _ = std::fs::remove_file(path);
    }
}

/// Reap the dsh tree a previous launcher run left behind, if its pid still looks
/// like our profile. Returns the reaped pid for the caller to log.
pub fn cleanup_stale() -> Option<u32> {
    let recorded = read_state();
    clear_state();
    let pid = recorded
        .as_ref()
        .and_then(|json| json.get("pid"))
        .and_then(|v| v.as_u64())
        .and_then(|pid| u32::try_from(pid).ok())?;
    kill_stale_host(pid).then_some(pid)
}

/// Parse the port list printed by the PowerShell probe. The probe can emit blank
/// lines and possibly a warning from another stream; only integer lines count.
pub fn parse_ports(stdout: &str) -> Vec<u16> {
    let mut ports: Vec<u16> = stdout
        .lines()
        .filter_map(|line| line.trim().parse::<u16>().ok())
        .filter(|port| *port > 0)
        .collect();
    ports.sort_unstable();
    ports.dedup();
    ports
}

#[cfg(windows)]
fn powershell(script: &str) -> std::io::Result<std::process::Output> {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(std::process::Stdio::null())
        .output()
}

/// Ports of dsh Host nodes that are already listening. A dsh node is identified
/// by its command line, exactly as in the Electron launcher, so a Host started
/// under another profile or another launcher is still found.
pub fn find_other_hosts() -> Vec<u16> {
    #[cfg(not(windows))]
    {
        Vec::new()
    }
    #[cfg(windows)]
    {
        // The no-process case exits 3 so "no Host" stays distinguishable from a
        // failed query; both are safe to treat as no listener, but only the
        // failure is logged.
        let script = r#"$pids = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { ($_.CommandLine -like '*dsh\lib\bin.js*') -or ($_.CommandLine -like '*dsh/lib/bin.js*') } | Select-Object -ExpandProperty ProcessId; if (-not $pids) { exit 3 }; Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $pids -contains $_.OwningProcess } | ForEach-Object { $_.LocalPort } | Sort-Object -Unique"#;
        match powershell(script) {
            Ok(output) if output.status.success() => {
                parse_ports(&String::from_utf8_lossy(&output.stdout))
            }
            Ok(output) if output.status.code() == Some(3) => Vec::new(),
            Ok(output) => {
                let stderr = String::from_utf8_lossy(&output.stderr);
                crate::log(&format!(
                    "host detection failed (exit {:?}): {}",
                    output.status.code(),
                    stderr.trim().chars().take(300).collect::<String>()
                ));
                Vec::new()
            }
            Err(err) => {
                crate::log(&format!("host detection could not run PowerShell: {err}"));
                Vec::new()
            }
        }
    }
}

#[cfg(windows)]
fn kill_script(pid: u32) -> String {
    format!(
        r#"$p = Get-CimInstance Win32_Process -Filter "ProcessId={pid}" -ErrorAction SilentlyContinue; if ($p -and $p.CommandLine -like '*dsh*' -and $p.CommandLine -like '*--profile {profile}*') {{ taskkill /PID {pid} /T /F | Out-Null; exit 0 }}; exit 3"#,
        pid = pid,
        profile = PROFILE,
    )
}

#[cfg(windows)]
fn kill_stale_host(pid: u32) -> bool {
    // taskkill /T includes the dsh node child: killing only the cmd wrapper would
    // leave node listening on its port. The command-line guard runs in the same
    // PowerShell process so a reused pid cannot be misread between two probes.
    let script = kill_script(pid);
    matches!(powershell(&script), Ok(output) if output.status.success())
}

#[cfg(not(windows))]
fn kill_stale_host(_pid: u32) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ports_from_probe_output() {
        assert_eq!(
            parse_ports("3080\r\n1830\n\nnot-a-port\n3080\n0\n"),
            vec![1830, 3080]
        );
        assert_eq!(parse_ports(""), Vec::<u16>::new());
        assert_eq!(parse_ports("70000\n65535\n"), vec![65535]);
    }

    #[test]
    fn host_state_is_scoped_to_the_shared_web_profile() {
        assert_eq!(PROFILE, "web");
        assert_eq!(STATE_FILE, "host.json");
    }

    #[cfg(windows)]
    #[test]
    fn kill_guard_matches_the_shared_web_profile() {
        let script = kill_script(4242);
        assert!(script.contains("ProcessId=4242"));
        assert!(script.contains("--profile web"));
        assert!(!script.contains("--profile aurafolio"));
    }

    #[test]
    fn writes_atomic_host_state_with_profile() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let name = format!("aurafolio-host-test-{}-{nanos}", std::process::id());
        // On this repo's Low-integrity Windows sandbox the user Temp directory is
        // not writable to the test binary, so fall back to the build output dir.
        let mut dir = std::env::temp_dir().join(&name);
        if std::fs::create_dir_all(&dir).is_err() {
            dir = std::env::current_exe()
                .unwrap()
                .parent()
                .unwrap()
                .join(&name);
            std::fs::create_dir_all(&dir).unwrap();
        }
        let path = dir.join(STATE_FILE);
        write_state(&path, 4242);
        let state: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(state["pid"], 4242);
        assert_eq!(state["profile"], PROFILE);
        assert!(state["startedAt"].as_u64().unwrap() > 0);
        assert!(!path.with_extension("json.tmp").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
