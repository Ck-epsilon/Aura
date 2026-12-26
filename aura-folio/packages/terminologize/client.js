window.__ModuleLoader__.load({
  id: '@aurafolio/terminologize',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const { Button } = require('@deepseek-ai/dsh-client-ui-primitives/client')
    const h = React.createElement

    const ROUTE = '/auraf-terminologize'
    const STAGES = [
      { id: 'reframe', name: '补全需求' },
      { id: 'sharpen', name: '细化任务' },
    ]
    const TITLE_ID = 'auraf-terminologize-title'
    const DESCRIPTION_ID = 'auraf-terminologize-description'
    const HINT_ID = 'auraf-terminologize-hint'
    const FOCUSABLE = [
      'button:not([disabled])',
      'textarea:not([disabled])',
      'input:not([disabled])',
      'select:not([disabled])',
      'a[href]',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',')

    function inputEligibility(input) {
      if (!input) return '输入框尚未就绪'
      if (input.phase !== 'plain' || input.claim) return '输入框正在处理其他操作'
      if (typeof input.draft !== 'string' || !input.draft.trim()) return '请先写好提示词'
      if (input.draft.trimStart().startsWith('/')) return 'slash 命令不经过术语化'
      if (input.attachmentIds?.length) return '带附件的消息暂不术语化'
      if (input.occurrences?.length) return '带引用或文件引用的草稿暂不术语化'
      return ''
    }

    function snapshotIsCurrent(entry, input, sessionId) {
      return Boolean(entry)
        && entry.sessionId === sessionId
        && Boolean(input)
        && !inputEligibility(input)
        && input.draft === entry.originalDraft
        && input.draftRev === entry.originalDraftRev
    }

    function classifySendKey(event) {
      if (!event || (event.key !== 'Enter' && event.code !== 'Enter')) return false
      if (event.isComposing || event.keyCode === 229) return false
      if (event.nativeEvent && event.nativeEvent.isComposing) return false
      if (event.altKey || event.shiftKey || (event.ctrlKey && event.metaKey)) return false
      if (typeof event.getModifierState === 'function' && event.getModifierState('AltGraph')) return false
      return true
    }

    function stagesFor(status, stage) {
      const current = Math.max(0, STAGES.findIndex((item) => item.id === stage))
      return STAGES.map((item, index) => {
        let state = 'pending'
        if (status === 'done') state = 'done'
        else if (status === 'error') state = index < current ? 'done' : index === current ? 'error' : 'pending'
        else state = index < current ? 'done' : index === current ? 'active' : 'pending'
        return { ...item, state }
      })
    }

    function errorText(error) {
      if (error && typeof error.message === 'string' && error.message.trim()) return error.message
      return '未知错误'
    }

    async function consumeProgress(response, onPhase) {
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

      const consumeLine = (raw) => {
        const line = raw.trim()
        if (!line) return
        let event
        try {
          event = JSON.parse(line)
        } catch {
          throw new Error('本地服务返回了无法解析的进度')
        }
        if (event?.type === 'phase') {
          if ((event.phase === 'reframe' || event.phase === 'sharpen') && onPhase) onPhase(event.phase)
        } else if (event?.type === 'result') {
          if (typeof event.text !== 'string' || !event.text.trim()) throw new Error('本地服务没有返回最终稿')
          finalText = event.text
        } else if (event?.type === 'error') {
          serverError = typeof event.message === 'string' && event.message ? event.message : '术语化失败'
        }
      }

      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let newline
        while ((newline = buffer.indexOf('\n')) >= 0) {
          consumeLine(buffer.slice(0, newline))
          buffer = buffer.slice(newline + 1)
        }
      }
      buffer += decoder.decode()
      if (buffer.trim()) consumeLine(buffer)

      if (serverError) throw new Error(serverError)
      if (finalText === null) throw new Error('本地服务没有返回最终稿')
      return finalText
    }

    async function requestTerminologize(text, signal, onPhase) {
      const response = await fetch(ROUTE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ text }),
        signal,
      })
      return consumeProgress(response, onPhase)
    }

    const MODAL_CSS = `
.auraf-term-trigger:hover:not(:disabled) {
  color: var(--auraf-accent-text, var(--dsw-alias-brand-primary)) !important;
  background: var(--auraf-accent-soft, var(--dsw-alias-interactive-bg-hover)) !important;
}
.auraf-term-backdrop {
  position: fixed;
  inset: 0;
  z-index: 100000;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: var(--dsw-alias-bg-mask-1, rgba(16, 30, 52, 0.4));
}
.auraf-term-dialog {
  box-sizing: border-box;
  width: min(680px, 100%);
  max-height: min(820px, calc(100dvh - 40px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l1, rgba(23, 43, 68, 0.14));
  border-radius: var(--auraf-r-card, 16px);
  background-color: var(--dsw-alias-bg-overlay, #fcfbf7);
  color: var(--dsw-alias-label-primary, #152337);
  box-shadow: var(--auraf-shadow-pop, 0 20px 58px -22px rgba(16, 32, 56, 0.35));
  font-family: inherit;
  font-size: 14px;
  line-height: 1.55;
  text-align: left;
}
.auraf-term-dialog:focus { outline: none; }
.auraf-term-header {
  flex: 0 0 auto;
  display: flex;
  align-items: flex-start;
  gap: 18px;
  padding: 22px 26px 15px;
}
.auraf-term-heading { flex: 1 1 auto; min-width: 0; }
.auraf-term-title {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--dsw-alias-label-primary, #152337);
  font-family: var(--auraf-heading-font, "Bahnschrift", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif);
  font-size: 24px;
  font-weight: 650;
  line-height: 1.25;
  letter-spacing: 0.03em;
}
.auraf-term-title::before {
  content: '';
  flex: 0 0 auto;
  width: 3px;
  height: 0.9em;
  border-radius: 2px;
  background: var(--auraf-accent, #2a5b91);
}
.auraf-term-subtitle {
  margin: 7px 0 0;
  color: var(--dsw-alias-label-secondary, #3f5065);
  font-size: 13px;
  line-height: 1.65;
}
.auraf-term-close {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  margin: -3px -6px 0 0;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--auraf-r-pill, 999px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, #3f5065);
  font: inherit;
  font-size: 22px;
  line-height: 1;
  cursor: pointer;
  transition: background-color var(--auraf-dur-1, 120ms) ease, color var(--auraf-dur-1, 120ms) ease;
}
.auraf-term-close:hover {
  background: var(--auraf-accent-soft, rgba(42, 91, 145, 0.1));
  color: var(--dsw-alias-label-primary, #152337);
}
.auraf-term-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow-y: auto;
  padding: 0 26px 20px;
}
.auraf-term-steps {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(23, 43, 68, 0.14));
  border-radius: var(--auraf-r-control, 9px);
  background: var(--dsw-alias-bg-layer-3, #f6f3ec);
}
.auraf-term-step { display: flex; align-items: center; gap: 10px; min-width: 0; }
.auraf-term-step-mark {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l2, rgba(23, 43, 68, 0.27));
  border-radius: 50%;
  color: var(--dsw-alias-label-tertiary, #516175);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.auraf-term-step[data-state='active'] .auraf-term-step-mark {
  border-color: var(--auraf-accent, #2a5b91);
  color: var(--auraf-accent-text, #1d446d);
  box-shadow: 0 0 0 3px var(--auraf-accent-soft, rgba(42, 91, 145, 0.1));
}
.auraf-term-step[data-state='done'] .auraf-term-step-mark {
  border-color: var(--dsw-alias-state-success-primary, #1f6470);
  background: var(--dsw-alias-state-success-primary, #1f6470);
  color: var(--dsw-alias-label-primary-inverted, #fafcff);
}
.auraf-term-step[data-state='error'] .auraf-term-step-mark {
  border-color: var(--dsw-alias-state-error-primary, #973d49);
  color: var(--dsw-alias-state-error-primary, #973d49);
}
.auraf-term-step-copy { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.auraf-term-step-name {
  color: var(--dsw-alias-label-primary, #152337);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}
.auraf-term-step[data-state='pending'] .auraf-term-step-name { color: var(--dsw-alias-label-secondary, #3f5065); font-weight: 500; }
.auraf-term-step-code {
  margin-left: 4px;
  color: var(--dsw-alias-label-tertiary, #516175);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.02em;
}
.auraf-term-step-status { color: var(--dsw-alias-label-secondary, #3f5065); font-size: 11px; line-height: 1.45; }
.auraf-term-step[data-state='active'] .auraf-term-step-status { color: var(--auraf-accent-text, #1d446d); }
.auraf-term-step[data-state='error'] .auraf-term-step-status { color: var(--dsw-alias-state-error-primary, #973d49); }
.auraf-term-step-arrow { color: var(--dsw-alias-label-tertiary, #516175); font-size: 16px; line-height: 1; }
.auraf-term-spinner {
  display: inline-block;
  width: 13px;
  height: 13px;
  box-sizing: border-box;
  border: 2px solid var(--dsw-alias-border-l2, rgba(23, 43, 68, 0.27));
  border-top-color: var(--auraf-accent, #2a5b91);
  border-radius: 50%;
  animation: auraf-term-spin 0.8s linear infinite;
}
@keyframes auraf-term-spin { to { transform: rotate(360deg); } }
.auraf-term-result { display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.auraf-term-result-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.auraf-term-label {
  margin: 0;
  color: var(--dsw-alias-label-primary, #152337);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.auraf-term-meta { color: var(--dsw-alias-label-secondary, #3f5065); font-size: 12px; }
.auraf-term-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 188px;
  max-height: 46vh;
  margin: 0;
  padding: 13px 14px;
  resize: vertical;
  border: 1px solid var(--dsw-alias-border-l2, rgba(23, 43, 68, 0.27));
  border-radius: var(--auraf-r-control, 9px);
  background: var(--dsw-alias-bg-layer-1, #fcfaf4);
  color: var(--dsw-alias-label-primary, #152337);
  caret-color: var(--auraf-accent, #2a5b91);
  font: inherit;
  font-size: 14px;
  line-height: 1.75;
}
.auraf-term-input:hover { border-color: var(--dsw-alias-border-l4, rgba(23, 43, 68, 0.38)); }
.auraf-term-input::placeholder { color: var(--dsw-alias-label-tertiary, #516175); opacity: 1; }
.auraf-term-placeholder {
  min-height: 164px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 8px;
  padding: 22px 18px;
  border: 1px dashed var(--dsw-alias-border-l2, rgba(23, 43, 68, 0.27));
  border-radius: var(--auraf-r-control, 9px);
  background: var(--dsw-alias-bg-layer-3, #f6f3ec);
  color: var(--dsw-alias-label-secondary, #3f5065);
}
.auraf-term-placeholder-title { margin: 0; color: var(--dsw-alias-label-primary, #152337); font-size: 13px; font-weight: 600; }
.auraf-term-placeholder-copy { margin: 0; font-size: 12px; line-height: 1.7; }
.auraf-term-error, .auraf-term-notice {
  padding: 13px 15px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(23, 43, 68, 0.14));
  border-left: 3px solid var(--dsw-alias-state-error-primary, #973d49);
  border-radius: var(--auraf-r-control, 9px);
  background: var(--dsw-alias-bg-layer-3, #f6f3ec);
}
.auraf-term-notice { border-left-color: var(--dsw-alias-state-warn-primary, #805511); }
.auraf-term-error-title { margin: 0 0 3px; color: var(--dsw-alias-state-error-primary, #973d49); font-size: 13px; font-weight: 600; }
.auraf-term-error-copy { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; color: var(--dsw-alias-label-primary, #152337); font-size: 12px; line-height: 1.65; }
.auraf-term-notice { color: var(--dsw-alias-state-warn-primary, #805511); font-size: 12px; line-height: 1.65; }
.auraf-term-footer {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 14px 26px 18px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(23, 43, 68, 0.14));
}
.auraf-term-footer-hint {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  color: var(--dsw-alias-label-secondary, #3f5065);
  font-size: 12px;
  line-height: 1.6;
}
.auraf-term-footer-hint[data-tone='warning'] { color: var(--dsw-alias-state-warn-primary, #805511); }
.auraf-term-footer-hint[data-tone='error'] { color: var(--dsw-alias-state-error-primary, #973d49); }
.auraf-term-actions { flex: 0 0 auto; display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.auraf-term-button {
  box-sizing: border-box;
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0 14px;
  margin: 0;
  border: 1px solid transparent;
  border-radius: var(--auraf-r-control, 9px);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
  letter-spacing: 0.015em;
  cursor: pointer;
  transition: background-color var(--auraf-dur-1, 120ms) ease, border-color var(--auraf-dur-1, 120ms) ease, color var(--auraf-dur-1, 120ms) ease;
}
.auraf-term-button:disabled { cursor: not-allowed; }
.auraf-term-quiet {
  border-color: var(--dsw-alias-border-l1, rgba(23, 43, 68, 0.14));
  background: transparent;
  color: var(--dsw-alias-label-secondary, #3f5065);
}
.auraf-term-quiet:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l2, rgba(23, 43, 68, 0.27));
  background: var(--auraf-layer-hover, rgba(23, 42, 66, 0.055));
  color: var(--dsw-alias-label-primary, #152337);
}
.auraf-term-send {
  min-width: 78px;
  background: var(--dsw-alias-button-primary-fill, #2a5b91);
  color: var(--dsw-alias-label-primary-inverted, #fafcff);
}
.auraf-term-send:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, #21466f); }
.auraf-term-send:disabled {
  background: var(--dsw-alias-button-primary-dimmed, #d5e1ee);
  color: var(--auraf-ink-soft, var(--dsw-alias-label-secondary, #3f5065));
  opacity: 1;
}
.auraf-term-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
html[data-auraf-theme-motion='off'] .auraf-term-button,
html[data-auraf-theme-motion='off'] .auraf-term-close { transition: none !important; }
html[data-auraf-theme-motion='off'] .auraf-term-spinner { animation: none !important; }
@media (prefers-reduced-motion: reduce) {
  .auraf-term-button, .auraf-term-close { transition: none !important; }
  .auraf-term-spinner { animation: none !important; }
}
@media (max-width: 520px) {
  .auraf-term-backdrop { padding: 12px; }
  .auraf-term-dialog { max-height: calc(100dvh - 24px); }
  .auraf-term-header { padding: 18px 18px 13px; gap: 10px; }
  .auraf-term-body { padding: 0 18px 16px; }
  .auraf-term-steps { grid-template-columns: 1fr; gap: 10px; padding: 12px; }
  .auraf-term-step-arrow { display: none; }
  .auraf-term-step-code { display: none; }
  .auraf-term-footer { flex-wrap: wrap; gap: 10px; padding: 12px 18px 14px; }
  .auraf-term-footer-hint { flex-basis: 100%; }
  .auraf-term-actions { width: 100%; }
}
`

    function stageStateLabel(state, status) {
      if (state === 'done') return '已完成'
      if (state === 'active') return '进行中'
      if (state === 'error') return '未完成'
      return status === 'error' ? '未开始' : '等待'
    }

    function TerminologizeControl(props) {
      const { useInput, inputActions, sessionId } = props
      const input = useInput((state) => state)
      const [dialog, setDialog] = React.useState(null)
      const dialogRef = React.useRef(null)
      const inputRef = React.useRef(input)
      const actionsRef = React.useRef(inputActions)
      const sessionRef = React.useRef(sessionId)
      const runRef = React.useRef(null)
      const sequenceRef = React.useRef(0)
      const sendingRef = React.useRef(false)
      const triggerRef = React.useRef(null)
      const modalRef = React.useRef(null)
      const restoreFocusRef = React.useRef(false)
      const wasOpenRef = React.useRef(false)
      dialogRef.current = dialog
      inputRef.current = input
      actionsRef.current = inputActions
      sessionRef.current = sessionId

      function abortRun() {
        const run = runRef.current
        runRef.current = null
        if (run) {
          try {
            run.controller.abort()
          } catch {
            // The request may already have completed.
          }
        }
      }

      async function runFlow(attempt, text) {
        try {
          const finalText = await requestTerminologize(text, attempt.controller.signal, (stage) => {
            if (runRef.current !== attempt) return
            setDialog((current) => current && current.id === attempt.id && current.status === 'working'
              ? { ...current, stage }
              : current)
          })
          if (runRef.current !== attempt) return
          runRef.current = null
          setDialog((current) => current && current.id === attempt.id
            ? { ...current, status: 'done', stage: 'sharpen', result: finalText, edited: finalText, error: '', sendError: '' }
            : current)
        } catch (error) {
          if (runRef.current !== attempt) return
          runRef.current = null
          if (attempt.controller.signal.aborted || error?.name === 'AbortError') return
          setDialog((current) => current && current.id === attempt.id
            ? { ...current, status: 'error', error: errorText(error) }
            : current)
        }
      }

      function startAttempt(snapshot) {
        abortRun()
        sendingRef.current = false
        const attempt = { id: snapshot.id, controller: new AbortController() }
        runRef.current = attempt
        setDialog({
          ...snapshot,
          status: 'working',
          stage: 'reframe',
          result: '',
          edited: '',
          error: '',
          sendError: '',
        })
        void runFlow(attempt, snapshot.originalDraft)
      }

      function openFlow() {
        if (dialogRef.current) return
        const currentInput = inputRef.current
        if (!sessionRef.current || inputEligibility(currentInput)) return
        sendingRef.current = false
        startAttempt({
          id: ++sequenceRef.current,
          sessionId: sessionRef.current,
          originalDraft: currentInput.draft,
          originalDraftRev: currentInput.draftRev,
        })
      }

      function retryFlow() {
        const current = dialogRef.current
        if (!current || !snapshotIsCurrent(current, inputRef.current, sessionRef.current)) return
        startAttempt({
          id: ++sequenceRef.current,
          sessionId: current.sessionId,
          originalDraft: current.originalDraft,
          originalDraftRev: current.originalDraftRev,
        })
      }

      function dismiss(restoreFocus) {
        abortRun()
        sendingRef.current = false
        if (restoreFocus) restoreFocusRef.current = true
        setDialog(null)
      }

      function sendResult() {
        const current = dialogRef.current
        if (!current || current.status !== 'done' || sendingRef.current) return
        if (!current.edited.trim()) return
        if (!snapshotIsCurrent(current, inputRef.current, sessionRef.current)) return
        sendingRef.current = true
        const actions = actionsRef.current
        try {
          actions.setDraft(current.edited)
          actions.submit()
        } catch (error) {
          sendingRef.current = false
          setDialog((previous) => previous && previous.id === current.id
            ? { ...previous, sendError: `无法发送到当前会话：${errorText(error)}。` }
            : previous)
          return
        }
        restoreFocusRef.current = true
        setDialog(null)
      }

      React.useEffect(() => {
        return () => {
          abortRun()
          sendingRef.current = false
        }
      }, [])

      React.useEffect(() => {
        const current = dialogRef.current
        if (current && current.sessionId !== sessionId) dismiss(false)
      }, [sessionId])

      React.useEffect(() => {
        const current = dialogRef.current
        if (!current || current.status !== 'working' || current.sessionId !== sessionId) return
        if (snapshotIsCurrent(current, input, sessionId)) return
        abortRun()
        setDialog((previous) => previous && previous.id === current.id
          ? { ...previous, status: 'error', error: '输入框中的原稿已变化，本次术语化已取消；当前草稿未被改写，也未发送。' }
          : previous)
      }, [input, sessionId])

      React.useEffect(() => {
        if (!dialog) return
        const root = modalRef.current
        if (!root) return
        if (dialog.status === 'done') {
          const editor = root.querySelector('[data-auraf-terminologize-editor]')
          if (editor) {
            editor.focus({ preventScroll: true })
            try {
              editor.setSelectionRange(editor.value.length, editor.value.length)
            } catch {
              // The textarea is always text-selectable; a focus host may restrict selection.
            }
          }
        } else {
          root.focus({ preventScroll: true })
        }
      }, [dialog?.id, dialog?.status])

      React.useEffect(() => {
        if (wasOpenRef.current && !dialog && restoreFocusRef.current) {
          restoreFocusRef.current = false
          const trigger = triggerRef.current
          if (trigger && !trigger.disabled) {
            trigger.focus({ preventScroll: true })
          } else {
            const composer = document.querySelector('[data-composer-input][contenteditable="true"]')
              || document.querySelector('[data-composer-input]')
            if (composer && typeof composer.focus === 'function') composer.focus({ preventScroll: true })
          }
        }
        wasOpenRef.current = Boolean(dialog)
      }, [dialog])

      React.useEffect(() => {
        if (!dialog) return undefined
        const onKeyDown = (event) => {
          if (event.isComposing || event.keyCode === 229) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            dismiss(true)
            return
          }
          if (event.key !== 'Tab') return
          const root = modalRef.current
          if (!root) return
          const nodes = [...root.querySelectorAll(FOCUSABLE)].filter((node) => node.getClientRects().length > 0)
          if (nodes.length === 0) {
            event.preventDefault()
            event.stopPropagation()
            root.focus({ preventScroll: true })
            return
          }
          const first = nodes[0]
          const last = nodes[nodes.length - 1]
          const active = document.activeElement
          if (event.shiftKey && (active === first || active === root || !root.contains(active))) {
            event.preventDefault()
            event.stopPropagation()
            last.focus({ preventScroll: true })
          } else if (!event.shiftKey && (active === last || !root.contains(active))) {
            event.preventDefault()
            event.stopPropagation()
            first.focus({ preventScroll: true })
          } else {
            event.stopPropagation()
          }
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      }, [dialog?.id])

      const reason = dialog ? '术语化弹窗已打开' : !sessionId ? '当前会话尚未就绪' : inputEligibility(input)
      const canOpen = !reason
      const snapshotOkay = !dialog || snapshotIsCurrent(dialog, input, sessionId)
      const canSend = Boolean(dialog) && dialog.status === 'done' && Boolean(dialog.edited.trim()) && snapshotOkay

      const trigger = h(Button, {
        ref: triggerRef,
        variant: 'ghost',
        size: 'sm',
        className: 'auraf-term-trigger',
        disabled: !canOpen,
        'aria-label': canOpen ? '术语化' : `术语化，不可用：${reason}`,
        'aria-haspopup': 'dialog',
        title: canOpen ? '打开术语化窗口，查看流程并编辑最终稿' : reason,
        'data-auraf-terminologize-button': '',
        onClick: openFlow,
        style: {
          gap: 6,
          padding: '0 9px',
          color: canOpen ? 'var(--auraf-accent-text, var(--dsw-alias-label-secondary))' : undefined,
          fontWeight: 500,
        },
      }, '术语化')

      if (!dialog) {
        return h(React.Fragment, null, h('style', { 'data-auraf-terminologize-style': '' }, MODAL_CSS), trigger)
      }

      const stages = stagesFor(dialog.status, dialog.stage)
      const editorId = `auraf-terminologize-editor-${dialog.id}`
      const stageLive = dialog.status === 'working'
        ? dialog.stage === 'sharpen' ? '正在细化任务。' : '正在补全需求。'
        : dialog.status === 'done' ? '术语化完成。最终稿可以编辑，右下角的发送按钮已可用。' : ''
      const stale = !snapshotOkay
      let hint = ''
      let hintTone = ''
      if (dialog.status === 'working') {
        hint = '关闭弹窗会取消本次生成，原稿不会被修改。'
      } else if (dialog.status === 'error') {
        hint = stale ? '原稿已变化，请关闭弹窗后重新开始。' : '本次没有改写或发送；可以重试。'
        if (stale) hintTone = 'warning'
      } else if (stale) {
        hint = '当前输入框的原稿或会话已变化，不能发送这份结果；可以复制文本后关闭弹窗。'
        hintTone = 'warning'
      } else if (!dialog.edited.trim()) {
        hint = '最终稿不能为空。'
        hintTone = 'warning'
      } else {
        hint = /Mac|iPod|iPhone|iPad/.test(navigator.platform || '')
          ? 'Enter 或 ⌘+Enter 发送 · Shift+Enter 换行'
          : 'Enter 或 Ctrl+Enter 发送 · Shift+Enter 换行'
      }

      const stepChildren = []
      stages.forEach((stage, index) => {
        if (index > 0) {
          stepChildren.push(h('span', {
            key: `arrow-${stage.id}`,
            className: 'auraf-term-step-arrow',
            'aria-hidden': 'true',
          }, '→'))
        }
        const mark = stage.state === 'active'
          ? h('span', { className: 'auraf-term-spinner' })
          : stage.state === 'done' ? '✓' : stage.state === 'error' ? '!' : index + 1
        stepChildren.push(h('div', {
          key: stage.id,
          className: 'auraf-term-step',
          role: 'listitem',
          'data-stage': stage.id,
          'data-state': stage.state,
          'aria-current': stage.state === 'active' ? 'step' : undefined,
        },
          h('span', { className: 'auraf-term-step-mark', 'aria-hidden': 'true' }, mark),
          h('span', { className: 'auraf-term-step-copy' },
            h('span', { className: 'auraf-term-step-name' }, stage.name,
              h('span', { className: 'auraf-term-step-code' }, stage.id)),
            h('span', { className: 'auraf-term-step-status' }, stageStateLabel(stage.state, dialog.status)))
        ))
      })
      const steps = h('div', {
        className: 'auraf-term-steps',
        role: 'list',
        'aria-label': '术语化流程',
      }, stepChildren)

      let bodyContent
      if (dialog.status === 'done') {
        bodyContent = h('div', { className: 'auraf-term-result' },
          h('div', { className: 'auraf-term-result-head' },
            h('label', { className: 'auraf-term-label', htmlFor: editorId }, '术语化结果'),
            h('span', { className: 'auraf-term-meta' }, '可手动修改')),
          h('textarea', {
            id: editorId,
            ref: undefined,
            className: 'auraf-term-input',
            'data-auraf-terminologize-editor': '',
            value: dialog.edited,
            rows: 8,
            spellCheck: false,
            'aria-describedby': HINT_ID,
            onChange: (event) => {
              const value = event.target.value
              setDialog((current) => current && current.id === dialog.id
                ? { ...current, edited: value, sendError: '' }
                : current)
            },
            onKeyDown: (event) => {
              if (!classifySendKey(event)) return
              event.preventDefault()
              if (event.repeat) return
              event.stopPropagation()
              sendResult()
            },
          }),
          stale ? h('div', { className: 'auraf-term-notice', role: 'status' }, '当前输入框的原稿或会话已变化。为免覆盖新草稿，发送已停用；你仍可复制结果。') : null,
          dialog.sendError ? h('div', { className: 'auraf-term-notice', role: 'alert' }, dialog.sendError) : null
        )
      } else if (dialog.status === 'error') {
        bodyContent = h('div', { className: 'auraf-term-error', role: 'alert' },
          h('p', { className: 'auraf-term-error-title' }, '术语化没有完成'),
          h('p', { className: 'auraf-term-error-copy' }, dialog.error || '术语化失败'))
      } else {
        bodyContent = h('div', { className: 'auraf-term-placeholder', 'aria-busy': 'true' },
          h('p', { className: 'auraf-term-placeholder-title' }, '最终稿会显示在这里'),
          h('p', { className: 'auraf-term-placeholder-copy' }, '完成后可以逐字检查、手动修改，再发送到当前会话。'))
      }

      const actions = h('div', { className: 'auraf-term-actions' },
        dialog.status === 'error' && snapshotOkay
          ? h('button', {
              type: 'button',
              className: 'auraf-term-button auraf-term-quiet',
              'data-auraf-terminologize-action': 'retry',
              onClick: retryFlow,
            }, '重试')
          : null,
        h('button', {
          type: 'button',
          className: 'auraf-term-button auraf-term-quiet',
          'data-auraf-terminologize-action': 'close',
          onClick: () => dismiss(true),
        }, dialog.status === 'working' ? '取消' : '关闭'),
        h('button', {
          type: 'button',
          className: 'auraf-term-button auraf-term-send',
          'data-auraf-terminologize-action': 'send',
          'aria-label': '发送到当前会话',
          'aria-describedby': HINT_ID,
          title: canSend ? '发送到当前会话（Enter）' : dialog.status === 'working' ? '术语化完成后才可发送' : stale ? '原稿已变化，不能发送' : '请先输入结果',
          disabled: !canSend,
          onClick: sendResult,
        }, '发送')
      )

      const modal = h('div', {
        className: 'auraf-term-backdrop',
        'data-auraf-terminologize-modal': '',
        'data-status': dialog.status,
        'data-stage': dialog.status === 'done' ? 'done' : dialog.stage,
      },
        h('div', {
          ref: modalRef,
          className: 'auraf-term-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': TITLE_ID,
          'aria-describedby': DESCRIPTION_ID,
          'aria-busy': dialog.status === 'working',
          tabIndex: -1,
          onKeyDown: (event) => event.stopPropagation(),
          onClick: (event) => event.stopPropagation(),
        },
          h('div', { className: 'auraf-term-sr', role: 'status', 'aria-live': 'polite' }, stageLive),
          h('div', { className: 'auraf-term-header' },
            h('div', { className: 'auraf-term-heading' },
              h('h2', { id: TITLE_ID, className: 'auraf-term-title' }, '术语化'),
              h('p', { id: DESCRIPTION_ID, className: 'auraf-term-subtitle' }, '补出没说出口的需求，把任务写到可以直接开工。')),
            h('button', {
              type: 'button',
              className: 'auraf-term-close',
              'aria-label': '关闭术语化弹窗',
              title: '关闭（Esc）',
              'data-auraf-terminologize-action': 'dismiss',
              onClick: () => dismiss(true),
            }, '×')),
          h('div', { className: 'auraf-term-body' }, steps, bodyContent),
          h('div', { className: 'auraf-term-footer' },
            h('p', {
              id: HINT_ID,
              className: 'auraf-term-footer-hint',
              'data-tone': hintTone || undefined,
              role: hintTone === 'warning' ? 'status' : undefined,
            }, hint),
            actions)
        )
      )

      return h(React.Fragment, null,
        h('style', { 'data-auraf-terminologize-style': '' }, MODAL_CSS),
        trigger,
        ReactDOM.createPortal(modal, document.body))
    }

    function apply(ctx) {
      ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
        name: 'conversation.input.left',
        id: 'auraf-terminologize',
        order: -5,
      }, TerminologizeControl))
    }

    return { inject: ['slots'], apply, __test: { classifySendKey, consumeProgress, inputEligibility, snapshotIsCurrent, stagesFor } }
  },
})
