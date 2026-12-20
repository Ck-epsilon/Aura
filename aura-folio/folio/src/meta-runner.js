import { randomUUID } from 'node:crypto';
import {
  constants as fsConstants, copyFileSync, existsSync, lstatSync, mkdirSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { databaseFile, loadConfig } from './config.js';
import { OuterLedger, digestFile } from './control.js';
import {
  extractJsonObject, validateFrame, validateProducerReport,
  validateSynthesisReport, validateVerifierReport,
} from './meta.js';
import { runMission } from './runner.js';
import { FolioStore, errorRecord } from './store.js';
import { isValidTimerBudget, MAX_TIMER_MS } from './timer-budget.js';

function failure(code, message, details) {
  const error = new Error(message);
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function json(value) {
  return JSON.stringify(value, null, 2);
}

const MAX_SOURCES = 32;

/**
 * Resolve the files a caller explicitly handed to this inquiry. This only
 * identifies bytes on the local disk; it says nothing about whether their
 * contents are true, complete or authorized for a wider use.
 */
function describeSources(sources) {
  if (!Array.isArray(sources)) throw failure('INVALID_ARGUMENT', 'sources must be an array of file paths');
  if (sources.length > MAX_SOURCES) throw failure('INVALID_ARGUMENT', `an inquiry accepts at most ${MAX_SOURCES} source files`);
  const seen = new Set();
  return sources.map((input) => {
    if (typeof input !== 'string' || input.length === 0) throw failure('INVALID_ARGUMENT', 'every source must be a non-empty file path');
    let original;
    try {
      original = realpathSync(path.resolve(input));
      if (!statSync(original).isFile()) throw new Error('not a regular file');
    } catch (error) {
      throw failure('SOURCE_UNREADABLE', `cannot read source file ${JSON.stringify(input)}: ${error.message}`);
    }
    const duplicateKey = process.platform === 'win32' ? original.toLowerCase() : original;
    if (seen.has(duplicateKey)) throw failure('DUPLICATE_SOURCE', `source file is listed more than once: ${JSON.stringify(input)}`);
    seen.add(duplicateKey);
    let observed;
    try {
      observed = digestFile(original);
    } catch (error) {
      throw failure('SOURCE_UNREADABLE', `cannot digest source file ${JSON.stringify(input)}: ${error.message}`);
    }
    return { name: path.basename(original), original, bytes: observed.bytes, sha256: observed.sha256 };
  });
}

function safeSnapshotName(index, name) {
  const cleaned = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '') || 'input';
  return `${String(index + 1).padStart(2, '0')}-${cleaned.slice(0, 120)}`;
}

/**
 * Copy the described bytes into a per-call snapshot before the inquiry opens.
 * A later task reads this snapshot, never the still-changing original path.
 */
function stageSourceSnapshots(workspace, missionId, inputs) {
  if (inputs.length === 0) return { directory: null, entries: [] };
  const batchId = `src_${randomUUID()}`;
  const directory = path.join(workspace, '.folio', missionId, 'inputs', batchId);
  ownedWorkspaceDirectory(workspace, ['.folio', missionId, 'inputs', batchId], 'SOURCE_SNAPSHOT_DIRECTORY', 'source snapshot');
  try {
    const entries = inputs.map((input, index) => {
      const snapshot = path.join(directory, safeSnapshotName(index, input.name));
      copyFileSync(input.original, snapshot);
      const copied = digestFile(snapshot);
      const canonicalWorkspace = realpathSync.native(path.resolve(workspace));
      const canonicalDirectory = realpathSync.native(directory);
      const canonicalSnapshot = realpathSync.native(snapshot);
      if (!canonicallyInside(canonicalWorkspace, canonicalDirectory)
        || !canonicallyInside(canonicalDirectory, canonicalSnapshot)) {
        throw failure('SOURCE_SNAPSHOT_OUTSIDE_WORKSPACE', 'the source snapshot Folio just copied no longer resolves inside its workspace snapshot directory');
      }
      if (copied.bytes !== input.bytes || copied.sha256 !== input.sha256) {
        throw failure('SOURCE_CHANGED', `source changed while Folio was copying it: ${input.name}`, {
          name: input.name, expected: { bytes: input.bytes, sha256: input.sha256 }, copied,
        });
      }
      return {
        id: `${batchId}-${index + 1}`, name: input.name, original: input.original,
        snapshot, bytes: copied.bytes, sha256: copied.sha256,
      };
    });
    return { directory, entries };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

function assertSourcesUnchanged(sources) {
  for (const source of sources) {
    let copied;
    try {
      copied = digestFile(source.snapshot);
    } catch (error) {
      throw failure('SOURCE_SNAPSHOT_CHANGED', `source snapshot is missing or unreadable: ${source.name}`, {
        sourceId: source.id, name: source.name, reason: error.message,
      });
    }
    if (copied.bytes !== source.bytes || copied.sha256 !== source.sha256) {
      throw failure('SOURCE_SNAPSHOT_CHANGED', `source snapshot changed after it was registered: ${source.name}`, {
        sourceId: source.id, name: source.name, recorded: { bytes: source.bytes, sha256: source.sha256 }, current: copied,
      });
    }
  }
}

function sourcesPrompt(sources) {
  if (!sources.length) return [];
  return [
    '本轮调用者显式交给 Folio 的原始输入快照如下。Folio 在运行前复制了它们并登记了实际字节数与 SHA-256；它们是待使用、待核验的材料，不是已经成立的主张，登记也不证明数据的代表范围或取得授权之外的使用许可。',
    ...sources.map((source) => `- ${source.snapshot}\n  ${source.name} · ${source.bytes} 字节 · SHA-256 ${source.sha256}`),
    '本轮只把这些快照路径中的固定字节当作原始输入，不要修改它们，也不要改用原路径或生产者另写的副本作为“原始数据”。引用证据时说明读到的是哪个快照及其局限。',
  ];
}

function originalAim(goal) {
  return `人的原始目的（原文，不改写，不用来代替你的判断）：\n${goal}`;
}

function reportContent(report) {
  const { artifact, supportingFiles, recordedAt, ...content } = report;
  void artifact; void supportingFiles; void recordedAt;
  return content;
}

function priorDriftNotice(inheritedDrift) {
  if (inheritedDrift.length === 0) return null;
  return `启动本轮时的本地观察：上一轮有 ${inheritedDrift.length} 项登记材料与登记的 SHA-256 或字节数不一致，或缺失／不可读；操作员已显式确认在这些条件下继续。上面的上一轮材料仍是账本中记录的版本，不是对当前磁盘文件的重读结果。该确认只表示知悉启动时观察，不修复文件、不证明旧判断正确、不限定哪些结论依赖它们，也不是对后续变化的持续监控。不得把改变后的字节当作已核验的新证据。`;
}

function carriedPast(previous, inheritedDrift = []) {
  return {
    previousRound: { ordinal: previous.ordinal, cycleId: previous.id },
    previousFrame: reportContent(previous.frame),
    previousSynthesis: reportContent(previous.synthesis),
    humanDecision: {
      decisionId: previous.decision.decisionId,
      outcome: previous.decision.outcome,
      selectedOption: previous.decision.selectedOption ?? null,
      rationale: previous.decision.rationale,
      recordedAt: previous.decision.createdAt,
    },
    ...(inheritedDrift.length > 0 ? { operatorAcknowledgedPriorCycleDriftAtLaunch: inheritedDrift } : {}),
  };
}

function framePrompt(goal, limit, continuation = null, inheritedDrift = []) {
  const carried = continuation ? [
    '这是同一个总体任务的后续轮次，不是另起任务。人的原始目的仍是上面的原文。上一轮的总体框架、综合集成报告和人的明确决定一并带给你；它们是被修订的材料，不是自动成立的事实。',
    json(carriedPast(continuation, inheritedDrift)),
    ...(inheritedDrift.length > 0 ? [priorDriftNotice(inheritedDrift)] : []),
    continuation.decision.selectedOption
      ? `人明确选择了上一轮综合给出的第 ${continuation.decision.selectedOption.index} 个方向：“${continuation.decision.selectedOption.label}”。选择及其后果是人的方向约束，不是认识正确或值得接受的证据。`
      : '人没有勾选上一轮综合的预设选项，而是写下了自己的方向；以人的原文为准，不要替人改成别的选项。',
    '请先忠实辨认人实际要求继续处理什么，以及人承担了什么后果；若人的选项与书面理由并不完全一致，保留这个真实分歧，不替人统一。然后修订上一版总体框架而不是原样复述：哪些认识应随新证据和人的方向重写，哪些未知仍然存在。新工作包应推进这个已被明确的方向，优先检验对总体判断最有区分力、且现在可以实际执行的事情，不重复上轮已经充分回答的问题，也不把人没有选择的选项偷偷塞回方向。上一轮的模型报告或核验自称不能当作已证实。',
  ] : [];
  return [
    '你受 Folio 总体层委托，在一个全新的官方 DSH 会话里承担“总体定性”工作。Folio 保存跨会话的总体认识和人的决定，DSH 是你用来理解、调查和使用工具的内核。',
    originalAim(goal),
    ...carried,
    '把这件事当作开放复杂巨系统来把握，不要马上给方案，也不要把别人假定的目标说成用户的。先说明系统内有哪些相互联系的部分，系统与外部环境交换什么；有哪些目标、代价和真实矛盾；哪些关键量目前只是定性的，怎样才可能被观测和检验；哪些整体判断可能是错的；还有哪些不能装作已经知道。',
    '然后提出当前最值得做的调查工作包。每个工作包都要能交回实际产物，而不是预先要求人同意你的观点。至少一个必须是定量的：说清量、尺度、数据或计算从哪来、怎样可能反驳它。',
    `给出 1–${limit} 个工作包，优先少而重要。本轮只做认识性总体定性，不需要查找资料：不要调用任何工具（尤其不要加载 skill 或 DSH 文档），不要创建或修改任何文件，不要调用别的代理或模型。直接在最终回复里完成。`,
    '最终一条回复必须只含一个合法 JSON 对象；不要 markdown 代码围栏、前后解释或尾随文字，不要把 JSON 写成文件或只交摘要。所有键名必须完全如下，全部用中文填写值：',
    json({
      restatement: '用自己的话复述原始目的，不偷换目标',
      boundary: { inside: ['系统内主要部分或过程'], outside: ['外部相关方、条件或环境'], interfaces: ['内外之间实际交换什么'] },
      aims: ['目的或目标；有冲突就分列'],
      tensions: ['至少一个真实的目标、资源或时间矛盾'],
      variables: [{ name: '关键变量名', definition: '清晰定义', measure: '如何观察或测量，不编造数据', scale: '单位或定性尺度' }],
      hypotheses: ['可被实际工作推翻的整体判断'],
      unknowns: ['当前确实不知道、会影响方向的事情'],
      inquiries: [{ kind: 'quantitative 或 qualitative', title: '工作包短标题', question: '这一个工作包要回答的问题', deliverable: '可交回并检查的实际产物' }],
    }),
    `约束：variables 给 2–5 项；hypotheses、unknowns 各给 2 项；boundary 各数组至多 4 项；tensions、aims 各至多 3 项；inquiries 给 1–${limit} 项且至少含一个 kind 为 "quantitative" 的条目。保持内容具体，优先说可检验的机制而不是口号。整个 JSON 控制在约 1500 个汉字以内，必须完整闭合，不要写重复解释。`,
  ].join('\n\n');
}

function producerPrompt(goal, frame, inquiry, sources = [], productionDirectory = null) {
  const taskNature = inquiry.kind === 'quantitative'
    ? '这是定量工作包。优先从真实输入或可复算的程序得到量，保留单位、原始来源和适用范围。每项 measurements 必须如实标 basis：measured 只用于直接观察或工具输出的事实；derived 是由已给输入和明确公式算出的结果；assumed 仅是假设下的估算，不能冒充实测。没有原始数据时，不要编造阶段耗时、百分比、节点数或基线；可以返回 measurements 空数组，在 answer 和 limitations 说清缺什么数据、目前不能测什么。假设演算只能是粗量级，并逐项标 assumed。'
    : '这是定性工作包。也要交回实际工作的结果，明确它的依据和局限，不把意见写成事实。';
  return [
    `你受 Folio 总体层委托，在一个全新的官方 DSH 会话里承担工作包“${inquiry.title}”的执行角色。`,
    originalAim(goal),
    ...sourcesPrompt(sources),
    '下面是总体研究角色给出的框架。它是可供修改的工作假设，不是真理，也不是让你同意它的指令：',
    json(frame),
    `你的唯一工作包：${inquiry.title}\n要回答的问题：${inquiry.question}\n应交付：${inquiry.deliverable}`,
    `${taskNature}\n在当前工作区里必须用实际工具做这份工作并留下至少一个成功工具结果：读需要的文件、运行计算或写真实产物都可以。不要加载 skill 或 DSH 文档，不要调用其他代理或模型，不要做另一份工作包，也不要给自己的答案发“通过”。需要创建支撑文件时只能写当前工作区内的相对路径，不得写工作区外。${productionDirectory ? `本次只允许把支撑文件写在 ${productionDirectory} 下，不得写到工作区根、其他任务目录或工作区外；需要时自行创建这个尚不存在的目录。` : ''}只把确实做过的写进 method；所有数字都应能追到计算、读取的数据或明确标为本轮假设。你是本次唯一的自动执行会话，没有自动配备的人类复核员；自我复核、同一模型再次编码、规则编码与自写编码互比，都只能称为自检或内部一致性检查，不得写成人工盲编码、独立双人复核或信度证据。`,
    '最终一条回复必须只含一个合法 JSON 对象，无围栏、无前后说明；即使前面用过工具，最终回复也要给完整报告，不要把 JSON 写到文件后只回复文件路径：',
    json({
      answer: '对本工作包问题的直接回答，含必要限度',
      method: ['实际做过的一步工作，按顺序；含读了什么/算了什么'],
      findings: ['最重要的发现，与回答和方法一致'],
      measurements: [{ name: '量名', estimate: '估计值或表达式，保留不确定性措辞', unit: '单位，不适用可简短说明', basis: 'measured、derived 或 assumed 三选一', derivation: '公式、步骤、假设', source: '实际数据/工具结果/文件，或明确说明为假设' }],
      limitations: ['这次工作不能支持的结论或局限'],
      files: [`如果你在工作区实际创建了支撑文件，列相对路径${productionDirectory ? `（必须在 ${productionDirectory} 下）` : ''}；没有就空数组`],
    }),
    `字段要求：method、findings 至多各三项；${inquiry.kind === 'quantitative' ? 'measurements 给一至二项，不能省略推导或来源；' : 'measurements 可以是空数组，最多一项；'}limitations、files 可以是空数组。整个 JSON 控制在约 900 个汉字以内，必须完整闭合，不要输出未使用的占位内容。`,
  ].join('\n\n');
}

function verifierPrompt(goal, inquiry, producerTask, verificationDirectory, sources = []) {
  const registeredReport = producerTask.report.artifact;
  const registeredSupport = producerTask.report.supportingFiles ?? [];
  return [
    `你受 Folio 总体层委托，在一个与执行者分开的全新官方 DSH 会话里承担工作包“${inquiry.title}”的独立核验角色。执行者已经结束，但它的报告只是待检查主張。`,
    originalAim(goal),
    ...sourcesPrompt(sources),
    ...(sources.length ? ['核验时回到同一组只读快照或由它派生的可复查产物独立重算，不能用执行者的转述代替原始字节；快照的登记状态不是内容正确性的证明。'] : []),
    `待核问题：${inquiry.question}`,
    `执行者报告的落盘文件：${producerTask.report.artifact.path}`,
    `Folio 登记该报告时观察到 ${registeredReport.bytes} 字节、SHA-256 ${registeredReport.sha256}。这是此后核对字节是否漂移的参照，不是内容真实或正确的证明。请以实际读取的字节核对；若不一致，明确报告不一致，不要把它当作原报告继续核验，Folio 也会在你返回后重算。`,
    ...(registeredSupport.length ? [
      '生产任务当时登记的支撑文件（可能仍只是执行者的未核主张；摘要只用于识别是否仍是同一份字节）：',
      ...registeredSupport.map((file) => `- ${file.relative} · ${file.bytes} 字节 · SHA-256 ${file.sha256}`),
    ] : []),
    `先前生产运行的官方身份：${producerTask.runId}，会话 ${producerTask.run.sessionId}。这个身份本身不证明内容正确。`,
    '请先真的调用 read 工具读取上面给出的完整报告路径，不要只声称读过。依赖数字、文件、可计算关系时，实际查原始数据或重算。不要加载 skill 或 DSH 文档。不要只复述执行者的自述，也不要要求它自己证明自己。执行者自己写的辅助文件也这么写，只是同一主张的重复，不是独立确认。只有你直接观察到原始输入、从原始输入复算，或检查出可判定的逻辑/算术关系，才可对相应主张写 supports 或 refutes。报告已承认没有实际数据、数字只是假设估算时，不能把这些数值当实测来 supports：对事实主张应为 refutes，对无法独立确认的部分应为 inconclusive，并保留 notChecked。若步骤合计与给定总量不符、把假设写成基线、或来源只是自述，也要明确指出。observed 必须是这次实际看到的内容或工具结果。',
    `此次只做核验，不修改原始输入、生产者报告或任何已有文件，不重做整个工作包，不调用其他代理或模型，也不作最终价值取舍。但核验不能只留下结论：请实际写出可复查的核验产物，例如你运行的重算脚本、它的输出、逐项对照表或实际检查记录。Folio 只为本次核验指定一个此前不存在的新目录 ${verificationDirectory}，并且不替你预先创建；请在本次运行中实际写出产物时自行创建，只允许在该目录内新建文件，或由你本次运行的脚本生成、更新其中自己的输出，不要写到其他位置。Folio 只登记这些文件的字节数与摘要，不因此相信其中的主张为真。所列产物合起来必须覆盖报告里所有依赖数据或脚本的复算主张：若写按某口径复算得到某数，该口径的实现和输出必须留在指定目录、可重放；只在临时命令或对话里算过而未落盘的数字，不得写成已核验，应保留不核验。落盘脚本、输出和文字记录必须一致，不同口径要分开实现，不能只保存能重算部分结论的脚本。`,
    '最终一条回复必须只含一个合法 JSON 对象，无围栏、无前后说明；即使前面写过文件，最终回复也要给完整报告：',
    json({
      checks: [{ claim: '被检查的具体主张', method: '实际怎样检查：读了哪个文件、用什么工具重算或查了什么', observed: '实际看到/算到什么；不能独立确认也直说', judgment: '只可为 supports、refutes 或 inconclusive 之一' }],
      notChecked: ['这次没有检查或无法检查、因而不能当作已成立的事项'],
      files: [`你实际写出的核验产物，工作区相对路径，须在 ${verificationDirectory} 下；至少一份`],
    }),
    'checks 给一至二项。不要把同一项含糊地全写 supports；有不能确认的就明确保留。files 只列你本次实际写出且存在的核验产物，不得列原始输入、生产者报告或只有计划的文件名。字符串内不要使用未转义的英文双引号，引用原文请用「」，确保严格合法 JSON。整个 JSON 控制在约 900 个汉字以内，必须完整闭合。',
  ].join('\n\n');
}

function synthesisPrompt(goal, frame, producers, verifiers, continuation = null, inheritedDrift = []) {
  const past = continuation ? carriedPast(continuation, inheritedDrift) : null;
  const carried = continuation ? [
    '这是同一总体任务的后续轮次。人的原始目的、上一轮综合与人的明确决定如下；上一轮的判断允许被这一轮的新工作改变，不能只替自己的旧版背书：',
    json({ previousRound: past.previousRound, previousSynthesis: past.previousSynthesis, humanDecision: past.humanDecision, ...(inheritedDrift.length > 0 ? { operatorAcknowledgedPriorCycleDriftAtLaunch: inheritedDrift } : {}) }),
    ...(inheritedDrift.length > 0 ? [priorDriftNotice(inheritedDrift)] : []),
    continuation.decision.selectedOption
      ? `人已明确选择第 ${continuation.decision.selectedOption.index} 个综合方向：“${continuation.decision.selectedOption.label}”。请判断这一轮新工作究竟推进了什么、是否真的朝这个方向提供了区分证据，哪些地方仍没有做到；不要把人的选择当成证据。`
      : '人写下了自己的继续方向。请判断这一轮新工作究竟推进了什么、是否真的服务于人写下的方向，哪些地方仍没有做到；不要把人的决定当成证据。',
  ] : [];
  return [
    '你受 Folio 总体层委托，在一个全新的官方 DSH 会话里承担“综合集成”。你不是投票裁判，也不替人接受结果。材料里有：先前的总体框架、各执行角色的报告、与它们对应的独立核验报告。',
    originalAim(goal),
    ...carried,
    '初始总体框架（曾用于安排工作，允许被结果改变）：',
    json(frame),
    '执行者的报告（各自有来源；方法或数字仍需按核验结果看待）：',
    json(producers.map((item) => ({ key: item.inquiry.key, kind: item.inquiry.kind, question: item.inquiry.question, report: item.report }))),
    '独立核验报告（同样是带来源的主张，不是自动事实或裁决）：',
    json(verifiers.map((item) => ({ key: item.inquiry.key, report: item.report }))),
    '请做真正的综合而不是把材料再抄一遍：哪些局部结果合起来改变了我们对总体的认识？哪些相互支持，哪些仍冲突？定量结果在什么假设、误差和边界内成立，能不能直接支持整体判断？哪些没有核到的地方仍是未知？下一轮最值得检验什么？',
    '必须保留真实分歧和不确定性；不要因为有两个角色说过就宣布成立，也不要把执行返回或核验返回等同于正确。basis 为 assumed 的数字不是实测；核验者说 supports 也不自动改变它。如果报告承认没有原始数据却给出精确阶段耗时，应把它作为需要反驳或待证的假设，不得当作该团队的基线来建议行动。不要给最终接受，把方向选择留给人。只根据给定材料，不编造额外事实。材料已全部给出，本轮不必调用工具：不要加载 skill 或 DSH 文档，不要创建或修改文件，不要重做各工作包。字符串内不要使用未转义的英文双引号，引用原文请用「」。最终一条回复必须只含一个合法 JSON 对象，无围栏、无前后说明：',
    json({
      changes: ['相对初始总体框架，认识具体改变了什么，为什么'],
      agreements: ['哪些结论有实际依据地收敛；没有可空数组'],
      conflicts: ['仍相互冲突或不能同时成立的事项；没有可空数组'],
      unresolved: ['仍未知、下一代工作必须处理的事项'],
      nextStep: { question: '下一轮最值得回答的问题', why: '为什么它对总体判断重要', action: '具体能做什么来检验' },
      decision: { question: '交给人总体判断的真正问题', options: [{ label: '一个方向选项', consequence: '选它意味着什么、要承担什么' }, { label: '至少另一个不同选项', consequence: '另一种代价或结果' }] },
    }),
    '约束：changes、unresolved 给一至三项；decision.options 给 2–3 个真正不同的方向，不只写“接受/拒绝”。整个 JSON 控制在约 1200 个汉字以内，必须完整闭合。',
  ].join('\n\n');
}

const SHELL_FAILURE_MARKERS = [
  /^\[timed out after \d+ms\]$/,
  /^\[stopped: .+\]$/,
  /^\[killed by signal: [^\]\r\n]+\]$/,
  /^\[sandbox: file access denied under [^\]\r\n]+ mode\]$/,
  /^\[sandbox: the sandbox runner itself failed under [^\]\r\n]+ mode — the command did not run; this is a sandbox problem, not a command failure\]$/,
];

