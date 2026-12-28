// Relevant prior conversation for the terminology flow. Session history is
// read-only context: it is selected in the Host and always wrapped in random
// input boundaries before it reaches either model stage.

export const HISTORY_LIMITS = Object.freeze({
  maxTurns: 6,
  recentTurns: 2,
  maxChars: 12000,
  maxMessageChars: 2000,
  maxSummaryChars: 4000,
  maxImages: 4,
})

const TURN_OVERHEAD = 96
const SUMMARY_OVERHEAD = 64
const ORDER_NOTE_OVERHEAD = 180
const IMAGE_NOTE_OVERHEAD = 220
const MIN_OLDER_TURN_SCORE = 3
const RELEVANT_BUDGET_SHARE = 0.6
const SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' })
const CJK_CHAR = /^[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]$/u
const REMINDER_BLOCK = /^<system-reminder(?:\s[^>]*)?>[\s\S]*<\/system-reminder>$/i
const COMPACT_CHECKPOINT_KIND = 'compact-checkpoint'

// DSH's compaction-basic treats these user-role sources as dialogue input.
// Keep the same set so answers to questions, IM, agent, schedule and goal
// prompts survive while context injections remain excluded.
const DIALOGUE_SOURCE_KINDS = new Set([
  'user', 'user-question-reply', 'im', 'agent-message', 'team-message', 'goal', 'schedule', 'webhook',
])
// Non-dialogue user messages are normally injected notices/tool context inside
// a turn and must stay transparent. Only sources known to start a fresh
// autonomous turn end the previous turn.
const NON_DIALOGUE_TURN_KINDS = new Set(['session-auto-resume'])

const STOP_CHARS = new Set('的了是在我你他她它们这那个一不也就都而及与和或把被给对从到上下中里有没很还又再更最吗呢吧啊呀哪谁么之其为以于者所能会可要让请用去来说做看想时后前已经只但因如该此些种样等您咱大小多少好新旧每各本您'.split(''))
const STOP_TERMS_ZH = new Set([
  '这个', '那个', '一个', '一些', '我们', '你们', '他们', '她们', '它们', '因为', '所以', '但是', '然而',
  '如果', '那么', '然后', '已经', '正在', '可以', '能够', '需要', '没有', '不是', '不能', '就是', '还是',
  '或者', '以及', '关于', '对于', '为了', '通过', '进行', '目前', '现在', '当前', '本次', '这次', '什么',
  '怎么', '如何', '哪些', '哪个', '是否', '有没有', '一下', '一点', '相关', '有关', '内容', '问题', '功能',
  '支持', '实现', '部分', '用户', '时候', '之后', '之前', '应该', '应当', '可能', '希望', '觉得', '认为',
  '知道', '看到', '一样', '这样', '那样', '为什么', '是不是', '能否', '而且', '并且', '不过', '虽然', '尽管',
  '无论', '只要', '只有', '还有', '有些', '所有', '这种', '那种', '这里', '那里',
])
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'you', 'that', 'this', 'with', 'from', 'are', 'was', 'were', 'have', 'has', 'had',
  'not', 'but', 'can', 'will', 'just', 'into', 'onto', 'about', 'please', 'should', 'would', 'could', 'then',
  'than', 'there', 'their', 'what', 'when', 'where', 'which', 'while', 'your', 'our', 'its', 'it', 'to', 'of',
  'in', 'on', 'at', 'by', 'an', 'as', 'is', 'be', 'or', 'if', 'we', 'he', 'she', 'they', 'them', 'me', 'my',
  'use', 'make', 'get', 'need', 'work', 'want', 'like', 'good', 'new', 'now', 'one', 'two', 'also', 'how',
  'why', 'who', 'all', 'any', 'some', 'more', 'most', 'very', 'much', 'many', 'being', 'been', 'does', 'did',
  'doing', 'done', 'these', 'those', 'here', 'after', 'before', 'over', 'under', 'between', 'through',
  'during', 'without', 'within', 'again', 'further', 'once', 'only', 'same', 'such', 'other', 'each', 'few',
  'both', 'own', 'off', 'out', 'up', 'down', 'time', 'thing', 'things', 'way', 'still', 'even', 'too', 'yes',
  'no', 'let',
])

