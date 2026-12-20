import test from 'node:test';
import assert from 'node:assert/strict';

import { planReconciliation } from '../src/recovery.js';

const ev = (seq, type, data = {}) => ({ seq, time: 1700000000000 + seq, type, data });

function mirror(status = 'unknown') {
  return {
    id: 'run_fixture', session_id: 'ses_fixture', status,
    receipts: [
      ev(0, 'turn/start', { turn: 1 }),
      ev(1, 'assistant/message', { message: { content: [{ type: 'text', text: 'A claim.' }] } }),
    ],
  };
}

test('a candidate that fills the official terminal gap yields only a non-authoritative status proposal', () => {
  const run = mirror();
  const before = JSON.stringify(run);
  const plan = planReconciliation({
    run, label: 'local-fixture.json',
    candidate: { sessionId: 'ses_fixture', events: [ev(2, 'turn/end', { turn: 1, reason: { kind: 'completed' } })] },
  });
  assert.equal(plan.kind, 'reconciliation_candidate_plan');
  assert.equal(plan.applied, false);
  assert.equal(plan.authoritative, false);
  assert.equal(plan.label, 'local-fixture.json');
  assert.equal(plan.current.status, 'unknown');
  assert.equal(plan.candidate.overlapCompared, 0);
  assert.deepEqual(plan.candidate.addedSeqs, [2]);
  assert.deepEqual(plan.union.missing, []);
  assert.equal(plan.union.continuous, true);
  assert.deepEqual(plan.union.terminal, { seq: 2, reason: { kind: 'completed' } });
  assert.equal(plan.action, 'would_propose_status');
  assert.equal(plan.proposedStatus, 'returned');
  assert.deepEqual(plan.conflicts, []);
  assert.match(plan.explanation, /本计划不会写入或改变运行/);
  assert.equal(JSON.stringify(run), before, 'the pure planner does not mutate its input');
});

test('non-completed official terminal proposes ended_other while still requiring a real adapter', () => {
  const plan = planReconciliation({
    run: mirror('unknown'),
    candidate: { sessionId: 'ses_fixture', events: [ev(2, 'turn/end', { turn: 1, reason: { kind: 'error', message: 'fixture' } })] },
  });
  assert.equal(plan.proposedStatus, 'ended_other');
  assert.equal(plan.action, 'would_propose_status');
  assert.equal(plan.applied, false);
  assert.equal(plan.union.terminal.reason.kind, 'error');
});

test('overlapping events compare by value, not JSON property order, and identical candidates make no change', () => {
  const run = mirror('returned');
  run.receipts.push(ev(2, 'turn/end', { turn: 1, reason: { kind: 'completed' } }));
  const reordered = {
    sessionId: 'ses_fixture',
    events: [
      { data: { turn: 1, reason: { kind: 'completed' } }, type: 'turn/end', time: 1700000000002, seq: 2 },
      { time: 1700000000000, seq: 0, data: { turn: 1 }, type: 'turn/start' },
      { seq: 1, type: 'assistant/message', data: { message: { content: [{ text: 'A claim.', type: 'text' }] } }, time: 1700000000001 },
    ],
  };
  const plan = planReconciliation({ run, candidate: reordered });
  assert.equal(plan.current.continuous, true);
  assert.equal(plan.candidate.overlapCompared, 3);
  assert.equal(plan.candidate.overlapMatched, 3);
  assert.deepEqual(plan.candidate.addedSeqs, []);
  assert.equal(plan.action, 'no_change');
  assert.equal(plan.proposedStatus, null);
  assert.deepEqual(plan.conflicts, []);
});

test('a conflicting reuse of a sequence is explicit and suppresses every proposal', () => {
  const run = mirror('unknown');
  const changed = ev(1, 'assistant/message', { message: { content: [{ type: 'text', text: 'Different claim.' }] } });
  const plan = planReconciliation({
    run, candidate: { sessionId: 'ses_fixture', events: [changed, ev(2, 'turn/end', { reason: { kind: 'completed' } })] },
  });
  assert.deepEqual(plan.conflicts.map((item) => [item.code, item.seq]), [['SEQ_CONFLICT', 1]]);
  assert.equal(plan.candidate.overlapCompared, 1);
  assert.equal(plan.candidate.overlapMatched, 0);
  assert.equal(plan.action, 'conflict_no_proposal');
  assert.equal(plan.proposedStatus, null);
  assert.match(plan.explanation, /不得据此变更运行/);
});

test('a different official session identity is never reconciled by event shape alone', () => {
  const plan = planReconciliation({
    run: mirror('unknown'), candidate: { sessionId: 'ses_other', events: [ev(2, 'turn/end', { reason: { kind: 'completed' } })] },
  });
  assert.deepEqual(plan.conflicts.map((item) => item.code), ['SESSION_MISMATCH']);
  assert.equal(plan.proposedStatus, null);
  assert.equal(plan.action, 'conflict_no_proposal');
});