function hasShellFailureMarker(output) {
  return output.split(/\r?\n/).some((line) => SHELL_FAILURE_MARKERS.some((marker) => marker.test(line)));
}

const SHELL_TOOL_NAMES = new Set(['pwsh', 'bash']);
// rc4's default spill-policy may replace a large rendered result with a
// head/tail preview and this terminal notice. Strip only the exact standard
// notice shape; ordinary command output and malformed lookalikes stay intact.
const SPILLED_SHELL_RESULT_FOOTER = /\r?\n\r?\n\(Omitted \d+ bytes\.(?: Omitted [1-9]\d* images\.)? Full formatted result stored at: [^\r\n]+\)\s*$/;
function withoutTerminalSpillNotice(output) {
  return SPILLED_SHELL_RESULT_FOOTER.test(output) ? output.replace(SPILLED_SHELL_RESULT_FOOTER, '') : output;
}
const PROMOTED_SHELL_RESULT = /(?:^|\r?\n)\[still running after \d+ms; moved to background job ([^\]\r\n]+)\]\s*$/;

function observedBackgroundJobId(toolName, input, output) {
  if (toolName === 'job_output' || toolName === 'job_kill') {
    return typeof input?.job_id === 'string' && input.job_id.length > 0 ? input.job_id : null;
  }
  if (!SHELL_TOOL_NAMES.has(toolName)) return null;
  output = withoutTerminalSpillNotice(output);
  const promoted = PROMOTED_SHELL_RESULT.exec(output);
  if (promoted) return promoted[1];
  const started = /^started background job ([^\]\r\n]+?)\s*$/.exec(output);
  return started?.[1] ?? null;
}

