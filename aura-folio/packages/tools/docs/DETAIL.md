# AuraFolio 工具卡

把 `tool.call.toolview` 槽中的六个 key 注册为 AuraFolio 纸卡：`read`、`bash`、`pwsh`、`edit`、`write`、`apply_patch`。其它 key 不由本包接管，没有通用兜底卡片。卡面只呈现收到的工具参数和结果块，不执行工具、不改写参数或输出。

## 注册与失败隔离

客户端 `inject` 是 `aurafolio` 与 `slots`；`apply(ctx)` 在 `ctx.slots.inject('tool.call.toolview', …)` 内逐个调用 `ctx.slots.register({ name: 'tool.call.toolview', key, priority: -1 }, Card)`。当前代码为这六个 key 使用 `-1`，意图是让独占同一 key 的官方视图让位给纸卡；本页是静态说明，没有在运行中的槽位验证优先级冲突或最终选中结果。

每个 key 单独 `try/catch`：某个注册抛错只记录 `console.error('[aurafolio] tool card registration failed: ' + key, err)`，循环仍尝试其它 key。这里没有自建备用卡；注册失败后由槽位余下内容决定是否仍显示官方视图，不能保证失败时页面一定不变。回调返回清理函数，退出时逐个调用保存的 disposer 并捕获清理错误。

## 当前六张卡

| 注册 key | 卡片 | 默认中文标题 | 识别的参数字段 |
|---|---|---|---|
| `read` | ReadCard | 读取 | `file_path`，否则 `path`。 |
| `bash`、`pwsh` | CommandCard | 终端 | `command`，否则 `cmd`。 |
| `edit`、`write` | FileCard | 通常 `edit` 为「编辑」，普通 `write` 为「写入」；若参数含字符串 `old_string` 或 `new_string`，`write` 也显示「编辑」。非补丁的 `edit` 始终「编辑」。 | `file_path`，否则 `path`；可选 `old_string`、`new_string`。 |
| `apply_patch` | FileCard | 补丁 | 文本 `input`；也查通用 `file_path`／`path`。相对化后的显示路径非空时优先用它，为空才回退补丁摘要或占位。 |

三类卡片都由 `useDisclosure()` 提供展开状态，外框共用 Frame，正文只在 `expanded` 时渲染。箭头是明确的 `button`，带 `aria-expanded` 和「展开」／「收起」标签，命中区最小28×28px；收起时仍保留完整头部，包括状态点、标题、显示的路径或命令及元信息，不是另画一条摘要。

### 头部与状态

- 外框为1px主题边框、`--dsw-alias-bg-layer-1` 背景、10px圆角、13px文字；错误时边框用 error 状态色。每张卡独立包在 React ErrorBoundary 中，后代渲染抛错时本卡显示「AuraFolio 卡片渲染失败（已隔离）」并使用错误边框，不使同一槽位其它卡一并消失。
- 左侧6px状态点是装饰元素（`aria-hidden`），无独立可读状态名。`phase === 'result'` 且 `block.isError === true` 显示 error 色及「失败」；其它已结束调用为 success 色，尚非 result 为 brand 色。准备参数显示「准备参数…」；其余未结束文案随卡为「读取中…」「执行中…」「编辑中…」「写入中…」「应用中…」。成功的 ReadCard／CommandCard 有行数或有效耗时就显示它们，文件卡有有效耗时只显示耗时；没有任何可显示的行数或耗时时才回退到「完成」，并不是结果文本为空就显示「完成」。
- ReadCard 显示 cwd 相对路径：将两边反斜线视作斜线，只有忽略大小写后以 `cwd + '/'` 开头才裁掉前缀，否则保留原值；参数未到为「(等待参数)」，之后回退到工具名或 `read`。有 openFile 时路径是按钮并调用 `openFile(rawPath || 显示值)`；openFile 缺失时不报错但按钮仍由回调存在而绘制，点击没有动作。
- FileCard（包括补丁卡）先取通用 `file_path`／`path` 的原始路径，再算相对化后的 `shown`：结果非空就用它；若为空，补丁卡取补丁摘要，非补丁卡无摘要。是否绘成 `openFile` 按钮取决于原始路径是否为真，而不是 `shown`：原始路径为真时按钮保留，缺失 openFile 时点击无效；即使相对化结果为空的补丁卡已回退到摘要或占位，这个按钮仍可能显示。最终标题路径为空时才回退占位：preparing 显示「(等待参数)」，其它阶段补丁卡显示「(无文件信息)」，非补丁卡回退到工具名或 `file`。
- 补丁摘要不按阶段开关：只要补丁文本可读就先尝试由行匹配得到摘要，preparing 中若已有可解析的目标也会显示。每个 `*** Add File:`、`*** Update File:`、`*** Delete File:` 记一个文件，后续 `*** Move to:` 成为上一个目标的 `旧 → 新`；不超过两个用「、」相连，更多只列前两个加「等 N 个文件」。这只是标题显示摘要，不是成功应用证明，也不解析正文的全部 hunk。
- CommandCard 头部只取命令第一行；超过120字符时只放前119字符与 `…`。这不改变展开区里的完整文本。

