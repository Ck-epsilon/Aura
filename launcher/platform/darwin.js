'use strict'
const { spawn, execFile, execFileSync } = require('node:child_process')
const os = require('node:os')
const path = require('node:path')

let dshBinary = null
let loginPath = null

/**
 * A GUI-launched macOS app does not inherit the login shell's PATH, so a
 * npm-global `dsh` is invisible to it. Ask the login shell once and cache it.
 */
function resolveDsh() {
  // Explicit override wins: a per-user install outside npm's global prefix, or
  // the platform test, which puts a stub dsh on PATH for the login shell to miss.
  if (process.env.AURAFOLIO_DSH) return process.env.AURAFOLIO_DSH
  if (dshBinary !== null) return dshBinary
  try {
    const found = execFileSync('/bin/zsh', ['-lc', 'command -v dsh'], { encoding: 'utf8' }).trim()
    dshBinary = found || 'dsh'
  } catch (_noLoginShell) {
    dshBinary = 'dsh'
  }
  return dshBinary
}

/**
 * The login shell's PATH, cached once.
 *
 * Resolving dsh is not enough on a GUI launch: `dsh plugin add` spawns pnpm
 * itself (`execa('pnpm')`), so the dsh child needs a PATH that can see the same
 * user-installed tools the terminal can. Without this, a machine with pnpm in
 * the terminal still fails plugin preparation with dsh's exit 127.
 */
function resolveLoginPath() {
  if (process.env.AURAFOLIO_DSH_PATH) return process.env.AURAFOLIO_DSH_PATH
  if (loginPath !== null) return loginPath
  try {
    loginPath = execFileSync('/bin/zsh', ['-lc', 'printenv PATH'], { encoding: 'utf8' }).trim()
  } catch (_noLoginShell) {
    loginPath = ''
  }
  return loginPath
}

function homeDir() {
  return os.homedir()
}

function appDataDir() {
  return path.join(os.homedir(), 'Library', 'Application Support')
}

function spawnHost(args, env) {
  const childEnv = { ...(env || {}) }
  const extra = resolveLoginPath()
  if (extra) {
    const current = String(childEnv.PATH || '')
    // Append, never replace: the inherited PATH keeps its existing resolution
    // order, and the login PATH only adds what LaunchServices left out.
    childEnv.PATH = current === '' ? extra : current + ':' + extra
  }
  return spawn(resolveDsh(), args, { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] })
}

/** Parsed from `ps -axo pid=,command=`: keeps the dsh host processes. */
function parseDshPids(stdout) {
  const pids = []
  for (const line of String(stdout).split('\n')) {
    if (!line.includes('dsh/lib/bin.js')) continue
    const pid = Number(line.trim().split(/\s+/)[0])
    if (Number.isInteger(pid) && pid > 1) pids.push(pid)
  }
  return pids
}

/** Parsed from `lsof -F pn`: listening ports owned by the given pids. */
function parseListeningPorts(stdout, pids) {
  const ports = new Set()
  let pid = 0
  for (const line of String(stdout).split('\n')) {
    if (line.startsWith('p')) {
      pid = Number(line.slice(1))
      continue
    }
    if (line.startsWith('n') && pids.includes(pid)) {
      const match = /:(\d+)$/.exec(line)
      if (match) ports.add(Number(match[1]))
    }
  }
  return [...ports]
}

/** Parsed from `ps -axo pid=,ppid=`: descendants first, so kills hit leaves. */
function parseKillOrder(stdout, root) {
  const children = new Map()
  for (const line of String(stdout).split('\n')) {
    const parts = line.trim().split(/\s+/)
    const child = Number(parts[0])
    const parent = Number(parts[1])
    if (!Number.isInteger(child) || !Number.isInteger(parent)) continue
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent).push(child)
  }
  const order = []
  const walk = (id) => {
    for (const kid of children.get(id) || []) {
      walk(kid)
      order.push(kid)
    }
  }
  walk(root)
  return order
}

/** Parsed from `ps -axo pid=,lstart=`: pid -> start time, the identity to re-check. */
function parseStartTimes(stdout, pids) {
  const wanted = new Set(pids)
  const times = new Map()
  for (const line of String(stdout).split('\n')) {
    const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line)
    if (!match) continue
    const pid = Number(match[1])
    if (!wanted.has(pid)) continue
    times.set(pid, match[2])
  }
  return times
}

/** Start times of the given pids; an empty map means "unknown", never a match. */
function startTimes(pids) {
  return new Promise((resolve) => {
    execFile('ps', ['-axo', 'pid=,lstart='], { maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      resolve(error ? new Map() : parseStartTimes(stdout, pids))
    })
  })
}

