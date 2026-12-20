import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { projectMeta } from '../src/meta.js';
import { buildReviewView, judgeRequest, readRetainedEvidence, runReviewCli, startReviewServer } from '../src/review.js';

function fixture() {
  return {
    mission: { id: 'mis_fixture', title: '审阅测试', brief: '原始目的' },
    missionStatus: 'undecided',
    workspace: 'C:\\private-home-not-for-the-page',
    meta: { cycles: [{
      id: 'cyc_fixture', ordinal: 2, title: '一份真实的综合报告', goal: '原始目的与边界',
      createdAt: '2026-12-20T01:00:00.000Z', status: 'awaiting_human',
      tasks: [
        {
          taskId: 'task_framework', kind: 'framework', title: '总体定性', state: 'reported', attempt: 1,
          run: { id: 'run_secret_framework', status: 'returned', sessionId: 'ses_secret_framework', toolCalls: 0, toolResults: 0, toolFailures: 0 },
          report: {
            restatement: '总体复述',
            boundary: { inside: ['系统内的实际步骤'], outside: ['不在本轮范围内的环境'], interfaces: ['目标与产物的交换'] },
            aims: ['目的'], tensions: ['两难'], hypotheses: ['假设'], unknowns: ['未知'],
            variables: [{ name: '计数', definition: '定义', measure: '怎样测', scale: '尺度' }],
            inquiries: [{ key: 'q1', kind: 'quantitative', title: '工作包', question: '问题', deliverable: '应交回' }],
            artifact: { path: 'C:\\private-home-not-for-the-page\\report.json', sha256: 'secret-sha' },
          },
        },
        {
          taskId: 'task_producer', kind: 'producer', inquiryKey: 'q1', quantitative: true,
          title: '工作包执行', state: 'reported', attempt: 2,
          run: { id: 'run_secret_producer', status: 'returned', sessionId: 'ses_secret_producer', toolCalls: 9, toolResults: 8, toolFailures: 1 },
          report: {
            answer: '执行者主张', method: ['方法'], findings: ['发现'], limitations: ['限制'],
            measurements: [{ name: '比例', estimate: '1/3', unit: '比例', basis: 'derived', derivation: '推导', source: '来源' }],
            files: ['production/cycle/q1/result.txt'],
          },
        },
        {
          taskId: 'task_verifier', kind: 'verifier', inquiryKey: 'q1', title: '核验：工作包', state: 'reported', attempt: 1,
          run: { id: 'run_secret_verifier', status: 'returned', sessionId: 'ses_secret_verifier', toolCalls: 4, toolResults: 4, toolFailures: 0 },
          report: {
            checks: [
              { claim: '主张一', method: '方法一', observed: '观察一', judgment: 'supports' },
              { claim: '主张二', method: '方法二', observed: '观察二', judgment: 'inconclusive' },
            ],
            notChecked: ['未核验'], files: ['verification/cycle/q1/recheck.txt'],
          },
        },
        {
          taskId: 'task_synthesis', kind: 'synthesizer', title: '综合集成', state: 'reported', attempt: 1,
          run: { id: 'run_secret_synth', status: 'returned', sessionId: 'ses_secret_synth', toolCalls: 0, toolResults: 0, toolFailures: 0 },
          report: {
            changes: ['变化'], agreements: ['一致'], conflicts: ['分歧'], unresolved: ['未决'],
            nextStep: { question: '下一问题', why: '为什么', action: '怎样做' },
            decision: { question: '你怎样决定？', options: [{ label: '先验证', consequence: '仍有成本' }, { label: '暂停', consequence: '缺证据' }] },
          },
        },
      ],
      frame: {}, synthesis: {
        changes: ['变化'], agreements: ['一致'], conflicts: ['分歧'], unresolved: ['未决'],
        nextStep: { question: '下一问题', why: '为什么', action: '怎样做' },
        decision: { question: '你怎样决定？', options: [{ label: '先验证', consequence: '仍有成本' }, { label: '暂停', consequence: '缺证据' }] },
      },
      decision: null,
    }] },
    inquiryArtifacts: [
      ...Array.from({ length: 8 }, (_, index) => ({ cycleId: 'cyc_fixture', taskId: 'task_producer', path: `C:\\private-${index}`, status: 'unchanged', recorded: { sha256: 'secret' } })),
      { cycleId: 'cyc_fixture', taskId: 'task_verifier', path: 'C:\\private-changed', status: 'changed' },
      { cycleId: 'older-cycle', path: 'C:\\private-old', status: 'missing_or_unreadable' },
    ],
    inquirySources: [
      { cycleId: 'cyc_fixture', snapshot: 'C:\\private-source', status: 'unchanged' },
      { cycleId: 'older-cycle', snapshot: 'C:\\private-old-source', status: 'changed' },
    ],
    runs: [{ session_id: 'ses_secret_top' }],
    ledger: { integrity: { ok: true }, events: 17, headHash: 'secret-head' },
  };
}

