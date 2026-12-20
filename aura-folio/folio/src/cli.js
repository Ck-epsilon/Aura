import { readFileSync } from 'node:fs';
import process from 'node:process';

import { databaseFile, initFolio, loadConfig, resolveHome, runtimeHome, configFile, VERIFIED_DSH_VERSION } from './config.js';
import { runMission } from './runner.js';
import { loadSdkProtocol } from './sdk-client.js';
import { FolioStore, errorRecord } from './store.js';
import { DEFAULT_HOLIDAY_URLS, PRICING_PAGE_URL, loadPriceBook, pricingFile, refreshPricing } from './pricing.js';
import { runMissionCli } from './mission-cli.js';
import { formatPriorDriftRefusal, runInquiryCli } from './meta-cli.js';
import { runReviewCli } from './review.js';
import { parseTimerOption } from './timer-budget.js';

const HELP = `Folio — DSH 之外的总体层（真实纵向切片 + 本地总体控制面）

用法:
  folio init --home <目录> --workspace <目录> --provider <路线> --model <模型> [选项]
  folio doctor --home <目录>
  folio run --home <目录> --brief <总体任务原文> [选项]
  folio list --home <目录>
  folio show --home <目录> <runId> [--receipts] [--json]
  folio prices status --home <目录> [--json]
  folio prices refresh --home <目录> [--holiday-url <官方节假日通知URL>] [--json]
  folio mission <动作> [参数] --home <目录> [--json]
  folio inquiry run --home <目录> --goal <原始目的> [--source <原始输入文件>]... [--title <标题>] [--max-inquiries 1..4] [--json]
  folio inquiry run --home <目录> --mission <已有missionId> [--source <原始输入文件>]... [--title <标题>] [--max-inquiries 1..4] [--acknowledge-prior-drift] [--json]
  folio inquiry retry <missionId> --home <目录> [--cycle <id>] [--timeout-ms <毫秒>] [--json]
  folio inquiry recover <missionId> --home <目录> --task <taskId> --reason <操作员声明> [--run <已附着runId>] [--cycle <id>] [--timeout-ms <毫秒>] [--json]
  folio inquiry show <missionId> --home <目录> [--json]
  folio inquiry judge <missionId> [--cycle <id>] --outcome continue|accept|stop|reject [--option <综合选项序号>] [--rationale <理由>] [--acknowledge-drift] [--json]
  folio review --home <目录> --mission <missionId> [--port <端口>]

init:
  --dsh-install <目录>  已安装的官方 @deepseek-ai/dsh；默认读 DSH_INSTALL_DIR
  --patch <文件>        传给官方 sdk profile 的 --patch，可重复
  --max-tokens <n>      本次 SDK 初始化的输出上限
  --reasoning-effort <值>

run:
  --title <标题>        缺省取任务原文首行
  --timeout-ms <毫秒>   缺省 300000；超时只把未获官方终态的运行留为未知

全局: --json 为机器可读输出；run/show/list 均支持。进度只写 stderr。

inquiry recover:
  只重派一个由 --task 标识的未完成角色；--reason 是操作员声明并随账本保存。
  Folio 不停止、不探测旧运行器或官方会话；执行前须由操作员确认旧执行不会继续使用此周期。
  仍可能与存活旧执行重叠，也可能产生重复工作；这不是 lease、自动崩溃恢复或 exactly-once。

inquiry judge:
  记录决定前重算该周期当前任务已登记的报告、支撑文件与受管输入快照。有改变、缺失或不可读时拒绝。
  恢复精确字节可重试；--acknowledge-drift 表示已看到并显式确认漂移，随决定保存当时观察。
  它不修复文件，不是锁，不作语义依赖失效传播或内容真实/实际使用的证明；已记录决定不改写。

inquiry run --mission（续轮启动）:
  打开新一轮前重算上一轮当前任务的登记报告、支撑文件与受管输入快照；有改变、缺失或不可读时拒绝并列出上一轮与逐项目标、状态，不创建新轮。
  --acknowledge-prior-drift 只在 --mission 续轮时可显式给出，表示操作员已看到并确认当时的差异；观察随新轮保存。
  启动时把这份观察作为警告交给总体定性与综合集成。它不修复文件，不是锁，不验证旧结论或语义依赖，也不持续监控启动后的变化。

总体层控制面（不需要已安装或运行 DSH；同样使用 <home>/folio.sqlite）:
  folio mission create --home <目录> --title <标题> --brief <原文> --workspace <目录> [--criterion <条件>]...
  folio mission list --home <目录> [--json]
  folio mission show <missionId> --home <目录> [--json]
  folio mission criterion <missionId> --text <条件>
  folio mission hypothesis <missionId> --statement <待检验的陈述>
  folio mission evidence-file <missionId> --title <标题> --path <文件> [--note <备注>]
  folio mission evidence-human <missionId> --title <标题> --statement <明确的人的陈述>
  folio mission link <missionId> --evidence <id> --target criterion:<id>|hypothesis:<id> --stance supports|refutes --rationale <理由>
  folio mission retract-link <missionId> --link <id> --rationale <理由>
  folio mission retract-evidence <missionId> --evidence <id> --rationale <理由>
  folio mission judge <missionId> --outcome accept|reject|continue|stop --rationale <理由> [--accept-open-items]
  folio mission assign <missionId> --role producer|verifier --brief <安排> [--depends-on <asgId>]... [--target criterion:<id>|hypothesis:<id>]...
  folio mission attach <missionId> --assignment <asgId> --run <runId>
  folio mission recovery-check --run <runId> --input <候选JSON> [--label <标签>] [--json]

mission 控制面只保存 Folio 自己的记录：证据锚点、支持/反驳关系、假设、人的判断、
生成/核验角色和依赖。支持记录不是事实证明；就绪不是自动接受；人的判断只表示
本地显式操作，不做身份认证。assign 只安排，不派发；attach 只认领本任务已有运行。
recovery-check 只读比较候选会话事件，不写入运行、不把任意文件冒充官方恢复来源。

Folio 不实现模型循环、工具、权限或会话存储。它把 mission 持久化，
通过官方 DSH SDK 启动隔离运行时，并镜像带序号的官方回执。
“已返回”只表示官方执行已交付结果，不表示任务已核验或接受。
run/show 的会话统计只读：token、缓存读取率、首 token/输出速度、压缩事务数。
官方公开价目换算成人民币仅是参考估值，不是账单、余额或扣款。
`;

