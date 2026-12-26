// Client-side rules for the optional official DSH voice output. The actual
// synthesis is always delegated through Tauri to DSH's textToSpeech service;
// these helpers only explain its state and split long replies into short,
// separately-billed requests.

const STRONG_MARKS = '。！？；.!?;\n';
const WEAK_MARKS = '，,';
const UNIT_CAP = 100;
const READABLE = /\p{L}|\p{N}/u;
const IDEOGRAPHIC = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\u{20000}-\u{3FFFF}]/u;

const SPEECH_OUTPUT_FAILURE_TEXT = {
  'speech-output-unavailable': 'DSH 官方语音输出还没有启用。文字已经显示；可在 DSH 官方插件中启用「朗读」。',
  'sign-in-required': '朗读需要登录 DeepSeek 账号或配置 API Key。这条回复没有朗读。',
  'api-key-invalid': 'DeepSeek API Key 无效，请在模型设置中更换。这条回复没有朗读。',
  'quota-exceeded': 'DeepSeek 账户余额不足，无法继续朗读。这条回复没有朗读。',
  'rate-limited': '语音合成请求过于频繁，稍后再试。这条回复没有朗读。',
  'service-unavailable': '语音合成服务暂时不可用。这条回复没有朗读。',
  timeout: '语音合成超时。这条回复没有朗读。',
  'service-error': '语音合成出错了。这条回复没有朗读。',
  'text-rejected': '这段内容无法朗读。回复的文字仍然保留。',
  'text-too-long': '这段回复太长，语音输出没有接受。',
};

/**
 * Turn the small, sanitized catalog returned by the token-gated Host route
 * into something the settings sheet can show without guessing readiness.
 */
export function describeSpeechOutput(catalog) {
  if (catalog === null || catalog === undefined) {
    return { ready: false, state: 'loading', text: '正在查看 DSH 官方语音输出…' };
  }
  if (!catalog.available) {
    if (catalog.reason === 'official-plugin-disabled') {
      return {
        ready: false,
        state: 'plugin-disabled',
        text: '还没有启用 DSH 官方「朗读」插件。请先在 DSH 里启用它；开关可以保留，就绪前不会朗读。',
      };
    }
    if (catalog.reason === 'provider-not-configured') {
      return {
        ready: false,
        state: 'no-provider',
        text: '官方朗读已启用，但还没有选好语音提供方。请检查 DSH 的朗读插件设置。',
      };
    }
    if (catalog.reason === 'status-error') {
      return {
        ready: false,
        state: 'unknown',
        text: `暂时读不到官方语音输出状态：${catalog.detail || '请稍后再试。'}`,
      };
    }
    return {
      ready: false,
      state: 'unknown',
      text: 'DSH 官方语音输出暂时不可用。请检查官方「朗读」插件。',
    };
  }
  const provider = catalog.provider;
  const availability = provider?.availability;
  if (availability?.phase === 'ready') {
    return {
      ready: true,
      state: 'ready',
      providerName: provider.name || 'DSH 官方语音',
      text: `已就绪：DSH 官方语音输出（${provider.name || provider.id || '默认提供方'}）。`,
    };
  }
  if (availability?.phase === 'unavailable' && availability.reason === 'sign-in-required') {
    return {
      ready: false,
      state: 'sign-in-required',
      text: '朗读需要登录 DeepSeek 账号或配置 API Key。',
    };
  }
  if (availability?.phase === 'failed') {
    return {
      ready: false,
      state: 'failed',
      text: '官方语音输出配置有误，暂时不能朗读。请检查 DSH 的朗读设置。',
    };
  }
  return {
    ready: false,
    state: 'unknown',
    text: '官方语音输出暂时不可用。请检查 DSH 的朗读设置。',
  };
}

export function speechOutputFailureText(code, fallback) {
  if (code && SPEECH_OUTPUT_FAILURE_TEXT[code]) return SPEECH_OUTPUT_FAILURE_TEXT[code];
  const detail = typeof fallback === 'string' ? fallback.trim() : '';
  return detail ? `语音输出没有成功：${detail}` : '语音输出没有成功。这条回复没有朗读。';
}

function pauses(mark, next) {
  if (!STRONG_MARKS.includes(mark) && !WEAK_MARKS.includes(mark)) return false;
  return mark === '\n' || mark.charCodeAt(0) > 0x7f || next === undefined || !/[A-Za-z0-9]/.test(next);
}

