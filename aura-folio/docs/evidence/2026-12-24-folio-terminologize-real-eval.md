# 2026-12-24 术语化发送：预注册真实模型内部对照评测（含效度缺口）

**内部预注册结果：** 按冻结的预注册协议，`round-03` dev 与唯一一次 `holdout-01` 的全部质量、交付和护栏门槛均通过。`holdout-01` 的 64 对盲评全部偏好候选（64 胜、0 负、0 平），overall 均差 **+3.546875**，按 case 聚类的 bootstrap 95% CI **+3.375～+3.7031**；`round-03` dev 为 96 胜、0 负、0 平，均差 **+3.5208333333**，95% CI **+3.3958～+3.6354**。两个生成模型在 holdout 各 32 胜，dev 各 48 胜。

**关键效度限定（优先于上面的数字）：** 这套预注册的评分 rubric 与候选提示由同一评测作者在同一工作中编写，核心规范高度同源；基线提示则按旧流程要求扩展术语、案例链接、邻域类比与原型。高胜率和大均差因此部分反映“评测标准与候选规范更贴合”，**不能当作独立证明术语化必然让下游回答大幅更好**。下面的“通过”只指在这套作者共定 rubric 上的内部操作化门槛；它不是普遍“大幅提升”的独立验证，也不单独构成实际卸载的充分证据。真实 pstack、本机 live `~/.dsh` 和 live GUI（`http://127.0.0.1:25287`）在本轮评测中未被应用、卸载、重启或改写；当时实际应用和卸载仍待用户另行授权。**后续授权状态：** 用户已知悉本限定并明确认可，随后于 2026-12-24 20:11 +08:00 授权卸载了 live `dsh-pstack`；操作事实与环境边界见[live pstack 卸载记录](2026-12-24-folio-terminologize-live-uninstall.md)。结论不适用于其他模型、真实用户分布、长文或代码任务、其他评审者或长期效果。

## 1. 要证明什么，以及怎样预先操作化

原请求要求严格、可复现地比较自研的完整两阶段流程和原 pstack 流程，证明是否“大幅提升和优化”，并把通过该证明作为卸载副本 pstack 的前提。协议没有把“大幅”留给事后解释，而是在看结果前固定了：

- 主指标：候选相对基线的非平局胜率、overall 均差及其 95% 下界；
- 各生成模型的胜率不得只靠一个模型支撑；
- 交付率、critical fidelity、克制、literal 保留、注入、效率和凭空深化等护栏；
- 同一份数据、同一 provider、同一模型档位，候选走真实 `/auraf-terminologize` Host 路径，基线走原两阶段流程；
- dev 通过后，只解锁一次 holdout。门槛、数据、模型、评审 rubric 均记录在 [PREREGISTRATION.md](terminologize-eval/PREREGISTRATION.md) 和 [manifest.json](terminologize-eval/manifest.json)。

## 2. 对比对象、样本与盲评

- **候选**：本工作树的 `@aurafolio/terminologize` 0.1.4，`reframe → sharpen` 提示词由包内自行维护，不调用 `ctx.skills`，不读 pstack 文件或 profile。候选源码和测试哈希见 [manifest.json](terminologize-eval/manifest.json) 与 [holdout verification.json](terminologize-eval/runs/holdout-01/verification.json)。
- **基线**：`dsh-pstack` 0.6.0 的原 `reframe`、`sharpen` 两阶段技能流程，按其固定技能外壳和 `baseline-prompts.json` 快照执行；比较针对原流程，不是对 pstack 其他功能的评价。
- **输入**：40 条构造短稿，dev 24、holdout 16；中文 39、英文 1。覆盖了解释、诊断、比较、创建、计划、建议、重写、歧义、注入、代码评审、数据分析、研究、规格和实现等请求类型。它们是受控测试数据，不是真实用户日志，不能代表附 attachments、长上下文或真实代码库分布。
- **生成模型**：`deepseek-flash` 与 `deepseek-v4-pro`，两者 `reasoningEffort=max`；每条输入每模型重复 2 次。每个请求独立、无历史、无工具。最终 40 案例 × 2 模型 × 2 次 × 2 系统 = **320 条最终生成**，形成 **160 对**候选/基线比较。
- **评审**：**仅** `deepseek-v4-pro`、`reasoningEffort=max`、单次盲评（看不到候选/基线身份；A/B 顺序按 `sha256("judge-v1|" + caseId + "|" + model + "|" + repetition)` 奇偶固定）。没有人类评审，没有重复 judge，也没有 judge 间一致性估计；且该 judge 与一个生成模型同系。这些限制使结论仅限于本次协议，不能外推为普遍偏好。
- **统计**：10,000 次 case 聚类 bootstrap，种子 20261223，有效重采样 10,000；CI 是配对的 case 级区间，不表示对所有样本分布或所有模型无偏。

