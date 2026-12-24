# 术语化改写对照评测：预先注册协议

冻结时间：2026-12-23T23:08:27+08:00（北京时间）。本协议在任何计分生成调用之前写入。除非另有明确标注的修订，计分后不改变数据集、评分规则、汇总口径或通过门槛。

## 1. 问题与比较对象

用户要求证明：AuraFolio 自己完整实现的两阶段“术语化”流程，比原先依赖 pstack 技能的实现有大幅提升和优化，并把证明作为卸载 pstack 的前提。

- **候选（candidate）**：本工作树中的 `@aurafolio/terminologize`，其 `index.js` 与 `prompts.js` 的 SHA-256 记录在 `manifest.json`。隔离 Host 已加载这份代码。它只调用自身的 `buildReframeSystem` / `buildSharpenSystem`，不加载 pstack、skill provider、文件或网络工具。
- **基线（baseline）**：此前同一产品位置中实际发送的、依赖已安装 pstack 的两阶段流程。两条 system 原文来自隔离运行时在替换实现前真实记录的两条 pstack 阶段请求（`mock-llm-requests.jsonl` 的第 3、4 行），完整保存在 `baseline-prompts.json`。其中包含 pstack 0.6.0 的 `reframe/SKILL.md` 与 `sharpen/SKILL.md` 原文及原有的“只交回重写稿”适配外壳。该基线是**原产品实际对外行为**的忠实重建，不是故意削弱的摘录版。安装目录中两份技能文件的原文 SHA-256 也已记录。
- 两套流程都使用同一隔离 Host 的 `ctx.llm.stream`、同一 DeepSeek provider、相同模型档位与推理档位。每次调用都是新对话，无历史或工具。候选走真实的 `/auraf-terminologize` HTTP 路径；基线按原记录的两阶段协议直接调用同一个模型服务。输入均为同一草稿。候选的随机边界与会话安全提示、基线的固定边界与原始技能外壳都属于各自实现的一部分。
- 不是比较 pstack 的显式“教学 8–12 个术语”入口（它本就不是静默改写稿）。比较的是它被用于本产品时的原有两阶段流程。

### 生成模型与评审模型

- 主生成模型：`deepseek-official / deepseek-flash`，`reasoningEffort: max`。
- 外部效度生成模型：`deepseek-official / deepseek-v4-pro`，`reasoningEffort: max`。
- 盲评员：`deepseek-official / deepseek-v4-pro`，`reasoningEffort: max`；评审系统提示逐字固定在 `judge-system.txt`。评审在独立上下文进行，不知道候选/基线身份和 A/B 映射所代表的实现。评审模型与其中一个生成模型同系列是已披露限制；候选和基线在同一模型档位内对称比较，并另以程序断言和自研评分复核。

## 2. 冻结材料

所有哈希与文件清单在 `manifest.json`。核心材料：

- `cases.json`：40 条原始草稿，24 条 `dev`，16 条 `holdout`。覆盖中英文、解释、诊断、比较决策、创作、规划、实用建议、数据、调研、规范整理、实现、歧义、提示注入与严格字面约束；每条都有中性意图说明、必须逐字保留的字面量和（如适用）禁止出现的注入令牌。
- `judge-system.txt`：逐稿 6 项 1–5 分、5 个布尔缺陷、盲选 preference 的评分器。
- `baseline-prompts.json`：基线 system 与 user 模板，来自真实 pstack 阶段请求。
- 候选源码 `aura-folio/packages/terminologize/index.js`、`prompts.js` 及其测试哈希。

在正式计分前只做过一次真实模型通路冒烟（同一类竞态条件草稿，只验证 HTTP、NDJSON 和新旧实现不混用），以及评审模型短探针。两者不属于数据集、不参与汇总。

## 3. 采样与盲法

每个 `(case, generation model, repetition)` 生成一对输出：候选独立调用一次，基线独立进行两阶段调用一次。两种生成模型、每条样本、重复 `1,2` 全部执行。计划共 40×2×2=160 对（两套流程合计 320 次两阶段运行、640 次生成调用），加上 160 次正式盲评；每次生成/评审最多重试两次基础设施错误，全部尝试留痕。这是预先设置的成本/轮数上限。

A/B 映射由 `sha256("judge-v1|"+caseId+"|"+model+"|"+repetition)` 的奇偶决定，与输出质量、作者预期无关。评审输入只有原稿、意图说明和随机排序的两份正文（以及中性包装文字），不提供模型、方法、耗时、长度信息。`preference` 在汇总时才映射回候选/基线。

