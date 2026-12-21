# AuraFolio 交付验收（D1–D10）

> **Historical record — not the current Folio Desktop 0.3.1 acceptance gate.** This table records earlier packaged-shell checks through 2026-12-19 (primarily the old Electron shell and an experimental Tauri shell). Its ✅/🟡 states and commands do not establish acceptance of the current `folio-desktop` 0.3.1 app, its production-key-signed baseline, or any later candidate. Old feeds and entry-point names below are history; use the [current desktop README](../folio-desktop/README.md), its release notes, and the dated records actually cited for a specific build. Current worktree acceptance gaps are tracked in local working evidence, not promoted into this historical table.

> 状态：✅ 通过（有证据）· 🟡 部分通过（说明缺口）· 未做
> 证据目录：`evidence/`；逐条复验命令见各行的「复验」列。

| # | 交付断言 | 状态 | 证据 | 复验方式 |
|---|---|---|---|---|
| D1 | 三条命令装好；一条命令卸载回滚 | ✅ | `evidence/M1.md`、`evidence/M5.md`（全新 home 自动完成） | 便携包双击，或 `dsh plugin add <10 包>` |
| D2 | 双击 → 窗口 → 可直接对话；无浏览器、无 URL、无端口选择 | 🟡 | `evidence/M5.md`、`evidence/M6-D8.md`（出窗、登录态、设置页）；`evidence/M6-D2-probe.md`（本地 stub 模型路由已被 Host 接受，但隔离 home 的 `session/create` 返回 403 → 无法在无凭据 home 内测对话） | 用真实 home（默认已共享 `%USERPROFILE%\.dsh`）双击 `AuraFolio.cmd`，登录后发一句话即完成本项 |
| D3 | 工具卡自绘；左栏为 AuraFolio 项目栈形态，子入口零丢失 | 🟡 | `evidence/M2.md`（工具卡四态）、`evidence/M3.md`（面板 + 侧栏入口，**不做整列替换**） | 打开「项目栈」面板与一次会话查看卡片 |
| D4 | 关窗后无孤儿；kill dsh 后自动恢复且会话不丢 | ✅ | `evidence/M5.md` C5.2 / C5.4（t+1s 归零；1s 退避重启 + 重连页） | 关窗后查进程；kill dsh 看自动重连 |
| D5 | dsh 升级演练：命中条目有结论，改动文件数有记录 | ✅ | `docs/evidence/2026-12-14-dsh-0.3.0-rc.1.md`：rc.5 → 0.3.0-rc.1 真实演练，6 段约 90 条指南命中 4 条、代码改动 1 个文件（bundle 子包改 peerDeps），隔离 home 起服务 + 浏览器冒烟（侧栏/面板/设置/主题/会话/工具行/审批/控制台 0 错误）；T7 `usePresentation` 后续接入见 `docs/evidence/2026-12-15-cardea-v2.md`；`docs/evidence/2026-12-19-dsh-0.3.0-rc.4.md`：rc.1 → rc.4 的 5 条指南命中 0 条，隔离前缀 + 全新/复制 web profile 加载与 fresh Host HTTP 200 通过；同日晚完成**实机** rc.1 → rc.4（首次因旧手工 shim `EEXIST` 自动回滚，修正后第二次成功） | 按 `docs/compat.md` 的升级清单执行 |
| D6 | 文档：安装 / 升级 / 回滚 / 已知限制 | ✅ | `README.md` + `docs/compat.md` + `docs/dev-loop.md` + 本表 | 直接阅读 |
| D7 | 证据包：每里程碑截图 / inspect / 命令回执 | ✅ | `evidence/S0.md`、`M0`–`M6`、`M3-contract.md`、`M5-tauri-attempt.md` | 目录浏览 |
| D8 | 全量验收清单一次跑通（含负向与边界） | ✅ | `evidence/M6-D8.md`：打包产物 build 10 在全新 home 完成自举→出窗→关窗归零，并确认 build 标记、项目栈入口、主题持久化 | 按本表逐行执行 |
| D9 | DSH 0.3 工作步骤表现兼容：Cardea 接 `usePresentation` / `programCallsOpen`，四模式折叠语义明确，完全展开不隐藏官方过程行与程序调用 | 🟡 | `docs/evidence/2026-12-15-cardea-v2.md`：四模式、台账头跟随 `turnProcess.open`、`cardeaFold` 开关、官方过程组隐藏、空闲 rAF 151→0 已实测；`scripts/test-cardea.cjs` 覆盖程序子调用递归与四模式决策。缺口：隔离 home 无真实 `run_code` 会话，程序调用的浏览器视觉回归待补 | `node scripts/test-cardea.cjs`；按 evidence 的表切换四模式 |
| D10 | Tauri 实验外壳的安装版支持托盘手动检查/下载/安装更新；版本错配与签名篡改被拒绝；安装器启动失败时恢复 Host | ✅ | `docs/evidence/2026-12-18-tauri-updater.md`：隔离环境完成 0.1.0 → 0.1.1 升级，拒绝清单/签名版本不一致与篡改载荷，安装器启动失败后恢复 Host；生产 `aurafolio-tauri-feed` 已发布 0.1.1，生产 feed 的 0.1.0 → 0.1.1 实测通过；T17 里程碑 `cargo test --locked` 83 passed（当前全量 122）。安装器仍无 Authenticode 签名 | 从托盘「检查更新…」对生产 feed 执行 0.1.0 → 0.1.1 升级 |

