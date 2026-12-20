# 第 21 轮：官方复审返回与 rc4 结构化作业判定

2026-12-20。本轮先让一个隔离的 Folio home 用公开 `inquiry` 入口运行第 20 轮冻结源码，取得真实官方角色报告；随后离线核对报告主张、rc4 协议与本仓 `observeToolWork`，修改候选实现。**官方报告审的是第 20 轮旧实现。新实现没有另跑官方模型，也还没有用户团队或长期成效验收。**

> **后续修正（第 22 轮）：**本文是第 21 轮交付时的记录，其中“默认配置范围内无剩余实质阻断”的结论已被推翻。另一个隔离的官方对抗复审在本文最终快照上确认两处默认配置假阳性：省略 timeout 的 POSIX bash 缺省是 60000ms 而非本文假设的 120000ms；默认 spill-policy 的标准 notice 位于晋升 marker 之后，使末尾锚定正则漏认晋升。当前实现、修复后的字节和证据见[第 22 轮默认配置复审与修正](2026-12-20-folio-rc4-promoted-default-recheck.md)。以下旧数字与结论保留作当时记录，不代表当前最终状态。

## 1. 真实官方运行返回了什么

运行使用新 home／profile／workspace，不改旧 home、live Host 或旧账本。第 20 轮源码的 SHA-256 是 `3e4bda95e094a8729913af9f26fa5668c9b518037e40564c66870b8b66bf232b`（76924 字节）。

- 第一次 `inquiry run --timeout-ms 300000` 在等待预算内没拿到最终报告：官方 producer 的首次尝试为 `run_not_returned`，外层在约 297.2 秒后记 `unknown`。它留下 418 条回执、87 次工具调用，但没有报告可登记，也没有启动核验或综合。这是运行未在预算内返回，**不是闸门误拒的实证**。
- 随后按公开命令对原周期执行 `inquiry retry ... --timeout-ms 900000 --json`，返回退出码 0。最终 mission `mis_bf00a50d-6b0e-4e6f-88db-a7afbec6b719`、cycle `cyc_346dee1b-9ad5-4446-a71b-864a0275e294` 为 `awaiting_human`；mission 仍 `undecided`，`decision` 为空，没有人的决定或验收。
- 最终保留一次被替代的 producer 尝试及四次已返回角色报告。账本完整性为 `ok`，17 个事件，head hash `7a6eb16c7a7ca5a6223f7c6b5023afce0fcc535cd72162a81f89ebd943c61e58`。报告的当前文件摘要、受管来源快照与另存的留存副本分别经 `inquiryArtifacts`、`inquirySources`、`inquiryRetainedFiles` 重算：10、1、10 项全部 `unchanged`。

| 已返回角色（producer 为第 2 次尝试） | 官方回执条数 | 规范化报告 SHA-256／字节 |
|---|---:|---|
| framework | 20 | `430fa4387d338b965b2c342a4a8f9e764862b9fe400e7e89ae7839fd4627cae1`／6546 |
| producer | 462 | `6ca5a055e27bbc45e1a1287fadbdc921acb96fbf9dd3dafffb5f6e7e3f24b3c4`／5454 |
| verifier | 168 | `6faacd1064321f539fb0bd253e6a4795bfbfce52d7352e3a13a6fa27218ea68c`／6042 |
| synthesizer | 20 | `7d2eff13826c9c179a7b85dd1628f8f29ef9dce6d357a84611c3047a78130506`／5067 |

角色报告是**有来源的审计主张**，不是自动真理。本轮另读了本机 rc4 的渲染、tool batch、jobs 与 shell 源码，并直接查看保存的四组只读捕获回执。官方 verifier 只对部分合成复现作出确认，综合报告也保留了分歧；因此下文把代码可复现的差异与本轮真实运行里已经发生的影响分开。

## 2. 三处行为差异

### 2.1 模型可见文字不是类型化的退出结果

rc4 把 stdout、真实 stderr、命令退出标记和终态注记混在同一段未转义文本里。有意的 `Write-Output "[exit code: 1]"` 与真实失败可以长得一样；真实 PowerShell warning 也可使退出零的结果含 `[stderr]`。第 20 轮文字启发式因此可能：

1. 拒绝一次已由 rc4 结构化结算为 `completed, exit code: 0`、但正文打印了失败样例文字的命令；
2. 把退出零但带真实 stderr 的提醒当作失败；
3. 对前台晋升的后台启动，文字与任务生命周期没有一致的单一含义。

