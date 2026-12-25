# 2026-12-25 术语化弹窗隔离 UI 复核

## 范围与环境

这次复核针对 `folio-terminologize-dialog` 分支中的 `@aurafolio/terminologize` 弹窗实现：从输入区工具栏的「术语化」按钮进入独立 modal，观察 `reframe → sharpen` 两阶段、工作阶段禁用发送、完成后手动编辑与显式发送，并检查取消、失败重试、快照失效、键盘焦点、浅色/深色和 390px 视口。

**证明范围**：以下是在隔离 DSH 的 Web 客户端中用真实浏览器事件、真实 React 状态、真实 Host HTTP 路由和隔离 profile 的草稿提交动作得到的 UI/协议/发送接线证据。**不证明**真实模型的术语化质量或真人验收；模型由本地 deterministic loopback 担任，只返回固定文本并可按测试要求失败一次。没有连接 live 7548、没有改 live profile、没有发布或合并 main。

| 项 | 实测值 |
|---|---|
| 日期 | 2026-12-25，+08:00 |
| DSH | 0.3.0-rc.4，隔离 `DSH_HOME`，web profile；`127.0.0.1:16979` |
| 运行时 | Node v24.22.3；Headless Chrome 159.0.8154.113，窗口 1418×902，独立 user-data-dir 与 CDP 9333 |
| 被测源 | 本 worktree 的 `aura-folio/packages/terminologize`；Host 使用隔离 profile 链接到的同一份源码 |
| 测试模型 | 本地 `deterministic-loopback` adapter；固定 `已收到。`，可配置一次 sharpen 失败，**无真实模型调用** |
| 交互驱动 | Node CDP：`Input.insertText`、真实 CDP key 事件（Enter / Shift+Enter / Ctrl+Enter / Escape / Tab），以及页面内 DOM 断言 |
| 隔离根 | `E:\temp\folio-terminologize-dialog-ui-20261225`（本次新建；DSH 输出与认证 token 不入库） |

主题由隔离界面里的真实设置入口切到浅色并回读 `data-ds-theme-source=light`、body `rgb(243, 240, 232)`；深色态在切换前复核。截图位于本记录的 `assets/terminologize-dialog/`。

## 入口、独立弹窗与发送态

- 冷启动空白草稿时「术语化」按钮原生 `disabled=true`，`aria-label="术语化，不可用：请先写好提示词"`，`title` 给出同一原因。输入草稿就绪后按钮启用，`aria-label="术语化"`，元素不是 `role=switch`，也没有 `aria-checked`。
- 点击入口后出现**独立 portal modal**：`role="dialog"`、`aria-modal="true"`，带可见标题「术语化」。背景 composer 覆盖在遮罩后面，原稿文字仍在；没有原生消息被发送。弹窗打开期间入口 `disabled=true`，原因“术语化弹窗已打开”，不能叠加第二个流程。
- 工作阶段按钮为真禁用。计算样式直接读到：深色 disabled `background rgb(41, 61, 85)`、`color rgb(178, 192, 210)`、`cursor not-allowed`、`opacity 1`；深色 done enabled `background rgb(164, 195, 238)`、`color rgb(15, 30, 51)`、`cursor pointer`。浅色 disabled `background rgb(213, 225, 238)`、`color rgb(63, 80, 101)`；浅色 done enabled `background rgb(42, 91, 145)`、`color rgb(250, 252, 255)`、`cursor pointer`。两种主题都能区分不可用/可用。
- 一次点击只发出一条 `POST /auraf-terminologize`，请求 JSON 是打开时的原稿，例如 `{"text":"<原稿>"}`。工作阶段原稿 composer 逐字不变，消息区没有新增原稿或最终稿。没有旧的 opt-in 开关、二次确认或 3 秒倒计时，也没有用官方原生发送按钮来触发拦截。

## 两阶段、编辑与显式发送

