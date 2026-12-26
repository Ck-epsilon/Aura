# Folio Desktop 0.3.5 设计

## 一句话

Folio 把「打开官方 DSH」做成本机一个安静、可靠的桌面入口。它拥有自己的窗口、启动状态、托盘入口和手机通路，但不拥有聊天、工具、权限、会话、模型或 Folio 增强的业务逻辑。

0.2.0 是独立于 DSH 的一句话任务界面，设计保存在 [DESIGN-0.2.0.md](DESIGN-0.2.0.md)。0.3.x 沿用 AuraFolio 原来的分工：官方 Web Host 是唯一产品运行时；桌面壳只为它提供原生桌面入口，并承载随包分发的增强。

## 进程与信任边界

| 部分 | 负责 | 明确不负责 |
|---|---|---|
| 官方 `dsh web` Host | 会话、消息、工具调用、模型、权限、插件加载、官方登录/设备目录 | 被 Folio 的私有状态机接管 |
| Rust 启动器 | 发现/启动/监管自己拥有的 Host；原生托盘、无边框窗、窄桥、手机进程、更新交接 | 调用模型、写聊天/工具实现、创建第二套账本 |
| 本地 React `src/` | 启动/恢复/已有 Host 提示、主窗口窗控，以及应用自有更新窗的本地 `?surface=update` 界面 | 在官方就绪后继续做第二套聊天或设置 UI，或在官方 DOM 上覆盖更新面板 |
| 官方页面及注入的两小段脚本 | 官方 UI 自己运行；窗口控制/拖拽标记与桥队列投递 | 用自己的 React 根覆盖官方 DOM |
| `@aurafolio/*` 包 | 官方 Host 内的主题、项目栈、过程台账、工具展示、设置、输入增强等 | 变成 Rust 内的重复实现 |

主窗口只有一个长期存在的 `main` WebView。`App.jsx` 用本地资源显示启动状态；进入 `ready` 后，Rust 把它导航至刚由官方 CLI 打印的 loopback 地址。启动被取消或失败时只允许回到本地 shell。原生桥和窗控初始化脚本进入这一 WebView，不进入更新窗。用户手动检查更新时另有短命的 `folio-updater` 原生 WebView，加载同一个随包前端的本地 `?surface=update`；它由 Folio 创建并只承载自己的 React 更新界面，不覆盖官方 Host DOM，不启动第二个 Host 或模型进程。更新窗关闭后只剩主窗口。

## 一次启动

1. `host::try_find_hosts` 只读查找已有官方 Host。若发现，`LauncherView.phase = existingHost`，显示端口并停止后续准备工作。这一分支连 profile 字节也不碰。无法判断状态时同样不启动竞争 Host。
2. 无已有 Host 时，`dsh_setup::probe`/`classify` 读取当前用户的官方 CLI 与 bundle 的 `engines.dsh` 范围。缺失、损坏或不兼容都有明确本地错误与重试；支持范围内的版本直接沿用，启动器不暗装或强升官方 DSH。只有当前版本低于支持范围且入口经确认是 npm 管理的全局安装时，才通过现有 npm 只读查询该官方包的 `latest` 元数据（沿用 npm 配置的 registry），并仅在目标满足 bundle 范围且当前 Node 满足其引擎要求时显示升级 offer；检测失败或无所有权只说明原因。
3. `bootstrap` 解析当前项目中的九个包（bundle 与八个增强，含 `terminologize`；Loop 已移除），调用官方 `dsh plugin` 路径准备共用的 `web` profile。它核对当前已知的随包依赖链接；这一步只链接随包增强。运行中不会把包复制进别人的私有目录或修改其他 profile。
4. 启动前再查一次，防止链接期间别的入口已经启动 Host。随后只派生一个自己的 `dsh --profile web --host 127.0.0.1 --port 0 --no-open`（由用户 PATH 的官方 `dsh` 执行，带 `DSH_HOME`），并在 90 秒内等待它打印可解析的 loopback URL。stdout 的带启动参数 URL 不写日志。官方 Host stderr 只在管道关闭时保留最后 12 条非空行（每行最多 400 字符），仅对部分令牌查询值和凭据请求头做有限替换；它不是全量 Host 日志，也不保证其余错误文本已脱敏。
5. 成功后记录精确 Origin，才让桥的 Host Origin 闸门放行；同一 WebView 导航到官方 URL，Rust 同时把端口/启动 material 交给手机远程子系统。失败会回收拥有的进程树并回到安全的本地恢复面。`spawn_host` 在启动子进程与登记所有权期间持有同一把状态锁：退出/更新交接要么先发生而不创建进程，要么随后取得已登记的子进程并结束其任务树。超时、失败与迟到等待者只可按自己的代次停止，不可取走更新回滚或重试后新起的 Host。

