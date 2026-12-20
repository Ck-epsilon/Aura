import { useEffect, useRef, useState } from 'react';
import { api, chooseFile, chooseFolder, toFailure, friendlyError } from './api';
import { Icon } from './Icons';
import {
  DARK_QUERY, applyDocumentTheme, normalizeThemePreference, persistThemePreference,
  prefersDark, readThemePreference, resolveTheme,
} from './theme';
import {
  CRITERION_LABELS, OUTCOME_LABELS, criterionState, evidenceIsCurrent,
  evidenceRationale, fileTitle, formatDay, journeyState, linkedEvidence, makeTitle,
  newEvidenceId, rationaleFor, selectedCriterion, splitCriteria, themeFace,
} from './journey';

const uiError = (error, text) => ({ text: text || friendlyError(error), detail: toFailure(error).message });

function useFolioTheme() {
  const [preference, setPreference] = useState(() => readThemePreference(window.localStorage));
  const [systemDark, setSystemDark] = useState(prefersDark);
  const resolved = resolveTheme(preference, systemDark);
  useEffect(() => {
    const media = window.matchMedia(DARK_QUERY);
    const sync = () => setSystemDark(media.matches);
    sync();
    media.addEventListener?.('change', sync);
    return () => media.removeEventListener?.('change', sync);
  }, []);
  useEffect(() => { applyDocumentTheme(resolved); }, [resolved]);
  const setPreferenceValue = (next) => {
    const selected = normalizeThemePreference(next);
    setPreference(selected);
    persistThemePreference(selected, window.localStorage);
  };
  return { preference, resolved, setPreference: setPreferenceValue };
}

function Brand() {
  return <div className="brand" aria-label="Folio"><span className="brand-mark" aria-hidden="true">F</span><span className="brand-word">Folio</span></div>;
}

function ThemeCycle({ theme }) {
  const face = themeFace(theme.preference);
  const next = themeFace(face.next);
  return (
    <button type="button" className="icon-button theme-cycle" aria-label={`外观：${face.label}。切换为${next.label}`}
      title={`外观：${face.label} · 点击切换为${next.label}`} onClick={() => theme.setPreference(face.next)}>
      <Icon name={face.icon} size={17} />
    </button>
  );
}

function ErrorBanner({ error, onDismiss }) {
  if (!error) return null;
  return (
    <div className="error-banner" role="alert">
      <Icon name="alert" size={18} />
      <p title={error.detail || undefined}>{error.text}</p>
      {onDismiss && <button type="button" className="banner-close" aria-label="关闭提示" onClick={onDismiss}><Icon name="x" size={15} /></button>}
    </div>
  );
}

function StartComposer({ busy, onStart }) {
  const [text, setText] = useState('');
  const submit = async (event) => {
    event?.preventDefault();
    if (!text.trim() || busy) return;
    if (await onStart(text)) setText('');
  };
  return (
    <form className="composer" onSubmit={submit}>
      <textarea autoFocus aria-label="你想办成的事" value={text} onChange={(event) => setText(event.target.value)}
        placeholder="比如：把这周的客户反馈整理成一页，让团队看懂下一步该改什么。"
        onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) submit(event); }} />
      <div className="composer-foot">
        <span className="key-hint">Ctrl + Enter</span>
        <button type="submit" className="btn primary" disabled={busy || !text.trim()}>{busy ? '正在开始…' : '开始'}</button>
      </div>
    </form>
  );
}

function Welcome({ theme, info, busy, error, onStart, onOpen, onDismiss }) {
  return (
    <main className="welcome">
      <Brand />
      <div className="welcome-inner">
        <p className="eyebrow">欢迎使用 Folio</p>
        <h1>从一句话开始。</h1>
        <p className="welcome-lead">你现在想办成什么事？写一句就好。<br />接下来的每一步，Folio 只问你一件事。</p>
        <StartComposer busy={busy} onStart={onStart} />
        <ErrorBanner error={error} onDismiss={onDismiss} />
        <div className="welcome-foot">
          <span className="privacy-note"><Icon name="lock" size={13} />内容只保存在这台电脑</span>
          <div className="foot-actions">
            <button type="button" className="text-button" onClick={onOpen} disabled={busy}>打开已有文件夹</button>
            <ThemeCycle theme={theme} />
          </div>
        </div>
      </div>
      <span className="welcome-edition">版本 {info?.version || ''}</span>
    </main>
  );
}

