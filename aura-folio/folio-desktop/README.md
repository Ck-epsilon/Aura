# Folio Desktop 0.3.2

Folio 是 Windows x64 上官方 DeepSeek Harness（DSH）Web 的桌面入口。窗口用 **Tauri 2 + React + Rust**；对话、工具、权限、会话、模型选择和插件加载仍由同一个官方 DSH Host 负责。Folio 不自带模型、不另开聊天界面，也不再有独立的任务、依据或 SQLite 账本。

0.2.0 的「安静旅程」已归档为[历史说明](RELEASE-0.2.0.md)与[历史设计](DESIGN-0.2.0.md)。0.3.0 不读取、迁移或删除旧 Folio 账本。

> 以下“关窗选择、开机启动、下载进度与操作日志”是当前源码的新增行为，尚未进入已发布的 0.3.2 签名安装包；它们不改变 0.3.2 的发布收据。

## 打开之后

1. **先看有没有官方 Host 在运行。** 若已有一个，Folio 停在只读提示页，显示它的回环端口，不停止、重启或改写它，也不会向它注入本次增强。若没有，Folio 检查当前用户可用的官方 `dsh`，再让官方 CLI 把随包插件链接到共用的 `web` profile，最后由 Folio 启动并监管一个属于自己的 `dsh web` Host。正常启动不会同时拉起第二个 Host。
2. **启动页是 Folio 自己的 React 界面。** 它只显示检查、准备、启动、等待或失败恢复；准备完成后，同一个 WebView 导航到刚才那个官方 Host 的回环地址。正在用或可重试的失败会在本地界面说明原因，环境缺失或不兼容不会偷偷安装或升级官方组件。
3. **看到的是官方界面，加上随包增强。** 官方 Host 加载 `@aurafolio/bundle` 及清单里的八个包：`rail`、`cardea`、`tools`、`theme`、`settings`、`core`、`loop`、`handoff`。`handoff` 在 Folio「交接」面板中显式编辑工作区根的 `HANDOFF.md` 与 `AGENTS.md`，官方指令加载器负责读取。聊天、模型循环、权限、会话与插件插槽仍由官方实现。另一个试验目录 `@aurafolio/folio` 不在安装资源内。
4. **无边框窗口由 Folio 接管窗框。** 本地启动/恢复页和官方页面右上角都有最小化、最大化/还原、关闭三个真实按钮。拖动官方 Host 顶栏的空白区可移动窗口，双击可切换最大化，拖边缘仍交给 Windows 调整大小。Folio 给官方顶栏预留右侧空间，右侧边栏展开时的操作组也会让位，不替换官方按钮。官方页面尚未画出顶栏时，只在顶部提供隐形拖动条。外观和权限边界见[设计说明](DESIGN.md)。

## 托盘、手机与更新