const VALUE_OPTIONS = new Set([
  'home', 'workspace', 'dsh-install', 'provider', 'model', 'max-tokens',
  'reasoning-effort', 'title', 'brief', 'timeout-ms',
  'text', 'statement', 'path', 'note', 'evidence', 'stance', 'rationale', 'outcome',
  'role', 'link', 'assignment', 'run', 'input', 'label', 'task', 'reason',
  'goal', 'mission', 'max-inquiries', 'cycle', 'option',
  'port',
]);
const MULTI_OPTIONS = new Set(['patch', 'holiday-url', 'criterion', 'target', 'depends-on', 'source']);
const BOOLEAN_OPTIONS = new Set(['json', 'receipts', 'help', 'accept-open-items', 'acknowledge-drift', 'acknowledge-prior-drift']);

function parseArgs(argv) {
  const options = { patches: [], holidayUrls: [], criteria: [], targets: [], dependsOn: [], sources: [] };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    let name = token.slice(2);
    let value;
    const equals = name.indexOf('=');
    if (equals >= 0) {
      value = name.slice(equals + 1);
      name = name.slice(0, equals);
    }
    if (BOOLEAN_OPTIONS.has(name)) {
      if (value !== undefined) throw new Error(`--${name} takes no value`);
      options[name] = true;
    } else if (VALUE_OPTIONS.has(name) || MULTI_OPTIONS.has(name)) {
      if (value === undefined) {
        value = argv[++i];
        if (value === undefined) throw new Error(`--${name} needs a value`);
      }
      if (name === 'patch') options.patches.push(value);
      else if (name === 'holiday-url') options.holidayUrls.push(value);
      else if (name === 'criterion') options.criteria.push(value);
      else if (name === 'target') options.targets.push(value);
      else if (name === 'depends-on') options.dependsOn.push(value);
      else if (name === 'source') options.sources.push(value);
      else if (options[name] !== undefined) throw new Error(`--${name} provided more than once`);
      else options[name] = value;
    } else {
      throw new Error(`unknown option --${name}`);
    }
  }
  return { command: positional[0], positional: positional.slice(1), options };
}