function Loading() {
  return <main className="loading"><Brand /><span>正在打开你的工作台…</span></main>;
}

function Sidebar({ missions, selectedId, creating, theme, version, busy, onNew, onSelect, onUpdate }) {
  return (
    <aside className="sidebar" aria-label="导航">
      <Brand />
      <button type="button" className={`new-thought ${creating ? 'active' : ''}`} onClick={onNew} disabled={busy} aria-current={creating ? 'page' : undefined}>
        <Icon name="plus" size={16} />新的事
      </button>
      <div className="side-label">最近</div>
      <nav className="task-list" aria-label="事情">
        {missions.map((item) => (
          <button type="button" key={item.id} className={`task-link ${selectedId === item.id && !creating ? 'active' : ''}`}
            disabled={busy} aria-current={selectedId === item.id && !creating ? 'page' : undefined} onClick={() => onSelect(item.id)} title={item.title}>
            <span className={`task-dot status-${item.status}`} aria-hidden="true" />
            <span className="task-name">{item.title}</span>
          </button>
        ))}
        {!missions.length && <p className="side-empty">还没有记下的事。</p>}
      </nav>
      <div className="side-foot">
        <button type="button" className="version-link" onClick={onUpdate} aria-label={`Folio 版本 ${version}，检查更新`}>版本 {version} · 检查更新</button>
        <ThemeCycle theme={theme} />
      </div>
    </aside>
  );
}

function Requirements({ criteria, selectedId, busy, onFocus }) {
  const met = criteria.filter((item) => criterionState(item) === 'met').length;
  return (
    <div className="requirements-wrap">
      <div className="req-summary"><span>你要做到的</span><span>{met} / {criteria.length} 已有依据</span></div>
      <ol className="requirements" aria-label="你想做到的事">
        {criteria.map((item) => {
          const state = criterionState(item);
          return (
            <li key={item.id}>
              <button type="button" className={`req ${state} ${selectedId === item.id ? 'selected' : ''}`}
                aria-pressed={selectedId === item.id} disabled={busy} onClick={() => onFocus(item.id)}>
                <span className="req-mark" aria-hidden="true">{state === 'met' ? <Icon name="check" size={13} strokeWidth={2.4} /> : state === 'open' ? '' : state === 'stale' ? '↻' : '!'}</span>
                <span className="req-text">{item.text}</span>
                <span className="req-state">{CRITERION_LABELS[state]}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function EvidenceItem({ link, evidence }) {
  const current = evidenceIsCurrent(evidence);
  const isFile = evidence.kind === 'file';
  const text = isFile ? evidence.title : evidence.source?.statement || evidence.title;
  return (
    <article className={`evidence ${link.stance} ${current ? '' : 'is-stale'}`}>
      <div className="evidence-meta">
        <Icon name={isFile ? 'file' : 'statement'} size={14} />
        <span>{isFile ? '文件快照' : '你的陈述'}</span>
        <span className="evidence-stance">{link.stance === 'refutes' ? '你认为还不够' : '你记的依据'}</span>
      </div>
      <p className="evidence-text">{text}</p>
      {isFile && !current && <p className="evidence-warning">文件后来有改动或无法读取，原快照不再计入当前判断。</p>}
    </article>
  );
}

function RequirementsStep({ busy, draft, setDraft, onSubmit }) {
  const submit = (event) => {
    event.preventDefault();
    if (draft.trim() && !busy) onSubmit(draft);
  };
  return (
    <section className="step" aria-labelledby="requirements-title">
      <p className="eyebrow">下一步</p>
      <h2 id="requirements-title">做到什么程度，算办成？</h2>
      <p className="step-lead">写下你会用来判断结果的要求。一条一行，想到几条写几条。</p>
      <form className="step-input" onSubmit={submit}>
        <textarea autoFocus aria-label="做到什么程度，算办成" value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={16000}
          placeholder="比如：新同事不看说明，也能找到要改的地方。" onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) submit(event); }} />
        <div className="step-actions"><span className="key-hint">Ctrl + Enter</span><button type="submit" className="btn primary" disabled={busy || !draft.trim()}>{busy ? '正在记下…' : '记下要求'}</button></div>
      </form>
    </section>
  );
}

function EvidenceStep({ criterion, linked, revisit, busy, draft, setDraft, onEvidence, onFile, onBack }) {
  const primary = () => { if (draft.trim() && !busy) onEvidence('supports'); };
  const secondary = () => { if (draft.trim() && !busy) onEvidence('refutes'); };
  return (
    <section className="step" aria-labelledby="evidence-title">
      <div className="step-top"><p className="eyebrow">{revisit ? '再多看一眼' : '下一步'}</p>{revisit && <button type="button" className="text-button" onClick={onBack}>回到最后一步</button>}</div>
      <h2 id="evidence-title">{revisit ? '还想为这一条补点什么？' : '关于这一条，现在有什么依据？'}</h2>
      <blockquote className="focus-task">{criterion.text}</blockquote>
      {linked.length > 0 && <div className="prior"><p className="prior-label">已经记下的</p>{linked.map(({ link, evidence }) => <EvidenceItem key={link.id} link={link} evidence={evidence} />)}</div>}
      <div className="step-input">
        <textarea autoFocus aria-label="关于这一条，你的依据或发现" value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={20000}
          placeholder="比如：我重新走了一遍流程，页面没有再报错。" onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) primary(); }} />
        <div className="step-actions">
          <button type="button" className="btn primary" disabled={busy || !draft.trim()} onClick={primary}>{busy ? '正在记下…' : '我认为这条有依据'}</button>
          <button type="button" className="btn outline" disabled={busy || !draft.trim()} onClick={secondary}>我认为这条还不够</button>
          <button type="button" className="btn text attach" disabled={busy} onClick={onFile}><Icon name="file" size={15} />用文件作依据…</button>
        </div>
      </div>
      <p className="step-note">这里记下的是你的陈述。Folio 会保留它的来源，不把它说成独立核验。</p>
    </section>
  );
}