/** Pids whose command line runs the dsh host (any profile). */
function listDshPids() {
  return new Promise((resolve) => {
    execFile('ps', ['-axo', 'pid=,command='], { maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      resolve(error ? [] : parseDshPids(stdout))
    })
  })
}

/** Listening ports of those hosts; the same signal the win32 scan produces. */
function findOtherHostPorts() {
  return listDshPids().then(
    (pids) =>
      new Promise((resolve) => {
        if (pids.length === 0) {
          resolve([])
          return
        }
        execFile('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pn'], { maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
          if (error) {
            resolve([])
            return
          }
          resolve(parseListeningPorts(stdout, pids))
        })
      }),
  )
}

/** Same guard as win32: only kill the recorded pid when it still runs this profile. */
function killStaleHost(pid, profile) {
  return new Promise((resolve) => {
    execFile('ps', ['-p', String(pid), '-o', 'command='], (error, stdout) => {
      if (error || !String(stdout).includes('--profile ' + profile)) {
        resolve(false)
        return
      }
      try {
        process.kill(pid, 'SIGTERM')
        resolve(true)
      } catch (_gone) {
        resolve(false)
      }
    })
  })
}

function killTree(pid) {
  return new Promise((resolve) => {
    execFile('ps', ['-axo', 'pid=,ppid='], { maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      const order = error ? [] : parseKillOrder(stdout, pid)
      const all = order.concat([pid])
      const signal = (name, ids) => {
        for (const id of ids) {
          try {
            process.kill(id, name)
          } catch (_gone) {}
        }
      }
      // A pid is not an identity: three seconds is long enough for the OS to hand
      // this number to a stranger, and SIGKILL cannot be taken back. The start time
      // is read before the first signal and again before the escalation; only a pid
      // whose start time is unchanged still belongs to this tree. A pid whose start
      // time cannot be read is never escalated.
      startTimes(all).then((before) => {
        signal('SIGTERM', all)
        resolve()
        // Escalate like win32's taskkill /F: a wedged dsh ignores SIGTERM, and the
        // mac path must not be the weaker one.
        const escalate = setTimeout(() => {
          startTimes(all).then((after) => {
            signal(
              'SIGKILL',
              all.filter((id) => before.has(id) && after.get(id) === before.get(id)),
            )
          })
        }, 3000)
        if (typeof escalate.unref === 'function') escalate.unref()
      })
    })
  })
}

/* ---- IPv6 direct: detection is automatic, the firewall stays the user's ---- */

function ipv6RouteCommand() {
  // `netstat -rn -f inet6` lists `default <gateway> <flags> <netif>` on macOS;
  // the parser only needs the first default line.
  return { file: 'netstat', args: ['-rn', '-f', 'inet6'] }
}

function parseDefaultRoute(stdout) {
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (!/^default\s/.test(line)) continue
    const parts = line.trim().split(/\s+/)
    if (parts.length < 4) continue
    return { gateway: parts[1], flags: parts[2], iface: parts[3], nextHop: parts[1] }
  }
  return null
}

/**
 * macOS never gets an automatic rule: the application firewall lives behind
 * System Settings, which needs a person. The plan is data-only, so the panel can
 * show the exact instruction and no command is ever executed here.
 */
function ipv6FirewallPlan() {
  return {
    platform: 'darwin',
    mode: 'manual',
    rule: '',
    add: null,
    remove: null,
    allow: null,
    revoke: null,
    note:
      'macOS 不自动修改防火墙。若「系统设置 → 网络 → 防火墙」已开启，请允许 AuraFolio 接受传入连接；详见 docs/IPV6.md。',
  }
}

module.exports = {
  name: 'darwin',
  homeDir,
  appDataDir,
  spawnHost,
  findOtherHostPorts,
  killStaleHost,
  killTree,
  // Exported for the platform test: these four parsers are the whole macOS
  // logic that cannot be exercised on a Windows developer machine.
  parseDshPids,
  parseListeningPorts,
  parseKillOrder,
  parseStartTimes,
  showAttention() {
    const { app } = require('electron')
    if (app.dock) app.dock.setBadge('●')
  },
  clearAttention() {
    const { app } = require('electron')
    if (app.dock) app.dock.setBadge('')
  },
  // IPv6 direct: exported for scripts/test-ipv6.cjs.
  ipv6RouteCommand,
  parseDefaultRoute,
  ipv6FirewallPlan,
}
