import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Mark } from './App';
import { errorMessage } from './launcher.js';
import {
  UPDATE_EVENT,
  allowsAction,
  formatBytes,
  journeyFor,
  preferSnapshot,
  progressFor,
  stageMeta,
} from './updater.js';
import './updater.css';

const LOADING_VIEW = {
  revision: 0,
  stage: 'checking',
  currentVersion: '',
  targetVersion: null,
  heading: '正在打开更新窗口',
  detail: '正在读取这次检查的状态。',
  source: null,
  notes: null,
  receivedBytes: 0,
  totalBytes: null,
  percent: null,
  actions: [],
};

const JOURNEY_LABELS = ['下载更新', '校验签名', '安装'];

function CloseGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="m5 5 10 10M15 5 5 15" />
    </svg>
  );
}

function ActionGlyph({ id }) {
  if (id === 'download') return <span aria-hidden="true">↓</span>;
  if (id === 'install') return <span aria-hidden="true">↻</span>;
  return null;
}

function Journey({ journey }) {
  return (
    <ol className="update-journey" aria-label="更新进度">
      {JOURNEY_LABELS.map((label, index) => {
        const state = journey.states[index];
        return (
          <li
            key={label}
            className={`update-journey-step is-${state}`}
            aria-current={journey.active === index ? 'step' : undefined}
          >
            <span className="journey-marker" aria-hidden="true">
              {state === 'done' ? '✓' : index + 1}
            </span>
            <span>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

function TransferMeter({ view, progress }) {
  const downloading = view.stage === 'downloading';
  const value = progress.kind === 'determinate' ? progress.value : undefined;
  const accessibleValue = downloading
    ? progress.kind === 'determinate'
      ? `${value}%`
      : `已接收 ${formatBytes(view.receivedBytes)}`
    : '正在校验签名';
  return (
    <div className={`update-meter update-meter--${progress.kind}`}>
      <div className="update-meter-head" aria-hidden="true">
        <span>{downloading ? '接收更新包' : '核验发布者签名'}</span>
        <strong className="mono">
          {downloading && progress.kind === 'determinate' ? `${value}%` : null}
          {downloading && progress.kind === 'indeterminate' ? '大小未知' : null}
          {!downloading ? 'Minisign' : null}
        </strong>
      </div>
      <div
        className="update-meter-track"
        role="progressbar"
        aria-label={downloading ? '下载进度' : '签名校验进度'}
        aria-valuemin={downloading ? 0 : undefined}
        aria-valuemax={downloading ? 100 : undefined}
        aria-valuenow={value}
        aria-valuetext={accessibleValue}
      >
        <span style={value === undefined ? undefined : { width: `${value}%` }} />
      </div>
      <div className="update-meter-foot" aria-hidden="true">
        <span className="mono">
          {downloading
            ? progress.kind === 'determinate' ? 'DOWNLOAD' : 'UNKNOWN LENGTH'
            : 'VERIFYING'}
        </span>
        <span>
          {downloading
            ? `已接收 ${formatBytes(view.receivedBytes)}${view.totalBytes ? ` / ${formatBytes(view.totalBytes)}` : ''}`
            : `已接收 ${formatBytes(view.receivedBytes)} · 当前版本尚未改动`}
        </span>
      </div>
    </div>
  );
}

export default function UpdateApp() {
  const [view, setView] = useState(null);
  const [connectionError, setConnectionError] = useState('');
  const [pending, setPending] = useState('');
  const [actionError, setActionError] = useState('');
  const receive = useCallback((next) => {
    setView((current) => preferSnapshot(current, next));
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten;
    (async () => {
      try {
        const stop = await listen(UPDATE_EVENT, (event) => {
          if (!disposed) receive(event.payload);
        });
        if (disposed) {
          stop();
          return;
        }
        unlisten = stop;
      } catch (error) {
        if (!disposed) setConnectionError(errorMessage(error));
      }
      try {
        const initial = await invoke('updater_state');
        if (!disposed) receive(initial);
      } catch (error) {
        if (!disposed) setConnectionError(errorMessage(error));
      }
    })();
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [receive]);

  // A new native snapshot closes the click's busy state. A rejection without
  // a new snapshot restores the buttons and explains the refusal inline.
  useEffect(() => {
    setPending('');
    setActionError('');
  }, [view?.revision]);

  const choose = useCallback(async (id) => {
    if (pending || !allowsAction(view, id)) return;
    setPending(id);
    setActionError('');
    try {
      await invoke('updater_action', { action: id });
    } catch (error) {
      setPending('');
      setActionError(errorMessage(error));
    }
  }, [pending, view]);

  // Esc is the quiet alternative only when the worker offered a dismissal.
  // During check/download/verify/install handoff those actions are absent.
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && allowsAction(view, 'dismiss')) choose('dismiss');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [choose, view]);

  // Initial focus follows the same hierarchy as the native dialog: the main
  // action for informational choices, but the later ("稍后") button for the
  // consequential install confirmation. Progress never steals focus.
  useEffect(() => {
    if (!view?.actions?.length) return undefined;
    const target = view.stage === 'ready'
      ? view.actions.find((item) => item.id === 'dismiss')
      : view.actions[0];
    if (!target) return undefined;
    const frame = requestAnimationFrame(() => {
      document.querySelector(`[data-update-action="${target.id}"]`)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [view?.actions, view?.revision, view?.stage]);

  const visible = view || LOADING_VIEW;
  const meta = stageMeta(view?.stage);
  const progress = progressFor(view);
  const journey = journeyFor(view);
  const canDismiss = Boolean(view) && allowsAction(view, 'dismiss') && !pending;
  const showTransfer = view?.stage === 'downloading' || view?.stage === 'verifying';
  const glyph = view?.stage === 'downloading'
    ? (Number.isInteger(view.percent) ? `${view.percent}%` : '…')
    : meta.glyph;
  const busy = ['checking', 'downloading', 'verifying', 'installing'].includes(visible.stage);

  return (
    <div className={`update-shell update-shell--${visible.stage}`}>
      <div className="backdrop" aria-hidden="true">
        <span className="backdrop-arc arc-one" />
        <span className="backdrop-arc arc-two" />
        <span className="backdrop-grain" />
      </div>

      <header className="update-bar" data-tauri-drag-region="deep">
        <div className="brand update-brand" data-tauri-drag-region="deep">
          <Mark />
          <div className="brand-copy" data-tauri-drag-region="deep">
            <span className="brand-name">Folio</span>
            <span className="brand-sub">UPDATES</span>
          </div>
        </div>
        <span className="update-bar-title" data-tauri-drag-region="deep">保持更新，章法如常。</span>
        <button
          className="update-close"
          type="button"
          onClick={() => choose('dismiss')}
          disabled={!canDismiss}
          aria-label={canDismiss ? '关闭更新窗口' : '更新进行中，暂时不能关闭'}
          title={canDismiss ? '关闭更新窗口' : '更新进行中，暂时不能关闭'}
        >
          <CloseGlyph />
        </button>
      </header>

      <section
        className={`update-sheet update-sheet--${visible.stage}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-heading"
        aria-describedby="update-detail"
        aria-busy={busy}
      >
        <div className="update-overline">
          <span><i aria-hidden="true" /> FOLIO UPDATE <b>/</b> {meta.section}</span>
          <span className="mono">{meta.english} · {meta.number}</span>
        </div>

        <div className="update-hero">
          <span className={`seal update-seal update-seal--${meta.tone}`} aria-hidden="true">
            <span className="seal-halo" />
            <span className="seal-core">{glyph}</span>
          </span>
          <div className="update-title">
            <h1 id="update-heading">{visible.heading}</h1>
            {view?.targetVersion && (
              <div
                className="update-versions"
                aria-label={`从 v${view.currentVersion} 更新到 v${view.targetVersion}`}
              >
                <span className="update-version">
                  <small>当前</small><strong className="mono">v{view.currentVersion}</strong>
                </span>
                <span className="version-bridge" aria-hidden="true"><i /></span>
                <span className="update-version update-version--target">
                  <small>目标</small><strong className="mono">v{view.targetVersion}</strong>
                </span>
              </div>
            )}
          </div>
        </div>

        {journey && <Journey journey={journey} />}

        {view?.notes && (
          <section className="update-notes" aria-labelledby="update-notes-heading">
            <div className="update-notes-head">
              <h2 id="update-notes-heading">本次更新</h2>
              <span className="mono">RELEASE NOTES</span>
            </div>
            <p tabIndex={0} aria-label="更新说明，可滚动阅读">{view.notes}</p>
          </section>
        )}

        <p className="update-detail" id="update-detail">{visible.detail}</p>

        {view?.source && (
          <p className="update-source">
            <span>实际来源</span>
            {view.source}
          </p>
        )}

        {showTransfer && progress && <TransferMeter view={view} progress={progress} />}

        {view?.actions?.length > 0 && (
          <div className="update-actions" role="group" aria-label="更新操作">
            {view.actions.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`button update-action update-action--${item.emphasis}`}
                data-update-action={item.id}
                onClick={() => choose(item.id)}
                disabled={Boolean(pending)}
                aria-busy={pending === item.id ? 'true' : undefined}
              >
                {pending === item.id ? `${item.label}…` : item.label}
                {pending !== item.id && <ActionGlyph id={item.id} />}
              </button>
            ))}
          </div>
        )}

        {actionError && <p className="update-action-error" role="alert">{actionError}</p>}
        {connectionError && (
          <p className="update-action-error" role="alert">更新窗口连接失败：{connectionError}</p>
        )}

        <footer className="update-colophon">
          <span><i aria-hidden="true" /> {meta.footnote}</span>
          <span className="mono">
            {visible.currentVersion ? `FOLIO v${visible.currentVersion}` : 'FOLIO DESKTOP'}
          </span>
        </footer>
      </section>

      <p className="update-sr-only" role="status">{visible.heading}</p>
    </div>
  );
}
