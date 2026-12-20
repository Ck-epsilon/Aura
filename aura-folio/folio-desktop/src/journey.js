// Plain-language decisions about a ledger. Nothing here writes evidence,
// claims that a requirement is objectively true, or calls an external model.

export const OUTCOME_LABELS = Object.freeze({
  accept: '接受了结果',
  continue: '继续推进',
  stop: '先停下来',
  reject: '不接受这次结果',
});

const FACES = [
  { id: 'light', label: '浅色', icon: 'sun', next: 'dark' },
  { id: 'dark', label: '深色', icon: 'moon', next: 'system' },
  { id: 'system', label: '跟随系统', icon: 'monitor', next: 'light' },
];
export const themeFace = (preference) => FACES.find((face) => face.id === preference) || FACES[2];

export function makeTitle(text, limit = 26) {
  const first = String(text || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
  const plain = first.replace(/[。.!！?？；;]+$/u, '').trim();
  const chars = Array.from(plain);
  if (chars.length <= limit) return plain || '未命名的事';
  const prefix = chars.slice(0, limit);
  for (let i = prefix.length - 1; i >= 8; i -= 1) {
    if (/[，、,：:\s]/u.test(prefix[i])) {
      const cut = prefix.slice(0, i).join('').trim();
      if (cut) return `${cut}…`;
    }
  }
  return `${prefix.join('').trim()}…`;
}

export function splitCriteria(text) {
  const lines = String(text || '').split(/\r?\n|[；;]+/u)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.、)）])\s*/u, '').trim())
    .filter(Boolean);
  return [...new Set(lines)];
}

export function criterionState(criterion) {
  const supports = criterion?.counts?.supports || 0;
  const refutes = criterion?.counts?.refutes || 0;
  if (supports > 0 && refutes > 0) return 'contested';
  if (refutes > 0) return 'refuted';
  if (supports > 0) return 'met';
  if (criterion?.state === 'snapshot_unavailable') return 'stale';
  return 'open';
}

export const CRITERION_LABELS = Object.freeze({
  met: '已有依据', open: '还缺依据', refuted: '出现反证', contested: '说法不一', stale: '依据已变',
});

export function currentCriterion(mission, preferredId = null) {
  const criteria = mission?.criteria || [];
  const preferred = criteria.find((item) => item.id === preferredId);
  if (preferred && criterionState(preferred) !== 'met') return preferred;
  return criteria.find((item) => criterionState(item) !== 'met') || null;
}

/** The active row can be a completed requirement only while reviewing the last step. */
export function selectedCriterion(mission, preferredId = null) {
  const preferred = (mission?.criteria || []).find((item) => item.id === preferredId);
  if (preferred && (criterionState(preferred) !== 'met' || journeyState(mission).kind === 'decide')) return preferred;
  return currentCriterion(mission, null);
}

/** The next human action, derived only from recorded state and the last decision. */
export function journeyState(mission) {
  const criteria = mission?.criteria || [];
  const decision = mission?.decision;
  const outcome = decision?.outcome;
  const ready = mission?.assessment?.readyForAcceptance === true;
  const needsReview = Boolean(outcome === 'accept' && mission?.acceptance?.needsReview);
  if (outcome === 'accept' && !needsReview) return { kind: 'accepted', decision };
  if (outcome === 'stop' || outcome === 'reject') return { kind: 'closed', decision };
  if (!criteria.length) return { kind: 'requirements', needsReview, decision };
  if (!ready) return { kind: 'evidence', needsReview, decision };
  return { kind: 'decide', needsReview, decision };
}

export function linkedEvidence(mission, criterionId) {
  const evidence = new Map((mission?.evidence || []).map((item) => [item.id, item]));
  return (mission?.links || []).filter((link) => link.active && link.targetType === 'criterion'
    && link.targetId === criterionId && evidence.has(link.evidenceId) && evidence.get(link.evidenceId).active)
    .map((link) => ({ link, evidence: evidence.get(link.evidenceId) }));
}

export function evidenceIsCurrent(evidence) {
  return evidence?.kind !== 'file' || evidence?.snapshotCheck?.status === 'unchanged';
}

export function newEvidenceId(before, after) {
  const known = new Set((before?.evidence || []).map((item) => item.id));
  return (after?.evidence || []).find((item) => !known.has(item.id))?.id || null;
}

export function rationaleFor(outcome, mission, typed = '') {
  const reason = String(typed || '').trim();
  if (reason) return reason;
  const total = (mission?.criteria || []).length;
  const ready = mission?.assessment?.readyCount || 0;
  if (outcome === 'accept') return `我已看过这 ${total} 条要求和记下的依据，决定接受这次结果。`;
  if (outcome === 'continue') return `我决定继续推进。目前 ${ready}/${total} 条要求已有依据。`;
  if (outcome === 'stop') return '我决定先停下来。';
  if (outcome === 'reject') return '我决定不接受这次结果。';
  throw new Error(`unknown decision: ${outcome}`);
}

export function evidenceRationale(stance, text) {
  const excerpt = Array.from(String(text || '').trim()).slice(0, 120).join('');
  return stance === 'supports'
    ? `本人写明“${excerpt}”，并确认它支持这条要求。`
    : `本人写明“${excerpt}”，并确认这条目前还不够。`;
}

export function fileTitle(path) {
  return String(path || '').split(/[\\/]/u).filter(Boolean).pop() || '文件';
}

export function formatDay(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }).format(date);
}
