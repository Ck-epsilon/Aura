# @aurafolio/folio — V0 mock 试验原型（已降为试验件）

> **2026-12-19 定位调整：** 本包保留为交互/故障语义原型，**不再作为新的 Folio 外层运行时**。其中自含内核、账本和模拟执行者不能接真实执行者的权限或数据。下文费用、预算、预留、结算与钱包相关文字均为历史 mock 设计，不进入新外层，也不是现行需求；新外层只读官方用量并按官方公开价目展示人民币参考估值，不托管或扣款。新的总体边界、首个真实纵向切片及验收见[《Folio 总体设计：DSH 之外的总体层》](../../docs/FOLIO-OUTER-SYSTEM.md)。下文是原型的实测记录；其中“V0”均指当时这个试验包，不是总体目标已验收。

这是 AuraFolio v2 的**新试验包**，不替换原有 Folio，不加载进 bundle 或 DSH profile，也不连接、启动或修改正在运行的 Host。当前只做纯 mock：本地浏览器试验台里的工作区、会话、执行、回执、凭据与费用都是模拟的，**不是生产运行，也不是完整的 V0**。

- 版本：`0.2.0-alpha.0`，private
- 运行环境：Node.js `>=24.22.3`（使用内置 `node:sqlite`，无第三方依赖）
- 入口：本地 V0 浏览器试验台，默认 `http://127.0.0.1:4317`

## 从熟悉的工作区与会话开始

打开地址就直接进入当前模拟工作区的会话页，不需要先点鲸尾、打开便笺或理解账本。左栏是工作区 `AuraRepo`（`aura-folio`）和七个模拟会话，当前会话有唯一选中标记；右上是「已通过」与结果句，正文先回答「你交给它的工作 / 现在到哪了 / 接下来」，并显示工作区、会话 ID、环境信息「完整」、权限「完全访问」。首屏只到这个层级。

1. **按需展开的记录**：「查看记录与依据」默认收起。展开后才出现费用上限、已用 / 预留 / 可用、五个记录页签（任务与费用、关系图、运行经过、核验结果、继承与依据）以及详细规则。再次点击可收起。
2. **收起后是安静的鲸尾**：关闭会话页（Esc、右上关闭或遮罩）后只剩鲸尾，焦点回到鲸尾；悬停或聚焦出现一句当前进展，例如「检查通过，费用也已经核对清楚。」
3. **可选的当前会话便笺**：在静息状态点击鲸尾或按 Enter。它先回答当前会话是哪一个、在哪个工作区、以什么环境信息和访问权限继承而来，以及一句话结果；不显示预算、预算预留、凭据或账本术语。便笺里的「打开这个会话」回到工作区与会话页，关闭便笺则回到鲸尾。
4. **试验台是开发控制**：静息页左上会出现七个模拟故事按钮（结果标题，不是自然工作数据）；它们在会话页打开时不可交互。日常使用不需要它。
5. **不用鼠标也能走完**：首次进入焦点在工作纸；Tab / Shift+Tab 留在弹层内，能到达会话、核对记录和页签。切换会话加载时用 `aria-disabled` 报告忙碌而不是原生禁用，避免把正在操作的按钮移出焦点；页签支持方向键、Home、End，Esc 收起当前层并回到来处。

首屏已实测不含 `Charter|Baseline|工包|账本|凭据|SQLite|预留|许可|¥|预算` 这些内部词；它们只出现在明确展开的核对层。桌面 1440×900 与窄屏 390×844 都有实际 Chrome 结果和截图。页面全部使用本地原生按钮、样式与脚本，没有外链资源、第三方脚本、图片或网络字体。

**「完全访问」是 mock 快照中的完整继承，不是现实工具授权。** 当前没有任何真实工作区读取、真实权限注入或工具调用路径；不存在生产审批门、人工批准仪式或真实凭据。

## 启动

```powershell
cd aura-folio/packages/folio
node bin/v0-bench.mjs
# 或
npm run bench
```

打开 <http://127.0.0.1:4317>。可用 `node bin/v0-bench.mjs --port 4318` 或环境变量 `FOLIO_V0_PORT` 改端口，`Ctrl+C` 结束。只想让程序使用随机端口时，从包里导入 `startV0Bench({ port: 0 })`。

