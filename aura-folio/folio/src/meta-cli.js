import { readFileSync } from 'node:fs';

import { databaseFile, resolveHome } from './config.js';
import { OuterLedger } from './control.js';
import { recoverInquiryCycle, retryInquiryCycle, runInquiryCycle } from './meta-runner.js';
import { FolioStore } from './store.js';
import { parseTimerOption } from './timer-budget.js';

function positiveInteger(value, label, fallback) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error(`${label} must be a positive integer`);
  return number;
}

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

function roleName(kind) {
  return { framework: '总体定性', producer: '工作包执行', verifier: '独立核验', synthesizer: '综合集成' }[kind] ?? kind;
}

function observationLabel(status) {
  return { unchanged: '未变', changed: '已改变', missing_or_unreadable: '缺失或不可读' }[status] ?? status;
}

export function formatPriorDriftRefusal(error) {
  const details = error?.details;
  if (error?.code !== 'INQUIRY_PRIOR_DRIFT_ACK_REQUIRED' || !details || !Array.isArray(details.drift)) return null;
  const lines = [
    `上一轮 ${details.previousCycleId} 有 ${details.drift.length} 项登记材料已改变、缺失或不可读；本次未开启下一轮、未启动角色。`,
  ];
  for (const item of details.drift) {
    const target = item?.kind === 'inquiry-artifact' && typeof item.path === 'string'
      ? `${item.path}（${item.role === 'materialized-report' ? '规范化报告' : '支撑文件'}）`
      : item?.kind === 'inquiry-source' && typeof item.name === 'string' && typeof item.snapshot === 'string'
        ? `${item.name} · ${item.snapshot}（原始输入快照）`
        : '未识别的登记项';
    lines.push(`  ${target} · ${observationLabel(item?.status)}`);
  }
  lines.push('  恢复登记字节后可普通重试；已知悉这些差异可加 --acknowledge-prior-drift。当前状态可用 inquiry show 查看。');
  return `${lines.join('\n')}\n`;
}

