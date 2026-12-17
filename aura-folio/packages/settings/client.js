/**
 * AuraFolio settings — Client half.
 *
 * One `settings.section` page. AuraFolio-local display toggles live in the core
 * service's browser-local store (`ctx.aurafolio.prefs`); the theme preference is
 * written only through the theme service, whose Host settings scope is the
 * single writer shared with the official Appearance row.
 */
window.__ModuleLoader__.load({
  id: '@aurafolio/settings',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'aurafolio.settings'
    // Visible build marker: bump on every change so a verification run can prove
    // the page is executing the current bundle (see evidence/M4-persistence-defect.md).
    const BUILD = 299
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
        // 触屏命中区：24px 高的三选一按钮，相邻只隔 6px，手指很容易点错档。
        minHeight: '32px',
        display: 'inline-flex',
        alignItems: 'center',
        boxSizing: 'border-box',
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
            // 触屏命中区：22px 高的开关是设置页最容易“点不动”的地方。
            width: '44px',
            height: '26px',
            padding: 0,
            // Real token names: `--dsw-alias-success` does not exist, so the old
            // fallback was the only value this switch ever showed. The track is now
            // ink (near-black in light / white in dark) instead of success green:
            // green in this product means "unread", and a settings switch is a state,
            // not a status. Shape follows the theme's pill token so the switch turns
            // square in the xAI dark theme.
            border: '1px solid ' + (checked ? 'transparent' : 'var(--dsw-alias-border-l2, rgba(255,255,255,.28))'),
            borderRadius: 'var(--auraf-r-pill, 999px)',
            background: checked
              ? 'var(--auraf-ink, #1d1d1f)'
              : 'var(--dsw-alias-bg-layer-2, #232327)',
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
            // Inherits the track's radius: a circle on the Apple pill, a square on
            // the xAI rectangle. The knob is paper-coloured so it reads against the
            // ink track in light mode and against the white track in dark mode.
            borderRadius: 'inherit',
            background: 'var(--auraf-paper, #fff)',
            boxShadow: 'var(--auraf-shadow-card, 0 1px 2px rgba(0,0,0,.35))',
            transition: 'left ' + duration,
          },
        }),
      )
    }

    /**
     * Report the fonts the conversation column actually renders with, instead of
     * assuming its container font is what the text shows. rc.5 substitutes the
     * `--dsw-font-markdown-*` tokens on <body>, so the markdown body and headings
     * keep the official text font; the `.aurafont-term` container only supplies
     * the font for text that sets none of its own (plus the code face).
     */
    function conversationFontReport() {
      const term = document.querySelector('.aurafont-term')
      if (!term) return '未命中（打开一个会话后生效）'
      const firstFamily = (node) => ((window.getComputedStyle(node).fontFamily || '').split(',')[0].trim() || '?')
      // Markdown class names are content-hashed per build but keep their source name.
      const markdown = term.querySelector('[class*="markdown"]')
      return '容器 ' + firstFamily(term) + ' · 正文 ' + (markdown ? firstFamily(markdown) : '未命中')
    }

    function reviewBridge() {
      try {
        const bridge = typeof window !== 'undefined' ? window.__aurafBridge : undefined
        return bridge && typeof bridge.enqueue === 'function' ? bridge : undefined
      } catch (_noWindow) {
        return undefined
      }
    }

    // 独立审查的开关镜像：读/写启动器的 review.json（与宿主插件同一份），
    // 让设置页不必记住 `/review on|off`。数据缺失时开关显示为开（宿主默认开）。
    // The bridge exists only on the desktop page; a phone/LAN page cannot read or
    // write the launcher's file, so it must not render a switch that only fakes it.
    function ReviewRow() {
      const bridge = reviewBridge()
      const [state, setState] = React.useState({ enabled: true, reviews: [] })
      React.useEffect(() => {
        if (!bridge) return undefined
        let alive = true
        const load = () => {
          bridge
            .enqueue({ op: 'review-read' }, 4000)
            .then((payload) => {
              if (alive && payload) setState(payload)
            })
            .catch(() => {})
        }
        load()
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          load()
        }, 20000)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [bridge])
      if (!bridge) {
        return h(
          'div',
          { style: rowStyle },
          h(
            'div',
            { style: labelStyle },
            '独立审查',
            h('div', { style: hintStyle }, '仅桌面端 AuraFolio 可用：手机/LAN 页面无法修改该开关'),
          ),
        )
      }
      const last = state.reviews && state.reviews.length > 0 ? state.reviews[state.reviews.length - 1] : null
      const lastText = last ? ' · 上次 ' + String(last.verdict || '') : ''
      return h(
        'div',
        { style: rowStyle },
        h(
          'div',
          { style: labelStyle },
          '独立审查',
          h('div', { style: hintStyle }, '每轮有工具调用后自动审查（会话里不显示）；pass 需证据、fail 需缺口' + lastText),
        ),
        h(Switch, {
          checked: state.enabled !== false,
          label: '独立审查',
          onChange: (next) => {
            setState((current) => ({ ...current, enabled: next }))
            bridge
              .enqueue({ op: 'review-set', enabled: Boolean(next) }, 4000)
              .then((payload) => {
                if (payload) setState(payload)
              })
              .catch(() => {})
          },
        }),
      )
    }

    function SettingsPage(props) {
      const { theme, prefs, version, t, features } = props
      const [themeSnap, setThemeSnap] = React.useState(() =>
        theme && typeof theme.getTheme === 'function' ? theme.getTheme() : null,
      )
      const [prefSnap, setPrefSnap] = React.useState(() => prefs.get())

      React.useEffect(() => {
        if (!prefs || typeof prefs.subscribe !== 'function') return undefined
        return prefs.subscribe(setPrefSnap)
      }, [prefs])

      const preference = (themeSnap && themeSnap.preference) || 'system'

      // One row per registered feature. The rail package declares them (id, label,
      // hint, default), so this page has no feature list of its own to drift. A
      // `prefSnap` that predates a key falls back to the declared default.
      const featureRow = (key, label, hint, defaultOn) => {
        const value = prefSnap[key] === undefined ? (defaultOn ? 'on' : 'off') : prefSnap[key] ? 'on' : 'off'
        return h(
          'div',
          { key, style: rowStyle },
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
          // The theme service is the only writer: it persists through the Host
          // settings scope the official Appearance row also writes. Keeping a
          // second localStorage copy is what used to revert that row's choice on
          // the next page load.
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
          (features && typeof features.list === 'function' ? features.list() : []).map((def) =>
            featureRow(def.id, def.label, def.hint, def.default),
          ),
          h(ReviewRow, {}),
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
            h('div', null, '功能: ' + ((features && typeof features.list === 'function' ? features.list() : []).map((def) => {
              const value = prefSnap[def.id] === undefined ? def.default : prefSnap[def.id]
              return def.label + '=' + (value ? '开' : '关')
            }).join(' · ') || '—')),
            h('div', null, 'build: ' + String(BUILD)),
            // Report what the page actually renders with. The old probe read
            // `--dsw-font-family` off <html>, which DSH re-declares on <body>, so it
            // said "applied" while the text was still the default stack.
            h('div', null, '字体: ' +
              ((window.getComputedStyle(document.body).getPropertyValue('--dsh-font-family-text') || '').trim() ||
                '未设置（用官方字体）')),
            h('div', null, '实际生效: ' +
              ((window.getComputedStyle(document.body).fontFamily || '').split(',')[0].trim() || '?')),
            h('div', null, '对话区: ' + conversationFontReport()),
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
      'diag.title': 'Diagnostics',
      'diag.theme': 'Active theme',
      'diag.origin': 'Port',
      'common.on': 'On',
      'common.off': 'Off',
    }

    return {
      inject: ['aurafolio', 'slots', 'locale', 'theme'],
      apply(ctx) {
        // Register each locale on its own: HMR re-runs apply, and a namespace that
        // already holds `zh` throws — which used to abort the `en` registration
        // too and print a red error on every hot reload.
        try {
          ctx.locale.register(NS, 'zh', ZH)
        } catch (_zhExists) {
          /* hot reload: the namespace already has this dictionary */
        }
        try {
          ctx.locale.register(NS, 'en', EN)
        } catch (_enExists) {
          /* hot reload: the namespace already has this dictionary */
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
                  features: ctx.aurafolio.features,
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
