import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import manifest from './assets/manifest.v4.json';
import { ATLAS_SOURCES, PetSprite, petClipDuration } from './PetSprite.jsx';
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
import { preloadHitmasks } from './petHitmask.js';
import { buildWindowRegion } from './petHitRegion.js';
import {
  CALL_CONNECT_DELAY_MS,
  CALL_CONNECTED,
  CALL_DIALING,
  CALL_IDLE,
  IDLE_CALL,
  callElapsedSeconds,
  connectCallSession,
  hangUpCallSession,
  startCallSession,
} from './petCall.js';
import {
  WAKE_SEQUENCE,
  isNightTime,
  nightKeyFor,
  readAwakeNightKey,
  shouldStartSleep,
  writeAwakeNightKey,
} from './petSleep.js';
import {
  SPEECH_BUBBLE_TTL_MS,
  createVisibleEffectQueue,
  fallbackGreeting,
  greetingAlreadyShown,
  localGreetingPeriod,
  localTimeLabel,
  markGreetingShown,
} from './petUi.js';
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

function PhoneIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7.2 4.5 9.8 7a1.5 1.5 0 0 1 .2 1.9l-1.2 2a12.7 12.7 0 0 0 4.3 4.3l2-1.2a1.5 1.5 0 0 1 1.9.2l2.5 2.6a1.5 1.5 0 0 1 0 2.1l-.8.8a2.8 2.8 0 0 1-3.4.5A16.3 16.3 0 0 1 4.1 9.1a2.8 2.8 0 0 1 .5-3.4l.8-.8a1.4 1.4 0 0 1 1.8-.4Z" />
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