function DecisionStep({ busy, onAccept }) {
  return (
    <section className="step decision" aria-labelledby="decision-title">
      <span className="decision-mark"><Icon name="check" size={23} strokeWidth={1.9} /></span>
      <p className="eyebrow">由你决定</p>
      <h2 id="decision-title">各项都有依据了。你愿意接受这个结果吗？</h2>
      <p className="step-lead">接受，是你对这些依据和结果的判断，不是系统的自动通过。</p>
      <div className="decision-actions">
        <button type="button" className="btn primary" disabled={busy} onClick={onAccept}>{busy ? '正在记下…' : '接受这个结果'}</button>
        <span>不放心？可以点上面某一条，继续补依据或提出反证。</span>
      </div>
    </section>
  );
}

function Finish({ mission, onDetails, onDecide }) {
  const accepted = mission.decision?.outcome === 'accept';
  const title = accepted ? '你接受了这次结果。' : mission.decision?.outcome === 'reject' ? '这个结果，你没有接受。' : '这件事，先停在这里。';
  return (
    <section className="finish" aria-live="polite">
      <span className={`finish-seal ${accepted ? '' : 'resting'}`}><Icon name={accepted ? 'check' : 'seal'} size={30} strokeWidth={1.7} /></span>
      <p className="eyebrow">{accepted ? '这件事，告一段落' : '由你决定'}</p>
      <h2>{title}</h2>
      <p className="finish-lead">{formatDay(mission.decision?.createdAt)}{accepted ? '，你为这件事写下了自己的判断。' : ` · ${mission.decision?.rationale || ''}`}</p>
      <div className="finish-actions">
        <button type="button" className="btn outline" onClick={onDetails}>回看记录</button>
        <button type="button" className="text-button subtle" onClick={onDecide}>{accepted ? '我的决定有变化…' : '重新记录一个决定…'}</button>
      </div>
    </section>
  );
}