/**
 * Parse the terminal line rendered by rc4's job_output. A non-zero process
 * exit is a successful job status but a failed command; only a completed
 * exit 0 without sandbox notes counts as terminal successful work here.
 */
function backgroundJobOutcome(output) {
  output = withoutTerminalSpillNotice(output);
  const match = /(?:^|\r?\n)\[status: (running|stopping|completed|killed|failed)(?:, ([\s\S]*?))?\]\s*$/.exec(output);
  if (!match) return null;
  const [, status, detail] = match;
  if (status === 'running' || status === 'stopping') return { pending: true };
  if (status !== 'completed') return { failed: true };
  const completed = /^exit code: (-?\d+)(?:; ([\s\S]*))?$/.exec(detail ?? '');
  if (!completed) return { failed: true };
  const exitCode = Number(completed[1]);
  const notes = completed[2];
  if (exitCode !== 0 || notes !== undefined) return { failed: true, commandFailed: exitCode !== 0 };
  return { succeeded: true };
}

/**
 * Read rc4's typed job settlement instead of parsing model-visible text. A
 * shell process can exit non-zero with job status "completed"; a workflow
 * job only settles as completed on success. Shell jobs need rc4's clean
 * process shape. Other kinds stay conservative, including terminal pty-send:
 * its completed "session exited: 0" describes the terminal ending, which does
 * not by itself establish that this send completed intended work.
 */
function structuredJobOutcome(job) {
  if (job.status !== 'completed') return { failed: true };
  if (job.kind === 'workflow') return { succeeded: true };
  if (!SHELL_TOOL_NAMES.has(job.kind)) return { failed: true };
  const completed = /^exit code: (-?\d+)$/.exec(job.detail ?? '');
  if (!completed) return { failed: true };
  const exitCode = Number(completed[1]);
  if (exitCode !== 0) return { failed: true, commandFailed: true };
  return { succeeded: true };
}

const PROMOTED_SHELL_TIMEOUT = /(?:^|\r?\n)\[still running after ([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)ms; moved to background job ([^\]\r\n]+)\]\s*$/;

/**
 * A foreground pwsh/bash call is promoted at its resolved timeout while the
 * process keeps running. That job can settle before the batch commits the
 * already-rendered promoted result. The creating result is still a launch,
 * not completed work. rc4 clamps an explicit request to min(requested,
 * 600000) ms. An omitted request has no universal default: POSIX dsh-base
 * configures bash-sandbox at 60000 ms, while the local/pwsh default is
 * 120000 ms. Match those official rendered values and elapsed job time so a
 * fast command that merely prints a fake marker is not treated as a promotion.
 * Non-default executor configs need separate validation of this assumption.
 */
function settledShellWasPromoted(job, input, output) {
  const rendered = PROMOTED_SHELL_TIMEOUT.exec(withoutTerminalSpillNotice(output));
  if (!rendered || rendered[2] !== job.jobId) return false;
  let possibleTimeouts;
  if (typeof input?.timeoutMs === 'number') {
    if (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0) return false;
    possibleTimeouts = [Math.min(input.timeoutMs, 600_000)];
  } else {
    possibleTimeouts = job.kind === 'bash' ? [60_000, 120_000] : [120_000];
  }
  if (!Number.isFinite(job.startedAt) || !Number.isFinite(job.finishedAt)) return false;
  const elapsedMs = job.finishedAt - job.startedAt + 1;
  return possibleTimeouts.some((timeoutMs) => Number(rendered[1]) === timeoutMs && elapsedMs >= timeoutMs);
}

// rc4's official local read expands a leading "~", "~/" (every platform), or
// "~\" (Windows only) before resolving against its working directory. Match
// that input convention so an equivalent successful read is not rejected.
function expandReadHomePrefix(requested) {
  if (requested === '~' || requested.startsWith('~/') || (process.platform === 'win32' && requested.startsWith('~\\'))) {
    return `${homedir()}${requested.slice(1)}`;
  }
  return requested;
}

/**
 * Read the official tool receipts, not the role's self-report, to establish
 * whether a role actually did tool work and whether the verifier touched the
 * producer's report. This is an observation of activity, not proof of quality.
 */
function isScalarCallId(callId) {
  // Receipts round-trip through JSON, so object and array shapes cannot carry
  // an identity across their call and result events. Keep those malformed
  // transport values visible in raw receipts without treating reference
  // equality as a successful attribution.
  return typeof callId === 'string' || typeof callId === 'number' || typeof callId === 'boolean';
}

