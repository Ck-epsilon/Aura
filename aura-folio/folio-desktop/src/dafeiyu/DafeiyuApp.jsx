import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { PetSprite, petClipDuration } from './PetSprite.jsx';
import { WhaleSpeechBubble } from './WhaleSpeechBubble.jsx';
import { MicrophoneCapture, audioBase64 } from './speechRecording.js';
import {
  appendTranscript,
  describeSpeech,
  recordingFailureText,
  speechFailureText,
} from './speechUi.js';
import {
  describeSpeechOutput,
  pcm16ToAudioBuffer,
  segmentReplySpeech,
  speechOutputFailureText,
} from './speechOutput.js';
import './dafeiyu.css';

const SIZE_OPTIONS = [70, 80, 90, 100, 110, 120];

function countChars(value) {
  return [...value].length;
}

function readableError(error) {
  const text = typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : '大肥鱼没有接上话，请再试一次。';
  return text.length > 360 ? `${text.slice(0, 360)}…` : text;
}

function elapsedText(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function operatorOutcomeText(outcome) {
  if (!outcome?.ok) return outcome?.error || '大肥鱼代办没有成功。';
  const reply = outcome.reply?.trim() || '';
  if (outcome.status === 'replied') {
    return reply || 'DSH 会话已经停下，但没有收到最终汇报。请到 Folio 主窗口查看「大肥鱼代办」会话。';
  }
  if (outcome.status === 'ended-without-reply') {
    return 'DSH 会话已经停下，但没有收到最终汇报，不能当作任务完成。请到 Folio 主窗口查看「大肥鱼代办」会话。';
  }
  if (outcome.status === 'input-required') {
    return `${reply ? `${reply}\n\n` : ''}这件事需要你确认后继续。请到 Folio 主窗口打开「大肥鱼代办」会话处理。`;
  }
  if (outcome.status === 'waiting') {
    return `${reply ? `${reply}\n\n` : ''}已经交给 DSH 代办，任务还在运行。可以点下面的「再等一分钟」，或到 Folio 主窗口查看「大肥鱼代办」会话。`;
  }
  if (outcome.status === 'cancelled') return '已经请求 DSH 取消这个代办。';
  return '大肥鱼代办返回了无法识别的状态；请到 Folio 主窗口查看「大肥鱼代办」会话。';
}

function Spinner() {
  return <span className="pet-spinner" aria-hidden="true" />;
}

function SettingsIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 7h14M5 12h14M5 17h14" />
      <circle cx="9" cy="7" r="1.9" />
      <circle cx="15" cy="12" r="1.9" />
      <circle cx="10" cy="17" r="1.9" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4.5 12h10M10 7.5l4.5 4.5-4.5 4.5" />
      <path d="M19 5.5v13" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

function MicrophoneIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="8.5" y="3" width="7" height="11" rx="3.5" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="7" y="7" width="10" height="10" rx="2.2" />
    </svg>
  );
}