function Task({ mission, busy, error, focusId, draft, setDraft, onFocus, onRequirement, onEvidence, onFile, onAccept, onDetails, onDecide, onDismiss }) {
  const criteria = mission.criteria || [];
  const natural = journeyState(mission);
  const preferred = criteria.find((item) => item.id === focusId);
  const revisit = natural.kind === 'decide' && preferred && criterionState(preferred) === 'met';
  const kind = revisit ? 'evidence' : natural.kind;
  const focus = kind === 'evidence' ? selectedCriterion(mission, focusId) : null;
  const linked = focus ? linkedEvidence(mission, focus.id) : [];
  const brief = mission.mission.brief || '';
  const title = mission.mission.title;
  const showBrief = brief.trim() && brief.trim().replace(/[。.!！?？\s]+$/u, '') !== title.replace(/…$/u, '');
  return (
    <main className="task-main">
      <div className="task-inner">
        <header className="task-head">
          <div className="task-heading">
            <h1 className="task-title">{title}</h1>
            {showBrief && <p className="task-brief" title={brief}>{brief}</p>}
          </div>
          <button type="button" className="head-link" onClick={onDetails}><Icon name="seal" size={16} />记录</button>
        </header>
        {mission.ledger?.integrity?.ok !== true && <ErrorBanner error={{ text: '本地记录校验没有通过。请先保留数据文件夹，不要只依赖当前显示。' }} />}
        {natural.needsReview && <p className="review-flag" role="status"><Icon name="refresh" size={15} />接受之后，记录里又有了新变化。请再看一眼，然后决定。</p>}
        <ErrorBanner error={error} onDismiss={onDismiss} />
        {kind === 'requirements' && <RequirementsStep busy={busy} draft={draft} setDraft={setDraft} onSubmit={onRequirement} />}
        {kind === 'evidence' && focus && (
          <>
            <Requirements criteria={criteria} selectedId={focus.id} busy={busy} onFocus={onFocus} />
            <EvidenceStep key={focus.id} criterion={focus} linked={linked} revisit={revisit} busy={busy} draft={draft} setDraft={setDraft} onEvidence={onEvidence} onFile={onFile} onBack={() => onFocus(null)} />
          </>
        )}
        {kind === 'decide' && (
          <>
            <Requirements criteria={criteria} selectedId={null} busy={busy} onFocus={onFocus} />
            <DecisionStep busy={busy} onAccept={onAccept} />
          </>
        )}
        {(kind === 'accepted' || kind === 'closed') && <Finish mission={mission} onDetails={onDetails} onDecide={onDecide} />}
        {kind !== 'accepted' && kind !== 'closed' && <div className="other-decisions"><button type="button" className="text-button subtle" onClick={onDecide} disabled={busy}>其他决定…</button></div>}
      </div>
    </main>
  );
}

function NewGoal({ busy, error, onStart, onDismiss }) {
  return (
    <main className="task-main empty-task">
      <div className="task-inner">
        <p className="eyebrow">新的开始</p>
        <h1 className="start-title">下一件事，想做什么？</h1>
        <p className="welcome-lead">写一句就好。接下来的每一步，Folio 只问你一件事。</p>
        <StartComposer busy={busy} onStart={onStart} />
        <ErrorBanner error={error} onDismiss={onDismiss} />
      </div>
    </main>
  );
}

