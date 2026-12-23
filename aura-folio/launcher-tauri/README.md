# launcher-tauri

AuraFolio 的 Tauri 2 外壳（Windows）。它负责：检查/准备 `dsh` profile 与插件、拉起 `dsh --profile web`、读它打印的 `dsh web: <url>`、在该 URL 上开 WebView 窗口；单实例、托盘、关窗收进托盘、退出时收回子进程树。

> 状态：**可构建、可产出三种分发物，但仍是实验性外壳，尚不可替代 Electron 版日常使用**。T18 的托盘 / 单实例 / 关窗到托盘 / 子进程树生命周期 / 外部 Host 检测与 `host.json` 残留回收已接入；T16 的首启 profile 初始化（默认复用浏览器版共用的 `web`）、插件链接与 `@aurafolio/bundle` 选中校验已接入；T19 的桥已接入 `open`/`read`/`stat`，旧 memory 写入及 `AGENTS.md` 写路径已移除，交接文件通过 `@aurafolio/handoff` 的 Host API 保存；T22 已接入手机远程的隧道 / 自动 / 局域网 / IPv6 直连模式、随包 Caddy 反代、官方 token/cookie 会话、helper、二维码、地址轮换、防火墙/UAC、重连与 `remote-*`/`ipv6-*` 桥 op，以及 cloudflared 运行期下载回退；T17 的 minisign 更新器已接入（仅安装版可在托盘手动检查、下载与安装；安装器启动失败时恢复 Host）；窗口状态记忆、Host 崩溃退避重启与重连页、GUI 发布构建和 `launcher.log` 也已接入。2026-12-18 后续又接入 Electron userData 一次性迁移、IPv6 DDNS hostname、开机自启、`aurafolio://` 深链、`extra-plugins.json` 和启动时 WebView2 缓存清理。Electron 的 `--set-autostart=on|off` 与 `--self-check` headless 模式未移植，运行期验证缺口见下。
>
> 在正式替代 Electron 之前，安装器的显示名/安装目录/快捷方式暂用 **AuraFolio Tauri**，以免和同机仍安装的 Electron 版 AuraFolio 共用快捷方式与 `Software\aurafolio\AuraFolio` 安装位置值。内部 identifier 仍是 `dev.aurafolio.desktop`。从 Electron userData 导入偏好的一次性迁移已经实现（见下），但安装身份、安装目录和产品名尚未替换。正式替换时再改回 `AuraFolio`。

## 已实现

