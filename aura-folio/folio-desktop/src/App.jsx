import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  INITIAL_STATUS,
  STEP_LABELS,
  createLauncherClient,
  errorMessage,
  phaseNote,
  progressFor,
} from './launcher';

const client = createLauncherClient(invoke, window.location.href);

export function Mark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 48 48" role="presentation">
        <rect x="5" y="6" width="30" height="36" rx="6" className="mark-back" />
        <rect x="12" y="3" width="31" height="37" rx="6" className="mark-front" />
        <path d="M19 13h17M19 20h12M19 27h15" className="mark-lines" />
        <circle cx="36" cy="34" r="5" className="mark-seal" />
      </svg>
    </span>
  );
}

function StepIcon({ state }) {
  if (state === 'done') {
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="m5 10.2 3.1 3.1L15 6.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (state === 'active') return <span className="step-spinner" aria-hidden="true" />;
  if (state === 'paused') return <span className="step-pause" aria-hidden="true" />;
  if (state === 'error') {
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M10 5v6M10 14.5v.2" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
      </svg>
    );
  }
  return <span className="step-dot" aria-hidden="true" />;
}

function Seal({ phase }) {
  const label = phase === 'error' ? '!'
    : phase === 'upgrade' ? '↑'
      : phase === 'upgrading' ? '↻'
        : phase === 'existingHost' ? 'Ⅱ' : phase === 'ready' ? '✓' : 'F'
  return (
    <div className={`seal seal--${phase}`} aria-hidden="true">
      <span className="seal-halo" />
      <span className="seal-core">{label}</span>
    </div>
  )
}

