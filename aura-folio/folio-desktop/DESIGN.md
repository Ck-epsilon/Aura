# Folio Desktop 0.3.2 设计

## 一句话

Folio 把「打开官方 DSH」做成本机一个安静、可靠的桌面入口。它拥有自己的窗口、启动状态、托盘入口和手机通路，但不拥有聊天、工具、权限、会话、模型或 Folio 增强的业务逻辑。

0.2.0 是独立于 DSH 的一句话任务界面，设计保存在 [DESIGN-0.2.0.md](DESIGN-0.2.0.md)。0.3.x 沿用 AuraFolio 原来的分工：官方 Web Host 是唯一产品运行时；桌面壳只为它提供原生桌面入口，并承载随包分发的增强。

## 进程与信任边界

| 部分 | 负责 | 明确不负责 |
|---|---|---|
| 官方 `dsh web` Host | 会话、消息、工具调用、模型、权限、插件加载、官方登录/设备目录 | 被 Folio 的私有状态机接管 |
| Rust 启动器 | 发现/启动/监管自己拥有的 Host；原生托盘、无边框窗、窄桥、手机进程、更新交接 | 调用模型、写聊天/工具实现、创建第二套账本 |
| 本地 React `src/` | 启动/恢复/已有 Host 提示，以及同一个 WebView 始终需要的三个窗控按钮 | 在官方就绪后继续做第二套聊天或设置 UI |
| 官方页面及注入的两小段脚本 | 官方 UI 自己运行；窗口控制/拖拽标记与桥队列投递 | 用自己的 React 根覆盖官方 DOM |
| `@aurafolio/*` 包 | 官方 Host 内的主题、项目栈、过程台账、工具展示、设置、输入增强等 | 变成 Rust 内的重复实现 |

只有一个 `main` WebView。`App.jsx` 用本地资源显示启动状态；进入 `ready` 后，Rust 把它导航至刚由官方 CLI 打印的 loopback 地址。启动被取消或失败时只允许回到本地 shell。原生桥和窗控初始化脚本进入这一 WebView；没有第二个隐藏模型进程、数据库或 Electron runtime。

## 一次启动

1. `host::try_find_hosts` 只读查找已有官方 Host。若发现，`LauncherView.phase = existingHost`，显示端口并停止后续准备工作。这一分支连 profile 字节也不碰。无法判断状态时同样不启动竞争 Host。
2. 无已有 Host 时，`dsh_setup::probe`/`classify` 读取当前用户的官方 CLI 与 bundle 的 `engines.dsh` 范围。缺失、损坏或不兼容都有明确本地错误与重试；启动器不暗装或强升官方 DSH。
3. `bootstrap` 解析安装资源中的九个包（bundle 与八个增强），调用官方 `dsh plugin` 路径准备共用的 `web` profile。它核对当前已知的随包依赖链接；这一步只链接随包增强。运行中不会把包复制进别人的私有目录或修改其他 profile。
4. 启动前再查一次，防止链接期间别的入口已经启动 Host。随后只派生一个自己的 `dsh --profile web --host 127.0.0.1 --port 0 --no-open`（由用户 PATH 的官方 `dsh` 执行，带 `DSH_HOME`），并在 90 秒内等待它打印可解析的 loopback URL。stdout 的带启动参数 URL 不写日志。官方 Host stderr 只在管道关闭时保留最后 12 条非空行（每行最多 400 字符），仅对部分令牌查询值和凭据请求头做有限替换；它不是全量 Host 日志，也不保证其余错误文本已脱敏。
5. 成功后记录精确 Origin，才让桥的 Host Origin 闸门放行；同一 WebView 导航到官方 URL，Rust 同时把端口/启动 material 交给手机远程子系统。失败会回收拥有的进程树并回到安全的本地恢复面。`spawn_host` 在启动子进程与登记所有权期间持有同一把状态锁：退出/更新交接要么先发生而不创建进程，要么随后取得已登记的子进程并结束其任务树。超时、失败与迟到等待者只可按自己的代次停止，不可取走更新回滚或重试后新起的 Host。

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