function positiveInteger(value, name) {
  if (value === undefined) return null;
  if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return Number(value);
}

const STATUS_LABEL = {
  prepared: '已准备（尚未启动官方运行时）',
  started: '官方运行时已初始化（尚未确认入队）',
  enqueued: '官方已入队（运行中或等待终态）',
  returned: '已返回（待核对，不是已通过）',
  ended_other: '官方以其他原因结束（待核对）',
  unknown: '未知（不能判定执行结果；不会自动重发）',
  failed_to_start: '未提交（官方任务未被接受）',
};

const countText = (value) => value === null || value === undefined ? '未报告' : Number(value).toLocaleString('en-US');
const integerText = (value) => Number(value).toLocaleString('en-US');

function sessionStatsLines(stats) {
  if (stats.coverage === 'no-receipts') {
    return ['官方会话统计：尚无官方回执，不能把未知写成 0 次压缩或 0 用量。'];
  }
  const coverage = stats.coverage === 'continuous-prefix'
    ? `截至 seq ${stats.throughSeq} 的连续回执前缀`
    : `截至 seq ${stats.throughSeq}，回执前缀缺 ${stats.missingInPrefix} 个序号，仅有观察下界`;
  const u = stats.usage;
  const t = u.totals;
  const cache = u.cache;
  const speed = stats.performance.outputSpeed;
  const ttft = stats.performance.ttft;
  const c = stats.compaction;
  const cacheRate = cache.hitRate === null ? '不可计算（缺少报告了 cacheRead 的可用样本）'
    : `${(cache.hitRate * 100).toFixed(3)}%（缓存读取 ${integerText(cache.readTokens)} / 提示 ${integerText(cache.promptTokens)} tokens；计入 ${cache.sampledCalls}/${u.assistantMessages} 条回复）`;
  const tps = speed.tps === null ? `未测得（${speed.measuredCalls}/${stats.performance.responses} 条回复可计时）`
    : `${speed.tps.toFixed(2)} tok/s（${speed.measuredCalls}/${stats.performance.responses} 条回复；${integerText(speed.outputTokens)} 输出 tokens / ${speed.generationMs.toFixed(1)} ms 生成时长，按合计比率）`;
  return [
    `官方会话统计（${stats.sessionId}；${coverage}）：`,
    `  上下文压缩：已完成 ${c.completed} 次；事务开始 ${c.started} 次，失败 ${c.failed} 次，仅开始未见结束 ${c.unclosed} 次，无错误结束但无摘要 ${c.closedWithoutSummary} 次，未匹配 ${c.unmatched} 次。`,
    `  模型无关裁剪：${c.modelFreePrunes} 次（compaction/prune，另计，不计入上下文压缩次数）。`,
    `  Token：未缓存输入 ${countText(t.inputTokens)}；缓存读 ${countText(t.cacheReadTokens)}；缓存写 ${countText(t.cacheWriteTokens)}；输出 ${countText(t.outputTokens)}；推理 ${countText(t.reasoningTokens)}；官方 total 合计 ${countText(t.totalTokens)}。`,
    `  汇总口径：${u.assistantMessages} 条助手回复，其中 ${u.usageReports} 条带 usage；各调用逐字段相加，未报告字段不当作 0。`,
    `  缓存读取率：${cacheRate}。`,
    `  首 token 等待：${ttft.measuredCalls}/${stats.performance.responses} 条可测${ttft.sumMs === null ? '' : `，合计 ${ttft.sumMs.toFixed(1)} ms`}。`,
    `  输出速度：${tps}。`,
    ...(c.anomalies || c.malformedEvents ? [`  压缩事件异常：重复/错序 ${c.anomalies}，缺少 compactionId ${c.malformedEvents}。`] : []),
  ];
}

