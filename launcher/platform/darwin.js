'use strict'
const { spawn, execFile, execFileSync } = require('node:child_process')
const os = require('node:os')
const path = require('node:path')

let dshBinary = null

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

function homeDir() {
  return os.homedir()
}

function appDataDir() {
  return path.join(os.homedir(), 'Library', 'Application Support')
}

function spawnHost(args, env) {
  return spawn(resolveDsh(), args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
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
      const signal = (name) => {
        for (const id of all) {
          try {
            process.kill(id, name)
          } catch (_gone) {}
        }
      }
      signal('SIGTERM')
      resolve()
      // Escalate like win32's taskkill /F: a wedged dsh ignores SIGTERM, and the
      // mac path must not be the weaker one.
      const escalate = setTimeout(() => signal('SIGKILL'), 3000)
      if (typeof escalate.unref === 'function') escalate.unref()
    })
  })
}

module.exports = {
  name: 'darwin',
  homeDir,
  appDataDir,
  spawnHost,
  findOtherHostPorts,
  killStaleHost,
  killTree,
  // Exported for the platform test: these three parsers are the whole macOS
  // logic that cannot be exercised on a Windows developer machine.
  parseDshPids,
  parseListeningPorts,
  parseKillOrder,
  showAttention() {
    const { app } = require('electron')
    if (app.dock) app.dock.setBadge('●')
  },
  clearAttention() {
    const { app } = require('electron')
    if (app.dock) app.dock.setBadge('')
  },
}
