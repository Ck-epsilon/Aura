# Folio 默认首页与一键交接验证

日期：2026-12-25（UTC+8）。验证对象是本次改动后的工作树源码，记录随改动提交；不是已发布的安装包。用户入口有两处：进入 Folio 后默认回到项目栈的回来概览，看到距上次打开的时间和最近会话的 Timeline 进度，点卡片直达该会话；交接面板选择另一个已登记工作区后，一次点击由官方打开该工作区的新会话，并把阅读 `HANDOFF.md` 的固定提示追加到官方输入框草稿。

## 真实入口与隔离范围

- 官方 DSH Web Profile + Host（`127.0.0.1:17055`）加载当前 worktree 的 Folio 包，使用独立的临时 `DSH_HOME`；浏览端是单独 Edge profile 的 headless 页面（CDP `127.0.0.1:17056`）。本轮没有连接 live Host、操作 live Folio 窗口、更新安装包、打 tag 或发版。
- 临时的 `DSH_HOME` 只读复制了 4 个真实历史会话（3 个工作区，含官方 Timeline projection 的源数据），没有复制 projection cache。另在同一临时目录建立两份工作区 fixture：第一份 `HANDOFF.md` 有效且已有官方空会话 `session-bc9e…`，第二份初始没有 `HANDOFF.md` 和会话，后经交接编辑器真实保存出 87 字节的 `HANDOFF.md` 并创建空会话 `session-a988…`。
- 读 DOM 和准备状态使用 CDP `Runtime.evaluate`；下面说的点击、键盘输入送入的是 CDP 的真实浏览器输入事件。页面此前已有本地状态；较早的首页/交接验证没有清空 `localStorage` 或 `sessionStorage`，旧实现留下的 `sessionStorage['auraf.home.auto.v1']` 一直是 `"1"`。补充的访问间隔验证只在隔离 profile 里把 `auraf.home.last-visit.v1` 临时设成 24 小时前作为已知起点，没有清 sessionStorage。

## 默认首页与卡片直达

- 带上述旧标记的整页 reload 会自动回到项目栈：早期首页验证连续观察到 8 次成功的自动打开（另有 2 次在定时前送入真实键盘事件的 reload 没有打开，见下节）；多轮独立复核修正后，最终版本再次由访问间隔用例验证自动打开，该次从 `Page.reload` 到轮询看到概览 3086 ms。最终 reload 的 `window.__aurafHomeAutoDocumentV1` 是新文档的 `{claimed:true,settled:true}`，`sessionStorage['auraf.home.auto.v1']` 仍是 `"1"`；不再因同一页面之前自动打开过就永久失去首页行为。
- 数据到达后顶部 3 张卡来自真实会话与官方 Timeline 投影，实际显示 `进行中 · 25%`、`已完成 · 100%`、`已完成 · 100%`。概览还显示「距上次打开：1 分钟」等本地访问时间；卡片有「上次打开 … 前」时来自本机实际打开记录，没有把 `updatedAt` 当作打开时间。刚进入时异步列表尚未返回，短暂显示过空态/「载入中」占位，数据返回后由上述卡片替换，没有无限载入。600 ms 静置后还要等官方恢复出 main current binding，并在单独任务中才回到概览；用户意图、已有活动主面板或缺失官方可观察状态时让位。HMR 重新 apply 复用同一文档状态，不再次抢面板。
- 用真实鼠标点 25% 卡片后，`dsh.sessions.current` 变为该卡片对应的 `session-e92…`，概览卸载，官方主视图载入该会话历史。卡片记录的 `data-auraf-home-session` 与实际选中 id 一致。此时侧栏和概览都离开，证明卡片不是只切视觉面板。
- 「下一任务」按官方 `prioritizedTasks` 的全局队列在自动检查中覆盖：每棵树内从父任务继承有效 `priority`、子任务可覆盖、排除非 active/pending 与仍为 active 父节点的条目；再把所有树的结果按 priority 稳定排序、以视图树顺序打破并列，最多 12 条，并区分进行中与下一步。首页标题和百分比仍描述当前 focus tree；如果下一任务来自另一棵树，界面会写明树名。当前隔离的真实首页数据没有带用户 priority 的任务，所以没有真实页面的「下一任务」顺序样本；真实页面的进度百分比和完成状态来自官方投影。

