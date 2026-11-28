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
}
