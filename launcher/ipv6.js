'use strict'
/**
 * IPv6 direct mode: no tunnel, no account. A phone on its own carrier network
 * opens `http://[global-ipv6]:proxy-port/?p=pairing` and reaches this machine
 * directly.
 *
 * What this module owns:
 *   - address selection: only a *global* IPv6 address counts (no fe80::/10
 *     link-local, no fc00::/7 ULA, no loopback/multicast);
 *   - the default-route probe (delegated to ./platform for the OS command);
 *   - the firewall plan (Windows: one program-scoped rule; macOS: manual only);
 *   - the self-test verdict: the first paired request within 60 s means success.
 *
 * Every side effect is injected (`run`), so the test asserts the commands and
 * the parsers without ever adding a real firewall rule.
 */
const net = require('node:net')
const os = require('node:os')
const { spawn } = require('node:child_process')

// The phone is expected to open the QR within a minute; after that the proxy is
// stopped and the preference is not saved.
const TEST_TIMEOUT_MS = 60000
const ROUTE_TIMEOUT_MS = 15000
// The UAC prompt has no timeout of its own: a person may take a while to answer.
const FIREWALL_TIMEOUT_MS = 180000
// ERROR_CANCELLED: returned by the elevation script when the UAC prompt is denied.
const UAC_CANCELLED = 1223

function platformModule(name) {
  if (name === 'win32') return require('./platform/win32')
  if (name === 'darwin') return require('./platform/darwin')
  return null
}

/** First 16-bit group of an IPv6 literal, or -1 when it is not an IPv6 literal. */
function firstHextet(address) {
  const clean = String(address || '').split('%')[0].trim()
  const first = clean.split(':')[0]
  if (first === '') return 0
  const value = parseInt(first, 16)
  return Number.isFinite(value) ? value : -1
}

/**
 * A globally routable IPv6 address. Excluded, precisely:
 *   ::, ::1              unspecified / loopback (and ::ffff: IPv4-mapped)
 *   fe80::/10            link-local
 *   fc00::/7             unique-local (ULA)
 *   fec0::/10            deprecated site-local
 *   ff00::/8             multicast
 * The address may carry a zone id (`fe80::1%12`); the zone never travels in a URL.
 */
function isGlobalIpv6(address) {
  const clean = String(address || '').split('%')[0].trim()
  if (!net.isIPv6(clean)) return false
  const first = firstHextet(clean)
  if (first <= 0) return false
  if ((first & 0xffc0) === 0xfe80) return false
  if ((first & 0xfe00) === 0xfc00) return false
  if ((first & 0xffc0) === 0xfec0) return false
  if ((first & 0xff00) === 0xff00) return false
  return true
}

/**
 * Global IPv6 addresses of every non-internal interface. `os.networkInterfaces()`
 * is the cross-platform enumerator; the result shape is also what the test fakes.
 */
function globalAddresses(interfaces) {
  const out = []
  const seen = new Set()
  for (const iface of Object.keys(interfaces || {})) {
    for (const entry of interfaces[iface] || []) {
      if (!entry || entry.internal) continue
      const family = entry.family
      if (family !== 'IPv6' && family !== 6) continue
      const address = String(entry.address || '').split('%')[0].trim()
      if (!isGlobalIpv6(address) || seen.has(address)) continue
      seen.add(address)
      out.push({ iface: String(iface), address })
    }
  }
  return out
}

/** `http://[addr]:port` — the origin the phone must open. */
function ipv6Origin(address, port) {
  const clean = String(address || '')
    .trim()
    .replace(/^\[|\]$/g, '')
    .split('%')[0]
  return 'http://[' + clean + ']:' + String(port)
}

/** The pairing URL, byte-for-byte the shape the QR encodes. */
function ipv6Url(address, port, pairing) {
  return ipv6Origin(address, port) + '/?p=' + encodeURIComponent(String(pairing || ''))
}

/**
 * Run one command and collect its output. Never rejects: a missing command is a
 * result with `code: -1` and an `error` string, which the callers map to the
 * "no IPv6 default route" / "firewall failed" reasons.
 */
