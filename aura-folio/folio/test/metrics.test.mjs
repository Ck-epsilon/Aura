import test from 'node:test';
import assert from 'node:assert/strict';
import { firstTokenTimeFromStream, projectSessionStats } from '../src/metrics.js';

const event = (seq, type, data = {}, time = 1_000 + seq) => ({ seq, time, type, data });
const assistant = (seq, usage, stream = [], time = 1_000 + seq) => event(seq, 'assistant/message', { turn: 1, step: seq, usage, stream }, time);

test('first-token time follows official raw and packed delta semantics', () => {
  assert.equal(firstTokenTimeFromStream(undefined), null);
  assert.equal(firstTokenTimeFromStream([{ type: 'chunk', time: 5, chunk: { type: 'text-delta', text: '' } }]), null);
  assert.equal(firstTokenTimeFromStream([{ type: 'chunk', time: 5, chunk: { type: 'tool-call-delta', argumentsDelta: '', name: undefined } }]), null);
  assert.equal(firstTokenTimeFromStream([{ type: 'chunk', time: 500, chunk: { type: 'text-delta', text: 'x' } }]), 500);
  assert.equal(firstTokenTimeFromStream([{ type: 'chunk', time: 400, chunk: { type: 'reasoning-delta', text: 'think' } }]), 400);
  assert.equal(firstTokenTimeFromStream([{ type: 'chunk', time: 300, chunk: { type: 'tool-call-delta', argumentsDelta: '{}' } }]), 300);
  assert.equal(firstTokenTimeFromStream([{ type: 'chunk', time: 250, chunk: { type: 'tool-call-delta', argumentsDelta: '', name: 'read' } }]), 250);
  assert.equal(firstTokenTimeFromStream([
    { type: 'text-chunks', time0: 1_000, index: 0, dt: [100, 200], texts: ['', 'visible', 'later'] },
  ]), 1_100, 'leading empty fragment is skipped and dt precedes each later fragment');
  assert.equal(firstTokenTimeFromStream([
    { type: 'reasoning-chunks', time0: 2_000, index: 1, dt: [40, 60], texts: ['', '', 'thought'] },
    { type: 'text-chunks', time0: 3_000, index: 2, dt: [30], texts: ['answer'] },
  ]), 2_100);
  assert.equal(firstTokenTimeFromStream([
    { type: 'tool-call-chunks', time0: 4_000, index: 0, dt: [100], args: ['', '{"x":1}'], name: 'read' },
  ]), 4_000, 'a packed tool-call name is a first token even before arguments');
  assert.equal(firstTokenTimeFromStream([
    { type: 'tool-call-chunks', time0: 5_000, index: 0, dt: [25, 50], args: ['', '{"x":1}'] },
  ]), 5_025);
  assert.equal(firstTokenTimeFromStream([
    { type: 'text-chunks', time0: 100, dt: [100], texts: ['', ''] },
    { type: 'chunk', time: 500, chunk: { type: 'reasoning-delta', text: 'next' } },
  ]), 500);
});

test('usage totals are per-call sums and cache hit rate omits calls without cacheRead', () => {
  const stats = projectSessionStats('ses_fixture', [
    assistant(0, { inputTokens: 100, outputTokens: 10, totalTokens: 110 }),
    assistant(1, { inputTokens: 20, outputTokens: 20, cacheReadTokens: 80, cacheWriteTokens: 5, reasoningTokens: 3, totalTokens: 125 }),
    assistant(2, { inputTokens: 30, outputTokens: 5, cacheReadTokens: 0, totalTokens: 35 }),
  ]);
  assert.equal(stats.coverage, 'continuous-prefix');
  assert.equal(stats.usage.assistantMessages, 3);
  assert.equal(stats.usage.usageReports, 3);
  assert.deepEqual(stats.usage.totals, {
    inputTokens: 150, cacheReadTokens: 80, cacheWriteTokens: 5, outputTokens: 35, reasoningTokens: 3, totalTokens: 270,
  });
  assert.deepEqual(stats.usage.fieldReports, {
    inputTokens: 3, cacheReadTokens: 2, cacheWriteTokens: 1, outputTokens: 3, reasoningTokens: 1, totalTokens: 3,
  });
  assert.equal(stats.usage.cache.sampledCalls, 2, 'first call lacks cacheRead and is not fabricated as a cache miss');
  assert.equal(stats.usage.cache.readTokens, 80);
  assert.equal(stats.usage.cache.promptTokens, 135);
  assert.equal(stats.usage.cache.hitRate, 80 / 135);
});