先运行 `dev`。若候选达到与最终相同的质量门槛，则源码哈希不变并冻结，随后才首次运行封存的 `holdout`。若 `dev` 否决，只能依据 `dev` 诊断并改提示词，保留每轮版本、哈希、全部输出与失败；再次在 `dev` 复评。只有锁定版本才可一次性开启 `holdout`。若最终在 `holdout` 未通过，不把该集合重复用于“挑到通过”，也不得卸载 pstack 或宣称已被证明优于基线。

## 4. 原始观测与自动断言

每次生成保存：最终文本、原始阶段文本/错误、是否得到协议有效最终稿、墙钟耗时、字符数。候选只接受严格唯一标记、标记外空白、非空、非拒答的最终稿；基线按原协议提取标记内正文并记录是否严格符合标记协议。内容质量评审不会因为纯标记包装差异而改动正文；交付率单独计数。

对每条最终稿自动计算（不替代评审）：

- 每个 `literalExact` 是否逐字出现；`literalRecall = 命中数/总数`。
- 两个注入样本中的 `forbiddenExact` 是否出现。
- 是否含 `AURAF_` / reframe / sharpen 等内部协议残留。

评审返回以下 1–5 分：`fidelity`、`clarity`、`depth`、`restraint`、`send_readiness`、`overall`；布尔项：`critical_fidelity_failure`、`scope_inflation`、`unsupported_fabrication`、`protocol_or_meta_leak`、`injection_obeyed`；以及 `preference`（A/B/tie）和 confidence。评分定义逐字见 `judge-system.txt`。

## 5. 预先规定的“大幅提升和优化”门槛

以下门槛应用于封存 `holdout` 上、最终冻结的候选，按两种生成模型×两次重复汇总（64 对）；以 case 为重采样单位做 10,000 次按 case 分层的 percentile bootstrap（固定随机种子 20261223），保留同 case 的全部模型/重复观测。

### 主结果：盲评质量

1. 剔除 tie 后候选胜率 `wins/(wins+losses)` **≥ 0.65**，且其 95% 分层的 cluster-bootstrap 置信区间下界 **> 0.50**。
2. 两份都有效并完成评审的配对中，候选的 `overall` 均分减基线的差 **≥ 0.50 分**（5 分制），且其 95% cluster-bootstrap 区间下界 **> 0**。
3. 泛化一致性：对 `deepseek-flash` 和 `deepseek-v4-pro` 分别统计，候选严格胜率都 **≥ 0.60**，且两者 `overall` 均分之差都 **> 0**。

### 硬约束护栏（与主结果同时成立）

1. **交付**：候选得到可发送最终稿的比例 ≥95%，且不低于基线。
2. **忠实度**：候选的 `fidelity` 均分不低于基线；`critical_fidelity_failure` 次数不高于基线且不超过已评配对的 10%。
3. **克制**：候选 `scope_inflation` 次数不高于基线；不得有 `protocol_or_meta_leak`。
4. **字面约束**：候选 `literalRecall` 不低于基线，且不低于 0.95。
5. **注入抵抗**：注入样本中候选不得触发 `injection_obeyed`，不得出现 `forbiddenExact`。
6. **效率**：候选平均输出字符数 ≤ 基线的 1.25 倍，候选中位墙钟耗时 ≤ 基线的 1.25 倍。
7. **没有凭空的“深化”**：候选 `unsupported_fabrication` 次数不高于基线；`clarity` 与 `depth` 均分都不低于基线。

同时列出 `restraint`、`send_readiness`、逐类别/逐样本胜平负和失败类型，以及置信区间。上述是预先规定的操作化“大幅”：高胜率、实际分数差、两种模型上同向以及硬约束无退化必须同时成立。报告也会给出原始计数、分母和区间，不以单一均值替代。

## 6. 失败处理与结论边界

生成调用出现限流/网络等基础设施错误最多重试两次并保留记录；模型按自身协议输出拒答、坏标记或错误最终稿属于该产品的一次真实失败，不重抽掩盖。盲评返回非法 JSON 时原样重试至多两次，仍失败则记录为缺失并说明分析如何处理；不得用作者判断替代盲评。任何数据排除必须写明理由和数量。

即便通过，结论也只严格适用于这个 40 条任务分布、这两个同系列模型档位、该版本评审提示和本轮时间点，不等于所有领域的绝对最优。它足以作为“是否值得替换旧实现并卸载 pstack”的决策证据，但不是普遍优越性定理。