1. 工作阶段从 `data-stage=reframe` 进入 `data-stage=sharpen`；两阶段先显示 pending，再 active，再到 done/error。`reframe` 的中间正文未出现在 DOM，也不写回 composer。成功后 `data-status=done data-stage=done`，编辑框出现在弹窗内，包含确定的最终稿标记 `【术语化最终稿】`；焦点自动落在 textarea。
2. 在编辑框里用真实 `Input.insertText` 改写文本，React 值与 textarea 一致。真实 **Shift+Enter** 插入一个换行（读取 textarea 的 `.value` 为 `编辑文本 + '\n'`），modal 仍打开且不发送。恢复文本后真实 **Enter** 发送：modal 关闭、composer 清空、请求数仍为 1（没有重复生成），会话中收到的是**编辑后的文本**且只出现一次。最终干净浅色流程中，原稿 marker 在结果/发送后正文计数为 0，编辑 marker 为 1，失败数为 0，回复 `已收到。` 到达（见文末干净成功截图）。
3. 真实 **Ctrl+Enter** 也走同一发送流程：modal 关闭，composer 清空，编辑文本一次送达并收到正常回复；发送后 `document.activeElement` 是 `[data-composer-input]` 的 contenteditable DIV。没有额外 `POST /auraf-terminologize`。`Meta+Enter` 与 AltGraph/IME 只由 helper 单测覆盖，没有做浏览器级按键实测。
4. 发送入口使用同步 `sendingRef` 保护。最终代码里在同一个页面任务内对弹窗发送按钮连续调用三次 `.click()`：只出现 1 份编辑 marker、只新增 1 条回复、composer 清空，术语化请求计数不变（没有重复生成或重复提交）。这是同任务重入的代码级验证，不是 OS 级双击体验验收。
5. 全部关闭或发送后没有弹窗残留；原稿只在用户显式发送时被官方 `setDraft → submit` 替换为编辑后的结果，生成中/完成但未发送时都不动原稿。

## 取消、失败重试与快照失效

- **工作阶段 Escape**：真实按 Esc 后 modal 消失，原稿 composer 逐字保留，入口重新可用并被聚焦（`document.activeElement === trigger`）。fetch 探针记录该术语化请求的 `signal.aborted === true`；再等 2.8 秒旧请求没有回来覆盖或打开弹窗，也没有发送原稿。工作阶段焦点被限制在 modal 内：连续四次 Tab 的 activeElement 都是弹窗内可用的「×」「取消」（循环），禁用的发送按钮不进入 tab 顺序；done 时焦点在 textarea。
- **失败 UI**：让 mock 第一次 sharpen 抛错，状态变为 `status=error stage=sharpen`；流程条显示第一步已完成、第二步未完成，`role=alert` 显示“术语化没有完成”及“模型没有正常结束：deterministic upstream failure (once)”。“重试”可用，“发送”仍为禁用态，原稿未被改写，也没有自动发送。
- **重试成功**：点“重试”产生第二条新请求（快照请求体与原失败一致），完成后编辑框得到最终稿、发送启用。该路径与随后 Ctrl+Enter 成功回复的记录延续到干净浅色复核；重试不自动发送。
- **快照失效**：工作阶段通过真实输入事件把 composer 的原稿改成另一段文字。状态立即变为 `status=error`，原稿失效请求 `signal.aborted === true`，错误文案是“输入框中的原稿已变化，本次术语化已取消；当前草稿未被改写，也未发送。”；没有“重试”按钮，发送仍禁用，composer 保留的是**新草稿**（新 marker 1、旧 marker 0）。关闭弹窗后新草稿逐字保留，入口聚焦并恢复可用，再等后没有回写旧结果。完成态快照不一致时发送禁用并提示可复制结果的代码分支由 helper 测试与条件渲染核对；没有用真实模型做额外长流程。
- **发送失败路径**（`setDraft`/`submit` 抛错）只有源码与条件分支核对，没有在隔离 DSH 中强制注入该异常。

## 浅色、深色与 390px 视口

- 深色态截图可见弹窗背景、结果编辑框、两步勾选与启用发送按钮；浅色态在真实设置切换后背景变为暖浅色，文本、边框、禁用按钮和启用按钮对比清楚。浅色重试后的编辑态和错误态也截图存档。
- `Emulation.setDeviceMetricsOverride` 设为 390×844 后：`.auraf-term-dialog` 的 rect 为 `left=12, right=378, top=122.3125, bottom=721.671875`，编辑器 `328×224`，`document.documentElement.scrollWidth=390`；完整两步条、编辑区、提示、关闭和发送均在视口内，无横向溢出。截图后已清除视口覆盖并继续发送验证。只测了浅色窄屏，未逐像素测深色窄屏。

## 回归命令与结果

在最终源码上运行（工作目录为本 worktree）：

