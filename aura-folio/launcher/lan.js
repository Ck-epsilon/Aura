'use strict'

/**
 * LAN reach + one-QR failover.
 *
 * The phone only ever scans one code. That code points at `/__aura/smart`, a page
 * served by the same proxy that carries every transport, so the phone asks THIS
 * machine which of its own addresses answers fastest (LAN, IPv6, tunnel) and then
 * navigates there. Every app page gets a small watchdog that repeats the choice when
 * the phone changes networks.
 */

const os = require('os')

/** Rank a private IPv4 so a real LAN address beats a virtual adapter. */
function lanScore(address) {
  // 198.18.0.0/15 is the benchmarking range Clash/Meta TUN adapters use; it looks
  // like a LAN but nothing else on the network can reach it.
  if (/^198\.(1[89]|2\d|30|31)\./.test(address)) return -1
  if (/^192\.168\./.test(address)) return 30
  if (/^10\./.test(address)) return 20
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) return 10
  return 0
}

function listLanAddresses(networkInterfaces = os.networkInterfaces) {
  const out = []
  let interfaces = {}
  try {
    interfaces = networkInterfaces() || {}
  } catch (_noInterfaces) {
    return out
  }
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries || []) {
      if (!entry || entry.internal) continue
      const family = entry.family
      if (family !== 'IPv4' && family !== 4) continue
      const address = String(entry.address || '')
      if (address === '') continue
      out.push({ name, address, score: lanScore(address) })
    }
  }
  return out
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.address.localeCompare(b.address))
}

function lanCandidates(port, networkInterfaces = os.networkInterfaces) {
  return listLanAddresses(networkInterfaces).map((entry) => ({
    kind: 'lan',
    label: '局域网 · ' + entry.name,
    address: entry.address,
    url: 'http://' + entry.address + ':' + port,
    priority: entry.score,
  }))
}

function htmlEscape(text) {
  return String(text).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))
}