- **DSH home 继承**：home 解析优先用非空的 `AURAFOLIO_HOME` 或 `DSH_HOME`（目录不存在也使用）；否则优先用现有的 `~/.dsh`，再退到非空的 Tauri app-owned home、Electron 旧 home `%APPDATA%\AuraFolio\dsh-home`，都没有时新用户的 home 也是 `~/.dsh`。`~/.dsh` 不存在但旧 Folo home 非空时，会把旧 home **rename 采用**为 `~/.dsh`（不复制，不留下两个可写 home）；只有确认没有其他 DSH Host 才迁移，失败则继续使用旧 home 并记日志。默认复用浏览器版共用的 `web` profile；用户层缺失时由 `dsh plugin add` 从官方 `web` 模板初始化，已有的 pstack、模型与界面设置会保留。按 `link:`/`file:` 的真实路径把随包 `packages/` 链接进 profile，并在安装后确认 `dsh.profile.bundles` 包含 `@aurafolio/bundle`。
- **DSH 版本门禁与一键安装**：支持区间取自随包 `packages/bundle/package.json` 的 `engines.dsh`（当前 `>=0.3.0-rc.1 <0.4.0`，按 npm `includePrerelease` 语义），`known-good.json` 的 `dsh` 是推荐基线（2026-12-19 起为 `0.3.0-rc.4`），不是精确锁。探测 `/C dsh --version`：区间内的其他版本（包括兼容的预发布版）只写日志、直接沿用，不弹窗、不强制升级；区间外或安装损坏时才显示原因与当前 Node/要求，并在现有 Node + npm 前缀可执行时提供“降级/重新安装推荐基线”的一键操作。一键安装显式使用 `--prefix <检测到的 DSH npm 前缀>`，只写 npm 包与三个 `dsh` 启动 shim，安装前备份旧 package/shim，安装后重新探测版本；失败时重装旧版本（没有旧包则卸载）并恢复 shim，结果写入错误对话框与日志。npm 11.19+ 会默认跳过未批准的依赖安装脚本：一键安装解析 npm 警告中给出的包名列表，在同一前缀执行一次 `npm rebuild --global --prefix <前缀> --allow-scripts=<列表>`，rebuild 失败或仍提示脚本被跳过时按安装失败回滚，不修改用户的全局 npm 配置。安装不会停止或重启已有 Host；确认按钮后若发现新的 Host 会取消。`Missing` 仅给手动安装指引（前置是用户已有 Node + DSH），不自动安装。若 bootstrap 的插件安装步骤因缺 pnpm 失败，可一键把推荐 pnpm 装进同一个前缀并重试一次；不修改 DSH home、profile、会话、凭据、pstack、模型设置或模型配置。Node 与 DSH 都不随包。
- **外部 Host 检测 / 残留回收**：启动自己的 dsh 前扫描所有 dsh Host 及其监听端口；已有 Host 时直接显示带端口号的 busy 页，不启动第二个 Host。托盘“重新检测并启动”走同一条路径。自己的 dsh 启动后写 `host.json`；下次启动只回收 PID 命令行仍匹配 `dsh` 与 `--profile web` 的残留树。
- **窗口与 Host**：splash 页先显示，后台等 dsh 打印 `dsh web:` 后导航到该 URL；启动 URL 所在的 stdout 行不写日志，之后 stdout 持续排空；stderr 按行（每条最多 400 字符）写入 `launcher.log`。
- **崩溃恢复**：Host 进程退出，或没有打印出可用的启动 URL 时，清空本次 Host 状态并显示 `ui/reconnect.html` 重连页（显示第几次自动重试与下一次等待时间）；自动重启按 1、2、4、8、16、30 秒退避，只有读到有效启动 URL 才清零。托盘“重新检测并启动”会取消待执行的重启、清零退避并立即重开一代 Host；过期的启动/恢复线程会被 generation 检查丢弃。
- **托盘**（`tray-icon` feature）：右键打开原生菜单，包含显示 AuraFolio、重新检测并启动（重启 dsh）、手机远程…、检查更新…、开机自启（复选项）和退出。**手机远程…** 只把窗口带到前台，远程面板在 Web UI 的 rail 内（与 Electron 版相同）；**检查更新…** 由 T17 更新器接管，仅安装版启用，便携版显示“检查更新…（仅安装版）”并禁用；左键单击托盘图标聚焦窗口。
- **更新器（T17，2026-12-18）**：安装版的托盘「检查更新…」通过 `tauri-plugin-updater` 读取 `https://github.com/Ck-epsilon/Aura/releases/download/aurafolio-tauri-feed/latest.json`。只在用户主动点击后检查，下载与安装都需再次确认；下载阶段校验 minisign 签名和 `requireSignedVersion`（签名内版本必须与清单版本一致）。更新载荷就是 `AuraFolio-Tauri-Setup-<ver>.exe`：Tauri CLI 2.13.1 的 NSIS 更新产物是**签名后的原始 Setup EXE**（旁有 `.exe.sig`），不是 `.nsis.zip`；同一文件也是手动安装包。安装前只停止本启动器拥有的 dsh Host 与手机远程；安装器成功启动后进程退出，由新版本重新启动。安装器无法启动（包括被 Windows 拒绝执行）时恢复 Host、保留当前版本并显示错误；安装器开始执行后的失败由 NSIS 处理，不在自动回滚范围内。便携版没有应用内更新入口。启动时以及安装器启动失败后，会清理 `%TEMP%` 中名称以 `AuraFolio Tauri-` 开头且含 `-updater-` 的残留更新目录/文件（跳过符号链接与 Windows 重解析点，只匹配本应用）；仍被安装器占用的目录可能清理失败并记日志，留待下次启动重试。
- **单实例**：`tauri-plugin-single-instance`；第二次启动会转交参数并退出，已有窗口会被显示、取消最小化并聚焦。
- **生命周期**：关闭窗口只隐藏到托盘，不退出；关闭、隐藏和退出前把最新窗口几何落盘。托盘“退出”先停止 dsh 子树、清空 `host.json`，再退出；启动代次（generation）会作废尚未完成的旧启动，重启/退出不会留下旧 dsh。`RunEvent::Exit` 兜底清理子进程。
- **窗口状态与设置**：`<app data>/window-state.json`（Windows 上 app data 为 `%APPDATA%\dev.aurafolio.desktop`）保存窗口几何，保存逻辑（DPI 无关）外框位置与客户区内尺寸，默认 1280×880、最小 960×640；移动/缩放后 400 ms 防抖写入，窗口隐藏或退出时立即 flush，最小化时不保存。文件损坏回退默认值，宽高越界被限幅，坐标只有一半时丢弃；启动时若窗口位置不在任何显示器上会尝试居中；Windows 创建窗口时也可能先把极端坐标钳制回可见区域，启动后会记录窗口实际得到的几何。与窗口几何无关的偏好存在 `<app data>/settings.json`（先有 `autoStart: false` 与空 `remote6.hostname`），见下面的桌面细节。
- **GUI 构建与日志**：Windows 发布 exe 使用 GUI 子系统，无控制台；日志写 `<app data>/launcher.log`，每行带 UTC `[HH:MM:SS]`，超过 5 MB 轮转为 `.1`，并同时镜像到 stderr。从 stdout 读取的 `dsh web:` 启动 URL 行可能携带启动 token，不写入日志。
- **CI（T20/T17）**：`aura-folio` workflow 的 Windows Tauri job 先准备不提交的 Caddy/cloudflared，再运行 `cargo test --locked`、构建 NSIS 安装器。普通 main 推送只上传 workflow artifact（裸 `aurafolio.exe` 与 Setup EXE）；`folio-tauri-v<version>` tag 或 `publish_tauri_feed=true` 手动触发时，用 `tauri.release.conf.json` 与仓库 secrets 生成 minisign 签名的 Setup EXE（`.exe.sig`）和 `latest.json`，并依次发布 Setup EXE、`.exe.sig`、`latest.json` 到固定的 `aurafolio-tauri-feed` 预发布。该 minisign 签名只用于应用内更新校验，不是 Windows Authenticode。
- **文件桥**（T19）：`flash`、`clear`、`unread-read`、`unread-apply`、`loop-read`、`open`、`read`、`stat`。旧 memory 的写入 op、写作用域与协议文件写路径已删除，`write` 请求会被拒绝，没有兼容回退；`HANDOFF.md` 和 `AGENTS.md` 只通过 `@aurafolio/handoff` 的同源认证 HTTP 接口保存。工作区根只从 dsh 的 `storages/workspace.json` 读取：`open` 只允许已登记工作区内的路径，并按 Electron 的扩展名黑名单拒绝可执行文件；`read`/`stat` 保持 Electron 版的语义，不检查工作区范围。读不到 `storages/workspace.json` 时打开一律拒绝（fail-closed）。桥 token 使用 OS 随机源（`getrandom`）；loopback 服务只接受 dsh Host 当前 origin 的浏览器请求并反射 CORS；请求体上限 16 MiB；初始化脚本只在本机 hostname 激活，并在注入时绑定原生 `fetch`。`remote-*` 与 `ipv6-*` 均已由 T22 接入。
- **手机远程**（T22，2026-12-18）：桥已接入 `remote-status`/`remote-start`/`remote-stop`/`remote-retry`/`remote-ack`/`remote-revoke` 与 `ipv6-*`。模式支持 `tunnel`（随包 cloudflared）、`auto`（隧道优先，失败时保留局域网入口）、`lan`（局域网直连）与 `direct6`（IPv6 直连）。随包 Caddy 2.11.9 做本机反代：改写请求 Host/Origin 到 loopback，去掉响应 `Set-Cookie` 的 Domain、把 `SameSite=Strict` 放宽为 `Lax`，改写 loopback 绝对 `Location`，并保留 WebSocket Upgrade（测试验证 101 与双向回显）；`/__aura/*` 与旧 `/?p=` 入口交给 loopback helper。helper 校验配对码，提供 smart 入口与二维码，用 DSH 官方启动 token 换取并复用官方 cookie，提供候选地址、未读/loop 数据，并在吊销时通过 Device Hub 请求其它手机设备登出。隧道/代理异常按 5/15/45 秒重连，稳定 30 秒后清零；Caddy 退出会重建 Caddy、helper 和隧道。Host 停止、退出或重启时关闭入口并保留偏好/配对，新 Host 就绪后自动恢复；用户停止会关闭偏好，吊销会清空配对。
- **IPv6 直连**（T22）：Windows 上通过 PowerShell 读取 `Get-NetIPAddress`/`Get-NetRoute` 元数据，筛出全局 IPv6 中来源稳定的地址（EUI-64/DHCP），拒绝 Random/临时地址与缺失默认路由的情况。启用时经一次 UAC 按程序路径添加名为 `AuraFolio IPv6` 的入站 TCP 规则（幂等：先删后加；Host 自动恢复不重复 UAC），macOS 仅给出人工放行说明。Caddy 在该端口上监听全部地址（含 IPv6），二维码默认使用选定的稳定 IPv6 地址；在 `<app data>/settings.json` 配置非空 `remote6.hostname` 后改用 `http://<hostname>:<port>`，地址轮换不会改变该 URL（详见 IPV6 文档）。helper 把首个携带正确配对码的 claim 作为成功判据，60 秒未收到则停止代理、清除 `remotePref`（保留 `direct6`）。启用时保存 `remotePref`/`remoteMode`，验证成功后保存 `direct6`。10 秒地址守护在地址消失或变化时重新绑定并重新生成二维码，重连期间继续运行；Host 停止时取消尚未完成的探测/UAC 启动，且等待 UAC 时不会阻塞 Host 停止。真实 UAC/防火墙弹窗未在自动化测试中执行。
- **cloudflared 运行期下载回退（T22 剩余）**：隧道启动时依次选择随包资源、`<app data>/tools/cloudflared[.exe]` 缓存和从 GitHub 下载；缓存缺失、小于 20 MiB 或（非 Windows）不可执行时下载并替换。下载地址与 Electron 使用同一 Release 文件映射（当前 Windows x64 构建为 `cloudflared-windows-amd64.exe`）；请求使用 HTTPS、20 秒连接超时、30 秒读写超时和最多 10 次重定向，只接受 HTTP 200；内容流式写入临时文件，并在下载前、每次 64 KiB 读取前和下载完成后检查取消，低于 20 MiB（或非 Windows 无执行位）视为不完整或不可用。Windows 的 exe 校验成功后在同目录原子 rename 替换缓存；macOS 的 tgz 下载到临时归档后由系统 `tar` 解包到缓存目录，解包失败会删除目标文件，Unix 再设可执行位。失败或取消会清理临时文件并向调用方返回明确错误；`tunnel` 模式因此启动失败，`auto` 模式仍按既有逻辑尝试局域网入口。测试用本机 `tiny_http` mock 覆盖缓存优先、损坏缓存替换、重定向、404、不完整文件、下载前取消和临时文件清理；**真实 GitHub 下载与 TLS 未运行验证**。
- **Electron userData 一次性迁移**：在 setup 早期把 Electron 的 `%APPDATA%\aurafolio-launcher` 导入 Tauri 的 `%APPDATA%\dev.aurafolio.desktop`。Tauri 已有文件优先，不覆盖；导入窗口几何、`remote6.hostname` 到 `settings.json`、`remotePref`/`remoteMode`/`direct6`/`remoteLanPort`/有效的 36 位小写十六进制 `remotePairing` 到 `remote-state.json`，并原子复制 `unread.json` 与 `extra-plugins.json`。Electron 的 `autoStart` 不导入（它指向 Electron 的登录项），只记一条日志，需在 Tauri 托盘启用。不复制 `host.json`、日志、WebView 缓存、cloudflared 缓存或安装目录。源目录存在受支持的文件且导入没有失败时写 `electron-migration.json` 标记，只导入一次；源目录不存在、没有受支持的文件、复制失败或窗口状态读取失败（文件不存在除外）时不写标记，下次启动重试。损坏的 Electron `window-state.json` 会被记录并跳过，但不阻断 `unread.json`/`extra-plugins.json` 的导入，这种内容错误仍会写入标记。
- **设置、DDNS 与开机自启**：`<app data>/settings.json` 保存 `autoStart`（默认 `false`）和 `remote6.hostname`（默认空）；这两个字段名及 `remote6` 结构与 Electron 相同。`remote6.hostname` 在启动时读取（改动需重启），非空时 IPv6 二维码和 `state().url` 使用 `http://<hostname>:<port>`；规范化与 Electron 相同（去首尾空白、忽略大小写去掉一个 `http://`/`https://`、去掉尾部 `/`），不校验主机名，也不负责更新 DDNS 记录；主机名随地址轮换保持原 URL。没有公开设置界面，需在启动器关闭时编辑文件（或从 Electron 迁移）。托盘「开机自启」对应当前用户的 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 值 `AuraFolio Tauri`；它与 Electron 自己的登录项分开，可并存。Windows 直接以 `auto-launch` 的 `CurrentUser` 模式创建登录项，避免插件默认的 `Dynamic` 模式在提权运行时写入 HKLM；其它平台仍走 `tauri-plugin-autostart`。菜单勾选状态来自 `settings.json`，启动时不按注册表或任务管理器禁用状态校正；切换时即使 OS 调用失败也仍保存偏好并勾选，错误记入 `launcher.log`。
- **深链与额外插件**：`tauri.conf.json` 注册 `aurafolio://`，NSIS 安装器会写入协议注册，启动时再调用 `register_all`。第二实例的参数先由 deep-link 插件处理；冷启动记录初始链接，运行中或第二实例的链接事件记录后聚焦窗口，均只写 `deep link ignored (not implemented): <url>`，不执行 URL 中的动作（Electron 同样忽略这些链接，但不记录冷启动参数）。注册失败只记日志，不阻止启动。`extra-plugins.json`（JSON 字符串数组，元素是插件包目录）从资源目录和 `<app data>` 读取，缺省不存在，不随包提供；相对路径相对声明它的文件目录解析（Electron 旧行为相对工作目录，这是有意的差异），随包插件优先，按包名和路径去重，无效 JSON、非数组、非字符串项和无效包只记日志并跳过。
- **WebView2 缓存清理**：Windows 启动后为 Tauri 主窗口安排一次 `ICoreWebView2Profile2::ClearBrowsingData`，掩码 `0x8112` 清除磁盘缓存、Cache Storage、IndexedDB 和 Service Workers；不包含 Cookie、localStorage、WebSQL、下载历史、设置等其它数据。清理异步执行且各类失败只记日志；首次 Host 导航最多等 3 秒让清理完成，超时记日志后照常导航，不阻塞 Host 启动。只在启动时执行一次，不清理 Electron/Chromium 的缓存。

