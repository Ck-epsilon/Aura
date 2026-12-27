//! Windows firewall allowance for the LAN phone-remote fallback.
//!
//! The public listener is Caddy, not the launcher process. Windows applies an
//! inbound program rule to the process that owns the listening socket, so a
//! rule for `folio-desktop.exe` cannot admit phone traffic to Caddy. The rule
//! built here is scoped to the current Caddy executable, TCP, and the local
//! subnet, and is reused on later starts without another UAC prompt.

use std::path::Path;

use sha2::{Digest, Sha256};

use crate::ipv6::{self, CommandOutput, CommandSpec, FIREWALL_TIMEOUT_MS, UAC_CANCELLED};

pub(crate) const RULE_PREFIX: &str = "AuraFolio LAN";
const CHECK_TIMEOUT_MS: u64 = 15_000;

#[derive(Clone, Debug)]
pub(crate) struct LanFirewallPlan {
    pub(crate) mode: String,
    pub(crate) rule: String,
    pub(crate) check: Option<CommandSpec>,
    pub(crate) install: Option<CommandSpec>,
    pub(crate) note: String,
}

#[derive(Clone, Debug)]
pub(crate) struct LanFirewallOutcome {
    pub(crate) mode: String,
    pub(crate) rule: String,
    pub(crate) added: bool,
    pub(crate) note: String,
}

fn program_for_rule(path: &Path) -> String {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
}

fn rule_name(program: &str) -> String {
    let mut digest = Sha256::new();
    digest.update(program.to_lowercase().as_bytes());
    let bytes = digest.finalize();
    let mut suffix = String::with_capacity(8);
    for byte in &bytes[..4] {
        use std::fmt::Write as _;
        let _ = write!(&mut suffix, "{byte:02x}");
    }
    format!("{RULE_PREFIX} {suffix}")
}

pub(crate) fn plan(platform: &str, caddy_path: &Path) -> LanFirewallPlan {
    if platform != "win32" {
        return LanFirewallPlan {
            mode: "manual".to_string(),
            rule: String::new(),
            check: None,
            install: None,
            note: "当前系统不会自动修改防火墙；若系统询问是否允许 Caddy 接入局域网，请选择允许。".to_string(),
        };
    }
    let program = program_for_rule(caddy_path);
    let rule = rule_name(&program);
    let check_args = vec![
        "advfirewall".to_string(),
        "firewall".to_string(),
        "show".to_string(),
        "rule".to_string(),
        format!("name={rule}"),
    ];
    let remove = vec![
        "advfirewall".to_string(),
        "firewall".to_string(),
        "delete".to_string(),
        "rule".to_string(),
        format!("name={rule}"),
    ];
    let add = vec![
        "advfirewall".to_string(),
        "firewall".to_string(),
        "add".to_string(),
        "rule".to_string(),
        format!("name={rule}"),
        "dir=in".to_string(),
        "action=allow".to_string(),
        format!("program={program}"),
        "protocol=TCP".to_string(),
        "remoteip=localsubnet".to_string(),
        "profile=any".to_string(),
        "enable=yes".to_string(),
    ];
    LanFirewallPlan {
        mode: "auto".to_string(),
        rule,
        check: Some(CommandSpec {
            file: "netsh.exe".to_string(),
            args: check_args,
            script: None,
        }),
        install: Some(ipv6::elevation_command(&[remove, add])),
        note: String::new(),
    }
}

fn message_for(output: &CommandOutput) -> String {
    let pieces: Vec<&str> = [output.stderr.trim(), output.stdout.trim(), output.error.trim()]
        .into_iter()
        .filter(|text| !text.is_empty())
        .collect();
    if pieces.is_empty() {
        return format!("netsh 退出码 {}", output.code);
    }
    let detail: String = pieces.join(" ").chars().take(300).collect();
    format!("netsh 退出码 {}：{detail}", output.code)
}

