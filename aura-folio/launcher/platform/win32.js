'use strict'
const { spawn, execFile } = require('node:child_process')

function homeDir() {
  return process.env.USERPROFILE || '.'
}

function appDataDir() {
  return process.env.APPDATA || '.'
}

/** Start the dsh host. `cmd /C` is what resolves the npm shim on this OS. */
function spawnHost(args, env) {
  return spawn('cmd', ['/C', 'dsh', ...args], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
}

/**
 * Ports of dsh hosts that are already running (any profile). A second Host on
 * one machine degrades the API gateway: `/api/session/create` answers 403, so a
 * conversation can never start. Detecting that here turns a confusing silent
 * failure into a sentence the user can act on.
 */
function parsePorts(stdout) {
  return String(stdout)
    .split(/\r?\n/)
    .map((line) => Number(line.trim()))
    .filter((port) => Number.isInteger(port) && port > 0)
}

function findOtherHostPorts() {
  return new Promise((resolve) => {
    const script = [
      `$pids = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ` +
        `Where-Object { ($_.CommandLine -like '*dsh\\lib\\bin.js*') -or ($_.CommandLine -like '*dsh/lib/bin.js*') } | ` +
        'Select-Object -ExpandProperty ProcessId',
      'if (-not $pids) { exit 3 }',
      'Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ' +
        'Where-Object { $pids -contains $_.OwningProcess } | ' +
        'ForEach-Object { $_.LocalPort } | Sort-Object -Unique',
    ].join('; ')
    const proc = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    let out = ''
    proc.stdout.on('data', (chunk) => {
      out += chunk
    })
    proc.on('error', () => resolve([]))
    proc.on('exit', (code) => {
      if (code !== 0) {
        resolve([])
        return
      }
      resolve(parsePorts(out))
    })
  })
}

/**
 * Kill the host recorded in host.json when it still belongs to this profile.
 * `--profile` is the guard: a recorded pid may have been reused by something
 * else, and killing a stranger's process is worse than a leaked one.
 */
function killStaleHost(pid, profile) {
  return new Promise((resolve) => {
    const script =
      '$p = Get-CimInstance Win32_Process -Filter "ProcessId=' + pid + '" -ErrorAction SilentlyContinue; ' +
      // The recorded pid is the `cmd /C dsh` shim; the dsh host is its node child.
      // Killing only the shim leaves node holding port 1830, so the next launch hits
      // the busy page with no recovery path. taskkill /T kills the tree.
      "if ($p -and $p.CommandLine -like '*--profile " + profile + "*') { taskkill /PID " + pid + ' /T /F | Out-Null; exit 0 }; exit 3'
    const proc = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      stdio: 'ignore',
    })
    proc.on('exit', (code) => resolve(code === 0))
    proc.on('error', () => resolve(false))
  })
}

function killTree(pid) {
  return new Promise((resolve) => {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => resolve())
  })
}

/* ---- IPv6 direct: one program-scoped firewall rule, one elevation ---- */

const IPV6_FIREWALL_RULE = 'AuraFolio IPv6'

function ipv6RouteCommand() {
  // `ConvertTo-Json` keeps the parser honest: a localized `Get-NetRoute` table
  // would make the detection depend on the display language.
  return {
    file: 'powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Get-NetRoute -DestinationPrefix '::/0' -ErrorAction SilentlyContinue | Select-Object -First 1 | ConvertTo-Json -Compress",
    ],
  }
}

/**
 * Address metadata that os.networkInterfaces() cannot see: `SuffixOrigin`
 * distinguishes a stable SLAAC/DHCP address from a Windows temporary/privacy one
 * (`Random`), and `AddressState`/`SkipAsSource` rule out deprecated or
 * non-source rows. JSON keeps the parser independent of the display language.
 */
function ipv6AddressCommand() {
  return {
    file: 'powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Get-NetIPAddress -AddressFamily IPv6 -ErrorAction SilentlyContinue | Select-Object IPAddress,InterfaceAlias,SuffixOrigin,PrefixOrigin,AddressState,SkipAsSource | ConvertTo-Json -Compress",
    ],
  }
}

function parseDefaultRoute(stdout) {
  const text = String(stdout || '').trim()
  if (text === '') return null
  let data = null
  try {
    data = JSON.parse(text)
  } catch (_badJson) {
    return null
  }
  const route = Array.isArray(data) ? data[0] : data
  if (!route || typeof route !== 'object') return null
  const prefix = String(route.DestinationPrefix || route.destinationPrefix || '')
  if (prefix !== '::/0') return null
  return {
    nextHop: String(route.NextHop || route.nextHop || ''),
    ifIndex: Number(route.InterfaceIndex || route.interfaceIndex) || 0,
    metric: Number(route.RouteMetric || route.routeMetric) || 0,
  }
}

function psLiteral(value) {
  return "'" + String(value).replace(/'/g, "''") + "'"
}

/**
 * One UAC prompt, two netsh calls: deleting the same-name rule first makes the
 * add idempotent (netsh refuses a duplicate name), and `exit $LASTEXITCODE`
 * reports the add's result, not the cleanup's.
 */
function ipv6ElevationCommand(calls) {
  const lines = ["$ErrorActionPreference = 'SilentlyContinue'"]
  for (const args of calls) {
    lines.push('& netsh.exe @(' + args.map(psLiteral).join(',') + ') | Out-Null')
  }
  lines.push('exit $LASTEXITCODE')
  const script = lines.join('\r\n')
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const elevation =
    "try { $p = Start-Process -FilePath 'powershell.exe' -ArgumentList @(" +
    "'-NoProfile','-NonInteractive','-EncodedCommand','" +
    encoded +
    "') -Verb RunAs -Wait -PassThru -ErrorAction Stop; exit $p.ExitCode } catch { exit 1223 }"
  return {
    file: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-Command', elevation],
    script,
  }
}

function ipv6FirewallPlan(appPath) {
  // Program-scoped, not port-scoped: the rule follows this executable (the app
  // listens on an ephemeral proxy port), and it can never open a port for
  // unrelated processes.
  const add = [
    'advfirewall',
    'firewall',
    'add',
    'rule',
    'name=' + IPV6_FIREWALL_RULE,
    'dir=in',
    'action=allow',
    'program=' + String(appPath || ''),
    'protocol=TCP',
  ]
  const remove = ['advfirewall', 'firewall', 'delete', 'rule', 'name=' + IPV6_FIREWALL_RULE]
  return {
    platform: 'win32',
    mode: 'auto',
    rule: IPV6_FIREWALL_RULE,
    add: { file: 'netsh.exe', args: add },
    remove: { file: 'netsh.exe', args: remove },
    allow: ipv6ElevationCommand([remove, add]),
    revoke: ipv6ElevationCommand([remove]),
    note: '',
  }
}

module.exports = {
  name: 'win32',
  homeDir,
  appDataDir,
  spawnHost,
  findOtherHostPorts,
  // Exported for the platform test: port parsing is the part of this module
  // that can be verified without spawning PowerShell.
  parsePorts,
  killStaleHost,
  killTree,
  showAttention(win, dot) {
    if (!dot.isEmpty()) win.setOverlayIcon(dot, '会话完成')
  },
  clearAttention(win) {
    win.setOverlayIcon(null, '')
  },
  // IPv6 direct: exported so the test can assert the exact route probe, parsers
  // and firewall commands without ever executing them.
  IPV6_FIREWALL_RULE,
  ipv6RouteCommand,
  ipv6AddressCommand,
  parseDefaultRoute,
  ipv6FirewallPlan,
  ipv6ElevationCommand,
}
