import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { validateDshInstall, VERIFIED_DSH_VERSION } from './config.js';
import { errorRecord } from './store.js';
import { isValidTimerBudget, MAX_TIMER_MS } from './timer-budget.js';

export async function loadSdkProtocol(dshInstall) {
  const install = validateDshInstall(dshInstall);
  const requireFromDsh = createRequire(path.join(install.dir, 'package.json'));
  let entry;
  try {
    entry = requireFromDsh.resolve('@deepseek-ai/dsh-sdk-protocol');
  } catch (cause) {
    const error = new Error('the installed DSH does not expose @deepseek-ai/dsh-sdk-protocol');
    error.code = 'SDK_PROTOCOL_UNAVAILABLE';
    error.cause = cause;
    throw error;
  }
  const protocol = await import(pathToFileURL(entry).href);
  if (typeof protocol.JsonRpcLineTransport !== 'function') {
    const error = new Error('the official SDK protocol entry has no JsonRpcLineTransport');
    error.code = 'SDK_PROTOCOL_UNAVAILABLE';
    throw error;
  }
  return protocol;
}

function waitForExit(child, milliseconds) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const finish = (yes) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      resolve(yes);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), milliseconds);
    timer.unref?.();
    child.once('exit', onExit);
  });
}

/**
 * One out-of-process official DSH SDK runtime. This class only uses the
 * package's SDK protocol; it never reads or writes DSH's private session files
 * and owns no agent loop, tools, policies, or conversation state.
 */
export class OfficialDshClient {
  constructor({ config, home, runtimeHome, protocol, onNotification, onStatus, spawnProcess = spawn }) {
    this.config = config;
    this.home = home;
    this.runtimeHome = runtimeHome;
    this.protocol = protocol;
    this.onNotification = onNotification;
    this.onStatus = onStatus;
    this.spawnProcess = spawnProcess;
    this.child = null;
    this.transport = null;
    this.serverInfo = null;
    this.notificationError = null;
    this.stderrTail = '';
  }

  /**
   * Start the official runtime and perform its initialize handshake. Callers
   * that own a run budget pass it in: a cold runtime start is part of that
   * run, not a separate fixed thirty-second allowance. The supplied timeout
   * must fit Node's timer range before a child is spawned. The fallback
   * preserves the original bound for direct SDK users that do not supply a budget.
   */
  start({ timeoutMs = 30000, signal } = {}) {
    if (this.child) throw new Error('official DSH client already started');
    if (!isValidTimerBudget(timeoutMs)) {
      throw new Error(`start timeoutMs must be an integer from 1 to ${MAX_TIMER_MS}`);
    }
    validateDshInstall(this.config.dshInstall);
    mkdirSync(this.runtimeHome, { recursive: true });
    const env = { ...process.env, DSH_HOME: this.runtimeHome, DSH_PERMISSION_MODE: this.config.permissionMode };
    // DSH_PROFILE/DSH_INSTALL_DIR were launcher conventions for a long-lived
    // product process. This child is explicitly the official SDK profile.
    delete env.DSH_PROFILE;
    delete env.DSH_INSTALL_DIR;
    const bin = path.join(this.config.dshInstall, 'lib', 'bin.js');
    const args = [bin, '--profile', this.config.profile];
    for (const patch of this.config.patches) args.push('--patch', patch);
    this.child = this.spawnProcess(process.execPath, args, {
      cwd: this.config.workspace,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.exitInfo = new Promise((resolve) => {
      this.child.once('exit', (code, signal) => resolve({ code, signal }));
      this.child.once('error', (error) => {
        this.spawnError = error;
        resolve({ code: null, signal: null, error: errorRecord(error) });
      });
    });
    this.child.stderr.on('data', (chunk) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-8192);
    });
    this.stderrTail = '';
    this.transport = new this.protocol.JsonRpcLineTransport(this.child.stdout, this.child.stdin);
    this.transport.onNotification((method, params) => {
      try {
        if (method === 'session.event' || method === 'session.status') {
          this.onNotification?.(method, params);
        }
      } catch (error) {
        this.notificationError ??= error;
      }
    });
    this.transport.onRequest(async (method) => {
      // This walking skeleton is non-interactive. It never invents consent for
      // a tool operation or an answer to a question: pending requests cancel.
      if (method === 'approval/request') return { outcome: 'cancelled' };
      if (method === 'user-question/ask') return { cancelled: true };
      const error = new Error(`unsupported official SDK host request: ${method}`);
      error.code = 'SDK_HOST_REQUEST_UNSUPPORTED';
      throw error;
    });
    this.transport.start();
    const startupTimeout = AbortSignal.timeout(timeoutMs);
    return this.#initialize(signal ? AbortSignal.any([signal, startupTimeout]) : startupTimeout);
  }

  async #initialize(signal) {
    const params = {
      cwd: this.config.workspace,
      provider: this.config.provider,
      model: this.config.model,
      approvalRequests: true,
      capabilities: { userQuestions: true },
    };
    if (this.config.maxTokens !== null) params.maxTokens = this.config.maxTokens;
    if (this.config.reasoningEffort !== null) params.reasoningEffort = this.config.reasoningEffort;
    const result = await this.transport.request('initialize', params, signal);
    if (result?.serverInfo?.name !== 'deepseek-harness-sdk-runtime') {
      const error = new Error(`unexpected official SDK server identity: ${result?.serverInfo?.name}`);
      error.code = 'SDK_SERVER_IDENTITY_UNEXPECTED';
      throw error;
    }
    this.serverInfo = result.serverInfo;
    return result;
  }

  prompt(sessionId, text) {
    return this.transport.request('session/prompt', {
      sessionId,
      contentBlocks: [{ type: 'text', text }],
    });
  }

  wait(sessionId, signal) {
    return this.transport.request('session/wait', { sessionId }, signal);
  }

  async close({ graceMs = 5000 } = {}) {
    if (!isValidTimerBudget(graceMs)) {
      throw new Error(`cleanup graceMs must be an integer from 1 to ${MAX_TIMER_MS}`);
    }
    if (!this.child) return;
    if (this.transport && this.child.exitCode === null && this.child.signalCode === null) {
      try {
        await this.transport.request('shutdown', {}, AbortSignal.timeout(Math.min(graceMs, 3000)));
        await waitForExit(this.child, graceMs);
      } catch (error) {
        this.shutdownError = error;
      }
      if (this.child.exitCode === null && this.child.signalCode === null) {
        this.child.kill();
        const exited = await waitForExit(this.child, 2000);
        if (!exited) this.shutdownError = new Error('official DSH child did not exit after termination request');
      }
    }
    this.transport?.close();
    this.child.stdin?.destroy();
  }
}

export { VERIFIED_DSH_VERSION };
