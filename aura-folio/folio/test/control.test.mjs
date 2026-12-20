import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  OuterLedger, assessIndependence, digestFile, projectMission,
} from '../src/control.js';
import { FolioStore } from '../src/store.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const event = (seq, type, data) => ({ seq, time: 1700000000000 + seq, type, data });

function fixture(t) {
  const root = mkdtempSync(path.join(testDir, '.tmp-'));
  const store = new FolioStore(path.join(root, 'folio.sqlite3'));
  const ledger = new OuterLedger(store);
  t.after(() => {
    try { store.close(); } catch { /* already closed */ }
    rmSync(root, { recursive: true, force: true });
  });
  return { root, store, ledger };
}

function mission(ledger, root, criteria = ['输出的文件包含所需标记']) {
  return ledger.createMission({
    title: '夹具总体任务', brief: '只用于本地夹具，不启动 DSH。', workspace: root, criteria,
  });
}

function finishRun(store, runId, completed = true) {
  store.markStarted(runId, { name: 'fixture-official-runtime', version: '0.0.0' });
  store.markEnqueued(runId, `message-${runId}`);
  const timeline = [
    event(0, 'turn/start', { turn: 1 }),
    event(1, 'assistant/message', {
      message: { content: [{ type: 'text', text: '夹具输出只是主张。' }] },
      usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
    }),
    event(2, 'turn/end', { turn: 1, reason: { kind: completed ? 'completed' : 'error' } }),
  ];
  for (const item of timeline) store.appendReceipt(runId, item);
  store.transition(runId, completed ? 'returned' : 'ended_other', { reason: { kind: completed ? 'completed' : 'error' } });
}

test('missions, criteria and hypotheses persist outside DSH; the ledger is additive to the old slice', (t) => {
  const { root, store, ledger } = fixture(t);
  const created = mission(ledger, root, ['第一项', '第二项']);
  assert.equal(created.missionStatus, 'undecided');
  assert.equal(created.criteria.length, 2);
  assert.equal(created.ledger.events, 3);
  assert.deepEqual(created.ledger.integrity, { ok: true, events: 3, headHash: created.ledger.headHash });
  assert.equal(created.assessment.readyForAcceptance, false);
  assert.equal(created.acceptance, null);
  assert.equal(created.runs.length, 0);
  assert.match(created.ledger.headHash, /^[a-f0-9]{64}$/);
  const afterHypothesis = ledger.addHypothesis(created.mission.id, { statement: '文件内容在两个端点一致' });
  assert.equal(afterHypothesis.state, 'untouched');
  assert.deepEqual(afterHypothesis.counts, { supports: 0, refutes: 0 });

  // A mission automatically created by the old single-run entry keeps working.
  const legacy = store.createRun({ title: '旧入口', brief: '仍可使用', workspace: root, provider: 'fixture', model: 'fixture-model' });
  const legacyMission = ledger.getMission(legacy.missionId);
  assert.equal(legacyMission.runs.length, 1);
  assert.equal(legacyMission.ledger.events, 0);
  ledger.addHypothesis(legacy.missionId, { statement: '旧任务也可以登记假设' });
  assert.equal(ledger.getMission(legacy.missionId).hypotheses.length, 1);
  assert.equal(store.getRun(legacy.id).ledger, undefined);
  store.close();

  const reopened = new FolioStore(path.join(root, 'folio.sqlite3'));
  try {
    const reopenedLedger = new OuterLedger(reopened);
    const restored = reopenedLedger.getMission(created.mission.id);
    assert.equal(restored.hypotheses.length, 1);
    assert.equal(restored.ledger.integrity.ok, true);
    assert.equal(reopenedLedger.listMissions().length, 2);
    assert.equal(reopened.getRun(legacy.id).status, 'prepared');
  } finally {
    reopened.close();
  }
});

