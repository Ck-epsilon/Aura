# Cardea 组级计时：边界修订与安装版观测（2026-12-25）

## 验证对象

- 工作树源码：`aura-folio/packages/cardea/lib/client.js`，`BUILD = '2026-12-25T21:34'`；同一构建的 README、逻辑测试和 SSR 测试也在本工作树。第五轮审查指出 `21:21` 的重试与未来采样起点缺陷，`21:34` 是包含两项修复的候选。
- 安装副本：只同步本机 Folio 的 `packages/cardea/lib/client.js` 与 README，二者随后与工作树逐文件相同。client 的源文件与安装副本 SHA-256 同为 `7A092EE1E98B43AD0F90502CA9CCBDD78D6B3E118EDC69547C1870BA813AE487`；README 两者同为 `B60545F7F293C7C3D51F4B9744B15E7AF3E963F23F6783E9296B900CCC3A0DF6`。被替换的 `21:21` client SHA-256 为 `376579F7A6B7E6D8BD0AE5791683B6975EC5E313986EB32DCE03EC4CE0E09E7E`、README 为 `858FD4424766F5139D818DB0A5DAE2299BAC18C5D7BFA96F4B5BA7C91D661017`，备份在本机 `.aurafolio/installed-cardea-before-fix-20261225-2134/client.js` 与同目录 `README.md`；更早的备份保留在 `installed-cardea-before-fix-20261225-2121/`、`installed-cardea-before-fix-20261225-2114/`。这些备份不进入仓库。没有停止或重启 Host、没有改用户会话数据。
- 两次旧构建（`21:03`、`21:21`）曾同步后在现有 Folio 窗口重新载入作只读观测；本任务没有手动切会话、滚动、展开或改动正文。同步 `21:34` 后没有再按 F5，因此下面的真实可访问性读数明确属于较早已加载的构建，只证明既有组级计时路径和双态切换，不是两项第五轮修复在新安装版上的实机读数。新文件哈希已相同，下一次正常载入会使用 `21:34`。

## 真实界面观测（较早构建，非 21:34 修复的实机验证）

- `21:03` 版重新载入后的画面中，展开的当前轮仍是每个类别一行一个单槽，位于名称后、序号/次数前。类别含 reasoning 和随后正文/工具输出的 `思考` 组显示 `未记时`；可访问性树给出 `思考 本组运行总时长未记时 #1–#554 ×243`，其值节点的说明是“本组未记录到可用的耗时数据”。它没有组级运行文案或呼吸点，不再显示把整段生成时间算作思考的数字。
- 同一画面中，实际开放的工具组 `wait_agent` 的可访问名是 `wait_agent 本组运行计时 4min37s #548–#556 ×2 ✓1`；相隔约 1.7 秒的两张截图分别为 `4min32s`、`4min34s`。已结束的工具组以“本组运行总时长”冻结：两张截图的 `read` 同为 `2s119ms`、`grep` 同为 `4s248ms`、`glob` 同为 `575ms`，`pwsh` 的累计值为 `10min52s`。同一槽没有同时出现“运行计时”和“运行总时长”两种文案。
- `inherited-history`、`上下文注入`、`上下文压缩` 仍为 `未记时`；可访问名分别说明“本组运行总时长未记时”，没有把事件时间制造成数字或运行计时。
- 当时的 `思考` 条目已混有 reasoning 后的正文/工具输出，所以在这个会话里诚实显示未知；这里没有把旧 `20:54` 版出现过的整段思考数字当作最终观测。纯 reasoning 的运行→落定连续读数、后续输出出现后转为未知，由下面的逻辑与 SSR 断言覆盖；没有在真实会话中人为构造这些过渡，也没有声称人工看到了它们的界面切换。截图、可访问性摘录和早期读数只留在本机 `.aurafolio`，含会话内容，未随仓库提交。
- `21:21` 安装副本载入后的只读可访问性树中，Cardea 共暴露 25 个折叠类别计时控件：`思考`、`上下文注入`、`上下文压缩` 为 `本组运行总时长未记时`；其余 22 个为数值总时长，例如 `read 3s367ms`、`grep 10s804ms`、`read_image 245ms`、`wait_agent 5min35s`。这一画面全部 25 个名称在相隔 1.7 秒的两次读取中字面相同；没有正在运行的行，故这里是已落定值的冻结读数。
- 同一轮 `21:21` 版的一次早期快照确曾读到 `wait_agent 本组运行计时 5min44s`，但窗口随后因外部活动切到了另一会话，无法在相同范围取得配对读数；所以没有把不同会话或不同加载阶段的前后数字当作增长证据。运行计时连续增长的成对截图读数来自上面 `21:03` 的同一实现路径。随后 `21:21` 版的 25→26 个类别采样中，`pwsh` 从数值总时长变为 `未记时`，`cua_run_code` 从 `1s610ms ×4` 变为 `1s660ms ×5 ✓4 ✗1`，并新增 `重试 未记时`。这是真实界面随新记录切换到缺测/重新累计的结果；没有把 preparing 归因于这次采样（展开项不在读数中），preparing 的具体状态由自动断言覆盖。`21:34` 修复后的重试思考与未来采样起点没有在真实会话里人为触发。