function runCommand(file, args, { timeoutMs = ROUTE_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let proc = null
    let timer = null
    const finish = (code, error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve({ code, stdout, stderr, error: error || '' })
    }
    try {
      proc = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: '', error: String((error && error.message) || error) })
      return
    }
    timer = setTimeout(() => {
      try {
        proc.kill()
      } catch (_gone) {}
      finish(-1, 'timeout after ' + timeoutMs + ' ms')
    }, timeoutMs)
    proc.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    proc.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    proc.on('error', (error) => finish(-1, String((error && error.message) || error)))
    proc.on('close', (code) => finish(typeof code === 'number' ? code : -1, ''))
  })
}

/**
 * Read-only detection. Returns
 *   { supported, addresses: [{ iface, address }], defaultRoute, reason, platform }
 * `reason` is '' when supported, otherwise one of
 *   no-global-address | no-default-route | unsupported-platform.
 */
async function detect({ platform = process.platform, interfaces = os.networkInterfaces(), run = runCommand } = {}) {
  const addresses = globalAddresses(interfaces)
  const module = platformModule(platform)
  let defaultRoute = null
  let routeError = ''
  if (module && typeof module.ipv6RouteCommand === 'function') {
    const command = module.ipv6RouteCommand()
    const result = await run(command.file, command.args)
    if (result.code === 0) {
      defaultRoute = module.parseDefaultRoute(result.stdout)
      if (!defaultRoute) routeError = 'route output did not contain a ::/0 entry'
    } else {
      routeError = String(result.stderr || result.error || 'exit code ' + result.code)
        .trim()
        .slice(0, 300)
    }
  } else {
    routeError = 'unsupported platform: ' + platform
  }
  let reason = ''
  if (addresses.length === 0) reason = 'no-global-address'
  else if (!defaultRoute) reason = 'no-default-route'
  else if (!module) reason = 'unsupported-platform'
  return {
    supported: addresses.length > 0 && Boolean(defaultRoute) && Boolean(module),
    addresses,
    defaultRoute,
    reason,
    platform,
    routeError,
  }
}

/** The sentence the panel shows for a failed detection. */
function detectionFailure(detection) {
  const reason = (detection && detection.reason) || ''
  const table = {
    'no-global-address': {
      code: 'no-global-address',
      message: '本机没有全局 IPv6 地址',
      hint: '在系统网络设置里确认已启用 IPv6；只有公网地址才能从手机蜂窝网络直连。',
    },
    'no-default-route': {
      code: 'no-default-route',
      message: '无 IPv6 默认路由',
      hint: '路由器/运营商没有下发可用的 IPv6 默认路由，换用隧道模式或联系运营商。',
    },
    'unsupported-platform': {
      code: 'unsupported-platform',
      message: '当前系统不支持 IPv6 直连',
      hint: 'AuraFolio 只实现了 Windows 与 macOS 的检测和放行。',
    },
  }
  return (
    table[reason] || {
      code: reason || 'unavailable',
      message: 'IPv6 直连不可用',
      hint: '先在系统里确认 IPv6 可用，再重新检测。',
    }
  )
}

/**
 * The OS's firewall plan. Windows returns executable commands (`allow` runs one
 * elevated add, `revoke` one elevated delete); macOS returns `mode: 'manual'`
 * because the system firewall only accepts user-driven changes.
 */
function firewallPlan(platform, appPath) {
  const module = platformModule(platform)
  if (!module || typeof module.ipv6FirewallPlan !== 'function') {
    return {
      platform,
      mode: 'manual',
      rule: '',
      add: null,
      remove: null,
      allow: null,
      revoke: null,
      note: '当前系统不支持自动放行，请手动允许 AuraFolio 的入站连接。',
    }
  }
  return module.ipv6FirewallPlan(appPath)
}

/** Execute a plan (test injects `run`; the real app uses runCommand). */
function applyFirewall(plan, { run = runCommand } = {}) {
  if (!plan || plan.mode !== 'auto' || !plan.allow) {
    return Promise.resolve({
      ok: false,
      mode: (plan && plan.mode) || 'manual',
      code: 'manual',
      message: (plan && plan.note) || '需要手动放行防火墙',
    })
  }
  return run(plan.allow.file, plan.allow.args, { timeoutMs: FIREWALL_TIMEOUT_MS }).then((result) => {
    if (result.code === 0) return { ok: true, mode: 'auto', rule: plan.rule || '' }
    if (result.code === UAC_CANCELLED) {
      return { ok: false, mode: 'auto', code: 'uac-cancelled', message: 'UAC 提权被取消，防火墙规则没有添加' }
    }
    return {
      ok: false,
      mode: 'auto',
      code: 'firewall-failed',
      message:
        String(result.stderr || result.error || 'netsh 退出码 ' + result.code)
          .trim()
          .slice(0, 400) || 'netsh 失败',
    }
  })
}