### 展开后的内容

- **读取**：结束后的文本结果是 `block.content` 中 `type === 'text'` 且 `text` 为字符串的项以换行连接，其它类型忽略。成功时 Body 用等宽可滚动的 `pre`，12px／18px、`pre-wrap`、`break-word`、最大高度360px；超过400行只显示前400行并追加「…… 还有 N 行未显示」，完整文件不由卡片保存或恢复。失败时优先取该文本，否则 `block.error.reason`，再否则「调用失败」；只要取到文本，就交给错误分支用12px错误色 `div` 显示，不进入正常 `pre`。
- **终端**：展开时若有命令，RawInput 显示完整原命令（不是只有头部的一行截短），是带 `aria-label="完整命令"`、可聚焦、可滚动、最大高度240px的 `region`。失败且无文本显示「命令失败」；失败但有文本时不进入错误分支，仍沿用正常 Body `pre` 的360px／400行限制与原结果，仅边框、状态点和元信息标失败。
- **文件**：`apply_patch` 的完整 `input` 作为 RawInput，标签「完整补丁」；该文本只展示，不在此应用。含字符串 `old_string` 或 `new_string` 的 FileCard 还显示 `MiniDiff`：旧文本前缀 `-`、新文本前缀 `+`，只是两侧参数截取，不计算真实 diff；旧、新各最多60行，超出附「…… 还有 N 行」，空字符串的一侧不渲染。它不是完整文件内容或最终落盘状态。失败且无文本时补丁卡显示「补丁失败」，其它文件卡显示「写入失败」；失败但有文本时与终端卡一样进入正常 Body `pre`（360px／400行限制），仅边框、点与元信息标失败。文件卡成功元信息只有可选耗时或「完成」，不显示行数，也不自动打开文件。
- **耗时与行数**：只有结束且 `callTime`、`time` 都是数字才计算 `time - callTime`；负值或非有限值不显示。小于1000ms显示「N ms」；1000≤ms<10000按秒保留一位小数，ms≥10000按秒显示整数。行数只用于 ReadCard／CommandCard 的非空文本，按 `\n` 分割计数。

### 文本边界

- `resultText` 只合并 `type === 'text'` 且 `text` 为字符串的结果项；不渲染图片、附件或未知结果块，也不替官方图片子槽作保证。
- `Body` 的错误分支（`error` 有值）是12px错误色 `div`，没有 `maxHeight`／`overflow` 限制，也没有400行截取。ReadCard 的失败文本都走这里；CommandCard／FileCard 只在失败且无文本时才走这里的固定错误句。错误边界文案另由 React ErrorBoundary 呈现，不经过 Body。
- 360px最大高度与「只留前400行」只属于 `Body` 的正常 `pre` 分支，包括 CommandCard／FileCard 失败但仍有文本的情况；它不等于全卡最大高度。RawInput 可滚动、最大高度240px但不按行截短；MiniDiff 不用 Body，旧、新各至多60行。不能把「最多400行」推广到所有展开内容。
- 错误边界只覆盖 React 渲染阶段的后代错误；不把注册异常、工具调用自身失败和卡片渲染失败混为一类。

## 宿主半与当前验证范围

`index.js` 的 `apply()` 不注册工具或槽位。默认直接返回、不写文件；只有环境变量 `AURAFOLIO_TOOLS_PROBE` 精确为 `1` 时，才尝试向系统临时目录的 `aurafolio-hmr-probe.log` 追加一行 UTC 时间与当前 PID，写入异常被吞掉。它是宿主热组合探针，不是会话日志、遥测或工具输出。

包清单将客户端标为 `platform: "web"`、`immediately: false`，加载依赖列 `@aurafolio/core`，`files` 包含本详情。本页依据当前 `client.js`、`index.js`、包清单及中英文 locale 写成，替代旧稿「只覆盖 read、正在等 M5 实测」的阶段说明；不宣称本轮在真实会话或不同 WebView 中实际渲染过六张卡，也不把旧预览壳或本轮静态审阅当作运行验收。