function textBlocks(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const parts = []
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text.trim())
    }
  }
  return parts.join('\n')
}

function recentMessagesFrom(text, preferLast = false) {
  if (typeof text !== 'string' || !text) return ''
  const openTag = '<recent-messages>'
  const closeTag = '</recent-messages>'
  const openAt = preferLast ? text.lastIndexOf(openTag) : text.indexOf(openTag)
  if (openAt < 0) return ''
  const closeAt = preferLast
    ? text.lastIndexOf(closeTag)
    : text.indexOf(closeTag, openAt + openTag.length)
  if (closeAt <= openAt) return ''
  return text.slice(openAt + openTag.length, closeAt).trim()
}

function composeCheckpointText(summary, recent) {
  const parts = []
  if (summary) parts.push(summary)
  if (recent) parts.push(`（压缩记录中保留的较早对话）\n${recent}`)
  return parts.join('\n\n')
}

function checkpointSummaryText(message) {
  const blocks = (Array.isArray(message?.content) ? message.content : [])
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
  if (blocks.length === 0) return ''
  const openTag = '<compacted-summary>'
  const closeTag = '</compacted-summary>'
  const openIndex = blocks.findIndex((text) => text.trimEnd().endsWith(openTag))
  let closeIndex = -1
  if (openIndex >= 0) {
    closeIndex = blocks.findIndex((text, index) => index > openIndex && text.trimStart().startsWith(closeTag))
    if (closeIndex < 0) {
      closeIndex = blocks.findIndex((text, index) => index > openIndex && text.includes(closeTag))
    }
  }
  if (openIndex >= 0 && closeIndex > openIndex) {
    const openBlock = blocks[openIndex]
    const openAt = openBlock.lastIndexOf(openTag)
    const beforeOpen = openBlock.slice(0, openAt)
    const closeBlock = blocks[closeIndex]
    const closeAt = closeBlock.indexOf(closeTag)
    const parts = []
    const afterOpen = openBlock.slice(openAt + openTag.length).trim()
    if (afterOpen) parts.push(afterOpen)
    for (let index = openIndex + 1; index < closeIndex; index += 1) parts.push(blocks[index])
    const beforeClose = closeBlock.slice(0, closeAt).trim()
    if (beforeClose) parts.push(beforeClose)
    const summary = parts.join('\n').trim()
    const afterClose = closeBlock.slice(closeAt + closeTag.length)
    let recent = recentMessagesFrom(afterClose)
    if (!recent) {
      // quoteBeforeSummary puts the quoted dialogue before the summary. The
      // recent-messages note itself mentions the literal tag, so prefer the
      // last opening tag in the head when looking for that quoted block.
      const head = [...blocks.slice(0, openIndex), beforeOpen].join('\n')
      recent = recentMessagesFrom(head, true)
    }
    return composeCheckpointText(summary, recent)
  }
  const raw = blocks.join('\n').trim()
  if (!raw) return ''
  const openAt = raw.lastIndexOf(openTag)
  const closeAt = openAt >= 0 ? raw.indexOf(closeTag, openAt + openTag.length) : -1
  if (openAt < 0 || closeAt <= openAt) return raw
  const summary = raw.slice(openAt + openTag.length, closeAt).trim()
  const beforeOpen = raw.slice(0, openAt)
  const afterClose = raw.slice(closeAt + closeTag.length)
  const recent = recentMessagesFrom(afterClose) || recentMessagesFrom(beforeOpen, true)
  return composeCheckpointText(summary, recent)
}

function userTextBlocks(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const parts = []
  for (const block of content) {
    if (block?.type !== 'text' || typeof block.text !== 'string') continue
    const text = block.text.trim()
    if (!text || REMINDER_BLOCK.test(text)) continue
    parts.push(text)
  }
  return parts.join('\n')
}

