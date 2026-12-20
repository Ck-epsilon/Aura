/**
 * The small, explicit language in which DSH roles hand work back to Folio.
 *
 * Nothing here decides whether a role's claims are true. Validation establishes
 * only that a report has the agreed shape; provenance and observations stay in
 * the outer ledger. The schemas deliberately describe work, not UI copy.
 */

function invalid(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function text(value, label, max = 12_000) {
  if (typeof value !== 'string' || !value.trim()) throw invalid('MODEL_REPORT_INVALID', `${label} must be a non-empty string`);
  const cleaned = value.trim();
  if (cleaned.length > max) throw invalid('MODEL_REPORT_INVALID', `${label} is too long`);
  return cleaned;
}

function optionalText(value, label, max = 12_000) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw invalid('MODEL_REPORT_INVALID', `${label} must be a string`);
  if (value.length > max) throw invalid('MODEL_REPORT_INVALID', `${label} is too long`);
  return value.trim();
}

function list(value, label, { min = 0, max = 12, itemMax = 4000 } = {}) {
  if (!Array.isArray(value)) throw invalid('MODEL_REPORT_INVALID', `${label} must be an array`);
  if (value.length < min || value.length > max) throw invalid('MODEL_REPORT_INVALID', `${label} must have ${min}–${max} items`);
  return value.map((item, index) => text(item, `${label}[${index}]`, itemMax));
}

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('MODEL_REPORT_INVALID', `${label} must be an object`);
  return value;
}

export function extractJsonObject(raw) {
  if (typeof raw !== 'string' || raw.length > 200_000) throw invalid('MODEL_OUTPUT_INVALID', 'model output is absent or too long');
  const stripped = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  let start = -1;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < stripped.length; index += 1) {
    const char = stripped[index];
    if (start < 0) {
      if (char === '{') {
        start = index;
        depth = 1;
      }
      continue;
    }
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return object(JSON.parse(stripped.slice(start, index + 1)), 'report');
        } catch (error) {
          throw invalid('MODEL_OUTPUT_INVALID', `model output is not valid JSON: ${error.message}`);
        }
      }
    }
  }
  throw invalid('MODEL_OUTPUT_INVALID', 'model output does not contain a complete JSON object');
}

export function validateFrame(value, { maxInquiries = 4 } = {}) {
  if (!Number.isSafeInteger(maxInquiries) || maxInquiries < 1 || maxInquiries > 4) {
    throw invalid('INVALID_ARGUMENT', 'maxInquiries must be an integer from 1 to 4');
  }
  const raw = object(value, 'frame');
  const boundary = object(raw.boundary, 'frame.boundary');
  const inquiries = raw.inquiries;
  if (!Array.isArray(inquiries) || inquiries.length < 1 || inquiries.length > maxInquiries) {
    throw invalid('MODEL_REPORT_INVALID', `frame.inquiries must have 1–${maxInquiries} items for this run's inquiry budget`);
  }
  const cleanInquiries = inquiries.map((item, index) => {
    const entry = object(item, `frame.inquiries[${index}]`);
    if (!['quantitative', 'qualitative'].includes(entry.kind)) {
      throw invalid('MODEL_REPORT_INVALID', `frame.inquiries[${index}].kind must be quantitative or qualitative`);
    }
    return {
      key: `q${index + 1}`,
      kind: entry.kind,
      title: text(entry.title, `frame.inquiries[${index}].title`, 500),
      question: text(entry.question, `frame.inquiries[${index}].question`, 4000),
      deliverable: text(entry.deliverable, `frame.inquiries[${index}].deliverable`, 2000),
    };
  });
  if (!cleanInquiries.some((item) => item.kind === 'quantitative')) {
    throw invalid('MODEL_REPORT_INVALID', 'the frame must turn at least one key judgement into a quantitative inquiry');
  }
  return {
    restatement: text(raw.restatement, 'frame.restatement', 4000),
    boundary: {
      inside: list(boundary.inside, 'frame.boundary.inside', { min: 1 }),
      outside: list(boundary.outside, 'frame.boundary.outside', { min: 1 }),
      interfaces: list(boundary.interfaces, 'frame.boundary.interfaces', { min: 1 }),
    },
    aims: list(raw.aims, 'frame.aims', { min: 1 }),
    tensions: list(raw.tensions, 'frame.tensions', { min: 1 }),
    variables: (() => {
      if (!Array.isArray(raw.variables) || raw.variables.length < 2 || raw.variables.length > 12) {
        throw invalid('MODEL_REPORT_INVALID', 'frame.variables must have 2–12 items');
      }
      return raw.variables.map((item, index) => {
        const entry = object(item, `frame.variables[${index}]`);
        return {
          name: text(entry.name, `frame.variables[${index}].name`, 500),
          definition: text(entry.definition, `frame.variables[${index}].definition`, 2000),
          measure: text(entry.measure, `frame.variables[${index}].measure`, 2000),
          scale: text(entry.scale, `frame.variables[${index}].scale`, 1000),
        };
      });
    })(),
    hypotheses: list(raw.hypotheses, 'frame.hypotheses', { min: 1 }),
    unknowns: list(raw.unknowns, 'frame.unknowns', { min: 1 }),
    inquiries: cleanInquiries,
  };
}