**受保护的显式 DSH 升级。** `begin_upgrade` 是唯一写入官方 DSH 的入口，且只在用户按下“备份并升级 DSH”后从升级 offer 进入。写入前再次确认没有官方 Host、真实版本仍与计划一致。`dsh_upgrade::apply_upgrade` 在 `%APPDATA%\dev.aurafolio.folio\backups\dsh-upgrades` 建立快照：DSH home 除顶层 `cache`、`logs`、`.tmp`、`tmp` 外的全部持久条目，以及完整旧 package tree 和 shim；manifest 记录 SHA-256 与链接清单，读回验证通过后才在同一 npm 前缀安装官方 `latest`，并用真实入口重探目标版本。安装失败只从备份恢复旧程序，不回滚 DSH 数据。安装后的版本不符，或 Host 就绪前的准备失败，会从已校验快照恢复程序与数据并重探；如果另一个 Host 已出现或无法确认 Host 状态，Folio 不做自动恢复，保留新程序、状态与备份并停止，避免覆盖另一个 Host 可能正在使用的数据。Host 就绪后的写入不自动回退，备份始终保留供人工恢复。

**一次性默认官方插件。** 没有已有 Host 时，`bootstrap` 链接随包增强后由 `profile_defaults::apply_once` 在 `profiles/web/package.json` 的 selections 中一次性加入官方可选 `@deepseek-ai/dsh-timeline` 与 `@deepseek-ai/dsh-experimental-session-search`。`%APPDATA%\dev.aurafolio.folio\dsh-default-bundles-v1.json` 按规范化的 DSH home 记录；已有记录后不再写 profile，因此用户之后删除这两个选择会被尊重。profile 缺失、损坏或不安全时拒绝写入并阻断，已有官方 Host 的只读分支不调用它。升级后如果 home 从备份回滚，本次 ledger 记录会撤销。

`choose_home` 默认 `~/.dsh`，显式 `DSH_HOME` 优先。0.3.x 不采用 0.1/0.2 的私有 home，不改写或清空它们曾用的 SQLite 资料。代次编号使迟到的旧启动、旧 Host 离线与旧远程回调不能作用到新一次启动。

## 无边框窗不能只是「去掉标题栏」

`WebviewWindowBuilder` 使用 `decorations(false)` 和 `shadow(false)`、初始 1280×820、最小 920×640。绘制窗框是产品行为，必须同时保留输入能力：

- **本地页：** React `WindowChrome` 提供最小化、最大化/还原、关闭按钮，顶部 38px 为可拖动区；原生 Tauri window 权限只在本地 capability。`src/launcher.css` 给内容留出顶部空间，不盖住标题/按钮。
- **官方页：** `window_chrome.rs` 把共享 CSS/JS 注入初始文档。脚本仅在顶层 loopback 官方页运行；`127.0.0.1` 任意端口是官方 Host 导航后的来源，`tauri.localhost`/Vite 开发来源由本地 shell 自己负责，不重复绘制。它追加三个真实可聚焦 `<button>`，用窗口标签 `main` 调用 Tauri 内置窗口命令，并在 resize 时重读最大化状态更新图标/中文无障碍标签。
- **官方页的拖动：** 官方顶栏保留自己的 DOM，不替换 React。给顶部可见 `header` 加 `data-tauri-drag-region="deep"`，空白区由 Tauri 自带监听器调用 `start_dragging`；双击走原生 `internal_toggle_maximize`。这是需要真实按住、移动、释放的系统手势，不能用浏览器 `.click()` 或一条 `invoke resolved` 冒充。边缘调整大小继续由 Windows 原生窗框处理。
- **避让：** 只给顶栏右侧预留 160px gutter；右侧边栏等顶端操作若落在控制按钮区域，则给其紧凑 action 组加 144px margin，按钮本身不移动出可点区。只在官方页尚未存在合格顶栏（例如加载/错误状态）时显示透明 fallback rail；不平时不拦截官方点击。
- **窄权限：** `capabilities/official-window-controls.json` 只对 `main`、`local:false`、`remote.urls = http://127.0.0.1:*/*` 开放 `minimize`、`toggle-maximize`、`close`、`start-dragging`、`internal-toggle-maximize`、`is-maximized` 六个操作。没有 `core:default`、文件、shell、对话或启动器自定义命令。这个受信来源到原生最小能力的映射是独立的审查对象，不能因为按钮能点就认为权限已经足够窄。