- 服务**只绑定回环地址**（`127.0.0.1` / `::1` / `localhost`），没有认证机制，只适合本机开发使用；本机其他进程仍可访问它。
- 每次切换场景都新建一个 `:memory:` SQLite 账本，再关闭旧实例。它不是在旧账本上删行；关闭服务即丢失本次试验数据。
- 运行依赖仅为 Node 内置模块，不需要安装 npm 依赖，也没有自动打开浏览器的行为。
- 默认使用 `happy`，服务只提供本地静态资源和同源 API；本机证据不通过页面暴露。

## 继承完整环境，默认不问权限

`src/v0-scenario.js` 是七个模拟会话、导航标题和继承上下文的唯一来源。每个会话打开时，将同一份快照写入 `project.opened` 事件：

```js
{
  source: 'mock-dsh/0',
  workspace: { id: 'ws_mock_aurafolio', name: 'AuraRepo', path: 'aura-folio' },
  session: { id: 'ses_mock_happy', title: '确认升级后原有数据还在' },
  environment: { platform: 'windows', arch: 'x64', shell: 'pwsh', tools: ['read', 'write', 'pwsh'] },
  policy: { environmentInfo: 'full', permissions: 'full' },
}
```

- 读取位置是 `view.project.inheritedContext`；`GET /api/state` 与 `POST /api/run` 还带七项 `catalog`，界面只从它生成试验台按钮和会话导航。
- `FolioKernel.openProject` 对 `inheritedContext` 做校验并保存规范化副本。活动 V0 只接受 `source === 'mock-dsh/0'`，且 `environmentInfo` 与 `permissions` 都必须为 `full`；否则分别以 `V0_MOCK_CONTEXT_ONLY`、`V0_FULL_ENVIRONMENT_REQUIRED` 拒绝，在写入项目事件之前失败。完整环境不是只有标签：快照必须带非空的平台、架构、终端与工具清单，缺失或格式错误按 `INVALID_INPUT` 拒绝。
- 低层 `openProject` 不传该字段时保留向后兼容，投影为 `null`；这不是界面默认，七个故事都明确带 mock 快照。上下文由账本事件重放获得，不是存在可单独改写的 `state` 里。
- **执行者实际收到快照，不只看到一枚标签。** `prepareIntent` 把规范化后的 `inheritedContext` 连同其 SHA-256 `inheritedContextDigest` 一起冻结进意图。`MockDshProvider.submit` 重新计算并核对指纹；篡改过的副本以 `MOCK_CONTEXT_MISMATCH` 拒绝，不会登记成已接收的运行。成功接收后保留一份独立副本，可用 `provider.inheritedContextFor(intentId)` 核对执行者收到什么；丢回执但已接收的运行也保留，取消未交出的任务则没有这份运行。当前 `environment` 是固定的 mock 描述，用来说明 `windows / x64 / pwsh` 与 `read / write / pwsh` 三项工具意图，未探测本机、未提供真实工具。
- 继承完整环境信息和完全访问是为了让 agent 不被默认审批/沙箱打断，遵循 pi agent 的权限设计理念。mock 执行者没有逐次工具审批入口，预算与记账规则不是工具权限的许可闸门；真实环境读取、权限系统和工具调用尚未接线。

## 七个模拟会话

同一个 mock 工作区里有七个具体故事；每个故事有自己的请求、理由、验收条件、模拟结果摘要和预期终态。金额以整数分保存，界面按元显示。演示用费用上限为 ¥200.00，正常故事预计 ¥12.00；终态、实际用量与预留仍由 SQLite 事件重放得出，mock 只提供外部回执。

| 会话标题 | 场景 id | 终态 | 已结算实耗 | 冻结预留 | 账本事件 | 被忽略的重复 |
|---|---|---|---:|---:|---:|---:|
| 确认升级后原有数据还在 | `happy` | settled / passed | ¥7.40 | ¥0.00 | 7 | 0 |
| 后台没回执，先不重复提交 | `lost-ack` | unknown | ¥0.00 | ¥12.00 | 4 | 0 |
| 接上迟到的后台回执 | `late-receipt` | settled / passed | ¥7.40 | ¥0.00 | 8 | 0 |
| 升级后原有数据没保住 | `failed-check` | settled / failed | ¥4.80 | ¥0.00 | 7 | 0 |
| 检查已完成，费用还没回来 | `missing-usage` | result_confirmed | ¥0.00 | ¥12.00 | 5 | 0 |
| 同一条完成通知来了两次 | `duplicate` | settled / passed | ¥7.40 | ¥0.00 | 7 | 3 |
| 开始检查前就取消 | `cancel` | cancelled | ¥0.00 | ¥0.00 | 3 | 0 |