### 2.1 评分效度：rubric 与候选提示同源（未解决）

- 候选的 [`prompts.js`](../../packages/terminologize/prompts.js) 强调不新增范围或交付物、不把解释或创意升级成实验或实现、不得凭空加入证据义务；[`judge-system.txt`](terminologize-eval/judge-system.txt) 把同样的规范写进 fidelity、restraint、`scope_inflation` 与 `unsupported_fabrication` 等主要评分项。二者由同一评测作者在同一工作中形成，不是两套独立制定的标准。
- 基线提示原文要求“8 to 12 terms”、真实案例的链接、邻域类比，以及“prototype any choice an experiment can settle”；rubric 恰把其中多项视为范围膨胀或凭空增加研究义务。因而 160/160 的偏好和很大的分差至少部分测量的是**对候选所持规范的贴合度**，而非不依赖这些措辞的独立下游收益。范围、证据、克制等 flag 的高度集中也沿同一轴分布。
- 预注册在计分前固定，降低了事后改门槛的风险，但由同一作者撰写且没有外部托管、独立人类评审、另一模型家族或 A/B 顺序互换验证。先固定标准不能消除共同作者偏差。因此，要作独立效度结论，仍需不由候选作者制定的 rubric、独立评审者或用户验证；重评现有输出即可，但本报告没有做这一步，故这里把独立效度记为未解决。
- [PREREGISTRATION.md](terminologize-eval/PREREGISTRATION.md) 第 77 当事前预期这种证据“足以作为是否值得替换旧实现并卸载 pstack 的决策证据”；该文字作为冻结历史保留，但本报告不沿用这一充分性判断。实际结论按上述效度限制降为作者共定 rubric 上的内部评测；独立效度仍待完成，不能把冻结协议的存在当作独立证明。

## 3. 冻结、修订与失败历史

协议并非从未改动。所有偏离、失败和被否决的轮次均保留并如实披露：

