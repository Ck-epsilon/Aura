/**
 * AuraFolio settings — organised by what the reader wants to do.
 *
 * 外观 / 阅读与过程 / 声音与提示 / 设备与连接 / 交接与规则 / 诊断. The two form studies change
 * live through @aurafolio/theme's `aurafolioTheme` service and persist
 * independently of the official light/dark appearance. Nothing here calls the
 * official font setters; the scoped study typography lives in the theme plugin.
 */
window.__ModuleLoader__.load({
  id: '@aurafolio/settings',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'aurafolio.settings'
    const BUILD = 300
    const SECTION_ORDER = 40
    const STYLE_ID = 'auraf-settings-v300'

    const CSS = `
.auraf-set { padding: 4px 0 28px; max-width: 760px; color: var(--dsw-alias-label-primary); }
.auraf-set * { box-sizing: border-box; }
.auraf-set-head { display:flex; align-items:flex-end; gap:12px; padding:0 0 16px; border-bottom:1px solid var(--dsw-alias-border-l1); margin-bottom:16px; }
.auraf-set-title { font-family:var(--auraf-heading-font, "Bahnschrift", "Microsoft YaHei UI", sans-serif); font-size:28px; line-height:1; font-weight:700; letter-spacing:.025em; margin:0; }
.auraf-set-kicker { font-size:10px; letter-spacing:.18em; text-transform:uppercase; color:var(--auraf-accent-text, var(--auraf-accent, var(--dsw-alias-brand-primary))); font-weight:700; margin-bottom:6px; }
.auraf-set-version { margin-left:auto; font:11px ui-monospace,Consolas,monospace; color:var(--dsw-alias-label-secondary); padding-bottom:2px; }
.auraf-set-sec { margin:0 0 14px; padding:16px 18px; border:1px solid var(--dsw-alias-border-l1); border-radius:var(--auraf-r-card, 12px); background:var(--dsw-alias-bg-layer-1); box-shadow:var(--auraf-shadow-card, none); }
.auraf-set-sec h2 { font-size:14px; font-weight:650; margin:0 0 3px; letter-spacing:.012em; }
.auraf-set-lede { margin:0 0 13px; color:var(--dsw-alias-label-secondary); font-size:12px; line-height:1.6; }
.auraf-set-row { display:flex; align-items:center; gap:16px; padding:11px 0; border-top:1px solid var(--dsw-alias-border-l1); }
.auraf-set-row:first-of-type { border-top:0; padding-top:2px; }
.auraf-set-copy { flex:1; min-width:0; }
.auraf-set-label { font-size:13px; font-weight:600; }
.auraf-set-hint { margin-top:3px; color:var(--dsw-alias-label-secondary); font-size:11px; line-height:1.6; }
.auraf-set-btn { font:inherit; cursor:pointer; min-height:34px; padding:5px 13px; color:var(--dsw-alias-label-primary); background:transparent; border:1px solid var(--dsw-alias-border-l1); border-radius:var(--auraf-r-control, 8px); transition:background-color 120ms ease, border-color 120ms ease, color 120ms ease; }
.auraf-set-btn:hover:not(:disabled) { border-color:var(--auraf-accent-text, var(--auraf-accent, var(--dsw-alias-brand-primary))); color:var(--auraf-accent-text, var(--auraf-accent, var(--dsw-alias-brand-primary))); }
.auraf-set-btn:active:not(:disabled) { transform:translateY(1px); }
.auraf-set button:focus-visible, .auraf-set summary:focus-visible { outline:2px solid var(--auraf-focus, var(--auraf-accent-text, var(--dsw-alias-brand-primary))); outline-offset:2px; }
.auraf-set-btn[aria-pressed="true"] { border-color:var(--auraf-accent, var(--dsw-alias-brand-primary)); background:var(--auraf-accent, var(--dsw-alias-brand-primary)); color:var(--auraf-on-accent, var(--auraf-paper, #fff)); }
.auraf-set-btn[aria-pressed="true"]:hover:not(:disabled) { border-color:var(--auraf-action-hover, var(--auraf-accent, var(--dsw-alias-brand-primary))); background:var(--auraf-action-hover, var(--auraf-accent, var(--dsw-alias-brand-primary))); color:var(--auraf-on-accent, var(--auraf-paper, #fff)); }
.auraf-set-btn:disabled, .auraf-study:disabled { opacity:.48; cursor:not-allowed; border-color:var(--dsw-alias-border-l1); color:var(--dsw-alias-label-tertiary); box-shadow:none; }
.auraf-switch { position:relative; display:inline-flex; align-items:center; flex:0 0 auto; width:46px; height:28px; padding:0; cursor:pointer; border-radius:var(--auraf-r-pill,999px); background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l1); }
.auraf-switch:hover:not(:disabled) { border-color:var(--auraf-accent-text, var(--dsw-alias-brand-primary)); }
.auraf-switch:disabled { opacity:.45; cursor:not-allowed; }
.auraf-switch[aria-checked="true"] { background:var(--auraf-accent, var(--dsw-alias-brand-primary)); border-color:var(--auraf-accent, var(--dsw-alias-brand-primary)); }
.auraf-switch-knob { position:absolute; top:3px; width:20px; height:20px; border-radius:inherit; background:var(--auraf-on-accent, var(--auraf-paper, #fff)); box-shadow:0 1px 2px rgba(0,0,0,.24); }
.auraf-switch[aria-checked="false"] .auraf-switch-knob { background:var(--dsw-alias-label-tertiary, #9a9389); }
.auraf-set-studies { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
.auraf-study { text-align:left; cursor:pointer; position:relative; overflow:hidden; padding:0; color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l1); border-radius:var(--auraf-r-card,12px); box-shadow:var(--auraf-shadow-card,none); }
.auraf-study { transition:border-color 120ms ease, box-shadow 120ms ease; }
.auraf-study:hover:not(:disabled):not([aria-pressed="true"]) { border-color:var(--dsw-alias-border-l2); }
.auraf-study[aria-pressed="true"] { border-color:var(--auraf-accent,var(--dsw-alias-brand-primary)); box-shadow:0 0 0 1px var(--auraf-accent,var(--dsw-alias-brand-primary)),var(--auraf-shadow-card,none); }
.auraf-study:disabled { cursor:not-allowed; }
.auraf-study-swatch { display:block; height:78px; position:relative; overflow:hidden; border-bottom:1px solid var(--dsw-alias-border-l1); }
.auraf-study-swatch b { position:absolute; display:block; font-family:"Bahnschrift","Microsoft YaHei UI",sans-serif; font-weight:600; font-size:30px; letter-spacing:.02em; line-height:1; }
.auraf-study-red .auraf-study-swatch { background:#f5eee2 linear-gradient(116deg, transparent 0 77%, rgba(183,57,47,.20) 77% 78%, rgba(183,57,47,.07) 78% 100%); }
.auraf-study-red .auraf-study-swatch b:first-child { color:#281d18; left:18px; top:15px; font-weight:700; text-shadow:2px 2px 0 rgba(183,57,47,.26); transform:skewX(-2deg); }
.auraf-study-red .auraf-study-swatch b:last-child { color:#5f4c40; right:12px; bottom:12px; font-size:11px; letter-spacing:.12em; }
.auraf-study-stone .auraf-study-swatch { background:linear-gradient(90deg,#273230 0 36px,#e8e2d5 36px); box-shadow:inset 0 -1px 0 rgba(36,47,45,.18); }
.auraf-study-stone .auraf-study-swatch b:first-child { color:#222927; left:54px; top:16px; font-size:28px; font-weight:600; letter-spacing:.11em; border-left:3px solid #a4493f; padding-left:11px; }
.auraf-study-stone .auraf-study-swatch b:last-child { color:#4d5955; right:14px; bottom:13px; font-size:10px; letter-spacing:.15em; }
.auraf-study-copy { padding:12px 14px 14px; display:block; }
.auraf-study-name { display:flex; align-items:baseline; gap:8px; font-size:15px; font-weight:650; }
.auraf-study-latin { font-size:9px; letter-spacing:.13em; font-weight:700; color:var(--auraf-accent-text,var(--auraf-accent,var(--dsw-alias-brand-primary))); }
.auraf-study-note { display:block; margin-top:5px; font-size:11px; line-height:1.6; color:var(--dsw-alias-label-secondary); }
.auraf-study-mark { position:absolute; right:10px; top:10px; padding:2px 7px; font-size:10px; font-weight:700; background:var(--auraf-accent,var(--dsw-alias-brand-primary)); color:var(--auraf-on-accent,var(--auraf-paper,#fff)); border-radius:var(--auraf-r-pill,99px); }
.auraf-set-steps { display:flex; align-items:center; gap:6px; }
 .auraf-set-steps button { width:32px; padding:0; text-align:center; }
 .auraf-set-position { width:26px; text-align:center; font:12px ui-monospace,Consolas,monospace; color:var(--dsw-alias-label-secondary); }
 .auraf-set-volume { display:flex; align-items:center; gap:10px; flex:0 1 230px; }
 .auraf-set-volume input { width:130px; min-width:0; accent-color:var(--auraf-accent, var(--dsw-alias-brand-primary)); }
 .auraf-set-volume output { width:38px; text-align:right; font:11px ui-monospace,Consolas,monospace; color:var(--dsw-alias-label-secondary); }
.auraf-set-doc { display:flex; align-items:center; gap:14px; padding:12px 14px; border:1px dashed var(--dsw-alias-border-l2); border-radius:var(--auraf-r-control,8px); background:var(--dsw-alias-bg-base); }
.auraf-set-doc-copy { flex:1; min-width:0; font-size:12px; line-height:1.65; color:var(--dsw-alias-label-secondary); }
.auraf-set-doc-copy strong { color:var(--dsw-alias-label-primary); font-weight:600; }
.auraf-set details { padding:0; }
.auraf-set summary { cursor:pointer; list-style:none; display:flex; align-items:center; gap:8px; font-size:13px; font-weight:650; }
.auraf-set summary::-webkit-details-marker { display:none; }
.auraf-set summary::before { content:"＋"; color:var(--auraf-accent-text,var(--auraf-accent,var(--dsw-alias-brand-primary))); font-weight:400; }
.auraf-set details[open] summary::before { content:"－"; }
.auraf-set-diagnostics { margin-top:12px; font:11px/1.8 ui-monospace,Consolas,monospace; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
.auraf-set-diagnostics div { display:flex; gap:12px; border-top:1px solid var(--dsw-alias-border-l1); padding:4px 0; }
.auraf-set-diagnostics span:first-child { flex:0 0 88px; color:var(--dsw-alias-label-primary); }
.auraf-set-foot { padding:5px 2px 0; font-size:11px; color:var(--dsw-alias-label-secondary); }
@media (max-width:580px) { .auraf-set-studies { grid-template-columns:1fr; } .auraf-set { padding-bottom:20px; } .auraf-set-doc { align-items:flex-start; flex-direction:column; } }
@media (prefers-reduced-motion:reduce) { .auraf-set * { transition:none !important; animation:none !important; } }
`

    function Switch(props) {
      const { checked, onChange, motionOn, label } = props
      return h('button', {
        type: 'button', role: 'switch', 'aria-checked': checked ? 'true' : 'false', 'aria-label': label || '',
        className: 'auraf-switch',
        style: { transition: motionOn === false ? 'none' : 'background 160ms ease' },
        onClick: () => { if (typeof onChange === 'function') onChange(!checked) },
      }, h('span', {
        'aria-hidden': 'true', className: 'auraf-switch-knob',
        style: { left: checked ? '21px' : '3px', transition: motionOn === false ? 'none' : 'left 160ms ease' },
      }))
    }

    function firstFamily(node) {
      return ((window.getComputedStyle(node).fontFamily || '').split(',')[0].trim() || '?')
    }

    function conversationFontReport() {
      const term = document.querySelector('.aurafont-term')
      if (!term) return '尚未打开会话，暂无渲染样本'
      const markdown = term.querySelector('[class*="markdown"]')
      return '容器 ' + firstFamily(term) + ' · 正文 ' + (markdown ? firstFamily(markdown) : '未命中')
    }

    function SettingsPage(props) {
      const { prefs, studio, sounds } = props
      const [prefsState, setPrefsState] = React.useState(() => prefs.get())
      const [study, setStudy] = React.useState(() => studio.getStudy())
      const [, refreshSoundAvailability] = React.useState(0)
      React.useEffect(() => prefs.subscribe(setPrefsState), [prefs])
      React.useEffect(() => studio.subscribe(setStudy), [studio])
      const motionOn = prefsState.motion !== false
      const soundOn = prefsState.sound !== false
      const soundVolume = Number.isInteger(prefsState.soundVolume) ? prefsState.soundVolume : 60
      const soundAvailable = Boolean(sounds && typeof sounds.supported === 'function' && sounds.supported())
      const canPreview = soundAvailable && soundVolume > 0
      const previewSound = (kind) => {
        if (!canPreview || !sounds || typeof sounds.preview !== 'function') return
        try {
          if (!sounds.preview(kind)) refreshSoundAvailability((version) => version + 1)
        } catch (_audio) {
          refreshSoundAvailability((version) => version + 1)
        }
      }
      // The document capture listener runs before this control changes the
      // preference, so enabling sound here needs a fresh unlock inside the same
      // trusted click/keyboard event. Otherwise a later automatic cue is lost
      // until the user happens to make some unrelated gesture.
      const unlockSoundControl = () => {
        if (!sounds || typeof sounds.unlock !== 'function') return
        try {
          if (!sounds.unlock()) refreshSoundAvailability((version) => version + 1)
        } catch (_audio) {
          refreshSoundAvailability((version) => version + 1)
        }
      }
      const studyList = studio.studies
      const current = studyList.find((item) => item.id === study) || studyList[0]
      const layers = Number(prefsState.railLayers) || 6
      const openHandoff = () => {
        document.dispatchEvent(new CustomEvent('auraf:open-handoff'))
        // The handoff panel is a sibling main panel, so leave the settings sheet
        // after selecting it; otherwise its backdrop hides the destination.
        const close = [...document.querySelectorAll('button')].find((node) => node.getBoundingClientRect().width > 0 && (node.getAttribute('aria-label') === '关闭' || node.innerText.trim() === '关闭'))
        if (close) close.click()
      }
      const pickStudy = (id) => {
        try { studio.setStudy(id) } catch (_error) { /* read-only storage still switches in-memory */ }
      }
      return h('div', { className: 'auraf-set', 'data-auraf-settings': String(BUILD) },
        h('header', { className: 'auraf-set-head' },
          h('div', null,
            h('div', { className: 'auraf-set-kicker' }, 'AuraFolio · Reader’s desk'),
            h('h1', { className: 'auraf-set-title' }, '设置'),
          ),
          h('span', { className: 'auraf-set-version' }, 'v' + props.version + ' · build ' + BUILD),
        ),
        h('section', { className: 'auraf-set-sec', 'aria-labelledby': 'auraf-appearance-title' },
          h('h2', { id: 'auraf-appearance-title' }, '外观'),
          h('p', { className: 'auraf-set-lede' }, '选择这套工作台的气质。切换立即生效并留在本机；它与官方「浅色 / 深色」独立，两者可以自由组合。'),
          h('div', { className: 'auraf-set-studies', role: 'group', 'aria-label': 'AuraFolio 主题' },
            studyList.map((item) => {
              const selected = study === item.id
              const cls = item.id === 'stone' ? 'auraf-study auraf-study-stone' : 'auraf-study auraf-study-red'
              return h('button', {
                key: item.id, type: 'button', className: cls, 'aria-pressed': selected ? 'true' : 'false',
                'data-study': item.id, onClick: () => pickStudy(item.id),
              },
                h('span', { className: 'auraf-study-swatch', 'aria-hidden': 'true' },
                  h('b', null, item.id === 'stone' ? '序' : '动'), h('b', null, item.latin)),
                h('span', { className: 'auraf-study-copy' },
                  h('span', { className: 'auraf-study-name' }, item.name, h('span', { className: 'auraf-study-latin' }, item.latin)),
                  h('span', { className: 'auraf-study-note' }, item.note),
                ),
                selected ? h('span', { className: 'auraf-study-mark' }, '正在使用') : null,
              )
            }),
          ),
        ),
        h('section', { className: 'auraf-set-sec', 'aria-labelledby': 'auraf-reading-title' },
          h('h2', { id: 'auraf-reading-title' }, '阅读与过程'),
          h('p', { className: 'auraf-set-lede' }, '这里只保留真正改变阅读手感的偏好。过程台账始终跟随官方的工作详情：简洁、标准、详细时折叠，完全展开时让位给原界面。'),
          h('div', { className: 'auraf-set-row' },
            h('div', { className: 'auraf-set-copy' },
              h('div', { className: 'auraf-set-label' }, '轻动效'),
              h('div', { className: 'auraf-set-hint' }, '菜单、切换与导航的反馈；关闭后即时收敛。正文不会整块浮现或逐词刷出。'),
            ),
            h(Switch, { checked: motionOn, motionOn, label: '轻动效', onChange: (next) => prefs.set({ motion: next }) }),
          ),
          h('div', { className: 'auraf-set-row' },
            h('div', { className: 'auraf-set-copy' },
              h('div', { className: 'auraf-set-label' }, '项目栏纸叠厚度'),
              h('div', { className: 'auraf-set-hint' }, '纸叠的缩放范围：3 最克制，8 最丰厚；实际厚度还会随会话数变化。'),
            ),
            h('div', { className: 'auraf-set-steps', role: 'group', 'aria-label': '纸叠厚度' },
              h('button', { type: 'button', className: 'auraf-set-btn', disabled: layers <= 3, 'aria-label': '减少纸叠厚度', onClick: () => prefs.set({ railLayers: layers - 1 }) }, '−'),
              h('span', { className: 'auraf-set-position', 'aria-live': 'polite' }, String(layers)),
              h('button', { type: 'button', className: 'auraf-set-btn', disabled: layers >= 8, 'aria-label': '增加纸叠厚度', onClick: () => prefs.set({ railLayers: layers + 1 }) }, '＋'),
            ),
          ),
        ),
        h('section', { className: 'auraf-set-sec', 'aria-labelledby': 'auraf-sound-title' },
          h('h2', { id: 'auraf-sound-title' }, '声音与提示'),
          h('p', { className: 'auraf-set-lede' }, '两枚木槌声由 Web Audio 在本机实时合成，不加载音频文件。它们借鉴 Apple “Tri-tone” 的三音轮廓，共享根音与收尾八度：完成用 D4–A4–D5 的纯五度、八度收束；待决策把中间音降半音成 D4–G♯4–D5，用三全音与更短的余韵表达「还差你一句」。'),
          h('div', { className: 'auraf-set-row' },
            h('div', { className: 'auraf-set-copy' },
              h('div', { className: 'auraf-set-label' }, '提示音'),
              h('div', { className: 'auraf-set-hint' }, '在新的待决策或回合回落时提示。首次在页面点击或按键后，浏览器才允许出声。'),
            ),
            h(Switch, {
              checked: soundOn, motionOn, label: '提示音',
              onChange: (next) => {
                prefs.set({ sound: next })
                if (next && prefs.get().soundVolume > 0) unlockSoundControl()
              },
            }),
          ),
          h('div', { className: 'auraf-set-row' },
            h('div', { className: 'auraf-set-copy' },
              h('div', { className: 'auraf-set-label' }, '提示音音量'),
              h('div', { className: 'auraf-set-hint' }, '默认 60%，拖到 0 即静音。只缩放这两枚提示音。'),
            ),
            h('div', { className: 'auraf-set-volume' },
              h('input', {
                type: 'range', min: 0, max: 100, step: 5, value: soundVolume,
                disabled: !soundAvailable, 'aria-label': '提示音音量', 'aria-valuetext': soundVolume + '%',
                onChange: (event) => {
                  const next = Number(event.target.value)
                  prefs.set({ soundVolume: next })
                  if (next > 0 && prefs.get().sound !== false) unlockSoundControl()
                },
              }),
              h('output', { 'aria-label': '当前提示音音量' }, soundVolume + '%'),
            ),
          ),
          h('div', { className: 'auraf-set-row' },
            h('div', { className: 'auraf-set-copy' },
              h('div', { className: 'auraf-set-label' }, '待决策 · 悬问'),
              h('div', { className: 'auraf-set-hint' }, 'D4–G♯4–D5：三全音代替纯五度，音更短、余韵收得更快。新的问题、计划确认或授权等待出现时响一次。'),
            ),
            h('button', {
              type: 'button', className: 'auraf-set-btn', disabled: !canPreview,
              'data-sound-preview': 'decision', onClick: () => previewSound('decision'),
            }, '试听待决策'),
          ),
          h('div', { className: 'auraf-set-row' },
            h('div', { className: 'auraf-set-copy' },
              h('div', { className: 'auraf-set-label' }, '已完成 · 收束'),
              h('div', { className: 'auraf-set-hint' }, 'D4–A4–D5：Apple Tri-tone 的 1–5–8 上行轮廓，纯五度与八度，尾音更长。运行稳定回落后响一次；它是回合收束提醒，不是成功回执，部分失败或取消也可能响。'),
            ),
            h('button', {
              type: 'button', className: 'auraf-set-btn', disabled: !canPreview,
              'data-sound-preview': 'complete', onClick: () => previewSound('complete'),
            }, '试听已完成'),
          ),
          h('div', { className: 'auraf-set-hint' }, soundAvailable
            ? '总开关关闭时仍可试听；刷新页面后的最初两秒只校准、不补播旧提醒。'
            : '此环境没有 Web Audio；总开关仍可切换并保存，音量暂不可调，两枚试听不可用。'),
        ),
        h('section', { className: 'auraf-set-sec', 'aria-labelledby': 'auraf-devices-title' },
          h('h2', { id: 'auraf-devices-title' }, '设备与连接'),
          h('p', { className: 'auraf-set-lede', style: { marginBottom: '2px' } }, '手机入口常驻项目栈，不再藏在显示开关后面。实际连接与二维码由手机远程面板管理，设备吊销归官方 Host；这里不复制第二套连接状态。'),
        ),
        h('section', { className: 'auraf-set-sec', 'aria-labelledby': 'auraf-handoff-title' },
          h('h2', { id: 'auraf-handoff-title' }, '交接与规则'),
          h('p', { className: 'auraf-set-lede' }, '在当前项目的根目录维护 HANDOFF.md 与 AGENTS.md。新会话由官方指令加载器读取；Folio 不采集对话，也不会自动生成或保存。'),
          h('div', { className: 'auraf-set-doc' },
            h('div', { className: 'auraf-set-doc-copy' },
              h('strong', null, '交接是文件，不是回忆库。'),
              ' HANDOFF.md 写下阶段目标、决定和下一步；AGENTS.md 留给长期规则。两份都是可用任意编辑器打开的普通 Markdown。',
            ),
            h('button', { type: 'button', className: 'auraf-set-btn', onClick: openHandoff }, '打开交接与规则'),
          ),
        ),
        h('section', { className: 'auraf-set-sec' },
          h('details', null,
            h('summary', null, '诊断与版本'),
            h('div', { className: 'auraf-set-diagnostics' },
              h('div', null, h('span', null, '版本'), h('span', null, 'AuraFolio ' + props.version + ' · 设置界面 build ' + BUILD)),
              h('div', null, h('span', null, '当前主题'), h('span', { 'data-diagnostic': 'study' }, current.name + ' / ' + current.latin)),
              h('div', null, h('span', null, '主题持久化'), h('span', null, '本机独立存储 · 不写官方颜色或字体偏好')),
              h('div', null, h('span', null, '阅读字形'), h('span', { 'data-diagnostic': 'fonts' }, conversationFontReport())),
              h('div', null, h('span', null, '动效'), h('span', null, motionOn ? '轻动效开启' : '仅保留必要的即时状态变化')),
              h('div', null, h('span', null, '提示音'), h('span', { 'data-diagnostic': 'sound' }, soundAvailable ? (soundOn ? '开启 · ' + soundVolume + '%' : '关闭') : 'Web Audio 不可用')),
              h('div', null, h('span', null, '智能体'), h('span', null, '过程折叠由官方工作详情决定 · 无独立审查')),
            ),
          ),
        ),
        h('div', { className: 'auraf-set-foot' }, '这些偏好只影响这台设备上的阅读界面，不会改写官方模型、工具或会话数据。'),
      )
    }

    return {
      inject: ['aurafolio', 'aurafolioTheme', 'slots', 'locale'],
      apply(ctx) {
        try { ctx.locale.register(NS, 'zh', { page: 'AuraFolio' }) } catch (_exists) {}
        const t = (key) => {
          try { const value = ctx.locale.bind(NS)(key); return typeof value === 'string' ? value : 'AuraFolio' }
          catch (_bind) { return 'AuraFolio' }
        }
        let style = document.getElementById(STYLE_ID)
        if (!style) {
          style = document.createElement('style')
          style.id = STYLE_ID
          style.textContent = CSS
          document.head.appendChild(style)
        }
        ctx.effect(() => () => { const own = document.getElementById(STYLE_ID); if (own) own.remove() })
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'aurafolio', order: SECTION_ORDER, label: () => t('page'), locale: NS,
          inject: () => ({ prefs: ctx.aurafolio.prefs, studio: ctx.aurafolioTheme, sounds: ctx.aurafolio.sounds, version: ctx.aurafolio.version }),
        }, SettingsPage))
      },
    }
  },
})
