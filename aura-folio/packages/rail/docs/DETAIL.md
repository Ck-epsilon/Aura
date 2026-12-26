# AuraFolio 项目栈

`@aurafolio/rail` 是 AuraFolio 的项目栈客户端。它已不是 M0 的「一行回执」占位：当前客户端注册项目栈工作台、会话头部的状态与切换入口，以及手机远程二维码弹窗。

它采用**增量注册**，不接管或替换官方 `sidebar`。早期计划曾考虑把官方左栏换成「项目=纸堆、会话=卡片」的界面；当前源码的架构说明明确没有走替换路线：官方侧栏只向外提供折叠、宽度、抽屉等有限信息，整体替换会连设置、品牌、搜索、行操作等内部入口一起移除。因此官方侧栏保留，项目栈作为独立主面板出现。「左栏」是旧名称，面板中的「项目栈」才是当前入口名。

## 包与加载边界

- [`package.json`](../package.json) 声明 `@aurafolio/rail`、版本 `0.1.4`、`private:true`、ESM，以及 `engines.dsh` 为 `>=0.3.0-rc.1 <0.4.0`。这是 rail 的包版本，不等于 Folio Desktop 的版本。
- `exports` 导出 Host 入口、`./client`、locale 与图标；`files` 随包带客户端、[补丁](../cordis.patch.yml)、locale、docs、图标。补丁只插入一条记录：`id: aurafolio-rail`、`name: '@aurafolio/rail'`。
- [Host 入口](../index.js)的 `apply()` 为空，注释也写明渲染完全在客户端。`dsh.client` 声明 `platform:"web"`、`immediately:false`、`inject:["@aurafolio/core"]`；客户端返回的注入列表是 `aurafolio`、`slots`、`uiWorkspace`、`workspaces`、`layout`、`remote`。另有可选注入 `sidebarRight` 和手机端的 `remote.remoteConnection`，不是另一套独立后端。
- 工作台读官方客户端已有的工作区、会话摘要与状态数据，并通过 `uiWorkspace`、`workspaces`、`layout` 的入口打开会话、切换面板或执行工作区与会话操作。rail 不启动自己的 Host，也不拥有会话历史、模型调用或工具执行。

源码声明「怎么加载」不等于当前机器已经加载了哪份代码；实际展示和跨包兼容仍需安装版验收。

## 源码注册的界面入口

以下八个注册点都在 [`client.js`](../client.js) 的 `apply(ctx)` 内；表里写的是当前源码的标识和职责，不表示任意 DSH 版本或任意组合都已实测出现。

| 槽位与标识 | 源码组件 | 当前职责 |
|---|---|---|
| `main`，键 `aurafolio` | `StackPanel` | 「项目栈」主面板：按工作区展示会话卡，提供翻卡、搜索、会话与项目管理。 |
| `shell.overlay`，id `aurafolio-remote`，order `900` | `RemotePopupHost` | 帧级「手机远程」弹窗宿主：由模块内 remotePopup store 开关；注册在 `shell.overlay`，但 dialog 用 `ReactDOM.createPortal` 挂到 `document.body`（zIndex 1300，避开 z20 stacking context 和右侧 z40/z60 浮层）；不切换或卸载当前 `main` 视图，关闭只清 store。 |
| `conversation.header.leading` | `StackThread` | 会话标题区的细线式回栈入口，通往项目栈面板。 |
| `shell.overlay`，id `aurafolio-attn`，order `1000` | `AttentionWatcher` | 帧级观察器，不渲染可见界面；维护运行、收尾和待查看信号，并把 `decision`／`complete` 提示交给可选的 `ctx.aurafolio.sounds`。 |
| `conversation.session.header.actions`，id `aurafolio-chip`，order `-4` | `SessionChip` | 显示当前会话的短 ID，点击时调用剪贴板写入。 |
| `conversation.session.header.actions`，id `aurafolio-prev`，order `-6` | `MiniWorkspaceSwitch` | 标题区的迷你项目栈：最多三个按最近活动排序的项目胶囊，每个项目以其可代表会话中的最新一条为代表；下拉只覆盖有可代表会话的项目，只含空白草稿或尚无摘要的项目不进入迷你栈，每项目的二级列表最多五条。`aurafolio-prev` 是注册 id，实际挂载的是 `MiniWorkspaceSwitch`。 |
| `sidebar.panellist`，id `aurafolio`，order `30`，label `项目栈` | `StackIcon` | 官方侧栏中的项目栈入口，不是替换整个侧栏。 |
| `sidebar.panellist`，id `auraf-remote`，order `31`，label `手机远程` | `PhoneIcon` | 官方侧栏中的手机远程入口；点击后打开二维码弹窗。 |