const VALUE_REASON = {
  PRICE_BOOK_NOT_REFRESHED: '尚无价目快照；运行 folio prices refresh',
  PRICE_BOOK_UNREADABLE: '价目快照无法读取；重新运行 folio prices refresh',
  ROUTE_NOT_OFFICIALLY_PRICED: '实际调用路线不是官方 DeepSeek 付费 API 路线，不能套用其公开价目',
  MODEL_NOT_IN_PRICE_BOOK: '实际模型不在已抓取的官方价目表内',
  USAGE_NOT_REPORTED: '官方事件没有携带完整 usage',
  NO_ASSISTANT_USAGE_OBSERVED: '尚未观察到带用量的助手回复',
  HOLIDAY_CALENDAR_UNAVAILABLE: '该时段是否为法定节假日缺少官方日历，无法判峰谷',
  CACHE_WRITE_RATE_NOT_IN_OFFICIAL_TABLE: '官方用量含缓存写，但官方公开表没有对应单价',
  MIXED_UNPRICED_USAGE: '部分调用不属于可估价范围',
  TIMESTAMP_UNAVAILABLE: '调用时间不可读',
  USAGE_SHAPE_UNPRICEABLE: 'usage 字段形状无法估价',
  PRICE_CALCULATION_FAILED: '估值计算失败',
};

function usageValueLines(value) {
  const lines = ['人民币参考估值（估算，不是官方账单、余额或扣款）：'];
  if (value.status === 'estimated') {
    lines.push(`  ¥${value.amountCNY.toFixed(6)}（人民币 CNY；本次官方会话已观察到的全部 ${value.pricedResponses} 条用量回复均已覆盖）。`);
  } else if (value.status === 'partial') {
    lines.push(`  已覆盖 ${value.pricedResponses}/${value.totalResponses} 条回复，小计 ¥${value.amountCNY.toFixed(6)}（人民币 CNY）；不是完整总额。`);
  } else {
    lines.push(`  未估算：${VALUE_REASON[value.reason] ?? value.reason ?? '没有可估价的用量'}。`);
  }
  const priced = value.calls.filter(call => call.status === 'estimated');
  if (priced.length > 0) {
    const models = [...new Set(priced.map(call => call.model))].join('、');
    const peak = priced.filter(call => call.period === 'peak').length;
    const offPeak = priced.filter(call => call.period === 'offPeak').length;
    const versions = [...new Set(priced.map(call => call.version).filter(Boolean))].join('、');
    lines.push(`  口径：模型 ${models}${versions ? `（${versions}）` : ''}；高峰时段 ${peak} 条、空闲时段 ${offPeak} 条，按 assistant/message 事件时间与请求头实际路线归属，使用下方价目快照重算。`);
    lines.push(`  价目来源：${value.rateBook.sourceUrl}；抓取 ${value.rateBook.refreshedAt}；SHA-256 ${value.rateBook.sha256.slice(0, 16)}…。`);
  } else if (value.rateBook) {
    lines.push(`  已有价目抓取于 ${value.rateBook.refreshedAt}；来源 ${value.rateBook.sourceUrl}。`);
  }
  return lines;
}

