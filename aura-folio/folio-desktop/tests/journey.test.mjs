import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CRITERION_LABELS, OUTCOME_LABELS, criterionState, currentCriterion, evidenceIsCurrent,
  evidenceRationale, fileTitle, journeyState, linkedEvidence, makeTitle, newEvidenceId,
  rationaleFor, selectedCriterion, splitCriteria, themeFace,
} from '../src/journey.js';

const criterion = (id, supports = 0, refutes = 0, state = 'untouched') => ({
  id, text: `要求 ${id}`, counts: { supports, refutes }, activeLinkIds: [], state,
});
const mission = (criteria = [], options = {}) => ({
  mission: { id: 'mis-1', title: '一件事', brief: '把这件事做好。' }, criteria,
  evidence: [], links: [], judgments: [], decision: null, missionStatus: 'undecided',
  assessment: {
    readyForAcceptance: criteria.length > 0 && criteria.every((item) => criterionState(item) === 'met'),
    readyCount: criteria.filter((item) => criterionState(item) === 'met').length,
  },
  acceptance: null, ...options,
});

test('one natural sentence becomes a title without losing the original in the brief', () => {
  assert.equal(makeTitle('\n 把首页改清楚。\n还有别的细节需要慢慢处理。'), '把首页改清楚');
  assert.equal(makeTitle('  \n '), '未命名的事');
  assert.equal(makeTitle('第一行标题\n第二行是背景'), '第一行标题');
  assert.ok(Array.from(makeTitle('这是一个很长很长的标题，需要在自然停顿处轻轻收住，而不是把话硬生生截断')).length <= 27);
  assert.ok(makeTitle('甲'.repeat(80)).endsWith('…'));
  assert.equal(Array.from(makeTitle('🙂'.repeat(40))).length, 27, 'ellipsis is one character and emoji stay intact');
});

test('several acceptance requirements can be written naturally, one per line or separated', () => {
  assert.deepEqual(splitCriteria('打开就能用\n\n手机上也能打开；打印出来不糊'), ['打开就能用', '手机上也能打开', '打印出来不糊']);
  assert.deepEqual(splitCriteria('- 回到首页\n2. 联系客服\n- 回到首页'), ['回到首页', '联系客服']);
  assert.deepEqual(splitCriteria(' \n；'), []);
});

test('only current active support counts as met; stale, opposing or missing evidence never does', () => {
  assert.equal(criterionState(criterion('a', 1)), 'met');
  assert.equal(criterionState(criterion('b')), 'open');
  assert.equal(criterionState(criterion('c', 0, 1)), 'refuted');
  assert.equal(criterionState(criterion('d', 1, 1)), 'contested');
  assert.equal(criterionState(criterion('e', 0, 0, 'snapshot_unavailable')), 'stale');
  assert.equal(criterionState(criterion('f', 0, 0, 'untouched')), 'open');
  assert.ok(Object.keys(CRITERION_LABELS).includes(criterionState(criterion('a', 1))));
});

test('the interface asks for requirements first, then evidence, then the person decides', () => {
  assert.equal(journeyState(mission()).kind, 'requirements');
  assert.equal(journeyState(mission([criterion('a')])).kind, 'evidence');
  assert.equal(journeyState(mission([criterion('a')], { assessment: { readyForAcceptance: false } })).kind, 'evidence');
  assert.equal(journeyState(mission([criterion('a', 1)])).kind, 'decide');
});

test('a recorded acceptance rests, unless later records genuinely require another look', () => {
  const accepted = { outcome: 'accept', rationale: '我接受。', createdAt: '2026-12-20T01:00:00Z' };
  assert.equal(journeyState(mission([criterion('a', 1)], { decision: accepted, acceptance: { needsReview: false } })).kind, 'accepted');
  const changed = mission([criterion('a', 0), criterion('b', 1)], {
    decision: accepted, acceptance: { needsReview: true }, assessment: { readyForAcceptance: false },
  });
  assert.equal(journeyState(changed).kind, 'evidence');
  assert.equal(journeyState(changed).needsReview, true);
  const again = mission([criterion('a', 1)], { decision: accepted, acceptance: { needsReview: true } });
  assert.equal(journeyState(again).kind, 'decide');
  assert.equal(journeyState(again).needsReview, true);
});

test('continue is not terminal; stop and reject are; acceptance with open items asks for review', () => {
  const accepted = { outcome: 'accept' };
  assert.equal(journeyState(mission([criterion('a')], { decision: accepted, acceptance: { needsReview: true } })).kind, 'evidence');
  assert.equal(journeyState(mission([criterion('a', 1)], { decision: { outcome: 'continue' } })).kind, 'decide');
  assert.equal(journeyState(mission([criterion('a')], { decision: { outcome: 'continue' } })).kind, 'evidence');
  assert.equal(journeyState(mission([criterion('a')], { decision: { outcome: 'stop' } })).kind, 'closed');
  assert.equal(journeyState(mission([criterion('a')], { decision: { outcome: 'reject' } })).kind, 'closed');
  for (const outcome of ['accept', 'continue', 'stop', 'reject']) assert.ok(OUTCOME_LABELS[outcome]);
});

