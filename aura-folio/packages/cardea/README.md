# AuraCardea

把一轮对话里**与回答正文无关的中间态**收成一本可展开的**过程台账**：按类别聚合、统计、计时、给失败原因，同时完整接入 DSH 0.3 的「工作步骤展示」策略。

名字取自罗马的门轴女神 **Cardea**：*cardo* 是铰链、枢轴（英文 "cardinal" 同源），开与合只是同一个铰链的两面。

它只接管 `conversation.chat.node` 的 `turn-process` 一个渲染位，不改 DSH 安装产物。被折叠的行仍然挂在 React 树里，用一张按行 key 作用域的样式表隐藏；过程行和程序子调用没有丢失。

## 四种工作步骤展示模式

Cardea 直接读取 `props.usePresentation`（DSH 0.3.0-rc.1 的节点槽位契约）：

| DSH 模式 | `foldCompletedTurns` | `programCallsOpen` | Cardea 行为 |
|---|---|---|---|
| 简洁 | true | false | 折叠。台账只显示类别名、次数、✓/✗、有时间戳的类别与条目的本轮时间序号 `#`；未记时的条目显示「未记时」；不显示耗时、预览、失败文字、绝对时钟与类别时间范围 |
| 标准 | true | false | 折叠。额外显示类别耗时、失败摘要、条目参数/思考预览和条目耗时；保留时间序号，不显示绝对时钟 |
| 详细 | true | false | 折叠。额外显示绝对时钟、类别起止时间（`stepGrouping: history`）；时间序号仍保留 |
| 完全展开 | false | true | **不折叠**。过程行、嵌套程序调用全部交还 DSH 原生视图；Cardea 只留只读台账头 |

工作步骤模式不决定“哪条隐藏”：折叠态下 Cardea 自己画台账，并把该轮官方过程行/步骤分组藏起来；完全展开时**不发出任何隐藏规则**，官方行和程序调用原样可见。

## 台账头与展开

- 台账头沿用官方状态文案与时长：`已完成，用时 16s` / `处理失败` / `已停止` / `已完成`，并加上 Cardea 的 `· 4 次工具调用`、`✓2`、`✗2`
- 整个轮次的展开状态就是 DSH 自己交给渲染位的 **`turnProcess.open`**。点台账头调用 `turnProcess.setOpen`，所以 DSH 的「回答结束后收起 / 下一次输入后收起」时机完全保留
- 轮次收起时只显示头；展开后显示类别行；点类别行展开该类每次调用
- 展开后、类别行上方提供「全部展开」「全部收起」工具栏（独立 `role="toolbar"`，不在台账头按钮内）：只操作当前打开轮次已有的类别分组。全部展开只记录点击时已经出现的分组，之后 live 新增的类别仍按默认收起；全部收起清空本轮类别展开记忆。没有已展开类别时「全部收起」禁用，全部类别都已展开时「全部展开」禁用；工具栏只改组件内的类别状态，不调用 `turnProcess.setOpen`
- 类别内按每条记录的时间戳从新到旧排列：时间戳最晚的在最上方；超过 25 条先显示时间戳最晚的 25 条，点「展开其余 N 条」再看全部。同一时间戳按收集到的先后排列，新到者在上；未记时的条目列在有时间戳的条目之后。展开着类别时，新到条目按时间戳插到对应位置，不会都顶到最前面；只有时间戳最新的新条目在最上方
- 先后顺序不靠列表位置猜：台账展开后、类别列表上方明确写着「按类型分组 · 组内从上到下按时间：新 → 旧 · # 越小越早（同号时间相同；未记时的不编号）」。`#` 是**按台账时间戳排出的本轮名次**：数字越小时间越早，时间戳相同的条目共用一个号。工具用开始时间（运行中用 DSH 工具 phase 的 `time`，落定用 `callTime`）；推理用 DSH 投影记录的 step/start、首个 token 或运行中首次可见输出的时间边界；上下文、`/goal` 输入、重试和可确认由运行持有的命令用各自的事件时间。没有可用时间锚点的记录不借用邻行、回合开始或完成时刻，显示「未记时」（逐类契约见下方边界）。折叠的类别行显示该组有时间戳成员的最小到最大序号（如 `#3–#9`），展开后的每个有时间戳条目显示自己的 `#`，所以即使类别被拆开，也能用编号比较穿插关系。简洁、标准和详细的折叠台账都保留这两级序号；绝对时钟仍只在详细模式出现。同组按时间戳从新到旧渲染，25 条上限也保留时间戳最晚的 25 条
- Cardea 没有独立的折叠开关：是否折叠只由官方 `usePresentation` 策略决定。官方策略让位（完全展开，即 `foldCompletedTurns` 非 true 或 `programCallsOpen` 为 true）时不折叠，过程行保持可见，台账头仍保留为只读摘要；这避免了旧实现“关闭后头部消失”的回归
- 完全展开模式同理：Cardea 不输出隐藏规则、不渲染 Cardea 类别台账或批量工具栏；它通过 `turnProcess.setOpen(true)` 让官方轮次保持展开，行内容和后续展开状态仍由 DSH 自己管理

