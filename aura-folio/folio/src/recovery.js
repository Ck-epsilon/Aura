const MAX_SEQ = 1_000_000;

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function validateEvent(event, source, index) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    throw fail('INVALID_CANDIDATE', `${source}[${index}] must be an event object`);
  }
  if (!Number.isSafeInteger(event.seq) || event.seq < 0 || event.seq > MAX_SEQ) {
    throw fail('INVALID_CANDIDATE', `${source}[${index}].seq must be a non-negative integer`);
  }
  if (typeof event.type !== 'string' || !event.type) throw fail('INVALID_CANDIDATE', `${source}[${index}].type is required`);
  if (typeof event.time !== 'number' || !Number.isFinite(event.time)) throw fail('INVALID_CANDIDATE', `${source}[${index}].time must be a finite number`);
  if (event.data !== undefined && (event.data === null || typeof event.data !== 'object' || Array.isArray(event.data))) {
    throw fail('INVALID_CANDIDATE', `${source}[${index}].data must be an object when present`);
  }
}

function continuity(events, lastSeq) {
  const seqs = new Set(events.map((event) => event.seq));
  const missing = [];
  for (let seq = 0; seq <= lastSeq; seq += 1) if (!seqs.has(seq)) missing.push(seq);
  return { continuous: missing.length === 0, missing };
}

function terminalOf(events) {
  let terminal = null;
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    if (event.type === 'turn/end') terminal = { seq: event.seq, reason: event.data?.reason ?? null };
  }
  return terminal;
}

function proposedStatus(events, continuous) {
  if (!continuous) return 'unknown';
  const terminal = terminalOf(events);
  if (!terminal) return 'unknown';
  return terminal.reason?.kind === 'completed' ? 'returned' : 'ended_other';
}

/**
 * Compare an explicitly supplied candidate observation with Folio's mirror.
 * This is a read-only plan, not an official-session importer. Candidate
 * provenance and permission to apply it belong to a real DSH adapter.
 */
export function planReconciliation({ run, candidate, label = null }) {
  if (!run || typeof run !== 'object') throw fail('INVALID_ARGUMENT', 'run is required');
  if (typeof run.session_id !== 'string' || !run.session_id) throw fail('INVALID_ARGUMENT', 'run.session_id is required');
  if (!Array.isArray(run.receipts)) throw fail('INVALID_ARGUMENT', 'run.receipts is required; load the run with includeReceipts');
  if (!candidate || typeof candidate !== 'object' || !Array.isArray(candidate.events)) {
    throw fail('INVALID_CANDIDATE', 'candidate must have a sessionId and an events array');
  }
  if (typeof candidate.sessionId !== 'string' || !candidate.sessionId) throw fail('INVALID_CANDIDATE', 'candidate.sessionId is required');
  for (let index = 0; index < run.receipts.length; index += 1) validateEvent(run.receipts[index], 'mirror', index);
  for (let index = 0; index < candidate.events.length; index += 1) validateEvent(candidate.events[index], 'candidate.events', index);
  const currentEvents = [...run.receipts].sort((left, right) => left.seq - right.seq);
  const candidateEvents = [...candidate.events].sort((left, right) => left.seq - right.seq);
  const currentLast = currentEvents.at(-1)?.seq ?? -1;
  const currentContinuity = continuity(currentEvents, currentLast);
  const conflicts = [];
  if (candidate.sessionId !== run.session_id) conflicts.push({ code: 'SESSION_MISMATCH', expected: run.session_id, actual: candidate.sessionId });
  const merged = new Map(currentEvents.map((event) => [event.seq, event]));
  for (const event of candidateEvents) {
    if (!merged.has(event.seq)) {
      merged.set(event.seq, event);
      continue;
    }
    if (canonical(merged.get(event.seq)) !== canonical(event)) {
      conflicts.push({ code: 'SEQ_CONFLICT', seq: event.seq, message: 'candidate reuses an existing seq with different content' });
    }
  }
  const duplicateSeqCount = candidateEvents.length - new Set(candidateEvents.map((event) => event.seq)).size;
  const unionEvents = [...merged.values()].sort((left, right) => left.seq - right.seq);
  const unionLast = unionEvents.at(-1)?.seq ?? -1;
  const unionContinuity = continuity(unionEvents, unionLast);
  const proposed = conflicts.length > 0 ? null : proposedStatus(unionEvents, unionContinuity.continuous);
  const added = unionEvents.filter((event) => !currentEvents.some((current) => current.seq === event.seq));
  const currentBySeq = new Map(currentEvents.map((event) => [event.seq, event]));
  const overlapping = candidateEvents.filter((event) => currentBySeq.has(event.seq));
  const overlapCompared = overlapping.length;
  const overlapMatched = overlapping.filter((event) => canonical(currentBySeq.get(event.seq)) === canonical(event)).length;
  let action;
  if (conflicts.length > 0) action = 'conflict_no_proposal';
  else if (proposed === run.status) action = added.length > 0 || currentContinuity.missing.length > unionContinuity.missing.length
    ? 'would_expand_observation' : 'no_change';
  else if (proposed === 'unknown') action = 'still_unresolved';
  else action = 'would_propose_status';
  return {
    kind: 'reconciliation_candidate_plan',
    applied: false,
    authoritative: false,
    label,
    sessionId: run.session_id,
    current: {
      status: run.status, receiptCount: currentEvents.length, lastSeq: currentLast === -1 ? null : currentLast,
      continuous: currentContinuity.continuous, missing: currentContinuity.missing,
    },
    candidate: {
      sessionId: candidate.sessionId, eventCount: candidateEvents.length,
      duplicateSeqCount, overlapCompared, overlapMatched, addedSeqs: added.map((event) => event.seq),
    },
    union: {
      receiptCount: unionEvents.length, lastSeq: unionLast === -1 ? null : unionLast,
      continuous: unionContinuity.continuous, missing: unionContinuity.missing,
      terminal: terminalOf(unionEvents),
    },
    conflicts,
    action,
    proposedStatus: action === 'no_change' || conflicts.length > 0 ? null : proposed,
    explanation: conflicts.length > 0
      ? '候选与已保存回执或会话身份冲突；不得据此变更运行。'
      : action === 'still_unresolved'
        ? '候选并集仍不足以确定官方终态；运行保持原样。'
        : action === 'would_propose_status'
          ? '仅预览：若经权威 DSH 会话来源核实，可提出该状态建议；本计划不会写入或改变运行。'
          : action === 'would_expand_observation'
            ? '候选可补充观察但不能改变当前终态；只有权威适配器可采纳。'
            : '无需变更；此计划不会写入。',
  };
}
