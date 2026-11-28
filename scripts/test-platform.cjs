'use strict'
/**
 * Platform-seam test: the parsers that cannot be exercised on a Windows
 * developer machine, plus the two operations that actually cross the OS
 * boundary — spawning the host and killing its process tree.
 *
 * Runs on Windows and macOS (CI runs it on both); exits 1 on any failure.
 */
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const root = path.join(__dirname, '..')
const checks = []

function check(name, fn) {
  try {
    fn()
    checks.push({ name, ok: true })
  } catch (error) {
    checks.push({ name, ok: false, error: String((error && error.message) || error) })
  }
}

/* ---- parsers: pure functions, same result on every OS ---- */

const darwin = require(path.join(root, 'launcher', 'platform', 'darwin.js'))
const win32 = require(path.join(root, 'launcher', 'platform', 'win32.js'))

check('darwin.parseDshPids keeps only dsh hosts', () => {
  const stdout = [
    '  111 /usr/local/bin/node /usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js --profile aurafolio',
    '  222 /usr/bin/vim notes.md',
    '  333 node /opt/x/dsh/lib/bin.js --profile other',
    '  bad line',
  ].join('\n')
  assert.deepStrictEqual(darwin.parseDshPids(stdout), [111, 333])
})

check('darwin.parseListeningPorts maps lsof p/n lines to ports of our pids', () => {
  const stdout = ['p111', 'n127.0.0.1:1830', 'n*:1831', 'p222', 'n127.0.0.1:9999'].join('\n')
  assert.deepStrictEqual(darwin.parseListeningPorts(stdout, [111]).sort(), [1830, 1831])
})

check('darwin.parseKillOrder is deepest-first', () => {
  const stdout = ['100 1', '200 100', '300 200', '400 1'].join('\n')
  assert.deepStrictEqual(darwin.parseKillOrder(stdout, 100), [300, 200])
})

check('win32.parsePorts ignores blank and non-numeric lines', () => {
  assert.deepStrictEqual(win32.parsePorts('1830\r\n\r\nnope\n1831\n'), [1830, 1831])
})

/* ---- spawnHost: a stub dsh proves the command line reaches the OS ---- */

function platformModule() {
  return process.platform === 'darwin' ? darwin : win32
}

function withStubDsh(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-dsh-'))
  const stub = path.join(dir, process.platform === 'darwin' ? 'dsh' : 'dsh.cmd')
  const body =
    process.platform === 'darwin'
      ? '#!/bin/sh\necho "STUB-OK $@"\n'
      : '@echo off\r\necho STUB-OK %*\r\n'
  fs.writeFileSync(stub, body)
  if (process.platform !== 'darwin') {
    // cmd resolves .cmd from PATH; the file needs no shebang on Windows.
  } else {
    fs.chmodSync(stub, 0o755)
  }
  const previousPath = process.env.PATH
  const previousDsh = process.env.AURAFOLIO_DSH
  process.env.PATH = dir + path.delimiter + previousPath
  if (process.platform === 'darwin') process.env.AURAFOLIO_DSH = stub
  return () => {
    process.env.PATH = previousPath
    if (previousDsh === undefined) delete process.env.AURAFOLIO_DSH
    else process.env.AURAFOLIO_DSH = previousDsh
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function readHead(child, timeoutMs) {
  return new Promise((resolve) => {
    let out = ''
    const timer = setTimeout(() => resolve(out), timeoutMs)
    const onData = (chunk) => {
      out += chunk
      if (out.includes('STUB-OK')) {
        clearTimeout(timer)
        resolve(out)
      }
    }
    child.stdout.on('data', onData)
    child.on('error', () => {
      clearTimeout(timer)
      resolve(out)
    })
  })
}

async function testSpawnHost(cleanup) {
  const platform = platformModule()
  const child = platform.spawnHost(['--version'], { ...process.env })
  const out = await readHead(child, 8000)
  try {
    child.kill()
  } catch (_gone) {}
  if (!out.includes('STUB-OK')) {
    throw new Error('stub dsh did not receive the command line: ' + JSON.stringify(out))
  }
  if (!out.includes('--version')) {
    throw new Error('arguments were dropped: ' + JSON.stringify(out))
  }
}

/* ---- killTree: parent + grandchild must both die ---- */

function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (_gone) {
    return false
  }
}

function waitDead(pids, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now()
    const tick = () => {
      const alive = pids.filter(pidAlive)
      if (alive.length === 0) {
        resolve([])
        return
      }
      if (Date.now() - started > timeoutMs) {
        resolve(alive)
        return
      }
      setTimeout(tick, 150)
    }
    tick()
  })
}

async function testKillTree() {
  const child = spawn(
    process.execPath,
    [
      '-e',
      'const {spawn}=require("child_process");' +
        'const c=spawn(process.execPath,["-e","setInterval(()=>{},1000)"]);' +
        'console.log(c.pid);' +
        'setInterval(()=>{},1000)',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  )
  const grandchild = await new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => reject(new Error('no grandchild pid')), 5000)
    child.stdout.on('data', (chunk) => {
      out += chunk
      const match = /(\d+)/.exec(out)
      if (match) {
        clearTimeout(timer)
        resolve(Number(match[1]))
      }
    })
  })
  await platformModule().killTree(child.pid)
  const alive = await waitDead([child.pid, grandchild], 6000)
  if (alive.length > 0) throw new Error('processes survived killTree: ' + alive.join(','))
}

async function main() {
  const cleanup = withStubDsh()
  try {
    await testSpawnHost(cleanup)
    checks.push({ name: 'spawnHost reaches the OS ' + process.platform, ok: true })
  } catch (error) {
    checks.push({ name: 'spawnHost reaches the OS ' + process.platform, ok: false, error: String(error.message) })
  }
  try {
    await testKillTree()
    checks.push({ name: 'killTree kills parent and grandchild ' + process.platform, ok: true })
  } catch (error) {
    checks.push({ name: 'killTree kills parent and grandchild ' + process.platform, ok: false, error: String(error.message) })
  }
  cleanup()

  const failed = checks.filter((item) => !item.ok)
  console.log(JSON.stringify({ pass: failed.length === 0, platform: process.platform, checks }, null, 2))
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.log(JSON.stringify({ pass: false, error: String((error && error.message) || error) }))
  process.exit(1)
})
