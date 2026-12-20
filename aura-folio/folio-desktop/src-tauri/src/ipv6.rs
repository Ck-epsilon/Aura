// AuraFolio launcher — IPv6 direct phone access.
//
// Detection, stable-address selection, firewall command construction and the
// first-scan verdict are pure or injectable so the launcher tests never need an
// elevated prompt. The Electron side lives in launcher/ipv6.js and the platform
// command builders in launcher/platform/{win32,darwin}.js; keep these messages
// and shapes aligned when one side changes.

use std::collections::HashSet;
use std::io::Read;
use std::net::Ipv6Addr;
use std::process::{Command, Stdio};
use std::str::FromStr;
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

pub(crate) const TEST_TIMEOUT_MS: u64 = 60_000;
pub(crate) const ROUTE_TIMEOUT_MS: u64 = 15_000;
pub(crate) const FIREWALL_TIMEOUT_MS: u64 = 180_000;
pub(crate) const UAC_CANCELLED: i32 = 1223;
pub(crate) const FIREWALL_RULE: &str = "AuraFolio IPv6";

const STABLE_SUFFIX_ORIGINS: [&str; 4] = ["linklayeraddress", "dhcp", "manual", "wellknown"];
const SUFFIX_ORIGINS: [(u8, &str); 6] = [
    (0, "other"),
    (1, "manual"),
    (2, "wellknown"),
    (3, "dhcp"),
    (4, "linklayeraddress"),
    (5, "random"),
];
const PREFIX_ORIGINS: [(u8, &str); 5] = [
    (0, "other"),
    (1, "manual"),
    (2, "wellknown"),
    (3, "dhcp"),
    (4, "routeradvertisement"),
];
const ADDRESS_STATES: [(u8, &str); 5] = [
    (0, "invalid"),
    (1, "tentative"),
    (2, "duplicate"),
    (3, "deprecated"),
    (4, "preferred"),
];
const VIRTUAL_IFACE_PATTERN: [&str; 12] = [
    "vethernet",
    "wsl",
    "docker",
    "hyper-v",
    "vmware",
    "virtualbox",
    "loopback",
    "teredo",
    "isatap",
    "bluetooth",
    "tap-",
    "tun-",
];

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AddressInfo {
    pub address: String,
    pub iface: String,
    pub suffix_origin: String,
    pub prefix_origin: String,
    pub state: String,
    pub skip_as_source: bool,
    pub metadata_missing: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Choice {
    pub address: String,
    pub iface: String,
    pub reason: String,
    pub temporary: bool,
    pub stable: bool,
    pub suffix_origin: String,
    pub origin_label: String,
    pub state: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteInfo {
    pub next_hop: String,
    #[serde(skip_serializing_if = "is_zero")]
    pub if_index: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub metric: u32,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub gateway: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub flags: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub iface: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Detection {
    pub supported: bool,
    pub addresses: Vec<AddressInfo>,
    pub chosen: Option<Choice>,
    pub temporary: bool,
    pub address_reason: String,
    pub stable_count: usize,
    pub metadata_missing: bool,
    pub detail_error: String,
    pub default_route: Option<RouteInfo>,
    pub reason: String,
    pub platform: String,
    pub route_error: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Probe {
    pub addresses: Vec<AddressInfo>,
    pub chosen: Option<Choice>,
    pub available: bool,
    pub temporary: bool,
    pub reason: String,
    pub stable_count: usize,
    pub metadata_missing: bool,
    pub detail_error: String,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct RotationDecision {
    pub action: String,
    pub address: String,
    pub temporary: bool,
    pub stable: bool,
    pub reason: String,
    pub previous: String,
}

#[derive(Clone, Debug, Default, Serialize)]
pub(crate) struct CommandSpec {
    pub file: String,
    pub args: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub script: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct CommandOutput {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
    pub error: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FirewallPlan {
    pub platform: String,
    pub mode: String,
    pub rule: String,
    pub add: Option<CommandSpec>,
    pub remove: Option<CommandSpec>,
    pub allow: Option<CommandSpec>,
    pub revoke: Option<CommandSpec>,
    pub note: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FirewallSummary {
    pub mode: String,
    pub rule: String,
    pub note: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FirewallOutcome {
    pub ok: bool,
    pub mode: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub rule: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub code: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub message: String,
}

impl FirewallPlan {
    pub(crate) fn summary(&self) -> FirewallSummary {
        FirewallSummary {
            mode: self.mode.clone(),
            rule: self.rule.clone(),
            note: self.note.clone(),
        }
    }
}

fn is_zero(value: &u32) -> bool {
    *value == 0
}

fn clean_address(value: &str) -> String {
    value.split('%').next().unwrap_or("").trim().to_string()
}

pub(crate) fn normalize_address(value: &str) -> String {
    clean_address(value).to_lowercase()
}

/// Reject everything the phone link must never advertise: unspecified,
/// loopback, IPv4-mapped, link-local, ULA, deprecated site-local and multicast.
pub(crate) fn is_global_ipv6(address: &str) -> bool {
    let clean = clean_address(address);
    let Ok(ip) = Ipv6Addr::from_str(&clean) else {
        return false;
    };
    let first = ip.segments()[0];
    if first == 0 {
        return false;
    }
    if first & 0xffc0 == 0xfe80 {
        return false;
    }
    if first & 0xfe00 == 0xfc00 {
        return false;
    }
    if first & 0xffc0 == 0xfec0 {
        return false;
    }
    if first & 0xff00 == 0xff00 {
        return false;
    }
    true
}

fn normalize_origin(value: &str, table: &[(u8, &str)]) -> String {
    let raw = value.trim().to_lowercase();
    if let Ok(number) = raw.parse::<u8>() {
        if let Some((_, name)) = table.iter().find(|(key, _)| *key == number) {
            return (*name).to_string();
        }
    }
    raw
}

fn origin_label_for(suffix: &str) -> &'static str {
    match suffix {
        "linklayeraddress" => "EUI-64",
        "dhcp" => "DHCP",
        "manual" => "手动",
        "wellknown" => "WellKnown",
        "random" | "randomdhcp" => "临时",
        _ => "未知",
    }
}

struct Scored {
    info: AddressInfo,
    score: i32,
    temporary: bool,
    stable: bool,
    origin_label: String,
    reason: String,
    index: usize,
}

fn score_address(entry: &AddressInfo, index: usize) -> Scored {
    let suffix = normalize_origin(&entry.suffix_origin, &SUFFIX_ORIGINS);
    let prefix = normalize_origin(&entry.prefix_origin, &PREFIX_ORIGINS);
    let state = entry.state.trim().to_lowercase();
    let has_meta = !suffix.is_empty() || !prefix.is_empty() || !state.is_empty();
    let metadata_missing = entry.metadata_missing;
    let temporary = suffix == "random" || suffix == "randomdhcp";
    let suffix_known = STABLE_SUFFIX_ORIGINS.contains(&suffix.as_str()) || temporary;
    let skipped = entry.skip_as_source;
    let mut score = 0;
    let mut reasons = Vec::new();
    if metadata_missing {
        score -= 60;
        reasons.push("地址元数据不可用".to_string());
    } else if !has_meta {
        reasons.push("没有地址元数据，按接口顺序".to_string());
    } else if temporary {
        score -= 40;
        reasons.push(format!("临时/隐私地址（SuffixOrigin={suffix}）"));
    } else if STABLE_SUFFIX_ORIGINS.contains(&suffix.as_str()) {
        score += 40;
        reasons.push(format!("稳定来源（SuffixOrigin={suffix}）"));
    } else {
        score -= 20;
        reasons.push(format!("来源未知（SuffixOrigin={suffix}）"));
    }
    if state == "preferred" {
        score += 10;
        reasons.push("状态 Preferred".to_string());
    } else if state == "deprecated" {
        score -= 30;
        reasons.push("地址已弃用（Deprecated）".to_string());
    } else if state == "tentative" || state == "duplicate" || state == "invalid" {
        score -= 50;
        reasons.push(format!("地址不可用（{state}）"));
    }
    if skipped {
        score -= 15;
        reasons.push("SkipAsSource".to_string());
    }
    if prefix == "routeradvertisement" {
        score += 5;
        reasons.push("前缀来自路由器通告".to_string());
    }
    if VIRTUAL_IFACE_PATTERN
        .iter()
        .any(|needle| entry.iface.to_lowercase().contains(needle))
    {
        score -= 10;
        reasons.push("虚拟/隧道接口".to_string());
    }
    let stable = !metadata_missing
        && (!has_meta || (suffix_known && !temporary && state != "deprecated" && !skipped));
    Scored {
        info: AddressInfo {
            address: entry.address.clone(),
            iface: entry.iface.clone(),
            suffix_origin: suffix.clone(),
            prefix_origin: prefix,
            state,
            skip_as_source: entry.skip_as_source,
            metadata_missing,
        },
        score,
        temporary,
        stable,
        origin_label: origin_label_for(&suffix).to_string(),
        reason: reasons.join("；"),
        index,
    }
}

fn rank_addresses(addresses: &[AddressInfo]) -> Vec<Scored> {
    let mut ranked: Vec<Scored> = addresses
        .iter()
        .enumerate()
        .map(|(index, entry)| score_address(entry, index))
        .collect();
    ranked.sort_by(|left, right| {
        right
            .score
            .cmp(&left.score)
            .then_with(|| left.index.cmp(&right.index))
    });
    ranked
}

fn choice_of(item: &Scored) -> Choice {
    Choice {
        address: item.info.address.clone(),
        iface: item.info.iface.clone(),
        reason: item.reason.clone(),
        temporary: item.temporary,
        stable: item.stable,
        suffix_origin: item.info.suffix_origin.clone(),
        origin_label: item.origin_label.clone(),
        state: item.info.state.clone(),
    }
}

struct Selection {
    chosen: Option<Choice>,
    available: bool,
    temporary: bool,
    stable_count: usize,
    metadata_missing: bool,
    reason: String,
}

fn choose_address(addresses: &[AddressInfo]) -> Selection {
    let ranked = rank_addresses(addresses);
    let stable: Vec<&Scored> = ranked.iter().filter(|item| item.stable).collect();
    let chosen = stable.first().copied();
    Selection {
        chosen: chosen.map(choice_of),
        available: chosen.is_some(),
        temporary: chosen.map(|item| item.temporary).unwrap_or(false),
        stable_count: stable.len(),
        metadata_missing: !ranked.is_empty()
            && ranked.iter().all(|item| item.info.metadata_missing),
        reason: if let Some(item) = chosen {
            item.reason.clone()
        } else if ranked.is_empty() {
            "没有全局 IPv6 地址".to_string()
        } else {
            "没有稳定的 IPv6 地址（no-stable-address）".to_string()
        },
    }
}

pub(crate) fn rotation_decision(current: &str, addresses: &[AddressInfo]) -> RotationDecision {
    let ranked = rank_addresses(addresses);
    let key = normalize_address(current);
    let current_entry = ranked
        .iter()
        .find(|item| normalize_address(&item.info.address) == key);
    let stable: Vec<&Scored> = ranked.iter().filter(|item| item.stable).collect();
    let best = stable.first().copied();
    if best.is_none() {
        if ranked.is_empty() {
            return RotationDecision {
                action: "vanished".to_string(),
                address: String::new(),
                temporary: false,
                stable: false,
                reason: "没有全局 IPv6 地址".to_string(),
                previous: current.to_string(),
            };
        }
        let all_missing = ranked.iter().all(|item| item.info.metadata_missing);
        if all_missing && (current_entry.is_some() || !key.is_empty()) {
            return RotationDecision {
                action: "keep".to_string(),
                address: current_entry
                    .map(|item| item.info.address.clone())
                    .unwrap_or_else(|| current.to_string()),
                temporary: false,
                stable: false,
                reason: "地址元数据不可用，保持当前地址".to_string(),
                previous: current.to_string(),
            };
        }
        if let Some(item) = current_entry {
            if item.stable {
                return RotationDecision {
                    action: "keep".to_string(),
                    address: item.info.address.clone(),
                    temporary: false,
                    stable: true,
                    reason: item.reason.clone(),
                    previous: current.to_string(),
                };
            }
        }
        return RotationDecision {
            action: "unavailable".to_string(),
            address: String::new(),
            temporary: false,
            stable: false,
            reason: "只有临时/随机 IPv6 地址；需要稳定地址（no-stable-address）".to_string(),
            previous: current.to_string(),
        };
    }
    let best = best.expect("checked above");
    if let Some(item) = current_entry {
        if item.stable {
            return RotationDecision {
                action: "keep".to_string(),
                address: item.info.address.clone(),
                temporary: false,
                stable: true,
                reason: item.reason.clone(),
                previous: current.to_string(),
            };
        }
        return RotationDecision {
            action: "rebind".to_string(),
            address: best.info.address.clone(),
            temporary: false,
            stable: true,
            reason: format!("临时/弃用地址替换为稳定地址：{}", best.reason),
            previous: current.to_string(),
        };
    }
    RotationDecision {
        action: if key.is_empty() { "keep" } else { "rebind" }.to_string(),
        address: best.info.address.clone(),
        temporary: false,
        stable: true,
        reason: if key.is_empty() {
            best.reason.clone()
        } else {
            format!("原地址已不存在；{}", best.reason)
        },
        previous: if key.is_empty() {
            String::new()
        } else {
            current.to_string()
        },
    }
}

pub(crate) fn ipv6_origin(address: &str, port: u16) -> String {
    let clean = clean_address(address.trim().trim_start_matches('[').trim_end_matches(']'));
    format!("http://[{clean}]:{port}")
}

/// The origin used for an IPv6 direct connection. A configured DDNS hostname
/// replaces the literal IPv6 address; otherwise the literal is used. This
/// mirrors Electron's normalization exactly: trim, strip one leading
/// `http://`/`https://` (case-insensitive), strip trailing slashes, then always
/// emit an `http://` origin. The hostname is not otherwise validated, matching
/// Electron (a malformed value produces a malformed URL rather than silently
/// falling back).
pub(crate) fn direct_origin(hostname: &str, address: &str, port: u16) -> String {
    let trimmed = hostname.trim();
    let without_scheme = strip_http_scheme(trimmed).trim_end_matches('/');
    if without_scheme.is_empty() {
        ipv6_origin(address, port)
    } else {
        format!("http://{without_scheme}:{port}")
    }
}

fn strip_http_scheme(value: &str) -> &str {
    for scheme in ["https://", "http://"] {
        if value
            .get(..scheme.len())
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(scheme))
        {
            return &value[scheme.len()..];
        }
    }
    value
}

fn windows_powershell(script: &str) -> CommandSpec {
    CommandSpec {
        file: "powershell.exe".to_string(),
        args: vec![
            "-NoProfile".to_string(),
            "-NonInteractive".to_string(),
            "-Command".to_string(),
            script.to_string(),
        ],
        script: None,
    }
}

pub(crate) fn address_command(platform: &str) -> Option<CommandSpec> {
    match platform {
        "win32" => Some(windows_powershell(
            "Get-NetIPAddress -AddressFamily IPv6 -ErrorAction SilentlyContinue | Select-Object IPAddress,InterfaceAlias,SuffixOrigin,PrefixOrigin,AddressState,SkipAsSource | ConvertTo-Json -Compress",
        )),
        _ => None,
    }
}

pub(crate) fn route_command(platform: &str) -> Option<CommandSpec> {
    match platform {
        "win32" => Some(windows_powershell(
            "Get-NetRoute -DestinationPrefix '::/0' -ErrorAction SilentlyContinue | Select-Object -First 1 | ConvertTo-Json -Compress",
        )),
        "darwin" => Some(CommandSpec {
            file: "netstat".to_string(),
            args: vec![
                "-rn".to_string(),
                "-f".to_string(),
                "inet6".to_string(),
            ],
            script: None,
        }),
        _ => None,
    }
}

pub(crate) fn run_command(spec: &CommandSpec, timeout_ms: u64) -> CommandOutput {
    let mut command = Command::new(&spec.file);
    command
        .args(&spec.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            return CommandOutput {
                code: -1,
                stdout: String::new(),
                stderr: String::new(),
                error: error.to_string(),
            };
        }
    };
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdout_reader = thread::spawn(move || read_pipe(stdout));
    let stderr_reader = thread::spawn(move || read_pipe(stderr));
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut timed_out = false;
    let code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break -1;
                }
                thread::sleep(Duration::from_millis(10));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break -1;
            }
        }
    };
    let stdout = stdout_reader.join().unwrap_or_default();
    let stderr = stderr_reader.join().unwrap_or_default();
    CommandOutput {
        code,
        stdout,
        stderr,
        error: if timed_out {
            format!("timeout after {timeout_ms} ms")
        } else {
            String::new()
        },
    }
}

fn read_pipe<R: Read>(mut reader: Option<R>) -> String {
    let mut buffer = Vec::new();
    if let Some(stream) = reader.as_mut() {
        let _ = stream.read_to_end(&mut buffer);
    }
    String::from_utf8_lossy(&buffer).into_owned()
}

fn row_string(row: &Value, names: &[&str]) -> String {
    for name in names {
        if let Some(value) = row.get(*name) {
            match value {
                Value::String(text) => return text.clone(),
                Value::Number(number) => return number.to_string(),
                Value::Bool(flag) => return flag.to_string(),
                Value::Null => {}
                other => return other.to_string(),
            }
        }
    }
    String::new()
}

pub(crate) fn parse_address_details(stdout: &str) -> Vec<AddressInfo> {
    let text = stdout.trim();
    if text.is_empty() {
        return Vec::new();
    }
    let Ok(data) = serde_json::from_str::<Value>(text) else {
        return Vec::new();
    };
    let rows: Vec<&Value> = match &data {
        Value::Array(items) => items.iter().collect(),
        Value::Object(_) => vec![&data],
        _ => return Vec::new(),
    };
    let mut out = Vec::new();
    for row in rows {
        if !row.is_object() {
            continue;
        }
        let address = clean_address(&row_string(row, &["IPAddress", "ipAddress", "address"]));
        if address.parse::<Ipv6Addr>().is_err() {
            continue;
        }
        let skip_raw = row.get("SkipAsSource").or_else(|| row.get("skipAsSource"));
        let skip_as_source = match skip_raw {
            Some(Value::Bool(flag)) => *flag,
            Some(Value::String(text)) => text.to_lowercase() == "true",
            _ => false,
        };
        out.push(AddressInfo {
            address,
            iface: row_string(row, &["InterfaceAlias", "interfaceAlias"]),
            suffix_origin: normalize_origin(
                &row_string(row, &["SuffixOrigin", "suffixOrigin"]),
                &SUFFIX_ORIGINS,
            ),
            prefix_origin: normalize_origin(
                &row_string(row, &["PrefixOrigin", "prefixOrigin"]),
                &PREFIX_ORIGINS,
            ),
            state: normalize_origin(
                &row_string(row, &["AddressState", "addressState"]),
                &ADDRESS_STATES,
            ),
            skip_as_source,
            metadata_missing: false,
        });
    }
    out
}

fn merge_address_details(addresses: &[AddressInfo], details: &[AddressInfo]) -> Vec<AddressInfo> {
    let by_address: std::collections::HashMap<String, &AddressInfo> = details
        .iter()
        .map(|row| (normalize_address(&row.address), row))
        .collect();
    addresses
        .iter()
        .map(|entry| {
            let Some(row) = by_address.get(&normalize_address(&entry.address)) else {
                return entry.clone();
            };
            AddressInfo {
                address: normalize_address(&row.address),
                iface: if row.iface.is_empty() {
                    entry.iface.clone()
                } else {
                    row.iface.clone()
                },
                suffix_origin: row.suffix_origin.clone(),
                prefix_origin: row.prefix_origin.clone(),
                state: row.state.clone(),
                skip_as_source: row.skip_as_source,
                metadata_missing: false,
            }
        })
        .collect()
}

pub(crate) fn parse_windows_route(stdout: &str) -> Option<RouteInfo> {
    let text = stdout.trim();
    if text.is_empty() {
        return None;
    }
    let data = serde_json::from_str::<Value>(text).ok()?;
    let route = match &data {
        Value::Array(items) => items.first()?,
        Value::Object(_) => &data,
        _ => return None,
    };
    let prefix = row_string(route, &["DestinationPrefix", "destinationPrefix"]);
    if prefix != "::/0" {
        return None;
    }
    let number = |names: &[&str]| -> u32 {
        for name in names {
            if let Some(value) = route.get(*name) {
                if let Some(number) = value.as_u64() {
                    return number as u32;
                }
                if let Some(number) = value.as_str().and_then(|text| text.parse::<u32>().ok()) {
                    return number;
                }
            }
        }
        0
    };
    Some(RouteInfo {
        next_hop: row_string(route, &["NextHop", "nextHop"]),
        if_index: number(&["InterfaceIndex", "interfaceIndex"]),
        metric: number(&["RouteMetric", "routeMetric"]),
        gateway: String::new(),
        flags: String::new(),
        iface: String::new(),
    })
}

pub(crate) fn parse_mac_route(stdout: &str) -> Option<RouteInfo> {
    for line in stdout.lines() {
        let mut parts = line.split_whitespace();
        let Some(destination) = parts.next() else {
            continue;
        };
        if destination != "default" {
            continue;
        }
        let Some(gateway) = parts.next() else {
            continue;
        };
        let Some(flags) = parts.next() else {
            continue;
        };
        let Some(iface) = parts.next() else {
            continue;
        };
        return Some(RouteInfo {
            next_hop: gateway.to_string(),
            gateway: gateway.to_string(),
            flags: flags.to_string(),
            iface: iface.to_string(),
            if_index: 0,
            metric: 0,
        });
    }
    None
}

fn parse_default_route(platform: &str, stdout: &str) -> Option<RouteInfo> {
    match platform {
        "win32" => parse_windows_route(stdout),
        "darwin" => parse_mac_route(stdout),
        _ => None,
    }
}

fn global_addresses() -> Vec<AddressInfo> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let Ok(interfaces) = if_addrs::get_if_addrs() else {
        return out;
    };
    for interface in interfaces {
        if interface.is_loopback() {
            continue;
        }
        let address = match interface.ip() {
            std::net::IpAddr::V6(ip) => ip.to_string(),
            _ => continue,
        };
        if !is_global_ipv6(&address) {
            continue;
        }
        let key = normalize_address(&address);
        if !seen.insert(key) {
            continue;
        }
        out.push(AddressInfo {
            address,
            iface: interface.name,
            suffix_origin: String::new(),
            prefix_origin: String::new(),
            state: String::new(),
            skip_as_source: false,
            metadata_missing: false,
        });
    }
    out
}

fn details_for(
    platform: &str,
    addresses: &[AddressInfo],
    run: &dyn Fn(&CommandSpec) -> CommandOutput,
) -> (Vec<AddressInfo>, String) {
    let mut out = addresses.to_vec();
    let mut detail_error = String::new();
    let Some(command) = address_command(platform) else {
        return (out, detail_error);
    };
    if out.is_empty() {
        return (out, detail_error);
    }
    let result = run(&command);
    let mut complete = false;
    if result.code == 0 {
        let details = parse_address_details(&result.stdout);
        out = merge_address_details(&out, &details);
        complete = !details.is_empty();
        if !complete {
            detail_error = "address output had no usable IPv6 rows".to_string();
        }
    } else {
        detail_error = if result.stderr.trim().is_empty() {
            if result.error.trim().is_empty() {
                format!("exit code {}", result.code)
            } else {
                result.error
            }
        } else {
            result.stderr
        }
        .trim()
        .chars()
        .take(300)
        .collect();
    }
    if !complete {
        for entry in &mut out {
            entry.metadata_missing = true;
        }
    }
    (out, detail_error)
}

pub(crate) fn detect_with(
    platform: &str,
    addresses: &[AddressInfo],
    run: &dyn Fn(&CommandSpec) -> CommandOutput,
) -> Detection {
    let (addresses, detail_error) = details_for(platform, addresses, run);
    let mut default_route = None;
    let mut route_error = String::new();
    if let Some(command) = route_command(platform) {
        let result = run(&command);
        if result.code == 0 {
            default_route = parse_default_route(platform, &result.stdout);
            if default_route.is_none() {
                route_error = "route output did not contain a ::/0 entry".to_string();
            }
        } else {
            route_error = if result.stderr.trim().is_empty() {
                if result.error.trim().is_empty() {
                    format!("exit code {}", result.code)
                } else {
                    result.error
                }
            } else {
                result.stderr
            }
            .trim()
            .chars()
            .take(300)
            .collect();
        }
    } else {
        route_error = format!("unsupported platform: {platform}");
    }
    let selection = choose_address(&addresses);
    let module_present = route_command(platform).is_some();
    let reason = if addresses.is_empty() {
        "no-global-address"
    } else if selection.stable_count == 0 {
        "no-stable-address"
    } else if default_route.is_none() {
        "no-default-route"
    } else if !module_present {
        "unsupported-platform"
    } else {
        ""
    };
    Detection {
        supported: selection.stable_count > 0 && default_route.is_some() && module_present,
        addresses,
        chosen: selection.chosen,
        temporary: false,
        address_reason: selection.reason,
        stable_count: selection.stable_count,
        metadata_missing: selection.metadata_missing,
        detail_error,
        default_route,
        reason: reason.to_string(),
        platform: platform.to_string(),
        route_error,
    }
}

pub(crate) fn probe_with(
    platform: &str,
    addresses: &[AddressInfo],
    run: &dyn Fn(&CommandSpec) -> CommandOutput,
) -> Probe {
    let (addresses, detail_error) = details_for(platform, addresses, run);
    let selection = choose_address(&addresses);
    Probe {
        addresses,
        chosen: selection.chosen,
        available: selection.available,
        temporary: selection.temporary,
        reason: selection.reason,
        stable_count: selection.stable_count,
        metadata_missing: selection.metadata_missing,
        detail_error,
    }
}

pub(crate) fn detect(platform: &str) -> Detection {
    let addresses = global_addresses();
    detect_with(platform, &addresses, &|spec| {
        run_command(spec, ROUTE_TIMEOUT_MS)
    })
}

pub(crate) fn probe(platform: &str) -> Probe {
    let addresses = global_addresses();
    probe_with(platform, &addresses, &|spec| {
        run_command(spec, ROUTE_TIMEOUT_MS)
    })
}

pub(crate) fn detection_failure(detection: &Detection) -> Value {
    if detection.metadata_missing {
        return json!({
            "code": "address-metadata-unavailable",
            "message": "无法读取 IPv6 地址元数据",
            "hint": "Get-NetIPAddress 不可用，无法确认稳定地址；请改用 Cloudflare 隧道。",
        });
    }
    match detection.reason.as_str() {
        "no-global-address" => json!({
            "code": "no-global-address",
            "message": "本机没有全局 IPv6 地址",
            "hint": "在系统网络设置里确认已启用 IPv6；只有公网地址才能从手机蜂窝网络直连。",
        }),
        "no-stable-address" => json!({
            "code": "no-stable-address",
            "message": "只有临时 IPv6 地址，没有稳定地址",
            "hint": "请让路由器/系统分配稳定地址（EUI-64 或 DHCP），或改用 Cloudflare 隧道。",
        }),
        "no-default-route" => json!({
            "code": "no-default-route",
            "message": "无 IPv6 默认路由",
            "hint": "路由器/运营商没有下发可用的 IPv6 默认路由，换用隧道模式或联系运营商。",
        }),
        "unsupported-platform" => json!({
            "code": "unsupported-platform",
            "message": "当前系统不支持 IPv6 直连",
            "hint": "AuraFolio 只实现了 Windows 与 macOS 的检测和放行。",
        }),
        reason => json!({
            "code": if reason.is_empty() { "unavailable" } else { reason },
            "message": "IPv6 直连不可用",
            "hint": "先在系统里确认 IPv6 可用，再重新检测。",
        }),
    }
}

fn ps_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn base64_utf16le(value: &str) -> String {
    let bytes: Vec<u8> = value
        .encode_utf16()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let a = chunk[0];
        let b = *chunk.get(1).unwrap_or(&0);
        let c = *chunk.get(2).unwrap_or(&0);
        out.push(TABLE[(a >> 2) as usize] as char);
        out.push(TABLE[(((a & 0x03) << 4) | (b >> 4)) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(((b & 0x0f) << 2) | (c >> 6)) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(c & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn elevation_command(calls: &[Vec<String>]) -> CommandSpec {
    let mut lines = vec!["$ErrorActionPreference = 'SilentlyContinue'".to_string()];
    for args in calls {
        let literals: Vec<String> = args.iter().map(|arg| ps_literal(arg)).collect();
        lines.push(format!("& netsh.exe @({}) | Out-Null", literals.join(",")));
    }
    lines.push("exit $LASTEXITCODE".to_string());
    let script = lines.join("\r\n");
    let encoded = base64_utf16le(&script);
    let elevation = format!(
        "try {{ $p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand','{encoded}') -Verb RunAs -Wait -PassThru -ErrorAction Stop; exit $p.ExitCode }} catch {{ exit 1223 }}"
    );
    CommandSpec {
        file: "powershell.exe".to_string(),
        args: vec![
            "-NoProfile".to_string(),
            "-NonInteractive".to_string(),
            "-Command".to_string(),
            elevation,
        ],
        script: Some(script),
    }
}

pub(crate) fn firewall_plan(platform: &str, app_path: &str) -> FirewallPlan {
    if platform == "win32" {
        let add = vec![
            "advfirewall".to_string(),
            "firewall".to_string(),
            "add".to_string(),
            "rule".to_string(),
            format!("name={FIREWALL_RULE}"),
            "dir=in".to_string(),
            "action=allow".to_string(),
            format!("program={app_path}"),
            "protocol=TCP".to_string(),
        ];
        let remove = vec![
            "advfirewall".to_string(),
            "firewall".to_string(),
            "delete".to_string(),
            "rule".to_string(),
            format!("name={FIREWALL_RULE}"),
        ];
        return FirewallPlan {
            platform: platform.to_string(),
            mode: "auto".to_string(),
            rule: FIREWALL_RULE.to_string(),
            add: Some(CommandSpec {
                file: "netsh.exe".to_string(),
                args: add.clone(),
                script: None,
            }),
            remove: Some(CommandSpec {
                file: "netsh.exe".to_string(),
                args: remove.clone(),
                script: None,
            }),
            allow: Some(elevation_command(&[remove.clone(), add])),
            revoke: Some(elevation_command(&[remove])),
            note: String::new(),
        };
    }
    if platform == "darwin" {
        return FirewallPlan {
            platform: platform.to_string(),
            mode: "manual".to_string(),
            rule: String::new(),
            add: None,
            remove: None,
            allow: None,
            revoke: None,
            note: "macOS 不自动修改防火墙。若「系统设置 → 网络 → 防火墙」已开启，请允许 AuraFolio 接受传入连接；详见 docs/IPV6.md。".to_string(),
        };
    }
    FirewallPlan {
        platform: platform.to_string(),
        mode: "manual".to_string(),
        rule: String::new(),
        add: None,
        remove: None,
        allow: None,
        revoke: None,
        note: "当前系统不支持自动放行，请手动允许 AuraFolio 的入站连接。".to_string(),
    }
}

pub(crate) fn apply_firewall(
    plan: &FirewallPlan,
    run: &dyn Fn(&CommandSpec, u64) -> CommandOutput,
) -> FirewallOutcome {
    if plan.mode != "auto" || plan.allow.is_none() {
        return FirewallOutcome {
            ok: false,
            mode: if plan.mode.is_empty() {
                "manual".to_string()
            } else {
                plan.mode.clone()
            },
            rule: String::new(),
            code: "manual".to_string(),
            message: if plan.note.is_empty() {
                "需要手动放行防火墙".to_string()
            } else {
                plan.note.clone()
            },
        };
    }
    let result = run(
        plan.allow.as_ref().expect("checked above"),
        FIREWALL_TIMEOUT_MS,
    );
    firewall_apply_result(plan, &result)
}

fn firewall_apply_result(plan: &FirewallPlan, result: &CommandOutput) -> FirewallOutcome {
    if result.code == 0 {
        return FirewallOutcome {
            ok: true,
            mode: "auto".to_string(),
            rule: plan.rule.clone(),
            code: String::new(),
            message: String::new(),
        };
    }
    if result.code == UAC_CANCELLED {
        return FirewallOutcome {
            ok: false,
            mode: "auto".to_string(),
            rule: String::new(),
            code: "uac-cancelled".to_string(),
            message: "UAC 提权被取消，防火墙规则没有添加".to_string(),
        };
    }
    FirewallOutcome {
        ok: false,
        mode: "auto".to_string(),
        rule: String::new(),
        code: "firewall-failed".to_string(),
        message: firewall_message(result),
    }
}

fn firewall_message(result: &CommandOutput) -> String {
    let text = if !result.stderr.trim().is_empty() {
        result.stderr.trim().to_string()
    } else if !result.error.trim().is_empty() {
        result.error.trim().to_string()
    } else {
        format!("netsh 退出码 {}", result.code)
    };
    let text: String = text.chars().take(400).collect();
    if text.is_empty() {
        "netsh 失败".to_string()
    } else {
        text
    }
}

pub(crate) fn revoke_firewall(
    plan: &FirewallPlan,
    run: &dyn Fn(&CommandSpec, u64) -> CommandOutput,
) -> FirewallOutcome {
    if plan.mode != "auto" || plan.revoke.is_none() {
        return FirewallOutcome {
            ok: false,
            mode: if plan.mode.is_empty() {
                "manual".to_string()
            } else {
                plan.mode.clone()
            },
            rule: String::new(),
            code: "manual".to_string(),
            message: if plan.note.is_empty() {
                "没有可撤销的自动规则".to_string()
            } else {
                plan.note.clone()
            },
        };
    }
    let result = run(
        plan.revoke.as_ref().expect("checked above"),
        FIREWALL_TIMEOUT_MS,
    );
    if result.code == 0 {
        return FirewallOutcome {
            ok: true,
            mode: "auto".to_string(),
            rule: plan.rule.clone(),
            code: String::new(),
            message: String::new(),
        };
    }
    if result.code == UAC_CANCELLED {
        return FirewallOutcome {
            ok: false,
            mode: "auto".to_string(),
            rule: String::new(),
            code: "uac-cancelled".to_string(),
            message: "UAC 提权被取消".to_string(),
        };
    }
    FirewallOutcome {
        ok: false,
        mode: "auto".to_string(),
        rule: String::new(),
        code: "firewall-failed".to_string(),
        message: firewall_message(&result),
    }
}

pub(crate) fn firewall_failure(outcome: &FirewallOutcome) -> Value {
    match outcome.code.as_str() {
        "uac-cancelled" => json!({
            "code": "uac-cancelled",
            "message": "UAC 提权被取消，防火墙规则没有添加",
            "hint": "再点一次「启用并测试」，并在系统弹窗里点「是」。",
        }),
        "manual" => json!({
            "code": "manual",
            "message": if outcome.message.is_empty() { "需要手动放行防火墙" } else { &outcome.message },
            "hint": "按 docs/IPV6.md 的说明在系统设置里允许 AuraFolio。",
        }),
        code => json!({
            "code": code,
            "message": format!("防火墙规则添加失败：{}", if outcome.message.is_empty() { "未知错误" } else { &outcome.message }),
            "hint": "用管理员 PowerShell 执行放行命令，或先点「撤销防火墙放行」再重试。",
        }),
    }
}

pub(crate) fn timeout_reasons() -> Value {
    json!([
        {
            "code": "router-isp",
            "title": "路由器 / 运营商封了入站",
            "hint": "检查路由器的 IPv6 防火墙是否允许入站；部分运营商只给 CGNAT 或默认封禁入站。",
        },
        {
            "code": "phone-no-ipv6",
            "title": "手机没有 IPv6",
            "hint": "用蜂窝网络（关闭 Wi-Fi）再试；运营商 APN 需要开启 IPv6。",
        },
        {
            "code": "firewall-blocked",
            "title": "本机防火墙未放行",
            "hint": "Windows 上确认「AuraFolio IPv6」入站规则存在；macOS 需在系统设置里允许 AuraFolio。",
        },
    ])
}

#[derive(Debug, PartialEq)]
pub(crate) enum TestVerdict {
    Idle,
    Verified,
    Timeout,
    Waiting,
}

pub(crate) fn evaluate_test(
    started_at: u64,
    paired_at: u64,
    last_request_at: u64,
    now: u64,
    timeout_ms: u64,
) -> TestVerdict {
    if started_at == 0 {
        return TestVerdict::Idle;
    }
    if paired_at.max(last_request_at) >= started_at {
        return TestVerdict::Verified;
    }
    if now.saturating_sub(started_at) >= timeout_ms {
        return TestVerdict::Timeout;
    }
    TestVerdict::Waiting
}

#[cfg(test)]
pub(crate) fn test_detection(address: &str) -> Detection {
    let info = AddressInfo {
        address: address.to_string(),
        iface: "Ethernet".to_string(),
        suffix_origin: "dhcp".to_string(),
        prefix_origin: "routeradvertisement".to_string(),
        state: "preferred".to_string(),
        skip_as_source: false,
        metadata_missing: false,
    };
    let selection = choose_address(std::slice::from_ref(&info));
    Detection {
        supported: true,
        addresses: vec![info],
        chosen: selection.chosen,
        temporary: false,
        address_reason: selection.reason,
        stable_count: selection.stable_count,
        metadata_missing: selection.metadata_missing,
        detail_error: String::new(),
        default_route: Some(RouteInfo {
            next_hop: "fe80::1".to_string(),
            if_index: 12,
            metric: 0,
            gateway: String::new(),
            flags: String::new(),
            iface: String::new(),
        }),
        reason: String::new(),
        platform: "win32".to_string(),
        route_error: String::new(),
    }
}

#[cfg(test)]
pub(crate) fn unsupported_detection(platform: &str) -> Detection {
    Detection {
        platform: platform.to_string(),
        reason: "no-default-route".to_string(),
        ..Detection::default()
    }
}

#[cfg(test)]
pub(crate) fn test_probe(address: &str) -> Probe {
    let detection = test_detection(address);
    Probe {
        addresses: detection.addresses,
        chosen: detection.chosen,
        available: true,
        temporary: false,
        reason: detection.address_reason,
        stable_count: detection.stable_count,
        metadata_missing: false,
        detail_error: String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(address: &str, suffix: &str, state: &str) -> AddressInfo {
        AddressInfo {
            address: address.to_string(),
            iface: "Ethernet".to_string(),
            suffix_origin: suffix.to_string(),
            prefix_origin: "routeradvertisement".to_string(),
            state: state.to_string(),
            skip_as_source: false,
            metadata_missing: false,
        }
    }

    fn fake_runner<'a>(
        address_json: &'a str,
        route_json: &'a str,
    ) -> impl Fn(&CommandSpec) -> CommandOutput + 'a {
        move |spec: &CommandSpec| {
            if spec.args.iter().any(|arg| arg.contains("Get-NetIPAddress")) {
                CommandOutput {
                    code: 0,
                    stdout: address_json.to_string(),
                    stderr: String::new(),
                    error: String::new(),
                }
            } else if spec.args.iter().any(|arg| arg.contains("Get-NetRoute")) {
                CommandOutput {
                    code: 0,
                    stdout: route_json.to_string(),
                    stderr: String::new(),
                    error: String::new(),
                }
            } else {
                CommandOutput {
                    code: 1,
                    stdout: String::new(),
                    stderr: "unexpected command".to_string(),
                    error: String::new(),
                }
            }
        }
    }

    #[test]
    fn global_filter_and_origin_shape() {
        assert!(is_global_ipv6("2001:db8::1"));
        assert!(!is_global_ipv6("fe80::1"));
        assert!(!is_global_ipv6("fc00::1"));
        assert!(!is_global_ipv6("fd12:3456::1"));
        assert!(!is_global_ipv6("::1"));
        assert!(!is_global_ipv6("::"));
        assert!(!is_global_ipv6("ff02::1"));
        assert!(!is_global_ipv6("fec0::1"));
        assert!(!is_global_ipv6("127.0.0.1"));
        assert!(!is_global_ipv6("not-an-address"));
        assert_eq!(
            ipv6_origin("2001:db8::1", 8123),
            "http://[2001:db8::1]:8123"
        );
        assert_eq!(ipv6_origin("[2001:db8::1%12]", 9), "http://[2001:db8::1]:9");
    }

    #[test]
    fn direct_origin_matches_electron_hostname_normalization() {
        let address = "2001:db8::1";
        let port = 8123;
        let literal = "http://[2001:db8::1]:8123";
        for empty in ["", "   ", "/", "https://", "HTTP:///"] {
            assert_eq!(direct_origin(empty, address, port), literal, "{empty:?}");
        }
        assert_eq!(
            direct_origin(" phone.example.test ", address, port),
            "http://phone.example.test:8123"
        );
        assert_eq!(
            direct_origin("https://phone.example.test///", address, port),
            "http://phone.example.test:8123"
        );
        assert_eq!(
            direct_origin("HTTP://Phone.Example.Test", address, port),
            "http://Phone.Example.Test:8123"
        );
        // Electron strips only one scheme and otherwise passes the hostname
        // through, even when the result is not a valid hostname.
        assert_eq!(
            direct_origin("http://https://phone.example.test/", address, port),
            "http://https://phone.example.test:8123"
        );
        assert_eq!(
            direct_origin("phone.example.test/path?q=1", address, port),
            "http://phone.example.test/path?q=1:8123"
        );
        assert_eq!(
            direct_origin("[2001:db8::2]", address, port),
            "http://[2001:db8::2]:8123"
        );
    }

    #[test]
    fn numeric_windows_origins_and_states_are_normalized() {
        let rows = parse_address_details(
            r#"[{"IPAddress":"2001:db8::1","InterfaceAlias":"以太网","SuffixOrigin":4,"PrefixOrigin":4,"AddressState":4,"SkipAsSource":false},{"IPAddress":"2001:db8::2","InterfaceAlias":"以太网","SuffixOrigin":5,"PrefixOrigin":4,"AddressState":3,"SkipAsSource":true},{"IPAddress":"fe80::1%12","InterfaceAlias":"x","SuffixOrigin":"Link","PrefixOrigin":"RouterAdvertisement","AddressState":"Preferred","SkipAsSource":false}]"#,
        );
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].suffix_origin, "linklayeraddress");
        assert_eq!(rows[0].state, "preferred");
        assert_eq!(rows[1].suffix_origin, "random");
        assert_eq!(rows[1].state, "deprecated");
        assert!(rows[1].skip_as_source);
        assert_eq!(rows[2].address, "fe80::1");
        assert_eq!(rows[2].prefix_origin, "routeradvertisement");
        assert_eq!(rows[2].state, "preferred");
    }

    #[test]
    fn stable_preferred_address_wins_and_temporary_is_rejected() {
        let addresses = vec![
            info("2001:db8::5", "random", "preferred"),
            info("2001:db8::6", "dhcp", "deprecated"),
            info("2001:db8::4", "linklayeraddress", "preferred"),
            info("2001:db8::7", "manual", "preferred"),
        ];
        let selection = choose_address(&addresses);
        let chosen = selection.chosen.expect("stable address");
        assert_eq!(chosen.address, "2001:db8::4");
        assert_eq!(selection.stable_count, 2);
        assert!(chosen.stable);
        assert!(!chosen.temporary);
        assert!(chosen.reason.contains("稳定来源"));
        assert_eq!(chosen.origin_label, "EUI-64");
    }

    #[test]
    fn only_temporary_addresses_fail_closed() {
        let selection = choose_address(&[info("2001:db8::5", "random", "preferred")]);
        assert!(selection.chosen.is_none());
        assert_eq!(selection.stable_count, 0);
        assert_eq!(
            selection.reason,
            "没有稳定的 IPv6 地址（no-stable-address）"
        );
    }

    #[test]
    fn metadata_missing_marks_every_address_unstable() {
        let mut address = info("2001:db8::4", "dhcp", "preferred");
        address.metadata_missing = true;
        let selection = choose_address(&[address]);
        assert_eq!(selection.stable_count, 0);
        assert!(selection.metadata_missing);
    }

    #[test]
    fn route_parsers_handle_windows_and_macos() {
        let windows = parse_windows_route(
            r#"{"DestinationPrefix":"::/0","NextHop":"fe80::1","InterfaceIndex":12,"RouteMetric":0}"#,
        )
        .expect("route");
        assert_eq!(windows.next_hop, "fe80::1");
        assert_eq!(windows.if_index, 12);
        assert_eq!(windows.metric, 0);
        assert!(parse_windows_route(
            r#"{"DestinationPrefix":"2001:db8::/32","NextHop":"fe80::1"}"#
        )
        .is_none());
        assert!(parse_windows_route("No route").is_none());

        let mac = parse_mac_route(
            "Internet6:\n\nDestination Gateway Flags Netif Expire\ndefault-incomplete\ndefault fe80::1%en0 UGcg en0\n",
        )
        .expect("route");
        assert_eq!(mac.gateway, "fe80::1%en0");
        assert_eq!(mac.iface, "en0");
        assert!(parse_mac_route("Internet6:\n::1 ::1 UHL lo0").is_none());
    }

    #[test]
    fn windows_detection_merges_metadata_and_finds_route() {
        let addresses = vec![
            AddressInfo {
                address: "2001:db8::4".to_string(),
                iface: "Ethernet".to_string(),
                ..AddressInfo::default()
            },
            AddressInfo {
                address: "2001:db8::5".to_string(),
                iface: "Ethernet".to_string(),
                ..AddressInfo::default()
            },
        ];
        let run = fake_runner(
            r#"[{"IPAddress":"2001:db8::4","InterfaceAlias":"以太网","SuffixOrigin":4,"PrefixOrigin":4,"AddressState":4,"SkipAsSource":false},{"IPAddress":"2001:db8::5","InterfaceAlias":"以太网","SuffixOrigin":5,"PrefixOrigin":4,"AddressState":4,"SkipAsSource":false}]"#,
            r#"{"DestinationPrefix":"::/0","NextHop":"fe80::1","InterfaceIndex":12,"RouteMetric":0}"#,
        );
        let detection = detect_with("win32", &addresses, &run);
        assert!(detection.supported);
        assert_eq!(detection.reason, "");
        assert_eq!(detection.chosen.expect("chosen").address, "2001:db8::4");
        assert_eq!(detection.default_route.expect("route").if_index, 12);
        assert_eq!(detection.detail_error, "");
    }

    #[test]
    fn failed_metadata_query_fails_closed_with_the_metadata_message() {
        let addresses = vec![info("2001:db8::4", "dhcp", "preferred")];
        let detection = detect_with("win32", &addresses, &|spec| {
            if spec.args.iter().any(|arg| arg.contains("Get-NetIPAddress")) {
                CommandOutput {
                    code: 1,
                    stdout: String::new(),
                    stderr: "Get-NetIPAddress is not recognized".to_string(),
                    error: String::new(),
                }
            } else {
                CommandOutput {
                    code: 0,
                    stdout: r#"{"DestinationPrefix":"::/0","NextHop":"fe80::1"}"#.to_string(),
                    stderr: String::new(),
                    error: String::new(),
                }
            }
        });
        assert!(!detection.supported);
        assert!(detection.metadata_missing);
        assert_eq!(detection.reason, "no-stable-address");
        assert_eq!(
            detection_failure(&detection)["message"],
            "无法读取 IPv6 地址元数据"
        );
    }

    #[test]
    fn detection_reason_order_matches_the_electron_panel() {
        let no_addresses = detect_with("win32", &[], &|_| CommandOutput::default());
        assert_eq!(no_addresses.reason, "no-global-address");
        assert!(!no_addresses.supported);

        let route_missing = detect_with(
            "win32",
            &[info("2001:db8::4", "dhcp", "preferred")],
            &|spec| {
                if spec.args.iter().any(|arg| arg.contains("Get-NetIPAddress")) {
                    CommandOutput {
                        code: 0,
                        stdout: r#"[{"IPAddress":"2001:db8::4","InterfaceAlias":"Ethernet","SuffixOrigin":3,"PrefixOrigin":4,"AddressState":4,"SkipAsSource":false}]"#.to_string(),
                        stderr: String::new(),
                        error: String::new(),
                    }
                } else {
                    CommandOutput {
                        code: 1,
                        stdout: String::new(),
                        stderr: "The term Get-NetRoute is not recognized".to_string(),
                        error: String::new(),
                    }
                }
            },
        );
        assert_eq!(route_missing.reason, "no-default-route");
        assert_eq!(
            detection_failure(&route_missing)["message"],
            "无 IPv6 默认路由"
        );
    }

    #[test]
    fn macos_detection_uses_netstat_and_unknown_sources_are_stable() {
        let addresses = vec![AddressInfo {
            address: "2001:db8::4".to_string(),
            iface: "en0".to_string(),
            ..AddressInfo::default()
        }];
        let calls = std::cell::RefCell::new(Vec::new());
        let detection = detect_with("darwin", &addresses, &|spec| {
            calls.borrow_mut().push(spec.file.clone());
            CommandOutput {
                code: 0,
                stdout: "default fe80::1%en0 UGcg en0\n".to_string(),
                stderr: String::new(),
                error: String::new(),
            }
        });
        assert!(detection.supported);
        assert_eq!(detection.default_route.expect("route").iface, "en0");
        assert_eq!(calls.borrow().as_slice(), ["netstat"]);
        assert_eq!(detection.chosen.expect("chosen").origin_label, "未知");
    }

    #[test]
    fn rotation_keeps_a_stable_address_and_rebinds_a_temporary_one() {
        let current = "2001:db8::4";
        let stable = rotation_decision(current, &[info("2001:db8::4", "dhcp", "preferred")]);
        assert_eq!(stable.action, "keep");
        assert_eq!(stable.address, current);

        let rebind = rotation_decision(
            "2001:db8::5",
            &[
                info("2001:db8::5", "random", "preferred"),
                info("2001:db8::4", "dhcp", "preferred"),
            ],
        );
        assert_eq!(rebind.action, "rebind");
        assert_eq!(rebind.address, "2001:db8::4");

        let vanished = rotation_decision("2001:db8::4", &[]);
        assert_eq!(vanished.action, "vanished");
        let unavailable =
            rotation_decision("2001:db8::5", &[info("2001:db8::5", "random", "preferred")]);
        assert_eq!(unavailable.action, "unavailable");
        let mut missing = info("2001:db8::4", "dhcp", "preferred");
        missing.metadata_missing = true;
        let metadata = rotation_decision("2001:db8::4", &[missing]);
        assert_eq!(metadata.action, "keep");
        assert!(metadata.reason.contains("元数据不可用"));
    }

    #[test]
    fn firewall_plan_is_program_scoped_and_uses_one_uac_prompt() {
        let app = r"C:\Program Files\AuraFolio\AuraFolio.exe";
        let plan = firewall_plan("win32", app);
        assert_eq!(plan.mode, "auto");
        assert_eq!(plan.rule, "AuraFolio IPv6");
        let add = plan.add.as_ref().expect("add");
        assert_eq!(
            add.args,
            vec![
                "advfirewall",
                "firewall",
                "add",
                "rule",
                "name=AuraFolio IPv6",
                "dir=in",
                "action=allow",
                "program=C:\\Program Files\\AuraFolio\\AuraFolio.exe",
                "protocol=TCP",
            ]
        );
        assert!(!add.args.join(" ").to_lowercase().contains("localport"));
        assert!(!add.args.join(" ").to_lowercase().contains("remoteport"));
        let allow = plan.allow.as_ref().expect("allow");
        assert_eq!(allow.file, "powershell.exe");
        let elevation = allow.args.last().expect("elevation");
        assert!(elevation.contains("Start-Process"));
        assert!(elevation.contains("-Verb RunAs"));
        assert!(elevation.contains("-Wait"));
        let script = allow.script.as_ref().expect("script");
        assert!(script.contains(
            "& netsh.exe @('advfirewall','firewall','delete','rule','name=AuraFolio IPv6')"
        ));
        assert!(script.contains(
            "& netsh.exe @('advfirewall','firewall','add','rule','name=AuraFolio IPv6','dir=in','action=allow','program=C:\\Program Files\\AuraFolio\\AuraFolio.exe','protocol=TCP')"
        ));
        assert!(script.ends_with("exit $LASTEXITCODE"));
        let revoke = plan.revoke.as_ref().expect("revoke");
        let revoke_script = revoke.script.as_ref().expect("revoke script");
        assert!(revoke_script.contains(
            "& netsh.exe @('advfirewall','firewall','delete','rule','name=AuraFolio IPv6')"
        ));
        assert!(!revoke_script.contains("'add'"));
    }

    #[test]
    fn macos_firewall_plan_stays_manual() {
        let plan = firewall_plan("darwin", "unused");
        assert_eq!(plan.mode, "manual");
        assert!(plan.allow.is_none());
        assert!(plan.revoke.is_none());
        assert!(plan.note.contains("macOS"));
    }

    #[test]
    fn firewall_apply_maps_uac_cancel_and_netsh_failure() {
        let plan = firewall_plan("win32", r"C:\Program Files\AuraFolio\AuraFolio.exe");
        let calls = std::cell::RefCell::new(0);
        let canceled = apply_firewall(&plan, &|_, timeout| {
            *calls.borrow_mut() += 1;
            assert_eq!(timeout, FIREWALL_TIMEOUT_MS);
            CommandOutput {
                code: UAC_CANCELLED,
                ..CommandOutput::default()
            }
        });
        assert!(!canceled.ok);
        assert_eq!(canceled.code, "uac-cancelled");
        assert!(firewall_failure(&canceled)["message"]
            .as_str()
            .unwrap()
            .contains("UAC"));
        assert_eq!(*calls.borrow(), 1);

        let denied = apply_firewall(&plan, &|_, _| CommandOutput {
            code: 5,
            stderr: "Access is denied.".to_string(),
            ..CommandOutput::default()
        });
        assert_eq!(denied.code, "firewall-failed");
        assert!(firewall_failure(&denied)["message"]
            .as_str()
            .unwrap()
            .contains("Access is denied"));

        let manual_plan = firewall_plan("darwin", "unused");
        let manual = apply_firewall(&manual_plan, &|_, _| {
            panic!("manual plan must not execute a command")
        });
        assert_eq!(manual.code, "manual");
        assert_eq!(manual.message, manual_plan.note);

        let revoked = revoke_firewall(&plan, &|_, _| CommandOutput {
            code: 1,
            stderr: "no rule".to_string(),
            ..CommandOutput::default()
        });
        assert_eq!(revoked.code, "firewall-failed");
    }

    #[test]
    fn timeout_exposes_three_reasons_and_evaluate_test_matches_electron() {
        let reasons = timeout_reasons();
        let list = reasons.as_array().expect("array");
        assert_eq!(list.len(), 3);
        assert_eq!(list[0]["code"], "router-isp");
        assert_eq!(list[1]["code"], "phone-no-ipv6");
        assert_eq!(list[2]["code"], "firewall-blocked");
        for reason in list {
            assert!(!reason["title"].as_str().unwrap().is_empty());
            assert!(!reason["hint"].as_str().unwrap().is_empty());
        }
        assert_eq!(
            evaluate_test(0, 0, 0, 5, TEST_TIMEOUT_MS),
            TestVerdict::Idle
        );
        assert_eq!(
            evaluate_test(1_000, 0, 0, 2_000, TEST_TIMEOUT_MS),
            TestVerdict::Waiting
        );
        assert_eq!(
            evaluate_test(1_000, 1_500, 0, 2_000, TEST_TIMEOUT_MS),
            TestVerdict::Verified
        );
        assert_eq!(
            evaluate_test(1_000, 1_500, 0, 1_000, TEST_TIMEOUT_MS),
            TestVerdict::Verified
        );
        assert_eq!(
            evaluate_test(1_000, 0, 0, 1_000 + TEST_TIMEOUT_MS, TEST_TIMEOUT_MS),
            TestVerdict::Timeout
        );
    }

    #[test]
    fn base64_encoder_decodes_to_utf16le() {
        let text = "& netsh.exe @('a') | Out-Null\r\nexit $LASTEXITCODE";
        let encoded = base64_utf16le(text);
        let bytes = decode_base64(&encoded);
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        assert_eq!(String::from_utf16(&units).expect("utf16"), text);
    }

    fn decode_base64(value: &str) -> Vec<u8> {
        let table = |byte: u8| -> Option<u8> {
            match byte {
                b'A'..=b'Z' => Some(byte - b'A'),
                b'a'..=b'z' => Some(byte - b'a' + 26),
                b'0'..=b'9' => Some(byte - b'0' + 52),
                b'+' => Some(62),
                b'/' => Some(63),
                _ => None,
            }
        };
        let bytes = value.as_bytes();
        let mut out = Vec::new();
        for chunk in bytes.chunks(4) {
            let mut values = [0u8; 4];
            for (index, byte) in chunk.iter().enumerate() {
                values[index] = if *byte == b'=' {
                    0
                } else {
                    table(*byte).expect("base64 alphabet")
                };
            }
            out.push((values[0] << 2) | (values[1] >> 4));
            if chunk.len() > 2 && chunk[2] != b'=' {
                out.push((values[1] << 4) | (values[2] >> 2));
            }
            if chunk.len() > 3 && chunk[3] != b'=' {
                out.push((values[2] << 6) | values[3]);
            }
        }
        out
    }
}
