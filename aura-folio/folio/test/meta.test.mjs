import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { databaseFile, initFolio } from '../src/config.js';
import { OuterLedger, digestFile } from '../src/control.js';
import {
  extractJsonObject, projectMeta, validateFrame, validateProducerReport,
  validateSynthesisReport, validateVerifierReport,
} from '../src/meta.js';
import { recoverInquiryCycle, retryInquiryCycle, runInquiryCycle } from '../src/meta-runner.js';
import { FolioStore } from '../src/store.js';
import { isValidTimerBudget, MAX_TIMER_MS, parseTimerOption } from '../src/timer-budget.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(testDir, '..', 'bin', 'folio.mjs');

const goal = '让人和机器的总体认识能经过定量检验后再回到人的判断。';

const shellFailureMarkerFixtures = {
  'producer-killed-by-signal': 'partial output\n[killed by signal: SIGKILL]',
  'producer-timed-out': 'partial output\n[timed out after 1000ms]',
  'producer-stopped': 'partial output\n[stopped: fixture stop reason]',
  'producer-sandbox-denied': 'partial output\n[sandbox: file access denied under workspace-write mode]\n[sandbox: escalation available — retry this exact command once with sandbox_permissions (the narrowest wider mode that suffices) + justification; the approval prompt asks the user]',
  'producer-sandbox-runner-failed': '[sandbox: the sandbox runner itself failed under workspace-write mode — the command did not run; this is a sandbox problem, not a command failure]',
};

const backgroundJobFixtures = {
  'producer-background-exit-seven': {
    terminal: { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: '(no new output)\n[status: completed, exit code: 7]' },
  },
  'producer-background-started-only': { terminal: null },
  'producer-background-running': {
    terminal: { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: 'partial fixture output\n[status: running]' },
  },
  'producer-background-killed': {
    terminal: { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: '(no new output)\n[status: killed, signal: SIGKILL]' },
  },
  'producer-background-failed': {
    terminal: { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: '(no new output)\n[status: failed, fixture process failed to start]' },
  },
  'producer-background-sandbox-note': {
    terminal: {
      name: 'job_output', arguments: { job_id: 'job_fixture' },
      output: '(no new output)\n[status: completed, exit code: 0; [sandbox: file access denied under workspace-write mode]]',
    },
  },
  'producer-background-list-completed': {
    terminal: { name: 'job_list', arguments: {}, output: 'job_fixture [pwsh] completed — Start a fixture job' },
  },
  'producer-background-kill-finished': {
    terminal: {
      name: 'job_kill', arguments: { job_id: 'job_fixture', reason: 'fixture cleanup' },
      output: 'job job_fixture had already finished [status: completed, exit code: 0]',
    },
  },
  'producer-promoted-without-terminal-read': { launch: 'promoted', terminal: null },
  'producer-promoted-spilled-without-lifecycle': {
    launch: 'promoted',
    startOutput: 'partial fixture output\n[still running after 1000ms; moved to background job job_fixture]\n\n(Omitted 49999 bytes. Full formatted result stored at: spill://fixture/session/tool/pwsh.txt. Read the persisted full result with the spill locator.)',
    terminal: null,
  },
  'producer-promoted-spilled-legacy-completed-zero': {
    accepted: true,
    successfulCallIds: ['fixture-job_output-0'],
    launch: 'promoted',
    startOutput: 'partial fixture output\n[still running after 1000ms; moved to background job job_fixture]\n\n(Omitted 49999 bytes. Full formatted result stored at: spill://fixture/session/tool/pwsh.txt. Read the persisted full result with the spill locator.)',
    terminal: {
      name: 'job_output', arguments: { job_id: 'job_fixture' },
      output: 'fixture tail\n[status: completed, exit code: 0]',
    },
  },
  'producer-promoted-legacy-terminal-spilled-zero': {
    accepted: true,
    successfulCallIds: ['fixture-job_output-0'],
    launch: 'promoted',
    terminal: {
      name: 'job_output', arguments: { job_id: 'job_fixture' },
      output: 'fixture tail\n[status: completed, exit code: 0]\n\n(Omitted 49999 bytes. Full formatted result stored at: spill://fixture/session/tool/pwsh.txt. Read the persisted full result with the spill locator.)',
    },
  },
  'producer-promoted-stderr-spilled-then-zero': {
    // Legacy receipts: the spilled launch is the only place that names the
    // job, so losing its id also loses the earlier stderr taint on the read.
    launch: 'promoted',
    startOutput: 'partial fixture output\n[stderr]\nwarning before promotion\n[still running after 1000ms; moved to background job job_fixture]\n\n(Omitted 49999 bytes. Full formatted result stored at: spill://fixture/session/tool/pwsh.txt. Read the persisted full result with the spill locator.)',
    terminal: {
      name: 'job_output', arguments: { job_id: 'job_fixture' },
      output: 'fixture tail\n[status: completed, exit code: 0]',
    },
  },
  'producer-promoted-both-spilled-with-extra-launch': {
    // Legacy text-only receipts, not the typed rc4 lifecycle path. This
    // synthetic three-call shape also makes the old aggregate-count netting
    // produce two successes instead of one, unlike the diagnostic 1-vs-1 case.
    accepted: true,
    successfulCallIds: ['fixture-job_output-1'],
    launch: 'promoted',
    startOutput: 'partial fixture output\n[still running after 1000ms; moved to background job job_fixture]\n\n(Omitted 49999 bytes. Full formatted result stored at: spill://fixture/session/tool/pwsh.txt. Read the persisted full result with the spill locator.)',
    reads: [
      {
        name: 'pwsh', arguments: { command: 'Start-AnotherLongFixture' },
        output: 'second fixture output\n[still running after 1000ms; moved to background job job_fixture_extra]\n\n(Omitted 49999 bytes. Full formatted result stored at: spill://fixture/session/tool/pwsh-extra.txt. Read the persisted full result with the spill locator.)',
      },
      {
        name: 'job_output', arguments: { job_id: 'job_fixture' },
        output: 'fixture tail\n[status: completed, exit code: 0]\n\n(Omitted 49999 bytes. Full formatted result stored at: spill://fixture/session/tool/pwsh-terminal.txt. Read the persisted full result with the spill locator.)',
      },
    ],
  },
  'producer-background-running-stderr-then-zero': {
    reads: [
      { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: 'partial fixture output\n[stderr]\nwarning before completion\n[status: running]' },
      { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: '(no new output)\n[status: completed, exit code: 0]' },
    ],
  },
  'producer-promoted-stderr-then-zero': {
    launch: 'promoted',
    startOutput: 'partial fixture output\n[stderr]\nwarning before promotion\n[still running after 1000ms; moved to background job job_fixture]',
    reads: [
      { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: '(no new output)\n[status: completed, exit code: 0]' },
    ],
  },
  'producer-background-running-then-zero': {
    accepted: true,
    successfulCallIds: ['fixture-job_output-1'],
    reads: [
      { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: 'fixture intermediate output\n[status: running]' },
      { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: '(no new output)\n[status: completed, exit code: 0]' },
    ],
  },
  'producer-background-completed-zero': {
    accepted: true,
    successfulCallIds: ['fixture-job_output-0'],
    terminal: { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: 'fixture finished output\n[status: completed, exit code: 0]' },
  },
  'producer-promoted-completed-zero': {
    accepted: true,
    successfulCallIds: ['fixture-job_output-0'],
    launch: 'promoted',
    terminal: { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: '(no new output)\n[status: completed, exit code: 0]' },
  },
  'producer-background-notice-inline-stderr-zero': {
    notice: 'inline',
    noticeHeld: '[stderr]\nWrite-Error: warning before completion\n',
    reads: [
      { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: '(no new output)\n[status: completed, exit code: 0]' },
    ],
  },
  'producer-background-notice-inline-clean-zero': {
    accepted: true,
    successfulCallIds: ['fixture-job_output-0'],
    notice: 'inline',
    noticeHeld: 'fixture clean notice output\n',
    reads: [
      { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: '(no new output)\n[status: completed, exit code: 0]' },
    ],
  },
  'producer-background-notice-noninline-stderr-zero': {
    notice: 'non-inline',
    reads: [
      { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: '[stderr]\nwarning retained until job_output\n[status: completed, exit code: 0]' },
    ],
  },
  'producer-background-notice-noninline-clean-zero': {
    accepted: true,
    successfulCallIds: ['fixture-job_output-0'],
    notice: 'non-inline',
    reads: [
      { name: 'job_output', arguments: { job_id: 'job_fixture' }, output: 'fixture clean retained output\n[status: completed, exit code: 0]' },
    ],
  },
};

// rc4 emits these typed lifecycle receipts beside model-visible text. The
// rendered text mixes raw output with protocol markers, while job/settled is
// the actual process/run outcome. These fixtures are synthetic receipts; the
// public evidence separately records the verified rc4 source and real runs.
const rc4StructuredJobFixtures = {
  'producer-rc4-job-foreground-literal-markers': { accepted: true, observedCalls: 1, successfulCalls: 1, successfulCallIds: ['fixture-foreground-zero'] },
  'producer-rc4-job-foreground-exit-one': { accepted: false, observedCalls: 1, successfulCalls: 0 },
  'producer-rc4-job-workflow-launch-only': { accepted: false, observedCalls: 1, successfulCalls: 0 },
  'producer-rc4-job-workflow-terminal-success': { accepted: true, observedCalls: 3, successfulCalls: 2, successfulCallIds: ['fixture-workflow-output', 'fixture-workflow-output-again'] },
  'producer-rc4-job-workflow-terminal-failed': { accepted: false, observedCalls: 2, successfulCalls: 0 },
  'producer-rc4-job-output-raw-spoof': { accepted: false, observedCalls: 2, successfulCalls: 0 },
  'producer-rc4-job-output-raw-stderr-zero': { accepted: true, observedCalls: 2, successfulCalls: 1, successfulCallIds: ['fixture-background-output'] },
  'producer-rc4-job-kill-race-zero': { accepted: false, observedCalls: 3, successfulCalls: 0 },
  'producer-rc4-job-pty-send-exited-session': { accepted: false, observedCalls: 2, successfulCalls: 0 },
  'producer-rc4-job-pty-send-exited-zero-boundary': { accepted: false, observedCalls: 2, successfulCalls: 0 },
  'producer-rc4-job-promoted-settled-before-result': { accepted: false, observedCalls: 1, successfulCalls: 0 },
  'producer-rc4-job-promoted-settled-before-result-then-output': { accepted: true, observedCalls: 2, successfulCalls: 1, successfulCallIds: ['fixture-promoted-output'] },
  'producer-rc4-job-promoted-timeout-boundaries': { accepted: false, observedCalls: 2, successfulCalls: 0 },
  'producer-rc4-job-promoted-pwsh-spilled-before-result': { accepted: false, observedCalls: 1, successfulCalls: 0 },
  'producer-rc4-job-promoted-pwsh-spilled-before-result-then-output': { accepted: true, observedCalls: 2, successfulCalls: 1, successfulCallIds: ['fixture-promoted-after-spill'] },
  'producer-rc4-job-promoted-bash-default-before-result': { accepted: false, observedCalls: 1, successfulCalls: 0 },
  'producer-rc4-job-promoted-bash-default-before-result-then-output': { accepted: true, observedCalls: 2, successfulCalls: 1, successfulCallIds: ['fixture-promoted-after-spill'] },
  // Installed rc4's dsh-bash-local executor package has an omitted-timeout
  // default of 120000ms; the POSIX sandbox profile above emits 60000ms.
  // This synthetic receipt covers that package default, not a claim that
  // the default profile mounts bash-local on this machine.
  'producer-rc4-job-promoted-bash-local-before-result': { accepted: false, observedCalls: 1, successfulCalls: 0 },
  // The following are synthetic boundary receipts. For wrong-id and
  // too-soon, a typed successful foreground job makes count one the expected
  // classification. For the malformed/nonterminal lookalikes (which default
  // rc4 does not emit), accepted:true only pins the CURRENT strict-anchor
  // fallback so loosening the parser is detected. It is not a claim that
  // losing a genuine promotion would be correct; R23 q2 expected zero for
  // those non-default shapes and left that concern unresolved.
  'producer-rc4-job-settled-wrong-promoted-id-counts-foreground': { accepted: true, observedCalls: 1, successfulCalls: 1, successfulCallIds: ['fixture-promoted-wrong-id'] },
  'producer-rc4-job-promoted-settled-too-soon-counts-foreground': { accepted: true, observedCalls: 1, successfulCalls: 1, successfulCallIds: ['fixture-promoted-too-soon'] },
  'producer-rc4-job-promoted-settled-at-boundary-before-result': { accepted: false, observedCalls: 1, successfulCalls: 0 },
  'producer-rc4-job-promoted-malformed-footer-counts-foreground': { accepted: true, observedCalls: 1, successfulCalls: 1, successfulCallIds: ['fixture-promoted-not-terminal-notice'] },
  'producer-rc4-job-promoted-nonterminal-footer-counts-foreground': { accepted: true, observedCalls: 1, successfulCalls: 1, successfulCallIds: ['fixture-promoted-not-terminal-notice'] },
};

function frameFixture() {
  return {
    restatement: goal,
    boundary: { inside: ['研究过程'], outside: ['现实反馈'], interfaces: ['证据回到模型'] },
    aims: ['形成可检验的判断', '不抹去未知'],
    tensions: ['速度与检验深度会冲突'],
    variables: [
      { name: '可核验程度', definition: '主张能追到可复查产物', measure: '检查方法', scale: '是/否' },
      { name: '认识变化', definition: '新结果改变原判断的程度', measure: '前后修订对照', scale: '定性等级' },
    ],
    hypotheses: ['单独返回不等于已经核验'],
    unknowns: ['未验证的模型能否独立檢查'],
    inquiries: [{ kind: 'quantitative', title: '定量探测', question: '在给定样例中，独立检查覆盖了多少项声明？', deliverable: '一份带计数与来源的报告' }],
  };
}

function sqliteFingerprint(home) {
  return Object.fromEntries(readdirSync(home).filter((name) => name.startsWith('folio.sqlite3')).sort().map((name) => {
    const file = path.join(home, name);
    const stat = statSync(file, { bigint: true });
    return [name, { bytes: stat.size.toString(), mtimeNs: stat.mtimeNs.toString(), sha256: createHash('sha256').update(readFileSync(file)).digest('hex') }];
  }));
}

function producerFixture() {
  return {
    answer: '样例覆盖一项检查，不能外推。',
    method: ['读取给定样例并计数'],
    findings: ['本次只检查一项声明'],
    measurements: [{ name: '检查覆盖数', estimate: '1', unit: '项', basis: 'assumed', derivation: '一个声明对应一次检查', source: '测试夹具里的假设，不是实际观察' }],
    limitations: ['只是一个夹具样例'],
    files: [],
  };
}

function verifierFixture() {
  return {
    checks: [{ claim: '样例覆盖一项检查', method: '读夹具中的报告文件', observed: '夹具声明为一项，没有独立现实来源', judgment: 'inconclusive' }],
    notChecked: ['没有执行外部复现'],
    files: ['verification/fixture/q1/check.txt'],
  };
}

function synthesisFixture() {
  return {
    changes: ['把“覆盖面”从感觉改成可计数的一项'],
    agreements: [],
    conflicts: ['计数是有效的，但不能代表现实质量'],
    unresolved: ['缺少独立数据'],
    nextStep: { question: '覆盖计数是否对結果有预测力？', why: '决定数值能否用于总体判断', action: '拿新数据预注册后重算' },
    decision: {
      question: '是否继续下一轮？',
      options: [{ label: '继续检验', consequence: '投入下一轮工作' }, { label: '停止', consequence: '不接受现有结论' }],
    },
  };
}

class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.stdin = new PassThrough();
    this.exitCode = null;
    this.signalCode = null;
  }

  kill() {
    if (this.exitCode === null) {
      this.exitCode = 1;
      this.emit('exit', 1, null);
    }
  }
}