test('partial candidates can expand the observation but never turn a gap into a terminal status', () => {
  const run = mirror('unknown');
  run.receipts = [ev(0, 'turn/start', { turn: 1 }), ev(2, 'turn/end', { reason: { kind: 'completed' } })];
  const before = structuredClone(run);
  const plan = planReconciliation({
    run, candidate: { sessionId: 'ses_fixture', events: [ev(1, 'assistant/message', { message: { content: [{ type: 'text', text: 'Filled.' }] } })] },
  });
  assert.deepEqual(plan.current.missing, [1]);
  assert.deepEqual(plan.candidate.addedSeqs, [1]);
  assert.deepEqual(plan.union.missing, []);
  assert.equal(plan.union.continuous, true);
  assert.equal(plan.union.terminal.seq, 2);
  assert.equal(plan.action, 'would_propose_status');
  assert.equal(plan.proposedStatus, 'returned');
  assert.deepEqual(run, before);

  const gapRemains = planReconciliation({
    run, candidate: { sessionId: 'ses_fixture', events: [ev(1, 'assistant/message', { message: {} })] },
  }).proposedStatus;
  assert.equal(gapRemains, 'returned');
  const noTerminal = planReconciliation({
    run: { ...mirror('unknown'), receipts: [ev(0, 'turn/start')] },
    candidate: { sessionId: 'ses_fixture', events: [ev(1, 'assistant/message', { message: { content: [{ type: 'text', text: 'Still working?' }] } })] },
  });
  assert.equal(noTerminal.union.continuous, true);
  assert.equal(noTerminal.union.terminal, null);
  assert.equal(noTerminal.action, 'would_expand_observation');
  assert.equal(noTerminal.proposedStatus, 'unknown');
  assert.equal(noTerminal.applied, false);

  const missingStill = planReconciliation({
    run: { ...mirror('unknown'), receipts: [ev(0, 'turn/start')] },
    candidate: { sessionId: 'ses_fixture', events: [ev(2, 'turn/end', { reason: { kind: 'completed' } })] },
  });
  assert.deepEqual(missingStill.union.missing, [1]);
  assert.equal(missingStill.proposedStatus, 'unknown');
  assert.equal(missingStill.action, 'would_expand_observation');
});

test('malformed candidate or mirror data is rejected instead of guessed', () => {
  const run = mirror();
  const invalid = [
    null,
    {},
    { sessionId: 'ses_fixture', events: {} },
    { sessionId: '', events: [] },
    { sessionId: 'ses_fixture', events: [null] },
    { sessionId: 'ses_fixture', events: [{ seq: -1, time: 1, type: 'turn/start' }] },
    { sessionId: 'ses_fixture', events: [{ seq: 0, time: 'not-a-time', type: 'turn/start' }] },
    { sessionId: 'ses_fixture', events: [{ seq: 0, time: 1, type: 'turn/start', data: [] }] },
  ];
  for (const candidate of invalid) {
    assert.throws(() => planReconciliation({ run, candidate }), (error) => ['INVALID_CANDIDATE', 'INVALID_ARGUMENT'].includes(error.code));
  }
  assert.throws(() => planReconciliation({ run: { ...run, receipts: undefined }, candidate: { sessionId: 'ses_fixture', events: [] } }), { code: 'INVALID_ARGUMENT' });
  assert.equal(run.receipts.length, 2);
});

test('duplicate candidate sequence counts stay honest for matching and conflicting reuses', () => {
  const candidate = { sessionId: 'ses_fixture', events: [] };
  const same = planReconciliation({
    run: mirror('unknown'), candidate: { ...candidate, events: [ev(3, 'assistant/message'), ev(3, 'assistant/message')] },
  });
  assert.equal(same.candidate.eventCount, 2);
  assert.equal(same.candidate.duplicateSeqCount, 1);
  assert.equal(same.candidate.overlapCompared, 0);
  assert.equal(same.candidate.overlapMatched, 0);
  assert.deepEqual(same.candidate.addedSeqs, [3]);
  assert.deepEqual(same.conflicts, []);
  assert.equal(same.proposedStatus, 'unknown');

  const conflicting = planReconciliation({
    run: mirror('unknown'), candidate: { ...candidate, events: [ev(3, 'assistant/message'), ev(3, 'assistant/message', { other: true })] },
  });
  assert.equal(conflicting.candidate.overlapCompared, 0);
  assert.equal(conflicting.candidate.overlapMatched, 0, 'a conflict within the candidate is not an overlap match');
  assert.deepEqual(conflicting.conflicts.map((item) => [item.code, item.seq]), [['SEQ_CONFLICT', 3]]);
  assert.equal(conflicting.action, 'conflict_no_proposal');
  assert.equal(conflicting.proposedStatus, null);
});