不把最大化/还原状态存在某个插件内存，而由原生窗口 `is_maximized` 回答；窗口可能已被系统手势、托盘或快捷键改变。

## 随包插件与本地桥

0.3.5 发布配置中，官方 Host 读到十个包（bundle 加九个它声明的增强）；当前源码已移除 `@aurafolio/loop`，剩下九个包（bundle 加八个增强）。`bundle` 的 peerDependencies 逐项列出当前八个增强，资源清单也随包携带，因为只安装 bundle 不会替 profile 根自动落子包。已发布增强包版本是 0.1.x（bundle 集合为 0.1.4），桌面壳是 0.3.5，两者不混写；Host 仍按官方插件机制加载它们。本轮源码把 `@aurafolio/handoff` 升为 0.2.0，尚未进入上述发布产物。已退役的独立审查插件和 Loop 插件不再随包、不再声明，也没有桥操作或设置入口。

远程官方页面没有 Node/Electron 文件权限。Folio 在启动时绑定一个 loopback HTTP 控制端口和随机 32 字节令牌，把只负责收/结算 `window.__aurafBridge` 队列的 drainer 与窗控一起在文档脚本之前注入。桥：

- 校验令牌（定长常量时间比较）和当前官方 Origin，且要求 Origin 字段存在；Host 尚未就绪、缺 Origin 或其他来源都在令牌检查前拒绝。drainer 随初始化脚本进入同一个 WebView，所以信任边界是「受控页面来源 + 不泄露令牌」，并非把官方 Host 当作可抵抗任意同源脚本的隔离沙箱。
- 操作分成小范围明确枚举：`flash`/`clear`、`unread-read`/`unread-apply`、工作区文件 `read`/`stat`/`open`，以及 `remote-*`/`ipv6-*`。窗口动作走独立的 Tauri capability，不属于桥操作。桥没有工作区文件写入操作；旧的 `.aurafolio` 侧车和根 `AGENTS.md` 写入范围、协议与请求分支已经移除，未知操作明确失败，不存在通用 shell/exec。
- `read`、`stat`、`open` 共用 Host 登记的工作区范围：先做词法包含，再解析已有符号链接和目录联接及最近存在祖先，确认真实目标仍在根内；悬空链接、越界目标和不可解析路径拒绝。`stat` 先过范围闸门，拒绝时不透露存在性。读取与 `open` 不授予写入权限。`open` 使用原生类型白名单（文档/数据/源码/图片的明确扩展名），拒绝目录、未知扩展名及所有未列出的脚本宿主、安装器、快捷方式、可执行和带宏类型；HTML/SVG 作为浏览器内容允许，但不声称其脚本不活动。`open` 还逐段拒绝登记根以下的符号链接/重解析点，并在真实目标上再次应用原生类型白名单，避免根内别名把 `.txt` 链接指向 `.exe`。检查不是原子文件锁，不能消除检查与操作之间由同权限进程并发替换的窗口。`anchored.rs` 的句柄绑定与目录句柄实现用于降低检查对象与后续读取对象不一致的风险；它仍不把同权限进程并发替换、攻击者拥有的目录或所有文件操作变成无条件原子安全保证。工作区交接文档不经过这个桥：`@aurafolio/handoff` 通过官方 Host 的同源认证接口只映射当前注册工作区根的两个固定文件名。`AGENTS.md` 由用户显式保存；当前源码分支的 `HANDOFF.md` 还会在普通顶层轮次收尾时由 Host 内的插件调用模型路由，经同一服务端保存函数自动保存带正文和元数据哈希校验的自动区块，生成期间磁盘有变化则放弃。远程控制只调用 Rust `RemoteService`，不把任意命令/URL权限交给网页。
- 令牌只活在启动进程与 WebView 内存中；不得写入公开日志、截图、文档或测试输出。这个桥及远程 helper 的信任边界需要独立审查，单测通过不等于无漏洞认证。