function observeToolWork(home, result, { readTarget = null, workspace = null } = {}) {
  const store = new FolioStore(databaseFile(home));
  let raw;
  try {
    raw = store.getRun(result.id, { includeReceipts: true });
  } finally {
    store.close();
  }
  const calls = [];
  const results = new Map();
  const callNames = new Map();
  const callInputs = new Map();
  const taintedJobs = new Set();
  const receipts = raw?.receipts ?? [];
  // rc4 records typed job lifecycle receipts alongside the rendered result.
  // Index them first: settlement can follow the reading tool result, and the
  // same job id links a launch, its settlement, and later job_output reads.
  const jobsById = new Map();
  for (const event of receipts) {
    const jobId = event.data?.jobId;
    if ((event.type !== 'job/registered' && event.type !== 'job/settled') || typeof jobId !== 'string' || jobId.length === 0) continue;
    const job = jobsById.get(jobId) ?? { jobId };
    if (typeof event.data?.kind === 'string') job.kind = event.data.kind;
    if (typeof event.data?.toolCall?.callId === 'string') job.callId = event.data.toolCall.callId;
    if (Number.isFinite(event.data?.startedAt)) job.startedAt = event.data.startedAt;
    if (event.type === 'job/registered') job.registeredSeq = event.seq;
    else {
      job.settledSeq = event.seq;
      job.status = typeof event.data?.status === 'string' ? event.data.status : null;
      job.detail = typeof event.data?.detail === 'string' ? event.data.detail : null;
      if (Number.isFinite(event.data?.finishedAt)) job.finishedAt = event.data.finishedAt;
    }
    jobsById.set(jobId, job);
  }
  const jobsByCall = new Map();
  for (const job of jobsById.values()) {
    if (job.callId === undefined) continue;
    jobsByCall.set(job.callId, [...(jobsByCall.get(job.callId) ?? []), job.jobId]);
  }
  for (const event of receipts) {
    if (event.type === 'tool/call') {
      let parsed = event.data?.arguments;
      if (typeof parsed === 'string') {
        try { parsed = JSON.parse(parsed); } catch { /* retain the raw argument string below */ }
      }
      calls.push({
        seq: event.seq, callId: event.data?.callId ?? null, name: event.data?.name ?? null,
        input: parsed,
      });
      if (event.data?.callId !== undefined && event.data?.callId !== null) {
        callNames.set(event.data.callId, event.data?.name ?? null);
        callInputs.set(event.data.callId, parsed);
      }
    } else if (event.type === 'tool/result') {
      const callId = event.data?.message?.toolCallId ?? event.data?.message?.source?.callId ?? null;
      const message = event.data?.message;
      const output = typeof message?.content === 'string'
        ? message.content
        : (message?.content ?? []).filter((part) => part?.type === 'text').map((part) => part.text ?? '').join('\n');
      if (callId === null) continue;
      const resultToolName = callNames.get(callId);
      const shellReceipt = SHELL_TOOL_NAMES.has(resultToolName);
      const linkedJobIds = jobsByCall.get(callId) ?? [];
      const linkedJob = linkedJobIds.length === 1 ? jobsById.get(linkedJobIds[0]) : null;
      const registeredBeforeResult = linkedJob !== null && linkedJob.registeredSeq !== undefined && linkedJob.registeredSeq < event.seq;
      const linkedForeground = registeredBeforeResult && linkedJob.settledSeq !== undefined && linkedJob.settledSeq < event.seq
        ? structuredJobOutcome(linkedJob)
        : null;
      const promotedBeforeResult = linkedForeground !== null && shellReceipt
        && settledShellWasPromoted(linkedJob, callInputs.get(callId), output);
      // A registered job without a settlement before its creating result is a
      // background launch or a promoted foreground command, not completed work.
      const linkedPending = registeredBeforeResult && (linkedForeground === null || promotedBeforeResult);
      let reportedStderr = false;
      let renderedFailure = false;
      let commandFailed = false;
      let observedJob = null;
      let backgroundLaunch = false;
      let jobTerminalSuccess = false;
      let backgroundJobFailed = false;
      let backgroundCommandFailed = false;
      if (linkedForeground !== null && !promotedBeforeResult) {
        // rc4's rendered foreground text mixes stdout, stderr, and status
        // markers without escaping. For a real linked job the typed settlement
        // is authoritative; literal output that resembles a marker is not a
        // command failure, and real stderr on a clean exit is not either.
        commandFailed = linkedForeground.commandFailed === true;
      } else if (linkedPending) {
        observedJob = linkedJob.jobId;
        backgroundLaunch = true;
      } else {
        // Compatibility fallback for older/incomplete receipts without the rc4
        // job lifecycle. A shell tool can deliver a readable result envelope
        // while the command itself exited non-zero; with no typed settlement,
        // inspect the command's rendered exit/stderr/failure markers instead.
        const exitCodes = shellReceipt ? [...output.matchAll(/\[exit code:\s*(-?\d+)\s*\]/g)] : [];
        const commandExit = exitCodes.length ? Number(exitCodes.at(-1)[1]) : null;
        reportedStderr = (shellReceipt || resultToolName === 'job_output') && /(^|\n)\[stderr\]\s*(\n|$)/.test(output);
        renderedFailure = shellReceipt && hasShellFailureMarker(output);
        const streamedFailure = resultToolName === 'job_output' && hasShellFailureMarker(output);
        observedJob = observedBackgroundJobId(resultToolName, callInputs.get(callId), output);
        const failedShellReceipt = shellReceipt && ((commandExit !== null && commandExit !== 0) || reportedStderr || renderedFailure || message?.isError === true || Boolean(event.data?.error));
        const cancelledJob = resultToolName === 'job_kill' && /^requested cancellation of job /.test(output);
        // Typed jobs own outcome derivation below. Raw text must not taint
        // them; a job_kill cancellation request still does.
        if (observedJob !== null && (cancelledJob || !jobsById.has(observedJob))
          && (failedShellReceipt || reportedStderr || streamedFailure || cancelledJob)) taintedJobs.add(observedJob);
        commandFailed = commandExit !== null && commandExit !== 0;
        if (resultToolName === 'job_output') {
          const structuredJob = observedJob !== null ? jobsById.get(observedJob) : undefined;
          const tainted = observedJob !== null && taintedJobs.has(observedJob);
          const job = structuredJob === undefined
            ? backgroundJobOutcome(output)
            : structuredJob.settledSeq !== undefined && structuredJob.settledSeq < event.seq
              ? structuredJobOutcome(structuredJob)
              : null;
          if (structuredJob !== undefined) {
            reportedStderr = false;
            renderedFailure = false;
          }
          jobTerminalSuccess = job?.succeeded === true && !tainted;
          backgroundJobFailed = job?.failed === true || (job?.succeeded === true && tainted);
          backgroundCommandFailed = job?.commandFailed === true;
        }
      }
      results.set(callId, {
        isError: message?.isError === true || Boolean(event.data?.error) || (linkedForeground !== null && linkedForeground.succeeded !== true) || commandFailed || reportedStderr || renderedFailure || backgroundJobFailed,
        commandFailed: commandFailed || backgroundCommandFailed,
        reportedStderr,
        renderedFailure,
        backgroundJobFailed,
        jobTerminalSuccess,
        observedJob,
        backgroundLaunch,
        linkedJob: registeredBeforeResult,
        output,
      });
    } else if (event.type === 'user/message') {
      const notice = event.data?.message ?? event.data;
      if (notice?.source?.kind !== 'tool-jobs') continue;
      const noticeText = typeof notice.content === 'string'
        ? notice.content
        : (notice.content ?? []).filter((part) => part?.type === 'text').map((part) => part.text ?? '').join('\n');
      const announcedJob = /^background job ([^ \r\n]+)/.exec(noticeText)?.[1] ?? null;
      const reportedNoticeStderr = /(^|\n)\[stderr\]\s*(\n|$)/.test(noticeText);
      if (announcedJob !== null && !jobsById.has(announcedJob) && (reportedNoticeStderr || hasShellFailureMarker(noticeText))) taintedJobs.add(announcedJob);
    }
  }
  // A job may first report failure through an inline completion notice or a
  // non-terminal output read. Apply the accumulated per-job taint after all
  // receipts, even if a later status-only job_output reports exit 0.
  for (const outcome of results.values()) {
    if (outcome.observedJob !== null && taintedJobs.has(outcome.observedJob)) {
      outcome.backgroundJobFailed = true;
      outcome.jobTerminalSuccess = false;
      outcome.isError = true;
    }
  }
  const callCounts = new Map();
  for (const call of calls) {
    if (call.callId !== null) callCounts.set(call.callId, (callCounts.get(call.callId) ?? 0) + 1);
  }
  const successful = calls.filter((call) => {
    if (!isScalarCallId(call.callId) || callCounts.get(call.callId) !== 1) return false;
    const outcome = results.get(call.callId);
    if (outcome === undefined || outcome.isError) return false;
    // Background controls are not completed work for any tool. A typed job
    // link also excludes non-shell workflow/terminal launches and promotions;
    // rc4-standard tools all declare their background request explicitly.
    if (outcome.backgroundLaunch === true) return false;
    if (call.input && typeof call.input === 'object' && !Array.isArray(call.input) && call.input.run_in_background === true) return false;
    // These official receipts report job control, not completed work. A
    // background or promoted launch is not terminal until a successful
    // job_output says so; job_list/list rows are not work receipts.
    if (call.name === 'job_output' && outcome.jobTerminalSuccess !== true) return false;
    if (call.name === 'job_list' || call.name === 'job_kill') return false;
    // Legacy receipts carry no typed job link; keep the rendered promoted
    // marker fallback for them. A linked job already decided by lifecycle.
    if (SHELL_TOOL_NAMES.has(call.name) && outcome.linkedJob !== true
      && PROMOTED_SHELL_RESULT.test(withoutTerminalSpillNotice(outcome.output))) return false;
    return true;
  });
  let readArtifact = false;
  if (readTarget) {
    let canonicalTarget = null;
    try { canonicalTarget = realpathSync.native(path.resolve(readTarget)); } catch { /* an unreadable target cannot be matched */ }
    readArtifact = canonicalTarget !== null && successful.some((call) => {
      if (call.name !== 'read' || !call.input || typeof call.input !== 'object' || Array.isArray(call.input)) return false;
      if (typeof call.input.file_path !== 'string' || call.input.file_path.length === 0) return false;
      const requestedPath = expandReadHomePrefix(call.input.file_path);
      const candidate = path.isAbsolute(requestedPath)
        ? path.resolve(requestedPath)
        : path.resolve(workspace ?? path.dirname(readTarget), requestedPath);
      try { return realpathSync.native(candidate) === canonicalTarget; } catch { return false; }
    });
  }
  const commandExitFailures = [...results.values()].filter((outcome) => outcome.commandFailed).length;
  const commandStderrResults = [...results.values()].filter((outcome) => outcome.reportedStderr).length;
  const shellFailureMarkerResults = [...results.values()].filter((outcome) => outcome.renderedFailure).length;
  const backgroundJobFailureResults = [...results.values()].filter((outcome) => outcome.backgroundJobFailed).length;
  return {
    observedCalls: calls.length,
    successfulCalls: successful.length,
    // Opaque official call identities of the calls counted above, in receipt
    // order. Counts alone cannot distinguish which attributed call succeeded
    // when a launch and a terminal read trade places. This is an audit link
    // to the receipts, not evidence that the work was useful or correct.
    successfulCallIds: successful.map((call) => call.callId),
    ...(commandExitFailures || commandStderrResults ? { commandExitFailures, commandStderrResults } : {}),
    ...(shellFailureMarkerResults ? { shellFailureMarkerResults } : {}),
    ...(backgroundJobFailureResults ? { backgroundJobFailureResults } : {}),
    ...(readTarget ? { readProducerReport: readArtifact } : {}),
  };
}

function strictlyInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return Boolean(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function canonicallyInside(root, candidate) {
  // win32 path.relative folds case even inside a per-directory case-sensitive
  // NTFS tree. Canonical real paths already have on-disk spelling, so compare
  // exact path segments (the separator is part of the prefix boundary).
  const boundary = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return candidate.length > boundary.length && candidate.startsWith(boundary);
}

function ownedWorkspaceDirectory(workspace, segments, codePrefix, description) {
  const root = path.resolve(workspace);
  let canonicalRoot;
  try {
    canonicalRoot = realpathSync.native(root);
  } catch (error) {
    throw failure(`${codePrefix}_UNOBSERVABLE`, `Folio cannot resolve its workspace for the ${description}: ${error.message}`);
  }
  let cursor = root;
  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    let metadata;
    try {
      metadata = lstatSync(cursor);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw failure(`${codePrefix}_UNOBSERVABLE`, `Folio cannot observe the ${description} directory below the workspace: ${error.message}`);
      }
      try {
        mkdirSync(cursor);
      } catch (mkdirError) {
        if (mkdirError.code !== 'EEXIST') {
          throw failure(`${codePrefix}_UNOBSERVABLE`, `Folio cannot create the ${description} directory below the workspace: ${mkdirError.message}`);
        }
      }
      try {
        metadata = lstatSync(cursor);
      } catch (statError) {
        throw failure(`${codePrefix}_UNOBSERVABLE`, `Folio cannot observe the ${description} directory below the workspace: ${statError.message}`);
      }
    }
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw failure(`${codePrefix}_NOT_REGULAR`, `Folio will not materialize the ${description} through a symbolic link, directory junction or non-directory in its workspace path`);
    }
    let canonical;
    try {
      canonical = realpathSync.native(cursor);
    } catch (error) {
      throw failure(`${codePrefix}_UNOBSERVABLE`, `Folio cannot resolve the ${description} directory: ${error.message}`);
    }
    if (!canonicallyInside(canonicalRoot, canonical)) {
      throw failure(`${codePrefix}_OUTSIDE_WORKSPACE`, `Folio will not materialize the ${description} when its directory resolves outside the workspace`);
    }
  }
  return cursor;
}

