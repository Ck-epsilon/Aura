import { loadConfig, runtimeHome, databaseFile } from './config.js';
import { OfficialDshClient, loadSdkProtocol } from './sdk-client.js';
import { FolioStore, errorRecord } from './store.js';
import { isValidTimerBudget, MAX_TIMER_MS } from './timer-budget.js';

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function safeProgress(callback, update) {
  try {
    callback?.(update);
  } catch {
    // Presentation cannot change whether an official execution was accepted.
  }
}

/**
 * Send one outer mission brief to one real, isolated official DSH SDK session.
 * The status "returned" means only that the official run delivered a result.
 * It never means the task was accepted, verified, or economically settled.
 */
export async function runMission({
  home, title, brief, missionId, onRunReserved, timeoutMs = 300000,
  onProgress, signal, spawnProcess, _protocol,
}) {
  if (!title?.trim() || !brief?.trim()) throw codedError('INVALID_ARGUMENT', '--title and --brief are required');
  if (!isValidTimerBudget(timeoutMs)) {
    throw codedError('INVALID_ARGUMENT', `timeoutMs must be an integer from 1 to ${MAX_TIMER_MS}`);
  }
  if (signal?.aborted) throw codedError('ABORTED_BEFORE_RUN', 'run was cancelled before an official request was sent');
  const config = loadConfig(home);
  // _protocol is a test seam for adapter failure paths. Normal entry points
  // always load the installed official transport above and never supply it.
  const protocol = _protocol ?? await loadSdkProtocol(config.dshInstall);
  const store = new FolioStore(databaseFile(home));
  let created;
  if (missionId === undefined) {
    created = store.createRun({
      title,
      brief,
      workspace: config.workspace,
      provider: config.provider,
      model: config.model,
    });
  } else {
    if (!store.db.prepare('SELECT id FROM missions WHERE id = ?').get(missionId)) {
      throw codedError('MISSION_NOT_FOUND', `unknown mission: ${String(missionId)}`);
    }
    created = store.createRunForMission(missionId, { provider: config.provider, model: config.model });
  }
  const runId = created.id;
  let client = null;
  let promptAttempted = false;

  const classify = (current) => {
    const projection = current.projection;
    if (!projection.receipts.continuous) {
      store.transition(runId, 'unknown', {
        code: 'RECEIPT_GAP',
        message: 'official event stream has missing sequence numbers',
        missing: projection.receipts.missing,
      });
      return 'unknown';
    }
    const reason = projection.turnEnd?.reason?.kind;
    if (reason === 'completed') {
      store.transition(runId, 'returned', { reason: projection.turnEnd.reason });
      return 'returned';
    }
    if (reason) {
      store.transition(runId, 'ended_other', { reason: projection.turnEnd.reason });
      return 'ended_other';
    }
    store.transition(runId, 'unknown', {
      code: 'NO_OFFICIAL_TERMINAL',
      message: 'session/wait returned without a turn/end receipt',
    });
    return 'unknown';
  };

  try {
    // An outer orchestrator may attach the reserved run to a durable task
    // before any official request is sent. A failure here must not start it.
    onRunReserved?.(created);
    client = new OfficialDshClient({
      config,
      home,
      runtimeHome: runtimeHome(home),
      protocol,
      spawnProcess,
      onNotification(method, params) {
        if (params?.sessionId !== created.sessionId) return;
        if (method === 'session.status') {
          safeProgress(onProgress, { kind: 'status', status: params.status });
          return;
        }
        if (method === 'session.event') {
          const appended = store.appendReceipt(runId, params.event);
          safeProgress(onProgress, {
            kind: 'event',
            type: params.event.type,
            seq: params.event.seq,
            duplicate: appended.duplicate,
            data: params.event.data,
          });
        }
      },
    });
    // Initialization is part of this run's caller-owned budget. In particular,
    // a fresh runtime may need to prepare its profile before the handshake.
    const initialized = await client.start({ timeoutMs, signal });
    store.markStarted(runId, initialized.serverInfo);
    safeProgress(onProgress, { kind: 'state', status: 'started', runId, sessionId: created.sessionId });
    if (signal?.aborted) throw codedError('ABORTED_BEFORE_PROMPT', 'run was cancelled before the prompt was sent');

    promptAttempted = true;
    let queued;
    try {
      queued = await client.prompt(created.sessionId, brief.trim());
    } catch (error) {
      // The request may have reached the official runtime even though its reply
      // was lost. Never translate this ambiguity into a failed-to-start claim.
      throw error;
    }
    if (typeof queued?.messageId !== 'string' || !queued.messageId) {
      throw codedError('PROMPT_RECEIPT_INVALID', 'official session/prompt did not return a messageId');
    }
    store.markEnqueued(runId, queued.messageId);
    safeProgress(onProgress, { kind: 'state', status: 'enqueued', messageId: queued.messageId });

    await client.wait(created.sessionId, signal);
    if (client.notificationError) throw client.notificationError;
    classify(store.getRun(runId));
  } catch (error) {
    const failure = errorRecord(error);
    const current = store.getRun(runId);
    if (!promptAttempted) {
      store.transition(runId, 'failed_to_start', failure);
    } else if (current.status === 'enqueued' && !client?.notificationError) {
      const projection = current.projection;
      const terminal = projection.turnEnd?.reason?.kind;
      const continuous = projection.receipts.continuous;
      if (terminal === 'completed' && continuous) {
        // A timeout or broken shutdown cannot erase an already received
        // official terminal receipt. It still does not mean accepted.
        store.transition(runId, 'returned', { reason: projection.turnEnd.reason, transportEndedEarly: true });
      } else if (terminal && continuous) {
        store.transition(runId, 'ended_other', { reason: projection.turnEnd.reason, transportEndedEarly: true });
      } else if (!TERMINAL_STATUSES.has(current.status)) {
        store.transition(runId, 'unknown', failure);
      }
    } else if (!TERMINAL_STATUSES.has(current.status)) {
      store.transition(runId, 'unknown', failure);
    }
    safeProgress(onProgress, { kind: 'state', status: store.getRun(runId).status, runId });
  } finally {
    if (client) {
      try {
        await client.close();
      } catch (error) {
        safeProgress(onProgress, { kind: 'warning', message: `official runtime cleanup: ${errorRecord(error).message}` });
      }
    }
    store.close();
  }
  // Reopen to read the durable outcome, not a process-local success variable.
  const verificationStore = new FolioStore(databaseFile(home));
  try {
    const finalRun = verificationStore.getRun(runId);
    safeProgress(onProgress, { kind: 'final', status: finalRun.status, runId });
    return finalRun;
  } finally {
    verificationStore.close();
  }
}

const TERMINAL_STATUSES = new Set(['returned', 'ended_other', 'unknown', 'failed_to_start']);
