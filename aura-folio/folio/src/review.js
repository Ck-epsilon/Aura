import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import http from 'node:http';
import process from 'node:process';

import { databaseFile, resolveHome } from './config.js';
import { OuterLedger } from './control.js';
import { FolioStore, errorRecord } from './store.js';

const LOOPBACK = '127.0.0.1';
// A 20,000-code-unit rationale can be 60 KB as UTF-8, or up to 120 KB when
// JSON escapes every code unit as \uXXXX. Leave room for the request fields.
const BODY_LIMIT = 128 * 1024;
const EVIDENCE_PREVIEW_LIMIT = 256 * 1024;
const EVIDENCE_ROUTE = /^\/api\/evidence\/(0|[1-9]\d{0,5})$/;
const OUTCOMES = ['continue', 'accept', 'stop', 'reject'];
const ASSETS = new Map([
  ['/', ['review.html', 'text/html; charset=utf-8']],
  ['/app.js', ['review.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['review.css', 'text/css; charset=utf-8']],
]);
const assetBytes = new Map([...ASSETS].map(([route, [name]]) => [
  route, readFileSync(new URL(`./review-assets/${name}`, import.meta.url)),
]));

function withLedger(home, use) {
  const store = new FolioStore(databaseFile(resolveHome(home)));
  try {
    return use(new OuterLedger(store));
  } finally {
    store.close();
  }
}

function withReadLedger(home, use) {
  const store = FolioStore.snapshot(databaseFile(resolveHome(home)));
  try {
    return use(new OuterLedger(store));
  } finally {
    store.close();
  }
}

const text = (value) => typeof value === 'string' ? value : '';
const texts = (value) => Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : 0;

/**
 * These metadata records only carry relative names and handles into the
 * current round's registered supporting files, in ledger order. They do not
 * carry a filesystem path. The bytes available to the page are Folio's
 * retained copy, never an arbitrary or merely current file at the original
 * path; those original bytes are shown verbatim and may themselves contain a
 * local path or other machine-local text written by the role.
 */
function registeredSupportingEvidence(mission, missionId) {
  if (!mission || (mission.mission?.id ?? mission.id) !== missionId) throw new Error('this mission is not present in the Folio home');
  const cycles = Array.isArray(mission.meta?.cycles) ? mission.meta.cycles : [];
  const cycle = cycles.at(-1);
  if (!cycle) return [];
  const currentTaskIds = new Set((cycle.tasks ?? []).filter((item) => !item.supersededByTaskId).map((item) => item.taskId));
  const retained = Array.isArray(mission.inquiryRetainedFiles) ? mission.inquiryRetainedFiles : [];
  const rows = [];
  for (const artifact of mission.inquiryArtifacts ?? []) {
    if (artifact.cycleId !== cycle.id || artifact.role !== 'supporting-file' || !currentTaskIds.has(artifact.taskId)) continue;
    const recorded = artifact.recorded && typeof artifact.recorded === 'object' ? artifact.recorded : {};
    const rawName = text(recorded.relative) || text(artifact.path).split(/[\\/]/).at(-1);
    const name = rawName.replaceAll('\\', '/');
    const sha256 = text(recorded.sha256);
    const bytes = count(recorded.bytes);
    const kept = retained.find((item) => item.cycleId === cycle.id && item.taskId === artifact.taskId
      && item.role === 'supporting-file' && text(item.relative).replaceAll('\\', '/') === name
      && text(item.sha256) === sha256 && count(item.bytes) === bytes);
    const retainedStatus = kept ? text(kept.status) : null;
    const previewable = Boolean(kept && retainedStatus === 'unchanged'
      && /^[a-f0-9]{64}$/.test(sha256) && bytes <= EVIDENCE_PREVIEW_LIMIT && typeof kept.path === 'string');
    const info = {
      id: rows.length,
      name,
      bytes,
      sha256,
      status: text(artifact.status),
      retained: kept ? { status: retainedStatus, previewable } : null,
    };
    rows.push({ taskId: artifact.taskId, info, retainedPath: previewable ? kept.path : null });
  }
  return rows;
}

function pickDecision(decision) {
  if (!decision) return null;
  const option = decision.selectedOption;
  return {
    outcome: text(decision.outcome),
    rationale: text(decision.rationale),
    createdAt: text(decision.createdAt),
    selectedOption: option && typeof option === 'object' ? {
      index: count(option.index),
      label: text(option.label),
      consequence: text(option.consequence),
    } : null,
  };
}

/**
 * Only the fields the person needs in order to read this round and decide.
 * Absolute home/workspace paths, official session identities and raw receipts
 * stay in the ledger and CLI; the page has no need to receive or retain them.
 */
export function buildReviewView(mission, missionId) {
  if (!mission || (mission.mission?.id ?? mission.id) !== missionId) throw new Error('this mission is not present in the Folio home');
  const cycles = Array.isArray(mission.meta?.cycles) ? mission.meta.cycles : [];
  const cycle = cycles.at(-1);
  const missionView = {
    id: text(mission.mission?.id ?? mission.id),
    title: text(mission.mission?.title),
    brief: text(mission.mission?.brief),
    status: text(mission.missionStatus),
  };
  const ledger = {
    integrity: mission.ledger?.integrity?.ok === true,
    events: count(mission.ledger?.events),
  };
  if (!cycle) return { mission: missionView, cycle: null, ledger, readAt: new Date().toISOString() };

  const allTasks = Array.isArray(cycle.tasks) ? cycle.tasks : [];
  const currentTasks = allTasks.filter((item) => !item.supersededByTaskId);
  const currentTaskIds = new Set(currentTasks.map((item) => item.taskId));
  const hasReport = (item) => Boolean(item.report && typeof item.report === 'object');
  const currentReport = (kind) => currentTasks.find((item) => item.kind === kind && hasReport(item))?.report ?? null;
  const framework = currentReport('framework') ?? {};
  const synthesis = currentReport('synthesizer');
  const inquiryMeta = new Map((framework.inquiries ?? []).map((item) => [item.key, item]));
  const inquiryOf = (task) => inquiryMeta.get(task.inquiryKey) ?? {};
  // Match the ledger's drift scope: current attempts and source snapshots only.
  // Superseded attempts remain in the append-only ledger but are not submitted
  // as the work this person is being asked to accept.
  const artifactRows = (mission.inquiryArtifacts ?? [])
    .filter((item) => item.cycleId === cycle.id && currentTaskIds.has(item.taskId));
  const sourceRows = (mission.inquirySources ?? []).filter((item) => item.cycleId === cycle.id);
  const evidenceRows = registeredSupportingEvidence(mission, missionId);
  const evidenceFor = (taskId) => evidenceRows
    .filter((item) => item.taskId === taskId)
    .map((item) => item.info);
  const statusSummary = (rows) => ({
    registered: rows.length,
    unchanged: rows.filter((item) => item.status === 'unchanged').length,
  });
  const producers = currentTasks.filter((item) => item.kind === 'producer' && hasReport(item)).map((item) => {
    const producer = item.report;
    const inquiry = inquiryOf(item);
    return {
      inquiryKey: text(item.inquiryKey),
      inquiryTitle: text(inquiry.title || item.title),
      quantitative: item.quantitative === true || inquiry.kind === 'quantitative',
      attempt: count(item.attempt),
      answer: text(producer.answer),
      method: texts(producer.method),
      findings: texts(producer.findings),
      limitations: texts(producer.limitations),
      measurements: (producer.measurements ?? []).map((measurement) => ({
        name: text(measurement.name), estimate: text(measurement.estimate), unit: text(measurement.unit),
        basis: text(measurement.basis), derivation: text(measurement.derivation), source: text(measurement.source),
      })),
      files: texts(producer.files),
      evidence: evidenceFor(item.taskId),
    };
  });
  const verifiers = currentTasks.filter((item) => item.kind === 'verifier' && hasReport(item)).map((item) => {
    const verifier = item.report;
    const inquiry = inquiryOf(item);
    return {
      inquiryKey: text(item.inquiryKey),
      inquiryTitle: text(inquiry.title || text(item.title).replace(/^核验：/, '')),
      attempt: count(item.attempt),
      checks: (verifier.checks ?? []).map((check) => ({
        claim: text(check.claim), method: text(check.method),
        observed: text(check.observed), judgment: text(check.judgment),
      })),
      notChecked: texts(verifier.notChecked),
      files: texts(verifier.files),
      evidence: evidenceFor(item.taskId),
    };
  });

  return {
    mission: missionView,
    ledger,
    readAt: new Date().toISOString(),
    cycle: {
      id: text(cycle.id),
      ordinal: count(cycle.ordinal),
      title: text(cycle.title),
      goal: text(cycle.goal),
      createdAt: text(cycle.createdAt),
      status: text(cycle.status),
      tasks: currentTasks.map((item) => ({
        kind: text(item.kind),
        title: text(item.title),
        state: text(item.state),
        attempt: count(item.attempt),
        reportPresent: Boolean(item.report && typeof item.report === 'object'),
        runStatus: text(item.run?.status),
        toolCalls: count(item.run?.toolCalls),
        toolResults: count(item.run?.toolResults),
        toolFailures: count(item.run?.toolFailures),
      })),
      supersededAttempts: allTasks.length - currentTasks.length,
      frame: {
        restatement: text(framework.restatement),
        boundary: framework.boundary && typeof framework.boundary === 'object' ? {
          inside: texts(framework.boundary.inside),
          outside: texts(framework.boundary.outside),
          interfaces: texts(framework.boundary.interfaces),
        } : { inside: [], outside: [], interfaces: [] },
        aims: texts(framework.aims),
        tensions: texts(framework.tensions),
        hypotheses: texts(framework.hypotheses),
        unknowns: texts(framework.unknowns),
        variables: (framework.variables ?? []).map((item) => ({
          name: text(item.name), definition: text(item.definition),
          measure: text(item.measure), scale: text(item.scale),
        })),
        inquiries: (framework.inquiries ?? []).map((item) => ({
          key: text(item.key), kind: text(item.kind), title: text(item.title),
          question: text(item.question), deliverable: text(item.deliverable),
        })),
      },
      producers,
      verifiers,
      synthesis: synthesis ? {
        changes: texts(synthesis.changes),
        agreements: texts(synthesis.agreements),
        conflicts: texts(synthesis.conflicts),
        unresolved: texts(synthesis.unresolved),
        nextStep: synthesis.nextStep && typeof synthesis.nextStep === 'object' ? {
          question: text(synthesis.nextStep.question),
          why: text(synthesis.nextStep.why),
          action: text(synthesis.nextStep.action),
        } : null,
        decision: synthesis.decision && typeof synthesis.decision === 'object' ? {
          question: text(synthesis.decision.question),
          options: (synthesis.decision.options ?? []).map((item) => ({
            label: text(item.label), consequence: text(item.consequence),
          })),
        } : null,
      } : null,
      artifacts: statusSummary(artifactRows),
      sources: statusSummary(sourceRows),
      decision: pickDecision(cycle.decision),
    },
  };
}

export function loadReviewView(home, missionId) {
  return withReadLedger(home, (ledger) => buildReviewView(ledger.getMission(missionId), missionId));
}

/**
 * Re-read the retained copy for one registered supporting file, then check
 * those exact bytes against the digest recorded in the ledger before showing
 * them. This is a point-in-time copy of what Folio registered, not the
 * original path's current contents and not an execution or truth check.
 */
export function readRetainedEvidence(row) {
  const info = row?.info;
  if (!info?.retained) {
    throw httpError(409, 'REVIEW_EVIDENCE_NO_RETAINED', '这份登记没有留存副本，审阅页不能展开它的原文。');
  }
  if (info.retained.status !== 'unchanged') {
    throw httpError(409, 'REVIEW_EVIDENCE_RETAINED_CHANGED', '登记时的留存副本当前已改变或不可读，审阅页不展示可能失真的内容。');
  }
  if (info.bytes > EVIDENCE_PREVIEW_LIMIT) {
    throw httpError(413, 'REVIEW_EVIDENCE_TOO_LARGE', '这份登记原文超过页面可展开的大小上限。');
  }
  if (!info.retained.previewable || typeof row.retainedPath !== 'string') {
    throw httpError(409, 'REVIEW_EVIDENCE_UNAVAILABLE', '这份登记原文目前不能作为可复核的留存副本展开。');
  }
  let bytes;
  try {
    const fd = openSync(row.retainedPath, 'r');
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size !== info.bytes) throw new Error('size changed');
      bytes = Buffer.alloc(info.bytes);
      let offset = 0;
      while (offset < bytes.length) {
        const read = readSync(fd, bytes, offset, bytes.length - offset, null);
        if (read === 0) throw new Error('short read');
        offset += read;
      }
      const extra = Buffer.alloc(1);
      if (readSync(fd, extra, 0, 1, null) !== 0) throw new Error('grew while reading');
    } finally {
      closeSync(fd);
    }
  } catch {
    throw httpError(409, 'REVIEW_EVIDENCE_RETAINED_CHANGED', '登记时的留存副本当前已改变或不可读，审阅页不展示可能失真的内容。');
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== info.bytes || sha256 !== info.sha256) {
    throw httpError(409, 'REVIEW_EVIDENCE_RETAINED_CHANGED', '登记时的留存副本当前已改变或不可读，审阅页不展示可能失真的内容。');
  }
  let content;
  try {
    content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw httpError(422, 'REVIEW_EVIDENCE_NOT_TEXT', '这份登记原文不是可显示的 UTF-8 文本，审阅页不猜测它的含义。');
  }
  if (content.includes('\0')) {
    throw httpError(422, 'REVIEW_EVIDENCE_NOT_TEXT', '这份登记原文不是可显示的 UTF-8 文本，审阅页不猜测它的含义。');
  }
  return { ...info, text: content };
}

