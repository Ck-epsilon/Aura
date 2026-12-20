# 第 22 轮：官方对抗复审发现两处默认配置假阳性，再修正 promoted 闸门

2026-12-20。第 21 轮交付的候选让另一个隔离的官方运行去审查它自己的源码；六个官方会话都返回，并在综合里指出两处可复现的默认配置误计。本文记录这次**对旧候选的对抗复审**、随后对 Folio 的修正、最终字节的回归及仍不能声称的事实。第 21 轮的历史记录见[官方复审与 rc4 结构化作业](2026-12-20-folio-rc4-structured-jobs.md)；其中“默认配置范围内无剩余实质阻断”的结论已被本轮推翻，旧文只保留当时状态。

> 后续（第 23 轮）：修复后源码 `ee81…` 的正式复审返回后确认了受测默认路径的修复，也暴露旧测试副本的变异盲点。本文的 `e3f1…` 测试 hash、62／116 计数与 R22 运行结果保留为当时记录；随后仅测试补强至最终 `68240d…`（独立复核过首版后收紧了耗时边界），源码 `ee81…` 未变。实际官方状态、测试副本来源及补测证据见[修复版官方复审返回与测试补强](2026-12-20-folio-rc4-promoted-official-rereview.md)。

## 1. 对 R21 最终快照的真实官方对抗复审

审查对象是 R21 的最终字节 `meta-runner.js`，SHA-256 `6e34cc680c546a428d618c68033dad8c38addb507b66a1c1ff49abc283da3bd3`、83498 字节。另建隔离 home、工作区与 rc4 `0.3.0-rc.4` 运行时；用其 `sdk` profile 和真实官方入口只发起一次 `inquiry run --source <冻结副本> ... --json`，无需重试，退出码 0。账本完整性为 `ok`，21 个事件；源快照摘要未变。该 mission 的 cycle 为 `awaiting_human`，`missionStatus: undecided`，没有人的决定或验收。

| 官方角色 | 状态 | 回执条数 |
|---|---|---:|
| framework | returned | 20 |
| producer，工作包 1 | returned | 476 |
| producer，工作包 2 | returned | 380 |
| verifier，工作包 1 | returned | 288 |
| verifier，工作包 2 | returned | 308 |
| synthesizer | returned | 20 |

本轮默认允许两个调查工作包，所以六个会话是一个 framework、两个 producer、两个 verifier 和一个 synthesizer。它们都正常返回，不等于报告都是正确的，也不是人的接受。角色报告是有来源的审计主张；两名官方 verifier 独立复算并支持下面两项差异。producer 的枚举分别有 23 行和 40 个场景，不应把其中的比例外推成发生率。**审查只跑了实际安装的源码、真实插件变换和构造的最小合法回执；没有跑真实的 60／120 秒长命令或提升会话，也没有证据说明这些时序在真实使用中出现得多频繁。**

## 2. 两个已证实的默认配置假阳性

两项都利用 rc4 的同一合法时序：批量在 `await postExecute(...)` 后提交 `tool/result`，而作业可在该 await 期间先追加 `job/settled`。因此 `job/settled(completed, exit code: 0) → tool/result(晋升文案)` 不是伪造的乱序，而是可能先落账的竞态。操作本身仍是转入后台的启动，不能与随后成功的 `job_output` 一起各得一分。

### 2.1 省略 `timeoutMs` 并不总等于 120000

安装 rc4 的 `@deepseek-ai/dsh-base` 在 `cordis.patch.yml` 给 `bash-sandbox` 配了 `timeoutMs: 60000`，且 POSIX 启用、Windows 禁用；`pwsh-sandbox` 在非 Windows 禁用。`dsh-bash-sandbox` 继承本地 shell 执行器，本地配置的缺省请求是 120000、上限是 600000，故 POSIX 官方 bash 的实际缺省是 60000；本地执行器和 pwsh 的缺省仍是 120000。隔离 rc4 profile 确实加载 `dsh-base`，不是只凭全局默认名推断。

R21 的 `settledShellWasPromoted` 对缺省请求一律取 120000，于是合法的 POSIX bash 晋升文本 `[still running after 60000ms; moved to background job …]` 与作业 `completed, exit code: 0`、约 60000ms 的耗时不匹配。旧版将创建调用当成功前台工作（1 次），若角色随后成功读取 `job_output`，就变成 **2 次成功而非 1 次**。本机 Windows 没有实跑该 POSIX 路径；此结论由实际配置、继承关系及该形状的构造回执得出。

### 2.2 默认 spill footer 位于 marker 之后，末尾锚定漏认晋升