保存的上一轮 producer 报告在 R20 下为 `observedCalls:109, successfulCalls:106, commandExitFailures:2, commandStderrResults:3`。逐条核对是 26 次前台 `pwsh`，其中两次真实 `exit code: 1`，另一次退出零但输出含找不到路径的 PowerShell warning。新规则保留两次非零失败，接受那一次官方终态为零的结果：`109/107`，`commandExitFailures` 仍 2，`commandStderrResults` 不再报 3。**这是对“官方命令终态是否成功”的统计变化，不表示 warning 无害、内容完整或业务结论正确。**

### 2.2 非 shell 后台启动曾被算成成功

第 20 轮只对 `pwsh`／`bash` 应用后台文字规则，其它工具只要官方结果 `isError:false` 就可能得分。合成 rc4 形状中，`workflow` 的后台启动回执没有 shell 退出码，却被计为成功；这与“启动不是完成”的原有闸门语义不一致。本轮修改前，含启动及后续终态读取的 workflow 夹具在旧版只得到一次成功，且它来自启动。

### 2.3 `workflow` 的终态被误塞进 shell 退出码格式

rc4 `workflow` 的 `job/settled` 可以是 `status: completed, detail: 0 agents`；成功终态的 `job_output` 也报告 `[status: completed, 0 agents]`。第 20 轮只认 `exit code: 0`，故把真实终态读取判失败，反而把先前的启动算成功。合成夹具有两个终态读取时，旧版得 1 次成功（启动），新版得 2 次（两个读取），启动为 0。

**真实运行边界：**本轮最终捕获的作业事件全部是 `kind: pwsh`；实际返回的角色没有调用 `workflow`／`terminal_send`，也未出现下述 promoted 竞态。后两类由 rc4 精确源码和合成回执验证，不能写成生产运行中已发生的误判。报告还提出相对 `read` 的工作目录依据和受管目录检查／创建间的并发疑点；本轮没有修改这两处，也没有把它们写成已证实缺陷。

## 3. 本轮最终规则

修改集中在 [meta-runner.js 的 `observeToolWork`](../../folio/src/meta-runner.js)及其回归测试。最终冻结版本的 SHA-256：

- `aura-folio/folio/src/meta-runner.js`：`6e34cc680c546a428d618c68033dad8c38addb507b66a1c1ff49abc283da3bd3`，83498 字节。
- `aura-folio/folio/test/meta.test.mjs`：`1a115c1f86fe8a1add51066705cc76580a4f6daddbc33fa8faf83a853ad8a523`，180528 字节。

1. **先读结构，再决定。** 扫描全部回执，按 `jobId` 索引 `job/registered` 与 `job/settled` 的类型、注册／结算序号、状态、详情和时间，再由 `toolCall.callId` 找到创建该任务的调用。非 `null` 且在本次运行的已收调用回执中不重复的调用 ID 与同 ID `tool/result` 仍是必要条件（原文误写“非空”；第 24 轮复核按实现纠正，不要求非空字符串）；结构化信息不会把没有结果的调用变成功。
2. **已结算的前台 shell 以 job 终态为准。** 对 `pwsh`／`bash`，只有 `status: completed` 且 `detail` 精确为 `exit code: 0` 才算成功；非零是命令退出失败、不是成功；其它状态、详情或非 shell／未知 kind 均保守拒绝。采用结构路径时，不再从渲染正文添加 `commandStderrResults`、`shellFailureMarkerResults` 或 `backgroundJobFailureResults`；退出零伴随真实 stderr 也是成功终态。`workflow` 的 `completed` 计成功。`pty-send` 等终态保守不计，见边界。
3. **启动、晋升和终态读取分开。** 任意工具入参显式 `run_in_background:true`、`job_list`、`job_kill` 本身均不计成功。创建调用在结果前只有注册、尚无结算，不计成功；之后才结算也不回溯抬高启动。`job_output` 必须指向已知结构化任务，且该任务的 `settled` 早于这次读取，才采用同一结构终态。对结构化作业，渲染出来的假 `[status: completed, exit code: 0]` 不能把实际非零洗白，真实 `[stderr]` 也不能把实际退出零再扣掉。列表、启动和完成通知本身都不贡献成功。
4. **取消过的尝试不计成功。** 实际观察到 `job_kill` 请求取消该结构化任务后，即使进程抢在终止生效前完成并结算为零，也不计成功。这是有意比“最后结算就是一切”更窄的策略；测试固定该行为。
5. **promoted 竞态必须另看创建结果。** rc4 的 `registry.wait` 观察到仍运行时返回 `kind:'promoted'`，但进程可能在那个观察之后、批量提交 `tool/result` 之前结算。于是合法的回执顺序可以是 `tool/call → job/registered → job/settled(completed, exit code: 0) → tool/result("[still running after …; moved to background job …]")`。这种创建调用仍是启动，不能因早到结算得分；随后真正成功的 `job_output` 可计一次。

   最终实现针对默认 rc4 local shell 配置做保守的时序核对：取入参 `timeoutMs`（缺省 120000ms），按 rc4 local 的默认上限截为至多 600000ms；仅当结果末尾的晋升后缀指向同一 `jobId`、渲染出的数值（含小数／科学计数法）等于该有效值，且 `finishedAt - startedAt + 1 >= timeout` 时，才把这个已经结算的 shell 创建调用按晋升启动排除。这个 `+1` 容忍毫秒整数舍入。它能识别入参 900000 被实际截为 600000 的晋升，也能识别很小的科学计数法 timeout。**这不是纯结构判定：**它依赖 rc4 local 的默认配置、渲染格式和墙钟。没有另跑非默认配置或时钟回拨实验。**第 22 轮后续更正：**POSIX bash 的官方缺省是 60000ms；标准 spill notice 位于 marker 后也会破坏这里的“末尾”假设。两项均见上方链接。