function fixtureHarness(t, mode = 'ok') {
  const caseSensitiveSibling = mode === 'verifier-case-sensitive-sibling';
  const homeAlias = mode === 'verifier-read-home-alias-slash' || mode === 'verifier-read-home-alias-backslash';
  const parent = homeAlias ? homedir() : caseSensitiveSibling ? tmpdir() : testDir;
  const prefix = homeAlias ? '.folio-r20-home-alias-' : caseSensitiveSibling ? 'folio-r19-case-' : '.tmp-';
  const root = mkdtempSync(path.join(parent, prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const install = path.join(root, 'fake-dsh');
  mkdirSync(path.join(install, 'lib'), { recursive: true });
  writeFileSync(path.join(install, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.3.0-rc.4' }));
  writeFileSync(path.join(install, 'lib', 'bin.js'), '// Not executed: the official transport boundary is substituted only in this test.');
  const workspace = path.join(root, 'workspace');
  mkdirSync(workspace);
  if (caseSensitiveSibling) {
    const enabled = spawnSync('fsutil.exe', ['file', 'setCaseSensitiveInfo', workspace, 'enable'], { encoding: 'utf8', windowsHide: true });
    assert.equal(enabled.status, 0, `the case-sensitive sibling fixture needs a per-directory case-sensitive NTFS workspace: ${enabled.stderr}`);
    const probe = path.join(workspace, 'CaseProbe');
    mkdirSync(probe);
    const enabledOnDisk = !existsSync(path.join(workspace, 'caseprobe'));
    rmSync(probe, { recursive: true });
    assert.equal(enabledOnDisk, true, 'this NTFS workspace could not enable per-directory case sensitivity');
  }
  const outsideArtifacts = path.join(root, 'outside-artifacts');
  if (['producer-junction-outside', 'verifier-junction-outside'].includes(mode)) {
    mkdirSync(outsideArtifacts);
    writeFileSync(path.join(outsideArtifacts, 'check.txt'), 'preexisting bytes outside the assigned workspace\n');
  }
  if (mode === 'verifier-junction-inside') {
    mkdirSync(path.join(workspace, 'preexisting-inside'));
    writeFileSync(path.join(workspace, 'preexisting-inside', 'check.txt'), 'preexisting bytes elsewhere in this workspace\n');
  }
  const linkedArtifactType = process.platform === 'win32' ? 'junction' : 'dir';
  const home = path.join(root, 'folio-home');
  initFolio({ home, workspace, dshInstall: install, provider: 'fixture-route', model: 'fixture-model' });
  const prompts = [];
  const sessions = [];
  const children = [];
  let invalidProducerOncePending = mode === 'producer-invalid-once';
  let invalidFrameOncePending = mode === 'frame-invalid-once';
  let invalidSynthesisOncePending = mode === 'synthesis-invalid-once';
  let verifierWriteFailurePending = mode === 'verifier-writes-then-fails-once';
  let verifierMutation = null;
  let producerSupportFile = null;
  let relocatedReportDirectory = null;

  class FixtureTransport {
    constructor(child) {
      this.child = child;
      this.sessionId = null;
    }
    start() {}
    onNotification(fn) { this.notification = fn; }
    onRequest(fn) { this.requestHandler = fn; }
    close() {}
    async request(method, params) {
      if (method === 'initialize') return { serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.0.1' } };
      if (method === 'session/prompt') {
        this.sessionId = params.sessionId;
        const prompt = params.contentBlocks[0].text;
        prompts.push(prompt);
        sessions.push(params.sessionId);
        if (mode === 'verifier-preexisting-artifact' && prompt.includes('承担“总体定性”')) {
          const probeStore = new FolioStore(databaseFile(home));
          try {
            const probeLedger = new OuterLedger(probeStore);
            const missionId = probeLedger.listMissions()[0].id;
            const probeCycle = probeLedger.getMission(missionId).meta.cycles[0];
            const directory = path.join(workspace, 'verification', probeCycle.id, 'q1');
            mkdirSync(directory, { recursive: true });
            writeFileSync(path.join(directory, 'check.txt'), 'preexisting bytes before the verifier run\n');
          } finally {
            probeStore.close();
          }
        }
        const emit = (seq, type, data) => this.notification('session.event', {
          sessionId: params.sessionId, event: { seq, time: 1700000000000 + seq, type, data },
        });
        emit(0, 'permission/preset', { preset: 'danger-full-access' });
        emit(1, 'turn/start', { turn: 1 });
        if (mode === 'producer-mutates-source' && prompt.includes('承担工作包')) {
          const listed = prompt.match(/^- ([^\r\n]+)\n  [^\r\n]+ · \d+ 字节 · SHA-256 [a-f0-9]{64}$/m);
          assert.ok(listed, 'the producer fixture must be shown the registered snapshot path and digest');
          writeFileSync(listed[1], 'tampered after the source was registered\n');
        }
        if (mode === 'producer-ended-other' && prompt.includes('承担工作包')) {
          emit(2, 'turn/end', { turn: 1, reason: { kind: 'error' } });
        } else if (mode === 'producer-no-tools' && prompt.includes('承担工作包')) {
          emit(2, 'assistant/message', { message: { content: [{ type: 'text', text: JSON.stringify(producerFixture()) }] }, usage: { totalTokens: 100 } });
          emit(3, 'turn/end', { turn: 1, reason: { kind: 'completed' } });
        } else if (['producer-shell-failed', 'producer-shell-stderr'].includes(mode) && prompt.includes('承担工作包')) {
          emit(2, 'tool/call', { name: 'pwsh', callId: 'fixture-shell', arguments: JSON.stringify({ command: 'broken syntax' }) });
          const shellOutput = mode === 'producer-shell-stderr' ? '[stderr]\nParserError: fixture' : 'ParserError: fixture\n[exit code: 1]';
          emit(3, 'tool/result', { message: { toolCallId: 'fixture-shell', isError: false, content: [{ type: 'text', text: shellOutput }] } });
          emit(4, 'assistant/message', { message: { content: [{ type: 'text', text: JSON.stringify(producerFixture()) }] }, usage: { totalTokens: 100 } });
          emit(5, 'turn/end', { turn: 1, reason: { kind: 'completed' } });
        } else if (Object.hasOwn(shellFailureMarkerFixtures, mode) && prompt.includes('承担工作包') && !prompt.includes('独立核验角色')) {
          emit(2, 'tool/call', { name: 'pwsh', callId: 'fixture-shell', arguments: JSON.stringify({ command: 'fixture-command' }) });
          emit(3, 'tool/result', { message: { toolCallId: 'fixture-shell', isError: false, content: [{ type: 'text', text: shellFailureMarkerFixtures[mode] }] } });
          emit(4, 'assistant/message', { message: { content: [{ type: 'text', text: JSON.stringify(producerFixture()) }] }, usage: { totalTokens: 100 } });
          emit(5, 'turn/end', { turn: 1, reason: { kind: 'completed' } });
        } else if (Object.hasOwn(backgroundJobFixtures, mode) && prompt.includes('承担工作包') && !prompt.includes('独立核验角色')) {
          const fixture = backgroundJobFixtures[mode];
          const startId = fixture.launch === 'promoted' ? 'fixture-shell-foreground' : 'fixture-shell-background-start';
          const startArguments = fixture.launch === 'promoted'
            ? { command: 'Start-LongFixture', description: 'Start a long fixture command' }
            : { command: 'exit 7', description: 'Start a failing background fixture', run_in_background: true };
          const startOutput = fixture.startOutput ?? (fixture.launch === 'promoted'
            ? 'partial fixture output\n[still running after 1000ms; moved to background job job_fixture]'
            : 'started background job job_fixture');
          emit(2, 'tool/call', { name: 'pwsh', callId: startId, arguments: JSON.stringify(startArguments) });
          emit(3, 'tool/result', { message: { toolCallId: startId, isError: false, content: [{ type: 'text', text: startOutput }] } });
          let nextSeq = 4;
          if (fixture.notice) {
            const head = 'background job job_fixture (pwsh: Start a failing background fixture) finished [status: completed, exit code: 0]';
            const noticeText = fixture.notice === 'inline'
              ? `${head}. Output:\n${fixture.noticeHeld.replace(/\n$/, '')}`
              : `${head}. Read its output with job_output.`;
            emit(nextSeq++, 'user/message', {
              id: 'fixture-tool-jobs-notice', role: 'user',
              source: { kind: 'tool-jobs', form: 'notice', summary: 'pwsh background fixture finished [status: completed, exit code: 0]' },
              content: [{ type: 'text', text: noticeText }],
            });
          }
          const reads = fixture.reads ?? (fixture.terminal ? [fixture.terminal] : []);
          for (const [index, read] of reads.entries()) {
            const readId = `fixture-${read.name}-${index}`;
            emit(nextSeq++, 'tool/call', { name: read.name, callId: readId, arguments: JSON.stringify(read.arguments) });
            emit(nextSeq++, 'tool/result', { message: { toolCallId: readId, isError: false, content: [{ type: 'text', text: read.output }] } });
          }
          emit(nextSeq++, 'assistant/message', { message: { content: [{ type: 'text', text: JSON.stringify(producerFixture()) }] }, usage: { totalTokens: 100 } });
          emit(nextSeq++, 'turn/end', { turn: 1, reason: { kind: 'completed' } });
        } else if (Object.hasOwn(rc4StructuredJobFixtures, mode) && prompt.includes('承担工作包') && !prompt.includes('独立核验角色')) {
          let nextSeq = 2;
          const emitCall = (name, callId, args) => emit(nextSeq++, 'tool/call', { name, callId, arguments: JSON.stringify(args) });
          const emitResult = (callId, text) => emit(nextSeq++, 'tool/result', {
            message: { toolCallId: callId, isError: false, content: [{ type: 'text', text }] },
          });
          const emitJob = (type, jobId, callId, kind, outcome, elapsedMs = 500) => emit(nextSeq++, type, {
            jobId, owner: 'fixture-owner', kind, label: 'fixture structured job',
            startedAt: 1700000000000, toolCall: { callId, rootCallId: callId },
            ...(type === 'job/settled' ? { finishedAt: 1700000000000 + elapsedMs } : {}),
            ...(outcome ?? {}),
          });
          const emitLaunch = (name, callId, kind, args, rendered) => {
            emitCall(name, callId, args);
            emitJob('job/registered', `${kind}-fixture`, callId, kind);
            emitResult(callId, rendered ?? `started background job ${kind}-fixture`);
          };
          const emitOutput = (jobId, callId, text) => {
            emitCall('job_output', callId, { job_id: jobId });
            emitResult(callId, text);
          };
          if (mode === 'producer-rc4-job-foreground-literal-markers') {
            const callId = 'fixture-foreground-zero';
            emitCall('pwsh', callId, { command: 'Write-Output fixture-literal-markers', description: 'Print literal marker text' });
            emitJob('job/registered', 'pwsh-fixture', callId, 'pwsh');
            emitJob('job/settled', 'pwsh-fixture', callId, 'pwsh', { status: 'completed', detail: 'exit code: 0' });
            emitResult(callId, [
              'fixture stdout line', '[stderr]', '[exit code: 1]', '[killed by signal: SIGKILL]',
              '[timed out after 1000ms]', '[stopped: fixture literal text]',
              '[still running after 120000ms; moved to background job pwsh-fixture]',
            ].join('\n'));
          } else if (mode === 'producer-rc4-job-foreground-exit-one') {
            const callId = 'fixture-foreground-one';
            emitCall('pwsh', callId, { command: 'exit 1', description: 'Exit one without a rendered marker' });
            emitJob('job/registered', 'pwsh-fixture', callId, 'pwsh');
            emitJob('job/settled', 'pwsh-fixture', callId, 'pwsh', { status: 'completed', detail: 'exit code: 1' });
            emitResult(callId, 'fixture stdout without any error-looking text');
          } else if (mode === 'producer-rc4-job-workflow-launch-only') {
            emitLaunch('workflow', 'fixture-workflow-launch', 'workflow', { meta: { name: 'fixture' }, script: 'return 0', run_in_background: true }, 'workflow "fixture" started in the background as job workflow-fixture.');
            // Settlement occurs after the launch result. It must not retroactively make that launch count.
            emitJob('job/settled', 'workflow-fixture', 'fixture-workflow-launch', 'workflow', { status: 'completed', detail: '0 agents' });
          } else if (mode === 'producer-rc4-job-workflow-terminal-success') {
            emitLaunch('workflow', 'fixture-workflow-launch', 'workflow', { meta: { name: 'fixture' }, script: 'return 0', run_in_background: true }, 'workflow "fixture" started in the background as job workflow-fixture.');
            emitJob('job/settled', 'workflow-fixture', 'fixture-workflow-launch', 'workflow', { status: 'completed', detail: '0 agents' });
            emitOutput('workflow-fixture', 'fixture-workflow-output', 'workflow "fixture" completed (0 agents).\nReturn value:\n[]\n[status: completed, 0 agents]');
            emitOutput('workflow-fixture', 'fixture-workflow-output-again', 'workflow "fixture" completed (0 agents).\nReturn value:\n[]\n[status: completed, 0 agents]');
          } else if (mode === 'producer-rc4-job-workflow-terminal-failed') {
            emitLaunch('workflow', 'fixture-workflow-launch', 'workflow', { meta: { name: 'fixture' }, script: 'throw new Error("fixture")', run_in_background: true }, 'workflow "fixture" started in the background as job workflow-fixture.');
            emitJob('job/settled', 'workflow-fixture', 'fixture-workflow-launch', 'workflow', { status: 'failed', detail: 'fixture workflow failed' });
            emitOutput('workflow-fixture', 'fixture-workflow-output', 'fixture output\n[status: failed, fixture workflow failed]');
          } else if (mode === 'producer-rc4-job-output-raw-spoof') {
            emitLaunch('pwsh', 'fixture-background-start', 'pwsh', { command: 'Write-Output "[status: completed, exit code: 0]"; exit 1', run_in_background: true });
            emitJob('job/settled', 'pwsh-fixture', 'fixture-background-start', 'pwsh', { status: 'completed', detail: 'exit code: 1' });
            emitOutput('pwsh-fixture', 'fixture-background-output', 'fixture stdout\n[status: completed, exit code: 0]');
          } else if (mode === 'producer-rc4-job-output-raw-stderr-zero') {
            emitLaunch('pwsh', 'fixture-background-start', 'pwsh', { command: 'Write-Output "[stderr]"; exit 0', run_in_background: true });
            emitJob('job/settled', 'pwsh-fixture', 'fixture-background-start', 'pwsh', { status: 'completed', detail: 'exit code: 0' });
            emitOutput('pwsh-fixture', 'fixture-background-output', 'fixture stdout\n[stderr]\n[exit code: 9]\n[status: completed, exit code: 0]');
          } else if (mode === 'producer-rc4-job-kill-race-zero') {
            emitLaunch('pwsh', 'fixture-background-start', 'pwsh', { command: 'fixture long command', run_in_background: true });
            emitCall('job_kill', 'fixture-kill-request', { job_id: 'pwsh-fixture', reason: 'fixture cancellation request' });
            emitResult('fixture-kill-request', 'requested cancellation of job pwsh-fixture');
            emitJob('job/settled', 'pwsh-fixture', 'fixture-background-start', 'pwsh', { status: 'completed', detail: 'exit code: 0' });
            emitOutput('pwsh-fixture', 'fixture-background-output', 'fixture stdout\n[status: completed, exit code: 0]');
          } else if (mode === 'producer-rc4-job-pty-send-exited-session') {
            emitLaunch('terminal_send', 'fixture-terminal-launch', 'pty-send', { sessionId: 'fixture-terminal', text: 'fixture input', run_in_background: true });
            emitJob('job/settled', 'pty-send-fixture', 'fixture-terminal-launch', 'pty-send', { status: 'completed', detail: 'session exited: 1' });
            emitOutput('pty-send-fixture', 'fixture-terminal-output', 'fixture terminal output\n[status: completed, session exited: 1]');
          } else if (mode === 'producer-rc4-job-pty-send-exited-zero-boundary') {
            emitLaunch('terminal_send', 'fixture-terminal-launch', 'pty-send', { sessionId: 'fixture-terminal', text: 'fixture input', run_in_background: true });
            emitJob('job/settled', 'pty-send-fixture', 'fixture-terminal-launch', 'pty-send', { status: 'completed', detail: 'session exited: 0' });
            emitOutput('pty-send-fixture', 'fixture-terminal-output', 'fixture terminal output\n[status: completed, session exited: 0]');
          } else if (mode === 'producer-rc4-job-promoted-settled-before-result'
            || mode === 'producer-rc4-job-promoted-settled-before-result-then-output') {
            const callId = 'fixture-promoted-zero';
            emitCall('pwsh', callId, { command: 'fixture wait then finish', description: 'Wait beyond the foreground timeout', timeoutMs: 1000 });
            emitJob('job/registered', 'pwsh-fixture', callId, 'pwsh');
            // rc4 returned a promoted launch at timeout; the job settled just
            // after that observation but before the batch committed the result.
            emitJob('job/settled', 'pwsh-fixture', callId, 'pwsh', { status: 'completed', detail: 'exit code: 0' }, 1005);
            emitResult(callId, 'fixture partial output\n[still running after 1000ms; moved to background job pwsh-fixture]');
            if (mode === 'producer-rc4-job-promoted-settled-before-result-then-output') {
              emitOutput('pwsh-fixture', 'fixture-promoted-output', 'fixture tail\n[status: completed, exit code: 0]');
            }
          } else if (mode === 'producer-rc4-job-promoted-timeout-boundaries') {
            const clampedId = 'fixture-promoted-clamped';
            emitCall('pwsh', clampedId, { command: 'fixture requested timeout above the configured cap', description: 'Wait beyond the clamped foreground timeout', timeoutMs: 900000 });
            emitJob('job/registered', 'pwsh-clamped', clampedId, 'pwsh');
            emitJob('job/settled', 'pwsh-clamped', clampedId, 'pwsh', { status: 'completed', detail: 'exit code: 0' }, 600005);
            emitResult(clampedId, 'fixture clamped partial output\n[still running after 600000ms; moved to background job pwsh-clamped]');
            const tinyId = 'fixture-promoted-tiny';
            emitCall('pwsh', tinyId, { command: 'fixture requested scientific-notation timeout', description: 'Wait beyond a sub-millisecond foreground timeout', timeoutMs: 0.0000001 });
            emitJob('job/registered', 'pwsh-tiny', tinyId, 'pwsh');
            emitJob('job/settled', 'pwsh-tiny', tinyId, 'pwsh', { status: 'completed', detail: 'exit code: 0' }, 0);
            emitResult(tinyId, 'fixture tiny partial output\n[still running after 1e-7ms; moved to background job pwsh-tiny]');
          } else if (mode === 'producer-rc4-job-settled-wrong-promoted-id-counts-foreground') {
            const callId = 'fixture-promoted-wrong-id';
            emitCall('pwsh', callId, { command: 'Write-Output fixture-literal-marker', description: 'Foreground command prints another job name', timeoutMs: 1000 });
            emitJob('job/registered', 'pwsh-fixture', callId, 'pwsh');
            emitJob('job/settled', 'pwsh-fixture', callId, 'pwsh', { status: 'completed', detail: 'exit code: 0' }, 1005);
            emitResult(callId, 'fixture stdout\n[still running after 1000ms; moved to background job pwsh-different-fixture]');
          } else if (mode === 'producer-rc4-job-promoted-settled-too-soon-counts-foreground') {
            const callId = 'fixture-promoted-too-soon';
            emitCall('pwsh', callId, { command: 'Write-Output fixture-marker-too-soon', description: 'Foreground command prints a marker before its timeout', timeoutMs: 1000 });
            emitJob('job/registered', 'pwsh-too-soon-fixture', callId, 'pwsh');
            // finishedAt-startedAt=998; plus the one-millisecond tolerance is
            // 999 < 1000, so the rendered marker alone is not a promotion.
            // Any relaxation to +2ms or more would cross the timeout here.
            emitJob('job/settled', 'pwsh-too-soon-fixture', callId, 'pwsh', { status: 'completed', detail: 'exit code: 0' }, 998);
            emitResult(callId, 'fixture stdout\n[still running after 1000ms; moved to background job pwsh-too-soon-fixture]');
          } else if (mode === 'producer-rc4-job-promoted-settled-at-boundary-before-result') {
            const callId = 'fixture-promoted-exact-boundary';
            emitCall('pwsh', callId, { command: 'Start-BoundaryFixture', description: 'Wait through the foreground timeout', timeoutMs: 1000 });
            emitJob('job/registered', 'pwsh-boundary-fixture', callId, 'pwsh');
            // finishedAt-startedAt=999; with the declared +1ms tolerance this
            // is exactly 1000ms, so the settled foreground call is a launch.
            emitJob('job/settled', 'pwsh-boundary-fixture', callId, 'pwsh', { status: 'completed', detail: 'exit code: 0' }, 999);
            emitResult(callId, 'fixture stdout\n[still running after 1000ms; moved to background job pwsh-boundary-fixture]');
          } else if (mode === 'producer-rc4-job-promoted-malformed-footer-counts-foreground'
            || mode === 'producer-rc4-job-promoted-nonterminal-footer-counts-foreground') {
            const callId = 'fixture-promoted-not-terminal-notice';
            emitCall('pwsh', callId, { command: 'Write-Output fixture-literal-footer-boundary', description: 'Foreground command prints a lookalike footer', timeoutMs: 1000 });
            emitJob('job/registered', 'pwsh-footer-fixture', callId, 'pwsh');
            emitJob('job/settled', 'pwsh-footer-fixture', callId, 'pwsh', { status: 'completed', detail: 'exit code: 0' }, 1005);
            const marker = '[still running after 1000ms; moved to background job pwsh-footer-fixture]';
            // These are deliberately malformed/nonterminal lookalikes, not
            // the default spill-policy shape. These assertions pin the
            // CURRENT strict-anchor fallback (which counts the typed
            // foreground success) and detect a loosened parser. They do not
            // claim default rc4 emits them or that dropping a genuine
            // promotion would be correct; q2 expected zero for these
            // non-default shapes and left that concern unresolved.
            const lookalike = mode.includes('-malformed-footer-')
              ? '\n\n(Omitted 49999 bytes. Full formatted result stored at: spill://fixture/malformed.txt'
              : '\n\n(Omitted 49999 bytes. Full formatted result stored at: spill://fixture/nonterminal.txt. Read the persisted full result with the spill locator.)\nfixture trailing text after notice';
            emitResult(callId, `fixture stdout\n${marker}${lookalike}`);
          } else if (mode.startsWith('producer-rc4-job-promoted-pwsh-spilled-')
            || mode.startsWith('producer-rc4-job-promoted-bash-default-')
            || mode.startsWith('producer-rc4-job-promoted-bash-local-')) {
            const bashSandboxDefault = mode.includes('-bash-default-');
            const bashLocalDefault = mode.includes('-bash-local-');
            const kind = bashSandboxDefault || bashLocalDefault ? 'bash' : 'pwsh';
            const timeoutMs = bashSandboxDefault ? 60000 : 120000;
            const callId = `fixture-promoted-${kind}-default`;
            const jobId = `${kind}-default-fixture`;
            emitCall(kind, callId, { command: 'fixture wait past the official default timeout', description: 'Wait beyond the default foreground timeout' });
            emitJob('job/registered', jobId, callId, kind);
            emitJob('job/settled', jobId, callId, kind, { status: 'completed', detail: 'exit code: 0' }, timeoutMs + 5);
            const marker = `[still running after ${timeoutMs}ms; moved to background job ${jobId}]`;
            const spillFooter = '\n\n(Omitted 49999 bytes. Full formatted result stored at: spill://fixture/session/tool/pwsh.txt. Read the persisted full result with the spill locator.)';
            emitResult(callId, `fixture partial output\n${marker}${bashSandboxDefault || bashLocalDefault ? '' : spillFooter}`);
            if (mode.endsWith('-then-output')) emitOutput(jobId, 'fixture-promoted-after-spill', 'fixture tail\n[status: completed, exit code: 0]');
          }
          emit(nextSeq++, 'assistant/message', { message: { content: [{ type: 'text', text: JSON.stringify(producerFixture()) }] }, usage: { totalTokens: 100 } });
          emit(nextSeq++, 'turn/end', { turn: 1, reason: { kind: 'completed' } });
        } else if (mode === 'producer-id-boundaries' && prompt.includes('承担工作包') && !prompt.includes('独立核验角色')) {
          const calls = [
            { id: 'fixture-call', output: 'ordinary successful fixture call' },
            { id: '', output: 'empty-string call ID is still a non-null ID' },
            { id: '   ', output: 'whitespace call ID is preserved verbatim' },
            { id: 0, output: 'numeric zero call ID is preserved verbatim' },
            { id: false, output: 'boolean false call ID is preserved verbatim' },
            { id: null, output: 'null has no attributable call ID' },
            { id: 'fixture-duplicate', output: 'first result under an ambiguous call ID' },
            { id: 'fixture-duplicate', output: 'second result under an ambiguous call ID' },
          ];
          let nextSeq = 2;
          calls.forEach((call, index) => {
            emit(nextSeq++, 'tool/call', {
              name: 'fixture-read', callId: call.id, arguments: JSON.stringify({ command: `boundary-check-${index}` }),
            });
            emit(nextSeq++, 'tool/result', {
              message: { toolCallId: call.id, isError: false, content: [{ type: 'text', text: call.output }] },
            });
          });
          emit(nextSeq++, 'assistant/message', { message: { content: [{ type: 'text', text: JSON.stringify(producerFixture()) }] }, usage: { totalTokens: 100 } });
          emit(nextSeq++, 'turn/end', { turn: 1, reason: { kind: 'completed' } });
        } else if (mode === 'producer-id-parallel-results' && prompt.includes('承担工作包') && !prompt.includes('独立核验角色')) {
          let nextSeq = 2;
          for (const callId of ['fixture-parallel-first', 'fixture-parallel-second']) {
            emit(nextSeq++, 'tool/call', {
              name: 'fixture-read', callId, arguments: JSON.stringify({ command: `${callId}-argument` }),
            });
          }
          // Two calls started in one order and finished in the other. Call
          // identities belong to their call receipts, not to completion order.
          for (const callId of ['fixture-parallel-second', 'fixture-parallel-first']) {
            emit(nextSeq++, 'tool/result', {
              message: { toolCallId: callId, isError: false, content: [{ type: 'text', text: `${callId} finished cleanly` }] },
            });
          }
          emit(nextSeq++, 'assistant/message', { message: { content: [{ type: 'text', text: JSON.stringify(producerFixture()) }] }, usage: { totalTokens: 100 } });
          emit(nextSeq++, 'turn/end', { turn: 1, reason: { kind: 'completed' } });
        } else if (mode === 'producer-id-object-array' && prompt.includes('承担工作包') && !prompt.includes('独立核验角色')) {
          const calls = [
            { id: 'fixture-primitive', output: 'ordinary string call ID' },
            { id: { fixtureRun: 'object-id' }, output: 'object-shaped transport value, not a scalar call ID' },
            { id: ['fixture-array-id'], output: 'array-shaped transport value, not a scalar call ID' },
          ];
          let nextSeq = 2;
          for (const call of calls) {
            emit(nextSeq++, 'tool/call', {
              name: 'fixture-read', callId: call.id, arguments: JSON.stringify({ command: 'non-scalar-call-id-boundary' }),
            });
            emit(nextSeq++, 'tool/result', {
              message: { toolCallId: call.id, isError: false, content: [{ type: 'text', text: call.output }] },
            });
          }
          emit(nextSeq++, 'assistant/message', { message: { content: [{ type: 'text', text: JSON.stringify(producerFixture()) }] }, usage: { totalTokens: 100 } });
          emit(nextSeq++, 'turn/end', { turn: 1, reason: { kind: 'completed' } });
        } else {
          let text;
          let verifierWrote = null;
          let verifierCall = null;
          let readResultText = null;
          if (invalidFrameOncePending && prompt.includes('承担“总体定性”')) {
            invalidFrameOncePending = false;
            text = '这份框架只有散文，没有约定的机器可读形状。';
          } else if (invalidProducerOncePending && prompt.includes('承担工作包')) {
            invalidProducerOncePending = false;
            text = '这次只有散文，没有约定的工作包报告对象。';
          } else if (invalidSynthesisOncePending && prompt.includes('承担“综合集成”')) {
            invalidSynthesisOncePending = false;
            text = '这次综合只有散文，没有约定的综合报告对象。';
          } else if (mode === 'bad-json' && prompt.includes('承担“总体定性”')) text = '这份框架只有散文，没有约定的机器可读形状。';
          else if (prompt.includes('承担“总体定性”')) {
            const frame = frameFixture();
            if (mode === 'frame-overbudget') {
              frame.inquiries.push({
                kind: 'qualitative', title: '预算外的第二包',
                question: '第二包是否也应该被安排执行？', deliverable: '一份本不应被派发的报告',
              });
            }
            text = `工作中写入的最终对象：\n${JSON.stringify(frame)}`;
          }
          else if (prompt.includes('独立核验角色')) {
            const directory = prompt.match(/只为本次核验指定一个此前不存在的新目录 (verification\/[^\s，；]+)/)?.[1];
            assert.ok(directory, 'the fixture verifier must be given a cycle-specific artifact directory');
            const reportLine = prompt.split('\n').find((line) => line.startsWith('执行者报告的落盘文件：'));
            assert.ok(reportLine, 'the verifier fixture must be given the registered producer report path');
            const producerReport = reportLine.slice('执行者报告的落盘文件：'.length);
            if (mode === 'verifier-changes-producer-report' && !verifierMutation) {
              const target = producerReport;
              const original = readFileSync(target);
              writeFileSync(target, '外部改写的生产者报告字节，不是 Folio 登记的原件。\n');
              verifierMutation = { kind: 'changed', target, original };
            }
            if (mode === 'verifier-deletes-producer-support' && !verifierMutation) {
              assert.ok(producerSupportFile, 'the producer fixture must have registered a supporting file before the verifier starts');
              const original = readFileSync(producerSupportFile);
              rmSync(producerSupportFile);
              verifierMutation = { kind: 'deleted', target: producerSupportFile, original };
            }
            let relative = mode === 'verifier-file-outside' ? 'analysis/outside-verifier.txt' : `${directory}check.txt`;
            if (mode === 'verifier-case-sensitive-sibling') {
              const parts = directory.split('/');
              parts[1] = parts[1].toUpperCase();
              relative = `${parts.join('/')}check.txt`;
            }
            const target = path.join(workspace, ...relative.split('/'));
            if (mode === 'verifier-junction-outside' || mode === 'verifier-junction-inside') {
              const assigned = path.dirname(target);
              mkdirSync(path.dirname(assigned), { recursive: true });
              let linkedDirectory = outsideArtifacts;
              if (mode === 'verifier-junction-inside') {
                linkedDirectory = path.join(workspace, 'preexisting-inside');
              }
              symlinkSync(linkedDirectory, assigned, linkedArtifactType);
            } else if (mode === 'verifier-case-sensitive-sibling') {
              mkdirSync(path.join(workspace, ...directory.split('/')), { recursive: true });
            } else {
              mkdirSync(path.dirname(target), { recursive: true });
              writeFileSync(target, 'fixture check artifact: recorded by the verifier fixture\n');
            }
            if (mode === 'verifier-write-content-mentions-report') {
              verifierCall = {
                name: 'write',
                arguments: {
                  file_path: target,
                  content: `核验记录：待核报告位于 ${producerReport}。这里只写入了路径字符串，没有读取报告字节。`,
                },
              };
            } else if (mode === 'verifier-reads-neighbor-file') {
              const neighbor = `${producerReport}.bak`;
              writeFileSync(neighbor, readFileSync(producerReport));
              verifierCall = { name: 'read', arguments: { file_path: neighbor } };
            } else if (mode === 'verifier-read-quotes-exit-marker') {
              verifierCall = { name: 'read', arguments: { file_path: producerReport } };
              readResultText = `<path>${producerReport}</path>\n<type>file</type>\n<content>\n1: A fixture report line quoting the literal text [exit code: 1].\n\n(End of file - total 1 lines)\n</content>`;
            } else if (homeAlias) {
              const relativeToHome = path.relative(homedir(), producerReport);
              assert.ok(relativeToHome && !relativeToHome.startsWith('..') && !path.isAbsolute(relativeToHome), 'the home-alias fixture workspace must be beneath the host user home');
              const aliasPrefix = mode === 'verifier-read-home-alias-backslash' ? '~\\' : '~/';
              verifierCall = { name: 'read', arguments: { file_path: `${aliasPrefix}${relativeToHome}` } };
            } else if (mode === 'verifier-description-mentions-report') {
              verifierCall = {
                name: 'pwsh',
                arguments: {
                  command: "Write-Output 'fixture-check'",
                  description: `待核报告位置 ${producerReport}；本命令只输出字符串，不读取这个文件。`,
                },
              };
            } else {
              verifierCall = { name: 'read', arguments: { file_path: producerReport } };
            }
            if (mode === 'verifier-folio-junction-outside') {
              const inquiry = readInquiryMission({ home });
              const cycle = inquiry.meta.cycles[0];
              const cycleDirectory = path.join(workspace, '.folio', inquiry.mission.id, cycle.id);
              relocatedReportDirectory = path.join(root, 'relocated-report-directory');
              renameSync(cycleDirectory, relocatedReportDirectory);
              symlinkSync(relocatedReportDirectory, cycleDirectory, linkedArtifactType);
            }
            text = `\`\`\`json\n${JSON.stringify({ ...verifierFixture(), files: [relative] })}\n\`\`\``;
            verifierWrote = target;
          } else if (prompt.includes('承担工作包')) {
            const report = producerFixture();
            if (mode === 'producer-junction-outside') {
              const cycle = readInquiryMission({ home }).meta.cycles[0];
              const assigned = path.join(workspace, 'production', cycle.id, 'q1');
              mkdirSync(assigned, { recursive: true });
              symlinkSync(outsideArtifacts, path.join(assigned, 'producer-link'), linkedArtifactType);
              report.files = [path.join('production', cycle.id, 'q1', 'producer-link', 'check.txt')];
            }
            if (mode === 'producer-root-support') {
              const relative = path.join('producer-root-notes.txt');
              mkdirSync(workspace, { recursive: true });
              writeFileSync(path.join(workspace, relative), '工作区根上的支撑文件不属于本次生产目录。\n');
              report.files = [relative];
            }
            if (mode === 'verifier-case-sensitive-sibling') {
              const cycle = readInquiryMission({ home }).meta.cycles[0];
              const sibling = path.join(workspace, 'verification', cycle.id.toUpperCase(), 'q1');
              mkdirSync(sibling, { recursive: true });
              writeFileSync(path.join(sibling, 'check.txt'), 'preexisting case-colliding sibling bytes, created before the verifier started\n');
            }
            if (mode === 'verifier-deletes-producer-support') {
              const cycle = readInquiryMission({ home }).meta.cycles[0];
              const relative = path.join('production', cycle.id, 'q1', 'notes.txt');
              producerSupportFile = path.join(workspace, relative);
              mkdirSync(path.dirname(producerSupportFile), { recursive: true });
              writeFileSync(producerSupportFile, '执行者登记时的支撑文件原始字节。\n');
              report.files = [relative];
            }
            text = JSON.stringify(report);
          }
          else if (prompt.includes('承担“综合集成”')) text = JSON.stringify(synthesisFixture());
          else throw new Error(`unexpected fixture prompt: ${prompt.slice(0, 80)}`);
          const requestedCall = prompt.includes('独立核验角色')
            ? verifierCall
            : { name: 'fixture-read', arguments: { command: 'fixture-check' } };
          assert.ok(requestedCall, 'the verifier fixture must supply its official-shaped first tool call');
          let nextSeq = 2;
          const nextEvent = (type, data) => emit(nextSeq++, type, data);
          nextEvent('tool/call', { name: requestedCall.name, callId: 'fixture-call', arguments: JSON.stringify(requestedCall.arguments) });
          if (!(prompt.includes('独立核验角色') && mode === 'verifier-read-without-result')) {
            nextEvent('tool/result', {
              message: {
                toolCallId: 'fixture-call', isError: false,
                ...(readResultText === null ? {} : { content: [{ type: 'text', text: readResultText }] }),
              },
            });
          }
          if (verifierWrote && verifierWriteFailurePending) {
            verifierWriteFailurePending = false;
            nextEvent('turn/end', { turn: 1, reason: { kind: 'error' } });
          } else if (verifierWrote) {
            // The fixture substitutes the official boundary; this emitted call and its
            // filesystem side effect stand in for the verifier's real write tool.
            nextEvent('tool/call', { name: 'write', callId: 'fixture-write', arguments: JSON.stringify({ file_path: verifierWrote }) });
            nextEvent('tool/result', { message: { toolCallId: 'fixture-write', isError: false } });
            nextEvent('assistant/message', { message: { content: [{ type: 'text', text }] }, usage: { totalTokens: 100 } });
            nextEvent('turn/end', { turn: 1, reason: { kind: 'completed' } });
          } else {
            nextEvent('assistant/message', { message: { content: [{ type: 'text', text }] }, usage: { totalTokens: 100 } });
            nextEvent('turn/end', { turn: 1, reason: { kind: 'completed' } });
          }
        }
        return { messageId: `fixture-message-${sessions.length}` };
      }
      if (method === 'session/wait') return {};
      if (method === 'shutdown') {
        queueMicrotask(() => {
          if (this.child.exitCode === null) {
            this.child.exitCode = 0;
            this.child.emit('exit', 0, null);
          }
        });
        return {};
      }
      throw new Error(`unexpected fixture method: ${method}`);
    }
  }

  return {
    root, home, workspace, prompts, sessions, children,
    get verifierMutation() { return verifierMutation; },
    get relocatedReportDirectory() { return relocatedReportDirectory; },
    spawnProcess: () => {
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    protocol: { JsonRpcLineTransport: class extends FixtureTransport { constructor(streams) { super(children.at(-1)); void streams; } } },
    run: (options = {}) => runInquiryCycle({
      home, goal, maxInquiries: 1, timeoutMs: 10000, _protocol: {
        JsonRpcLineTransport: class extends FixtureTransport { constructor() { super(children.at(-1)); } },
      },
      spawnProcess: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
      ...options,
    }),
    retry: (missionId, options = {}) => retryInquiryCycle({
      home, missionId, timeoutMs: 10000, _protocol: {
        JsonRpcLineTransport: class extends FixtureTransport { constructor() { super(children.at(-1)); } },
      },
      spawnProcess: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
      ...options,
    }),
    recover: (missionId, options = {}) => recoverInquiryCycle({
      home, missionId, timeoutMs: 10000, _protocol: {
        JsonRpcLineTransport: class extends FixtureTransport { constructor() { super(children.at(-1)); } },
      },
      spawnProcess: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
      ...options,
    }),
  };
}

function caseSensitiveFixtureUnavailable() {
  if (process.platform !== 'win32') return 'requires per-directory case-sensitive NTFS on Windows';
  // The fixture itself uses the system temporary directory because directories
  // inside a low-integrity checkout may reject this NTFS operation even when
  // the platform supports it. Probe under the same parent as that fixture.
  let probe = null;
  try {
    probe = mkdtempSync(path.join(tmpdir(), 'folio-r19-case-capability-'));
    const enabled = spawnSync('fsutil.exe', ['file', 'setCaseSensitiveInfo', probe, 'enable'], { encoding: 'utf8', windowsHide: true });
    if (enabled.status !== 0) return `per-directory case-sensitive NTFS is unavailable here: ${enabled.stderr || enabled.error?.message || 'fsutil failed'}`;
    const marker = path.join(probe, 'CaseProbe');
    mkdirSync(marker);
    const supported = !existsSync(path.join(probe, 'caseprobe'));
    rmSync(marker, { recursive: true });
    return supported ? false : 'this NTFS directory accepted the flag but did not become case-sensitive';
  } catch (error) {
    return `per-directory case-sensitive NTFS probe could not run: ${error?.message ?? String(error)}`;
  } finally {
    if (probe) rmSync(probe, { recursive: true, force: true });
  }
}

function readInquiryMission(h, missionId = null) {
  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    return ledger.getMission(missionId ?? ledger.listMissions()[0].id);
  } finally {
    store.close();
  }
}

function invokeCli(arguments_) {
  return spawnSync(process.execPath, [bin, ...arguments_], { encoding: 'utf8', windowsHide: true });
}

function promptRole(text) {
  if (text.includes('承担“总体定性”')) return 'framework';
  if (text.includes('独立核验角色')) return 'verifier';
  if (text.includes('承担“综合集成”')) return 'synthesizer';
  if (text.includes('承担工作包')) return 'producer';
  return 'unexpected';
}

test('role report parsers accept only the declared shape; fenced or prefixed JSON is extracted without evaluating prose', () => {
  assert.deepEqual(extractJsonObject('答案如下：\n```json\n{"a":"括号 } 在字符串里","b":{"c":1}}\n```\n结束'), { a: '括号 } 在字符串里', b: { c: 1 } });
  assert.throws(() => extractJsonObject('没有对象'), { code: 'MODEL_OUTPUT_INVALID' });
  assert.throws(() => extractJsonObject('{"a":}'), { code: 'MODEL_OUTPUT_INVALID' });
  const frame = validateFrame(frameFixture());
  assert.equal(frame.inquiries[0].key, 'q1');
  assert.throws(() => validateFrame({ ...frameFixture(), inquiries: [{ ...frameFixture().inquiries[0], kind: 'qualitative' }] }), { code: 'MODEL_REPORT_INVALID' });
  assert.throws(() => validateProducerReport({ ...producerFixture(), measurements: [], limitations: [] }, { quantitative: true }), { code: 'MODEL_REPORT_INVALID' });
  assert.deepEqual(validateProducerReport({ ...producerFixture(), measurements: [], limitations: ['没有原始观测，本轮无法给出实测量'] }, { quantitative: true }).measurements, []);
  assert.throws(() => validateProducerReport({ ...producerFixture(), measurements: [{ ...producerFixture().measurements[0], basis: 'looks precise' }] }, { quantitative: true }), { code: 'MODEL_REPORT_INVALID' });
  assert.throws(() => validateVerifierReport({ ...verifierFixture(), checks: [{ ...verifierFixture().checks[0], judgment: 'passed' }] }), { code: 'MODEL_REPORT_INVALID' });
  assert.throws(() => validateVerifierReport({ ...verifierFixture(), files: [] }, { requireArtifact: true }), { code: 'MODEL_REPORT_INVALID' });
  assert.throws(() => validateVerifierReport({ checks: verifierFixture().checks }, { requireArtifact: true }), { code: 'MODEL_REPORT_INVALID' });
  assert.deepEqual(validateVerifierReport({ checks: verifierFixture().checks, notChecked: verifierFixture().notChecked }).files, [], 'already-recorded v1 reports without files remain readable');
  assert.deepEqual(validateVerifierReport(verifierFixture()).files, ['verification/fixture/q1/check.txt']);
  const legacyProjection = projectMeta([
    { kind: 'inquiry/cycle-opened', data: { cycleId: 'legacy-cycle', ordinal: 1, goal, title: 'legacy', createdAt: '2026-01-01T00:00:00.000Z' } },
    { kind: 'inquiry/task-planned', data: { cycleId: 'legacy-cycle', taskId: 'legacy-verifier', kind: 'verifier', inquiryKey: 'q1' } },
    { kind: 'inquiry/report-recorded', data: { cycleId: 'legacy-cycle', taskId: 'legacy-verifier', reportKind: 'verifier', report: { checks: [], notChecked: [] }, artifact: {}, recordedAt: '2026-01-01T00:00:01.000Z' } },
  ]);
  assert.deepEqual(legacyProjection.cycles[0].tasks[0].report.files, [], 'old verifier projections expose files as an empty array too');
  assert.throws(() => validateSynthesisReport({ ...synthesisFixture(), decision: { question: '继续吗', options: [{ label: '继续', consequence: '做' }] } }), { code: 'MODEL_REPORT_INVALID' });
});

test('the inquiry budget appears consistently in the frame prompt and an over-budget frame dispatches no extra role', async (t) => {
  const second = { kind: 'qualitative', title: '第二包', question: '第二包是否也在预算内？', deliverable: '第二包的报告' };
  const two = { ...frameFixture(), inquiries: [...frameFixture().inquiries, second] };
  assert.equal(validateFrame(two).inquiries.length, 2, 'direct callers retain the four-package parser limit');
  assert.throws(() => validateFrame(two, { maxInquiries: 1 }), { code: 'MODEL_REPORT_INVALID' });
  for (const invalidBudget of [0, 5, NaN, '1']) {
    assert.throws(() => validateFrame(two, { maxInquiries: invalidBudget }), { code: 'INVALID_ARGUMENT' });
  }

  const over = fixtureHarness(t, 'frame-overbudget');
  await assert.rejects(over.run({ maxInquiries: 1 }), { code: 'INQUIRY_REPORT_REJECTED' });
  assert.equal(over.prompts.length, 1, 'only the framework ran; no producer was dispatched from the over-budget plan');
  assert.match(over.prompts[0], /给出 1–1 个工作包/);
  assert.match(over.prompts[0], /inquiries 给 1–1 项/);
  const store = new FolioStore(databaseFile(over.home));
  try {
    const ledger = new OuterLedger(store);
    const mission = ledger.getMission(ledger.listMissions()[0].id);
    assert.equal(mission.meta.cycles[0].tasks.length, 1);
    assert.equal(mission.ledger.integrity.ok, true);
  } finally {
    store.close();
  }

  const allowed = fixtureHarness(t, 'frame-overbudget');
  const completed = await allowed.run({ maxInquiries: 2 });
  assert.equal(allowed.prompts.length, 6, 'a two-package budget runs two producers, two verifiers and one synthesis');
  assert.equal(completed.meta.cycles[0].frame.inquiries.length, 2);
  assert.deepEqual(completed.meta.cycles[0].tasks.map((task) => task.kind),
    ['framework', 'producer', 'producer', 'verifier', 'verifier', 'synthesizer']);
  assert.equal(completed.ledger.integrity.ok, true);
});

test('one outer cycle uses separate real run identities, records reports as claims, and waits for a human direction', async (t) => {
  const h = fixtureHarness(t);
  const mission = await h.run();
  assert.equal(mission.meta.cycles.length, 1);
  const cycle = mission.meta.cycles[0];
  assert.equal(cycle.status, 'awaiting_human');
  assert.equal(cycle.goal, goal);
  assert.deepEqual(cycle.tasks.map((task) => task.kind), ['framework', 'producer', 'verifier', 'synthesizer']);
  assert.equal(cycle.tasks.length, 4);
  assert.equal(new Set(cycle.tasks.map((task) => task.runId)).size, 4);
  assert.equal(new Set(cycle.tasks.map((task) => task.run.sessionId)).size, 4);
  assert.equal(h.sessions.length, 4);
  assert.equal(new Set(h.sessions).size, 4);
  assert.ok(h.prompts[1].includes('定量工作包'));
  assert.ok(h.prompts[1].includes('没有自动配备的人类复核员'));
  assert.ok(h.prompts[1].includes('不得写成人工盲编码'));
  assert.ok(h.prompts[2].includes('独立核验角色'));
  assert.ok(h.prompts[2].includes('全新官方 DSH 会话'));
  assert.ok(h.prompts[2].includes(cycle.tasks[1].report.artifact.path));
  assert.ok(h.prompts[2].includes(`${cycle.tasks[1].report.artifact.bytes} 字节、SHA-256 ${cycle.tasks[1].report.artifact.sha256}`),
    'the verifier is given the registered report digest as a drift reference, not as a truth stamp');
  assert.ok(h.prompts[2].includes('不是内容真实或正确的证明'));
  assert.ok(h.prompts[2].includes(`verification/${cycle.id}/q1/`));
  assert.ok(h.prompts[2].includes('只为本次核验指定一个此前不存在的新目录'));
  assert.ok(h.prompts[2].includes('并且不替你预先创建'), 'the verifier, not Folio, creates its fresh directory when writing artifacts');
  assert.ok(h.prompts[2].includes('所有依赖数据或脚本的复算主张'), 'the prompt states the coverage obligation rather than only requesting some file');
  assert.ok(h.prompts[2].includes('只在临时命令或对话里算过而未落盘的数字'), 'unmaterialized inline calculations may not be presented as verified');
  assert.ok(!h.prompts[2].includes('检查覆盖数'), 'verifier must read the artifact rather than receive producer findings inline');
  assert.deepEqual(cycle.frame.hypotheses, ['单独返回不等于已经核验']);
  assert.equal(cycle.tasks[1].report.measurements[0].estimate, '1');
  assert.equal(cycle.tasks[2].report.checks[0].judgment, 'inconclusive');
  assert.deepEqual(cycle.tasks[2].report.files, [`verification/${cycle.id}/q1/check.txt`]);
  assert.equal(cycle.tasks[2].report.supportingFiles.length, 1);
  assert.equal(path.dirname(cycle.tasks[2].report.supportingFiles[0].path), path.join(h.workspace, 'verification', cycle.id, 'q1'));
  assert.deepEqual(cycle.tasks[2].report.supportingFiles.map((file) => file.relative), [path.join('verification', cycle.id, 'q1', 'check.txt')]);
  assert.deepEqual(cycle.synthesis.conflicts, ['计数是有效的，但不能代表现实质量']);
  assert.equal(cycle.decision, null);
  assert.equal(mission.judgments.length, 0);
  assert.equal(mission.evidence.length, 0);
  assert.equal(mission.ledger.integrity.ok, true);
  assert.equal(mission.meta.cycles[0].tasks.length, 4);
  for (const task of cycle.tasks) {
    assert.equal(task.state, 'reported');
    assert.equal(task.run.status, 'returned');
    assert.equal(task.run.receipts.continuous, true);
    assert.equal(existsSync(task.report.artifact.path), true);
  }
  const producerArtifact = JSON.parse(readFileSync(cycle.tasks[1].report.artifact.path, 'utf8'));
  const verifierArtifact = JSON.parse(readFileSync(cycle.tasks[2].report.artifact.path, 'utf8'));
  assert.deepEqual(producerArtifact.toolWork, { observedCalls: 1, successfulCalls: 1, successfulCallIds: ['fixture-call'] });
  assert.deepEqual(verifierArtifact.toolWork, { observedCalls: 2, successfulCalls: 2, successfulCallIds: ['fixture-call', 'fixture-write'], readProducerReport: true });
  assert.equal(verifierArtifact.supportingFiles.length, 1);
  assert.equal(verifierArtifact.supportingFiles[0].sha256, cycle.tasks[2].report.supportingFiles[0].sha256);
  assert.equal(mission.inquiryArtifacts.filter((item) => item.kind === 'verifier' && item.role === 'supporting-file').length, 1);
  assert.equal(mission.inquiryArtifacts.filter((item) => item.kind === 'producer' && item.role === 'supporting-file').length, 0);
  assert.ok(mission.inquiryArtifacts.every((item) => item.status === 'unchanged'));

  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    const missionId = mission.mission.id;
    const decision = ledger.recordInquiryDecision(missionId, { cycleId: cycle.id, outcome: 'continue', selectedOption: 1, rationale: '继续检验覆盖面，不能把夹具计数当作现实质量' });
    assert.equal(decision.outcome, 'continue');
    assert.equal(decision.rationale, '继续检验覆盖面，不能把夹具计数当作现实质量');
    assert.deepEqual(decision.selectedOption, { index: 1, label: '继续检验', consequence: '投入下一轮工作' });
    assert.equal(ledger.getMission(missionId).meta.cycles[0].status, 'decided');
    assert.throws(() => ledger.recordInquiryDecision(missionId, { cycleId: cycle.id, outcome: 'accept', rationale: '重复决定' }), { code: 'INQUIRY_ALREADY_DECIDED' });
    const checkArtifact = cycle.tasks[2].report.supportingFiles[0].path;
    writeFileSync(checkArtifact, 'changed after the verifier snapshot\n');
    let inspected = ledger.getMission(missionId).inquiryArtifacts.find((item) => item.kind === 'verifier' && item.role === 'supporting-file');
    assert.equal(inspected.status, 'changed');
    rmSync(checkArtifact);
    inspected = ledger.getMission(missionId).inquiryArtifacts.find((item) => item.kind === 'verifier' && item.role === 'supporting-file');
    assert.equal(inspected.status, 'missing_or_unreadable');
    assert.equal(ledger.getMission(missionId).inquiryArtifacts.find((item) => item.kind === 'producer' && item.role === 'materialized-report').status, 'unchanged');
  } finally {
    store.close();
  }
});

test('successful call identities preserve raw non-null IDs and exclude an entire duplicate-ID group', async (t) => {
  const h = fixtureHarness(t, 'producer-id-boundaries');
  const mission = await h.run();
  const cycle = mission.meta.cycles[0];
  assert.equal(cycle.status, 'awaiting_human');
  assert.deepEqual(cycle.tasks.map((task) => task.kind), ['framework', 'producer', 'verifier', 'synthesizer']);
  const producer = cycle.tasks[1];
  assert.equal(producer.state, 'reported');
  const artifactBytes = readFileSync(producer.report.artifact.path);
  const artifact = JSON.parse(artifactBytes.toString('utf8'));
  assert.deepEqual(artifact.toolWork, {
    observedCalls: 8,
    successfulCalls: 5,
    successfulCallIds: ['fixture-call', '', '   ', 0, false],
  });
  assert.equal(artifact.source.toolCalls, 8);
  assert.equal(artifact.source.toolResults, 8);
  assert.equal(artifact.source.runId, producer.run.id);
  assert.equal(producer.report.artifact.sha256, createHash('sha256').update(artifactBytes).digest('hex'));

  const store = new FolioStore(databaseFile(h.home));
  try {
    const raw = store.getRun(producer.run.id, { includeReceipts: true });
    assert.deepEqual(raw.receipts.filter((event) => event.type === 'tool/call').map((event) => event.data.callId),
      ['fixture-call', '', '   ', 0, false, null, 'fixture-duplicate', 'fixture-duplicate']);
    assert.deepEqual(raw.receipts.filter((event) => event.type === 'tool/result').map((event) => event.data.message.toolCallId),
      ['fixture-call', '', '   ', 0, false, null, 'fixture-duplicate', 'fixture-duplicate']);
    assert.equal(mission.ledger.integrity.ok, true);
    assert.ok(mission.inquiryArtifacts.some((item) => item.kind === 'producer' && item.role === 'materialized-report' && item.status === 'unchanged'));
  } finally {
    store.close();
  }
});

test('successful call identities follow call receipt order when parallel tools finish in the opposite order', async (t) => {
  const h = fixtureHarness(t, 'producer-id-parallel-results');
  const mission = await h.run();
  const cycle = mission.meta.cycles[0];
  const producer = cycle.tasks[1];
  assert.equal(cycle.status, 'awaiting_human');
  assert.equal(producer.state, 'reported');
  const artifact = JSON.parse(readFileSync(producer.report.artifact.path, 'utf8'));
  assert.deepEqual(artifact.toolWork, {
    observedCalls: 2,
    successfulCalls: 2,
    successfulCallIds: ['fixture-parallel-first', 'fixture-parallel-second'],
  });
  const store = new FolioStore(databaseFile(h.home));
  try {
    const raw = store.getRun(producer.run.id, { includeReceipts: true });
    assert.deepEqual(raw.receipts.filter((event) => event.type === 'tool/call').map((event) => event.data.callId),
      ['fixture-parallel-first', 'fixture-parallel-second']);
    assert.deepEqual(raw.receipts.filter((event) => event.type === 'tool/result').map((event) => event.data.message.toolCallId),
      ['fixture-parallel-second', 'fixture-parallel-first'],
      'the stored results genuinely completed in the opposite order from the calls');
  } finally {
    store.close();
  }
});

test('object- and array-shaped call IDs are not promoted into successful scalar identities', async (t) => {
  const h = fixtureHarness(t, 'producer-id-object-array');
  const mission = await h.run();
  const cycle = mission.meta.cycles[0];
  const producer = cycle.tasks[1];
  assert.equal(cycle.status, 'awaiting_human');
  assert.equal(producer.state, 'reported');
  const artifact = JSON.parse(readFileSync(producer.report.artifact.path, 'utf8'));
  assert.deepEqual(artifact.toolWork, {
    observedCalls: 3,
    successfulCalls: 1,
    successfulCallIds: ['fixture-primitive'],
  });
  assert.equal(artifact.source.toolCalls, 3);
  assert.equal(artifact.source.toolResults, 3);
  const store = new FolioStore(databaseFile(h.home));
  try {
    const raw = store.getRun(producer.run.id, { includeReceipts: true });
    assert.deepEqual(raw.receipts.filter((event) => event.type === 'tool/call').map((event) => event.data.callId),
      ['fixture-primitive', { fixtureRun: 'object-id' }, ['fixture-array-id']],
      'the raw transport shapes remain visible in receipts even though they are not scalar attribution identities');
  } finally {
    store.close();
  }
});

test('a producer whose official run ends otherwise stops the cycle; no verifier or synthesis is invented', async (t) => {
  const h = fixtureHarness(t, 'producer-ended-other');
  await assert.rejects(h.run(), { code: 'INQUIRY_RUN_NOT_RETURNED' });
  assert.equal(h.prompts.length, 2);
  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    const [run] = store.listRuns();
    assert.equal(run.status, 'ended_other');
    const mission = ledger.getMission(store.getRun(run.id).mission_id);
    const cycle = mission.meta.cycles[0];
    assert.equal(cycle.status, 'blocked');
    assert.deepEqual(cycle.tasks.map((task) => [task.kind, task.state]), [['framework', 'reported'], ['producer', 'run_not_returned']]);
    assert.equal(cycle.tasks[1].run.status, 'ended_other');
    assert.equal(cycle.synthesis, null);
    assert.equal(mission.ledger.integrity.ok, true);
  } finally {
    store.close();
  }
});

test('a returned run with prose instead of the declared frame is recorded as rejected and cannot start work packages', async (t) => {
  const h = fixtureHarness(t, 'bad-json');
  await assert.rejects(h.run(), { code: 'INQUIRY_REPORT_REJECTED' });
  assert.equal(h.prompts.length, 1);
  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    const [run] = store.listRuns();
    assert.equal(run.status, 'returned');
    const missionId = store.getRun(run.id).mission_id;
    const cycle = ledger.getMission(missionId).meta.cycles[0];
    assert.equal(cycle.status, 'blocked');
    assert.equal(cycle.tasks.length, 1);
    assert.equal(cycle.tasks[0].state, 'report_rejected');
    assert.equal(cycle.tasks[0].rejection.failure.code, 'MODEL_OUTPUT_INVALID');
    assert.equal(cycle.frame, null);
    assert.equal(ledger.verify(missionId).ok, true);
  } finally {
    store.close();
  }
});

test('a producer that only describes work in its final text is rejected when the official receipts show no successful tool result', async (t) => {
  const h = fixtureHarness(t, 'producer-no-tools');
  await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'ROLE_DID_NOT_USE_TOOLS');
  assert.equal(h.prompts.length, 2);
  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    const [run] = store.listRuns();
    assert.equal(run.status, 'returned');
    const mission = ledger.getMission(store.getRun(run.id).mission_id);
    const cycle = mission.meta.cycles[0];
    assert.equal(cycle.status, 'blocked');
    assert.deepEqual(cycle.tasks.map((task) => [task.kind, task.state]), [['framework', 'reported'], ['producer', 'report_rejected']]);
    assert.equal(cycle.tasks[1].rejection.failure.code, 'ROLE_DID_NOT_USE_TOOLS');
    assert.equal(cycle.tasks[1].report, null);
    assert.deepEqual(mission.inquiryArtifacts.filter((item) => item.kind === 'producer'), [],
      'zero successful calls must not leave a registered producer artifact');
    const reportDirectory = path.dirname(cycle.tasks[0].report.artifact.path);
    assert.deepEqual(readdirSync(reportDirectory), [path.basename(cycle.tasks[0].report.artifact.path)],
      'the cycle report directory contains only the framework artifact, not a stray producer JSON');
    assert.equal(cycle.synthesis, null);
    assert.equal(mission.ledger.integrity.ok, true);
  } finally {
    store.close();
  }
});