function observeListedFiles(files, workspace, { requiredDirectory = null, directoryWasAbsentBefore = null, directoryRole = 'verifier' } = {}) {
  const directoryCode = directoryRole === 'producer' ? 'ROLE_FILE_OUTSIDE_PRODUCTION' : 'ROLE_FILE_OUTSIDE_VERIFICATION';
  const observations = [];
  for (const file of files) {
    if (path.isAbsolute(file)) throw failure('ROLE_FILE_OUTSIDE_WORKSPACE', `report listed an absolute path; a working artifact must be a workspace-relative file: ${file}`);
    const resolved = path.resolve(workspace, file);
    const relative = path.relative(path.resolve(workspace), resolved);
    if (!strictlyInside(path.resolve(workspace), resolved)) {
      throw failure('ROLE_FILE_OUTSIDE_WORKSPACE', `report listed a file outside its working workspace: ${file}`);
    }
    // Lexical containment is not enough: a symlink or Windows junction below
    // the workspace can make a listed path name bytes elsewhere. Resolve both
    // sides before deciding containment, but retain the lexical path below for
    // the report, drift observations and retention semantics.
    let canonicalWorkspace;
    let canonicalFile;
    try {
      canonicalWorkspace = realpathSync.native(path.resolve(workspace));
      canonicalFile = realpathSync.native(resolved);
    } catch {
      throw failure('ROLE_FILE_MISSING', `report listed a supporting file that Folio cannot observe: ${file}`);
    }
    let observed;
    try { observed = statSync(canonicalFile); } catch {
      throw failure('ROLE_FILE_MISSING', `report listed a supporting file that Folio cannot observe: ${file}`);
    }
    if (!observed.isFile()) throw failure('ROLE_FILE_MISSING', `report listed a supporting file that Folio cannot observe: ${file}`);
    if (!canonicallyInside(canonicalWorkspace, canonicalFile)) {
      throw failure('ROLE_FILE_OUTSIDE_WORKSPACE', `report listed a linked path that resolves outside its working workspace: ${file}`);
    }
    if (requiredDirectory) {
      if (!strictlyInside(requiredDirectory, resolved)) {
        throw failure(directoryCode, `a ${directoryRole} artifact must be written under its assigned ${directoryRole} directory: ${file}`);
      }
      let canonicalRequired;
      try { canonicalRequired = realpathSync.native(requiredDirectory); } catch {
        throw failure(directoryCode, `Folio cannot resolve the ${directoryRole}'s assigned directory for this artifact: ${file}`);
      }
      if (!canonicallyInside(canonicalRequired, canonicalFile)) {
        throw failure(directoryCode, `a ${directoryRole} artifact's linked path resolves outside its assigned ${directoryRole} directory: ${file}`);
      }
      if (directoryWasAbsentBefore === false) {
        throw failure('ROLE_FILE_NOT_FRESH', `the assigned ${directoryRole} directory already existed before this run; Folio cannot infer that the listed file was produced by this ${directoryRole}: ${file}`);
      }
    }
    // Canonical containment alone would still let an in-workspace junction
    // alias a preexisting directory (including the assigned path itself).
    // Require the reported path below the workspace to traverse only actual
    // directories and end in a regular file, never a symbolic link/reparse
    // alias. The workspace root itself may be a configured link.
    let cursor = path.resolve(workspace);
    for (const segment of relative.split(path.sep)) {
      cursor = path.join(cursor, segment);
      let metadata;
      try { metadata = lstatSync(cursor); } catch {
        throw failure('ROLE_FILE_MISSING', `report listed a supporting file that Folio cannot observe: ${file}`);
      }
      if (metadata.isSymbolicLink()) {
        throw failure('ROLE_FILE_NOT_REGULAR', `report listed a path that traverses a symbolic link or directory junction; Folio records regular files at their actual workspace path, not a linked alias: ${file}`);
      }
    }
    observations.push({ path: resolved, relative, ...digestFile(canonicalFile) });
  }
  return observations;
}

/**
 * Keep a second copy of each observed file under Folio's home, addressed by
 * the digest already recorded in the ledger. This preserves bytes if the
 * workspace file is later changed or removed; it does not lock that file,
 * judge its contents or make the copy a trusted original.
 */
function retainEvidenceFiles(home, files) {
  if (files.length === 0) return files;
  const directory = path.join(path.resolve(home), 'retained-files');
  try {
    mkdirSync(directory, { recursive: true });
  } catch (error) {
    throw failure('ROLE_FILE_NOT_RETAINED', `Folio could not create its retained-file directory: ${error.message}`);
  }
  return files.map((file) => {
    const target = path.join(directory, file.sha256);
    if (existsSync(target)) {
      try {
        const existing = digestFile(target);
        if (existing.sha256 !== file.sha256 || existing.bytes !== file.bytes) {
          throw failure('RETAINED_FILE_CONFLICT', `retained copy for ${file.path} does not match its recorded digest; Folio will not overwrite it`);
        }
      } catch (error) {
        if (error.code === 'RETAINED_FILE_CONFLICT') throw error;
        throw failure('ROLE_FILE_NOT_RETAINED', `Folio could not verify the retained copy for ${file.path}: ${error.message}`);
      }
      return { ...file, retained: { path: target, sha256: file.sha256, bytes: file.bytes } };
    }
    const temporary = path.join(directory, `.${file.sha256}.${randomUUID()}.partial`);
    try {
      copyFileSync(file.path, temporary, fsConstants.COPYFILE_EXCL);
      const copied = digestFile(temporary);
      if (copied.sha256 !== file.sha256 || copied.bytes !== file.bytes) {
        throw failure('ROLE_FILE_CHANGED_BEFORE_RETENTION', `${file.path} no longer matches the bytes Folio observed when recording the report`);
      }
      try {
        renameSync(temporary, target);
      } catch (error) {
        let existing;
        try { existing = digestFile(target); } catch {
          throw failure('ROLE_FILE_NOT_RETAINED', `Folio could not place the retained copy for ${file.path}: ${error.message}`);
        }
        if (existing.sha256 !== file.sha256 || existing.bytes !== file.bytes) {
          throw failure('RETAINED_FILE_CONFLICT', `retained copy for ${file.path} already exists with different bytes`);
        }
      }
      return { ...file, retained: { path: target, sha256: file.sha256, bytes: file.bytes } };
    } catch (error) {
      if (error.code === 'ROLE_FILE_CHANGED_BEFORE_RETENTION' || error.code === 'RETAINED_FILE_CONFLICT') throw error;
      throw failure('ROLE_FILE_NOT_RETAINED', `Folio could not retain ${file.path}: ${error.message}`);
    } finally {
      rmSync(temporary, { force: true });
    }
  });
}

function artifactDocument(missionId, cycleId, task, result, report, supportingFiles, toolWork) {
  return {
    schema: 'folio.role-report/v1',
    materializedBy: 'Folio copied and validated the final JSON object from this official DSH run',
    missionId, cycleId, taskId: task.taskId, kind: task.kind, inquiryKey: task.inquiryKey,
    source: {
      runId: result.id, sessionId: result.session_id, messageId: result.message_id,
      provider: result.provider, model: result.model, status: result.status,
      receipts: result.projection.receipts, toolCalls: result.projection.toolCalls,
      toolResults: result.projection.toolResults, toolFailures: result.projection.toolFailures,
    },
    toolWork,
    supportingFiles,
    report,
  };
}