const VIEW = buildReviewView(fixture(), 'mis_fixture');

// Build the review input from the real event projection, not from invented
// task states. These runs are receipts-only fixtures; the ledger tests below
// cover the real write authority separately.
function projectedMission(events, runs, extras = {}) {
  return {
    mission: { id: 'mis_projected', title: '投影回归', brief: '检查所有当前工作包与真实状态。' },
    missionStatus: 'undecided',
    meta: projectMeta(events, runs),
    inquiryArtifacts: [], inquirySources: [], runs: [],
    ledger: { integrity: { ok: true }, events: events.length },
    ...extras,
  };
}

const projectionCycle = 'cyc_projected';
const projectionAt = '2026-12-20T05:00:00.000Z';
const openedEvent = { kind: 'inquiry/cycle-opened', data: {
  cycleId: projectionCycle, ordinal: 1, goal: '原始目的', title: '两个工作包', createdAt: projectionAt, maxInquiries: 2,
} };
const planEvent = (fields) => ({ kind: 'inquiry/task-planned', data: { cycleId: projectionCycle, createdAt: projectionAt, dependsOn: [], ...fields } });
const attachEvent = (taskId, runId) => ({ kind: 'inquiry/run-attached', data: { cycleId: projectionCycle, taskId, runId, attachedAt: projectionAt } });
const reportEvent = (taskId, reportKind, report) => ({ kind: 'inquiry/report-recorded', data: {
  cycleId: projectionCycle, taskId, reportKind, report, artifact: { path: `C:\\private-projected\\${taskId}`, sha256: 'secret-projected', bytes: 1 },
  supportingFiles: [], recordedAt: projectionAt,
} });
const returnedRun = (id, toolCalls) => ({
  id, status: 'returned', session_id: `ses_secret_${id}`,
  projection: { receipts: null, toolCalls, toolResults: toolCalls, toolFailures: 0 },
});
const producerReport = (key) => ({
  answer: `ANSWER-${key}`, method: [`METHOD-${key}`], findings: [`FINDING-${key}`], limitations: [],
  measurements: [{ name: `比例-${key}`, estimate: '12', unit: '%', basis: 'assumed', derivation: '假设估计', source: '合成回归样例' }],
  files: [],
});
const verifierReport = (key) => ({
  checks: [{ claim: `CLAIM-${key}`, method: '独立方法', observed: '观察值', judgment: 'inconclusive' }],
  notChecked: [`NOT_CHECKED-${key}`], files: [`verification/${key}/result.txt`],
});
const synthesisReport = {
  changes: ['变化'], agreements: ['一致'], conflicts: ['分歧'], unresolved: ['未决'],
  nextStep: { question: '下一步？', why: '理由', action: '动作' },
  decision: { question: '你怎样决定？', options: [{ label: '继续验证', consequence: '仍需工作' }] },
};

function multiInquiryProjection() {
  const inquiries = [
    { key: 'q1', kind: 'quantitative', title: '第一工作包', question: '问题一', deliverable: '交付一' },
    { key: 'q2', kind: 'qualitative', title: '第二工作包', question: '问题二', deliverable: '交付二' },
  ];
  const events = [openedEvent,
    planEvent({ taskId: 't_f', kind: 'framework', title: '总体定性', question: '原始目的' }),
    attachEvent('t_f', 'r_f'),
    reportEvent('t_f', 'frame', {
      restatement: '两个工作包都要读', aims: ['整体'], tensions: [], hypotheses: [], unknowns: [], variables: [], inquiries,
    }),
  ];
  const runs = [returnedRun('r_f', 0)];
  for (const [index, inquiry] of inquiries.entries()) {
    const producerId = `t_p${index + 1}`;
    const verifierId = `t_v${index + 1}`;
    events.push(
      planEvent({ taskId: producerId, kind: 'producer', title: inquiry.title, question: inquiry.question,
        inquiryKey: inquiry.key, deliverable: inquiry.deliverable, quantitative: index === 0, attempt: 1 }),
      attachEvent(producerId, `r_p${index + 1}`),
      reportEvent(producerId, 'producer', producerReport(inquiry.key)),
      planEvent({ taskId: verifierId, kind: 'verifier', title: `核验：${inquiry.title}`, question: inquiry.question,
        inquiryKey: inquiry.key, quantitative: false, attempt: 1 }),
      attachEvent(verifierId, `r_v${index + 1}`),
      reportEvent(verifierId, 'verifier', verifierReport(inquiry.key)),
    );
    runs.push(returnedRun(`r_p${index + 1}`, index + 1), returnedRun(`r_v${index + 1}`, index + 2));
  }
  events.push(
    planEvent({ taskId: 't_s', kind: 'synthesizer', title: '综合集成', question: '综合' }),
    attachEvent('t_s', 'r_s'),
    reportEvent('t_s', 'synthesis', synthesisReport),
  );
  runs.push(returnedRun('r_s', 0));
  return projectedMission(events, runs);
}