export function loadRegisteredEvidence(home, missionId, id) {
  if (!Number.isSafeInteger(id) || id < 0) throw httpError(404, 'REVIEW_EVIDENCE_NOT_FOUND', '没有这一项登记支撑工件。');
  return withReadLedger(home, (ledger) => {
    const row = registeredSupportingEvidence(ledger.getMission(missionId), missionId).find((item) => item.info.id === id);
    if (!row) throw httpError(404, 'REVIEW_EVIDENCE_NOT_FOUND', '没有这一项登记支撑工件。');
    return readRetainedEvidence(row);
  });
}

function httpError(status, code, message) {
  const error = new Error(message);
  error.statusCode = status;
  error.code = code;
  return error;
}

function publicError(error) {
  const record = errorRecord(error);
  const result = { ok: false, error: { code: record.code ?? 'REVIEW_REQUEST_FAILED', message: record.message } };
  if (record.code === 'INQUIRY_DRIFT_ACK_REQUIRED' && Array.isArray(error?.details?.drift)) {
    result.error.driftCount = error.details.drift.length;
  }
  return result;
}

function headers(response) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
}

function send(response, status, contentType, bytes, head = false) {
  headers(response);
  response.statusCode = status;
  response.setHeader('Content-Type', contentType);
  response.setHeader('Content-Length', String(bytes.length));
  response.end(head ? undefined : bytes);
}

