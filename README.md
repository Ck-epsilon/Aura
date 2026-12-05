# AuraFolio

AuraFolio 是 DSH 的桌面使用方式：官方 Web UI + 自研客户端插件 + 自研启动器。

- **一个安装单元**：`@aurafolio/bundle`（profile 只选它，行由它汇总）。
- **不重写**聊天、工具、权限、会话：全部复用官方实现，只替换显示形态与启动方式。
- **抗变更**：dsh 升级时只改命中槽位所属的包（见 `docs/compat.md`）。

## 目录

```
packages/       theme · core · rail · tools · settings · bundle    客户端插件
launcher/       Electron 启动器：拉 dsh、抓 URL、建窗、整树回收、崩溃重启、托盘
launcher-tauri/ Tauri 2 工程（归档）：本机 Rust 工具链缺 libgcc/link.exe，见 evidence/M5-tauri-attempt.md
dist/AuraFolio/ 便携分发目录（约 322 MB）：runtime + app + packages + cloudflared + AuraFolio.cmd
preview/        工具卡与项目栈预览壳（mock module loader，加载真实 client.js）
docs/           STATUS 状态真源 · compat 兼容映射 · dev-loop 内层循环 · acceptance 验收表
evidence/       每个里程碑的验收证据
```

## 安装

### A. 便携包（推荐体验路径）

双击 `dist\AuraFolio\AuraFolio.cmd`。首次启动会：

1. 使用你现有的 home `%USERPROFILE%\.dsh`（**继承全部会话历史与登录态**）；没有 dsh 的机器才用
   独立的 `%APPDATA%\AuraFolio\dsh-home`；
2. 在 home 里创建 `aurafolio` profile（从 web 模板）；
3. 安装随包的 6 个插件；
4. 拉起 dsh 并打开窗口。全程无浏览器、无 URL、无端口选择。

### 一键切换（免手动关浏览器版）

```powershell
# 查看会做什么
E:\workspaces\aura-folio\scripts\switch-to-aurafolio.ps1 -DryRun
# 执行：停掉正在跑的 dsh Host，然后启动 AuraFolio
E:\workspaces\aura-folio\scripts\switch-to-aurafolio.ps1
# AuraFolio 已在跑时重启它
E:\workspaces\aura-folio\scripts\switch-to-aurafolio.ps1 -Restart
```

也可以直接双击 `scripts\switch-to-aurafolio.cmd`。

反方向（回到浏览器版）：

```powershell
E:\workspaces\aura-folio\scripts\switch-to-browser.ps1 -DryRun   # 先看会做什么
E:\workspaces\aura-folio\scripts\switch-to-browser.ps1           # 关 AuraFolio → 起 dsh web → 浏览器打开带 token 的地址
E:\workspaces\aura-folio\scripts\switch-to-browser.ps1 -NoOpen   # 只打印 URL，不打开浏览器
```

或双击 `scripts\switch-to-browser.cmd`。

**同一台机器上只能跑一个 dsh Host。** 若浏览器版 `dsh web` 正在运行，AuraFolio 会检测到并
显示「已有 dsh 在运行」页面而不是另起一个（第二个 Host 会让 `session/create` 返回 403，
表现是"能开窗口但发不出消息"）。要用 AuraFolio：先退出浏览器版。

关窗 = 缩到托盘（任务栏图标仍在）；要真正结束进程，用托盘菜单的「退出」。

想用独立 home（不和浏览器版共用会话）：

```powershell
$env:AURAFOLIO_HOME = "$env:APPDATA\AuraFolio\dsh-home"
E:\workspaces\aura-folio\dist\AuraFolio\AuraFolio.cmd
```

### B. 源码安装

```powershell
$r = 'E:\workspaces\aura-folio\packages'
dsh plugin --profile aurafolio add "$r\core" "$r\cardea" "$r\rail" "$r\tools" "$r\theme" "$r\settings" "$r\bundle"
```

子包必须显式添加（bundle 的 `link:` 依赖不会自动落到 profile 根）；子包不声明 `dsh.bundle`，
因此只作为普通依赖安装，只有 bundle 成为 profile 层。

## 运行

```powershell
$env:AURAFOLIO_HOME = '<home>'      # 可选；省略则按上面的默认规则
cd E:\workspaces\aura-folio\launcher
node_modules\electron\dist\electron.exe .
```

## 升级 dsh

**不要用裸 npm 包升级**：实测 `@deepseek-ai/dsh@0.2.3-alpha.2` 的 npm 包里
`dsh-web-frontend` 缺少 `dist/`（rc.5 有 155 个文件、alpha.2 为 0），装完是空白页。
升级必须使用**包含前端构建产物**的分发物（官方安装器，或源码 `pnpm build` 后的产物）。

步骤：

1. `npm view @deepseek-ai/dsh dist-tags` 看版本；**先确认 Node ≥ 24.22.3（或 26.13.1+）**；
2. 读目标版本的 `docs/upgrade-guide/v<当前版本>/`，筛出命中 `docs/compat.md` 六表面的条目；
3. 只改命中包（实测 rc.5 → 0.2.3-alpha.2 命中 0 条、代码 0 改动）；
4. 跑 `docs/acceptance.md` 全表（**先看设置页 build 标记**确认新代码在跑）；
5. 通过后更新 `launcher/known-good.json` 与 `docs/compat.md` 基线行。

## 回滚

```powershell
dsh plugin --profile aurafolio remove '@aurafolio/bundle'   # 整包卸载，恢复官方 UI
```

单包禁用（例如只退回官方配色）：移除 `@aurafolio/theme` 后重启 Host。

## 已知限制

- 【D3】官方 `sidebar` 只向占位者提供 `{collapsed,width,drawer}`，替换它会带走设置/搜索/会话行
  等座位，因此 AuraFolio 采用**全局面板 + 侧栏入口**，不替换官方左栏。
- 【D2】真实对话需要凭据：首次使用在应用内登录，或复用 `%USERPROFILE%\.dsh`。
- 同一 DSH_HOME 不要同时运行浏览器版 `dsh web` 与 AuraFolio（存储争用）。
- 硬杀启动器主进程会留下 dsh，下次启动自动清理（`cleanupStale`）。
- 打包体积约 322 MB（Electron 运行时为主；另含随包 cloudflared 约 55 MB）。

## 开发内层循环

改链接包源码 → 页面数秒内自动更新（HMR）；改 profile 组合 → 重启 Host。详见 `docs/dev-loop.md`。