function printMission(mission) {
  const lines = [
    `总体任务：${mission.mission.title}`,
    `目的原文：${mission.mission.brief}`,
    `账本：${mission.ledger.events} 条，完整性 ${mission.ledger.integrity.ok ? '正常' : '异常'}`,
  ];
  for (const cycle of mission.meta.cycles) {
    lines.push('', `第 ${cycle.ordinal} 轮 · ${cycle.status} · ${cycle.id}`);
    if ((cycle.acknowledgedPriorDrift ?? []).length > 0) {
      lines.push(`  启动时已承认上一轮漂移 ${cycle.acknowledgedPriorDrift.length} 项（当时观察，非持续状态）：`);
      for (const item of cycle.acknowledgedPriorDrift) {
        const target = item.kind === 'inquiry-artifact'
          ? `${item.path}（${item.role === 'materialized-report' ? '规范化报告' : '支撑文件'}）`
          : `${item.name} · ${item.snapshot}（原始输入快照）`;
        lines.push(`    ${target} · ${observationLabel(item.status)}`);
      }
    }
    const sourceStates = new Map((mission.inquirySources ?? []).filter((item) => item.cycleId === cycle.id).map((item) => [item.id, item]));
    for (const source of cycle.sources ?? []) {
      const observed = sourceStates.get(source.id)?.status ?? 'not_reported';
      lines.push(`  原始输入快照 ${source.name} · ${source.bytes} 字节 · SHA-256 ${source.sha256} · ${observationLabel(observed)}`);
    }
    for (const task of cycle.tasks) {
      const run = task.run;
      const receipt = run?.receipts ? `回执 ${run.receipts.count} 条${run.receipts.continuous ? '连续' : '不连续'}，工具 ${run.toolCalls}/${run.toolResults}` : '尚无运行';
      const attempt = (task.attempt ?? 1) > 1 ? ` · 尝试 ${task.attempt}` : '';
      const superseded = task.supersededByTaskId ? ' · 已由新尝试替代' : '';
      lines.push(`  ${roleName(task.kind)}${task.inquiryKey ? ` ${task.inquiryKey}` : ''} · ${task.title} · ${task.state}${attempt}${superseded} · ${run ? `${run.status} / ${run.sessionId} / ${receipt}` : ''}`);
      if (task.rejection) lines.push(`    未收为报告：${task.rejection.failure.code} ${task.rejection.failure.message}`);
      if (task.recoveryOfTaskId) lines.push(`    人工声明接管：取代未完成尝试 ${task.recoveryOfTaskId}（原运行 ${task.recoveredFromRunId ?? '无'}）；理由：${task.recoveryReason}`);
      for (const observed of (mission.inquiryArtifacts ?? []).filter((item) => item.cycleId === cycle.id && item.taskId === task.taskId)) {
        const role = observed.role === 'materialized-report' ? '规范化报告' : '支撑文件';
        lines.push(`    登记产物：${role} · ${observed.path} · ${observationLabel(observed.status)}`);
      }
      for (const retained of (mission.inquiryRetainedFiles ?? []).filter((item) => item.cycleId === cycle.id && item.taskId === task.taskId)) {
        const role = retained.role === 'materialized-report' ? '规范化报告' : '支撑文件';
        lines.push(`    留存副本：${role} · ${retained.path} · ${observationLabel(retained.status)}`);
      }
    }
    if (cycle.frame) {
      lines.push('', `总体定性：${cycle.frame.restatement}`);
      lines.push(`  边界内：${cycle.frame.boundary.inside.join('；')}`);
      lines.push(`  环境与接口：${cycle.frame.boundary.outside.join('；')}；${cycle.frame.boundary.interfaces.join('；')}`);
      lines.push(`  矛盾：${cycle.frame.tensions.join('；')}`);
      lines.push(`  假设：${cycle.frame.hypotheses.join('；')}`);
      lines.push(`  未知：${cycle.frame.unknowns.join('；')}`);
    }
    for (const task of cycle.tasks.filter((item) => item.kind === 'producer' && item.report)) {
      lines.push('', `工作包 ${task.inquiryKey}（${task.quantitative ? '定量' : '定性'}）· ${task.title}`);
      lines.push(`  回答：${task.report.answer}`);
      lines.push(`  方法：${task.report.method.join('；')}`);
      for (const measure of task.report.measurements) {
        lines.push(`  量：${measure.name} = ${measure.estimate}${measure.unit ? ` ${measure.unit}` : ''}；推导：${measure.derivation}；来源：${measure.source}`);
      }
      if (task.report.limitations.length) lines.push(`  局限：${task.report.limitations.join('；')}`);
    }
    for (const task of cycle.tasks.filter((item) => item.kind === 'verifier' && item.report)) {
      lines.push('', `独立核验 ${task.inquiryKey} · ${task.title}`);
      if (task.report.supportingFiles.length) {
        lines.push(`  核验产物：${task.report.supportingFiles.map((file) => file.relative).join('；')}`);
      }
      for (const check of task.report.checks) {
        lines.push(`  [${check.judgment}] ${check.claim}\n    方法：${check.method}\n    实际观察：${check.observed}`);
      }
      if (task.report.notChecked.length) lines.push(`  未检查/不能确认：${task.report.notChecked.join('；')}`);
    }
    if (cycle.synthesis) {
      lines.push('', '综合集成');
      lines.push(`  认识变化：${cycle.synthesis.changes.join('；')}`);
      if (cycle.synthesis.agreements.length) lines.push(`  有依据的收敛：${cycle.synthesis.agreements.join('；')}`);
      if (cycle.synthesis.conflicts.length) lines.push(`  仍冲突：${cycle.synthesis.conflicts.join('；')}`);
      lines.push(`  未知：${cycle.synthesis.unresolved.join('；')}`);
      lines.push(`  下一步：${cycle.synthesis.nextStep.action}`);
      lines.push(`  请人判断：${cycle.synthesis.decision.question}`);
      for (const [index, option] of cycle.synthesis.decision.options.entries()) lines.push(`    ${index + 1}. ${option.label}：${option.consequence}`);
    }
    if (cycle.decision) {
      lines.push('', `人的决定：${cycle.decision.outcome}；理由：${cycle.decision.rationale}`);
      if (cycle.decision.selectedOption) lines.push(`  人选择的综合方向：第 ${cycle.decision.selectedOption.index} 项「${cycle.decision.selectedOption.label}」`);
      if (cycle.decision.acknowledgedDrift?.length) {
        lines.push(`  决定时已确认漂移（${cycle.decision.acknowledgedDrift.length} 项；只记录当时观察，不表示产物仍可用）：`);
        for (const item of cycle.decision.acknowledgedDrift) {
          const label = item.kind === 'inquiry-source'
            ? `原始输入快照 ${item.name}：${item.snapshot}`
            : `${roleName(item.taskKind)} ${item.role === 'materialized-report' ? '规范化报告' : '支撑文件'}：${item.path}`;
          lines.push(`    ${label} · ${observationLabel(item.status)}`);
        }
      }
    }
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}

function inquiryProgress(update) {
  if (!update || update.kind !== 'inquiry') return;
  if (update.event === 'retry-claimed') process.stderr.write(`[显式重试 ${update.attempt}] ${roleName(update.role)}：仅重做未完成工作包，不重开周期、不替代人的决定\n`);
  else if (update.event === 'recovery-claimed') process.stderr.write(`[人工声明接管 ${update.attempt}] ${roleName(update.role)}：保留旧尝试，不声称旧运行已停止\n`);
  else if (update.event === 'planned') process.stderr.write(`[${roleName(update.role)}] ${update.title}\n`);
  else if (update.event === 'reported') process.stderr.write(`  ${update.role} 已返回，正式报告已落盘\n`);
  else if (update.event === 'rejected') process.stderr.write(`  ${update.role} 的最终文本未满足报告契约：${update.error.message}\n`);
  else if (update.event === 'stopped') process.stderr.write(`  ${update.role} 官方终态 ${update.runStatus}，停在当前阶段\n`);
  else if (update.event === 'awaiting-human') process.stderr.write('[待人的总体判断] 综合报告已经形成；没有自动接受或自动开启下一轮。\n');
  else if (update.event === 'run' && update.progress?.kind === 'state') process.stderr.write(`  ${update.role}：${update.progress.status}\n`);
  else if (update.event === 'run' && update.progress?.kind === 'event' && !update.progress.duplicate
    && ['tool/call', 'tool/result', 'turn/end'].includes(update.progress.type)) {
    const suffix = update.progress.type === 'tool/call' ? (update.progress.data?.name ?? '')
      : update.progress.type === 'turn/end' ? JSON.stringify(update.progress.data?.reason ?? {}) : '';
    process.stderr.write(`    seq ${update.progress.seq} ${update.progress.type} ${suffix}\n`);
  }
}

export async function runInquiryCli(positional, options) {
  const action = positional[0];
  if (!['run', 'retry', 'recover', 'show', 'judge'].includes(action)) throw new Error('inquiry needs an action: run, retry, recover, show or judge');
  if (action === 'run') {
    if (positional.length !== 1) throw new Error('inquiry run takes no extra positional arguments; pass --goal or --mission');
    const existingMission = options.mission;
    let goal;
    if (existingMission !== undefined) {
      if (options.goal !== undefined) throw new Error('use either --mission to continue an existing mission or --goal for a new one, not both');
      if (!existingMission.trim()) throw new Error('--mission needs an existing mission id');
    } else {
      goal = options.goal;
      if (goal === '-') goal = readFileSync(0, 'utf8');
      if (!goal) throw new Error('--goal is required for a new inquiry (or --goal - to read stdin; --mission <id> continues a decided mission)');
    }
    const controller = new AbortController();
    const onInterrupt = () => controller.abort(new Error('Folio inquiry interrupted'));
    process.once('SIGINT', onInterrupt);
    try {
      const mission = await runInquiryCycle({
        home: options.home, ...(existingMission !== undefined ? { missionId: existingMission } : { goal }), title: options.title,
        maxInquiries: positiveInteger(options['max-inquiries'], '--max-inquiries', 2),
        timeoutMs: parseTimerOption(options['timeout-ms'], '--timeout-ms', 300000),
        sources: options.sources ?? [],
        acknowledgePriorDrift: options['acknowledge-prior-drift'] === true,
        signal: controller.signal,
        onProgress: inquiryProgress,
      });
      if (options.json) process.stdout.write(`${JSON.stringify(mission, null, 2)}\n`);
      else printMission(mission);
      return 0;
    } finally {
      process.off('SIGINT', onInterrupt);
    }
  }
  if (action === 'retry') {
    if (positional.length !== 2) throw new Error('inquiry retry needs exactly one missionId');
    const allowed = new Set(['home', 'json', 'cycle', 'timeout-ms']);
    for (const [name, value] of Object.entries(options)) {
      const supplied = Array.isArray(value) ? value.length > 0 : value !== undefined;
      if (!allowed.has(name) && supplied) {
        throw new Error('inquiry retry resumes the recorded task only; only --home, --cycle, --timeout-ms and --json are accepted');
      }
    }
    const controller = new AbortController();
    const onInterrupt = () => controller.abort(new Error('Folio inquiry retry interrupted'));
    process.once('SIGINT', onInterrupt);
    try {
      const mission = await retryInquiryCycle({
        home: options.home, missionId: positional[1], cycleId: options.cycle ?? null,
        timeoutMs: parseTimerOption(options['timeout-ms'], '--timeout-ms', 300000),
        signal: controller.signal, onProgress: inquiryProgress,
      });
      if (options.json) process.stdout.write(`${JSON.stringify(mission, null, 2)}\n`);
      else printMission(mission);
      return 0;
    } finally {
      process.off('SIGINT', onInterrupt);
    }
  }
  if (action === 'recover') {
    if (positional.length !== 2) throw new Error('inquiry recover needs exactly one missionId');
    const allowed = new Set(['home', 'json', 'cycle', 'timeout-ms', 'task', 'run', 'reason']);
    for (const [name, value] of Object.entries(options)) {
      const supplied = Array.isArray(value) ? value.length > 0 : value !== undefined;
      if (!allowed.has(name) && supplied) {
        throw new Error('inquiry recover releases only one identified unfinished task; only --home, --cycle, --task, --run, --reason, --timeout-ms and --json are accepted');
      }
    }
    if (typeof options.task !== 'string' || !options.task.trim()) throw new Error('--task is required to identify the unfinished attempt');
    if (typeof options.reason !== 'string' || !options.reason.trim()) throw new Error('--reason is required for an operator-attested release');
    const controller = new AbortController();
    const onInterrupt = () => controller.abort(new Error('Folio inquiry recovery interrupted'));
    process.once('SIGINT', onInterrupt);
    try {
      const mission = await recoverInquiryCycle({
        home: options.home, missionId: positional[1], cycleId: options.cycle ?? null,
        taskId: options.task, runId: options.run ?? null, reason: options.reason,
        timeoutMs: parseTimerOption(options['timeout-ms'], '--timeout-ms', 300000),
        signal: controller.signal, onProgress: inquiryProgress,
      });
      if (options.json) process.stdout.write(`${JSON.stringify(mission, null, 2)}\n`);
      else printMission(mission);
      return 0;
    } finally {
      process.off('SIGINT', onInterrupt);
    }
  }
  if (action === 'show') {
    if (positional.length !== 2) throw new Error('inquiry show needs a missionId');
    const mission = withReadLedger(options.home, (ledger) => ledger.getMission(positional[1]));
    if (options.json) process.stdout.write(`${JSON.stringify(mission, null, 2)}\n`);
    else printMission(mission);
    return 0;
  }
  if (action === 'judge') {
    if (positional.length !== 2) throw new Error('inquiry judge needs a missionId');
    let selectedOption;
    if (options.option !== undefined) {
      if (!/^[1-9]\d*$/.test(options.option)) throw new Error('--option must be the 1-based number of a direction shown by inquiry show');
      selectedOption = Number(options.option);
    }
    let cycleId = options.cycle;
    if (!cycleId) {
      const state = withReadLedger(options.home, (ledger) => ledger.getMission(positional[1]).meta.cycles);
      const open = state.filter((cycle) => !cycle.decision && cycle.synthesis);
      if (open.length !== 1) throw new Error('--cycle is required unless exactly one cycle is awaiting a human decision');
      cycleId = open[0].id;
    }
    const decision = withLedger(options.home, (ledger) => ledger.recordInquiryDecision(positional[1], {
      cycleId, outcome: options.outcome, rationale: options.rationale, selectedOption,
      acknowledgeDrift: options['acknowledge-drift'] === true,
    }));
    if (options.json) process.stdout.write(`${JSON.stringify(decision, null, 2)}\n`);
    else {
      process.stdout.write(`已记录人的决定：${decision.outcome}\n理由：${decision.rationale}\n`);
      if (decision.selectedOption) process.stdout.write(`所选综合方向：第 ${decision.selectedOption.index} 项「${decision.selectedOption.label}」\n`);
      if (decision.acknowledgedDrift?.length) process.stdout.write(`注意：记录决定时存在 ${decision.acknowledgedDrift.length} 项已改变、缺失或不可读的登记产物或来源快照；操作员已显式确认，观察快照随决定入账，不表示这些内容仍可用。\n`);
      if (decision.outcome === 'continue') process.stdout.write(`下一步由人显式发起：folio inquiry run --mission ${positional[1]} --home ${options.home}\n`);
    }
    return 0;
  }
  throw new Error(`unknown inquiry action: ${action}`);
}