function retriedProjection() {
  const frame = { restatement: 'NEW_FRAME', aims: ['目的'], tensions: [], hypotheses: [], unknowns: [], variables: [],
    inquiries: [{ key: 'q1', kind: 'quantitative', title: '第一工作包', question: '问题', deliverable: '交付' }] };
  const events = [openedEvent,
    planEvent({ taskId: 't_f_old', kind: 'framework', title: '总体定性', question: '目的', attempt: 1 }),
    planEvent({ taskId: 't_f_new', kind: 'framework', title: '总体定性', question: '目的', attempt: 2, retryOfTaskId: 't_f_old' }),
    attachEvent('t_f_new', 'r_f_new'), reportEvent('t_f_new', 'frame', frame),
    planEvent({ taskId: 't_p_old', kind: 'producer', title: '第一工作包', question: '问题', inquiryKey: 'q1',
      deliverable: '交付', quantitative: true, attempt: 1 }),
    planEvent({ taskId: 't_p_new', kind: 'producer', title: '第一工作包', question: '问题', inquiryKey: 'q1',
      deliverable: '交付', quantitative: true, attempt: 2, retryOfTaskId: 't_p_old' }),
    attachEvent('t_p_new', 'r_p_new'), reportEvent('t_p_new', 'producer', producerReport('current')),
    planEvent({ taskId: 't_v_old', kind: 'verifier', title: '核验：第一工作包', question: '问题', inquiryKey: 'q1',
      quantitative: false, attempt: 1 }),
    planEvent({ taskId: 't_v_new', kind: 'verifier', title: '核验：第一工作包', question: '问题', inquiryKey: 'q1',
      quantitative: false, attempt: 2, retryOfTaskId: 't_v_old' }),
    attachEvent('t_v_new', 'r_v_new'), reportEvent('t_v_new', 'verifier', verifierReport('current')),
    planEvent({ taskId: 't_s', kind: 'synthesizer', title: '综合集成', question: '综合' }),
    attachEvent('t_s', 'r_s'), reportEvent('t_s', 'synthesis', synthesisReport),
  ];
  const runs = [returnedRun('r_f_new', 0), returnedRun('r_p_new', 3), returnedRun('r_v_new', 4), returnedRun('r_s', 0)];
  return projectedMission(events, runs, {
    inquiryArtifacts: [
      { cycleId: projectionCycle, taskId: 't_p_old', path: 'C:\\private-projected\\old', status: 'changed' },
      { cycleId: projectionCycle, taskId: 't_p_new', path: 'C:\\private-projected\\new', status: 'unchanged' },
    ],
  });
}

async function withServer(recordDecision, use, view = VIEW, loadEvidence) {
  const review = await startReviewServer({ home: 'unused-in-fixture', missionId: 'mis_fixture', port: 0, loadView: async () => view, recordDecision, loadEvidence });
  try {
    await use(review);
  } finally {
    await review.close();
  }
}

