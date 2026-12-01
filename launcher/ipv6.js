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

/**
 * Stable-source address selection.
 *
 * Windows temporary/privacy addresses carry `SuffixOrigin: Random`; a stable
 * SLAAC address carries `LinkLayerAddress`, DHCP carries `Dhcp`, a manual one
 * `Manual`. The score prefers a stable, preferred, non-SkipAsSource address and
 * deprioritizes temporary, deprecated, virtual-interface and non-source rows.
 * The chosen address and the reason travel to the panel, so "which one and why"
 * is answered by data, not by guessing from the first entry.
 */
const STABLE_SUFFIX_ORIGINS = new Set(['linklayeraddress', 'dhcp', 'manual', 'wellknown'])
// `ConvertTo-Json` serializes these two enums as NUMBERS. The CIM numbering is not
// the .NET one: measured on Windows 11 (2408:… Link → 4, Random → 5). Comparing the
// raw number against the string names silently classified every address as
// "unknown" — and unknown was treated as stable, so a rotating privacy address
// could be advertised as the phone link. Normalize before any comparison.
const SUFFIX_ORIGIN_NUMBERS = { 0: 'other', 1: 'manual', 2: 'wellknown', 3: 'dhcp', 4: 'linklayeraddress', 5: 'random' }
const PREFIX_ORIGIN_NUMBERS = { 0: 'other', 1: 'manual', 2: 'wellknown', 3: 'dhcp', 4: 'routeradvertisement' }

function normalizeOrigin(value, table) {
  const raw = String(value == null ? '' : value).trim().toLowerCase()
  if (/^\d+$/.test(raw) && table[raw]) return table[raw]
  return raw
}
const VIRTUAL_IFACE_PATTERN = /(vethernet|wsl|docker|hyper-v|vmware|virtualbox|loopback|teredo|isatap|bluetooth|tap-|tun-)/i

function normalizeAddress(address) {
  return String(address || '')
    .split('%')[0]
    .trim()
    .toLowerCase()
}

function addressMetadata(entry) {
  const suffix = normalizeOrigin(entry && entry.suffixOrigin, SUFFIX_ORIGIN_NUMBERS)
  const prefix = normalizeOrigin(entry && entry.prefixOrigin, PREFIX_ORIGIN_NUMBERS)
  const state = String((entry && entry.state) || '').toLowerCase()
  const hasMeta = Boolean(suffix || prefix || state)
  const metadataMissing = Boolean(entry && entry.metadataMissing)
  const temporary = suffix === 'random' || suffix === 'randomdhcp'
  const suffixKnown = STABLE_SUFFIX_ORIGINS.has(suffix) || temporary
  const skipped = Boolean(entry && entry.skipAsSource)
  let score = 0
  const reasons = []
  if (metadataMissing) {
    // Stable-only policy cannot be verified without the OS metadata. Fail closed
    // on Windows rather than silently binding whatever os.networkInterfaces saw.
    score -= 60
    reasons.push('地址元数据不可用')
  } else if (!hasMeta) {
    reasons.push('没有地址元数据，按接口顺序')
  } else if (temporary) {
    score -= 40
    reasons.push('临时/隐私地址（SuffixOrigin=' + entry.suffixOrigin + '）')
  } else if (STABLE_SUFFIX_ORIGINS.has(suffix)) {
    score += 40
    reasons.push('稳定来源（SuffixOrigin=' + entry.suffixOrigin + '）')
  } else {
    // Fail closed: an origin this build cannot name might be the rotating one.
    score -= 20
    reasons.push('来源未知（SuffixOrigin=' + (entry.suffixOrigin || '—') + '）')
  }
  if (state === 'preferred') {
    score += 10
    reasons.push('状态 Preferred')
  } else if (state === 'deprecated') {
    score -= 30
    reasons.push('地址已弃用（Deprecated）')
  } else if (state === 'tentative' || state === 'duplicate' || state === 'invalid') {
    score -= 50
    reasons.push('地址不可用（' + entry.state + '）')
  }
  if (skipped) {
    score -= 15
    reasons.push('SkipAsSource')
  }
  if (prefix === 'routeradvertisement') {
    score += 5
    reasons.push('前缀来自路由器通告')
  }
  if (VIRTUAL_IFACE_PATTERN.test(String((entry && entry.iface) || ''))) {
    score -= 10
    reasons.push('虚拟/隧道接口')
  }
  return {
    score,
    temporary,
    // No metadata is treated as stable: assuming "temporary" on macOS/Linux
    // would show a warning on every connection there.
    // A named-but-temporary origin is stable=false; an unnamed origin is also
    // stable=false. Only "no metadata at all" keeps the macOS/Linux behaviour.
    stable: !metadataMissing && (!hasMeta || (suffixKnown && !temporary && state !== 'deprecated' && !skipped)),
    originLabel: originLabelFor(suffix),
    reason: reasons.join('；'),
  }
}