test('a delivered shell envelope with a non-zero command exit is not counted as successful tool work', async (t) => {
  const h = fixtureHarness(t, 'producer-shell-failed');
  await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'ROLE_DID_NOT_USE_TOOLS');
  assert.equal(h.prompts.length, 2);
  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    const [run] = store.listRuns();
    assert.equal(run.status, 'returned');
    const mission = ledger.getMission(store.getRun(run.id).mission_id);
    const cycle = mission.meta.cycles[0];
    assert.equal(cycle.status, 'blocked');
    assert.equal(cycle.tasks[1].state, 'report_rejected');
    assert.equal(cycle.tasks[1].rejection.failure.code, 'ROLE_DID_NOT_USE_TOOLS');
    assert.equal(mission.ledger.integrity.ok, true);
  } finally {
    store.close();
  }
});

test('a delivered shell envelope with a stderr block but no exit marker is also not counted as successful', async (t) => {
  const h = fixtureHarness(t, 'producer-shell-stderr');
  await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'ROLE_DID_NOT_USE_TOOLS');
  assert.equal(h.prompts.length, 2);
  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    const missions = ledger.listMissions();
    assert.equal(missions.length, 1);
    const mission = ledger.getMission(missions[0].id);
    assert.equal(mission.meta.cycles[0].status, 'blocked');
    assert.equal(mission.meta.cycles[0].tasks[1].rejection.failure.code, 'ROLE_DID_NOT_USE_TOOLS');
    assert.equal(mission.ledger.integrity.ok, true);
  } finally {
    store.close();
  }
});

