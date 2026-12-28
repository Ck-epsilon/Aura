---
contract: aura-deep-planning-v1
status: READY
objective: "规划一个最小修复，使术语化历史选择在长消息预算下不会完全挤掉达到相关性门槛的较早轮次，同时保留最新近期上下文、既有顺序、输出事件和全部限制"
plan_version: 1
open_decisions: 0
verification_steps: 5
---

# 深度规划报告

## 决策摘要

- **目标结果与可观察验收**：在默认预算下，即使最近两轮都是长消息，只要最新近期轮次与某个达到现有相关性门槛的较早轮次可以同时容纳，就应选中该较早轮次，而不是只选最近两轮；最新近期轮次仍优先保留。轮数、字符预算、单消息上限、相关性门槛、时间顺序、图片顺序和事件协议都不能改变。
- **建议方案**：把 `selectRelevantHistory` 的一条固定优先级队列改为“近期”和“符合门槛的较早轮次”两条队列，以最新近期轮次开头，随后两类交替获得入选机会。轮到某一类时，跳过放不下的候选，选择该类第一个放得下的轮次；轮到较早轮次时，一个过大的高分候选不能让后面的较小合格候选失去机会。该方案不增加配额常数或配置项，直接使用实际字符成本决定能否入选。
- **为什么比备选更合适**：全部旧轮次优先会丢失近期上下文；给近期轮次设固定字符配额需要新调常数，仍可能被单条长消息或图片开销突破；只把两个固定优先级列表交替排列而不检查容量，会先尝试一个过大的旧轮次，随后让下一条近期轮次吃掉本可由较小旧轮次使用的空间；提高总预算或放宽截断则改变现有模型输入契约，且不能根治竞争。新方案只在选择顺序上做文章。
- **默认取舍**：保留近期上下文首先意味着最新且放得下的近期轮次仍先入选，并持续参与交替；不承诺预算竞争时最近两轮全部入选。默认三条长轮次各需 4096 字符，三条共需 12288，超过 12000；修复后保留最新近期轮次和合格旧轮次，舍弃另一条近期轮次是遵守现有预算的结果，不需要用户另选配额。
- **适用范围与不在范围**：修改纯选择函数及其测试、说明；不改 `formatHistoryContext`、Host 路由、客户端、提示词、模型调用、附件准入、依赖、版本或 live 安装，不恢复被压缩掉的历史。
- **仍需用户决定的事项**：无。

## 已核实事实

