import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FolioStore } from '../src/store.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(testDir, '..', 'bin', 'folio.mjs');

function invoke(arguments_) {
  return spawnSync(process.execPath, [bin, ...arguments_], { encoding: 'utf8', windowsHide: true });
}

function json(result) {
  assert.equal(result.status, 0, `exit ${result.status}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

function fingerprint(directory) {
  return Object.fromEntries(readdirSync(directory).sort().map((name) => {
    const file = path.join(directory, name);
    const stat = statSync(file, { bigint: true });
    const bytes = readFileSync(file);
    return [name, {
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      mtimeNs: stat.mtimeNs.toString(),
    }];
  }));
}

test('the local CLI completes a mission evidence-and-judgment path without config, SDK or DSH', (t) => {
  const root = mkdtempSync(path.join(testDir, '.tmp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'empty-home'); // deliberately not initialized
  const artifact = path.join(root, 'artifact.txt');
  writeFileSync(artifact, 'fixture ALPHA v1\n');

  const created = json(invoke([
    'mission', 'create', '--home', home, '--title', 'CLI 本地总体任务', '--brief', '验证控制面，不调用模型。',
    '--workspace', root, '--criterion', '工件包含 ALPHA', '--criterion', '负责人接受使用边界', '--json',
  ]));
  const missionId = created.mission.id;
  assert.equal(created.missionStatus, 'undecided');
  assert.equal(created.criteria.length, 2);
  assert.equal(created.ledger.events, 3);
  assert.equal(created.ledger.integrity.ok, true);
  assert.equal(created.runs.length, 0);
  assert.match(missionId, /^mis_/);

  let current = json(invoke([
    'mission', 'hypothesis', missionId, '--home', home, '--statement', '相同输入会产生一致的摘要', '--json',
  ]));
  assert.equal(current.hypotheses.length, 1);
  current = json(invoke([
    'mission', 'evidence-file', missionId, '--home', home, '--title', '夹具工件', '--path', artifact, '--note', '仅为本地夹具', '--json',
  ]));
  assert.equal(current.evidence.length, 1);
  const evidence = current.evidence[0];
  assert.equal(evidence.source.bytes, Buffer.byteLength('fixture ALPHA v1\n'));
  assert.equal(evidence.snapshotCheck.status, 'unchanged');
  current = json(invoke([
    'mission', 'evidence-human', missionId, '--home', home, '--title', '负责人边界陈述',
    '--statement', '我同意只在本地夹具范围使用，不将其称作真实任务完成。', '--json',
  ]));
  const attestation = current.evidence.find((item) => item.id !== evidence.id);
  assert.equal(attestation.kind, 'human_attestation');

  const blocked = invoke(['mission', 'judge', missionId, '--home', home, '--outcome', 'accept', '--rationale', '尚无支持，不应成功']);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /ACCEPTANCE_NOT_READY/);
  current = json(invoke(['mission', 'show', missionId, '--home', home, '--json']));
  assert.equal(current.judgments.length, 0);

  const [first, second] = created.criteria;
  json(invoke([
    'mission', 'link', missionId, '--home', home, '--evidence', evidence.id,
    '--target', `criterion:${first.id}`, '--stance', 'supports', '--rationale', '快照中的文本包含标记', '--json',
  ]));
  json(invoke([
    'mission', 'link', missionId, '--home', home, '--evidence', attestation.id,
    '--target', `criterion:${second.id}`, '--stance', 'supports', '--rationale', '这是人的显式陈述，不是系统推断', '--json',
  ]));
  current = json(invoke([
    'mission', 'link', missionId, '--home', home, '--evidence', evidence.id,
    '--target', `hypothesis:${current.hypotheses[0].id}`, '--stance', 'supports', '--rationale', '只建立可审阅关系', '--json',
  ]));
  assert.equal(current.links.length, 3);
  assert.equal(current.assessment.readyForAcceptance, true);
  assert.equal(current.missionStatus, 'undecided');
  assert.equal(current.hypotheses[0].state, 'supported');

  const human = invoke(['mission', 'show', missionId, '--home', home]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /状态：未裁决/);
  assert.match(human.stdout, /它只供人工裁决，尚未自动接受/);
  assert.match(human.stdout, /人的判断记录（0）/);
  assert.match(human.stdout, /官方“已返回”不等于任务通过/);

  current = json(invoke([
    'mission', 'judge', missionId, '--home', home, '--outcome', 'accept', '--rationale', '查看两项支持关系后，由本地人工明确接受。', '--json',
  ]));
  assert.equal(current.missionStatus, 'accept');
  assert.equal(current.acceptance.needsReview, false);
  assert.equal(current.judgments[0].actor.authentication, 'none');
  assert.equal(current.judgments[0].readinessAtJudgment.readyForAcceptance, true);

  writeFileSync(artifact, 'fixture BETA v2 — changed\n');
  current = json(invoke(['mission', 'show', missionId, '--home', home, '--json']));
  assert.equal(current.evidence.find((item) => item.id === evidence.id).snapshotCheck.status, 'changed');
  assert.equal(current.criteria[0].state, 'snapshot_unavailable');
  assert.equal(current.assessment.readyForAcceptance, false);
  assert.equal(current.missionStatus, 'accept');
  assert.equal(current.acceptance.needsReview, true);
  assert.equal(current.ledger.integrity.ok, true);
  const driftText = invoke(['mission', 'show', missionId, '--home', home]);
  assert.match(driftText.stdout, /当前文件与登记快照不一致或不可读/);
  assert.match(driftText.stdout, /登记时曾有支持，但文件快照当前不可复查/);
  assert.match(driftText.stdout, /原接受记录不擦除/);

  const rejected = invoke(['mission', 'judge', missionId, '--home', home, '--outcome', 'accept', '--rationale', '快照已变化']);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /ACCEPTANCE_NOT_READY/);
  current = json(invoke([
    'mission', 'judge', missionId, '--home', home, '--outcome', 'accept', '--rationale', '明确承认证据已漂移，仅接受为未决夹具。', '--accept-open-items', '--json',
  ]));
  assert.equal(current.acceptance.acceptedWithOpenItems, true);
  assert.equal(current.judgments.length, 2);

  current = json(invoke([
    'mission', 'assign', missionId, '--home', home, '--role', 'producer', '--brief', '生成待检查工件', '--json',
  ]));
  const producer = current.assignments[0];
  assert.equal(producer.state, 'ready_to_dispatch');
  current = json(invoke([
    'mission', 'assign', missionId, '--home', home, '--role', 'verifier', '--brief', '以后由独立会话核对',
    '--depends-on', producer.id, '--target', `criterion:${first.id}`, '--json',
  ]));
  assert.equal(current.assignments.length, 2);
  assert.equal(current.assignments[1].role, 'verifier');
  assert.equal(current.assignments[1].state, 'waiting_for_dependency');
  assert.equal(current.assignments[1].independentIdentity, false);
  assert.ok(current.assignments[1].independence[0].reasons.includes('VERIFIER_RUN_NOT_ATTACHED'));
  assert.equal(current.runs.length, 0, 'assignment planning did not start any run');

  const listed = json(invoke(['mission', 'list', '--home', home, '--json']));
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, missionId);
  assert.equal(listed[0].status, 'accept');
  assert.equal(listed[0].criteria, 2);
  assert.equal(listed[0].links, 3);
  assert.equal(listed[0].assignments, 2);
  assert.equal(listed[0].runs, 0);
});

test('recovery-check consumes a candidate read-only and never changes an unknown run', (t) => {
  const root = mkdtempSync(path.join(testDir, '.tmp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const store = new FolioStore(path.join(home, 'folio.sqlite3'));
  const run = store.createRun({
    title: '未知夹具运行', brief: '只用于对账预览。', workspace: root, provider: 'fixture', model: 'fixture-model',
  });
  store.markStarted(run.id, { name: 'fixture-runtime', version: '0' });
  store.markEnqueued(run.id, 'message-fixture');
  const at = (seq, type, data) => ({ seq, time: 1700000000000 + seq, type, data });
  store.appendReceipt(run.id, at(0, 'turn/start', { turn: 1 }));
  store.appendReceipt(run.id, at(2, 'turn/end', { turn: 1, reason: { kind: 'completed' } }));
  store.transition(run.id, 'unknown', { reason: 'fixture lost the middle receipt' });
  assert.deepEqual(store.getRun(run.id, { includeReceipts: true }).projection.receipts.missing, [1]);
  store.close();

  const candidateFile = path.join(root, 'candidate.json');
  writeFileSync(candidateFile, JSON.stringify({
    sessionId: run.sessionId,
    events: [at(1, 'assistant/message', { message: { content: [{ type: 'text', text: 'Not applied.' }] } })],
  }));
  const beforePreview = fingerprint(home);
  const plan = json(invoke([
    'mission', 'recovery-check', '--home', home, '--run', run.id, '--input', candidateFile, '--label', '本地候选夹具', '--json',
  ]));
  assert.equal(plan.kind, 'reconciliation_candidate_plan');
  assert.equal(plan.applied, false);
  assert.equal(plan.authoritative, false);
  assert.equal(plan.label, '本地候选夹具');
  assert.equal(plan.current.status, 'unknown');
  assert.equal(plan.current.receiptCount, 2);
  assert.deepEqual(plan.candidate.addedSeqs, [1]);
  assert.equal(plan.union.continuous, true);
  assert.equal(plan.action, 'would_propose_status');
  assert.equal(plan.proposedStatus, 'returned');
  assert.deepEqual(fingerprint(home), beforePreview, 'recovery-check must not touch the source database');

  const reopened = new FolioStore(path.join(home, 'folio.sqlite3'));
  try {
    const after = reopened.getRun(run.id, { includeReceipts: true });
    assert.equal(after.status, 'unknown', 'candidate review must not mutate the run');
    assert.equal(after.projection.receipts.count, 2);
    assert.deepEqual(after.projection.receipts.missing, [1]);
  } finally {
    reopened.close();
  }
  const beforeHumanPreview = fingerprint(home);
  const human = invoke(['mission', 'recovery-check', '--home', home, '--run', run.id, '--input', candidateFile]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /只读预览，未写入运行状态/);
  assert.match(human.stdout, /仍需真实 DSH 适配器/);
  assert.deepEqual(fingerprint(home), beforeHumanPreview);

  writeFileSync(candidateFile, JSON.stringify({ sessionId: run.sessionId, events: [{ seq: 1, time: 'bad', type: 'assistant/message' }] }));
  const invalid = invoke(['mission', 'recovery-check', '--home', home, '--run', run.id, '--input', candidateFile]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /INVALID_CANDIDATE/);
  assert.deepEqual(fingerprint(home), beforeHumanPreview);
});

test('action-specific option names remain unknown to unrelated CLI commands', () => {
  for (const [args, name] of [
    [['show', '--task', 'itk_fixture'], 'task'],
    [['list', '--reason', 'not a recovery'], 'reason'],
    [['mission', 'show', '--task', 'itk_fixture'], 'task'],
    [['inquiry', 'run', '--reason', 'not a recovery'], 'reason'],
    [['show', '--acknowledge-drift'], 'acknowledge-drift'],
    [['inquiry', 'show', '--acknowledge-drift'], 'acknowledge-drift'],
    [['inquiry', 'run', '--acknowledge-drift'], 'acknowledge-drift'],
    [['inquiry', 'retry', 'mission_fixture', '--acknowledge-drift'], 'acknowledge-drift'],
    [['inquiry', 'recover', 'mission_fixture', '--task', 'itk_fixture', '--reason', 'operator', '--acknowledge-drift'], 'acknowledge-drift'],
    [['show', '--acknowledge-prior-drift'], 'acknowledge-prior-drift'],
    [['inquiry', 'show', 'mission_fixture', '--acknowledge-prior-drift'], 'acknowledge-prior-drift'],
    [['inquiry', 'run', '--goal', 'not a follow-up', '--acknowledge-prior-drift'], 'acknowledge-prior-drift'],
    [['inquiry', 'judge', 'mission_fixture', '--outcome', 'accept', '--acknowledge-prior-drift'], 'acknowledge-prior-drift'],
    [['inquiry', 'retry', 'mission_fixture', '--acknowledge-prior-drift'], 'acknowledge-prior-drift'],
    [['inquiry', 'recover', 'mission_fixture', '--task', 'itk_fixture', '--reason', 'operator', '--acknowledge-prior-drift'], 'acknowledge-prior-drift'],
  ]) {
    const result = invoke(args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`unknown option --${name}`));
  }
  const retry = invoke(['inquiry', 'retry', 'mission_fixture', '--task', 'itk_fixture']);
  assert.equal(retry.status, 1);
  assert.match(retry.stderr, /inquiry retry resumes the recorded task only/);
  const recover = invoke(['inquiry', 'recover', '--task', 'itk_fixture', '--reason', 'operator statement']);
  assert.equal(recover.status, 1);
  assert.match(recover.stderr, /inquiry recover needs exactly one missionId/);
  const judge = invoke(['inquiry', 'judge', '--acknowledge-drift']);
  assert.equal(judge.status, 1);
  assert.match(judge.stderr, /inquiry judge needs a missionId/);
});

test('read-only presentation commands leave the SQLite home bytes unchanged', (t) => {
  const root = mkdtempSync(path.join(testDir, '.tmp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const created = json(invoke([
    'mission', 'create', '--home', home, '--title', '只查看，不改账本', '--brief', '验证查询隔离。', '--workspace', root, '--json',
  ]));
  const writer = new FolioStore(path.join(home, 'folio.sqlite3'));
  let runId;
  try {
    runId = writer.createRun({ title: '被查看的运行', brief: '不调用模型。', workspace: root, provider: 'fixture', model: 'fixture-model' }).id;
  } finally {
    writer.close();
  }
  const before = fingerprint(home);
  for (const arguments_ of [
    ['mission', 'show', created.mission.id, '--home', home, '--json'],
    ['mission', 'show', created.mission.id, '--home', home],
    ['mission', 'list', '--home', home, '--json'],
    ['list', '--home', home, '--json'],
    ['list', '--home', home],
    ['show', runId, '--home', home, '--json'],
    ['show', runId, '--home', home, '--receipts'],
  ]) {
    const result = invoke(arguments_);
    assert.equal(result.status, 0, `${arguments_.join(' ')}\n${result.stderr}`);
    assert.deepEqual(fingerprint(home), before, `${arguments_.slice(0, 2).join(' ')} must not touch the SQLite home`);
  }
  for (const arguments_ of [
    ['mission', 'show', 'mis_missing', '--home', home],
    ['show', 'run_missing', '--home', home],
  ]) {
    const missing = invoke(arguments_);
    assert.equal(missing.status, 1);
    assert.deepEqual(fingerprint(home), before, `${arguments_.slice(0, 2).join(' ')} must clean up its snapshot on failure too`);
  }
  const absentHome = path.join(root, 'absent-home');
  const absent = invoke(['mission', 'list', '--home', absentHome]);
  assert.equal(absent.status, 1);
  assert.match(absent.stderr, /FOLIO_DATABASE_MISSING/);
  assert.equal(existsSync(absentHome), false, 'a read command must not initialize a missing home');
});