function submit(review, payload, extraHeaders = {}) {
  return fetch(`${review.origin}/api/judge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: review.origin, ...extraHeaders },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

test('the review projection keeps reports, disagreement and unresolved items while excluding runtime internals', () => {
  assert.equal(VIEW.mission.title, '审阅测试');
  assert.equal(VIEW.cycle.ordinal, 2);
  assert.deepEqual(VIEW.cycle.tasks.map((item) => [item.kind, item.reportPresent, item.toolCalls]), [
    ['framework', true, 0], ['producer', true, 9], ['verifier', true, 4], ['synthesizer', true, 0],
  ]);
  assert.deepEqual(VIEW.cycle.verifiers[0].checks.map((item) => item.judgment), ['supports', 'inconclusive']);
  assert.deepEqual(VIEW.cycle.frame.boundary, {
    inside: ['系统内的实际步骤'], outside: ['不在本轮范围内的环境'], interfaces: ['目标与产物的交换'],
  });
  const legacy = fixture();
  delete legacy.meta.cycles[0].tasks[0].report.boundary;
  assert.deepEqual(buildReviewView(legacy, 'mis_fixture').cycle.frame.boundary, { inside: [], outside: [], interfaces: [] });
  assert.equal(VIEW.cycle.producers[0].inquiryTitle, '工作包');
  assert.equal(VIEW.cycle.producers[0].measurements[0].unit, '比例');
  assert.deepEqual(VIEW.cycle.synthesis.conflicts, ['分歧']);
  assert.equal(VIEW.cycle.synthesis.decision.question, '你怎样决定？');
  assert.deepEqual(VIEW.cycle.artifacts, { registered: 9, unchanged: 8 });
  assert.deepEqual(VIEW.cycle.sources, { registered: 1, unchanged: 1 });
  assert.deepEqual(VIEW.ledger, { integrity: true, events: 17 });
  const serialized = JSON.stringify(VIEW);
  for (const secret of ['private-home', 'ses_secret', 'secret-sha', 'secret-head', 'private-source', 'run_secret']) {
    assert.equal(serialized.includes(secret), false, `page projection leaks ${secret}`);
  }
});

test('the review projection shows an actual recorded decision and handles a mission with no round yet', () => {
  const mission = fixture();
  mission.meta.cycles[0].decision = {
    outcome: 'continue', rationale: '我选择先验证。', createdAt: '2026-12-20T02:00:00.000Z',
    selectedOption: { index: 1, label: '先验证', consequence: '仍有成本' }, actor: { authentication: 'none' },
  };
  const view = buildReviewView(mission, 'mis_fixture');
  assert.deepEqual(view.cycle.decision, {
    outcome: 'continue', rationale: '我选择先验证。', createdAt: '2026-12-20T02:00:00.000Z',
    selectedOption: { index: 1, label: '先验证', consequence: '仍有成本' },
  });
  assert.throws(() => buildReviewView(mission, 'mis_other'), /not present/);
  assert.equal(buildReviewView({ mission: { id: 'mis_empty', title: '空任务', brief: '' }, meta: { cycles: [] }, ledger: { integrity: { ok: false }, events: 0 } }, 'mis_empty').cycle, null);
});

test('every selected inquiry keeps its own producer and verifier report in the review projection', () => {
  const mission = multiInquiryProjection();
  const projectedTasks = mission.meta.cycles[0].tasks;
  assert.equal(projectedTasks.length, 6);
  assert.equal(projectedTasks.every((task) => task.state === 'reported' && task.run?.status === 'returned'), true);
  const view = buildReviewView(mission, 'mis_projected');
  assert.deepEqual(view.cycle.producers.map((item) => [item.inquiryKey, item.inquiryTitle, item.answer]), [
    ['q1', '第一工作包', 'ANSWER-q1'], ['q2', '第二工作包', 'ANSWER-q2'],
  ]);
  assert.deepEqual(view.cycle.producers.map((item) => [item.quantitative, item.measurements[0].unit, item.measurements[0].basis]), [
    [true, '%', 'assumed'], [false, '%', 'assumed'],
  ]);
  assert.deepEqual(view.cycle.verifiers.map((item) => [item.inquiryKey, item.checks[0].claim, item.notChecked[0]]), [
    ['q1', 'CLAIM-q1', 'NOT_CHECKED-q1'], ['q2', 'CLAIM-q2', 'NOT_CHECKED-q2'],
  ]);
  assert.equal(view.cycle.tasks.length, 6);
  assert.equal(view.cycle.tasks.filter((item) => item.kind === 'producer').length, 2);
  assert.equal(view.cycle.tasks.filter((item) => item.kind === 'verifier').length, 2);
  assert.equal(JSON.stringify(view).includes('ANSWER-q2'), true);
  assert.equal(JSON.stringify(view).includes('CLAIM-q2'), true);
  assert.equal(JSON.stringify(view).includes('ses_secret'), false);
});

test('a recovered or retried attempt shows the current report, not its superseded report-less predecessor', () => {
  const mission = retriedProjection();
  const projected = mission.meta.cycles[0].tasks;
  assert.deepEqual(projected.filter((task) => task.supersededByTaskId).map((task) => [task.taskId, task.state]), [
    ['t_f_old', 'planned'], ['t_p_old', 'planned'], ['t_v_old', 'planned'],
  ]);
  assert.equal(projected.find((task) => task.taskId === 't_p_new').state, 'reported');
  const view = buildReviewView(mission, 'mis_projected');
  assert.equal(view.cycle.supersededAttempts, 3);
  assert.deepEqual(view.cycle.tasks.map((task) => [task.kind, task.state, task.attempt, task.reportPresent]), [
    ['framework', 'reported', 2, true], ['producer', 'reported', 2, true],
    ['verifier', 'reported', 2, true], ['synthesizer', 'reported', 1, true],
  ]);
  assert.equal(view.cycle.frame.restatement, 'NEW_FRAME');
  assert.equal(view.cycle.producers[0].answer, 'ANSWER-current');
  assert.equal(view.cycle.verifiers[0].checks[0].claim, 'CLAIM-current');
  assert.equal(view.cycle.synthesis.nextStep.question, '下一步？');
  assert.deepEqual(view.cycle.artifacts, { registered: 1, unchanged: 1 });
  assert.equal(JSON.stringify(view).includes('t_p_old'), false);
});

test('source snapshot status is projected next to registered artifacts and stays scoped to the current round', () => {
  const mission = fixture();
  mission.inquirySources.push(
    { cycleId: 'cyc_fixture', snapshot: 'C:\\private-source-changed', status: 'changed' },
    { cycleId: 'cyc_fixture', snapshot: 'C:\\private-source-missing', status: 'missing_or_unreadable' },
  );
  const view = buildReviewView(mission, 'mis_fixture');
  assert.deepEqual(view.cycle.artifacts, { registered: 9, unchanged: 8 });
  assert.deepEqual(view.cycle.sources, { registered: 3, unchanged: 1 });
  assert.equal(JSON.stringify(view).includes('private-source'), false);
});

test('a loopback review serves only its own assets and a bounded read projection', async () => {
  await withServer(async () => { throw new Error('GET must not record a decision'); }, async (review) => {
    const page = await fetch(`${review.origin}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /^text\/html/);
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    assert.match(await page.text(), /src="\/app\.js"/);
    assert.equal((await fetch(`${review.origin}/app.js`)).status, 200);
    assert.match((await fetch(`${review.origin}/style.css`)).headers.get('content-type'), /^text\/css/);
    const response = await fetch(`${review.origin}/api/mission`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.view.cycle.title, '一份真实的综合报告');
    assert.equal(JSON.stringify(body).includes('private-home'), false);
    assert.equal((await fetch(`${review.origin}/not-a-resource`)).status, 404);
    await new Promise((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port: review.port, path: '/api/mission', headers: { Host: 'attacker.example' } }, (reply) => {
        let data = '';
        reply.on('data', (chunk) => { data += chunk; });
        reply.on('end', () => { try { assert.equal(reply.statusCode, 403); assert.equal(JSON.parse(data).error.code, 'REVIEW_HOST_REFUSED'); resolve(); } catch (error) { reject(error); } });
      });
      request.on('error', reject);
      request.end();
    });
  });
});