- **原生托盘。** 右键或菜单键打开托盘菜单：`显示 Folio`、`手机远程…`、`开机自动启动`、`关闭窗口时重新询问`、`打开诊断日志…`、`检查更新…`、`退出 Folio`。左键托盘图标也显示并聚焦窗口。`手机远程…` 只把主窗口取消最小化、显示并聚焦，不自动切换到手机面板，也不另造一套手机控制面板；入口和状态在官方界面的 `rail` 内。
- **关闭、后台与退出。** 第一次点窗口关闭按钮会询问：这次「最小化到托盘」还是「退出 Folio」，可勾选记住选择；直接关掉询问或按 Esc 会保持窗口打开，不会替用户选一项。记住「最小化到托盘」后，关闭只隐藏窗口，Folio、它拥有的官方 Host 与手机远程继续运行；记住「退出 Folio」后，关闭会回收本进程拥有的 Host 与手机远程再退出。托盘 `关闭窗口时重新询问` 会清除已记住的选择（`settings.json` 的 `closeAction` 回到 `ask`）。托盘 `退出 Folio` 始终直接退出，不弹关闭询问。0.3.2 的 Windows 构建用每子进程一个 kill-on-close Job Object 监管自主启动的 Host、Caddy、隧道、安装超时探针和定时 IPv6 命令：先挂起创建，确认线程并分配到作业后才恢复；准备失败会回收根进程。短时 `.output()`/`.status()` 探测、安装器本身、非 Windows 构建与强制终止所有者进程时的极端竞争不在同等保证内，仍须查[设计说明](DESIGN.md)与[隐私政策](../docs/PRIVACY.md)。
- **开机启动是明确选择。** 默认不注册。只有安装版（存在 `uninstall.exe`）的托盘复选框可用；勾选写当前用户的 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `Folio Desktop` 值，值为带引号的当前可执行文件路径，并移除同名的 `Explorer\StartupApproved\Run` 禁用记录（任务管理器或 Windows 设置可能只禁用而不删除 Run 值）；取消勾选只删除 Run 值。菜单创建时及每次切换后都读取 Run 并与当前安装路径比较，旧路径不算已开启；启用状态还要求同名的 StartupApproved 记录不存在或首字节的最低位为 0（常见允许值 `0x02`/`0x06`，禁用值 `0x03`），该记录不可读或异常时不报开启。切换后总是按回读的真实状态更新勾选和辅助镜像：即使 API 报错，回读已等于请求状态也提示“已更改，但有警告”并记为 `completed_with_warning`，回读不符才报失败；不把偏好文件当作 Windows 已接受设置。便携版不出现在可切换的开机启动选项中。
- **手机远程。** 从官方侧栏的「手机远程」打开 `rail` 的手机远程页；实际可用模式是局域网（`lan`）、IPv6 直连（`direct6`）与 Cloudflare 隧道（`tunnel`），自建中继卡禁用并标明尚未接入，旧后端分支的 `auto` 不是可选入口。登录、会话与设备吊销归官方 Host，Folio 负责本地 helper、Caddy 反代、隧道及 IPv6 防火墙接线并以官方 token/Device Hub 发起登录、吊销。配对材料只在进程内存；吊销会停当前连接并清除旧二维码，下次启动远程时再生成新码。0.3.2 的默认 Rust 构建不读取测试环境覆盖，显式覆盖仅在编译期 `folio-test-harness` feature 内。真实手机、公网/蜂窝链路和 Windows UAC 防火墙路径未因这一版文档宣称而验证。
- **手动签名更新与真实进度。** 只有安装版（可执行文件旁存在 NSIS 的 `uninstall.exe`）的托盘入口可用；启动时不检查，点“检查更新…”才读公开 `folio-desktop-feed` 的 `latest.json`，下载与安装前分别确认。下载时原生进度框按 updater 返回的每个块累计已接收字节：服务器给出 Content-Length 时显示 `已下载 / 总大小 / 百分比` 和进度条；没有总大小时只显示已接收大小和不限定进度条，不填造百分比或剩余时间。下载完先显示正在校验签名，进度条也换成不限定滚动，不把没有测量方法的校验画成百分比；只有插件验签成功才进入“立即重启并安装”的确认。进度框不是取消按钮，也不会在停止接收时自动关闭。内嵌公钥核验安装包签名、密钥身份与版本绑定；只停自己拥有的 Host/远程，安装器无法启动时尝试恢复 Host，NSIS 已开始后的失败不回滚。0.3.2 的安装包由 CI 在精确标签上用生产 minisign 密钥签名并公开，供已有 0.3.1 发现；实际安装由用户确认。它是 Tauri minisign，不是 Windows Authenticode，Windows 仍可能显示未知发布者。

## 数据与边界