## 自动打开不会抢用户输入

- 新的物理 reload 后轮询到 `__aurafHomeAutoDocumentV1 = {claimed:true,settled:false}`、`home:false`、尚在当前会话的 614 ms 时，经 CDP `Input.dispatchKeyEvent` 送出受信 Tab；按键后状态为 `{claimed:true,settled:true}`，再等 1.5 秒仍是 `home:false`、原会话选择不变。紧接的下一次整页 reload 又自动回到概览（1037 ms）。没有清旧 sessionStorage 标记。检查还覆盖 pointerdown、touchstart、已经切到别的面板、未触发前卸载/HMR 后重新 arm、以及完成一次自动打开后同文档不重抢。

## 独立复核后的两处修正

- 官方 `ctx.layout.panelInfo` 是带 `getSnapshot()` 的 `HostObservable`，不是带 `get()` 的偏好存储。原实现读错方法，导致“已有别的活动主面板就让位”的检查在真实 DSH 上恒为空，可能在 600 ms 时覆盖一个由其他程序化路径选中的面板并中止导航。现在读取官方 `getSnapshot()`；面板查询不可用、无快照或已有任意活动面板时都只结算本次自动尝试，不调用 `selectPanel`。自动检查的 fake 已改为官方形状，并覆盖“别的面板 active 不替换”“首页已 active 不重复选择”“没有 getSnapshot 不碰当前界面”。
- “距上次打开”改为在 rail 模块初始化（每次新窗口/整页加载）时记录，不再等项目栈挂载。最终隔离页把旧值设为 24 小时前再 reload：在 `home:false`、`auto:{claimed:true,settled:false}`、尚无概览的 987 ms 已读到 `window.__aurafHomeVisitV1.away=86400354`，并已把新的整页时间戳写入 `auraf.home.last-visit.v1`。随后送受信 Tab 取消本次自动打开，1.3 秒后仍无概览、当前会话不变、时间戳不变；再过 300 ms 做第二次整页 reload，约 3.1 秒后自动概览出现，显示「距上次打开：不到 1 分钟」，实际 `away=3683 ms` 等于两次记录的整页时间戳之差，而非被取代的一天旧值（86,404,037 ms）。

## 提交前再次独立复核的修正

- 只读复核对照官方 `layout.selectPanel` / `watchNavigation` 发现，600 ms 时只看 `panelInfo.activePanelId` 仍有启动恢复竞态：空会话或未保存选择会走异步 `restoreSelection`，期间还没有 activity panel，但官方已有 `beginNavigation()`。此时 `selectPanel` 会中止官方启动恢复，且该恢复失败路径不会重试。现在自动打开在静置到期后还要读官方 `uiSession.adapter.current.getSnapshot().key`；没有 main current binding 就继续等它的订阅。`uiSession.publishMain` 会在 `sessions.retain` 内同步通知，早于 `replaceMain` 完成，所以收到真正就绪的通知时，订阅回调只清掉旧计时并安排 0 ms 任务，绝不直接重入 `selectPanel`；任务触发时再检查当前 binding 和活动面板。
- 官方启动成功也可能没有任何 Session 可恢复（没有工作区或默认工作区初始化失败时不会调用 `replaceMain`），因此不能无限等 binding。现在 600 ms 静置后仍未看到 binding 时，再最多等 10 秒；这期间 binding 一到就按上面的 0 ms 任务处理。到期仍无 binding、布局也仍空闲，就按“没有可恢复会话”回到概览，避免空态永远不打开首页。没有 `mainBinding` 或 `subscribe` 可用时只结算尝试、不切面板；`getSnapshot()` 抛错但仍有 `subscribe` 时走有界等待。
- 等待中也可能收到 current 仍无 binding 的通知（官方 Session source rebuild 会替换 absent 对象）。这种通知不触发 0 ms 复检，也不重置 10 秒期限；若一次 0 ms 复检时 binding 又暂时丢失，则保留现有订阅并恢复有界等待，不结算或丢掉后续真正 binding。真正用户输入、订阅清理和 effect 卸载会结算、清掉当前待执行的计时器并解除订阅。`test-home-overview.cjs` 的 18 条覆盖了通知内不立即选择、0 ms 任务完成后选择、未就绪通知不提前结算或重置期限、短暂 binding 又丢失后继续等待、取消/清理后又可重新 arm、无 binding 到期的有界回首页，以及没有订阅接口的保守分支。
- 修正后在同一个隔离页面重跑访问间隔用例：第二次整页 reload 约 3.09 秒自动出现概览，间隔为 3683 ms。随后用仅测试的已有开关从概览切到官方 Conversation，看到 `[data-conversation-content]` 和该保存会话的「新会话」及保留的旧草稿（`old-draft-keep-…`），再切回概览成功。这次真实负载只说明修复版的正常页面加载后概览能出现、已保存会话仍能回到官方视图；它没有观测 600 ms 时 binding 为空、订阅触发或 0 ms 分支执行，不能单独证明等待分支。没有人为给真实 Host 的 restore 注入慢延迟；竞态时序由官方源码对照和 fake-timer 自动检查覆盖。
- 复核也指出较小的口径问题并已修正：首页「下一任务」改为对所有树按官方全局优先队列选取，并按 tree id（不是显示标题）判断下一任务是否来自另一棵树，显示树名避免归属不明。卡片移除了只重复会话标题的 `aria-label`，让按钮的标准可访问名预期由可见内容组成（项目、状态、Timeline 标题、状态·百分比、下一任务、目标及打开时间）；未用真实读屏软件实测。自动检查断言卡片没有该 `aria-label`，并覆盖跨树 P0 优先于当前树 P1、跨树文字前缀、同名树仍识别为另一棵树、同优先级时保持树顺序。