test('choosing another open row changes focus; a completed row is revisited only at the last step', () => {
  const ready = mission([criterion('a', 1), criterion('b', 1)]);
  assert.equal(currentCriterion(ready, 'a'), null);
  assert.equal(selectedCriterion(ready, null), null);
  assert.equal(selectedCriterion(ready, 'b').id, 'b');
  const working = mission([criterion('a', 1), criterion('b'), criterion('c')]);
  assert.equal(currentCriterion(working).id, 'b');
  assert.equal(currentCriterion(working, 'c').id, 'c');
  assert.equal(selectedCriterion(working, 'a').id, 'b', 'a completed row is not silently selected for more evidence');
});

test('only active links to active evidence appear on the active page', () => {
  const m = mission([criterion('a')], {
    evidence: [
      { id: 'e1', active: true, title: '看到的结果', kind: 'human_attestation' },
      { id: 'e2', active: false, title: '已撤回', kind: 'human_attestation' },
      { id: 'e3', active: true, title: '别的依据', kind: 'human_attestation' },
    ],
    links: [
      { id: 'l1', active: true, evidenceId: 'e1', targetType: 'criterion', targetId: 'a', stance: 'supports' },
      { id: 'l2', active: false, evidenceId: 'e3', targetType: 'criterion', targetId: 'a', stance: 'supports' },
      { id: 'l3', active: true, evidenceId: 'e2', targetType: 'criterion', targetId: 'a', stance: 'refutes' },
      { id: 'l4', active: true, evidenceId: 'e3', targetType: 'hypothesis', targetId: 'a', stance: 'supports' },
    ],
  });
  assert.deepEqual(linkedEvidence(m, 'a').map(({ link }) => link.id), ['l1']);
  assert.equal(linkedEvidence(m, 'unknown').length, 0);
});

test('file snapshots are current only when the backend says the bytes still match', () => {
  assert.equal(evidenceIsCurrent({ kind: 'human_attestation' }), true);
  assert.equal(evidenceIsCurrent({ kind: 'file', snapshotCheck: { status: 'unchanged' } }), true);
  assert.equal(evidenceIsCurrent({ kind: 'file', snapshotCheck: { status: 'changed' } }), false);
  assert.equal(evidenceIsCurrent({ kind: 'file', snapshotCheck: { status: 'missing_or_unreadable' } }), false);
  assert.equal(evidenceIsCurrent({ kind: 'file' }), false);
});

test('a newly saved record is identified by difference, never by guessed order or count', () => {
  const before = { evidence: [{ id: 'e1' }, { id: 'e2' }] };
  assert.equal(newEvidenceId(before, { evidence: [{ id: 'e3' }, { id: 'e1' }, { id: 'e2' }] }), 'e3');
  assert.equal(newEvidenceId(before, before), null);
  assert.equal(newEvidenceId(null, { evidence: [{ id: 'e0' }] }), 'e0');
});

test('draft reasons tell the truth about recorded counts and typed human words win', () => {
  const m = mission([criterion('a', 1), criterion('b')]);
  assert.match(rationaleFor('accept', m), /2 条要求/);
  assert.match(rationaleFor('continue', m), /1\/2/);
  assert.equal(rationaleFor('stop', m, '  我想先听听客户怎么说。 '), '我想先听听客户怎么说。');
  assert.equal(rationaleFor('reject', m), '我决定不接受这次结果。');
  assert.throws(() => rationaleFor('anything', m));
  assert.match(evidenceRationale('supports', '我看到的'), /支持这条要求/);
  assert.match(evidenceRationale('refutes', '我看到的'), /目前还不够/);
  assert.ok(rationaleFor('accept', m, '长'.repeat(20000)).length === 20000, 'a typed reason is not truncated');
});

test('file labels and the single theme control handle both separators and all preferences', () => {
  assert.equal(fileTitle('C:\\Users\\A\\Documents\\报告.pdf'), '报告.pdf');
  assert.equal(fileTitle('/home/a/report.txt'), 'report.txt');
  assert.equal(fileTitle(''), '文件');
  assert.deepEqual(['light', 'dark', 'system', 'unknown'].map((id) => themeFace(id).label), ['浅色', '深色', '跟随系统', '跟随系统']);
  assert.deepEqual(['light', 'dark', 'system'].map((id) => themeFace(id).next), ['dark', 'system', 'light']);
});