test('unreported optional token fields stay unavailable instead of becoming reported zeros', () => {
  const stats = projectSessionStats('ses_fixture', [
    assistant(0, { inputTokens: 7, outputTokens: 2, totalTokens: 9 }),
    event(1, 'assistant/message', { usage: null }),
  ]);
  assert.equal(stats.usage.assistantMessages, 2);
  assert.equal(stats.usage.usageReports, 1);
  assert.equal(stats.usage.totals.cacheReadTokens, null);
  assert.equal(stats.usage.totals.cacheWriteTokens, null);
  assert.equal(stats.usage.cache.hitRate, null);
  assert.equal(stats.usage.cache.readTokens, null);
  assert.equal(stats.usage.cache.sampledCalls, 0);
});

test('TTFT, decode speed and session TPS use official event times and aggregate ratio', () => {
  const events = [
    event(0, 'step/start', { turn: 1, step: 1 }, 1_000),
    assistant(1, { inputTokens: 10, outputTokens: 20, totalTokens: 30 }, [{ type: 'chunk', time: 1_500, chunk: { type: 'text-delta', text: 'a' } }], 3_000),
    event(2, 'step/start', { turn: 1, step: 2 }, 4_000),
    assistant(3, { inputTokens: 11, outputTokens: 40, totalTokens: 51 }, [{ type: 'chunk', time: 4_800, chunk: { type: 'reasoning-delta', text: 'why' } }], 6_500),
    event(4, 'step/start', { turn: 1, step: 3 }, 7_000),
    assistant(5, { inputTokens: 12, outputTokens: 30, totalTokens: 42 }, [], 8_000),
  ];
  events[1].data.turn = 1;
  events[1].data.step = 1;
  events[3].data.turn = 1;
  events[3].data.step = 2;
  events[5].data.turn = 1;
  events[5].data.step = 3;
  const p = projectSessionStats('ses_fixture', events).performance;
  assert.equal(p.responses, 3);
  assert.deepEqual(p.calls.slice(0, 2).map(call => ({ ttft: call.ttftMs, decode: call.decodeMs, tps: call.tps })), [
    { ttft: 500, decode: 1_500, tps: 20 / 1.5 },
    { ttft: 800, decode: 1_700, tps: 40 / 1.7 },
  ]);
  assert.equal(p.ttft.measuredCalls, 2);
  assert.equal(p.ttft.missingCalls, 1);
  assert.equal(p.ttft.sumMs, 1_300);
  assert.equal(p.outputSpeed.measuredCalls, 2);
  assert.equal(p.outputSpeed.missingCalls, 1);
  assert.equal(p.outputSpeed.generationMs, 3_200);
  assert.equal(p.outputSpeed.outputTokens, 60);
  assert.equal(p.outputSpeed.tps, 60 / 3.2);
  assert.notEqual(p.outputSpeed.tps, ((20 / 1.5) + (40 / 1.7)) / 2, 'not an arithmetic mean of per-call speeds');
  assert.equal(p.calls[2].tps, null);
});

