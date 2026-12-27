window.__ModuleLoader__.load({
  id: '@aurafolio/terminologize',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const { Button } = require('@deepseek-ai/dsh-client-ui-primitives/client')
    const h = React.createElement

    const ROUTE = '/auraf-terminologize'
    const SETTINGS_ROUTE = '/auraf-terminologize/settings'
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
    const EMPTY_UPLOADS = Object.freeze({})

    function subscribeNoUploads() {
      return () => {}
    }

    function getNoUploads() {
      return EMPTY_UPLOADS
    }

    function attachmentEligibility(input, attachments) {
      const ids = input?.attachmentIds ?? []
      if (ids.length === 0) return ''
      if (!attachments || attachments.length !== ids.length) return '图片附件尚未就绪，请稍候再试'
      if (attachments.some((attachment) => attachment?.kind !== 'image')) {
        return '术语化目前只支持图片附件，其他文件请使用原生发送'
      }
      return ''
    }

    function inputEligibility(input, attachments = []) {
      if (!input) return '输入框尚未就绪'
      if (input.phase !== 'plain' || input.claim) return '输入框正在处理其他操作'
      if (typeof input.draft !== 'string' || !input.draft.trim()) {
        return input.attachmentIds?.length ? '带图片时仍需先写好提示词' : '请先写好提示词'
      }
      if (input.draft.trimStart().startsWith('/')) return 'slash 命令不经过术语化'
      const attachmentReason = attachmentEligibility(input, attachments)
      if (attachmentReason) return attachmentReason
      if (input.occurrences?.length) return '带引用或文件引用的草稿暂不术语化'
      return ''
    }

    function sameAttachmentIds(left, right) {
      const a = left ?? []
      const b = right ?? []
      return a.length === b.length && a.every((id, index) => id === b[index])
    }

    function snapshotIsCurrent(entry, input, sessionId, attachments = []) {
      return Boolean(entry)
        && entry.sessionId === sessionId
        && Boolean(input)
        && sameAttachmentIds(entry.originalAttachmentIds, input.attachmentIds)
        && !inputEligibility(input, attachments)
        && input.draft === entry.originalDraft
        && input.draftRev === entry.originalDraftRev
    }

    function imageUploadIssue(input, attachments, uploads = EMPTY_UPLOADS) {
      const ids = input?.attachmentIds ?? []
      if (ids.length === 0 || !Array.isArray(attachments)) return ''
      for (const attachment of attachments) {
        if (attachment?.kind !== 'image') continue
        const upload = uploads?.[attachment.id]
        // DSH omits tracked uploads for inline image drafts (for example a
        // continuable subagent); its own send gate treats those as ready.
        if (!upload || upload.status === 'ready') continue
        if (upload.status === 'error') {
          return '有图片上传失败，暂时不能发送这份结果；请移除并重新添加图片，或复制结果后关闭弹窗。'
        }
        return '图片仍在上传，完成后才能发送这份结果；请稍候。'
      }
      return ''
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

    async function serializeImages(serializeDraftAttachments, attachmentIds) {
      if (!attachmentIds?.length) return []
      try {
        if (typeof serializeDraftAttachments !== 'function') throw new Error('当前环境无法读取图片附件')
        const result = await serializeDraftAttachments(attachmentIds)
        if (!result || !Array.isArray(result.attachments)
          || result.attachments.length !== attachmentIds.length
          || result.attachments.some((attachment) => attachment?.type !== 'image')) {
          throw new Error('图片附件未能完整读取')
        }
        return result.attachments
      } catch (error) {
        throw new Error(`无法读取当前图片附件：${errorText(error)}。原稿和图片均未变动；请移除图片后重试，或直接使用原生发送。`)
      }
    }

    function historySummary(history) {
      const messages = Number.isInteger(history?.messages) ? history.messages : 0
      const images = Number.isInteger(history?.images) ? history.images : 0
      const summary = Number.isInteger(history?.summary) ? history.summary : 0
      if (messages <= 0 && summary <= 0) return ''
      const recentTurns = Number.isInteger(history?.recentTurns) ? history.recentTurns : null
      const relevantTurns = Number.isInteger(history?.relevantTurns) ? history.relevantTurns : null
      const omitted = Number.isInteger(history?.omittedImages) ? history.omittedImages : 0
      let text
      if (messages > 0) {
        if (recentTurns !== null && relevantTurns !== null) {
          const parts = []
          if (recentTurns > 0) parts.push(`最近 ${recentTurns} 轮`)
          if (relevantTurns > 0) parts.push(`${relevantTurns} 轮相关旧消息`)
          const counts = parts.length > 0 ? `（含${parts.join('与 ')}${images > 0 ? `，含 ${images} 张历史图片` : ''}）` : ''
          text = `本次会参考当前会话中 ${messages} 条历史消息${counts}`
        } else {
          text = `本次会参考当前会话中 ${messages} 条相关历史消息${images > 0 ? `（含 ${images} 张历史图片）` : ''}`
        }
        if (summary > 0) text += '，以及较早会话的自动压缩摘要'
        text += '。'
      } else {
        text = `本次会参考当前会话中${summary > 1 ? ` ${summary} 段` : ''}较早会话的自动压缩摘要。`
      }
      if (omitted > 0) {
        const reason = history?.imageOmission === 'model'
          ? '（当前术语化模型不支持或未确认支持图片）'
          : history?.imageOmission === 'provider'
            ? '（当前模型或提供方的图片限制）'
            : history?.imageOmission === 'budget'
              ? '（超出本次图片预算）'
              : '（受当前环境图片限额限制）'
        text += `另有 ${omitted} 张历史图片未附带${reason}。`
      }
      return text
    }

    async function consumeProgress(response, onPhase, onContext) {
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
        } else if (event?.type === 'context') {
          const messages = Number(event.history?.messages)
          const images = Number(event.history?.images)
          if (onContext && Number.isFinite(messages) && messages >= 0 && Number.isFinite(images) && images >= 0) {
            const history = { messages: Math.floor(messages), images: Math.floor(images) }
            for (const key of ['recentTurns', 'relevantTurns', 'summary', 'omittedImages']) {
              const value = Number(event.history?.[key])
              if (Number.isFinite(value) && value >= 0) history[key] = Math.floor(value)
            }
            if (['model', 'provider', 'budget'].includes(event.history?.imageOmission)) {
              history.imageOmission = event.history.imageOmission
            }
            onContext(history)
          }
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

    async function requestTerminologize(text, images, signal, onPhase, sessionId, onContext) {
      const payload = { text }
      if (sessionId) payload.sessionId = sessionId
      if (images?.length) {
        payload.images = images.map((image) => ({
          type: 'image',
          mediaType: image.mediaType,
          data: image.data,
          ...(image.name ? { name: image.name } : {}),
        }))
      }
      const response = await fetch(ROUTE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
        signal,
      })
      return consumeProgress(response, onPhase, onContext)
    }

    function modelKeyFor(route) {
      return route?.provider && route?.model ? JSON.stringify([route.provider, route.model]) : ''
    }

    function parseModelKey(value) {
      if (typeof value !== 'string' || !value) return null
      try {
        const parsed = JSON.parse(value)
        if (Array.isArray(parsed) && parsed.length === 2
          && typeof parsed[0] === 'string' && parsed[0]
          && typeof parsed[1] === 'string' && parsed[1]) {
          return { provider: parsed[0], model: parsed[1] }
        }
      } catch {
        // An invalid option key is treated as no explicit route.
      }
      return null
    }

    function findModelOption(groups, route) {
      if (!route || !Array.isArray(groups)) return null
      for (const group of groups) {
        if (group?.id !== route.provider) continue
        const model = group.models?.find((item) => item?.id === route.model)
        if (model) return { group, model }
      }
      return null
    }

    function modelLabel(route, groups) {
      if (!route?.provider || !route?.model) return ''
      const found = findModelOption(groups, route)
      if (!found) return `${route.model} · ${route.provider}`
      return `${found.model.name || route.model} · ${found.group.name || route.provider}`
    }

    function reasoningEffortsFor(groups, route) {
      return findModelOption(groups, route)?.model?.reasoning?.efforts ?? []
    }

    async function readSettingsResponse(response) {
      let payload = null
      try {
        payload = await response.json()
      } catch {
        // The status code remains available for a useful diagnosis.
      }
      if (!response.ok) {
        throw new Error(typeof payload?.error === 'string' && payload.error ? payload.error : `本地服务返回 ${response.status}`)
      }
      if (!payload || typeof payload !== 'object') throw new Error('本地服务没有返回术语化设置')
      return payload
    }

    async function requestTermSettings(signal) {
      const response = await fetch(SETTINGS_ROUTE, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        signal,
      })
      return readSettingsResponse(response)
    }

    async function saveTermSettings(selection, signal) {
      const response = await fetch(SETTINGS_ROUTE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(selection),
        signal,
      })
      return readSettingsResponse(response)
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
  background: var(--dsw-alias-bg-mask-1);
}
.auraf-term-dialog {
  box-sizing: border-box;
  width: min(680px, 100%);
  max-height: min(820px, calc(100dvh - 40px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--auraf-r-card, 16px);
  background-color: var(--dsw-alias-bg-overlay);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--auraf-shadow-pop);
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
  color: var(--dsw-alias-label-primary);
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
  background: var(--auraf-accent);
}
.auraf-term-subtitle {
  margin: 7px 0 0;
  color: var(--dsw-alias-label-secondary);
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
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 22px;
  line-height: 1;
  cursor: pointer;
  transition: background-color var(--auraf-dur-1, 120ms) ease, color var(--auraf-dur-1, 120ms) ease;
}
.auraf-term-close:hover {
  background: var(--auraf-accent-soft);
  color: var(--dsw-alias-label-primary);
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
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--auraf-r-control, 9px);
  background: var(--dsw-alias-bg-layer-3);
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
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 50%;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.auraf-term-step[data-state='active'] .auraf-term-step-mark {
  border-color: var(--auraf-accent);
  color: var(--auraf-accent-text);
  box-shadow: 0 0 0 3px var(--auraf-accent-soft);
}
.auraf-term-step[data-state='done'] .auraf-term-step-mark {
  border-color: var(--dsw-alias-state-success-primary);
  background: var(--dsw-alias-state-success-primary);
  color: var(--dsw-alias-label-primary-inverted);
}
.auraf-term-step[data-state='error'] .auraf-term-step-mark {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.auraf-term-step-copy { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.auraf-term-step-name {
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}
.auraf-term-step[data-state='pending'] .auraf-term-step-name { color: var(--dsw-alias-label-secondary); font-weight: 500; }
.auraf-term-step-code {
  margin-left: 4px;
  color: var(--dsw-alias-label-tertiary);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.02em;
}
.auraf-term-step-status { color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.45; }
.auraf-term-step[data-state='active'] .auraf-term-step-status { color: var(--auraf-accent-text); }
.auraf-term-step[data-state='error'] .auraf-term-step-status { color: var(--dsw-alias-state-error-primary); }
.auraf-term-step-arrow { color: var(--dsw-alias-label-tertiary); font-size: 16px; line-height: 1; }
.auraf-term-attachments { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.65; }
.auraf-term-spinner {
  display: inline-block;
  width: 13px;
  height: 13px;
  box-sizing: border-box;
  border: 2px solid var(--dsw-alias-border-l2);
  border-top-color: var(--auraf-accent);
  border-radius: 50%;
  animation: auraf-term-spin 0.8s linear infinite;
}
@keyframes auraf-term-spin { to { transform: rotate(360deg); } }
.auraf-term-result { display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.auraf-term-result-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.auraf-term-label {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.auraf-term-meta { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.auraf-term-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 188px;
  max-height: 46vh;
  margin: 0;
  padding: 13px 14px;
  resize: vertical;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--auraf-r-control, 9px);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  caret-color: var(--auraf-accent);
  font: inherit;
  font-size: 14px;
  line-height: 1.75;
}
.auraf-term-input:hover { border-color: var(--dsw-alias-border-l4); }
.auraf-term-input::placeholder { color: var(--dsw-alias-label-tertiary); opacity: 1; }
.auraf-term-placeholder {
  min-height: 164px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 8px;
  padding: 22px 18px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: var(--auraf-r-control, 9px);
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
}
.auraf-term-placeholder-title { margin: 0; color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 600; }
.auraf-term-placeholder-copy { margin: 0; font-size: 12px; line-height: 1.7; }
.auraf-term-error, .auraf-term-notice {
  padding: 13px 15px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-left: 3px solid var(--dsw-alias-state-error-primary);
  border-radius: var(--auraf-r-control, 9px);
  background: var(--dsw-alias-bg-layer-3);
}
.auraf-term-notice { border-left-color: var(--dsw-alias-state-warn-primary); }
.auraf-term-error-title { margin: 0 0 3px; color: var(--dsw-alias-state-error-primary); font-size: 13px; font-weight: 600; }
.auraf-term-error-copy { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.65; }
.auraf-term-notice { color: var(--dsw-alias-state-warn-primary); font-size: 12px; line-height: 1.65; }
.auraf-term-footer {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 14px 26px 18px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.auraf-term-footer-hint {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.6;
}
.auraf-term-footer-hint[data-tone='warning'] { color: var(--dsw-alias-state-warn-primary); }
.auraf-term-footer-hint[data-tone='error'] { color: var(--dsw-alias-state-error-primary); }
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
  border-color: var(--dsw-alias-border-l1);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
}
.auraf-term-quiet:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l2);
  background: var(--auraf-layer-hover);
  color: var(--dsw-alias-label-primary);
}
.auraf-term-send {
  min-width: 78px;
  background: var(--dsw-alias-button-primary-fill);
  color: var(--auraf-on-accent);
}
.auraf-term-send:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
.auraf-term-send:disabled {
  background: var(--dsw-alias-button-primary-dimmed);
  color: var(--auraf-ink-soft, var(--dsw-alias-label-secondary));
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

    const SETTINGS_CSS = `
.auraf-term-settings { max-width: 760px; padding: 4px 0 28px; color: var(--dsw-alias-label-primary); }
.auraf-term-settings * { box-sizing: border-box; }
.auraf-term-settings-head { margin: 0 0 16px; padding: 0 0 16px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.auraf-term-settings-kicker { margin-bottom: 6px; color: var(--dsw-alias-brand-primary); font-size: 10px; font-weight: 700; letter-spacing: .18em; }
.auraf-term-settings-title { margin: 0; font-size: 26px; line-height: 1.2; font-weight: 700; }
.auraf-term-settings-lede { margin: 8px 0 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.65; }
.auraf-term-settings-card { margin: 0 0 14px; padding: 18px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--auraf-r-card, 12px); background: var(--dsw-alias-bg-layer-1); }
.auraf-term-settings-row { display: flex; flex-direction: column; gap: 7px; margin: 0 0 16px; }
.auraf-term-settings-label { font-size: 13px; font-weight: 600; }
.auraf-term-settings-hint { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.65; }
.auraf-term-settings-select { width: min(100%, 460px); min-height: 38px; padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--auraf-r-control, 8px); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; }
.auraf-term-settings-select:focus-visible, .auraf-term-settings-button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.auraf-term-settings-select:disabled { opacity: .55; cursor: not-allowed; }
.auraf-term-settings-actions { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.auraf-term-settings-button { min-height: 36px; padding: 5px 15px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--auraf-r-control, 8px); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; }
.auraf-term-settings-button:hover:not(:disabled) { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.auraf-term-settings-button.primary { border-color: var(--dsw-alias-button-primary-fill); background: var(--dsw-alias-button-primary-fill); color: var(--auraf-on-accent, var(--dsw-alias-label-primary-inverted)); }
.auraf-term-settings-button:disabled { opacity: .48; cursor: not-allowed; }
.auraf-term-settings-status { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.65; }
.auraf-term-settings-alert { margin: 12px 0 0; padding: 11px 13px; border: 1px solid var(--dsw-alias-border-l1); border-left: 3px solid var(--dsw-alias-state-error-primary); border-radius: var(--auraf-r-control, 8px); background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.65; }
.auraf-term-settings-effective { margin: 0 0 14px; padding: 11px 13px; border: 1px dashed var(--dsw-alias-border-l2); border-radius: var(--auraf-r-control, 8px); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.65; }
.auraf-term-settings-effective strong { color: var(--dsw-alias-label-primary); font-weight: 600; }
.auraf-term-settings-failures { margin: 6px 0 0; padding-left: 18px; }
.auraf-term-settings-failures li { margin: 2px 0; }
@media (max-width: 520px) { .auraf-term-settings-card { padding: 14px; } .auraf-term-settings-title { font-size: 22px; } }
`

    function stageStateLabel(state, status) {
      if (state === 'done') return '已完成'
      if (state === 'active') return '进行中'
      if (state === 'error') return '未完成'
      return status === 'error' ? '未开始' : '等待'
    }

    function TerminologizeSettingsPage() {
      const [view, setView] = React.useState(null)
      const [loading, setLoading] = React.useState(true)
      const [saving, setSaving] = React.useState(false)
      const [error, setError] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [draft, setDraft] = React.useState({ modelKey: '', reasoningEffort: '' })
      const loadSequenceRef = React.useRef(0)

      async function load() {
        const sequence = ++loadSequenceRef.current
        setLoading(true)
        setError('')
        setNotice('')
        try {
          const next = await requestTermSettings()
          if (sequence !== loadSequenceRef.current) return
          setView(next)
          setDraft({
            modelKey: modelKeyFor(next.saved?.model),
            reasoningEffort: next.saved?.reasoningEffort ?? '',
          })
        } catch (loadError) {
          if (sequence === loadSequenceRef.current) setError(errorText(loadError))
        } finally {
          if (sequence === loadSequenceRef.current) setLoading(false)
        }
      }

      React.useEffect(() => {
        void load()
        return () => { loadSequenceRef.current += 1 }
      }, [])

      const groups = view?.groups ?? []
      const defaultRoute = view?.default?.provider && view?.default?.model
        ? { provider: view.default.provider, model: view.default.model }
        : null
      const savedKey = modelKeyFor(view?.saved?.model)
      const savedEffort = view?.saved?.reasoningEffort ?? ''
      const dirty = draft.modelKey !== savedKey || draft.reasoningEffort !== savedEffort
      const selectedRoute = draft.modelKey ? parseModelKey(draft.modelKey) : defaultRoute
      const selectedOption = findModelOption(groups, selectedRoute)
      const efforts = reasoningEffortsFor(groups, selectedRoute)
      const selectedMissing = Boolean(draft.modelKey) && !selectedOption
      const effortMissing = Boolean(draft.reasoningEffort) && !efforts.some((item) => item.id === draft.reasoningEffort)
      const defaultEffort = defaultRoute ? view?.default?.reasoningEffort : undefined
      const effectiveLabel = view?.effective?.provider && view?.effective?.model
        ? `${modelLabel(view.effective, groups)} · 推理强度 ${view.effective.reasoningEffort ?? '模型默认'}`
        : '尚未选择可用模型'

      function changeModel(event) {
        const modelKey = event.target.value
        const route = modelKey ? parseModelKey(modelKey) : defaultRoute
        const allowed = reasoningEffortsFor(groups, route)
        let reasoningEffort = draft.reasoningEffort
        if (!modelKey) reasoningEffort = ''
        else if (reasoningEffort && !allowed.some((item) => item.id === reasoningEffort)) reasoningEffort = ''
        setDraft({ modelKey, reasoningEffort })
        setNotice('')
        setError('')
      }

      function changeReasoningEffort(event) {
        setDraft((previous) => ({ ...previous, reasoningEffort: event.target.value }))
        setNotice('')
        setError('')
      }

      async function save(event) {
        event?.preventDefault?.()
        if (!view?.writable || saving || (!dirty && !view?.configError)) return
        setSaving(true)
        setError('')
        setNotice('')
        try {
          const result = await saveTermSettings({
            model: parseModelKey(draft.modelKey),
            reasoningEffort: draft.reasoningEffort || null,
          })
          setView((previous) => previous ? {
            ...previous,
            saved: result.saved,
            default: result.default ?? previous.default,
            effective: result.effective ?? null,
            configError: null,
          } : previous)
          setDraft({
            modelKey: modelKeyFor(result.saved?.model),
            reasoningEffort: result.saved?.reasoningEffort ?? '',
          })
          setNotice('已保存；后续术语化请求会使用这里的模型与推理强度。')
        } catch (saveError) {
          setError(errorText(saveError))
        } finally {
          setSaving(false)
        }
      }

      const modelOptions = [
        h('option', { key: 'default', value: '' },
          `跟随共享默认${defaultRoute ? ` · ${modelLabel(defaultRoute, groups)}` : '模型'}`),
      ]
      if (draft.modelKey && selectedMissing) {
        const missing = parseModelKey(draft.modelKey)
        modelOptions.push(h('option', {
          key: 'unavailable',
          value: draft.modelKey,
          disabled: true,
        }, `${missing ? `${missing.model} · ${missing.provider}` : draft.modelKey}（不可用）`))
      }
      for (const group of groups) {
        modelOptions.push(h('optgroup', { key: group.id, label: group.name || group.id },
          (group.models ?? []).map((model) => h('option', {
            key: `${group.id}/${model.id}`,
            value: modelKeyFor({ provider: group.id, model: model.id }),
          }, model.name || model.id))))
      }

      const effortOptions = [
        h('option', { key: 'default', value: '' },
          draft.modelKey
            ? '模型默认'
            : `跟随共享默认${defaultEffort ? ` · ${defaultEffort}` : ''}`),
      ]
      if (effortMissing) {
        effortOptions.push(h('option', {
          key: 'unavailable',
          value: draft.reasoningEffort,
          disabled: true,
        }, `${draft.reasoningEffort}（当前模型不可用）`))
      }
      for (const effort of efforts) {
        effortOptions.push(h('option', { key: effort.id, value: effort.id }, effort.name || effort.id))
      }

      return h('div', { className: 'auraf-term-settings', 'data-auraf-terminologize-settings': '' },
        h('style', { 'data-auraf-terminologize-settings-style': '' }, SETTINGS_CSS),
        h('header', { className: 'auraf-term-settings-head' },
          h('div', { className: 'auraf-term-settings-kicker' }, 'AURAFOLIO · TERMINOLOGIZE'),
          h('h1', { className: 'auraf-term-settings-title' }, '术语化'),
          h('p', { className: 'auraf-term-settings-lede' },
            '为「术语化」单独选择模型和推理强度。这里的设置不改变主对话、当前会话或新建会话的默认模型。')),
        loading && !view
          ? h('p', { className: 'auraf-term-settings-status', role: 'status' }, '正在读取术语化模型设置…')
          : !view
            ? h('div', null,
                h('p', { className: 'auraf-term-settings-alert', role: 'alert' }, error || '无法读取术语化模型设置'),
                h('div', { className: 'auraf-term-settings-actions' },
                  h('button', {
                    type: 'button',
                    className: 'auraf-term-settings-button',
                    onClick: () => { void load() },
                  }, '重试')))
            : h('form', { className: 'auraf-term-settings-card', onSubmit: save },
                h('div', { className: 'auraf-term-settings-effective' },
                  h('strong', null, '当前生效：'), effectiveLabel),
                view.failures?.length
                  ? h('div', { className: 'auraf-term-settings-alert', role: 'status' },
                      h('div', null, '部分提供方或模型的目录读取失败，下拉列表可能不完整：'),
                      h('ul', { className: 'auraf-term-settings-failures' },
                        view.failures.slice(0, 5).map((failure, index) => h('li', {
                          key: `${failure.provider}/${failure.model ?? ''}/${index}`,
                        }, `${failure.provider}${failure.model ? ` / ${failure.model}` : ''}：${failure.message}`))),
                      view.failures.length > 5
                        ? h('div', null, `另有 ${view.failures.length - 5} 项未显示`)
                        : null)
                  : null,
                view.configError
                  ? h('p', { className: 'auraf-term-settings-alert', role: 'alert' },
                      `已保存的术语化模型配置无效：${view.configError}。重新保存会清除无效字段。`)
                  : null,
                h('div', { className: 'auraf-term-settings-row' },
                  h('label', { className: 'auraf-term-settings-label', htmlFor: 'auraf-term-settings-model' }, '术语化模型'),
                  h('span', { className: 'auraf-term-settings-hint' },
                    '选择「跟随共享默认」时，术语化继续使用 DSH 的共享默认模型。模型列表来自本机当前可用的提供方目录。'),
                  h('select', {
                    id: 'auraf-term-settings-model',
                    className: 'auraf-term-settings-select',
                    'data-auraf-terminologize-model': '',
                    value: draft.modelKey,
                    disabled: saving || !view.writable,
                    onChange: changeModel,
                  }, modelOptions)),
                h('div', { className: 'auraf-term-settings-row' },
                  h('label', { className: 'auraf-term-settings-label', htmlFor: 'auraf-term-settings-reasoning' }, '推理强度'),
                  h('span', { className: 'auraf-term-settings-hint' },
                    draft.modelKey
                      ? '只作用于术语化。选择「模型默认」时使用该模型提供方的默认强度。'
                      : '未单独指定时跟随共享默认模型的推理强度；也可以只覆盖术语化的推理强度。'),
                  h('select', {
                    id: 'auraf-term-settings-reasoning',
                    className: 'auraf-term-settings-select',
                    'data-auraf-terminologize-reasoning': '',
                    value: draft.reasoningEffort,
                    disabled: saving || !view.writable || (draft.modelKey && efforts.length === 0),
                    onChange: changeReasoningEffort,
                  }, effortOptions)),
                view.writable
                  ? null
                  : h('p', { className: 'auraf-term-settings-status' },
                      '当前环境没有可用的配置编辑器，只能查看术语化模型设置。'),
                h('div', { className: 'auraf-term-settings-actions' },
                  h('button', {
                    type: 'submit',
                    className: 'auraf-term-settings-button primary',
                    disabled: saving || !view.writable || (!dirty && !view.configError),
                    'data-auraf-terminologize-save': '',
                  }, saving ? '正在保存…' : '保存'),
                  notice
                    ? h('p', { className: 'auraf-term-settings-status', role: 'status' }, notice)
                    : null),
                error
                  ? h('p', { className: 'auraf-term-settings-alert', role: 'alert' }, error)
                  : null))
    }

    function TerminologizeControl(props) {
      const {
        useInput,
        inputActions,
        sessionId,
        resolveDraftAttachments,
        serializeDraftAttachments,
        fileUploads,
      } = props
      const input = useInput((state) => state)
      const uploads = React.useSyncExternalStore(
        fileUploads?.subscribe ?? subscribeNoUploads,
        fileUploads?.getSnapshot ?? getNoUploads,
        fileUploads?.getSnapshot ?? getNoUploads,
      )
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

      function resolvedAttachments(currentInput) {
        const ids = currentInput?.attachmentIds ?? []
        if (!ids.length || typeof resolveDraftAttachments !== 'function') return []
        return resolveDraftAttachments(ids)
      }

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

      async function runFlow(attempt, text, attachmentIds) {
        try {
          const images = await serializeImages(serializeDraftAttachments, attachmentIds)
          if (runRef.current !== attempt || attempt.controller.signal.aborted) return
          const finalText = await requestTerminologize(
            text,
            images,
            attempt.controller.signal,
            (stage) => {
              if (runRef.current !== attempt) return
              setDialog((current) => current && current.id === attempt.id && current.status === 'working'
                ? { ...current, stage }
                : current)
            },
            attempt.sessionId,
            (history) => {
              if (runRef.current !== attempt) return
              setDialog((current) => current && current.id === attempt.id && current.status === 'working'
                ? { ...current, history }
                : current)
            },
          )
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
        const attempt = { id: snapshot.id, sessionId: snapshot.sessionId, controller: new AbortController() }
        runRef.current = attempt
        setDialog({
          ...snapshot,
          status: 'working',
          stage: 'reframe',
          history: null,
          result: '',
          edited: '',
          error: '',
          sendError: '',
        })
        void runFlow(attempt, snapshot.originalDraft, snapshot.originalAttachmentIds)
      }

      function openFlow() {
        if (dialogRef.current) return
        const currentInput = inputRef.current
        const attachments = resolvedAttachments(currentInput)
        if (!sessionRef.current || inputEligibility(currentInput, attachments)) return
        sendingRef.current = false
        startAttempt({
          id: ++sequenceRef.current,
          sessionId: sessionRef.current,
          originalDraft: currentInput.draft,
          originalDraftRev: currentInput.draftRev,
          originalAttachmentIds: [...(currentInput.attachmentIds ?? [])],
        })
      }

      function retryFlow() {
        const current = dialogRef.current
        if (!current || !snapshotIsCurrent(current, inputRef.current, sessionRef.current, resolvedAttachments(inputRef.current))) return
        startAttempt({
          id: ++sequenceRef.current,
          sessionId: current.sessionId,
          originalDraft: current.originalDraft,
          originalDraftRev: current.originalDraftRev,
          originalAttachmentIds: [...current.originalAttachmentIds],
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
        const currentInput = inputRef.current
        const attachments = resolvedAttachments(currentInput)
        if (!snapshotIsCurrent(current, currentInput, sessionRef.current, attachments)) return
        if (imageUploadIssue(currentInput, attachments, fileUploads?.getSnapshot?.() ?? EMPTY_UPLOADS)) return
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
        if (snapshotIsCurrent(current, input, sessionId, resolvedAttachments(input))) return
        abortRun()
        setDialog((previous) => previous && previous.id === current.id
          ? { ...previous, status: 'error', error: '输入框中的草稿、图片或会话已变化，本次术语化已取消；当前草稿和图片未被改写，也未发送。' }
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

      const currentAttachments = resolvedAttachments(input)
      const reason = dialog ? '术语化弹窗已打开' : !sessionId ? '当前会话尚未就绪' : inputEligibility(input, currentAttachments)
      const canOpen = !reason
      const snapshotOkay = !dialog || snapshotIsCurrent(dialog, input, sessionId, currentAttachments)
      const uploadIssue = imageUploadIssue(input, currentAttachments, uploads)
      const canSend = Boolean(dialog)
        && dialog.status === 'done'
        && Boolean(dialog.edited.trim())
        && snapshotOkay
        && !uploadIssue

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
        : dialog.status === 'done'
          ? canSend
            ? '术语化完成。最终稿可以编辑，右下角的发送按钮已可用。'
            : uploadIssue
              ? '术语化完成。最终稿可以编辑；图片上传尚未就绪，暂时不能发送。'
              : '术语化完成。最终稿可以编辑；当前暂时不能发送，原因见底部提示。'
          : ''
      const stale = !snapshotOkay
      let hint = ''
      let hintTone = ''
      if (dialog.status === 'working') {
        hint = '关闭弹窗会取消本次生成，原稿不会被修改。'
      } else if (dialog.status === 'error') {
        hint = stale ? '草稿、图片或会话已变化，请关闭弹窗后重新开始。' : '本次没有改写或发送；可以重试。'
        if (stale) hintTone = 'warning'
      } else if (stale) {
        hint = '当前输入框的草稿、图片或会话已变化，不能发送这份结果；可以复制文本后关闭弹窗。'
        hintTone = 'warning'
      } else if (!dialog.edited.trim()) {
        hint = '最终稿不能为空。'
        hintTone = 'warning'
      } else if (uploadIssue) {
        hint = uploadIssue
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
      const imageCount = dialog.originalAttachmentIds?.length ?? 0
      const imageNote = imageCount > 0
        ? h('p', {
            className: 'auraf-term-attachments',
            'data-auraf-terminologize-images': imageCount,
          }, `本次会连同 ${imageCount} 张图片一起理解；最终只改写文字，发送时原图片仍保留。`)
        : null
      const historyNoteText = historySummary(dialog.history)
      const historyNote = historyNoteText
        ? h('p', {
            className: 'auraf-term-attachments',
            role: 'status',
            'data-auraf-terminologize-history': dialog.history.messages,
            'data-auraf-terminologize-history-images': dialog.history.images,
            'data-auraf-terminologize-history-summary': dialog.history.summary ?? 0,
            'data-auraf-terminologize-history-omitted': dialog.history.omittedImages ?? 0,
          }, historyNoteText)
        : null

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
          stale ? h('div', { className: 'auraf-term-notice', role: 'status' }, '当前输入框的草稿、图片或会话已变化。为免覆盖新草稿，发送已停用；你仍可复制结果。') : null,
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
          title: canSend
            ? '发送到当前会话（Enter）'
            : dialog.status === 'working'
              ? '术语化完成后才可发送'
              : stale
                ? '原稿已变化，不能发送'
                : !dialog.edited.trim()
                  ? '请先输入结果'
                  : uploadIssue || '暂时不能发送',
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
          h('div', { className: 'auraf-term-body' }, steps, imageNote, historyNote, bodyContent),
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
      const conversation = ctx.conversation || (typeof ctx.get === 'function' ? ctx.get('conversation') : undefined)
      const liveUploads = conversation?.fileUploads
      const uploadStore = liveUploads
        && typeof liveUploads.subscribe === 'function'
        && typeof liveUploads.getSnapshot === 'function'
        ? {
            subscribe: (listener) => liveUploads.subscribe(listener),
            getSnapshot: () => liveUploads.getSnapshot(),
          }
        : undefined
      const attachmentApi = () => ({
        resolveDraftAttachments: (ids) => (
          conversation && typeof conversation.resolveDraftAttachments === 'function'
            ? conversation.resolveDraftAttachments(ids)
            : []
        ),
        serializeDraftAttachments: (ids) => {
          if (!conversation || typeof conversation.serializeDraftAttachments !== 'function') {
            return Promise.reject(new Error('当前环境无法读取图片附件'))
          }
          return conversation.serializeDraftAttachments(ids)
        },
        fileUploads: uploadStore,
      })
      ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
        name: 'conversation.input.left',
        id: 'auraf-terminologize',
        order: -5,
        inject: attachmentApi,
      }, TerminologizeControl))
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'aurafolio-terminologize',
        order: 42,
        label: () => '术语化',
      }, TerminologizeSettingsPage))
    }

    return {
      inject: ['slots', 'conversation'],
      apply,
      __test: {
        attachmentEligibility,
        classifySendKey,
        consumeProgress,
        imageUploadIssue,
        inputEligibility,
        findModelOption,
        modelKeyFor,
        modelLabel,
        parseModelKey,
        reasoningEffortsFor,
        historySummary,
        requestTerminologize,
        requestTermSettings,
        saveTermSettings,
        serializeImages,
        snapshotIsCurrent,
        stagesFor,
        TerminologizeSettingsPage,
      },
    }
  },
})
