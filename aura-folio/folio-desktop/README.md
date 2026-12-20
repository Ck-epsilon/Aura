# Folio Desktop 0.3.1

Folio 是 Windows x64 上官方 DeepSeek Harness（DSH）Web 的桌面入口。窗口用 **Tauri 2 + React + Rust**；对话、工具、权限、会话、模型选择和插件加载仍由同一个官方 DSH Host 负责。Folio 不自带模型、不另开聊天界面，也不再有独立的任务、依据或 SQLite 账本。

0.2.0 的「安静旅程」已归档为[历史说明](RELEASE-0.2.0.md)与[历史设计](DESIGN-0.2.0.md)。0.3.0 不读取、迁移或删除旧 Folio 账本。

## 打开之后

1. **先看有没有官方 Host 在运行。** 若已有一个，Folio 停在只读提示页，显示它的回环端口，不停止、重启或改写它，也不会向它注入本次增强。若没有，Folio 检查当前用户可用的官方 `dsh`，再让官方 CLI 把随包插件链接到共用的 `web` profile，最后由 Folio 启动并监管一个属于自己的 `dsh web` Host。正常启动不会同时拉起第二个 Host。
2. **启动页是 Folio 自己的 React 界面。** 它只显示检查、准备、启动、等待或失败恢复；准备完成后，同一个 WebView 导航到刚才那个官方 Host 的回环地址。正在用或可重试的失败会在本地界面说明原因，环境缺失或不兼容不会偷偷安装或升级官方组件。
3. **看到的是官方界面，加上随包增强。** 官方 Host 加载 `@aurafolio/bundle` 及清单里的八个包：`rail`、`cardea`、`tools`、`theme`、`settings`、`core`、`loop`、`memory`。聊天、模型循环、权限、会话与插件插槽仍由官方实现。另一个试验目录 `@aurafolio/folio` 不在安装资源内。
4. **无边框窗口由 Folio 接管窗框。** 本地启动/恢复页和官方页面右上角都有最小化、最大化/还原、关闭三个真实按钮。拖动官方 Host 顶栏的空白区可移动窗口，双击可切换最大化，拖边缘仍交给 Windows 调整大小。Folio 给官方顶栏预留右侧空间，右侧边栏展开时的操作组也会让位，不替换官方按钮。官方页面尚未画出顶栏时，只在顶部提供隐形拖动条。外观和权限边界见[设计说明](DESIGN.md)。

## 托盘、手机与更新

- **原生托盘。** 右键或菜单键打开托盘菜单：`显示 Folio`、`手机远程…`、`检查更新…`、`退出 Folio`。左键托盘图标也显示并聚焦窗口。`手机远程…` 只把窗口带回 Folio 左栏已有的入口，不另造一套手机控制面板。
- **关闭与退出。** 关闭窗口会结束 Folio；托盘 `退出 Folio` 和应用的正常退出路径会先停掉本进程拥有的官方 Host 与手机远程。既有、并非本进程启动的 Host 不会被停。启动器自己拥有的进程使用任务树结束，正常退出与关闭已做真实进程检查。
- **手机远程。** 在官方界面的 Folio 左栏开启，沿用 Electron 版的官方 token/设备登录与 Caddy 反代、cloudflared 隧道能力。模式有 `tunnel`、`lan`、`auto` 和 IPv6 `direct6`；`auto` 可先选可达的局域网地址并保留隧道回退。登录、会话与设备吊销归官方 Host；Folio 只管理自己的反代/隧道、展示入口及回收自己拥有的进程。Folio 的配对能力只存在于当前进程内存：不写入 `remote-state.json`，载入旧候选状态时也不复用并会清掉遗留字段；重启进程或吊销后重新生成二维码。详见下文「验证范围与尚未闭合的部分」。
- **手动签名更新。** 只有安装版（可执行文件旁存在 NSIS 的 `uninstall.exe`）的托盘更新入口可用。启动时不检查；点托盘项后才读 GitHub `folio-desktop-feed` 的静态 `latest.json`，下载前和安装前分别确认。内嵌公钥验证安装包及其版本绑定签名；只接受同一 minisign 信任链签出的载荷。安装交接只停止 Folio 拥有的 Host/手机远程；安装器根本无法启动时恢复自己停掉的 Host。NSIS 一旦开始运行，其失败处理不再由应用回滚。更新包使用 Tauri minisign 签名，这不是 Windows Authenticode；当前安装包可能显示未知发布者。

## 数据与边界