test('a same-origin explicit POST records exactly the validated judgment; invalid or cross-origin attempts never call the ledger', async () => {
  const calls = [];
  await withServer(async (input) => {
    calls.push(input);
    return { outcome: input.outcome, rationale: input.rationale, createdAt: '2026-12-20T03:00:00.000Z', selectedOption: { index: 1, label: '先验证', consequence: '仍有成本' } };
  }, async (review) => {
    assert.equal((await submit(review, { cycleId: 'cyc_fixture', outcome: 'accept', rationale: 'x' }, { Origin: 'http://attacker.example' })).status, 403);
    assert.equal((await submit(review, { cycleId: 'cyc_fixture', outcome: 'accept', rationale: 'x' }, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await submit(review, '{bad json')).status, 400);
    assert.equal((await submit(review, { cycleId: 'cyc_fixture', outcome: 'invented', rationale: 'x' })).status, 400);
    assert.equal((await submit(review, { cycleId: 'cyc_fixture', outcome: 'continue', selectedOption: '1', rationale: 'x' })).status, 400);
    assert.equal((await submit(review, { cycleId: 'cyc_fixture', outcome: 'accept', acknowledgeDrift: 'yes' })).status, 400);
    assert.equal((await submit(review, 'x'.repeat(128 * 1024 + 1))).status, 413);
    assert.equal(calls.length, 0);
    const response = await submit(review, { cycleId: 'cyc_fixture', outcome: 'continue', rationale: '先做小规模验证。', selectedOption: 1 });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.decision.outcome, 'continue');
    assert.deepEqual(calls, [{ cycleId: 'cyc_fixture', outcome: 'continue', rationale: '先做小规模验证。', selectedOption: 1, acknowledgeDrift: false }]);
    assert.equal((await fetch(`${review.origin}/api/judge`)).status, 405);
  });
});