export function validateProducerReport(value, { quantitative = false } = {}) {
  const raw = object(value, 'producer report');
  const measurements = raw.measurements ?? [];
  if (!Array.isArray(measurements) || measurements.length > 12) {
    throw invalid('MODEL_REPORT_INVALID', 'measurements must be an array of at most 12 items');
  }
  const cleanMeasurements = measurements.map((item, index) => {
    const entry = object(item, `measurements[${index}]`);
    if (!['measured', 'derived', 'assumed'].includes(entry.basis)) {
      throw invalid('MODEL_REPORT_INVALID', `measurements[${index}].basis must distinguish measured observation, derived calculation or assumed estimate`);
    }
    return {
      name: text(entry.name, `measurements[${index}].name`, 500),
      estimate: text(entry.estimate, `measurements[${index}].estimate`, 500),
      unit: optionalText(entry.unit, `measurements[${index}].unit`, 200),
      basis: entry.basis,
      derivation: text(entry.derivation, `measurements[${index}].derivation`, 4000),
      source: text(entry.source, `measurements[${index}].source`, 2000),
    };
  });
  const limitations = list(raw.limitations ?? [], 'limitations', { max: 12 });
  if (quantitative && cleanMeasurements.length === 0 && limitations.length === 0) {
    throw invalid('MODEL_REPORT_INVALID', 'a quantitative inquiry with no measurement must state why the work could not produce one');
  }
  return {
    answer: text(raw.answer, 'answer'),
    method: list(raw.method, 'method', { min: 1 }),
    findings: list(raw.findings, 'findings', { min: 1 }),
    measurements: cleanMeasurements,
    limitations,
    files: list(raw.files ?? [], 'files', { max: 30, itemMax: 1000 }),
  };
}

export function validateVerifierReport(value, { requireArtifact = false } = {}) {
  const raw = object(value, 'verifier report');
  if (!Array.isArray(raw.checks) || raw.checks.length < 1 || raw.checks.length > 20) {
    throw invalid('MODEL_REPORT_INVALID', 'checks must have 1–20 items');
  }
  const files = list(raw.files ?? [], 'files', { max: 30, itemMax: 1000 });
  if (requireArtifact && files.length === 0) {
    throw invalid('MODEL_REPORT_INVALID', 'a verifier report must list at least one check artifact it wrote');
  }
  return {
    checks: raw.checks.map((item, index) => {
      const entry = object(item, `checks[${index}]`);
      if (!['supports', 'refutes', 'inconclusive'].includes(entry.judgment)) {
        throw invalid('MODEL_REPORT_INVALID', `checks[${index}].judgment must be supports, refutes or inconclusive`);
      }
      return {
        claim: text(entry.claim, `checks[${index}].claim`, 4000),
        method: text(entry.method, `checks[${index}].method`, 4000),
        observed: text(entry.observed, `checks[${index}].observed`, 6000),
        judgment: entry.judgment,
      };
    }),
    notChecked: list(raw.notChecked ?? [], 'notChecked', { max: 12 }),
    files,
  };
}

export function validateSynthesisReport(value) {
  const raw = object(value, 'synthesis report');
  const nextStep = object(raw.nextStep, 'nextStep');
  const decision = object(raw.decision, 'decision');
  const options = decision.options;
  if (!Array.isArray(options) || options.length < 2 || options.length > 5) {
    throw invalid('MODEL_REPORT_INVALID', 'decision.options must have 2–5 items');
  }
  return {
    changes: list(raw.changes, 'changes', { min: 1 }),
    agreements: list(raw.agreements ?? [], 'agreements', { max: 12 }),
    conflicts: list(raw.conflicts ?? [], 'conflicts', { max: 12 }),
    unresolved: list(raw.unresolved, 'unresolved', { min: 1 }),
    nextStep: {
      question: text(nextStep.question, 'nextStep.question', 4000),
      why: text(nextStep.why, 'nextStep.why', 4000),
      action: text(nextStep.action, 'nextStep.action', 4000),
    },
    decision: {
      question: text(decision.question, 'decision.question', 2000),
      options: options.map((item, index) => {
        const entry = object(item, `decision.options[${index}]`);
        return {
          label: text(entry.label, `decision.options[${index}].label`, 1000),
          consequence: text(entry.consequence, `decision.options[${index}].consequence`, 3000),
        };
      }),
    },
  };
}