function SettingsSheet({
  pet,
  onClose,
  onChanged,
  voiceOutputStatus,
  onRequestDisable,
}) {
  const [name, setName] = useState(pet.profile.name);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [voiceSaving, setVoiceSaving] = useState(false);
  const [voiceMessage, setVoiceMessage] = useState('');
  const [voiceError, setVoiceError] = useState('');
  const [sizeSaving, setSizeSaving] = useState(false);
  const [sizeMessage, setSizeMessage] = useState('');
  const [sizeError, setSizeError] = useState('');
  const [proactiveSaving, setProactiveSaving] = useState(false);
  const [proactiveMessage, setProactiveMessage] = useState('');
  const [proactiveError, setProactiveError] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const nameInput = useRef(null);

  const limits = pet.limits;
  const trimmedName = name.trim();
  const nameLength = countChars(trimmedName);
  const nameError = nameLength === 0
    ? '名字不能为空。'
    : nameLength > limits.name
      ? `名字最多 ${limits.name} 个字。`
      : /[\p{Cc}]/u.test(trimmedName)
        ? '名字里不能有换行或其他控制字符。'
        : '';
  const busy = saving || clearing || voiceSaving || sizeSaving || proactiveSaving;
  const selectedSize = pet.sizePercent ?? 80;
  const dirty = trimmedName !== pet.profile.name;
  const canSave = dirty && !busy && !nameError;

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
      });
      setName(next.profile.name);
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
      setMessage('聊天记忆已清空，名字和其他设置仍然保留。');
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

  async function toggleProactiveGreeting(event) {
    const enabled = event.target.checked;
    setProactiveSaving(true);
    setProactiveMessage('');
    setProactiveError('');
    try {
      const next = await invoke('dafeiyu_set_proactive_greeting', { enabled });
      onChanged(next);
      setProactiveMessage(enabled
        ? '已打开主动打招呼。每天最多主动问候一次，睡眠和通话时不会打扰。'
        : '已关闭主动打招呼。');
    } catch (saveError) {
      setProactiveError(readableError(saveError));
    } finally {
      setProactiveSaving(false);
    }
  }

  return (
    <div className="settings-overlay" role="presentation">
      <section
        className="settings-panel"
        data-hit-region
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
      >
        <header className="settings-header">
          <div>
            <p className="settings-eyebrow">大肥鱼的小档案</p>
            <h2 id="settings-title">名字、大小、记忆与声音</h2>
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
          <section className="pet-enabled-section" aria-labelledby="pet-enabled-title">
            <div className="memory-heading">
              <div>
                <p className="settings-eyebrow">显示与活动</p>
                <h3 id="pet-enabled-title">显示大肥鱼</h3>
              </div>
              <label className="voice-switch">
                <input
                  type="checkbox"
                  role="switch"
                  checked={pet.enabled}
                  onChange={(event) => {
                    if (!event.target.checked) onRequestDisable();
                  }}
                  disabled={busy}
                  aria-describedby="pet-enabled-help"
                />
                <span className="voice-switch-track" aria-hidden="true"><span /></span>
                <span>{pet.enabled ? '已打开' : '已关闭'}</span>
              </label>
            </div>
            <p id="pet-enabled-help" className="memory-copy">
              关闭前会先确认并播放委屈动作；关闭后停止显示和活动。需要重新打开时，从托盘菜单选择「显示大肥鱼（桌宠开关）」。
            </p>
          </section>

          <hr className="settings-rule" />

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
                <p>确定清空全部 {pet.messages.length} 条消息吗？名字和其他设置会保留。</p>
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

          <section className="proactive-section" aria-labelledby="proactive-title">
            <div className="memory-heading">
              <div>
                <p className="settings-eyebrow">每天最多一次 · 默认打开</p>
                <h3 id="proactive-title">主动打招呼</h3>
              </div>
              <label className={`voice-switch${proactiveSaving ? ' is-saving' : ''}`}>
                <input
                  type="checkbox"
                  role="switch"
                  checked={pet.proactiveGreetingEnabled}
                  onChange={toggleProactiveGreeting}
                  disabled={busy}
                  aria-describedby="proactive-help"
                />
                <span className="voice-switch-track" aria-hidden="true"><span /></span>
                <span>{pet.proactiveGreetingEnabled ? '已打开' : '关闭'}</span>
              </label>
            </div>
            <p id="proactive-help" className="memory-copy">
              每天第一次见到你时，大肥鱼会主动用一句问候打个招呼。睡眠、通话、关闭确认或你正在操作面板时不会打扰；气泡 10 秒后自动收起，不会自动朗读。
            </p>
            {proactiveMessage && <p className="settings-message" role="status">{proactiveMessage}</p>}
            {proactiveError && <p className="settings-error" role="alert">{proactiveError}</p>}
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
  const [bubbleEpoch, setBubbleEpoch] = useState(0);
  const [sleepState, setSleepState] = useState('awake');
  const [clockNow, setClockNow] = useState(() => new Date());
  const [awakeNightKey, setAwakeNightKey] = useState(
    () => readAwakeNightKey(window.localStorage),
  );
  const [call, setCall] = useState(IDLE_CALL);
  const [callText, setCallText] = useState('');
  const [callNotice, setCallNotice] = useState('');
  const [callElapsed, setCallElapsed] = useState(0);
  const [disableConfirmOpen, setDisableConfirmOpen] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [disableError, setDisableError] = useState('');
  const [greetingPending, setGreetingPending] = useState(false);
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
  const callRef = useRef(IDLE_CALL);
  const callAttemptRef = useRef(0);
  const enabledRef = useRef(true);
  const confirmOpenRef = useRef(false);
  const pendingConfirmEffectsRef = useRef(null);
  if (!pendingConfirmEffectsRef.current) {
    pendingConfirmEffectsRef.current = createVisibleEffectQueue();
  }
  const preConfirmUiRef = useRef(null);
  const hitMaskRef = useRef(null);
  const regionFrameRef = useRef(0);
  const voicePurposeRef = useRef('draft');
  const greetingTokenRef = useRef(0);
  const greetingDayRef = useRef('');
  const readStateRef = useRef(null);
  const requestDisableRef = useRef(null);
  const scheduleRegionRef = useRef(null);
  enabledRef.current = pet?.enabled !== false;

  async function readState(silent = false) {
    if (!silent) setLoading(true);
    setLoadError('');
    try {
      const next = await invoke('dafeiyu_state');
      setPet(next);
      setClockNow(new Date());
    } catch (error) {
      setLoadError(readableError(error));
    } finally {
      if (!silent) setLoading(false);
    }
  }
  readStateRef.current = readState;

  useEffect(() => {
    void readState();
  }, []);

  useEffect(() => {
    let alive = true;
    let unlisteners = [];
    (async () => {
      try {
        const refresh = await listen('dafeiyu-state-changed', () => {
          void readStateRef.current?.(true);
        });
        const confirm = await listen('dafeiyu-request-disable', () => {
          requestDisableRef.current?.();
        });
        if (alive) unlisteners = [refresh, confirm];
        else {
          refresh();
          confirm();
        }
      } catch {
        // The 1s pending-disable poll below remains available if an event
        // permission is unavailable in an older shell.
      }
    })();
    const refreshOnFocus = () => {
      void readStateRef.current?.(true);
    };
    window.addEventListener('focus', refreshOnFocus);
    return () => {
      alive = false;
      window.removeEventListener('focus', refreshOnFocus);
      for (const unlisten of unlisteners) unlisten();
    };
  }, []);

  useEffect(() => {
    const tick = () => setClockNow(new Date());
    tick();
    const timer = window.setInterval(tick, 5000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useEffect(() => {
    if (!pet?.enabled) return undefined;
    const check = async () => {
      try {
        if (await invoke('dafeiyu_take_disable_request')) requestDisableRef.current?.();
      } catch {
        // The event listener is the primary path; polling only closes a race.
      }
    };
    const timer = window.setInterval(check, 1000);
    return () => window.clearInterval(timer);
  }, [pet?.enabled]);

  useEffect(() => {
    void preloadHitmasks(manifest, ATLAS_SOURCES).catch(() => undefined);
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
  const canSend = Boolean(pet)
    && !sending
    && !voicePhaseBusy
    && !greetingPending
    && text.trim().length > 0
    && !tooLong;
  const waking = sleepState === 'waking';
  const sleeping = sleepState === 'sleeping';
  const callActive = call.phase !== CALL_IDLE;
  const visual = disableConfirmOpen
    ? reaction
    : sleeping
      ? 'sleep'
      : waking
        ? (reaction === 'wake' || reaction === 'stretch' ? reaction : 'wake')
        : thinking
          ? 'think'
          : reaction;
  const dragged = reaction === 'drag';
  const maxRecordSeconds = Number(speechCatalog?.maxDurationSeconds) > 0
    ? Number(speechCatalog.maxDurationSeconds)
    : 120;
  const status = loading && !pet
    ? '正在醒来…'
    : loadError && !pet
      ? '暂时还没醒来'
      : sleeping
        ? '已经睡着了…'
        : waking
          ? '揉揉眼睛，起来了…'
          : call.phase === CALL_DIALING
            ? '正在接通电话…'
            : call.phase === CALL_CONNECTED
              ? `通话中 ${elapsedText(callElapsed)}`
              : greetingPending
                ? '正想先跟你问声好…'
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

  const syncWindowRegion = useCallback(async () => {
    if (document.querySelector('.dafeiyu-app')?.dataset.petEnabled === 'false') return
    const controls = []
    let animating = false
    for (const element of document.querySelectorAll('[data-hit-region]')) {
      if (!(element instanceof HTMLElement)) continue
      if (!element.getClientRects().length) continue
      const rect = element.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) controls.push(rect)
      if (element.getAnimations?.().some((animation) => animation.playState === 'running')) {
        animating = true
      }
    }
    const spriteRect = petButton.current
      ?.querySelector('.pet-sprite')
      ?.getBoundingClientRect() ?? null
    const rects = buildWindowRegion({
      mask: hitMaskRef.current,
      spriteRect,
      controls,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    })
    const nextFrame = () => {
      if (!animating) return
      window.requestAnimationFrame(() => { void syncWindowRegion() })
    }
    if (!rects.length) {
      nextFrame()
      return
    }
    try {
      await invoke('dafeiyu_set_hit_region', { rects })
    } catch {
      // Browser previews and non-Windows shells have no native region API.
    }
    nextFrame()
  }, [])

  const scheduleRegionUpdate = useCallback(() => {
    window.cancelAnimationFrame(regionFrameRef.current)
    regionFrameRef.current = window.requestAnimationFrame(() => {
      void syncWindowRegion()
    })
  }, [syncWindowRegion])
  scheduleRegionRef.current = scheduleRegionUpdate

  const handleHitmask = useCallback((mask) => {
    hitMaskRef.current = mask
    scheduleRegionUpdate()
  }, [scheduleRegionUpdate])

  useEffect(() => {
    scheduleRegionUpdate()
  })

  useEffect(() => {
    window.addEventListener('resize', scheduleRegionUpdate)
    const root = document.querySelector('.dafeiyu-app')
    let observer = null
    if (root && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(scheduleRegionUpdate)
      observer.observe(root)
    }
    return () => {
      window.removeEventListener('resize', scheduleRegionUpdate)
      observer?.disconnect()
    }
  }, [scheduleRegionUpdate, pet?.enabled, optionsOpen, settingsOpen, call.phase, disableConfirmOpen, speechBubble, loading])

  useEffect(() => {
    if (!speechBubble) return undefined
    const timer = window.setTimeout(() => {
      setSpeechBubble((current) => (current === speechBubble ? '' : current))
    }, SPEECH_BUBBLE_TTL_MS)
    return () => window.clearTimeout(timer)
  }, [speechBubble, bubbleEpoch])

  useEffect(() => {
    if (!readingNotice) return undefined
    const timer = window.setTimeout(() => setReadingNotice(null), SPEECH_BUBBLE_TTL_MS)
    return () => window.clearTimeout(timer)
  }, [readingNotice])

  useEffect(() => {
    if (!sendError) return undefined
    const timer = window.setTimeout(() => setSendError(''), SPEECH_BUBBLE_TTL_MS)
    return () => window.clearTimeout(timer)
  }, [sendError])

  useEffect(() => {
    if (!pet?.enabled || loading) return
    if (
      sleepState !== 'awake'
      || call.phase !== CALL_IDLE
      || disableConfirmOpen
      || optionsOpen
      || settingsOpen
      || sending
      || voicePhase !== 'idle'
    ) return
    if (!shouldStartSleep(clockNow, awakeNightKey)) return
    stopReading()
    setReadingNotice(null)
    setSpeechBubble('')
    setSendError('')
    setReaction('idle')
    setAnimationEpoch((epoch) => epoch + 1)
    setSleepState('sleeping')
  }, [
    clockNow,
    awakeNightKey,
    pet?.enabled,
    loading,
    sleepState,
    call.phase,
    disableConfirmOpen,
    optionsOpen,
    settingsOpen,
    sending,
    voicePhase,
  ])

  useEffect(() => {
    if (sleepState !== 'waking') return undefined
    const clip = reaction === 'wake' || reaction === 'stretch' ? reaction : WAKE_SEQUENCE[0]
    if (clip !== reaction) {
      setReaction(clip)
      setAnimationEpoch((epoch) => epoch + 1)
      return undefined
    }
    const duration = petClipDuration(clip)
    const timer = window.setTimeout(() => {
      if (clip === WAKE_SEQUENCE[0]) {
        setReaction(WAKE_SEQUENCE[1])
        setAnimationEpoch((epoch) => epoch + 1)
      } else {
        setReaction('idle')
        setAnimationEpoch((epoch) => epoch + 1)
        setSleepState('awake')
      }
    }, duration + 30)
    return () => window.clearTimeout(timer)
  }, [sleepState, reaction, animationEpoch])

  useEffect(() => {
    if (!disableConfirmOpen) return undefined
    if (reaction !== 'sorry' && reaction !== 'pout') return undefined
    const duration = petClipDuration(reaction)
    const timer = window.setTimeout(() => {
      if (!confirmOpenRef.current) return
      setReaction((current) => (current === 'sorry' ? 'pout' : 'sorry'))
      setAnimationEpoch((epoch) => epoch + 1)
    }, duration + 20)
    return () => window.clearTimeout(timer)
  }, [disableConfirmOpen, reaction, animationEpoch])

  useEffect(() => {
    if (call.phase !== CALL_DIALING) return undefined
    const attempt = call.attempt
    const timer = window.setTimeout(() => {
      if (callRef.current.phase !== CALL_DIALING || callRef.current.attempt !== attempt) return
      commitCall(connectCallSession(callRef.current, attempt, Date.now()))
      setCallNotice('接通了，可以说话或打字。')
      changeReaction('wave')
    }, CALL_CONNECT_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [call.phase, call.attempt])

  useEffect(() => {
    if (call.phase !== CALL_CONNECTED) {
      setCallElapsed(0)
      return undefined
    }
    const tick = () => setCallElapsed(callElapsedSeconds(callRef.current, Date.now()))
    tick()
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [call.phase, call.attempt])

  useEffect(() => {
    if (!pet?.enabled) {
      greetingTokenRef.current += 1
      return
    }
    if (
      !pet.proactiveGreetingEnabled
      || loading
      || sleepState !== 'awake'
      || isNightTime(clockNow)
      || greetingPending
      || sending
      || voicePhase !== 'idle'
      || call.phase !== CALL_IDLE
      || disableConfirmOpen
      || optionsOpen
      || settingsOpen
    ) return
    const dayKey = clockNow.toDateString()
    if (greetingAlreadyShown(window.localStorage, clockNow) || greetingDayRef.current === dayKey) return
    greetingDayRef.current = dayKey
    const token = greetingTokenRef.current + 1
    greetingTokenRef.current = token
    setGreetingPending(true)
    void (async () => {
      try {
        const result = await invoke('dafeiyu_greet', {
          localPeriod: localGreetingPeriod(clockNow),
          localTime: localTimeLabel(clockNow),
        })
        if (token !== greetingTokenRef.current || !enabledRef.current) return
        if (!result?.state || typeof result.greeting !== 'string' || !result.greeting.trim()) {
          throw new Error('主动问候通道返回了无法读取的结果。')
        }
        setPet((current) => (current ? { ...current, messages: result.state.messages } : result.state))
        showBubble(result.greeting)
        changeReaction('wave')
        markGreetingShown(window.localStorage, clockNow)
      } catch {
        if (token !== greetingTokenRef.current || !enabledRef.current) return
        showBubble(fallbackGreeting(pet.profile.name, clockNow))
        changeReaction('wave')
        markGreetingShown(window.localStorage, clockNow)
      } finally {
        if (token === greetingTokenRef.current) setGreetingPending(false)
      }
    })()
  }, [
    pet?.enabled,
    pet?.proactiveGreetingEnabled,
    pet?.profile.name,
    loading,
    sleepState,
    clockNow,
    greetingPending,
    sending,
    voicePhase,
    call.phase,
    disableConfirmOpen,
    optionsOpen,
    settingsOpen,
  ])

  useEffect(() => {
    if (sleepState === 'waking' || disableConfirmOpen) return undefined;
    if (reaction === 'idle' || thinking) return undefined;
    const duration = reaction === 'drag' ? 1200 : petClipDuration(reaction);
    if (!duration) {
      setReaction('idle');
      return undefined;
    }
    const timer = window.setTimeout(() => setReaction('idle'), duration + 50);
    return () => window.clearTimeout(timer);
  }, [reaction, animationEpoch, thinking, sleepState, disableConfirmOpen]);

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
    if (!enabledRef.current) return;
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
          if (reader.cancelled || !enabledRef.current) return;
          setReadingPhase('preparing');
          const result = await invoke('dafeiyu_speak', { request: { text: piece } });
          if (reader.cancelled || !enabledRef.current) return;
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
        if (reader.cancelled || !enabledRef.current) return;
        if (readerRef.current === reader) readerRef.current = null;
        setReadingPhase('idle');
      } catch (error) {
        if (reader.cancelled || !enabledRef.current) return;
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

  function showBubble(value) {
    setSpeechBubble(value);
    setBubbleEpoch((epoch) => epoch + 1);
  }

  function applyVisibleEffect(effect) {
    if (!effect) return;
    if (effect.error) {
      setSendError(effect.error);
      return;
    }
    if (effect.bubble) showBubble(effect.bubble);
    if (effect.reaction) changeReaction(effect.reaction);
    if (effect.readReply) readReply(effect.readReply);
  }

  function queueOrApplyEffect(effect) {
    const disposition = pendingConfirmEffectsRef.current.offer(effect, {
      enabled: enabledRef.current,
      confirming: confirmOpenRef.current,
    });
    if (disposition.visible) {
      applyVisibleEffect(effect);
    }
  }

  function commitCall(next) {
    callRef.current = next;
    setCall(next);
  }

  function startCall() {
    if (
      !pet?.enabled
      || callRef.current.phase !== CALL_IDLE
      || sleepState !== 'awake'
      || disableConfirmOpen
      || sending
      || voicePhase !== 'idle'
      || greetingPending
      || loading
    ) return;
    stopReading();
    setReadingNotice(null);
    callAttemptRef.current += 1;
    const next = startCallSession(
      callRef.current,
      { reaction, optionsOpen, speechBubble, sendError },
      Date.now(),
      callAttemptRef.current,
    );
    if (next === callRef.current) return;
    commitCall(next);
    setCallText('');
    setCallNotice('');
    setCallElapsed(0);
    setVoiceNotice(null);
    setOptionsOpen(false);
    setSpeechBubble('');
    setSendError('');
    setReaction('idle');
    window.setTimeout(() => petButton.current?.focus(), 0);
  }

  function hangUpCall(restore = true) {
    const current = callRef.current;
    if (current.phase === CALL_IDLE) return;
    commitCall(hangUpCallSession(current));
    setCallText('');
    setCallNotice('');
    setCallElapsed(0);
    setVoiceNotice(null);
    stopReading();
    setReadingNotice(null);
    voicePurposeRef.current = 'draft';
    if (voicePhase !== 'idle') void cancelRecording();
    if (restore) {
      const pre = current.preCall;
      if (pre) {
        setOptionsOpen(Boolean(pre.optionsOpen));
        setReaction(pre.reaction ?? 'idle');
        setAnimationEpoch((epoch) => epoch + 1);
        setSpeechBubble(pre.speechBubble ?? '');
        if (pre.speechBubble) setBubbleEpoch((epoch) => epoch + 1);
        setSendError(pre.sendError ?? '');
      }
    }
    window.setTimeout(() => petButton.current?.focus(), 0);
  }

  async function submitCallMessage(rawText, { fromVoice = false } = {}) {
    const trimmed = rawText.trim();
    const current = callRef.current;
    if (
      !trimmed
      || current.phase !== CALL_CONNECTED
      || sending
      || (!fromVoice && voicePhase !== 'idle')
      || !pet
    ) return;
    if (countChars(trimmed) > pet.limits.message) {
      setSendError(`一句话最多 ${pet.limits.message} 个字。`);
      return;
    }
    const attempt = current.attempt;
    stopReading();
    setReadingNotice(null);
    if (pet.voiceOutputEnabled) primeAudio();
    setSending(true);
    setSendError('');
    setSpeechBubble('');
    setCallText('');
    setCallNotice('正在想怎么回你…');
    setReaction('idle');
    try {
      const next = await invoke('dafeiyu_send', { text: trimmed });
      if (!enabledRef.current) return;
      if (callRef.current.phase !== CALL_CONNECTED || callRef.current.attempt !== attempt) return;
      const reply = next.messages[next.messages.length - 1]?.text ?? '';
      setPet(next);
      showBubble(reply);
      setCallNotice(next.voiceOutputEnabled
        ? '回复到了，正在说给你听…'
        : '回复到了，文字显示在上方气泡里。');
      changeReaction('happy');
      if (next.voiceOutputEnabled && reply) readReply(reply);
    } catch (error) {
      if (
        enabledRef.current
        && callRef.current.phase === CALL_CONNECTED
        && callRef.current.attempt === attempt
      ) {
        setCallNotice('');
        setSendError(readableError(error));
      }
    } finally {
      setSending(false);
    }
  }

  function wakePet() {
    if (
      sleepState !== 'sleeping'
      || disableConfirmOpen
      || callRef.current.phase !== CALL_IDLE
      || loading
    ) return;
    const key = nightKeyFor(clockNow);
    if (key) {
      setAwakeNightKey(key);
      writeAwakeNightKey(window.localStorage, key);
    }
    stopReading();
    setReadingNotice(null);
    setSpeechBubble('');
    setSendError('');
    setOptionsOpen(false);
    setSettingsOpen(false);
    setSleepState('waking');
    setReaction(WAKE_SEQUENCE[0]);
    setAnimationEpoch((epoch) => epoch + 1);
  }

  function requestDisable() {
    // A tray click or duplicate event must never queue a second dialog after
    // the user answers this one. Consume any pending native request here.
    void invoke('dafeiyu_take_disable_request').catch(() => undefined);
    if (!pet?.enabled || confirmOpenRef.current) return;
    confirmOpenRef.current = true;
    greetingTokenRef.current += 1;
    setGreetingPending(false);
    stopReading();
    setReadingNotice(null);
    if (voicePhase !== 'idle') void cancelRecording();
    if (sleepState === 'waking') setSleepState('awake');
    const activeCall = callRef.current.phase !== CALL_IDLE;
    const callPre = activeCall ? callRef.current.preCall : null;
    if (activeCall) hangUpCall(false);
    const base = activeCall && callPre
      ? {
          reaction: callPre.reaction ?? 'idle',
          optionsOpen: Boolean(callPre.optionsOpen),
          settingsOpen: false,
          speechBubble: callPre.speechBubble ?? '',
          sendError: callPre.sendError ?? '',
        }
      : { reaction, optionsOpen, settingsOpen, speechBubble, sendError };
    preConfirmUiRef.current = base;
    pendingConfirmEffectsRef.current.clear();
    setOptionsOpen(false);
    setSettingsOpen(false);
    setSpeechBubble('');
    setSendError('');
    setDisableError('');
    setDisableConfirmOpen(true);
    setReaction('sorry');
    setAnimationEpoch((epoch) => epoch + 1);
  }

  function cancelDisable() {
    if (disabling) return;
    confirmOpenRef.current = false;
    setDisableConfirmOpen(false);
    setDisableError('');
    setDisabling(false);
    const base = preConfirmUiRef.current;
    if (base) {
      setSettingsOpen(Boolean(base.settingsOpen));
      setOptionsOpen(Boolean(base.optionsOpen) && !base.settingsOpen);
      setReaction(base.reaction ?? 'idle');
      setAnimationEpoch((epoch) => epoch + 1);
      setSpeechBubble(base.speechBubble ?? '');
      if (base.speechBubble) setBubbleEpoch((epoch) => epoch + 1);
      setSendError(base.sendError ?? '');
    }
    const pending = pendingConfirmEffectsRef.current.drain();
    for (const effect of pending) applyVisibleEffect(effect);
  }

  async function confirmDisable() {
    if (disabling) return;
    setDisabling(true);
    setDisableError('');
    try {
      const next = await invoke('dafeiyu_set_enabled', { enabled: false });
      enabledRef.current = next?.enabled !== false;
      setDisabling(false);
      setPet(next);
    } catch (error) {
      setDisableError(readableError(error));
      setDisabling(false);
    }
  }

  function openOptions(event) {
    // A drag starts on the same button as a click. Keep only the click that
    // follows a real short press; keyboard activation has detail === 0.
    if (skipPetClick.current && (event?.detail ?? 0) > 0) {
      skipPetClick.current = false;
      return;
    }
    if (!pet || sleeping || waking || callActive || disableConfirmOpen) return;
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
    if (
      event.button !== 0
      || event.isPrimary === false
      || sleeping
      || waking
      || callActive
      || disableConfirmOpen
    ) return;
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
    if (
      !trimmed
      || sending
      || voicePhaseBusy
      || !pet
      || greetingPending
      || callRef.current.phase !== CALL_IDLE
    ) return;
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
          queueOrApplyEffect({ error: operatorOutcomeText(outcome) });
          return;
        }
        setText('');
        setOperatorMode(false);
        setOperatorWaitSession(outcome.status === 'waiting' && outcome.sessionId ? outcome.sessionId : '');
        queueOrApplyEffect({
          bubble: operatorOutcomeText(outcome),
          reaction: outcome.status === 'replied' ? 'happy' : 'idle',
          readReply: outcome.status === 'replied' && outcome.reply && pet.voiceOutputEnabled
            ? outcome.reply
            : '',
        });
        return;
      }
      const next = await invoke('dafeiyu_send', { text: trimmed });
      const reply = next.messages[next.messages.length - 1]?.text ?? '';
      setText('');
      if (!enabledRef.current) return;
      setPet(next);
      queueOrApplyEffect({
        bubble: reply,
        reaction: 'happy',
        readReply: next.voiceOutputEnabled && reply ? reply : '',
      });
    } catch (error) {
      queueOrApplyEffect({ error: readableError(error) });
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
        queueOrApplyEffect({ error: operatorOutcomeText(outcome) });
        return;
      }
      setOperatorWaitSession(outcome.status === 'waiting' && outcome.sessionId ? outcome.sessionId : '');
      queueOrApplyEffect({
        bubble: operatorOutcomeText(outcome),
        reaction: outcome.status === 'replied' ? 'happy' : 'idle',
        readReply: outcome.status === 'replied' && outcome.reply && pet.voiceOutputEnabled
          ? outcome.reply
          : '',
      });
    } catch (error) {
      queueOrApplyEffect({ error: readableError(error) });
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
        queueOrApplyEffect({ error: operatorOutcomeText(outcome) });
        return;
      }
      setOperatorWaitSession('');
      setOperatorMode(false);
      queueOrApplyEffect({ bubble: operatorOutcomeText(outcome), reaction: 'idle' });
    } catch (error) {
      queueOrApplyEffect({ error: readableError(error) });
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

  function hide() {
    requestDisable();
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
    voicePurposeRef.current = 'draft';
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
    const callVoice = voicePurposeRef.current === 'call';
    if (callVoice && callRef.current.phase !== CALL_CONNECTED) return;
    if (!callVoice && callRef.current.phase !== CALL_IDLE) return;
    if (!voiceReady.canRecord) {
      setVoiceNotice({ tone: 'error', text: voiceReady.text });
      voicePurposeRef.current = 'draft';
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
        voicePurposeRef.current = 'draft';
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
      voicePurposeRef.current = 'draft';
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
      if (voicePurposeRef.current === 'call') {
        setVoicePhase('idle');
        setRecordSeconds(0);
        await submitCallMessage(transcript, { fromVoice: true });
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

  function startDraftRecording() {
    voicePurposeRef.current = 'draft';
    void startRecording();
  }

  function startCallRecording() {
    if (callRef.current.phase !== CALL_CONNECTED || sending || voicePhase !== 'idle') return;
    voicePurposeRef.current = 'call';
    void startRecording();
  }

  useEffect(() => {
    if (pet?.enabled !== false) return;
    greetingTokenRef.current += 1;
    setGreetingPending(false);
    stopReading();
    setReadingNotice(null);
    if (voicePhase !== 'idle') void cancelRecording();
    setOptionsOpen(false);
    setSettingsOpen(false);
    confirmOpenRef.current = false;
    pendingConfirmEffectsRef.current.clear();
    setDisableConfirmOpen(false);
    setDisableError('');
    setDisabling(false);
    if (callRef.current.phase !== CALL_IDLE) {
      commitCall(hangUpCallSession(callRef.current));
      setCallText('');
      setCallNotice('');
      setCallElapsed(0);
    }
    setSpeechBubble('');
    setSendError('');
    setReaction('idle');
    setSleepState('awake');
  }, [pet?.enabled]);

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
  const canStartCall = Boolean(pet?.enabled)
    && sleepState === 'awake'
    && !callActive
    && !sending
    && !voicePhaseBusy
    && !greetingPending
    && !disableConfirmOpen
    && !loading;
  requestDisableRef.current = requestDisable;

  return (
    <div
      className="dafeiyu-app"
      data-pet-enabled={pet?.enabled === false ? 'false' : 'true'}
      style={{
        '--pet-scale': windowScale,
        width: `${100 / windowScale}vw`,
        height: `${100 / windowScale}vh`,
      }}
    >
      <div className="pet-window">
        <div className="pet-base" inert={settingsOpen || disableConfirmOpen || undefined}>
          {!pet ? (
            <div className="pet-boot" data-hit-region aria-live="polite">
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
          ) : !pet.enabled ? null : (
            <>
              <section
                className="pet-stage"
                aria-label={`${name}的动作`}
                inert={optionsOpen || callActive || disableConfirmOpen || undefined}
              >
                <button
                  ref={petButton}
                  type="button"
                  className="pet-tap"
                  onClick={(event) => {
                    if (sleeping) {
                      if (skipPetClick.current && (event?.detail ?? 0) > 0) {
                        skipPetClick.current = false;
                        return;
                      }
                      wakePet();
                      return;
                    }
                    openOptions(event);
                  }}
                  onPointerDown={beginPetDrag}
                  onPointerMove={movePetDrag}
                  onPointerUp={(event) => finishPointerDrag(event.pointerId)}
                  onPointerCancel={(event) => finishPointerDrag(event.pointerId)}
                  onLostPointerCapture={(event) => finishPointerDrag(event.pointerId)}
                  aria-haspopup={sleeping || waking ? undefined : 'dialog'}
                  aria-expanded={sleeping || waking ? undefined : optionsOpen}
                  aria-controls={sleeping || waking ? undefined : 'pet-options'}
                  aria-label={sleeping
                    ? `唤醒${name}`
                    : waking
                      ? `${name}正在醒来`
                      : `打开${name}的对话与设置`}
                  title={sleeping
                    ? '点一下，叫醒大肥鱼'
                    : waking
                      ? '正在揉眼睛、起身…'
                      : '点一下，和大肥鱼说话'}
                >
                  <PetSprite
                    action={visual}
                    replay={animationEpoch}
                    onHitmask={handleHitmask}
                  />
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
                    data-hit-region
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
                          aria-label="打开名字、大小、记忆与声音设置"
                          title={sending || voicePhaseBusy ? '等大肥鱼忙完再改设定' : '名字、大小、记忆与声音'}
                        >
                          <SettingsIcon />
                        </button>
                        <button
                          type="button"
                          className="icon-button hide-button"
                          onClick={hide}
                          aria-label="关闭大肥鱼（会先确认）"
                          title="关闭大肥鱼（会先确认；可从托盘重新打开）"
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
                            className="call-button"
                            onClick={startCall}
                            disabled={!canStartCall}
                            aria-label={`给${name}打电话（应用内语音或文字通话）`}
                            title={canStartCall
                              ? '应用内语音/文字通话，不拨打真实电话号码'
                              : '现在不能发起通话'}
                          >
                            <PhoneIcon />
                          </button>
                          <button
                            type="button"
                            className={`mic-button${voicePhase === 'recording' ? ' is-recording' : ''}`}
                            onClick={() => {
                              if (voicePhase === 'recording') void stopRecording();
                              else if (voicePhase === 'idle') startDraftRecording();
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

              {callActive && (
                <div className="pet-call-layer">
                  <section
                    className="pet-call-panel"
                    data-hit-region
                    role="dialog"
                    aria-label={`与${name}的通话`}
                  >
                    <header className="pet-call-header">
                      <div className="pet-call-identity">
                        <span className={`call-dot is-${call.phase}`} aria-hidden="true" />
                        <div>
                          <p className="settings-eyebrow">应用内通话 · 不拨打真实电话</p>
                          <h2 className="pet-call-title">
                            {call.phase === CALL_DIALING
                              ? `正在给${name}打电话…`
                              : `和${name}通话中`}
                          </h2>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="call-hangup"
                        onClick={() => hangUpCall()}
                        aria-label="挂断电话"
                        title="挂断并回到通话前的状态"
                      >
                        挂断
                      </button>
                    </header>
                    <div className="pet-call-body">
                      <div className="pet-call-status" role="status" aria-live="polite">
                        <span>
                          {call.phase === CALL_DIALING
                            ? '正在接通…'
                            : `通话中 ${elapsedText(callElapsed)}`}
                        </span>
                        {callNotice && <span className="pet-call-notice">{callNotice}</span>}
                      </div>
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
                      {voiceNotice && (
                        <p
                          className={`voice-notice is-${voiceNotice.tone}`}
                          role={voiceNotice.tone === 'error' ? 'alert' : 'status'}
                        >
                          {voiceNotice.text}
                        </p>
                      )}
                      {call.phase === CALL_CONNECTED && (
                        <form
                          className="call-compose"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void submitCallMessage(callText);
                          }}
                        >
                          <input
                            className="settings-input call-input"
                            value={callText}
                            onChange={(event) => {
                              setCallText(event.target.value);
                              if (sendError) setSendError('');
                            }}
                            placeholder={voiceReady.canRecord
                              ? `对${name}说点什么，或点麦克风说话…`
                              : `对${name}说点什么…`}
                            disabled={sending || voicePhase === 'transcribing'}
                            aria-label="通话中输入想说的话"
                          />
                          <button
                            type="button"
                            className={`mic-button${voicePhase === 'recording' ? ' is-recording' : ''}`}
                            onClick={() => {
                              if (voicePhase === 'recording') void stopRecording();
                              else if (voicePhase === 'idle') startCallRecording();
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
                            disabled={!callText.trim() || sending || voicePhaseBusy}
                            aria-label="在通话中发送"
                            title="发送（Enter）"
                          >
                            {sending ? <Spinner /> : <SendIcon />}
                          </button>
                        </form>
                      )}
                      <p className="call-help">
                        {call.phase === CALL_DIALING
                          ? '正在把应用内对话和语音通道接起来，不会拨出真实电话号码。'
                          : pet?.voiceOutputEnabled
                            ? '可以对麦克风说话，也可以打字；回复会显示在气泡里，并按现有「回复朗读」设置尝试朗读。'
                            : voiceReady.canRecord
                              ? '可以对麦克风说话，也可以打字；回复会显示在气泡里。「回复朗读」关闭时不会出声。'
                              : '官方语音输入未就绪时仍可打字通话；回复会显示在气泡里。'}
                      </p>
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
                    </div>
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
            onRequestDisable={requestDisable}
          />
        )}

        {disableConfirmOpen && pet && (
          <div className="pet-confirm-layer" role="presentation">
            <section
              className="disable-confirm"
              data-hit-region
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="disable-confirm-title"
              aria-describedby="disable-confirm-help"
            >
              <span className="confirm-seal" aria-hidden="true">鱼</span>
              <p className="settings-eyebrow">先确认一下</p>
              <h2 id="disable-confirm-title">真的要把{name}关掉吗？</h2>
              <p id="disable-confirm-help" className="disable-confirm-copy">
                关掉后会停止显示和活动。想再见时，可以从托盘菜单选择「显示大肥鱼（桌宠开关）」重新打开。
              </p>
              {disableError && (
                <p className="settings-error" role="alert">{disableError}</p>
              )}
              <div className="disable-confirm-actions">
                <button
                  type="button"
                  className="primary-button"
                  onClick={cancelDisable}
                  disabled={disabling}
                  autoFocus
                >
                  再陪陪我
                </button>
                <button
                  type="button"
                  className="danger-button"
                  onClick={() => void confirmDisable()}
                  disabled={disabling}
                >
                  {disabling ? <><Spinner /> 正在关闭…</> : '确定关闭'}
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