test('server input keeps an omitted rationale absent so the ledger stays the authority for that judgment', async () => {
  const calls = [];
  await withServer(async (input) => {
    calls.push(input);
    return { outcome: input.outcome, rationale: input.rationale, createdAt: '2026-12-20T03:00:00.000Z', selectedOption: { index: 2, label: '方向二', consequence: '后果' } };
  }, async (review) => {
    const response = await submit(review, { cycleId: 'cyc_fixture', outcome: 'continue', selectedOption: 2 });
    assert.equal(response.status, 201);
    assert.equal(calls.length, 1);
    assert.equal(Object.hasOwn(calls[0], 'rationale'), false);
    assert.equal(calls[0].selectedOption, 2);
  });
});

test('the body limit admits a full 20,000-unit rationale in UTF-8 or worst-case JSON escaping', async () => {
  const calls = [];
  const rationale = '你'.repeat(20_000);
  const escaped = '\u0001'.repeat(20_000);
  await withServer(async (input) => {
    calls.push(input);
    return { outcome: input.outcome, rationale: input.rationale, createdAt: '2026-12-20T03:00:00.000Z', selectedOption: null };
  }, async (review) => {
    const cjk = await submit(review, { cycleId: 'cyc_fixture', outcome: 'stop', rationale });
    assert.equal(cjk.status, 201);
    assert.equal(calls[0].rationale, rationale);
    assert.equal(Buffer.byteLength(JSON.stringify({ cycleId: 'cyc_fixture', outcome: 'stop', rationale })), 60_057);
    const controls = await submit(review, { cycleId: 'cyc_fixture', outcome: 'stop', rationale: escaped });
    assert.equal(controls.status, 201);
    assert.equal(calls[1].rationale.length, 20_000);
    assert.equal(calls[1].rationale, escaped);
    assert.equal((await submit(review, 'x'.repeat(128 * 1024 + 1))).status, 413);
    assert.equal(calls.length, 2);
  });
});

test('drift is refused by default and only an explicit acknowledgment reaches the ledger', async () => {
  const calls = [];
  await withServer(async (input) => {
    calls.push(input);
    if (!input.acknowledgeDrift) {
      const error = new Error('registered files changed');
      error.code = 'INQUIRY_DRIFT_ACK_REQUIRED';
      error.details = { drift: [{ path: 'private/path', status: 'changed' }, { path: 'other', status: 'missing_or_unreadable' }] };
      throw error;
    }
    return { outcome: input.outcome, rationale: input.rationale, createdAt: '2026-12-20T04:00:00.000Z', selectedOption: null };
  }, async (review) => {
    const payload = { cycleId: 'cyc_fixture', outcome: 'stop', rationale: '查到的材料已经变化。' };
    const refused = await submit(review, payload);
    assert.equal(refused.status, 409);
    const refusal = await refused.json();
    assert.equal(refusal.error.code, 'INQUIRY_DRIFT_ACK_REQUIRED');
    assert.equal(refusal.error.driftCount, 2);
    assert.equal(JSON.stringify(refusal).includes('private/path'), false);
    assert.equal(calls[0].acknowledgeDrift, false);
    const recorded = await submit(review, { ...payload, acknowledgeDrift: true });
    assert.equal(recorded.status, 201);
    assert.equal(calls[1].acknowledgeDrift, true);
  });
});