/** The page the QR opens: probe every address, then go to the fastest one. */
function smartPage({ candidates, pair, title }) {
  const list = Array.isArray(candidates) ? candidates : []
  const data = JSON.stringify({ pair: String(pair || ''), candidates: list })
  const items = list
    .map(
      (item) =>
        '<li data-url="' +
        htmlEscape(item.url) +
        '"><span class="dot"></span><span class="kind">' +
        htmlEscape(item.label) +
        '</span><span class="state">检测中…</span></li>',
    )
    .join('')
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${htmlEscape(title || 'AuraFolio 连接')}</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
background:#141210;color:#ece8e2;font:14px/1.6 ui-sans-serif,system-ui,"Segoe UI",sans-serif}
main{width:min(420px,88vw)}
h1{font-size:16px;font-weight:600;margin:0 0 4px}
p{color:#a49c92;font-size:12.5px;margin:0 0 16px}
ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
li{display:flex;align-items:center;gap:9px;padding:9px 11px;border:1px solid #2c2822;border-radius:9px;background:#1b1815}
.dot{width:8px;height:8px;border-radius:50%;background:#544c42;flex:none}
li[data-state="ok"] .dot{background:#34c759}
li[data-state="fail"] .dot{background:#c0392b;opacity:.55}
li[data-state="best"]{border-color:#3d6f9e;background:#17202a}
.kind{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.state{color:#8b857c;font-size:11.5px;font-variant-numeric:tabular-nums}
li[data-state="ok"] .state{color:#9dcaff}
#hint{margin-top:14px;font-size:11.5px;color:#8b857c}
</style></head><body><main>
<h1>正在选择最快的线路</h1>
<p>同一台手机，同一个二维码：局域网优先，其次 IPv6，最后公网隧道。</p>
<ul id="list">${items}</ul>
<div id="hint">切换网络后如果页面停了，回到这个地址即可自动重选。</div>
</main>
<script>
(function () {
  var config = ${data};
  var timeoutMs = 1400;
  var best = null;
  var done = false;
  var currentOrigin = location.origin;
  function probe(item) {
    var started = Date.now();
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, timeoutMs);
    var url = item.url.replace(/\/+$/, '') + '/__aura/ping';
    return fetch(url, { mode: 'no-cors', cache: 'no-store', signal: controller.signal })
      .then(function () { clearTimeout(timer); return Date.now() - started; })
      .catch(function () { clearTimeout(timer); return null; });
  }
  function mark(item, state, note) {
    var node = document.querySelector('li[data-url="' + item.url + '"]');
    if (!node) return;
    node.setAttribute('data-state', state);
    var label = node.querySelector('.state');
    if (label) label.textContent = note;
  }
  function decide() {
    var pending = config.candidates.map(function (item) {
      return probe(item).then(function (ms) { return { item: item, ms: ms }; });
    });
    Promise.all(pending).then(function (results) {
      var reachable = results.filter(function (entry) { return entry.ms !== null; });
      reachable.sort(function (a, b) {
        if (a.ms !== b.ms) return a.ms - b.ms;
        return (b.item.priority || 0) - (a.item.priority || 0);
      });
      reachable.forEach(function (entry) { mark(entry.item, 'ok', entry.ms + ' ms'); });
      results.forEach(function (entry) { if (entry.ms === null) mark(entry.item, 'fail', '不可达'); });
      if (reachable.length === 0) {
        // A secure page cannot probe http LAN addresses (mixed content / Private
        // Network Access). Say so instead of blaming the network.
        var secure = location.protocol === 'https:';
        var triedLan = config.candidates.some(function (item) { return item.kind === 'lan'; });
        document.getElementById('hint').textContent = secure && triedLan
          ? '浏览器不允许 https 页面探测局域网地址；在家请用局域网二维码，或保持页面打开后再切网。'
          : '三条线路都不可达。确认手机与本机在同一网络，或重开一次二维码。';
        return;
      }
      best = reachable[0].item;
      mark(best, 'best', '已选中');
      done = true;
      var target = best.url.replace(/\/+$/, '') + '/?p=' + encodeURIComponent(config.pair);
      if (best.url === currentOrigin) target = '/?p=' + encodeURIComponent(config.pair);
      document.getElementById('hint').textContent = '正在连接 ' + best.label.replace(/^[^·]+· /, '') + '…';
      setTimeout(function () { location.replace(target); }, 120);
    });
  }
  decide();
  window.addEventListener('online', function () { if (!done) decide(); });
})();
</script></body></html>`
}

/**
 * Injected into every app page: keeps the selected transport honest. It re-runs the
 * selection when the phone's network changes or when the page's own connection
 * starts failing, by walking back to the smart entry.
 */
function watchScript() {
  return `(function () {
  var config = window.__AURAF_SMART__;
  if (!config || !config.entry) return;
  if (window.__AURAF_WATCH__) return;
  window.__AURAF_WATCH__ = true;
  var failures = 0;
  var attempts = 0;
  var lastHop = 0;
  function backHome(reason) {
    if (location.href.indexOf('/__aura/smart') >= 0) return;
    var now = Date.now();
    // Debounce: two failed pings in a row are a hint, not a verdict.
    if (now - lastHop < 8000) return;
    lastHop = now;
    attempts += 1;
    if (attempts > 3) return;
    var entryOrigin = '';
    try { entryOrigin = new URL(config.entry).origin; } catch (error) {}
    if (entryOrigin === location.origin) {
      // Same origin means "we are already where the entry would send us": a full
      // navigation is just a reload. Let the app reconnect first; reload once the
      // failure streak is real.
      if (attempts >= 2) location.reload();
      return;
    }
    location.replace(config.entry);
  }
  function ping() {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 3500);
    fetch('/__aura/ping?t=' + Date.now(), { cache: 'no-store', signal: controller.signal })
      .then(function (response) { clearTimeout(timer); if (response.ok || response.status === 204) failures = 0; })
      .catch(function () { clearTimeout(timer); failures += 1; if (failures >= 2) backHome('ping'); });
  }
  setInterval(ping, 9000);
  window.addEventListener('online', function () {
    // The old route may be gone; let the smart entry choose again.
    backHome('online');
  });
  window.addEventListener('offline', function () { failures = 0; });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') { ping(); }
  });
})();`
}

/** Insert one snippet before </body> (or </head>, or at the end). */
function injectHtml(html, snippet) {
  const source = String(html || '')
  const body = source.search(/<\/body>/i)
  if (body >= 0) return source.slice(0, body) + snippet + source.slice(body)
  const head = source.search(/<\/head>/i)
  if (head >= 0) return source.slice(0, head) + snippet + source.slice(head)
  return source + snippet
}

module.exports = {
  listLanAddresses,
  lanCandidates,
  smartPage,
  watchScript,
  injectHtml,
  lanScore,
}