function imageBlocks(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const refs = []
  for (const block of content) {
    if (block?.type === 'image' && block.offloaded !== true && block.attachment && typeof block.attachment === 'object') {
      refs.push(block.attachment)
    }
  }
  return refs
}

/**
 * Fold a live session's derived messages into user/assistant turns. System,
 * developer, tool and reasoning content are deliberately excluded: history is
 * background for the user's draft, not an extra instruction or tool transcript.
 */
export function collectHistoryTurns(messages) {
  const turns = []
  let current = null
  let afterCheckpoint = false
  let checkpointAssistant = null
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.role === 'user') {
      const sourceKind = message.source?.kind
      if (sourceKind === COMPACT_CHECKPOINT_KIND) {
        // A compaction checkpoint replaces the earlier surface. Keep only the
        // latest checkpoint as a clearly labelled background summary, never as
        // a human turn or as a new instruction.
        current = null
        afterCheckpoint = true
        checkpointAssistant = null
        turns.length = 0
        const summaryText = checkpointSummaryText(message)
        if (summaryText) {
          turns.push({ kind: 'summary', summaryText, userText: '', assistantText: '', images: [] })
        }
        continue
      }
      const dialogue = sourceKind === undefined || DIALOGUE_SOURCE_KINDS.has(sourceKind)
      if (!dialogue) {
        if (NON_DIALOGUE_TURN_KINDS.has(sourceKind)) {
          current = null
          afterCheckpoint = false
        }
        continue
      }
      afterCheckpoint = false
      checkpointAssistant = null
      const userText = userTextBlocks(message)
      const images = imageBlocks(message)
      // A dialogue prompt with only files/offloaded images still starts a
      // new turn; its assistant answer must not replace the previous answer.
      current = {
        userText,
        images,
        assistantText: '',
      }
      turns.push(current)
    } else if (message?.role === 'assistant') {
      const text = textBlocks(message)
      if (current) {
        // Keep the turn's final assistant text, not intermediate tool-step chatter.
        if (text) current.assistantText = text
      } else if (afterCheckpoint && text) {
        // An open-turn auto-compaction can replace the earlier part of the
        // current turn while keeping its unread tool steps. The assistant's
        // final reply then follows the checkpoint without a new user message.
        if (!checkpointAssistant) {
          checkpointAssistant = { postCheckpoint: true, userText: '', images: [], assistantText: '' }
          turns.push(checkpointAssistant)
        }
        checkpointAssistant.assistantText = text
      }
    }
  }
  return turns.filter((turn) => turn.kind === 'summary'
    || turn.userText
    || turn.assistantText
    || turn.images.length > 0)
}

function tokensFor(text) {
  const normalized = String(text ?? '').normalize('NFKC').toLowerCase()
  const tokens = new Map()
  for (const part of SEGMENTER.segment(normalized)) {
    if (!part.isWordLike) continue
    const word = part.segment
    if (CJK_CHAR.test(word)) {
      if (!STOP_CHARS.has(word)) tokens.set(`w:${word}`, 1)
      continue
    }
    if (word.length < 2 || STOP_WORDS.has(word) || STOP_TERMS_ZH.has(word)) continue
    tokens.set(`w:${word}`, 2)
  }
  return tokens
}

/**
 * Choose prior turns worth showing to the terminology stages: the newest few
 * turns are kept when they fit, older turns need a shared meaningful term and
 * get a reserved share of the budget so long recent chatter cannot starve them,
 * and a code-point budget bounds the total. Returned turns stay in chronological
 * order. A compaction summary is always kept as a separate background item.
 */