test('the review projection exposes only current registered supporting files as pathless evidence handles', () => {
  const mission = fixture();
  const producerDigest = 'a'.repeat(64);
  const verifierDigest = 'b'.repeat(64);
  mission.inquiryArtifacts.push(
    {
      cycleId: 'cyc_fixture', taskId: 'task_producer', role: 'supporting-file',
      path: 'C:\\private-raw\\result.txt', status: 'changed',
      recorded: { relative: 'production\\cyc_fixture\\q1\\result.txt', sha256: producerDigest, bytes: 5 },
    },
    {
      cycleId: 'cyc_fixture', taskId: 'task_producer', role: 'materialized-report',
      path: 'C:\\private-raw\\report.json', status: 'unchanged', recorded: { sha256: 'c'.repeat(64), bytes: 5 },
    },
    {
      cycleId: 'cyc_fixture', taskId: 'task_verifier', role: 'supporting-file',
      path: 'C:\\private-raw\\recheck.txt', status: 'unchanged',
      recorded: { relative: 'verification\\cyc_fixture\\q1\\recheck.txt', sha256: verifierDigest, bytes: 6 },
    },
    {
      cycleId: 'cyc_fixture', taskId: 'task_old_attempt', role: 'supporting-file',
      path: 'C:\\private-raw\\old.txt', status: 'unchanged',
      recorded: { relative: 'production\\old.txt', sha256: 'd'.repeat(64), bytes: 2 },
    },
  );
  mission.inquiryRetainedFiles = [
    {
      cycleId: 'cyc_fixture', taskId: 'task_producer', role: 'supporting-file',
      relative: 'production\\cyc_fixture\\q1\\result.txt', status: 'unchanged',
      sha256: producerDigest, bytes: 5, path: 'C:\\private-retained\\producer',
    },
    {
      cycleId: 'cyc_fixture', taskId: 'task_verifier', role: 'supporting-file',
      relative: 'verification/cyc_fixture/q1/recheck.txt', status: 'changed',
      sha256: verifierDigest, bytes: 6, path: 'C:\\private-retained\\verifier',
    },
  ];
  const view = buildReviewView(mission, 'mis_fixture');
  assert.deepEqual(view.cycle.producers[0].evidence, [{
    id: 0, name: 'production/cyc_fixture/q1/result.txt', bytes: 5, sha256: producerDigest,
    status: 'changed', retained: { status: 'unchanged', previewable: true },
  }]);
  assert.deepEqual(view.cycle.verifiers[0].evidence, [{
    id: 1, name: 'verification/cyc_fixture/q1/recheck.txt', bytes: 6, sha256: verifierDigest,
    status: 'unchanged', retained: { status: 'changed', previewable: false },
  }]);
  assert.equal(JSON.stringify(view).includes('private-raw'), false);
  assert.equal(JSON.stringify(view).includes('private-retained'), false);
  assert.equal(JSON.stringify(view).includes('task_old_attempt'), false);
});

test('a retained original is returned only after its recorded bytes and digest still match', (t) => {
  const root = mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'retained');
  const bytes = Buffer.from('\uFEFF原文第一行\r\n第二行\n', 'utf8');
  writeFileSync(file, bytes);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const info = {
    id: 0, name: 'production/cycle/q1/result.txt', bytes: bytes.length, sha256, status: 'changed',
    retained: { status: 'unchanged', previewable: true },
  };
  const row = { info, retainedPath: file };
  const evidence = readRetainedEvidence(row);
  assert.equal(evidence.text, '\uFEFF原文第一行\r\n第二行\n');
  assert.equal(evidence.status, 'changed');
  assert.throws(() => readRetainedEvidence({ info: { ...info, retained: null }, retainedPath: file }), {
    code: 'REVIEW_EVIDENCE_NO_RETAINED',
  });
  assert.throws(() => readRetainedEvidence({ info: { ...info, bytes: 262145 }, retainedPath: file }), {
    code: 'REVIEW_EVIDENCE_TOO_LARGE',
  });
  const sameSize = Buffer.from(bytes);
  sameSize[0] ^= 1;
  assert.equal(sameSize.length, bytes.length);
  writeFileSync(file, sameSize);
  assert.throws(() => readRetainedEvidence(row), { code: 'REVIEW_EVIDENCE_RETAINED_CHANGED' });
  writeFileSync(file, '改了');
  assert.throws(() => readRetainedEvidence(row), { code: 'REVIEW_EVIDENCE_RETAINED_CHANGED' });
  const binary = Buffer.from([0xff, 0xfe, 0x00]);
  writeFileSync(file, binary);
  const binaryInfo = {
    ...info, bytes: binary.length, sha256: createHash('sha256').update(binary).digest('hex'),
  };
  assert.throws(() => readRetainedEvidence({ info: binaryInfo, retainedPath: file }), {
    code: 'REVIEW_EVIDENCE_NOT_TEXT',
  });
  const withNul = Buffer.from('前\0后', 'utf8');
  writeFileSync(file, withNul);
  const nulInfo = {
    ...info, bytes: withNul.length, sha256: createHash('sha256').update(withNul).digest('hex'),
  };
  assert.throws(() => readRetainedEvidence({ info: nulInfo, retainedPath: file }), {
    code: 'REVIEW_EVIDENCE_NOT_TEXT',
  });
});