## Timeline 投影暂时失败时的有界恢复

- 在真实 Host 页面上用 CDP Fetch 只拦截 `session/projections` 的一次请求（目标行 `session-640e…` 的标题为「阅读 folio 0.3.2 代码 (3)」）：reload 后该请求在 3913 ms 被拒绝，页面仍自动回到概览，第一次失败后该卡暂时显示当时已有的会话概要「未命名会话」且没有百分比。约 1.54 秒后出现对同一 session 的第二次请求（5452 ms）；轮询在 5545 ms 已看到恢复为真实标题和 `已完成 · 100%`。另一行的请求正常通过；从第二次失败注入结束到观察窗口结束没有继续循环请求，`Runtime.exceptionThrown` 为空。
- 自动检查还覆盖：同步抛错和 Promise 拒绝都不产生未处理拒绝；最多初始请求加 3 次退避（1500/5000/15000 ms），持续失败或 loading 时不并发请求；行移除、检索清空、dispose 会清掉定时器和 in-flight 后续；StrictMode effect 清理后第二次 setup 能重新建立 refresher。没有向用户显示错误或添加手动重试按钮。

## 一键交接

- 先用真实点击打开「交接」面板并选择目标工作区。更新后的首次成功操作选的是当前同一工作区的空白会话 `session-a988…`：点一次「交接到新会话」后面板关闭、仍选中该会话，官方输入框从一段旧提示变成两段用空行分隔的相同提示，`old draft → 原样保留 + 追加一段`。这是官方 `whenDraftExists: 'append'` 实际生效的直接证据，不是 Folio 的替代输入框。该会话的 `session.v4.jsonl.zstd` 在操作前后都是 364 字节、只有一行 `session` 头，含提示的文本不在日志里，没有自动发送或持久化出用户消息。
- 再打开面板，在下拉框选择**另一个**已登记工作区「交接已就绪（临时）」后点同一按钮：选中从 `session-a988…` 变为该工作区的官方空会话 `session-bc9e…`，主视图显示它的真实官方输入框。输入框最前仍是之前经真实键盘留下的 `old-draft-keep-20261225`，其后有旧的一段固定提示，本轮再追加一段（共两段）；再次确认选定工作区与官方 `openWorkspace` 打开的空会话一致。该会话的 `session.v4.jsonl.zstd` 在此前、此后都是 362 字节、只有一行 `session` 头，含 `old-draft-keep` 或固定提示的文本都不在文件里。没有发送模型请求，也没有新建替代记录。官方可能复用已有空白会话；Folio 不自行创建会话。
- **失败可恢复已做真实故障注入。** 用 CDP Fetch 拦截交接触发的第一次 `POST /api/session/create` 请求并令其失败。约 0.2 秒后面板仍停在原处并显示内联错误「没能打开新会话：… Failed to fetch」（另有一条短暂的官方「新建会话失败」通知），按钮「交接到新会话」已恢复可点击（`disabled=false`），会话选择仍是点前的 `session-e92…`。解除拦截后点同一个按钮，约 0.2 秒后面板关闭、选中 `session-bc9e…`；输入框仍是旧草稿加固定提示，提示由 2 段变为 3 段（失败那次没有追加、重试只加了一次）。再等 1 秒，临时错误通知已消失，草稿与选中保持不变。这覆盖了官方异步 Promise 拒绝后的可重试路径；旧版固定的 2.5 秒解锁已删除。
- 等待中的按钮禁用由延迟 Promise 的组件测试覆盖（2.6 秒后仍禁用且只调用一次，resolve 后才恢复）；真实失败注入很快返回，没有把这一条说成真实长延迟测试。已有文字追加已由上面两次真实操作证明；已有附件保留、官方导航取消等边界由组件/helper 契约检查与官方 `append` 契约覆盖，本轮没有创建真实附件做浏览器实测。
- 交接的其他边界仍由既有真实用例和自动测试覆盖：没有可读 `HANDOFF.md` 的目标不可交接；有未保存文档草稿或冲突时按钮旁说明原因；真实保存会写入目标 `HANDOFF.md`（本轮第二份 fixture 的 87 字节文件）；离开页面时保留未保存草稿保护。