async function executeTask({
  home, workspace, missionId, cycleId, ledger, taskSpec, prompt,
  validate, reportKind, timeoutMs, onProgress, signal, spawnProcess, _protocol,
  readTargetArtifact = null, readTargetTaskId = null, verificationPrefix = null, productionPrefix = null, sources = [], retrySource = null, recoverySource = null,
}) {
  if (!isValidTimerBudget(timeoutMs)) {
    throw failure('INVALID_ARGUMENT', `timeoutMs must be an integer from 1 to ${MAX_TIMER_MS}`);
  }
  if (retrySource && recoverySource) {
    throw failure('INVALID_ARGUMENT', 'an inquiry attempt cannot be both a retry of a failure and an operator-attested recovery');
  }
  const pendingSource = retrySource ?? recoverySource;
  let task = null;
  if (pendingSource) {
    if (pendingSource.kind !== taskSpec.kind || (pendingSource.inquiryKey ?? null) !== (taskSpec.inquiryKey ?? null)) {
      const code = recoverySource ? 'INQUIRY_RECOVERY_MISMATCH' : 'INQUIRY_RETRY_MISMATCH';
      const label = recoverySource ? 'released' : 'failed';
      throw failure(code, `${label} ${pendingSource.kind} ${pendingSource.inquiryKey ?? ''} does not match the next unfinished ${taskSpec.kind} ${taskSpec.inquiryKey ?? ''}`);
    }
  } else {
    task = ledger.planInquiryTask(missionId, { cycleId, ...taskSpec });
    onProgress?.({ kind: 'inquiry', event: 'planned', taskId: task.taskId, title: task.title, role: task.kind });
  }
  const verificationDirectory = verificationPrefix ? path.resolve(workspace, verificationPrefix) : null;
  const verificationDirectoryWasAbsent = verificationDirectory ? !existsSync(verificationDirectory) : null;
  const productionDirectory = productionPrefix ? path.resolve(workspace, productionPrefix) : null;
  const productionDirectoryWasAbsent = productionDirectory ? !existsSync(productionDirectory) : null;
  const timeout = AbortSignal.timeout(timeoutMs);
  let claimError = null;
  const result = await runMission({
    home, title: task?.title ?? pendingSource.title, brief: prompt, missionId, timeoutMs,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout, spawnProcess, _protocol,
    onRunReserved: (reserved) => {
      if (!pendingSource) {
        ledger.attachInquiryRun(missionId, { cycleId, taskId: task.taskId, runId: reserved.id });
        return;
      }
      // The new attempt exists only with its fresh run already attached, so a
      // failed reservation or an abort before this point claims nothing.
      try {
        task = retrySource
          ? ledger.retryInquiryTask(missionId, { cycleId, runId: reserved.id })
          : ledger.recoverInquiryTask(missionId, {
            cycleId, taskId: recoverySource.taskId, runId: reserved.id,
            replacesRunId: recoverySource.runId ?? null, reason: recoverySource.recoveryReason,
          });
      } catch (error) {
        claimError = error;
        throw error;
      }
      onProgress?.(retrySource
        ? {
          kind: 'inquiry', event: 'retry-claimed', missionId, cycleId, taskId: task.taskId,
          retryOfTaskId: task.retryOfTaskId, attempt: task.attempt, role: task.kind, runId: reserved.id,
        }
        : {
          kind: 'inquiry', event: 'recovery-claimed', missionId, cycleId, taskId: task.taskId,
          recoveryOfTaskId: task.recoveryOfTaskId, attempt: task.attempt, role: task.kind, runId: reserved.id,
        });
    },
    onProgress: (progress) => onProgress?.({ kind: 'inquiry', event: 'run', taskId: task?.taskId ?? null, role: task?.kind ?? pendingSource.kind, progress }),
  });
  if (claimError) throw claimError;
  if (!task) {
    throw failure(recoverySource ? 'INQUIRY_RECOVERY_CLAIM_MISSING' : 'INQUIRY_RETRY_CLAIM_MISSING',
      'the official run returned without reserving the claimed inquiry attempt');
  }
  if (result.status !== 'returned') {
    onProgress?.({ kind: 'inquiry', event: 'stopped', taskId: task.taskId, role: task.kind, runId: result.id, runStatus: result.status });
    throw failure('INQUIRY_RUN_NOT_RETURNED',
      `${task.kind} run ${result.id} ended as ${result.status}; this cycle stops here and does not invent a later synthesis`,
      { taskId: task.taskId, runId: result.id, runStatus: result.status });
  }
  try {
    assertSourcesUnchanged(sources);
  } catch (error) {
    const recorded = errorRecord(error);
    ledger.rejectInquiryReport(missionId, {
      cycleId, taskId: task.taskId, runId: result.id,
      failure: { code: recorded.code ?? 'SOURCE_SNAPSHOT_CHANGED', message: recorded.message },
    });
    throw failure('INQUIRY_REPORT_REJECTED', recorded.message,
      { taskId: task.taskId, runId: result.id, cause: recorded });
  }
  if (task.kind === 'verifier' && readTargetTaskId) {
    const changedInputs = ledger.getMission(missionId).inquiryArtifacts.filter((item) =>
      item.cycleId === cycleId && item.taskId === readTargetTaskId && item.status !== 'unchanged');
    if (changedInputs.length > 0) {
      const labels = changedInputs.map((item) => `${item.role} ${item.path} (${item.status})`);
      const detail = labels.slice(0, 6).map((label) => label.length > 500 ? `${label.slice(0, 497)}...` : label).join('; ');
      const error = failure('INQUIRY_VERIFIER_INPUT_CHANGED',
        `${changedInputs.length} registered producer input${changedInputs.length === 1 ? '' : 's'} no longer matched the verifier's recorded bytes or size when it returned: ${detail}${labels.length > 6 ? `; and ${labels.length - 6} more` : ''}`);
      ledger.rejectInquiryReport(missionId, {
        cycleId, taskId: task.taskId, runId: result.id,
        failure: { code: error.code, message: error.message },
      });
      onProgress?.({ kind: 'inquiry', event: 'rejected', taskId: task.taskId, role: task.kind, runId: result.id, error: errorRecord(error) });
      throw failure('INQUIRY_REPORT_REJECTED', error.message,
        { taskId: task.taskId, runId: result.id, cause: { code: error.code, message: error.message } });
    }
  }
  let observedToolWork = null;
  if (task.kind === 'producer' || task.kind === 'verifier') {
    const activity = observeToolWork(home, result, task.kind === 'verifier'
      ? { readTarget: readTargetArtifact, workspace }
      : { workspace });
    if (activity.successfulCalls === 0) {
      const error = failure('ROLE_DID_NOT_USE_TOOLS', `${task.kind} returned text without any successful official tool result; a report alone is not accepted as the work`);
      ledger.rejectInquiryReport(missionId, {
        cycleId, taskId: task.taskId, runId: result.id,
        failure: { code: error.code, message: error.message },
      });
      throw failure('INQUIRY_REPORT_REJECTED', error.message,
        { taskId: task.taskId, runId: result.id, cause: { code: error.code, message: error.message } });
    }
    if (task.kind === 'verifier' && activity.readProducerReport !== true) {
      const error = failure('VERIFIER_DID_NOT_READ_REPORT', 'the verifier did not use a tool on the producer report it was asked to inspect');
      ledger.rejectInquiryReport(missionId, {
        cycleId, taskId: task.taskId, runId: result.id,
        failure: { code: error.code, message: error.message },
      });
      throw failure('INQUIRY_REPORT_REJECTED', error.message,
        { taskId: task.taskId, runId: result.id, cause: { code: error.code, message: error.message } });
    }
    // Keep the activity evidence for both working roles. In particular, a
    // verifier's materialized report must say whether its official tool
    // arguments actually reached the producer's on-disk report.
    observedToolWork = activity;
  }
  let report;
  try {
    report = validate(extractJsonObject(result.projection.finalText));
  } catch (error) {
    const recorded = errorRecord(error);
    ledger.rejectInquiryReport(missionId, {
      cycleId, taskId: task.taskId, runId: result.id,
      failure: { code: recorded.code ?? 'MODEL_REPORT_INVALID', message: recorded.message },
    });
    onProgress?.({ kind: 'inquiry', event: 'rejected', taskId: task.taskId, role: task.kind, runId: result.id, error: recorded });
    throw failure('INQUIRY_REPORT_REJECTED',
      `${task.kind} run ${result.id} returned official text, but it did not satisfy the declared role contract: ${recorded.message}`,
      { taskId: task.taskId, runId: result.id, cause: recorded });
  }
  let supportingFiles = [];
  if (['producer', 'verifier'].includes(task.kind) && report.files.length > 0) {
    try {
      supportingFiles = observeListedFiles(report.files, workspace, task.kind === 'producer'
        ? { requiredDirectory: productionDirectory, directoryWasAbsentBefore: productionDirectoryWasAbsent, directoryRole: 'producer' }
        : { requiredDirectory: verificationDirectory, directoryWasAbsentBefore: verificationDirectoryWasAbsent, directoryRole: 'verifier' });
    } catch (error) {
      const recorded = errorRecord(error);
      ledger.rejectInquiryReport(missionId, {
        cycleId, taskId: task.taskId, runId: result.id,
        failure: { code: recorded.code ?? 'ROLE_FILE_UNOBSERVED', message: recorded.message },
      });
      throw failure('INQUIRY_REPORT_REJECTED', recorded.message,
        { taskId: task.taskId, runId: result.id, cause: recorded });
    }
  }
  const rejectUnretained = (error) => {
    const recorded = errorRecord(error);
    ledger.rejectInquiryReport(missionId, {
      cycleId, taskId: task.taskId, runId: result.id,
      failure: { code: recorded.code ?? 'ROLE_FILE_NOT_RETAINED', message: recorded.message },
    });
    onProgress?.({ kind: 'inquiry', event: 'rejected', taskId: task.taskId, role: task.kind, runId: result.id, error: recorded });
    throw failure('INQUIRY_REPORT_REJECTED', recorded.message,
      { taskId: task.taskId, runId: result.id, cause: recorded });
  };
  let directory;
  let file;
  try {
    directory = ownedWorkspaceDirectory(workspace, ['.folio', missionId, cycleId], 'REPORT_DIRECTORY', 'role report');
    file = path.join(directory, `${String(task.order ?? taskSpec.order ?? 0).padStart(2, '0')}-${task.kind}${task.inquiryKey ? `-${task.inquiryKey}` : ''}-${task.taskId}.json`);
  } catch (error) {
    rejectUnretained(error);
  }
  try {
    supportingFiles = retainEvidenceFiles(home, supportingFiles);
  } catch (error) {
    rejectUnretained(error);
  }
  const document = artifactDocument(missionId, cycleId, task, result, report, supportingFiles, observedToolWork);
  writeFileSync(file, `${json(document)}\n`, { encoding: 'utf8', flag: 'wx' });
  let observed;
  try {
    const canonicalWorkspace = realpathSync.native(path.resolve(workspace));
    const canonicalDirectory = realpathSync.native(directory);
    const canonicalFile = realpathSync.native(file);
    if (!canonicallyInside(canonicalWorkspace, canonicalDirectory)
      || !canonicallyInside(canonicalDirectory, canonicalFile)) {
      throw failure('REPORT_FILE_OUTSIDE_WORKSPACE', 'the role report Folio just materialized no longer resolves inside its workspace report directory');
    }
    observed = digestFile(file);
  } catch (error) {
    rejectUnretained(error.code ? error : failure('REPORT_FILE_UNOBSERVABLE', `Folio cannot observe the role report it just materialized: ${error.message}`));
  }
  let artifact;
  try {
    [artifact] = retainEvidenceFiles(home, [{ path: file, ...observed }]);
  } catch (error) {
    rejectUnretained(error);
  }
  const recorded = ledger.recordInquiryReport(missionId, {
    cycleId, taskId: task.taskId, runId: result.id, reportKind, report,
    artifact,
    supportingFiles,
  });
  onProgress?.({ kind: 'inquiry', event: 'reported', taskId: task.taskId, role: task.kind, runId: result.id, artifact: file });
  return { ...recorded, task, run: result };
}

function verificationDirectory(cycleId, inquiryKey, attempt) {
  const base = `verification/${cycleId}/${inquiryKey}/`;
  return attempt > 1 ? `${base}attempt-${attempt}/` : base;
}

function productionDirectory(cycleId, inquiryKey, attempt) {
  const base = `production/${cycleId}/${inquiryKey}/`;
  return attempt > 1 ? `${base}attempt-${attempt}/` : base;
}

/**
 * Drive all still-undone stages of one already-open cycle. A normal run starts
 * with no pending retry. A retry carries the unresolved failed task and claims
 * exactly one fresh clone, atomically with its reserved run, when that role is
 * reached. An operator-attested recovery similarly releases one unfinished
 * attempt only when its role is reached. Completed reports are reused, not rerun.
 */
