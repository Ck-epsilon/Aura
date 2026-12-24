# 评测修订 03：round-02 中止、空响应的实际重试与评测器口径纠正（v4 / round-03）

- 记录时间：`2026-12-24T01:26:31+08:00`
- 触发：v3 的 round-02 dev 再次被真实候选交付失败否决；同时复核发现 v3 的重试实现没有覆盖空响应错误，且评测器自身有两处实现缺口。
- 范围：候选只修正 `requestTaggedStage` 的异常捕获边界并补回归测试；评测脚本只修正完整性判定、生成阶段的基础设施重试留痕、以及历史轮次选择其当时 manifest 的只读参数。`cases.json`、`judge-system.txt`、`baseline-prompts.json`、`PREREGISTRATION.md`、prompts、模型/推理档位、全部统计口径和门槛均不变。
- 写本修订时，holdout 仍是 0 次生成、0 次盲评、未查看；没有卸载 pstack。

## round-02 的唯一处置：保留现场、停止，不当作完整轮次

round-02 使用 v3，在 `runs/round-02/` 运行。flash 的 r1、r2 已各完成 48/48 条且全部交付成功（候选 48、基线 48，共 96 条）。切换到 v4-pro 后，r1 写到第 46 条时已出现 **2 次候选真实交付失败**，遂停止驱动；r2、盲评和完整分析没有执行。此时共 142 条生成记录（计划 192）：flash 96 条全部成功；pro r1 46 条中 44 成功、2 失败。候选已交付 69/71 次已完成记录，基线 71/71；即使余下全部候选都成功也最多 94/96，低于基线 96/96，因此交付护栏否决已经不可逆；停止没有取挑选成功轮次或改变分母。

| trialId | 阶段 / 错误 | 耗时 |
|---|---|---:|
| `dev-04\|deepseek-v4-pro\|r1\|auraf-builtin` | `reframe` 后 NDJSON 错误「模型没有返回文本」，`protocolCompliant:false` | 22,692 ms |
| `dev-18\|deepseek-v4-pro\|r1\|auraf-builtin` | `reframe` 后 NDJSON 错误「模型没有正常结束：DeepSeek Messages transport failed」 | 5,526 ms |

第一条是**已完成的空响应**，本应命中 AMENDMENT-02 写明的「全空文本」单次有限重试，但 v3 把 `await completeText(...)` 放在 `try` 外，抛出的 `outputProtocol` 错误直接越过了重试判断；所以它不是“重试两次仍失败”，而是只调用了一次，是 v3 实现缺陷。没有保存 provider 原始流，不能推断空响应的模型侧原因。

第二条是 `ctx.llm.stream` 直接抛出的 `LlmError` 传输错误；v3 设计明确不重试传输错误，而评测 runner 当时也没有实现 PREREGISTRATION §3/§6 允许的**基础设施错误**重试（最多两次）。这是评测器实现缺口，不是协议标记/拒答失败；但该尝试确实已发生且已记录为一次候选交付失败，本轮不追溯删除或替换。新的 runner 从 round-03 起才按同一规则处理。

现有 `runs/round-02/analysis.partial.json` 是 **142/192 条时的部分快照**（`analysis.partial.stdout.txt` 为摘要）；`counts.missingTrials=50`、无 judge，因此它只用于留痕，不冒充完整轮次，也不用于声称任何质量结论。完整数据、原始 NDJSON、meta 与部分分析全部保留在 `runs/round-02/`。与 round-01 一样，该 dev 否决不是最终结论，不能开启 holdout。

## 三处实现纠正

### 1. v4 候选：把 `completeText` 也纳入同一有限协议重试

`aura-folio/packages/terminologize/index.js` 的 `requestTaggedStage` 现在把 `await completeText(...)` 与 `extractTagged(...)` 放在同一个 `try` 中。只有错误带 `outputProtocol === true` 才在**同一组随机标记**下重试一次；普通拒答、传输/中止、`max-tokens` 错误不重试，第二次仍失败或在第二次遇到非协议错误就直接失败关闭。提取器没有放宽。

新增两条回归测试：空文本响应后用同标记重试成功且只交回最终稿；连续两次空文本在恰好一次重试后失败关闭、没有 `result` 事件。全部 **13 个包内测试通过**。prompts 和 pipeline 测试未改。