export default function App() {
  const [status, setStatus] = useState(INITIAL_STATUS);
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState('');
  const statusRef = useRef(status);
  statusRef.current = status;

  useEffect(() => {
    let alive = true;
    let timer;
    client.registerShell().catch(() => {
      // Status polling still works; a late local URL can be registered on the
      // next mount. This is not a reason to interrupt startup.
    });
    const poll = async () => {
      try {
        const next = await client.status();
        if (alive && next && typeof next.phase === 'string') setStatus(next);
      } catch (error) {
        if (alive) setActionError(errorMessage(error));
      }
      if (alive) timer = window.setTimeout(poll, statusRef.current.phase === 'ready' ? 700 : 180);
    };
    poll();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, []);

  const act = useCallback(async (name, call) => {
    if (busy) return;
    setBusy(name);
    setActionError('');
    try {
      await call();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusy('');
    }
  }, [busy]);
  const retry = () => act('retry', client.retry);
  const openExisting = () => act('open', client.openExisting);
  const startUpgrade = () => act('upgrade', client.startUpgrade);

  const steps = progressFor(status);
  const phase = status.phase || 'checking';
  const showActions = phase === 'existingHost' || (phase === 'error' && status.canRetry);
  const existing = phase === 'existingHost';
  const upgrade = phase === 'upgrade' ? status.upgrade : null;

  return (
    <div className={`folio-shell phase-${phase}`}>
      <div className="backdrop" aria-hidden="true">
        <span className="backdrop-arc arc-one" />
        <span className="backdrop-arc arc-two" />
        <span className="backdrop-grain" />
      </div>

      <header className="topbar">
        <div className="brand">
          <Mark />
          <div className="brand-copy">
            <span className="brand-name">Folio</span>
            <span className="brand-sub">DESKTOP</span>
          </div>
        </div>
        <div className="version-chip">
          <span className="chip-dot" />
          本地启动器 <span className="mono">v{status.shellVersion || INITIAL_STATUS.shellVersion}</span>
        </div>
      </header>

      <main className="stage">
        <section className="intro" aria-label="Folio 介绍">
          <p className="eyebrow"><span>THE DESKTOP FOLIO</span><i /></p>
          <h1>把探索，<br />留在同一张<span className="ink-red">桌上</span>。</h1>
          <p className="lede">
            Folio 是官方 DSH 的桌面入口。对话、工具、权限和会话仍由同一个官方 Host 掌握，
            更合手的界面与工具，以官方插件的方式来到这里。
          </p>
          <div className="principles">
            <div><span className="principle-index">01</span><span>官方 Host</span><small>模型与会话不改写</small></div>
            <div><span className="principle-index">02</span><span>官方插件</span><small>增强在宿主内生效</small></div>
            <div><span className="principle-index">03</span><span>本地优先</span><small>只连接这一台电脑</small></div>
          </div>
          <p className="edition-line">TAURI 2 <i /> REACT <i /> RUST <span>—</span> <span className="mono">MMXXVI</span></p>
        </section>

        <section className={`status-card status-card--${phase}`} aria-live="polite" aria-atomic="true">
          <div className="card-topline">
            <span className="report-label"><i /> 启动记录</span>
            <span className="report-number mono">NO. 0003</span>
          </div>

          <div className="status-hero">
            <Seal phase={phase} />
            <div className="status-copy">
              <p className={`phase-note phase-note--${phase}`}>{phaseNote(status)}</p>
              <h2>{status.title}</h2>
              <p className="status-detail">{status.detail}</p>
            </div>
          </div>

          {!existing && (
            <ol className="steps" aria-label="启动进度">
              {STEP_LABELS.map((label, index) => (
                <li key={label} className={`step step--${steps[index]}`} aria-current={steps[index] === 'active' ? 'step' : undefined}>
                  <span className="step-marker"><StepIcon state={steps[index]} /></span>
                  <span className="step-label">{label}</span>
                  <span className="step-state">{steps[index] === 'done' ? '完成' : steps[index] === 'active' ? '进行中' : steps[index] === 'error' ? '未完成' : '等待'}</span>
                </li>
              ))}
            </ol>
          )}

          {existing && (
            <div className="existing-note">
              <div className="port-card">
                <span>正在监听的官方 Host</span>
                <strong className="mono">127.0.0.1:{status.port ?? '—'}</strong>
              </div>
              <p>Folio 没有停止、重启或改写它。增强插件只有在 Folio 自己启动 Host 时才装载；已有 Host 是什么状态，这里就保持什么状态。</p>
            </div>
          )}

          {upgrade && (
            <div className="upgrade-offer">
              <div className="upgrade-route">
                <span>当前官方 DSH <strong className="mono">v{upgrade.currentVersion}</strong></span>
                <span aria-hidden="true">→</span>
                <span>目标 <strong className="mono">v{upgrade.targetVersion}</strong></span>
                <small>{upgrade.installLabel}</small>
              </div>
              <p>
                点按钮后才会开始：先核对没有正在运行的官方 Host，再备份 DSH 的持久数据（会话、附件、配置、技能、语音模型与旧备份等；不含顶层缓存、日志与临时目录）和旧程序。
                自动恢复不会还原这些被排除的顶层目录，它们当前的内容会被移除。
                只有备份写回并通过校验，才通过原 npm 前缀安装官方 latest。
                安装本身失败时只自动恢复旧程序，不回滚 DSH 数据；安装完成后的版本核对，或启动新版本 Host 的准备在就绪前失败时，会从已校验的备份恢复旧程序与数据。
                若检测到另一个官方 Host 正在运行或无法确认其状态，为避免干扰它可能正在写入的数据，Folio 不会自动恢复，而是保留新程序与备份并停止。
                Host 就绪后的写入不再自动回退。备份会保留在下方位置。
              </p>
              <p className="upgrade-path"><span>安装前缀</span><code title={upgrade.prefix}>{upgrade.prefix}</code></p>
              <p className="upgrade-path"><span>备份位置</span><code title={upgrade.backupRoot}>{upgrade.backupRoot}</code></p>
              <div className="actions">
                <button className="button button--primary" type="button" onClick={startUpgrade} disabled={Boolean(busy)}>
                  {busy === 'upgrade' ? '正在开始备份…' : '备份并升级 DSH'}
                  <span aria-hidden="true">↑</span>
                </button>
              </div>
            </div>
          )}

          {phase === 'upgrading' && (
            <p className="upgrade-progress">
              正在受保护地升级官方 DSH。备份完成且校验通过前不会改动安装；请保持 Folio 打开。
            </p>
          )}

          {actionError && (
            <p className="action-error" role="alert">{actionError}</p>
          )}

          {showActions && (
            <div className="actions">
              {existing && (
                <button className="button button--primary" type="button" onClick={openExisting} disabled={Boolean(busy)}>
                  {busy === 'open' ? '正在打开…' : '用默认浏览器打开'}
                  <span aria-hidden="true">↗</span>
                </button>
              )}
              <button className={`button ${existing ? 'button--secondary' : 'button--primary'}`} type="button" onClick={retry} disabled={Boolean(busy)}>
                {busy === 'retry' ? '正在重新检查…' : existing ? '重新检测' : '再试一次'}
                {!existing && <span aria-hidden="true">↻</span>}
              </button>
            </div>
          )}

          {phase === 'error' && (
            <p className="error-footnote">原始错误不会发起强制安装，也不会触碰其他 DSH 进程。</p>
          )}

          <div className="card-foot">
            <dl>
              <div><dt>PROFILE</dt><dd className="mono">{status.profile || 'web'}</dd></div>
              <div><dt>OFFICIAL DSH</dt><dd className="mono">{status.dshVersion ? `v${status.dshVersion}` : '待核对'}</dd></div>
              <div><dt>FOLIO PLUGINS</dt><dd className="mono">{status.pluginCount ? `${status.pluginCount} 项已核对` : '待装载'}</dd></div>
            </dl>
            {status.home && <p className="home-path" title={status.home}><span>DSH_HOME</span><code>{status.home}</code></p>}
          </div>
        </section>
      </main>

      <footer className="page-foot">
        <span> explorations, kept on one desk.</span>
        <span className="foot-local"><i /> 仅本机 loopback 连接</span>
      </footer>
    </div>
  );
}