test('registered evidence is readable only through a read-only server handle, never an arbitrary path', async () => {
  const calls = [];
  const evidence = {
    id: 0, name: 'production/cycle/q1/result.txt', bytes: 5, sha256: 'a'.repeat(64),
    status: 'unchanged', retained: { status: 'unchanged', previewable: true },
    text: '原文 <script>doNotRun()</script>',
  };
  await withServer(async () => { throw new Error('evidence GET must not record a decision'); }, async (review) => {
    const response = await fetch(`${review.origin}/api/evidence/0`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/json/);
    assert.equal((await response.json()).evidence.text, evidence.text);
    assert.deepEqual(calls, [0]);
    const head = await fetch(`${review.origin}/api/evidence/0`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.deepEqual(calls, [0, 0]);
    assert.equal((await fetch(`${review.origin}/api/evidence/01`)).status, 404);
    assert.equal((await fetch(`${review.origin}/api/evidence/0`, { method: 'POST' })).status, 404);
    assert.equal((await fetch(`${review.origin}/api/evidence/1`)).status, 409);
    assert.deepEqual(calls, [0, 0, 1]);
    const refusal = await (await fetch(`${review.origin}/api/evidence/1`)).json();
    assert.equal(refusal.error.code, 'REVIEW_EVIDENCE_RETAINED_CHANGED');
    assert.equal(JSON.stringify(refusal).includes('private'), false);
  }, VIEW, async (id) => {
    calls.push(id);
    if (id !== 0) {
      const error = new Error('留存副本已改变或不可读。');
      error.code = 'REVIEW_EVIDENCE_RETAINED_CHANGED';
      error.statusCode = 409;
      throw error;
    }
    return evidence;
  });
});

test('judge input validation preserves the ledger distinction between continuing and other outcomes', () => {
  assert.deepEqual(judgeRequest({ cycleId: 'cyc_a', outcome: 'continue', selectedOption: 2 }), {
    cycleId: 'cyc_a', outcome: 'continue', selectedOption: 2, acknowledgeDrift: false,
  });
  assert.equal(Object.hasOwn(judgeRequest({ cycleId: 'cyc_a', outcome: 'continue', selectedOption: 2 }), 'rationale'), false);
  assert.equal(judgeRequest({ cycleId: 'cyc_a', outcome: 'stop', rationale: '' }).rationale, '');
  assert.equal(judgeRequest({ cycleId: 'cyc_a', outcome: 'accept' }).selectedOption, null);
  assert.throws(() => judgeRequest({ cycleId: 'bad id', outcome: 'accept' }), { code: 'REVIEW_CYCLE_REQUIRED' });
  assert.throws(() => judgeRequest({ cycleId: 'cyc_a', outcome: 'accept', selectedOption: 0 }), { code: 'REVIEW_OPTION_INVALID' });
  assert.throws(() => judgeRequest({ cycleId: 'cyc_a', outcome: 'accept', rationale: 'x'.repeat(20_001) }), { code: 'REVIEW_RATIONALE_TOO_LONG' });
});

test('review-only arguments cannot be silently accepted by another command, or unrelated arguments by review', async () => {
  const cli = fileURLToPath(new URL('../bin/folio.mjs', import.meta.url));
  const unrelated = spawnSync(process.execPath, [cli, 'list', '--port', '43134'], { encoding: 'utf8' });
  assert.equal(unrelated.status, 1);
  assert.match(unrelated.stderr, /unknown option --port/);
  await assert.rejects(runReviewCli([], { home: 'unused-in-this-assertion', mission: 'mis_fixture', outcome: 'accept' }), /review only accepts/);
  await assert.rejects(runReviewCli([], { home: 'unused-in-this-assertion', mission: 'mis_fixture', 'timeout-ms': '1000' }), /review only accepts/);
  await assert.rejects(runReviewCli([], { home: 'unused-in-this-assertion', mission: 'mis_fixture', port: '65536' }), /from 0 to 65535/);
  await assert.rejects(runReviewCli([], { home: 'unused-in-this-assertion' }), /valid --mission/);
  await assert.rejects(runReviewCli([], { mission: 'mis_fixture' }), /needs --home/);
});