## 尚未实现

- **Electron headless 模式**：`--set-autostart=on|off` 与 `--self-check` 命令行模式未移植；Tauri 的开机自启只能通过托盘切换，也没有打包自检输出。
- **卸载清理（按生成的 NSIS 脚本核对）**：卸载（非更新）会删除 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 里的 `AuraFolio Tauri` 值；仅当 `HKCU\Software\Classes\aurafolio\shell\open\command` 仍指向本安装的 `aurafolio.exe` 时才删除深链注册，若 Electron 或其他路径已接管则保留。`auto-launch` 在开启自启时还会写 `Explorer\StartupApproved\Run` 的同名审批值（若该键存在），NSIS 的清理不包含它。用户数据目录默认保留（卸载器的 `/DELETEAPPDATA` 参数除外）；便携包没有卸载器，需手动清理 Run、深链注册与数据。
- **T21 验证缺口**：无其它 Host 时由 Tauri 自己启动真实 dsh Host 并进入会话、真实 Host 的崩溃恢复，以及在 Windows 通知区域用鼠标实际点击 Tauri 托盘图标，尚未验证。已通过的项目见下文“验证状态”。
- **T22 验证缺口**：真实手机扫码、真实公网 quick tunnel、安装态由真实 dsh Host 驱动的手机访问，以及 IPv6 的真实 UAC/防火墙弹窗、路由器入站与手机蜂窝 IPv6 链路尚未验证；自动化测试注入探测/防火墙 runner，不执行真实提权、netsh 或修改本机防火墙。
- **本轮桌面细节的运行期验证缺口**：真实启动时的 Electron 迁移、真实点击/冷启动深链、登录项实际随 Windows 启动、真实 WebView2 缓存清除效果与首次导航等待、真实 GitHub cloudflared 下载，以及成功升级后新版本启动时的临时目录清理。已有覆盖是 Rust 单元/集成测试与无启动构建；见下方“验证状态”和证据。