## 原生托盘、手机远程、更新

**托盘**在 `setup_tray` 创建：显示窗口、「手机远程…」（只把主窗口取消最小化、显示并聚焦，不自动打开手机远程弹窗或另造控制面板）、安装版可切换的开机启动、恢复关窗询问、打开诊断日志、仅安装版可用的手动检查更新、退出。单实例插件收到第二次启动时显示/聚焦已有窗口。退出路径经过 `Launcher::shutdown`，它先停本进程远程和拥有的 Host 树；已有外部 Host 从不在此集合内。托盘行为与真实鼠标/通知区域仍是分开的验收项。

**关窗是意图，退出是操作。** 默认 `closeAction=ask` 时，`close_prompt` 在窗口的 `CloseRequested` 上先阻止关闭，再让工作线程显示原生 TaskDialog：主按钮最小化到托盘、次按钮退出 Folio，另有默认不勾的“记住我的选择”。关闭对话框或按 Esc 返回 `ask`，窗口保持打开，不写偏好。勾选记住时先经 `Preferences::set_close_action` 原子写盘；失败则回滚内存值并显示错误，不隐藏/退出。最小化只隐藏窗口，使拥有的 Host 与远程继续运行；退出选择先 `Launcher::shutdown` 再 `app.exit(0)`。托盘的 `关闭窗口时重新询问` 写回 `ask`。托盘退出、程序化退出和更新器交接不经过关窗询问，所以不会把更新需要的退出误解释成隐藏。提示期间用进程内 guard 防止重复弹窗；Win32 TaskDialog 调用和保存失败的错误对话框都在工作线程，避免阻塞窗口事件循环。

**开机启动以操作系统状态为准。** `autostart` 只为安装版开放：`is_enabled` 读取当前用户的 Run 值并与当前 exe 生成的带引号命令比较，还检查可能单独禁止启动的 `Explorer\StartupApproved\Run` 同名记录。该未公开记录的首字节最低位按已知约定解释：偶数允许、奇数禁用；缺失视为允许，空记录或读取失败保守地不算开启。启用先写 Run，再删除本应用的 StartupApproved 记录，否则任务管理器留下的禁用态仍会阻止登录启动；删除 Run 是关闭。muda 的 Windows CheckMenuItem 会先翻转自己的存储状态再发事件，所以回调读到的勾选已是用户请求值，不能再次取反。`set_enabled` 返回后，`toggle_auto_start` 无论 API 成败都回读注册表，以实际状态更新 CheckMenuItem 和 `settings.json` 辅助镜像。回读已达请求状态且 API 成功不弹提示；API 报错但回读已达请求状态表示部分步骤留下警告，记 `completed_with_warning` 并告知已生效但有错误；API 成功但回读不符记 `ineffective`，两者都失败记 `failed`，这两种不符才报未达到请求状态。提示是非阻塞原生框，`autoStart` 镜像不决定注册表是否启用。这里不注册服务、计划任务、机器级启动项或自动接管其它安装的启动项；便携版不写 Run，也不修改 StartupApproved。