test('support, refutation, artifact drift and human acceptance stay separate states', (t) => {
  const { root, ledger } = fixture(t);
  const created = mission(ledger, root, ['文件包含 ALPHA', '人工确认使用边界']);
  const [first, second] = created.criteria;
  const artifact = path.join(root, 'evidence.txt');
  writeFileSync(artifact, 'snapshot ALPHA, not a truth certificate\n');
  const raw = readFileSync(artifact);
  const expected = createHash('sha256').update(raw).digest('hex');
  const evidence = ledger.addFileEvidence(created.mission.id, { title: '夹具输出', path: artifact, note: '只是本地工件' });
  assert.equal(evidence.kind, 'file');
  assert.equal(evidence.source.path, artifact);
  assert.equal(evidence.source.bytes, raw.length);
  assert.equal(evidence.source.sha256, expected);
  assert.deepEqual(digestFile(artifact), { sha256: expected, bytes: raw.length });
  const attestation = ledger.addHumanEvidence(created.mission.id, { title: '人工观察', statement: '我在本地检查了使用边界。' });
  const hypothesis = ledger.addHypothesis(created.mission.id, { statement: '缓存命中率可以解释性能变化' }).id;
  ledger.linkEvidence(created.mission.id, { evidenceId: evidence.id, targetType: 'criterion', targetId: first.id, stance: 'supports', rationale: '工件签名匹配且内容包含标记' });
  ledger.linkEvidence(created.mission.id, { evidenceId: attestation.id, targetType: 'criterion', targetId: second.id, stance: 'supports', rationale: '本地负责人明确陈述边界' });
  ledger.linkEvidence(created.mission.id, { evidenceId: evidence.id, targetType: 'hypothesis', targetId: hypothesis, stance: 'supports', rationale: '它与这条假设有关，不代表假设已成立' });
  let current = ledger.getMission(created.mission.id);
  assert.equal(current.criteria[0].state, 'supported');
  assert.equal(current.hypotheses[0].state, 'supported');
  assert.equal(current.assessment.readyForAcceptance, true);
  assert.equal(current.missionStatus, 'undecided');
  assert.equal(current.decision, null);
  assert.equal(current.criteria[0].counts.supports, 1);
  assert.equal(current.evidence.find((item) => item.id === evidence.id).snapshotCheck.status, 'unchanged');
  assert.equal(current.artifactInspection.length, 1);

  const accepted = ledger.recordJudgment(created.mission.id, { outcome: 'accept', rationale: '两项本地证据关系足够，接受这个夹具结果。' });
  assert.equal(accepted.outcome, 'accept');
  assert.equal(accepted.acceptedWithOpenItems, false);
  assert.equal(accepted.readinessAtJudgment.readyForAcceptance, true);
  current = ledger.getMission(created.mission.id);
  assert.equal(current.missionStatus, 'accept');
  assert.equal(current.acceptance.needsReview, false);
  assert.equal(current.acceptance.judgmentId, accepted.judgmentId);
  assert.equal(current.assessment.readyForAcceptance, true);

  // The historical observation stays recorded; the pointer no longer supports
  // a current judgment because its content is no longer independently checkable.
  writeFileSync(artifact, 'changed BETA\n');
  current = ledger.getMission(created.mission.id);
  assert.equal(current.evidence.find((item) => item.id === evidence.id).snapshotCheck.status, 'changed');
  assert.equal(current.artifactInspection[0].currentSha256, digestFile(artifact).sha256);
  assert.equal(current.criteria[0].state, 'snapshot_unavailable');
  assert.deepEqual(current.criteria[0].counts, { supports: 0, refutes: 0 });
  assert.deepEqual(current.criteria[0].recordedCounts, { supports: 1, refutes: 0 });
  assert.equal(current.assessment.readyForAcceptance, false);
  assert.equal(current.assessment.blocking[0].reason, 'EVIDENCE_SNAPSHOT_NOT_CURRENT');
  assert.equal(current.missionStatus, 'accept', 'the historical human record is not silently rewritten');
  assert.equal(current.acceptance.needsReview, true);

  assert.throws(
    () => ledger.recordJudgment(created.mission.id, { outcome: 'accept', rationale: '不应在快照失配时静默接受' }),
    (error) => error.code === 'ACCEPTANCE_NOT_READY' && Array.isArray(error.details),
  );
  const acceptedWithException = ledger.recordJudgment(created.mission.id, {
    outcome: 'accept', rationale: '明确接受文件已漂移的未决风险，仅作为夹具演示。', acknowledgeOpenItems: true,
  });
  current = ledger.getMission(created.mission.id);
  assert.equal(acceptedWithException.acceptedWithOpenItems, true);
  assert.equal(acceptedWithException.readinessAtJudgment.blocking[0].reason, 'EVIDENCE_SNAPSHOT_NOT_CURRENT');
  assert.equal(current.missionStatus, 'accept');
  assert.equal(current.acceptance.acceptedWithOpenItems, true);
  assert.equal(current.judgments.length, 2);

  const refuting = ledger.addHumanEvidence(created.mission.id, { title: '反例记录', statement: '我在另一个夹具中观察到边界不成立。' });
  const refutation = ledger.linkEvidence(created.mission.id, {
    evidenceId: refuting.id, targetType: 'criterion', targetId: second.id, stance: 'refutes', rationale: '这是明确的反例记录，需核对适用范围。',
  });
  current = ledger.getMission(created.mission.id);
  assert.equal(current.criteria[1].state, 'contested');
  assert.equal(current.acceptance.needsReview, true);
  assert.ok(current.acceptance.reviewItemsAfterAcceptance.some((item) => item.kind === 'evidence/linked'));
  ledger.retractLink(created.mission.id, { linkId: refutation.id, rationale: '反例属于不同范围，撤回关系但保留历史。' });
  current = ledger.getMission(created.mission.id);
  assert.equal(current.criteria[1].state, 'supported');
  assert.equal(current.links.find((item) => item.id === refutation.id).active, false);
  assert.throws(() => ledger.retractLink(created.mission.id, { linkId: refutation.id, rationale: '重复撤回' }), { code: 'LINK_ALREADY_RETRACTED' });

  ledger.retractEvidence(created.mission.id, { evidenceId: attestation.id, rationale: '陈述人撤回这段证据' });
  current = ledger.getMission(created.mission.id);
  assert.equal(current.criteria[1].state, 'untouched');
  assert.equal(current.evidence.find((item) => item.id === attestation.id).active, false);
  assert.throws(
    () => ledger.linkEvidence(created.mission.id, { evidenceId: attestation.id, targetType: 'criterion', targetId: second.id, stance: 'supports', rationale: '不能再绑定撤回证据' }),
    { code: 'EVIDENCE_RETRACTED' },
  );
  assert.throws(() => ledger.recordJudgment(created.mission.id, { outcome: 'accept', rationale: '仍有未决项' }), { code: 'ACCEPTANCE_NOT_READY' });
  const stopped = ledger.recordJudgment(created.mission.id, { outcome: 'stop', rationale: '停止夹具，不把未完成事项写成通过。' });
  assert.equal(stopped.outcome, 'stop');
  assert.equal(ledger.getMission(created.mission.id).missionStatus, 'stop');
  assert.equal(ledger.getMission(created.mission.id).judgments.length, 3);
});