- **happy**：正常升级检查。预算预留、交出、领取回执、模拟检查报告、用量回执依次入账，最后结算实耗并释放未用预留。
- **lost-ack**：mock 已收到，但没给调用者回执。留下持久的 `unknown`；不自动重发、不把未知写成成功或没发生，预留保持冻结。下一项是等回执核对，不给用户派一个虚假的重试按钮。
- **late-receipt**：核对到同一个意图的迟到回执并接上；不新开意图、不重复扣费。
- **failed-check**：已知失败，有反驳结论的模拟凭据，也记录 ¥4.80 的用量；失败被知道不等于完成，下一步是回原会话看原因。
- **missing-usage**：检查结果与凭据已到，费用回执没到；实际用量仍为 0，¥12.00 继续冻结，不伪造结算。
- **duplicate**：领取、结果、用量三个事件各重放一次（另加首次投递），三次重复被忽略，不重复扣费或留凭据。
- **cancel**：只在还没交出时可收回。全额释放预留，没有凭据，也不伪造费用。

## 核心不变量

- **账本只有追加**：`FolioLedger` 用 SQLite `events` 表按项目保存有序事件。普通 `UPDATE` / `DELETE` 被触发器拒绝；没有删事件、改写事件或恢复 API。事件包含前一哈希与本条哈希，`verify()` 校验链。
- **投影没有第二份权威**：状态、预算、当前句、凭据列表与继承上下文都从事件重放得到；界面只读投影。状态字段不会单独维护成可写表。
- **预算先冻结**：准备一次有边界的动作时从可用额度预留；活跃意图的预留计入冻结。只有结果和可用用量回执都到齐才结算，结算只把实际用量从预留转成实耗，并释放未用的部分。这是费用记录规则，不是执行权限审批。
- **未知不自动重发**：`unknown` 是持久的待核对状态。重复或迟到事件必须有合法关联，并按 `provider_event_id` 去重。
- **结果、证据、结算、完成分开**：一份支持结论的凭据不等于生产完成；失败结果也能有凭据和费用；缺失用量不凭猜测结算；空白不写成通过。
- **决定区分来源**：用户决定与规则引擎的预算记录分别记下，不由同一种 actor 冒充。试验台里的「你」仍是模拟角色，不是现实用户的授权记录。
- **V0 只收 mock 项目**：`FolioKernel` 拒绝写入 `runtime.kind !== 'mock'` 的项目。`MockDshProvider` 在进程内模拟领取、结果、用量事件，接收工作前核对随意图携带的继承快照及指纹；它声明的是本包自己定义的 `folio.dsh/0` 端口形状，**不是 DSH rc4 的真实协议，也没有注册、调用或控制任何真实 Host、工作区或工具**。

其中必须说清：

1. `verify()` 是完整性检测（例如字节损坏或有人绕过触发器改了行），**不是数字签名**。能重写整个数据库并重算整条链的人可以制造另一条自洽链；目前没有外部锚点、快照、公证或密钥。
2. 超出预留的用量会被原子拒绝并返回 `USAGE_EXCEEDS_RESERVATION`；没有补账、二次许可或用户决策流程来接受它。
3. 这次界面只用 `:memory:` SQLite。`FolioLedger` 构造函数接受文件路径，但文件持久化、进程恢复、真实并发写入、备份恢复、导出和保留策略还没有端到端验证或完整实现。

## rc4：只预留接口，当前冻结

**本轮和后续界面迭代都用纯 mock，不跑真实 rc4，不再做真实 Host 接线。** 等 mock 的产品语义、状态机和交互确认后，最后才单独接真实 rc4；当前没有 Folio 生产 Host 插件、实时订阅、`NativeDshAdapter`、真实调度、结果/费用翻译或钱包接线。

此前保留的 `src/rc4-replay-adapter.js`（仅 `./rc4-replay` 子路径导出）与 `probe/rc4/` 是历史接口研究，不是 V0 默认路径或交付依赖：

