import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { databaseFile } from './config.js';
import { OuterLedger } from './control.js';
import { planReconciliation } from './recovery.js';
import { FolioStore } from './store.js';

const STATUS = {
  undecided: '未裁决',
  continue: '人工决定继续（不是通过）',
  accept: '已接受（人工判断）',
  reject: '已拒绝（人工判断）',
  stop: '已停止（人工判断）',
};

const RELATION = {
  untouched: '未触及', supported: '有支持记录（未自动裁决）', refuted: '有反驳记录', contested: '支持与反驳并存',
  snapshot_unavailable: '有登记关系，但文件快照当前不可复查；不算有效支持或反驳',
};

const ASSIGNMENT_STATE = {
  waiting_for_dependency: '等待上游分配产生运行',
  blocked_upstream_unknown: '上游运行未知，不能推进',
  blocked_upstream_not_returned: '上游运行未交付，不推进',
  ready_to_dispatch: '就绪，可交给未来真实执行适配器（本切片不会派发）',
  run_prepared: '已预留运行身份，尚未执行',
  run_started: '官方运行时初始化，尚未确认入队',
  run_enqueued: '官方已入队，等待终态',
  run_returned: '已返回（待核对，不是通过）',
  run_ended_other: '官方以其他原因结束',
  run_unknown: '未知，不能推进',
  run_failed_to_start: '未提交',
};

function roleText(role) {
  return role === 'producer' ? '生成' : '核验';
}

function printMission(mission, inspection, stdout) {
  const lines = [
    `总体任务：${mission.mission.id} — ${mission.mission.title}`,
    `状态：${STATUS[mission.missionStatus] ?? mission.missionStatus}`,
    `原文：${mission.mission.brief}`,
    `工作区：${mission.mission.workspace}`,
    `账本：${mission.ledger.events} 条；完整性和哈希链 ${mission.ledger.integrity.ok ? '校验通过' : `校验失败（${mission.ledger.integrity.reason} @ seq ${mission.ledger.integrity.seq}）`}；head ${mission.ledger.headHash}`,
    '以下均为 Folio 自有的安排、证据关系与人的记录；官方“已返回”不等于任务通过。',
    '',
    `验收条件（${mission.criteria.length}）：`,
  ];
  if (mission.criteria.length === 0) lines.push('  尚未登记验收条件；不能直接接受。');
  for (const item of mission.criteria) {
    lines.push(`  [${RELATION[item.state]}] ${item.id}：${item.text}（支持 ${item.counts.supports}，反驳 ${item.counts.refutes}）`);
  }
  lines.push('', `假设与未决（${mission.hypotheses.length}）：`);
  if (mission.hypotheses.length === 0) lines.push('  尚未登记。');
  for (const item of mission.hypotheses) {
    lines.push(`  [${RELATION[item.state]}] ${item.id}：${item.statement}（支持 ${item.counts.supports}，反驳 ${item.counts.refutes}）`);
  }
  lines.push('', `证据（${mission.evidence.length}）：`);
  if (mission.evidence.length === 0) lines.push('  尚未登记。');
  for (const item of mission.evidence) {
    const status = item.active ? '有效' : `已撤回：${item.retractionRationale}`;
    if (item.kind === 'file') {
      const snapshot = item.snapshotCheck?.status === 'unchanged' ? '当前文件仍匹配登记快照'
        : item.snapshotCheck ? '当前文件与登记快照不一致或不可读，不计入有效关系' : '';
      lines.push(`  [${status}${snapshot ? `；${snapshot}` : ''}] ${item.id} 文件快照：${item.title}；${item.source.path}；SHA-256 ${item.source.sha256}；${item.source.bytes} bytes${item.note ? `；备注：${item.note}` : ''}`);
    } else {
      lines.push(`  [${status}] ${item.id} 人的陈述（不是独立验证）：${item.title} — ${item.source.statement}`);
    }
  }
  if (inspection?.length) {
    const labels = { unchanged: '登记时快照仍匹配', changed: '文件已变化，原快照仍保留为历史观察', missing_or_unreadable: '文件当前缺失或不可读' };
    for (const check of inspection) lines.push(`  当前文件核对 ${check.evidenceId}：${labels[check.status]}。`);
  }
  lines.push('', `证据关系（${mission.links.length}）：`);
  if (mission.links.length === 0) lines.push('  尚未记录谁以什么理由把哪条证据关联到哪项主张。');
  for (const link of mission.links) {
    lines.push(`  ${link.active ? '[有效]' : '[已撤回]'} ${link.id}：${link.evidenceId} ${link.stance === 'supports' ? '支持' : '反驳'} ${link.targetType}:${link.targetId} — ${link.rationale}（评估者 ${link.assessedBy?.kind ?? '未知'}；非模型自动认证）${link.active ? '' : `；撤回理由：${link.retractionRationale}`}`);
  }
  lines.push('', '验收就绪性：');
  if (mission.assessment.readyForAcceptance) {
    lines.push(`  所有 ${mission.assessment.criteriaCount} 项验收条件都有有效支持记录且无有效反驳。它只供人工裁决，尚未自动接受。`);
  } else {
    lines.push(`  不可直接接受：${mission.assessment.readyCount}/${mission.assessment.criteriaCount} 项就绪。${mission.assessment.meaning}`);
    for (const block of mission.assessment.blocking) {
      const reason = block.reason === 'ACTIVE_REFUTATION_RECORDED' ? '存在有效反驳'
        : block.reason === 'EVIDENCE_SNAPSHOT_NOT_CURRENT' ? '登记时曾有支持，但文件快照当前不可复查' : '缺少有效支持';
      lines.push(`    ${block.criterionId}：${reason}（当前有效：支持 ${block.supports}，反驳 ${block.refutes}；登记关系：支持 ${block.recordedCounts?.supports ?? 0}，反驳 ${block.recordedCounts?.refutes ?? 0}）`);
    }
  }
  lines.push('', `人的判断记录（${mission.judgments.length}）：`);
  if (mission.judgments.length === 0) lines.push('  尚未裁决。就绪不等于接受，官方已返回也不等于接受。');
  for (const judgment of mission.judgments) {
    lines.push(`  seq ${judgment.seq} ${judgment.judgmentId}：${STATUS[judgment.outcome] ?? judgment.outcome}；${judgment.rationale}；记录者 ${judgment.actor?.kind}（本地自愿声明，无身份认证）${judgment.acceptedWithOpenItems ? '；明确带未决项接受' : ''}${judgment.readinessAtJudgment?.readyForAcceptance === false ? `；当时阻塞 ${judgment.readinessAtJudgment.blocking.length} 项` : ''}`);
  }
  if (mission.acceptance?.needsReview) {
    lines.push('  ⚠ 最近一次接受之后出现变化，或接受时带未决项；原接受记录不擦除，但应重新核对。');
    for (const item of mission.acceptance.reviewItemsAfterAcceptance) lines.push(`    接受后新增相关事件 seq ${item.seq}：${item.kind}`);
  }
  lines.push('', `角色与分配（${mission.assignments.length}）：这些是计划或身份记录，不是已执行核验。`);
  if (mission.assignments.length === 0) lines.push('  尚未安排。');
  for (const item of mission.assignments) {
    lines.push(`  ${item.id} [${roleText(item.role)} / ${ASSIGNMENT_STATE[item.state] ?? item.state}] ${item.brief}`);
    if (item.dependsOn.length) lines.push(`    依赖：${item.dependsOn.join('、')}`);
    if (item.targetRefs.length) lines.push(`    关注：${item.targetRefs.join('、')}`);
    lines.push(`    运行：${item.runId ?? '未附着'}${item.runId ? `（${item.runStatus ?? '未知'}）` : ''}`);
    for (const check of item.independence) {
      lines.push(`    相对 ${check.producerAssignmentId} 的独立性：${check.qualified ? `满足最低身份条件 [${check.tags.join(', ')}]` : `不满足 [${check.reasons.join(', ')}]`}。${check.note}`);
    }
  }
  lines.push('', `官方运行（${mission.runs.length}）：历史执行证据；其完成不是验收。`);
  if (mission.runs.length === 0) lines.push('  尚未关联运行。');
  for (const run of mission.runs) {
    lines.push(`  ${run.id}：${run.status}；${run.provider} / ${run.model}；会话 ${run.sessionId}；回执 ${run.receipts?.count ?? 0} 条，连续 ${run.receipts?.continuous ?? '未知'}`);
  }
  stdout.write(`${lines.join('\n')}\n`);
}

