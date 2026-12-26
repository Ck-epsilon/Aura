/**
 * AuraFolio workspace desk — edit the two ordinary Markdown files that the
 * official instruction loader reads. HANDOFF.md also receives checksum-guarded
 * automatic updates from the Host; a reader can review and edit either file.
 * Drafts never leave this window except to the authenticated Host API on Save.
 */
window.__ModuleLoader__.load({
  id: '@aurafolio/handoff',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PANEL_ID = 'auraf-handoff'
    const STYLE_ID = 'auraf-handoff-client-css'
    const BUDGET = 65536
    const DRAFT_CACHE = new Map()
    const SESSION = { wsId: '', active: 'handoff', loadedDocs: null }
    const DOCS = [
      { key: 'handoff', file: 'HANDOFF.md', label: '交接', hint: '每次符合条件的回答自然结束后，Folio 会把当前顶层会话整理成交接。你只需审阅，也可以直接编辑。' },
      { key: 'agents', file: 'AGENTS.md', label: '工作区规则', hint: '这个工作区长期生效的约定：路径、命令、约束。只有点击保存才会改动它。' },
    ]
    const HANDOFF_PROMPT = '请先阅读本工作区的 HANDOFF.md，核对当前进度、已定决定与下一步，然后接着上次的工作继续。开始前先确认交接内容与当前工作区一致。'
    const CSS = `
.auraf-handoff { min-height:100%; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); padding:30px clamp(16px,4vw,54px) 64px; }
.auraf-handoff * { box-sizing:border-box; }
.auraf-handoff-inner { max-width:960px; margin:0 auto; }
.auraf-handoff-head { display:flex; align-items:flex-end; gap:18px; padding-bottom:17px; margin-bottom:17px; border-bottom:1px solid var(--dsw-alias-border-l1); flex-wrap:wrap; }
.auraf-handoff-kicker { font-size:10px; letter-spacing:.18em; font-weight:750; color:var(--auraf-accent-text,var(--dsw-alias-brand-primary)); margin-bottom:7px; text-transform:uppercase; }
.auraf-handoff h1 { font-family:var(--auraf-heading-font,"Bahnschrift","Microsoft YaHei UI",sans-serif); font-size:clamp(26px,3.8vw,36px); line-height:1.08; letter-spacing:-.015em; margin:0; font-weight:820; }
.auraf-handoff-sub { color:var(--dsw-alias-label-secondary); font-size:12px; line-height:1.6; padding-bottom:3px; }
.auraf-handoff-bar { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:14px; }
.auraf-handoff-select { min-height:36px; max-width:300px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); border:1px solid var(--dsw-alias-border-l2); border-radius:var(--auraf-r-control,8px); padding:4px 10px; font:12px inherit; }
.auraf-handoff-path { flex:1; min-width:160px; color:var(--dsw-alias-label-secondary); font:11px/1.5 ui-monospace,Consolas,monospace; overflow-wrap:anywhere; }
.auraf-handoff-btn { cursor:pointer; min-height:34px; padding:6px 12px; background:transparent; color:var(--dsw-alias-label-primary); border:1px solid var(--dsw-alias-border-l2); border-radius:var(--auraf-r-control,8px); font:12px inherit; line-height:1.4; }
.auraf-handoff-btn:hover:not(:disabled) { border-color:var(--auraf-accent-text,var(--auraf-accent,var(--dsw-alias-brand-primary))); color:var(--auraf-accent-text,var(--auraf-accent,var(--dsw-alias-brand-primary))); }
.auraf-handoff-btn:disabled { opacity:.45; cursor:default; }
.auraf-handoff-btn.primary { background:var(--auraf-accent,var(--dsw-alias-brand-primary)); border-color:var(--auraf-accent,var(--dsw-alias-brand-primary)); color:var(--auraf-on-accent,#fff); font-weight:650; }
.auraf-handoff-btn.primary:hover:not(:disabled) { color:var(--auraf-on-accent,#fff); background:var(--auraf-action-hover,var(--auraf-accent,var(--dsw-alias-brand-primary))); }
.auraf-handoff button:focus-visible, .auraf-handoff select:focus-visible, .auraf-handoff textarea:focus-visible { outline:2px solid var(--auraf-focus,var(--auraf-accent-text,var(--dsw-alias-brand-primary))); outline-offset:2px; }
.auraf-handoff-tabs { display:flex; gap:4px; padding:4px; width:max-content; max-width:100%; background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l1); border-radius:var(--auraf-r-card,12px); margin-bottom:13px; }
.auraf-handoff-tab { border:0; border-radius:calc(var(--auraf-r-control,8px) - 1px); padding:7px 13px; background:transparent; color:var(--dsw-alias-label-secondary); cursor:pointer; font:12px inherit; }
.auraf-handoff-tab[aria-selected="true"] { color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-base); box-shadow:0 0 0 1px var(--dsw-alias-border-l1); font-weight:650; }
.auraf-handoff-card { background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l1); border-radius:var(--auraf-r-card,12px); overflow:hidden; }
.auraf-handoff-card-head { display:flex; align-items:flex-start; gap:12px; padding:15px 17px 12px; border-bottom:1px solid var(--dsw-alias-border-l1); flex-wrap:wrap; }
.auraf-handoff-card-copy { flex:1; min-width:200px; }
.auraf-handoff-file { font:650 15px/1.3 ui-monospace,Consolas,monospace; }
.auraf-handoff-file small { font:11px ui-sans-serif,sans-serif; color:var(--dsw-alias-label-secondary); margin-left:8px; }
.auraf-handoff-hint { font-size:12px; line-height:1.65; color:var(--dsw-alias-label-secondary); margin-top:4px; }
.auraf-handoff-auto { border-bottom:1px solid var(--dsw-alias-border-l1); padding:10px 17px; color:var(--dsw-alias-label-secondary); font-size:11px; line-height:1.65; background:var(--dsw-alias-bg-base); }
.auraf-handoff-state { display:flex; align-items:center; gap:8px; color:var(--dsw-alias-label-secondary); font-size:11px; white-space:nowrap; padding-top:3px; }
.auraf-handoff-dot { width:7px; height:7px; border-radius:50%; background:var(--auraf-accent,var(--dsw-alias-brand-primary)); display:inline-block; }
.auraf-handoff-state.dirty { color:var(--auraf-accent-text,var(--auraf-accent,var(--dsw-alias-brand-primary))); }
.auraf-handoff-editor { display:block; width:100%; min-height:440px; height:52vh; max-height:720px; resize:vertical; border:0; border-radius:0; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); padding:17px 19px; font:13px/1.75 "Sarasa Term SC","Sarasa Mono SC",ui-monospace,Consolas,monospace; tab-size:2; outline:none; }
.auraf-handoff-editor:focus { box-shadow:inset 3px 0 0 var(--auraf-accent,var(--dsw-alias-brand-primary)); }
.auraf-handoff-card-foot { display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding:11px 17px; border-top:1px solid var(--dsw-alias-border-l1); }
.auraf-handoff-count { color:var(--dsw-alias-label-secondary); font:11px/1.5 ui-monospace,Consolas,monospace; margin-right:auto; }
.auraf-handoff-notice { border-left:2px solid var(--auraf-accent,var(--dsw-alias-brand-primary)); background:color-mix(in srgb,var(--auraf-accent,var(--dsw-alias-brand-primary)) 7%,transparent); padding:11px 13px; border-radius:0 var(--auraf-r-control,8px) var(--auraf-r-control,8px) 0; font-size:12px; line-height:1.65; margin:0 0 13px; }
.auraf-handoff-alert { border:1px solid var(--dsw-alias-state-error-primary,#b33); background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#b33) 7%,transparent); border-radius:var(--auraf-r-control,8px); padding:13px 15px; margin:0 0 13px; font-size:12px; line-height:1.65; }
.auraf-handoff-alert strong { display:block; font-size:13px; margin-bottom:3px; }
.auraf-handoff-actions { display:flex; gap:8px; flex-wrap:wrap; margin-top:9px; }
.auraf-handoff-empty { padding:44px 22px; text-align:center; color:var(--dsw-alias-label-secondary); font-size:13px; line-height:1.8; }
.auraf-handoff-empty strong { display:block; color:var(--dsw-alias-label-primary); font-size:15px; margin-bottom:3px; }
.auraf-handoff-foot { margin-top:14px; color:var(--dsw-alias-label-secondary); font-size:11px; line-height:1.7; }
.auraf-handoff-go { display:flex; align-items:center; gap:12px 18px; flex-wrap:wrap; margin:0 0 13px; padding:14px 16px; border:1px solid var(--dsw-alias-border-l1); border-radius:var(--auraf-r-card,12px); background:var(--dsw-alias-bg-layer-1); }
.auraf-handoff-go-copy { flex:1; min-width:220px; }
.auraf-handoff-go-title { font-size:13px; font-weight:650; line-height:1.45; }
.auraf-handoff-go-hint { color:var(--dsw-alias-label-secondary); font-size:12px; line-height:1.65; margin-top:2px; }
.auraf-handoff-go-action { display:flex; flex-direction:column; align-items:flex-end; gap:4px; }
.auraf-handoff-go-state { color:var(--dsw-alias-label-secondary); font-size:11px; line-height:1.5; max-width:360px; text-align:right; }
.auraf-heap-alert { position:fixed; z-index:2147483000; right:20px; bottom:20px; display:flex; align-items:center; gap:12px; max-width:min(560px,calc(100vw - 40px)); padding:11px 13px; border:1px solid var(--dsw-alias-state-warning-primary,#b7791f); border-radius:var(--auraf-r-card,12px); background:var(--dsw-alias-bg-layer-1,#222); color:var(--dsw-alias-label-primary,#eee); box-shadow:0 10px 30px rgba(0,0,0,.24); font:12px/1.5 inherit; }
.auraf-heap-alert.urgent { border-color:var(--dsw-alias-state-error-primary,#b33); }
.auraf-heap-alert-copy { flex:1; min-width:0; }
.auraf-heap-alert-copy strong { display:block; font-size:13px; margin-bottom:2px; }
.auraf-heap-alert-copy span { color:var(--dsw-alias-label-secondary); }
.auraf-heap-alert-actions { display:flex; gap:6px; flex:0 0 auto; }
.auraf-heap-alert button { cursor:pointer; min-height:30px; padding:4px 9px; border-radius:var(--auraf-r-control,8px); border:1px solid var(--dsw-alias-border-l2); background:transparent; color:inherit; font:12px inherit; }
.auraf-heap-alert button.primary { color:var(--auraf-on-accent,#fff); background:var(--auraf-accent,var(--dsw-alias-brand-primary)); border-color:var(--auraf-accent,var(--dsw-alias-brand-primary)); }
.auraf-heap-alert button:focus-visible { outline:2px solid var(--auraf-focus,var(--dsw-alias-brand-primary)); outline-offset:2px; }
@media (max-width:640px) { .auraf-handoff { padding:22px 14px 48px; } .auraf-handoff-editor { padding:14px; height:50vh; } .auraf-handoff-file small { display:block; margin:3px 0 0; } }
@media (prefers-reduced-motion:reduce) { .auraf-handoff * { animation:none !important; transition:none !important; } }
`

    function DocIcon(props) {
      const size = props && typeof props.size === 'number' && props.size > 0 ? props.size : 16
      return h('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: '1.6', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false', style: { display: 'block', opacity: props && props.active ? 1 : 0.85 } },
        h('path', { d: 'M6 3.5h8l4 4V20.5H6V3.5Z' }),
        h('path', { d: 'M14 3.5v4h4M9 12h6M9 15.5h4' }),
      )
    }

    function cacheKey(ws, doc) { return ws + '|' + doc }
    function fileNameOf(key) { const entry = DOCS.find((item) => item.key === key); return entry ? entry.file : '' }
    function hasDraft(doc) { return Boolean(doc) && (doc.error ? Boolean(doc.draftPreserved) : doc.content !== doc.saved) }

    function autoNote(doc) {
      if (!doc || doc.error || !doc.auto) return ''
      const auto = doc.auto
      const run = auto.run
      if (run && run.state === 'working') return 'Folio 正在把这个会话整理成交接。完成后回来重新读取即可看到。'
      if (run && run.state === 'failed') {
        const message = String(run.message || '未完成')
        const ending = /[。.!！?？]$/.test(message) ? '' : '。'
        const needsRepair = /ambiguous or incomplete|安全上限|超过 1 MiB/.test(message)
        return '上一次自动交接没有写入：' + message + ending + (message.includes('未改动') ? '' : '原有交接未改动。')
          + (needsRepair ? '请先按提示修复 HANDOFF.md；修好前下一轮也无法自动更新。' : '下一次回答自然结束后会再试。')
      }
      if (run && (run.state === 'cancelled' || run.state === 'skipped')) return String(run.message || '上一次自动交接没有写入，原有交接未改动。')
      if (auto.state === 'managed') {
        const when = auto.updatedAt ? ' · ' + String(auto.updatedAt).replace('T', ' ').replace(/\.\d+Z$/, ' UTC') : ''
        return 'Folio 已在上一会话回答结束后自动整理' + (auto.turn ? '第 ' + auto.turn + ' 轮' : '') + when + '。直接编辑自动区块的正文会保留为手动内容；自动标记行由 Folio 管理，请不要修改。下一次回答后会更新这个自动交接区块；区块外文字不会被自动删改，混合换行会按保存器规则统一。'
      }
      if (auto.state === 'manual') return (auto.editedAuto ? '自动区块被改动，当前文字已原样保留。' : '当前是手动交接内容。') + '下一次回答自然结束后会尝试在文末追加自动交接区块；已有文字不会被自动删改，混合换行会按保存器规则统一。若自动标记已损坏，会保留原稿并提示。'
      return 'HANDOFF.md 尚无内容。上一会话回答自然结束后会由 Folio 自动写入；你也可以现在手动填写并保存。'
    }

    // Use the official public navigation promise and the same draft-init
    // contract startSession uses internally. Awaiting this lets the panel keep
    // its busy state until navigation succeeds and recover on a real rejection.
    function handoffStarter(uiWorkspace, sessions, conversation) {
      if (!uiWorkspace || typeof uiWorkspace.openWorkspace !== 'function') return undefined
      return (workspaceId, options) => {
        if (!sessions || typeof sessions.binding !== 'function') {
          return Promise.reject(new Error('当前窗口没有可用的官方会话状态。'))
        }
        if (!conversation || !conversation.input || typeof conversation.input.requestDraftInitialization !== 'function') {
          return Promise.reject(new Error('当前窗口没有可用的官方输入框入口。'))
        }
        return uiWorkspace.openWorkspace(workspaceId, (sessionId) => {
          const binding = sessions.binding(sessionId)
          if (!binding) throw new Error('新会话还没有可写入的输入框。')
          const result = conversation.input.requestDraftInitialization(binding, options)
          if (result === 'blocked') throw new Error('新会话的输入框现在不能写入（可能正在提交），请稍后重试。')
        })
      }
    }
    try { window.__aurafHandoffStarter = handoffStarter } catch (_noWindow) {}

    let unloadGuarded = false
    function protectUnload(event) { event.preventDefault(); event.returnValue = ''; return '' }
    function syncUnloadGuard() {
      const needed = DRAFT_CACHE.size > 0
      if (needed === unloadGuarded) return
      unloadGuarded = needed
      if (needed) window.addEventListener('beforeunload', protectUnload)
      else window.removeEventListener('beforeunload', protectUnload)
    }
    function rememberDraft(ws, key, content, baseRevision) {
      DRAFT_CACHE.set(cacheKey(ws, key), { content, baseRevision })
      syncUnloadGuard()
    }
    function forgetDraft(ws, key) {
      DRAFT_CACHE.delete(cacheKey(ws, key))
      syncUnloadGuard()
    }
    function clearDrafts(ws) {
      for (const doc of DOCS) DRAFT_CACHE.delete(cacheKey(ws, doc.key))
      syncUnloadGuard()
    }
    function restoredSession() {
      const wsId = String(SESSION.wsId || '')
      const prior = SESSION.loadedDocs
      const docs = {}
      if (wsId && prior && prior.wsId === wsId) {
        for (const meta of DOCS) {
          const cached = DRAFT_CACHE.get(cacheKey(wsId, meta.key))
          const item = prior.docs && prior.docs[meta.key]
          if (cached && item) docs[meta.key] = { ...item, content: String(cached.content), baseRevision: cached.baseRevision }
        }
      }
      return {
        wsId, active: DOCS.some((meta) => meta.key === SESSION.active) ? SESSION.active : 'handoff',
        loadedDocs: Object.keys(docs).length > 0 ? { wsId, docs } : null,
      }
    }
    function bytes(text) {
      try { return new TextEncoder().encode(String(text || '')).length } catch (_noEncoder) { return unescape(encodeURIComponent(String(text || ''))).length }
    }
    function documentBytes(text, eol) {
      const normalized = String(text || '').replace(/\r\n?/g, '\n')
      let count = bytes(normalized)
      if (eol === 'crlf') for (let index = 0; index < normalized.length; index++) if (normalized.charCodeAt(index) === 10) count++
      return count
    }

    async function request(url, options) {
      let response
      try { response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...options }) }
      catch (_network) { throw new Error('无法连接本机 Folio 服务。请确认 Folio 仍在运行后重试。') }
      let body = null
      try { body = await response.json() } catch (_notJson) {}
      if (!response.ok) {
        const error = new Error((body && body.message) || ('工作区文件服务返回 ' + response.status))
        error.status = response.status
        error.code = body && body.error
        error.current = body && body.document
        throw error
      }
      if (!body) throw new Error('工作区文件服务返回了无法识别的响应。')
      return body
    }

    const HEAP_POLL_MS = 15000
    const HEAP_WARN_PERCENT = 70
    const HEAP_URGENT_PERCENT = 85

    function heapAlertFor(memory) {
      if (!memory || typeof memory !== 'object') return null
      const used = Number(memory.usedBytes)
      const limit = Number(memory.limitBytes)
      if (!Number.isFinite(used) || !Number.isFinite(limit) || used < 0 || limit <= 0) return null
      const ratio = used / limit
      if (ratio < HEAP_WARN_PERCENT / 100) return null
      return {
        level: ratio >= HEAP_URGENT_PERCENT / 100 ? 'urgent' : 'warn',
        percent: Math.min(100, Math.round(ratio * 100)),
        usedBytes: used,
        limitBytes: limit,
      }
    }

    function heapGiB(bytes) {
      const value = Number(bytes) / (1024 * 1024 * 1024)
      return Number.isFinite(value) ? value.toFixed(1) : '?'
    }

    function useHostHeap() {
      const [memory, setMemory] = React.useState(null)
      React.useEffect(() => {
        let cancelled = false
        let timer
        const poll = async () => {
          try {
            const response = await fetch('/auraf-handoff/memory', { cache: 'no-store', credentials: 'same-origin' })
            if (response.ok) {
              const body = await response.json()
              if (!cancelled && body && body.memory) setMemory(body.memory)
            }
          } catch (_heapUnavailable) {}
          if (!cancelled) timer = setTimeout(poll, HEAP_POLL_MS)
        }
        poll()
        return () => { cancelled = true; if (timer !== undefined) clearTimeout(timer) }
      }, [])
      return memory
    }

    function HeapAlert(props) {
      const memory = useHostHeap()
      const alert = heapAlertFor(memory)
      const level = alert ? alert.level : ''
      const [dismissed, setDismissed] = React.useState('')
      React.useEffect(() => {
        if (!level && dismissed) setDismissed('')
      }, [level, dismissed])
      if (!alert || dismissed === level) return null
      const urgent = level === 'urgent'
      return h('div', {
        className: 'auraf-heap-alert' + (urgent ? ' urgent' : ''),
        role: urgent ? 'alert' : 'status',
        'aria-live': urgent ? 'assertive' : 'polite',
        'data-auraf-heap-alert': level,
      },
      h('div', { className: 'auraf-heap-alert-copy' },
        h('strong', null, urgent ? 'Host 堆内存即将耗尽' : 'Host 堆内存偏高'),
        h('span', null, ' 已用 ' + alert.percent + '%（' + heapGiB(alert.usedBytes) + ' / ' + heapGiB(alert.limitBytes) + ' GiB）。' +
          (urgent ? '请先交接到新会话再继续，当前会话可能随时断开。' : '建议现在交接到新会话，避免继续变长后断开。'))),
      h('div', { className: 'auraf-heap-alert-actions' },
        h('button', { type: 'button', className: 'primary', onClick: props.openHandoff }, '去交接'),
        h('button', { type: 'button', onClick: () => setDismissed(level) }, '稍后')))
    }

    function HandoffPanel(props) {
      const useWorkspaces = props.useWorkspaces
      const wsState = typeof useWorkspaces === 'function' ? useWorkspaces((state) => state.items) || [] : []
      const workspaces = wsState.map((w) => ({ id: String(w.workspaceId || w.id || ''), title: String(w.title || w.path || '项目'), path: String(w.path || '') })).filter((w) => w.id)
      const restored = restoredSession()
      const [wsId, setWsId] = React.useState(restored.wsId)
      const [active, setActive] = React.useState(restored.active)
      const [loadedDocs, setLoadedDocs] = React.useState(restored.loadedDocs)
      const [loading, setLoading] = React.useState(false)
      const [error, setError] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [saving, setSaving] = React.useState('')
      const [conflicts, setConflicts] = React.useState({})
      const [pendingWs, setPendingWs] = React.useState('')
      const [confirmReload, setConfirmReload] = React.useState('')
      const [reloadNonce, setReloadNonce] = React.useState(0)
      const [handoffing, setHandoffing] = React.useState(false)
      const wsRef = React.useRef(wsId)
      const requestSeq = React.useRef(0)
      wsRef.current = wsId
      const docs = loadedDocs && loadedDocs.wsId === wsId ? loadedDocs.docs : null
      const listedWs = workspaces.some((w) => w.id === wsId)
      const removed = Boolean(wsId) && !listedWs
      const currentWs = workspaces.find((w) => w.id === wsId) || (removed ? { id: wsId, title: '已移出列表的工作区', path: '' } : null)
      const choices = removed ? workspaces.concat(currentWs) : workspaces
      const dirtyKeys = docs ? DOCS.filter((d) => docs[d.key] && hasDraft(docs[d.key])).map((d) => d.key) : []
      const dirty = dirtyKeys.length > 0
      const doc = docs ? docs[active] : null
      const conflict = conflicts[active]

      React.useEffect(() => {
        const first = workspaces.length > 0 ? workspaces[0].id : ''
        if (!wsId) { if (first) setWsId(first); return }
        if (listedWs || dirty) return
        setWsId(first)
      }, [workspaces.map((w) => w.id).join('|'), dirty])

      React.useEffect(() => {
        if (!wsId) { setLoadedDocs(null); setLoading(false); return undefined }
        let alive = true
        const seq = ++requestSeq.current
        setLoadedDocs((previous) => previous && previous.wsId === wsId ? previous : null)
        setLoading(true); setError(''); setNotice(''); setSaving(''); setConflicts({}); setPendingWs(''); setConfirmReload('')
        request('/auraf-handoff/documents?workspace=' + encodeURIComponent(wsId)).then((data) => {
          if (!alive || seq !== requestSeq.current) return
          const next = {}
          for (const incoming of Array.isArray(data.documents) ? data.documents : []) {
            const key = incoming.key
            if (!DOCS.some((entry) => entry.key === key)) continue
            if (incoming.error) {
              const cached = DRAFT_CACHE.get(cacheKey(wsId, key))
              next[key] = {
                key, filename: incoming.filename, path: incoming.path, error: incoming.error, exists: null,
                content: cached ? String(cached.content) : '', saved: '', revision: null,
                baseRevision: cached ? cached.baseRevision : null, eol: 'lf', draftPreserved: Boolean(cached),
              }
              continue
            }
            const cached = DRAFT_CACHE.get(cacheKey(wsId, key))
            const saved = String(incoming.content || '')
            const content = cached ? String(cached.content) : saved
              if (cached && content === saved) forgetDraft(wsId, key)
            next[key] = { ...incoming, saved, content, revision: incoming.revision, baseRevision: cached && content !== saved ? cached.baseRevision : incoming.revision }
          }
          setLoadedDocs({ wsId, docs: next })
        }).catch((failure) => {
          if (!alive || seq !== requestSeq.current) return
          setLoadedDocs((previous) => previous && previous.wsId === wsId ? previous : null)
          if (loadedDocs && loadedDocs.wsId === wsId) {
            for (const meta of DOCS) {
              const item = loadedDocs.docs[meta.key]
              if (item && hasDraft(item)) rememberDraft(wsId, meta.key, item.content, item.baseRevision)
            }
          }
          setError(String(failure.message || failure))
        }).finally(() => { if (alive && seq === requestSeq.current) setLoading(false) })
        return () => { alive = false }
      }, [wsId, reloadNonce])

      React.useEffect(() => {
        if (!loadedDocs || loadedDocs.wsId !== wsId) return
        const owner = loadedDocs.wsId
        for (const meta of DOCS) {
          const item = loadedDocs.docs[meta.key]
          if (!item) continue
          if (hasDraft(item)) rememberDraft(owner, meta.key, item.content, item.baseRevision)
          else forgetDraft(owner, meta.key)
        }
      }, [loadedDocs, wsId])

      React.useEffect(() => {
        SESSION.wsId = wsId
        SESSION.active = active
      }, [wsId, active])

      React.useEffect(() => {
        if (loadedDocs) SESSION.loadedDocs = loadedDocs
      }, [loadedDocs])

      const switchNow = (next) => {
        clearDrafts(wsId)
        setPendingWs(''); setConfirmReload(''); setConflicts({}); setNotice('')
        setWsId(next)
      }
      const pickWorkspace = (next) => {
        if (next === wsId || saving || handoffing) return
        if (dirty) setPendingWs(next)
        else switchNow(next)
      }
      const reloadNow = (key) => {
        if (key) forgetDraft(wsId, key)
        setConfirmReload('')
        setConflicts((previous) => {
          if (!key || !previous[key]) return previous
          const next = { ...previous }; delete next[key]; return next
        })
        setNotice('')
        setReloadNonce((n) => n + 1)
      }
      const startHandoff = async () => {
        if (handoffing || !goReady) return
        setError(''); setNotice('')
        setHandoffing(true)
        try {
          await props.startSession(wsId, { prompt: HANDOFF_PROMPT, whenDraftExists: 'append' })
          setHandoffing(false)
        } catch (failure) {
          setHandoffing(false)
          setError('没能打开新会话：' + String((failure && failure.message) || failure))
        }
      }
      const askReload = () => {
        if (saving) return
        if (dirtyKeys.includes(active)) setConfirmReload(active)
        else reloadNow(active)
      }
      const update = (key, content) => {
        setLoadedDocs((previous) => previous && previous.wsId === wsId && previous.docs[key]
          ? { wsId: previous.wsId, docs: { ...previous.docs, [key]: { ...previous.docs[key], content } } }
          : previous)
        setNotice(''); setError('')
      }
      const reloadConflict = (key) => {
        const latest = conflict && conflict.current
        if (!latest) return
        setLoadedDocs((previous) => {
          if (!previous || previous.wsId !== wsId || !previous.docs[key]) return previous
          const saved = String(latest.content || '')
          return { wsId: previous.wsId, docs: { ...previous.docs, [key]: { ...previous.docs[key], ...latest, content: saved, saved, revision: latest.revision, baseRevision: latest.revision } } }
        })
        setConflicts((previous) => { const next = { ...previous }; delete next[key]; return next })
        forgetDraft(wsId, key)
        setNotice('已载入磁盘上的 ' + fileNameOf(key) + '。')
      }

      async function saveDoc(key, overrideRevision) {
        if (saving || !docs || !docs[key] || docs[key].error) return
        const chosen = overrideRevision === undefined ? docs[key].baseRevision : overrideRevision
        const sentContent = docs[key].content
        const ws = wsId
        setSaving(key); setError(''); setNotice('')
        try {
          const data = await request('/auraf-handoff/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-auraf-handoff': '1' },
            body: JSON.stringify({ workspace: ws, document: key, content: sentContent, revision: chosen }),
          })
          if (wsRef.current !== ws) return
          const file = data.document
          setLoadedDocs((previous) => {
            if (!previous || previous.wsId !== ws || !previous.docs[key]) return previous
            const current = previous.docs[key]
            const editedMeanwhile = current.content !== sentContent
            return { wsId: previous.wsId, docs: { ...previous.docs, [key]: { ...current, ...file, content: editedMeanwhile ? current.content : file.content, saved: file.content, revision: file.revision, baseRevision: file.revision } } }
          })
          setConflicts((previous) => { const next = { ...previous }; delete next[key]; return next })
          setNotice('已保存 ' + file.filename + '。新会话会读取已保存版本；保存期间的新输入会留在编辑器里，需要再次保存。')
        } catch (failure) {
          if (wsRef.current !== ws) return
          if (failure.status === 409 && failure.current) {
            setConflicts((previous) => ({ ...previous, [key]: { current: failure.current, message: failure.message } }))
          } else setError(String(failure.message || failure))
        } finally {
          if (wsRef.current === ws) setSaving('')
        }
      }

      const autoText = active === 'handoff' ? autoNote(doc) : ''
      let body
      if (!wsId) {
        body = h('div', { className: 'auraf-handoff-card' }, h('div', { className: 'auraf-handoff-empty' },
          h('strong', null, '还没有可管理的项目'),
          '先在项目栈或官方侧栏打开一个工作区；交接与规则会跟着项目走。'))
      } else if (loading || (loadedDocs && loadedDocs.wsId !== wsId)) {
        body = h('div', { className: 'auraf-handoff-card' }, h('div', { className: 'auraf-handoff-empty', role: 'status' }, '正在读取这个工作区的文件…'))
      } else if (!docs) {
        body = h('div', { className: 'auraf-handoff-alert', role: 'alert' }, h('strong', null, '这两份文件暂时没有打开'), error || '读取失败。',
          h('div', { className: 'auraf-handoff-actions' }, h('button', { type: 'button', className: 'auraf-handoff-btn', onClick: () => reloadNow() }, '重新读取')))
      } else {
        body = h(React.Fragment, null,
          h('div', { className: 'auraf-handoff-tabs', role: 'tablist', 'aria-label': '工作区文件' },
            DOCS.map((meta) => {
              const item = docs[meta.key]
              const isDirty = hasDraft(item)
              return h('button', {
                key: meta.key, type: 'button', role: 'tab', className: 'auraf-handoff-tab',
                id: 'auraf-handoff-tab-' + meta.key, 'aria-controls': 'auraf-handoff-panel',
                'aria-selected': active === meta.key ? 'true' : 'false', tabIndex: active === meta.key ? 0 : -1,
                onClick: () => { setActive(meta.key); setConfirmReload('') },
                onKeyDown: (event) => {
                  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                  event.preventDefault()
                  const index = DOCS.findIndex((entry) => entry.key === active)
                  const next = DOCS[(index + (event.key === 'ArrowRight' ? 1 : DOCS.length - 1)) % DOCS.length]
                  setActive(next.key); setConfirmReload('')
                  const node = document.getElementById('auraf-handoff-tab-' + next.key)
                  if (node) node.focus()
                },
              }, meta.label, isDirty ? ' · 未保存' : '')
            })),
          doc && doc.error
            ? h('div', { className: 'auraf-handoff-card', id: 'auraf-handoff-panel', role: 'tabpanel', 'aria-labelledby': 'auraf-handoff-tab-' + active },
              h('div', { className: 'auraf-handoff-empty', role: 'alert' }, h('strong', null, doc.filename + ' 未打开'), doc.error.message || '文件不可编辑。',
                doc.draftPreserved ? '之前的未保存草稿仍保留在下方，只在这个页面。请先复制需要的文字；重新读取会先确认是否丢弃它。' : null,
                h('div', { className: 'auraf-handoff-actions', style: { justifyContent: 'center' } }, h('button', { type: 'button', className: 'auraf-handoff-btn', onClick: askReload }, '重新读取'))),
              doc.draftPreserved ? h('textarea', {
                className: 'auraf-handoff-editor', value: doc.content, readOnly: true, spellCheck: false,
                'aria-label': doc.filename + ' 的未保存草稿（只读）',
              }) : null,
              doc.draftPreserved ? h('div', { className: 'auraf-handoff-card-foot' },
                h('span', { className: 'auraf-handoff-count' }, '未保存草稿 · 只读 · 只在当前页面，未写入磁盘')) : null)
            : doc ? h('div', { className: 'auraf-handoff-card', id: 'auraf-handoff-panel', role: 'tabpanel', 'aria-labelledby': 'auraf-handoff-tab-' + active },
              h('div', { className: 'auraf-handoff-card-head' },
                h('div', { className: 'auraf-handoff-card-copy' },
                  h('div', { className: 'auraf-handoff-file' }, doc.filename, h('small', null, doc.exists ? '工作区根目录' : '尚未创建 · 保存后出现在工作区根目录')),
                  h('div', { className: 'auraf-handoff-hint' }, DOCS.find((entry) => entry.key === active).hint)),
                h('div', { className: 'auraf-handoff-state' + (dirtyKeys.includes(active) ? ' dirty' : '') },
                  h('span', { className: 'auraf-handoff-dot', 'aria-hidden': 'true' }),
                  dirtyKeys.includes(active) ? '有未保存修改' : doc.exists ? '已保存' : '新文件')),
              autoText ? h('div', { className: 'auraf-handoff-auto', role: 'status' }, autoText) : null,
              conflict ? h('div', { style: { padding: '14px 16px 2px' } }, h('div', { className: 'auraf-handoff-alert', role: 'alert', style: { marginBottom: '4px' } },
                h('strong', null, '磁盘上的文件已经变化'),
                '你打开文件后，它被另一个窗口、工具或会话修改过。你的草稿还在；请选择保留哪一份。',
                h('div', { className: 'auraf-handoff-actions' },
                  h('button', { type: 'button', className: 'auraf-handoff-btn', disabled: Boolean(saving), onClick: () => reloadConflict(active) }, '载入磁盘版本（丢弃草稿）'),
                  h('button', { type: 'button', className: 'auraf-handoff-btn primary', disabled: Boolean(saving), onClick: () => saveDoc(active, conflict.current.revision) }, saving === active ? '正在保存…' : '保留草稿并覆盖磁盘')))) : null,
              h('textarea', {
                className: 'auraf-handoff-editor', value: doc.content, spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off',
                'aria-label': doc.filename + ' 内容', placeholder: active === 'handoff'
                  ? 'HANDOFF.md 尚无内容。上一会话回答结束后，Folio 会自动在这里写入交接；也可以现在手动填写并保存。'
                  : '# 工作区约定\n\n这个项目里长期生效的路径、命令与约束。\n',
                onChange: (event) => update(active, event.target.value),
              }),
              h('div', { className: 'auraf-handoff-card-foot' },
                h('span', { className: 'auraf-handoff-count' }, documentBytes(doc.content, doc.eol).toLocaleString() + ' 字节 · ' + (doc.eol === 'crlf' ? '保存时保留 CRLF' : 'UTF-8 / LF')),
                h('button', { type: 'button', className: 'auraf-handoff-btn', disabled: Boolean(saving), onClick: askReload }, '重新读取'),
                h('button', { type: 'button', className: 'auraf-handoff-btn primary', disabled: Boolean(saving) || Boolean(conflict) || !dirtyKeys.includes(active), onClick: () => saveDoc(active) },
                  saving === active ? '正在保存…' : (docs[active].exists ? '保存 ' + doc.filename : '创建 ' + doc.filename))))
            : h('div', { className: 'auraf-handoff-card' }, h('div', { className: 'auraf-handoff-empty' }, '请选择一份文档。')))
      }

      const savedBytes = docs ? DOCS.reduce((sum, meta) => sum + (docs[meta.key] && !docs[meta.key].error && docs[meta.key].exists ? documentBytes(docs[meta.key].saved, docs[meta.key].eol) : 0), 0) : 0
      let goBlocked = ''
      if (!wsId) goBlocked = '先选择一个工作区。'
      else if (saving) goBlocked = '正在保存，保存完成后再交接。'
      else if (loading || !docs) goBlocked = '正在读取这个工作区的交接文件…'
      else if (removed) goBlocked = '这个工作区已从官方列表移除，暂时不能在这里开新会话。'
      else if (Object.keys(conflicts).length > 0) goBlocked = '先处理文件冲突，再用磁盘上的最新版本交接。'
      else if (dirty) goBlocked = '当前有未保存修改。先保存或放弃它们，再用已保存的 HANDOFF.md 交接。'
      else if (!docs.handoff || docs.handoff.error) goBlocked = '先让 HANDOFF.md 可读，再交接。'
      else if (!docs.handoff.exists || String(docs.handoff.saved || '').trim() === '') goBlocked = '先让上一会话自动写入 HANDOFF.md，或手动填写并保存，再交接。'
      else if (typeof props.startSession !== 'function') goBlocked = '当前窗口没有可用的官方新会话入口。'
      const goReady = Boolean(wsId) && !goBlocked && !handoffing
      const pending = workspaces.find((w) => w.id === pendingWs)
      const leaveTarget = pending || workspaces[0] || null
      return h('section', { className: 'auraf-handoff', 'data-auraf-handoff': '1' },
        h('div', { className: 'auraf-handoff-inner' },
          h('header', { className: 'auraf-handoff-head' },
            h('div', null, h('div', { className: 'auraf-handoff-kicker' }, 'AuraFolio · Workspace desk'), h('h1', null, '交接与规则')),
            h('div', { className: 'auraf-handoff-sub' }, 'HANDOFF.md 在回答结束后自动整理，由你审阅；新会话仍由官方读取项目里的两份 Markdown。')),
          h('div', { className: 'auraf-handoff-bar' },
            h('select', { className: 'auraf-handoff-select', 'aria-label': '选择项目', value: wsId, disabled: Boolean(saving) || handoffing, onChange: (event) => pickWorkspace(event.target.value) },
              choices.map((w) => h('option', { key: w.id, value: w.id }, w.title))),
            h('span', { className: 'auraf-handoff-path', title: currentWs ? currentWs.path : '' }, currentWs ? currentWs.path : '')),
          notice ? h('div', { className: 'auraf-handoff-notice', role: 'status', 'aria-live': 'polite' }, notice) : null,
          error ? h('div', { className: 'auraf-handoff-alert', role: 'alert' }, h('strong', null, '操作没有完成'), error) : null,
          removed && dirty ? h('div', { className: 'auraf-handoff-alert', role: 'alert' }, h('strong', null, '这个工作区已从官方列表移除'),
            '它还有 ' + dirtyKeys.length + ' 份未保存草稿。列表变化没有写入或丢弃它们；草稿仍在下方编辑器，只在这个页面里。请先复制需要的文字，不要关闭或刷新页面。',
            h('div', { className: 'auraf-handoff-actions' },
              pending ? h('button', { type: 'button', className: 'auraf-handoff-btn', onClick: () => setPendingWs('') }, '留在这里') : null,
              h('button', { type: 'button', className: 'auraf-handoff-btn', onClick: () => switchNow(leaveTarget ? leaveTarget.id : '') }, leaveTarget ? '丢弃草稿并切换' : '丢弃草稿'))) : null,
          !removed && pending ? h('div', { className: 'auraf-handoff-alert', role: 'alert' }, h('strong', null, '当前工作区还有未保存的修改'),
            '切换到「' + pending.title + '」会丢弃这里 ' + dirtyKeys.length + ' 份草稿。文件本身还没有被改动。',
            h('div', { className: 'auraf-handoff-actions' },
              h('button', { type: 'button', className: 'auraf-handoff-btn', onClick: () => setPendingWs('') }, '留在这里'),
              h('button', { type: 'button', className: 'auraf-handoff-btn', onClick: () => switchNow(pendingWs) }, '放弃草稿并切换'))) : null,
          confirmReload ? h('div', { className: 'auraf-handoff-alert', role: 'alert' }, h('strong', null, '重新读取 ' + fileNameOf(confirmReload) + '？'),
            '这会用磁盘上的版本替换这份文件的未保存草稿；另一份文档的草稿会保留。', h('div', { className: 'auraf-handoff-actions' },
              h('button', { type: 'button', className: 'auraf-handoff-btn', onClick: () => setConfirmReload('') }, '继续编辑'),
              h('button', { type: 'button', className: 'auraf-handoff-btn', onClick: () => reloadNow(confirmReload) }, '丢弃草稿并重读'))) : null,
          savedBytes > BUDGET ? h('div', { className: 'auraf-handoff-notice' }, '这两份文件已保存的合计为 ' + savedBytes.toLocaleString() + ' 字节，已超过官方每条指令链的 65,536 字节预算；官方还会计入自己的框架文本和同链其他文件，并可能截断或略过部分内容。把交接写得短一些，长期规则留在 AGENTS.md。') : null,
          wsId ? h('div', { className: 'auraf-handoff-go', 'data-auraf-handoff-go': 'true' },
            h('div', { className: 'auraf-handoff-go-copy' },
              h('div', { className: 'auraf-handoff-go-title' }, '交接到新会话'),
              h('div', { className: 'auraf-handoff-go-hint', id: 'auraf-handoff-go-hint' },
                '目标工作区是上方选中的「' + (currentWs ? currentWs.title : '当前工作区') + '」。由官方打开一个新会话，并把阅读已保存 HANDOFF.md 的开场提示放进输入框；发送前仍可修改。')),
            h('div', { className: 'auraf-handoff-go-action' },
              h('button', {
                type: 'button', className: 'auraf-handoff-btn primary', 'data-auraf-handoff-go-button': 'true',
                disabled: !goReady, 'aria-describedby': 'auraf-handoff-go-hint',
                title: goBlocked || '打开目标工作区的新会话，填入交接开场提示',
                onClick: startHandoff,
              }, handoffing ? '正在打开新会话…' : '交接到新会话'),
              h('span', { className: 'auraf-handoff-go-state', role: 'status' },
                goBlocked || (handoffing ? '正在打开…' : '保留新会话已有的输入或附件，不覆盖草稿；不会自动发送。')))) : null,
          body,
          h('div', { className: 'auraf-handoff-foot' }, '每次符合条件的回答自然结束后，Folio 会把当前顶层会话中 user 或 model 来源的文字交给当前模型路由生成 HANDOFF.md 摘要（一次额外模型调用；带 user 来源标记的插件续跑、附注等也可能包含在内）。自动整理保留区块外手写文字（混合或裸 CR 换行按共享保存器统一为 LF）；有效自动区块原位更新，手改的自动正文保留为手写内容并另追加区块，歧义标记失败保留原稿。它不写会话记录、不建索引。AGENTS.md 只有点击保存才写入；支持 UTF-8 Markdown，单文件上限 1 MiB。未保存草稿只留在这个页面，离开前会提醒。'),
        ))
    }

    return {
      inject: ['slots', 'layout', 'uiWorkspace', 'sessions', 'conversation'],
      apply(ctx) {
        let style = document.getElementById(STYLE_ID)
        if (!style) { style = document.createElement('style'); style.id = STYLE_ID; style.textContent = CSS; document.head.appendChild(style) }
        const open = () => { try { ctx.layout.selectPanel(PANEL_ID) } catch (error) { console.error('[aurafolio] handoff panel failed to open', error) } }
        const onOpen = () => open()
        document.addEventListener('auraf:open-handoff', onOpen)
        ctx.effect(() => () => { document.removeEventListener('auraf:open-handoff', onOpen); const own = document.getElementById(STYLE_ID); if (own) own.remove() })
        const conversation = ctx.conversation || (typeof ctx.get === 'function' ? ctx.get('conversation') : undefined)
        const sessions = ctx.sessions || (typeof ctx.get === 'function' ? ctx.get('sessions') : undefined)
        const startSession = handoffStarter(ctx.uiWorkspace, sessions, conversation)
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: PANEL_ID,
          inject: () => ({ startSession }),
        }, HandoffPanel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 32, label: () => '交接' }, DocIcon))
        ctx.slots.inject('shell.overlay', () => {
          try {
            return ctx.slots.register({
              name: 'shell.overlay', id: 'auraf-heap-alert', order: 900,
              inject: () => ({ openHandoff: open }),
            }, HeapAlert)
          } catch (error) {
            console.error('[aurafolio] heap alert registration failed', error)
            return () => {}
          }
        })
      },
    }
  },
})