## 可重复的自动检查

从仓库的 `aura-folio` 目录（本工作树）运行：

```powershell
node --check packages/cardea/lib/client.js
node scripts/test-cardea.cjs
$env:NODE_PATH = '<main checkout>/aura-folio/folio-desktop/node_modules'
node scripts/test-cardea-rows.cjs
```

`21:34` 候选（含 BUILD 常量、README 修订和新增断言）的检查通过：逻辑输出 `PASS`，SSR 输出 `PASS Cardea rows: ...`，`git diff --check` 也无差异。关键断言是：

- **重试重置后的推理起点**：读取当前安装 DSH 的真实协议源码。`dsh-client-ui-chat/src/client/conversation-nodes/assistant.ts` 的 `resetForRetry` 用 `initialState(turn, step)` 清空 blocks、可见时间等，只保留 `firstTokenTime`，仍为原同 turn/step；`dsh-llm-retry/src/index.ts` 在退避前发同 turn/step 的 `llm/retry`，延迟后才发 `llm/retry-started`，不会重新发 `step/start`。`retry.ts` 的 Chat 投影 `attempts[].time` 是前者（调度时刻），`llm/retry-started` 没有时间字段进入投影。回归用旧 `step.start=1000`、重试调度 `time=1500`、退避 2500ms、新尝试首个可见 `data.time=4000`：运行态 now=4500 的 `timingStartAt=4000`、`live=true`、`known=true`、`elapsedMs=500`、`500ms`，旧实现会错报 `3s500ms`；now=3999 为 live、未记时而不是伪造零。落定 `completedTime=5000` 且仍带旧 `stepStartTime=1000`、`firstTokenTime=1100` 时，只保留排序 `startedAt=1000` 与 `endedAt=5000`，`timingStartAt` 缺省、组 `live=false、known=false、elapsedMs=undefined、text=未记时`，不结算被清空的失败尝试与退避的时长。无重试的原共享起点对照仍为运行 now=4999 `3s499ms`、落定 `3s500ms`；SSR 也断言重试运行 `500ms` 数字态和落定 `unavailable`，普通重试事件行自身仍只有事件时间、`未记时`。
- **未来采样起点不是零**：工具 actual start `time=3000` 在 now=2999 为 `live=true、known=false、elapsedMs=undefined、text=未记时`，now=3000 仍为真实 `0ms`；运行纯思考 start=1500 在 now=1499 同样未知且保留 live。SSR 对工具与思考都得到 `data-timing="unavailable"`、`aria-label="本组运行计时未记时"`、通用成员缺测 `title`，仍保留组 `data-running` 与 `dcg-live-dot`，值槽没有 `0ms`。已落定 `end < start` 继续未知。原因覆盖时钟回拨或旧 `now` 的无效负差值，不用 `Math.max(0, …)` 把它变成一次已测零。
- **思考的结束边界**：纯 reasoning 且全 Step 只有 reasoning blocks 的运行态才可累计；反例 `step.start=1000`、`data.time=2000`、blocks 为 reasoning 加已开始的 text，在 now=60000 不得仍 live、不得显示 `59s000ms`；落定后的 `completedTime=60000` 也不能成为思考总时长。此时 `timingActive/live=false`、`endedAt/durationMs` 缺省，类别为 `unavailable/未记时`。
- **思考的共享起点与缺测**：有 Step location 的有效 `start.time=1500` 且无重试时，运行态 now=4999 为 `3s499ms`、落定为 `3s500ms`，两态 `timingStartAt=1500`。没有共享起点时，运行态只能从 `data.time=2000` 计到当前（now=4999 得 `2s999ms`）；落定即使有更早的 `stepStartTime=1500`、`firstTokenTime=1500`，也直接未知，不从 3 秒跳到 3.5 秒。`firstTokenTime` 的编号回退不进入耗时起点。
- **preparing 是无实测成员**：同一调用 preparing 在 `time=1000`、now=5000 仍标条目 preparing，但 `timingStartAt/since` 缺省，组 `live=false、known=false、elapsedMs=undefined、text=未记时`；SSR 为 `data-timing="unavailable"`、`aria-label="本组运行总时长未记时"`，不含 `0ms`、组 `data-running` 或呼吸点。再加一条已落定 `durationMs=1000` 的兄弟项，仍未知且不输出 `1s000ms` 的部分 total。若兄弟是真已 start 的工具，组为 `live=true、known=false、未记时`，SSR 保留 `data-running`/呼吸点和“运行计时未记时”，`title` 只说明有成员缺测。actual start 在 `time=3000`、now=3000 为 live `0ms`，now=5000 为 `2s000ms`，落定 `callTime=3000 → time=5000` 仍 `2s000ms`；准备时长不计入，也没有先计后减的回退。
- **有效时间域**：非有限、负值和超过 `Date` 可表示范围的有限 epoch 不再进入 `startedAt`、`timingStartAt`、`firstAt`、`lastAt` 或范围 title。新增负数/超域的 settled 工具仍为 `未记时`；运行中 `time=-60000` 在 now=1000 保持 `live=true、known=false、未记时`，不能伪造 `1min01s`。SSR 的 `NaN/Infinity`、`-1000/8640000000000001` 范围均不渲染箭头或 `NaN:NaN:NaN`。
- **未知与实测零**：`callTime=time=5000` 的落定工具和刚 actual start 的工具可为 `0ms`；缺 `callTime`／`time` 的落定结果、preparing、实际运行但无起点的调用、未来采样起点为 `未记时`／`unavailable`。`0ms` 只表示真的测到了零，不用于给 preparing、无效负差值或未知值补零。
- **未知标题归因**：同组一个有实测起点的开放工具加一个缺耗时的已落定成员时，整组仍未知但 `live`；`title` 为“本组正在运行，但有成员缺少可用的耗时数据”，不再声称运行项没记开始时间。不同 aria/视觉/数据状态仍由 SSR 断言。
- 原有格式阶梯（最多两个单位、次单位补零、截断）、单槽位置、三态互斥、条目序号和三种密度渲染回归继续通过；普通事件类别的 live 启发式不参与计时，静态关闭集合不会把无 `endedAt` 的思考当作实时。逻辑检查是真实收集器投影与可控 now 的断言，SSR 是真实 `react-dom/server` 渲染，不是浏览器交互测试。

