import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_HOLIDAY_URLS, OFFICIAL_DEEPSEEK_PROVIDER, PRICING_PAGE_URL,
  estimateUsageValue, loadPriceBook, parseHolidayNoticeHtml, parsePricingMarkdown, pricingPeriod, refreshPricing,
} from '../src/pricing.js';
import { FolioStore } from '../src/store.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(testDir, '..', 'bin', 'folio.mjs');

// Parser fixture: deliberately not a copy of live prices. Live prices are fetched
// by the real CLI and checked separately; deterministic arithmetic uses these rates.
const PRICE_FIXTURE = [
  '# 模型 & 价格',
  '',
  '下表所列模型价格以“百万 tokens”为单位。',
  '',
  '## 模型细节',
  '',
  '| 模型 | 模型 | 模型 | deepseek-flash(1) | deepseek-v4-pro |',
  '| --- | --- | --- | --- | --- |',
  '| 模型版本 | 模型版本 | 模型版本 | Fixture-Flash | Fixture-Pro |',
  '| 价格(2) | 百万tokens输入（缓存命中） | 空闲时段 | 0.1元 | 0.2元 |',
  '| 价格(2) | 百万tokens输入（缓存命中） | 高峰时段 | 0.2元 | 0.4元 |',
  '| 价格(2) | 百万tokens输入（缓存未命中） | 空闲时段 | 1元 | 4.5元 |',
  '| 价格(2) | 百万tokens输入（缓存未命中） | 高峰时段 | 2元 | 9.0元 |',
  '| 价格(2) | 百万tokens输出 | 空闲时段 | 4元 | 13.5元 |',
  '| 价格(2) | 百万tokens输出 | 高峰时段 | 8元 | 27元 |',
  '',
  '***',
  '',
  '(1) 夹具脚注。',
  '(2) 空闲时段价格为高峰时段价格的一半。北京时间周一至周五（不含中国法定节假日）9:00 - 12:00、14:00 - 18:00 为高峰时段；其余时段，包括周末及中国法定节假日全天均为空闲时段。',
  '',
].join('\n');

const HOLIDAY_FIXTURE = [
  '<html><head><title>国务院办公厅关于2026年部分节假日安排的通知_中国政府网</title></head><body>',
  '<p>国办发明电〔2025〕7号</p><p>经国务院批准，现将2026年元旦、春节、清明节、劳动节、端午节、中秋节和国庆节放假调休日期安排如下。</p>',
  '<p>一、元旦：1月1日（周四）至3日（周六）放假调休，共3天。1月4日（周日）上班。</p>',
  '<p>四、劳动节：5月1日（周五）至5日（周二）放假调休，共5天。5月9日（周六）上班。</p>',
  '<p>七、国庆节：10月1日（周四）至7日（周三）放假调休，共7天。</p>',
  '</body></html>',
].join('\n');