**手机远程**是 `remote.rs` 与 `remote/helper.rs` 的大块桌面能力：Caddy 对官方 Host 提供反代，同时也承载 Folio 的配对／登录 helper（`/__aura/*`，以及根路径带 `p=*` 的旧链接）；官方 Host 是它唯一代理的应用后端。cloudflared 提隧道，官方 token/cookie 完成浏览器登录，设备管理归官方 Device Hub。模式解析显式区分 tunnel、lan、auto、direct6；侧栏「手机远程」不再打开独立页面或切换主面板，而是在当前主视图之上直接弹出单一 `auto` 二维码（`/__aura/smart`），原主面板保持挂载；关闭弹窗留在原视图且不中断连接，固定 lan／direct6／tunnel 保留在弹窗内默认折叠的高级区，自建 relay 卡仍禁用。`remote/smart-page.js` 和 rail 的手机看守共用“稳定线路优先”的选路：跨网络可达的 tunnel（direct6 中为 ipv6）优先于更快的局域网，不会在稳定线路健康时跳到 LAN-only origin。HTTPS 页面可能被浏览器混合内容／本地网络访问策略限制而无法 fetch 明文 HTTP 局域网；主路径不依赖 LAN 回退，原本以 HTTP 局域网地址进入的页面仍可回退或升级。当前 origin 连续失败时用缓存候选迁移，健康 HTTP LAN 页在稳定隧道可达时也可主动升级；两种跨 origin 迁移仅在至少两个候选时读取既有官方 `loginUrl()` 的可重用登录链接，token 只驻留内存并按原官方 token-login 机制用于另一候选 origin 的导航 URL，不改变权限、cookie 属性与配对码；健康隧道不会被更快 LAN 换走。启动、取消、Host 重启/停止的代次围栏、可重试错误、自动恢复、临时地址、二维码准备、吊销与清理均是状态机。Folio 自己生成的配对能力只在进程内存和当前会话中保留；`remote-state.json` 只写 `remotePref`、`remoteMode`、`remoteLanPort` 与 `direct6` 这四个偏好字段，自动选出的 IPv6 地址不持久化，读取旧候选的遗留配对字段时丢弃并重写为不含该字段的文件。随包配置把官方 authentication-token 登录 Cookie 的 `cookieMaxAgeDays` 设为 365（官方默认 30），官方校验与吊销仍然适用。0.3.5 默认构建忽略继承的测试环境覆盖；替换 Caddy／隧道命令与参数、期限或并发 Host 检查的入口只在显式启用的编译期 `folio-test-harness` 特性内，见[隐私政策](../docs/PRIVACY.md)。helper 证书/绑定、cookie 属性、WebSocket/Origin、公网 URL 与设备回收都会影响安全；测试只能证明受控状态和局部协议，不能代替真实手机、防火墙或 UAC。

**更新**仅由托盘手动触发，只有安装版可用；启动时不检查，也不在后台自动检查。`updater.rs` 调 Tauri updater 插件，配置内嵌 minisign 公钥并要求签名版本一致，feed 位于独立的 `folio-desktop-feed`。`update_window.rs` 创建应用自有的 `folio-updater` 窗及修订号递增的 `UpdateView`，只通过 `emit_to` 把视图形状送到该窗；React 初读 `updater_state`，再以 `updater_action` 交回已展示快照里的动作 id。后端只接受当前最新且该阶段提供的 `download`、`install`、`dismiss`，确认是一次性的，旧确认与重复点击不会生效；窗控标签由后端校验。更新 capability 只给这个窗 `core:event:default` 与 `core:window:allow-start-dragging`，不授予文件系统、对话框、shell、进程或主窗命令。便携版不打开更新流程，直接说明只有安装版可用；检查或下载失败的提示也没有伪造成功按钮。`show_error_and_wait` 等视图在用户关闭前保留原因。交接前只停拥有的进程；安装器无法启动时请求 Launcher 的监管器重新启动自有的官方 Host，这只证明已请求恢复（成功入队不等于 Host 已经就绪），提示不声称恢复完成；安装器启动后的 NSIS 行为不回滚。`cleanup_stale_update_dirs` 只清理本应用命名且非 reparse point 的旧临时目录。0.3.5 的公开包由 GitHub Actions 生产签名、独立验签、哈希/版本门控后发布到 `folio-desktop-feed`；旧 feed 或本地自签不能证明该次发布。0.3.1 仅有本地生产密钥签名、安装与回滚历史，未上传公开 feed。