6. **旧回退保留但缩小。** 没有完整、唯一匹配的结构化生命周期时才走第 20 轮文字启发式。它是旧／不完整回执的兼容边界，不能称所有字面标记解析均已删除。`readProducerReport` 的成功读取与真实路径匹配规则不变。

## 4. 保存回执的只读反事实

用当前观察函数在内存中读取四组已保存的官方回执，不打开 Folio 数据库、不改 home／账本、不重发模型。旧规则若与 R20 不同，来自同一回执上的第 20 轮函数；新规则结果如下：

| 捕获 | 观测调用 | 第 20 轮成功数 | 最终规则成功数 | 其他诊断变化 |
|---|---:|---:|---:|---|
| 首次 producer（未返回最终报告） | 87 | 82 | 83 | `commandExitFailures` 2→1；`commandStderrResults` 0→0 |
| 重试 producer | 109 | 106 | 107 | `commandExitFailures` 2→2；`commandStderrResults` 3→0 |
| verifier | 42 | 42 | 42 | 无 |
| synthesizer | 0 | 0 | 0 | 无 |

四组均无重复调用 ID，每个真实 `tool/call` 都有对应 `tool/result`。首次 producer 的 40 个注册任务中 39 个结算，唯一尚未结算的晋升待读没有被计成功。这里是对旧字节的重新评估；真实账本里报告保存的仍是 R20 当时的 `toolWork`，没有回写或迁移。真实样本证明的是 shell 改善，不覆盖 workflow、terminal、promoted 早结算或取消竞态的新测试语义。

## 5. 回归、反事实与独立复审

最终测试文件下：

- Node 24.22.3 `node --check` 源码和测试均退出 0。
- 定向 `node --test --test-name-pattern='rc4 structured job receipts' aura-folio/folio/test/meta.test.mjs`：**2 项通过／0 失败**，4425.6655ms。两条顶层用例把 13 个 rc4 形状夹具逐一经真实 Folio 元流程、假模型传输、临时 SQLite 与账本检查运行；正例需要到 `awaiting_human` 且产物计数精确匹配，负例需要因 `ROLE_DID_NOT_USE_TOOLS` 被拒、停止后续角色并保有完整账本。夹具是假传输，不是假称的模型运行。
- 完整 meta 文件：**62 项通过／0 失败／0 取消／0 跳过**，51217.5848ms，stdout／stderr 保存且 stderr 为 0 字节、退出 0。
- 八文件全包：**116 项通过／0 失败／0 取消／0 跳过**，51996.4028ms，stderr 0 字节、退出 0。