- 重放切片只离线读取已捕获的 rc4 v4 持久流，在连续序号、原生 turn 和显式 message/source 绑定都吻合时产出规范领取；不 submit、不实时订阅、不写账本，也不把 token 猜成钱。它不进入根导出，`FolioKernel` 仍拒绝 native runtime/events。对应 11 项重放单测随包运行，以保留冻结边界。
- `probe/rc4/` 是手工历史诊断入口，不由试验台或 `npm test` 启动。上次记录的 11 个场景、91 条检查只是那次隔离探针观测；第三轮没有重跑真实 Host，也没有用真实模型（第三轮那次没有请求可选本地 qwen；第 6 轮另行用它做纯文本首屏阅读辅助）。探针入口、范围和未覆盖项见 [probe/rc4/README.md](probe/rc4/README.md)，详细历史结果见仓库本地证据记录。
- 这些历史探针显示的事实（例如 `completed` 不等于操作成功、沙箱拒绝不等于拒绝写等）继续提醒未来接线要核对真实结果，不构成当前界面或真实费用已接通的证据。

## HTTP 试验台接口

```js
import { startV0Bench } from './bin/v0-bench.mjs'

const bench = await startV0Bench({ port: 0, host: '127.0.0.1' })
console.log(bench.url)
const state = await fetch(`${bench.url}/api/state`).then((r) => r.json())
const next = await fetch(`${bench.url}/api/run`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Folio-Bench': '1' },
  body: JSON.stringify({ scenario: 'missing-usage' }),
}).then((r) => r.json())
await bench.close()
```