function SettingsSheet({ pet, onClose, onChanged, voiceOutputStatus }) {
  const [name, setName] = useState(pet.profile.name);
  const [personality, setPersonality] = useState(pet.profile.personality);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [voiceSaving, setVoiceSaving] = useState(false);
  const [voiceMessage, setVoiceMessage] = useState('');
  const [voiceError, setVoiceError] = useState('');
  const [sizeSaving, setSizeSaving] = useState(false);
  const [sizeMessage, setSizeMessage] = useState('');
  const [sizeError, setSizeError] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const nameInput = useRef(null);

  const limits = pet.limits;
  const trimmedName = name.trim();
  const trimmedPersonality = personality.trim();
  const nameLength = countChars(trimmedName);
  const personalityLength = countChars(trimmedPersonality);
  const nameError = nameLength === 0
    ? '名字不能为空。'
    : nameLength > limits.name
      ? `名字最多 ${limits.name} 个字。`
      : /[\p{Cc}]/u.test(trimmedName)
        ? '名字里不能有换行或其他控制字符。'
        : '';
  const personalityError = personalityLength === 0
    ? '性格不能为空。'
    : personalityLength > limits.personality
      ? `性格最多 ${limits.personality} 个字。`
      : '';
  const busy = saving || clearing || voiceSaving || sizeSaving;
  const selectedSize = pet.sizePercent ?? 80;
  const dirty = trimmedName !== pet.profile.name || trimmedPersonality !== pet.profile.personality;
  const canSave = dirty && !busy && !nameError && !personalityError;

  useEffect(() => {
    nameInput.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !busy) {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [busy, onClose]);

  function edited(setter, value) {
    setMessage('');
    setError('');
    setter(value);
  }

  async function saveProfile(event) {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setMessage('');
    setError('');
    try {
      const next = await invoke('dafeiyu_save_profile', {
        name: trimmedName,
        personality: trimmedPersonality,
      });
      setName(next.profile.name);
      setPersonality(next.profile.personality);
      setConfirmClear(false);
      onChanged(next);
      setMessage('已保存。下一条消息会用上新设定。');
    } catch (saveError) {
      setError(readableError(saveError));
    } finally {
      setSaving(false);
    }
  }

  async function clearMemory() {
    if (!confirmClear) {
      setConfirmClear(true);
      setMessage('');
      setError('');
      return;
    }
    setClearing(true);
    setMessage('');
    setError('');
    try {
      const next = await invoke('dafeiyu_clear_memory');
      onChanged(next);
      setConfirmClear(false);
      setMessage('聊天记忆已清空，名字和性格仍然保留。');
    } catch (clearError) {
      setError(readableError(clearError));
    } finally {
      setClearing(false);
    }
  }

  async function toggleVoiceOutput(event) {
    const enabled = event.target.checked;
    setVoiceSaving(true);
    setVoiceMessage('');
    setVoiceError('');
    try {
      const next = await invoke('dafeiyu_set_voice_output', { enabled });
      onChanged(next);
      setVoiceMessage(enabled
        ? '已打开回复朗读。下一条新回复会尝试用 DSH 官方语音输出朗读。'
        : '已关闭回复朗读。以后的新回复不会再自动出声。');
    } catch (saveError) {
      setVoiceError(readableError(saveError));
    } finally {
      setVoiceSaving(false);
    }
  }

  async function changeSize(event) {
    const sizePercent = Number(event.target.value);
    setSizeSaving(true);
    setSizeMessage('');
    setSizeError('');
    try {
      const next = await invoke('dafeiyu_set_size', { sizePercent });
      onChanged(next);
      setSizeMessage(`已调整为 ${next.sizePercent}%，下次打开也会保留。`);
    } catch (saveError) {
      setSizeError(readableError(saveError));
    } finally {
      setSizeSaving(false);
    }
  }

  return (
    <div className="settings-overlay" role="presentation">
      <section
        className="settings-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
      >
        <header className="settings-header">
          <div>
            <p className="settings-eyebrow">大肥鱼的小档案</p>
            <h2 id="settings-title">名字、性格、大小、记忆与声音</h2>
          </div>
          <button
            type="button"
            className="icon-button settings-close"
            onClick={onClose}
            disabled={busy}
            aria-label="关闭设置"
            title="关闭设置"
          >
            <CloseIcon />
          </button>
        </header>

        <div className="settings-scroll">
          <form className="settings-form" onSubmit={saveProfile}>
            <div className="settings-field">
              <div className="field-label-row">
                <label htmlFor="dafeiyu-name">名字</label>
                <span className={nameError ? 'field-count is-over' : 'field-count'}>
                  {nameLength}/{limits.name}
                </span>
              </div>
              <input
                ref={nameInput}
                id="dafeiyu-name"
                className="settings-input"
                value={name}
                onChange={(event) => edited(setName, event.target.value)}
                autoComplete="off"
                spellCheck="false"
                disabled={busy}
                aria-describedby="dafeiyu-name-help"
                aria-invalid={Boolean(nameError)}
              />
              <p id="dafeiyu-name-help" className="field-help">
                {nameError || '它会用这个名字称呼自己。'}
              </p>
            </div>

            <div className="settings-field">
              <div className="field-label-row">
                <label htmlFor="dafeiyu-personality">性格</label>
                <span className={personalityError ? 'field-count is-over' : 'field-count'}>
                  {personalityLength}/{limits.personality}
                </span>
              </div>
              <textarea
                id="dafeiyu-personality"
                className="settings-textarea"
                value={personality}
                onChange={(event) => edited(setPersonality, event.target.value)}
                rows={5}
                disabled={busy}
                aria-describedby="dafeiyu-personality-help"
                aria-invalid={Boolean(personalityError)}
              />
              <p id="dafeiyu-personality-help" className="field-help">
                {personalityError || '按这里的性格说话；保存后，下一条消息生效。'}
              </p>
            </div>

            <div className="save-row">
              <button type="submit" className="primary-button" disabled={!canSave}>
                {saving ? <><Spinner /> 正在保存…</> : '保存资料'}
              </button>
              {message && !error && <p className="settings-message" role="status">{message}</p>}
            </div>
            {error && <p className="settings-error" role="alert">{error}</p>}
          </form>

          <hr className="settings-rule" />

          <section className="size-section" aria-labelledby="size-title">
            <div className="memory-heading">
              <div>
                <p className="settings-eyebrow">整体等比缩放</p>
                <h3 id="size-title">大肥鱼的大小</h3>
              </div>
              <span className="memory-count" aria-live="polite">{selectedSize}%</span>
            </div>
            <p className="memory-copy">
              默认 80%，比最初的大小小 20%。调整后会立即改变窗口，并在下次打开时保留。
            </p>
            <label className="size-field" htmlFor="dafeiyu-size">
              <span>选择大小</span>
              <select
                id="dafeiyu-size"
                className="settings-input size-select"
                value={selectedSize}
                onChange={changeSize}
                disabled={busy}
              >
                {SIZE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option === 80 ? '80%（默认，小 20%）' : `${option}%`}
                  </option>
                ))}
              </select>
            </label>
            {sizeSaving && <p className="settings-message" role="status"><Spinner /> 正在调整大小…</p>}
            {sizeMessage && !sizeSaving && <p className="settings-message" role="status">{sizeMessage}</p>}
            {sizeError && <p className="settings-error" role="alert">{sizeError}</p>}
          </section>

          <hr className="settings-rule" />

          <section className="memory-section" aria-labelledby="memory-title">
            <div className="memory-heading">
              <div>
                <p className="settings-eyebrow">只属于大肥鱼</p>
                <h3 id="memory-title">聊天记忆</h3>
              </div>
              <span className="memory-count">{pet.messages.length} 条消息</span>
            </div>
            <p className="memory-copy">
              记忆只保存在 Folio 自己的应用数据目录，不写入 DSH 会话，也不写入 DSH 记忆。
            </p>
            <code className="memory-path" title={pet.memoryPath}>{pet.memoryPath}</code>

            <div className="clear-row">
              <button
                type="button"
                className="danger-button"
                onClick={clearMemory}
                disabled={busy || pet.messages.length === 0}
              >
                {clearing ? <><Spinner /> 正在清空…</> : '清空聊天记忆'}
              </button>
              {pet.messages.length === 0 && (
                <span className="clear-empty">还没有可以清空的记忆</span>
              )}
            </div>

            {confirmClear && (
              <div className="clear-confirm" role="group" aria-label="确认清空聊天记忆">
                <p>确定清空全部 {pet.messages.length} 条消息吗？名字和性格会保留。</p>
                <div className="confirm-actions">
                  <button
                    type="button"
                    className="danger-button"
                    onClick={clearMemory}
                    disabled={busy}
                  >
                    确定清空
                  </button>
                  <button
                    type="button"
                    className="quiet-button"
                    onClick={() => setConfirmClear(false)}
                    disabled={busy}
                  >
                    先不清空
                  </button>
                </div>
              </div>
            )}
          </section>

          <hr className="settings-rule" />

          <section className="voice-output-section" aria-labelledby="voice-output-title">
            <div className="memory-heading">
              <div>
                <p className="settings-eyebrow">可选 · 默认关闭</p>
                <h3 id="voice-output-title">回复朗读</h3>
              </div>
              <label className={`voice-switch${voiceSaving ? ' is-saving' : ''}`}>
                <input
                  type="checkbox"
                  role="switch"
                  checked={pet.voiceOutputEnabled}
                  onChange={toggleVoiceOutput}
                  disabled={busy}
                  aria-describedby="voice-output-help voice-output-status"
                />
                <span className="voice-switch-track" aria-hidden="true"><span /></span>
                <span>{pet.voiceOutputEnabled ? '已打开' : '关闭'}</span>
              </label>
            </div>
            <p id="voice-output-help" className="memory-copy">
              打开后，大肥鱼的新回复会用 DSH 官方语音输出朗读。需要先在 DSH 中启用官方「朗读」插件，并登录 DeepSeek 账号或配置 API Key。
            </p>
            <p
              id="voice-output-status"
              className="voice-output-status"
              data-state={voiceOutputStatus.state}
            >
              {voiceOutputStatus.text}
            </p>
            <p className="voice-billing-note">
              朗读使用 DeepSeek 云端语音合成，按提交合成的字符计费，由 DeepSeek 账号或 API Key 支付。只读新回复，不会自动重读旧聊天；按段提交，停止后不再提交后面的段，当前段可能已经提交。开关会跨重启保留，关闭后不会自动朗读。
            </p>
            {voiceMessage && <p className="settings-message" role="status">{voiceMessage}</p>}
            {voiceError && <p className="settings-error" role="alert">{voiceError}</p>}
          </section>

          <p className="pet-credit">
            角色画作：YunYueSama / codex-deepseek-pet。作者：YunYueSama · 仓库：https://github.com/YunYueSama/codex-deepseek-pet。
            <br />
            依《大肥鱼项目署名许可 1.0》使用；经修改：选取部分图集并按本页动作重排播放。
            <br />
            该许可只覆盖作者有权授权的贡献，不授予底层社区参考图、角色设计等第三方权利。完整许可与边界见随附的 LICENSE、ASSET_LICENSE.md。
          </p>
        </div>
      </section>
    </div>
  );
}

