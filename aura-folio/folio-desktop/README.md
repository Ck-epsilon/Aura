# Folio Desktop 0.3.6

Folio 是 Windows x64 上官方 DeepSeek Harness（DSH）Web 的桌面入口。窗口用 **Tauri 2 + React + Rust**；对话、工具、权限、会话、模型选择和插件加载仍由同一个官方 DSH Host 负责。Folio 不自带模型、不另开聊天界面，也不再有独立的任务、依据或 SQLite 账本。

0.2.0 的「安静旅程」已归档为[历史说明](RELEASE-0.2.0.md)与[历史设计](DESIGN-0.2.0.md)。0.3.0 不读取、迁移或删除旧 Folio 账本。

> 本说明描述 0.3.6 的当前源码与已发布 0.3.5 的历史范围。当前源码已移除 Loop；0.3.3 及更早版本的签名安装包、公开收据和历史验证范围见各版发布说明；本版的最终公开证据以对应的 GitHub Actions 运行、[folio-desktop-feed](https://github.com/Ck-epsilon/Aura/releases/tag/folio-desktop-feed) 清单与独立校验为准。

> **发布与源码边界：** 已签名 0.3.5 的安装资源是 `@aurafolio/bundle` 加九个增强（含 `terminologize` 和当时发布的 `loop`），发布记录见 [RELEASE-0.3.5.md](RELEASE-0.3.5.md)，其中 Loop 的历史说明见 [RELEASE-0.3.3.md](RELEASE-0.3.3.md)。当前源码已移除 `@aurafolio/loop`、Folio `/loop`、`loop_delay`、`loop-read`、`/__aura/loop` 和 rail 的循环展示，当前清单为 bundle 加九个增强（包含 `dafeiyu`）；旧 profile 的受管 Loop 链接由启动迁移清理。源码与隔离浏览器记录不等于每台机器已安装升级，安装验收仍由用户在本机确认。

## 打开之后

1. **先看有没有官方 Host 在运行。** 若已有一个，Folio 停在只读提示页，显示它的回环端口，不停止、重启或改写它，也不会向它注入本次增强。若没有，Folio 检查当前用户可用的官方 `dsh`，再让官方 CLI 把随包插件链接到共用的 `web` profile，最后由 Folio 启动并监管一个属于自己的 `dsh web` Host。正常启动不会同时拉起第二个 Host。
2. **启动页是 Folio 自己的 React 界面。** 它只显示检查、准备、启动、等待或失败恢复；准备完成后，同一个 WebView 导航到刚才那个官方 Host 的回环地址。正在用或可重试的失败会在本地界面说明原因，环境缺失或不兼容不会偷偷安装或升级官方组件；版本低于支持范围且可确认 npm 所有权时，只有用户显式点击升级按钮才会开始受保护升级。
3. **看到的是官方界面，加上随包增强。** 当前源码中官方 Host 加载 `@aurafolio/bundle` 及清单里的九个增强包：`rail`、`cardea`、`tools`、`theme`、`settings`、`core`、`handoff`、`terminologize`、`dafeiyu`。`handoff` 在 Folio「交接」面板中编辑工作区根的 `HANDOFF.md` 与 `AGENTS.md`，官方指令加载器负责读取；当前源码分支会在普通顶层轮次收尾时额外调用模型，自动整理并写入 `HANDOFF.md`（不在已签名 0.3.5 包内，会把 role／source 为 `user/user` 和 `assistant/model` 的文字块、已有交接再次发给当前模型提供方；`user` 是来源类别，可能包括官方插件生成的续跑／附注，不是亲手输入的证明；不发送其他来源注入的规则或运行时上下文）。当前源码中的 `terminologize` 在输入区工具栏提供「术语化」按钮，点开独立弹窗查看本包内置的 `reframe → sharpen` 两步状态，手动修改后显式发送；不拦截原生发送，也不读取或依赖 pstack 技能。这套弹窗流程从 0.3.5 的签名安装包开始发布，本版说明见 [RELEASE-0.3.5.md](RELEASE-0.3.5.md)。聊天、模型循环、权限、会话与插件插槽仍由官方实现。另一个试验目录 `@aurafolio/folio` 不在安装资源内。
4. **无边框窗口由 Folio 接管窗框。** 本地启动/恢复页和官方页面右上角都有最小化、最大化/还原、关闭三个真实按钮。拖动官方 Host 顶栏的空白区可移动窗口，双击可切换最大化，拖边缘仍交给 Windows 调整大小。Folio 给官方顶栏预留右侧空间，右侧边栏展开时的操作组也会让位，不替换官方按钮。官方页面尚未画出顶栏时，只在顶部提供隐形拖动条。外观和权限边界见[设计说明](DESIGN.md)。

## 受保护的官方 DSH 升级与默认插件

- **先只读检测。** 只有当前 `dsh` 版本低于 Folio 支持范围，且命令入口经 npm 所有权与该前缀下 package.json 核对确认为 npm 管理的全局安装，Folio 才在启动时通过现有 npm 只读查询该官方包的 `latest` 元数据（沿用 npm 配置的 registry），并仅在目标满足 bundle 的范围与当前 Node 的引擎要求时显示“备份并升级 DSH”。缺失、检测失败或其他工具管理的入口只说明原因，不由 Folio 改写。支持范围内的版本直接沿用，不提示升级；发现已有官方 Host 时仍只读，不检测或修改其安装。
- **只有点按钮才写入。** 点击后先再次确认没有官方 Host 运行且真实 `dsh --version` 仍是先前版本。随后将 DSH 持久数据（除顶层 `cache`、`logs`、`.tmp`、`tmp` 外的全部条目）连同旧程序树和 shim 复制到 `%APPDATA%\dev.aurafolio.folio\backups\dsh-upgrades`；清单记下文件、字节与 SHA-256，备份读回校验通过后才在同一个 npm 前缀运行 `npm install --global … @deepseek-ai/dsh@<计划目标版本>`。之后以真实 `dsh --version` 重探目标版本，再继续原有的插件准备与 Host 启动。
- **失败与数据边界。** npm 安装失败只恢复旧程序，不回滚 DSH 数据。安装成功后的版本不符会恢复旧程序与数据；Host 就绪前的准备失败也尝试从校验过的快照恢复两者，并在恢复后重探。若此时另一个 Host 出现或状态无法确认，则不自动恢复，以免覆盖该 Host 正在使用的数据；Host 就绪后的写入不自动回退。顶层的 `cache`、`logs`、`.tmp`、`tmp` 不在备份中；成功恢复 home 会用快照整体替换当前 home，因此这些排除项的当前内容会被移除而不会放回。备份始终保留，未加密，可能含会话和凭据；其保留与清理由用户决定。
- **一次性官方插件默认值。** 没有已有 Host 且由 Folio 准备与启动时，Folio 会在共用 `web` profile 的选择尚未包含它们时加入 `@deepseek-ai/dsh-timeline` 与 `@deepseek-ai/dsh-experimental-session-search`，并以 `%APPDATA%\dev.aurafolio.folio\dsh-default-bundles-v1.json` 按规范化 DSH home 记录一次。此后用户删除任一项选择不会被重新加回；对无法读取或不符合安全形状的 profile 会拒绝写入并阻断启动。已有官方 Host 的启动分支不执行这一步。

## 托盘、手机与更新

- **原生托盘。** 右键或菜单键打开托盘菜单：`显示 Folio`、`手机远程…`、`开机自动启动`、`关闭窗口时重新询问`、`打开诊断日志…`、`检查更新…`、`退出 Folio`。左键托盘图标也显示并聚焦窗口。`手机远程…` 只把主窗口取消最小化、显示并聚焦，不自动打开手机远程弹窗，也不另造一套手机控制面板；入口和二维码弹窗在官方界面的 `rail` 内。
- **关闭、后台与退出。** 第一次点窗口关闭按钮会询问：这次「最小化到托盘」还是「退出 Folio」，可勾选记住选择；直接关掉询问或按 Esc 会保持窗口打开，不会替用户选一项。记住「最小化到托盘」后，关闭只隐藏窗口，Folio、它拥有的官方 Host 与手机远程继续运行；记住「退出 Folio」后，关闭会回收本进程拥有的 Host 与手机远程再退出。托盘 `关闭窗口时重新询问` 会清除已记住的选择（`settings.json` 的 `closeAction` 回到 `ask`）。托盘 `退出 Folio` 始终直接退出，不弹关闭询问。0.3.5 的 Windows 构建用每子进程一个 kill-on-close Job Object 监管自主启动的 Host、Caddy、隧道、安装超时探针和定时 IPv6 命令：先挂起创建，确认线程并分配到作业后才恢复；准备失败会回收根进程。短时 `.output()`/`.status()` 探测、安装器本身、非 Windows 构建与强制终止所有者进程时的极端竞争不在同等保证内，仍须查[设计说明](DESIGN.md)与[隐私政策](../docs/PRIVACY.md)。
- **开机启动是明确选择。** 默认不注册。只有安装版（存在 `uninstall.exe`）的托盘复选框可用；勾选写当前用户的 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `Folio Desktop` 值，值为带引号的当前可执行文件路径，并移除同名的 `Explorer\StartupApproved\Run` 禁用记录（任务管理器或 Windows 设置可能只禁用而不删除 Run 值）；取消勾选只删除 Run 值。菜单创建时及每次切换后都读取 Run 并与当前安装路径比较，旧路径不算已开启；启用状态还要求同名的 StartupApproved 记录不存在或首字节的最低位为 0（常见允许值 `0x02`/`0x06`，禁用值 `0x03`），该记录不可读或异常时不报开启。切换后总是按回读的真实状态更新勾选和辅助镜像：即使 API 报错，回读已等于请求状态也提示“已更改，但有警告”并记为 `completed_with_warning`，回读不符才报失败；不把偏好文件当作 Windows 已接受设置。便携版不出现在可切换的开机启动选项中。
- **手机远程。** 点击官方侧栏的「手机远程」会在当前主视图之上直接弹出 `rail` 的二维码弹窗，不再打开独立主页面，也不切换或卸载当前主面板；关闭弹窗留在原视图且不中断连接。弹窗自动走 `auto`：只有一个二维码，后端同时准备局域网监听与 Cloudflare 快速隧道，二维码指向 `/__aura/smart?p=…`。手机入口页只在浏览器允许其 `fetch` 的候选间实测可达性，优先保留跨网络可达的隧道（固定 `direct6` 线路优先稳定 IPv6），不会为了更低的局域网延迟跳到只能在家使用的 origin。浏览器可能按混合内容／本地网络访问策略阻断 HTTPS 页面探测明文 HTTP 局域网，因此主 HTTPS 隧道路径不依赖局域网回退；该回退只在浏览器允许探测、或页面本身由 HTTP 局域网地址进入时成立（此时页面可升级到可达的稳定隧道）。手机页的看守在加载、每 5 秒、`online`、`pageshow`、可见性和网络变化时探测当前 origin；当前 origin 连续失败（网络事件立即处理）时迁到可达候选，而当前 origin 为健康 HTTP LAN 且稳定隧道可达时也会主动升级到隧道；两种跨 origin 迁移都沿用原已有的官方宿主级可重用 `loginUrl()` 登录链接——仅当候选至少两个时才读取该链接，token 只留在页面内存，不写日志或存储，不额外设置 cookie，也不重签配对码；健康隧道不会被更快的局域网换走。固定 `lan`／`direct6`／`tunnel` 仍有原功能，收在弹窗内默认折叠的“高级：固定单条线路（排查用）”中，自建中继仍未接入。**边界：** 优先稳定入口会牺牲一点同 Wi-Fi 下的局域网点对点速度；若当时隧道不可用、只能先走局域网，手机离开该局域网后旧页面无法加载，也取不到后来新生成的隧道 URL——必须回到该局域网重新加载页面，或从电脑重新取得当前入口地址；Cloudflare Quick Tunnel 重启换发新 URL 也不能靠手机端恢复。登录、会话与设备吊销归官方 Host，Folio 负责本地 helper、Caddy 反代、隧道及 IPv6 防火墙接线并以官方 token/Device Hub 发起登录、吊销。配对材料只在进程内存；吊销会停当前连接并清除旧二维码，下次启动远程时再生成新码。0.3.5 的默认 Rust 构建不读取测试环境覆盖，显式覆盖仅在编译期 `folio-test-harness` feature 内。真实手机、公网/蜂窝链路和 Windows UAC 防火墙路径未因这一版文档宣称而验证。**未发布源码分支（基于 0.3.7 源码）补充：** `@aurafolio/core` 的 Host 半通过官方 `webserver/index-inject` 在每页 `<head>` 最前注入一段 ES5 兼容脚本，早于官方客户端模块运行，补齐旧 Chromium 缺失的 `Promise.withResolvers`、`AbortSignal.any`／`timeout`／`throwIfAborted`、`Array.prototype.toSorted`／`toReversed`、`URL.canParse`、`String.prototype.isWellFormed`／`toWellFormed` 和 `crypto.randomUUID`；当页面来源使 `localStorage` 为空或不可写时，回退到 `sessionStorage`，仍不可用才用仅存活于当前页面的内存存储。旧浏览器无需升级或安装客户端。另修复了「运行中」会话卡引用已移除 Loop 状态（`band.paused`）导致的 `ReferenceError` 与卡片崩溃。Windows 上，`lan`／`auto` 启动 Caddy 前会检查名为 `AuraFolio LAN <8 位路径哈希>` 的入站防火墙规则；不存在时以 UAC 提权添加一条仅允许当前随包 `caddy.exe`、TCP、本地子网的规则并保留复用。UAC 被拒绝时，`lan` 模式不启动，`auto` 模式继续使用公网隧道并在弹窗显示“局域网备用未就绪”。`auto` 模式下隧道重连期间及重试耗尽后，只有在启动时局域网防火墙步骤已成功（Windows 上为规则已存在或已成功放行）、Caddy 与 helper 仍可用且存在局域网地址时，才保留局域网监听、入口与二维码，并显示“已连接 · 仅局域网可用（公网隧道暂时不可用）”，可点“重试公网隧道”；隧道恢复后自动清除该状态。UAC 被取消或防火墙放行失败时，隧道仍可连接但不会宣称仅局域网可用，也不会在首次隧道启动失败的重连窗口给出 LAN 二维码；隧道重试耗尽后会如实断开并清除二维码，此时点击“重试”会重新走启动流程并再次申请防火墙规则。非 Windows 系统不会自动改防火墙，只给出手动说明。本段改动尚未打包发布，实机与未验证边界见[旧浏览器与局域网备用记录](../docs/evidence/2026-12-27-phone-remote-legacy-browser-lan.md)。
- **手动签名更新、Folio 更新窗与真实进度。** 只有安装版（可执行文件旁存在 NSIS 的 `uninstall.exe`）的托盘入口可用；启动时不检查，点“检查更新…”才读取公开 `folio-desktop-feed` 的 `latest.json`。更新界面是 Folio 自己的短命 WebView，使用随包前端的本地 `?surface=update` 路由，沿用构成主义配色与压缩展示字；不是原生 TaskDialog，也不替换官方页面。旧版到新版的每个阶段有独立视图：检查、已是最新、发现新版本（含可读发布说明）、下载、校验签名、等待安装、启动安装器与可恢复的失败。按钮由后端当前快照提供，确认动作只接受 `download`、`install`、`dismiss`，旧快照或重复确认不会生效。检查中以及下载、验签、安装交接中没有操作按钮，忙碌时关闭也会被忽略；已是最新和失败只可关闭，发现版本可“下载更新”或“稍后”，验签成功后才会出现“立即重启并安装”，默认焦点落在“稍后”以免回车误装。下载使用 updater 实际返回的块长累计，总长只取自 `Content-Length`：已知时显示已接收 / 总大小 / 百分比与确定进度条，未知时只显示已接收字节和不限定进度条，不填造百分比或剩余时间；校验签名是无法按百分比测量的阶段，保留已接收字节但改用不限定进度，不把 100% 已接收说成已验签或已安装。下载 future 不支持取消，进度窗不是取消入口，也不会在停止接收时自动关闭。只有内嵌公钥完成签名、密钥身份与版本绑定的验证后，才请求安装确认；“立即重启并安装”才启动交接，只停本进程拥有的 Host/远程，安装器无法启动时尝试恢复 Host，NSIS 已开始后的失败不回滚。0.3.5 的安装包由 CI 在精确标签上用生产 minisign 密钥签名并公开，供已有 0.3.3 发现；实际安装由用户确认。它是 Tauri minisign，不是 Windows Authenticode，Windows 仍可能显示未知发布者。**查到可用更新后的红点**会出现在托盘图标、主窗口在任务栏的图标、桌面的 Folio 快捷方式以及已固定的任务栏 Folio 快捷方式右上角。目标版本记在 `update-badge.json`，因此跨重启仍保留；桌面和任务栏固定快捷方式只对目标为当前程序、且仍使用默认图标的 Folio 项暂时改用 Folio 应用数据目录内的派生 `update-badge.ico`，自定义图标不改，托盘和正在运行的窗口用当前应用图标的同形叠加，不改 `folio.ico` 或安装资源。再次手动检查确认已是最新，或启动的版本已达到／超过目标时，清除记录并恢复原图标；检查失败、稍后、下载或安装失败保留上次已确认的可用提示。便携版不显示，且该提示只依据上次成功的手动检查，仍不会在启动或后台自动联网。

## 数据与边界

- **官方数据。** 默认沿用当前用户的 `~/.dsh`；显式 `DSH_HOME` 优先。没有私有 DSH home、旧 Folo home 接管或副本。Folio 用官方 `dsh --profile web …` 路径，不修改 `web` 以外的旧 profile，也不删除旧账本。
- **Host 内存上限。** 启动自己拥有的 Host 时，Folio 按本机物理内存的 40% 计算 Node `--max-old-space-size`（按 256 MiB 向下取整，最高 16 GiB），通过 `NODE_OPTIONS` 交给该 Host 子进程；16 GiB 内存的机器会得到 6400 MiB。若环境中的 `NODE_OPTIONS` 已显式设置该参数则原样保留，不覆盖用户选择；读取物理内存失败或数值过小时沿用 Node 默认。它是堆上限而非预分配，也不修改已有 Host。
- **Folio 自己的少量状态。** Folio 的 `%APPDATA%\dev.aurafolio.folio` 保存启动器日志、未读标记、窗口/启动偏好、手机远程偏好、`update-badge.json`（上次成功检查记住且仍高于当前版本的更新号）、派生的桌面角标 `update-badge.ico`、`dsh-default-bundles-v1.json`（记录已获得一次性默认官方插件的规范化 DSH home）及 `backups\dsh-upgrades`（未加密的 DSH 持久数据与旧程序快照，可能含会话与凭据）；远程启用期间还会临时写 Caddy/helper 配置，cloudflared 缺失的例外回退可能下载固定官方版本并在 `tools\` 保存已校验的第三方程序。配对材料不落盘，自动选出的 IPv6 地址不持久化。官方资料、凭据、会话与已安装 AuraFolio 设置位于官方 `~/.dsh`。`logs\folio-operations.jsonl` 另有本机操作记录：一次操作产生的更新检查、下载、校验、安装交接或关窗/开机设置状态共用该操作 id，并记录阶段、时间及计数字段；不记录 URL、响应正文、令牌或任意错误字符串。它同步追加、不联网上传，只在启动时把超过 2 MiB 的活文件转为 `folio-operations.previous.jsonl`；两次启动间活文件仍可暂时增长，旧的一代会被下一次轮转替换。托盘 `打开诊断日志…` 打开该目录。原有文本日志和 Host stderr 不是脱敏文本，可能含路径、端口、地址和 CLI 错误，不应把日志作为公开附件。
- **本地桥不是通用远程命令口。** 页面中的随包插件通过随机令牌保护的 loopback 桥请求已列出的操作，包括工作区文件只读访问、打开文档、未读与远程控制。桥要求请求带有当前官方 Host 的精确 Origin；缺 Origin、Host 尚未就绪或其他来源都拒绝。工作区文件操作只保留 `read`/`stat`/`open`，限定在官方 Host 登记的工作区根内；检查会解析已有符号链接和目录联接，拒绝真实目标越界或悬空链接。桥没有文件写入操作，旧 `.aurafolio` 侧车与根 `AGENTS.md` 写入范围已经移除；`HANDOFF.md` 与 `AGENTS.md` 只经 `@aurafolio/handoff` 的同源认证接口保存。当前源码分支还会在自然轮次结束时由 Host 内插件调用模型路由、自动更新 `HANDOFF.md` 的哈希校验区块（不在已签名 0.3.5 包内）；`AGENTS.md` 仍只显式保存。`open` 只接受明确列出的文档/数据/源码/图片类型（例如 `.md`、`.txt`、`.png`、`.pdf`、`.html`），以默认应用打开，拒绝未知类型以及 `.hta`、`.lnk`、`.js`、`.ps1`、`.msi`、带宏的 Office 文件等可执行/脚本宿主类型；它还拒绝工作区根以下路径中的链接别名，并对真实目标复核类型白名单，防止内部 `.txt` 别名指向可执行文件。HTML/SVG 在浏览器中仍是活动内容；允许的是浏览器隔离的展示，不是原生代码执行。官方页面上的窄窗口权限只覆盖循环地址上的六个窗口操作，不授予文件、对话框、shell 或 `core:default`。
- **没有第二个运行时。** 新包没有独立账本、独立任务状态机或 mock 对话界面；`packages/` 里的九个增强插件及汇总包 bundle 仍然是随官方 Host 运行的源码，不随这次 Rust 重写改写为 Folio 的私有逻辑。

## 从源码验证

要求 Windows x64、Node 24（本机锁定依赖使用 Node 24.22.3）、Rust 1.90+ 和 Tauri 的 Windows 构建工具。官方 DSH 需另行安装并满足随包 `engines.dsh`；当前为 `>=0.3.0-rc.1 <0.4.0`，推荐基线记在 `launcher/known-good.json`。Folio 不打包 DSH、Node、pnpm 或模型凭据。

```powershell
# 在 aura-folio/folio-desktop，依赖已按 pnpm-lock.yaml 安装时：
node --test tests/launcher.test.mjs tests/window-actions.test.mjs tests/updater.test.mjs tests/release.test.mjs
node node_modules/vite/bin/vite.js build
cargo test --manifest-path src-tauri/Cargo.toml --lib --offline
```

`pnpm test` 运行四份 Node 测试，覆盖启动界面、窗口动作、更新界面状态、发布身份与随包公钥、签名环境隔离、合成载荷验签、不可变发布门控与装配自检。更新测试核对版本单调合并、动作白名单、字节与进度呈现、各阶段文案和焦点策略，以及专用更新窗口的定向事件与窄 capability；它不把前端纯函数当成真实 Tauri 调用。它还核对六档更新角标 ICO 与随包原图的派生关系及右上角红点。`pnpm build` 生成 Vite `dist/`。Rust 库测试覆盖启动状态机、官方 CLI 兼容与插件链接、文件桥来源/令牌/只读路径边界、手机远程/IPv6、更新视图、确认一次性与状态过期、块计数/有界绘制和交接，以及关窗偏好的持久化/失败回滚、开机启动状态和结构化记录；更新红点的测试另核对版本目标持久化与升级后清除（包括残留备份和清除失败的 tombstone 路径）、透明与半透明源像素上的 straight-alpha 角标叠加、任务栏大图标 AND 掩码的位布局，并用临时隐藏 Win32 窗口验证大图标的设置、复用与恢复；还在临时目录创建真实 Shell Link 验证默认图标的写入、幂等与恢复（不读写真实桌面快捷方式）。注册表的写入/删除往返测试会创建并清理唯一的 `HKCU\Software\AuraFolioTest-<pid>` 临时键，不碰生产 Run 值；它默认标为 ignored，须由普通完整性（不是本工作区低完整性构建目录）的测试进程显式运行。`folio-test-harness` feature 另运行隔离测试入口。CI 还运行随包插件与主题/设置回归。单元测试不等于真实手机、真实 UAC、签名安装或所有官方页面的验收。

正式签名构建需要构建机的 `TAURI_SIGNING_PRIVATE_KEY`（及设置了口令时的 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`），私钥绝不进仓库。CI 仅从专用的 `FOLIO_DESKTOP_SIGNING_PRIVATE_KEY` repository secret 提供 Folio Desktop 的密钥；不会复用旧启动器 `aura-folio.yml` 的 `TAURI_SIGNING_PRIVATE_KEY`，它是另一把密钥。`pnpm desktop:build` 调用 `scripts/build-signed-release.mjs`：先清除签名变量、编译并生成未签名 NSIS 包，再仅向独立 Tauri signer 传入私钥；它用随包公钥验签后才报告成功，并拒绝覆盖同版的既有安装器或签名。0.3.5 的公开构建由 `.github/workflows/folio-desktop-feed.yml` 在受门控的 Windows runner 上走这条路径；不能用本地临时签名替代生产发布证据。

```powershell
node scripts/prepare-release.mjs --out <资产目录>
# 仅在构建机已提供签名私钥、且目标资产存在时运行。
```

`.github/workflows/folio-desktop-feed.yml` 是 0.3.6 的签名发布通道：tag push 只构建并上传 Actions 产物；显式 `publish=true` 且精确 `folio-desktop-v0.3.6` 标签、peeled commit 一致时才进入发布 job。它先验证声明版本/Release notes，运行冻结依赖、桌面测试、Rust 和插件回归，再签名、独立验签、装配并校验；发布 job 查同版安装包/签名的不可变性，上传 `latest.json`、`SHA256SUMS.txt`、`release-receipt.json`，最后从公开 URL 核对。`prepare-release.mjs` 生成清单、哈希与收据，`verify-release.mjs` 独立核验签名/哈希/版本/URL；收据本身不是签名。`desktop:build` 不发布，公开可用性以 GitHub 的 `folio-desktop-feed` Release、CI 运行和公开收据为准。

## 验证范围与边界

**0.3.3 的历史发布证据（不是 0.3.5 的验收）：** 0.3.3 的发布门是 GitHub Actions 在不可变 `folio-desktop-v0.3.3` 标签上的生产签名、独立验签、哈希/版本绑定、不可变上传与公开 readback；[发布运行 51338322190](https://github.com/Ck-epsilon/Aura/actions/runs/51338322190) 已成功，公开清单见 [folio-desktop-feed](https://github.com/Ck-epsilon/Aura/releases/tag/folio-desktop-feed)。仓库内的自动化覆盖更新视图的纯数据、定向事件、动作白名单、受限 capability 与真实块计数；当时浏览器视觉探针只以代表快照检查暖纸/墨色/朱砂/衬线、已知与未知总长、校验与确认的浅深色和窄窗布局，不冒充真实签名流程。发布前用隔离的未签名调试构建和当时公开的 0.3.2 feed 走了真实 Tauri 启动、版本检查、定向显示与“完成”关闭。发布后，同一类隔离的 0.3.2 调试构建从新 feed 发现 0.3.3，经真实 WebView 点击下载，实际收到 29,906,509 字节：取得总长前显示大小未知，之后显示确定百分比，再转入不限定进度的“正在校验更新签名”，由内嵌公钥验签通过后停在安装确认；实际点击的是“稍后”，没有启动安装。公开资产独立校验、时间和限制见[本次实测记录](../docs/evidence/2026-12-23-folio-desktop-0.3.3.md)；这是调试构建上的真实签名更新流程，不是正式安装版的安装验收，源树没有留下临时构建钩子。0.3.5 的签名构建、发布收据和实际结果以新的 GitHub Actions 运行与公开 feed 为准。

0.3.6 的验证边界：`pnpm test` 与随包插件回归覆盖受保护 DSH 升级的纯状态、快照校验和失败分支，默认插件 ledger，Cardea 组计时，返回概览与一键交接，术语化弹窗及既有主题/提示音路径；隔离浏览器与源码测试不替代真实模型质量、真实手机/公网链路或 Windows 发布者信誉。公开的 Windows x64 NSIS 安装包由 `.github/workflows/folio-desktop-feed.yml` 在精确标签上构建、签名、验签并校验收据；公开收据、哈希、版本和签名以对应的 Actions 运行与 `folio-desktop-feed` 清单为准。更新器 minisign 不是 Windows Authenticode；安装器开始后的 NSIS 失败不回滚，UAC/SmartScreen 与不同机器上的安装仍须按最终发布产物确认。新增的更新红点目前只经过图标资产、内存叠加、持久化与隔离 Shell Link 的自动化检查，不替代对运行中的桌面、固定快捷方式、托盘和任务栏刷新、Windows 图标缓存以及真实更新完成清除的实机验收。

0.3.1 是上一版仅本地签名、安装和回退的历史记录，未上传公开源；其详情与限制见 [0.3.1 发布说明](RELEASE-0.3.1.md)。0.3.0 的记录同样只是历史。真实手机扫码、公网/蜂窝链路、真实 IPv6 路由与防火墙 UAC 弹窗仍不在这一版的已验收范围；自动化的状态测试、源码审计与生产签名证明不同层级，不能互相替代。

受保护 DSH 升级的现行契约见上节与 [0.3.6 发布说明](RELEASE-0.3.6.md)。2026-12-22 的[升级保障提案](../docs/upgrade-assurance.md)保留为历史；其中的兼容矩阵、签名推荐、并存运行时与跨通道切换并未在 0.3.5 实现。