| 文件 | v3（round-02）SHA-256 | v4（round-03）SHA-256 |
|---|---|---|
| `index.js` | `d1bf63315098188b995ada5b5e98bb9316f182312511b46192b54f2feb107a4c` | `49a5d647191dff0806c3c002085e17d7de1da11da4b13be7e75ac58ab6abb65f` |
| `prompts.js` | `607443ddac0108730cc1bb037adceb7132b7aec410890297b52fd8e063f22149` | 同左（未改） |
| `test/protocol.test.mjs` | `02c01da5fb3b1efec6429108a9cbfeed23c7133958ee45397a1f2ffedb5b3977` | `84ea3356bcc61dc34ce23c4143a690aff0b5df4fb533234e6df19ae18b7b5963` |
| `test/pipeline.test.mjs` | `37cd7ab47179028749673fc19416cae93e9a14d82992bc2df517ff19be2d1b24` | 同左（未改） |

旧 v3 候选源码和 manifest 保存在 `archive/candidate-round-02/`、`archive/manifest.v3.json`；没有覆盖旧轮次。

### 2. 评测 runner：按预注册补齐生成阶段基础设施重试并留痕

`run-generation.mjs` 原本只有盲评有逐次尝试记录，生成没有；v3-pro 的 `DeepSeek Messages transport failed` 让其暴露。现在对一次生成返回的基础设施型错误（传输、流空闲超时、限流、429/5xx、socket/timeout 等）最多再试两次；同一规则对称适用于候选和基线。**协议/产品失败**（坏标记、拒答、空正文、`max-tokens`、普通 HTTP 4xx）不会在 runner 重试，候选的有限协议重试仍只存在于候选自身。

每条新生成行的 `infraAttempts` 记录每次尝试的 delivery、elapsedMs、error（如有 rawResponse 也保留），有下一次尝试时记 `backoffMs`；最终 `elapsedMs` 包含失败尝试和退避的总墙钟耗时，而非只记最后一次成功。计划成本/调用上限不变；额外的基础设施重试按预注册计入尝试留痕。此改动只适用于新的 round-03 及以后，round-01/02 的旧行未改写。

### 3. 分析器：完整性不把 `auto_by_delivery` 当作无效或缺失

原先 `complete` 额外要求 `autoJudges.length === 0`，这会把「交付失败按规则自动记一次基线优先、不进行质量盲评」当成分析不完整。PREREGISTRATION §5 明确规定交付率是独立护栏，交付失败正是应保留在分母中的真实观测；因此改为只要求 trial/pair 无缺失、无无效 judge、无多余 trial。门槛公式未改。

分析脚本还新增只读 `--manifest <path>` 供重算历史轮次时使用**当时的** manifest 哈希（默认仍是当前 `manifest.json`）；这避免用 v4 的候选哈希误标 round-01。`archive/analyze-before-completeness-fix.mjs` 保存修正前脚本，`archive/round-01-analysis-before-completeness-fix.json` 及同名前 stdout 保存旧结果。用当时的 `archive/manifest.v2.json` 重算 round-01 后：

- 原：dev `complete:false`，失败项 `guardrails.deliveryPass`、`incomplete`；`manifestSha256` 与候选哈希仍正确。
- 新：dev `complete:true`，唯一失败项仍是 `guardrails.deliveryPass`（95/96 < 96/96）；`pass:false` 不变，95 胜 0 负 0 平、均分差 3.6105263、CI 等原始统计不变。
- 重算后的 `runs/round-01/analysis.json` SHA-256：`ef8d881a07da7634151b645d09c3aa3e10ea4756da34d6e6a829956101c2d7ed`；旧文件 SHA-256：`6411e1256f88a47bafde6ccbb687e355ba84249ad568f70c1d6d720b480bb737`。

这只纠正「失败已记入自动判定，却被错标 missing」的分析器表述，**不改变任何轮次的 pass/fail，也没有删除失败**。当前分析脚本（含 `--manifest` 选项）SHA-256 为 `6285e46023487b1436949185a5263208be4146ec74ef1cbe1224f9961289c5a4`。`run-generation.mjs` 当前 SHA-256 为 `5221b8ec9cd302fef16e9d00590221406886112e7914cfb5941602bd1fcc8aac`。

## 继续条件

用 v4 在一个**全新的** `runs/round-03/` 重跑全部 dev：flash 与 v4-pro 各 r1、r2，共 192 条生成、96 对盲评、96 条正式 judge；门槛保持原样。只有 round-03 dev `gate.pass=true` 且 `complete:true`、源码哈希从此不变，才首次开启 holdout。若仍未通过，继续保留失败并在 dev 上迭代；不把 holdout 用作调参集，不卸载 pstack，也不作最终“大幅提升已被证明”的结论。
