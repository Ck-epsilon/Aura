/**
 * AuraFolio memory — the reader's margin notes for the real project ledger.
 * A main desk panel plus a permanent sidebar entry. All reads and writes go
 * through the Host's authenticated /auraf-memory API; no browser-side file
 * access and no second memory store.
 */
window.__ModuleLoader__.load({
  id: '@aurafolio/memory',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PANEL_ID = 'auraf-memory'
    const STYLE_ID = 'auraf-memory-client-css'
    const CSS = `
.auraf-mem { min-height:100%; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); padding:30px clamp(18px,4vw,54px) 70px; font-family:ui-sans-serif,"Microsoft YaHei UI",sans-serif; }
.auraf-mem * { box-sizing:border-box; }
.auraf-mem-inner { max-width:920px; margin:0 auto; }
.auraf-mem-top { display:flex; align-items:flex-end; gap:18px; border-bottom:1px solid var(--dsw-alias-border-l1); padding-bottom:17px; margin-bottom:17px; flex-wrap:wrap; }
.auraf-mem-kicker { font-size:10px; letter-spacing:.19em; font-weight:750; color:var(--auraf-accent,var(--dsw-alias-brand-primary)); margin-bottom:7px; text-transform:uppercase; }
.auraf-mem h1 { font-family:var(--auraf-heading-font,"Bahnschrift","Microsoft YaHei UI",sans-serif); font-weight:850; font-size:clamp(26px,3.8vw,38px); line-height:1.05; letter-spacing:-.015em; margin:0; }
.auraf-mem-sub { color:var(--dsw-alias-label-secondary); font-size:12px; line-height:1.6; padding-bottom:2px; }
.auraf-mem-counts { margin-left:auto; display:flex; gap:14px; padding-bottom:2px; color:var(--dsw-alias-label-secondary); font-size:11px; }
.auraf-mem-counts strong { color:var(--dsw-alias-label-primary); font-family:ui-monospace,Consolas,monospace; font-weight:600; margin-right:3px; }
.auraf-mem-tools { display:flex; gap:10px; align-items:center; margin:0 0 13px; flex-wrap:wrap; }
.auraf-mem-select { min-height:36px; max-width:290px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); border:1px solid var(--dsw-alias-border-l2); border-radius:var(--auraf-r-control,8px); padding:4px 10px; font:12px inherit; }
.auraf-mem-form { display:flex; gap:7px; flex:1; min-width:240px; }
.auraf-mem-input, .auraf-mem-note-input { flex:1; min-width:0; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); border:1px solid var(--dsw-alias-border-l2); border-radius:var(--auraf-r-control,8px); padding:9px 11px; font:13px/1.5 inherit; outline:none; }
.auraf-mem-input:focus, .auraf-mem-note-input:focus { border-color:var(--auraf-accent,var(--dsw-alias-brand-primary)); }
.auraf-mem-btn { cursor:pointer; min-height:34px; padding:6px 12px; background:transparent; color:var(--dsw-alias-label-primary); border:1px solid var(--dsw-alias-border-l2); border-radius:var(--auraf-r-control,8px); font:12px inherit; line-height:1.4; }
.auraf-mem-btn:hover:not(:disabled) { border-color:var(--auraf-accent,var(--dsw-alias-brand-primary)); color:var(--auraf-accent,var(--dsw-alias-brand-primary)); }
.auraf-mem-btn:disabled { opacity:.45; cursor:default; }
.auraf-mem-btn.primary { background:var(--auraf-accent,var(--dsw-alias-brand-primary)); border-color:var(--auraf-accent,var(--dsw-alias-brand-primary)); color:var(--auraf-paper,#fff); }
.auraf-mem-btn.danger { color:var(--dsw-alias-state-error-primary,#b33); border-color:var(--dsw-alias-state-error-primary,#b33); }
.auraf-mem button:focus-visible, .auraf-mem select:focus-visible, .auraf-mem textarea:focus-visible { outline:2px solid var(--auraf-accent,var(--dsw-alias-brand-primary)); outline-offset:2px; }
.auraf-mem-scope { display:flex; align-items:center; gap:12px; margin:0 0 16px; font-size:11px; color:var(--dsw-alias-label-secondary); }
.auraf-mem-scope label { display:inline-flex; align-items:center; gap:4px; cursor:pointer; }
.auraf-mem-scope input { accent-color:var(--auraf-accent,var(--dsw-alias-brand-primary)); }
.auraf-mem-rule { margin-left:auto; font-size:10px; letter-spacing:.05em; }
.auraf-mem-list { display:grid; gap:13px; }
.auraf-mem-card { position:relative; border:1px solid var(--dsw-alias-border-l1); border-radius:var(--auraf-r-card,12px); background:var(--dsw-alias-bg-layer-1); box-shadow:var(--auraf-shadow-card,none); padding:15px 17px 14px 20px; }
.auraf-mem-card[data-pinned="true"] { border-left:3px solid var(--auraf-accent,var(--dsw-alias-brand-primary)); padding-left:18px; }
.auraf-mem-card-top { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:9px; }
.auraf-mem-role { font-size:10px; font-weight:700; letter-spacing:.07em; padding:2px 6px; border:1px solid var(--dsw-alias-border-l2); border-radius:var(--auraf-r-pill,999px); color:var(--dsw-alias-label-secondary); }
.auraf-mem-card[data-role="assistant"] .auraf-mem-role { color:var(--auraf-accent,var(--dsw-alias-brand-primary)); border-color:currentColor; }
.auraf-mem-time { font:10px ui-monospace,Consolas,monospace; color:var(--dsw-alias-label-secondary); }
.auraf-mem-id { font:10px ui-monospace,Consolas,monospace; color:var(--auraf-accent,var(--dsw-alias-brand-primary)); margin-left:auto; }
.auraf-mem-pin { font-size:10px; font-weight:700; color:var(--auraf-accent,var(--dsw-alias-brand-primary)); }
.auraf-mem-text { margin:0; white-space:pre-wrap; overflow-wrap:anywhere; font:14px/1.78 inherit; color:var(--dsw-alias-label-primary); }
.auraf-mem-preview { display:-webkit-box; -webkit-line-clamp:5; -webkit-box-orient:vertical; overflow:hidden; }
.auraf-mem-full { padding:14px 16px; margin-top:11px; border-left:2px solid var(--auraf-accent,var(--dsw-alias-brand-primary)); background:var(--dsw-alias-bg-base); border-radius:0 var(--auraf-r-control,8px) var(--auraf-r-control,8px) 0; }
.auraf-mem-loading { color:var(--dsw-alias-label-secondary); font-size:12px; padding:8px 0; }
.auraf-mem-actions { display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin-top:12px; padding-top:10px; border-top:1px solid var(--dsw-alias-border-l1); }
.auraf-mem-actions .auraf-mem-btn { min-height:30px; padding:3px 9px; font-size:11px; }
.auraf-mem-recovery-toggle[aria-pressed="true"] { border-color:var(--auraf-accent,var(--dsw-alias-brand-primary)); color:var(--auraf-accent,var(--dsw-alias-brand-primary)); }
.auraf-mem-recovery-note { color:var(--dsw-alias-label-secondary); font-size:10px; line-height:1.6; }
.auraf-mem-side { position:relative; margin:12px 0 0 12px; padding:9px 12px 9px 13px; border-left:2px solid var(--auraf-accent,var(--dsw-alias-brand-primary)); background:color-mix(in srgb,var(--auraf-accent,var(--dsw-alias-brand-primary)) 7%,transparent); border-radius:0 var(--auraf-r-control,8px) var(--auraf-r-control,8px) 0; }
.auraf-mem-side-label { display:block; font-size:10px; font-weight:750; letter-spacing:.06em; color:var(--auraf-accent,var(--dsw-alias-brand-primary)); margin-bottom:3px; }
.auraf-mem-side-text { white-space:pre-wrap; overflow-wrap:anywhere; font-size:12px; line-height:1.7; }
.auraf-mem-note-edit { margin-top:12px; padding:11px; border:1px solid var(--dsw-alias-border-l2); border-radius:var(--auraf-r-control,8px); background:var(--dsw-alias-bg-base); }
.auraf-mem-note-input { display:block; width:100%; resize:vertical; min-height:72px; font-size:12px; }
.auraf-mem-note-help { font-size:10px; color:var(--dsw-alias-label-secondary); line-height:1.6; margin:6px 0 8px; }
.auraf-mem-confirm { margin-top:11px; padding:11px 12px; border:1px dashed var(--dsw-alias-state-error-primary,#b33); border-radius:var(--auraf-r-control,8px); background:var(--dsw-alias-bg-base); font-size:11px; line-height:1.7; }
.auraf-mem-confirm-actions { display:flex; gap:7px; margin-top:8px; }
.auraf-mem-error { margin:0 0 14px; padding:10px 12px; border:1px solid var(--dsw-alias-state-error-primary,#b33); border-radius:var(--auraf-r-control,8px); color:var(--dsw-alias-state-error-primary,#b33); font-size:12px; line-height:1.6; }
.auraf-mem-empty { text-align:center; padding:44px 20px; border:1px dashed var(--dsw-alias-border-l2); border-radius:var(--auraf-r-card,12px); color:var(--dsw-alias-label-secondary); font-size:13px; line-height:1.8; }
.auraf-mem-empty strong { display:block; color:var(--dsw-alias-label-primary); font-size:16px; margin-bottom:4px; }
.auraf-mem-foot { margin-top:20px; font-size:10px; line-height:1.8; color:var(--dsw-alias-label-secondary); border-top:1px solid var(--dsw-alias-border-l1); padding-top:10px; }
@media (max-width:620px) { .auraf-mem { padding:19px 13px 40px; } .auraf-mem-counts { width:100%; margin-left:0; } .auraf-mem-top { gap:9px; } .auraf-mem-card { padding:13px 12px 12px 15px; } .auraf-mem-form { min-width:0; width:100%; } .auraf-mem-rule { display:none; } }
@media (prefers-reduced-motion:reduce) { .auraf-mem * { animation:none !important; transition:none !important; } }
`
    const ROLE = { user: '你', assistant: '助手' }

    function MemoryIcon() {
      return h('svg', { viewBox: '0 0 24 24', width: '22', height: '22', fill: 'none', stroke: 'currentColor', strokeWidth: '1.6', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
        h('path', { d: 'M5 4.5h10.5A2.5 2.5 0 0 1 18 7v12.5H7.5A2.5 2.5 0 0 1 5 17V4.5Z' }),
        h('path', { d: 'M8.5 8h6M8.5 11.5h4.5' }), h('path', { d: 'M18 16h1v4h-1' }),
      )
    }

    function formatTime(ts) {
      if (!Number.isFinite(Number(ts))) return ''
      const d = new Date(Number(ts))
      const p = (n) => String(n).padStart(2, '0')
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
    }

    async function request(url, options) {
      let response
      try { response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...options }) }
      catch (_network) { throw new Error('无法连接本机记忆服务。请确认 Folio 仍在运行后重试。') }
      let body = null
      try { body = await response.json() } catch (_notJson) {}
      if (!response.ok) throw new Error((body && body.message) || ('记忆服务返回 ' + response.status))
      if (!body) throw new Error('记忆服务返回了无法识别的响应。')
      return body
    }

    function MemoryPanel(props) {
      const useWorkspaces = props.useWorkspaces
      const wsState = typeof useWorkspaces === 'function' ? useWorkspaces((state) => state.items) || [] : []
      const workspaces = wsState.map((w) => ({ id: String(w.workspaceId || w.id || ''), title: String(w.title || w.path || '项目') })).filter((w) => w.id)
      const [wsId, setWsId] = React.useState('')
      const [mode, setMode] = React.useState({ kind: 'overview' })
      const [draft, setDraft] = React.useState('')
      const [scope, setScope] = React.useState('all')
      // Results are tagged with the exact workspace/query/revision that asked
      // for them. During a switch or refresh the previous rows must not remain
      // visible (or actionable) under the new binding.
      const [result, setResult] = React.useState({ key: null, items: [], counts: null })
      const [loading, setLoading] = React.useState(false)
      const [error, setError] = React.useState('')
      const [revision, setRevision] = React.useState(0)
      const [rawId, setRawId] = React.useState('')
      const [rawRecord, setRawRecord] = React.useState(null)
      const [rawLoading, setRawLoading] = React.useState('')
      const [editing, setEditing] = React.useState(null)
      const [confirmForget, setConfirmForget] = React.useState('')
      const [busy, setBusy] = React.useState('')
      const rawRequest = React.useRef('')
      const binding = JSON.stringify([wsId, mode.kind, mode.kind === 'search' ? mode.query : '', mode.kind === 'search' ? mode.scope : ''])
      const queryKey = binding + '|' + revision
      const bindingRef = React.useRef(queryKey)
      bindingRef.current = queryKey
      const rawBindingRef = React.useRef(binding)
      rawBindingRef.current = binding
      const confirmRef = React.useRef(null)
      const confirmReturnRef = React.useRef(null)
      const panelRef = React.useRef(null)
      React.useEffect(() => {
        if (wsId && workspaces.some((w) => w.id === wsId)) return
        if (workspaces.length > 0) setWsId(workspaces[0].id)
      }, [workspaces.map((w) => w.id).join('|')])
      React.useEffect(() => {
        if (!wsId) return undefined
        let alive = true
        const requestKey = queryKey
        setLoading(true); setError('')
        const ws = encodeURIComponent(wsId)
        const url = mode.kind === 'search'
          ? '/auraf-memory/search?workspace=' + ws + '&q=' + encodeURIComponent(mode.query) + '&scope=' + encodeURIComponent(mode.scope) + '&limit=60'
          : mode.kind === 'forgotten'
            ? '/auraf-memory/forgotten?workspace=' + ws
            : '/auraf-memory/overview?workspace=' + ws
        request(url).then((data) => {
          if (!alive || bindingRef.current !== requestKey) return
          setResult({ key: requestKey, items: Array.isArray(data.items) ? data.items : [], counts: data.counts || null })
        }).catch((e) => {
          if (!alive || bindingRef.current !== requestKey) return
          setResult({ key: requestKey, items: [], counts: null })
          setError(String(e.message || e))
        })
          .finally(() => { if (alive && bindingRef.current === requestKey) setLoading(false) })
        return () => { alive = false }
      }, [wsId, mode, revision])
      React.useEffect(() => {
        // A raw response is bound to the workspace and view that requested it.
        rawRequest.current = ''
        setRawId(''); setRawRecord(null); setRawLoading('')
        setEditing(null); setConfirmForget(''); setBusy('')
      }, [binding])
      React.useEffect(() => {
        const dialog = confirmRef.current
        if (!confirmForget || !dialog) return undefined
        const buttons = () => Array.from(dialog.querySelectorAll('button:not([disabled])'))
        if (!dialog.contains(document.activeElement)) {
          const first = buttons()[0]
          if (first) first.focus()
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            if (busy) return
            event.preventDefault(); event.stopPropagation()
            setConfirmForget('')
            return
          }
          if (event.key !== 'Tab') return
          const focusable = buttons()
          if (focusable.length === 0) { event.preventDefault(); return }
          const first = focusable[0], last = focusable[focusable.length - 1]
          if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
            event.preventDefault(); last.focus()
          } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
            event.preventDefault(); first.focus()
          }
        }
        dialog.addEventListener('keydown', onKeyDown)
        return () => dialog.removeEventListener('keydown', onKeyDown)
      }, [confirmForget, busy])
      React.useEffect(() => {
        if (!confirmForget) return undefined
        return () => {
          const trigger = confirmReturnRef.current
          confirmReturnRef.current = null
          if (trigger && trigger.isConnected) trigger.focus()
          else if (panelRef.current && panelRef.current.isConnected) panelRef.current.focus()
        }
      }, [confirmForget])
      const refresh = () => setRevision((n) => n + 1)
      const pickWorkspace = (id) => {
        rawRequest.current = ''
        setWsId(id); setMode({ kind: 'overview' }); setDraft(''); setRawId(''); setRawRecord(null); setEditing(null); setConfirmForget(''); setError('')
      }
      const submitSearch = (event) => {
        event.preventDefault()
        const query = draft.trim()
        rawRequest.current = ''
        setRawId(''); setRawRecord(null); setEditing(null); setConfirmForget('')
        if (query === '') setMode({ kind: 'overview' })
        else setMode({ kind: 'search', query, scope })
      }
      const openRaw = (id) => {
        if (rawId === id) { rawRequest.current = ''; setRawId(''); setRawRecord(null); setRawLoading(''); return }
        const boundKey = binding
        const boundWs = wsId
        rawRequest.current = id; setRawId(id); setRawRecord(null); setRawLoading(id)
        request('/auraf-memory/raw?workspace=' + encodeURIComponent(boundWs) + '&id=' + encodeURIComponent(id))
          .then((record) => { if (rawRequest.current !== id || rawBindingRef.current !== boundKey) return; setRawRecord(record); setRawLoading('') })
          .catch((e) => {
            if (rawRequest.current !== id || rawBindingRef.current !== boundKey) return
            setError(String(e.message || e)); rawRequest.current = ''; setRawId(''); setRawLoading('')
          })
      }
      const act = async (item, action, extra) => {
        const boundKey = bindingRef.current
        const boundWs = wsId
        if (result.key !== boundKey) return false
        setBusy(item.id + ':' + action); setError('')
        try {
          const payload = await request('/auraf-memory/action', {
            method: 'POST', headers: { 'content-type': 'application/json', 'x-auraf-memory': '1' },
            body: JSON.stringify({ workspace: boundWs, id: item.id, action, ...extra }),
          })
          if (bindingRef.current !== boundKey) return true
          if (action === 'forget') {
            rawRequest.current = ''
            setResult((current) => current.key === boundKey ? { ...current, items: current.items.filter((it) => it.id !== item.id) } : current)
            setRawId(''); setRawRecord(null); setRawLoading(''); setEditing(null); setConfirmForget('')
          } else {
            setResult((current) => current.key === boundKey
              ? { ...current, items: current.items.map((it) => it.id === item.id ? { ...it, annotations: payload.annotations } : it), counts: payload.counts || current.counts }
              : current)
          }
          refresh()
          return true
        } catch (e) { if (bindingRef.current === boundKey) setError(String(e.message || e)); return false }
        finally { if (bindingRef.current === boundKey) setBusy('') }
      }
      const toggleForgotten = () => {
        rawRequest.current = ''
        setRawId(''); setRawRecord(null); setEditing(null); setConfirmForget(''); setError('')
        setMode(mode.kind === 'forgotten' ? { kind: 'overview' } : { kind: 'forgotten' })
      }
      const items = result.key === queryKey ? result.items : []
      const counts = result.key === queryKey ? result.counts : null
      const loadingView = loading || result.key !== queryKey
      const total = counts && Number.isFinite(Number(counts.total)) ? Number(counts.total) : 0
      const visible = counts && Number.isFinite(Number(counts.visible)) ? Number(counts.visible) : 0
      return h('div', { ref: panelRef, tabIndex: -1, className: 'auraf-mem', 'data-auraf-panel': 'memory' },
        h('div', { className: 'auraf-mem-inner' },
          h('header', { className: 'auraf-mem-top' },
            h('div', null,
              h('div', { className: 'auraf-mem-kicker' }, 'AuraFolio · Marginalia'),
              h('h1', null, '记忆页边注'),
            ),
            h('div', { className: 'auraf-mem-sub' }, '项目的编年原文账本，<br/>每一笔都能回看，也能由你重新定轻重。'.split('<br/>').map((line, i) => h(React.Fragment, { key: i }, line, i === 0 ? h('br') : null))),
            counts ? h('div', { className: 'auraf-mem-counts', 'aria-label': '记忆计数' },
              h('span', null, h('strong', null, visible), '可检索'),
              h('span', null, h('strong', null, counts.pinned || 0), '置顶'),
              h('span', null, h('strong', null, counts.notes || 0), '页边注'),
              h('span', null, h('strong', null, counts.forgotten || 0), '已忘掉'),
            ) : null,
            counts && counts.forgotten > 0 ? h('button', {
              type: 'button', className: 'auraf-mem-btn auraf-mem-recovery-toggle',
              'aria-pressed': mode.kind === 'forgotten' ? 'true' : 'false', onClick: toggleForgotten,
            }, mode.kind === 'forgotten' ? '返回账本' : '查看已忘掉') : null,
          ),
          h('div', { className: 'auraf-mem-tools' },
            workspaces.length > 1 ? h('select', { className: 'auraf-mem-select', 'aria-label': '选择项目', value: wsId, onChange: (e) => pickWorkspace(e.target.value) },
              workspaces.map((w) => h('option', { key: w.id, value: w.id }, w.title))) : null,
            h('form', { className: 'auraf-mem-form', role: 'search', onSubmit: submitSearch },
              h('input', { className: 'auraf-mem-input', type: 'search', value: draft, onChange: (e) => setDraft(e.target.value), placeholder: '在这本账里找一句话、一个人、一件事…', 'aria-label': '搜索记忆原文', maxLength: 400 }),
              h('button', { className: 'auraf-mem-btn primary', type: 'submit' }, '检索'),
              mode.kind === 'search' ? h('button', { className: 'auraf-mem-btn', type: 'button', onClick: () => { setDraft(''); setMode({ kind: 'overview' }) } }, '回到索引') : null,
            ),
          ),
          mode.kind === 'search' ? h('div', { className: 'auraf-mem-scope' },
            h('span', null, '范围：'),
            h('label', null, h('input', { type: 'radio', name: 'auraf-mem-scope', checked: scope === 'all', onChange: () => { setScope('all'); setMode((m) => m.kind === 'search' ? { ...m, scope: 'all' } : m) } }), '全部历史'),
            h('label', null, h('input', { type: 'radio', name: 'auraf-mem-scope', checked: scope === 'recent', onChange: () => { setScope('recent'); setMode((m) => m.kind === 'search' ? { ...m, scope: 'recent' } : m) } }), '最近分片'),
            h('span', { className: 'auraf-mem-rule' }, '检索命中后打开原文确认，不把摘要当证据'),
          ) : h('div', { className: 'auraf-mem-scope' }, h('span', null, mode.kind === 'forgotten' ? '这些记录只在恢复页可见。恢复后会重新进入索引、检索与自动召回。' : mode.kind === 'overview' && total > 0 ? '置顶在前，其余按落盘时间倒序。点「读原文」展开完整记录。' : '账本按时间落盘，页边注是另记的一层。'),
            h('span', { className: 'auraf-mem-rule' }, total + ' 条原始记录 · ' + (counts ? counts.shards : '—') + ' 个可重建分片')),
          error ? h('div', { className: 'auraf-mem-error', role: 'alert' }, error) : null,
          workspaces.length === 0 ? h('div', { className: 'auraf-mem-empty' }, h('strong', null, '还没有可阅读的项目'), '先在项目栈打开一个工作区，记忆会跟着项目走。')
            : error ? null : loadingView && items.length === 0 ? h('div', { className: 'auraf-mem-loading', role: 'status' }, '正在翻开账本…')
              : items.length === 0 ? h('div', { className: 'auraf-mem-empty' },
                h('strong', null, mode.kind === 'search' ? '这一页没有相符的原文' : mode.kind === 'forgotten' ? '这里没有已忘掉的记录' : visible === 0 ? '这本账还没有可记起的原文' : '索引里暂时没有可显示的记录'),
                mode.kind === 'search' ? '换一个词，或扩大为「全部历史」。忘掉的记录不会出现在结果里。' : mode.kind === 'forgotten' ? '可检索的记录都在账本里。' : '在对话中说过的话会被自动保存在当前项目的记忆库；被选择忘掉的内容不会出现在这里。',
              ) : h('div', { className: 'auraf-mem-list' }, items.map((item) => {
                const ann = item.annotations || {}
                const open = rawId === item.id
                const confirm = confirmForget === item.id
                const isEditing = editing && editing.id === item.id
                const key = item.id
                return h('article', { key, className: 'auraf-mem-card', 'data-role': item.role, 'data-pinned': ann.pinned ? 'true' : 'false', 'data-memory-id': item.id, 'aria-labelledby': 'mem-id-' + key },
                  h('header', { className: 'auraf-mem-card-top' },
                    h('span', { className: 'auraf-mem-role' }, ROLE[item.role] || item.role || '记录'),
                    h('time', { className: 'auraf-mem-time', dateTime: new Date(Number(item.ts)).toISOString() }, formatTime(item.ts)),
                    ann.pinned ? h('span', { className: 'auraf-mem-pin' }, '◆ 置顶') : null,
                    h('span', { className: 'auraf-mem-id', id: 'mem-id-' + key, title: key }, '№ ' + String(key).slice(0, 12)),
                  ),
                  h('p', { className: 'auraf-mem-text' + (mode.kind === 'forgotten' ? '' : ' auraf-mem-preview') }, item.text),
                  open ? h('div', { className: 'auraf-mem-full', 'data-auraf-raw': 'true' },
                    rawLoading === item.id ? h('div', { className: 'auraf-mem-loading', role: 'status' }, '正在从原账本取出全文…')
                      : rawRecord && rawRecord.id === item.id ? h('p', { className: 'auraf-mem-text' }, rawRecord.text)
                        : h('div', { className: 'auraf-mem-loading' }, '原文尚未展开，请再试一次。'),
                  ) : null,
                  ann.note ? h('aside', { className: 'auraf-mem-side', 'aria-label': '你的页边注' },
                    h('span', { className: 'auraf-mem-side-label' }, '你的补充 / 更正 · 不改写原文'),
                    h('span', { className: 'auraf-mem-side-text' }, ann.note),
                  ) : null,
                  isEditing ? h('div', { className: 'auraf-mem-note-edit' },
                    h('textarea', { className: 'auraf-mem-note-input', value: editing.text, maxLength: 4000, autoFocus: true, placeholder: '写下补充、后来的更正，或提醒未来的自己…', 'aria-label': '页边注内容', onChange: (e) => setEditing({ id: editing.id, text: e.target.value }) }),
                    h('div', { className: 'auraf-mem-note-help' }, '这条注记单独保存在原记录旁边，不会替换上面的原文。留空保存可移除注记。' + editing.text.length + ' / 4000'),
                    h('div', { className: 'auraf-mem-actions', style: { borderTop: 0, paddingTop: 0, marginTop: 0 } },
                      h('button', { type: 'button', className: 'auraf-mem-btn primary', disabled: busy === item.id + ':note', onClick: async () => { if (await act(item, 'note', { text: editing.text })) setEditing(null) } }, busy === item.id + ':note' ? '正在记下…' : '保存页边注'),
                      h('button', { type: 'button', className: 'auraf-mem-btn', disabled: Boolean(busy), onClick: () => setEditing(null) }, '取消'),
                    ),
                  ) : null,
                  confirm ? h('div', { ref: confirmRef, className: 'auraf-mem-confirm', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': '确认忘掉这条记忆' },
                    h('strong', null, '不再记起这一条？'),
                    h('div', null, '确认后，它不会出现在索引、检索、读取或自动召回中。为了保持账本只追加，本地磁盘上的原始字节仍会保留；这不是物理删除。'),
                    h('div', { className: 'auraf-mem-confirm-actions' },
                      h('button', { type: 'button', className: 'auraf-mem-btn danger', disabled: busy === item.id + ':forget', onClick: () => act(item, 'forget') }, busy === item.id + ':forget' ? '正在忘掉…' : '确认忘掉'),
                      h('button', { type: 'button', className: 'auraf-mem-btn', disabled: Boolean(busy), onClick: () => setConfirmForget('') }, '保留这条'),
                    ),
                  ) : null,
                  mode.kind === 'forgotten' ? h('div', { className: 'auraf-mem-actions' },
                    h('button', { type: 'button', className: 'auraf-mem-btn primary', disabled: Boolean(busy), onClick: () => act(item, 'restore') }, busy === item.id + ':restore' ? '正在恢复…' : '恢复记忆'),
                    h('span', { className: 'auraf-mem-recovery-note' }, '恢复不会重建被忘掉时清空的置顶与页边注。'),
                  ) : h('div', { className: 'auraf-mem-actions' },
                    h('button', { type: 'button', className: 'auraf-mem-btn', 'aria-expanded': open ? 'true' : 'false', onClick: () => openRaw(item.id) }, open ? '收起原文' : '读原文'),
                    h('button', { type: 'button', className: 'auraf-mem-btn', disabled: Boolean(busy) || confirm, onClick: () => act(item, ann.pinned ? 'unpin' : 'pin') }, ann.pinned ? '取消置顶' : '置顶'),
                    h('button', { type: 'button', className: 'auraf-mem-btn', disabled: Boolean(busy) || confirm, onClick: () => { setConfirmForget(''); setEditing({ id: item.id, text: ann.note || '' }) } }, ann.note ? '改页边注' : '补充 / 更正'),
                    h('button', { type: 'button', className: 'auraf-mem-btn danger', disabled: Boolean(busy) || confirm, onClick: (event) => { confirmReturnRef.current = event.currentTarget; rawRequest.current = ''; setEditing(null); setRawId(''); setRawRecord(null); setConfirmForget(item.id) } }, '忘掉…'),
                  ),
                )
              })),
          h('footer', { className: 'auraf-mem-foot' }, '原账本只追加；索引可重建。置顶、补充和忘掉都是 reader 的选择，记录在旁注文件中。',
            total !== visible && counts ? ' 当前有 ' + (counts.forgotten || 0) + ' 条被选择不再记起。' : ''),
        ),
      )
    }

    return {
      inject: ['slots', 'layout'],
      apply(ctx) {
        let style = document.getElementById(STYLE_ID)
        if (!style) { style = document.createElement('style'); style.id = STYLE_ID; style.textContent = CSS; document.head.appendChild(style) }
        const open = () => { try { ctx.layout.selectPanel(PANEL_ID) } catch (error) { console.error('[aurafolio] memory panel failed to open', error) } }
        const onOpen = () => open()
        document.addEventListener('auraf:open-memory', onOpen)
        ctx.effect(() => () => { document.removeEventListener('auraf:open-memory', onOpen); const own = document.getElementById(STYLE_ID); if (own) own.remove() })
        try { window.__aurafOpenMemory = open } catch (_noWindow) {}
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, MemoryPanel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 32, label: () => '记忆' }, MemoryIcon))
      },
    }
  },
})