`@deepseek-ai/dsh-spill-policy` 的 `tools/post-execute` 在结果超过默认 `maxInlineTokens: 12500` 时保留首尾、以标准 notice 替换中间，并把 notice 放在末尾。直接调用本机安装的插件变换（存储适配器为内存桩，未写真实 spill 文件）得到：

- 100075 字符的正文加晋升 marker → 49932 字符；marker 仍在，但不再位于末尾。
- 实际尾部为 `… moved to background job pwsh-round22-spill]\n\n(Omitted 50315 bytes. Full formatted result stored at: spill://round22-independent/session/tool/pwsh.txt. Read the persisted full result with the spill locator.)`。省略字节数和 locator 随正文与适配器变化，标准尾形不变。

R21 的 `PROMOTED_SHELL_TIMEOUT` 要求 marker 的 `]` 后只有空白到结尾；没有生命周期的 `PROMOTED_SHELL_RESULT` 也一样。于是即使缺省 pwsh 的 120000ms 与耗时都正确，标准 footer 也会使晋升漏认：创建结果被当成功前台工作，单调用记 **1 次而非 0**；再加一次成功 `job_output` 则记 **2 次而非 1 次**。这不限 bash。官方报告也把同一 footer 对旧文字回退的误计列为同一根因；本轮还把 footer 后置对旧回退 `[status: …]` 解析的影响一并处理，见下。

## 3. 最终修正与范围

修改集中在 [meta-runner.js](../../folio/src/meta-runner.js) 的晋升与渲染解析及其 [元测试](../../folio/test/meta.test.mjs)。最终冻结字节：

- `aura-folio/folio/src/meta-runner.js`：SHA-256 `ee810885854fd4e3e0d54f467743619ecb90e0e7005c722f2aa5483685d73155`，84441 字节。
- `aura-folio/folio/test/meta.test.mjs`：SHA-256 `e3f128e3512f371fbda9576a4978208b5854494b3d91cf681e98ffb752f56022`，183670 字节。

1. **只剥掉结果末尾的标准 spill notice。** `withoutTerminalSpillNotice` 匹配双换行后的 `(Omitted N bytes.[ Omitted M images.] Full formatted result stored at: <单行 locator>… )` 标准形状及其结尾空白，剥掉后用原来的晋升／状态锚定正则。它不按子串删除任意 footer，也不将 marker 改成可出现在任意位置。该净化用于结构化 promoted 检查、旧 `observedBackgroundJobId`、旧 `backgroundJobOutcome` 与最终旧回退的晋升排除。普通 stdout、非末尾 notice、不同格式仍照原样判断。footer 是渲染文字，不是真实性凭证；精确模仿整个标准 footer 的原始输出仍属文字假设边界。
2. **缺省 timeout 按 rc4 实际缺省匹配。** 显式数值仍须有限且为正，并继续截为 `min(requested, 600000)`。省略时，`pwsh` 只接受 120000；`bash` 接受官方会产生的 60000 或 120000，再要求渲染数值等于候选、`jobId` 相同及 `finishedAt - startedAt + 1 >= timeout`。接受 bash 的两者是为了同一收据逻辑可跨平台重放，不按运行审查器的操作系统分支；这比“只在本机精确知道一个平台默认”略宽，但两值均是真实 rc4 官方配置下的缺省。非默认执行器配置仍未获保证。
3. **启动与终态分别仍保持。** 结构化 shell 的退出零、非零与失败规则未放宽；工作的创建调用若被认定晋升仍为 0，只有随后成功的 `job_output` 计分。旧无生命周期回退仍只是兼容路径，带真实 stderr 的退出零、仅部分回执等原有保守边界没有被包装成已全面支持。

## 4. 反事实、回归与实际插件核对

对旧 R21 冻结源码和最终修复源码，只抽取纯解析函数，在同一进程里喂同一份**实际安装插件生成**的 spill 输出。独立差分脚本退出 0，关键结果为：

| 同一输入 | R21 旧源码 | 修复源码 |
|---|---|---|
| pwsh 120000ms，真实 spill 后的晋升结果 | `false` | `true` |
| bash 缺省 60000ms，省略请求的晋升结果 | `false` | `true` |
| pwsh 不得借用 bash 的 60000ms 默认 | `false` | `false` |
| bash 渲染 60000ms 但耗时不足的伪造 marker | `false` | `false` |
| 旧路径从 spill 后的启动提取 jobId | `null` | 同一 `jobId` |
| 旧路径从 spill 后的 `[status: completed, exit code: 0]` 取终态 | `null` | `succeeded` |