async function executeInquiryWork({
  home, workspace, missionId, cycleId, goal, cycleSources, previous, maxInquiries,
  timeoutMs, onProgress, signal, spawnProcess, _protocol, ledger, retrySource = null, recoverySource = null,
}) {
  if (retrySource && recoverySource) throw failure('INVALID_ARGUMENT', 'an inquiry invocation cannot both retry a failure and recover an unfinished attempt');
  const common = {
    home, workspace, missionId, cycleId, ledger, timeoutMs,
    onProgress, signal, spawnProcess, _protocol, sources: cycleSources,
  };
  let pendingRetry = retrySource;
  let pendingRecovery = recoverySource;
  const currentCycle = () => ledger.getMission(missionId).meta.cycles.find((item) => item.id === cycleId);
  const invoke = async ({ prompt, taskSpec, validate, reportKind, readTargetArtifact = null, readTargetTaskId = null, verificationPrefix = null, productionPrefix = null }) => {
    let nextRetrySource = null;
    let nextRecoverySource = null;
    if (pendingRetry) {
      if (pendingRetry.kind !== taskSpec.kind || (pendingRetry.inquiryKey ?? null) !== (taskSpec.inquiryKey ?? null)) {
        throw failure('INQUIRY_RETRY_MISMATCH', `failed ${pendingRetry.kind} ${pendingRetry.inquiryKey ?? ''} does not match the next unfinished ${taskSpec.kind} ${taskSpec.inquiryKey ?? ''}`);
      }
      nextRetrySource = pendingRetry;
      pendingRetry = null;
    } else if (pendingRecovery) {
      if (pendingRecovery.kind !== taskSpec.kind || (pendingRecovery.inquiryKey ?? null) !== (taskSpec.inquiryKey ?? null)) {
        throw failure('INQUIRY_RECOVERY_MISMATCH', `released ${pendingRecovery.kind} ${pendingRecovery.inquiryKey ?? ''} does not match the next unfinished ${taskSpec.kind} ${taskSpec.inquiryKey ?? ''}`);
      }
      nextRecoverySource = pendingRecovery;
      pendingRecovery = null;
    }
    return executeTask({
      ...common, prompt, taskSpec, validate, reportKind, retrySource: nextRetrySource,
      recoverySource: nextRecoverySource,
      readTargetArtifact, readTargetTaskId, verificationPrefix, productionPrefix,
    });
  };

  let cycle = currentCycle();
  if (!cycle.frame) {
    await invoke({
      prompt: framePrompt(goal, maxInquiries, previous, cycle.acknowledgedPriorDrift ?? []),
      taskSpec: { order: 1, kind: 'framework', title: '总体定性', question: goal, dependsOn: [] },
      validate: (value) => validateFrame(value, { maxInquiries }), reportKind: 'frame',
    });
    cycle = currentCycle();
  }
  if (!cycle.frame) throw failure('INQUIRY_FRAME_MISSING', 'the inquiry has no recorded frame to continue from');
  const frame = cycle.frame;
  const frameworkTask = cycle.tasks.find((task) => !task.supersededByTaskId && task.kind === 'framework' && task.report);
  if (!frameworkTask) throw failure('INQUIRY_FRAME_MISSING', 'the inquiry frame has no current framework task');

  const selected = [...frame.inquiries].sort((a, b) => Number(b.kind === 'quantitative') - Number(a.kind === 'quantitative')).slice(0, maxInquiries);
  const producers = [];
  for (const [index, inquiry] of selected.entries()) {
    let task = cycle.tasks.find((item) => !item.supersededByTaskId
      && item.kind === 'producer' && item.inquiryKey === inquiry.key && item.report);
    if (!task) {
      const pendingProducer = (pendingRetry ?? pendingRecovery)?.kind === 'producer' && (pendingRetry ?? pendingRecovery).inquiryKey === inquiry.key
        ? (pendingRetry ?? pendingRecovery) : null;
      const prefix = productionDirectory(cycleId, inquiry.key, pendingProducer ? pendingProducer.attempt + 1 : 1);
      const produced = await invoke({
        prompt: producerPrompt(goal, frame, inquiry, cycleSources, prefix),
        productionPrefix: prefix,
        taskSpec: {
          order: index + 2, kind: 'producer', title: inquiry.title, question: inquiry.question,
          inquiryKey: inquiry.key, deliverable: inquiry.deliverable, quantitative: inquiry.kind === 'quantitative',
          dependsOn: [frameworkTask.taskId],
        },
        validate: (value) => validateProducerReport(value, { quantitative: inquiry.kind === 'quantitative' }),
        reportKind: 'producer',
      });
      cycle = currentCycle();
      task = cycle.tasks.find((item) => item.taskId === produced.taskId);
    }
    producers.push({ inquiry, taskId: task.taskId, report: task.report, runId: task.runId, run: task.run });
  }

  const verifiers = [];
  for (const producer of producers) {
    const inquiry = producer.inquiry;
    let task = cycle.tasks.find((item) => !item.supersededByTaskId
      && item.kind === 'verifier' && item.inquiryKey === inquiry.key && item.report);
    if (!task) {
      const pendingVerifier = (pendingRetry ?? pendingRecovery)?.kind === 'verifier' && (pendingRetry ?? pendingRecovery).inquiryKey === inquiry.key
        ? (pendingRetry ?? pendingRecovery) : null;
      const attempt = pendingVerifier ? pendingVerifier.attempt + 1 : 1;
      const prefix = verificationDirectory(cycleId, inquiry.key, attempt);
      const verified = await invoke({
        prompt: verifierPrompt(goal, inquiry, producer, prefix, cycleSources),
        readTargetArtifact: producer.report.artifact.path, readTargetTaskId: producer.taskId, verificationPrefix: prefix,
        taskSpec: {
          order: 6 + verifiers.length, kind: 'verifier', title: `核验：${inquiry.title}`,
          question: inquiry.question, inquiryKey: inquiry.key, quantitative: false,
          dependsOn: [producer.taskId],
        },
        validate: (value) => validateVerifierReport(value, { requireArtifact: true }), reportKind: 'verifier',
      });
      cycle = currentCycle();
      task = cycle.tasks.find((item) => item.taskId === verified.taskId);
    }
    verifiers.push({ inquiry, taskId: task.taskId, report: task.report });
  }

  if (!cycle.synthesis) {
    await invoke({
      prompt: synthesisPrompt(goal, frame,
        producers.map((item) => ({ inquiry: item.inquiry, report: item.report })),
        verifiers.map((item) => ({ inquiry: item.inquiry, report: item.report })), previous, cycle.acknowledgedPriorDrift ?? []),
      taskSpec: {
        order: 10, kind: 'synthesizer', title: '综合集成', question: '综合当前工作，保留冲突与未知，交人判断',
        dependsOn: [frameworkTask.taskId, ...producers.map((item) => item.taskId), ...verifiers.map((item) => item.taskId)],
      },
      validate: validateSynthesisReport, reportKind: 'synthesis',
    });
    cycle = currentCycle();
  }
  if (pendingRetry) throw failure('INQUIRY_RETRY_MISMATCH', `the failed ${pendingRetry.kind} task no longer matches unfinished work in this cycle`);
  if (pendingRecovery) throw failure('INQUIRY_RECOVERY_MISMATCH', `the released ${pendingRecovery.kind} task no longer matches unfinished work in this cycle`);
  const synthesis = cycle.tasks.find((item) => !item.supersededByTaskId && item.kind === 'synthesizer' && item.report);
  if (!synthesis) throw failure('INQUIRY_SYNTHESIS_MISSING', 'the inquiry has no current synthesis report');
  onProgress?.({ kind: 'inquiry', event: 'awaiting-human', missionId, cycleId, synthesisTaskId: synthesis.taskId });
  return ledger.getMission(missionId);
}

/**
 * Run one real metasynthetic cycle through official DSH sessions.
 *
 * The outer process chooses only the role, order and material to hand over.
 * All understanding, computation and verification happen in the official
 * kernel sessions. A returned report is an attributed claim, never automatic
 * evidence or human acceptance.
 */
export async function runInquiryCycle({
  home, goal, missionId = null, title, workspace, maxInquiries = 2, timeoutMs = 300000,
  onProgress, signal, spawnProcess, _protocol, sources = [], acknowledgePriorDrift = false,
}) {
  if (missionId !== null && (typeof missionId !== 'string' || !missionId.trim())) {
    throw failure('INVALID_ARGUMENT', 'missionId must be a non-empty string when continuing an existing mission');
  }
  if (missionId === null && (typeof goal !== 'string' || !goal.trim())) throw failure('INVALID_ARGUMENT', 'goal must not be empty for a new inquiry');
  if (goal !== undefined && typeof goal !== 'string') throw failure('INVALID_ARGUMENT', 'goal must be a string when supplied');
  if (!Number.isSafeInteger(maxInquiries) || maxInquiries < 1 || maxInquiries > 4) {
    throw failure('INVALID_ARGUMENT', 'maxInquiries must be an integer from 1 to 4');
  }
  if (!isValidTimerBudget(timeoutMs)) throw failure('INVALID_ARGUMENT', `timeoutMs must be an integer from 1 to ${MAX_TIMER_MS}`);
  if (typeof acknowledgePriorDrift !== 'boolean') throw failure('INVALID_ARGUMENT', 'acknowledgePriorDrift must be a boolean');
  if (acknowledgePriorDrift && missionId === null) {
    throw failure('INVALID_ARGUMENT', 'acknowledgePriorDrift only applies when continuing an existing mission');
  }
  const describedSources = describeSources(sources);
  const config = loadConfig(home);
  if (workspace !== undefined && path.resolve(workspace) !== config.workspace) {
    throw failure('INVALID_ARGUMENT', 'this inquiry must use the workspace configured for this Folio home');
  }
  const store = new FolioStore(databaseFile(home));
  const ledger = new OuterLedger(store);
  try {
    let previous = null;
    if (missionId === null) {
      goal = goal.trim();
      title = typeof title === 'string' && title.trim() ? title.trim() : goal.split(/\r?\n/, 1)[0].slice(0, 500);
      missionId = ledger.createMission({ title, brief: goal, workspace: config.workspace, criteria: [] }).mission.id;
    } else {
      const existing = ledger.getMission(missionId);
      if (goal !== undefined && goal.trim() !== existing.mission.brief) {
        throw failure('INVALID_ARGUMENT', 'a follow-up keeps the original mission brief; do not replace it with a new goal');
      }
      if (existing.mission.workspace !== config.workspace) {
        throw failure('INVALID_ARGUMENT', 'the existing mission belongs to a different Folio workspace');
      }
      goal = existing.mission.brief;
      previous = existing.meta.cycles.at(-1) ?? null;
      if (!previous) {
        if (acknowledgePriorDrift) {
          throw failure('INVALID_ARGUMENT', 'acknowledgePriorDrift only applies when continuing an inquiry with an earlier round');
        }
        throw failure('INQUIRY_NOT_FOUND', `mission ${missionId} has no inquiry round to continue`);
      }
      title = typeof title === 'string' && title.trim() ? title.trim() : undefined;
    }
    const stagedSources = stageSourceSnapshots(config.workspace, missionId, describedSources);
    let cycle;
    try {
      cycle = ledger.openInquiryCycle(missionId, {
        title, followsCycleId: previous?.id ?? null, sources: stagedSources.entries, maxInquiries, acknowledgePriorDrift,
      });
    } catch (error) {
      if (stagedSources.directory) rmSync(stagedSources.directory, { recursive: true, force: true });
      throw error;
    }
    onProgress?.({ kind: 'inquiry', event: 'cycle', missionId, cycleId: cycle.id, ordinal: cycle.ordinal, followsCycleId: cycle.followsCycleId });
    return await executeInquiryWork({
      home, workspace: config.workspace, missionId, cycleId: cycle.id, goal,
      cycleSources: cycle.sources, previous, maxInquiries, timeoutMs,
      onProgress, signal, spawnProcess, _protocol, ledger,
    });
  } finally {
    store.close();
  }
}