test('a verifier cannot turn an existing file outside its assigned directory into a recorded check artifact', async (t) => {
  const h = fixtureHarness(t, 'verifier-file-outside');
  await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'ROLE_FILE_OUTSIDE_VERIFICATION');
  assert.equal(h.prompts.length, 3);
  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    const missions = ledger.listMissions();
    assert.equal(missions.length, 1);
    const mission = ledger.getMission(missions[0].id);
    const cycle = mission.meta.cycles[0];
    assert.equal(cycle.status, 'blocked');
    assert.deepEqual(cycle.tasks.map((task) => [task.kind, task.state]), [['framework', 'reported'], ['producer', 'reported'], ['verifier', 'report_rejected']]);
    assert.equal(cycle.tasks[2].rejection.failure.code, 'ROLE_FILE_OUTSIDE_VERIFICATION');
    assert.equal(cycle.tasks[2].report, null);
    assert.equal(cycle.synthesis, null);
    assert.equal(mission.inquiryArtifacts.filter((item) => item.kind === 'verifier').length, 0);
    assert.equal(mission.ledger.integrity.ok, true);
  } finally {
    store.close();
  }
});

test('a verifier cannot claim a preexisting file in its assigned directory as newly produced evidence', async (t) => {
  const h = fixtureHarness(t, 'verifier-preexisting-artifact');
  await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'ROLE_FILE_NOT_FRESH');
  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    const missions = ledger.listMissions();
    assert.equal(missions.length, 1);
    const mission = ledger.getMission(missions[0].id);
    const cycle = mission.meta.cycles[0];
    assert.equal(cycle.status, 'blocked');
    assert.equal(cycle.tasks[2].state, 'report_rejected');
    assert.equal(cycle.tasks[2].rejection.failure.code, 'ROLE_FILE_NOT_FRESH');
    assert.equal(cycle.synthesis, null);
    assert.equal(mission.inquiryArtifacts.filter((item) => item.kind === 'verifier').length, 0);
    assert.equal(mission.ledger.integrity.ok, true);
  } finally {
    store.close();
  }
});

test('a producer cannot register preexisting outside bytes through a directory junction inside its workspace', async (t) => {
  const h = fixtureHarness(t, 'producer-junction-outside');
  const outside = path.join(h.root, 'outside-artifacts', 'check.txt');
  const outsideBefore = digestFile(outside);
  await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'ROLE_FILE_OUTSIDE_WORKSPACE');
  assert.equal(h.prompts.length, 2, 'the rejected producer stops before any verifier or synthesis session');
  const mission = readInquiryMission(h);
  const cycle = mission.meta.cycles[0];
  assert.equal(cycle.status, 'blocked');
  assert.deepEqual(cycle.tasks.map((task) => [task.kind, task.state]), [['framework', 'reported'], ['producer', 'report_rejected']]);
  assert.equal(cycle.tasks[1].rejection.failure.code, 'ROLE_FILE_OUTSIDE_WORKSPACE');
  assert.equal(cycle.tasks[1].report, null);
  assert.equal(mission.inquiryArtifacts.some((item) => item.path.includes('producer-link')), false);
  assert.equal(mission.inquiryRetainedFiles.some((item) => item.sha256 === outsideBefore.sha256), false, 'outside bytes were not retained as producer evidence');
  assert.deepEqual(digestFile(outside), outsideBefore);
  assert.equal(mission.ledger.integrity.ok, true);
});

test('a producer cannot register support files left at the shared workspace root', async (t) => {
  const h = fixtureHarness(t, 'producer-root-support');
  await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'ROLE_FILE_OUTSIDE_PRODUCTION');
  assert.equal(h.prompts.length, 2, 'the rejected producer stops before any verifier or synthesis session');
  const mission = readInquiryMission(h);
  const cycle = mission.meta.cycles[0];
  assert.equal(cycle.status, 'blocked');
  assert.deepEqual(cycle.tasks.map((task) => [task.kind, task.state]), [['framework', 'reported'], ['producer', 'report_rejected']]);
  assert.equal(cycle.tasks[1].rejection.failure.code, 'ROLE_FILE_OUTSIDE_PRODUCTION');
  assert.equal(cycle.tasks[1].report, null);
  assert.ok(h.prompts[1].includes(`production/${cycle.id}/q1/`), 'the producer is told its assigned directory before starting');
  assert.equal(mission.inquiryArtifacts.some((item) => item.kind === 'producer'), false);
  assert.equal(mission.inquiryRetainedFiles.some((item) => item.relative === 'producer-root-notes.txt'), false);
  assert.equal(existsSync(path.join(h.workspace, 'producer-root-notes.txt')), true, 'rejection leaves the submitted work untouched rather than deleting it');
  assert.equal(mission.ledger.integrity.ok, true);
});

test('a verifier cannot turn an assigned-path directory junction to outside bytes into a fresh artifact', async (t) => {
  const h = fixtureHarness(t, 'verifier-junction-outside');
  const outside = path.join(h.root, 'outside-artifacts', 'check.txt');
  const outsideBefore = digestFile(outside);
  await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'ROLE_FILE_OUTSIDE_WORKSPACE');
  assert.equal(h.prompts.length, 3, 'the rejected verifier stops before synthesis');
  const mission = readInquiryMission(h);
  const cycle = mission.meta.cycles[0];
  assert.equal(cycle.status, 'blocked');
  assert.deepEqual(cycle.tasks.map((task) => [task.kind, task.state]), [['framework', 'reported'], ['producer', 'reported'], ['verifier', 'report_rejected']]);
  assert.equal(cycle.tasks[2].rejection.failure.code, 'ROLE_FILE_OUTSIDE_WORKSPACE');
  assert.equal(cycle.tasks[2].report, null);
  assert.equal(cycle.synthesis, null);
  assert.equal(mission.inquiryArtifacts.some((item) => path.relative(h.workspace, item.path).split(path.sep).includes('verification')), false,
    'no verifier-path artifact was materialized inside this test workspace, regardless of the test runner directory name');
  assert.equal(mission.inquiryRetainedFiles.some((item) => item.sha256 === outsideBefore.sha256), false, 'outside bytes were not retained as verifier evidence');
  assert.deepEqual(digestFile(outside), outsideBefore);
  assert.equal(mission.ledger.integrity.ok, true);
});

test('a verifier cannot adopt preexisting workspace bytes through an assigned-path directory junction', async (t) => {
  const h = fixtureHarness(t, 'verifier-junction-inside');
  const preexisting = path.join(h.workspace, 'preexisting-inside', 'check.txt');
  const preexistingBefore = digestFile(preexisting);
  await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'ROLE_FILE_NOT_REGULAR');
  assert.equal(h.prompts.length, 3);
  const mission = readInquiryMission(h);
  const cycle = mission.meta.cycles[0];
  assert.equal(cycle.status, 'blocked');
  assert.equal(cycle.tasks[2].state, 'report_rejected');
  assert.equal(cycle.tasks[2].rejection.failure.code, 'ROLE_FILE_NOT_REGULAR');
  assert.equal(cycle.tasks[2].report, null);
  assert.equal(cycle.synthesis, null);
  assert.equal(mission.inquiryArtifacts.some((item) => path.relative(h.workspace, item.path).split(path.sep).includes('verification')), false,
    'no verifier-path artifact was materialized inside this test workspace, regardless of the test runner directory name');
  assert.equal(mission.inquiryRetainedFiles.some((item) => item.sha256 === preexistingBefore.sha256), false);
  assert.deepEqual(digestFile(preexisting), preexistingBefore);
  assert.equal(mission.ledger.integrity.ok, true);
});

test('a verifier cannot adopt a preexisting case-colliding sibling artifact on a case-sensitive NTFS workspace', async (t) => {
  const unavailable = caseSensitiveFixtureUnavailable();
  if (unavailable) {
    t.skip(unavailable);
    return;
  }
  const h = fixtureHarness(t, 'verifier-case-sensitive-sibling');
  await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'ROLE_FILE_OUTSIDE_VERIFICATION');
  assert.equal(h.prompts.length, 3, 'the rejected verifier stops before synthesis');
  const mission = readInquiryMission(h);
  const cycle = mission.meta.cycles[0];
  const sibling = path.join(h.workspace, 'verification', cycle.id.toUpperCase(), 'q1', 'check.txt');
  const siblingBefore = digestFile(sibling);
  assert.equal(siblingBefore.bytes, 78);
  assert.equal(siblingBefore.sha256, '9f900a5799f12525ba5d7a72b6390ee20343d81ec78e1843d6d3a972bbbe2536');
  assert.equal(cycle.status, 'blocked');
  assert.deepEqual(cycle.tasks.map((task) => [task.kind, task.state]), [['framework', 'reported'], ['producer', 'reported'], ['verifier', 'report_rejected']]);
  assert.equal(cycle.tasks[2].rejection.failure.code, 'ROLE_FILE_OUTSIDE_VERIFICATION');
  assert.equal(cycle.tasks[2].report, null);
  assert.equal(cycle.synthesis, null);
  assert.equal(mission.inquiryArtifacts.filter((item) => item.kind === 'verifier').length, 0);
  assert.equal(mission.inquiryRetainedFiles.some((item) => item.sha256 === siblingBefore.sha256), false, 'sibling bytes were not retained as verifier evidence');
  assert.deepEqual(digestFile(sibling), siblingBefore);
  assert.equal(mission.ledger.integrity.ok, true);
});

test('a verifier record that only mentions the producer report path in write content or a shell description is not a successful report read', async (t) => {
  for (const mode of ['verifier-write-content-mentions-report', 'verifier-description-mentions-report']) {
    const h = fixtureHarness(t, mode);
    await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'VERIFIER_DID_NOT_READ_REPORT', mode);
    assert.equal(h.prompts.length, 3, `${mode}: the rejected verifier stops before synthesis`);
    const mission = readInquiryMission(h);
    const cycle = mission.meta.cycles[0];
    assert.equal(cycle.status, 'blocked', mode);
    assert.deepEqual(cycle.tasks.map((task) => [task.kind, task.state]), [['framework', 'reported'], ['producer', 'reported'], ['verifier', 'report_rejected']], mode);
    assert.equal(cycle.tasks[2].rejection.failure.code, 'VERIFIER_DID_NOT_READ_REPORT', mode);
    assert.equal(cycle.tasks[2].report, null, mode);
    assert.equal(cycle.synthesis, null, mode);
    assert.equal(mission.inquiryArtifacts.filter((item) => item.kind === 'verifier').length, 0, mode);
    assert.equal(mission.ledger.integrity.ok, true, mode);
  }
});

test('a successful read of a neighboring file whose name contains the producer report path does not count as reading the report', async (t) => {
  const h = fixtureHarness(t, 'verifier-reads-neighbor-file');
  await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'VERIFIER_DID_NOT_READ_REPORT');
  assert.equal(h.prompts.length, 3);
  const mission = readInquiryMission(h);
  const cycle = mission.meta.cycles[0];
  assert.equal(cycle.status, 'blocked');
  assert.equal(cycle.tasks[2].state, 'report_rejected');
  assert.equal(cycle.tasks[2].rejection.failure.code, 'VERIFIER_DID_NOT_READ_REPORT');
  assert.equal(cycle.tasks[2].report, null);
  assert.equal(cycle.synthesis, null);
  assert.equal(mission.inquiryArtifacts.filter((item) => item.kind === 'verifier').length, 0);
  assert.equal(mission.ledger.integrity.ok, true);
});

test('a read call with no matching result cannot borrow the verifier write success', async (t) => {
  const h = fixtureHarness(t, 'verifier-read-without-result');
  await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'VERIFIER_DID_NOT_READ_REPORT');
  assert.equal(h.prompts.length, 3);
  const mission = readInquiryMission(h);
  const cycle = mission.meta.cycles[0];
  assert.equal(cycle.status, 'blocked');
  assert.equal(cycle.tasks[2].state, 'report_rejected');
  assert.equal(cycle.tasks[2].rejection.failure.code, 'VERIFIER_DID_NOT_READ_REPORT');
  assert.equal(cycle.tasks[2].report, null);
  assert.equal(cycle.synthesis, null);
  assert.equal(mission.inquiryArtifacts.filter((item) => item.kind === 'verifier').length, 0);
  assert.equal(mission.ledger.integrity.ok, true);
});

test('official shell terminal failure markers returned with isError false are not successful tool work', async (t) => {
  for (const mode of Object.keys(shellFailureMarkerFixtures)) {
    const h = fixtureHarness(t, mode);
    await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'ROLE_DID_NOT_USE_TOOLS', mode);
    assert.equal(h.prompts.length, 2, `${mode}: the rejected producer stops before verification`);
    const mission = readInquiryMission(h);
    const cycle = mission.meta.cycles[0];
    assert.equal(cycle.status, 'blocked', mode);
    assert.deepEqual(cycle.tasks.map((task) => [task.kind, task.state]), [['framework', 'reported'], ['producer', 'report_rejected']], mode);
    assert.equal(cycle.tasks[1].rejection.failure.code, 'ROLE_DID_NOT_USE_TOOLS', mode);
    assert.equal(cycle.tasks[1].report, null, mode);
    assert.equal(cycle.synthesis, null, mode);
    assert.equal(mission.ledger.integrity.ok, true, mode);
  }
});

test('background launches and job-control receipts do not satisfy tool work until a successful terminal job_output', async (t) => {
  for (const [mode, fixture] of Object.entries(backgroundJobFixtures).filter(([, item]) => !item.accepted)) {
    const h = fixtureHarness(t, mode);
    await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'ROLE_DID_NOT_USE_TOOLS', mode);
    assert.equal(h.prompts.length, 2, `${mode}: the rejected producer stops before verification`);
    const mission = readInquiryMission(h);
    const cycle = mission.meta.cycles[0];
    assert.equal(cycle.status, 'blocked', mode);
    assert.deepEqual(cycle.tasks.map((task) => [task.kind, task.state]), [['framework', 'reported'], ['producer', 'report_rejected']], mode);
    assert.equal(cycle.tasks[1].rejection.failure.code, 'ROLE_DID_NOT_USE_TOOLS', mode);
    assert.equal(cycle.tasks[1].report, null, mode);
    assert.equal(cycle.synthesis, null, mode);
    assert.equal(mission.ledger.integrity.ok, true, mode);
  }
});

test('a background or promoted shell job counts as successful work only after job_output reports completed exit zero without notes', async (t) => {
  for (const [mode, fixture] of Object.entries(backgroundJobFixtures).filter(([, item]) => item.accepted)) {
    const h = fixtureHarness(t, mode);
    const result = await h.run();
    assert.equal(result.meta.cycles[0].status, 'awaiting_human', mode);
    assert.equal(h.prompts.length, 4, mode);
    const artifact = JSON.parse(readFileSync(result.meta.cycles[0].tasks[1].report.artifact.path, 'utf8'));
    const observedCalls = 1 + (fixture.reads?.length ?? (fixture.terminal ? 1 : 0));
    assert.deepEqual(artifact.toolWork, { observedCalls, successfulCalls: 1, successfulCallIds: fixture.successfulCallIds }, `${mode}: launch/pending reads are not successes; only the identified clean terminal zero-exit read is`);
    assert.equal(result.ledger.integrity.ok, true, mode);
  }
});

test('rc4 structured job receipts separate real terminal outcomes from literal output, including non-shell background jobs', async (t) => {
  for (const [mode, fixture] of Object.entries(rc4StructuredJobFixtures).filter(([, item]) => item.accepted)) {
    const h = fixtureHarness(t, mode);
    const result = await h.run();
    assert.equal(result.meta.cycles[0].status, 'awaiting_human', mode);
    assert.equal(h.prompts.length, 4, mode);
    const artifact = JSON.parse(readFileSync(result.meta.cycles[0].tasks[1].report.artifact.path, 'utf8'));
    assert.deepEqual(artifact.toolWork, {
      observedCalls: fixture.observedCalls,
      successfulCalls: fixture.successfulCalls,
      successfulCallIds: fixture.successfulCallIds,
    }, `${mode}: only the typed terminal outcome, never a launch or raw marker-shaped stdout, counts as work`);
    assert.equal(result.ledger.integrity.ok, true, mode);
  }
});

test('rc4 structured job receipts reject nonzero, failed or cancelled jobs even when rendered output looks successful', async (t) => {
  for (const [mode, fixture] of Object.entries(rc4StructuredJobFixtures).filter(([, item]) => !item.accepted)) {
    const h = fixtureHarness(t, mode);
    await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'ROLE_DID_NOT_USE_TOOLS', mode);
    assert.equal(h.prompts.length, 2, `${mode}: the rejected producer stops before verification`);
    const mission = readInquiryMission(h);
    const cycle = mission.meta.cycles[0];
    assert.equal(cycle.status, 'blocked', mode);
    assert.deepEqual(cycle.tasks.map((task) => [task.kind, task.state]), [['framework', 'reported'], ['producer', 'report_rejected']], mode);
    assert.equal(cycle.tasks[1].rejection.failure.code, 'ROLE_DID_NOT_USE_TOOLS', mode);
    assert.equal(cycle.tasks[1].report, null, mode);
    assert.equal(cycle.synthesis, null, mode);
    assert.equal(mission.ledger.integrity.ok, true, mode);
  }
});

test('an official successful read of the registered producer report through a leading home alias counts as reading it', async (t) => {
  const modes = ['verifier-read-home-alias-slash'];
  if (process.platform === 'win32') modes.push('verifier-read-home-alias-backslash');
  for (const mode of modes) {
    const h = fixtureHarness(t, mode);
    const result = await h.run();
    assert.equal(result.meta.cycles[0].status, 'awaiting_human', mode);
    assert.equal(h.prompts.length, 4, mode);
    const artifactPath = result.meta.cycles[0].tasks[2].report.artifact.path;
    const artifact = JSON.parse(readFileSync(artifactPath, 'utf8'));
    assert.deepEqual(artifact.toolWork, { observedCalls: 2, successfulCalls: 2, successfulCallIds: ['fixture-call', 'fixture-write'], readProducerReport: true }, mode);
    assert.equal(result.ledger.integrity.ok, true, mode);
  }
});

test('an official read whose quoted file text contains a shell exit marker is still a successful report read', async (t) => {
  const h = fixtureHarness(t, 'verifier-read-quotes-exit-marker');
  const result = await h.run();
  assert.equal(result.meta.cycles[0].status, 'awaiting_human');
  assert.equal(h.prompts.length, 4);
  const artifactPath = result.meta.cycles[0].tasks[2].report.artifact.path;
  const artifact = JSON.parse(readFileSync(artifactPath, 'utf8'));
  assert.deepEqual(artifact.toolWork, { observedCalls: 2, successfulCalls: 2, successfulCallIds: ['fixture-call', 'fixture-write'], readProducerReport: true });
  assert.equal(result.ledger.integrity.ok, true);
});

test('a role cannot redirect Folio materialized reports outside the workspace through a junction in its own .folio directory', async (t) => {
  const h = fixtureHarness(t, 'verifier-folio-junction-outside');
  await assert.rejects(h.run(), (error) => error.code === 'INQUIRY_REPORT_REJECTED' && error.details.cause.code === 'REPORT_DIRECTORY_NOT_REGULAR');
  assert.equal(h.prompts.length, 3);
  assert.ok(h.relocatedReportDirectory, 'the fixture moved the earlier reports before placing the junction');
  const relocated = readdirSync(h.relocatedReportDirectory).filter((name) => name.endsWith('.json'));
  assert.equal(relocated.length, 2, 'the framework and producer reports moved with the directory, but no verifier report was materialized outside');
  assert.equal(relocated.some((name) => name.includes('-verifier-')), false);
  const mission = readInquiryMission(h);
  const cycle = mission.meta.cycles[0];
  assert.equal(cycle.status, 'blocked');
  assert.deepEqual(cycle.tasks.map((task) => [task.kind, task.state]), [['framework', 'reported'], ['producer', 'reported'], ['verifier', 'report_rejected']]);
  assert.equal(cycle.tasks[2].rejection.failure.code, 'REPORT_DIRECTORY_NOT_REGULAR');
  assert.equal(cycle.tasks[2].report, null);
  assert.equal(cycle.synthesis, null);
  assert.equal(mission.inquiryArtifacts.filter((item) => item.kind === 'verifier').length, 0);
  assert.deepEqual(mission.inquiryRetainedFiles.map((item) => item.role), ['materialized-report', 'materialized-report'], 'the rejected verifier report and its listed file were not retained');
  assert.equal(mission.ledger.integrity.ok, true);
});