const temporaryHome = t => {
  const root = mkdtempSync(path.join(testDir, '.tmp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};

const fixtureBook = () => ({
  schemaVersion: 1,
  refreshedAt: '2026-01-01T00:00:00.000Z',
  pricing: parsePricingMarkdown(PRICE_FIXTURE),
  holidays: { sources: [{ ...parseHolidayNoticeHtml(HOLIDAY_FIXTURE), fetchedAt: '2026-01-01T00:00:00.000Z' }] },
});

const ms = iso => Date.parse(iso);
const at = (seq, type, time, data = {}) => ({ seq, time, type, data });
const header = (seq, time, provider, model) => at(seq, 'request/header', time, { header: { config: { provider, model } } });
const usageEvent = (seq, time, usage, stream = []) => at(seq, 'assistant/message', time, { usage, stream });

test('official-format price document parses models, explicit CNY rates and peak schedule without live amounts in code', () => {
  const parsed = parsePricingMarkdown(PRICE_FIXTURE);
  assert.deepEqual(Object.keys(parsed.models), ['deepseek-flash', 'deepseek-v4-pro']);
  assert.equal(parsed.models['deepseek-flash'].version, 'Fixture-Flash');
  assert.deepEqual(parsed.models['deepseek-flash'].prices, {
    cacheHit: { offPeak: 0.1, peak: 0.2 },
    cacheMiss: { offPeak: 1, peak: 2 },
    output: { offPeak: 4, peak: 8 },
  });
  assert.deepEqual(parsed.models['deepseek-v4-pro'].prices.cacheMiss, { offPeak: 4.5, peak: 9 });
  assert.deepEqual(parsed.schedule.weekdays, [1, 2, 3, 4, 5]);
  assert.deepEqual(parsed.schedule.peakWindows, [
    { startMinute: 540, endMinute: 720 }, { startMinute: 840, endMinute: 1080 },
  ]);
  assert.equal(parsed.schedule.timeZone, 'Asia/Shanghai');
  assert.equal(parsed.currency, 'CNY');
  assert.equal(parsed.unitTokens, 1_000_000);
  assert.match(parsed.source.sha256, /^[a-f0-9]{64}$/);
  assert.throws(() => parsePricingMarkdown(PRICE_FIXTURE.replace('为高峰时段', '为某个时段')), { code: 'PRICING_PARSE_FAILED' });
  assert.throws(() => parsePricingMarkdown(PRICE_FIXTURE.replace('百万 tokens', '千个 tokens')), { code: 'PRICING_PARSE_FAILED' });
});

test('official holiday notice parser expands inclusive ranges and retains provenance fields', () => {
  const holiday = parseHolidayNoticeHtml(HOLIDAY_FIXTURE, { url: 'https://www.gov.cn/fixture' });
  assert.equal(holiday.year, 2026);
  assert.equal(holiday.noticeNumber, '国办发明电〔2025〕7号');
  assert.deepEqual(holiday.spans.map(span => [span.from, span.to, span.days]), [
    ['2026-01-01', '2026-01-03', 3], ['2026-05-01', '2026-05-05', 5], ['2026-10-01', '2026-10-07', 7],
  ]);
  assert.equal(holiday.dates.length, 15);
  assert.equal(holiday.dates.includes('2026-05-06'), false);
  assert.throws(() => parseHolidayNoticeHtml('<html><title>nothing</title></html>'), { code: 'HOLIDAY_PARSE_FAILED' });
});

test('peak/off-peak uses Beijing clock, half-open windows, weekends and official holidays', () => {
  const book = fixtureBook();
  assert.equal(pricingPeriod(book, ms('2026-03-02T02:00:00Z')).period, 'peak', 'Monday 10:00 Beijing');
  assert.equal(pricingPeriod(book, ms('2026-03-02T03:59:59Z')).period, 'peak', 'Monday 11:59:59 Beijing');
  assert.equal(pricingPeriod(book, ms('2026-03-02T04:00:00Z')).period, 'offPeak', 'noon boundary is start-inclusive/end-exclusive');
  assert.equal(pricingPeriod(book, ms('2026-03-02T06:00:00Z')).period, 'peak', 'Monday 14:00 Beijing');
  assert.equal(pricingPeriod(book, ms('2026-03-02T10:00:00Z')).period, 'offPeak', 'Monday 18:00 Beijing');
  assert.equal(pricingPeriod(book, ms('2026-03-07T02:00:00Z')).period, 'offPeak', 'Saturday morning');
  assert.equal(pricingPeriod(book, ms('2026-05-01T02:00:00Z')).period, 'offPeak', 'Friday statutory holiday');
  assert.equal(pricingPeriod(book, ms('2027-03-01T02:00:00Z')).reason, 'HOLIDAY_CALENDAR_UNAVAILABLE', 'weekday inside peak window without annual notice');
  assert.equal(pricingPeriod(book, ms('2027-03-06T02:00:00Z')).period, 'offPeak', 'weekend needs no holiday calendar');
});

test('RMB value sums uncached input, cache hit and output by each call route/model/period', () => {
  const book = fixtureBook();
  const events = [
    header(0, ms('2026-03-02T02:00:00Z'), OFFICIAL_DEEPSEEK_PROVIDER, 'deepseek-flash'),
    usageEvent(1, ms('2026-03-02T02:00:01Z'), { inputTokens: 300, cacheReadTokens: 700, outputTokens: 100, totalTokens: 1100 }),
    // The last request header still applies until the next one is recorded.
    usageEvent(2, ms('2026-03-02T04:00:00Z'), { inputTokens: 1000, outputTokens: 200, totalTokens: 1200 }),
    header(3, ms('2026-03-02T05:00:00Z'), OFFICIAL_DEEPSEEK_PROVIDER, 'deepseek-v4-pro'),
    usageEvent(4, ms('2026-03-02T06:00:00Z'), { inputTokens: 10, cacheReadTokens: 0, outputTokens: 20, totalTokens: 30 }),
  ];
  const value = estimateUsageValue(events, book);
  assert.equal(value.status, 'estimated');
  assert.equal(value.complete, true);
  assert.equal(value.currency, 'CNY');
  assert.equal(value.pricedResponses, 3);
  // Flash peak: (300*2 + 700*0.2 + 100*8)/1e6 = 0.00154
  // Flash off-peak: (1000*1 + 0 + 200*4)/1e6 = 0.0018
  // Pro peak: (10*9 + 0 + 20*27)/1e6 = 0.00063
  assert.ok(Math.abs(value.amountCNY - 0.00397) < 1e-12);
  assert.deepEqual(value.calls.map(call => [call.model, call.period, call.amountCNY]), [
    ['deepseek-flash', 'peak', 0.00154], ['deepseek-flash', 'offPeak', 0.0018], ['deepseek-v4-pro', 'peak', 0.00063],
  ]);
  assert.equal(value.rateBook.sha256, book.pricing.source.sha256);
  assert.equal(value.rateBook.refreshedAt, book.refreshedAt);
});

test('custom routes, unknown models, absent usage and incomplete holiday coverage are never presented as complete priced totals', () => {
  const book = fixtureBook();
  const local = estimateUsageValue([
    header(0, ms('2026-03-02T02:00:00Z'), 'folio-local', 'deepseek-flash'),
    usageEvent(1, ms('2026-03-02T02:00:01Z'), { inputTokens: 100, outputTokens: 10 }),
  ], book);
  assert.equal(local.status, 'unavailable');
  assert.equal(local.amountCNY, null);
  assert.equal(local.reason, 'ROUTE_NOT_OFFICIALLY_PRICED');
  assert.equal(local.pricedResponses, 0);

  const unknown = estimateUsageValue([
    header(0, ms('2026-03-02T02:00:00Z'), OFFICIAL_DEEPSEEK_PROVIDER, 'some-unlisted-model'),
    usageEvent(1, ms('2026-03-02T02:00:01Z'), { inputTokens: 100, outputTokens: 10 }),
  ], book);
  assert.equal(unknown.reason, 'MODEL_NOT_IN_PRICE_BOOK');
  assert.equal(unknown.amountCNY, null);

  const partial = estimateUsageValue([
    header(0, ms('2026-03-02T02:00:00Z'), OFFICIAL_DEEPSEEK_PROVIDER, 'deepseek-flash'),
    usageEvent(1, ms('2026-03-02T02:00:01Z'), { inputTokens: 1000, outputTokens: 0 }),
    at(2, 'assistant/message', ms('2026-03-02T02:00:02Z'), { usage: null }),
  ], book);
  assert.equal(partial.status, 'partial');
  assert.equal(partial.totalResponses, 2);
  assert.equal(partial.pricedResponses, 1);
  assert.equal(partial.missingUsageResponses, 1);
  assert.equal(partial.amountCNY, 0.002);

  const noBook = estimateUsageValue([usageEvent(0, ms('2026-03-02T02:00:00Z'), { inputTokens: 1, outputTokens: 1 })], null);
  assert.equal(noBook.reason, 'PRICE_BOOK_NOT_REFRESHED');
  assert.equal(noBook.amountCNY, null);
  const corrupt = estimateUsageValue([usageEvent(0, ms('2026-03-02T02:00:00Z'), { inputTokens: 1, outputTokens: 1 })], null, { loadError: new Error('bad json') });
  assert.equal(corrupt.reason, 'PRICE_BOOK_UNREADABLE');
  const noUsage = estimateUsageValue([header(0, Date.now(), OFFICIAL_DEEPSEEK_PROVIDER, 'deepseek-flash')], book);
  assert.equal(noUsage.reason, 'NO_ASSISTANT_USAGE_OBSERVED');
  const cacheWrite = estimateUsageValue([
    header(0, ms('2026-03-02T02:00:00Z'), OFFICIAL_DEEPSEEK_PROVIDER, 'deepseek-flash'),
    usageEvent(1, ms('2026-03-02T02:00:01Z'), { inputTokens: 10, outputTokens: 10, cacheWriteTokens: 5 }),
  ], book);
  assert.equal(cacheWrite.reason, 'CACHE_WRITE_RATE_NOT_IN_OFFICIAL_TABLE');
  assert.equal(cacheWrite.amountCNY, null);
});

test('refreshPricing atomically persists fetched documents and store reprojects the same estimate after reopen', async (t) => {
  const home = temporaryHome(t);
  const fetchImpl = async (url) => {
    const text = url === PRICING_PAGE_URL ? PRICE_FIXTURE : url === 'https://www.gov.cn/fixture-holidays' ? HOLIDAY_FIXTURE : null;
    if (text === null) return new Response('not found', { status: 404 });
    return new Response(text, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8', etag: '"fixture-etag"' } });
  };
  const book = await refreshPricing(home, {
    fetchImpl, holidayUrls: ['https://www.gov.cn/fixture-holidays'], now: ms('2026-12-19T10:00:00Z'),
  });
  assert.equal(book.refreshedAt, '2026-12-19T10:00:00.000Z');
  assert.equal(book.holidays.sources[0].url, 'https://www.gov.cn/fixture-holidays');
  assert.equal(loadPriceBook(home).pricing.source.etag, '"fixture-etag"');
  assert.equal(DEFAULT_HOLIDAY_URLS.length >= 1, true);

  const store = new FolioStore(path.join(home, 'folio.sqlite3'));
  t.after(() => { try { store.close(); } catch { /* closed explicitly */ } });
  const run = store.createRun({
    title: 'fixture', brief: 'fixture', workspace: 'E:/fixture',
    provider: OFFICIAL_DEEPSEEK_PROVIDER, model: 'deepseek-flash',
  });
  for (const item of [
    at(0, 'step/start', ms('2026-03-02T02:00:00Z'), { turn: 1, step: 1 }),
    header(1, ms('2026-03-02T02:00:00Z'), OFFICIAL_DEEPSEEK_PROVIDER, 'deepseek-flash'),
    at(2, 'assistant/message', ms('2026-03-02T02:00:02Z'), {
      turn: 1, step: 1, usage: { inputTokens: 1000, outputTokens: 100 },
      stream: [{ type: 'text-chunks', time0: ms('2026-03-02T02:00:00.500Z'), index: 0, dt: [], texts: ['first'] }],
    }),
  ]) store.appendReceipt(run.id, item);
  const projected = store.getRun(run.id).projection;
  assert.equal(projected.usageValue.status, 'estimated');
  assert.equal(projected.usageValue.amountCNY, 0.0028); // peak: (1000*2 + 100*8)/1e6
  assert.equal(projected.sessionStats.performance.calls[0].ttftMs, 500);
  const snapshot = FolioStore.snapshot(store.file);
  try {
    const fromSnapshot = snapshot.getRun(run.id).projection.usageValue;
    assert.deepEqual(fromSnapshot, projected.usageValue);
    assert.equal(fromSnapshot.status, 'estimated');
    assert.equal(fromSnapshot.amountCNY, 0.0028);
  } finally {
    snapshot.close();
  }
  store.close();
  const shown = spawnSync(process.execPath, [bin, 'show', run.id, '--home', home, '--json'], { encoding: 'utf8' });
  assert.equal(shown.status, 0, shown.stderr);
  const shownUsageValue = JSON.parse(shown.stdout).projection.usageValue;
  assert.deepEqual(shownUsageValue, projected.usageValue);
  assert.equal(shownUsageValue.amountCNY, 0.0028);
  const reopened = new FolioStore(store.file);
  try {
    assert.deepEqual(reopened.getRun(run.id).projection.usageValue, projected.usageValue);
    assert.deepEqual(reopened.getRun(run.id).projection.sessionStats, projected.sessionStats);
  } finally {
    reopened.close();
  }
  writeFileSync(path.join(home, 'pricing.json'), '{not json');
  const corruptStore = new FolioStore(store.file);
  try {
    assert.equal(corruptStore.getRun(run.id).projection.usageValue.reason, 'PRICE_BOOK_UNREADABLE');
  } finally {
    corruptStore.close();
  }
  const corruptSnapshot = FolioStore.snapshot(store.file);
  try {
    const usageValue = corruptSnapshot.getRun(run.id).projection.usageValue;
    assert.equal(usageValue.status, 'unavailable');
    assert.equal(usageValue.amountCNY, null);
    assert.equal(usageValue.reason, 'PRICE_BOOK_UNREADABLE');
  } finally {
    corruptSnapshot.close();
  }
});