- **官方数据。** 默认沿用当前用户的 `~/.dsh`；显式 `DSH_HOME` 优先。没有私有 DSH home、旧 Folo home 接管或副本。Folio 用官方 `dsh --profile web …` 路径，不修改 `web` 以外的旧 profile，也不删除旧账本。
- **Folio 自己的少量状态。** 安装版在 `%APPDATA%\dev.aurafolio.folio` 保存设置、日志、手机远程偏好与窗口行为记录。手机远程条目只保存开关、模式和端口偏好，不保存可复用配对值。默认位于 `~/.dsh` 的官方资料、凭据、会话和已安装 AuraFolio 插件设置不归 Folio 私有状态目录管理。日志会规避 Host URL 启动参数和令牌，不应把整个数据目录当作公开附件。
- **本地桥不是通用远程命令口。** 页面中的随包插件通过随机令牌保护的 loopback 桥请求文件读写、打开文档、未读与远程控制。桥要求请求带有当前官方 Host 的精确 Origin；缺 Origin、Host 尚未就绪或其他来源都拒绝。`read`/`stat` 与 `write`/`open` 都限定在官方 Host 登记的工作区根内；检查会解析已有符号链接和目录联接，拒绝真实目标越界或悬空链接。`write` 只允许根内 `.aurafolio` 的受限类型/大小或根 `AGENTS.md`；`open` 只接受明确列出的文档/数据/源码/图片类型（例如 `.md`、`.txt`、`.png`、`.pdf`、`.html`），以默认应用打开，拒绝未知类型以及 `.hta`、`.lnk`、`.js`、`.ps1`、`.msi`、带宏的 Office 文件等可执行/脚本宿主类型。两者还拒绝工作区根以下路径中的链接别名，并对真实目标复核完整策略（例如别名不能把 `.aurafolio` 指向普通源码，也不能把 `.txt` 指向 `.exe`）。HTML/SVG 在浏览器中仍是活动内容；允许的是浏览器隔离的展示，不是原生代码执行。官方页面上的窄窗口权限只覆盖循环地址上的六个窗口操作，不授予文件、对话框、shell 或 `core:default`。
- **没有第二个运行时。** 新包没有独立账本、独立任务状态机或 mock 对话界面；`packages/` 里的八个增强插件及汇总包 bundle 仍然是随官方 Host 运行的源码，不随这次 Rust 重写改写为 Folio 的私有逻辑。

## 从源码验证

要求 Windows x64、Node 24（本机锁定依赖使用 Node 24.22.3）、Rust 1.90+ 和 Tauri 的 Windows 构建工具。官方 DSH 需另行安装并满足随包 `engines.dsh`；当前为 `>=0.3.0-rc.1 <0.4.0`，推荐基线记在 `launcher/known-good.json`。Folio 不打包 DSH、Node、pnpm 或模型凭据。

```powershell
# 在 aura-folio/folio-desktop，依赖已按 pnpm-lock.yaml 安装时：
node --test tests/launcher.test.mjs tests/window-actions.test.mjs
node node_modules/vite/bin/vite.js build
cargo test --manifest-path src-tauri/Cargo.toml --lib --offline
```

`pnpm test` 运行两份 Node 测试；`pnpm build` 只生成 Vite `dist/`。Rust 库测试覆盖启动状态机、官方 CLI 兼容探测与链接、工作区文件桥的 Origin/令牌/路径边界、手机远程状态机与 IPv6、托盘更新交接、窗口按钮动作和注入样式。它们不等于真实手机、真实 UAC、真实签名升级或全部官方页面路径的验收。

正式签名构建需要构建机提供 `TAURI_SIGNING_PRIVATE_KEY`（及设置了口令时的 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`）；私钥绝不进仓库。`pnpm desktop:build` 使用 `src-tauri/tauri.release.conf.json` 生成 NSIS 安装包、分离 `.sig` 与更新载荷。

```powershell
node scripts/prepare-release.mjs --out <资产目录>
# 仅在构建机已提供签名私钥、且目标资产存在时运行。
```

汇总脚本核对版本、安装包、分离签名与 `latest.json` 的平台条目，输出 `SHA256SUMS.txt`。GitHub `folio-desktop-feed` 的发布 workflow 使用仓库 Actions secrets 构建同样的产物；未提供签名凭据的环境只能构建未签名安装包，不能生成可发布的更新签名。本次已在仓库外使用本机既有生产密钥为最终冻结安装器签名并装配本地发布暂存；没有上传到公开 feed，也没有触发该 workflow。

## 验证范围与尚未闭合的部分

0.3.0 的构建、隔离安装、生产 minisign 验签与升级回滚记录见[0.3.0 验收记录](../docs/evidence/2026-12-20-folio-desktop-0.3.0.md)。那是上一版的实测记录，不是 0.3.1 的验收证据。0.3.1 的变更、最终产物与验证范围以随版发布说明及独立验收记录为准；本地签名和隔离测试不等于公开 feed 已发布或 Windows Authenticode 已签名。

上一版验收记录同样列有明确的未覆盖项：真实手机扫码登录与跨公网/蜂窝链路、真实 IPv6 路由器与 UAC 防火墙弹窗、公开 feed 发布及 Windows Authenticode/SmartScreen 信誉。自动化的状态测试、隔离实跑与生产密钥签名证明不同层级，不能互相替代。