test('Folio refuses to stage explicit source snapshots through a preexisting junction in the mission input path and succeeds after restoring an ordinary directory', async (t) => {
  const h = fixtureHarness(t);
  const first = await h.run();
  const missionId = first.mission.id;
  const store = new FolioStore(databaseFile(h.home));
  try {
    new OuterLedger(store).recordInquiryDecision(missionId, {
      cycleId: first.meta.cycles[0].id, outcome: 'continue', selectedOption: 1, rationale: '夹具：显式继续下一轮以检查带来源的快照路径闸门。',
    });
  } finally {
    store.close();
  }
  const sourceFile = path.join(h.workspace, 'later-input.txt');
  writeFileSync(sourceFile, 'explicit follow-up input bytes; this fixture must not be copied outside the workspace\n');
  const original = digestFile(sourceFile);
  const inputsDirectory = path.join(h.workspace, '.folio', missionId, 'inputs');
  const outsideInputs = path.join(h.root, 'outside-source-snapshots');
  mkdirSync(outsideInputs);
  symlinkSync(outsideInputs, inputsDirectory, process.platform === 'win32' ? 'junction' : 'dir');

  await assert.rejects(h.run({ missionId, sources: [sourceFile] }), { code: 'SOURCE_SNAPSHOT_DIRECTORY_NOT_REGULAR' });
  assert.equal(h.prompts.length, 4, 'the refused staging starts no role and opens no cycle');
  assert.deepEqual(readdirSync(outsideInputs), [], 'no snapshot bytes were written through the junction');
  assert.deepEqual(digestFile(sourceFile), original);
  const blocked = readInquiryMission(h, missionId);
  assert.equal(blocked.meta.cycles.length, 1);
  assert.equal(blocked.inquirySources.length, 0);
  assert.equal(blocked.ledger.integrity.ok, true);

  rmSync(inputsDirectory, { recursive: true, force: true });
  assert.equal(existsSync(outsideInputs), true);
  const resumed = await h.run({ missionId, sources: [sourceFile] });
  assert.equal(h.prompts.length, 8);
  assert.equal(resumed.meta.cycles.length, 2);
  const second = resumed.meta.cycles[1];
  assert.equal(second.sources.length, 1);
  assert.ok(second.sources[0].snapshot.startsWith(path.join(inputsDirectory) + path.sep));
  assert.deepEqual(digestFile(second.sources[0].snapshot), original);
  assert.deepEqual(readdirSync(outsideInputs), []);
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('an explicit human direction opens a linked follow-up round in the same mission, passing prior work only as revisable material', async (t) => {
  const h = fixtureHarness(t);
  const first = await h.run();
  const missionId = first.mission.id;
  const firstCycle = first.meta.cycles[0];
  let decision;
  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    assert.throws(() => ledger.recordInquiryDecision(missionId, { cycleId: firstCycle.id, outcome: 'continue' }), { code: 'INQUIRY_CONTINUATION_NEEDS_DIRECTION' });
    assert.throws(() => ledger.recordInquiryDecision(missionId, { cycleId: firstCycle.id, outcome: 'continue', selectedOption: 3 }), { code: 'INQUIRY_OPTION_INVALID' });
    assert.throws(() => ledger.recordInquiryDecision(missionId, { cycleId: firstCycle.id, outcome: 'continue', selectedOption: 0 }), { code: 'INQUIRY_OPTION_INVALID' });
    assert.throws(() => ledger.recordInquiryDecision(missionId, { cycleId: firstCycle.id, outcome: 'accept', selectedOption: 1 }), { code: 'INQUIRY_OPTION_REQUIRES_CONTINUATION' });
    assert.throws(() => ledger.openInquiryCycle(missionId, { title: '提前续轮' }), { code: 'INQUIRY_ALREADY_OPEN' });
    assert.equal(ledger.getMission(missionId).meta.cycles[0].decision, null, 'invalid human inputs leave the awaiting cycle untouched');
    decision = ledger.recordInquiryDecision(missionId, {
      cycleId: firstCycle.id, outcome: 'continue', selectedOption: 1,
      rationale: '继续检验覆盖面，但不能把夹具计数当作现实质量。',
    });
  } finally {
    store.close();
  }
  assert.deepEqual(decision.selectedOption, { index: 1, label: '继续检验', consequence: '投入下一轮工作' });

  await assert.rejects(h.run({ missionId, goal: '另换一个目标' }), { code: 'INVALID_ARGUMENT' });
  assert.equal(h.prompts.length, 4, 'a rejected continuation starts no DSH session');
  const continued = await h.run({ missionId });
  assert.equal(h.prompts.length, 8);
  assert.equal(new Set(h.sessions).size, 8, 'both rounds keep separate official session identities');
  assert.equal(continued.mission.id, missionId);
  assert.equal(continued.mission.brief, goal);
  assert.equal(continued.meta.cycles.length, 2);
  const [oldCycle, second] = continued.meta.cycles;
  assert.equal(oldCycle.id, firstCycle.id);
  assert.equal(oldCycle.ordinal, 1);
  assert.equal(oldCycle.status, 'decided');
  assert.equal(oldCycle.followsCycleId, null);
  assert.equal(oldCycle.selectedOption, undefined, 'the decision snapshot lives on the decision, not on the synthesis claim');
  assert.deepEqual(oldCycle.decision.selectedOption, decision.selectedOption);
  assert.equal(second.ordinal, 2);
  assert.equal(second.status, 'awaiting_human');
  assert.equal(second.id === oldCycle.id, false);
  assert.equal(second.goal, goal);
  assert.equal(second.followsCycleId, oldCycle.id);
  assert.equal(second.followsDecisionId, decision.decisionId);
  assert.equal(second.decision, null);
  assert.equal(second.tasks.length, 4);
  assert.equal(new Set(second.tasks.map((task) => task.runId)).size, 4);
  assert.ok(second.tasks.every((task) => !oldCycle.tasks.some((oldTask) => oldTask.runId === task.runId)));
  assert.ok(second.tasks.every((task) => task.run.status === 'returned'));
  assert.equal(continued.runs.length, 8);
  assert.equal(continued.meta.cycles.flatMap((cycle) => cycle.tasks).filter((task) => task.report).length, 8);

  const framePrompt = h.prompts[4];
  assert.ok(framePrompt.includes('同一个总体任务的后续轮次，不是另起任务'));
  assert.ok(framePrompt.includes(oldCycle.id));
  assert.ok(framePrompt.includes('把“覆盖面”从感觉改成可计数的一项'), 'the next frame sees the earlier synthesis as revisable material');
  assert.ok(framePrompt.includes('第 1 个方向：“继续检验”'));
  assert.ok(framePrompt.includes('继续检验覆盖面，但不能把夹具计数当作现实质量。'));
  assert.ok(framePrompt.includes('不是认识正确或值得接受的证据'));
  assert.ok(framePrompt.includes(goal), 'the original aim remains verbatim');
  assert.ok(h.prompts[5].includes('单独返回不等于已经核验'), 'the revised frame is passed to the new producer');
  assert.ok(h.prompts[5].includes(goal), 'the new producer still receives the original aim');
  assert.ok(h.prompts[6].includes(`verification/${second.id}/q1/`), 'a follow-up verifier gets a fresh cycle-specific directory');
  assert.equal(h.prompts[6].includes(`verification/${oldCycle.id}/q1/`), false);
  const synthesisPrompt = h.prompts[7];
  assert.ok(synthesisPrompt.includes('后续轮次'));
  assert.ok(synthesisPrompt.includes(oldCycle.id));
  assert.ok(synthesisPrompt.includes('把“覆盖面”从感觉改成可计数的一项'));
  assert.ok(synthesisPrompt.includes('第 1 个综合方向：“继续检验”'));
  assert.ok(synthesisPrompt.includes('不要把人的选择当成证据'));
  assert.equal(continued.ledger.integrity.ok, true);
  assert.deepEqual(continued.meta.cycles.map((cycle) => cycle.tasks.filter((task) => task.report).flatMap((task) => task.report.supportingFiles ?? []).length), [1, 1], 'each round registered its own fresh verifier artifact');
  assert.equal(continued.inquiryArtifacts.length, 10);
  assert.ok(continued.inquiryArtifacts.every((item) => item.status === 'unchanged'));
});

test('accepting, stopping or rejecting a round never opens another inquiry even when an API caller tries', async (t) => {
  for (const outcome of ['accept', 'stop', 'reject']) {
    const h = fixtureHarness(t);
    const first = await h.run();
    const missionId = first.mission.id;
    const cycle = first.meta.cycles[0];
    const store = new FolioStore(databaseFile(h.home));
    try {
      const ledger = new OuterLedger(store);
      ledger.recordInquiryDecision(missionId, { cycleId: cycle.id, outcome, rationale: `夹具人工作业：${outcome}` });
      assert.throws(() => ledger.openInquiryCycle(missionId), { code: 'INQUIRY_PREVIOUS_NOT_CONTINUED' });
    } finally {
      store.close();
    }
    await assert.rejects(h.run({ missionId }), { code: 'INQUIRY_PREVIOUS_NOT_CONTINUED' });
    assert.equal(h.prompts.length, 4, `${outcome} must not launch another DSH role`);
  }
});

test('an explicit source is snapshotted once, shown with its digest to both working roles and remains the registered bytes', async (t) => {
  const h = fixtureHarness(t);
  const sourceFile = path.join(h.workspace, 'given-input.txt');
  const content = '原始输入：7 条观察；这是夹具字节，不是现实数据。\n';
  writeFileSync(sourceFile, content);
  const original = digestFile(sourceFile);
  const first = await h.run({ sources: [sourceFile] });
  const cycle = first.meta.cycles[0];
  assert.equal(cycle.sources.length, 1);
  const [source] = cycle.sources;
  assert.match(source.id, /^src_[0-9a-f-]+-1$/);
  assert.equal(source.name, 'given-input.txt');
  assert.equal(source.original, sourceFile);
  assert.equal(source.bytes, original.bytes);
  assert.equal(source.sha256, original.sha256);
  assert.notEqual(source.snapshot, sourceFile);
  assert.ok(source.snapshot.startsWith(path.join(h.workspace, '.folio', first.mission.id, 'inputs') + path.sep));
  assert.deepEqual(digestFile(source.snapshot), original);
  assert.equal(readFileSync(source.snapshot, 'utf8'), content);
  assert.equal(first.inquirySources.length, 1);
  assert.equal(first.inquirySources[0].status, 'unchanged');
  assert.equal(first.ledger.integrity.ok, true);

  const producerPrompt = h.prompts.find((text) => text.includes('承担工作包'));
  const verifierPrompt = h.prompts.find((text) => text.includes('独立核验角色'));
  for (const prompt of [producerPrompt, verifierPrompt]) {
    assert.ok(prompt.includes(source.snapshot));
    assert.ok(prompt.includes(source.sha256));
    assert.ok(prompt.includes('不要修改它们'));
  }
  assert.ok(verifierPrompt.includes('核验时回到同一组只读快照'));

  writeFileSync(sourceFile, '原路径在运行之后被外部改写，但不应改写已登记快照。\n');
  const store = new FolioStore(databaseFile(h.home));
  try {
    const after = new OuterLedger(store).getMission(first.mission.id);
    assert.equal(after.meta.cycles[0].sources[0].sha256, original.sha256);
    assert.equal(after.inquirySources[0].status, 'unchanged');
    assert.equal(after.ledger.integrity.ok, true);
  } finally {
    store.close();
  }
  assert.equal(readFileSync(source.snapshot, 'utf8'), content);
});

test('a role that changes the registered source snapshot is rejected and no later role is started', async (t) => {
  const h = fixtureHarness(t, 'producer-mutates-source');
  const sourceFile = path.join(h.workspace, 'protected-input.txt');
  writeFileSync(sourceFile, 'registered bytes\n');
  const original = digestFile(sourceFile);
  await assert.rejects(h.run({ sources: [sourceFile] }), (error) => {
    assert.equal(error.code, 'INQUIRY_REPORT_REJECTED');
    assert.equal(error.details.cause.code, 'SOURCE_SNAPSHOT_CHANGED');
    return true;
  });
  assert.equal(h.prompts.length, 2, 'only the frame and the mutating producer ran');
  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    const [listed] = ledger.listMissions();
    const mission = ledger.getMission(listed.id);
    const cycle = mission.meta.cycles[0];
    assert.equal(cycle.status, 'blocked');
    assert.deepEqual(cycle.tasks.map((task) => task.kind), ['framework', 'producer']);
    const producer = cycle.tasks[1];
    assert.equal(producer.state, 'report_rejected');
    assert.equal(producer.report, null);
    assert.equal(producer.rejection.failure.code, 'SOURCE_SNAPSHOT_CHANGED');
    assert.equal(mission.inquirySources[0].status, 'changed');
    assert.notEqual(mission.inquirySources[0].currentSha256, original.sha256);
    assert.equal(mission.ledger.integrity.ok, true);
    assert.equal(digestFile(sourceFile).sha256, original.sha256, 'the caller original was not the file changed');
  } finally {
    store.close();
  }
});