## 自动化检查

最终源码在最后一次改动后运行，全部退出码 0：

| 检查 | 结果 |
|---|---|
| `node --check aura-folio/packages/rail/client.js`、`node --check aura-folio/packages/handoff/client.js`、`git diff --check` | 通过 |
| `test-home-overview.cjs` | 18 checks passed |
| `test-handoff-client.cjs` | 12 checks passed |
| `test-handoff-presets.cjs`、`test-handoff.cjs`、`test-dsh-compat.cjs` | 通过；handoff 14 checks，compat 8 passed |
| `test-rail-actions.cjs`、`test-rail-search.cjs`、`test-rail-contrast.cjs`、`test-rail-loop.cjs`、`test-rail-unread.cjs`、`test-single-theme-ui.cjs`、`test-northlight.cjs` | 全部通过；actions 87 项全过、unread 30 项全过、loop 35 项全过、northlight 80 项 token 对比检查 |
| rebase 到 main `2e20331` 后另跑其新并入的 `test-cardea.cjs`、`test-cardea-rows.cjs`、`terminologize/test/client.test.mjs` | 全部退出码 0（本任务没有改这三个模块） |

## 限制

- 没有在 live Folio 上操作，也没有重新打包、安装、签名、tag 或发布；这些证据只说明本次源码在隔离的官方 Host 和真实浏览器页面上可用。文档描述的是工作树中的功能，不是已发行的 0.3.4 安装包。
- 首页的真实用户 priority 排序（包括真实跨树排序）、连续多档退避的后续延迟、以及 HMR 重新 apply 没有逐项做真实浏览器注入；这些由 helper/刷新器自动检查覆盖，HMR 由状态机清理/重入检查覆盖。没有在真实页面注入“别的插件 600 ms 内程序化选中 non-home 面板”、没有真实制造无会话/默认工作区初始化失败或超过 10 秒的慢 restore。让位、缺失官方快照/current binding、慢启动等待、有界兜底与延迟选择由官方形状的自动检查覆盖；10 秒是没有官方“restore done”可观察信号时的有界容错，超过它的极端慢恢复仍可能被正常选择中止。真实重载只验证了最终概览能打开且随后官方 Conversation 仍载入保存会话。仅真实注入过一次 projection 请求失败和一个创建会话的 Promise 失败，并观察到下一次请求/点击恢复。
- 没有发送真实模型请求，也没有给目标会话创建真实附件；`whenDraftExists: 'append'` 对已有文字的真实保留已验证，附件的保留依据官方契约与自动测试。本地「距上次打开/上次打开」从本客户端开始记录后才有数据，旧 Folio 未保存这些记录；不拿会话活动时间冒充打开时间。