export function selectRelevantHistory(messages, draft, options = {}) {
  const maxTurns = options.maxTurns ?? HISTORY_LIMITS.maxTurns
  const recentTurns = Math.max(0, options.recentTurns ?? HISTORY_LIMITS.recentTurns)
  const maxChars = options.maxChars ?? HISTORY_LIMITS.maxChars
  const maxMessageChars = options.maxMessageChars ?? HISTORY_LIMITS.maxMessageChars
  const maxSummaryChars = options.maxSummaryChars ?? HISTORY_LIMITS.maxSummaryChars
  if (!(maxTurns > 0) || !(maxChars > 0)) return []
  const turns = collectHistoryTurns(messages)
  if (turns.length === 0) return []

  const summary = turns.find((turn) => turn.kind === 'summary')
  const dialogue = []
  turns.forEach((turn, index) => {
    if (turn.kind !== 'summary') dialogue.push({ turn, index })
  })
  let usedChars = 0
  let selectedSummary = null
  if (summary) {
    const text = clipText(summary.summaryText, Math.max(0, Math.min(maxSummaryChars, maxChars - SUMMARY_OVERHEAD)))
    if (text) {
      selectedSummary = { ...summary, summaryText: text, reason: 'summary', index: 0 }
      usedChars += codePointLength(text) + SUMMARY_OVERHEAD
    }
  }
  if (dialogue.length === 0) return selectedSummary ? [selectedSummary] : []

  const draftTokens = tokensFor(draft)
  const turnTokens = dialogue.map(({ turn }) => tokensFor(`${turn.userText}\n${turn.assistantText}`))
  const frequency = new Map()
  for (const tokens of turnTokens) {
    for (const token of tokens.keys()) frequency.set(token, (frequency.get(token) ?? 0) + 1)
  }
  const scores = turnTokens.map((tokens) => {
    let score = 0
    for (const [token, weight] of draftTokens) {
      if (!tokens.has(token)) continue
      const idf = Math.log((dialogue.length + 1) / ((frequency.get(token) ?? 1) + 1)) + 1
      score += weight * idf
    }
    return score
  })

  const recentStart = Math.max(0, dialogue.length - recentTurns)
  const recentCandidates = []
  for (let index = dialogue.length - 1; index >= recentStart; index -= 1) recentCandidates.push(index)
  const olderCandidates = []
  for (let index = 0; index < recentStart; index += 1) {
    if (scores[index] >= MIN_OLDER_TURN_SCORE) olderCandidates.push(index)
  }
  olderCandidates.sort((left, right) => scores[right] - scores[left] || right - left)
  const costs = dialogue.map(({ turn }) => dialogueTurnCost(turn, maxMessageChars))
  const reserveOrderNote = dialogue.some(({ turn }) => (turn.images?.length ?? 0) > 0) ? ORDER_NOTE_OVERHEAD : 0
  const available = maxChars - usedChars - reserveOrderNote
  if (!(available > 0)) return selectedSummary ? [selectedSummary] : []
  const chosen = new Set()
  const reasons = new Map()
  let usedDialogue = 0
  const take = (position, reason) => {
    if (chosen.has(position) || chosen.size >= maxTurns) return false
    if (usedDialogue + costs[position] > available) return false
    chosen.add(position)
    reasons.set(position, reason)
    usedDialogue += costs[position]
    return true
  }

  // Reserve part of the budget for older turns that actually match the draft.
  // Without this, two very long recent turns can consume the whole window and
  // silently drop an older decision that the draft explicitly refers to.
  const olderReserve = recentCandidates.length > 0
    ? Math.min(available, Math.floor(available * RELEVANT_BUDGET_SHARE))
    : available
  const olderTurnCap = Math.max(0, maxTurns - recentCandidates.length)
  let olderUsed = 0
  for (const position of olderCandidates) {
    if (chosen.size >= olderTurnCap) break
    if (olderUsed + costs[position] > olderReserve) continue
    if (take(position, 'relevant')) olderUsed += costs[position]
  }
  for (const position of recentCandidates) {
    take(position, 'recent')
  }
  for (const position of olderCandidates) {
    if (chosen.has(position)) continue
    take(position, 'relevant')
  }
  const selectedDialogue = [...chosen]
    .sort((left, right) => dialogue[left].index - dialogue[right].index)
    .map((position) => ({
      ...dialogue[position].turn,
      index: dialogue[position].index,
      reason: reasons.get(position),
    }))
  return selectedSummary ? [selectedSummary, ...selectedDialogue] : selectedDialogue
}