test('zero-length decode or missing output is unmeasured, never infinite or zero-cost speed', () => {
  const stats = projectSessionStats('s', [
    event(0, 'step/start', { turn: 1, step: 1 }, 1_000),
    event(1, 'assistant/message', { turn: 1, step: 1, usage: { inputTokens: 1, outputTokens: 9 }, stream: [{ type: 'chunk', time: 1_100, chunk: { type: 'text-delta', text: 'x' } }, { type: 'chunk', time: 1_100, chunk: { type: 'text-delta', text: 'y' } }] }, 1_100),
    event(2, 'step/start', { turn: 1, step: 2 }, 2_000),
    event(3, 'assistant/message', { turn: 1, step: 2, usage: { inputTokens: 1 }, stream: [{ type: 'chunk', time: 2_100, chunk: { type: 'text-delta', text: 'x' } }] }, 2_500),
  ]);
  assert.equal(stats.performance.calls[0].decodeMs, 0);
  assert.equal(stats.performance.calls[0].tps, null);
  assert.equal(stats.performance.calls[1].decodeMs, 400);
  assert.equal(stats.performance.calls[1].tps, null);
  assert.equal(stats.performance.outputSpeed.tps, null);
  assert.equal(stats.performance.ttft.sumMs, 200);
});

test('compaction counts distinct official lifecycle IDs and keeps model-free pruning separate', () => {
  const events = [
    event(0, 'compaction/start', { compactionId: 'ok-1', turn: 1 }),
    event(1, 'compaction/summary', { compactionId: 'ok-1', provider: 'p', model: 'm' }),
    event(2, 'compaction/end', { compactionId: 'ok-1', turn: 1 }),
    event(3, 'compaction/start', { compactionId: 'bad', turn: 1 }),
    event(4, 'compaction/end', { compactionId: 'bad', turn: 1, error: 'provider failed' }),
    event(5, 'compaction/start', { compactionId: 'open', turn: 1 }),
    event(6, 'compaction/prune', { shadowedTokenCount: 42 }),
    event(7, 'compaction/prune', { shadowedTokenCount: 24 }),
    event(8, 'compaction/start', { compactionId: 'ok-2', turn: null }),
    event(9, 'compaction/summary', { compactionId: 'ok-2' }),
    event(10, 'compaction/end', { compactionId: 'ok-2', turn: null }),
    event(11, 'compaction/start', { compactionId: 'no-summary', turn: 2 }),
    event(12, 'compaction/end', { compactionId: 'no-summary', turn: 2 }),
    event(13, 'compaction/summary', { compactionId: 'orphan' }),
    event(14, 'compaction/start', { compactionId: 'ok-1', turn: 1 }),
    event(15, 'compaction/start', { turn: 1 }),
  ];
  const c = projectSessionStats('s', events).compaction;
  assert.equal(c.started, 5);
  assert.equal(c.completed, 2);
  assert.equal(c.failed, 1);
  assert.equal(c.unclosed, 1);
  assert.equal(c.closedWithoutSummary, 1);
  assert.equal(c.unmatched, 1);
  assert.equal(c.anomalies, 1);
  assert.equal(c.malformedEvents, 1);
  assert.equal(c.modelFreePrunes, 2);
  assert.deepEqual(c.items.map(item => [item.compactionId, item.status]), [
    ['ok-1', 'completed'], ['bad', 'failed'], ['open', 'unclosed'],
    ['ok-2', 'completed'], ['no-summary', 'closed_without_summary'], ['orphan', 'unmatched'],
  ]);
});

test('empty or gapped receipts are explicitly not a complete zero-count session', () => {
  const empty = projectSessionStats('s', []);
  assert.equal(empty.coverage, 'no-receipts');
  assert.equal(empty.throughSeq, null);
  const gapped = projectSessionStats('s', [
    event(0, 'compaction/start', { compactionId: 'a' }),
    event(2, 'compaction/end', { compactionId: 'a' }),
    event(3, 'compaction/end', { compactionId: 'missing-start', error: 'x' }),
  ]);
  assert.equal(gapped.coverage, 'incomplete');
  assert.equal(gapped.missingInPrefix, 1);
  assert.equal(gapped.compaction.completed, 0, 'a missing summary cannot be counted as a completed compaction');
  assert.equal(gapped.compaction.closedWithoutSummary, 1);
  assert.equal(gapped.compaction.unmatched, 1);
});