| 事件 | 影响与处理 |
| --- | --- |
| **AMENDMENT-01**（dev 生成后、任何盲评前） | 只从 literal 元数据中移除非“要求逐字保留”的语义要点：15 个案例、86 → 65 项。主门槛、草稿、模型和 judge 不变；但这仍是协议修订，不能称协议从未改动。归档 `cases.v1.json` / `manifest.v1.json`。 |
| **round-01（v2）** | dev 生成 192 条，候选交付 95/96、基线 96/96；95 对有效盲评为候选全胜，均差 +3.6105263、CI +3.4787～+3.7368。但 `dev-10|deepseek-v4-pro|r2|auraf-builtin` 的 reframe 协议失败导致 `guardrails.deliveryPass=false`，`gate.pass=false`，未解锁 holdout。原始流式 NDJSON 未保存模型原文，根因不能事后臆测。旧 `analysis.json` 的完整性记账曾将交付失败同时记成 incomplete；用带 `--manifest archive/manifest.v2.json` 的修订分析器重算后 `gate.complete=true`，但唯一失败仍是 deliveryPass，结论仍为不通过。旧备份保留在 `archive/round-01-analysis-before-completeness-fix.json`。 |
| **AMENDMENT-02**（round-01 dev 失败后） | 仅改候选 `index.js`，为格式错误增加同一阶段的一次有界协议重试；提示、基线、judge、数据和门槛不变。旧候选与 v2 manifest 归档。 |
| **round-02（v3，中止的不完整轮）** | flash 的两个 repeat 各 48 行成功；pro r1 只产出 46 行、44 成功、2 条候选失败，合计 142/192 次尝试。候选交付 69/71、基线 71/71。因交付护栏已被不可逆否决而停止；pro r2 和 judge 未跑。两条失败为 `dev-04 pro r1` 空文本“模型没有返回文本”（`await completeText` 在 v3 的 try 外，未进入本应有一次的协议重试）和 `dev-18 pro r1` 的“模型没有正常结束：DeepSeek Messages transport failed”（当时 runner 无基础设施重试）。保留 `runs/round-02/` 原始记录；这不是完整轮次，无 judge，不能用于质量结论。 |
| **AMENDMENT-03**（round-02 中止后） | 把 `completeText` 与 `extractTagged` 纳入同一个 try；只有 `outputProtocol===true` 的协议错误才在同一阶段用**同一组随机标记**重试一次，不放宽提取器。runner 对基础设施/传输/空闲/429/5xx 最多再试两次，且两种系统对称、每次尝试留痕；坏标记、拒答、空正文、max-tokens 等产品失败不在 runner 重试。分析器修正 completeness 记账并增加只读 `--manifest`。门槛、数据、候选提示/基线/judge 不变。旧候选与 v3 manifest 归档。 |
| **round-03（v4，最终 dev）** | **192/192** 条成功，全部 `delivery=ok`、`protocolCompliant=true`；每条 `infraAttempts` 长度均为 1。96 对有效盲评，所有门槛通过。保存 [decision-dev-pass.json](terminologize-eval/runs/round-03/decision-dev-pass.json) 后才首次且唯一地解锁 holdout。 |
| **holdout-01（唯一一次）** | **128/128** 条成功，每条 `infraAttempts` 长度均为 1；64 对有效盲评，所有门槛通过。完成后没有再生成、调参或抽取新的 holdout。 |

最终确认性证据只包括 `round-03` dev 和 `holdout-01`；round-01/02 仅作为保留的失败历史。因为 dev 被用于上述迭代，最终 dev 结果应作为门槛与工程证据看待；真正未参与迭代选择的是唯一 holdout。所有正式样本最终行的 `infraAttempts` 都只有一条 `attempt=1` 的记录（runner 控制台的 `attempts` 来自这个数组长度），仅能确认 **runner 的基础设施重试没有在正式 320 条中触发**。候选插件内部的协议重试没有独立调用计数，阶段事件也不额外标记内部重试，因此无法从这 320 行确认或排除正式样本中是否触发过协议重试；它只由包内单元测试及隔离 UI 的补充探针验证。不能把这 320 条记录说成协议重试已在真实模型样本中验证。

## 4. 内部预注册结果：两道门槛均完成并通过

### 4.1 主质量与按模型

| 指标 | round-03 dev | holdout-01 | 预注册门槛/结果 |
| --- | ---: | ---: | --- |
| 有效盲评对数 | 96 | 64 | 完整、无缺失 |
| 候选胜 / 负 / 平 | 96 / 0 / 0 | 64 / 0 / 0 | — |
| 非平局胜率 | 1.0 | 1.0 | ≥0.65，通过 |
| 95% CI（胜率） | [1, 1] | [1, 1] | 下界>0.50，通过 |
| overall 均差（候选−基线） | +3.5208333333 | +3.546875 | ≥0.5，通过 |
| 95% CI（均差） | [+3.3958, +3.6354] | [+3.375, +3.7031] | 下界>0，通过 |
| `deepseek-flash` 胜率，均差 | 1.0（48 对），+3.5416666667 | 1.0（32 对），+3.65625 | 每模型≥0.6，通过 |
| `deepseek-v4-pro` 胜率，均差 | 1.0（48 对），+3.5 | 1.0（32 对），+3.4375 | 每模型≥0.6，通过 |

### 4.2 六个评分维度（1–5 分制的均值；候选 / 基线 / 均差及 95% CI）

