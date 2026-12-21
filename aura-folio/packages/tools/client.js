/**
 * AuraFolio tools — Client half.
 *
 * Replaces shipped per-tool transcript views with AuraFolio paper cards. M2 starts
 * with `read`; the card shell is shared so later tools only supply their body.
 *
 * Owner props come from the keyed `tool.call.toolview` slot:
 *   { callId, toolName, cwd, home, openFile, loadImage, useDisclosure, phase, block, ...hooks }
 * `phase` is 'preparing' | 'start' | 'result'; on 'result' `block` is a ToolResultNode
 * carrying `content: ContentBlock[]`, `isError`, `callTime`, `time`.
 */
window.__ModuleLoader__.load({
  id: '@aurafolio/tools',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const SURFACE = {
      border: '1px solid var(--dsw-alias-border-l1)',
      background: 'var(--dsw-alias-bg-layer-1)',
      borderRadius: '10px',
      padding: '8px 10px',
      fontFamily: 'inherit',
      fontSize: '13px',
      color: 'var(--dsw-alias-label-primary)',
    }

    const DOT = {
      width: '6px',
      height: '6px',
      borderRadius: '999px',
      flex: '0 0 auto',
    }

    /** Path/metric line shared by every card header. */
    const PATH_STYLE = {
      flex: '1 1 auto',
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      textAlign: 'left',
      background: 'none',
      border: 'none',
      padding: 0,
      color: 'var(--dsw-alias-label-primary)',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: '12px',
      cursor: 'pointer',
    }

    /** Read a top-level argument string without throwing on partial views. */
    function argText(block, key) {
      const args = block && block.args
      if (!args || typeof args.text !== 'function') return undefined
      try {
        return args.text(key)
      } catch (_partial) {
        return undefined
      }
    }

    /** Join the text blocks of a settled result. */
    function resultText(block) {
      const list = (block && block.content) || []
      const parts = []
      for (const item of list) {
        if (item && item.type === 'text' && typeof item.text === 'string') parts.push(item.text)
      }
      return parts.join('\n')
    }

    /** Show a cwd-relative path; fall back to the raw value. */
    function relPath(path, cwd) {
      if (!path) return ''
      if (!cwd) return path
      const norm = String(path).replace(/\\/g, '/')
      const base = String(cwd).replace(/\\/g, '/').replace(/\/+$/, '')
      if (norm.toLowerCase().startsWith(base.toLowerCase() + '/')) return norm.slice(base.length + 1)
      return path
    }

    /**
     * Complete input text revealed by the card's explicit expand control.
     * The one-line header may abbreviate; the expanded view must never lose
     * the tail of a command or patch.
     */
    function RawInput(props) {
      if (!props.text) return null
      return h(
        'pre',
        {
          role: 'region',
          'aria-label': props.label,
          tabIndex: 0,
          style: {
            margin: '6px 0 0',
            paddingTop: '6px',
            borderTop: '1px solid var(--dsw-alias-border-l1)',
            maxHeight: '240px',
            overflow: 'auto',
            color: 'var(--dsw-alias-label-primary)',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: '12px',
            lineHeight: '18px',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          },
        },
        props.text,
      )
    }

    /** File targets named by the textual patch accepted by DSH's apply_patch. */
    function patchTargets(patch) {
      if (typeof patch !== 'string' || patch === '') return []
      const targets = []
      for (const line of patch.split(/\r?\n/)) {
        const file = /^\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$/.exec(line)
        if (file) {
          targets.push(file[1])
          continue
        }
        const move = /^\*\*\* Move to: (.+?)\s*$/.exec(line)
        if (move && targets.length > 0) targets[targets.length - 1] += ' → ' + move[1]
      }
      return targets
    }

    function patchSummary(patch) {
      const targets = patchTargets(patch)
      if (targets.length <= 2) return targets.join('、')
      return targets.slice(0, 2).join('、') + ' 等 ' + targets.length + ' 个文件'
    }

    function lineCount(text) {
      return text ? text.split('\n').length : 0
    }

    function fmtDuration(ms) {
      if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return ''
      if (ms < 1000) return ms + ' ms'
      return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s'
    }

    /**
     * Elapsed time of one settled call.
     *
     * Both `callTime` and `time` are nullable in the contract: a record restored
     * from a truncated/recompacted window can carry `callTime: null`, and
     * `number - null` is the epoch in milliseconds — which printed as
     * "1738954238 s". A missing edge is not a duration; say nothing instead.
     */
    function durationOf(block) {
      const start = block && block.callTime
      const end = block && block.time
      if (typeof start !== 'number' || typeof end !== 'number') return ''
      return fmtDuration(end - start)
    }

    /** Keep one broken card from blanking the slot for every other card. */
    class Boundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }
      static getDerivedStateFromError() {
        return { failed: true }
      }
      render() {
        if (this.state.failed) {
          return h(
            'div',
            { className: 'auraf-toolcard', style: { ...SURFACE, borderColor: 'var(--dsw-alias-state-error-primary)' } },
            'AuraFolio 卡片渲染失败（已隔离）',
          )
        }
        return this.props.children
      }
    }

    /** Shared card chrome: header row plus an optional collapsible body. */
    function Frame(props) {
      const { dot, label, path, meta, tone, onOpenPath, expanded, onToggle, children } = props
      const canToggle = typeof onToggle === 'function'
      return h(
        'div',
        { className: 'auraf-toolcard', style: { ...SURFACE, borderColor: tone === 'error' ? 'var(--dsw-alias-state-error-primary)' : undefined } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 } },
          h('span', { 'aria-hidden': true, style: { ...DOT, background: dot } }),
          h(
            'span',
            { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', flex: '0 0 auto', letterSpacing: '0.02em' } },
            label,
          ),
          path
            ? typeof onOpenPath === 'function'
              ? h('button', { type: 'button', title: path, onClick: () => onOpenPath(path), style: PATH_STYLE }, path)
              : h('span', { title: path, style: { ...PATH_STYLE, cursor: 'default' } }, path)
            : h('span', { style: { flex: '1 1 auto' } }),
          meta
            ? h(
                'span',
                { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '11px', flex: '0 0 auto' } },
                meta,
              )
            : null,
          canToggle
            ? h(
                'button',
                {
                  type: 'button',
                  'aria-expanded': expanded ? 'true' : 'false',
                  'aria-label': expanded ? '收起' : '展开',
                  onClick: onToggle,
                  style: {
                    flex: '0 0 auto',
                    background: 'none',
                    border: 'none',
                    // 触屏命中区：卡片唯一的展开入口原来只有 15×13px，拇指点不中。
                    padding: '8px 6px',
                    minWidth: '28px',
                    minHeight: '28px',
                    lineHeight: '1',
                    color: 'var(--dsw-alias-label-secondary)',
                    cursor: 'pointer',
                    fontSize: '12px',
                  },
                },
                expanded ? '▾' : '▸',
              )
            : null,
        ),
        expanded ? children : null,
      )
    }

    function Body(props) {
      const { text, error } = props
      if (error) {
        return h(
          'div',
          {
            style: {
              marginTop: '6px',
              paddingTop: '6px',
              borderTop: '1px solid var(--dsw-alias-border-l1)',
              color: 'var(--dsw-alias-state-error-primary)',
              fontSize: '12px',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            },
          },
          error,
        )
      }
      if (!text) return null

      // Keep a huge read from becoming a huge DOM: show a bounded head and say
      // how much was withheld. Full output stays available by opening the file.
      const MAX_LINES = 400
      const lines = text.split('\n')
      const shown = lines.length > MAX_LINES ? lines.slice(0, MAX_LINES).join('\n') : text
      const hidden = lines.length > MAX_LINES ? lines.length - MAX_LINES : 0

      return h(
        'pre',
        {
          style: {
            margin: '6px 0 0',
            paddingTop: '6px',
            borderTop: '1px solid var(--dsw-alias-border-l1)',
            maxHeight: '360px',
            overflow: 'auto',
            color: 'var(--dsw-alias-label-primary)',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: '12px',
            lineHeight: '18px',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          },
        },
        hidden ? shown + '\n\n…… 还有 ' + hidden + ' 行未显示' : shown,
      )
    }

    /** One `read` call as an AuraFolio card. */
    function ReadCard(props) {
      const { block, phase, toolName, cwd, openFile, useDisclosure } = props
      const { expanded, toggle } = useDisclosure()

      const rawPath = argText(block, 'file_path') || argText(block, 'path') || ''
      const shownPath = relPath(rawPath, cwd)
      const settled = phase === 'result'
      const failed = settled && block && block.isError === true
      const text = settled ? resultText(block) : ''
      const errorText = failed ? (text || (block && block.error && block.error.reason) || '调用失败') : ''
      const duration = settled ? durationOf(block) : ''

      const dot = failed
        ? 'var(--dsw-alias-state-error-primary)'
        : settled
          ? 'var(--dsw-alias-state-success-primary)'
          : 'var(--dsw-alias-brand-primary)'

      const meta = failed
        ? '失败'
        : settled
          ? [lineCount(text) ? lineCount(text) + ' 行' : '', duration].filter(Boolean).join(' · ') || '完成'
          : phase === 'preparing'
            ? '准备参数…'
            : '读取中…'

      return h(
        Boundary,
        null,
        h(
          Frame,
          {
            dot,
            label: '读取',
            path: shownPath || (phase === 'preparing' ? '(等待参数)' : toolName || 'read'),
            meta,
            tone: failed ? 'error' : 'normal',
            expanded,
            onToggle: toggle,
            onOpenPath: (p) => openFile && openFile(rawPath || p),
          },
          h(Body, { text: errorText && !text ? '' : text, error: errorText }),
        ),
      )
    }

    /** One shell command (`bash` / `pwsh`) as a card. */
    function CommandCard(props) {
      const { block, phase, toolName, useDisclosure } = props
      const { expanded, toggle } = useDisclosure()
      const command = argText(block, 'command') || argText(block, 'cmd') || ''
      const settled = phase === 'result'
      const failed = settled && block && block.isError === true
      const text = settled ? resultText(block) : ''
      const duration = settled ? durationOf(block) : ''
      const meta = failed
        ? '失败'
        : settled
          ? [lineCount(text) ? lineCount(text) + ' 行' : '', duration].filter(Boolean).join(' · ') || '完成'
          : phase === 'preparing'
            ? '准备参数…'
            : '执行中…'
      const first = command ? command.split('\n')[0] : ''
      const shownCmd = first.length > 120 ? first.slice(0, 119) + '…' : first
      return h(
        Boundary,
        null,
        h(
          Frame,
          {
            dot: failed
              ? 'var(--dsw-alias-state-error-primary)'
              : settled
                ? 'var(--dsw-alias-state-success-primary)'
                : 'var(--dsw-alias-brand-primary)',
            label: '终端',
            path: shownCmd || (phase === 'preparing' ? '(等待参数)' : toolName || 'shell'),
            meta,
            tone: failed ? 'error' : 'normal',
            expanded,
            onToggle: toggle,
          },
          h(
            'div',
            null,
            h(RawInput, { text: command, label: '完整命令' }),
            h(Body, { text, error: failed && !text ? '命令失败' : '' }),
          ),
        ),
      )
    }

    /** Compact old/new excerpt for a file mutation. */
    function MiniDiff(props) {
      const { before, after } = props
      const side = (label, prefix, value) => {
        if (typeof value !== 'string' || value.length === 0) return null
        const list = value.split('\n')
        const head = list.slice(0, 60)
        const more = list.length - head.length
        return h(
          'div',
          { style: { marginTop: '4px' } },
          h('div', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '11px' } }, label),
          h(
            'pre',
            {
              style: {
                margin: '2px 0 0',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: '12px',
                lineHeight: '17px',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                color: prefix === '-' ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-success-primary)',
              },
            },
            head.map((line) => prefix + ' ' + line).join('\n') + (more > 0 ? '\n…… 还有 ' + more + ' 行' : ''),
          ),
        )
      }
      return h('div', null, side('旧文本', '-', before), side('新文本', '+', after))
    }

    /** One file mutation (`edit` / `write` / `apply_patch`) as a card. */
    function FileCard(props) {
      const { block, phase, toolName, cwd, openFile, useDisclosure } = props
      const { expanded, toggle } = useDisclosure()
      const rawPath = argText(block, 'file_path') || argText(block, 'path') || ''
      const isPatch = toolName === 'apply_patch'
      const patchText = isPatch ? argText(block, 'input') || '' : ''
      const shown = relPath(rawPath, cwd) || (isPatch ? patchSummary(patchText) : '')
      const before = argText(block, 'old_string')
      const after = argText(block, 'new_string')
      const isEdit = typeof before === 'string' || typeof after === 'string'
      const editsExisting = toolName === 'edit' || isEdit
      const settled = phase === 'result'
      const failed = settled && block && block.isError === true
      const text = settled ? resultText(block) : ''
      const duration = settled ? durationOf(block) : ''
      const pendingMeta = isPatch ? '应用中…' : editsExisting ? '编辑中…' : '写入中…'
      const meta = failed ? '失败' : settled ? duration || '完成' : phase === 'preparing' ? '准备参数…' : pendingMeta
      return h(
        Boundary,
        null,
        h(
          Frame,
          {
            dot: failed
              ? 'var(--dsw-alias-state-error-primary)'
              : settled
                ? 'var(--dsw-alias-state-success-primary)'
                : 'var(--dsw-alias-brand-primary)',
            label: isPatch ? '补丁' : editsExisting ? '编辑' : '写入',
            path: shown || (phase === 'preparing' ? '(等待参数)' : isPatch ? '(无文件信息)' : toolName || 'file'),
            meta,
            tone: failed ? 'error' : 'normal',
            expanded,
            onToggle: toggle,
            onOpenPath: rawPath ? (p) => openFile && openFile(rawPath || p) : undefined,
          },
          h(
            'div',
            null,
            h(RawInput, { text: patchText, label: '完整补丁' }),
            isEdit ? h(MiniDiff, { before, after }) : null,
            h(Body, { text, error: failed && !text ? (isPatch ? '补丁失败' : '写入失败') : '' }),
          ),
        ),
      )
    }

    const CARDS = {
      read: ReadCard,
      bash: CommandCard,
      pwsh: CommandCard,
      edit: FileCard,
      write: FileCard,
      apply_patch: FileCard,
    }

    return {
      inject: ['aurafolio', 'slots'],
      apply(ctx) {
        ctx.slots.inject('tool.call.toolview', () => {
          const disposers = []
          for (const key of Object.keys(CARDS)) {
            try {
              // An occupied keyed seat needs a lower priority to shadow the shipped view.
              disposers.push(
                ctx.slots.register({ name: 'tool.call.toolview', key, priority: -1 }, CARDS[key]),
              )
            } catch (err) {
              // Never let one card's registration take the whole Client boot down.
              console.error('[aurafolio] tool card registration failed: ' + key, err)
            }
          }
          return () => {
            for (const dispose of disposers) {
              try {
                dispose()
              } catch (_dispose) {
                /* already collapsed */
              }
            }
          }
        })
      },
    }
  },
})