pub(crate) fn ensure(
    plan: &LanFirewallPlan,
    run: &dyn Fn(&CommandSpec, u64) -> CommandOutput,
) -> Result<LanFirewallOutcome, String> {
    if plan.mode != "auto" {
        return Ok(LanFirewallOutcome {
            mode: if plan.mode.is_empty() { "manual".to_string() } else { plan.mode.clone() },
            rule: String::new(),
            added: false,
            note: plan.note.clone(),
        });
    }
    let check = plan.check.as_ref().ok_or_else(|| "缺少防火墙规则检查命令".to_string())?;
    let existing = run(check, CHECK_TIMEOUT_MS);
    if existing.code == 0 {
        return Ok(LanFirewallOutcome {
            mode: "auto".to_string(),
            rule: plan.rule.clone(),
            added: false,
            note: String::new(),
        });
    }
    let install = plan.install.as_ref().ok_or_else(|| "缺少防火墙规则放行命令".to_string())?;
    let result = run(install, FIREWALL_TIMEOUT_MS);
    if result.code == 0 {
        return Ok(LanFirewallOutcome {
            mode: "auto".to_string(),
            rule: plan.rule.clone(),
            added: true,
            note: String::new(),
        });
    }
    if result.code == UAC_CANCELLED {
        return Err("UAC 提权被取消，Windows 防火墙未放行 Caddy".to_string());
    }
    Err(format!("设置 Windows 防火墙失败：{}", message_for(&result)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn success() -> CommandOutput {
        CommandOutput { code: 0, stdout: String::new(), stderr: String::new(), error: String::new() }
    }

    #[test]
    fn plan_is_scoped_to_caddy_and_local_subnet() {
        let caddy = r"\\?\C:\Users\cxk\AppData\Local\Folio\caddy\win32-x64\caddy.exe";
        let plan = plan("win32", Path::new(caddy));
        assert_eq!(plan.mode, "auto");
        assert!(plan.rule.starts_with("AuraFolio LAN "), "{}", plan.rule);
        let show = plan.check.as_ref().expect("check");
        assert!(show.args.contains(&format!("name={}", plan.rule)));
        let install = plan.install.as_ref().expect("install");
        let script = install.script.as_ref().expect("encoded elevation script");
        assert!(install.args.iter().any(|arg| arg.contains("-Verb RunAs")));
        assert!(script.contains(r"C:\Users\cxk\AppData\Local\Folio\caddy\win32-x64\caddy.exe"));
        assert!(!script.contains(r"\\?\"));
        assert!(script.contains("remoteip=localsubnet"));
        assert!(script.contains("profile=any"));
        assert!(script.contains("dir=in"));
        assert!(script.contains("action=allow"));
        assert!(script.contains("protocol=TCP"));
        assert!(script.matches("firewall").count() >= 2);
    }

    #[test]
    fn existing_rule_skips_uac() {
        let caddy = Path::new(r"C:\Program Files\Folio\caddy.exe");
        let plan = plan("win32", caddy);
        let calls = std::cell::RefCell::new(Vec::new());
        let outcome = ensure(&plan, &|spec, _| {
            calls.borrow_mut().push(spec.args.clone());
            success()
        }).expect("existing rule");
        assert_eq!(outcome.mode, "auto");
        assert!(!outcome.added);
        assert_eq!(calls.borrow().len(), 1);
        assert!(calls.borrow()[0].contains(&"show".to_string()));
    }

    #[test]
    fn missing_rule_installs_once_and_maps_uac_cancel() {
        let caddy = Path::new(r"C:\Program Files\Folio\caddy.exe");
        let plan = plan("win32", caddy);
        let calls = std::cell::RefCell::new(0);
        let outcome = ensure(&plan, &|spec, _| {
            *calls.borrow_mut() += 1;
            if *calls.borrow() == 1 {
                CommandOutput { code: 1, stdout: String::new(), stderr: String::new(), error: String::new() }
            } else {
                assert!(spec.script.is_some());
                success()
            }
        }).expect("added rule");
        assert_eq!(*calls.borrow(), 2);
        assert!(outcome.added);
        assert_eq!(outcome.rule, plan.rule);

        let cancelled = ensure(&plan, &|spec, _| {
            if spec.script.is_some() {
                CommandOutput { code: UAC_CANCELLED, stdout: String::new(), stderr: String::new(), error: String::new() }
            } else {
                CommandOutput { code: 1, stdout: String::new(), stderr: String::new(), error: String::new() }
            }
        });
        assert!(cancelled.unwrap_err().contains("UAC"));
    }

    #[test]
    fn netsh_stdout_failure_keeps_the_reason() {
        let caddy = Path::new(r"C:\Program Files\Folio\caddy.exe");
        let plan = plan("win32", caddy);
        let error = ensure(&plan, &|spec, _| {
            if spec.script.is_some() {
                CommandOutput {
                    code: 1,
                    stdout: "'bogus' is not a valid argument for this command.".to_string(),
                    stderr: String::new(),
                    error: String::new(),
                }
            } else {
                CommandOutput {
                    code: 1,
                    stdout: "No rules match the specified criteria.".to_string(),
                    stderr: String::new(),
                    error: String::new(),
                }
            }
        })
        .expect_err("add should fail");
        assert!(error.contains("设置 Windows 防火墙失败"), "{error}");
        assert!(error.contains("netsh 退出码 1"), "{error}");
        assert!(error.contains("not a valid argument"), "{error}");
    }

    #[test]
    fn non_windows_plans_stay_manual() {
        let plan = plan("darwin", Path::new("/Applications/Folio.app/caddy"));
        let calls = std::cell::RefCell::new(0);
        let outcome = ensure(&plan, &|_, _| { *calls.borrow_mut() += 1; success() }).expect("manual");
        assert_eq!(*calls.borrow(), 0);
        assert_eq!(outcome.mode, "manual");
        assert!(!outcome.added);
        assert!(!outcome.note.is_empty());
    }
}