## 项目栈面板

- **数据与分组**：`StackPanel` 从标准槽位属性读取 `useWorkspaces` 的 `items`、`useSessions` 的 `byId`，并从状态图和投影数据取得子智能体运行信息。缺少摘要的会话 id 不会被造成空壳卡；`blank:true` 的草稿，以及计算标题为「新会话」的摘要不建卡。原始标题为空但 `blank` 非真时会回退显示为「未命名会话」，仍会成为项目卡。默认以工作区为组，前端把会话呈现为堆叠的纸卡；层数是显示偏好，不是会话数量上限。
- **翻卡并预览**：有多张会话卡时，在卡组上滚动滚轮只切换该组当前显示的卡，不会顺带滚动页面或打开会话。卡组获得焦点后，方向键翻卡，`Home` 返回最新卡，`Alt+↑/↓` 移到相邻项目组，`Enter`／空格打开当前卡。单击卡直接走打开入口，当前实现不再要求双击展开。
- **搜索**：项目内有按会话标题过滤的列表；项目栈还有跨项目的会话标题搜索和结果区。`/`（不在输入状态时）或 `Ctrl/Cmd+K` 把焦点移到全局搜索。单项目列表一次最多画出前 200 条匹配项并标明省略数量。这些都是客户端标题匹配，不是对话正文全文检索。
- **管理操作**：每个工作区的 ⋯ 菜单可归档当前显示的会话、把它移到其他工作区，可重命名工作区、二次确认后移除工作区，也可新建会话。顶部的「＋工作区」走 `pickDirectory` 后提交创建。会话行只用于搜索和打开，不提供另一套归档／恢复／移动按钮；虽然 `SessionList` 的参数里出现 `onUnarchive`，客户端没有传入行内恢复实现。归档成功后，若当前 Host 提供官方 `ctx.uiWorkspace.unarchiveSession`，项目栈右下角会显示约 7 秒的「已归档」提示（含会话标题和「撤销」按钮；悬停或键盘聚焦时暂停计时，连续归档只保留最近一次）。点击「撤销」用同一会话 id 调用该官方入口，不手工修改会话 store；成功后在同一提示报告「已恢复」，约 3.2 秒后消失，失败则保留提示并提供「重试」。Host 不提供该入口时不显示撤销。这些动作通过注入的 `ctx.uiWorkspace.archiveSession`、`ctx.uiWorkspace.unarchiveSession`、`ctx.uiWorkspace.startSession`、`ctx.workspaces.rename/delete/insertSessionBefore/create` 等入口提交；局部提示不代表 Host 一定接受操作。归档运行中会话的确认与「停止并归档」是界面流程，不是 rail 自己执行终止。
- **子智能体**：卡片和标题区可读取会话投影中的子智能体清单与运行数，子智能体仍运行时父会话也可显示为运行中。存在可选的右侧栏服务时，提供在右侧栏查看子智能体的入口；没有该服务时不应把它当作 rail 自带的子智能体执行器。

## 状态、收件箱与提醒