官方 Host 读到的九个包是 bundle 加八个它声明的增强；`bundle` 的 peerDependencies 逐项列出八个增强，资源清单也随包携带，因为只安装 bundle 不会替 profile 根自动落子包。插件的增强包版本是 0.1.x（当前 bundle 集合为 0.1.4），桌面壳是 0.3.2，两者不混写；Host 仍按官方插件机制加载它们。已退役的独立审查插件不再随包、不再声明，也没有桥操作或设置入口。

远程官方页面没有 Node/Electron 文件权限。Folio 在启动时绑定一个 loopback HTTP 控制端口和随机 32 字节令牌，把只负责收/结算 `window.__aurafBridge` 队列的 drainer 与窗控一起在文档脚本之前注入。桥：

- 校验令牌（定长常量时间比较）和当前官方 Origin，且要求 Origin 字段存在；Host 尚未就绪、缺 Origin 或其他来源都在令牌检查前拒绝。drainer 随初始化脚本进入同一个 WebView，所以信任边界是「受控页面来源 + 不泄露令牌」，并非把官方 Host 当作可抵抗任意同源脚本的隔离沙箱。
- 操作分成小范围明确枚举：`flash`/`clear`、`unread-read`/`unread-apply`、循环读取 `loop-read`、工作区文件 `read`/`write`/`stat`/`open`，以及 `remote-*`/`ipv6-*`。窗口动作走独立的 Tauri capability，不属于桥操作。未知操作明确失败，不存在通用 shell/exec。
- `read`、`stat`、`write`、`open` 共用 Host 登记的工作区范围：先做词法包含，再解析已有符号链接和目录联接及最近存在祖先，确认真实目标仍在根内；悬空链接、越界目标和不可解析路径拒绝。`stat` 先过范围闸门，拒绝时不透露存在性。写入按 `.aurafolio` 类型/扩展名限制并原子替换，有大小上限。`open` 使用原生类型白名单（文档/数据/源码/图片的明确扩展名），拒绝目录、未知扩展名及所有未列出的脚本宿主、安装器、快捷方式、可执行和带宏类型；HTML/SVG 作为浏览器内容允许，但不声称其脚本不活动。`write` 与 `open` 还逐段拒绝登记根以下的符号链接/重解析点，并在真实目标上再次应用完整写入策略或原生类型白名单，避免根内别名借 canonical 路径越过 `.aurafolio` 限制或把 `.txt` 链接指向 `.exe`。检查不是原子文件锁，不能消除检查与操作之间由同权限进程并发替换的窗口。`anchored.rs` 的句柄绑定与目录句柄实现已纳入 0.3.2，用于降低检查对象与后续操作对象不一致的风险；它仍不把同权限进程并发替换、攻击者拥有的目录或所有文件操作变成无条件原子安全保证。远程控制只调用 Rust `RemoteService`，不把任意命令/URL权限交给网页。
- 令牌只活在启动进程与 WebView 内存中；不得写入公开日志、截图、文档或测试输出。这个桥及远程 helper 的信任边界需要独立审查，单测通过不等于无漏洞认证。

## 原生托盘、手机远程、更新

**托盘**在 `setup_tray` 创建：显示窗口、「手机远程…」（只把主窗口取消最小化、显示并聚焦，不自动切换到手机面板或另造控制面板）、仅安装版可用的手动检查更新、退出。单实例插件收到第二次启动时显示/聚焦已有窗口。退出路径经过 `Launcher::shutdown`，它先停本进程远程和拥有的 Host 树；已有外部 Host 从不在此集合内。托盘行为与真实鼠标/通知区域仍是分开的验收项。

