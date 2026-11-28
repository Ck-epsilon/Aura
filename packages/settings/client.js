/**
 * AuraFolio settings — Client half.
 *
 * One `settings.section` page. Display preferences live in the core service's
 * browser-local store (`ctx.aurafolio.prefs`); the theme preference is written
 * through the theme service so the Host-side settings scope stays the authority.
 */
window.__ModuleLoader__.load({
  id: '@aurafolio/settings',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'aurafolio.settings'
    // Visible build marker: bump on every change so a verification run can prove
    // the page is executing the current bundle (see evidence/M4-persistence-defect.md).
    const BUILD = 243
    // Slot order: after the shipped sections, before diagnostics-only plugins.
    const SECTION_ORDER = 40

    const pageStyle = { padding: '4px 0 24px', maxWidth: '720px' }
    const sectionStyle = {
      border: '1px solid var(--dsw-alias-border-l1)',
      background: 'var(--dsw-alias-bg-layer-1)',
      borderRadius: '12px',
      padding: '14px 16px',
      margin: '0 0 14px',
    }
    const headingStyle = { fontSize: '13px', fontWeight: 600, margin: '0 0 10px' }
    const rowStyle = { display: 'flex', alignItems: 'center', gap: '12px', padding: '6px 0' }
    const labelStyle = { flex: '1 1 auto', fontSize: '13px' }
    const hintStyle = { color: 'var(--dsw-alias-label-secondary)', fontSize: '11px', marginTop: '2px' }
    const groupStyle = { display: 'inline-flex', gap: '6px' }

    function optionStyle(active) {
      return {
        padding: '4px 12px',
        borderRadius: '8px',
        fontSize: '12px',
        cursor: 'pointer',
        border: '1px solid ' + (active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l1)'),
        background: active ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
        color: active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-primary)',
      }
    }

    function Choice(props) {
      const { options, value, onPick } = props
      return h(
        'div',
        { style: groupStyle, role: 'group' },
        options.map((option) =>
          h(
            'button',
            {
              key: option.value,
              type: 'button',
              'aria-pressed': value === option.value ? 'true' : 'false',
              onClick: () => onPick(option.value),
              style: optionStyle(value === option.value),
            },
            option.label,
          ),
        ),
      )
    }

    /**
     * A switch is a state, not a command: the track shows the position without
     * reading either word. Motion is skipped when the user turned motion off.
     */
    function Switch(props) {
      const { checked, onChange, motionOn, label } = props
      const duration = motionOn === false ? 'none' : '160ms ease'
      return h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'aria-checked': checked ? 'true' : 'false',
          'aria-label': label || '',
          className: 'auraf-switch',
          onClick: (event) => {
            event.preventDefault()
            event.stopPropagation()
            if (typeof onChange === 'function') onChange(!checked)
          },
          style: {
            position: 'relative',
            display: 'inline-flex',
            alignItems: 'center',
            flex: '0 0 auto',
            width: '38px',
            height: '22px',
            padding: 0,
            border: '1px solid ' + (checked ? 'transparent' : 'rgba(255,255,255,.18)'),
            borderRadius: '999px',
            background: checked ? 'var(--dsw-alias-success, #34c759)' : 'var(--dsw-alias-bg-layer-2, #232327)',
            cursor: 'pointer',
            transition: 'background ' + duration,
          },
        },
        h('span', {
          'aria-hidden': 'true',
          style: {
            position: 'absolute',
            top: '2px',
            left: checked ? '18px' : '2px',
            width: '16px',
            height: '16px',
            borderRadius: '50%',
            background: '#fff',
            boxShadow: '0 1px 2px rgba(0,0,0,.35)',
            transition: 'left ' + duration,
          },
        }),
      )
    }

    function SettingsPage(props) {
      const { theme, prefs, version, t } = props
      const [themeSnap, setThemeSnap] = React.useState(() =>
        theme && typeof theme.getTheme === 'function' ? theme.getTheme() : null,
      )
      const [prefSnap, setPrefSnap] = React.useState(() => prefs.get())

      React.useEffect(() => {
        if (!prefs || typeof prefs.subscribe !== 'function') return undefined
        return prefs.subscribe(setPrefSnap)
      }, [prefs])

      const preference = (themeSnap && themeSnap.preference) || 'system'

      // One row per feature toggle. `prefSnap` may predate a key, so the declared
      // default decides the initial position instead of "undefined = off".
      const featureRow = (key, label, hint, defaultOn) => {
        const value = prefSnap[key] === undefined ? (defaultOn ? 'on' : 'off') : prefSnap[key] ? 'on' : 'off'
        return h(
          'div',
          { style: rowStyle },
          h('div', { style: labelStyle }, label, h('div', { style: hintStyle }, hint)),
          h(Switch, {
            checked: value === 'on',
            motionOn: prefSnap.motion !== false,
            label,
            onChange: (next) => prefs.set({ [key]: next }),
          }),
        )
      }

      const pickTheme = (id) => {
        try {
          // Write our own copy first: it survives reloads even when the Host
          // settings scope cannot persist in the current deployment.
          prefs.set({ theme: id })
          theme.setTheme(id)
          setThemeSnap(theme.getTheme())
        } catch (err) {
          console.error('[aurafolio] setTheme failed', err)
        }
      }

      // ── tool switches ─────────────────────────────────────────────────────
      // The launcher exposes a loopback control surface (/tools, /host/restart).
      // When the page is opened in a plain browser there is no control surface:
      // say so instead of showing switches that quietly do nothing.
      const [tools, setTools] = React.useState({ status: 'loading', families: [], disabled: [], dirty: false, restart: '' })
      const controlPort = window.__AURAFOLIO_CONTROL_PORT__ || 1837
      const controlBase = 'http://127.0.0.1:' + controlPort

      React.useEffect(() => {
        // Shelved: no control surface runs, so do not probe for one on open.
        if (!window.__AURAFOLIO_TOOL_SWITCHES__) return undefined
        let alive = true
        fetch(controlBase + '/tools')
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error('HTTP ' + response.status))))
          .then((body) => {
            if (!alive) return
            setTools({ status: 'ready', families: body.families || [], disabled: body.disabled || [], dirty: false, restart: '' })
          })
          .catch((error) => {
            if (!alive) return
            setTools((current) => ({ ...current, status: 'offline', restart: String(error && error.message || error) }))
          })
        return () => {
          alive = false
        }
      }, [])

      const toggleTool = (familyId) => {
        const disabled = tools.disabled.includes(familyId)
          ? tools.disabled.filter((id) => id !== familyId)
          : tools.disabled.concat([familyId])
        setTools((current) => ({ ...current, disabled, dirty: true, restart: '' }))
        fetch(controlBase + '/tools', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ disabled }),
        })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error('HTTP ' + response.status))))
          .catch((error) => {
            setTools((current) => ({ ...current, status: 'offline', restart: String(error && error.message || error) }))
          })
      }

      const restartHost = () => {
        setTools((current) => ({ ...current, restart: '正在重启 Host…' }))
        fetch(controlBase + '/host/restart', { method: 'POST' })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error('HTTP ' + response.status))))
          .then(() => setTools((current) => ({ ...current, dirty: false, restart: '已请求重启；窗口会在就绪后自动恢复' })))
          .catch((error) => setTools((current) => ({ ...current, restart: '重启失败: ' + String(error && error.message || error) })))
      }

      const toolRow = (family) => {
        const off = tools.disabled.includes(family.id)
        return h(
          'div',
          { key: family.id, style: rowStyle },
          h(
            'div',
            { style: labelStyle },
            family.label,
            h('div', { style: hintStyle }, family.hint || ''),
          ),
          h(
            'button',
            {
              type: 'button',
              onClick: () => toggleTool(family.id),
              disabled: tools.status !== 'ready',
              'aria-pressed': off ? 'true' : 'false',
              style: {
                minWidth: '64px',
                padding: '4px 10px',
                borderRadius: '999px',
                cursor: tools.status === 'ready' ? 'pointer' : 'not-allowed',
                border: '1px solid var(--dsw-alias-border-l2)',
                background: off ? 'transparent' : 'var(--dsw-alias-brand-primary)',
                // On the brand fill the label must flip with the theme: the dark
                // theme's brand is a light tan, where white text disappears.
                color: off ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-bg-base)',
                fontSize: '12px',
              },
            },
            off ? '已关闭' : '已开启',
          ),
        )
      }

      return h(
        'div',
        { style: pageStyle },
        h(
          'section',
          { style: sectionStyle },
          h('h3', { style: headingStyle }, t('theme.title')),
          h(
            'div',
            { style: rowStyle },
            h(
              'div',
              { style: labelStyle },
              t('theme.label'),
              h('div', { style: hintStyle }, t('theme.hint')),
            ),
            h(Choice, {
              value: preference,
              onPick: pickTheme,
              options: [
                { value: 'system', label: t('theme.system') },
                { value: 'light', label: t('theme.light') },
                { value: 'dark', label: t('theme.dark') },
              ],
            }),
          ),
        ),
        h(
          'section',
          { style: sectionStyle },
          h('h3', { style: headingStyle }, t('rail.title')),
          h(
            'div',
            { style: rowStyle },
            h(
              'div',
              { style: labelStyle },
              t('rail.layers'),
              h('div', { style: hintStyle }, t('rail.layersHint')),
            ),
            h(Choice, {
              value: prefSnap.railLayers,
              onPick: (value) => prefs.set({ railLayers: value }),
              options: [
                { value: 2, label: '2' },
                { value: 3, label: '3' },
                { value: 4, label: '4' },
                { value: 6, label: '6' },
              ],
            }),
          ),
          h(
            'div',
            { style: rowStyle },
            h('div', { style: labelStyle }, t('rail.motion')),
            h(Switch, {
              checked: prefSnap.motion !== false,
              motionOn: prefSnap.motion !== false,
              label: t('rail.motion'),
              onChange: (next) => prefs.set({ motion: next }),
            }),
          ),
        ),
        h(
          'section',
          { style: sectionStyle },
          h('h3', { style: headingStyle }, t('feat.title')),
          featureRow('resumeCard', t('feat.resume'), t('feat.resumeHint'), true),
          featureRow('evidenceReceipts', t('feat.evidence'), t('feat.evidenceHint'), true),
          featureRow('skillLibrary', t('feat.skills'), t('feat.skillsHint'), true),
          featureRow('planFirst', t('feat.plan'), t('feat.planHint'), false),
          featureRow('remotePanel', '手机远程', '显示手机访问入口（二维码 / 状态）；关闭后不展示该面板', true),
        ),
        // Tool switches are shelved: a profile-level overlay cannot govern
        // preset-mounted tools, so the UI is gone rather than misleading.
        h(
          'section',
          { style: sectionStyle },
          h('h3', { style: headingStyle }, t('diag.title')),
          h(
            'div',
            { style: { ...rowStyle, fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
            h('div', null, 'AuraFolio v' + String(version || '?')),
            h('div', null, t('diag.theme') + ': ' + ((themeSnap && themeSnap.active && themeSnap.active.id) || '?')),
            h('div', null, t('diag.origin') + ': ' + String(window.location.port || '')),
            h('div', null, '功能: ' + [
              '续接卡=' + (prefSnap.resumeCard === false ? '关' : '开'),
              '证据=' + (prefSnap.evidenceReceipts === false ? '关' : '开'),
              '技能=' + (prefSnap.skillLibrary === false ? '关' : '开'),
              '计划=' + (prefSnap.planFirst === true ? '开' : '关'),
            ].join(' · ')),
            h('div', null, 'build: ' + String(BUILD)),
            h('div', null, '字体: ' +
              ((window.getComputedStyle(document.documentElement).getPropertyValue('--dsw-font-family') || '').trim() ||
                '未设置')),
            h('div', null, '对话区字体: ' +
              (document.querySelector('.aurafont-term') ? 'Sarasa Term' : '未命中（打开一个会话后生效）')),
          ),
        ),
      )
    }

    const ZH = {
      'page': 'AuraFolio',
      'theme.title': '外观',
      'theme.label': '主题',
      'theme.hint': '跟随系统会随操作系统明暗自动切换',
      'theme.system': '跟随系统',
      'theme.light': '浅色',
      'theme.dark': '深色',
      'rail.title': '项目栈',
      'rail.layers': '层数上限',
      'rail.layersHint': '文件夹的最多纸边层数；会话越多堆得越厚，这个值封顶',
      'rail.motion': '动效',
      'feat.title': '功能',
      'feat.resume': '续接卡',
      'feat.resumeHint': '带档案新开会话时，附上最近决策与未决',
      'feat.evidence': '证据回执',
      'feat.evidenceHint': '结论附对象：文件+行、命令+退出码；无对象的完成标为未验证',
      'feat.skills': '技能库',
      'feat.skillsHint': '列出 .aurafolio/skills.md 里的流程，一键带进新会话',
      'feat.plan': '计划先行',
      'feat.planHint': '新会话先给改动清单（文件+理由+风险），确认后再动手',
      'diag.title': '诊断',
      'diag.theme': '当前主题',
      'diag.origin': '端口',
      'common.on': '开',
      'common.off': '关',
    }
    const EN = {
      'page': 'AuraFolio',
      'theme.title': 'Appearance',
      'theme.label': 'Theme',
      'theme.hint': 'Following the system switches with your OS light/dark setting',
      'theme.system': 'System',
      'theme.light': 'Light',
      'theme.dark': 'Dark',
      'rail.title': 'Project stack',
      'rail.layers': 'Layer cap',
      'rail.layersHint': 'Maximum paper edges; fuller drawers stack thicker, up to this cap',
      'rail.motion': 'Motion',
      'feat.title': 'Features',
      'feat.resume': 'Resume card',
      'feat.resumeHint': 'Attach recent decisions and open items to a briefed session',
      'feat.evidence': 'Evidence receipts',
      'feat.evidenceHint': 'Cite an object per claim; results without one are marked unverified',
      'feat.skills': 'Skill library',
      'feat.skillsHint': 'List the flows in .aurafolio/skills.md and send one into a new session',
      'feat.plan': 'Plan first',
      'feat.planHint': 'New sessions propose a change list (files, reasons, risks) before writing',
      'diag.title': 'Diagnostics',
      'diag.theme': 'Active theme',
      'diag.origin': 'Port',
      'common.on': 'On',
      'common.off': 'Off',
    }

    return {
      inject: ['aurafolio', 'slots', 'locale', 'theme'],
      apply(ctx) {
        try {
          ctx.locale.register(NS, 'zh', ZH)
          ctx.locale.register(NS, 'en', EN)
        } catch (err) {
          console.error('[aurafolio] settings locale registration failed', err)
        }
        const t = (key) => {
          try {
            const bind = ctx.locale.bind(NS)
            const text = bind(key)
            return typeof text === 'string' ? text : key
          } catch (_bind) {
            return ZH[key] || key
          }
        }

        ctx.slots.inject('settings.section', () => {
          try {
            return ctx.slots.register(
              {
                name: 'settings.section',
                id: 'aurafolio',
                order: SECTION_ORDER,
                label: () => t('page'),
                locale: NS,
                inject: () => ({
                  theme: ctx.theme,
                  prefs: ctx.aurafolio.prefs,
                  version: ctx.aurafolio.version,
                  t,
                }),
              },
              SettingsPage,
            )
          } catch (err) {
            console.error('[aurafolio] settings section registration failed', err)
            return () => {}
          }
        })
      },
    }
  },
})