- **每项目信号**：按「待决策 → 运行中 → 待查看」的优先级显示。待决策来自 Session UI 的待处理交互；当前只认 `question` 与 `plan-review` 两种 kind。运行中来自会话摘要、子智能体计数或状态图。待查看来自客户端维护的未读标记。
- **待查看不是时间猜测**：观察器在观察到会话由运行转为停止、且并非当前主视图时记下标记；进入该会话的主视图是确认，会清除标记。它不拿 `updatedAt` 与某个时间戳比较来猜「可能有新结果」。源码包含本地镜像、旧记录迁移以及经桌面桥或同源代理共享标记的实现，但跨端同步和持久性不能仅凭这些分支宣称已验收。
- **帧级提醒**：`AttentionWatcher` 始终挂在 `shell.overlay`，不要求项目栈当前可见。它用两秒观察窗口避免把快照中缺失的 `running` 字段误当「刚结束」；已运行时长是客户端首次观察到启动后的计时，不是 Host 提供的真实开始时间，载入时已经在跑的轮次不假造起点。桌面辅助能力经桥请求 `flash`／`clear`；是否出现任务栏效果取决于当前桌面壳。
- **提示音**：`AttentionWatcher` 另读官方标准槽位属性 `useSessionStatus`（状态表来自 Session UI，不是未读标记）、`useSessions` 的 `phase` 与 `byId`（会话摘要表），并由 `shell.overlay` 的可选注入拿到 `ctx.aurafolio.sounds`。挂载后先经过 2 秒预热，并要求会话列表不再是 `pending`、`byId` 已可用；预热前收到的第一份就绪状态表存为待决策基线，没有就绪表不会到点完成预热，迟到状态表仍是基线。基线只覆盖当时官方已发布的 `pendingInteractions`；官方没有“全部会话投影已同步”的就绪信号，若既有待决策晚于第一份表才出现，仍会被当作新请求响一次，无法保证慢载入的历史不补播。预热中与基线不同、到边界仍存活的新待决策会在预热结束后响一次，已清除的不补播；运行态只以预热结束时的快照作为后续检测起点，已结束的回合不补播。只保留 `byId` 中存在的普通会话：`origin === 'subagent'` 的子代理行在进入追踪器前被 `cueStatusFor` 排除，子代理自己的待决策或 `running→false` 不制造提示；`byId` 暂缺按未知。预热后，某个普通会话出现新的非空 `pendingInteraction`（有非空字符串 `key` 时以 `key` 识别，否则以对象身份）会触发 `decision`；**提示音不按 kind 过滤**，所以不局限上面「每项目信号」只认的 `question` 与 `plan-review`。同一次快照中多个新待决策合并为一枚；冷却内到达的新请求按下述规则延后重检。只有预热后见过 `running === true` 的普通会话再明确出现 `running === false`，建立回落候选且连续 2 秒仍为 false、没有 `pendingInteraction`，才发一枚 `complete`；同一截止时刻多个会话只发一次。候选在等待或因冷却重排期间只要观察到 `completionFailed === true` 就锁存为已知失败，之后官方字段因已读确认清零也不发；新一次 `true→false` 是新的候选。`running === undefined` 是未知，不算停止，也不改写上一已知状态；它若打断该会话正在等待的完成会取消该候选且不补播。未知不清掉更早的明确 true：`true → undefined → false` 仍从这次明确 false 起等 2 秒；已明确看过 false、因 unknown 取消排期后，下一条 false 不重排，要等新的 true→false。整张状态表为 null／缺失，或因 `byId` 暂缺使过滤结果未知时，会取消待响完成和已排队的待决策重检，并保留最后已知状态；若预热尚未结束，整表缺失还会把缺失前最后见到的 pending 收入基线，到边界不按那份旧表响。该会话恢复运行、出现待决策、从快照消失，或观察器卸载，都会取消它尚未到期的完成音；其他会话的待决策不取消它。从快照消失的会话会清除其待决策身份和排队重检，即使它只出现在待决策表而 `running` 未知。到期或等待时实时 `completionFailed === true` 的失败也不发完成音，包括已锁存的候选。冷却只从 `play(kind)` 返回 `true`（被声音服务接受并调度）时开始；未解锁、总开关关闭、音量为 0、不可用或异常使 `play` 返回 `false` 的尝试不更新冷却。一次 `decision` 后 900 ms 内的新 `decision` 会记下各会话最新的 pending 身份，并延到冷却结束再对照实时状态重检：仍存活的那一枚补发一次；已清除、被更新 key 替换后新 key 也不在、或因整表未知被取消的请求不补播；若新 key 仍在，响的是它。同一冷却窗口里的多个新请求共用这一枚延迟提示，到点的 `play` 若未被接受也不无限重试。`complete` 若在冷却内到期，会等到冷却结束再读实时状态与失败过滤，合格才发，期间状态改变则取消。`decision` 可以覆盖最近的完成音，不受完成音冷却阻挡。追踪器的默认时基是 `performance.now()`（无该 API 时才退回 `Date.now()`），系统墙上时钟回拨不会拉长冷却或回落期限。状态源不可用、`sounds` 缺失或环境不能播放时不报错，也不改变原有未读／桌面闪烁逻辑。
- **完成音的语义边界**：设置页沿用「已完成 · 收束」的名称，但 `complete` 只表示「观察到运行稳定回落到空闲」，不是 Host 的成功回执。源码能从状态表排除的失败是 `completionFailed === true` 的情况；已在主视图读过的失败、或未被状态表标成该字段的取消／失败，仍可能被当作一次回落。它也不等同于「新结果未读」，后者由上一组的待查看逻辑单独维护。
- **收件箱区分背景状态**：项目栈顶部的收件箱只汇总「待决策」和「待查看」，不把「运行中」算作待办。收件箱的计数与展开列表读同一组待查看数据，列表最多八行；运行中另作状态显示。信号来自已有客户端数据，不新增 rail 专属的 Host 查询接口。
- **循环任务只读**：rail 还通过 `loop-read` 或同源 `/__aura/loop` 读取循环任务，用于在会话上展示间隔与状态；读取结果保留可选的 `paused`／`pausedAt`。带 `paused:true` 的任务在会话徽标、悬停说明和顶部循环条的提示行显示「已暂停」，不再用旧的 `nextRunAt`／`awaitingDelay` 暗示接下来会触发；同一会话还有活动任务时，下一次时间只取自活动任务。缺少这些字段的旧任务按原行为显示。rail 不负责调度、暂停或写任务文件；调度、`loop_delay` 和任务归属属于 loop／Host。