**手机远程**是 `remote.rs` 与 `remote/helper.rs` 的大块桌面能力：Caddy 对官方 Host 提供反代，同时也承载 Folio 的配对／登录 helper（`/__aura/*`，以及根路径带 `p=*` 的旧链接）；官方 Host 是它唯一代理的应用后端。cloudflared 提隧道，官方 token/cookie 完成浏览器登录，设备管理归官方 Device Hub。模式解析显式区分 tunnel、lan、auto、direct6 的后端与遗留状态分支；当前界面只提供 lan、direct6、tunnel 三张可用卡，自建 relay 卡禁用，auto 没有入口。启动、取消、Host 重启/停止的代次围栏、可重试错误、自动恢复、临时地址、二维码准备、吊销与清理均是状态机。Folio 自己生成的配对能力只在进程内存和当前会话中保留；`remote-state.json` 只写 `remotePref`、`remoteMode`、`remoteLanPort` 与 `direct6` 这四个偏好字段，自动选出的 IPv6 地址不持久化，读取旧候选的遗留配对字段时丢弃并重写为不含该字段的文件。随包配置把官方 authentication-token 登录 Cookie 的 `cookieMaxAgeDays` 设为 365（官方默认 30），官方校验与吊销仍然适用。0.3.2 默认构建忽略继承的测试环境覆盖；替换 Caddy／隧道命令与参数、期限或并发 Host 检查的入口只在显式启用的编译期 `folio-test-harness` 特性内，见[隐私政策](../docs/PRIVACY.md)。helper 证书/绑定、cookie 属性、WebSocket/Origin、公网 URL 与设备回收都会影响安全；测试只能证明受控状态和局部协议，不能代替真实手机、防火墙或 UAC。

**更新**仅由托盘手动触发，`updater.rs` 调 Tauri updater 插件，下载/安装各需确认。配置内嵌 minisign 公钥并要求签名版本一致，feed 位于独立 `folio-desktop-feed`。交接前只停拥有的进程，安装器无法启动时恢复 Host；安装器启动后的 NSIS 行为不回滚。`cleanup_stale_update_dirs` 只清理本应用命名且非 reparse point 的旧临时目录。0.3.2 的公开包由 GitHub Actions 生产签名、独立验签、哈希/版本门控后发布到 `folio-desktop-feed`；旧 feed 或本地自签不能证明该次发布。0.3.1 仅有本地生产密钥签名、安装与回滚历史，未上传公开 feed。

## 数据、恢复与可验证性

Rust 启动器日志是纯文本诊断，每条消息最多保留前 1,000 个字符（时间戳另计），但运行中的活文件没有硬性总量上限，只在启动时尝试把超过 2 MiB 的旧文件轮转到 previous；它不是脱敏文本，可能包含路径、端口、地址和 CLI 错误。Host stderr 的有限尾部与有限替换规则见上文，也不保证脱敏。日志不主动写 Host URL 启动令牌、桥令牌、配对 QR 内容。错误恢复先保留用户数据，不“修复”数据库或重置 profile。正常退出会回收本进程拥有的官方 Host、远程 helper 等子进程。0.3.2 的 `owned_process.rs` 用 Windows Job Object `OwnedChild` 先挂起创建、确认线程并分配作业、再恢复，以 kill-on-close 监管自主启动的 Host、Caddy、隧道、超时探针与定时 IPv6 命令；无法确认归属就不运行。短时 `.output()`/`.status()` 探测、安装器本身、非 Windows 构建以及所有者自身被强杀时的极端竞争不属于同等交付保证；历史 0.3.1 的 `taskkill /T /F` 与仅 `kill` 的局限不描述当前保证。启动失败留下的不完整远程状态下次可恢复，不当作成功。

验证分层写清楚：纯函数/状态机 Rust tests；Node 对启动界面状态、窗控动作和脚本静态边界；Vite 真正生成内嵌 dist；Tauri NSIS 产物做安装后的真实入口检查；隔离 debug/installed 实例做系统鼠标与可访问性操作；最后核对 live Host PID、端口、profile 指纹未被验证过程改写。任何未实跑的升级签名、手机/UAC 或发布者信誉都保留为未验项，不用旧版、调试或单元测试结果填补。
