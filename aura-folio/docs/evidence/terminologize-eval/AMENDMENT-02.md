# 评测修订 02：dev 交付失败后的候选有界重试（round-02）

- 修订时间：`2026-12-24T01:01:47+08:00`
- 触发：round-01 的 dev 按同一套预注册门槛完整计算后**未通过**。
- 范围：只改候选 `index.js` 的输出协议恢复逻辑及其测试；`cases.json`、`judge-system.txt`、`baseline-prompts.json`、`PREREGISTRATION.md`、模型/推理档位、所有统计口径和门槛均不变。prompts 也未改。
- 在写本修订时，holdout 仍是 0 次生成、0 次盲评、未查看。

## 观察到的否决

round-01 dev 共 192 条生成记录（24 案例 × 2 模型档 × 2 重复 × 2 实现）。候选交付 95/96，基线 96/96；95 个有效盲评全部偏好候选，没有 tie，均分差 3.6105（95% cluster-bootstrap CI [3.4787, 3.7368]）。质量门槛通过，但预注册的交付护栏要求候选 ≥95% **且不低于基线**；95/96 < 96/96，因此 `guardrails.deliveryPass` 为 false，另有 1 个按规则以交付失败自动记基线、未进入质量盲评的配对。全局分析（`runs/round-01/analysis.json`）给出 `gate.pass=false`，失败项为 `guardrails.deliveryPass` 与 `incomplete`。按 PREREGISTRATION §3，不能开启 holdout。

唯一失败是 `dev-10|deepseek-v4-pro|r2|auraf-builtin`，输入是短草稿“帮我把这个文件里的重复项去掉。”，耗时 13,017 ms，第一阶段 reframe 返回错误“模型输出的最终稿标记不符合约定”。该次响应经候选的严格提取器检查失败，未进入 sharpen，也没有可写回稿。失败是候选交付能力的一部分，已保留在固定分母中；没有删除、补抽或人工改判。失败记录只保存了 NDJSON 错误事件，没有保存模型原始响应文本，因此**不能事后确定**它具体是缺标记、重复标记还是其他标记计数偏差；此处不假装知道根因。之后对同一草稿仅做过 8 次非计分的第一阶段诊断回放，全部通过（每次耗时 5.6–16.6 秒）；它们不进入 round-01 或 round-02 的分子/分母。

## 候选改动

`index.js` 新增单次有界的输出协议恢复：仅当一次 stage 已完成且提取器确认是输出包装不符合约定时，同一 stage 使用**同一组随机标记**再请求一次，并在重试输入中明确要求逐字、恰好一次地写出首尾标记。可重试的只是包装问题（标记计数/顺序、标记外文字、换行格式、空正文、占位符、全空文本）；拒答、传输/中止错误、`max-tokens` 等不属于可重试的协议问题。每个 stage 最多两次调用，第二次仍不符合就失败关闭，不返回任何未验证文本，也不放宽提取器。输出仍须唯一一对随机标记、标记外只有空白、正文非空且非拒答；重试不改变中间稿的传递边界。

该修订的依据是 round-01 的 dev 观察（dev 原本允许迭代），不是为了把已有失败从统计中排除：round-01 的全部数据和 `gate.pass=false` 保持原样；round-02 是新的候选哈希在新的独立目录中的重评。新候选哈希：

| 文件 | round-01 (v2) SHA256 | round-02 (v3) SHA256 |
|---|---|---|
| `index.js` | `68c24f99550a725f401aff92c753b9c1dd16ac102b9c37f4c3003227090d389a` | `d1bf63315098188b995ada5b5e98bb9316f182312511b46192b54f2feb107a4c` |
| `prompts.js` | `607443ddac0108730cc1bb037adceb7132b7aec410890297b52fd8e063f22149` | 同左（未改） |
| `test/protocol.test.mjs` | `667cc108b2d6d30a13240994df85282a360bd492426b4a693bd7d311546f2028` | `02c01da5fb3b1efec6429108a9cbfeed23c7133958ee45397a1f2ffedb5b3977` |
| `test/pipeline.test.mjs` | `37cd7ab47179028749673fc19416cae93e9a14d82992bc2df517ff19be2d1b24` | 同左（未改） |

11 个包内测试（原 9 个更新/保留 + 2 个新增重试/拒答用例）在本修订写入前通过。旧 manifest 与旧候选源保存在 `archive/manifest.v2.json` 和 `archive/candidate-round-01/`。`manifest.json` 升为 v3，保留 v1、AMENDMENT-01 的审计链；没有改写旧 metadata、旧生成行或旧盲评行。

## 继续条件

用 v3 在 `runs/round-02/` 重跑**全部** dev 层（flash 与 v4-pro 各两次重复，96 对、192 条生成）并重新盲评；门槛完全不变。只有 round-02 dev `gate.pass=true` 且 complete，才首次生成封存的 holdout。若仍失败，继续保留失败并在 dev 上迭代，不把 holdout 当作调参集，也不卸载 pstack。
