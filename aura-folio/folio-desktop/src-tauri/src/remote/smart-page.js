(function () {
  'use strict'

  var config = window.__AURA_SMART_CONFIG__ || { pair: '', candidates: [] }
  var candidates = Array.isArray(config.candidates) ? config.candidates : []
  var timeoutMs = 1400
  var retryMs = 3000
  var done = false
  var checking = false
  var retryTimer = null
  var currentOrigin = originOf(location.origin || location.href)

  function originOf(raw) {
    try {
      var parsed = new URL(String(raw || ''), location.href)
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : ''
    } catch (_) {
      return ''
    }
  }

  // The single QR must stay on an origin that is likely to survive a phone
  // network change. A Cloudflare tunnel (or a stable IPv6 origin in the legacy
  // direct-six path) is therefore preferred over a faster LAN-only origin.
  function continuityPriority(item) {
    if (!item) return -1
    if (item.kind === 'tunnel') return 2
    if (item.kind === 'ipv6') return 1
    return 0
  }

  function chooseCandidate(results, activeOrigin) {
    var reachable = (Array.isArray(results) ? results : []).filter(function (entry) {
      return entry && entry.item && entry.item.url && entry.ms !== null
    })
    reachable.sort(function (a, b) {
      var continuity = continuityPriority(b.item) - continuityPriority(a.item)
      if (continuity !== 0) return continuity
      var here = originOf(b.item.url) === activeOrigin ? 1 : 0
      var that = originOf(a.item.url) === activeOrigin ? 1 : 0
      if (here !== that) return here - that
      if (a.ms !== b.ms) return a.ms - b.ms
      return (b.item.priority || 0) - (a.item.priority || 0)
    })
    return reachable[0] || null
  }

  function probe(item) {
    var started = Date.now()
    var controller = new AbortController()
    var timer = setTimeout(function () { controller.abort() }, timeoutMs)
    var url = String(item.url).replace(/\/+$/, '') + '/__aura/ping?t=' + Date.now()
    return fetch(url, { mode: 'no-cors', cache: 'no-store', signal: controller.signal })
      .then(function () {
        clearTimeout(timer)
        return Date.now() - started
      })
      .catch(function () {
        clearTimeout(timer)
        return null
      })
  }

  function mark(item, state, note) {
    var node = document.querySelector('li[data-url="' + item.url + '"]')
    if (!node) return
    node.setAttribute('data-state', state)
    var label = node.querySelector('.state')
    if (label) label.textContent = note
  }

  function hint(text) {
    var node = document.getElementById('hint')
    if (node) node.textContent = text
  }

  function scheduleRetry() {
    if (done || retryTimer) return
    retryTimer = setTimeout(function () {
      retryTimer = null
      if (!done) decide()
    }, retryMs)
  }

  function decide() {
    if (done || checking) return
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    checking = true
    Promise.all(candidates.map(function (item) {
      return probe(item).then(function (ms) { return { item: item, ms: ms } })
    })).then(function (results) {
      checking = false
      results.forEach(function (entry) {
        mark(entry.item, entry.ms === null ? 'fail' : 'ok', entry.ms === null ? '不可达' : entry.ms + ' ms')
      })
      var chosen = chooseCandidate(results, currentOrigin)
      if (!chosen || !config.pair) {
        hint('暂时没有可用线路，页面会在网络变化后自动重试。若只有局域网入口且已离开该网络，需回到该局域网或重新取得入口。')
        scheduleRetry()
        return
      }
      done = true
      mark(chosen.item, 'best', '已选中')
      hint('已自动选择 ' + chosen.item.label.replace(/^[^·]+· /, '') + '，正在连接…')
      var suffix = '/__aura/claim?p=' + encodeURIComponent(config.pair)
      var target = originOf(chosen.item.url) === currentOrigin
        ? suffix
        : originOf(chosen.item.url) + suffix
      setTimeout(function () { location.replace(target) }, 120)
    }).catch(function () {
      checking = false
      hint('暂时没有可用线路，页面会在网络变化后自动重试。若只有局域网入口且已离开该网络，需回到该局域网或重新取得入口。')
      scheduleRetry()
    })
  }

  function wake() {
    if (!done) decide()
  }

  window.__aurafSmart = {
    chooseCandidate: chooseCandidate,
    continuityPriority: continuityPriority,
    originOf: originOf,
  }
  window.addEventListener('online', wake)
  window.addEventListener('pageshow', wake)
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') wake()
  })
  if (navigator.connection && typeof navigator.connection.addEventListener === 'function') {
    navigator.connection.addEventListener('change', wake)
  }
  decide()
})()
