# AuraFolio

> DSH（DeepSeek Harness）的桌面使用方式：官方 Web UI + 一组客户端插件 + 自带启动器。
> A Windows desktop shell and UI layer for [DeepSeek Harness](https://github.com/deepseek-ai).

- **不重写**聊天、工具、权限、会话存储：全部复用官方实现，只替换显示形态与启动方式。
- **一个安装单元**：`@aurafolio/bundle`，profile 只选它，插件行由它汇总。
- **可跟随**：DSH 升级时只改命中槽位所属的包，映射表见 [`docs/compat.md`](docs/compat.md)。

> 非官方项目，与 DeepSeek 官方无隶属关系。需要先安装官方 DSH。

## 它提供什么

| 包 | 作用 |
|---|---|
| `@aurafolio/rail` | 项目栈：工作区即项目、会话即卡片；左栏入口、会话头 chip、手机远程面板 |
| `@aurafolio/cardea` | 回合折叠：按工具/推理/上下文/重试分类汇总，带每类耗时 |
| `@aurafolio/tools` | 工具卡：read / bash / pwsh / edit / write / apply_patch 的展示形态 |
| `@aurafolio/theme` | 纸感主题：令牌覆盖 + 字体 |
| `@aurafolio/settings` | 「设置 → AuraFolio」分节 |
| `@aurafolio/core` | 输入框行为与共享小工具 |
| `@aurafolio/loop` | 会话内循环：回合之间投递提示词（Host 侧） |
| `@aurafolio/memory` | 工作区记忆：append-only 原文日志 + 可重建索引（Host 侧） |
| `@aurafolio/review` | 独立审查：`/review` + `review_verdict`（Host 侧） |

## 目录

```
packages/       客户端插件与 Host 插件（bundle 汇总）
launcher/       Electron 启动器：拉起 dsh、抓 URL、建窗、托盘、手机远程代理、文件桥
launcher-tauri/ Tauri 2 工程（实验）：换壳中的外壳，暂未接管启动
preview/        工具卡与项目栈预览壳（mock module loader，加载真实 client.js）
docs/           产品、架构、兼容映射、验收表
scripts/        打包与开发脚本
```

## 要求

- Windows 10/11（当前版本仅支持 Windows）。
- 运行源码：Node ≥ 24.22.3（或 26.13.1+）。
- 官方 DSH：`engines.dsh = ">=0.2.2-rc.5 <0.4.0"`；已验证 0.2.2-rc.5 与 0.3.0-rc.1，放行整个 0.3 线（含 0.3.0 正式版）。

## 安装（源码）

```powershell
$r = '<this repo>\packages'
dsh plugin --profile aurafolio add "$r\core" "$r\cardea" "$r\rail" "$r\tools" "$r\theme" "$r\settings" "$r\bundle"
```

子包必须显式添加（bundle 的 `link:` 依赖不会自动落到 profile 根）；子包不声明 `dsh.bundle`，因此只作为普通依赖安装，只有 bundle 成为 profile 层。

## 运行

```powershell
$env:AURAFOLIO_HOME = '<home>'      # 可选；省略时用 launcher 的默认目录
cd launcher
node_modules\electron\dist\electron.exe .
```

关窗 = 缩到托盘；要结束进程用托盘菜单的「退出」。

## 升级 DSH

1. `npm view @deepseek-ai/dsh dist-tags` 看版本；确认 Node 满足官方要求；
2. 读目标版本的 `docs/upgrade-guide/v<当前版本>/`，按 [`docs/compat.md`](docs/compat.md) 的插槽表筛条目；
3. 只改命中包；
4. 跑 [`docs/acceptance.md`](docs/acceptance.md) 全表；
5. 更新 `launcher/known-good.json` 与 `docs/compat.md` 基线。

## 已知限制

- 同一 `DSH_HOME` 不要同时运行浏览器版 `dsh web` 与 AuraFolio（存储争用）。
- 官方 `sidebar` 只向占位者提供 `{collapsed,width,drawer}`，替换会带走设置/搜索/会话行，因此采用**全局面板 + 侧栏入口**，不替换官方左栏。
- 便携包体积较大（Electron 运行时 + 随包 cloudflared）。

## 路线图

- 启动器迁移到 Tauri 2（Rust），先瘦身再换壳：手机认证交给官方 `remote-connection`，folio 只保留通路（IPv6 直连 / cloudflared 隧道 / 局域网探测）。
- 一键检查并安装更新（`tauri-plugin-updater` + NSIS）。

## 许可

[MIT](LICENSE)。非官方项目；DSH 本身按其自身许可分发，本仓库不包含其代码。
