//! Read-only discovery of an already running official DSH Web Host.
//!
//! Folio never reaps or signals a Host it did not spawn. In particular this
//! module has no stale-PID cleanup: a logged PID can be reused, and a Host
//! owned by another launcher is still the user's live session.

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Parse the port list printed by the PowerShell probe.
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

/// Fail-closed discovery used before any profile file can be changed. An empty
/// answer means the probe definitely completed and found no official Web Host;
/// a failed, timed-out or ambiguous probe is an error.
///
/// This probe is deliberately conservative. It recognizes the official Node
/// entrypoint (either slash direction). An unusual launcher or a renamed copy
/// is not guaranteed to be found; the pre-spawn probe plus a single-instance
/// guard narrow that window but are not a machine-wide lock.
pub fn try_find_hosts() -> Result<Vec<u16>, String> {
    #[cfg(not(windows))]
    {
        Err("host discovery is currently implemented for Windows only".into())
    }
    #[cfg(windows)]
    {
        let script = r#"$ErrorActionPreference='Stop'; $pids = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { ($_.CommandLine -like '*dsh\lib\bin.js*') -or ($_.CommandLine -like '*dsh/lib/bin.js*') } | Select-Object -ExpandProperty ProcessId); if ($pids.Count -eq 0) { exit 3 }; $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $pids -contains $_.OwningProcess } | ForEach-Object { $_.LocalPort } | Sort-Object -Unique); if ($listeners.Count -eq 0) { exit 4 }; $listeners"#;
        match powershell(script) {
            Ok(output) if output.status.success() => {
                let ports = parse_ports(&String::from_utf8_lossy(&output.stdout));
                if ports.is_empty() {
                    Err("host probe returned no readable listening port".into())
                } else {
                    Ok(ports)
                }
            }
            // 3: official node Host processes exist but none is listening. If
            // one is starting up it will be reflected by the pre-spawn probe.
            Ok(output) if output.status.code() == Some(3) => Ok(Vec::new()),
            // 4: processes exist but listener enumeration returned no rows;
            // do not treat that as proof that the profile is free.
            Ok(output) => Err(format!(
                "host probe was inconclusive (exit {:?}): {}",
                output.status.code(),
                String::from_utf8_lossy(&output.stderr)
                    .trim()
                    .chars()
                    .take(180)
                    .collect::<String>()
            )),
            Err(err) => Err(format!("host probe could not run: {err}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_positive_port_numbers() {
        assert_eq!(
            parse_ports("3080\r\n1830\n\nnot-a-port\n3080\n0\n"),
            vec![1830, 3080]
        );
        assert_eq!(parse_ports("70000\n65535\n"), vec![65535]);
        assert!(parse_ports("").is_empty());
    }
}