/**
 * Reconstruct the human-facing state of all overall-inquiry cycles from the
 * append-only outer events. Execution status always comes from the official
 * run projection; a plan or a model's final prose never fills it in.
 */
export function projectMeta(events, runs = []) {
  const runById = new Map(runs.map((run) => [run.id, run]));
  const cycles = new Map();
  const cycleFor = (id) => cycles.get(id);
  for (const event of events) {
    const data = event.data ?? {};
    if (event.kind === 'inquiry/cycle-opened') {
      cycles.set(data.cycleId, {
        id: data.cycleId, ordinal: data.ordinal, goal: data.goal, title: data.title,
        followsCycleId: data.followsCycleId ?? null, followsDecisionId: data.followsDecisionId ?? null,
        maxInquiries: data.maxInquiries ?? null,
        acknowledgedPriorDrift: Array.isArray(data.acknowledgedPriorDrift) ? [...data.acknowledgedPriorDrift] : [],
        createdAt: data.createdAt, sources: [], tasks: [], frame: null, synthesis: null,
        decision: null, status: 'framing',
      });
      continue;
    }
    const cycle = cycleFor(data.cycleId);
    if (!cycle) continue;
    if (event.kind === 'inquiry/sources-recorded') {
      cycle.sources = Array.isArray(data.sources) ? [...data.sources] : [];
    } else if (event.kind === 'inquiry/task-planned') {
      cycle.tasks.push({ ...data, attachedAt: null, run: null, report: null, rejection: null });
    } else if (event.kind === 'inquiry/run-attached') {
      const task = cycle.tasks.find((item) => item.taskId === data.taskId);
      if (task) {
        task.runId = data.runId;
        task.attachedAt = data.attachedAt;
        const run = runById.get(data.runId);
        task.run = run ? {
          id: run.id, status: run.status, sessionId: run.session_id, messageId: run.message_id,
          receipts: run.projection?.receipts ?? null, toolCalls: run.projection?.toolCalls ?? 0,
          toolResults: run.projection?.toolResults ?? 0, toolFailures: run.projection?.toolFailures ?? 0,
        } : null;
      }
    } else if (event.kind === 'inquiry/report-recorded') {
      const task = cycle.tasks.find((item) => item.taskId === data.taskId);
      if (task) {
        task.report = {
          ...data.report,
          ...(data.reportKind === 'verifier' ? { files: Array.isArray(data.report.files) ? data.report.files : [] } : {}),
          artifact: data.artifact,
          supportingFiles: data.supportingFiles ?? [], recordedAt: data.recordedAt,
        };
        if (data.reportKind === 'frame') cycle.frame = task.report;
        if (data.reportKind === 'synthesis') cycle.synthesis = task.report;
      }
    } else if (event.kind === 'inquiry/report-rejected') {
      const task = cycle.tasks.find((item) => item.taskId === data.taskId);
      if (task) task.rejection = { failure: data.failure, at: data.at };
    } else if (event.kind === 'inquiry/decision-recorded') {
      cycle.decision = { ...data };
    }
  }
  for (const cycle of cycles.values()) {
    for (const task of cycle.tasks) {
      const previousTaskId = task.retryOfTaskId ?? task.recoveryOfTaskId;
      if (!previousTaskId) continue;
      const previous = cycle.tasks.find((item) => item.taskId === previousTaskId);
      if (previous) {
        previous.supersededByTaskId = task.taskId;
        previous.supersededAt = task.createdAt;
      }
    }
    for (const task of cycle.tasks) {
      task.attempt = Number.isSafeInteger(task.attempt) && task.attempt >= 1 ? task.attempt : 1;
      if (!task.runId) task.state = 'planned';
      else if (['prepared', 'started', 'enqueued', 'running', 'starting', 'queued'].includes(task.run?.status)) task.state = 'running';
      else if (task.run?.status !== 'returned') task.state = 'run_not_returned';
      else if (task.report) task.state = 'reported';
      else if (task.rejection) task.state = 'report_rejected';
      else task.state = 'awaiting_report';
    }
    const currentTasks = cycle.tasks.filter((task) => !task.supersededByTaskId);
    if (cycle.decision) cycle.status = 'decided';
    else if (cycle.synthesis) cycle.status = 'awaiting_human';
    else if (currentTasks.some((task) => ['run_not_returned', 'report_rejected'].includes(task.state))) cycle.status = 'blocked';
    else if (cycle.tasks.some((task) => task.kind === 'synthesizer')) cycle.status = 'integrating';
    else if (cycle.frame && cycle.tasks.some((task) => task.kind === 'producer')) cycle.status = 'working';
    else if (cycle.frame) cycle.status = 'frame_recorded';
    else cycle.status = 'framing';
  }
  return { cycles: [...cycles.values()] };
}
