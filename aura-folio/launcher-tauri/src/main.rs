// AuraFolio launcher — M5/C5.1.
//
// Owns the dsh child process and the window: spawn `dsh --profile aurafolio
// --no-open --port 0`, read the printed `dsh web: <url>` line, then open that
// URL in a WebView. The token stays in memory; nothing is logged.
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

static AGENT: OnceLock<Mutex<Option<Child>>> = OnceLock::new();

fn agent() -> &'static Mutex<Option<Child>> {
    AGENT.get_or_init(|| Mutex::new(None))
}

/// DSH home owned by the launcher; `AURAFOLIO_HOME` overrides it for testing.
fn dsh_home() -> PathBuf {
    if let Some(value) = std::env::var_os("AURAFOLIO_HOME") {
        return PathBuf::from(value);
    }
    let mut path = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    path.push("AuraFolio");
    path.push("dsh-home");
    path
}

fn log(message: &str) {
    eprintln!("[aurafolio] {message}");
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let home = dsh_home();
                log(&format!("dsh home: {}", home.display()));
                let mut child = match Command::new("cmd")
                    .args([
                        "/C",
                        "dsh",
                        "--profile",
                        "aurafolio",
                        "--no-open",
                        "--port",
                        "0",
                    ])
                    .env("DSH_HOME", &home)
                    .stdout(Stdio::piped())
                    .stderr(Stdio::inherit())
                    .spawn()
                {
                    Ok(child) => child,
                    Err(err) => {
                        log(&format!("spawn failed: {err}"));
                        return;
                    }
                };

                let stdout = match child.stdout.take() {
                    Some(stdout) => stdout,
                    None => return,
                };
                *agent().lock().unwrap() = Some(child);

                let mut found: Option<String> = None;
                for line in BufReader::new(stdout).lines().flatten() {
                    let trimmed = line.trim();
                    if let Some(rest) = trimmed.strip_prefix("dsh web: ") {
                        let url = rest.trim();
                        if url.starts_with("http://") || url.starts_with("https://") {
                            found = Some(url.to_string());
                            break;
                        }
                    }
                }

                let Some(url) = found else {
                    log("dsh did not print a startup URL");
                    return;
                };
                log("dsh ready; opening window");

                let parsed = match url.parse() {
                    Ok(parsed) => parsed,
                    Err(err) => {
                        log(&format!("bad URL: {err}"));
                        return;
                    }
                };

                let app_handle = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    let window = WebviewWindowBuilder::new(
                        &app_handle,
                        "main",
                        WebviewUrl::External(parsed),
                    )
                    .title("AuraFolio")
                    .inner_size(1280.0, 880.0)
                    .min_inner_size(960.0, 640.0)
                    .build();
                    if let Err(err) = window {
                        log(&format!("window failed: {err}"));
                    }
                });
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building AuraFolio")
        .run(|_app, event| {
            if let RunEvent::Exit = event {
                if let Some(mut child) = agent().lock().unwrap().take() {
                    // Kill the process tree: the wrapper is cmd.exe, dsh is its child.
                    let pid = child.id().to_string();
                    let _ = Command::new("taskkill")
                        .args(["/PID", &pid, "/T", "/F"])
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status();
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        });
}