- **官方数据。** 默认沿用当前用户的 `~/.dsh`；显式 `DSH_HOME` 优先。没有私有 DSH home、旧 Folo home 接管或副本。Folio 用官方 `dsh --profile web …` 路径，不修改 `web` 以外的旧 profile，也不删除旧账本。
- **Folio 自己的少量状态。** Folio 的 `%APPDATA%\dev.aurafolio.folio` 保存启动器日志、未读标记、窗口/启动偏好及手机远程偏好；远程启用期间还会临时写 Caddy/helper 配置，cloudflared 缺失的例外回退可能下载固定官方版本并在 `tools\` 保存已校验的第三方程序。配对材料不落盘，自动选出的 IPv6 地址不持久化。官方资料、凭据、会话与已安装 AuraFolio 设置位于官方 `~/.dsh`。`logs\folio-operations.jsonl` 另有本机操作记录：一次操作产生的更新检查、下载、校验、安装交接或关窗/开机设置状态共用该操作 id，并记录阶段、时间及计数字段；不记录 URL、响应正文、令牌或任意错误字符串。它同步追加、不联网上传，只在启动时把超过 2 MiB 的活文件转为 `folio-operations.previous.jsonl`；两次启动间活文件仍可暂时增长，旧的一代会被下一次轮转替换。托盘 `打开诊断日志…` 打开该目录。原有文本日志和 Host stderr 不是脱敏文本，可能含路径、端口、地址和 CLI 错误，不应把日志作为公开附件。
- **本地桥不是通用远程命令口。** 页面中的随包插件通过随机令牌保护的 loopback 桥请求已列出的操作，包括工作区文件只读访问、打开文档、未读与远程控制。桥要求请求带有当前官方 Host 的精确 Origin；缺 Origin、Host 尚未就绪或其他来源都拒绝。工作区文件操作只保留 `read`/`stat`/`open`，限定在官方 Host 登记的工作区根内；检查会解析已有符号链接和目录联接，拒绝真实目标越界或悬空链接。桥没有文件写入操作，旧 `.aurafolio` 侧车与根 `AGENTS.md` 写入范围已经移除；`HANDOFF.md` 与 `AGENTS.md` 只经 `@aurafolio/handoff` 的同源认证接口显式保存。`open` 只接受明确列出的文档/数据/源码/图片类型（例如 `.md`、`.txt`、`.png`、`.pdf`、`.html`），以默认应用打开，拒绝未知类型以及 `.hta`、`.lnk`、`.js`、`.ps1`、`.msi`、带宏的 Office 文件等可执行/脚本宿主类型；它还拒绝工作区根以下路径中的链接别名，并对真实目标复核类型白名单，防止内部 `.txt` 别名指向可执行文件。HTML/SVG 在浏览器中仍是活动内容；允许的是浏览器隔离的展示，不是原生代码执行。官方页面上的窄窗口权限只覆盖循环地址上的六个窗口操作，不授予文件、对话框、shell 或 `core:default`。
- **没有第二个运行时。** 新包没有独立账本、独立任务状态机或 mock 对话界面；`packages/` 里的八个增强插件及汇总包 bundle 仍然是随官方 Host 运行的源码，不随这次 Rust 重写改写为 Folio 的私有逻辑。

## 从源码验证

要求 Windows x64、Node 24（本机锁定依赖使用 Node 24.22.3）、Rust 1.90+ 和 Tauri 的 Windows 构建工具。官方 DSH 需另行安装并满足随包 `engines.dsh`；当前为 `>=0.3.0-rc.1 <0.4.0`，推荐基线记在 `launcher/known-good.json`。Folio 不打包 DSH、Node、pnpm 或模型凭据。

```powershell
# 在 aura-folio/folio-desktop，依赖已按 pnpm-lock.yaml 安装时：
node --test tests/launcher.test.mjs tests/window-actions.test.mjs tests/release.test.mjs
node node_modules/vite/bin/vite.js build
cargo test --manifest-path src-tauri/Cargo.toml --lib --offline
```

`pnpm test` 运行三份 Node 测试，覆盖启动界面、窗口动作、发布身份与随包公钥、签名环境隔离、合成载荷验签、不可变发布门控与装配自检；`pnpm build` 生成 Vite `dist/`。Rust 库测试覆盖启动状态机、CLI 兼容与链接、文件桥来源/令牌/只读路径边界与显式拒绝旧写入、手机远程/IPv6、更新交接和窗口动作，以及关窗偏好的持久化/失败回滚、块计数与进度格式、结构化记录。注册表的写入/删除往返测试会创建并清理唯一的 `HKCU\Software\AuraFolioTest-<pid>` 临时键，不碰生产 Run 值；它默认标为 ignored，须由普通完整性（不是本工作区低完整性构建目录）的测试进程显式运行。`folio-test-harness` feature 另运行隔离测试入口。CI 还运行随包插件与主题/设置回归。单元测试不等于真实手机、真实 UAC、签名安装或所有官方页面的验收。

正式签名构建需要构建机的 `TAURI_SIGNING_PRIVATE_KEY`（及设置了口令时的 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`），私钥绝不进仓库。CI 仅从专用的 `FOLIO_DESKTOP_SIGNING_PRIVATE_KEY` repository secret 提供 Folio Desktop 的密钥；不会复用旧启动器 `aura-folio.yml` 的 `TAURI_SIGNING_PRIVATE_KEY`，它是另一把密钥。`pnpm desktop:build` 调用 `scripts/build-signed-release.mjs`：先清除签名变量、编译并生成未签名 NSIS 包，再仅向独立 Tauri signer 传入私钥；它用随包公钥验签后才报告成功，并拒绝覆盖同版的既有安装器或签名。0.3.2 的公开构建由 `.github/workflows/folio-desktop-feed.yml` 在受门控的 Windows runner 上走这条路径；不能用本地临时签名替代生产发布证据。