function Sheet({ title, eyebrow, children, onClose }) {
  useEffect(() => {
    const closeOnEscape = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <button type="button" className="sheet-close" aria-label="关闭" onClick={onClose} autoFocus><Icon name="x" size={19} /></button>
        <p className="eyebrow">{eyebrow}</p>
        <h2 className="sheet-title">{title}</h2>
        {children}
      </section>
    </div>
  );
}

function DetailsSheet({ mission, onClose }) {
  const criteria = mission.criteria || [];
  const evidence = new Map((mission.evidence || []).map((item) => [item.id, item]));
  const judgments = [...(mission.judgments || [])].reverse();
  const good = mission.ledger?.integrity?.ok === true;
  return (
    <Sheet eyebrow="依据与决定" title={mission.mission.title} onClose={onClose}>
      <p className="sheet-lead">你写下的，以及后来怎样判断。</p>
      <section className="record-section"><h3>你写下的</h3><p className="record-prose">{mission.mission.brief}</p></section>
      <section className="record-section">
        <h3>要求与依据</h3>
        {criteria.map((item) => {
          const links = (mission.links || []).filter((link) => link.targetType === 'criterion' && link.targetId === item.id && evidence.has(link.evidenceId));
          return (
            <div className="record-req" key={item.id}>
              <div className="record-req-title"><span>{item.text}</span><small>{CRITERION_LABELS[criterionState(item)]}</small></div>
              {links.map((link) => {
                const record = evidence.get(link.evidenceId);
                const isFile = record.kind === 'file';
                return (
                  <div className={`record-evidence ${link.active ? '' : 'inactive'}`} key={link.id}>
                    <div><span>{link.stance === 'supports' ? '作为依据' : '认为还不够'}</span><span>{isFile ? '文件快照' : '你的陈述'}</span>{!link.active && <span>已不再采用</span>}{!evidenceIsCurrent(record) && <span>快照已变</span>}</div>
                    <p>{isFile ? record.title : record.source?.statement || record.title}</p>
                  </div>
                );
              })}
              {!links.length && <p className="record-empty">还没有记下依据。</p>}
            </div>
          );
        })}
      </section>
      <section className="record-section">
        <h3>你的决定</h3>
        {judgments.map((judgment) => (
          <article className="record-decision" key={judgment.judgmentId || judgment.seq}>
            <div><strong>{OUTCOME_LABELS[judgment.outcome] || judgment.outcome}</strong><time>{formatDay(judgment.createdAt)}</time></div>
            <p>{judgment.rationale}</p>
          </article>
        ))}
        {!judgments.length && <p className="record-empty">还没有记下决定。</p>}
      </section>
      <section className="record-section">
        <h3>记录校验</h3>
        <p className={good ? 'record-ok' : 'record-bad'}>{good ? `链式记录校验正常，共 ${mission.ledger?.events || 0} 条。` : '校验发现不一致。请保留数据文件夹，不要只依赖当前显示。'}</p>
      </section>
      <details className="record-local"><summary>本机信息</summary><p>数据文件夹：{mission.mission.workspace}</p><p>开始于：{formatDay(mission.mission.createdAt)}</p></details>
    </Sheet>
  );
}

const DECISION_OPTIONS = [
  { id: 'continue', title: '继续推进', hint: '保留这件事，接着往下做。' },
  { id: 'stop', title: '先停下来', hint: '暂时放下，记录留在原处。' },
  { id: 'reject', title: '不接受这次结果', hint: '这次结果没有达到你的要求。' },
];

function DecideSheet({ mission, busy, error, onClose, onSubmit }) {
  const [outcome, setOutcome] = useState('continue');
  const [reason, setReason] = useState('');
  const dismiss = () => { if (!busy) onClose(); };
  return (
    <Sheet eyebrow="你的判断最重要" title="这件事接下来怎么走？" onClose={dismiss}>
      <p className="sheet-lead">选一个现在的想法。理由可以不写，Folio 会按已记下的事实起草，你也可以改成自己的话。</p>
      <div className="choices" role="radiogroup" aria-label="决定">
        {DECISION_OPTIONS.map((option) => (
          <button type="button" role="radio" aria-checked={outcome === option.id} key={option.id} className={`choice ${outcome === option.id ? 'selected' : ''}`} onClick={() => setOutcome(option.id)}>
            <span className="choice-radio" aria-hidden="true" /><span><strong>{option.title}</strong><small>{option.hint}</small></span>
          </button>
        ))}
      </div>
      <label className="field-label" htmlFor="decision-reason">想补一句理由吗？</label>
      <textarea id="decision-reason" className="plain-textarea" value={reason} maxLength={20000} onChange={(event) => setReason(event.target.value)} placeholder="可以不写。" />
      <ErrorBanner error={error} />
      <div className="sheet-actions"><button type="button" className="btn text" disabled={busy} onClick={onClose}>先不记</button><button type="button" className="btn primary" disabled={busy} onClick={() => onSubmit(outcome, reason)}>{busy ? '正在记下…' : '记下这个决定'}</button></div>
      <p className="sheet-note">已经写下的历史不会被删改；新的决定会接着记在后面。</p>
    </Sheet>
  );
}

function UpdateSheet({ info, onClose }) {
  const [view, setView] = useState(null);
  const [busy, setBusy] = useState(null);
  const [problem, setProblem] = useState(null);
  const dismiss = () => { if (!busy) onClose(); };
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const before = await api.updateStatus();
        if (live) setView(before);
        const checked = await api.updateCheck();
        if (live) setView(checked);
      } catch (error) { if (live) setProblem('暂时没能检查更新。请稍后再试。'); }
    })();
    return () => { live = false; };
  }, []);
  const run = async (kind) => {
    if (busy) return;
    setBusy(kind);
    setProblem(null);
    try { setView(await api[kind === 'check' ? 'updateCheck' : kind === 'download' ? 'updateDownload' : 'updateInstall']()); }
    catch { setProblem(kind === 'download' ? '下载或签名核对没有通过，本次没有安装任何文件。' : '这一步没有完成。原来的版本和你的记录都在。'); }
    finally { setBusy(null); }
  };
  const phase = busy === 'download' ? 'downloading' : busy === 'install' ? 'installing' : busy === 'check' ? 'checking' : view?.phase || 'checking';
  const version = view?.currentVersion || info?.version || '';
  const retry = view?.error?.stage === 'download' ? () => run('download') : () => run('check');
  return (
    <Sheet eyebrow="保持最新" title="Folio 更新" onClose={dismiss}>
      <p className="version-line">当前版本 <strong>{version}</strong></p>
      {phase === 'checking' && <p className="update-message" role="status">正在检查有没有新版本…</p>}
      {phase === 'up_to_date' && <p className="update-message success" role="status">已经是最新版本。</p>}
      {phase === 'available' && view?.available && (
        <div className="update-message"><p>新版本 <strong>{view.available.version}</strong> 可以用了。</p><p>下载后先核对发布者签名，再由你决定是否安装。</p>
          {view.available.notes && <details className="release-notes"><summary>这次改了什么</summary><div>{view.available.notes}</div></details>}
        </div>
      )}
      {phase === 'downloading' && <p className="update-message" role="status">正在下载，并核对发布者签名…</p>}
      {phase === 'ready' && <p className="update-message success" role="status">更新已下载，签名已核对。可以安装了。</p>}
      {phase === 'installing' && <p className="update-message" role="status">正在启动安装程序。Folio 可能会短暂关闭。</p>}
      {(problem || view?.phase === 'error') && <ErrorBanner error={{ text: problem || (view?.error?.stage === 'download' ? '下载或签名核对没有通过，本次没有安装任何文件。' : '这次没有检查成功。原来的版本和你的记录都在。') }} />}
      <div className="sheet-actions">
        {phase === 'available' && <button type="button" className="btn primary" onClick={() => run('download')}>下载并验证</button>}
        {phase === 'ready' && <button type="button" className="btn primary" onClick={() => run('install')}>安装并重启</button>}
        {phase === 'error' && <button type="button" className="btn primary" onClick={retry}>重新检查</button>}
        {(phase === 'up_to_date' || phase === 'idle') && <button type="button" className="btn outline" onClick={() => run('check')}>再检查一次</button>}
      </div>
      <p className="sheet-note">下载和安装都要你亲自点。只有点“安装并重启”才会关闭当前 Folio。</p>
    </Sheet>
  );
}