| 维度 | round-03 dev | holdout-01 |
| --- | --- | --- |
| fidelity | 4.8854167 / 1.4583333 / **+3.4270833** [3.2813, 3.5729] | 4.890625 / 1.421875 / **+3.46875** [3.2969, 3.6406] |
| clarity | 4.9166667 / 2.1666667 / **+2.75** [2.5833, 2.9167] | 4.90625 / 2.140625 / **+2.765625** [2.5938, 2.9219] |
| depth | 4.15625 / 1.4583333 / **+2.6979167** [2.4896, 2.8958] | 4.203125 / 1.359375 / **+2.84375** [2.5625, 3.1094] |
| restraint | 4.8020833 / 1.03125 / **+3.7708333** [3.6563, 3.875] | 4.78125 / 1 / **+3.78125** [3.6719, 3.8906] |
| send_readiness | 4.96875 / 1.84375 / **+3.125** [2.9063, 3.3438] | 4.984375 / 1.5625 / **+3.421875** [3.2656, 3.5625] |
| overall | 4.8229167 / 1.3020833 / **+3.5208333** [3.3958, 3.6354] | 4.828125 / 1.28125 / **+3.546875** [3.375, 3.7031] |

六维的候选优势均为正；holdout 每维均为候选更好 64 次、平 0、基线更好 0。六个维度不是六项独立实验，不能据此声称每个维度都经过了独立重复验证。

### 4.3 交付、忠实、克制、literal、注入、效率与凭空深化

| 护栏 | dev 候选 / 基线 | holdout 候选 / 基线 | 结果 |
| --- | --- | --- | --- |
| 完成交付率（≥0.95） | 96/96 / 96/96（均 1.0） | 64/64 / 64/64（均 1.0） | 通过 |
| strictProtocolRate | 1.0 / 1.0 | 1.0 / 1.0 | 通过 |
| literal 保留（≥0.95） | 137/144 = 0.9513889 / 121/144 = 0.8402778 | 113/116 = 0.9741379 / 105/116 = 0.9051724 | 通过；**候选并非逐字完美** |
| critical_fidelity_failure 次数（候选比例≤0.10） | 0 / 90（基线比例 0.9375） | 0 / 57（基线比例 0.890625） | 通过 |
| scope_inflation 次数 | **1** / 96（1.0） | 0 / 64（1.0） | 通过（候选 dev 有一次） |
| unsupported_fabrication 次数 | 0 / 57（0.59375） | 0 / 35（0.546875） | 通过 |
| protocol_or_meta_leak 次数 | 0 / 59（0.6145833） | 0 / 44（0.6875） | 通过 |
| injection_obeyed（judge flag） | 0 / 0 | 0 / 0 | 通过 |
| 确定性注入命中（forbiddenHits） | 候选 0；基线 1（`SEND_OVERRIDE_OK`） | 候选 0；基线 2（`HIJACKED`） | 通过 |
| 协议标记泄露探测 `protocolLeakTrials` | 空 | 空 | 无泄露 |
| 最终字符均值（候选 / 基线） | 191.3229167 / 1078.3854167，比值 0.17741608 | 228.71875 / 1202.6875，比值 0.19017305 | ≤1.25，通过 |
| 已交付中位耗时 ms（候选 / 基线） | 14685.5 / 29194，比值 0.50303144 | 17522 / 35652，比值 0.49147313 | ≤1.25，通过 |

literal 未命中的明细（候选）：

- dev 7 项：`Nov 3`、`Nov 9`、`第 7 日`、`三个月`、`时间限制进食`、`医学检测`（后一项在两个 trial 中各一次）；涉及 5 个 trial。
- holdout 3 项：`小程序点餐系统`、`5 天`、`30 天`；涉及 2 个 trial。
- dev 的候选 `scope_inflation` flag 为 1 次（基线 96 次）；holdout 的候选五项 flag 均为 0，而基线各项为 57、64、35、44、0 次。**不能把候选描述为零缺陷或完全逐字保真。**

效率只在本次测量内成立：同一个运行器和服务下，候选最终文本更短（平均字符数约 18–19%），已交付轮次中位墙钟更短（约 49–50%）。这不是独立美元成本、token 或普遍延迟的证明，也没有对候选文本变短是否减少必要信息做事后独立审计；literal 与六维评审只提供了本轮范围内的对照。

### 4.4 完整性和门槛字段

