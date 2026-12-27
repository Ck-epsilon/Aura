// Relevant prior conversation for the terminology flow. Session history is
// read-only context: it is selected in the Host and always wrapped in random
// input boundaries before it reaches either model stage.

export const HISTORY_LIMITS = Object.freeze({
  maxTurns: 6,
  recentTurns: 2,
  maxChars: 12000,
  maxMessageChars: 2000,
  maxImages: 4,
})

const TURN_OVERHEAD = 96
const IMAGE_NOTE_OVERHEAD = 220
const MIN_OLDER_TURN_SCORE = 3
const SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' })
const CJK_CHAR = /^[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]$/u
const REMINDER_BLOCK = /^<system-reminder(?:\s[^>]*)?>[\s\S]*<\/system-reminder>$/i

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
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.role === 'user') {
      const sourceKind = message.source?.kind
      const dialogue = sourceKind === undefined || DIALOGUE_SOURCE_KINDS.has(sourceKind)
      if (!dialogue) {
        if (NON_DIALOGUE_TURN_KINDS.has(sourceKind)) current = null
        continue
      }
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
    } else if (message?.role === 'assistant' && current) {
      const text = textBlocks(message)
      // Keep the turn's final assistant text, not intermediate tool-step chatter.
      if (text) current.assistantText = text
    }
  }
  return turns.filter((turn) => turn.userText || turn.assistantText || turn.images.length > 0)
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
 * turns are always kept, older turns need a shared meaningful term, and a
 * character budget bounds the total. Returned turns stay in chronological order.
 */
export function selectRelevantHistory(messages, draft, options = {}) {
  const maxTurns = options.maxTurns ?? HISTORY_LIMITS.maxTurns
  const recentTurns = Math.max(0, options.recentTurns ?? HISTORY_LIMITS.recentTurns)
  const maxChars = options.maxChars ?? HISTORY_LIMITS.maxChars
  const maxMessageChars = options.maxMessageChars ?? HISTORY_LIMITS.maxMessageChars
  if (!(maxTurns > 0) || !(maxChars > 0)) return []
  const turns = collectHistoryTurns(messages)
  if (turns.length === 0) return []

  const draftTokens = tokensFor(draft)
  const turnTokens = turns.map((turn) => tokensFor(`${turn.userText}\n${turn.assistantText}`))
  const frequency = new Map()
  for (const tokens of turnTokens) {
    for (const token of tokens.keys()) frequency.set(token, (frequency.get(token) ?? 0) + 1)
  }
  const scores = turnTokens.map((tokens) => {
    let score = 0
    for (const [token, weight] of draftTokens) {
      if (!tokens.has(token)) continue
      const idf = Math.log((turns.length + 1) / ((frequency.get(token) ?? 1) + 1)) + 1
      score += weight * idf
    }
    return score
  })

  const recentStart = Math.max(0, turns.length - recentTurns)
  const priorities = []
  for (let index = turns.length - 1; index >= recentStart; index -= 1) priorities.push(index)
  const older = []
  for (let index = 0; index < recentStart; index += 1) {
    if (scores[index] >= MIN_OLDER_TURN_SCORE) older.push(index)
  }
  older.sort((left, right) => scores[right] - scores[left] || right - left)
  priorities.push(...older)

  const chosen = new Set()
  let usedChars = 0
  for (const index of priorities) {
    if (chosen.size >= maxTurns) break
    const turn = turns[index]
    const cost = Math.min(turn.userText.length, maxMessageChars)
      + Math.min(turn.assistantText.length, maxMessageChars)
      + TURN_OVERHEAD
      + (turn.images.length > 0 ? IMAGE_NOTE_OVERHEAD : 0)
    if (usedChars + cost > maxChars) continue
    chosen.add(index)
    usedChars += cost
  }
  return [...chosen]
    .sort((left, right) => left - right)
    .map((index) => ({ ...turns[index], index }))
}