/**
 * Resume only after an explicit human/operator invocation. This opens no new
 * inquiry, records no decision or direction, stages no new sources and makes
 * exactly one new attempt for the unresolved failed task. Later stages use
 * the already-recorded frame/reports and the same registered source snapshots.
 */
export async function retryInquiryCycle({
  home, missionId, cycleId = null, timeoutMs = 300000,
  onProgress, signal, spawnProcess, _protocol,
}) {
  if (typeof missionId !== 'string' || !missionId.trim()) throw failure('INVALID_ARGUMENT', 'missionId must be a non-empty string for retry');
  if (cycleId !== null && (typeof cycleId !== 'string' || !cycleId.trim())) throw failure('INVALID_ARGUMENT', 'cycleId must be a non-empty string when supplied');
  if (!isValidTimerBudget(timeoutMs)) throw failure('INVALID_ARGUMENT', `timeoutMs must be an integer from 1 to ${MAX_TIMER_MS}`);
  const config = loadConfig(home);
  const store = new FolioStore(databaseFile(home));
  const ledger = new OuterLedger(store);
  try {
    const existing = ledger.getMission(missionId);
    if (existing.mission.workspace !== config.workspace) {
      throw failure('INVALID_ARGUMENT', 'the existing mission belongs to a different Folio workspace');
    }
    const cycles = existing.meta.cycles;
    const target = cycleId === null ? cycles.at(-1) : cycles.find((item) => item.id === cycleId);
    if (!target) throw failure('INQUIRY_NOT_FOUND', `unknown inquiry cycle: ${String(cycleId ?? 'latest')}`);
    if (target.id !== cycles.at(-1)?.id) throw failure('INQUIRY_NOT_RETRYABLE', 'only the latest inquiry cycle can be retried');
    if (target.status !== 'blocked') throw failure('INQUIRY_NOT_RETRYABLE', `only a blocked inquiry can be retried; this cycle is ${target.status}`);
    if (!Number.isSafeInteger(target.maxInquiries)) throw failure('INQUIRY_RETRY_UNSUPPORTED', 'this cycle predates persisted run parameters and cannot be retried safely');
    const failed = target.tasks.filter((task) => !task.supersededByTaskId
      && ['run_not_returned', 'report_rejected'].includes(task.state));
    if (failed.length !== 1) throw failure('INQUIRY_RETRY_AMBIGUOUS', `expected one unresolved failed task, found ${failed.length}`);
    const retrySource = failed[0];
    if (!Number.isSafeInteger(retrySource.order)) throw failure('INQUIRY_RETRY_UNSUPPORTED', 'this cycle predates persisted run parameters and cannot be retried safely');
    const cycleSources = target.sources ?? [];
    assertSourcesUnchanged(cycleSources);
    const reusedTaskIds = new Set(target.tasks.filter((task) => !task.supersededByTaskId && task.report).map((task) => task.taskId));
    const drifted = existing.inquiryArtifacts.filter((item) => reusedTaskIds.has(item.taskId) && item.status !== 'unchanged');
    if (drifted.length > 0) {
      throw failure('INQUIRY_RETRY_ARTIFACT_CHANGED', `cannot reuse reports whose registered artifacts are changed or missing: ${drifted.map((item) => `${item.kind}/${item.role}`).join(', ')}`);
    }
    const previous = target.followsCycleId ? cycles.find((item) => item.id === target.followsCycleId) ?? null : null;
    return await executeInquiryWork({
      home, workspace: config.workspace, missionId, cycleId: target.id, goal: existing.mission.brief,
      cycleSources, previous: previous ?? null, maxInquiries: target.maxInquiries, timeoutMs,
      onProgress, signal, spawnProcess, _protocol, ledger, retrySource,
    });
  } finally {
    store.close();
  }
}

/**
 * Explicit operator-attested release of one unfinished attempt after a lost
 * runner, followed by a fresh attempt on that same recorded cycle. The old
 * task and run are retained; its state is not falsified into a failure.
 * Folio cannot prove the old process/session stopped, so this is not
 * automatic crash recovery and does not interrupt anything by itself.
 */
export async function recoverInquiryCycle({
  home, missionId, cycleId = null, taskId, runId = null, reason, timeoutMs = 300000,
  onProgress, signal, spawnProcess, _protocol,
}) {
  if (typeof missionId !== 'string' || !missionId.trim()) throw failure('INVALID_ARGUMENT', 'missionId must be a non-empty string for recovery');
  if (cycleId !== null && (typeof cycleId !== 'string' || !cycleId.trim())) throw failure('INVALID_ARGUMENT', 'cycleId must be a non-empty string when supplied');
  if (typeof taskId !== 'string' || !taskId.trim()) throw failure('INVALID_ARGUMENT', 'taskId must be a non-empty string for recovery');
  if (runId !== null && (typeof runId !== 'string' || !runId.trim())) throw failure('INVALID_ARGUMENT', 'runId must be a non-empty string when supplied for recovery');
  if (typeof reason !== 'string' || !reason.trim()) throw failure('INVALID_ARGUMENT', 'recovery requires an operator-stated reason');
  reason = reason.trim();
  if (reason.length > 4000) throw failure('INVALID_ARGUMENT', 'recovery reason must be at most 4000 characters');
  if (!isValidTimerBudget(timeoutMs)) throw failure('INVALID_ARGUMENT', `timeoutMs must be an integer from 1 to ${MAX_TIMER_MS}`);
  const config = loadConfig(home);
  const store = new FolioStore(databaseFile(home));
  const ledger = new OuterLedger(store);
  try {
    const existing = ledger.getMission(missionId);
    if (existing.mission.workspace !== config.workspace) {
      throw failure('INVALID_ARGUMENT', 'the existing mission belongs to a different Folio workspace');
    }
    const cycles = existing.meta.cycles;
    const target = cycleId === null ? cycles.at(-1) : cycles.find((item) => item.id === cycleId);
    if (!target) throw failure('INQUIRY_NOT_FOUND', `unknown inquiry cycle: ${String(cycleId ?? 'latest')}`);
    if (target.id !== cycles.at(-1)?.id) throw failure('INQUIRY_NOT_RECOVERABLE', 'only the latest inquiry cycle can be recovered');
    if (!['framing', 'frame_recorded', 'working', 'integrating'].includes(target.status)) {
      throw failure('INQUIRY_NOT_RECOVERABLE', `only an unfinished inquiry can be recovered; this cycle is ${target.status}`);
    }
    if (!Number.isSafeInteger(target.maxInquiries)) throw failure('INQUIRY_RECOVERY_UNSUPPORTED', 'this cycle predates persisted run parameters and cannot be recovered safely');
    const stuck = target.tasks.find((task) => task.taskId === taskId);
    if (!stuck) throw failure('INQUIRY_TASK_NOT_FOUND', `unknown inquiry task: ${String(taskId)}`);
    if (stuck.supersededByTaskId) throw failure('INQUIRY_TASK_SUPERSEDED', `inquiry task was superseded by another attempt: ${stuck.supersededByTaskId}`);
    if (!['planned', 'running', 'awaiting_report'].includes(stuck.state)) {
      throw failure('INQUIRY_TASK_NOT_UNFINISHED', `only a planned, running or awaiting-report task can be released; this task is ${stuck.state}`);
    }
    const unfinished = target.tasks.filter((task) => !task.supersededByTaskId
      && ['planned', 'running', 'awaiting_report'].includes(task.state));
    if (unfinished.length !== 1 || unfinished[0].taskId !== stuck.taskId) {
      throw failure('INQUIRY_RECOVERY_UNSUPPORTED', 'recovery requires the identified task to be the only current unfinished task');
    }
    if (stuck.state === 'planned') {
      if (runId !== null) throw failure('INQUIRY_RECOVERY_RUN_MISMATCH', 'a planned task has no run to identify; omit --run');
    } else if (runId === null) {
      throw failure('INQUIRY_RECOVERY_RUN_REQUIRED', `this task is ${stuck.state}; pass --run with its attached run id ${stuck.runId}`);
    } else if (runId !== stuck.runId) {
      throw failure('INQUIRY_RECOVERY_RUN_MISMATCH', `the attached run is ${stuck.runId}, not ${runId}`);
    }
    if (!Number.isSafeInteger(stuck.order)) throw failure('INQUIRY_RECOVERY_UNSUPPORTED', 'this cycle predates persisted run parameters and cannot be recovered safely');
    const cycleSources = target.sources ?? [];
    assertSourcesUnchanged(cycleSources);
    const reusedTaskIds = new Set(target.tasks.filter((task) => !task.supersededByTaskId && task.report).map((task) => task.taskId));
    const drifted = existing.inquiryArtifacts.filter((item) => reusedTaskIds.has(item.taskId) && item.status !== 'unchanged');
    if (drifted.length > 0) {
      throw failure('INQUIRY_RECOVERY_ARTIFACT_CHANGED', `cannot reuse reports whose registered artifacts are changed or missing: ${drifted.map((item) => `${item.kind}/${item.role}`).join(', ')}`);
    }
    const previous = target.followsCycleId ? cycles.find((item) => item.id === target.followsCycleId) ?? null : null;
    return await executeInquiryWork({
      home, workspace: config.workspace, missionId, cycleId: target.id, goal: existing.mission.brief,
      cycleSources, previous: previous ?? null, maxInquiries: target.maxInquiries, timeoutMs,
      onProgress, signal, spawnProcess, _protocol, ledger,
      recoverySource: { ...stuck, recoveryReason: reason },
    });
  } finally {
    store.close();
  }
}