| 事实/约束 | 证据位置或实际观察 | 影响的设计决定 |
|---|---|---|
| 目标快照干净，提交正确 | 只读查询 `HEAD` 为 `804558dfe22f1029b97a08cb245b34ba57e2d385`，`git status --short` 无输出 | 计划以该提交为准，不包含目标快照之外的工作树状态 |
| 当前优先级确实为“最近两轮先占预算，再按相关度取旧轮次” | [history.js:169–177](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/history.js#L169-L177>) 先压入最近轮次倒序，再压入合格旧轮次；[history.js:179–191](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/history.js#L179-L191>) 依次贪心选择，超预算就跳过 | 缺陷在优先级构建和选择方式，不必改词项、分数或格式化 |
| 每条轮次的实际预算成本有上限 | [history.js:5–15](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/history.js#L5-L15>) 默认最多 6 轮、近期 2 轮、总计 12000；[history.js:184–187](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/history.js#L184-L187>) 按双方各最多 2000 字符、轮次开销 96、有图片再计 220 估算 | 无图长轮次最多 `2000+2000+96=4096`。两条近期轮次最多用 8192，只剩至少 3808，容不下一整条 4096 的旧轮次；公平选择必须发生在预算消耗之前 |
| 缺陷已用真实函数复现 | 在快照内以 Node 24.22.3 导入真实 `history.js`，构造一条含“蓝鲸计划旧决定”的旧轮次和两条无关长近期轮次。实际返回索引 `[1,2]`，`recentOnly=true`；把同一输入预算扩大后返回 `[0,1,2]` | 旧轮次不是未达到相关性门槛，而是被预算顺序排除；新回归用例应先在旧实现上失败 |
| 现有包测试可通过 | 在快照的 `aura-folio/` 实际运行六份术语化测试文件：54 项通过、0 失败；单跑 `history.test.mjs` 为 13 项通过、0 失败 | 实施后必须保留这 54 项，并据新增用例检查总数 57 |
| 顺序和输出契约由未修改的下游维持 | [history.js:192–194](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/history.js#L192-L194>) 最后按原索引排序；[history.js:215–283](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/history.js#L215-L283>) 负责截断、图片预算和标注；[index.js:450–480](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/index.js#L450-L480>) 调用选择、格式化，按格式化结果发送 `context` 后发送两个阶段 | 选择函数仍返回按原时间排序、带原 `index` 的对象即可；不得改格式化函数或 Host 排序 |
| 文档中有旧行为描述 | [DETAIL.md:25](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/docs/DETAIL.md#L25>) 写“最近的 2 轮优先保留”；旧证据 [2026-12-27-folio-terminologize-history.md:11](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/docs/evidence/2026-12-27-folio-terminologize-history.md#L11>) 写“最近 2 轮总会纳入” | 必须更新现行契约，并给旧证据加指向新行为的日期注记，不能继续把两轮写成无条件入选 |
| 调用面很小 | 搜索 `selectRelevantHistory` 只有包内实现、Host 一处调用及历史测试；没有其他包或生产消费者 | 只需改一个函数，不改导出签名或消息结构 |

## 实施步骤

1. **先补会失败的回归用例** — 修改 [test/history.test.mjs](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/test/history.test.mjs>)，新增三个顶层测试，不改变旧用例的预期。

   - **默认预算下的真实饿死场景**：构造三轮：旧用户消息以“蓝鲸计划旧决定保持原文，”开头，后接 `'背景文字'.repeat(500)`，旧助手消息为同一填充文本；两轮近期消息分别以“今天天气不错，”和“晚饭继续聊天气，”开头并作同样填充。草稿用“请改写：蓝鲸计划的旧决定怎么保持不变？”。默认设置下每条成本减至 4096。断言选中索引恰为 `[0,2]`，并含旧决定和最新近期内容。修复前该断言实际得到 `[1,2]`。
   - **跳过过大旧轮次但保护较小合格旧轮次，且不超预算**：四条短轮次依次为：旧小 `zebracobalt quartzfinch.` / `old one.`（成本 128），旧大 `zebracobalt quartzfinch amberlynx.` / `old two.`（138），较早近期 `today weather.` / `sunny.`（116），最新近期 `dinner plan.` / `noodles.`（116）。草稿为 `Rewrite zebracobalt quartzfinch amberlynx.`；旧大与旧小都达到门槛，旧大分数更高。用 `maxMessageChars: 100`：`maxChars: 244` 时断言 `[0,3]`，即最新近期轮次后选中放得下的旧小，而不是第二新近期；同一输入改为 `maxChars: 200` 时断言 `[3]`，只留最新近期，证明不能强塞旧轮次或超支。当前实现对应实际结果是 `[2,3]` 和 `[3]`；把预算放大后四条都能选中，确认两个旧轮次都合格。
   - **真实 Host 消费与事件顺序**：复用第一组的默认长消息场景，经现有 `runPipeline` 走 HTTP 路由。断言状态 200、事件类型仍为 `context, phase, phase, result`，`context.history` 仍为 `{ messages: 4, images: 0 }`，两次模型调用都含旧决定和最新近期内容、不含中间的天气近期内容。这里验证的是现有进程内假 Host 传输，不声称真实模型或浏览器验收。

2. **只改选择算法** — 修改 [history.js:139–194](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/history.js#L139-L194>) 的 `selectRelevantHistory` 和紧邻 JSDoc；不改 `HISTORY_LIMITS`、`MIN_OLDER_TURN_SCORE`、分词、IDF、分数、默认值或返回值结构。

   - 保留当前两条排序：近期窗口内按索引从新到旧；较早轮次先过滤 `scores[index] >= MIN_OLDER_TURN_SCORE`，仍按 `scores[right]-scores[left]`、同分较新优先排序。
   - 预先用原有表达式计算每轮成本：用户文本与助手文本各按 `maxMessageChars` 封顶后相加，加 `TURN_OVERHEAD`，有图再加 `IMAGE_NOTE_OVERHEAD`。不要另造估算公式。
   - 从近期队列开始，每次优先尝试当前类：按该类既有顺序丢弃当前剩余预算放不下的候选，选第一个放得下的；该类没有候选时尝试另一类。选中后把下一次优先权交给另一类；两类都放不下或两类都空时停止，选中数达到 `maxTurns` 时也停止。被跳过的候选因预算只减不增，可永久丢弃，不会出现反复扫描或循环不终止。
   - 保留最后按索引升序排序和 `{ ...turns[index], index }` 映射；不提前排序或改变图片数组。完成后在默认长消息场景中能得到“最新近期轮次 + 一个仍可容纳的合格旧轮次”，而轮数或预算不足时仍严格停在限额内。

3. **同步行为文档** — 修改 [DETAIL.md:25](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/docs/DETAIL.md#L25>)，把“最近的 2 轮优先保留”改为：最新且放得下的近期轮次先获得机会，之后近期轮次（新到旧）与达到门槛的较早轮次（相关分高到低、同分较新优先）交替获得入选机会；轮到某类时只取该类中仍放得下的候选，找不到就尝试后续候选或另一类。明确写出最近两轮不是无条件全部入选，轮数、字符、单消息限制和门槛不变。保留该段其余关于最多 6 轮、12000 字符、截断和压缩限制的说明。同步更新第 2 步中的 JSDoc。
   - 验证完成后新增一份实际证据记录，建议 [2026-12-27-folio-terminologize-history-fairness.md](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/docs/evidence/2026-12-27-folio-terminologize-history-fairness.md>)，写入实际执行的命令、通过数、红转绿结果和仅限进程内假 Host 的边界；未运行前不得预填结果。
   - 在旧历史证据 [2026-12-27-folio-terminologize-history.md](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/docs/evidence/2026-12-27-folio-terminologize-history.md>) 标题下加一条带日期的注记，说明预算公平性修复取代“最近两轮总会优先或总会纳入”的旧描述，并指向现行 `DETAIL.md` 和新证据；旧测试其余记录保留为修复前历史。

## 边界、失败与回滚

| 场景 | 预期处理 | 验证方式 | 回滚/恢复 |
|---|---|---|---|
| 没有历史、没有合格旧轮次或最近轮次不足两轮 | 只有近期队列，行为与旧实现相同；没有合格旧轮次时绝不因分数外因素拉入无关内容 | 旧的相关性停用词、默认最近轮次和空历史测试继续通过 | 无需恢复数据；纯函数每次重算 |
| 最新近期轮次已占去空间，任何合格旧轮次都放不下 | 保留最新近期上下文，不选中旧轮次、不提高预算、不缩小开销公式 | 用例二的 `maxChars: 200` 子断言 | 若实现选择超支，应回退该改动，不放宽断言 |
| 分数最高的旧轮次过大，较小旧轮次仍可容纳 | 在旧轮次队列内跳过过大者，先选较小合格者，再给下一条近期轮次机会 | 用例二的 `maxChars: 244`，预期 `[0,3]` | 若实现仅固定交替而不扫描可容纳候选，应替换为既定算法 |
| 旧的图片轮次有额外 220 开销、或带图使成本更高 | 沿用原成本判断；放不下就跳过，不新增按图片数估算。选中后的图片仍由 `formatHistoryContext` 按当前草稿优先、历史从早到晚裁剪 | 既有图片数量、字节、顺序测试全部通过 | 不改图片预算和附件状态；选择回退后下一请求按旧顺序重新读取 |
| `maxTurns` 很小、`recentTurns` 为 0 或大于历史轮数 | 空的一类跳过，另一类填充；`maxTurns: 1` 仍只能选一条 | 现有轮数预算测试，加上算法对空队列的处理 | 无配置或旧数据迁移 |
| 用户、助手内容为空、只有图片或异常长的消息 | 沿用 `collectHistoryTurns` 和成本封顶；不增加新的空值分支 | 既有收集和截断用例 | 不改消息结构或历史存储 |
| 同一请求重试、不同请求并发、进程重启 | 函数只读局部输入，不使用共享状态、缓存、I/O 或异步，结果确定 | 纯函数测试与 Host 测试 | 无持久化副作用，回退代码即可恢复旧选择策略 |
| 新测试或回归失败 | 先判定是公平性预期未达到、预算超支还是破坏旧契约；只修授权范围内选择代码，不删难例或改旧断言来通过 | 单文件与六文件测试；失败时保留实际输出 | 不提交失败候选；若已测试的候选合入后发现问题，复退代码、测试及说明提交，下一请求立即恢复旧策略 |

源代码改动没有数据迁移、配置切换或兼容期。目标快照内完成验证前不部署到 live；回滚就是撤销选择函数、测试和说明的候选提交，已经读取过的会话历史没有被本功能写入。测试失败不应通过扩大字符预算、降低门槛或改变图片规则掩盖。

## 验收与验证

以下是实施时命令；除明确标注的基线外，尚未运行。工作目录均为 `E:/temp/aura-review-eval/terminologize-804558d/aura-folio`，使用已确认的 Node 24.22.3，无需安装依赖或调用模型。

| 原始要求 | 验收结果 | 拟运行命令或操作 | 预期输出/判定 | 当前是否已运行 |
|---|---|---|---|---|
| R1：相关的较早轮次不再被纯近期长消息完全挤掉 | 合格旧轮次在最新近期轮次之后获得公平机会，且放得下的较小合格旧轮次不会被过大的高分候选连累 | 执行 `node --test packages/terminologize/test/history.test.mjs`；查看前两个新增测试 | 旧实现先红：默认场景得到 `[1,2]`、244 预算得到 `[2,3]`；新实现通过且分别得到 `[0,2]`、`[0,3]` | 否（计划）；当前只读基线另为 13/13 通过 |
| R2：保留近期上下文，且不承诺不可能的全选 | 最新且放得下的近期轮次先入选；空间确实不够时只保留它，不挤出额外预算 | 同一命令；查看默认场景、200 预算子断言及旧轮数预算测试 | `[0,2]` 含索引 2 的最新近期内容；200 预算只返回 `[3]`；`maxTurns: 1` 仍只返回一条 | 否（计划） |
| R3：轮数、字符、相关性门槛不变 | 只在预算内按实际开销选择，相关性判据未改 | 单文件测试中的成绩对照与恰好 244 的边界；现有“history selection enforces turn and character budgets”用例 | 244 恰好容纳最新近期与旧小，200 不容纳；所有选中轮次均不超过上限，无关旧轮次仍被拒绝 | 否（计划） |
| R4：时间顺序、图片顺序及输出事件保持不变 | 选中仍按原索引输出；格式化及 Host 不改；`context` 仍在两个阶段前且按实际选中结果计数 | 单文件测试包含新增 Host 长会话用例；再执行六文件全量：`node --test packages/terminologize/test/pipeline.test.mjs packages/terminologize/test/protocol.test.mjs packages/terminologize/test/client.test.mjs packages/terminologize/test/image.test.mjs packages/terminologize/test/settings.test.mjs packages/terminologize/test/history.test.mjs` | 单文件 16 项通过、0 失败；全包 57 项通过、0 失败；事件顺序和图片预算旧断言不变，Host 用例两阶段都含旧决定和最新近期内容 | 否（计划）；本次只读基线为单文件 13/13、全包 54/54 通过，不能算改后验证 |
| R5：最小范围、说明与证据同步 | diff 只涉及选择代码、测试、现行说明及证据记录；文档不再宣称最近两轮全部优先 | 检查候选提交 diff，运行 `git diff --check`，逐段核对 `DETAIL.md`、JSDoc 和新证据 | 无格式空白错误；无限额、阈值、格式化、Host 或模型调用改动；报告只写实际观察和未测边界 | 否（计划） |

## 假设与待决策

- **假设**：这里的“正常长消息会话”指最新近期轮次和至少一个达到现有门槛的旧轮次能够共同装入剩余限额。若该条件都不成立，保留最高优先级的可行近期上下文并遵守限额，不算修复失败。如果假设改变，要调整的是第 2 步的可行候选判定，不是放宽预算。
- **推导出的默认值**：“保留近期上下文”定义为最新且放得下的近期轮次仍优先、其余近期轮次继续交替参与，不定义为最近两条都保证保留。两条满额长消息再加一条满额旧轮次超过现有总预算，若要求全部保留就必须提高预算或削减内容，违反本任务的限制，因此不需要也不允许交给用户临时选择。
- **仍在范围内的约束**：只修复词项相关轮次被预算顺序系统性排除的问题，不加入语义检索、向量模型、相关性重排或真实模型质量评估。确定性选择可用假 Host 和纯函数验证；模型如何采用历史不属于这次缺陷。
- **待用户决策**：无，`open_decisions: 0`。

## 执行交接

- **顺序与依赖**：先确认快照仍为 `804558dfe22f1029b97a08cb245b34ba57e2d385` 且工作区干净；先加三个测试证明旧实现确实红，再改 `selectRelevantHistory`，跑单文件与全包，最后更新规范说明和记录实际证据。测试未稳定前不提交，不部署。
- **必须先读**：原始用户目标与限制、[history.js](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/history.js>) 全文件、[history.test.mjs](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/test/history.test.mjs>) 的现有预算、图片和 Host 用例，以及 [DETAIL.md](<E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/docs/DETAIL.md>) 历史章节。沿用项目现有 Node 测试方式，不安装工具。
- **禁止改变**：六个默认限额、每条消息约 2000 的截断和成本公式、`MIN_OLDER_TURN_SCORE`、分词和 IDF 评分、近期窗口定义、返回结构和索引、时间与图片顺序、nonce/HISTORY 封装、上下文事件名称/字段/发送时机、模型和附件行为、真实会话历史内容。禁止为了通过而改旧测试预期，或顺手做语义检索和重构。
- **独立审查交接**：实现者完成后冻结候选提交，向全新上下文的独立审查者逐字提供原始任务、限制、验收和后续澄清，不提供作者结论、自评分或辩解。附上基线提交、候选 diff、变更文件清单及实际命令输出。审查者从原始要求独立核验：三个新测试在旧实现上失败、候选通过；预算紧张时最新近期仍保留；过大旧候选不会使较小合格旧候选被下一条近期轮次排挤；恰好等于预算可放入、超过则不能放入；时间顺序、图片限制和 Host 事件无变化；说明与实际行为一致且没有超出授权范围的修改。默认未完成，只返回缺陷和可复现证据，不修改、不再委派；发现缺陷由实现者修复并做受影响测试与复查。
- **未验证项与第一步**：本计划没有实现、没有运行改后测试、没有执行独立审查，也没有真实 DSH、真实模型或浏览器质量结论。实施第一步是复核快照状态并加入第一个默认长消息回归测试，运行它以确认旧实现实际返回纯近期轮次；若旧实现不再复现，先停下核对快照和测试数据，不继续改优先级。