**更新不是一张原生对话框。** `download_progress.rs` 只保留测量与有界回调，按 updater 实际给出的块长度在原子计数器中累计；总长度只取自 `Content-Length`。总长未知时持久保留 `total: None` 与不限定进度条，不显示百分比或剩余时间；已知时百分比截断到 0–100。下载、校验、就绪、安装交接与错误映射为不同 `UpdateView`；插件的下载回调先停止接收，之后才验签，因此 UI 单列“正在校验更新签名”，保留已接收字节但换成不限定进度，不把无法按百分比测量的校验画成确定百分比。只有插件验签成功返回后才进入就绪确认，文案明确尚未安装；插件完成安装交接才进入“正在启动安装器”，不以已接收 100% 声称通过校验或已安装。下载 future 当前不支持取消，忙碌阶段没有动作按钮且关闭请求被忽略；只有已是最新、可用、验签就绪或失败的快照提供 `dismiss`，Esc 与关闭图标也必须经后端允许才生效。发现版本默认聚焦“下载更新”，就绪确认默认聚焦次按钮“稍后”，避免回车直接安装；下载与验签不会偷走用户焦点。视觉在 `UpdateApp.jsx`/`updater.css` 中复用构成主义的工业墨、骨白、朱砂、黄铜、4rem 网格与压缩展示字（直角），支持浅深色、窄窗与 reduced motion；发布说明是 React 文本节点，不注入原始 HTML。诊断日志的阶段由后端报告，已知总长时每个百分点桶记一次，未知时每 MiB 记一次，绘制另设 256 KiB 桶以限制刷新；详见下一节。

## 数据、恢复与可验证性

Rust 启动器文本日志每条最多保留前 1,000 个字符（时间戳另计），但运行中的活文件没有硬性总量上限，只在启动时尝试把超过 2 MiB 的旧文件轮转到 previous；它不是脱敏文本，可能包含路径、端口、地址和 CLI 错误。Host stderr 的有限尾部与有限替换规则见上文，也不保证脱敏。日志不主动写 Host URL 启动令牌、桥令牌、配对 QR 内容。错误恢复先保留用户数据，不“修复”数据库或重置 profile。正常退出会回收本进程拥有的官方 Host、远程 helper 等子进程。0.3.5 的 `owned_process.rs` 用 Windows Job Object `OwnedChild` 先挂起创建、确认线程并分配作业、再恢复，以 kill-on-close 监管自主启动的 Host、Caddy、隧道、超时探针与定时 IPv6 命令；无法确认归属就不运行。短时 `.output()`/`.status()` 探测、安装器本身、非 Windows 构建以及所有者自身被强杀时的极端竞争不属于同等交付保证；历史 0.3.1 的 `taskkill /T /F` 与仅 `kill` 的局限不描述当前保证。启动失败留下的不完整远程状态下次可恢复，不当作成功。

`diagnostics.rs` 是本地操作记录的首个切片，不是完整追踪平台：`folio-operations.jsonl` 每行一条带版本、毫秒时间、operation、id、phase 和计数字段的 JSON；同一 update id 连接检查、下载进度、验签、确认/拒绝、安装交接与返回/失败，关窗和开机操作也有独立 id。进程内另有递增序号避免同一毫秒内同种操作撞 id。安装失败的 `rollback_attempted` 只表示已请求恢复，并未验证 Host 已恢复。进度只在百分比桶或未知总长每 MiB 改变时记一条，避免每个网络块都写盘。已知调用点只传版本、字节数、布尔、固定阶段和固定错误类别，不传网络错误原文、URL、响应、令牌或用户资料；不是任意日志转发口。追加在互斥锁内同步完成，每个事件单独一行，失败不影响主操作。仅在启动时把超过 2 MiB 的活文件轮转并替换旧一代；两次启动之间的活文件仍可超过阈值。记录不联网上传，托盘打开日志目录。它未覆盖 Host/插件的全链路，也没有跨进程 trace、取消标识、恢复动作或导出包；下一阶段见[升级保障提案](../docs/upgrade-assurance.md)。

验证分层写清楚：纯函数/状态机 Rust tests；Node 对启动界面状态、窗控动作和脚本静态边界；Vite 真正生成内嵌 dist；Tauri NSIS 产物做安装后的真实入口检查；隔离 debug/installed 实例做系统鼠标与可访问性操作；最后核对 live Host PID、端口、profile 指纹未被验证过程改写。任何未实跑的升级签名、手机/UAC 或发布者信誉都保留为未验项，不用旧版、调试或单元测试结果填补。