只用临时 SQLite、假模型传输和真实 Folio 元流程的回归（夹具仍不是官方会话）：

- `node --check` 源码与测试退出 0。
- 定向四项顶层用例 **4 通过／0 失败**，stderr 0 字节，退出 0，约 15.2 秒。新增场景位于已有循环中：官方真实缺省形状的 pwsh spill、bash 缺省 60000／120000、后续成功 `job_output` 只计一次、缺少生命周期不能拿被 spill 的晋升记分、旧回退的启动不误计以及被 spill 的终态仍能识别。
- 完整 meta 文件 **62 通过／0 失败／0 取消／0 跳过**，约 56.8 秒，stderr 0 字节，退出 0；八文件全包 **116 通过／0 失败／0 取消／0 跳过**，约 57.0 秒，stderr 0 字节，退出 0。顶层测试计数没变，因新增的是已有循环中的夹具而非新顶层 `test`。
- 在隔离副本中保留最终新测试、只把 runner 换回 R21 冻结旧字节，同一四项定向为 **0 通过／4 失败**、退出 1：后台拒绝用例漏拒 spill 后无生命周期启动；旧回退正例实际 `2/2` 而应为 `2/1`；rc4 正例实际 `2/2` 而应为 `2/1`；rc4 拒绝用例漏拒 spill 后早结算的启动。失败输出只说明被优先断言的方向，不等于每个新增夹具都单独在该次运行里跑到。

**独立只读复审。** 一名干净上下文的复审者没有修改公开文件、没有调用官方模型；其报告（9992 字节，SHA-256 `3150e482ab06a9255325dc51b296a315182721e1fad64e729c9f143b7a2e0343`）确认最终源码与新测试字节未变，检查了所有以输出结尾为锚的协议解析点，认定四处均已覆盖。复审者不只是读说明：它在隔离副本上核验实际 `sdk --dump-config`，并导入安装的 `dsh-spill-policy`、使用真实 `LocalSpillStore.prototype.saveText` 把内容写入自己的审查目录，得到真实绝对路径 locator 与 `Use read with offset/limit, or grep this path to search within it.`，而不是作者的协议形状内存桩。其 68 项差分核对全部通过：真实 spilled 的 pwsh 120000、bash 60000、显式 1000、900000→600000 与极小科学计数法晋升由旧 `false` 变新 `true`；普通大输出不误判，错 `jobId`、错 timeout、少 1ms 仍拒绝；旧回退被 spill 的启动与终态得到恢复，非零、带 sandbox note、running、failed 仍不成功。复审副本的四个定向测试为新版 4／0、旧版 0／4。其整套 meta 副本为 **61 通过／1 失败**，唯一失败是该临时副本未成功启用 NTFS 每目录大小写敏感的前置断言，与计数无关，且同一旧源在该副本也失败；作者在正式工作区路径上的完整 62／116 通过仍是上一节的独立运行记录。复审没有发现新的阻断缺陷，并列出非阻断建议：合成夹具 footer 不是真实本地路径/hint（真实管线已由其另测覆盖），正则比 notice 略宽（强制标准形态需要完整文字假设，仍不能认证原文），以及非默认 spill 配置不在保证内。这些没有包装成已修复的额外能力。

## 5. 仍保留的边界

- **没有生产发生率或团队成效。** 本轮是官方对抗审查、安装包源码核对、实际插件变换和构造回执。它证明旧候选在默认配置有可复现误计、修复覆盖这些形状；不证明用户真实运行已发生多少误计，也没有人工接受、业务质量或长期团队成效。综合报告仍保留“实际时序频率未验证”。
- **文字仍是不可信渲染，不是权威的 resolved timeout。** 本轮未新增官方权威的“这是晋升”类型信号。精确知道真实 `jobId` 并伪装匹配默认值、耗时和完整 footer／marker 的原始输出仍不能由文字认证；非默认 timeout、最大上限、spill 配置、其他平台未枚举的执行器、墙钟大幅回拨仍需另行验证。这里的 60000／120000 只覆盖 rc4 官方缺省，不是任意自定义配置。
- **没有新跑真实长命令或 POSIX E2E。** 本机 Windows 上的实际变换与合成回执不能替代跨平台端到端实测；实际 `job/settled` 先于 `tool/result` 的频率也未测。
- **其余旧边界继承。** `pty-send` 退出零、已观察取消的任务、非 shell／未知 kind、旧回退的保守误拒、PTC 子调用条件性覆盖缺口，以及相对 `read` cwd 和目录检查间竞争等，都不因本轮自动获得支持或消失。