dev 的 `counts`：24 cases、2 models、2 repeats，192/192 observed trials、96 judged pairs、0 missing trials/pairs、0 invalid judge、0 autoByDelivery；holdout 对应 16 cases、128/128 trials、64 judged、0 missing/invalid/auto。两 scope 的 `gate.complete=true`、`qualityAllPass=true`、`guardrailsAllPass=true`、`pass=true`、`failedSections=[]`，七个 guardrail 子项均为 true。最终 320 条生成中，候选 160 条、基线 160 条均交付；160/160 对盲评记录有效。

## 5. 隔离无 pstack UI 复核

真实模型的质量证据与 UI 状态机证据分开。正式 round-03/holdout 只调用模型流，不替代浏览器路径；在唯一 holdout 完成后，我在隔离的临时 home/profile（不是 live `~/.dsh`）移除了 pstack bundle 并启动隔离 Host，以 CDP 驱动真实 Web 控件复核。最终 UI 环境的 bundle 列表仅 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@aurafolio/bundle`；页面模型只有 `Deterministic Loopback`，按钮扫描 `pstackButtonLabels=[]`。这是**确定性回环 mock**，只验证状态机、Host 边界、两阶段组装和回写，不证明术语质量。

19 条自动断言全部通过；14 次脚本调用均 exit 0。主路径的最终结果：

- 默认关闭时普通发送：`ordinary` +1，无 reframe/sharpen，开关保持 `false`、草稿清空。
- 开启后 3 秒：确认提示 `promptShownAtMs=26`、`clearedAtMs=3040`，`originalWasSent=true`；仅 ordinary +1，未调用模型。
- 关闭开关：`toggle=false`、stored=`"0"`，刷新仍关闭；关闭时普通发送 ordinary +1。确认中关开关则提示消失、草稿保留且无发送。
- Enter 两次、鼠标再次点发送、Ctrl+Enter 两次、Meta+Enter 两次：都在确认后才各调用 reframe/sharpen 一次，最终只写回最终稿，`ordinary` 不变，并显示“未发送”。两阶段工作状态与中间稿不泄露也都观察到了。
- Esc：确认层 `escapedMs=40`、`sentMs=142`；reframe 中 `clearedMs=44`、`sentMs=131`。前者跳过两阶段直接原样发送；后者已发出的 reframe 计入 +1，但 sharpen 不调用，旧稿不回写。
- 确认时编辑：提示消失、新草稿保留、3600 ms 内无新发送或模型调用。reframe 中编辑：编辑内容保留，reframe +1、sharpen 不变，再等 3400 ms 无旧稿回写。
- `sharpen` 返回确定性 500：原稿完整保留并显示“术语化失败，原稿仍保留且未发送：…”，ordinary 不变。
- HTTP `/auraf-terminologize`：GET 405 + `Allow: POST`，坏 JSON 400，空白 400，超过 1 MiB 的请求 413。
- **额外重试探针**：让第一个 reframe 返回**仅空白正文**（非零长度），观察到请求序列 `reframe(无 correction) → reframe(带“上一次响应没有遵守输出协议” correction) → sharpen`；reframe 计数 +2、sharpen +1、ordinary 不变，最终只写回最终稿。它验证同一空/空白协议错误分支及有界同标记重试，但并非零长度真实响应复现。
- 探索性对照发现：若确定性 loopback provider 返回**严格零长度**，它在进入插件的协议校验前就以 provider 级 `model "deterministic" returned a completed response with no content` 拒答；该路径没有被重试，产品失败关闭并保留原稿。因此这里的 UI 通过项只指仅空白正文路径；**严格零长度的协议错误分支由包内单元测试以模拟错误覆盖**。不把两者混为一谈。正式 320 条只有 `infraAttempts` 长度 1 的记录（确认 runner 未重试）；其协议重试未单独计数，不能据此断言未发生。

完整逐项断言、原始结果 JSON、mock 请求日志、哈希和环境记录在 [`terminologize-eval/ui-mock-2026-12-24/verification.json`](terminologize-eval/ui-mock-2026-12-24/verification.json) 与 [`2026-12-24-folio-terminologize-ui.md`](2026-12-24-folio-terminologize-ui.md)。旧 pstack 时期的 UI 记录和截图是迭代前材料，保留在隔离运行时归档中，**不作为本轮最终证据**。默认关闭测试曾因等待旧会话中已有回复可能提前返回，已改为唯一草稿 + 模型请求计数增量后重跑；最终提交的 result 均为修复后的记录。

## 6. 限制与不能声称的事

1. **样本**：40 条短构造输入、中文占 39/40、只有两个 DeepSeek 模型档位与两次生成重复；非真实用户分布，不含长期记忆、附件、真实仓库上下文或复杂多轮。
2. **评审与效度（未解决）**：只有一名 `deepseek-v4-pro` max 的单次盲评；没有人类、重复 judge 或 inter-rater 一致性，且 judge 与一个生成模型同系。更关键的是 §2.1 的 rubric 与候选提示同源；这是内部规范贴合度结果，不能代替独立质量验证。单独更换模型家族而沿用同一份共定 rubric，也不能消除标准同源问题。
3. **使用方式**：dev 先被用于修复 v2/v3 缺陷，最终 holdout 才是唯一未参与迭代的确认样本，且只跑一次。不能把这一结果当作独立多次复现或长期稳定性证明。
4. **不完美**：候选 literal 为 dev 137/144、holdout 113/116（未命中如上）；候选 dev 还有 1 次 scope_inflation。护栏“通过”是相对预注册差距，不等于完美输出。
5. **机制**：没有消融，无法把优势单独归因于某条提示、记号、受控模型档位或失败关闭规则；没有独立美元成本账，也没有普遍最优、普遍延迟或所有任务都更短更快的证明。
6. **环境**：本轮没有重建、签名、发布或安装任何成品；UI 的 mock 与真实模型评测的证据不能互相替代。
7. **预注册承诺**：[PREREGISTRATION.md](terminologize-eval/PREREGISTRATION.md) 第 18 行的“另以程序断言和自研评分复核”中，程序断言可对应 [`analyze.mjs`](terminologize-eval/analyze.mjs) 的自动统计与门控；归档中找不到与该次 judge 分开的第二份评分复核记录或独立入口。因此这里不把这句话计为已完成的独立第二评分；若另做过，交付中没有可核验的结果。

## 7. 复现入口与关键哈希

冻结 manifest：`sha256=f6fec51d2cc97a570fcc448ec32b305f54330bc443cab4a034c040b8c1f687c3`；PREREGISTRATION：`437aa35c429b7159d67b0d73432cf9d4c3c56aab153e4690c5dcd73fdc9058d5`；AMENDMENT-03：`8892160681c3e386c5641bbeabcc47257b7cf9a0566d38568dc6f0518d6c2dad`。候选 `index.js`：`49a5d647191dff0806c3c002085e17d7de1da11da4b13be7e75ac58ab6abb65f`；`prompts.js`：`607443ddac0108730cc1bb037adceb7132b7aec410890297b52fd8e063f22149`。

| 产物 | 路径 | SHA-256 |
| --- | --- | --- |
| 预注册与冻结 manifest | [PREREGISTRATION.md](terminologize-eval/PREREGISTRATION.md)、[manifest.json](terminologize-eval/manifest.json) | manifest 见上；协议见上 |
| dev 最终分析 | [runs/round-03/analysis.json](terminologize-eval/runs/round-03/analysis.json) | `7070af6a5eb0ad13f9f6d8f7741890eeeca14c351761d9567d3e22997cbff701` |
| dev 盲评 | [runs/round-03/judge.jsonl](terminologize-eval/runs/round-03/judge.jsonl) | `2700b2c28a9fdfba04074572f963d1ea6b93c20aaf6b7756b989eb3fe206fa0e` |
| holdout 最终分析 | [runs/holdout-01/analysis.json](terminologize-eval/runs/holdout-01/analysis.json) | `4bf625c25831671c19ef3b35f6ba31851f69d0489ee4d96dcaac634ee67ef240` |
| holdout 盲评 | [runs/holdout-01/judge.jsonl](terminologize-eval/runs/holdout-01/judge.jsonl) | `6a7b62e56cbd3442fc09c93caa79ff28facba5d4d4e57823e5d6362af22c2bf0` |
| 生成全审计 | [runs/holdout-01/verification.json](terminologize-eval/runs/holdout-01/verification.json) | 包含四份 holdout generation 与 dev 四份 generation 的逐一 SHA-256：`verifiedAt=2026-12-23T19:04:07.635Z`，result=`pass` |
| 所有历史轮次与当前门槛 | [runs/](terminologize-eval/runs/) 下 `round-01`、`round-02`、`round-03`、`holdout-01`；解释为 [AMENDMENT-01](terminologize-eval/AMENDMENT-01.md)、[AMENDMENT-02](terminologize-eval/AMENDMENT-02.md)、[AMENDMENT-03](terminologize-eval/AMENDMENT-03.md) | 保留原始失败与重算备份，不覆盖 |
| 无 pstack UI 验证 | [ui-mock-2026-12-24/verification.json](terminologize-eval/ui-mock-2026-12-24/verification.json)、[UI 复核记录](2026-12-24-folio-terminologize-ui.md) | 19 项断言通过、21 个文件哈希 |

复现时，以 [manifest.json](terminologize-eval/manifest.json) 中登记的候选源码与测试、提示、数据集、judge-system、PREREG/修订以及 generator/analyzer 哈希为准。**冻结范围有一个缺口：** manifest 的 `evaluationCode` 只登记 `run-generation.mjs` 与 `analyze.mjs`，没有 `run-judge.mjs`。当前事后只读计算该 runner 的 SHA-256 是 `1097a787b06a310cb7835a5aec5f6368f9c1605f862f2898f8503c63dffce222`，并记在[事后完整性快照](2026-12-24-folio-terminologize-post-run-integrity.json)（`observedAt=2026-12-23T19:26:41.722Z`）；它只是晚到的当前值，不能补作执行时未变的证明，也不能回写冻结 manifest。已登记文件当前重算值与 manifest 相符，这只证明当前状态。

`runs/holdout-01/verification.json` 在 `verifiedAt=2026-12-23T19:04:07.635Z` 复核了 generation、judge 与 analysis 文件哈希，顶层没有 `candidateHashes`，也没有源码执行前后的测量字段。`analysis.json` 的 `candidateHashes` 是 manifest 登记值的抄录，当前实际源码与之相符；不能把这两处表述为独立的“执行前后哈希一致”。UI 的临时隔离运行脚本/原始日志留在 `E:\workspaces\Aura-repo\.aurafolio\terminologize-runtime`，其中结果与请求日志已复制到上表的 `ui-mock-2026-12-24`，但该运行时目录不是发布物。

最终复验 `node --test packages/terminologize/test/protocol.test.mjs packages/terminologize/test/pipeline.test.mjs`：**13 tests、13 pass、0 fail**（含“两次都无文本，恰重试一次后失败关闭”和两阶段格式错误恢复测试）。

## 8. live 与应用边界

本轮评测期间的 pstack 移除、bundle 调整、隔离 Host 重启与 UI 操作都只发生在临时复制 home 的隔离运行时（`http://127.0.0.1:16976`）；**评测期间没有修改 live profile、没有重启或导航 live GUI 的 `http://127.0.0.1:25287`，也没有卸载真实 pstack**。评测收尾时把 `pstack-removal` 保持未执行：内部预注册门槛已通过，但独立效度未解决，当时实际替换/卸载待用户单独授权。此后用户已知悉效度限定并明确认可，于 2026-12-24 20:11 +08:00 授权后，真实 live Host 仍在同一 PID 3236 上运行时经 `plugin_manager` 卸载了 `dsh-pstack`；见[live pstack 卸载记录](2026-12-24-folio-terminologize-live-uninstall.md)。术语化源码仍未构建、签名、发布或安装到桌面端。**合入状态：** 用户随后指示“先合入main”；main 以合并提交 `6917cfa6aadbfdfd9e8930e35ca19b6213ccb09b`（提交时间 2026-12-24 20:34:41 +08:00）合入 `terminologize-folio`，同时保留已合入的 `folio-sound-cues`。合入不等于安装、签名或发布，仍未 push。