## 已知缺口（交付说明必须转述）

1. **D2 的“可对话”**：需要一个有凭据的 home。默认已共享 `%USERPROFILE%\.dsh`，首次启动在应用内登录即可。
2. **D3 的左栏**：因为官方 `sidebar` 只给 3 个 props 且内置座位随替换消失，AuraFolio 采用
   **全局面板 + 侧栏入口**（加法式），没有替换官方左栏。项目栈的纸堆/翻卡/展开都在面板内完整实现。
3. **机器级切换已完成（2026-12-14 00:45）**：全局 dsh 0.3.0-rc.1 + Node 24.22.3（三个
   `dsh` shim 钉住并存 Node），运行中的 AuraFolio 1830 里 9 个 `@aurafolio/*` 插件均为
   `active`（`plugin_manager` 回执）。首次尝试因 `E:\software\nodejs` 的 ACL 只读而失败并
   误删了该目录下部分文件；事后实测 node / npm / corepack / clawhub / openclaw 均正常。
   过程与教训见 `docs/evidence/2026-12-14-dsh-0.3.0-rc.1.md`。
4. 未实测：开机自启开关、深链（Electron 与 Tauri 均已实现，但真实点击深链、登录项随 Windows 启动与开关交互未实测）；rail 的键盘漫游与虚拟化；设置持久化的单实例复验。
5. 打包体积 371.8 MB（Electron 运行时 + 随包 cloudflared 55.5 MB + Caddy 52 MB），高于规格设想的 150 MB。
6. 手机远程（2026-12-14 重构）：认证/设备管理改用 DSH 官方 token provider 与 device hub，本机反代改用随包 Caddy 2.11.9；为支持跨 origin 自动切换，代理把官方 cookie 的 `SameSite=Strict` 放宽为 `Lax`（Cookie 仍 HttpOnly，跨站 API/表单仍不携带）。官方「设置 → 远程连接」在 loopback 公告地址下不显示二维码，手机二维码由 AuraFolio helper 提供。官方设备登出要求发起端是已识别设备（桌面/手机官方页面）。Tauri 版已于 2026-12-18 接入同一官方 token/cookie 会话、Caddy 反代与隧道/自动/局域网通路（helper、二维码、吊销与重连均有自动化测试），并随后接入 IPv6 直连：稳定地址检测、60 秒首扫、10 秒地址轮换监视、按程序限定的 Windows 防火墙规则/UAC 流程与 `ipv6-*` 桥 op 已实现并有自动化测试。为避免改动本机防火墙，测试注入 UAC/防火墙/探测 runner，不执行真实提权；真实 UAC/防火墙弹窗、真实手机/路由器与公网链路仍未验证。cloudflared 运行期下载回退已移植，测试用本机 HTTP mock 覆盖缓存/下载/失败/取消/临时文件清理，真实 GitHub 下载未在启动器中运行验证；详见 [Tauri 手机远程验证](evidence/2026-12-18-tauri-remote.md) 与 [Tauri 桌面细节验证](evidence/2026-12-18-tauri-parity.md)。本次没有达到“代码量 1/10 / 请求延迟 100×”：代码量、前后基准与浏览器验收记录保存在工作区 `.aurafolio/`（本地工作记录，未提交）。
7. **应用更新（2026-12-15 实现，2026-12-17 实测）**：Electron 版通过 `electron-updater` + NSIS 提供托盘手动检查/下载/重启安装；`0.1.3` 已通过 GitHub Release `aurafolio-feed` 发布，main/tag CI 均成功；真实 `0.1.2 → 0.1.3` NSIS 升级已验证，更新期间已有的独立 DSH Host（`:3080`）未中断，新启动器未启动第二个 Host（见 `docs/evidence/2026-12-17-folio-updater-0.1.3.md`）。**仍缺**：Authenticode 签名与 SmartScreen（SignPath 状态见 `docs/CODE_SIGNING_POLICY.md`）；便携 zip 用户仍需手动安装一次 NSIS 版。
8. **DSH 0.3 工作步骤表现（2026-12-15）**：Cardea 已按四模式接入 `usePresentation`，完全展开时不再隐藏官方过程行/程序调用；但隔离 home 没有真实 `run_code` 会话，程序子调用的浏览器视觉回归未做。另：`conversation.header.leading` 在 0.3 是 single 槽位，AuraFolio 目前占位可工作，但与其他占位插件存在冲突风险，长期自有座位/协调策略待定。
9. **DSH 0.3 兼容收尾（2026-12-15）**：已修 `review_status`、工作区重命名、运行中归档确认、手机/LAN 假审查开关、工具卡 `useDisclosure`、新会话访问门、`/loop` 空 prompt 与 home 回退、子智能体运行指示、主题/轮询性能、启动器 `@aurafolio/bundle` 选择校验。`scripts/test-*.cjs` 共 20 个，18 个通过（明细与缺口见 `docs/evidence/2026-12-15-folio-0.3-compat.md`）；`test-lan-mode`/`test-pairing` 仍是硬编码旧 checkout 与 :1830 活 DSH 的旧 remote 集成测试。工作区改名、运行中归档确认、新会话访问门、tool 卡片展开重置等 UI 行为目前只有接线级/单测覆盖，需在桌面打包件里点验。
10. **Tauri 更新器（T17，2026-12-18）**：安装版只提供托盘手动入口；隔离验证覆盖 0.1.0 → 0.1.1、版本错配/篡改拒绝和安装器启动失败恢复 Host（`docs/evidence/2026-12-18-tauri-updater.md`）。生产 `aurafolio-tauri-feed` 已首次发布 0.1.1，并实测 0.1.0 → 0.1.1 通过；minisign 只用于应用内校验，安装器仍无 Authenticode；安装器一旦开始执行，其失败不在 Tauri 自动回滚范围内。T17 验证时更新器会在 `%TEMP%` 留下 `AuraFolio Tauri-<ver>-updater-*` 解压目录；当前代码已加入启动时和安装器启动失败后的清理（跳过链接/重解析点、只匹配本应用前缀），真实成功升级后的下一启动清理尚未端到端验证。
11. **Tauri 桌面细节与迁移（2026-12-18）**：已实现 cloudflared 运行期下载回退、更新器临时目录清理、IPv6 DDNS hostname、Electron userData 一次性迁移、开机自启、`aurafolio://` 深链、`extra-plugins.json` 和启动时 WebView2 缓存清理；`cargo test --locked` 全量 **122 passed**，详见 [Tauri 桌面细节验证](evidence/2026-12-18-tauri-parity.md)。未做真实启动器验证：迁移在真实启动时的结果、深链点击/冷启动、登录项随 Windows 启动、WebView2 缓存实际清除效果、真实 GitHub 下载和真实成功升级后的临时目录清理；测试注入临时目录、mock HTTP 与纯函数，不启动 Tauri、Host、安装器或 Electron。这些功能的运行时缺口不改变其它桌面验收项的状态。
12. **DSH rc.4 推荐基线已在实机生效（2026-12-19）**：隔离前缀、全新 home、复制的现有 web profile 与 fresh Host HTTP 200 验证见证据。rc.4 的 5 条升级指南属于 CUA 或内置 chat，AuraFolio 无兼容性代码改动；`known-good.json` 推荐基线为 rc.4，区间仍从 rc.1 起，旧版不强制升级。**实机已切到 rc.4**：用户授权后，晚 15:25 全局 DSH 与 live `127.0.0.1:3080` Host 均为 `0.3.0-rc.4`，Node 24.22.3-pinned shim 已恢复并核对哈希；真实 web profile 按官方迁移去掉 `dsh-cua-bundle`、保留 `dsh-pstack` 并添加 `ui-cua` 配置（dump exit 0、pstack 17 条、失败标记 0）。第一轮因旧手工 shim 导致 npm `EEXIST` 已自动恢复 rc.1；修正后第二轮成功。切换时停过旧 Host，旧页显示重连/服务版本变化需刷新加载 rc.4 前端。未在 rc.4 下重跑完整浏览器点击或 Tauri 对话框。详见 [rc.4 验证证据](evidence/2026-12-19-dsh-0.3.0-rc.4.md)。

## 环境

- Windows 11 · 2026-12-14 实机切到 dsh `0.3.0-rc.1`；2026-12-19 实机切到 `0.3.0-rc.4`（推荐基线与 live 一致）· Electron 33 · node 24.22.3
- 验证一律在隔离 home 进行；用户日常 GUI（:1830）全程未受影响