function clipText(value, limit) {
  const text = String(value ?? '').trim()
  if (!text || !(limit > 0)) return ''
  if (text.length <= limit) return text
  const chars = Array.from(text)
  if (chars.length <= limit) return text
  if (limit <= 16) return `${chars.slice(0, limit).join('')}…`
  const keep = limit - 1
  const head = Math.ceil(keep * 0.65)
  const tail = keep - head
  return `${chars.slice(0, head).join('')}…${tail > 0 ? chars.slice(-tail).join('') : ''}`
}

/**
 * Render selected turns as a bounded, clearly labelled transcript and apply the
 * image budget. The current draft images always occupy the first positions;
 * historical images follow in chronological order and are numbered in the text.
 */
export function formatHistoryContext(turns, options = {}) {
  const maxMessageChars = options.maxMessageChars ?? HISTORY_LIMITS.maxMessageChars
  const currentImageCount = Math.max(0, options.currentImageCount ?? 0)
  const currentImageBytes = Math.max(0, options.currentImageBytes ?? 0)
  const maxImagesPerMessage = options.maxImagesPerMessage ?? Infinity
  const maxMessageImageBytes = options.maxMessageImageBytes ?? Infinity
  const maxImages = Math.max(0, options.maxImages ?? HISTORY_LIMITS.maxImages)
  const imageLimit = Math.max(0, Math.min(maxImages, maxImagesPerMessage - currentImageCount))
  let remainingBytes = Number.isFinite(maxMessageImageBytes)
    ? maxMessageImageBytes - currentImageBytes
    : Infinity

  const images = []
  let usedImages = 0
  let messageCount = 0
  const sections = []

  for (const [ordinal, turn] of (Array.isArray(turns) ? turns : []).entries()) {
    const included = []
    let omitted = 0
    for (const ref of turn.images ?? []) {
      const bytes = typeof ref?.bytes === 'number' && Number.isFinite(ref.bytes) ? ref.bytes : 0
      if (usedImages < imageLimit && bytes <= remainingBytes) {
        included.push(ref)
        images.push({ type: 'image', attachment: ref })
        usedImages += 1
        remainingBytes -= bytes
      } else {
        omitted += 1
      }
    }

    const userText = clipText(turn.userText, maxMessageChars)
    const assistantText = clipText(turn.assistantText, maxMessageChars)
    const lines = [`[历史 ${ordinal + 1} · 用户]`]
    if (userText) lines.push(userText)
    else if (included.length === 0) lines.push('（这条用户消息没有可显示的文字或图片）')
    if (included.length > 0) {
      const startIndex = currentImageCount + usedImages - included.length + 1
      const endIndex = currentImageCount + usedImages
      const span = included.length === 1 ? `第 ${startIndex} 张` : `第 ${startIndex}–${endIndex} 张`
      lines.push(`（附带 ${included.length} 张历史图片：对应本次输入图片顺序的${span}${omitted > 0 ? `；另有 ${omitted} 张未附带` : ''}）`)
    } else if (omitted > 0) {
      lines.push(`（此条用户消息的 ${omitted} 张历史图片因图片预算未附带）`)
    }
    messageCount += 1
    if (assistantText) {
      lines.push('', `[历史 ${ordinal + 1} · 助手]`, assistantText)
      messageCount += 1
    }
    sections.push(lines.join('\n'))
  }

  const order = images.length > 0
    ? [
        currentImageCount > 0
          ? `图片顺序：前 ${currentImageCount} 张是当前草稿的图片；其后 ${images.length} 张是下列历史摘录附带的图片，按历史从早到晚排列。`
          : `图片顺序：下列历史摘录附带的 ${images.length} 张图片从第 1 张起按历史从早到晚排列。`,
        '历史中只有未被上下文压缩省略且未超出本次图片预算的图片会被附带。',
        '',
      ].join('\n')
    : ''

  return {
    text: order + sections.join('\n\n'),
    images,
    messageCount,
    imageCount: images.length,
  }
}