test('a verifier is rejected if its producer report drifted before it returned, and restored bytes permit explicit retry', async (t) => {
  const h = fixtureHarness(t, 'verifier-changes-producer-report');
  await assert.rejects(h.run(), (error) => {
    assert.equal(error.code, 'INQUIRY_REPORT_REJECTED');
    assert.equal(error.details.cause.code, 'INQUIRY_VERIFIER_INPUT_CHANGED');
    return true;
  });
  assert.equal(h.prompts.length, 3, 'framework, producer and verifier ran; synthesis was not started');
  const blocked = readInquiryMission(h);
  const missionId = blocked.mission.id;
  const cycle = blocked.meta.cycles[0];
  assert.equal(cycle.status, 'blocked');
  assert.deepEqual(cycle.tasks.map((task) => task.kind), ['framework', 'producer', 'verifier']);
  const producer = cycle.tasks[1];
  const verifier = cycle.tasks[2];
  assert.equal(verifier.state, 'report_rejected');
  assert.equal(verifier.run.status, 'returned');
  assert.equal(verifier.report, null);
  assert.equal(verifier.rejection.failure.code, 'INQUIRY_VERIFIER_INPUT_CHANGED');
  assert.ok(verifier.rejection.failure.message.includes(producer.report.artifact.path));
  assert.equal(cycle.synthesis, null);
  const originalArtifact = producer.report.artifact;
  const mutation = h.verifierMutation;
  assert.equal(mutation.kind, 'changed');
  assert.equal(mutation.target, originalArtifact.path);
  const observed = blocked.inquiryArtifacts.find((item) => item.taskId === producer.taskId && item.role === 'materialized-report');
  assert.equal(observed.status, 'changed');
  assert.equal(observed.recorded.sha256, originalArtifact.sha256);
  assert.notEqual(observed.currentSha256, originalArtifact.sha256);
  assert.equal(blocked.inquiryArtifacts.some((item) => item.taskId === verifier.taskId), false,
    'the rejected verifier has no registered report or supporting files');
  const firstVerificationFile = path.join(h.workspace, 'verification', cycle.id, 'q1', 'check.txt');
  assert.ok(existsSync(firstVerificationFile), 'the fixture verifier returned after writing its check');
  assert.equal(blocked.ledger.integrity.ok, true);

  await assert.rejects(h.retry(missionId), { code: 'INQUIRY_RETRY_ARTIFACT_CHANGED' });
  const stillBlocked = readInquiryMission(h, missionId);
  assert.equal(stillBlocked.ledger.events, blocked.ledger.events);
  assert.equal(stillBlocked.ledger.headHash, blocked.ledger.headHash);
  assert.equal(h.prompts.length, 3, 'a retry refused before claiming starts no role');

  writeFileSync(originalArtifact.path, mutation.original);
  const resumed = await h.retry(missionId);
  const finished = resumed.meta.cycles[0];
  assert.equal(finished.status, 'awaiting_human');
  assert.deepEqual(finished.tasks.map((task) => [task.kind, task.state, task.attempt]), [
    ['framework', 'reported', 1],
    ['producer', 'reported', 1],
    ['verifier', 'report_rejected', 1],
    ['verifier', 'reported', 2],
    ['synthesizer', 'reported', 1],
  ]);
  assert.equal(finished.tasks[1].taskId, producer.taskId);
  const retried = finished.tasks[3];
  assert.equal(retried.retryOfTaskId, verifier.taskId);
  assert.equal(retried.inquiryKey, producer.inquiryKey);
  assert.equal(h.prompts.length, 5, 'retry reruns the failed verifier and then the synthesis');
  assert.ok(h.prompts[3].includes(originalArtifact.sha256), 'the retried verifier is given the restored registered digest');
  assert.deepEqual(retried.report.supportingFiles.map((file) => file.relative),
    [path.join('verification', finished.id, 'q1', 'attempt-2', 'check.txt')]);
  assert.ok(existsSync(firstVerificationFile), 'the rejected attempt left its unregistered file untouched');
  assert.equal(resumed.inquiryArtifacts.find((item) => item.taskId === producer.taskId && item.role === 'materialized-report').status, 'unchanged');
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('missing registered producer supporting material also rejects the verifier and can be restored before retry', async (t) => {
  const h = fixtureHarness(t, 'verifier-deletes-producer-support');
  await assert.rejects(h.run(), (error) => {
    assert.equal(error.code, 'INQUIRY_REPORT_REJECTED');
    assert.equal(error.details.cause.code, 'INQUIRY_VERIFIER_INPUT_CHANGED');
    return true;
  });
  assert.equal(h.prompts.length, 3);
  const blocked = readInquiryMission(h);
  const missionId = blocked.mission.id;
  const cycle = blocked.meta.cycles[0];
  assert.equal(cycle.status, 'blocked');
  assert.deepEqual(cycle.tasks.map((task) => [task.kind, task.state]), [
    ['framework', 'reported'], ['producer', 'reported'], ['verifier', 'report_rejected'],
  ]);
  const producer = cycle.tasks[1];
  const verifier = cycle.tasks[2];
  assert.equal(producer.report.supportingFiles.length, 1);
  const support = producer.report.supportingFiles[0];
  assert.equal(path.normalize(support.relative), path.join('production', cycle.id, 'q1', 'notes.txt'),
    'a freshly written producer artifact is accepted under its cycle-specific production directory');
  assert.ok(h.prompts[2].includes(`- ${support.relative} · ${support.bytes} 字节 · SHA-256 ${support.sha256}`),
    'the verifier is shown the registered supporting-file size and digest');
  const mutation = h.verifierMutation;
  assert.equal(mutation.kind, 'deleted');
  assert.equal(mutation.target, support.path);
  assert.equal(verifier.rejection.failure.code, 'INQUIRY_VERIFIER_INPUT_CHANGED');
  assert.ok(verifier.rejection.failure.message.includes(support.path));
  assert.ok(verifier.rejection.failure.message.includes('supporting-file'));
  assert.ok(verifier.rejection.failure.message.includes('missing_or_unreadable'));
  const observed = blocked.inquiryArtifacts.find((item) => item.taskId === producer.taskId && item.role === 'supporting-file');
  assert.equal(observed.status, 'missing_or_unreadable');
  assert.equal(observed.recorded.sha256, support.sha256);
  const retained = blocked.inquiryRetainedFiles.find((item) => item.taskId === producer.taskId && item.role === 'supporting-file');
  assert.equal(retained.status, 'unchanged', 'deleting the workspace file must not delete Folio’s separately retained bytes');
  assert.notEqual(retained.path, support.path);
  assert.deepEqual(readFileSync(retained.path), mutation.original);
  assert.equal(blocked.inquiryArtifacts.find((item) => item.taskId === producer.taskId && item.role === 'materialized-report').status, 'unchanged');
  assert.equal(blocked.inquiryArtifacts.some((item) => item.taskId === verifier.taskId), false);
  assert.equal(cycle.synthesis, null);
  assert.equal(blocked.ledger.integrity.ok, true);

  writeFileSync(mutation.target, mutation.original);
  const resumed = await h.retry(missionId);
  assert.equal(resumed.meta.cycles[0].status, 'awaiting_human');
  assert.equal(resumed.meta.cycles[0].tasks.at(-1).kind, 'synthesizer');
  assert.equal(resumed.meta.cycles[0].tasks[3].attempt, 2);
  assert.equal(resumed.inquiryArtifacts.find((item) => item.taskId === producer.taskId && item.role === 'supporting-file').status, 'unchanged');
  assert.equal(resumed.inquiryRetainedFiles.find((item) => item.taskId === producer.taskId && item.role === 'supporting-file').status, 'unchanged');
  assert.deepEqual(readFileSync(retained.path), mutation.original);
  assert.equal(h.prompts.length, 5);
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('recorded reports and supporting files have independently inspectable copies under the home', async (t) => {
  const h = fixtureHarness(t);
  const finished = await h.run();
  assert.equal(finished.meta.cycles[0].status, 'awaiting_human');
  const retained = finished.inquiryRetainedFiles;
  assert.equal(retained.length, 5, 'four materialized reports and the verifier supporting file are retained');
  assert.deepEqual(retained.map((item) => [item.kind, item.role]).sort(), [
    ['framework', 'materialized-report'], ['producer', 'materialized-report'],
    ['synthesizer', 'materialized-report'], ['verifier', 'materialized-report'],
    ['verifier', 'supporting-file'],
  ]);
  const retainedDirectory = path.join(h.home, 'retained-files');
  for (const item of retained) {
    assert.equal(item.status, 'unchanged');
    assert.equal(item.path, path.join(retainedDirectory, item.sha256), 'the copy is addressed by the digest already recorded in the ledger');
    assert.notEqual(item.path, item.originalPath);
    assert.deepEqual(readFileSync(item.path), readFileSync(item.originalPath));
    assert.equal(digestFile(item.path).sha256, item.sha256);
    assert.equal(digestFile(item.path).bytes, item.bytes);
  }
  const producer = finished.meta.cycles[0].tasks[1];
  assert.equal(producer.report.artifact.retained.path,
    retained.find((item) => item.taskId === producer.taskId && item.role === 'materialized-report').path);

  const verifier = finished.meta.cycles[0].tasks[2];
  const support = retained.find((item) => item.taskId === verifier.taskId && item.role === 'supporting-file');
  const originalBytes = readFileSync(support.path);
  writeFileSync(support.originalPath, 'workspace copy rewritten after the report was recorded\n');
  let inspected = readInquiryMission(h, finished.mission.id);
  assert.equal(inspected.inquiryArtifacts.find((item) => item.taskId === verifier.taskId && item.role === 'supporting-file').status, 'changed');
  assert.equal(inspected.inquiryRetainedFiles.find((item) => item.taskId === verifier.taskId && item.role === 'supporting-file').status, 'unchanged');
  assert.deepEqual(readFileSync(support.path), originalBytes, 'the independent copy still contains the recorded bytes after workspace drift');

  writeFileSync(support.path, 'retained copy altered outside Folio\n');
  const producerArtifact = retained.find((item) => item.taskId === producer.taskId && item.role === 'materialized-report');
  rmSync(producerArtifact.path);
  inspected = readInquiryMission(h, finished.mission.id);
  assert.equal(inspected.inquiryRetainedFiles.find((item) => item.taskId === verifier.taskId && item.role === 'supporting-file').status, 'changed');
  assert.equal(inspected.inquiryRetainedFiles.find((item) => item.taskId === producer.taskId && item.role === 'materialized-report').status, 'missing_or_unreadable');
  assert.equal(inspected.inquiryArtifacts.find((item) => item.taskId === producer.taskId && item.role === 'materialized-report').status, 'unchanged');
  assert.equal(inspected.ledger.integrity.ok, true, 'observing changed or missing files does not rewrite the ledger');

  const beforeInquiryShow = sqliteFingerprint(h.home);
  const json = invokeCli(['inquiry', 'show', finished.mission.id, '--home', h.home, '--json']);
  assert.equal(json.status, 0, json.stderr);
  const shown = JSON.parse(json.stdout);
  assert.equal(shown.inquiryRetainedFiles.find((item) => item.taskId === verifier.taskId && item.role === 'supporting-file').status, 'changed');
  assert.equal(shown.inquiryRetainedFiles.find((item) => item.taskId === producer.taskId && item.role === 'materialized-report').status, 'missing_or_unreadable');
  const readable = invokeCli(['inquiry', 'show', finished.mission.id, '--home', h.home]);
  assert.equal(readable.status, 0, readable.stderr);
  assert.ok(readable.stdout.includes(`留存副本：支撑文件 · ${support.path} · 已改变`));
  assert.ok(readable.stdout.includes(`留存副本：规范化报告 · ${producerArtifact.path} · 缺失或不可读`));
  assert.deepEqual(sqliteFingerprint(h.home), beforeInquiryShow, 'inquiry show must not rewrite the SQLite files');
});

test('a report Folio cannot retain is rejected without a recorded report and can be explicitly retried', async (t) => {
  const h = fixtureHarness(t);
  writeFileSync(path.join(h.home, 'retained-files'), 'deliberate obstruction instead of a retention directory\n');
  await assert.rejects(h.run(), (error) => {
    assert.equal(error.code, 'INQUIRY_REPORT_REJECTED');
    assert.equal(error.details.cause.code, 'ROLE_FILE_NOT_RETAINED');
    return true;
  });
  assert.equal(h.prompts.length, 1);
  const blocked = readInquiryMission(h);
  const missionId = blocked.mission.id;
  assert.equal(blocked.ledger.integrity.ok, true);
  assert.deepEqual(blocked.meta.cycles[0].tasks.map((task) => [task.kind, task.state]), [['framework', 'report_rejected']]);
  assert.equal(blocked.meta.cycles[0].tasks[0].rejection.failure.code, 'ROLE_FILE_NOT_RETAINED');
  assert.equal(blocked.meta.cycles[0].frame, null);
  assert.deepEqual(blocked.inquiryRetainedFiles, []);
  assert.equal(blocked.inquiryArtifacts.length, 0);

  rmSync(path.join(h.home, 'retained-files'));
  const resumed = await h.retry(missionId);
  assert.equal(resumed.meta.cycles[0].status, 'awaiting_human');
  const oldFramework = resumed.meta.cycles[0].tasks[0];
  assert.equal(oldFramework.attempt, 1);
  assert.equal(oldFramework.state, 'report_rejected');
  assert.ok(oldFramework.supersededByTaskId);
  const currentFramework = resumed.meta.cycles[0].tasks.find((task) => task.kind === 'framework' && !task.supersededByTaskId);
  assert.equal(currentFramework.attempt, 2);
  assert.equal(currentFramework.state, 'reported');
  assert.equal(resumed.inquiryRetainedFiles.length, 5);
  assert.ok(resumed.inquiryRetainedFiles.every((item) => item.status === 'unchanged'));
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('unreadable and duplicate source paths are refused before a mission or cycle is opened', async (t) => {
  const h = fixtureHarness(t);
  const sourceFile = path.join(h.workspace, 'one-input.txt');
  writeFileSync(sourceFile, 'one source\n');
  await assert.rejects(h.run({ sources: [path.join(h.workspace, 'missing.txt')] }), { code: 'SOURCE_UNREADABLE' });
  await assert.rejects(h.run({ sources: [h.workspace] }), { code: 'SOURCE_UNREADABLE' });
  await assert.rejects(h.run({ sources: [sourceFile, sourceFile] }), { code: 'DUPLICATE_SOURCE' });
  await assert.rejects(h.run({ sources: sourceFile }), { code: 'INVALID_ARGUMENT' });
  assert.equal(h.prompts.length, 0);
  const store = new FolioStore(databaseFile(h.home));
  try {
    assert.deepEqual(new OuterLedger(store).listMissions(), []);
  } finally {
    store.close();
  }
});

test('source labels and paths keep literal trailing Unicode whitespace through snapshotting and projection', async (t) => {
  const h = fixtureHarness(t);
  const names = ['data\u3000', '\u3000\u3000'];
  const files = names.map((name) => path.join(h.workspace, name));
  for (const [index, file] of files.entries()) writeFileSync(file, `literal whitespace source ${index + 1}\n`);
  const observed = files.map((file) => digestFile(file));
  const mission = await h.run({ sources: files });
  const sources = mission.meta.cycles[0].sources;
  assert.equal(sources.length, 2);
  for (const [index, source] of sources.entries()) {
    assert.equal(source.name, names[index], 'the display label is not trimmed');
    assert.equal(source.original, files[index], 'the original path is not trimmed');
    assert.equal(source.sha256, observed[index].sha256);
    assert.equal(path.basename(source.snapshot), `${String(index + 1).padStart(2, '0')}-${names[index]}`);
    assert.deepEqual(digestFile(source.snapshot), observed[index]);
    assert.equal(mission.inquirySources[index].status, 'unchanged');
  }
  const producerPrompt = h.prompts.find((text) => text.includes('承担工作包'));
  const verifierPrompt = h.prompts.find((text) => text.includes('独立核验角色'));
  for (const source of sources) {
    assert.ok(producerPrompt.includes(source.snapshot));
    assert.ok(verifierPrompt.includes(source.snapshot));
  }
  const originalCwd = process.cwd();
  let relativeMission;
  try {
    process.chdir(h.workspace);
    relativeMission = await h.run({ sources: [names[1]] });
  } finally {
    process.chdir(originalCwd);
  }
  assert.notEqual(relativeMission.mission.id, mission.mission.id);
  assert.equal(relativeMission.meta.cycles[0].sources[0].name, names[1]);
  assert.equal(relativeMission.meta.cycles[0].sources[0].original, files[1]);
  assert.equal(relativeMission.inquirySources[0].status, 'unchanged');
});

test('a source registration failure rolls back cycle opening and does not strand the mission', async (t) => {
  const h = fixtureHarness(t);
  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    const missionId = ledger.createMission({ title: 'rollback fixture', brief: 'fixture goal', workspace: h.workspace, criteria: [] }).mission.id;
    const directory = path.join(h.workspace, '.folio', missionId, 'inputs', 'src_rollback_fixture');
    mkdirSync(directory, { recursive: true });
    const snapshot = path.join(directory, '01-fragile.txt');
    writeFileSync(snapshot, 'bytes observed before registration\n');
    const recorded = digestFile(snapshot);
    writeFileSync(snapshot, 'bytes changed before the cycle transaction commits\n');
    const eventsBeforeAttempt = ledger.getMission(missionId).ledger.events;
    assert.throws(() => ledger.openInquiryCycle(missionId, {
      title: 'must not survive',
      sources: [{ id: 'src_rollback_fixture-1', name: 'fragile.txt', original: path.join(h.workspace, 'fragile.txt'), snapshot, ...recorded }],
    }), { code: 'SOURCE_SNAPSHOT_CHANGED' });
    const rolledBack = ledger.getMission(missionId);
    assert.equal(rolledBack.meta.cycles.length, 0);
    assert.equal(rolledBack.inquirySources.length, 0);
    assert.equal(rolledBack.ledger.events, eventsBeforeAttempt, 'no cycle-opened or sources-recorded event survived the rollback');
    const cycle = ledger.openInquiryCycle(missionId, { title: 'opens normally afterwards' });
    assert.equal(cycle.ordinal, 1);
    assert.deepEqual(cycle.sources, []);
    assert.equal(ledger.getMission(missionId).ledger.integrity.ok, true);
  } finally {
    store.close();
  }
});

test('an explicit retry reruns only a rejected producer and finishes the same cycle with the same source snapshot', async (t) => {
  const h = fixtureHarness(t, 'producer-invalid-once');
  const input = path.join(h.workspace, 'literal-input.txt');
  writeFileSync(input, 'the same registered bytes before and after the retry\n');
  await assert.rejects(h.run({ sources: [input] }), { code: 'INQUIRY_REPORT_REJECTED' });
  const blocked = readInquiryMission(h);
  const missionId = blocked.mission.id;
  const before = blocked.meta.cycles[0];
  assert.equal(blocked.meta.cycles.length, 1);
  assert.equal(before.status, 'blocked');
  assert.deepEqual(before.tasks.map((task) => [task.kind, task.state]), [['framework', 'reported'], ['producer', 'report_rejected']]);
  const oldProducer = before.tasks[1];
  assert.equal(oldProducer.attempt, 1);
  assert.equal(oldProducer.supersededByTaskId, undefined);
  assert.equal(oldProducer.report, null);
  assert.equal(h.prompts.length, 2);

  const resumed = await h.retry(missionId);
  assert.equal(resumed.meta.cycles.length, 1, 'retry opens no new inquiry cycle');
  const after = resumed.meta.cycles[0];
  assert.equal(after.id, before.id);
  assert.equal(after.ordinal, 1);
  assert.equal(after.status, 'awaiting_human');
  assert.equal(after.decision, null, 'retry is not a human direction or acceptance');
  assert.deepEqual(after.tasks.map((task) => task.kind), ['framework', 'producer', 'producer', 'verifier', 'synthesizer']);
  const [framework, firstProducer, nextProducer] = after.tasks;
  assert.equal(framework.taskId, before.tasks[0].taskId);
  assert.equal(firstProducer.taskId, oldProducer.taskId);
  assert.equal(firstProducer.state, 'report_rejected');
  assert.equal(firstProducer.supersededByTaskId, nextProducer.taskId);
  assert.equal(nextProducer.retryOfTaskId, oldProducer.taskId);
  assert.equal(nextProducer.attempt, 2);
  assert.equal(nextProducer.state, 'reported');
  assert.notEqual(nextProducer.runId, oldProducer.runId);
  assert.notEqual(nextProducer.run.sessionId, oldProducer.run.sessionId);
  assert.equal(after.tasks[3].state, 'reported');
  assert.equal(after.tasks[4].state, 'reported');
  assert.equal(after.synthesis != null, true);
  assert.equal(resumed.ledger.integrity.ok, true);

  assert.equal(h.prompts.length, 5, 'retry runs producer, verifier and synthesis, but not the completed frame again');
  assert.deepEqual(h.prompts.slice(2).map(promptRole), ['producer', 'verifier', 'synthesizer']);
  assert.equal(h.prompts.filter((text) => promptRole(text) === 'framework').length, 1);
  const snapshotPath = before.sources[0].snapshot;
  assert.ok(h.prompts[2].includes(snapshotPath), 'the retried producer sees the same registered snapshot');
  assert.equal(resumed.inquirySources[0].snapshot, snapshotPath);
  assert.equal(resumed.inquirySources[0].status, 'unchanged');
  assert.equal(resumed.inquirySources[0].sha256, before.sources[0].sha256);

  const promptCount = h.prompts.length;
  await assert.rejects(h.retry(missionId), { code: 'INQUIRY_NOT_RETRYABLE' });
  assert.equal(h.prompts.length, promptCount, 'a completed cycle starts no duplicate role');
});

test('a retried verifier gets a fresh attempt directory and reuses the recorded producer instead of rerunning it', async (t) => {
  const h = fixtureHarness(t, 'verifier-writes-then-fails-once');
  await assert.rejects(h.run(), { code: 'INQUIRY_RUN_NOT_RETURNED' });
  const blocked = readInquiryMission(h);
  const missionId = blocked.mission.id;
  const before = blocked.meta.cycles[0];
  assert.equal(before.status, 'blocked');
  assert.deepEqual(before.tasks.map((task) => [task.kind, task.state]), [
    ['framework', 'reported'], ['producer', 'reported'], ['verifier', 'run_not_returned'],
  ]);
  const oldVerifier = before.tasks[2];
  const oldProducer = before.tasks[1];
  const oldFile = path.join(h.workspace, 'verification', before.id, 'q1', 'check.txt');
  assert.equal(existsSync(oldFile), true, 'the failed verifier did leave its first attempt file behind');
  writeFileSync(oldFile, 'leftover output from the failed verifier attempt\n');
  const leftoverDigest = digestFile(oldFile);
  assert.equal(h.prompts.length, 3);

  const resumed = await h.retry(missionId, { cycleId: before.id });
  const after = resumed.meta.cycles[0];
  assert.equal(after.status, 'awaiting_human');
  assert.equal(after.decision, null);
  assert.equal(after.tasks.length, 5);
  const producer = after.tasks.find((task) => task.kind === 'producer');
  assert.equal(producer.taskId, oldProducer.taskId);
  assert.deepEqual(producer.report.artifact, oldProducer.report.artifact);
  const [failedVerifier, verifier] = after.tasks.filter((task) => task.kind === 'verifier');
  assert.equal(failedVerifier.taskId, oldVerifier.taskId);
  assert.equal(failedVerifier.supersededByTaskId, verifier.taskId);
  assert.equal(failedVerifier.report, null);
  assert.equal(verifier.attempt, 2);
  assert.equal(verifier.state, 'reported');
  const expectedRelative = path.join('verification', before.id, 'q1', 'attempt-2', 'check.txt');
  assert.equal(path.normalize(verifier.report.supportingFiles[0].relative), expectedRelative);
  assert.equal(path.normalize(verifier.report.files[0]), expectedRelative);
  assert.equal(existsSync(verifier.report.supportingFiles[0].path), true);
  assert.deepEqual(digestFile(oldFile), leftoverDigest, 'the retry neither reuses nor rewrites the failed attempt output');
  assert.equal(h.prompts.filter((text) => promptRole(text) === 'producer').length, 1, 'the recorded producer was not rerun');
  assert.equal(h.prompts.length, 5, 'the retry adds only the verifier attempt and the previously unstarted synthesis');
  assert.ok(h.prompts[3].includes(`verification/${before.id}/q1/attempt-2/`));
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('an explicit retry after an invalid synthesis uses no new direction and reruns no earlier role', async (t) => {
  const h = fixtureHarness(t, 'synthesis-invalid-once');
  await assert.rejects(h.run(), { code: 'INQUIRY_REPORT_REJECTED' });
  const blocked = readInquiryMission(h);
  const missionId = blocked.mission.id;
  const before = blocked.meta.cycles[0];
  assert.equal(before.status, 'blocked');
  assert.deepEqual(before.tasks.map((task) => [task.kind, task.state]), [
    ['framework', 'reported'], ['producer', 'reported'], ['verifier', 'reported'], ['synthesizer', 'report_rejected'],
  ]);
  const oldSynthesis = before.tasks[3];
  assert.equal(oldSynthesis.run.status, 'returned');
  assert.equal(h.prompts.length, 4);

  const resumed = await h.retry(missionId);
  const after = resumed.meta.cycles[0];
  assert.equal(after.status, 'awaiting_human');
  assert.equal(after.decision, null);
  assert.equal(resumed.meta.cycles.length, 1);
  assert.deepEqual(after.tasks.map((task) => task.kind), ['framework', 'producer', 'verifier', 'synthesizer', 'synthesizer']);
  for (const index of [0, 1, 2]) {
    assert.equal(after.tasks[index].taskId, before.tasks[index].taskId);
    assert.deepEqual(after.tasks[index].report, before.tasks[index].report);
  }
  assert.equal(after.tasks[3].supersededByTaskId, after.tasks[4].taskId);
  assert.equal(after.tasks[4].retryOfTaskId, oldSynthesis.taskId);
  assert.equal(after.tasks[4].state, 'reported');
  assert.equal(h.prompts.length, 5);
  assert.equal(h.prompts.filter((text) => promptRole(text) === 'synthesizer').length, 2);
  assert.equal(h.prompts.filter((text) => promptRole(text) === 'producer').length, 1);
  assert.equal(h.prompts.filter((text) => promptRole(text) === 'verifier').length, 1);
  assert.equal(h.prompts.filter((text) => promptRole(text) === 'framework').length, 1);
  assert.equal(resumed.ledger.integrity.ok, true);

  const promptsNow = h.prompts.length;
  await assert.rejects(h.retry(missionId), { code: 'INQUIRY_NOT_RETRYABLE' });
  assert.equal(h.prompts.length, promptsNow);
});

test('a rejected framework can be explicitly retried without opening a new cycle or inventing a direction', async (t) => {
  const h = fixtureHarness(t, 'frame-invalid-once');
  await assert.rejects(h.run({ maxInquiries: 2 }), { code: 'INQUIRY_REPORT_REJECTED' });
  const blocked = readInquiryMission(h);
  const missionId = blocked.mission.id;
  const before = blocked.meta.cycles[0];
  assert.equal(before.status, 'blocked');
  assert.equal(before.frame, null);
  assert.equal(before.maxInquiries, 2);
  assert.deepEqual(before.tasks.map((task) => [task.kind, task.state]), [['framework', 'report_rejected']]);
  assert.equal(h.prompts.length, 1);

  const resumed = await h.retry(missionId);
  const after = resumed.meta.cycles[0];
  assert.equal(after.status, 'awaiting_human');
  assert.equal(after.decision, null);
  assert.equal(resumed.meta.cycles.length, 1);
  assert.equal(after.maxInquiries, 2);
  assert.equal(after.tasks.length, 5);
  const [oldFramework, newFramework] = after.tasks;
  assert.equal(oldFramework.state, 'report_rejected');
  assert.equal(oldFramework.supersededByTaskId, newFramework.taskId);
  assert.equal(newFramework.attempt, 2);
  assert.equal(newFramework.report.restatement, goal);
  assert.equal(h.prompts.length, 5, 'the retry reruns the framework and then the still-undone unchanged plan');
  assert.match(h.prompts[1], /给出 1–2 个工作包/);
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('only one retry can claim a blocked task, and a superseded task accepts no late report or failure', async (t) => {
  const h = fixtureHarness(t, 'producer-invalid-once');
  await assert.rejects(h.run(), { code: 'INQUIRY_REPORT_REJECTED' });
  const blocked = readInquiryMission(h);
  const cycleId = blocked.meta.cycles[0].id;
  const failed = blocked.meta.cycles[0].tasks[1];
  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    const eventCount = blocked.ledger.events;
    assert.throws(() => ledger.retryInquiryTask(blocked.mission.id, { cycleId, runId: 'run_missing_fixture' }), { code: 'RUN_NOT_IN_MISSION' });
    assert.equal(ledger.getMission(blocked.mission.id).ledger.events, eventCount, 'an invalid reservation claims nothing');
    const reserved = store.createRunForMission(blocked.mission.id, { provider: 'fixture', model: 'fixture' });
    const claimed = ledger.retryInquiryTask(blocked.mission.id, { cycleId, runId: reserved.id });
    assert.equal(claimed.retryOfTaskId, failed.taskId);
    assert.equal(claimed.attempt, 2);
    assert.equal(claimed.runId, reserved.id);
    assert.equal(claimed.run.status, 'prepared');
    assert.equal(claimed.state, 'running', 'an attached reservation has not failed before it could start');
    assert.equal(ledger.getMission(blocked.mission.id).meta.cycles[0].status, 'working');
    assert.equal(ledger.getMission(blocked.mission.id).ledger.events, eventCount + 2, 'task and run attachment commit together');
    assert.throws(() => ledger.retryInquiryTask(blocked.mission.id, { cycleId, runId: reserved.id }), { code: 'INQUIRY_NOT_RETRYABLE' });
    assert.equal(ledger.getMission(blocked.mission.id).ledger.events, eventCount + 2, 'the losing claim appends nothing');
    assert.throws(() => ledger.rejectInquiryReport(blocked.mission.id, {
      cycleId, taskId: failed.taskId, runId: failed.runId,
      failure: { code: 'LATE_REJECTION', message: 'must not alter a superseded attempt' },
    }), { code: 'INQUIRY_TASK_SUPERSEDED' });
    assert.throws(() => ledger.recordInquiryReport(blocked.mission.id, {
      cycleId, taskId: failed.taskId, runId: failed.runId, report: producerFixture(), reportKind: 'producer',
      artifact: { path: path.join(h.workspace, 'late.json'), sha256: '0'.repeat(64), bytes: 1 },
    }), { code: 'INQUIRY_TASK_SUPERSEDED' });
    assert.equal(ledger.getMission(blocked.mission.id).ledger.integrity.ok, true);
  } finally {
    store.close();
  }
});

test('a retry with an already aborted signal claims nothing and leaves the blocked failure available', async (t) => {
  const h = fixtureHarness(t, 'producer-invalid-once');
  await assert.rejects(h.run(), { code: 'INQUIRY_REPORT_REJECTED' });
  const before = readInquiryMission(h);
  const missionId = before.mission.id;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(h.retry(missionId, { signal: controller.signal }), { code: 'ABORTED_BEFORE_RUN' });
  const after = readInquiryMission(h, missionId);
  assert.equal(after.meta.cycles[0].status, 'blocked');
  assert.equal(after.meta.cycles[0].tasks.length, 2, 'no replacement attempt was recorded');
  assert.equal(after.ledger.events, before.ledger.events);
  assert.equal(h.prompts.length, 2);

  const resumed = await h.retry(missionId);
  assert.equal(resumed.meta.cycles[0].status, 'awaiting_human');
  assert.equal(resumed.meta.cycles[0].decision, null);
  const replacement = resumed.meta.cycles[0].tasks.find((task) => task.retryOfTaskId);
  assert.equal(replacement.attempt, 2);
  assert.equal(replacement.state, 'reported');
  assert.equal(h.prompts.length, 5);
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('a progress callback failure after the atomic reservation leaves a retryable terminal failure, not a stranded planned task', async (t) => {
  const h = fixtureHarness(t, 'producer-invalid-once');
  await assert.rejects(h.run(), { code: 'INQUIRY_REPORT_REJECTED' });
  const missionId = readInquiryMission(h).mission.id;
  let notified = false;
  await assert.rejects(h.retry(missionId, { onProgress: (update) => {
    if (update.event === 'retry-claimed') {
      notified = true;
      throw new Error('simulated presentation failure after the reservation');
    }
  } }), { code: 'INQUIRY_RUN_NOT_RETURNED' });
  assert.equal(notified, true);
  const stranded = readInquiryMission(h, missionId);
  const cycle = stranded.meta.cycles[0];
  assert.equal(cycle.status, 'blocked');
  assert.equal(stranded.ledger.integrity.ok, true);
  assert.equal(h.prompts.length, 2, 'the reserved run was stopped before any prompt reached the fixture');
  const [oldProducer, reservedProducer] = cycle.tasks.filter((task) => task.kind === 'producer');
  assert.equal(oldProducer.supersededByTaskId, reservedProducer.taskId);
  assert.equal(reservedProducer.attempt, 2);
  assert.equal(reservedProducer.state, 'run_not_returned');
  assert.equal(reservedProducer.run.status, 'failed_to_start');
  assert.equal(reservedProducer.runId != null, true);

  const resumed = await h.retry(missionId);
  const after = resumed.meta.cycles[0];
  assert.equal(after.status, 'awaiting_human');
  assert.equal(after.decision, null);
  const producers = after.tasks.filter((task) => task.kind === 'producer');
  assert.equal(producers.length, 3);
  assert.equal(producers[1].supersededByTaskId, producers[2].taskId);
  assert.equal(producers[2].attempt, 3);
  assert.equal(producers[2].retryOfTaskId, producers[1].taskId);
  assert.equal(producers[2].state, 'reported');
  assert.equal(h.prompts.length, 5);
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('an abort after the retry reservation records a failed start and another explicit retry can continue', async (t) => {
  const h = fixtureHarness(t, 'producer-invalid-once');
  await assert.rejects(h.run(), { code: 'INQUIRY_REPORT_REJECTED' });
  const missionId = readInquiryMission(h).mission.id;
  const controller = new AbortController();
  let notified = false;
  await assert.rejects(h.retry(missionId, {
    signal: controller.signal,
    onProgress: (update) => {
      if (update.event === 'retry-claimed') {
        notified = true;
        controller.abort();
      }
    },
  }), { code: 'INQUIRY_RUN_NOT_RETURNED' });
  assert.equal(notified, true);
  const stranded = readInquiryMission(h, missionId);
  const cycle = stranded.meta.cycles[0];
  assert.equal(cycle.status, 'blocked');
  const [oldProducer, reservedProducer] = cycle.tasks.filter((task) => task.kind === 'producer');
  assert.equal(oldProducer.supersededByTaskId, reservedProducer.taskId);
  assert.equal(reservedProducer.attempt, 2);
  assert.equal(reservedProducer.state, 'run_not_returned');
  assert.notEqual(reservedProducer.run.status, 'unknown');
  assert.equal(h.prompts.length, 2, 'no prompt was sent after the outer signal aborted');

  const resumed = await h.retry(missionId);
  const after = resumed.meta.cycles[0];
  assert.equal(after.status, 'awaiting_human');
  assert.equal(after.decision, null);
  const producers = after.tasks.filter((task) => task.kind === 'producer');
  assert.equal(producers.at(-1).attempt, 3);
  assert.equal(producers.at(-1).retryOfTaskId, reservedProducer.taskId);
  assert.equal(producers.at(-1).state, 'reported');
  assert.equal(h.prompts.length, 5);
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('retry refuses a changed registered snapshot before claiming, and a digest-matching restore allows the retry', async (t) => {
  const h = fixtureHarness(t, 'producer-invalid-once');
  const input = path.join(h.workspace, 'fixed-input.txt');
  const originalBytes = 'registered bytes used by the blocked attempt\n';
  writeFileSync(input, originalBytes);
  await assert.rejects(h.run({ sources: [input] }), { code: 'INQUIRY_REPORT_REJECTED' });
  const blocked = readInquiryMission(h);
  const missionId = blocked.mission.id;
  const cycle = blocked.meta.cycles[0];
  const snapshotPath = cycle.sources[0].snapshot;
  const eventCount = blocked.ledger.events;
  const promptCount = h.prompts.length;
  writeFileSync(snapshotPath, 'changed after the blocked attempt\n');

  await assert.rejects(h.retry(missionId), { code: 'SOURCE_SNAPSHOT_CHANGED' });
  const refused = readInquiryMission(h, missionId);
  assert.equal(refused.ledger.events, eventCount, 'refusal happens before a new attempt is claimed');
  assert.equal(refused.meta.cycles[0].tasks.length, 2);
  assert.equal(h.prompts.length, promptCount);
  assert.equal(refused.inquirySources[0].status, 'changed');

  writeFileSync(snapshotPath, originalBytes);
  assert.equal(digestFile(snapshotPath).sha256, cycle.sources[0].sha256);
  const resumed = await h.retry(missionId);
  assert.equal(resumed.meta.cycles[0].status, 'awaiting_human');
  assert.equal(resumed.inquirySources[0].status, 'unchanged');
  assert.equal(h.prompts.length, 5);
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('retry refuses to reuse a report whose registered artifact changed or disappeared before claiming', async (t) => {
  const h = fixtureHarness(t, 'producer-invalid-once');
  await assert.rejects(h.run(), { code: 'INQUIRY_REPORT_REJECTED' });
  const blocked = readInquiryMission(h);
  const missionId = blocked.mission.id;
  const before = blocked.meta.cycles[0];
  assert.equal(before.status, 'blocked');
  const reportArtifact = blocked.inquiryArtifacts.find((item) => item.kind === 'framework' && item.role === 'materialized-report');
  assert.equal(reportArtifact.status, 'unchanged');
  const originalBytes = readFileSync(reportArtifact.path);
  const eventCount = blocked.ledger.events;
  const promptCount = h.prompts.length;

  writeFileSync(reportArtifact.path, Buffer.concat([originalBytes, Buffer.from('\nchanged after it was recorded\n')]));
  await assert.rejects(h.retry(missionId), { code: 'INQUIRY_RETRY_ARTIFACT_CHANGED' });
  assert.equal(readInquiryMission(h, missionId).ledger.events, eventCount, 'artifact drift is found before claiming an attempt');
  assert.equal(h.prompts.length, promptCount);

  rmSync(reportArtifact.path);
  await assert.rejects(h.retry(missionId), { code: 'INQUIRY_RETRY_ARTIFACT_CHANGED' });
  assert.equal(readInquiryMission(h, missionId).ledger.events, eventCount);
  assert.equal(h.prompts.length, promptCount);

  writeFileSync(reportArtifact.path, originalBytes);
  const resumed = await h.retry(missionId);
  assert.equal(resumed.meta.cycles[0].status, 'awaiting_human');
  assert.ok(resumed.inquiryArtifacts.every((item) => item.status === 'unchanged'));
  assert.equal(h.prompts.length, 5);
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('an operator can release a task stranded after planning, record the reason, and finish the same cycle', async (t) => {
  const h = fixtureHarness(t, 'ok');
  let plannedTaskId = null;
  await assert.rejects(h.run({
    onProgress: (update) => {
      if (update.event === 'planned' && update.role === 'producer') {
        plannedTaskId = update.taskId;
        throw new Error('simulated runner loss immediately after planning');
      }
    },
  }), /simulated runner loss immediately after planning/);
  const before = readInquiryMission(h);
  const missionId = before.mission.id;
  const cycle = before.meta.cycles[0];
  const stranded = cycle.tasks.find((task) => task.taskId === plannedTaskId);
  assert.equal(cycle.status, 'working');
  assert.equal(stranded.kind, 'producer');
  assert.equal(stranded.state, 'planned');
  assert.equal(stranded.runId, undefined);
  assert.equal(stranded.report, null);
  assert.equal(h.prompts.length, 1, 'only the framework actually ran before the planned task was stranded');
  const eventCount = before.ledger.events;

  await assert.rejects(h.recover(missionId, { taskId: 'itk_missing_fixture', reason: 'operator release' }), { code: 'INQUIRY_TASK_NOT_FOUND' });
  await assert.rejects(h.recover(missionId, { taskId: plannedTaskId, runId: 'run_wrong_fixture', reason: 'operator release' }), { code: 'INQUIRY_RECOVERY_RUN_MISMATCH' });
  await assert.rejects(h.recover(missionId, { taskId: plannedTaskId, reason: '   ' }), { code: 'INVALID_ARGUMENT' });
  const refused = readInquiryMission(h, missionId);
  assert.equal(refused.ledger.events, eventCount, 'refusals neither claim an attempt nor supersede the planned task');
  assert.equal(refused.meta.cycles[0].tasks.length, 2);
  assert.equal(h.prompts.length, 1);

  const reason = '  Operator attests the old runner is gone; this attempted role is unfinished.  ';
  const progress = [];
  const resumed = await h.recover(missionId, { taskId: plannedTaskId, reason, onProgress: (update) => progress.push(update) });
  const after = resumed.meta.cycles[0];
  assert.equal(after.id, cycle.id);
  assert.equal(resumed.meta.cycles.length, 1);
  assert.equal(after.status, 'awaiting_human');
  assert.equal(after.decision, null, 'recovery is not acceptance or a human direction');
  const [framework, oldProducer, newProducer] = after.tasks;
  assert.equal(framework.taskId, cycle.tasks[0].taskId);
  assert.equal(oldProducer.state, 'planned', 'the released task is kept as it was, not rewritten as failed');
  assert.equal(oldProducer.supersededByTaskId, newProducer.taskId);
  assert.equal(oldProducer.report, null);
  assert.equal(newProducer.recoveryOfTaskId, oldProducer.taskId);
  assert.equal(newProducer.retryOfTaskId, undefined);
  assert.equal(newProducer.attempt, 2);
  assert.equal(newProducer.reason, undefined);
  assert.equal(newProducer.recoveryReason, reason.trim());
  assert.equal(newProducer.recoveredFromRunId, null);
  assert.equal(newProducer.state, 'reported');
  assert.notEqual(newProducer.runId, undefined);
  assert.equal(after.tasks.filter((task) => task.kind === 'producer').length, 2);
  assert.deepEqual(after.tasks.map((task) => task.kind), ['framework', 'producer', 'producer', 'verifier', 'synthesizer']);
  const claimed = progress.find((update) => update.event === 'recovery-claimed');
  assert.equal(claimed.taskId, newProducer.taskId);
  assert.equal(claimed.recoveryOfTaskId, oldProducer.taskId);
  assert.equal(claimed.attempt, 2);
  assert.equal(claimed.role, 'producer');
  assert.equal(claimed.runId, newProducer.runId);
  assert.equal(h.prompts.length, 4, 'the completed framework is reused; the released producer, its verifier and synthesis now run');
  assert.deepEqual(h.prompts.slice(1).map(promptRole), ['producer', 'verifier', 'synthesizer']);
  assert.equal(resumed.ledger.integrity.ok, true);
  await assert.rejects(h.recover(missionId, { taskId: newProducer.taskId, runId: newProducer.runId, reason: 'again' }), { code: 'INQUIRY_NOT_RECOVERABLE' });
  assert.equal(h.prompts.length, 4, 'a completed cycle cannot be recovered again');
});

test('recovery requires the actual attached run for an unfinished attempt and atomically supersedes it with a fresh run', async (t) => {
  const h = fixtureHarness(t, 'producer-invalid-once');
  await assert.rejects(h.run(), { code: 'INQUIRY_REPORT_REJECTED' });
  const blocked = readInquiryMission(h);
  const missionId = blocked.mission.id;
  const before = blocked.meta.cycles[0];
  const failedProducer = before.tasks[1];
  const store = new FolioStore(databaseFile(h.home));
  let stranded;
  let reserved;
  try {
    const ledger = new OuterLedger(store);
    reserved = store.createRunForMission(missionId, { provider: 'fixture', model: 'fixture' });
    stranded = ledger.retryInquiryTask(missionId, { cycleId: before.id, runId: reserved.id });
    assert.equal(stranded.attempt, 2);
    assert.equal(stranded.state, 'running');
    assert.equal(stranded.run.status, 'prepared');
  } finally {
    store.close();
  }
  const stuck = readInquiryMission(h, missionId);
  assert.equal(stuck.meta.cycles[0].status, 'working', 'the attached reservation is unfinished, not blocked');
  assert.equal(h.prompts.length, 2);
  const eventCount = stuck.ledger.events;

  await assert.rejects(h.recover(missionId, { taskId: stranded.taskId, reason: 'operator release' }), { code: 'INQUIRY_RECOVERY_RUN_REQUIRED' });
  await assert.rejects(h.recover(missionId, { taskId: stranded.taskId, runId: failedProducer.runId, reason: 'operator release' }), { code: 'INQUIRY_RECOVERY_RUN_MISMATCH' });
  await assert.rejects(h.recover(missionId, { taskId: failedProducer.taskId, runId: failedProducer.runId, reason: 'operator release' }), { code: 'INQUIRY_TASK_SUPERSEDED' });
  const guardStore = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(guardStore);
    assert.throws(() => ledger.recoverInquiryTask(missionId, {
      cycleId: before.id, taskId: stranded.taskId, runId: 'run_missing_fixture',
      replacesRunId: reserved.id, reason: 'operator release',
    }), { code: 'RUN_NOT_IN_MISSION' });
    const candidate = guardStore.createRunForMission(missionId, { provider: 'fixture', model: 'fixture' });
    assert.throws(() => ledger.recoverInquiryTask(missionId, {
      cycleId: before.id, taskId: stranded.taskId, runId: failedProducer.runId,
      replacesRunId: reserved.id, reason: 'operator release',
    }), { code: 'INQUIRY_RECOVERY_RUN_NOT_RESERVED' });
    assert.equal(ledger.getMission(missionId).ledger.events, eventCount, 'invalid fresh runs are refused before either append');
    assert.ok(candidate.id);
  } finally {
    guardStore.close();
  }
  assert.equal(h.prompts.length, 2);

  const why = 'Operator checked that the process which made the prepared reservation is gone.';
  const resumed = await h.recover(missionId, { taskId: stranded.taskId, runId: reserved.id, reason: why });
  const after = resumed.meta.cycles[0];
  assert.equal(after.status, 'awaiting_human');
  assert.equal(after.decision, null);
  const producers = after.tasks.filter((task) => task.kind === 'producer');
  assert.equal(producers.length, 3);
  const [first, interrupted, recovered] = producers;
  assert.equal(first.taskId, failedProducer.taskId);
  assert.equal(first.state, 'report_rejected');
  assert.equal(first.supersededByTaskId, interrupted.taskId);
  assert.equal(interrupted.taskId, stranded.taskId);
  assert.equal(interrupted.state, 'running', 'the old attached reservation is preserved, not invented into a failure');
  assert.equal(interrupted.supersededByTaskId, recovered.taskId);
  assert.equal(interrupted.runId, reserved.id);
  assert.equal(recovered.attempt, 3);
  assert.equal(recovered.recoveryOfTaskId, interrupted.taskId);
  assert.equal(recovered.retryOfTaskId, undefined);
  assert.equal(recovered.recoveredFromRunId, reserved.id);
  assert.equal(recovered.recoveryReason, why);
  assert.equal(recovered.state, 'reported');
  assert.notEqual(recovered.runId, reserved.id);
  assert.equal(resumed.runs.find((run) => run.id === reserved.id).status, 'prepared', 'recovery never edits the old run into a terminal state');
  assert.equal(h.prompts.length, 5);
  assert.deepEqual(h.prompts.slice(2).map(promptRole), ['producer', 'verifier', 'synthesizer']);
  assert.equal(h.prompts.filter((text) => promptRole(text) === 'framework').length, 1);
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('recovery of an interrupted verifier that already had a retry uses attempt 3 and keeps both earlier attempts', async (t) => {
  const h = fixtureHarness(t, 'verifier-writes-then-fails-once');
  await assert.rejects(h.run(), { code: 'INQUIRY_RUN_NOT_RETURNED' });
  const blocked = readInquiryMission(h);
  const missionId = blocked.mission.id;
  const before = blocked.meta.cycles[0];
  const oldVerifier = before.tasks[2];
  const oldProducer = before.tasks[1];
  const oldFile = path.join(h.workspace, 'verification', before.id, 'q1', 'check.txt');
  writeFileSync(oldFile, 'left behind by the failed first verifier; recovery must not reuse it\n');
  const leftoverDigest = digestFile(oldFile);
  assert.equal(h.prompts.length, 3);
  const store = new FolioStore(databaseFile(h.home));
  let interrupted;
  let reserved;
  try {
    const ledger = new OuterLedger(store);
    reserved = store.createRunForMission(missionId, { provider: 'fixture', model: 'fixture' });
    interrupted = ledger.retryInquiryTask(missionId, { cycleId: before.id, runId: reserved.id });
    assert.equal(interrupted.kind, 'verifier');
    assert.equal(interrupted.attempt, 2);
    assert.equal(interrupted.state, 'running');
  } finally {
    store.close();
  }
  assert.equal(h.prompts.length, 3, 'the attached retry was never prompted before it became stuck');

  const resumed = await h.recover(missionId, { taskId: interrupted.taskId, runId: reserved.id, reason: 'Runner vanished after reserving verifier attempt 2.' });
  const after = resumed.meta.cycles[0];
  assert.equal(after.status, 'awaiting_human');
  assert.equal(after.decision, null);
  assert.equal(after.tasks.filter((task) => task.kind === 'verifier').length, 3);
  const [firstVerifier, retryVerifier, recoveredVerifier] = after.tasks.filter((task) => task.kind === 'verifier');
  assert.equal(firstVerifier.taskId, oldVerifier.taskId);
  assert.equal(firstVerifier.state, 'run_not_returned');
  assert.equal(firstVerifier.supersededByTaskId, retryVerifier.taskId);
  assert.equal(retryVerifier.taskId, interrupted.taskId);
  assert.equal(retryVerifier.retryOfTaskId, firstVerifier.taskId);
  assert.equal(retryVerifier.state, 'running');
  assert.equal(retryVerifier.supersededByTaskId, recoveredVerifier.taskId);
  assert.equal(recoveredVerifier.attempt, 3);
  assert.equal(recoveredVerifier.recoveryOfTaskId, retryVerifier.taskId);
  assert.equal(recoveredVerifier.state, 'reported');
  const expectedRelative = path.join('verification', before.id, 'q1', 'attempt-3', 'check.txt');
  assert.equal(path.normalize(recoveredVerifier.report.supportingFiles[0].relative), expectedRelative);
  assert.equal(existsSync(recoveredVerifier.report.supportingFiles[0].path), true);
  assert.deepEqual(digestFile(oldFile), leftoverDigest);
  assert.equal(h.prompts.length, 5, 'recovery adds only verifier attempt 3 and the unstarted synthesis; it reruns neither producer nor earlier verifiers');
  assert.deepEqual(h.prompts.slice(3).map(promptRole), ['verifier', 'synthesizer']);
  assert.ok(h.prompts[3].includes(`verification/${before.id}/q1/attempt-3/`));
  const producer = after.tasks.find((task) => task.kind === 'producer');
  assert.equal(producer.taskId, oldProducer.taskId);
  assert.deepEqual(producer.report.artifact, oldProducer.report.artifact);
  assert.equal(resumed.runs.find((run) => run.id === reserved.id).status, 'prepared');
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('a returned run whose report was never recorded is recoverable while started and enqueued attempts remain running', async (t) => {
  const h = fixtureHarness(t, 'ok');
  let plannedTaskId = null;
  await assert.rejects(h.run({
    onProgress: (update) => {
      if (update.event === 'planned' && update.role === 'producer') {
        plannedTaskId = update.taskId;
        throw new Error('simulated loss before reserving the producer run');
      }
    },
  }), /simulated loss before reserving the producer run/);
  const before = readInquiryMission(h);
  const missionId = before.mission.id;
  const cycleId = before.meta.cycles[0].id;
  const store = new FolioStore(databaseFile(h.home));
  let oldRun;
  try {
    oldRun = store.createRunForMission(missionId, { provider: 'fixture', model: 'fixture' });
    const ledger = new OuterLedger(store);
    ledger.attachInquiryRun(missionId, { cycleId, taskId: plannedTaskId, runId: oldRun.id });
    const state = () => ledger.getMission(missionId).meta.cycles[0].tasks.find((task) => task.taskId === plannedTaskId).state;
    assert.equal(state(), 'running', 'an attached prepared run is active');
    store.transition(oldRun.id, 'started');
    assert.equal(state(), 'running', 'a started run is still active');
    store.transition(oldRun.id, 'enqueued');
    assert.equal(state(), 'running', 'an enqueued run is still active');
    store.transition(oldRun.id, 'returned');
    assert.equal(state(), 'awaiting_report', 'a returned run without a recorded report is an unfinished, non-failed attempt');
    assert.equal(ledger.getMission(missionId).meta.cycles[0].status, 'working');
  } finally {
    store.close();
  }
  assert.equal(h.prompts.length, 1);
  const awaitingReportBefore = readInquiryMission(h, missionId);
  const eventCount = awaitingReportBefore.ledger.events;
  await assert.rejects(h.recover(missionId, { taskId: plannedTaskId, reason: 'operator release' }), { code: 'INQUIRY_RECOVERY_RUN_REQUIRED' });
  await assert.rejects(h.recover(missionId, { taskId: plannedTaskId, runId: 'run_wrong_fixture', reason: 'operator release' }), { code: 'INQUIRY_RECOVERY_RUN_MISMATCH' });
  assert.equal(readInquiryMission(h, missionId).ledger.events, eventCount);

  const resumed = await h.recover(missionId, { taskId: plannedTaskId, runId: oldRun.id, reason: 'The returned run never produced a recorded report; operator released it.' });
  const after = resumed.meta.cycles[0];
  assert.equal(after.status, 'awaiting_human');
  assert.equal(after.decision, null);
  const [oldProducer, recovered] = after.tasks.filter((task) => task.kind === 'producer');
  assert.equal(oldProducer.state, 'awaiting_report', 'the old returned-without-report task is kept honestly');
  assert.equal(oldProducer.supersededByTaskId, recovered.taskId);
  assert.equal(recovered.attempt, 2);
  assert.equal(recovered.recoveryOfTaskId, oldProducer.taskId);
  assert.equal(recovered.recoveredFromRunId, oldRun.id);
  assert.equal(recovered.state, 'reported');
  assert.equal(resumed.runs.find((run) => run.id === oldRun.id).status, 'returned');
  assert.equal(h.prompts.length, 4);
  assert.deepEqual(h.prompts.slice(1).map(promptRole), ['producer', 'verifier', 'synthesizer']);
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('a recovery call aborted before reservation writes nothing and can be explicitly retried afterwards', async (t) => {
  const h = fixtureHarness(t, 'ok');
  let plannedTaskId = null;
  await assert.rejects(h.run({
    onProgress: (update) => {
      if (update.event === 'planned' && update.role === 'producer') {
        plannedTaskId = update.taskId;
        throw new Error('planned task left behind for cancellation test');
      }
    },
  }), /planned task left behind for cancellation test/);
  const before = readInquiryMission(h);
  const missionId = before.mission.id;
  const eventCount = before.ledger.events;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(h.recover(missionId, { taskId: plannedTaskId, reason: 'operator release after cancelled call', signal: controller.signal }), { code: 'ABORTED_BEFORE_RUN' });
  const cancelled = readInquiryMission(h, missionId);
  assert.equal(cancelled.ledger.events, eventCount);
  assert.equal(cancelled.meta.cycles[0].tasks.length, 2);
  assert.equal(cancelled.meta.cycles[0].tasks[1].state, 'planned');
  assert.equal(cancelled.meta.cycles[0].tasks[1].supersededByTaskId, undefined);
  assert.equal(h.prompts.length, 1);
  const resumed = await h.recover(missionId, { taskId: plannedTaskId, reason: 'operator confirms cancellation and explicitly asks again' });
  assert.equal(resumed.meta.cycles[0].status, 'awaiting_human');
  assert.equal(resumed.meta.cycles[0].decision, null);
  assert.equal(resumed.meta.cycles[0].tasks.filter((task) => task.kind === 'producer').length, 2);
  assert.equal(h.prompts.length, 4);
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('a progress callback error after the recovery reservation leaves a terminal failure that normal retry can continue', async (t) => {
  const h = fixtureHarness(t, 'producer-invalid-once');
  await assert.rejects(h.run(), { code: 'INQUIRY_REPORT_REJECTED' });
  const blocked = readInquiryMission(h);
  const missionId = blocked.mission.id;
  const before = blocked.meta.cycles[0];
  const store = new FolioStore(databaseFile(h.home));
  let interrupted;
  let reserved;
  try {
    const ledger = new OuterLedger(store);
    reserved = store.createRunForMission(missionId, { provider: 'fixture', model: 'fixture' });
    interrupted = ledger.retryInquiryTask(missionId, { cycleId: before.id, runId: reserved.id });
  } finally {
    store.close();
  }
  let notified = false;
  await assert.rejects(h.recover(missionId, {
    taskId: interrupted.taskId, runId: reserved.id, reason: 'operator releases a stuck retry',
    onProgress: (update) => {
      if (update.event === 'recovery-claimed') {
        notified = true;
        throw new Error('simulated presentation failure after recovery was recorded');
      }
    },
  }), { code: 'INQUIRY_RUN_NOT_RETURNED' });
  assert.equal(notified, true);
  const failedAgain = readInquiryMission(h, missionId);
  const cycle = failedAgain.meta.cycles[0];
  assert.equal(cycle.status, 'blocked');
  const producers = cycle.tasks.filter((task) => task.kind === 'producer');
  assert.equal(producers.length, 3);
  const recoveredButNotStarted = producers[2];
  assert.equal(recoveredButNotStarted.attempt, 3);
  assert.equal(recoveredButNotStarted.recoveryOfTaskId, interrupted.taskId);
  assert.equal(recoveredButNotStarted.recoveryReason, 'operator releases a stuck retry');
  assert.equal(recoveredButNotStarted.state, 'run_not_returned');
  assert.equal(recoveredButNotStarted.run.status, 'failed_to_start');
  assert.equal(producers[1].state, 'running');
  assert.equal(producers[1].supersededByTaskId, recoveredButNotStarted.taskId);
  assert.equal(failedAgain.runs.find((run) => run.id === reserved.id).status, 'prepared');
  assert.equal(h.prompts.length, 2, 'the callback failed before a new role prompt was sent');
  assert.equal(failedAgain.ledger.integrity.ok, true);

  const resumed = await h.retry(missionId);
  const final = resumed.meta.cycles[0];
  assert.equal(final.status, 'awaiting_human');
  assert.equal(final.decision, null);
  const finalProducers = final.tasks.filter((task) => task.kind === 'producer');
  assert.equal(finalProducers.length, 4);
  const finalProducer = finalProducers.at(-1);
  assert.equal(finalProducer.attempt, 4);
  assert.equal(finalProducer.retryOfTaskId, recoveredButNotStarted.taskId);
  assert.equal(finalProducer.state, 'reported');
  assert.equal(h.prompts.length, 5);
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('recovery refuses changed source or reused report bytes before claiming and succeeds only after exact restoration', async (t) => {
  const h = fixtureHarness(t, 'ok');
  const input = path.join(h.workspace, 'recovery-input.txt');
  const originalSource = 'registered source bytes before the runner was lost\n';
  writeFileSync(input, originalSource);
  let plannedTaskId = null;
  await assert.rejects(h.run({
    sources: [input],
    onProgress: (update) => {
      if (update.event === 'planned' && update.role === 'producer') {
        plannedTaskId = update.taskId;
        throw new Error('planned producer stranded with recorded inputs');
      }
    },
  }), /planned producer stranded with recorded inputs/);
  const before = readInquiryMission(h);
  const missionId = before.mission.id;
  const cycle = before.meta.cycles[0];
  const snapshotPath = cycle.sources[0].snapshot;
  const eventCount = before.ledger.events;
  const promptCount = h.prompts.length;

  writeFileSync(snapshotPath, 'changed while the runner was absent\n');
  await assert.rejects(h.recover(missionId, { taskId: plannedTaskId, reason: 'operator release after outage' }), { code: 'SOURCE_SNAPSHOT_CHANGED' });
  assert.equal(readInquiryMission(h, missionId).ledger.events, eventCount);
  assert.equal(h.prompts.length, promptCount);
  writeFileSync(snapshotPath, originalSource);
  assert.equal(digestFile(snapshotPath).sha256, cycle.sources[0].sha256);

  const reportArtifact = before.inquiryArtifacts.find((item) => item.kind === 'framework' && item.role === 'materialized-report');
  const originalReport = readFileSync(reportArtifact.path);
  writeFileSync(reportArtifact.path, Buffer.concat([originalReport, Buffer.from('\nchanged after it was recorded\n')]));
  await assert.rejects(h.recover(missionId, { taskId: plannedTaskId, reason: 'operator release after outage' }), { code: 'INQUIRY_RECOVERY_ARTIFACT_CHANGED' });
  assert.equal(readInquiryMission(h, missionId).ledger.events, eventCount);
  assert.equal(h.prompts.length, promptCount);
  writeFileSync(reportArtifact.path, originalReport);

  const resumed = await h.recover(missionId, { taskId: plannedTaskId, reason: 'operator release after confirming registered bytes' });
  assert.equal(resumed.meta.cycles[0].status, 'awaiting_human');
  assert.equal(resumed.meta.cycles[0].decision, null);
  assert.equal(resumed.inquirySources[0].status, 'unchanged');
  assert.ok(resumed.inquiryArtifacts.every((item) => item.status === 'unchanged'));
  assert.equal(h.prompts.length, 4);
  assert.equal(resumed.ledger.integrity.ok, true);
});

test('recovery refuses an ambiguous cycle with more than one current unfinished task before reserving any run', async (t) => {
  const h = fixtureHarness(t, 'ok');
  let plannedTaskId = null;
  await assert.rejects(h.run({
    onProgress: (update) => {
      if (update.event === 'planned' && update.role === 'producer') {
        plannedTaskId = update.taskId;
        throw new Error('one unfinished producer for the ambiguity guard');
      }
    },
  }), /one unfinished producer for the ambiguity guard/);
  const before = readInquiryMission(h);
  const missionId = before.mission.id;
  const cycleId = before.meta.cycles[0].id;
  const store = new FolioStore(databaseFile(h.home));
  let extraTaskId;
  try {
    const ledger = new OuterLedger(store);
    const extra = ledger.planInquiryTask(missionId, {
      cycleId, kind: 'synthesizer', title: '第二项未完成任务', order: 10,
      question: '一个不应与已计划工作包同时存在的未完成任务，用来验证接管只接受唯一当前尝试。',
    });
    extraTaskId = extra.taskId;
    const ambiguous = ledger.getMission(missionId);
    const eventCount = ambiguous.ledger.events;
    assert.deepEqual(ambiguous.meta.cycles[0].tasks.filter((task) => task.state === 'planned').map((task) => task.taskId), [plannedTaskId, extraTaskId]);
    const candidate = store.createRunForMission(missionId, { provider: 'fixture', model: 'fixture' });
    assert.throws(() => ledger.recoverInquiryTask(missionId, {
      cycleId, taskId: plannedTaskId, runId: candidate.id, reason: 'must not guess which task the old runner is about to start',
    }), { code: 'INQUIRY_RECOVERY_UNSUPPORTED' });
    assert.equal(ledger.getMission(missionId).ledger.events, eventCount, 'the ambiguous ledger request appends nothing');
  } finally {
    store.close();
  }
  const ambiguousBefore = readInquiryMission(h, missionId);
  const eventCount = ambiguousBefore.ledger.events;
  await assert.rejects(h.recover(missionId, { taskId: plannedTaskId, reason: 'must not guess' }), { code: 'INQUIRY_RECOVERY_UNSUPPORTED' });
  const after = readInquiryMission(h, missionId);
  assert.equal(after.ledger.events, eventCount);
  assert.equal(after.meta.cycles[0].tasks.find((task) => task.taskId === plannedTaskId).supersededByTaskId, undefined);
  assert.equal(after.runs.length, ambiguousBefore.runs.length, 'the public recovery path refuses before reserving a run');
  assert.equal(h.prompts.length, 1);
  assert.equal(after.ledger.integrity.ok, true);
});

test('changed or missing inquiry evidence blocks every decision outcome until exact bytes are restored', async (t) => {
  const h = fixtureHarness(t);
  const input = path.join(h.workspace, 'decision-input.txt');
  writeFileSync(input, 'fixture bytes for a decision-time integrity check, not observed reality\n');
  const mission = await h.run({ sources: [input] });
  const missionId = mission.mission.id;
  const cycle = mission.meta.cycles[0];
  const support = mission.inquiryArtifacts.find((item) => item.kind === 'verifier' && item.role === 'supporting-file');
  const producerReport = mission.inquiryArtifacts.find((item) => item.kind === 'producer' && item.role === 'materialized-report');
  assert.equal(mission.inquiryArtifacts.filter((item) => item.cycleId === cycle.id).length, 5);
  const originalSupport = readFileSync(support.path);
  const originalReport = readFileSync(producerReport.path);
  writeFileSync(support.path, Buffer.concat([originalSupport, Buffer.from('operator modified the fixture\n')]));

  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    const before = ledger.getMission(missionId);
    const attempts = [
      { outcome: 'accept', rationale: 'fixture decision' },
      { outcome: 'stop', rationale: 'fixture stop' },
      { outcome: 'reject', rationale: 'fixture reject' },
      { outcome: 'continue', selectedOption: 1, rationale: 'fixture continuation' },
    ];
    let refused;
    for (const attempt of attempts) {
      assert.throws(() => ledger.recordInquiryDecision(missionId, { cycleId: cycle.id, ...attempt }), (error) => {
        refused = error;
        return error.code === 'INQUIRY_DRIFT_ACK_REQUIRED';
      });
      assert.equal(refused.details.drift.length, 1);
      assert.equal(refused.details.drift[0].kind, 'inquiry-artifact');
      assert.equal(refused.details.drift[0].taskKind, 'verifier');
      assert.equal(refused.details.drift[0].role, 'supporting-file');
      assert.equal(refused.details.drift[0].path, support.path);
      assert.equal(refused.details.drift[0].status, 'changed');
      assert.equal(refused.details.drift[0].recordedSha256, support.recorded.sha256);
      assert.equal(refused.details.drift[0].currentSha256, digestFile(support.path).sha256);
    }
    const stillAwaiting = ledger.getMission(missionId);
    assert.equal(stillAwaiting.ledger.events, before.ledger.events);
    assert.equal(stillAwaiting.ledger.headHash, before.ledger.headHash);
    assert.equal(stillAwaiting.meta.cycles[0].status, 'awaiting_human');
    assert.equal(stillAwaiting.meta.cycles[0].decision, null);

    rmSync(producerReport.path);
    let both;
    assert.throws(() => ledger.recordInquiryDecision(missionId, {
      cycleId: cycle.id, outcome: 'accept', rationale: 'must not record while evidence is missing',
    }), (error) => {
      both = error;
      return error.code === 'INQUIRY_DRIFT_ACK_REQUIRED';
    });
    assert.equal(both.details.drift.length, 2);
    const missing = both.details.drift.find((item) => item.taskId === producerReport.taskId);
    assert.equal(missing.status, 'missing_or_unreadable');
    assert.equal(missing.recordedSha256, producerReport.recorded.sha256);
    assert.equal(missing.currentSha256, null);
    assert.equal(missing.currentBytes, null);
    assert.equal(typeof missing.error, 'string');
    assert.equal(ledger.getMission(missionId).ledger.events, before.ledger.events);

    writeFileSync(support.path, originalSupport);
    writeFileSync(producerReport.path, originalReport);
    const accepted = ledger.recordInquiryDecision(missionId, {
      cycleId: cycle.id, outcome: 'accept', rationale: 'exact bytes restored before the human decision',
    });
    assert.equal(accepted.outcome, 'accept');
    assert.deepEqual(accepted.acknowledgedDrift, []);
    const after = ledger.getMission(missionId);
    assert.equal(after.ledger.events, before.ledger.events + 1);
    assert.equal(after.meta.cycles[0].status, 'decided');
    assert.ok(after.inquiryArtifacts.filter((item) => item.cycleId === cycle.id).every((item) => item.status === 'unchanged'));
    assert.ok(after.inquirySources.every((item) => item.status === 'unchanged'));
    assert.equal(after.ledger.integrity.ok, true);
  } finally {
    store.close();
  }
});

test('the CLI can explicitly acknowledge drift, records the observed snapshot, and does not repair any file', async (t) => {
  const h = fixtureHarness(t);
  const input = path.join(h.workspace, 'acknowledged-input.txt');
  writeFileSync(input, 'fixture input that must remain distinct from its managed snapshot\n');
  const mission = await h.run({ sources: [input] });
  const missionId = mission.mission.id;
  const cycle = mission.meta.cycles[0];
  const support = mission.inquiryArtifacts.find((item) => item.kind === 'verifier' && item.role === 'supporting-file');
  const producerReport = mission.inquiryArtifacts.find((item) => item.kind === 'producer' && item.role === 'materialized-report');
  const source = mission.inquirySources.find((item) => item.cycleId === cycle.id);
  const before = readInquiryMission(h, missionId);
  const replacement = Buffer.from('operator acknowledgement fixture: the supporting file no longer matches\n');
  writeFileSync(support.path, replacement);
  rmSync(producerReport.path);
  writeFileSync(source.snapshot, 'managed snapshot changed after the reports, before the human decision\n');

  const args = ['inquiry', 'judge', missionId, '--home', h.home, '--outcome', 'accept',
    '--rationale', '夹具：操作员已看见漂移，只记录这次决定与其观察，不声称证据仍可用。'];
  const refused = invokeCli([...args, '--json']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /INQUIRY_DRIFT_ACK_REQUIRED/);
  const stillOpen = readInquiryMission(h, missionId);
  assert.equal(stillOpen.ledger.events, before.ledger.events);
  assert.equal(stillOpen.meta.cycles[0].decision, null);

  const accepted = invokeCli([...args, '--acknowledge-drift', '--json']);
  assert.equal(accepted.status, 0, accepted.stderr);
  const decision = JSON.parse(accepted.stdout);
  assert.equal(decision.outcome, 'accept');
  assert.equal(decision.acknowledgedDrift.length, 3);
  const changedSupport = decision.acknowledgedDrift.find((item) => item.kind === 'inquiry-artifact' && item.role === 'supporting-file');
  assert.equal(changedSupport.taskId, support.taskId);
  assert.equal(changedSupport.taskKind, 'verifier');
  assert.equal(changedSupport.path, support.path);
  assert.equal(changedSupport.status, 'changed');
  assert.equal(changedSupport.recordedSha256, support.recorded.sha256);
  assert.equal(changedSupport.currentSha256, digestFile(support.path).sha256);
  assert.equal(changedSupport.currentBytes, replacement.length);
  const missingReport = decision.acknowledgedDrift.find((item) => item.kind === 'inquiry-artifact' && item.role === 'materialized-report');
  assert.equal(missingReport.taskId, producerReport.taskId);
  assert.equal(missingReport.taskKind, 'producer');
  assert.equal(missingReport.path, producerReport.path);
  assert.equal(missingReport.status, 'missing_or_unreadable');
  assert.equal(missingReport.recordedSha256, producerReport.recorded.sha256);
  assert.equal(missingReport.currentSha256, null);
  assert.equal(missingReport.currentBytes, null);
  assert.equal(typeof missingReport.error, 'string');
  const changedSource = decision.acknowledgedDrift.find((item) => item.kind === 'inquiry-source');
  assert.equal(changedSource.sourceId, source.id);
  assert.equal(changedSource.name, source.name);
  assert.equal(changedSource.original, source.original);
  assert.equal(changedSource.snapshot, source.snapshot);
  assert.equal(changedSource.status, 'changed');
  assert.equal(changedSource.recordedSha256, source.sha256);
  assert.equal(changedSource.currentSha256, digestFile(source.snapshot).sha256);

  const after = readInquiryMission(h, missionId);
  assert.equal(after.ledger.events, before.ledger.events + 1);
  assert.equal(after.meta.cycles[0].status, 'decided');
  assert.equal(after.meta.cycles[0].decision.outcome, 'accept');
  assert.deepEqual(after.meta.cycles[0].decision.acknowledgedDrift, decision.acknowledgedDrift);
  assert.equal(after.ledger.integrity.ok, true);
  assert.deepEqual(readFileSync(support.path), replacement, 'the acknowledged file is still changed, not silently repaired');
  assert.equal(existsSync(producerReport.path), false, 'the acknowledged missing report is still absent');
  assert.equal(after.inquirySources.find((item) => item.id === source.id).status, 'changed');

  const shown = invokeCli(['inquiry', 'show', missionId, '--home', h.home]);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /人的决定：accept；理由：夹具：操作员已看见漂移/);
  assert.match(shown.stdout, /决定时已确认漂移（3 项；只记录当时观察，不表示产物仍可用）/);
  assert.match(shown.stdout, /登记产物：规范化报告 · .* · 缺失或不可读/);
  assert.match(shown.stdout, /决定时已确认漂移[\s\S]*原始输入快照 .*已改变/);
});

test('the decision gate stays scoped to its cycle, while a follow-up launch requires acknowledging prior drift', async (t) => {
  const h = fixtureHarness(t);
  const first = await h.run();
  const missionId = first.mission.id;
  const firstCycle = first.meta.cycles[0];
  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    const continued = ledger.recordInquiryDecision(missionId, {
      cycleId: firstCycle.id, outcome: 'continue', selectedOption: 1, rationale: '先由人明确开启下一轮，再观察旧轮漂移的展示范围。',
    });
    assert.deepEqual(continued.acknowledgedDrift, []);
  } finally {
    store.close();
  }
  const oldReport = first.inquiryArtifacts.find((item) => item.kind === 'producer' && item.role === 'materialized-report');
  writeFileSync(oldReport.path, 'prior-cycle fixture report changed after its human decision\n');
  const nextSource = path.join(h.workspace, 'next-round-source.txt');
  writeFileSync(nextSource, 'new source offered with the refused and then admitted follow-up\n');
  const inputsRoot = path.join(h.workspace, '.folio', missionId, 'inputs');
  const beforeRefusal = readInquiryMission(h, missionId);
  const promptsBeforeRefusal = h.prompts.length;
  await assert.rejects(h.run({ missionId, sources: [nextSource] }), (error) => {
    assert.equal(error.code, 'INQUIRY_PRIOR_DRIFT_ACK_REQUIRED');
    assert.equal(error.details.previousCycleId, firstCycle.id);
    assert.equal(error.details.drift.length, 1);
    assert.equal(error.details.drift[0].kind, 'inquiry-artifact');
    assert.equal(error.details.drift[0].taskId, oldReport.taskId);
    assert.equal(error.details.drift[0].path, oldReport.path);
    assert.equal(error.details.drift[0].status, 'changed');
    return true;
  });
  const refused = readInquiryMission(h, missionId);
  assert.equal(refused.ledger.events, beforeRefusal.ledger.events, 'refusal adds no cycle-opened event');
  assert.equal(refused.meta.cycles.length, 1);
  assert.equal(refused.ledger.integrity.ok, true);
  assert.equal(h.prompts.length, promptsBeforeRefusal, 'refusal dispatches no official role');
  assert.deepEqual(existsSync(inputsRoot) ? readdirSync(inputsRoot) : [], [],
    'the runner removes the source-snapshot directory staged for the refused launch');

  const refusedCli = invokeCli(['inquiry', 'run', '--home', h.home, '--mission', missionId, '--json']);
  assert.equal(refusedCli.status, 1);
  assert.match(refusedCli.stderr, /INQUIRY_PRIOR_DRIFT_ACK_REQUIRED/);
  assert.ok(refusedCli.stderr.includes(`上一轮 ${firstCycle.id} 有 1 项登记材料已改变、缺失或不可读；本次未开启下一轮、未启动角色。`));
  assert.ok(refusedCli.stderr.includes(`${oldReport.path}（规范化报告） · 已改变`));
  assert.ok(refusedCli.stderr.includes('恢复登记字节后可普通重试；已知悉这些差异可加 --acknowledge-prior-drift。'));
  const afterCliRefusal = readInquiryMission(h, missionId);
  assert.equal(afterCliRefusal.ledger.events, beforeRefusal.ledger.events);
  assert.equal(afterCliRefusal.meta.cycles.length, 1);
  assert.deepEqual(existsSync(inputsRoot) ? readdirSync(inputsRoot) : [], []);

  const second = await h.run({ missionId, sources: [nextSource], acknowledgePriorDrift: true });
  assert.equal(second.meta.cycles.length, 2);
  assert.equal(second.meta.cycles[1].status, 'awaiting_human');
  assert.equal(second.meta.cycles[1].sources.length, 1);
  assert.equal(second.meta.cycles[1].sources[0].name, 'next-round-source.txt');
  assert.equal(second.meta.cycles[1].sources[0].sha256, digestFile(nextSource).sha256);
  assert.equal(readdirSync(inputsRoot).length, 1, 'the admitted retry stages its new source exactly once');
  assert.equal(second.meta.cycles[1].acknowledgedPriorDrift.length, 1);
  const launchAck = second.meta.cycles[1].acknowledgedPriorDrift[0];
  assert.equal(launchAck.kind, 'inquiry-artifact');
  assert.equal(launchAck.taskId, oldReport.taskId);
  assert.equal(launchAck.role, 'materialized-report');
  assert.equal(launchAck.path, oldReport.path);
  assert.equal(launchAck.status, 'changed');
  assert.equal(launchAck.recordedSha256, oldReport.recorded.sha256);
  assert.equal(launchAck.currentSha256, digestFile(oldReport.path).sha256);
  const secondPrompts = h.prompts.slice(promptsBeforeRefusal);
  assert.equal(secondPrompts.length, 4);
  for (const index of [0, 3]) {
    assert.match(secondPrompts[index], /operatorAcknowledgedPriorCycleDriftAtLaunch/);
    assert.match(secondPrompts[index], /启动本轮时的本地观察：上一轮有 1 项登记材料/);
    assert.ok(secondPrompts[index].includes(JSON.stringify(oldReport.path)), 'the prompt carries the observed path in JSON form');
    assert.match(secondPrompts[index], /不是对后续变化的持续监控/);
  }
  assert.doesNotMatch(secondPrompts[1], /operatorAcknowledgedPriorCycleDriftAtLaunch/);
  assert.doesNotMatch(secondPrompts[2], /operatorAcknowledgedPriorCycleDriftAtLaunch/);
  assert.equal(second.inquiryArtifacts.find((item) => item.taskId === oldReport.taskId).status, 'changed');
  const shownLaunch = invokeCli(['inquiry', 'show', missionId, '--home', h.home]);
  assert.equal(shownLaunch.status, 0, shownLaunch.stderr);
  assert.match(shownLaunch.stdout, /启动时已承认上一轮漂移 1 项（当时观察，非持续状态）：/);
  assert.ok(shownLaunch.stdout.includes(`${oldReport.path}（规范化报告） · 已改变`));

  const reopened = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(reopened);
    const decision = ledger.recordInquiryDecision(missionId, {
      cycleId: second.meta.cycles[1].id, outcome: 'accept', rationale: '只评价新一轮当前记录；旧轮漂移仍展示，不混入本轮决定。',
    });
    assert.deepEqual(decision.acknowledgedDrift, []);
    const after = ledger.getMission(missionId);
    assert.equal(after.meta.cycles[0].decision.outcome, 'continue');
    assert.equal(after.meta.cycles[1].decision.outcome, 'accept');
    assert.equal(after.inquiryArtifacts.find((item) => item.taskId === oldReport.taskId).status, 'changed');
    assert.ok(after.inquiryArtifacts.filter((item) => item.cycleId === second.meta.cycles[1].id).every((item) => item.status === 'unchanged'));
    assert.equal(after.meta.cycles[1].acknowledgedPriorDrift[0].currentSha256, launchAck.currentSha256,
      'later edits and a decision do not rewrite the launch-time snapshot');
    assert.equal(after.ledger.integrity.ok, true);
  } finally {
    reopened.close();
  }
});

test('the follow-up launch gate includes prior source snapshots and records only the acknowledged observation', async (t) => {
  const h = fixtureHarness(t);
  const input = path.join(h.workspace, 'launch-source.txt');
  const original = 'fixture prior source observed before the decision\n';
  writeFileSync(input, original);
  const first = await h.run({ sources: [input] });
  const missionId = first.mission.id;
  const priorSource = first.meta.cycles[0].sources[0];
  const snapshot = priorSource.snapshot;
  const store = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(store);
    ledger.recordInquiryDecision(missionId, {
      cycleId: first.meta.cycles[0].id, outcome: 'continue', selectedOption: 1,
      rationale: '夹具：先决定续轮，随后才观察到上一轮受管来源变化。',
    });
    const before = ledger.getMission(missionId);
    for (const invalid of ['true', 'false', 1, 0, null, {}, []]) {
      assert.throws(() => ledger.openInquiryCycle(missionId, { acknowledgePriorDrift: invalid }), (error) => {
        assert.equal(error.code, 'INVALID_ARGUMENT');
        return true;
      });
      assert.equal(ledger.getMission(missionId).ledger.events, before.ledger.events);
    }

    const replacement = 'fixture prior source changed after its human decision\n';
    writeFileSync(snapshot, replacement);
    const observeCurrent = () => ledger.openInquiryCycle(missionId, { title: 'must not open' });
    assert.throws(observeCurrent, (error) => {
      assert.equal(error.code, 'INQUIRY_PRIOR_DRIFT_ACK_REQUIRED');
      assert.equal(error.details.previousCycleId, first.meta.cycles[0].id);
      assert.equal(error.details.drift.length, 1);
      const drift = error.details.drift[0];
      assert.equal(drift.kind, 'inquiry-source');
      assert.equal(drift.sourceId, priorSource.id);
      assert.equal(drift.name, priorSource.name);
      assert.equal(drift.original, priorSource.original);
      assert.equal(drift.snapshot, snapshot);
      assert.equal(drift.status, 'changed');
      assert.equal(drift.recordedSha256, priorSource.sha256);
      assert.equal(drift.recordedBytes, Buffer.byteLength(original));
      assert.equal(drift.currentSha256, digestFile(snapshot).sha256);
      assert.equal(drift.currentBytes, Buffer.byteLength(replacement));
      return true;
    });
    const refused = ledger.getMission(missionId);
    assert.equal(refused.meta.cycles.length, 1);
    assert.equal(refused.ledger.events, before.ledger.events);
    assert.equal(refused.ledger.integrity.ok, true);

    rmSync(snapshot);
    assert.throws(() => ledger.openInquiryCycle(missionId), (error) => {
      assert.equal(error.code, 'INQUIRY_PRIOR_DRIFT_ACK_REQUIRED');
      assert.equal(error.details.drift.length, 1);
      assert.equal(error.details.drift[0].kind, 'inquiry-source');
      assert.equal(error.details.drift[0].status, 'missing_or_unreadable');
      assert.equal(error.details.drift[0].currentSha256, null);
      assert.equal(error.details.drift[0].currentBytes, null);
      assert.equal(typeof error.details.drift[0].error, 'string');
      return true;
    });
    assert.equal(ledger.getMission(missionId).meta.cycles.length, 1);

    writeFileSync(snapshot, replacement);
    const acknowledged = ledger.openInquiryCycle(missionId, { title: 'acknowledged source drift', acknowledgePriorDrift: true });
    assert.equal(acknowledged.ordinal, 2);
    assert.equal(acknowledged.status, 'framing');
    assert.equal(acknowledged.acknowledgedPriorDrift.length, 1);
    const launchAck = acknowledged.acknowledgedPriorDrift[0];
    assert.equal(launchAck.kind, 'inquiry-source');
    assert.equal(launchAck.sourceId, priorSource.id);
    assert.equal(launchAck.name, priorSource.name);
    assert.equal(launchAck.original, priorSource.original);
    assert.equal(launchAck.snapshot, snapshot);
    assert.equal(launchAck.status, 'changed');
    assert.equal(launchAck.recordedSha256, priorSource.sha256);
    assert.equal(launchAck.currentSha256, digestFile(snapshot).sha256);
    const after = ledger.getMission(missionId);
    assert.equal(after.ledger.events, before.ledger.events + 1, 'only the admitted cycle-opened event was appended');
    assert.equal(after.ledger.integrity.ok, true);
    assert.equal(readFileSync(snapshot, 'utf8'), replacement, 'acknowledgement records the difference without repairing it');
    assert.equal(after.inquirySources.find((item) => item.cycleId === first.meta.cycles[0].id).status, 'changed');

    const fresh = ledger.createMission({
      title: 'no previous round fixture', brief: 'fixture goal', workspace: h.workspace, criteria: [],
    }).mission.id;
    const freshBefore = ledger.getMission(fresh);
    assert.throws(() => ledger.openInquiryCycle(fresh, { acknowledgePriorDrift: true }), { code: 'INVALID_ARGUMENT' });
    assert.equal(ledger.getMission(fresh).meta.cycles.length, 0);
    assert.equal(ledger.getMission(fresh).ledger.events, freshBefore.ledger.events);
  } finally {
    store.close();
  }
});

test('restoring exact bytes opens the next round without acknowledgement; a healthy explicit acknowledgement stays empty', async (t) => {
  const h = fixtureHarness(t);
  const first = await h.run();
  const missionId = first.mission.id;
  const oldReport = first.inquiryArtifacts.find((item) => item.kind === 'producer' && item.role === 'materialized-report');
  const original = readFileSync(oldReport.path);
  const store = new FolioStore(databaseFile(h.home));
  try {
    new OuterLedger(store).recordInquiryDecision(missionId, {
      cycleId: first.meta.cycles[0].id, outcome: 'continue', selectedOption: 1, rationale: '夹具：核对恢复原字节后的普通续轮。',
    });
  } finally {
    store.close();
  }
  writeFileSync(oldReport.path, 'changed before restoration\n');
  const reopened = new FolioStore(databaseFile(h.home));
  try {
    const ledger = new OuterLedger(reopened);
    assert.throws(() => ledger.openInquiryCycle(missionId), { code: 'INQUIRY_PRIOR_DRIFT_ACK_REQUIRED' });
    writeFileSync(oldReport.path, original);
    const restored = ledger.openInquiryCycle(missionId, { title: 'restored without acknowledgement' });
    assert.equal(restored.ordinal, 2);
    assert.deepEqual(restored.acknowledgedPriorDrift, []);
    const after = ledger.getMission(missionId);
    assert.equal(after.ledger.integrity.ok, true);
    assert.equal(after.inquiryArtifacts.find((item) => item.taskId === oldReport.taskId).status, 'unchanged');
  } finally {
    reopened.close();
  }

  const other = await h.run();
  const otherId = other.mission.id;
  const otherStore = new FolioStore(databaseFile(h.home));
  try {
    new OuterLedger(otherStore).recordInquiryDecision(otherId, {
      cycleId: other.meta.cycles[0].id, outcome: 'continue', selectedOption: 1, rationale: '夹具：健康轮也记录显式确认，验证无漂移快照为空。',
    });
  } finally {
    otherStore.close();
  }
  const promptsBefore = h.prompts.length;
  const healthy = await h.run({ missionId: otherId, acknowledgePriorDrift: true });
  const second = healthy.meta.cycles[1];
  assert.equal(second.ordinal, 2);
  assert.deepEqual(second.acknowledgedPriorDrift, []);
  assert.equal(healthy.ledger.integrity.ok, true);
  const nextPrompts = h.prompts.slice(promptsBefore);
  assert.equal(nextPrompts.length, 4);
  for (const prompt of nextPrompts) {
    assert.doesNotMatch(prompt, /operatorAcknowledgedPriorCycleDriftAtLaunch|启动本轮时的本地观察/);
  }

  await assert.rejects(h.run({ acknowledgePriorDrift: 'true' }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(h.run({ acknowledgePriorDrift: true }), { code: 'INVALID_ARGUMENT' });
  const blankStore = new FolioStore(databaseFile(h.home));
  let blankId;
  try {
    blankId = new OuterLedger(blankStore).createMission({
      title: 'zero-cycle fixture', brief: 'fixture goal with no earlier inquiry', workspace: h.workspace, criteria: [],
    }).mission.id;
  } finally {
    blankStore.close();
  }
  const blankBefore = readInquiryMission(h, blankId);
  await assert.rejects(h.run({ missionId: blankId, acknowledgePriorDrift: true }), { code: 'INVALID_ARGUMENT' });
  const blankAfter = readInquiryMission(h, blankId);
  assert.equal(blankAfter.meta.cycles.length, 0);
  assert.equal(blankAfter.ledger.events, blankBefore.ledger.events);
  assert.equal(blankBefore.ledger.events, 1, 'the zero-cycle fixture contains only its mission creation event');
  const finalStore = new FolioStore(databaseFile(h.home));
  try {
    assert.equal(new OuterLedger(finalStore).listMissions().length, 3, 'invalid acknowledgement input creates no mission');
  } finally {
    finalStore.close();
  }
});

test('timer validation is one inclusive signed-32-bit contract shared by inquiry entry points', async (t) => {
  assert.equal(MAX_TIMER_MS, 2147483647);
  for (const valid of [1, 300000, MAX_TIMER_MS]) {
    assert.equal(isValidTimerBudget(valid), true);
    assert.equal(parseTimerOption(String(valid), '--timeout-ms', 300000), valid);
  }
  assert.equal(parseTimerOption(undefined, '--timeout-ms', 300000), 300000);
  for (const invalid of [0, -1, 1.5, NaN, Infinity, 2147483648, Number.MAX_SAFE_INTEGER]) {
    assert.equal(isValidTimerBudget(invalid), false, String(invalid));
    if (typeof invalid === 'number' && Number.isFinite(invalid)) {
      assert.throws(() => parseTimerOption(String(invalid), '--timeout-ms', 300000), {
        message: '--timeout-ms must be an integer from 1 to 2147483647',
      });
    }
  }
  for (const invalidText of ['', '0', '-1', '1.5', '1e3', ' 1', '1 ', '2147483648', '9007199254740991', 'not-a-number']) {
    assert.throws(() => parseTimerOption(invalidText, '--timeout-ms', 300000), {
      message: '--timeout-ms must be an integer from 1 to 2147483647',
    });
  }

  const h = fixtureHarness(t);
  const message = 'timeoutMs must be an integer from 1 to 2147483647';
  for (const timeoutMs of [2147483648, Number.MAX_SAFE_INTEGER]) {
    await assert.rejects(h.run({ timeoutMs }), { code: 'INVALID_ARGUMENT', message });
    await assert.rejects(h.retry('mis_missing_fixture', { timeoutMs }), { code: 'INVALID_ARGUMENT', message });
    await assert.rejects(h.recover('mis_missing_fixture', { timeoutMs, taskId: 'itk_missing_fixture', reason: 'R15 validation probe' }), { code: 'INVALID_ARGUMENT', message });
  }
  assert.equal(h.prompts.length, 0, 'no role was prompted');
  assert.equal(h.children.length, 0, 'no runtime process or timer-backed execution was started');
  const store = new FolioStore(databaseFile(h.home));
  try {
    assert.equal(new OuterLedger(store).listMissions().length, 0, 'invalid budgets leave no mission, cycle or planned task');
  } finally {
    store.close();
  }
});

test('the actual CLI rejects an out-of-range timer at all four entry points before touching the ledger', (t) => {
  const h = fixtureHarness(t);
  const invalid = String(MAX_TIMER_MS + 1);
  const invocations = [
    ['run', '--home', h.home, '--title', 'R15 invalid budget', '--brief', 'Must not reach any runtime.', '--timeout-ms', invalid, '--json'],
    ['inquiry', 'run', '--home', h.home, '--goal', 'Must not create an inquiry cycle.', '--max-inquiries', '1', '--timeout-ms', invalid, '--json'],
    ['inquiry', 'retry', 'mis_missing_fixture', '--home', h.home, '--timeout-ms', invalid, '--json'],
    ['inquiry', 'recover', 'mis_missing_fixture', '--home', h.home, '--task', 'itk_missing_fixture', '--reason', 'R15 validation probe', '--timeout-ms', invalid, '--json'],
  ];
  for (const args of invocations) {
    const result = invokeCli(args);
    assert.equal(result.status, 1, args.slice(0, 2).join(' '));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^Folio 错误：--timeout-ms must be an integer from 1 to 2147483647\r?\n$/);
    assert.doesNotMatch(result.stderr, /TimeoutOverflowWarning|总体定性|承担工作包|INVALID_ARGUMENT/);
  }
  const store = new FolioStore(databaseFile(h.home));
  try {
    assert.equal(new OuterLedger(store).listMissions().length, 0, 'no rejected command created a mission or inquiry cycle');
  } finally {
    store.close();
  }
});
