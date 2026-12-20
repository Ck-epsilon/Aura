import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import path from 'node:path';

import { projectMeta, validateFrame, validateProducerReport, validateSynthesisReport, validateVerifierReport } from './meta.js';

export const GENESIS_HASH = '0'.repeat(64);
export const OUTER_ROLES = Object.freeze(['producer', 'verifier']);
export const JUDGMENT_OUTCOMES = Object.freeze(['continue', 'stop', 'reject', 'accept']);
export const STANCES = Object.freeze(['supports', 'refutes']);

function fail(code, message, details) {
  const error = new Error(message);
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
const newId = (prefix) => `${prefix}_${randomUUID()}`;

function requiredText(value, label, max = 100_000) {
  if (typeof value !== 'string' || !value.trim()) throw fail('INVALID_ARGUMENT', `${label} must not be empty`);
  const text = value.trim();
  if (text.length > max) throw fail('INVALID_ARGUMENT', `${label} is too long`);
  return text;
}

function literalText(value, label, max = 100_000) {
  if (typeof value !== 'string' || value.length === 0) throw fail('INVALID_ARGUMENT', `${label} must not be empty`);
  if (value.length > max) throw fail('INVALID_ARGUMENT', `${label} is too long`);
  return value;
}

function optionalText(value, label, max = 20_000) {
  if (value === undefined || value === null) return null;
  return requiredText(value, label, max);
}

function retainedMetadata(value, observed, label) {
  if (value === undefined) return {};
  if (!value || typeof value.path !== 'string' || !value.path
    || value.sha256 !== observed.sha256 || value.bytes !== observed.bytes) {
    throw fail('INVALID_ARGUMENT', `${label}.retained must point to a copy matching the observed sha256 and byte count`);
  }
  return { retained: { path: value.path, sha256: value.sha256, bytes: value.bytes } };
}

/**
 * Hash a prefix of the outer ledger. `payload` is the exact persisted JSON
 * string, so replay never depends on property order in a re-serialization.
 */
export function outerEventHash({ missionId, seq, at, kind, payload, prevHash }) {
  return sha256(`${missionId}\n${seq}\n${at}\n${kind}\n${prevHash}\n${payload}`);
}

/**
 * Hash a local artifact without loading it all into memory. This gives Folio
 * an immutable observation of what it inspected, not a copy or a trust stamp.
 */
export function digestFile(file) {
  const hash = createHash('sha256');
  let bytes = 0;
  let fd;
  try {
    fd = openSync(file, 'r');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
      bytes += read;
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return { sha256: hash.digest('hex'), bytes };
}

/**
 * Re-observe the bytes Folio registered for one inquiry cycle. This is only a
 * point-in-time comparison with recorded digests: it neither locks files nor
 * establishes what a role read, what a script computes, or which claims depend
 * on another artifact. `currentOnly` excludes superseded attempts when asking
 * whether a new human decision or a follow-up launch is based on a cycle's
 * current record.
 */
function inspectInquiryCycle(cycle, { currentOnly = false } = {}) {
  const artifacts = cycle.tasks
    .filter((task) => task.report && (!currentOnly || !task.supersededByTaskId))
    .flatMap((task) => {
      const registered = [
        { role: 'materialized-report', artifact: task.report.artifact },
        ...task.report.supportingFiles.map((artifact) => ({ role: 'supporting-file', artifact })),
      ];
      return registered.map(({ role, artifact }) => {
        try {
          const current = digestFile(artifact.path);
          return {
            cycleId: cycle.id, taskId: task.taskId, kind: task.kind, role, path: artifact.path,
            recorded: artifact,
            status: current.sha256 === artifact.sha256 && current.bytes === artifact.bytes ? 'unchanged' : 'changed',
            currentSha256: current.sha256, currentBytes: current.bytes,
          };
        } catch (error) {
          return {
            cycleId: cycle.id, taskId: task.taskId, kind: task.kind, role, path: artifact.path,
            recorded: artifact, status: 'missing_or_unreadable', error: error.message,
          };
        }
      });
    });
  const sources = cycle.sources.map((source) => {
    try {
      const current = digestFile(source.snapshot);
      return {
        cycleId: cycle.id, ...source,
        status: current.sha256 === source.sha256 && current.bytes === source.bytes ? 'unchanged' : 'changed',
        currentSha256: current.sha256, currentBytes: current.bytes,
      };
    } catch (error) {
      return { cycleId: cycle.id, ...source, status: 'missing_or_unreadable', error: error.message };
    }
  });
  return { artifacts, sources };
}

/**
 * Re-observe the copies Folio retained when a report was recorded. These are
 * independent bytes under its home, not locks and not proof that a role used
 * them correctly. Reports recorded before retention existed have no copies.
 */
function inspectRetainedFiles(cycles) {
  return cycles.flatMap((cycle) => cycle.tasks
    .filter((task) => task.report)
    .flatMap((task) => {
      const registered = [
        { role: 'materialized-report', relative: null, observed: task.report.artifact },
        ...task.report.supportingFiles.map((observed) => ({
          role: 'supporting-file', relative: observed.relative, observed,
        })),
      ];
      return registered.filter(({ observed }) => observed.retained).map(({ role, relative, observed }) => {
        const retained = observed.retained;
        const common = {
          cycleId: cycle.id, taskId: task.taskId, kind: task.kind, role, relative,
          originalPath: observed.path, path: retained.path,
          sha256: observed.sha256, bytes: observed.bytes,
        };
        try {
          const current = digestFile(retained.path);
          return {
            ...common,
            status: current.sha256 === observed.sha256 && current.bytes === observed.bytes ? 'unchanged' : 'changed',
            currentSha256: current.sha256, currentBytes: current.bytes,
          };
        } catch (error) {
          return { ...common, status: 'missing_or_unreadable', error: error.message };
        }
      });
    }));
}

/**
 * A compact, self-contained record of what differed when a human decision or
 * the launch of a following cycle was admitted. Only the selected cycle's
 * current tasks and managed source copies are in scope; observations of earlier
 * or superseded work remain visible in inquiryArtifacts and are not silently
 * rewritten.
 */
function inquiryCycleDrift(cycle) {
  const inspected = inspectInquiryCycle(cycle, { currentOnly: true });
  return [
    ...inspected.artifacts.filter((item) => item.status !== 'unchanged').map((item) => ({
      kind: 'inquiry-artifact', taskId: item.taskId, taskKind: item.kind, role: item.role,
      path: item.path, status: item.status,
      recordedSha256: item.recorded?.sha256 ?? null, recordedBytes: item.recorded?.bytes ?? null,
      currentSha256: item.currentSha256 ?? null, currentBytes: item.currentBytes ?? null,
      ...(item.error ? { error: item.error } : {}),
    })),
    ...inspected.sources.filter((item) => item.status !== 'unchanged').map((item) => ({
      kind: 'inquiry-source', sourceId: item.id, name: item.name,
      original: item.original, snapshot: item.snapshot, status: item.status,
      recordedSha256: item.sha256, recordedBytes: item.bytes,
      currentSha256: item.currentSha256 ?? null, currentBytes: item.currentBytes ?? null,
      ...(item.error ? { error: item.error } : {}),
    })),
  ];
}

function evidenceIsCurrent(evidence, artifactStates) {
  const check = evidence.kind === 'file' ? artifactStates.get(evidence.id) : null;
  return !check || check.status === 'unchanged';
}

function relationProjection(relation, links, evidenceById, artifactStates) {
  const recorded = links.filter((link) => link.active && link.targetType === relation.targetType
    && link.targetId === relation.id && evidenceById.get(link.evidenceId)?.active);
  const active = recorded.filter((link) => evidenceIsCurrent(evidenceById.get(link.evidenceId), artifactStates));
  const counts = {
    supports: active.filter((link) => link.stance === 'supports').length,
    refutes: active.filter((link) => link.stance === 'refutes').length,
  };
  const recordedCounts = {
    supports: recorded.filter((link) => link.stance === 'supports').length,
    refutes: recorded.filter((link) => link.stance === 'refutes').length,
  };
  let state;
  if (counts.supports && counts.refutes) state = 'contested';
  else if (counts.refutes) state = 'refuted';
  else if (counts.supports) state = 'supported';
  else if (recordedCounts.supports || recordedCounts.refutes) state = 'snapshot_unavailable';
  else state = 'untouched';
  return { ...relation, counts, recordedCounts, activeLinkIds: active.map((link) => link.id), state };
}

/**
 * Check whether a verifier is actually separate from the producer it checks.
 * This is an identity/role check only. It does not judge the verifier's claim,
 * its tools, or whether its result is correct.
 */
export function assessIndependence(producerAssignment, verifierAssignment, runs) {
  const reasons = [];
  const byId = new Map(runs.map((run) => [run.id, run]));
  const producerRun = producerAssignment.runId ? byId.get(producerAssignment.runId) ?? null : null;
  const verifierRun = verifierAssignment.runId ? byId.get(verifierAssignment.runId) ?? null : null;
  if (producerAssignment.role !== 'producer') reasons.push('UPSTREAM_IS_NOT_PRODUCER');
  if (verifierAssignment.role !== 'verifier') reasons.push('CHECKER_IS_NOT_VERIFIER');
  if (!producerAssignment.runId) reasons.push('PRODUCER_RUN_NOT_ATTACHED');
  else if (!producerRun) reasons.push('PRODUCER_RUN_NOT_IN_MISSION');
  if (!verifierAssignment.runId) reasons.push('VERIFIER_RUN_NOT_ATTACHED');
  else if (!verifierRun) reasons.push('VERIFIER_RUN_NOT_IN_MISSION');
  if (producerAssignment.id === verifierAssignment.id) reasons.push('SAME_ASSIGNMENT');
  if (producerRun && verifierRun) {
    if (producerRun.id === verifierRun.id) reasons.push('SAME_RUN');
    if (producerRun.session_id === verifierRun.session_id) reasons.push('SAME_SESSION');
    if (producerRun.runtime_id === verifierRun.runtime_id) reasons.push('SAME_RUNTIME');
  }
  const tags = [];
  if (reasons.length === 0) {
    tags.push('separate_role', 'separate_assignment', 'separate_session', 'separate_runtime');
    if (producerRun.model !== verifierRun.model) tags.push('different_model');
    if (producerRun.provider !== verifierRun.provider) tags.push('different_provider');
  }
  return {
    producerAssignmentId: producerAssignment.id,
    verifierAssignmentId: verifierAssignment.id,
    producerRunId: producerRun?.id ?? null,
    verifierRunId: verifierRun?.id ?? null,
    qualified: reasons.length === 0,
    reasons,
    tags,
    note: reasons.length === 0
      ? '角色、分配、会话与运行时均分离；这只说明最低身份条件，不代表核验结论为真。'
      : '尚不满足独立核验的最低身份条件。',
  };
}

function projectAssignments(assignments, runs) {
  const runsById = new Map(runs.map((run) => [run.id, run]));
  const byId = new Map(assignments.map((assignment) => [assignment.id, assignment]));
  return assignments.map((assignment) => {
    const run = assignment.runId ? runsById.get(assignment.runId) ?? null : null;
    const dependencies = assignment.dependsOn.map((id) => byId.get(id));
    let state;
    let blockedBy = null;
    if (run) {
      state = `run_${run.status}`;
    } else if (dependencies.some((item) => !item?.runId)) {
      state = 'waiting_for_dependency';
      blockedBy = dependencies.find((item) => !item?.runId)?.id ?? null;
    } else if (dependencies.some((item) => runsById.get(item.runId)?.status === 'unknown')) {
      state = 'blocked_upstream_unknown';
      blockedBy = dependencies.find((item) => runsById.get(item.runId)?.status === 'unknown')?.id ?? null;
    } else if (dependencies.some((item) => runsById.get(item.runId)?.status !== 'returned')) {
      state = 'blocked_upstream_not_returned';
      blockedBy = dependencies.find((item) => runsById.get(item.runId)?.status !== 'returned')?.id ?? null;
    } else {
      state = 'ready_to_dispatch';
    }
    const independence = assignment.role === 'verifier'
      ? dependencies.map((producer) => assessIndependence(producer, assignment, runs))
      : [];
    return {
      ...assignment,
      runStatus: run?.status ?? null,
      state,
      blockedBy,
      independence,
      independentIdentity: assignment.role === 'verifier'
        ? independence.length > 0 && independence.every((item) => item.qualified)
        : null,
    };
  });
}

/**
 * Pure replay of Folio-owned outer facts. Official run statuses enter only as
 * observations for dependency readiness; no model output is promoted here.
 */
export function projectMission(mission, events, runs = [], artifactStates = new Map()) {
  const criteria = new Map();
  const hypotheses = new Map();
  const evidence = new Map();
  const links = new Map();
  const judgments = [];
  const assignments = new Map();
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    const data = event.data ?? {};
    if (event.kind === 'criterion/added') {
      criteria.set(data.criterionId, {
        targetType: 'criterion', id: data.criterionId, text: data.text, createdAt: data.createdAt ?? event.at,
      });
    } else if (event.kind === 'hypothesis/recorded') {
      hypotheses.set(data.hypothesisId, {
        targetType: 'hypothesis', id: data.hypothesisId, statement: data.statement, createdAt: data.createdAt ?? event.at,
      });
    } else if (event.kind === 'evidence/registered') {
      evidence.set(data.evidenceId, {
        id: data.evidenceId, title: data.title, kind: data.kind, source: data.source,
        registeredAt: data.registeredAt ?? event.at, registeredBy: data.registeredBy ?? null,
        active: true, retractedAt: null, retractionRationale: null,
      });
    } else if (event.kind === 'evidence/linked') {
      links.set(data.linkId, {
        id: data.linkId, evidenceId: data.evidenceId,
        targetType: data.targetType, targetId: data.targetId, stance: data.stance,
        rationale: data.rationale, assessedBy: data.assessedBy ?? null,
        createdAt: data.createdAt ?? event.at, createdSeq: event.seq,
        active: true, retractedAt: null, retractionRationale: null,
      });
    } else if (event.kind === 'evidence/link-retracted') {
      const link = links.get(data.linkId);
      if (link) Object.assign(link, {
        active: false, retractedAt: data.retractedAt ?? event.at, retractionRationale: data.rationale ?? null,
      });
    } else if (event.kind === 'evidence/retracted') {
      const item = evidence.get(data.evidenceId);
      if (item) Object.assign(item, {
        active: false, retractedAt: data.retractedAt ?? event.at, retractionRationale: data.rationale ?? null,
      });
    } else if (event.kind === 'judgment/recorded') {
      judgments.push({ ...data, seq: event.seq });
    } else if (event.kind === 'assignment/created') {
      assignments.set(data.assignmentId, {
        id: data.assignmentId, role: data.role, brief: data.brief,
        dependsOn: [...(data.dependsOn ?? [])], targetRefs: [...(data.targetRefs ?? [])],
        createdAt: data.createdAt ?? event.at, runId: null, attachedAt: null,
      });
    } else if (event.kind === 'assignment/run-attached') {
      const assignment = assignments.get(data.assignmentId);
      if (assignment) {
        assignment.runId = data.runId;
        assignment.attachedAt = data.attachedAt ?? event.at;
      }
    }
  }
  const linkList = [...links.values()];
  const criterionList = [...criteria.values()].map((item) => relationProjection(item, linkList, evidence, artifactStates));
  const hypothesisList = [...hypotheses.values()].map((item) => relationProjection(
    { ...item, targetType: 'hypothesis' }, linkList, evidence, artifactStates,
  ));
  const blocking = criterionList
    .filter((item) => !(item.counts.supports > 0 && item.counts.refutes === 0))
    .map((item) => ({
      criterionId: item.id,
      reason: item.counts.refutes ? 'ACTIVE_REFUTATION_RECORDED'
        : item.recordedCounts.supports ? 'EVIDENCE_SNAPSHOT_NOT_CURRENT' : 'NO_ACTIVE_SUPPORT',
      supports: item.counts.supports,
      refutes: item.counts.refutes,
      recordedCounts: item.recordedCounts,
    }));
  const readyCount = criterionList.filter((item) => item.counts.supports > 0 && item.counts.refutes === 0).length;
  const readyForAcceptance = criterionList.length > 0 && blocking.length === 0;
  const decision = judgments.at(-1) ?? null;
  const reviewItemsAfterAcceptance = decision?.outcome === 'accept'
    ? events.filter((event) => event.seq > decision.seq && [
      'criterion/added', 'hypothesis/recorded', 'evidence/registered', 'evidence/linked',
      'evidence/link-retracted', 'evidence/retracted', 'assignment/created', 'assignment/run-attached',
    ].includes(event.kind)).map((event) => ({ seq: event.seq, kind: event.kind }))
    : [];
  const evidenceList = [...evidence.values()];
  for (const item of evidenceList) {
    if (item.kind === 'file') item.snapshotCheck = artifactStates.get(item.id) ?? null;
    item.activeLinks = linkList.filter((link) => link.active && link.evidenceId === item.id).length;
  }
  return {
    mission: { id: mission.id, title: mission.title, brief: mission.brief, workspace: mission.workspace, createdAt: mission.created_at },
    criteria: criterionList,
    hypotheses: hypothesisList,
    evidence: evidenceList,
    links: linkList,
    judgments,
    assignments: projectAssignments([...assignments.values()], runs),
    assessment: {
      readyForAcceptance,
      criteriaCount: criterionList.length,
      readyCount,
      blocking,
      meaning: '只表示按已记录关系可供人工裁决；不是自动通过，也不是事实为真的证明。',
    },
    decision,
    missionStatus: decision?.outcome ?? 'undecided',
    acceptance: decision?.outcome === 'accept' ? {
      judgmentId: decision.judgmentId,
      seq: decision.seq,
      at: decision.createdAt,
      acceptedWithOpenItems: Boolean(decision.acceptedWithOpenItems),
      needsReview: !readyForAcceptance || reviewItemsAfterAcceptance.length > 0,
      reviewItemsAfterAcceptance,
    } : null,
    runs: runs.map((run) => ({
      id: run.id, status: run.status, provider: run.provider, model: run.model, sessionId: run.session_id,
      runtimeId: run.runtime_id, createdAt: run.created_at,
      receipts: run.projection ? {
        count: run.projection.receipts.count,
        lastSeq: run.projection.receipts.lastSeq,
        continuous: run.projection.receipts.continuous,
        missing: run.projection.receipts.missing,
      } : null,
    })),
  };
}

/**
 * Append-only, hash-chained Folio facts. Runs and official receipts remain in
 * their existing tables/authority; this ledger never writes into DSH storage.
 */
export class OuterLedger {
  constructor(store) {
    if (!store?.db) throw fail('INVALID_ARGUMENT', 'OuterLedger requires an open FolioStore');
    this.store = store;
    this.db = store.db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS outer_events (
        mission_id TEXT NOT NULL REFERENCES missions(id),
        seq INTEGER NOT NULL,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        hash TEXT NOT NULL,
        PRIMARY KEY (mission_id, seq)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS outer_events_no_update
        BEFORE UPDATE ON outer_events
        BEGIN SELECT RAISE(ABORT, 'outer ledger is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS outer_events_no_delete
        BEFORE DELETE ON outer_events
        BEGIN SELECT RAISE(ABORT, 'outer ledger is append-only'); END;
    `);
  }

  #transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  #mission(missionId) {
    const mission = this.db.prepare('SELECT * FROM missions WHERE id = ?').get(missionId);
    if (!mission) throw fail('MISSION_NOT_FOUND', `unknown mission: ${String(missionId)}`);
    return mission;
  }

  #events(missionId) {
    return this.db.prepare('SELECT seq, at, kind, payload, prev_hash AS prevHash, hash FROM outer_events WHERE mission_id = ? ORDER BY seq').all(missionId)
      .map((row) => ({ ...row, data: JSON.parse(row.payload) }));
  }

  #runs(missionId) {
    return this.db.prepare('SELECT id FROM runs WHERE mission_id = ? ORDER BY created_at, id').all(missionId)
      .map((row) => this.store.getRun(row.id));
  }

  #state(missionId) {
    const mission = this.#mission(missionId);
    const events = this.#events(missionId);
    const runs = this.#runs(missionId);
    const recorded = projectMission(mission, events, runs);
    const artifactStates = new Map();
    for (const evidence of recorded.evidence) {
      if (evidence.active && evidence.kind === 'file') artifactStates.set(evidence.id, this.#checkArtifact(evidence));
    }
    return { mission, events, runs, artifactStates, projection: projectMission(mission, events, runs, artifactStates) };
  }

  #checkArtifact(evidence) {
    try {
      const current = digestFile(evidence.source.path);
      return {
        status: current.sha256 === evidence.source.sha256 && current.bytes === evidence.source.bytes ? 'unchanged' : 'changed',
        recordedSha256: evidence.source.sha256, currentSha256: current.sha256, currentBytes: current.bytes,
      };
    } catch (error) {
      return {
        status: 'missing_or_unreadable', recordedSha256: evidence.source.sha256,
        currentSha256: null, error: error.message,
      };
    }
  }

  #append(missionId, kind, data) {
    const integrity = this.verify(missionId);
    if (!integrity.ok) {
      throw fail('OUTER_LEDGER_INTEGRITY', `refusing to extend a ledger with invalid hash chain at seq ${integrity.seq}`, integrity);
    }
    const last = this.db.prepare('SELECT seq, hash FROM outer_events WHERE mission_id = ? ORDER BY seq DESC LIMIT 1').get(missionId);
    const seq = last ? last.seq + 1 : 0;
    const prevHash = last?.hash ?? GENESIS_HASH;
    const at = now();
    const payload = JSON.stringify(data);
    const hash = outerEventHash({ missionId, seq, at, kind, payload, prevHash });
    this.db.prepare(`
      INSERT INTO outer_events (mission_id, seq, at, kind, payload, prev_hash, hash)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(missionId, seq, at, kind, payload, prevHash, hash);
    return { seq, at, hash };
  }

  verify(missionId) {
    const rows = this.db.prepare('SELECT seq, at, kind, payload, prev_hash, hash FROM outer_events WHERE mission_id = ? ORDER BY seq').all(missionId);
    let prev = GENESIS_HASH;
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      if (row.seq !== index) return { ok: false, reason: 'SEQ_NOT_CONSECUTIVE', seq: row.seq, events: rows.length };
      const expected = outerEventHash({
        missionId, seq: row.seq, at: row.at, kind: row.kind, payload: row.payload, prevHash: prev,
      });
      if (row.prev_hash !== prev) return { ok: false, reason: 'PREV_HASH_MISMATCH', seq: row.seq, events: rows.length };
      if (row.hash !== expected) return { ok: false, reason: 'HASH_MISMATCH', seq: row.seq, events: rows.length };
      prev = row.hash;
    }
    return { ok: true, events: rows.length, headHash: prev };
  }

  createMission({ title, brief, workspace, criteria = [] }) {
    title = requiredText(title, 'title', 500);
    brief = requiredText(brief, 'brief');
    workspace = requiredText(workspace, 'workspace', 4000);
    if (!Array.isArray(criteria)) throw fail('INVALID_ARGUMENT', 'criteria must be an array');
    const cleanCriteria = criteria.map((text, index) => requiredText(text, `criterion ${index + 1}`, 4000));
    const missionId = newId('mis');
    const createdAt = now();
    this.#transaction(() => {
      this.db.prepare('INSERT INTO missions (id, title, brief, workspace, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(missionId, title, brief, workspace, createdAt);
      this.#append(missionId, 'mission/opened', { missionId, title, brief, workspace, createdAt });
      for (const text of cleanCriteria) {
        const criterionId = newId('crit');
        const addedAt = now();
        this.#append(missionId, 'criterion/added', { criterionId, text, createdAt: addedAt });
      }
    });
    return this.getMission(missionId);
  }

  addCriterion(missionId, { text }) {
    text = requiredText(text, 'text', 4000);
    const criterionId = newId('crit');
    this.#transaction(() => {
      this.#mission(missionId);
      this.#append(missionId, 'criterion/added', { criterionId, text, createdAt: now() });
    });
    return this.getMission(missionId).criteria.find((item) => item.id === criterionId);
  }

  addHypothesis(missionId, { statement }) {
    statement = requiredText(statement, 'statement', 4000);
    const hypothesisId = newId('hyp');
    this.#transaction(() => {
      this.#mission(missionId);
      this.#append(missionId, 'hypothesis/recorded', { hypothesisId, statement, createdAt: now() });
    });
    return this.getMission(missionId).hypotheses.find((item) => item.id === hypothesisId);
  }

  addFileEvidence(missionId, { title, path: file, note }) {
    title = requiredText(title, 'title', 500);
    note = optionalText(note, 'note');
    const absolute = path.resolve(requiredText(file, 'path', 4000));
    let info;
    let digest;
    try {
      info = statSync(absolute);
      if (!info.isFile()) throw new Error('not a regular file');
      digest = digestFile(absolute);
    } catch (error) {
      throw fail('EVIDENCE_FILE_UNAVAILABLE', `cannot read evidence file: ${absolute} (${error.message})`);
    }
    const evidenceId = newId('evd');
    const registeredAt = now();
    this.#transaction(() => {
      this.#mission(missionId);
      this.#append(missionId, 'evidence/registered', {
        evidenceId, title, note, kind: 'file', registeredAt, registeredBy: 'local-user',
        source: {
          type: 'file_snapshot', path: absolute, sha256: digest.sha256, bytes: digest.bytes,
          modifiedAt: info.mtime.toISOString(),
        },
      });
    });
    return this.getMission(missionId).evidence.find((item) => item.id === evidenceId);
  }

  addHumanEvidence(missionId, { title, statement }) {
    title = requiredText(title, 'title', 500);
    statement = requiredText(statement, 'statement', 20_000);
    const evidenceId = newId('evd');
    const registeredAt = now();
    this.#transaction(() => {
      this.#mission(missionId);
      this.#append(missionId, 'evidence/registered', {
        evidenceId, title, note: null, kind: 'human_attestation', registeredAt, registeredBy: 'local-user',
        source: { type: 'human_attestation', statement },
      });
    });
    return this.getMission(missionId).evidence.find((item) => item.id === evidenceId);
  }

  linkEvidence(missionId, { evidenceId, targetType, targetId, stance, rationale }) {
    if (!['criterion', 'hypothesis'].includes(targetType)) throw fail('INVALID_ARGUMENT', 'targetType must be criterion or hypothesis');
    if (!STANCES.includes(stance)) throw fail('INVALID_ARGUMENT', 'stance must be supports or refutes');
    rationale = requiredText(rationale, 'rationale', 20_000);
    const linkId = newId('lnk');
    this.#transaction(() => {
      const state = this.#state(missionId);
      const item = state.projection.evidence.find((candidate) => candidate.id === evidenceId);
      if (!item) throw fail('EVIDENCE_NOT_FOUND', `unknown evidence in mission: ${String(evidenceId)}`);
      if (!item.active) throw fail('EVIDENCE_RETRACTED', `evidence was retracted: ${evidenceId}`);
      const target = targetType === 'criterion'
        ? state.projection.criteria.find((candidate) => candidate.id === targetId)
        : state.projection.hypotheses.find((candidate) => candidate.id === targetId);
      if (!target) throw fail('TARGET_NOT_FOUND', `unknown ${targetType} in mission: ${String(targetId)}`);
      if (state.projection.links.some((link) => link.active && link.evidenceId === evidenceId
        && link.targetType === targetType && link.targetId === targetId && link.stance === stance)) {
        throw fail('DUPLICATE_LINK', 'this active evidence-to-target assessment already exists');
      }
      this.#append(missionId, 'evidence/linked', {
        linkId, evidenceId, targetType, targetId, stance, rationale, createdAt: now(),
        assessedBy: { kind: 'local_user_record', authentication: 'none' },
      });
    });
    return this.getMission(missionId).links.find((item) => item.id === linkId);
  }

  retractLink(missionId, { linkId, rationale }) {
    rationale = requiredText(rationale, 'rationale', 20_000);
    this.#transaction(() => {
      const state = this.#state(missionId);
      const link = state.projection.links.find((item) => item.id === linkId);
      if (!link) throw fail('LINK_NOT_FOUND', `unknown link: ${String(linkId)}`);
      if (!link.active) throw fail('LINK_ALREADY_RETRACTED', `link already retracted: ${linkId}`);
      this.#append(missionId, 'evidence/link-retracted', { linkId, rationale, retractedAt: now() });
    });
    return this.getMission(missionId).links.find((item) => item.id === linkId);
  }

  retractEvidence(missionId, { evidenceId, rationale }) {
    rationale = requiredText(rationale, 'rationale', 20_000);
    this.#transaction(() => {
      const state = this.#state(missionId);
      const item = state.projection.evidence.find((candidate) => candidate.id === evidenceId);
      if (!item) throw fail('EVIDENCE_NOT_FOUND', `unknown evidence: ${String(evidenceId)}`);
      if (!item.active) throw fail('EVIDENCE_ALREADY_RETRACTED', `evidence already retracted: ${evidenceId}`);
      this.#append(missionId, 'evidence/retracted', { evidenceId, rationale, retractedAt: now() });
    });
    return this.getMission(missionId).evidence.find((item) => item.id === evidenceId);
  }

  recordJudgment(missionId, { outcome, rationale, acknowledgeOpenItems = false }) {
    if (!JUDGMENT_OUTCOMES.includes(outcome)) throw fail('INVALID_ARGUMENT', `unknown judgment outcome: ${String(outcome)}`);
    rationale = requiredText(rationale, 'rationale', 20_000);
    const judgmentId = newId('jdg');
    this.#transaction(() => {
      const state = this.#state(missionId);
      if (outcome === 'accept' && !state.projection.assessment.readyForAcceptance && acknowledgeOpenItems !== true) {
        throw fail('ACCEPTANCE_NOT_READY', 'acceptance needs active support for every criterion and no active refutation; a human may explicitly acknowledge open items', state.projection.assessment.blocking);
      }
      const lastSeq = state.events.at(-1)?.seq ?? -1;
      const lastHash = state.events.at(-1)?.hash ?? GENESIS_HASH;
      this.#append(missionId, 'judgment/recorded', {
        judgmentId, outcome, rationale, createdAt: now(),
        actor: { kind: 'local_user_record', authentication: 'none' },
        evidenceCutoffSeq: lastSeq, evidenceHeadHash: lastHash,
        readinessAtJudgment: {
          readyForAcceptance: state.projection.assessment.readyForAcceptance,
          blocking: state.projection.assessment.blocking,
        },
        acceptedWithOpenItems: outcome === 'accept' && !state.projection.assessment.readyForAcceptance,
      });
    });
    return this.getMission(missionId).judgments.find((item) => item.judgmentId === judgmentId);
  }

  planAssignment(missionId, { role, brief, dependsOn = [], targetRefs = [] }) {
    if (!OUTER_ROLES.includes(role)) throw fail('INVALID_ARGUMENT', 'role must be producer or verifier');
    brief = requiredText(brief, 'brief', 20_000);
    if (!Array.isArray(dependsOn) || !Array.isArray(targetRefs)) throw fail('INVALID_ARGUMENT', 'dependsOn and targetRefs must be arrays');
    const assignmentId = newId('asg');
    this.#transaction(() => {
      const state = this.#state(missionId);
      const assignments = new Map(state.projection.assignments.map((item) => [item.id, item]));
      for (const dependency of dependsOn) {
        const upstream = assignments.get(dependency);
        if (!upstream) throw fail('ASSIGNMENT_NOT_FOUND', `unknown dependency: ${String(dependency)}`);
        if (upstream.role !== 'producer') throw fail('DEPENDENCY_NOT_PRODUCER', `verifier dependencies must be producer assignments: ${dependency}`);
      }
      if (new Set(dependsOn).size !== dependsOn.length) throw fail('DUPLICATE_DEPENDENCY', 'dependsOn contains duplicates');
      for (const targetRef of targetRefs) {
        if (!/^(criterion|hypothesis):.+$/.test(targetRef)) throw fail('INVALID_TARGET_REF', 'target must be criterion:<id> or hypothesis:<id>');
        const [type, id] = targetRef.split(/:(.*)/s);
        const found = type === 'criterion'
          ? state.projection.criteria.some((item) => item.id === id)
          : state.projection.hypotheses.some((item) => item.id === id);
        if (!found) throw fail('TARGET_NOT_FOUND', `unknown planning target: ${targetRef}`);
      }
      if (new Set(targetRefs).size !== targetRefs.length) throw fail('DUPLICATE_TARGET', 'targetRefs contains duplicates');
      if (role === 'verifier') {
        if (targetRefs.length === 0) throw fail('VERIFIER_TARGET_REQUIRED', 'a verifier assignment must name at least one criterion or hypothesis');
        if (dependsOn.length === 0) throw fail('VERIFIER_PRODUCER_REQUIRED', 'a verifier assignment must depend on at least one producer assignment');
      }
      this.#append(missionId, 'assignment/created', {
        assignmentId, role, brief, dependsOn: [...dependsOn], targetRefs: [...targetRefs], createdAt: now(),
      });
    });
    return this.getMission(missionId).assignments.find((item) => item.id === assignmentId);
  }

  attachRun(missionId, { assignmentId, runId }) {
    this.#transaction(() => {
      const state = this.#state(missionId);
      const assignment = state.projection.assignments.find((item) => item.id === assignmentId);
      if (!assignment) throw fail('ASSIGNMENT_NOT_FOUND', `unknown assignment: ${String(assignmentId)}`);
      if (assignment.runId) throw fail('ASSIGNMENT_ALREADY_ATTACHED', `assignment already has run: ${assignment.runId}`);
      const run = state.projection.runs.find((item) => item.id === runId);
      if (!run) throw fail('RUN_NOT_IN_MISSION', `run is not part of this mission: ${String(runId)}`);
      if (state.projection.assignments.some((item) => item.runId === runId)) throw fail('RUN_ALREADY_ATTACHED', `run is already assigned: ${runId}`);
      this.#append(missionId, 'assignment/run-attached', { assignmentId, runId, attachedAt: now() });
    });
    return this.getMission(missionId).assignments.find((item) => item.id === assignmentId);
  }

  /**
   * Open one metasynthetic inquiry under an existing overall mission. The
   * mission brief is the person's original purpose; every later model report
   * is an attributed, revisable interpretation rather than a replacement brief.
   */
  openInquiryCycle(missionId, {
    title, followsCycleId = null, sources = [], maxInquiries = null, acknowledgePriorDrift = false,
  } = {}) {
    const cycleId = newId('cyc');
    if (!Array.isArray(sources)) throw fail('INVALID_ARGUMENT', 'inquiry sources must be an array');
    if (typeof acknowledgePriorDrift !== 'boolean') throw fail('INVALID_ARGUMENT', 'acknowledgePriorDrift must be a boolean');
    if (maxInquiries !== null && (!Number.isSafeInteger(maxInquiries) || maxInquiries < 1 || maxInquiries > 4)) {
      throw fail('INVALID_ARGUMENT', 'maxInquiries must be an integer from 1 to 4 when recorded with an inquiry cycle');
    }
    // Source labels and observed paths are facts, not prose to normalize: a
    // legal trailing space is part of the path and must stay in the ledger.
    const entries = sources.map((source) => {
      if (!source || typeof source !== 'object') throw fail('INVALID_ARGUMENT', 'each inquiry source must be an object');
      const id = literalText(source.id, 'source.id', 200);
      const name = literalText(source.name, 'source.name', 500);
      const original = literalText(source.original, 'source.original', 4000);
      const snapshot = literalText(source.snapshot, 'source.snapshot', 4000);
      if (!path.isAbsolute(original) || !path.isAbsolute(snapshot)) throw fail('INVALID_ARGUMENT', 'source paths must be absolute observed paths');
      if (!/^[a-f0-9]{64}$/.test(source.sha256) || !Number.isSafeInteger(source.bytes) || source.bytes < 0) {
        throw fail('INVALID_ARGUMENT', 'each inquiry source needs observed sha256 and byte count');
      }
      return { id, name, original, snapshot, sha256: source.sha256, bytes: source.bytes };
    });
    if (new Set(entries.map((source) => source.id)).size !== entries.length) throw fail('DUPLICATE_SOURCE', 'inquiry source ids must be unique');
    if (new Set(entries.map((source) => source.snapshot.toLowerCase())).size !== entries.length) throw fail('DUPLICATE_SOURCE', 'inquiry snapshot paths must be unique');
    this.#transaction(() => {
      const state = this.#state(missionId);
      const existing = projectMeta(state.events, state.runs).cycles.filter((item) => item.goal === state.mission.brief);
      if (existing.some((item) => !item.decision)) throw fail('INQUIRY_ALREADY_OPEN', 'this mission already has an undecided inquiry cycle');
      let previous = null;
      if (existing.length > 0) {
        previous = existing.at(-1);
        if (followsCycleId !== null && followsCycleId !== previous.id) {
          throw fail('INQUIRY_CONTINUATION_MISMATCH', `a follow-up must follow the latest inquiry cycle: ${previous.id}`);
        }
        if (previous.decision.outcome !== 'continue') {
          throw fail('INQUIRY_PREVIOUS_NOT_CONTINUED', `the latest inquiry ended with ${previous.decision.outcome}; only an explicit continue can open another round`);
        }
        if (!previous.decision.selectedOption && !previous.decision.rationale?.trim()) {
          throw fail('INQUIRY_CONTINUATION_NEEDS_DIRECTION', 'an inquiry marked continue needs a selected synthesis option or a human-written reason before another round can start');
        }
      } else if (followsCycleId !== null) {
        throw fail('INQUIRY_NOT_FOUND', `cannot follow an unknown inquiry cycle: ${String(followsCycleId)}`);
      }
      if (acknowledgePriorDrift && !previous) {
        throw fail('INVALID_ARGUMENT', 'acknowledgePriorDrift only applies to a follow-up inquiry cycle');
      }
      const cleanTitle = optionalText(title, 'title', 500) ?? state.mission.title;
      if (entries.length > 0) {
        const root = path.join(state.mission.workspace, '.folio', missionId, 'inputs');
        const reserved = new Set(existing.flatMap((item) => item.sources.map((source) => source.snapshot.toLowerCase())));
        for (const source of entries) {
          const relative = path.relative(root, source.snapshot);
          if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
            throw fail('INVALID_SOURCE_SNAPSHOT', 'source snapshot must live under this mission\'s managed inputs directory');
          }
          if (reserved.has(source.snapshot.toLowerCase())) throw fail('DUPLICATE_SOURCE', 'a source snapshot cannot be registered twice');
          let current;
          try {
            current = digestFile(source.snapshot);
          } catch (error) {
            throw fail('SOURCE_UNREADABLE', `cannot read source snapshot ${source.id}: ${error.message}`);
          }
          if (current.bytes !== source.bytes || current.sha256 !== source.sha256) {
            throw fail('SOURCE_SNAPSHOT_CHANGED', `source snapshot does not match its recorded bytes: ${source.name}`);
          }
        }
      }
      const priorDrift = previous ? inquiryCycleDrift(previous) : [];
      if (priorDrift.length > 0 && !acknowledgePriorDrift) {
        throw fail('INQUIRY_PRIOR_DRIFT_ACK_REQUIRED', `the previous inquiry has ${priorDrift.length} changed or unreadable registered item(s); acknowledge them explicitly before starting another round`, {
          previousCycleId: previous.id, drift: priorDrift,
        });
      }
      this.#append(missionId, 'inquiry/cycle-opened', {
        cycleId, ordinal: existing.length + 1, goal: state.mission.brief,
        title: cleanTitle, createdAt: now(),
        followsCycleId: previous?.id ?? null,
        followsDecisionId: previous?.decision.decisionId ?? null,
        maxInquiries,
        ...(previous ? { acknowledgedPriorDrift: priorDrift } : {}),
      });
      // The cycle and its source registration share this transaction. A
      // failed digest check never leaves an open, empty cycle behind.
      if (entries.length > 0) this.#append(missionId, 'inquiry/sources-recorded', { cycleId, sources: entries, recordedAt: now() });
    });
    return this.getMission(missionId).meta.cycles.find((item) => item.id === cycleId);
  }

  planInquiryTask(missionId, { cycleId, kind, title, question, inquiryKey = null, deliverable = null, quantitative = false, dependsOn = [], order = null }) {
    if (!['framework', 'producer', 'verifier', 'synthesizer'].includes(kind)) throw fail('INVALID_ARGUMENT', 'unknown inquiry task kind');
    if (order !== null && (!Number.isSafeInteger(order) || order < 1)) throw fail('INVALID_ARGUMENT', 'order must be a positive integer when recorded with an inquiry task');
    title = requiredText(title, 'title', 500);
    question = requiredText(question, 'question', 12_000);
    inquiryKey = optionalText(inquiryKey, 'inquiryKey', 32);
    deliverable = optionalText(deliverable, 'deliverable', 4000);
    if (!Array.isArray(dependsOn)) throw fail('INVALID_ARGUMENT', 'dependsOn must be an array');
    const taskId = newId('itk');
    this.#transaction(() => {
      const state = this.#state(missionId);
      const cycle = projectMeta(state.events, state.runs).cycles.find((item) => item.id === cycleId);
      if (!cycle) throw fail('INQUIRY_NOT_FOUND', `unknown inquiry cycle: ${String(cycleId)}`);
      if (cycle.decision) throw fail('INQUIRY_DECIDED', 'cannot add work to an inquiry that already has a human decision');
      const ids = new Set(cycle.tasks.map((item) => item.taskId));
      if (dependsOn.some((id) => !ids.has(id))) throw fail('DEPENDENCY_NOT_FOUND', 'inquiry task dependency does not exist in this cycle');
      this.#append(missionId, 'inquiry/task-planned', {
        cycleId, taskId, kind, title, question, inquiryKey, deliverable,
        quantitative: Boolean(quantitative), dependsOn: [...new Set(dependsOn)], order, attempt: 1, createdAt: now(),
      });
    });
    return this.getMission(missionId).meta.cycles.find((item) => item.id === cycleId).tasks.find((item) => item.taskId === taskId);
  }

  /**
   * Explicitly claim one fresh attempt for the unresolved failed task of the
   * latest, blocked inquiry, and bind a run that was reserved but never
   * started. Validation, the new task and its run attachment share one
   * transaction. There is therefore no durable retry attempt without an
   * attached run to show that someone won it, and no second caller can claim
   * that failure. This records no inquiry decision and does not change its
   * goal, title, sources or frame.
   */
  retryInquiryTask(missionId, { cycleId, runId }) {
    runId = requiredText(runId, 'runId', 200);
    const taskId = newId('itk');
    this.#transaction(() => {
      const state = this.#state(missionId);
      const cycles = projectMeta(state.events, state.runs).cycles;
      const cycle = cycles.find((item) => item.id === cycleId);
      if (!cycle) throw fail('INQUIRY_NOT_FOUND', `unknown inquiry cycle: ${String(cycleId)}`);
      if (cycle.id !== cycles.at(-1).id) throw fail('INQUIRY_NOT_RETRYABLE', 'only the latest inquiry cycle can be retried');
      if (cycle.decision) throw fail('INQUIRY_ALREADY_DECIDED', 'a decided inquiry cannot be retried');
      if (cycle.status !== 'blocked') {
        throw fail('INQUIRY_NOT_RETRYABLE', `only a blocked inquiry can be retried; this cycle is ${cycle.status}`);
      }
      const failed = cycle.tasks.filter((task) => !task.supersededByTaskId
        && ['run_not_returned', 'report_rejected'].includes(task.state));
      if (failed.length !== 1) throw fail('INQUIRY_RETRY_AMBIGUOUS', `expected one unresolved failed task, found ${failed.length}`);
      const previous = failed[0];
      if (!Number.isSafeInteger(cycle.maxInquiries) || !Number.isSafeInteger(previous.order)) {
        throw fail('INQUIRY_RETRY_UNSUPPORTED', 'this cycle predates persisted run parameters and cannot be retried safely');
      }
      const reserved = state.runs.find((run) => run.id === runId && run.mission_id === missionId);
      if (!reserved) throw fail('RUN_NOT_IN_MISSION', `run is not part of this mission: ${String(runId)}`);
      if (reserved.status !== 'prepared') throw fail('INQUIRY_RETRY_RUN_NOT_RESERVED', 'a retry needs a newly reserved, not yet started run');
      if (cycles.some((entry) => entry.tasks.some((task) => task.runId === runId))) {
        throw fail('RUN_ALREADY_ATTACHED', `run is already assigned to inquiry work: ${runId}`);
      }
      this.#append(missionId, 'inquiry/task-planned', {
        cycleId, taskId, kind: previous.kind, title: previous.title, question: previous.question,
        inquiryKey: previous.inquiryKey, deliverable: previous.deliverable,
        quantitative: previous.quantitative, dependsOn: [...previous.dependsOn], order: previous.order,
        attempt: previous.attempt + 1, retryOfTaskId: previous.taskId, createdAt: now(),
      });
      this.#append(missionId, 'inquiry/run-attached', { cycleId, taskId, runId, attachedAt: now() });
    });
    return this.getMission(missionId).meta.cycles.find((item) => item.id === cycleId).tasks.find((item) => item.taskId === taskId);
  }

  /**
   * Operator-attested release of one unfinished current attempt. The old task
   * is not rewritten into a failure: a fresh attempt supersedes it, records
   * why the operator intervened, and is attached to a newly reserved run in
   * the same transaction. This does not stop or probe the old runner/session.
   * The caller must establish that the old work will not keep using this cycle.
   */
  recoverInquiryTask(missionId, { cycleId, taskId, runId, replacesRunId = null, reason }) {
    taskId = requiredText(taskId, 'taskId', 200);
    runId = requiredText(runId, 'runId', 200);
    reason = requiredText(reason, 'reason', 4000);
    const freshTaskId = newId('itk');
    this.#transaction(() => {
      const state = this.#state(missionId);
      const cycles = projectMeta(state.events, state.runs).cycles;
      const cycle = cycles.find((item) => item.id === cycleId);
      if (!cycle) throw fail('INQUIRY_NOT_FOUND', `unknown inquiry cycle: ${String(cycleId)}`);
      if (cycle.id !== cycles.at(-1).id) throw fail('INQUIRY_NOT_RECOVERABLE', 'only the latest inquiry cycle can be recovered');
      if (cycle.decision) throw fail('INQUIRY_ALREADY_DECIDED', 'a decided inquiry cannot be recovered');
      if (!['framing', 'frame_recorded', 'working', 'integrating'].includes(cycle.status)) {
        throw fail('INQUIRY_NOT_RECOVERABLE', `only an unfinished inquiry can be recovered; this cycle is ${cycle.status}`);
      }
      const previous = cycle.tasks.find((task) => task.taskId === taskId);
      if (!previous) throw fail('INQUIRY_TASK_NOT_FOUND', `unknown inquiry task: ${String(taskId)}`);
      if (previous.supersededByTaskId) {
        throw fail('INQUIRY_TASK_SUPERSEDED', `inquiry task was superseded by another attempt: ${previous.supersededByTaskId}`);
      }
      if (!['planned', 'running', 'awaiting_report'].includes(previous.state)) {
        throw fail('INQUIRY_TASK_NOT_UNFINISHED', `only a planned, running or awaiting-report task can be released; this task is ${previous.state}`);
      }
      const unfinished = cycle.tasks.filter((task) => !task.supersededByTaskId
        && ['planned', 'running', 'awaiting_report'].includes(task.state));
      if (unfinished.length !== 1 || unfinished[0].taskId !== previous.taskId) {
        throw fail('INQUIRY_RECOVERY_UNSUPPORTED', 'recovery requires the identified task to be the only current unfinished task');
      }
      if (previous.state === 'planned') {
        if (replacesRunId !== null) throw fail('INQUIRY_RECOVERY_RUN_MISMATCH', 'a planned task has no run to identify; omit --run');
      } else if (replacesRunId === null) {
        throw fail('INQUIRY_RECOVERY_RUN_REQUIRED', `this task is ${previous.state}; pass --run with its attached run id ${previous.runId}`);
      } else if (replacesRunId !== previous.runId) {
        throw fail('INQUIRY_RECOVERY_RUN_MISMATCH', `the attached run is ${previous.runId}, not ${String(replacesRunId)}`);
      }
      if (!Number.isSafeInteger(cycle.maxInquiries) || !Number.isSafeInteger(previous.order)) {
        throw fail('INQUIRY_RECOVERY_UNSUPPORTED', 'this cycle predates persisted run parameters and cannot be recovered safely');
      }
      const reserved = state.runs.find((run) => run.id === runId && run.mission_id === missionId);
      if (!reserved) throw fail('RUN_NOT_IN_MISSION', `run is not part of this mission: ${String(runId)}`);
      if (reserved.status !== 'prepared') throw fail('INQUIRY_RECOVERY_RUN_NOT_RESERVED', 'a recovery needs a newly reserved, not yet started run');
      if (cycles.some((entry) => entry.tasks.some((task) => task.runId === runId))) {
        throw fail('RUN_ALREADY_ATTACHED', `run is already assigned to inquiry work: ${runId}`);
      }
      this.#append(missionId, 'inquiry/task-planned', {
        cycleId, taskId: freshTaskId, kind: previous.kind, title: previous.title, question: previous.question,
        inquiryKey: previous.inquiryKey, deliverable: previous.deliverable,
        quantitative: previous.quantitative, dependsOn: [...previous.dependsOn], order: previous.order,
        attempt: previous.attempt + 1, recoveryOfTaskId: previous.taskId,
        recoveredFromRunId: previous.runId ?? null, recoveryReason: reason, createdAt: now(),
      });
      this.#append(missionId, 'inquiry/run-attached', { cycleId, taskId: freshTaskId, runId, attachedAt: now() });
    });
    return this.getMission(missionId).meta.cycles.find((item) => item.id === cycleId).tasks.find((item) => item.taskId === freshTaskId);
  }

  attachInquiryRun(missionId, { cycleId, taskId, runId }) {
    this.#transaction(() => {
      const state = this.#state(missionId);
      const cycle = projectMeta(state.events, state.runs).cycles.find((item) => item.id === cycleId);
      const task = cycle?.tasks.find((item) => item.taskId === taskId);
      if (!task) throw fail('INQUIRY_TASK_NOT_FOUND', `unknown inquiry task: ${String(taskId)}`);
      if (task.supersededByTaskId) throw fail('INQUIRY_TASK_SUPERSEDED', `inquiry task was superseded by another attempt: ${task.supersededByTaskId}`);
      if (task.runId) throw fail('INQUIRY_TASK_ALREADY_ATTACHED', `inquiry task already has a run: ${task.runId}`);
      if (!state.runs.some((run) => run.id === runId && run.mission_id === missionId)) {
        throw fail('RUN_NOT_IN_MISSION', `run is not part of this mission: ${String(runId)}`);
      }
      if (state.runs.some((run) => run.id === runId && projectMeta(state.events, state.runs).cycles.some((entry) => entry.tasks.some((item) => item.runId === runId)))) {
        throw fail('RUN_ALREADY_ATTACHED', `run is already assigned to inquiry work: ${runId}`);
      }
      this.#append(missionId, 'inquiry/run-attached', { cycleId, taskId, runId, attachedAt: now() });
    });
    return this.getMission(missionId).meta.cycles.find((item) => item.id === cycleId).tasks.find((item) => item.taskId === taskId);
  }

  recordInquiryReport(missionId, { cycleId, taskId, runId, report, artifact, reportKind, supportingFiles = [] }) {
    const expected = { framework: 'frame', producer: 'producer', verifier: 'verifier', synthesizer: 'synthesis' };
    if (!['frame', 'producer', 'verifier', 'synthesis'].includes(reportKind)) throw fail('INVALID_ARGUMENT', 'unknown inquiry report kind');
    if (!artifact || typeof artifact.path !== 'string' || !/^[a-f0-9]{64}$/.test(artifact.sha256) || !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0) {
      throw fail('INVALID_ARGUMENT', 'inquiry report needs an observed artifact path, sha256 and byte count');
    }
    if (!Array.isArray(supportingFiles) || supportingFiles.some((file) => !file || typeof file.path !== 'string' || typeof file.relative !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes < 0)) {
      throw fail('INVALID_ARGUMENT', 'supportingFiles must be observed workspace file snapshots');
    }
    const recordedArtifact = { ...artifact, ...retainedMetadata(artifact.retained, artifact, 'artifact') };
    const recordedSupportingFiles = supportingFiles.map((file) => ({
      path: file.path, relative: file.relative, sha256: file.sha256, bytes: file.bytes,
      ...retainedMetadata(file.retained, file, 'supportingFiles'),
    }));
    this.#transaction(() => {
      const state = this.#state(missionId);
      const cycle = projectMeta(state.events, state.runs).cycles.find((item) => item.id === cycleId);
      const task = cycle?.tasks.find((item) => item.taskId === taskId);
      if (!task) throw fail('INQUIRY_TASK_NOT_FOUND', `unknown inquiry task: ${String(taskId)}`);
      if (task.supersededByTaskId) throw fail('INQUIRY_TASK_SUPERSEDED', `inquiry task was superseded by another attempt: ${task.supersededByTaskId}`);
      if (expected[task.kind] !== reportKind) throw fail('INQUIRY_REPORT_MISMATCH', `a ${task.kind} task cannot record a ${reportKind} report`);
      if (task.runId !== runId) throw fail('INQUIRY_RUN_MISMATCH', 'report must come from the run attached to this task');
      if (task.report) throw fail('INQUIRY_REPORT_EXISTS', 'this task already has a recorded report');
      if (state.runs.find((run) => run.id === runId)?.status !== 'returned') throw fail('INQUIRY_RUN_NOT_RETURNED', 'only an officially returned run can hand in a report');
      if (reportKind === 'frame' && cycle.frame) throw fail('INQUIRY_FRAME_EXISTS', 'this cycle already has a frame');
      if (reportKind === 'synthesis' && cycle.synthesis) throw fail('INQUIRY_SYNTHESIS_EXISTS', 'this cycle already has a synthesis');
      if (reportKind === 'frame') report = validateFrame(report);
      else if (reportKind === 'producer') report = validateProducerReport(report, { quantitative: task.quantitative });
      else if (reportKind === 'verifier') report = validateVerifierReport(report);
      else report = validateSynthesisReport(report);
      this.#append(missionId, 'inquiry/report-recorded', {
        cycleId, taskId, runId, reportKind, report, artifact: recordedArtifact,
        supportingFiles: recordedSupportingFiles,
        recordedAt: now(),
      });
    });
    return this.getMission(missionId).meta.cycles.find((item) => item.id === cycleId).tasks.find((item) => item.taskId === taskId);
  }

  rejectInquiryReport(missionId, { cycleId, taskId, runId, failure }) {
    const code = optionalText(failure?.code, 'failure.code', 100) || 'INVALID_MODEL_REPORT';
    const message = requiredText(failure?.message, 'failure.message', 4000);
    runId = requiredText(runId, 'runId', 200);
    this.#transaction(() => {
      const state = this.#state(missionId);
      const cycle = projectMeta(state.events, state.runs).cycles.find((item) => item.id === cycleId);
      const task = cycle?.tasks.find((item) => item.taskId === taskId);
      if (!task || task.runId !== runId) throw fail('INQUIRY_RUN_MISMATCH', 'failure must belong to the attached inquiry run');
      if (task.supersededByTaskId) throw fail('INQUIRY_TASK_SUPERSEDED', `inquiry task was superseded by another attempt: ${task.supersededByTaskId}`);
      if (task.report) throw fail('INQUIRY_REPORT_EXISTS', 'a recorded report cannot also be rejected');
      this.#append(missionId, 'inquiry/report-rejected', { cycleId, taskId, runId, failure: { code, message }, at: now() });
    });
    return this.getMission(missionId).meta.cycles.find((item) => item.id === cycleId).tasks.find((item) => item.taskId === taskId);
  }

  recordInquiryDecision(missionId, { cycleId, outcome, rationale, selectedOption = null, acknowledgeDrift = false }) {
    if (!JUDGMENT_OUTCOMES.includes(outcome)) throw fail('INVALID_ARGUMENT', 'outcome must be continue, stop, reject or accept');
    if (typeof acknowledgeDrift !== 'boolean') throw fail('INVALID_ARGUMENT', 'acknowledgeDrift must be a boolean');
    rationale = optionalText(rationale, 'rationale', 20_000) ?? '';
    this.#transaction(() => {
      const state = this.#state(missionId);
      const cycle = projectMeta(state.events, state.runs).cycles.find((item) => item.id === cycleId);
      if (!cycle) throw fail('INQUIRY_NOT_FOUND', `unknown inquiry cycle: ${String(cycleId)}`);
      if (cycle.decision) throw fail('INQUIRY_ALREADY_DECIDED', 'this cycle already has a human decision');
      if (!cycle.synthesis) throw fail('INQUIRY_NOT_READY_FOR_HUMAN', 'the human decision is recorded after a returned synthesis');
      let chosen = null;
      if (selectedOption !== null && selectedOption !== undefined) {
        if (outcome !== 'continue') throw fail('INQUIRY_OPTION_REQUIRES_CONTINUATION', 'a synthesis option can only steer a human decision to continue');
        if (!Number.isSafeInteger(selectedOption) || selectedOption < 1 || selectedOption > cycle.synthesis.decision.options.length) {
          throw fail('INQUIRY_OPTION_INVALID', `selectedOption must be an integer from 1 to ${cycle.synthesis.decision.options.length}`);
        }
        const option = cycle.synthesis.decision.options[selectedOption - 1];
        chosen = { index: selectedOption, label: option.label, consequence: option.consequence };
      }
      if (outcome === 'continue' && !chosen && !rationale.trim()) {
        throw fail('INQUIRY_CONTINUATION_NEEDS_DIRECTION', 'continue needs a selected synthesis option or a human-written rationale; Folio will not invent the direction');
      }
      const drift = inquiryCycleDrift(cycle);
      if (drift.length > 0 && !acknowledgeDrift) {
        throw fail('INQUIRY_DRIFT_ACK_REQUIRED',
          `${drift.length} registered artifact or source observation${drift.length === 1 ? '' : 's'} changed or became unreadable in this cycle; inspect inquiry show, restore the exact bytes, or explicitly pass --acknowledge-drift to record that the drift was seen`,
          { drift });
      }
      const last = state.events.at(-1);
      this.#append(missionId, 'inquiry/decision-recorded', {
        cycleId, decisionId: newId('dsc'), outcome, rationale, createdAt: now(),
        selectedOption: chosen, acknowledgedDrift: drift,
        actor: { kind: 'local_user_record', authentication: 'none' },
        evidenceCutoffSeq: last?.seq ?? -1, evidenceHeadHash: last?.hash ?? GENESIS_HASH,
      });
    });
    return this.getMission(missionId).meta.cycles.find((item) => item.id === cycleId).decision;
  }

  inspectEvidence(missionId) {
    return this.getMission(missionId).artifactInspection;
  }

  getMission(missionId) {
    const state = this.#state(missionId);
    const artifactInspection = state.projection.evidence
      .filter((item) => item.active && item.snapshotCheck)
      .map((item) => ({ evidenceId: item.id, path: item.source.path, ...item.snapshotCheck }));
    const meta = projectMeta(state.events, state.runs);
    const inspections = meta.cycles.map((cycle) => inspectInquiryCycle(cycle));
    const inquiryArtifacts = inspections.flatMap((inspection) => inspection.artifacts);
    const inquirySources = inspections.flatMap((inspection) => inspection.sources);
    const inquiryRetainedFiles = inspectRetainedFiles(meta.cycles);
    return {
      ...state.projection,
      meta, inquiryArtifacts, inquirySources, inquiryRetainedFiles,
      ledger: { events: state.events.length, headHash: state.events.at(-1)?.hash ?? GENESIS_HASH, integrity: this.verify(missionId) },
      artifactInspection,
    };
  }

  listMissions() {
    return this.db.prepare('SELECT id, title, created_at FROM missions ORDER BY created_at DESC, id').all().map((row) => {
      const mission = this.getMission(row.id);
      return {
        id: row.id, title: row.title, createdAt: row.created_at, status: mission.missionStatus,
        criteria: mission.criteria.length, hypotheses: mission.hypotheses.length,
        evidence: mission.evidence.filter((item) => item.active).length, runs: mission.runs.length,
        links: mission.links.filter((item) => item.active).length,
        assignments: mission.assignments.length, ledgerEvents: mission.ledger.events,
        integrityOk: mission.ledger.integrity.ok,
      };
    });
  }
}