```powershell
node scripts/prepare-release.mjs --out <资产目录>
# 仅在构建机已提供签名私钥、且目标资产存在时运行。
```

`.github/workflows/folio-desktop-feed.yml` 是 0.3.2 的签名发布通道：tag push 只构建并上传 Actions 产物；显式 `publish=true` 且精确 `folio-desktop-v0.3.2` 标签、peeled commit 一致时才进入发布 job。它先验证声明版本/Release notes，运行冻结依赖、桌面测试、Rust 和插件回归，再签名、独立验签、装配并校验；发布 job 查同版安装包/签名的不可变性，上传 `latest.json`、`SHA256SUMS.txt`、`release-receipt.json`，最后从公开 URL 核对。`prepare-release.mjs` 生成清单、哈希与收据，`verify-release.mjs` 独立核验签名/哈希/版本/URL；收据本身不是签名。`desktop:build` 不发布，公开可用性以 GitHub 的 `folio-desktop-feed` Release、CI 运行和公开收据为准。

## 验证范围与边界

当前源码新增的关窗询问、开机启动与下载进度尚未打包成签名安装版，也未做真实更新 feed 的下载/安装或真实开机重启验收。本轮编译与单元测试覆盖逻辑；普通完整性测试进程对唯一的临时键实际完成了写入、启用检查、删除与清理。另用临时原生控件探针实际打开过关窗提示（关闭返回不选择；勾选记住后点最小化返回 `minimize-to-tray, true`），并只用合成字节数打开过确定进度框（显示 `5.0 MiB / 20.0 MiB（25%）`、未结束时“继续”禁用、结束后自动关闭）。这些探针不是完整应用路径：没有通过真实窗口关闭事件保存设置或隐藏窗口，没有真实更新器下载/验签，也没有验证退出按钮、安装路径、重启后的实际开机行为、StartupApproved 禁用记录的清除效果、`Content-Length` 缺失时的视觉效果、UAC/SmartScreen 或生产 feed。原有的 0.3.2 发布证据和下方历史验证范围保持不变。

0.3.2 的发布证据是 GitHub Actions 生产签名运行的结论、已上传的安装包/`.sig`/公开清单和独立哈希/验签检查，以及已有 0.3.1 的内置更新器发现该版本。作者侧隔离 Host 的界面验收覆盖两套皮肤、浅深配色、设置预览的真实切换/持久化/禁用态/键盘焦点和通用标题字重；它不能替代公开下载、用户 UAC 确认或安装后的完整实机验收。实际安装由用户触发，本次不覆盖 NSIS 开始后的失败回滚或 Windows Authenticode/SmartScreen 信誉。

0.3.1 是上一版仅本地签名、安装和回退的历史记录，未上传公开源；其详情与限制见 [0.3.1 发布说明](RELEASE-0.3.1.md)。0.3.0 的记录同样只是历史。真实手机扫码、公网/蜂窝链路、真实 IPv6 路由与防火墙 UAC 弹窗仍不在这一版的已验收范围；自动化的状态测试、源码审计与生产签名证明不同层级，不能互相替代。

兼容检测与升级的下一阶段边界见[升级保障提案](../docs/upgrade-assurance.md)；它不是已实现功能或承诺日期。