## 自有的价值

- **按类聚合**：同名工具聚成一行（`×N`）；思考、上下文注入、重试各自一类
- **程序调用不漏**：递归走 `ToolCallBlock.subCalls`。根调用和每个子调用都会进入对应工具类别并计入统计；条目上的 `↳N` 表示包含 N 个子调用。完全展开模式下则原样交还 DSH 的程序调用树
- **失败聚合**：类别行汇总该类全部失败原因——全相同时写 `exit 1`；混合时写 `exit 1×6, +1 种`（最多的那个 + 种类数），悬停 title 给出完整分解
- **退出码**：非零的 shell 结果（结果数据里的 `[exit code: N]` / `[killed by signal: X]`）计入 ✗，并在条目上直接标 `exit 2` / `signal SIGKILL`；`[exit code: null]` 等无数字标记按未知处理，不冒充成功
- **统计**：类别 `✓/✗`、`Σ` 耗时、台账头全轮汇总；`Σ` 是类别内调用耗时之和，不是并行墙钟时间
- **时序**：按台账时间戳为本轮编号，组内较晚的在前；详细模式另在条目右侧显示本地时钟、类别 `Σ` 悬停显示该类的起止时间
- **操作**：条目展开完整参数与输出（超 4000 字符截断）；图片出缩略图，双击放大，`Esc` 或点空白关闭
- **运行中**：一个轻量呼吸点 + 实时时长。live 时只保留 1 秒定时器，不再使用 60 Hz `requestAnimationFrame`、逐字符“琴键”或按已运行时长递增的三档高亮

## 字体、动效、主题

- 正文/类别/元数据使用宿主字体与字号令牌；时长、时钟、次数、序号使用 `--ds-font-family-code` 与 tabular-nums
- 颜色全部走 `--dsw-alias-*`；没有自定义字体族、没有写死的品牌色（仅图片阴影为固定值）
- 动效只有 Chevron 旋转与运行中指示点（`.dcg-live-dot`、运行态的 `.dcg-item-mark`）的呼吸，没有正文淡入；同时遵守 `prefers-reduced-motion` 和 AuraFolio 的「动效」开关
- 页面级样式仍按需挂载；空闲轮次没有 Cardea 定时器（见下方测试命令与证据）

## 安装

Cardea 随 AuraFolio 安装，不再单独发布到 DSH 插件市场。开发环境的挂载属于 `@aurafolio/bundle`；手工命令见仓库根 `README.md`：

```powershell
dsh plugin --profile web add <core> <rail> <tools> <theme> <settings> <cardea> <loop> <handoff> <terminologize> <bundle>
```

兼容区间为 `engines.dsh: ">=0.3.0-rc.1 <0.4.0"`。

## 依赖的契约（改版时先看这里）

