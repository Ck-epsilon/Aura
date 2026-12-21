# AuraCardea

把一轮对话里**与回答正文无关的中间态**收成一本可展开的**过程台账**：按类别聚合、统计、计时、给失败原因，同时完整接入 DSH 0.3 的「工作步骤展示」策略。

名字取自罗马的门轴女神 **Cardea**：*cardo* 是铰链、枢轴（英文 "cardinal" 同源），开与合只是同一个铰链的两面。

它只接管 `conversation.chat.node` 的 `turn-process` 一个渲染位，不改 DSH 安装产物。被折叠的行仍然挂在 React 树里，用一张按行 key 作用域的样式表隐藏；过程行和程序子调用没有丢失。

## 四种工作步骤展示模式

Cardea 直接读取 `props.usePresentation`（DSH 0.3.0-rc.1 的节点槽位契约）：

| DSH 模式 | `foldCompletedTurns` | `programCallsOpen` | Cardea 行为 |
|---|---|---|---|
| 简洁 | true | false | 折叠。台账只显示类别名、次数、✓/✗；不显示耗时、预览、失败文字、绝对时钟与序号 |
| 标准 | true | false | 折叠。额外显示类别耗时、失败摘要、条目参数/思考预览和条目耗时 |
| 详细 | true | false | 折叠。额外显示绝对时钟、`#` 序号、类别起止时间（`stepGrouping: history`） |
| 完全展开 | false | true | **不折叠**。过程行、嵌套程序调用全部交还 DSH 原生视图；Cardea 只留只读台账头 |

工作步骤模式不决定“哪条隐藏”：折叠态下 Cardea 自己画台账，并把该轮官方过程行/步骤分组藏起来；完全展开时**不发出任何隐藏规则**，官方行和程序调用原样可见。

## 台账头与展开

- 台账头沿用官方状态文案与时长：`已完成，用时 16s` / `处理失败` / `已停止` / `已完成`，并加上 Cardea 的 `· 4 次工具调用`、`✓2`、`✗2`
- 整个轮次的展开状态就是 DSH 自己交给渲染位的 **`turnProcess.open`**。点台账头调用 `turnProcess.setOpen`，所以 DSH 的「回答结束后收起 / 下一次输入后收起」时机完全保留
- 轮次收起时只显示头；展开后显示类别行；点类别行展开该类每次调用
- 类别内默认按时间倒序：最新一次调用在最上方；超过 25 条先显示最新的 25 条，点「展开更早的 N 条」再看全部。展开着类别时，新到条目会直接出现在顶部，不会被较早的记录挤到页面下方
- `cardeaFold` 关闭时不再折叠（过程行保持可见），但台账头仍保留为只读摘要；这避免了旧实现“关闭后头部消失”的回归
- 完全展开模式同理：Cardea 不接管过程行，也不替 DSH 决定展开/收起

## 自有的价值

- **按类聚合**：同名工具聚成一行（`×N`）；思考、上下文注入、重试各自一类
- **程序调用不漏**：递归走 `ToolCallBlock.subCalls`。根调用和每个子调用都会进入对应工具类别并计入统计；条目上的 `↳N` 表示包含 N 个子调用。完全展开模式下则原样交还 DSH 的程序调用树
- **失败聚合**：类别行汇总该类全部失败原因——全相同时写 `exit 1`；混合时写 `exit 1×6, +1 种`（最多的那个 + 种类数），悬停 title 给出完整分解
- **退出码**：非零的 shell 结果（结果数据里的 `[exit code: N]` / `[killed by signal: X]`）计入 ✗，并在条目上直接标 `exit 2` / `signal SIGKILL`；`[exit code: null]` 等无数字标记按未知处理，不冒充成功
- **统计**：类别 `✓/✗`、`Σ` 耗时、台账头全轮汇总；`Σ` 是类别内调用耗时之和，不是并行墙钟时间
- **时序**：条目左侧本地时钟、右侧耗时；类别 `Σ` 悬停显示该类的起止时间
- **操作**：条目展开完整参数与输出（超 4000 字符截断）；图片出缩略图，双击放大，`Esc` 或点空白关闭
- **运行中**：一个轻量呼吸点 + 实时时长。live 时只保留 1 秒定时器，不再使用 60 Hz `requestAnimationFrame`、逐字符“琴键”或按已运行时长递增的三档高亮

## 字体、动效、主题

- 正文/类别/元数据使用宿主字体与字号令牌；时长、时钟、次数、序号使用 `--ds-font-family-code` 与 tabular-nums
- 颜色全部走 `--dsw-alias-*`；没有自定义字体族、没有写死的品牌色（仅图片阴影为固定值）
- 动效只有 Chevron 旋转、运行点呼吸与正文淡入；同时遵守 `prefers-reduced-motion` 和 AuraFolio 的「动效」开关
- 页面级样式仍按需挂载；空闲轮次没有 Cardea 定时器（见下方测试命令与证据）

## 安装

Cardea 随 AuraFolio 安装，不再单独发布到 DSH 插件市场。开发环境的挂载属于 `@aurafolio/bundle`；手工命令见仓库根 `README.md`：

```powershell
dsh plugin --profile web add <core> <rail> <tools> <theme> <settings> <cardea> <loop> <memory> <bundle>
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
```

测试在 VM 中加载浏览器工厂，用桩 React 执行纯逻辑：

- `collectProcess`：嵌套 `subCalls` 的类别、深度、递归统计、子代理计数、隐藏行只包含顶层节点
- `__cardeaPresentation`：简洁/标准/详细/完全展开四模式的折叠与密度决策；`cardeaFold` 关闭和 `programCallsOpen` 时的让位

浏览器端验证覆盖了在隔离 DSH 0.3.0-rc.1 home 中切换四种模式、`cardeaFold` 开关（无需刷新）、点击台账头展开/收起、按类别展开，并核对官方过程组隐藏与完全展开模式下不隐藏；同时测量到空闲轮次从基线 151 次/2.5s 的 rAF 调度降为 0。该测试会话没有真实程序调用，因此程序调用只验证了「完全展开交还官方视图」和纯逻辑递归路径，尚未在浏览器里对真实 `run_code` 会话做程序树的视觉回归。

## 已知边界

- 折叠状态：整个轮次用 DSH 的 `turnProcess.open`，类别内展开是组件内存；切走会话再回来，类别内展开会收起
- 折叠态下类别内隐藏的是官方行，浏览器 Ctrl+F 搜不到；这是叠层折叠的取舍
- `Σ` 是类别内调用耗时之和，不用于并行墙钟时间
- 折叠态的类别条目会把程序子调用按工具名拆到类别里（不是嵌套视图）；需要看原嵌套树时切到「完全展开」
- 子智能体的内部步骤不在父会话里（设计如此），父会话只计 `subagent ×N` 与条目
- 官方过程分组的隐藏依赖 `data-chat-turn` / `data-step-process` / `data-chat-group-key`；DSH 升级若改这几个属性，先跑 `scripts/test-cardea.cjs` 并检查台账

## License

MIT