/** Undo the rule. macOS answers `manual` (there is nothing we wrote to undo). */
function revokeFirewall(plan, { run = runCommand } = {}) {
  if (!plan || plan.mode !== 'auto' || !plan.revoke) {
    return Promise.resolve({
      ok: false,
      mode: (plan && plan.mode) || 'manual',
      code: 'manual',
      message: (plan && plan.note) || '没有可撤销的自动规则',
    })
  }
  return run(plan.revoke.file, plan.revoke.args, { timeoutMs: FIREWALL_TIMEOUT_MS }).then((result) => {
    if (result.code === 0) return { ok: true, mode: 'auto', rule: plan.rule || '' }
    if (result.code === UAC_CANCELLED) return { ok: false, mode: 'auto', code: 'uac-cancelled', message: 'UAC 提权被取消' }
    return {
      ok: false,
      mode: 'auto',
      code: 'firewall-failed',
      message:
        String(result.stderr || result.error || 'netsh 退出码 ' + result.code)
          .trim()
          .slice(0, 400) || 'netsh 失败',
    }
  })
}

/** Map an applyFirewall/revokeFirewall result to what the panel prints. */
function firewallFailure(result) {
  const code = (result && result.code) || 'firewall-failed'
  if (code === 'uac-cancelled') {
    return {
      code,
      message: 'UAC 提权被取消，防火墙规则没有添加',
      hint: '再点一次「启用并测试」，并在系统弹窗里点「是」。',
    }
  }
  if (code === 'manual') {
    return {
      code,
      message: (result && result.message) || '需要手动放行防火墙',
      hint: '按 docs/IPV6.md 的说明在系统设置里允许 AuraFolio。',
    }
  }
  return {
    code,
    message: '防火墙规则添加失败：' + ((result && result.message) || '未知错误'),
    hint: '用管理员 PowerShell 执行放行命令，或先点「撤销防火墙放行」再重试。',
  }
}

/**
 * The three reasons a 60-second silence can have. They are deliberately all shown
 * together: from this machine it is impossible to tell which side dropped the
 * packet, so the panel gives the user one test per link in the chain.
 */
function timeoutReasons() {
  return [
    {
      code: 'router-isp',
      title: '路由器 / 运营商封了入站',
      hint: '检查路由器的 IPv6 防火墙是否允许入站；部分运营商只给 CGNAT 或默认封禁入站。',
    },
    {
      code: 'phone-no-ipv6',
      title: '手机没有 IPv6',
      hint: '用蜂窝网络（关闭 Wi-Fi）再试；运营商 APN 需要开启 IPv6。',
    },
    {
      code: 'firewall-blocked',
      title: '本机防火墙未放行',
      hint: 'Windows 上确认「AuraFolio IPv6」入站规则存在；macOS 需在系统设置里允许 AuraFolio。',
    },
  ]
}

/**
 * The self-test verdict. `pairedAt` is set when a request carries the pairing
 * code; `lastRequestAt` covers every later paired request. Either one at or
 * after `startedAt` is proof the phone reached this proxy.
 */
function evaluateTest({ startedAt = 0, pairedAt = 0, lastRequestAt = 0, now = Date.now(), timeoutMs = TEST_TIMEOUT_MS } = {}) {
  if (!startedAt) return { phase: 'idle' }
  if (Math.max(pairedAt || 0, lastRequestAt || 0) >= startedAt) return { phase: 'verified' }
  if (now - startedAt >= timeoutMs) return { phase: 'timeout', remainingMs: 0 }
  return { phase: 'waiting', remainingMs: timeoutMs - (now - startedAt) }
}

module.exports = {
  TEST_TIMEOUT_MS,
  UAC_CANCELLED,
  isGlobalIpv6,
  globalAddresses,
  ipv6Origin,
  ipv6Url,
  runCommand,
  detect,
  detectionFailure,
  firewallPlan,
  applyFirewall,
  revokeFirewall,
  firewallFailure,
  timeoutReasons,
  evaluateTest,
}