| 契约 | 用途 | 缺失后果 |
|---|---|---|
| `usePresentation` | 四种工作步骤模式、折叠开关、`programCallsOpen` | 无法按模式收敛；Cardea 退回 detailed 默认 |
| `turnProcess.open` / `setOpen` | 轮次台账的展开状态 | 台账展开与 DSH 收起时机脱节 |
| `conversation.chat.node`（keyed `turn-process`, `priority: -1`） | 替换官方轮次头 | 不显示台账；0.3.0 官方也在 priority 0 注册 |
| `data-chat-anchor-key` | 隐藏折叠行 | 折叠失效，官方行全露 |
| `data-chat-turn`、`data-step-process`、`data-chat-group-key` | 折叠态下隐藏官方过程分组，避免重复组头 | 完全展开/下一轮输入收起时会出现官方组头重复 |
| `data-chat-flow-kind="turn-process"` | 让被官方 seat 隐藏的轮次头重新显示 | 收起时没有台账头 |
| `ToolCallBlock.subCalls` | 程序子调用递归 | 统计漏子调用；条目没有 `↳N` 标记 |
| shell 输出的 `[exit code: N]` / `[killed by signal: X]` | 失败判定与退出码显示 | 失败命令被算成成功 |
| 图片附件 `loadImage` / `loadImage.peek` | 缩略图与预览 | 图片条目显示加载占位 |

## 测试

```powershell
node scripts/test-cardea.cjs
node scripts/test-cardea-rows.cjs
```

`test-cardea.cjs` 在 VM 中加载浏览器工厂，用桩 React 执行纯逻辑：

- `collectProcess`：嵌套 `subCalls` 的类别、深度、递归统计、子代理计数、隐藏行只包含顶层节点；次序在整棵树收集完后按时间戳分配，较早的父调用稍晚新增子调用时，不会用更小的编号把它排到已开始更晚的兄弟之前；覆盖真实的运行中工具 phase 形态、落定后只有完成时刻的结果、DSH assistant-step 的 `finalNode.timing`（包括 step/start 缺失时回退 firstToken 与并行调用后的推理）、运行中推理、重试嵌套时间、`/goal` 命令输入与通用命令行的同刻编号、运行中及已落定手工压缩、仅剩 checkpoint 时 DSH 合成的压缩命令、done-only 命令、自动压缩与无时间的工作流
- `__cardeaPresentation`：简洁/标准/详细/完全展开四模式的折叠与密度决策；官方 `foldCompletedTurns` / `programCallsOpen` 的让位，已移除的 `cardeaFold` 入参会被忽略
- `__cardeaCategoryExpansion`：单个类别切换、全部展开/全部收起、全部展开后新到类别默认收起、按当前分组计算禁用态，以及跨轮次状态隔离
- 展开顺序：按时间戳从新到旧取前 25／全部，不受存储位置或收集顺序影响；相同时间戳共用一个 `#`，同一时刻按到达先后；缺时间戳的行不编号并排在有时刻的行后面；类别范围取组内最小和最大序号；简洁、标准、详细保留序号的密度决策，时钟只在详细出现。包含并行父调用新增子调用的真实收集回归

`test-cardea-rows.cjs` 用真实 `react` / `react-dom/server` 做静态渲染与元素树检查：

- `ItemRow`／`CategoryBody`：无详情的行不是可聚焦按钮，可展开行仍是键盘可用的按钮；简洁隐藏耗时但保留序号，未记时的行明确显示占位文字而不是假编号；按时间戳渲染的行较晚的在前，时钟只在显式开启时出现
- `TurnStatusView`：展开台账有且只有一条排序说明、位于工具栏与类别列表之间而不是按钮内部；折叠的类别也显示序号范围；简洁/标准/详细经真实渲染器都保留条目序号，耗时和时钟按模式显隐；关闭台账、无分组或完全展开让位时不显示说明
- `CategoryToolbar` / `TurnStatusView`：工具栏只在轮次打开且有类别、且 Cardea 接管台账时渲染；它是台账头按钮的兄弟节点而不是嵌套控件；`role="toolbar"`、按钮 `type="button"`、可访问名称、禁用态随当前分组状态变化，点击与键盘事件不向父级冒泡；样式颜色/焦点环使用宿主主题令牌

以上是 VM 纯逻辑与静态渲染/处理函数断言，不是真实浏览器交互。仓库保留的 2026-12-15 浏览器证据（`docs/evidence/2026-12-15-cardea-v2.md`）对应旧 build，且其中的 `cardeaFold` 开关已不在当前代码中；本轮没有做真实页面点击、主题皮肤或键盘焦点的浏览器回归。

