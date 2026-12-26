// Browser microphone capture for the pet window. The capture, canonical WAV
// encoding and cancellation path follow DSH's official voice-input client
// (`dsh-experimental-client-ui-voice-input/src/client/audio.ts`), which already
// talks to the same speech controller. Recognition itself stays on the Host.

export class RecordingError extends Error {
  constructor(kind) {
    super(kind)
    this.name = 'RecordingError'
    this.kind = kind
  }
}

export function encodeWave(samples) {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (at, value) => {
    for (let i = 0; i < value.length; i += 1) bytes[at + i] = value.charCodeAt(i)
  }
  text(0, 'RIFF')
  view.setUint32(4, bytes.length - 8, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true)
  view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true)
  }
  return bytes
}

export function audioBase64(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(text)
}

export class MicrophoneCapture {
  constructor() {
    this.stream = undefined
    this.recorder = undefined
    this.context = undefined
    this.analyser = undefined
    this.samples = new Float32Array(256)
    this.chunks = []
    this.lifetime = new AbortController()
    this.disposal = undefined
  }

  async start(onError) {
    if (typeof MediaRecorder === 'undefined') throw new RecordingError('unavailable')
    const devices = navigator.mediaDevices
    if (!devices?.getUserMedia) throw new RecordingError('unavailable')
    let stream
    try {
      stream = await devices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: false,
      })
    } catch (error) {
      if (error instanceof DOMException) {
        if (error.name === 'NotAllowedError') throw new RecordingError('permission')
        if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') {
          throw new RecordingError('deviceMissing')
        }
      }
      throw error
    }
    if (this.lifetime.signal.aborted) {
      stream.getTracks().forEach((track) => track.stop())
      throw new RecordingError('cancelled')
    }
    this.stream = stream
    try {
      this.context = new AudioContext()
      this.analyser = this.context.createAnalyser()
      this.analyser.fftSize = this.samples.length
      this.context.createMediaStreamSource(stream).connect(this.analyser)
      for (const track of stream.getTracks()) {
        track.addEventListener('ended', () => {
          this.interrupted(onError)
        }, { signal: this.lifetime.signal })
      }
      this.recorder = new MediaRecorder(stream)
      this.recorder.ondataavailable = (event) => {
        if (!this.lifetime.signal.aborted && event.data.size > 0) this.chunks.push(event.data)
      }
      this.recorder.onerror = () => this.interrupted(onError)
      this.recorder.start()
    } catch (error) {
      await this.dispose()
      throw error
    }
  }

  interrupted(onError) {
    if (this.lifetime.signal.aborted) return
    void this.dispose().catch(() => undefined)
    try {
      onError?.(new RecordingError('interrupted'))
    } catch {
      // The caller may already have unmounted; capture cleanup has started.
    }
  }

  amplitude() {
    if (!this.analyser) return 0
    this.analyser.getFloatTimeDomainData(this.samples)
    let sum = 0
    for (const sample of this.samples) sum += sample * sample
    return Math.sqrt(sum / this.samples.length)
  }

  async stop(maxDurationSeconds) {
    const recorder = this.recorder
    const context = this.context
    if (!recorder || !context || recorder.state !== 'recording') {
      await this.dispose()
      throw new RecordingError('empty')
    }
    try {
      await new Promise((resolve, reject) => {
        recorder.onstop = () => resolve()
        recorder.onerror = () => reject(new RecordingError('empty'))
        recorder.stop()
      })
      this.stream?.getTracks().forEach((track) => track.stop())
      if (this.lifetime.signal.aborted) throw new RecordingError('cancelled')
      const blob = new Blob(this.chunks, { type: recorder.mimeType })
      if (blob.size === 0) throw new RecordingError('empty')
      const decoded = await context.decodeAudioData(await blob.arrayBuffer())
      if (this.lifetime.signal.aborted) throw new RecordingError('cancelled')
      const frames = Math.max(1, Math.floor(Math.min(decoded.duration, maxDurationSeconds) * 16000))
      const offline = new OfflineAudioContext(1, frames, 16000)
      const source = offline.createBufferSource()
      source.buffer = decoded
      source.connect(offline.destination)
      source.start()
      const resampled = await offline.startRendering()
      if (this.lifetime.signal.aborted) throw new RecordingError('cancelled')
      return encodeWave(resampled.getChannelData(0))
    } finally {
      await this.dispose()
    }
  }

  dispose() {
    if (!this.disposal) this.disposal = this.release()
    return this.disposal
  }

  async release() {
    this.lifetime.abort(new RecordingError('cancelled'))
    if (this.recorder?.state === 'recording') this.recorder.stop()
    this.stream?.getTracks().forEach((track) => track.stop())
    this.stream = undefined
    const context = this.context
    this.context = undefined
    this.analyser = undefined
    this.chunks = []
    try {
      if (context && context.state !== 'closed') await context.close()
    } finally {
      // All resources are released; the next recording gets a fresh capture.
    }
  }
}