function printRun(run, { receipts = false } = {}) {
  const p = run.projection;
  const lines = [
    `运行：${run.id}`,
    `状态：${run.status} — ${STATUS_LABEL[run.status]}`,
    `总体任务：${run.title}`,
    `工作区：${run.workspace}`,
    `模型路线：${run.provider} / ${run.model}`,
    `官方会话：${run.session_id}`,
    `官方运行时：${run.server_name ?? '未确认'} ${run.server_version ?? ''}`.trim(),
    `入队回执 messageId：${run.message_id ?? '无'}`,
    `权限生效记录（来自官方事件）：${p.effectivePolicy ? JSON.stringify(p.effectivePolicy) : '未观察到'}`,
    `官方回合终态：${p.turnEnd ? JSON.stringify(p.turnEnd.reason) : '未观察到'}`,
    `工具：请求 ${p.toolCalls}，结果 ${p.toolResults}，失败 ${p.toolFailures}`,
    `官方事件：${p.receipts.count} 条，末序号 ${p.receipts.lastSeq}，连续 ${p.receipts.continuous}，忽略重复 ${p.receipts.duplicatesIgnored}`,
    `最后一条用量原文（仅供核对，不重复相加）：${p.usage ? JSON.stringify(p.usage) : '官方事件未携带'}`,
    '',
    ...sessionStatsLines(p.sessionStats),
    '',
    ...usageValueLines(p.usageValue),
    '',
    '官方会话返回的最终文本（只是待核对的主张）：',
    p.finalText ?? '（无最终文本；请核对该运行的终态与事件）',
  ];
  if (run.transitions.some((item) => item.to_status === 'unknown' || item.to_status === 'failed_to_start')) {
    const last = run.transitions.at(-1);
    lines.push('', `最后状态依据：${JSON.stringify(last.detail)}`);
  }
  if (receipts) {
    lines.push('', '官方回执镜像（按 seq）：');
    for (const event of run.receipts ?? []) {
      lines.push(`  ${String(event.seq).padStart(4, ' ')} ${event.type}`);
    }
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}

async function readBrief(value) {
  if (value === undefined) throw new Error('--brief is required (or --brief - to read stdin)');
  if (value !== '-') return value;
  return readFileSync(0, 'utf8');
}

async function main(argv) {
  const { command, positional, options } = parseArgs(argv);
  const recoveryOnly = ['task', 'reason'].filter((name) => options[name] !== undefined);
  if (recoveryOnly.length > 0 && !(command === 'inquiry' && ['recover', 'retry'].includes(positional[0]))) {
    throw new Error(`unknown option --${recoveryOnly[0]}`);
  }
  if (options['acknowledge-drift'] !== undefined && !(command === 'inquiry' && positional[0] === 'judge')) {
    throw new Error('unknown option --acknowledge-drift');
  }
  if (options['acknowledge-prior-drift'] !== undefined
    && !(command === 'inquiry' && positional[0] === 'run' && typeof options.mission === 'string' && options.mission.trim())) {
    throw new Error('unknown option --acknowledge-prior-drift');
  }
  if (options.port !== undefined && command !== 'review') throw new Error('unknown option --port');
  if (options.help || !command || command === 'help') {
    process.stdout.write(HELP);
    return 0;
  }
  if (command === 'mission') return runMissionCli(positional, options);
  if (command === 'inquiry') return runInquiryCli(positional, options);
  if (command === 'review') return runReviewCli(positional, options);
  if (command !== 'show' && command !== 'prices' && positional.length > 0) throw new Error(`unexpected positional argument: ${positional[0]}`);
  if (command === 'prices') {
    const action = positional[0];
    if (!['refresh', 'status'].includes(action) || positional.length !== 1) throw new Error('prices needs one action: refresh or status');
    const home = resolveHome(options.home);
    if (action === 'refresh') {
      const book = await refreshPricing(home, { holidayUrls: options.holidayUrls.length > 0 ? options.holidayUrls : DEFAULT_HOLIDAY_URLS });
      if (options.json) process.stdout.write(`${JSON.stringify(book, null, 2)}\n`);
      else {
        const lines = [
          `已刷新官方公开价目：${book.pricing.source.url}`,
          `抓取时间：${book.refreshedAt}；SHA-256 ${book.pricing.source.sha256}`,
          `峰谷规则：${book.pricing.schedule.ruleText}`,
        ];
        for (const model of Object.values(book.pricing.models)) {
          const p = model.prices;
          lines.push(`  ${model.id}（${model.version ?? '未标版本'}，人民币/百万 tokens）`);
          lines.push(`    缓存命中 空闲 ${p.cacheHit.offPeak} / 高峰 ${p.cacheHit.peak}；缓存未命中 空闲 ${p.cacheMiss.offPeak} / 高峰 ${p.cacheMiss.peak}；输出 空闲 ${p.output.offPeak} / 高峰 ${p.output.peak}`);
        }
        for (const holiday of book.holidays.sources) lines.push(`节假日官方来源：${holiday.title}（${holiday.year}，${holiday.dates.length} 天，${holiday.noticeNumber ?? '文号未识别'}）${holiday.url}`);
        lines.push(`快照：${pricingFile(home)}`, '说明：只把官方公开单价与官方用量组合成人民币参考估值，不查询账户余额，也不发起扣款。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      return 0;
    }
    let book = null;
    let error = null;
    try {
      book = loadPriceBook(home);
    } catch (caught) {
      error = errorRecord(caught);
    }
    if (options.json) process.stdout.write(`${JSON.stringify({ file: pricingFile(home), available: Boolean(book), book, error }, null, 2)}\n`);
    else if (book) {
      process.stdout.write(`价目快照可用：${book.pricing.source.url}\n抓取时间：${book.refreshedAt}；SHA-256 ${book.pricing.source.sha256}\n模型：${Object.keys(book.pricing.models).join('、')}\n节假日来源：${book.holidays.sources.map(source => `${source.year}（${source.dates.length} 天）`).join('、')}\n文件：${pricingFile(home)}\n刷新：node bin/folio.mjs prices refresh --home ${home}\n`);
    } else {
      process.stdout.write(`尚无可用价目快照${error ? `（${error.message}）` : ''}：${pricingFile(home)}\n刷新：node bin/folio.mjs prices refresh --home ${home}\n`);
    }
    return error ? 1 : 0;
  }
  if (command === 'init') {
    const config = initFolio({
      home: options.home,
      workspace: options.workspace,
      dshInstall: options['dsh-install'] ?? process.env.DSH_INSTALL_DIR,
      patches: options.patches,
      provider: options.provider,
      model: options.model,
      maxTokens: positiveInteger(options['max-tokens'], '--max-tokens'),
      reasoningEffort: options['reasoning-effort'] ?? null,
    });
    const output = { initialized: true, home: config.home, configFile: configFile(options.home), config: config.config };
    if (options.json) process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    else process.stdout.write(`已在 ${config.home} 初始化 Folio。\n配置：${configFile(options.home)}\n官方运行时家目录：${runtimeHome(options.home)}\n数据库：${databaseFile(options.home)}\n下一步：node bin/folio.mjs run --home <该目录> --brief "<总体任务>"\n`);
    return 0;
  }
  if (command === 'doctor') {
    const config = loadConfig(options.home);
    const protocol = await loadSdkProtocol(config.dshInstall);
    const output = {
      ok: true, verifiedDshVersion: VERIFIED_DSH_VERSION, installedDsh: config.dshInstall,
      sdkProtocol: { transport: protocol.JsonRpcLineTransport.name },
      profile: config.profile, workspace: config.workspace, permissionMode: config.permissionMode,
      provider: config.provider, model: config.model, patches: config.patches,
      runtimeHome: runtimeHome(options.home), database: databaseFile(options.home),
    };
    if (options.json) process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    else process.stdout.write(`Folio 配置可读；已安装 DSH ${VERIFIED_DSH_VERSION}；官方 SDK 协议可用（${output.sdkProtocol.transport}）。\nprofile=${config.profile}; provider=${config.provider}; model=${config.model}; permission=${config.permissionMode}\nworkspace=${config.workspace}\nruntimeHome=${output.runtimeHome}\n`);
    return 0;
  }
  if (command === 'run') {
    const brief = await readBrief(options.brief);
    const title = options.title ?? brief.trim().split(/\r?\n/, 1)[0].slice(0, 100);
    if (!title.trim()) throw new Error('cannot derive a title from an empty brief');
    const timeoutMs = parseTimerOption(options['timeout-ms'], '--timeout-ms', 300000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Folio run timeout')), timeoutMs);
    timer.unref?.();
    const onInterrupt = () => controller.abort(new Error('Folio CLI interrupted'));
    process.once('SIGINT', onInterrupt);
    let run;
    try {
      run = await runMission({
        home: options.home, title, brief, timeoutMs, signal: controller.signal,
        onProgress(update) {
          if (update.kind === 'state') process.stderr.write(`[${update.status}] ${STATUS_LABEL[update.status] ?? ''}\n`);
          else if (update.kind === 'event' && !update.duplicate) {
            if (update.type === 'tool/call') process.stderr.write(`  seq ${update.seq} 工具请求 ${update.data?.name ?? ''}\n`);
            else if (update.type === 'tool/result') process.stderr.write(`  seq ${update.seq} 工具结果 ${update.data?.message?.isError || update.data?.error ? '失败' : '返回'}\n`);
            else if (update.type === 'turn/end') process.stderr.write(`  seq ${update.seq} 官方回合结束 ${JSON.stringify(update.data?.reason)}\n`);
          } else if (update.kind === 'warning') process.stderr.write(`  ${update.message}\n`);
        },
      });
    } finally {
      clearTimeout(timer);
      process.off('SIGINT', onInterrupt);
    }
    if (options.json) process.stdout.write(`${JSON.stringify(run, null, 2)}\n`);
    else printRun(run);
    return run.status === 'returned' ? 0 : 1;
  }
  if (command === 'list') {
    const store = FolioStore.snapshot(databaseFile(options.home));
    try {
      const runs = store.listRuns();
      if (options.json) process.stdout.write(`${JSON.stringify(runs, null, 2)}\n`);
      else if (!runs.length) process.stdout.write('没有运行记录。\n');
      else for (const run of runs) process.stdout.write(`${run.id}\t${run.status}\t${run.title}\t${run.model}\n`);
    } finally {
      store.close();
    }
    return 0;
  }
  if (command === 'show') {
    if (positional.length !== 1) throw new Error('show needs exactly one runId');
    const store = FolioStore.snapshot(databaseFile(options.home));
    try {
      const run = store.getRun(positional[0], { includeReceipts: Boolean(options.receipts) });
      if (!run) throw new Error(`no such run: ${positional[0]}`);
      if (options.json) process.stdout.write(`${JSON.stringify(run, null, 2)}\n`);
      else printRun(run, { receipts: Boolean(options.receipts) });
    } finally {
      store.close();
    }
    return 0;
  }
  throw new Error(`unknown command: ${command}`);
}

export async function runCli(argv = process.argv.slice(2)) {
  try {
    return await main(argv);
  } catch (error) {
    const failure = errorRecord(error);
    process.stderr.write(`Folio 错误${failure.code ? ` [${failure.code}]` : ''}：${failure.message}\n`);
    const driftDetails = formatPriorDriftRefusal(error);
    if (driftDetails) process.stderr.write(driftDetails);
    return 1;
  }
}