function json(response, status, body, head = false) {
  send(response, status, 'application/json; charset=utf-8', Buffer.from(JSON.stringify(body)), head);
}

async function readJson(request) {
  const declared = Number(request.headers['content-length']);
  if (Number.isFinite(declared) && declared > BODY_LIMIT) throw httpError(413, 'REVIEW_BODY_TOO_LARGE', 'request body is too large');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > BODY_LIMIT) throw httpError(413, 'REVIEW_BODY_TOO_LARGE', 'request body is too large');
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed;
  } catch (error) {
    if (error.code) throw error;
    throw httpError(400, 'REVIEW_INVALID_JSON', 'request body must be a JSON object');
  }
}

/** Validate shape and origin; the ledger, not the page, owns judge semantics and artifact rechecks. */
export function judgeRequest(body) {
  if (typeof body.cycleId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(body.cycleId)) {
    throw httpError(400, 'REVIEW_CYCLE_REQUIRED', 'cycleId is required');
  }
  if (!OUTCOMES.includes(body.outcome)) throw httpError(400, 'REVIEW_OUTCOME_INVALID', 'outcome must be continue, accept, stop or reject');
  if (body.rationale !== undefined && typeof body.rationale !== 'string') throw httpError(400, 'REVIEW_RATIONALE_INVALID', 'rationale must be text');
  if (body.rationale !== undefined && body.rationale.length > 20_000) throw httpError(400, 'REVIEW_RATIONALE_TOO_LONG', 'rationale is too long');
  if (body.acknowledgeDrift !== undefined && typeof body.acknowledgeDrift !== 'boolean') {
    throw httpError(400, 'REVIEW_ACK_INVALID', 'acknowledgeDrift must be true or false');
  }
  let selectedOption = null;
  if (body.selectedOption !== undefined && body.selectedOption !== null) {
    if (!Number.isSafeInteger(body.selectedOption) || body.selectedOption <= 0) {
      throw httpError(400, 'REVIEW_OPTION_INVALID', 'selectedOption must be a positive integer or null');
    }
    selectedOption = body.selectedOption;
  }
  const input = {
    cycleId: body.cycleId,
    outcome: body.outcome,
    selectedOption,
    acknowledgeDrift: body.acknowledgeDrift === true,
  };
  if (body.rationale !== undefined) input.rationale = body.rationale;
  return input;
}