function originLabelFor(suffix) {
  const value = normalizeOrigin(suffix, SUFFIX_ORIGIN_NUMBERS)
  if (value === 'linklayeraddress') return 'EUI-64'
  if (value === 'dhcp') return 'DHCP'
  if (value === 'manual') return '手动'
  if (value === 'wellknown') return 'WellKnown'
  if (value === 'random' || value === 'randomdhcp') return '临时'
  return '未知'
}

/** Rank candidates without mutating the caller's array. */
function rankAddresses(addresses) {
  return (Array.isArray(addresses) ? addresses : [])
    .map((entry, index) => ({ ...entry, ...addressMetadata(entry), index }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
}

/**
 * The address the phone URL should use, plus why it won.
 *
 * `stableOnly` is the product default: a temporary/random address is never
 * silently promoted to the phone link. No stable candidate means unavailable
 * (`reason: 'no-stable-address'`), and the caller must offer the tunnel or ask
 * the router/system for a stable address instead.
 */
function chooseAddress(addresses, { stableOnly = true } = {}) {
  const ranked = rankAddresses(addresses)
  const stable = ranked.filter((item) => item.stable)
  const chosen = stableOnly ? stable[0] || null : stable[0] || ranked[0] || null
  const available = Boolean(chosen && (!stableOnly || chosen.stable))
  return {
    chosen: chosen
      ? {
          address: chosen.address,
          iface: chosen.iface,
          reason: chosen.reason,
          temporary: chosen.temporary,
          stable: chosen.stable,
          suffixOrigin: chosen.suffixOrigin || '',
          originLabel: chosen.originLabel || originLabelFor(chosen.suffixOrigin),
          state: chosen.state || '',
        }
      : null,
    available,
    temporary: Boolean(chosen && chosen.temporary),
    stableCount: stable.length,
    metadataMissing: ranked.length > 0 && ranked.every((item) => item.metadataMissing),
    reason: chosen
      ? chosen.reason
      : ranked.length
        ? '没有稳定的 IPv6 地址（no-stable-address）'
        : '没有全局 IPv6 地址',
    ranked,
  }
}

/**
 * Parenthesised for tests: a rotation decision must be a pure function of the
 * current address and the current interface table. It deliberately does not
 * churn on every ranking wobble: a still-present stable address is kept; a
 * temporary/deprecated current address yields as soon as a stable one exists.
 */
function rotationDecision({ current = '', addresses = [], currentTemporary = false } = {}) {
  const ranked = rankAddresses(addresses)
  const key = normalizeAddress(current)
  const currentEntry = ranked.find((item) => normalizeAddress(item.address) === key) || null
  const stable = ranked.filter((item) => item.stable)
  const best = stable[0] || null
  if (!best) {
    // No stable candidate. A temporary address is never a fallback: either the
    // old address vanished entirely or only privacy/random addresses remain.
    if (ranked.length === 0) {
      return {
        action: 'vanished',
        address: '',
        temporary: false,
        stable: false,
        reason: '没有全局 IPv6 地址',
        previous: current,
      }
    }
    const allMissing = ranked.every((item) => item.metadataMissing)
    if (allMissing && (currentEntry || current)) {
      // The OS query failed, not the network. Keep the working link rather than
      // dropping it on an unverifiable reading; the panel can show the warning.
      return {
        action: 'keep',
        address: currentEntry ? currentEntry.address : current,
        temporary: false,
        stable: false,
        reason: '地址元数据不可用，保持当前地址',
      }
    }
    if (currentEntry && currentEntry.stable) {
      // Defensive: stable filter and currentEntry.stable cannot disagree, but a
      // caller may pass a hand-built entry table.
      return {
        action: 'keep',
        address: currentEntry.address,
        temporary: false,
        stable: true,
        reason: currentEntry.reason,
      }
    }
    return {
      action: 'unavailable',
      address: '',
      temporary: false,
      stable: false,
      reason: '只有临时/随机 IPv6 地址；需要稳定地址（no-stable-address）',
      previous: current,
    }
  }
  if (currentEntry && currentEntry.stable) {
    // Keep the address already in the QR even if another stable one scores
    // higher: rebinding would invalidate the link for no user-visible gain.
    return {
      action: 'keep',
      address: currentEntry.address,
      temporary: false,
      stable: true,
      reason: currentEntry.reason,
    }
  }
  if (currentEntry) {
    return {
      action: 'rebind',
      address: best.address,
      temporary: false,
      stable: true,
      reason: '临时/弃用地址替换为稳定地址：' + best.reason,
      previous: current,
    }
  }
  return {
    action: key ? 'rebind' : 'keep',
    address: best.address,
    temporary: false,
    stable: true,
    reason: (key ? '原地址已不存在；' : '') + best.reason,
    previous: key ? current : '',
    currentTemporary: Boolean(currentTemporary),
  }
}

/**
 * `Get-NetIPAddress` rows, merged by address. Unknown/extra shapes are ignored
 * rather than thrown: a localized or upgraded PowerShell must degrade to the
 * os.networkInterfaces() view, not break phone access.
 */
function parseAddressDetails(stdout) {
  const text = String(stdout || '').trim()
  if (text === '') return []
  let data = null
  try {
    data = JSON.parse(text)
  } catch (_badJson) {
    return []
  }
  const rows = Array.isArray(data) ? data : [data]
  const out = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const address = String(row.IPAddress || row.ipAddress || row.address || '')
      .split('%')[0]
      .trim()
    if (!net.isIPv6(address)) continue
    const skipRaw = row.SkipAsSource !== undefined ? row.SkipAsSource : row.skipAsSource
    out.push({
      address,
      iface: String(row.InterfaceAlias || row.interfaceAlias || ''),
      suffixOrigin: String(row.SuffixOrigin || row.suffixOrigin || ''),
      prefixOrigin: String(row.PrefixOrigin || row.prefixOrigin || ''),
      state: String(row.AddressState || row.addressState || ''),
      skipAsSource: skipRaw === true || String(skipRaw).toLowerCase() === 'true',
    })
  }
  return out
}

/** Join metadata onto the address list without changing addresses that missed it. */
function mergeAddressDetails(addresses, details) {
  const byAddress = new Map()
  for (const row of details || []) byAddress.set(normalizeAddress(row.address), row)
  return (Array.isArray(addresses) ? addresses : []).map((entry) => {
    const row = byAddress.get(normalizeAddress(entry.address))
    if (!row) return entry
    return { ...entry, ...row }
  })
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
 *   { supported, addresses, chosen, temporary, addressReason, defaultRoute, reason, platform }
 * `reason` is '' when supported, otherwise one of
 *   no-global-address | no-stable-address | no-default-route | unsupported-platform.
 *
 * `addressDetails: true` also asks Windows for Get-NetIPAddress metadata, so the
 * chosen address can prefer a stable source over a temporary privacy address.
 * It is opt-in to keep the default detection at one OS command (the original
 * route probe), which is what the pre-existing tests assert.
 */
async function detect({
  platform = process.platform,
  interfaces = os.networkInterfaces(),
  run = runCommand,
  addressDetails = false,
} = {}) {
  let addresses = globalAddresses(interfaces)
  const module = platformModule(platform)
  let detailError = ''
  if (addressDetails && module && typeof module.ipv6AddressCommand === 'function' && addresses.length > 0) {
    const command = module.ipv6AddressCommand()
    const result = await run(command.file, command.args)
    let complete = false
    if (result.code === 0) {
      const details = parseAddressDetails(result.stdout)
      addresses = mergeAddressDetails(addresses, details)
      complete = details.length > 0
      if (!complete) detailError = 'address output had no usable IPv6 rows'
    } else {
      detailError = String(result.stderr || result.error || 'exit code ' + result.code)
        .trim()
        .slice(0, 300)
    }
    if (!complete) {
      // Stable-only needs the OS metadata to tell Random from EUI-64/DHCP. A
      // failed query fails closed instead of guessing "stable" from the address.
      addresses = addresses.map((entry) => ({ ...entry, metadataMissing: true }))
    }
  }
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
  const choice = chooseAddress(addresses)
  let reason = ''
  if (addresses.length === 0) reason = 'no-global-address'
  else if (choice.stableCount === 0) reason = 'no-stable-address'
  else if (!defaultRoute) reason = 'no-default-route'
  else if (!module) reason = 'unsupported-platform'
  return {
    // Stable-only: a machine with only temporary/privacy addresses cannot host
    // the direct phone link; the panel offers the tunnel instead.
    supported: choice.stableCount > 0 && Boolean(defaultRoute) && Boolean(module),
    addresses,
    chosen: choice.chosen,
    temporary: false,
    addressReason: choice.reason,
    stableCount: choice.stableCount,
    metadataMissing: choice.metadataMissing,
    detailError,
    defaultRoute,
    reason,
    platform,
    routeError,
  }
}

/**
 * A lighter query for the rotation watcher: addresses + stability, no route
 * probe. Windows gets the Get-NetIPAddress metadata; other platforms use the
 * interface table and treat unknown sources as stable.
 */
async function probeAddresses({
  platform = process.platform,
  interfaces = os.networkInterfaces(),
  run = runCommand,
} = {}) {
  let addresses = globalAddresses(interfaces)
  const module = platformModule(platform)
  let detailError = ''
  if (module && typeof module.ipv6AddressCommand === 'function' && addresses.length > 0) {
    const command = module.ipv6AddressCommand()
    const result = await run(command.file, command.args)
    let complete = false
    if (result.code === 0) {
      const details = parseAddressDetails(result.stdout)
      addresses = mergeAddressDetails(addresses, details)
      complete = details.length > 0
    } else {
      detailError = String(result.stderr || result.error || 'exit code ' + result.code)
        .trim()
        .slice(0, 300)
    }
    if (!complete) addresses = addresses.map((entry) => ({ ...entry, metadataMissing: true }))
  }
  const choice = chooseAddress(addresses)
  return {
    addresses,
    chosen: choice.chosen,
    available: choice.available,
    temporary: false,
    reason: choice.reason,
    stableCount: choice.stableCount,
    metadataMissing: choice.metadataMissing,
    detailError,
  }
}

/** The sentence the panel shows for a failed detection. */
function detectionFailure(detection) {
  if (detection && detection.metadataMissing) {
    return {
      code: 'address-metadata-unavailable',
      message: '无法读取 IPv6 地址元数据',
      hint: 'Get-NetIPAddress 不可用，无法确认稳定地址；请改用 Cloudflare 隧道。',
    }
  }
  const reason = (detection && detection.reason) || ''
  const table = {
    'no-global-address': {
      code: 'no-global-address',
      message: '本机没有全局 IPv6 地址',
      hint: '在系统网络设置里确认已启用 IPv6；只有公网地址才能从手机蜂窝网络直连。',
    },
    'no-stable-address': {
      code: 'no-stable-address',
      message: '只有临时 IPv6 地址，没有稳定地址',
      hint: '请让路由器/系统分配稳定地址（EUI-64 或 DHCP），或改用 Cloudflare 隧道。',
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
  normalizeAddress,
  addressMetadata,
  rankAddresses,
  chooseAddress,
  rotationDecision,
  parseAddressDetails,
  mergeAddressDetails,
  ipv6Origin,
  ipv6Url,
  runCommand,
  detect,
  probeAddresses,
  detectionFailure,
  firewallPlan,
  applyFirewall,
  revokeFirewall,
  firewallFailure,
  timeoutReasons,
  evaluateTest,
}