export default function DafeiyuApp() {
  const [pet, setPet] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [reaction, setReaction] = useState('idle');
  const [animationEpoch, setAnimationEpoch] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [operatorMode, setOperatorMode] = useState(false);
  const [operatorWrite, setOperatorWrite] = useState(false);
  const [operatorWaitSession, setOperatorWaitSession] = useState('');
  const [speechBubble, setSpeechBubble] = useState('');
  const [speechCatalog, setSpeechCatalog] = useState(null);
  const [voiceOutputCatalog, setVoiceOutputCatalog] = useState(null);
  const [readingPhase, setReadingPhase] = useState('idle');
  const [readingNotice, setReadingNotice] = useState(null);
  const [voicePhase, setVoicePhase] = useState('idle');
  const [voiceNotice, setVoiceNotice] = useState(null);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const petButton = useRef(null);
  const transcriptionEpoch = useRef(0);
  const pointerDrag = useRef(null);
  const skipPetClick = useRef(false);
  const chatLog = useRef(null);
  const composer = useRef(null);
  const settingsButton = useRef(null);
  const recorderRef = useRef(null);
  const recordingStartRef = useRef(0);
  const recordingSelectionRef = useRef(null);
  const readerRef = useRef(null);
  const audioContextRef = useRef(null);
  const voiceOutputCatalogRef = useRef(null);

  async function readState() {
    setLoading(true);
    setLoadError('');
    try {
      setPet(await invoke('dafeiyu_state'));
    } catch (error) {
      setLoadError(readableError(error));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void readState();
  }, []);

  useEffect(() => {
    let alive = true;
    let timer = 0;
    async function pollSpeech() {
      let next = null;
      try {
        next = await invoke('dafeiyu_speech_status');
        if (alive) setSpeechCatalog(next);
      } catch (error) {
        if (alive) setSpeechCatalog({ available: false, reason: readableError(error) });
      }
      if (!alive) return;
      let outputCatalog;
      try {
        outputCatalog = await invoke('dafeiyu_speech_output_status');
      } catch (error) {
        outputCatalog = { available: false, reason: 'status-error', detail: readableError(error) };
      }
      if (!alive) return;
      voiceOutputCatalogRef.current = outputCatalog;
      setVoiceOutputCatalog(outputCatalog);
      const delay = next && describeSpeech(next).canRecord && describeSpeechOutput(outputCatalog).ready
        ? 20000
        : 6000;
      timer = window.setTimeout(pollSpeech, delay);
    }
    void pollSpeech();
    return () => {
      alive = false;
      window.clearTimeout(timer);
      const capture = recorderRef.current;
      recorderRef.current = null;
      void capture?.dispose().catch(() => undefined);
      const reader = readerRef.current;
      readerRef.current = null;
      reader?.cancel();
      const context = audioContextRef.current;
      audioContextRef.current = null;
      void context?.close().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    if (!settingsOpen) return undefined;
    let alive = true;
    (async () => {
      let next;
      try {
        next = await invoke('dafeiyu_speech_output_status');
      } catch (error) {
        next = { available: false, reason: 'status-error', detail: readableError(error) };
      }
      if (!alive) return;
      voiceOutputCatalogRef.current = next;
      setVoiceOutputCatalog(next);
    })();
    return () => { alive = false; };
  }, [settingsOpen]);

  const messageCount = pet?.messages.length ?? 0;
  useEffect(() => {
    const log = chatLog.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [messageCount, sending, pet, optionsOpen]);

  useEffect(() => {
    const area = composer.current;
    if (!area) return;
    area.style.height = 'auto';
    area.style.height = `${Math.min(area.scrollHeight, 92)}px`;
  }, [text, optionsOpen]);

  useEffect(() => {
    if (!optionsOpen) return undefined;
    const timer = window.setTimeout(() => composer.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [optionsOpen]);

  useEffect(() => {
    if (messageCount === 0) setSpeechBubble('');
  }, [messageCount]);

  useEffect(() => {
    if (!optionsOpen || settingsOpen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      closeOptions();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [optionsOpen, settingsOpen, voicePhase]);

  const name = pet?.profile.name ?? '…';
  const characterCount = countChars(text.trim());
  const tooLong = pet ? characterCount > pet.limits.message : false;
  const voiceReady = useMemo(() => describeSpeech(speechCatalog), [speechCatalog]);
  const voiceOutputStatus = useMemo(
    () => describeSpeechOutput(voiceOutputCatalog),
    [voiceOutputCatalog],
  );
  const voicePhaseBusy = voicePhase !== 'idle';
  const listening = voicePhase === 'starting' || voicePhase === 'recording';
  const thinking = sending || voicePhase === 'transcribing';
  const canSend = Boolean(pet) && !sending && !voicePhaseBusy && text.trim().length > 0 && !tooLong;
  const visual = thinking ? 'think' : reaction;
  const dragged = reaction === 'drag';
  const maxRecordSeconds = Number(speechCatalog?.maxDurationSeconds) > 0
    ? Number(speechCatalog.maxDurationSeconds)
    : 120;
  const status = loading && !pet
    ? '正在醒来…'
    : loadError && !pet
      ? '暂时还没醒来'
      : voicePhase === 'transcribing'
        ? '正把声音写成字…'
        : listening
          ? '竖着耳朵听你说…'
            : sending
              ? '托着腮帮想呢…'
              : readingPhase !== 'idle'
                ? '正慢慢念给你听…'
                : dragged
                  ? '轻一点，晕乎乎的…'
                  : '在桌边陪你';

  useEffect(() => {
    if (reaction === 'idle' || thinking) return undefined;
    const duration = reaction === 'drag' ? 1200 : petClipDuration(reaction);
    if (!duration) {
      setReaction('idle');
      return undefined;
    }
    const timer = window.setTimeout(() => setReaction('idle'), duration + 50);
    return () => window.clearTimeout(timer);
  }, [reaction, animationEpoch, thinking]);

  useEffect(() => {
    if (voicePhase !== 'recording') return undefined;
    const tick = () => {
      const seconds = (performance.now() - recordingStartRef.current) / 1000;
      setRecordSeconds(seconds);
      if (seconds >= maxRecordSeconds) void stopRecording();
    };
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [voicePhase, maxRecordSeconds]);

  useEffect(() => {
    const stopHiddenActivity = () => {
      if (document.visibilityState !== 'hidden') return;
      stopReading();
      setReadingNotice(null);
      if (voicePhase === 'transcribing') {
        transcriptionEpoch.current += 1;
        setVoicePhase('idle');
        setRecordSeconds(0);
        setVoiceNotice(null);
      }
      if (!recorderRef.current) return;
      transcriptionEpoch.current += 1;
      const capture = recorderRef.current;
      recorderRef.current = null;
      recordingSelectionRef.current = null;
      setVoicePhase('idle');
      setRecordSeconds(0);
      setVoiceNotice(null);
      void capture.dispose().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', stopHiddenActivity);
    return () => document.removeEventListener('visibilitychange', stopHiddenActivity);
  }, [voicePhase]);

  function getAudioContext() {
    if (!audioContextRef.current) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) throw new Error('这个窗口不能播放朗读音频。');
      audioContextRef.current = new AudioContextClass();
    }
    return audioContextRef.current;
  }

  function primeAudio() {
    try {
      const context = getAudioContext();
      if (context.state === 'suspended') void context.resume().catch(() => undefined);
    } catch {
      // The useful playback error is shown only after there is a reply to read.
    }
  }

  async function playSpeechAudio(audioBase64, sampleRate, reader) {
    const context = getAudioContext();
    const buffer = pcm16ToAudioBuffer(context, audioBase64, sampleRate);
    if (context.state === 'suspended') await context.resume();
    if (reader.cancelled) return;
    await new Promise((resolve, reject) => {
      const source = context.createBufferSource();
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (reader.source === source) reader.source = null;
        if (reader.finishPlayback === finish) reader.finishPlayback = null;
        resolve();
      };
      reader.finishPlayback = finish;
      reader.source = source;
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = finish;
      try {
        source.start();
      } catch (error) {
        if (reader.source === source) reader.source = null;
        if (reader.finishPlayback === finish) reader.finishPlayback = null;
        done = true;
        reject(error);
      }
    });
  }

  function stopReading() {
    const reader = readerRef.current;
    if (!reader) return;
    readerRef.current = null;
    reader.cancel();
    setReadingPhase('idle');
  }

  function readReply(replyText) {
    stopReading();
    setReadingNotice(null);
    const maxCharacters = voiceOutputCatalogRef.current?.provider?.maxCharacters ?? 1000;
    const pieces = segmentReplySpeech(replyText, maxCharacters);
    if (pieces.length === 0) {
      setReadingNotice({ tone: 'info', text: '这条回复没有可朗读的文字。' });
      return;
    }
    const reader = {
      cancelled: false,
      source: null,
      finishPlayback: null,
      cancel() {
        this.cancelled = true;
        const source = this.source;
        this.source = null;
        if (source) {
          try { source.stop(); } catch { /* the node may already have ended. */ }
        }
        this.finishPlayback?.();
      },
    };
    readerRef.current = reader;
    (async () => {
      try {
        for (const piece of pieces) {
          if (reader.cancelled) return;
          setReadingPhase('preparing');
          const result = await invoke('dafeiyu_speak', { request: { text: piece } });
          if (reader.cancelled) return;
          if (!result || typeof result.ok !== 'boolean') {
            throw new Error('官方语音通道返回了无法读取的结果。');
          }
          if (!result.ok) {
            const failure = new Error(result.error || '官方语音输出没有成功。');
            failure.code = result.code;
            throw failure;
          }
          setReadingPhase('playing');
          await playSpeechAudio(result.audioBase64, result.sampleRate, reader);
        }
        if (reader.cancelled) return;
        if (readerRef.current === reader) readerRef.current = null;
        setReadingPhase('idle');
      } catch (error) {
        if (reader.cancelled) return;
        if (readerRef.current === reader) readerRef.current = null;
        setReadingPhase('idle');
        setReadingNotice({
          tone: 'error',
          text: speechOutputFailureText(error?.code, readableError(error)),
        });
      }
    })();
  }

  function changeReaction(next) {
    setReaction(next);
    setAnimationEpoch((epoch) => epoch + 1);
  }

  function openOptions(event) {
    // A drag starts on the same button as a click. Keep only the click that
    // follows a real short press; keyboard activation has detail === 0.
    if (skipPetClick.current && (event?.detail ?? 0) > 0) {
      skipPetClick.current = false;
      return;
    }
    if (!pet) return;
    setOptionsOpen(true);
  }

  function closeOptions() {
    if (voicePhase === 'starting' || voicePhase === 'recording') void cancelRecording();
    setOptionsOpen(false);
    window.setTimeout(() => petButton.current?.focus(), 0);
  }

  function beginDrag(event) {
    if (event.button !== 0 || sending || voicePhaseBusy) return;
    if (event.target instanceof Element && event.target.closest('button')) return;
    changeReaction('drag');
  }

  function endDrag() {
    if (reaction === 'drag') changeReaction('idle');
  }

  function finishPointerDrag(pointerId) {
    const drag = pointerDrag.current;
    if (!drag || (pointerId != null && drag.pointerId !== pointerId)) return;
    pointerDrag.current = null;
    if (drag.moved) {
      setReaction((current) => (current === 'drag' ? 'idle' : current));
    }
  }

  function beginPetDrag(event) {
    if (event.button !== 0 || event.isPrimary === false) return;
    skipPetClick.current = false;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A native drag can release the capture first; the window still moves.
    }
    pointerDrag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
  }

  function movePetDrag(event) {
    const drag = pointerDrag.current;
    if (!drag || drag.pointerId !== event.pointerId || drag.moved) return;
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) return;
    drag.moved = true;
    skipPetClick.current = true;
    changeReaction('drag');
    getCurrentWindow().startDragging().catch(() => {
      setReaction((current) => (current === 'drag' ? 'idle' : current));
    });
  }

  async function sendMessage(event) {
    event?.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || sending || voicePhaseBusy || !pet) return;
    if (countChars(trimmed) > pet.limits.message) {
      setSendError(`一句话最多 ${pet.limits.message} 个字。`);
      return;
    }
    stopReading();
    setReadingNotice(null);
    if (pet.voiceOutputEnabled) primeAudio();
    setSending(true);
    setSendError('');
    setSpeechBubble('');
    setOptionsOpen(false);
    window.setTimeout(() => petButton.current?.focus(), 0);
    setReaction('idle');
    try {
      if (operatorMode) {
        const outcome = await invoke('dafeiyu_operator', { text: trimmed, workspaceWrite: operatorWrite });
        if (!outcome?.ok) {
          setSendError(operatorOutcomeText(outcome));
          return;
        }
        setText('');
        setOperatorMode(false);
        setOperatorWaitSession(outcome.status === 'waiting' && outcome.sessionId ? outcome.sessionId : '');
        setSpeechBubble(operatorOutcomeText(outcome));
        changeReaction(outcome.status === 'replied' ? 'happy' : 'idle');
        if (outcome.status === 'replied' && outcome.reply && pet.voiceOutputEnabled) readReply(outcome.reply);
        return;
      }
      const next = await invoke('dafeiyu_send', { text: trimmed });
      const reply = next.messages[next.messages.length - 1]?.text ?? '';
      setPet(next);
      setText('');
      setSpeechBubble(reply);
      changeReaction('happy');
      if (next.voiceOutputEnabled && reply) readReply(reply);
    } catch (error) {
      setSendError(readableError(error));
    } finally {
      setOperatorWrite(false);
      setSending(false);
    }
  }

  async function waitForOperator() {
    if (!operatorWaitSession || sending || voicePhaseBusy || !pet) return;
    stopReading();
    setReadingNotice(null);
    if (pet.voiceOutputEnabled) primeAudio();
    setSending(true);
    setSendError('');
    setSpeechBubble('');
    setOptionsOpen(false);
    window.setTimeout(() => petButton.current?.focus(), 0);
    setReaction('idle');
    try {
      const outcome = await invoke('dafeiyu_operator_wait', { sessionId: operatorWaitSession });
      if (!outcome?.ok) {
        setOperatorWaitSession('');
        setSendError(operatorOutcomeText(outcome));
        return;
      }
      setOperatorWaitSession(outcome.status === 'waiting' && outcome.sessionId ? outcome.sessionId : '');
      setSpeechBubble(operatorOutcomeText(outcome));
      changeReaction(outcome.status === 'replied' ? 'happy' : 'idle');
      if (outcome.status === 'replied' && outcome.reply && pet.voiceOutputEnabled) readReply(outcome.reply);
    } catch (error) {
      setSendError(readableError(error));
    } finally {
      setSending(false);
    }
  }

  async function cancelOperator() {
    if (!operatorWaitSession || sending || voicePhaseBusy) return;
    setSending(true);
    setSendError('');
    setSpeechBubble('');
    setOptionsOpen(false);
    window.setTimeout(() => petButton.current?.focus(), 0);
    setReaction('idle');
    try {
      const outcome = await invoke('dafeiyu_operator_cancel', { sessionId: operatorWaitSession });
      if (!outcome?.ok) {
        setSendError(operatorOutcomeText(outcome));
        return;
      }
      setOperatorWaitSession('');
      setOperatorMode(false);
      setSpeechBubble(operatorOutcomeText(outcome));
    } catch (error) {
      setSendError(readableError(error));
    } finally {
      setSending(false);
    }
  }

  function handleComposerKeyDown(event) {
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (canSend) void sendMessage();
  }

  function toggleOperatorMode() {
    if (sending || voicePhaseBusy) return;
    stopReading();
    setReadingNotice(null);
    setSendError('');
    if (operatorMode) setOperatorWrite(false);
    setOperatorMode((value) => !value);
  }

  async function hide() {
    stopReading();
    setReadingNotice(null);
    setOptionsOpen(false);
    setSpeechBubble('');
    setSendError('');
    if (voicePhase !== 'idle') await cancelRecording();
    try {
      await invoke('dafeiyu_hide');
    } catch (error) {
      setSendError(readableError(error));
    }
  }

  function openSettings() {
    stopReading();
    setReadingNotice(null);
    setSendError('');
    setSettingsOpen(true);
  }

  function closeSettings() {
    setSettingsOpen(false);
    window.setTimeout(() => settingsButton.current?.focus(), 0);
  }

  async function cancelRecording() {
    transcriptionEpoch.current += 1;
    const capture = recorderRef.current;
    recorderRef.current = null;
    recordingSelectionRef.current = null;
    setVoicePhase('idle');
    setRecordSeconds(0);
    setVoiceNotice(null);
    if (capture) {
      try {
        await capture.dispose();
      } catch {
        // Permission grants and capture resources are released on a best-effort basis.
      }
    }
  }

  async function startRecording() {
    if (sending || voicePhase !== 'idle') return;
    if (!voiceReady.canRecord) {
      setVoiceNotice({ tone: 'error', text: voiceReady.text });
      return;
    }
    stopReading();
    setReadingNotice(null);
    setVoiceNotice(null);
    setSendError('');
    setRecordSeconds(0);
    setVoicePhase('starting');
    transcriptionEpoch.current += 1;
    const selection = {
      providerId: voiceReady.providerId,
      providerName: voiceReady.providerName,
      language: voiceReady.language,
    };
    recordingSelectionRef.current = selection;
    const capture = new MicrophoneCapture();
    recorderRef.current = capture;
    try {
      await capture.start((error) => {
        if (recorderRef.current !== capture) return;
        recorderRef.current = null;
        recordingSelectionRef.current = null;
        setVoicePhase('idle');
        setRecordSeconds(0);
        setVoiceNotice({ tone: 'error', text: recordingFailureText(error) });
      });
      if (recorderRef.current !== capture) {
        await capture.dispose().catch(() => undefined);
        return;
      }
      recordingStartRef.current = performance.now();
      setVoicePhase('recording');
    } catch (error) {
      if (recorderRef.current !== capture) return;
      recorderRef.current = null;
      recordingSelectionRef.current = null;
      setVoicePhase('idle');
      setRecordSeconds(0);
      if (error?.kind !== 'cancelled') {
        setVoiceNotice({ tone: 'error', text: recordingFailureText(error) });
      }
    }
  }

  async function stopRecording() {
    const capture = recorderRef.current;
    if (!capture) return;
    const epoch = transcriptionEpoch.current + 1;
    transcriptionEpoch.current = epoch;
    recorderRef.current = null;
    const selection = recordingSelectionRef.current;
    recordingSelectionRef.current = null;
    setVoicePhase('transcribing');
    setRecordSeconds(0);
    setVoiceNotice(null);
    setSendError('');
    try {
      const wav = await capture.stop(maxRecordSeconds);
      if (epoch !== transcriptionEpoch.current) return;
      const request = { audioBase64: audioBase64(wav) };
      if (selection?.providerId) request.providerId = selection.providerId;
      if (selection?.language) request.language = selection.language;
      const result = await invoke('dafeiyu_transcribe', { request });
      if (epoch !== transcriptionEpoch.current) return;
      if (!result || typeof result.ok !== 'boolean') {
        throw new Error('官方语音通道返回了无法读取的结果。');
      }
      if (!result.ok) {
        setVoiceNotice({ tone: 'error', text: speechFailureText(result.code, result.error) });
        return;
      }
      const transcript = typeof result.text === 'string' ? result.text.trim() : '';
      if (!transcript) {
        setVoiceNotice({ tone: 'info', text: '没有听清这段话，草稿没有变化。可以再录一次。' });
        return;
      }
      const nextDraft = appendTranscript(text, transcript);
      setText(nextDraft);
      const limit = pet?.limits.message ?? Number.MAX_SAFE_INTEGER;
      if (countChars(nextDraft) > limit) {
        setVoiceNotice({
          tone: 'error',
          text: `转写已放进草稿，但超过了 ${limit} 字上限。请删短一些再发送。`,
        });
      } else {
        setVoiceNotice({
          tone: 'info',
          text: `已将官方语音转写放进草稿（${selection?.providerName || 'DSH 官方语音'}）。确认后再按发送。`,
        });
      }
      window.setTimeout(() => composer.current?.focus(), 0);
    } catch (error) {
      if (epoch !== transcriptionEpoch.current) return;
      if (error?.kind === 'cancelled') return;
      setVoiceNotice({
        tone: 'error',
        text: error?.kind ? recordingFailureText(error) : readableError(error),
      });
    } finally {
      if (epoch === transcriptionEpoch.current) {
        setVoicePhase('idle');
        setRecordSeconds(0);
      }
    }
  }

  const microphoneLabel = voicePhase === 'recording'
    ? '停止录音并用 DSH 官方语音转写'
    : voicePhase === 'starting'
      ? '正在打开麦克风'
      : voicePhase === 'transcribing'
        ? '正在用 DSH 官方语音转写'
        : !voiceReady.canRecord
          ? `语音输入未就绪：${voiceReady.text}`
          : `开始录音，用 DSH 官方语音输入转写（${voiceReady.providerName}）`;
  const microphoneTitle = voicePhase === 'recording'
    ? '点一下停止并转写'
    : voicePhase === 'starting'
      ? '正在打开麦克风…'
      : voicePhase === 'transcribing'
        ? '正在用 DSH 官方语音转写…'
        : voiceReady.canRecord
            ? `用 DSH 官方语音输入：${voiceReady.text}`
            : voiceReady.text;
  const windowScale = (pet?.sizePercent ?? 80) / 100;

  return (
    <div
      className="dafeiyu-app"
      style={{
        '--pet-scale': windowScale,
        width: `${100 / windowScale}vw`,
        height: `${100 / windowScale}vh`,
      }}
    >
      <div className="pet-window">
        <div className="pet-base" inert={settingsOpen || undefined}>
          {!pet ? (
            <div className="pet-boot" aria-live="polite">
              {loadError ? (
                <>
                  <div className="boot-mark" aria-hidden="true">…</div>
                  <h2>大肥鱼还没醒来</h2>
                  <p>{loadError}</p>
                  <p className="boot-note">数据没有被自动清空。修好文件或重试后，它还在原地。</p>
                  <button type="button" className="primary-button" onClick={readState} disabled={loading}>
                    {loading ? <><Spinner /> 正在重试…</> : '再试一次'}
                  </button>
                </>
              ) : (
                <>
                  <div className="boot-mark pet-breathe" aria-hidden="true">鱼</div>
                  <p>正在叫醒大肥鱼…</p>
                </>
              )}
            </div>
          ) : (
            <>
              <section
                className="pet-stage"
                aria-label={`${name}的动作`}
                inert={optionsOpen || undefined}
              >
                <button
                  ref={petButton}
                  type="button"
                  className="pet-tap"
                  onClick={openOptions}
                  onPointerDown={beginPetDrag}
                  onPointerMove={movePetDrag}
                  onPointerUp={(event) => finishPointerDrag(event.pointerId)}
                  onPointerCancel={(event) => finishPointerDrag(event.pointerId)}
                  onLostPointerCapture={(event) => finishPointerDrag(event.pointerId)}
                  aria-haspopup="dialog"
                  aria-expanded={optionsOpen}
                  aria-controls="pet-options"
                  aria-label={`打开${name}的对话与设置`}
                  title="点一下，和大肥鱼说话"
                >
                  <PetSprite action={visual} replay={animationEpoch} />
                </button>
              </section>

              {!optionsOpen && (sending || sendError || speechBubble || readingNotice) && (
                <div className="pet-speech-stack">
                  {sending ? (
                    <WhaleSpeechBubble
                      kind="typing"
                      role="status"
                      ariaLabel={`${name}正在想怎么回你`}
                    >
                      <span className="speech-dots" aria-hidden="true"><span /><span /><span /></span>
                    </WhaleSpeechBubble>
                  ) : sendError ? (
                    <WhaleSpeechBubble kind="error" role="alert">{sendError}</WhaleSpeechBubble>
                  ) : speechBubble ? (
                    <WhaleSpeechBubble kind="reply" role="status">
                      <span className="sr-only">{name}说：</span>
                      {speechBubble}
                      {readingNotice && (
                        <span
                          className={`pet-speech-note is-${readingNotice.tone}`}
                          role={readingNotice.tone === 'error' ? 'alert' : 'status'}
                        >
                          {readingNotice.text}
                        </span>
                      )}
                    </WhaleSpeechBubble>
                  ) : readingNotice ? (
                    <WhaleSpeechBubble
                      kind="notice"
                      role={readingNotice.tone === 'error' ? 'alert' : 'status'}
                    >
                      {readingNotice.text}
                    </WhaleSpeechBubble>
                  ) : null}
                </div>
              )}

              {optionsOpen && (
                <div className="pet-options-layer" onClick={closeOptions}>
                  <section
                    id="pet-options"
                    className="pet-options"
                    role="dialog"
                    aria-modal="false"
                    aria-label={`${name}的对话与设置`}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <header
                      className="pet-header"
                      data-tauri-drag-region="deep"
                      onPointerDown={beginDrag}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                    >
                      <div className="pet-identity">
                        <span className="pet-seal" aria-hidden="true">鱼</span>
                        <div className="pet-identity-copy">
                          <h1 className="pet-name">{name}</h1>
                          <p className={`pet-status${thinking ? ' is-busy' : ''}`} aria-live="polite">
                            <span className="status-dot" aria-hidden="true" />
                            {status}
                          </p>
                        </div>
                      </div>
                      <div className="pet-header-actions">
                        <button
                          type="button"
                          className={`operator-button${operatorMode ? ' is-on' : ''}`}
                          onClick={toggleOperatorMode}
                          disabled={!pet || sending || voicePhaseBusy}
                          aria-pressed={operatorMode}
                          aria-label={operatorMode ? '代办模式已开启，点击切回聊天' : '开启代办模式，把任务交给 DSH 执行'}
                          title={operatorMode
                            ? '代办模式已开启：消息会交给 DSH 会话执行。点击切回聊天。'
                            : '让大肥鱼把这件事交给 DSH 代办（只读体验版）'}
                        >
                          <span className="operator-seal" aria-hidden="true">代</span>
                          <span>{operatorMode ? '代办中' : '代办'}</span>
                        </button>
                        <button
                          ref={settingsButton}
                          type="button"
                          className="icon-button"
                          onClick={openSettings}
                          disabled={!pet || sending || voicePhaseBusy}
                          aria-label="打开名字、性格、大小、记忆与声音设置"
                          title={sending || voicePhaseBusy ? '等大肥鱼忙完再改设定' : '名字、性格、大小、记忆与声音'}
                        >
                          <SettingsIcon />
                        </button>
                        <button
                          type="button"
                          className="icon-button hide-button"
                          onClick={hide}
                          aria-label="把大肥鱼藏到 Folio 托盘"
                          title="藏到托盘，想见时从 Folio 托盘菜单找回来"
                        >
                          <span aria-hidden="true">—</span>
                        </button>
                        <button
                          type="button"
                          className="icon-button pet-options-close"
                          onClick={closeOptions}
                          aria-label="收起对话和设置"
                          title="收起（Esc）"
                        >
                          <CloseIcon />
                        </button>
                      </div>
                    </header>

                    {(pet.messages.length > 0 || sending) && (
                      <section className="pet-chat" aria-label={`与${name}的聊天记录`} ref={chatLog}>
                        <ol className="chat-list">
                          {pet.messages.map((message, index) => (
                            <li className={`chat-row ${message.role}`} key={`${index}-${message.role}`}>
                              {message.role === 'assistant' && (
                                <span className="chat-seal" aria-hidden="true">鱼</span>
                              )}
                              <div className="chat-bubble">
                                <span className="sr-only">
                                  {message.role === 'user' ? '你说：' : `${name}说：`}
                                </span>
                                {message.text}
                              </div>
                            </li>
                          ))}
                        </ol>
                        {sending && (
                          <div className="chat-row assistant typing-row" aria-label={`${name}正在想怎么回你`}>
                            <span className="chat-seal" aria-hidden="true">鱼</span>
                            <div className="typing-bubble" aria-hidden="true">
                              <span /><span /><span />
                            </div>
                          </div>
                        )}
                      </section>
                    )}

                    <footer className="pet-composer">
                      {voicePhaseBusy && (
                        <div className={`voice-bar is-${voicePhase}`} role="status" aria-live="polite">
                          <span className={`voice-dot${voicePhase === 'recording' ? ' is-live' : ''}`} aria-hidden="true" />
                          <span className="voice-bar-copy">
                            {voicePhase === 'starting'
                              ? '正在打开麦克风…'
                              : voicePhase === 'recording'
                                ? `正在听你说… ${elapsedText(recordSeconds)} / ${elapsedText(maxRecordSeconds)}`
                                : '正在用 DSH 官方语音转写…'}
                          </span>
                          <button type="button" className="voice-cancel" onClick={() => void cancelRecording()}>
                            取消
                          </button>
                        </div>
                      )}
                      {readingPhase !== 'idle' && (
                        <div className="voice-bar is-reading" role="status" aria-live="polite">
                          <span className="voice-dot is-speaking" aria-hidden="true" />
                          <span className="voice-bar-copy">
                            {readingPhase === 'preparing'
                              ? '正在用 DSH 官方语音准备朗读…'
                              : '正在朗读这条回复…'}
                          </span>
                          <button type="button" className="voice-cancel" onClick={stopReading}>
                            停止
                          </button>
                        </div>
                      )}
                      {voiceNotice && (
                        <p
                          className={`voice-notice is-${voiceNotice.tone}`}
                          role={voiceNotice.tone === 'error' ? 'alert' : 'status'}
                        >
                          {voiceNotice.text}
                        </p>
                      )}
                      {readingNotice && (
                        <p
                          className={`voice-notice is-${readingNotice.tone}`}
                          role={readingNotice.tone === 'error' ? 'alert' : 'status'}
                        >
                          {readingNotice.text}
                        </p>
                      )}
                      {sendError && (
                        <p className="compose-error" role="alert">{sendError}</p>
                      )}
                      {(operatorMode || operatorWaitSession) && !voicePhaseBusy && (
                        <div className="operator-hint">
                          {operatorMode && (
                            <>
                              <span>代办模式：会创建一个独立 DSH 会话执行；不勾选下方选项时只做只读检查。再点「代办中」可切回聊天。</span>
                              <label className="operator-write-toggle">
                                <input
                                  type="checkbox"
                                  checked={operatorWrite}
                                  onChange={(event) => setOperatorWrite(event.target.checked)}
                                  disabled={sending}
                                />
                                <span>允许本次修改默认工作区文件（仅 write/edit，不含终端）</span>
                              </label>
                            </>
                          )}
                          {operatorWaitSession && (
                            <div className="operator-wait-row">
                              <span>上次 DSH 代办还在运行。</span>
                              <span className="operator-wait-actions">
                                <button
                                  type="button"
                                  className="operator-wait-button"
                                  onClick={() => void waitForOperator()}
                                  disabled={sending}
                                >
                                  再等一分钟
                                </button>
                                <button
                                  type="button"
                                  className="operator-wait-button"
                                  onClick={() => void cancelOperator()}
                                  disabled={sending}
                                >
                                  取消代办
                                </button>
                              </span>
                            </div>
                          )}
                        </div>
                      )}
                      {!voicePhaseBusy && speechCatalog && !voiceReady.canRecord && !voiceNotice && (
                        <p className="voice-hint">语音输入未就绪：{voiceReady.text}</p>
                      )}
                      <form className="compose-card" onSubmit={sendMessage}>
                        <div className="compose-line">
                          <textarea
                            ref={composer}
                            className="compose-input"
                            value={text}
                            onChange={(event) => {
                              setText(event.target.value);
                              if (sendError) setSendError('');
                            }}
                            onKeyDown={handleComposerKeyDown}
                            placeholder={operatorMode ? `告诉${name}要代办什么…` : `对${name}说点什么…`}
                            rows={1}
                            disabled={sending || voicePhase === 'transcribing'}
                            aria-label={operatorMode ? '想把什么交给大肥鱼代办' : '想对大肥鱼说的话'}
                          />
                          <button
                            type="button"
                            className={`mic-button${voicePhase === 'recording' ? ' is-recording' : ''}`}
                            onClick={() => {
                              if (voicePhase === 'recording') void stopRecording();
                              else if (voicePhase === 'idle') void startRecording();
                            }}
                            disabled={sending
                              || voicePhase === 'starting'
                              || voicePhase === 'transcribing'
                              || (voicePhase === 'idle' && !voiceReady.canRecord)}
                            aria-label={microphoneLabel}
                            aria-pressed={voicePhase === 'recording'}
                            title={microphoneTitle}
                          >
                            {voicePhase === 'recording'
                              ? <StopIcon />
                              : voicePhase === 'starting' || voicePhase === 'transcribing'
                                ? <Spinner />
                                : <MicrophoneIcon />}
                          </button>
                          <button
                            type="submit"
                            className="send-button"
                            disabled={!canSend}
                            aria-label={sending ? '大肥鱼正在处理' : operatorMode ? '把这个代办交给 DSH 执行' : '发送消息'}
                            title={operatorMode ? '交给 DSH 代办（Enter）' : '发送（Enter）'}
                          >
                            {sending ? <Spinner /> : <SendIcon />}
                          </button>
                        </div>
                        <div className="compose-meta">
                          <span>Enter 发送 · Shift+Enter 换行</span>
                          <span className={tooLong ? 'is-over' : ''}>
                            {characterCount}/{pet.limits.message}
                          </span>
                        </div>
                      </form>
                    </footer>
                  </section>
                </div>
              )}
            </>
          )}
        </div>

        {settingsOpen && pet && (
          <SettingsSheet
            pet={pet}
            onClose={closeSettings}
            onChanged={setPet}
            voiceOutputStatus={voiceOutputStatus}
          />
        )}
      </div>
    </div>
  );
}