export function createReviewServer({ loadView, recordDecision, loadEvidence }) {
  let origin = null;
  const server = http.createServer(async (request, response) => {
    try {
      const host = request.headers.host;
      if (!origin || host !== origin.slice('http://'.length)) {
        json(response, 403, { ok: false, error: { code: 'REVIEW_HOST_REFUSED', message: 'request host is not this loopback review page' } });
        return;
      }
      const pathname = new URL(request.url, origin).pathname;
      if (request.method === 'GET' || request.method === 'HEAD') {
        const head = request.method === 'HEAD';
        if (ASSETS.has(pathname)) {
          const [, type] = ASSETS.get(pathname);
          send(response, 200, type, assetBytes.get(pathname), head);
          return;
        }
        if (pathname === '/api/mission') {
          json(response, 200, { ok: true, view: await loadView() }, head);
          return;
        }
        const evidenceMatch = EVIDENCE_ROUTE.exec(pathname);
        if (evidenceMatch && typeof loadEvidence === 'function') {
          const evidence = await loadEvidence(Number(evidenceMatch[1]));
          json(response, 200, { ok: true, evidence }, head);
          return;
        }
        if (pathname === '/api/judge') {
          response.setHeader('Allow', 'POST');
          json(response, 405, { ok: false, error: { code: 'REVIEW_METHOD_NOT_ALLOWED', message: 'use POST to record a decision' } }, head);
          return;
        }
        json(response, 404, { ok: false, error: { code: 'REVIEW_NOT_FOUND', message: 'no such review resource' } }, head);
        return;
      }
      if (pathname !== '/api/judge') {
        json(response, 404, { ok: false, error: { code: 'REVIEW_NOT_FOUND', message: 'no such review resource' } });
        return;
      }
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST');
        json(response, 405, { ok: false, error: { code: 'REVIEW_METHOD_NOT_ALLOWED', message: 'use POST to record a decision' } });
        return;
      }
      if (request.headers.origin !== origin) {
        json(response, 403, { ok: false, error: { code: 'REVIEW_ORIGIN_REFUSED', message: 'only this page may submit a decision' } });
        return;
      }
      if (typeof request.headers['content-type'] !== 'string'
        || request.headers['content-type'].split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
        json(response, 415, { ok: false, error: { code: 'REVIEW_JSON_REQUIRED', message: 'submit a JSON object' } });
        return;
      }
      const input = judgeRequest(await readJson(request));
      const decision = await recordDecision(input);
      json(response, 201, { ok: true, decision: pickDecision(decision) });
    } catch (error) {
      const status = Number.isSafeInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 409;
      json(response, status, publicError(error));
    }
  });
  server.on('listening', () => { origin = `http://${LOOPBACK}:${server.address().port}`; });
  return server;
}