新增测试覆盖：前台干净退出但正文含字面失败标记（包括一个看起来真实的 promoted 尾缀）；正文无失败词但结构非零；workflow 启动不计、completed 终态可计、failed 不计；实际非零加伪造零终态；实际零带真实 stderr；取消竞态；`pty-send` 非零及退出零保守拒绝；promoted 已结算早于创建结果时单调用为零、追加成功终态读取时只有读取得分；以及被上限截断和科学计数法 timeout 的 promoted 边界。早期版本的聚合期望曾让旧实现因“错算启动、误拒两次读取”碰巧得到同一总数，后来把成功终态读取加到两次并用 `3/2`、`2/1` 等组合核对谁在贡献成功。

**旧实现反事实：**在内部隔离副本中保留当前最终测试，只把副本 runner 换回第 20 轮原件（SHA-256 `3e4bda…232b`）。同一定向命令为 **0 通过／2 失败**，退出 1，966.0446ms：正例报 `INQUIRY_REPORT_REJECTED`／`ROLE_DID_NOT_USE_TOOLS`，负例缺少预期拒绝。该结果只证明最终两项顶层回归在旧 runner 上失败，不等于每个夹具都在旧版失败；取消竞态等有意的等值约束也不能当作旧版反例。

**独立复审不是作者自评分。**干净上下文、只读的独立复审者没有修改候选文件、没有访 live／发模型。第一轮对较早冻结版指出一项作者漏掉的**新增假阳性**：晋升创建结果在结算之后提交时，新规则会仅凭早到结算计成功。修复后复审又实际证明，显式 `timeoutMs:900000` 会被默认上限截为 600000、极小 timeout 会渲染成科学计数法，当时按原始入参严格匹配仍错过这两种合法形状。作者改成默认有效值截断、数值格式与毫秒舍入规则，并把两种情况加入负例。复审者核对最终源码／测试 SHA 和字节数，重跑当前定向两项通过；其 VM 最终探针得到普通 900000／600001、默认、1000、小数及科学计数法 promoted 创建调用成功 0，追加终态读取后为 `2/1`。其最终结论是：在默认 rc4 local 配置下未再找到实质阻断，可带边界交付；完整 62／116 套件由作者重跑，不是复审者运行。

## 6. 保留的边界

- **没有新官方 E2E 或团队成效。** 新规则在最终源码下只经过假传输、精确 rc4 源码对照与旧捕获离线回放。原真实运行仍停在 `awaiting_human`，不因本修复变成验收决定，也不证明真实模型使用了更多正确工作或团队产出改善。
- **默认 shell 配置假设（已被第 22 轮修正）。** promoted 时序判别当时固定 rc4 local 缺省 120000ms／上限 600000ms及该渲染格式；本仓没有发现覆盖。若部署改写默认或上限，或墙钟大幅回拨，该判别可能失配并重新漏掉晋升启动。要消除这一假设需实际 resolved timeout／权威非文本结果，本轮没有拿到也没有伪造。后续官方复审确认 POSIX bash 的实际缺省是 60000ms，默认 spill-policy 还会在 marker 后追加 notice；两项均已在第 22 轮修正，见上方链接。
- **字面文本仍有理论误拒。** 普通前台命令若事先知道真实随机 `jobId`、在主机的 stdout 末尾打印与当前有效 timeout 相符的晋升文案，并运行到接近或超过该 timeout，可能被当成晋升而不计。复审实测 short elapsed 的伪造仍成功，匹配且到时限的伪造被保守排除。这是语义收窄，不是已观察到的主路径。
- **`pty-send` 的正常退出零仍被保守拒绝。** `session exited: 0` 是 rc4 合法终态，但只说明终端会话结束，不单独证明本次发送完成了预期工作。旧版那一次成功实际来自启动；新版有意不再计它，也没有新增对 terminal 成功的支持。若目标是统计所有真实完成的工作，这是已知漏计；作为安全优先闸门，它是明示取舍。
- **PTC 子调用未覆盖。** `jobsByCall` 只关联 `toolCall.callId`。启用 PTC 覆盖时，子调用的 ID 与顶层 `run_code` 不同，后台子作业不能借本规则扣掉顶层调用；默认 sdk profile 使用原生工具、PTC 默认关闭，真实捕获也未启用，故列为条件性缺口，不称为默认路径已实证绕过。取消竞态拒绝与旧回执 fallback 同样是明确边界；未知非 shell kind 现已收紧拒绝。
- **其余旧边界未扩大。** 相对 `read` 的会话 cwd 与配置 workspace 可能不同、核验指定目录检查与创建间并发等疑点没有在本轮修改；也不证明完整读取、内容真实、覆盖率或长期目标完成。