- `GET /`、`/app.css`、`/app.js`、`/favicon.svg` 只提供白名单内的本地静态资源；源码路径不在白名单内，返回 404。
- `GET /api/state` 返回当前完整快照：`ok`、`view`、`events`、`ledger`、`scenario`、`trace`、`ignored`、`catalog`。`view.project.inheritedContext` 是当前模拟会话的继承信息；`catalog` 是七个导航项。
- `POST /api/run` 只接受 `{ "scenario": "<七场景 id 之一>" }`。要求 `Content-Type: application/json`、请求头 `X-Folio-Bench: 1`；如果带 `Origin`，必须是同源的 http 地址；请求体不超过 4096 字节。成功同样返回完整快照与 `catalog`。
- `trace` 与 `ignored` 是试验台的诊断数据，不属于生产账本的权威状态。
- 响应带 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Cross-Origin-Resource-Policy: same-origin`，不发送 CORS 允许头；HTML 使用禁止外链的 CSP。这些是本地试验台的防误触/跨站边界，不是多用户权限系统。

## 包内组织

| 路径 | 作用 |
|---|---|
| `src/ledger.js` | `FolioLedger`、规范化 JSON、哈希链与 `verify()` |
| `src/kernel.js` | `FolioKernel`、事件折叠 `foldEvents`、投影 `presentationOf`、mock 继承校验与意图快照指纹、只认 mock 的运行时 |
| `src/mock-dsh-provider.js` | `MockDshProvider`、接收时核对/保留继承快照、丢失回执的模拟异常 |
| `src/v0-scenario.js` | 七个会话故事、导航目录、`V0_ENVIRONMENT` 继承快照与演示用 Charter / 工作包 |
| `src/rc4-replay-adapter.js` | 冻结的历史离线翻译切片；仅子路径导出，不实时接入或写账本 |
| `src/errors.js` | 带稳定 code 的错误 |
| `bin/v0-bench.mjs` | 仅回环的静态服务与场景 API |
| `ui/` | 无第三方依赖的本地页面、样式、脚本和图标 |
| `probe/rc4/` | 冻结的 test-only 历史探针；不属于 V0 mock 运行时 |
| `test/` | Node 内置测试：24 个核心/mock 上下文测试、4 个试验台测试、11 个 rc4 重放翻译测试；`fixtures/rc4/` 是历史脱敏夹具 |

核心导出在 `src/index.js`，包括 `MOCK_DSH_CONTEXT_SOURCE`、`V0_WORKSPACE`、`V0_ENVIRONMENT`、`V0_STORIES`、`V0_SESSION_CATALOG` 与既有内核 API；想直接构造账本和内核时从包的 `.` 导入。`./mock` 是 mock 提供者的单独导出。`FolioLedger('/some/path.sqlite')` 的 `:memory:`/文件路径行为见上文限制。

## 测试与已经验到的边界

```powershell
node --test test/*.test.mjs
```

在 Node 24.22.3 下实测 **39 tests / 39 pass**（24 个核心/mock 上下文、4 个试验台、11 个 rc4 重放翻译），覆盖正常结算、丢回执、迟到接上、失败结果、缺用量、先用量的顺序、重放去重、预算预留、拒绝超预留、可取消范围、provider 边界、矛盾凭据拒绝、账本篡改检测、七场景终态，以及 HTTP 的静态/DTO/Origin/Content-Type/大小/场景白名单限制。

第 3 轮加入 7 项继承上下文测试：唯一目录与七个标题一致、每故事账本落盘/重放后的完整工作区与会话、无上下文的低层兼容、规范化副本与额外字段丢弃、非 mock 来源拒绝、只接收 full/full 策略、native runtime 即使附 mock 上下文仍拒绝。第 4 轮把这套测试扩到 9 项：七故事的规范化环境随意图进入账本、未取消的六个故事逐字段到达模拟执行者、指纹等于快照的 SHA-256、执行者返回副本不能改写它保存的观察、已取消未提交的任务没有执行者快照；并拒绝缺失描述、空工具、非全量策略以及持有意图但篡改快照的执行请求。历史 37 项结果见 [本地证据记录](../../../.aurafolio/folio-v0-evidence.md)。

本机真实 Chrome headless（CDP，独立临时 profile）在 1440×900 与 390×844 两种视口验证当前页面：**87/87 检查通过，12 张最终截图**，服务器在验证结束时回到有效 `happy` 基线。验证覆盖：**首次打开直接落到工作区/七会话页且不经过点击**、首屏隐藏内部术语与费用、从首屏收起后的静息/悬停当前句/便笺、重新打开后的会话导航与唯一当前项、状态和文案与服务读模型一致、展开记录与五个页签、继承依据明示仅 mock 且为 full/full、**展开的依据中可读到交给模拟执行者的环境、三项工具及不逐次审批**、收起与 Esc 回到正确焦点、桌面与窄屏无横向溢出、资源全为同源且无控制台/运行时/CSP 错误。脚本、JSON 与截图保存在本机忽略目录 `.aurafolio/folio-v0-ui-r5/`，不随包发布。更早的 `.aurafolio/folio-v0-ui/` 是旧界面历史，不代表当前首屏。

第 5 轮把这套浏览器验证从 72 项扩到 87 项，并实际走出一条只用键盘的路径：首次进入焦点在带标签的对话框；Shift+Tab 绕到最后一个可用控件；Tab 到当前与下一个会话、Enter 切到「后台没回执」、Tab 到「查看记录与依据」、Enter 展开、方向键与 End 到「继承与依据」、Esc 回到鲸尾。排查时发现并修复一个真实可用性缺陷：此前加载下一会话会把会话按钮设成原生 `disabled`，焦点掉到弹层外的 `<body>`。现在忙碌状态用 `aria-disabled="true"` 加处理器防重入，加载完成焦点仍留在刚选的会话按钮上。另验证了 390×844 下「继承与依据」四行环境/访问内容都能完整换行（`11-mobile-inherited.png`），以及系统 `prefers-reduced-motion: reduce` 时工作纸、会话按钮、提示与记录的动画/过渡计算值均为 `1e-05s`（`12-keyboard-inherited.png` 显示纯键盘到达依据页签后的焦点环）。

第 6 轮只做辅助阅读核验和小幅文案收紧：把实际打开后工作纸的纯文本交给用户允许的可选本地 qwen3.5（仅文本，不发送到外部网络，不接入产品代码或测试依赖）。模型正确复述了工作区 `AuraRepo`、会话 `ses_mock_happy`、检查通过的结果与无需用户操作；从「仅 mock · 无真实接线」「来自模拟工作区」等标记识别出未连接真实 DSH。它指出单独的「完全访问」可能被误读为真实系统权限：页面保留这一继承语义，因为周围始终有明确的 mock/模拟快照标记，展开依据也解释不是真实工具或权限；没有增加审批提示或权限闸门。对模型思考中提到的费用措辞，首屏进度句由「结果和实际费用都已记下」收紧为「结果和费用都已记下」，不再在默认层使用「实际」；只有主动展开的账务依据仍区分实际结算与预留。该模型反馈是辅助阅读，不是产品验收的替代，也没有让模型生成或改写代码。

历史 rc4 探针 runner 仍是单独手工入口，不混进上述单测，第三轮没有重跑：

```powershell
node probe/rc4/run-rc4-probes.mjs --out <新目录> --dsh <已安装的 dsh/lib/bin.js>
```

## 对澄清方向的验收对照

以下是**纯 mock 阶段**的交付对照。真实 rc4 最后接线是另行开始的工作，不属于这张表，也不以 mock 证据代替。

| 用户方向 | 当前可核对的交付 |
|---|---|
| 增量开发，不删除或破坏原有 Folio | 新试验包独立位于 `aura-folio/packages/folio/`，private、无第三方依赖；未加载进 bundle/profile，未改旧 Folio 或 live Host。 |
| 工作区、会话、当前任务与继承信息为入口 | 打开即进入 `AuraRepo / aura-folio` 的工作纸；七个会话有状态、唯一当前项；当前任务、进展、下一步、环境信息与权限先讲清楚。 |
| 预算、凭据、账本该按需看 | 默认文本隐藏账本、预算、预留等术语与金额；点击「查看记录与依据」才展示费用上限、实耗/预留、五个记录页签与规则；模拟费用不再被默认句称为「实际费用」。 |
| 默认继承完整环境信息与完全访问，不把审批当日常 | 固定 mock 快照含 `windows / x64 / pwsh`、`read / write / pwsh`、`full/full`；随意图携带并校验指纹，模拟执行者保留独立副本；界面明示随任务使用、不逐次审批。它没有真实工具或现实权限。 |
| 可核对的 Core 与 DshPort 状态机 | `FolioKernel` + `FolioLedger` 从追加事件重放；正常、丢回执未知、迟到接上、失败、缺用量、重复通知、取消七个故事有确定终态与测试；`MockDshProvider` 只用本包声明的 mock 端口。 |
| 最后才接 rc4，不把真实 Host 当依赖 | 只保留历史离线重放切片和手工探针，不在根导出、不参与界面运行；没有 NativeDshAdapter、生产 Host 插件或真实权限/工具/费用接线。 |
| 测试与证据可复查 | Node 39/39；真实 Chrome 87/87、12 张图；qwen 只做过一次可选的本地纯文本阅读辅助，不参与运行时或测试。证据位置与各轮演进见本机 `.aurafolio/folio-v0-evidence.md`，不随包发布。 |

这是一段可运行、可验证的 mock 交付，不是完整桌面应用、生产账本或整个 AuraFolio V0 的生产验收。

## 明确尚未完成

这个包当前只覆盖 v2 V0 底座中的 **核心账本 + mock 提供者 + 本地浏览器试验台 + 已冻结的历史 rc4 接口切片**：

- **真实 rc4 最后接线尚未开始**：没有 `NativeDshAdapter`、Folio 生产 Host 插件、真实工作区/环境信息读取、真实权限继承、实时事件订阅、真实工具调用、真实结果或真实费用。mock 的「完整环境信息 / 完全访问」只是传给模拟执行者的一份已验证固定快照，不是现实权限或工具能力。真实接线必须在 mock 路径确认之后另开，不把开发试验台接到 live Host。
- **rc4 只冻结保留**：历史探针结果不代表本轮重跑或生产可用；离线重放只产规范领取，不负责发出工作、实时订阅、取消或恢复调度，没有可用的独立结果/费用翻译；native 事件不会被 V0 内核或账本接受。
- **不是完整桌面应用**：没有 Tauri 透明窗口、鲸尾置顶/点击穿透/收起的原生实现、托盘或安装器集成；现有界面是本地浏览器交互原型。
- **不是生产底座**：没有生产身份、授权、审批、密钥、加密存储、备份/恢复/导出/保留策略；没有 schema 迁移路径（只支持当前 v1）；超预留补账、真实并发写入和故障恢复演练未做。
- **不替换现有产品**：没有改动旧 Folio、bundle、profile、在线页面或服务。mock 场景、单测或 Chrome 通过不代表整个 V0 或生产产品验收完成。