export async function startReviewServer({ home, missionId, port = 0, loadView, recordDecision, loadEvidence }) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('port must be an integer from 0 to 65535');
  const targetHome = resolveHome(home);
  const read = loadView ?? (() => loadReviewView(targetHome, missionId));
  const write = recordDecision ?? ((input) => withLedger(targetHome, (ledger) => ledger.recordInquiryDecision(missionId, input)));
  const readEvidence = loadEvidence ?? ((id) => loadRegisteredEvidence(targetHome, missionId, id));
  await read();
  const server = createReviewServer({ loadView: read, recordDecision: write, loadEvidence: readEvidence });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, LOOPBACK, resolve);
  });
  const actualPort = server.address().port;
  return {
    server,
    port: actualPort,
    origin: `http://${LOOPBACK}:${actualPort}`,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

export async function runReviewCli(positional, options) {
  if (positional.length !== 0) throw new Error('review takes no positional arguments');
  const allowed = new Set(['home', 'mission', 'port', 'json']);
  for (const [name, value] of Object.entries(options)) {
    const supplied = Array.isArray(value) ? value.length > 0 : value !== undefined;
    if (!allowed.has(name) && supplied) throw new Error('review only accepts --home, --mission, --port and --json');
  }
  if (typeof options.home !== 'string' || options.home.trim() === '') throw new Error('review needs --home');
  if (typeof options.mission !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(options.mission)) throw new Error('review needs a valid --mission');
  let port = 0;
  if (options.port !== undefined) {
    if (!/^\d+$/.test(options.port) || Number(options.port) > 65535) throw new Error('--port must be an integer from 0 to 65535');
    port = Number(options.port);
  }
  const review = await startReviewServer({ home: options.home, missionId: options.mission, port });
  if (options.json) process.stdout.write(`${JSON.stringify({ origin: review.origin, missionId: options.mission })}\n`);
  else {
    process.stdout.write([
      `Folio 本轮审阅：${review.origin}/`,
      '页面只在本机回环地址提供，显示这一个总体任务的最新一轮。',
      '你的决定只在你明确提交后写入同一本账；不会自动开始下一轮。',
      '按 Ctrl+C 结束审阅服务。',
      '',
    ].join('\n'));
  }
  await new Promise((resolve) => {
    let closing = false;
    const stop = () => {
      if (closing) return;
      closing = true;
      void review.close().finally(resolve);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    review.server.once('close', () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      resolve();
    });
  });
  return 0;
}