## 手机远程与桌面桥

- `RemotePanel` 由帧级 `shell.overlay` 的 `RemotePopupHost` 按需挂载（实际 dialog 经 `ReactDOM.createPortal` 挂到 `document.body`，zIndex 1300，高于右侧 floating／fullscreen 浮层），不再是 `main` 槽位：`sidebar.panellist` 的 `PhoneIcon` 在最近的 `button`（含 More 菜单项）上以 capture 监听拦截行点击（`preventDefault`／`stopImmediatePropagation`），只打开模块内 `remotePopup` store；因此不会调用 `selectPanel`，也不会替换或卸载背后已选中的主面板。打开前会经公开的 `ctx.layout.toggleSidebar()` 收起仍展开的窄屏 drawer（只在 DOM 中存在未折叠的 `data-sidebar-drawer` 时）；来自 More 菜单的项还会先发送 Escape，关闭会压在 overlay 上方的 portal 菜单。弹窗依据一次真实 `remote-status` 决定初始状态：已有或在重连中的连接直接显示其二维码或重连状态，`retryExhausted` 显示失败与重试，只有 `idle` 才发起 `auto`；关闭只清 UI store、不中断连接，只有显式断开／重试才发送 `remote-stop`／`remote-retry`。`direct6` 还会读 `ipv6-status`，超时清掉旧二维码并保留重试，同时支持启动或撤销防火墙放行。二维码候选为局域网监听与公网隧道，手机入口按“跨网络可达的隧道优先、同层当前 origin 优先、延迟再次”的规则实测选路。HTTPS 页面可能被浏览器混合内容／本地网络访问政策限制而无法探测明文 HTTP 局域网；主路径不依赖 LAN 回退，页面本身由 HTTP 局域网地址进入时仍可回退或升级。若当前 origin 连续探测失败（5 秒间隔两次，`online`／`pageshow`／可见性事件立即处理），手机页用加载时缓存的候选迁移；至少有两个候选时才读取官方 `loginUrl()` 的 Host 级可重用登录链接。该 token 会出现在另一候选 origin 的导航 URL 中，有两种触发：当前 origin 连续失败后的迁移，或当前 origin 仍是健康的 HTTP LAN、但可达稳定隧道时的主动升级。它沿用原有机制，token 仅在页面内存；健康隧道不会被更快的局域网线路换走。原局域网、IPv6 直连、Cloudflare 隧道固定线路仍可用，收在默认折叠的「高级：固定单条线路（排查用）」中；自建中继卡仍禁用并说明尚未接入。弹窗只在 `capabilities.auto` 为真时展示高级线路；不支持自动选路的旧桌面壳不再有单独的模式选择页。上述行为由 `scripts/test-remote-single-entry.cjs`、`scripts/test-remote-popup.cjs` 的确定性页面/看守与弹窗状态机测试，以及 Rust `remote::` 测试覆盖，不等于真实手机、公网/蜂窝链路或 UAC 已验收。
- **桌面页才暴露桥**：`isDesktopPage()` 认启动器标记 `window.__AURAFOLIO_DESKTOP__ === true`，或以 Electron 用户代理识别桌面窗口。仅此时客户端才设置 `window.__aurafBridge` 的 `take/settle/enqueue`，由整个桌面壳取队列并应答。手机／局域网页不主动设置这个桥，也不会把桌面队列当作可用的传输。
- **手机端选路**：非桌面页可选注入官方 `remote.remoteConnection`，用其 `loginUrl()` 取得登录链接，再配合同源 `/__aura/candidates` 与 `/__aura/ping` 做候选线路探测和失败切换。它是手机页面的传输辅助，不是另一个远程服务端。没有该官方命名空间时不做这段切换。
- **其他边界**：客户端还含会话代码块中的本地路径双击入口：先由 `safeOpenPath` 做词法筛选，要求形如盘符绝对路径，拒绝 URL、UNC／设备前缀、尾部斜杠、基名中的冒号及 `.exe/.bat/.cmd/.ps1/.msi/.com/.scr` 七项扩展名，并要求基名有 1–10 位字母数字扩展名，再向桌面桥请求 `open`。这不是文件系统检查：它不确认目标实际是否为目录或位于工作区，客户端的七项拒绝也不覆盖 `.vbs`、`.js`、`.lnk`、`.jar` 等脚本宿主、快捷方式或可执行类型。请求到达已交付 Folio Desktop 0.3.3 的桌面桥后，`open` 使用明确的原生展示类型白名单（文档、数据、源码、图片），并核对工作区根归属和真实目标，拒绝未列出的类型；这些类型是被白名单排除，不是被客户端的七项规则或某个 21 项黑名单拒绝。21 项可执行扩展名黑名单属于历史 Electron／实验性 `launcher-tauri` 外壳，不是当前 Folio Desktop 的机制。客户端筛选不替代桌面桥，没有桥时相关入口不宣称成功。界面另有本地或自定义确认弹窗、崩溃错误收集及调试用探针；它们是源码中的客户端实现，不是 rail 的存储或服务接口。