```powershell
& 'E:\software\node-v24.22.3\node.exe' --check 'aura-folio\packages\terminologize\client.js'
& 'E:\software\node-v24.22.3\node.exe' --check 'aura-folio\packages\terminologize\index.js'
& 'E:\software\node-v24.22.3\node.exe' --check 'aura-folio\packages\terminologize\prompts.js'
& 'E:\software\node-v24.22.3\node.exe' --test 'aura-folio\packages\terminologize\test\pipeline.test.mjs' 'aura-folio\packages\terminologize\test\protocol.test.mjs' 'aura-folio\packages\terminologize\test\client.test.mjs'
```

结果：3 个 `node --check` 均通过；**21/21 测试通过，0 fail / 0 cancelled / 0 skipped**（`pipeline.test.mjs`、`protocol.test.mjs`、`client.test.mjs`；其中新增 8 个客户端 helper 测试，覆盖输入资格、快照一致性、阶段状态、Enter/Ctrl/Meta 与 Shift/AltGraph/IME、NDJSON 分块/UTF-8/错误/空结果/非 2xx）。locale 与 package JSON 也重新解析通过。`git diff --check` 通过。

## 证据边界与试跑修正

- 上述隔离流程是 UI/接线验收，**不是**真实模型质量或性能评测。提示词对照评测仍见 [2026-12-24 真实模型对照评测](2026-12-24-folio-terminologize-real-eval.md)；它早于弹窗改版，rubric 与候选提示同源，不能替代本轮验收。旧开关流程的 [2026-12-24 UI 复核](2026-12-24-folio-terminologize-ui.md) 只作历史记录。
- 首轮 mock 自身曾把文本块事件的 `type` 误写为 `kind`，导致一条既有会话回复显示 `AssistantStreamAccumulator.push` 失败；修正 mock 事件形状后，清空到新会话重新走通发送并得到 `已完成，用时 1s` / `已收到。`。这项修正只涉及临时 mock，不是插件缺陷或修复。最终干净截图特意从新会话取得，避免旧试跑错误混入。
- 一次性失败 mock 起初用“本次完整 user 字符串”为键，但输入边界 nonce 每次随机，导致重试仍失败；改为进程内一次性计数并重启隔离 DSH 后，真正验证了失败 → 重试 → done。
- `smoke-3` 在 retry 成功后的探针计数断言曾把包含 Esc 中止请求的总数 3 误写成 2，后续由 `smoke-4` 接续验证 Ctrl+Enter 发送并成功回复；该断言修正不影响产品代码或 UI 结果。
- 独立只读复核指出了原稿快照未显式检查附件与引用集合；最终代码改为复用 `inputEligibility` 连同附件/引用一起校验当前输入，并补了 helper 断言。隔离 modal 的 `aria-modal` 本来已让官方附件入口避开背景 composer，这条是防御性加固。复核还指出会话切换时是关闭丢弃结果而非转为错误态，已按真实行为修正包内 DETAIL 文案。
- 未做的验收：系统级真实鼠标双击、真实模型上游失败/超时、Meta+Enter 浏览器级实测、发送抛错注入、深浅色全尺寸像素回归。没有因此声称这些场景已被本轮验证。

## 截图索引

| 画面 | 文件 |
|---|---|
| 深色完成态（可编辑、发送亮起） | ![深色完成态](assets/terminologize-dialog/2026-12-25-dark-done.png) |
| 浅色 `reframe` 进行中，发送禁用 | ![浅色进行中](assets/terminologize-dialog/2026-12-25-light-reframe.png) |
| 浅色失败态与重试 | ![浅色失败态](assets/terminologize-dialog/2026-12-25-light-error.png) |
| 一次失败重试成功后的编辑态 | ![浅色重试后编辑](assets/terminologize-dialog/2026-12-25-light-retry-edited.png) |
| 工作阶段原稿变化导致快照失效 | ![原稿变化错误](assets/terminologize-dialog/2026-12-25-light-stale.png) |
| 390×844 窄视口完成态 | ![390px 弹窗](assets/terminologize-dialog/2026-12-25-light-mobile-done.png) |
| 最终源码：新会话浅色完成态 | ![最终浅色完成](assets/terminologize-dialog/2026-12-25-light-clean-done.png) |
| 最终源码：发送编辑文本后的成功回复 | ![最终发送回复](assets/terminologize-dialog/2026-12-25-light-clean-sent-replied.png) |