function codePointLength(value) {
  return Array.from(String(value ?? '')).length
}

function clipText(value, limit) {
  const text = String(value ?? '').trim()
  if (!text || !(limit > 0)) return ''
  const chars = Array.from(text)
  if (chars.length <= limit) return text
  if (limit === 1) return '…'
  if (limit <= 16) return `${chars.slice(0, limit - 1).join('')}…`
  const keep = limit - 1
  const head = Math.ceil(keep * 0.65)
  const tail = keep - head
  return `${chars.slice(0, head).join('')}…${tail > 0 ? chars.slice(-tail).join('') : ''}`
}

function dialogueTurnCost(turn, maxMessageChars) {
  return codePointLength(clipText(turn.userText, maxMessageChars))
    + codePointLength(clipText(turn.assistantText, maxMessageChars))
    + TURN_OVERHEAD
    + ((turn.images?.length ?? 0) > 0 ? IMAGE_NOTE_OVERHEAD : 0)
}

function omissionReasonText(reason) {
  if (reason === 'model') return '当前术语化模型不支持或未确认支持图片'
  if (reason === 'provider') return '当前模型或提供方的图片限制'
  if (reason === 'budget') return '本次图片预算'
  return '当前环境的图片限制'
}

/**
 * Render selected summaries/turns as a bounded, clearly labelled transcript and
 * apply the image budget. The final text is capped in Unicode code points,
 * including labels, order notes and image notes. Current draft images always
 * occupy the first positions; historical images follow in chronological order.
 */