test('relations reject wrong targets, duplicates, bad stances and missing artifacts without changing the mission', (t) => {
  const { root, ledger } = fixture(t);
  const created = mission(ledger, root);
  const criterion = created.criteria[0].id;
  assert.throws(() => ledger.addFileEvidence(created.mission.id, { title: '不存在', path: path.join(root, 'missing.txt') }), { code: 'EVIDENCE_FILE_UNAVAILABLE' });
  mkdirSync(path.join(root, 'a-directory'));
  assert.throws(() => ledger.addFileEvidence(created.mission.id, { title: '不是文件', path: path.join(root, 'a-directory') }), { code: 'EVIDENCE_FILE_UNAVAILABLE' });
  assert.throws(() => ledger.addHypothesis(created.mission.id, { statement: '  ' }), { code: 'INVALID_ARGUMENT' });
  const evidence = ledger.addHumanEvidence(created.mission.id, { title: '显式陈述', statement: '仅作为人的记录。' });
  assert.throws(() => ledger.linkEvidence(created.mission.id, { evidenceId: evidence.id, targetType: 'criterion', targetId: 'crit_missing', stance: 'supports', rationale: 'x' }), { code: 'TARGET_NOT_FOUND' });
  assert.throws(() => ledger.linkEvidence(created.mission.id, { evidenceId: evidence.id, targetType: 'criterion', targetId: criterion, stance: 'proves', rationale: 'x' }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => ledger.linkEvidence(created.mission.id, { evidenceId: evidence.id, targetType: 'criterion', targetId: criterion, stance: 'supports', rationale: ' ' }), { code: 'INVALID_ARGUMENT' });
  const link = ledger.linkEvidence(created.mission.id, { evidenceId: evidence.id, targetType: 'criterion', targetId: criterion, stance: 'supports', rationale: '一条显式关系' });
  const before = ledger.getMission(created.mission.id).ledger.events;
  assert.throws(() => ledger.linkEvidence(created.mission.id, { evidenceId: evidence.id, targetType: 'criterion', targetId: criterion, stance: 'supports', rationale: '重复计数' }), { code: 'DUPLICATE_LINK' });
  assert.equal(ledger.getMission(created.mission.id).ledger.events, before);
  assert.equal(ledger.getMission(created.mission.id).criteria[0].counts.supports, 1);
  // A retracted link does not erase history and a new explicit relation is a new fact.
  ledger.retractLink(created.mission.id, { linkId: link.id, rationale: '修正评估' });
  ledger.linkEvidence(created.mission.id, { evidenceId: evidence.id, targetType: 'criterion', targetId: criterion, stance: 'supports', rationale: '重新评估后的独立记录' });
  const current = ledger.getMission(created.mission.id);
  assert.equal(current.links.length, 2);
  assert.equal(current.criteria[0].counts.supports, 1);
  assert.equal(current.links.filter((item) => item.active).length, 1);
});

test('roles, dependencies and independent identity are recorded; no assignment is dispatched or auto-accepted', (t) => {
  const { root, store, ledger } = fixture(t);
  const created = mission(ledger, root, ['经独立上下文核验文件标记']);
  const missionId = created.mission.id;
  const criterionRef = `criterion:${created.criteria[0].id}`;
  const producer = ledger.planAssignment(missionId, { role: 'producer', brief: '生成带指纹的工件' });
  assert.equal(producer.state, 'ready_to_dispatch');
  assert.equal(producer.independentIdentity, null);
  assert.throws(() => ledger.planAssignment(missionId, { role: 'verifier', brief: '无关注目标', dependsOn: [producer.id] }), { code: 'VERIFIER_TARGET_REQUIRED' });
  assert.throws(() => ledger.planAssignment(missionId, { role: 'verifier', brief: '无上游', targetRefs: [criterionRef] }), { code: 'VERIFIER_PRODUCER_REQUIRED' });
  assert.throws(() => ledger.planAssignment(missionId, { role: 'observer', brief: '不存在的角色' }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => ledger.planAssignment(missionId, { role: 'producer', brief: '未知依赖', dependsOn: ['asg_missing'] }), { code: 'ASSIGNMENT_NOT_FOUND' });
  const verifier = ledger.planAssignment(missionId, { role: 'verifier', brief: '用新上下文检查同一文件', dependsOn: [producer.id], targetRefs: [criterionRef] });
  assert.equal(verifier.state, 'waiting_for_dependency');
  assert.equal(verifier.independentIdentity, false);
  assert.ok(verifier.independence[0].reasons.includes('PRODUCER_RUN_NOT_ATTACHED'));
  assert.ok(verifier.independence[0].reasons.includes('VERIFIER_RUN_NOT_ATTACHED'));
  assert.throws(() => ledger.planAssignment(missionId, { role: 'verifier', brief: '不能依赖核验者', dependsOn: [verifier.id], targetRefs: [criterionRef] }), { code: 'DEPENDENCY_NOT_PRODUCER' });
  assert.throws(() => ledger.planAssignment(missionId, { role: 'producer', brief: '坏目标', targetRefs: ['criterion:crit_missing'] }), { code: 'TARGET_NOT_FOUND' });

  const producerRun = store.createRunForMission(missionId, { provider: 'fixture', model: 'fixture-same-model' });
  assert.equal(producerRun.status, 'prepared');
  ledger.attachRun(missionId, { assignmentId: producer.id, runId: producerRun.id });
  assert.equal(ledger.getMission(missionId).assignments[0].state, 'run_prepared');
  assert.equal(ledger.getMission(missionId).assignments[1].state, 'blocked_upstream_not_returned');
  const verifierRun = store.createRunForMission(missionId, { provider: 'fixture', model: 'fixture-same-model' });
  ledger.attachRun(missionId, { assignmentId: verifier.id, runId: verifierRun.id });
  let current = ledger.getMission(missionId);
  const producerView = current.assignments.find((item) => item.id === producer.id);
  const verifierView = current.assignments.find((item) => item.id === verifier.id);
  assert.notEqual(producerRun.sessionId, verifierRun.sessionId);
  assert.notEqual(producerRun.runtimeId, verifierRun.runtimeId);
  assert.equal(verifierView.independentIdentity, true);
  assert.equal(verifierView.independence[0].qualified, true);
  assert.deepEqual(verifierView.independence[0].reasons, []);
  assert.ok(verifierView.independence[0].tags.includes('separate_session'));
  assert.ok(verifierView.independence[0].tags.includes('separate_role'));
  assert.ok(!verifierView.independence[0].tags.includes('different_model'), 'same model is allowed but not called cross-model evidence');
  assert.equal(verifierView.state, 'run_prepared');
  assert.equal(producerView.runId, producerRun.id);
  assert.throws(() => ledger.attachRun(missionId, { assignmentId: verifier.id, runId: producerRun.id }), { code: 'ASSIGNMENT_ALREADY_ATTACHED' });

  finishRun(store, producerRun.id);
  current = ledger.getMission(missionId);
  assert.equal(current.assignments.find((item) => item.id === producer.id).state, 'run_returned');
  assert.equal(current.assignments.find((item) => item.id === verifier.id).state, 'run_prepared');
  assert.equal(current.criteria[0].state, 'untouched', 'a returned producer run is not a support relation');
  assert.equal(current.missionStatus, 'undecided');
  finishRun(store, verifierRun.id);
  current = ledger.getMission(missionId);
  assert.equal(current.assignments.find((item) => item.id === verifier.id).state, 'run_returned');
  assert.equal(current.assignments.find((item) => item.id === verifier.id).independentIdentity, true);
  assert.equal(current.criteria[0].state, 'untouched', 'even a returned verifier identity does not silently become evidence or acceptance');
  assert.equal(current.assessment.readyForAcceptance, false);
  assert.equal(current.acceptance, null);
  assert.equal(current.runs.length, 2);
});

test('independence checks reject same run, session, runtime, assignment and wrong roles', () => {
  const producer = { id: 'asg_p', role: 'producer', runId: 'run_p' };
  const verifier = { id: 'asg_v', role: 'verifier', runId: 'run_v' };
  const p = { id: 'run_p', session_id: 'ses_p', runtime_id: 'rt_p', provider: 'a', model: 'same' };
  const v = { id: 'run_v', session_id: 'ses_v', runtime_id: 'rt_v', provider: 'b', model: 'other' };
  assert.deepEqual(assessIndependence(producer, verifier, [p, v]).reasons, []);
  assert.ok(assessIndependence(producer, verifier, [p, v]).tags.includes('different_provider'));
  assert.ok(assessIndependence(producer, verifier, [p, v]).tags.includes('different_model'));
  const sameRun = assessIndependence(producer, { ...verifier, runId: producer.runId }, [p]);
  assert.ok(sameRun.reasons.includes('SAME_RUN'));
  assert.ok(sameRun.reasons.includes('SAME_SESSION'));
  assert.ok(sameRun.reasons.includes('SAME_RUNTIME'));
  const sameSession = assessIndependence(producer, verifier, [p, { ...v, session_id: 'ses_p' }]);
  assert.ok(sameSession.reasons.includes('SAME_SESSION'));
  assert.equal(sameSession.qualified, false);
  const sameRuntime = assessIndependence(producer, verifier, [p, { ...v, runtime_id: 'rt_p' }]);
  assert.ok(sameRuntime.reasons.includes('SAME_RUNTIME'));
  assert.equal(sameRuntime.qualified, false);
  assert.ok(assessIndependence(producer, { ...verifier, id: producer.id }, [p, v]).reasons.includes('SAME_ASSIGNMENT'));
  assert.ok(assessIndependence({ ...producer, role: 'verifier' }, verifier, [p, v]).reasons.includes('UPSTREAM_IS_NOT_PRODUCER'));
  assert.ok(assessIndependence(producer, { ...verifier, role: 'producer' }, [p, v]).reasons.includes('CHECKER_IS_NOT_VERIFIER'));
  assert.ok(assessIndependence({ ...producer, runId: null }, verifier, [p, v]).reasons.includes('PRODUCER_RUN_NOT_ATTACHED'));
  assert.equal(assessIndependence(producer, verifier, [{ ...p, id: 'run_other' }, v]).qualified, false);
  const missing = assessIndependence(producer, verifier, [{ ...p, id: 'run_other' }, v]);
  assert.equal(missing.qualified, false, 'a missing run is not silently treated as independent');
});

test('unknown upstream and failed terminal states block a verifier schedule rather than triggering a retry', (t) => {
  const { root, store, ledger } = fixture(t);
  const created = mission(ledger, root);
  const producer = ledger.planAssignment(created.mission.id, { role: 'producer', brief: '可能失去回执' });
  const verifier = ledger.planAssignment(created.mission.id, {
    role: 'verifier', brief: '等上游交付后才能开始', dependsOn: [producer.id], targetRefs: [`criterion:${created.criteria[0].id}`],
  });
  const run = store.createRunForMission(created.mission.id, { provider: 'fixture', model: 'fixture-model' });
  ledger.attachRun(created.mission.id, { assignmentId: producer.id, runId: run.id });
  store.markStarted(run.id, { name: 'fixture-runtime', version: '0' });
  store.markEnqueued(run.id, 'message-unknown');
  store.appendReceipt(run.id, event(0, 'turn/start', { turn: 1 }));
  store.transition(run.id, 'unknown', { reason: 'transport lost' });
  let current = ledger.getMission(created.mission.id);
  assert.equal(current.assignments.find((item) => item.id === producer.id).state, 'run_unknown');
  assert.equal(current.assignments.find((item) => item.id === verifier.id).state, 'blocked_upstream_unknown');
  assert.equal(current.assignments.find((item) => item.id === verifier.id).blockedBy, producer.id);
  assert.equal(store.getRun(run.id).status, 'unknown');
  assert.equal(store.listRuns().length, 1, 'planning never relaunches or creates a substitute run');
  assert.equal(current.runs[0].status, 'unknown');
});

test('outer ledger triggers reject mutation; hash checks detect edits made with triggers removed', (t) => {
  const { ledger, store } = fixture(t);
  const created = mission(ledger, process.cwd());
  ledger.addHypothesis(created.mission.id, { statement: '账本应该能发现改写' });
  assert.throws(() => store.db.prepare("UPDATE outer_events SET payload = '{}' WHERE seq = 0").run(), /append-only/);
  assert.throws(() => store.db.prepare('DELETE FROM outer_events WHERE seq = 0').run(), /append-only/);
  assert.equal(ledger.verify(created.mission.id).ok, true);
  // Simulate an out-of-band SQLite editor that disabled the guard first. There
  // is no claim of tamper-proof storage against the OS user; this detects a
  // broken hash chain, unlike an authenticated external anchor would prevent it.
  store.db.exec('DROP TRIGGER outer_events_no_update');
  store.db.prepare("UPDATE outer_events SET payload = ? WHERE seq = 2").run(JSON.stringify({ hypothesisId: 'hyp_x', statement: '被改写' }));
  const integrity = ledger.verify(created.mission.id);
  assert.equal(integrity.ok, false);
  assert.equal(integrity.reason, 'HASH_MISMATCH');
  assert.equal(integrity.seq, 2);
  assert.equal(ledger.getMission(created.mission.id).ledger.integrity.ok, false);
  assert.throws(
    () => ledger.addHypothesis(created.mission.id, { statement: '不应扩展已失真的账本' }),
    (error) => error.code === 'OUTER_LEDGER_INTEGRITY' && error.details.reason === 'HASH_MISMATCH',
  );
  assert.equal(ledger.getMission(created.mission.id).ledger.events, 3, 'the refused append changed nothing');
});

test('projectMission is a pure replay and never deduces support from returned run status', () => {
  const base = { id: 'mis_fixture', title: '纯回放', brief: '夹具', workspace: 'E:/fixture', created_at: '2026-01-01T00:00:00.000Z' };
  const events = [
    { seq: 0, at: '2026-01-01T00:00:00.000Z', kind: 'criterion/added', data: { criterionId: 'crit_1', text: '仍需证据' } },
    { seq: 1, at: '2026-01-01T00:00:01.000Z', kind: 'hypothesis/recorded', data: { hypothesisId: 'hyp_1', statement: '只是一个假设' } },
  ];
  const runs = [{ id: 'run_returned', status: 'returned', session_id: 'ses_1', provider: 'fixture', model: 'fixture', projection: { receipts: { count: 3, lastSeq: 2, continuous: true, missing: [] } } }];
  const result = projectMission(base, events, runs);
  assert.equal(result.runs[0].status, 'returned');
  assert.equal(result.criteria[0].state, 'untouched');
  assert.equal(result.hypotheses[0].state, 'untouched');
  assert.equal(result.assessment.readyForAcceptance, false);
  assert.equal(result.missionStatus, 'undecided');
  assert.equal(result.criteria.length, 1);
  assert.equal(events.length, 2);
});