## 交互与验证边界

客户端考虑了键盘焦点、对话框语义、`aria-*` 标签，以及 `prefers-reduced-motion`／core 的动效偏好；窄屏也会改变卡组布局。这些是已有实现，不是 WCAG 合规或本轮可访问性测试的结论。上述行为说明来自当前源码、清单、补丁和 locale 的静态核对；归档撤销流程与暂停循环任务的读取／展示另有 `scripts/test-rail-actions.cjs`、`scripts/test-rail-loop.cjs` 的 Node 层测试（前者用状态机与假时钟，不渲染真实 React DOM）。提示音的 `scripts/test-sound.cjs` 在 Node VM 中运行真实 core 与 rail tracker，但使用伪 Web Audio 和假时钟；另用一次性隔离 Chrome 页面验证设置组件渲染、真实 `AudioContext` 建图与调度（见 [提示音设计](../../../docs/SOUND.md#验证与未验范围)），那部分没有驱动完整 `AttentionWatcher`。未在安装版客户端、运行中的 Host、构建产物、真实手机或真实桌面桥验证，也未以真实 Session 数据驱动音频状态机；不把测试脚本或历史注释里的叙述当成真实界面与当前安装的验收证据。实时呈现、平台差异、手机真实配对、辅助功能行为，以及源码更新何时进入 Folio Desktop 候选和正在运行的 Host，仍需在允许运行和重启的窗口验证。