function weight(char, next) {
  if (READABLE.test(char)) return IDEOGRAPHIC.test(char) || /\p{N}/u.test(char) ? 200 : 70;
  if (char === '、' || char === '：') return 150;
  if (!pauses(char, next)) return 0;
  return STRONG_MARKS.includes(char) ? 300 : 150;
}

function clauses(text) {
  const out = [];
  const chars = Array.from(text);
  let start = 0;
  let offset = 0;
  for (const [index, char] of chars.entries()) {
    offset += char.length;
    if (!pauses(char, chars[index + 1])) continue;
    out.push({ start, end: offset });
    start = offset;
  }
  if (start < text.length) out.push({ start, end: text.length });
  return out;
}

function capped(text, clause, cap) {
  const out = [];
  let start = clause.start;
  while (clause.end - start > cap) {
    let end = start + cap;
    const space = text.lastIndexOf(' ', end - 1);
    if (space > start) end = space + 1;
    // Never split a surrogate pair in the middle.
    else if (end - 1 > start && (text.charCodeAt(end) & 0xfc00) === 0xdc00) end -= 1;
    out.push({ start, end });
    start = end;
  }
  out.push({ start, end: clause.end });
  return out;
}

function unit(text, range) {
  const slice = text.slice(range.start, range.end);
  const last = slice.slice(-1);
  const tail = STRONG_MARKS.includes(last) ? 'strong' : WEAK_MARKS.includes(last) || last === ' ' ? 'weak' : 'hard';
  const chars = Array.from(slice);
  const ms = chars.reduce((total, char, index) => total + weight(char, chars[index + 1]), 0);
  return { ...range, ms, tail, readable: READABLE.test(slice) };
}

/**
 * Split a reply into the requests we send one at a time. This follows the
 * official read-aloud segmentation rule: about 30 seconds of estimated speech
 * per request, closing at sentence marks, and never above the provider limit.
 * A stopped reading therefore never submits the remaining requests.
 */
export function segmentReplySpeech(text, maxCharacters, targetMs = 30_000) {
  if (typeof text !== 'string' || !text || !Number.isFinite(maxCharacters) || maxCharacters < 1) return [];
  const rule = { targetMs, maxCharacters: Math.max(1, Math.floor(maxCharacters)) };
  const cap = Math.min(UNIT_CAP, rule.maxCharacters);
  const units = clauses(text).flatMap((clause) => capped(text, clause, cap)).map((range) => unit(text, range));
  const total = units.reduce((sum, piece) => sum + piece.ms, 0);
  const readableAfter = new Array(units.length).fill(false);
  let later = false;
  for (let index = units.length - 1; index >= 0; index -= 1) {
    readableAfter[index] = later;
    later ||= units[index].readable;
  }
  const segments = [];
  let start = 0;
  let end = 0;
  let ms = 0;
  let spent = 0;
  let readable = false;
  for (const [index, piece] of units.entries()) {
    spent += piece.ms;
    if (!readable && !piece.readable) {
      start = piece.end;
      continue;
    }
    readable = true;
    ms += piece.ms;
    if (piece.readable) end = piece.end;
    const next = units[index + 1];
    if (next === undefined || !readableAfter[index]) continue;
    const full = next.end - start > rule.maxCharacters;
    const due = ms >= rule.targetMs
      && total - spent > rule.targetMs / 2
      && (piece.tail === 'strong' || ms >= rule.targetMs * (piece.tail === 'weak' ? 1.5 : 2));
    if (!full && !due) continue;
    segments.push({ start, end: piece.end });
    start = piece.end;
    ms = 0;
    readable = false;
  }
  if (readable) segments.push({ start, end });
  return segments.map((segment) => text.slice(segment.start, segment.end));
}

/** Decode the official headerless signed 16-bit little-endian mono PCM. */
export function pcm16ToAudioBuffer(context, audioBase64, sampleRate) {
  if (!Number.isInteger(sampleRate) || sampleRate < 1 || sampleRate > 384_000) {
    throw new Error('官方语音输出返回了无效的采样率。');
  }
  let binary;
  try {
    binary = atob(audioBase64);
  } catch {
    throw new Error('官方语音输出返回了无法解码的音频。');
  }
  if (binary.length < 2 || binary.length % 2 !== 0) {
    throw new Error('官方语音输出没有返回完整的 PCM 音频。');
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const samples = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
  const buffer = context.createBuffer(1, samples.length, sampleRate);
  const channel = buffer.getChannelData(0);
  for (let index = 0; index < samples.length; index += 1) channel[index] = samples[index] / 32768;
  return buffer;
}
