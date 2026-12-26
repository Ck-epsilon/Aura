import assert from 'node:assert/strict'
import test from 'node:test'
import {
  describeSpeechOutput,
  pcm16ToAudioBuffer,
  segmentReplySpeech,
  speechOutputFailureText,
} from '../src/dafeiyu/speechOutput.js'

const ready = {
  available: true,
  provider: {
    id: 'deepseek-tts',
    name: 'DeepSeek',
    maxCharacters: 5000,
    voices: ['stella', 'tide'],
    voice: 'stella',
    sampleRate: 24000,
    availability: { phase: 'ready' },
  },
}

test('explains disabled, missing-provider, sign-in and ready official TTS states', () => {
  assert.equal(describeSpeechOutput(null).state, 'loading')
  assert.equal(describeSpeechOutput({ available: false, reason: 'official-plugin-disabled' }).state, 'plugin-disabled')
  assert.equal(describeSpeechOutput({ available: false, reason: 'provider-not-configured' }).state, 'no-provider')
  assert.equal(describeSpeechOutput(ready).ready, true)
  assert.match(describeSpeechOutput(ready).text, /DeepSeek/)
  const signIn = describeSpeechOutput({
    ...ready,
    provider: { ...ready.provider, availability: { phase: 'unavailable', reason: 'sign-in-required' } },
  })
  assert.equal(signIn.ready, false)
  assert.match(signIn.text, /登录 DeepSeek 账号或配置 API Key/)
})

test('maps official provider failures without leaking raw diagnostics', () => {
  for (const code of ['sign-in-required', 'api-key-invalid', 'quota-exceeded', 'rate-limited', 'timeout', 'text-rejected']) {
    const text = speechOutputFailureText(code, '诊断细节')
    assert.match(text, /[\u4e00-\u9fff]/)
    assert.doesNotMatch(text, /诊断细节/)
  }
  assert.match(speechOutputFailureText('new-code', '连接失败'), /连接失败/)
})

test('splits long replies into bounded speech requests and skips unreadable punctuation', () => {
  const reply = '你好。'.repeat(300)
  const pieces = segmentReplySpeech(reply, 5000)
  assert.ok(pieces.length > 1)
  assert.equal(pieces.join(''), reply)
  for (const piece of pieces) assert.ok(piece.length <= 5000)

  const small = segmentReplySpeech('Hello, this is a long sentence. Another one is here.', 20)
  assert.ok(small.length > 1)
  for (const piece of small) assert.ok(piece.length <= 20)
  assert.deepEqual(segmentReplySpeech('。！？…… ...', 100), [])
})

test('turns headerless signed 16-bit LE mono PCM into an audio buffer', () => {
  const samples = new Int16Array([0, 16384, -32768, 32767])
  const context = {
    createBuffer(channels, length, sampleRate) {
      const channel = new Float32Array(length)
      return { channels, sampleRate, getChannelData: () => channel, channel }
    },
  }
  const buffer = pcm16ToAudioBuffer(context, Buffer.from(samples.buffer).toString('base64'), 24000)
  assert.equal(buffer.channels, 1)
  assert.equal(buffer.sampleRate, 24000)
  assert.equal(buffer.channel.length, 4)
  assert.equal(buffer.channel[0], 0)
  assert.equal(buffer.channel[1], 0.5)
  assert.equal(buffer.channel[2], -1)
  assert.ok(buffer.channel[3] > 0.999)
  assert.throws(() => pcm16ToAudioBuffer(context, 'AA==', 24000), /完整/)
  assert.throws(() => pcm16ToAudioBuffer(context, 'AQ==', 0), /采样率/)
})