export default function App() {
  const theme = useFolioTheme();
  const [boot, setBoot] = useState('loading');
  const [info, setInfo] = useState(null);
  const [home, setHome] = useState(null);
  const [missions, setMissions] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [current, setCurrent] = useState(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState('');
  const [focusId, setFocusId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [entering, setEntering] = useState(false);
  const [error, setError] = useState(null);
  const [dialog, setDialog] = useState(null);
  const returnFocus = useRef(null);
  const openDialog = (name) => { returnFocus.current = document.activeElement; setError(null); setDialog(name); };
  useEffect(() => {
    if (dialog === null && returnFocus.current) {
      const target = returnFocus.current;
      returnFocus.current = null;
      if (target?.isConnected) target.focus();
    }
  }, [dialog]);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const startup = await api.startupInfo();
        if (!live) return;
        setInfo(startup);
        const candidate = startup.initialHome || window.localStorage.getItem('folio.home');
        if (candidate) await enterHome(candidate, true);
        else setBoot('welcome');
      } catch (failure) {
        if (!live) return;
        setBoot('welcome');
        setError(uiError(failure, 'Folio 没有成功打开。请关闭后再试一次；记录仍在原来的数据文件夹里。'));
      }
    })();
    return () => { live = false; };
  }, []);

  const openFolder = async () => {
    if (busy || entering) return;
    try {
      const path = await chooseFolder('打开已有的 Folio 数据文件夹');
      if (path) await enterHome(path, false);
    } catch (failure) { setError(uiError(failure, '没有打开文件夹选择窗口，可以再试一次。')); }
  };

  async function enterHome(path, startup) {
    setEntering(true);
    if (startup) setError(null);
    try {
      const rows = await api.listMissions(path);
      const first = rows.length ? await api.getMission(path, rows[0].id) : null;
      window.localStorage.setItem('folio.home', path);
      setHome(path); setMissions(rows); setCurrent(first); setSelectedId(first?.mission.id || null);
      setCreating(!first); setDraft(''); setFocusId(null); setError(null); setDialog(null); setBoot('app');
      return true;
    } catch (failure) {
      if (startup) {
        window.localStorage.removeItem('folio.home');
        setBoot('welcome');
        setError(uiError(failure, '上次的数据文件夹没有读到。请重新选择，或从一个新的位置开始。'));
      } else setError(uiError(failure, '这个文件夹没打开成功，现在这件事没有变化。'));
      return false;
    } finally { setEntering(false); }
  }

  async function createGoal(raw) {
    const text = raw.trim();
    if (!text || busy) return false;
    setBusy(true); setError(null);
    let targetHome = home;
    let entered = Boolean(home);
    try {
      if (!targetHome) {
        targetHome = String(info?.defaultHome || 'Folio');
        await api.listMissions(targetHome);
        window.localStorage.setItem('folio.home', targetHome);
        setHome(targetHome); entered = true; setBoot('app');
      }
      const next = await api.createMission(targetHome, { title: makeTitle(text), brief: text, workspace: targetHome, criteria: [] });
      setCurrent(next); setSelectedId(next.mission.id); setCreating(false); setDraft(''); setFocusId(null);
      try { setMissions(await api.listMissions(targetHome)); } catch { /* The new task is already safely recorded. */ }
      return true;
    } catch (failure) {
      if (!entered) setBoot('welcome');
      setError(uiError(failure));
      return false;
    } finally { setBusy(false); }
  }

  async function act(work) {
    if (busy) return null;
    setBusy(true); setError(null);
    try {
      const next = await work();
      if (next?.mission) {
        setCurrent(next); setSelectedId(next.mission.id);
        try { setMissions(await api.listMissions(next.mission.workspace || home)); } catch { /* Saved; a later open refreshes the list. */ }
      }
      return next;
    } catch (failure) {
      setError(uiError(failure));
      if (current?.mission) {
        try { setCurrent(await api.getMission(home, current.mission.id)); } catch { /* Keep showing what was last confirmed. */ }
      }
      return null;
    } finally { setBusy(false); }
  }

  const selectMission = async (id) => {
    if (busy || (id === selectedId && !creating) || !id) return;
    setBusy(true); setError(null); setDraft(''); setFocusId(null);
    try {
      const next = await api.getMission(home, id);
      setCurrent(next); setSelectedId(id); setCreating(false);
    } catch (failure) { setError(uiError(failure, '这件事没有打开成功，请再试一次。')); }
    finally { setBusy(false); }
  };

  const newGoal = () => {
    if (busy) return;
    setError(null); setDraft(''); setFocusId(null); setCreating(true);
  };
  const focusOn = (id) => { if (!busy) { setFocusId(id); setError(null); } };

  const addRequirements = async (raw) => {
    if (!current || busy) return;
    const lines = splitCriteria(raw);
    if (!lines.length) return;
    if (lines.some((line) => Array.from(line).length > 4000)) { setError({ text: '每一条要求请控制在 4000 字以内。' }); return; }
    const next = await act(async () => {
      let updated = current;
      for (const line of lines) updated = await api.addCriterion(home, current.mission.id, line);
      return updated;
    });
    if (next) setDraft('');
  };

  async function retractChangedStances(missionId, evidenceId, stance, before, criterion, rationale) {
    let updated = await api.linkEvidence(home, missionId, {
      evidenceId, targetType: 'criterion', targetId: criterion.id, stance, rationale,
    });
    const counted = new Set(criterion.activeLinkIds || []);
    const prior = (before.links || []).filter((link) => counted.has(link.id) && link.stance !== stance);
    for (const link of prior) {
      const old = link.stance === 'supports' ? '这条有依据' : '这条还不够';
      updated = await api.retractLink(home, missionId, { linkId: link.id, rationale: `后来记下了不同的核实结果，先前“${old}”的评估不再采用。` });
    }
    return updated;
  }

  const submitEvidence = async (stance) => {
    const text = draft.trim();
    const criterion = current ? selectedCriterion(current, focusId) : null;
    if (!text || !criterion || busy) return;
    const before = current;
    const missionId = current.mission.id;
    const next = await act(async () => {
      let updated = await api.addHumanEvidence(home, missionId, { title: makeTitle(text), statement: text, note: null });
      const evidenceId = newEvidenceId(before, updated);
      if (!evidenceId) throw new Error('The saved evidence was not found in the refreshed record.');
      return retractChangedStances(missionId, evidenceId, stance, before, criterion, evidenceRationale(stance, text));
    });
    if (next) { setDraft(''); setFocusId(null); }
  };

  const submitFile = async () => {
    if (busy || !current) return;
    const criterion = selectedCriterion(current, focusId);
    if (!criterion) return;
    let path;
    try { path = await chooseFile('选一份文件作为依据'); }
    catch (failure) { setError(uiError(failure, '没有打开文件选择窗口，可以再试一次。')); return; }
    if (!path) return;
    const before = current;
    const missionId = current.mission.id;
    const title = makeTitle(fileTitle(path), 80);
    const next = await act(async () => {
      let updated = await api.addFileEvidence(home, missionId, { title, path, note: null });
      const evidenceId = newEvidenceId(before, updated);
      if (!evidenceId) throw new Error('The saved file snapshot was not found in the refreshed record.');
      updated = await api.linkEvidence(home, missionId, {
        evidenceId, targetType: 'criterion', targetId: criterion.id, stance: 'supports',
        rationale: `本人选取文件《${title}》，并确认它支持这条要求。`,
      });
      const counted = new Set(criterion.activeLinkIds || []);
      for (const link of (before.links || []).filter((item) => counted.has(item.id) && item.stance === 'refutes')) {
        updated = await api.retractLink(home, missionId, { linkId: link.id, rationale: '后来选取的文件表明现已做到，先前“这条还不够”的评估不再采用。' });
      }
      return updated;
    });
    if (next) { setDraft(''); setFocusId(null); }
  };

  const accept = async () => {
    if (!current || busy) return;
    await act(() => api.recordJudgment(home, current.mission.id, {
      outcome: 'accept', rationale: rationaleFor('accept', current), acknowledgeOpenItems: false,
    }));
  };

  const decide = async (outcome, reason) => {
    if (!current || busy) return;
    const next = await act(() => api.recordJudgment(home, current.mission.id, {
      outcome, rationale: rationaleFor(outcome, current, reason), acknowledgeOpenItems: false,
    }));
    if (next) { setDialog(null); setFocusId(null); setDraft(''); }
  };

  const version = info?.version || '0.1.5';
  return (
    <div className={`app-shell ${boot === 'welcome' ? 'at-welcome' : ''}`}>
      {boot === 'loading' && <Loading />}
      {boot === 'welcome' && <Welcome theme={theme} info={info} busy={busy || entering} error={error} onStart={createGoal} onOpen={openFolder} onDismiss={() => setError(null)} />}
      {boot === 'app' && (
        <div className="workspace">
          <Sidebar missions={missions} selectedId={selectedId} creating={creating} theme={theme} version={version} busy={busy || entering} onNew={newGoal} onSelect={selectMission} onUpdate={() => openDialog('update')} />
          {creating || !current
            ? <NewGoal busy={busy} error={error} onStart={createGoal} onDismiss={() => setError(null)} />
            : <Task mission={current} busy={busy} error={error} focusId={focusId} draft={draft} setDraft={setDraft} onFocus={focusOn}
                onRequirement={addRequirements} onEvidence={submitEvidence} onFile={submitFile} onAccept={accept}
                onDetails={() => openDialog('details')} onDecide={() => openDialog('decide')} onDismiss={() => setError(null)} />}
        </div>
      )}
      {dialog === 'details' && current && <DetailsSheet mission={current} onClose={() => setDialog(null)} />}
      {dialog === 'decide' && current && <DecideSheet mission={current} busy={busy} error={error} onClose={() => setDialog(null)} onSubmit={decide} />}
      {dialog === 'update' && <UpdateSheet info={info} onClose={() => setDialog(null)} />}
    </div>
  );
}
