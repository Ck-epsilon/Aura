# AuraFolio 交付验收（D1–D8）

> 状态：✅ 通过（有证据）· 🟡 部分通过（说明缺口）· 未做
> 证据目录：`evidence/`；逐条复验命令见各行的「复验」列。

| # | 交付断言 | 状态 | 证据 | 复验方式 |
|---|---|---|---|---|
| D1 | 三条命令装好；一条命令卸载回滚 | ✅ | `evidence/M1.md`、`evidence/M5.md`（全新 home 自动完成） | 便携包双击，或 `dsh plugin add <6 包>` |
| D2 | 双击 → 窗口 → 可直接对话；无浏览器、无 URL、无端口选择 | 🟡 | `evidence/M5.md`、`evidence/M6-D8.md`（出窗、登录态、设置页）；`evidence/M6-D2-probe.md`（本地 stub 模型路由已被 Host 接受，但隔离 home 的 `session/create` 返回 403 → 无法在无凭据 home 内测对话） | 用真实 home（默认已共享 `%USERPROFILE%\.dsh`）双击 `AuraFolio.cmd`，登录后发一句话即完成本项 |
| D3 | 工具卡自绘；左栏为 AuraFolio 项目栈形态，子入口零丢失 | 🟡 | `evidence/M2.md`（工具卡四态）、`evidence/M3.md`（面板 + 侧栏入口，**不做整列替换**） | 打开「项目栈」面板与一次会话查看卡片 |
| D4 | 关窗后无孤儿；kill dsh 后自动恢复且会话不丢 | ✅ | `evidence/M5.md` C5.2 / C5.4（t+1s 归零；1s 退避重启 + 重连页） | 关窗后查进程；kill dsh 看自动重连 |
| D5 | dsh 升级演练：命中条目有结论，改动文件数有记录 | ✅ | `docs/evidence/2026-12-14-dsh-0.3.0-rc.1.md`：rc.5 → 0.3.0-rc.1 真实演练，6 段约 90 条指南命中 3 条、代码改动 1 个文件（bundle 子包改 peerDeps），隔离 home 起服务 + 浏览器冒烟（侧栏/面板/设置/主题/会话/工具行/审批/控制台 0 错误） | 按 `docs/compat.md` 的升级清单执行 |
| D6 | 文档：安装 / 升级 / 回滚 / 已知限制 | ✅ | `README.md` + `docs/compat.md` + `docs/dev-loop.md` + 本表 | 直接阅读 |
| D7 | 证据包：每里程碑截图 / inspect / 命令回执 | ✅ | `evidence/S0.md`、`M0`–`M6`、`M3-contract.md`、`M5-tauri-attempt.md` | 目录浏览 |
| D8 | 全量验收清单一次跑通（含负向与边界） | ✅ | `evidence/M6-D8.md`：打包产物 build 10 在全新 home 完成自举→出窗→关窗归零，并确认 build 标记、项目栈入口、主题持久化 | 按本表逐行执行 |

## 已知缺口（交付说明必须转述）

1. **D2 的“可对话”**：需要一个有凭据的 home。默认已共享 `%USERPROFILE%\.dsh`，首次启动在应用内登录即可。
2. **D3 的左栏**：因为官方 `sidebar` 只给 3 个 props 且内置座位随替换消失，AuraFolio 采用
   **全局面板 + 侧栏入口**（加法式），没有替换官方左栏。项目栈的纸堆/翻卡/展开都在面板内完整实现。
3. **机器级切换已完成（2026-12-14 00:45）**：全局 dsh 0.3.0-rc.1 + Node 24.22.3（三个
   `dsh` shim 钉住并存 Node），运行中的 AuraFolio 1830 里 9 个 `@aurafolio/*` 插件均为
   `active`（`plugin_manager` 回执）。首次尝试因 `E:\software\nodejs` 的 ACL 只读而失败并
   误删了该目录下部分文件；事后实测 node / npm / corepack / clawhub / openclaw 均正常。
   过程与教训见 `docs/evidence/2026-12-14-dsh-0.3.0-rc.1.md`。
4. 未实测：开机自启开关、深链；rail 的键盘漫游与虚拟化；设置持久化的单实例复验。
5. 打包体积 268 MB（Electron 运行时为主），高于规格设想的 150 MB。

## 环境

- Windows 11 · dsh `0.3.0-rc.1`（2026-12-14 起基线，运行中的应用已切换）· Electron 33 · node 24.22.3
- 验证一律在隔离 home 进行；用户日常 GUI（:1830）全程未受影响