## 验证状态

截至 2026-12-18，在隔离测试环境中（Host 使用受控 stub；真实 `:3080` Host 未被停止或占用）验证：

> 2026-12-19：默认 profile 从 `aurafolio` 改为浏览器版共用的 `web`；下方运行期证据中涉及 profile 的部分基于旧代码，变更后的验证范围见「首启与生命周期」。

- **首启与生命周期**：2026-12-18 的验证由 Tauri 进程驱动真实 dsh 0.3.0-rc.1 在当时独立的 `aurafolio` profile 上创建 profile 并链接 10 个插件包；2026-12-19 改为共享 `web` profile 后，DSH 级隔离命令（复制现有 web profile 加装 10 包并保留 pstack，以及全新 home 首条命令初始化）与 Rust 测试（**123 passed**）通过，但尚未由真实 Tauri 进程重跑共享 profile 首启。隔离 Host 的启动、托盘重启、退出清理（Host 树结束、`host.json` 清除）通过。真实 dsh Host 的启动与恢复仍未验证。
- **DSH 继承、门禁与一键安装（2026-12-19）**：`dsh_setup` 新增 20 项常规单测与 1 项真实 npm 集成测试（默认 ignored），覆盖 shared/home 采用与失败保留、npm semver 区间（含预发布、Node 的 OR/否定与默认预发布规则）、版本/包/Node/shim 探测、推荐目标与 Node 要求校验、npm 参数及显式前缀、shim 字节、成功安装、验证失败和安装失败的回滚、pnpm 按需安装/回滚，以及 npm 11.19+ 跳过安装脚本的警告解析、精确 `--allow-scripts` 列表、rebuild 参数与失败判定。`cargo test --locked` 全量 **143 passed、1 ignored**；`cargo check --locked` 无新警告。真实集成测试用 Node 24.22.3 + npm 11.19.1 在临时前缀和临时 npm 缓存中运行安装器核心；2026-12-19 把目标更新为 `0.3.0-rc.4` 后复跑：npm 第一遍确实跳过四个原生/辅助依赖的脚本（`added 662 packages, and changed 1 package`），启动器解析警告后执行 `npm rebuild --allow-scripts=...`，npm 返回成功，`node-pty/build` 生成，最终重新探测到 `dsh 0.3.0-rc.4`。该次 **1 passed、0 failed、143 filtered out**，测试耗时 265.44s；此前 0.3.0-rc.1 也以同一路径通过。复跑需设置 `AURAFOLIO_TEST_NODE` 和 `AURAFOLIO_TEST_NPM_CLI` 后执行 `cargo test --locked real_npm_install_into_an_isolated_prefix_runs_dsh_install_scripts -- --ignored --nocapture`（联网，本次约 4.5 分钟；只写临时目录）。**运行期缺口**：没有通过真实 Tauri 窗口点击版本对话框/一键安装；该轮 npm 测试期间 `:3080` 的 live Host 未被停止或重启，启动器按设计停在 busy 页，真实全局 DSH 与 `/3080` Host 未被替换或中断；随后独立进行的实机 npm 切换见下条。真实 npm 测试验证的是该安装核心，不包含真实 WebView 对话框与托盘点击。
- **DSH 0.3.0-rc.4 兼容复核（2026-12-19）**：将 `0.3.0-rc.4` 安装到独立前缀后，全新 home 与复制的现有 web profile 都通过 AuraFolio `plugin add`、`--dump-config`（`@aurafolio/` 出现 11 次、无激活/导入失败标记），fresh Host 的 Web UI 返回 HTTP 200；`known-good.json` 的推荐 DSH 基线更新为 rc.4，真实 npm 集成测试也以 rc.4 复跑通过。rc.1→rc.4 的 5 条指南只涉及 CUA 或内置 chat 预设，AuraFolio 无代码改动，`engines.dsh` 仍为 `>=0.3.0-rc.1 <0.4.0`，rc.1 不强制升级。副本中确认 DSH 会自动把旧 profile 的 `@deepseek-ai/dsh-cua-bundle` 迁为内置 `ui-cua.enabled: true`；随后实机切到 rc.4，真实 web profile 执行了同一条迁移，保留 `dsh-pstack`。详见 [DSH 0.3.0-rc.4 验证](../docs/evidence/2026-12-19-dsh-0.3.0-rc.4.md)。
- **实机 rc.4 切换（2026-12-19 晚，独立于 Tauri 进程）**：用户授权后，本地切换程序备份旧包/live web profile/三个手工 shim，替换全局 DSH 并重启 `127.0.0.1:3080` Host。第一轮 npm 因旧手工 shim `EEXIST` 失败并自动回滚 rc.1；修正为安装前移开 shim、成功后恢复经哈希核对的 Node 24.22.3-pinned shim 后，第二轮成功：npm install 与 targeted rebuild 均退出 0，profile `pnpm install` 与 `--dump-config` 退出 0，`dsh-pstack` 17 条、失败标记 0，带凭据页面 HTTP 200，Host 版本为 rc.4。旧标签页在 Host 重启后会先重连，随后需按「服务版本变化」提示刷新加载 rc.4 前端。此次**没有**通过真实 Tauri 窗口执行切换或点击版本对话框，也不改变上方 Tauri 运行期验证缺口。
- **崩溃恢复**：结束 Host 后出现重连页（第 1 次/1000 ms、第 3 次/4000 ms），日志显示 1、2、4 秒退避；其余档位与上限由单元测试覆盖；模式恢复为可启动后自动重连成功。
- **窗口**：150% DPI 下保存的 1000×650、位置 70,50 恢复为客户区 1500×975、外框位置 105,75；移动后立即关窗会立即写入新几何。保存 x=50000 与 x=-2000 的窗口启动后都出现在可见区域，随后文件中的坏坐标被实际几何覆盖。
- **托盘与安装**：关窗隐藏、托盘左键显示、托盘命令重启与退出通过（Windows 通知区域的实体鼠标点击未验证）；最终 NSIS 安装器的静默安装/卸载、与 Electron 并装互不覆盖，以及安装态在真实 `:3080` Host 存在时显示 busy 页且不启动第二个 Host，均通过。
- **更新器（T17）**：在隔离环境中用临时 minisign 密钥和本地 feed 完成安装版 0.1.0 → 0.1.1 升级；下载阶段拒绝清单版本与签名版本不一致、以及被篡改的载荷；安装器启动失败时恢复本启动器拥有的 Host 并保持 0.1.1。生产 `aurafolio-tauri-feed` 已发布 0.1.1（源 tag `folio-tauri-v0.1.1`）。该 feed 首次发布只有 0.1.1，生产 E2E 用本地生产配置构建的 0.1.0 基线，在受控环境中完成 0.1.0 → 0.1.1：更新器报告下载完成并通过签名校验，重启后为 0.1.1，再次检查显示已是最新；真实 `:3080` Host 与 Electron 主进程未受影响。触发方式与受控环境边界见证据。T17 验证当日 `cargo test --locked` 为 **83 passed**；本轮桌面细节后的全量为 **122 passed**（见下）。详见 [Tauri 更新器验证](../docs/evidence/2026-12-18-tauri-updater.md)。
- **CI（T20）**：`aura-folio` workflow 的 Windows Tauri job 已通过（Rust 测试、`--locked` NSIS 构建与 artifact 上传）。2026-12-18 提交 `b17fd34` 的 main [run 50137911511](https://github.com/Ck-epsilon/Aura/actions/runs/50137911511) 整体 success，Tauri job 6m53s、Electron package job 3m5s；`folio-tauri-v0.1.1` 的 tag [run 50139363564](https://github.com/Ck-epsilon/Aura/actions/runs/50139363564) 整体 success，Tauri job 6m46s（83 tests）并发布签名 feed，package job 按配置跳过。本轮提交 `a5707e2` 的 main [run 50317362414](https://github.com/Ck-epsilon/Aura/actions/runs/50317362414) 整体 success，Tauri job 9m42s（122 tests，NSIS 构建与 artifact 上传成功）、Electron package job 2m50s 均通过。
- **手机远程（T22）**：`cargo test --locked`（T22 完成时 75 passed，连续两次；T17 加入后全量 83 passed；本轮后全量 122 passed）覆盖真实开发态 Caddy + loopback helper + 模拟 dsh 的完整配对/登录/cookie/helper/吊销链路，真实 Caddy 根路由的 WebSocket 101 Upgrade 与双向回显，Node 假 cloudflared 下的隧道重连与 Caddy 重建、隧道失败后的局域网退路与重试耗尽、缺 Caddy、错误 token、Host generation 竞争，以及桥的 `remote-*`/`ipv6-*` 操作。IPv6/DDNS 部分另有 17 项 IPv6 单元测试和 13 项 remote 集成测试：检测/选路、路由解析、防火墙计划与 UAC 取消/失败映射、60 秒判定、地址轮换、重连后守护继续、启动超时只清除 `remotePref`、自动恢复、DDNS hostname 加载与初始/轮换保持、Host 停止不被探测/UAC 阻塞，以及 `ipv6-detect` 对无稳定地址的诊断回退。NSIS 安装包与便携 zip 的资源布局也已核对：安装/解压根目录含 `caddy/win32-x64/caddy.exe`、`cloudflared/win32-x64/cloudflared.exe`、`known-good.json`、`packages/` 与 `docs/`。未验证：真实手机扫码、真实公网 quick tunnel、安装态由真实 dsh Host 驱动的手机访问，以及 IPv6 的真实 UAC/防火墙弹窗、路由器入站和手机蜂窝 IPv6 链路。详见 [Tauri 手机远程验证](../docs/evidence/2026-12-18-tauri-remote.md)。

## 前置

| 依赖 | 版本 | 说明 |
|---|---|---|
| Rust | stable（MSVC，≥ 1.90） | Tauri 2.12 与 `tauri-plugin-single-instance` 2.5 要求 1.90 |
| MSVC 生成工具 | VS 2022 生成工具，含“使用 C++ 的桌面开发” | 提供 `link.exe` |
| WebView2 Runtime | Evergreen | Win10/11 一般自带；安装器已内嵌引导程序 |
| Node + 官方 DSH | 由用户自备 | 外壳不打包 Node 或 DSH，只调用检测到的 `dsh`；兼容范围来自随包 `engines.dsh`，推荐基线来自 `known-good.json`。插件管理还需要 pnpm，缺失时在首次插件安装失败后提供一键安装 |

`cargo` 不在 PATH 时，把 rustup 默认 bin 目录加入 PATH（使用自定义 `CARGO_HOME` / `RUSTUP_HOME` 时换成对应目录）：

```powershell
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
```

## 构建与检查

```powershell
cd aura-folio\launcher-tauri

# 快速编译检查 + 纯 Rust 单元测试
cargo check --locked
cargo test --locked

# 手机远程二进制（不提交；CI 也会在测试和构建前运行）
node ..\scripts\prepare-caddy.cjs win32-x64
node ..\scripts\prepare-cloudflared.cjs win32-x64

# 1) 安装器（NSIS，per-user，内嵌 WebView2 引导）
npx --yes @tauri-apps/cli@2 build -- --locked
#    -> target/release/bundle/nsis/AuraFolio Tauri_<ver>_x64-setup.exe

# 2) 免安装 exe（不生成安装包）
npx --yes @tauri-apps/cli@2 build --no-bundle -- --locked
#    -> target/release/aurafolio.exe

# 3) 源码构建 / 开发
npx --yes @tauri-apps/cli@2 dev
#    或 cargo build --release --locked
```

`cargo check --locked`/`cargo test --locked` 只验证 Rust 与前端资源嵌入；托盘图标、单实例、关窗隐藏、退出清理和安装态路径仍应以真实窗口/安装包验证（见上文“验证状态”）。手机远程用例会直接启动开发态 `launcher/assets/caddy/win32-x64/caddy.exe`，并用 PATH 上的 `node` 充当假 cloudflared；缺这些文件/程序时先运行上面的准备脚本并确认 Node 可用。其中托盘实体点击与真实 Host 启动尚未验证。首次拉取新依赖（托盘 feature、`tauri-plugin-single-instance`）如遇网络问题，可设置代理后再重跑。

安装器与免安装包都会带上 `packages/`、`docs/`、`known-good.json`、`caddy/` 与 `cloudflared/`（落在应用根目录，与 exe 平级）。`bundle.resources` 直接引用仓库里的 `../packages`、`../docs`、`../launcher/assets/caddy`、`../launcher/assets/cloudflared`、`../launcher/known-good.json`，不需要预复制；但两个二进制不提交，构建前先运行准备脚本（CI 已包含这步）。`package-tauri.ps1` 也会在任一文件缺失时失败。

一键出「安装器 + 免安装 zip + bare exe」：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ..\scripts\package-tauri.ps1
#    -> release/AuraFolio-tauri-<ver>-win-x64.zip
```

### 更新 feed 的签名构建

生产 feed 只能由 CI 从 tag 或手动触发发布；密钥只存在于 GitHub Actions secrets，不提交到仓库。本地要复现带 minisign 签名的更新产物，可设置私钥与密码后改用 `tauri.release.conf.json`：

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = '<minisign 私钥内容或路径>'
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = '<私钥密码>'
npx --yes @tauri-apps/cli@2.13.1 build --config tauri.release.conf.json -- --locked
# -> target/release/bundle/nsis/AuraFolio Tauri_<ver>_x64-setup.exe
#    与同目录的 .exe.sig
```

Tauri 2.13.1 的 NSIS 更新模式直接对 Setup EXE 签名，不生成 `.nsis.zip` 或 `nsis-updater/` 目录；发布清单的 URL 指向改名后的 Setup EXE，`.sig` 与它同名追加 `.sig`。三个文件必须一起上传，且 `.exe.sig` 必须先生于 `latest.json` 出现在 release 中。

## 产物对照

| 产物 | 说明（大小随依赖变化，以实际构建为准） | 适用 |
|---|---|---|
| `aurafolio.exe` | release 可执行文件，约 7.4 MB | 源码构建输出 / 调试 |
| `AuraFolio Tauri_<ver>_x64-setup.exe` | NSIS 安装器，约 31 MB（含 Caddy 与 cloudflared）；签名发布时旁有 `.exe.sig` | 普通用户，一键安装 + 卸载项（与 Electron 版并装互不覆盖） |
| `AuraFolio-tauri-<ver>-win-x64.zip` | 免安装 zip，约 40 MB（含 Caddy 与 cloudflared） | 免安装 |
| `AuraFolio-Tauri-Setup-<ver>.exe` / `.exe.sig` / `latest.json` | `aurafolio-tauri-feed` 里的发布名、minisign 签名与更新清单 | 安装版托盘更新 |

## 与 Electron 版的边界

Electron 版（`launcher/`）仍是**功能完整**的启动器：托盘完整菜单（手机远程、更新、开机自启）、单实例、崩溃重启、残留清理、手机远程代理、完整文件桥、更新器。Tauri 版已接入托盘 / 单实例 / 关窗到托盘 / 子进程清理、首启插件安装、外部 Host 检测、文件桥、窗口状态、崩溃恢复与文件日志，以及手机远程的隧道/自动/局域网/IPv6 直连通路、cloudflared 运行期下载、Electron userData 一次性迁移、IPv6 DDNS hostname、开机自启、`aurafolio://` 深链、`extra-plugins.json` 和启动时 WebView2 缓存清理。仍未移植的是 Electron 的 `--set-autostart=on|off` / `--self-check` headless 模式；运行期验证缺口见上。与 Electron 的刻意差异：`remote-start` 的 `direct6` 只接受显式且合法的全局 IPv6 地址（未提供地址时先检测，空字符串与非全局地址直接拒绝，避免生成 `[::]` 通配入口）；Windows 数值型 `SuffixOrigin`/`AddressState` 会先归一化为字符串再参与选择（Electron 的评分逻辑只认字符串）；`ipv6-start` 在探测和 UAC 前要求 Host 就绪，并返回扁平的成功响应，同时保留 `remote` 快照；`extra-plugins.json` 的相对路径相对声明文件而不是工作目录解析。并装时两者共用 `aurafolio://`，最后写入注册的一方（Tauri 安装器、任一版本的启动注册）成为 handler；Tauri 开机自启项与 Electron 登录项不同名。迁移顺序见证据与上表，剩余项见仓库 README 的路线图。