function targetParts(target) {
  const match = /^(criterion|hypothesis):(.+)$/.exec(target ?? '');
  if (!match) throw new Error('--target must be criterion:<id> or hypothesis:<id>');
  return { targetType: match[1], targetId: match[2] };
}

function show(ledger, missionId, options) {
  const mission = ledger.getMission(missionId);
  if (options.json) process.stdout.write(`${JSON.stringify(mission, null, 2)}\n`);
  else printMission(mission, mission.artifactInspection, process.stdout);
  return mission.ledger.integrity.ok;
}

/**
 * Local, non-DSH mission control. No method in this module imports the SDK or
 * launches a model. All facts are explicit local-user records.
 */
export function runMissionCli(positional, options) {
  const [action, ...rest] = positional;
  if (!action) throw new Error('mission needs an action; see folio --help');
  if (action === 'recovery-check') {
    if (rest.length !== 0) throw new Error('mission recovery-check takes no positional ids');
    if (!options.run || !options.input) throw new Error('mission recovery-check needs --run and --input');
    const candidateFile = path.resolve(options.input);
    let candidate;
    try {
      candidate = JSON.parse(readFileSync(candidateFile, 'utf8'));
    } catch (error) {
      throw new Error(`cannot read candidate JSON ${candidateFile}: ${error.message}`);
    }
    const store = FolioStore.snapshot(databaseFile(options.home));
    try {
      const run = store.getRun(options.run, { includeReceipts: true });
      if (!run) throw new Error(`no such run: ${options.run}`);
      const plan = planReconciliation({ run, candidate, label: options.label ?? path.basename(candidateFile) });
      if (options.json) process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
      else {
        const lines = [
          '对账候选检查（只读预览，未写入运行状态，也不是官方会话导出器）：',
          `运行 ${run.id}；会话 ${plan.sessionId}；当前 ${plan.current.status}，回执 ${plan.current.receiptCount} 条，末序号 ${plan.current.lastSeq ?? '无'}，连续 ${plan.current.continuous}`,
          `候选：${plan.label}；${plan.candidate.eventCount} 条，新增序号 ${plan.candidate.addedSeqs.length ? plan.candidate.addedSeqs.join(', ') : '无'}；重叠一致 ${plan.candidate.overlapMatched}/${plan.candidate.overlapCompared}`,
          `并集：回执 ${plan.union.receiptCount} 条，连续 ${plan.union.continuous}，缺失 ${plan.union.missing.length ? plan.union.missing.join(', ') : '无'}，终态 ${plan.union.terminal ? `${plan.union.terminal.reason?.kind ?? '未知'} @ seq ${plan.union.terminal.seq}` : '未观察到'}`,
          `结果：${plan.action}${plan.proposedStatus ? `；若得到权威来源核实，可建议 ${plan.proposedStatus}` : ''}`,
          plan.explanation,
          '重要：候选文件不因本地可读就成为官方证据；真正读取并核对官方会话及采纳对账仍需真实 DSH 适配器。',
        ];
        for (const conflict of plan.conflicts) lines.push(`冲突 ${conflict.code}${conflict.seq !== undefined ? ` @ seq ${conflict.seq}` : ''}`);
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      return 0;
    } finally {
      store.close();
    }
  }
  const store = ['list', 'show'].includes(action)
    ? FolioStore.snapshot(databaseFile(options.home))
    : new FolioStore(databaseFile(options.home));
  try {
    const ledger = new OuterLedger(store);
    if (action === 'create') {
      if (rest.length) throw new Error('mission create takes no positional arguments');
      const mission = ledger.createMission({
        title: options.title, brief: options.brief, workspace: options.workspace,
        criteria: options.criteria ?? [],
      });
      if (options.json) process.stdout.write(`${JSON.stringify(mission, null, 2)}\n`);
      else {
        process.stdout.write(`已创建总体任务 ${mission.mission.id}\n`);
        printMission(mission, null, process.stdout);
      }
      return 0;
    }
    if (action === 'list') {
      if (rest.length) throw new Error('mission list takes no positional arguments');
      const missions = ledger.listMissions();
      if (options.json) process.stdout.write(`${JSON.stringify(missions, null, 2)}\n`);
      else if (missions.length === 0) process.stdout.write('尚无总体任务。\n');
      else for (const item of missions) process.stdout.write(`${item.id}  ${STATUS[item.status] ?? item.status}${item.integrityOk ? '' : '  [账本哈希链校验失败]'}  验收${item.criteria} 假设${item.hypotheses} 证据${item.evidence} 有效关系${item.links} 分配${item.assignments} 运行${item.runs}  ${item.title}\n`);
      return 0;
    }
    if (rest.length < 1) throw new Error(`mission ${action} needs a missionId`);
    const missionId = rest[0];
    if (rest.length > 1) throw new Error(`unexpected positional argument: ${rest[1]}`);
    if (action === 'show') {
      return show(ledger, missionId, options) ? 0 : 1;
    }
    if (action === 'criterion') ledger.addCriterion(missionId, { text: options.text });
    else if (action === 'hypothesis') ledger.addHypothesis(missionId, { statement: options.statement });
    else if (action === 'evidence-file') ledger.addFileEvidence(missionId, { title: options.title, path: options.path, note: options.note });
    else if (action === 'evidence-human') ledger.addHumanEvidence(missionId, { title: options.title, statement: options.statement });
    else if (action === 'link') {
      if ((options.targets ?? []).length !== 1) throw new Error('mission link needs exactly one --target');
      ledger.linkEvidence(missionId, { evidenceId: options.evidence, ...targetParts(options.targets[0]), stance: options.stance, rationale: options.rationale });
    } else if (action === 'retract-link') ledger.retractLink(missionId, { linkId: options.link, rationale: options.rationale });
    else if (action === 'retract-evidence') ledger.retractEvidence(missionId, { evidenceId: options.evidence, rationale: options.rationale });
    else if (action === 'judge') ledger.recordJudgment(missionId, { outcome: options.outcome, rationale: options.rationale, acknowledgeOpenItems: Boolean(options['accept-open-items']) });
    else if (action === 'assign') ledger.planAssignment(missionId, { role: options.role, brief: options.brief, dependsOn: options.dependsOn ?? [], targetRefs: options.targets ?? [] });
    else if (action === 'attach') ledger.attachRun(missionId, { assignmentId: options.assignment, runId: options.run });
    else throw new Error(`unknown mission action: ${action}`);
    show(ledger, missionId, options);
    return 0;
  } finally {
    store.close();
  }
}