## 独立复查与剩余边界

- 第一轮独立只读复核指出四类问题：普通类别的“最新行 live”或首末跨度冒充耗时、思考运行/落定起点不同、工具 preparing 计入后回退、缺锚点打印成 `0ms`。这些问题已修订，相关旧断言不再保留；该轮不签收旧版。
- 第二轮独立只读复核指出三项：DSH 的思考条目在正文开始后仍被当 live，并以整个 assistant message 的完成时刻结算；preparing 被标为组级运行却恒为 `0ms`；非有限 `callTime` 污染 `firstAt/lastAt` 与范围标题。这些已分别改为后续输出使思考结束不可测、preparing 不进入组级运行计时、时间锚点校验；该轮不签收旧 `20:54` 产物。
- 第三轮全新只读复核针对 `21:03` 版仍发现 2 个中等、1 个低等： (1) 仅校验 finite，负数或超出 Date 域的有限时间还可生成正常外观的耗时和 `NaN` title； (2) 无共享 `step.start` 时，落定从更早的 `firstTokenTime` 加时，空白 reasoning delta 可使运行 `3s000ms` 在结算变 `3s500ms`； (3) 混合未知运行组的 title 错归因于运行项没记录开始时间。本轮已分别以非负 Date 域、无共享起点则落定未知、通用成员缺测标题修订并补回归；第三轮结果不能当作此候选的通过结果。
- 第四轮全新只读复核针对 `21:14` 版确认其余核心修复未发现新问题，但指出 1 个中等计时语义缺陷：preparing 没有实测区间，却被当作已测累计（单独时是 `known=true, total=0ms`，混入已落定项时只加那些值），把尚未测到的成员排除后冒充总时长；另指出 `reasoningTimingStartOf` 的 JSDoc 仍描述旧 first-token 回退。`21:21` 已把 preparing 成员改成未测并使整组未知（另有实际运行项时可以保持运行视觉；不产生 partial total），补齐单独、混已落定、混实际运行三组回归，并统一注释为共享 Step start。该轮不签收旧 `21:14` 产物。
- 第五轮全新上下文只读复核针对 `21:21` 版不签收：1 个中等问题是模型自动重试 reset 后，推理仍优先使用原先的 `step.start`，把已清空的失败尝试与退避计到新尝试；1 个低等问题是运行态采样 `now` 早于起点时被 `Math.max(0, at - start)` 伪造为已知 `0ms`。`21:34` 已按真实 DSH 投影契约分别改为重试 step 的保守边界和无效负差值未记时，并补了逻辑与 SSR 回归；第五轮结果不签收 `21:21`，也不自动当作 `21:34` 已通过。
- 第六轮由另一名全新上下文、只读、最高推理档的审查者独立验证 `21:34`，**签收 `21:34` 的组级计时交付，不签收更旧构建**。其结论确认：重试 step 不再用旧 `step.start`，运行态只用当前尝试 `data.time`、落定后未记时，且连续加载窗下使 step 重置的 `llm/retry` 与可见 `model-retry` 投影不会漏检；运行采样早于起点时工具与思考的活动分支均已是 `known=false`，仅 `at===start` 才是测得零。该审查另用同一 client 的 VM 探针复现 `now=1000、start=2000 → {live:true,known:false,text:'未记时'}`，复核单一组级槽、三态互斥、两单位格式、三密度、README/证据声明和安装副本哈希，未确认新的中/高严重度或阻断缺陷。此签收是源码、真实 DSH 协议、自动测试与本轮只读探针的结论，不等于 `21:34` 已在真实 Folio 页面重新载入验收。
- 第六轮同时记录一处**非阻断的既有不一致**：`turnTimingOf` 和展开条目的 `ItemRow` 原本仍用 `Math.max(0, …)`，时钟回拨或过期的 `now` 采样窗口下，既有轮次头/条目耗时可能短暂显示 `0ms`，而本任务的组级槽已正确显示运行计时 `未记时`。这是基线已有的条目耗时/轮次头行为，不在本次组级单槽求解范围内；修复会改变本次第六轮已签收的源码与 README 哈希，故没有在签收后扩展修改。该残余不改变组级数值、互斥状态或本次组级交付的签收结论。
- 数值只来自有 DSH 边界的实测：落定工具的 `callTime` → `time`、实际开始后的工具 phase 时间、以及有共享有效 Step start 的纯思考或仅运行态首次可见输出。`completedTime` 是最终 assistant message 时间，不是思考结束事件；DSH 投影没有逐 block 的结束时间。只要思考后有正文、空 text、tool-call（含参数流）、图片或其他块，结束不可测，本实现宁可保留 `未记时` 也不报整段生成时间；纯思考落定值也是步骤边界，不是模型首末 token 的硬件级计时。没有共享 Step start 或已加载的同一 turn/step 重试投影时，纯思考运行时可显示计时，但落定后会变为 `未记时`，因为 DSH 没有 durable 的首次可见输出时间可作同一锚点；重试后的运行时值也只从当前尝试首次可见输出算起，不包含该输出之前或退避阶段，不能当作新尝试完整墙钟。
- 工具的 preparing 只产生参数、还没有可测执行区间；它是未测成员，因此整组显示未知，不能把其他已落定成员的累计当成完整总时长。实际开始后有有效起点才进入运行计时；单独 preparing 不标成运行或 total，与实际运行项同组时保留运行计时未记时的运行视觉。普通上下文/压缩/继承历史/命令等只有事件时间的记录始终未知。并行项按各自实测区间累计，是累计耗时，不是并行墙钟跨度或端到端任务墙钟。
- 这是隔离分支上的源码与已安装副本验证，不是正式发布：未合并 `main`、未推送、未另打标签/安装包。下一次正式打包必须从包含此构建的提交生成，不能用旧的 `21:21`、`21:03`、`20:54` 或更早安装副本代替。
