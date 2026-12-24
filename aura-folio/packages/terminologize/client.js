window.__ModuleLoader__.load({
  id: '@aurafolio/terminologize',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const { Button } = require('@deepseek-ai/dsh-client-ui-primitives/client')
    const h = React.createElement

    const ENABLED_KEY = 'auraf.terminologize.enabled'
    const ROUTE = '/auraf-terminologize'
    const PROMPT_WIDTH = 480
    const CONFIRM_MS = 3000

    let enabled = false
    try {
      enabled = window.localStorage.getItem(ENABLED_KEY) === '1'
    } catch {
      enabled = false
    }

    let pending = null
    let notice = null
    let noticeTimer = null
    let nextId = 0
    let active = null
    let bypass = null
    let disposed = false
    const subscribers = new Set()

    function emit() {
      for (const subscriber of [...subscribers]) {
        try {
          subscriber()
        } catch {
          // One stale slot must not prevent the others from refreshing.
        }
      }
    }

    function subscribe(subscriber) {
      subscribers.add(subscriber)
      return () => subscribers.delete(subscriber)
    }

    function clearNotice() {
      if (noticeTimer !== null) clearTimeout(noticeTimer)
      noticeTimer = null
      notice = null
      emit()
    }

    function showNotice(text) {
      if (disposed) return
      if (noticeTimer !== null) clearTimeout(noticeTimer)
      notice = { id: ++nextId, text }
      const id = notice.id
      noticeTimer = setTimeout(() => {
        if (notice?.id === id) {
          notice = null
          noticeTimer = null
          emit()
        }
      }, 6500)
      emit()
    }

    function clearPending(candidate, abort = true) {
      if (!candidate || pending !== candidate) return false
      pending = null
      if (candidate.timer !== null) {
        clearTimeout(candidate.timer)
        candidate.timer = null
      }
      if (abort && candidate.abort) {
        try {
          candidate.abort.abort()
        } catch {
          // The request may already have completed.
        }
      }
      emit()
      return true
    }

    function getActiveCard() {
      try {
        return active?.getCard() ?? null
      } catch {
        return null
      }
    }

    function getActiveInput() {
      try {
        return active?.getState()?.input ?? null
      } catch {
        return null
      }
    }

    function getEditor(card) {
      if (!card) return null
      return card.querySelector("[contenteditable='true']")
    }

    function isVisible(element) {
      if (!(element instanceof Element)) return false
      const rect = element.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return false
      const style = window.getComputedStyle(element)
      return style.display !== 'none' && style.visibility !== 'hidden'
    }

    function hasOpenComposerMenu(card) {
      const local = card.querySelector('[data-menu-popup], [role="listbox"], [role="menu"], [aria-activedescendant]')
      if (local && isVisible(local)) return true
      const menus = document.querySelectorAll('[data-menu-popup], [role="listbox"], [role="menu"], [role="combobox"][aria-expanded="true"]')
      for (const menu of menus) {
        if (isVisible(menu)) return true
      }
      return false
    }

    // The composer's primary send action is the button carrying aria-busy.
    // It can become a stop/retry action; those variants must stay native.
    function findSendButton(card) {
      if (!card) return null
      const buttons = [...card.querySelectorAll('button[aria-busy]')].filter(isVisible)
      const button = buttons[buttons.length - 1]
      if (!button || button.disabled || button.hasAttribute('data-sending')) return null
      const label = button.getAttribute('aria-label') ?? ''
      if (/stop|停止|中止|取消/i.test(label)) return null
      if (button.querySelector('svg rect') && !button.querySelector('svg path')) return null
      return button
    }

    function canIntercept(input, card, editor) {
      if (!enabled || !input || !card || !editor) return false
      if (input.phase !== 'plain' || input.claim) return false
      if (editor.getAttribute('contenteditable') !== 'true') return false
      if (typeof input.draft !== 'string' || !input.draft.trim()) return false
      if (input.draft.trimStart().startsWith('/')) return false
      if (input.attachmentIds?.length) return false
      if (input.occurrences?.length) return false
      if (!findSendButton(card)) return false
      if (hasOpenComposerMenu(card)) return false
      return true
    }

    function isStillValid(candidate) {
      if (!active || !candidate) return false
      let state
      try {
        state = active.getState()
      } catch {
        return false
      }
      if (!state || state.sessionId !== candidate.sessionId) return false
      const input = state.input
      return Boolean(input)
        && input.phase === 'plain'
        && input.draft === candidate.draft
        && input.draftRev === candidate.draftRev
    }

    function classifySendKey(event) {
      if (event.key !== 'Enter' && event.code !== 'Enter') return null
      if (event.altKey || event.shiftKey || (event.ctrlKey && event.metaKey)) return null
      if (event.isComposing || event.keyCode === 229) return null
      if (typeof event.getModifierState === 'function' && event.getModifierState('AltGraph')) return null
      return { ctrlKey: event.ctrlKey, metaKey: event.metaKey }
    }

    function isModifierOnly(event) {
      return event.key === 'Control' || event.key === 'Shift' || event.key === 'Alt'
        || event.key === 'Meta' || event.key === 'AltGraph' || event.key === 'CapsLock'
    }

    function beginPrompt(gesture, input, triggerTarget) {
      const candidate = {
        id: ++nextId,
        sessionId: active.getState().sessionId,
        draft: input.draft,
        draftRev: input.draftRev,
        phase: 'prompt',
        stage: 'reframe',
        deadline: Date.now() + CONFIRM_MS,
        gesture,
        triggerTarget,
        timer: null,
        abort: null,
      }
      pending = candidate
      candidate.timer = setTimeout(() => {
        if (pending !== candidate) return
        if (isStillValid(candidate)) sendOriginal(candidate)
        else clearPending(candidate)
      }, CONFIRM_MS)
      emit()
    }

    function confirmPending(candidate) {
      if (pending !== candidate || candidate.phase !== 'prompt') return
      if (!isStillValid(candidate)) {
        clearPending(candidate)
        return
      }
      if (candidate.timer !== null) {
        clearTimeout(candidate.timer)
        candidate.timer = null
      }
      candidate.phase = 'working'
      candidate.stage = 'reframe'
      candidate.deadline = 0
      candidate.abort = new AbortController()
      emit()
      void runGeneration(candidate)
    }

    function replayGesture(candidate) {
      const gesture = candidate.gesture
      if (gesture.kind === 'click') {
        const card = getActiveCard()
        let button = gesture.button
        if (!button || !button.isConnected || button.disabled) button = findSendButton(card)
        if (button) {
          bypass = gesture
          try {
            button.click()
          } finally {
            bypass = null
          }
          return
        }
      } else {
        const card = getActiveCard()
        const editor = getEditor(card)
        let target = gesture.target
        if (!target || !target.isConnected || !editor?.contains(target)) target = editor
        if (target) {
          bypass = gesture
          try {
            target.dispatchEvent(new KeyboardEvent('keydown', {
              key: 'Enter',
              code: 'Enter',
              keyCode: 13,
              which: 13,
              ctrlKey: gesture.ctrlKey,
              metaKey: gesture.metaKey,
              shiftKey: false,
              altKey: false,
              bubbles: true,
              cancelable: true,
              composed: true,
              view: window,
            }))
          } finally {
            bypass = null
          }
          return
        }
      }
      try {
        active?.getState()?.actions?.submit?.()
      } catch {
        // No replayable control remained. Leave the draft in place.
      }
    }

    function sendOriginal(candidate) {
      if (pending !== candidate) return
      if (!isStillValid(candidate)) {
        clearPending(candidate)
        return
      }
      clearPending(candidate)
      replayGesture(candidate)
    }

    async function runGeneration(candidate) {
      try {
        const response = await fetch(ROUTE, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ text: candidate.draft }),
          signal: candidate.abort.signal,
        })
        if (!response.ok) {
          let detail = ''
          try {
            const value = await response.json()
            if (typeof value?.error === 'string') detail = value.error
          } catch {
            // The status code is enough to report a useful failure.
          }
          throw new Error(detail || `本地服务返回 ${response.status}`)
        }
        if (!response.body) throw new Error('本地服务没有返回内容')

        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let finalText = null
        let serverError = null

        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let newline
          while ((newline = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, newline).trim()
            buffer = buffer.slice(newline + 1)
            if (!line) continue
            let event
            try {
              event = JSON.parse(line)
            } catch {
              throw new Error('本地服务返回了无法解析的进度')
            }
            if (pending !== candidate) return
            if (event.type === 'phase') {
              if (event.phase === 'reframe' || event.phase === 'sharpen') {
                candidate.stage = event.phase
                emit()
              }
            } else if (event.type === 'result') {
              if (typeof event.text !== 'string' || !event.text.trim()) throw new Error('本地服务没有返回最终稿')
              finalText = event.text
            } else if (event.type === 'error') {
              serverError = typeof event.message === 'string' && event.message ? event.message : '术语化失败'
            }
          }
        }

        if (pending !== candidate) return
        if (serverError) throw new Error(serverError)
        if (finalText === null) throw new Error('本地服务没有返回最终稿')
        if (!isStillValid(candidate)) {
          clearPending(candidate)
          showNotice('术语化结果未写回：草稿已变化或当前输入不可用；你的当前草稿仍保留。')
          return
        }

        const state = active.getState()
        if (candidate.timer !== null) {
          clearTimeout(candidate.timer)
          candidate.timer = null
        }
        pending = null
        emit()

        let inserted = false
        try {
          inserted = state.actions.insertText(finalText, {
            start: 0,
            end: candidate.draft.length,
            draftRev: candidate.draftRev,
          })
        } catch {
          inserted = false
        }

        if (!inserted) {
          showNotice('术语化结果未写回：输入框已变化；你的当前草稿仍保留，未被发送。')
          return
        }
        showNotice(finalText === candidate.draft
          ? '术语化完成，内容未变；最终稿仍在输入框，未发送。'
          : '已写回术语化后的最终稿，未发送。请检查后自行发送。')
      } catch (error) {
        if (pending !== candidate) return
        clearPending(candidate)
        if (error?.name === 'AbortError') return
        showNotice(`术语化失败，原稿仍保留且未发送：${error?.message || '未知错误'}`)
      }
    }

    function setEnabled(next) {
      next = Boolean(next)
      if (enabled === next) return
      enabled = next
      try {
        window.localStorage.setItem(ENABLED_KEY, next ? '1' : '0')
      } catch {
        // Privacy modes may deny storage; the in-page switch still works.
      }
      const hadPending = Boolean(pending)
      if (!next && pending) clearPending(pending)
      else emit()
      if (hadPending) showNotice('已关闭术语化，未发送；草稿保留。')
    }

    function onStorage(event) {
      if (event.key !== ENABLED_KEY) return
      const next = event.newValue === '1'
      if (enabled === next) return
      enabled = next
      if (!next && pending) clearPending(pending)
      else emit()
    }

    function removePendingForEdit(event) {
      if (bypass || !pending) return
      const card = getActiveCard()
      const editor = getEditor(card)
      if (!editor) return
      if (event.target === editor || editor.contains(event.target)) clearPending(pending)
    }

    function onClick(event) {
      if (bypass || disposed) return
      if (!enabled && !pending) return
      const target = event.target instanceof Element ? event.target : null
      if (!target) return
      if (target.closest('[data-auraf-terminologize-toggle]') || target.closest('[data-auraf-terminologize-prompt]')) return

      const card = getActiveCard()
      if (!card) return
      const sendButton = findSendButton(card)
      if (sendButton && (target === sendButton || sendButton.contains(target))) {
        if (pending) {
          event.preventDefault()
          event.stopImmediatePropagation()
          if (!isStillValid(pending)) {
            clearPending(pending)
            return
          }
          if (pending.phase === 'prompt') confirmPending(pending)
          return
        }
        if (!enabled) return
        const editor = getEditor(card)
        const input = getActiveInput()
        if (!canIntercept(input, card, editor)) return
        event.preventDefault()
        event.stopImmediatePropagation()
        beginPrompt({ kind: 'click', button: sendButton }, input, sendButton)
        return
      }

      if (pending) clearPending(pending)
    }

    function onKeyDown(event) {
      if (bypass || disposed) return
      if (event.isComposing || event.keyCode === 229) return
      const card = getActiveCard()
      if (!card) return
      const editor = getEditor(card)
      const inEditor = Boolean(editor) && (event.target === editor || editor.contains(event.target))
      const sendKey = classifySendKey(event)

      if (pending) {
        if (event.key === 'Escape' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          event.preventDefault()
          event.stopImmediatePropagation()
          sendOriginal(pending)
          return
        }
        if (sendKey && inEditor) {
          event.preventDefault()
          event.stopImmediatePropagation()
          if (event.repeat) return
          if (!isStillValid(pending)) {
            clearPending(pending)
            return
          }
          if (pending.phase === 'prompt') confirmPending(pending)
          return
        }
        if (isModifierOnly(event)) return
        if (inEditor) {
          clearPending(pending)
          return
        }
        return
      }

      if (!enabled) return
      if (!sendKey || !inEditor || event.repeat) return
      const input = getActiveInput()
      if (!canIntercept(input, card, editor)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      beginPrompt({
        kind: 'key',
        ctrlKey: sendKey.ctrlKey,
        metaKey: sendKey.metaKey,
        target: event.target instanceof Element ? event.target : editor,
      }, input, event.target)
    }

    function onBeforeInput(event) {
      removePendingForEdit(event)
    }

    function onViewportChange() {
      if (pending || notice) emit()
    }

    function registerActive(registration) {
      active = registration
      if (pending && pending.sessionId !== registration.sessionId) clearPending(pending)
      return () => {
        if (active !== registration) return
        active = null
        if (pending) clearPending(pending)
      }
    }

    function portalPosition(card, width) {
      if (!card || !card.isConnected) return null
      try {
        const rect = card.getBoundingClientRect()
        if (rect.width === 0 || rect.height === 0) return null
        const viewportWidth = window.innerWidth
        const viewportHeight = window.innerHeight
        const actualWidth = Math.min(width, Math.max(260, viewportWidth - 24))
        let left = rect.left + rect.width / 2 - actualWidth / 2
        left = Math.max(12, Math.min(left, viewportWidth - actualWidth - 12))
        const above = rect.top > 170
        return {
          left,
          width: actualWidth,
          above,
          ...(above
            ? { bottom: Math.max(12, viewportHeight - rect.top + 10) }
            : { top: Math.min(viewportHeight - 12, rect.bottom + 10) }),
        }
      } catch {
        return null
      }
    }

    const panelBase = {
      position: 'fixed',
      zIndex: 100000,
      boxSizing: 'border-box',
      padding: '12px 14px',
      borderRadius: '12px',
      background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
      color: 'var(--dsw-alias-label-primary, #202124)',
      border: '1px solid var(--dsw-alias-border-l4, rgba(120, 120, 128, .38))',
      boxShadow: '0 12px 36px rgba(0, 0, 0, .22)',
      fontFamily: 'inherit',
      fontSize: 13,
      lineHeight: 1.5,
      textAlign: 'left',
    }

    function Prompt({ candidate, position, input }) {
      const prompt = candidate.phase === 'prompt'
      const remaining = prompt ? Math.max(1, Math.ceil((candidate.deadline - Date.now()) / 1000)) : 0
      const arrow = position.above
        ? { bottom: -6, borderRight: '1px solid var(--dsw-alias-border-l4, rgba(120,120,128,.38))', borderBottom: '1px solid var(--dsw-alias-border-l4, rgba(120,120,128,.38))' }
        : { top: -6, borderLeft: '1px solid var(--dsw-alias-border-l4, rgba(120,120,128,.38))', borderTop: '1px solid var(--dsw-alias-border-l4, rgba(120,120,128,.38))' }

      const stageLabel = candidate.stage === 'sharpen' ? '正在 sharpen 最终稿…' : '正在按 reframe 重写术语…'
      const confirmFromButton = () => {
        if (pending === candidate) confirmPending(candidate)
      }
      const sendFromButton = () => {
        if (pending === candidate) sendOriginal(candidate)
      }

      return h('div', {
        'data-auraf-terminologize-prompt': prompt ? 'confirm' : 'working',
        role: 'dialog',
        'aria-modal': 'false',
        'aria-label': prompt ? '是否术语化？' : '正在术语化',
        style: {
          ...panelBase,
          left: `${position.left}px`,
          width: `${position.width}px`,
          ...(position.above ? { bottom: `${position.bottom}px` } : { top: `${position.top}px` }),
        },
      },
        h('span', {
          'aria-hidden': 'true',
          style: { position: 'absolute', width: 10, height: 10, left: '50%', marginLeft: -5, transform: 'rotate(45deg)', background: 'var(--dsw-alias-bg-layer-1, #ffffff)', ...arrow },
        }),
        prompt
          ? h(React.Fragment, null,
              h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 12 } },
                h('div', { style: { fontSize: 14, fontWeight: 650 } }, '是否术语化？'),
                h('div', { style: { marginLeft: 'auto', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-secondary, #666)' } }, `${remaining} 秒后原样发送`),
              ),
              h('div', { style: { marginTop: 3, color: 'var(--dsw-alias-label-secondary, #666)' } }, '再次点发送或按当前发送手势确认；Esc 放弃术语化并原样发送。'),
              h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10 } },
                h(Button, { variant: 'ghost', size: 'sm', onClick: sendFromButton, 'data-auraf-terminologize-action': 'send' }, '原样发送'),
                h(Button, { variant: 'primary', size: 'sm', onClick: confirmFromButton, 'data-auraf-terminologize-action': 'confirm' }, '术语化'),
              ),
            )
          : h(React.Fragment, null,
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 9 } },
                h('span', { 'aria-hidden': 'true', style: { display: 'inline-block', width: 11, height: 11, borderRadius: '50%', border: '2px solid var(--dsw-alias-border-l3, #bbb)', borderTopColor: 'var(--dsw-alias-button-primary-fill, #4f6ef7)', animation: 'auraf-terminologize-spin .8s linear infinite' } }),
                h('div', { style: { fontSize: 14, fontWeight: 650 } }, stageLabel),
              ),
              h('div', { style: { marginTop: 3, color: 'var(--dsw-alias-label-secondary, #666)' } }, 'reframe → sharpen；完成后只写回输入框，不自动发送。'),
              h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10 } },
                h(Button, { variant: 'ghost', size: 'sm', onClick: sendFromButton, 'data-auraf-terminologize-action': 'send' }, '原样发送'),
              ),
            ),
        h('style', null, '@keyframes auraf-terminologize-spin { to { transform: rotate(360deg); } }'),
      )
    }

    function Notice({ value, position }) {
      return h('div', {
        role: 'status',
        'aria-live': 'polite',
        'data-auraf-terminologize-notice': '',
        style: {
          ...panelBase,
          padding: '8px 12px',
          left: `${position.left}px`,
          width: `${position.width}px`,
          ...(position.above ? { bottom: `${position.bottom}px` } : { top: `${position.top}px` }),
          color: 'var(--dsw-alias-label-secondary, #666)',
        },
      }, value.text)
    }

    function TerminologizeControl(props) {
      const { useInput, inputActions, sessionId } = props
      const input = useInput((state) => state)
      const [, forceRender] = React.useReducer((value) => value + 1, 0)
      const rootRef = React.useRef(null)
      const live = React.useRef(null)
      live.current = { input, actions: inputActions, sessionId }

      React.useEffect(() => subscribe(forceRender), [])
      React.useEffect(() => registerActive({
        sessionId,
        getState: () => live.current,
        getCard: () => rootRef.current?.closest('[data-composer-card]') ?? null,
      }), [sessionId])

      React.useEffect(() => {
        if (!pending || pending.sessionId !== sessionId) return
        if (!isStillValid(pending)) clearPending(pending)
      }, [input?.draftRev, input?.draft, input?.phase, sessionId])

      const promptActive = pending && pending.sessionId === sessionId && pending.phase === 'prompt'
      React.useEffect(() => {
        if (!promptActive) return undefined
        const interval = setInterval(forceRender, 100)
        return () => clearInterval(interval)
      }, [promptActive, pending?.id])

      const card = rootRef.current?.closest('[data-composer-card]') ?? null
      let promptPortal = null
      const candidate = pending && pending.sessionId === sessionId ? pending : null
      if (candidate) {
        const position = portalPosition(card, PROMPT_WIDTH)
        if (position) promptPortal = ReactDOM.createPortal(h(Prompt, { candidate, position, input }), document.body)
      }
      let noticePortal = null
      if (!candidate && notice) {
        const position = portalPosition(card, PROMPT_WIDTH)
        if (position) noticePortal = ReactDOM.createPortal(h(Notice, { value: notice, position }), document.body)
      }

      const toggle = h(Button, {
        ref: rootRef,
        variant: 'ghost',
        size: 'sm',
        role: 'switch',
        'aria-checked': enabled,
        'aria-label': `术语化：${enabled ? '已开启' : '已关闭'}`,
        'data-auraf-terminologize-toggle': '',
        title: enabled
          ? '术语化已开启：发送前先询问是否用 reframe → sharpen 改写；点击关闭'
          : '术语化已关闭：发送按原生方式执行；点击开启',
        onClick: () => setEnabled(!enabled),
        style: {
          gap: 6,
          padding: '0 8px',
          color: enabled ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
        },
      },
        h('span', { 'aria-hidden': 'true', style: { display: 'inline-flex', alignItems: 'center', boxSizing: 'border-box', width: 24, height: 14, padding: 2, borderRadius: 999, background: enabled ? 'var(--dsw-alias-button-primary-fill, #4f6ef7)' : 'var(--dsw-alias-border-l3, #aaa)', transition: 'background .15s ease' } },
          h('span', { style: { width: 10, height: 10, borderRadius: 999, background: 'var(--dsw-alias-bg-layer-1, #ffffff)', transform: enabled ? 'translateX(10px)' : 'translateX(0)', transition: 'transform .15s ease' } }),
        ),
        h('span', null, '术语化'),
      )

      return h(React.Fragment, null, toggle, promptPortal, noticePortal)
    }

    function apply(ctx) {
      disposed = false
      ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
        name: 'conversation.input.left',
        id: 'auraf-terminologize',
        order: -5,
      }, TerminologizeControl))

      ctx.effect(() => {
        const listeners = [
          ['keydown', onKeyDown],
          ['click', onClick],
          ['beforeinput', onBeforeInput],
          ['storage', onStorage],
          ['resize', onViewportChange],
          ['scroll', onViewportChange],
        ]
        for (const [name, listener] of listeners) {
          window.addEventListener(name, listener, name === 'keydown' || name === 'click' || name === 'beforeinput' ? true : name === 'scroll' ? true : false)
        }
        return () => {
          for (const [name, listener] of listeners) {
            window.removeEventListener(name, listener, name === 'keydown' || name === 'click' || name === 'beforeinput' ? true : name === 'scroll' ? true : false)
          }
          if (pending) clearPending(pending)
          if (noticeTimer !== null) {
            clearTimeout(noticeTimer)
            noticeTimer = null
          }
          notice = null
          disposed = true
          active = null
        }
      }, [])
    }

    return { inject: ['slots'], apply }
  },
})