export function formatHistoryContext(turns, options = {}) {
  const maxChars = options.maxChars ?? HISTORY_LIMITS.maxChars
  const maxMessageChars = options.maxMessageChars ?? HISTORY_LIMITS.maxMessageChars
  const maxSummaryChars = options.maxSummaryChars ?? HISTORY_LIMITS.maxSummaryChars
  const currentImageCount = Math.max(0, options.currentImageCount ?? 0)
  const currentImageBytes = Math.max(0, options.currentImageBytes ?? 0)
  const maxImagesPerMessage = options.maxImagesPerMessage ?? Infinity
  const maxMessageImageBytes = options.maxMessageImageBytes ?? Infinity
  const maxImages = Math.max(0, options.maxImages ?? HISTORY_LIMITS.maxImages)
  const includeHistoryImages = options.includeHistoryImages !== false
  const requestedOmission = options.imageOmission
  const imageLimit = Math.max(0, Math.min(maxImages, maxImagesPerMessage - currentImageCount))
  let remainingBytes = Number.isFinite(maxMessageImageBytes)
    ? maxMessageImageBytes - currentImageBytes
    : Infinity

  let usedImages = 0
  const sections = []
  let omittedImageCount = 0
  let budgetOmissionSeen = false
  let ordinal = 0

  for (const turn of (Array.isArray(turns) ? turns : [])) {
    if (turn?.kind === 'summary') {
      const summaryText = clipText(turn.summaryText, Math.max(0, Math.min(maxSummaryChars, maxChars - SUMMARY_OVERHEAD)))
      if (!summaryText) continue
      sections.push({
        kind: 'summary',
        text: [`[较早会话摘要 · 自动压缩]`, summaryText].join('\n'),
        images: [],
        messages: 0,
        summaries: 1,
      })
      continue
    }
    if (turn?.postCheckpoint) {
      const assistantText = clipText(turn.assistantText, maxMessageChars)
      if (!assistantText) continue
      sections.push({
        kind: 'dialogue',
        text: ['[检查点后的助手回复]', assistantText].join('\n'),
        images: [],
        messages: 1,
        summaries: 0,
      })
      continue
    }
    ordinal += 1
    const turnImages = Array.isArray(turn?.images) ? turn.images : []
    const included = []
    let omitted = 0
    if (includeHistoryImages) {
      for (const ref of turnImages) {
        const bytes = typeof ref?.bytes === 'number' && Number.isFinite(ref.bytes) ? ref.bytes : 0
        if (usedImages < imageLimit && bytes <= remainingBytes) {
          included.push(ref)
          usedImages += 1
          remainingBytes -= bytes
        } else {
          omitted += 1
          omittedImageCount += 1
          budgetOmissionSeen = true
        }
      }
    } else {
      omitted = turnImages.length
      omittedImageCount += omitted
    }

    const userText = clipText(turn.userText, maxMessageChars)
    const assistantText = clipText(turn.assistantText, maxMessageChars)
    const lines = [`[历史 ${ordinal} · 用户]`]
    if (userText) lines.push(userText)
    else if (included.length === 0 && omitted === 0) lines.push('（这条用户消息没有可显示的文字或图片）')
    if (included.length > 0) {
      const startIndex = currentImageCount + usedImages - included.length + 1
      const endIndex = currentImageCount + usedImages
      const span = included.length === 1 ? `第 ${startIndex} 张` : `第 ${startIndex}–${endIndex} 张`
      lines.push(`（附带 ${included.length} 张历史图片：对应本次输入图片顺序的${span}${omitted > 0 ? `；另有 ${omitted} 张未附带` : ''}）`)
    } else if (omitted > 0) {
      lines.push(includeHistoryImages
        ? `（此条用户消息的 ${omitted} 张历史图片因图片预算未附带）`
        : `（此条用户消息含 ${omitted} 张历史图片；因${omissionReasonText(requestedOmission)}未附带）`)
    }
    let messages = 1
    if (assistantText) {
      lines.push('', `[历史 ${ordinal} · 助手]`, assistantText)
      messages += 1
    }
    sections.push({ kind: 'dialogue', text: lines.join('\n'), images: included, messages, summaries: 0 })
  }

  const compose = (entries) => {
    const imageCount = entries.reduce((total, entry) => total + entry.images.length, 0)
    const order = imageCount > 0
      ? [
          currentImageCount > 0
            ? `图片顺序：前 ${currentImageCount} 张是当前草稿的图片；其后 ${imageCount} 张是下列历史摘录附带的图片，按历史从早到晚排列。`
            : `图片顺序：下列历史摘录附带的 ${imageCount} 张图片从第 1 张起按历史从早到晚排列。`,
          '历史中只有未被上下文压缩省略且未超出本次图片预算的图片会被附带。',
          '',
        ].join('\n')
      : ''
    return order + entries.map((entry) => entry.text).join('\n\n')
  }

  let active = sections.slice()
  while (active.length > 0 && codePointLength(compose(active)) > maxChars) {
    let dropIndex = -1
    for (let index = active.length - 1; index >= 0; index -= 1) {
      if (active[index].kind === 'dialogue') {
        dropIndex = index
        break
      }
    }
    if (dropIndex < 0) dropIndex = active.length - 1
    const [dropped] = active.splice(dropIndex, 1)
    if (dropped.images.length > 0) {
      omittedImageCount += dropped.images.length
      budgetOmissionSeen = true
    }
  }
  let text = compose(active)
  if (codePointLength(text) > maxChars) text = Array.from(text).slice(0, maxChars).join('')
  const images = active.flatMap((entry) => entry.images)
  const imageOmission = omittedImageCount > 0
    ? includeHistoryImages
      ? (budgetOmissionSeen ? 'budget' : requestedOmission)
      : (requestedOmission ?? 'model')
    : undefined

  return {
    text,
    images: images.map((ref) => ({ type: 'image', attachment: ref })),
    messageCount: active.reduce((total, entry) => total + entry.messages, 0),
    summaryCount: active.reduce((total, entry) => total + entry.summaries, 0),
    imageCount: images.length,
    omittedImageCount,
    ...(imageOmission ? { imageOmission } : {}),
  }
}