## 已知边界

- 折叠状态：整个轮次用 DSH 的 `turnProcess.open`，类别内展开是组件内存；切走会话再回来，类别内展开会收起
- 折叠态下类别内隐藏的是官方行，浏览器 Ctrl+F 搜不到；这是叠层折叠的取舍
- `Σ` 是类别内调用耗时之和，不用于并行墙钟时间
- `#` 是按台账中每项可用的时间锚点（内部字段 `startedAt`）排出的**时间名次**，不是时间戳本身；相同数值共用一个 `#`。时间取自 DSH 0.3.0 的投影字段，按类别区分，不用遍历顺序，也不从相邻记录或回合开始推断。
- **工具**：落定用 `callTime`（开始）；尚无 `callTime` 的运行中工具用工具 phase 的 `time`（该阶段开始）。已完成但 `callTime` 为空的结果、`callTime: null` 不拿完成 `time` 当开始。
- **推理**：已落定或中断的 assistant-step 优先用 `finalNode.timing.stepStartTime`（DSH `step/start` 边界）；它因事件窗口缺失而为空时，退回 `timing.firstTokenTime`（记录的首个可见输出边界）。运行中的投影没有 `finalNode.timing` 时用其 `data.time`，DSH 定义为首次可见输出时刻，不是完成时刻。已落定的 `data.time` 是落定时间，不用于起点。`stepStartTime` 是整个 step 的开始边界，可能早于思考首 token；`firstTokenTime` 也可能来自同一 step 的其他首个输出，它们都不是模型思考首 token 的硬件级精确时间。没有任何可用 timing 的文本行保持「未记时」。
- **其他过程记录**：上下文注入、回合触发，以及 `/goal` 的独立 `command-input` 行，取自身的 `data.time`；后者由 DSH 从同一 `command/run` 事件复制，和通用 `goal` 命令行的运行时间同值、共用 `#`。重试链取 `attempts` 中首条有时间的重试记录（缺失时回退 `current.time`），不把 `data.time` 当通用字段。手工压缩只有在 `data.command.outcome === null` 且它不是 checkpoint 合成回退命令时，才取仍由 run 持有的 `command.time`；DSH 在 `command/run` 与 `command/done` 均不在窗口、但保留带 `sourceCommandId` 的 checkpoint 时，会合成一个 `outcome: null`、`seq` 与 `time` 都复制自该 checkpoint 的 `compact` 命令，Cardea 按这两个字段识别该回退形态并保持「未记时」。真实观察到的 run 有自己的更早 `seq`，即使它的 checkpoint 已落盘或二者恰好同一毫秒，也仍使用自己的 `command.time`。已完成命令的 `outcome` 非空，其 `time` 可能是之前 run 的时间，也可能只是 `command/done` 的完成时间；投影不能区分二者，故不编号。自动压缩的 `time` 是 checkpoint 落盘时间，手工压缩完成后的 `compaction.time` 也是落盘时间，均不冒充开始；`workflow-run` 的 Chat 数据没有时间，也不编号。
- **未记时与动态变化**：上述没有可用锚点的记录不参与编号、排在有时刻的记录后面并显示「未记时」；类别范围只汇总已编号成员。序号只说明这些锚点的先后，不说明结束先后、耗时或并行区间；详细模式的时钟只到秒，悬停统一标为「台账时间」。live 时运行中工具的 phase `time`、运行中推理的首次可见输出时间是暂定锚点，落定可能分别换成 `callTime`／step timing；补入更早记录也会重排当前 `#`，不要把它当稳定 ID
- 折叠态的类别条目会把程序子调用按工具名拆到类别里（不是嵌套视图）；需要看原嵌套树时切到「完全展开」
- 子智能体的内部步骤不在父会话里（设计如此），父会话只计 `subagent ×N` 与条目
- 官方过程分组的隐藏依赖 `data-chat-turn` / `data-step-process` / `data-chat-group-key`；DSH 升级若改这几个属性，先跑 `scripts/test-cardea.cjs` 并检查台账

## License

MIT
