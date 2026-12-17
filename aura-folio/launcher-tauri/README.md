# launcher-tauri

AuraFolio 的 Tauri 2 外壳（Windows）。它负责：检查/准备 `dsh` profile 与插件、拉起 `dsh --profile aurafolio`、读它打印的 `dsh web: <url>`、在该 URL 上开 WebView 窗口；单实例、托盘、关窗收进托盘、退出时收回子进程树。

> 状态：**可构建、可产出三种分发物，但仍是实验性外壳，尚不可替代 Electron 版日常使用**。T18 的托盘 / 单实例 / 关窗到托盘 / 子进程树生命周期已接入；T16 的首启 profile 创建、插件链接与 `@aurafolio/bundle` 选中校验已接入；T19 的文件桥只覆盖第一批 op，其余 op 会明确返回“尚未在 Tauri 版移植”。
>
> 尚缺“已有 dsh Host”检测：如果机器上已有使用同一 `DSH_HOME` 的 Host（浏览器版、Electron 版 AuraFolio 等）在运行，Tauri 版仍会启动第二个 Host，存在存储/网关争用风险。试用请设置隔离的 `AURAFOLIO_HOME`，并先关闭其它 Host。

## 已实现

- **首启/每次启动 bootstrap**：优先复用 `~/.dsh`（`AURAFOLIO_HOME` 可覆盖），没有该目录时用 APPDATA 下的 app-owned home；profile 缺失时用 `web` 模板创建。按 `link:`/`file:` 的真实路径把随包 `packages/` 链接进 profile，并在安装后确认 `dsh.profile.bundles` 包含 `@aurafolio/bundle`。`dsh --version` 与 `known-good.json` 不一致时只告警、不拦截。
- **窗口与 Host**：splash 页先显示，后台等 dsh 打印 `dsh web:` 后导航到该 URL；dsh 的 stderr 继承到控制台。
- **托盘**（`tray-icon` feature）：显示 AuraFolio、重新检测并启动（重启 dsh）、退出。**检查更新…** 目前是禁用占位项，留给 T17 的更新器接线。左键单击托盘图标聚焦窗口，右键打开菜单。
- **单实例**：`tauri-plugin-single-instance`；第二次启动会转交参数并退出，已有窗口会被显示、取消最小化并聚焦。
- **生命周期**：关闭窗口只隐藏到托盘，不退出；托盘“退出”用 `taskkill /T /F` 结束 `cmd` 包装器与 dsh 子树后再退出。启动代次（generation）会作废尚未完成的旧启动，重启/退出不会留下旧 dsh。`RunEvent::Exit` 兜底清理子进程。
- **文件桥**（T19 首批）：`flash`、`clear`、`unread-read`、`unread-apply`、`loop-read`、`review-read`、`review-set`。其余 op 返回明确的“尚未在 Tauri 版移植”。

## 尚未实现

- **外部 Host 检测 / 共享 home 防护**：尚未移植 Electron 的 `findOtherHostPorts`（扫描 dsh 的 node 进程和监听端口）；托盘“重新检测并启动”目前只重启自己的 dsh。共享 `~/.dsh` 时可能和另一个 Host 争用同一个 home；完成前只应在隔离的 `AURAFOLIO_HOME` 下运行。
- **T17 更新器**：`tauri-plugin-updater` + minisign、更新前停止 dsh、安装与回滚；托盘里的“检查更新…”目前禁用。
- **T22 通路移植**：Caddy / cloudflared、反向代理 / WS / 隧道 / IPv6 防火墙 / LAN 选路，以及手机远程与“手机远程…”托盘入口。
- **T19 其余文件桥 op**：打开 transcript 路径等需要工作区根校验的 op，以及其余 Electron 桥能力。
- **残留清理与崩溃恢复**：记录并回收上次启动遗留的 dsh pid、`host.json` 状态文件、dsh 异常退出后的自动重启/退避与重连页。
- **桌面细节**：开机自启、窗口位置/大小记忆、`aurafolio://` 深链、`extra-plugins.json` 额外插件、启动时清理 WebView 缓存。
- **T20 / T21 / 移动端**：Tauri CI job、完整 GUI 冒烟、Android/iOS 目标。隔离 stub-dsh 冒烟已验证启动、托盘创建、单实例聚焦与关窗隐藏；托盘菜单的重启/退出点击、真实 dsh Host 与首启 bootstrap、NSIS 安装态尚未点验。

## 前置

| 依赖 | 版本 | 说明 |
|---|---|---|
| Rust | stable（MSVC，≥ 1.90） | Tauri 2.12 与 `tauri-plugin-single-instance` 2.5 要求 1.90 |
| MSVC 生成工具 | VS 2022 生成工具，含“使用 C++ 的桌面开发” | 提供 `link.exe` |
| WebView2 Runtime | Evergreen | Win10/11 一般自带；安装器已内嵌引导程序 |
| Node + 官方 DSH | 由用户自备 | 外壳只调用 `dsh`，不打包 DSH；首次安装插件还需要 pnpm（`dsh` 的报错会原样显示在 splash） |

`cargo` 不在 PATH 时，把 rustup 默认 bin 目录加入 PATH（使用自定义 `CARGO_HOME` / `RUSTUP_HOME` 时换成对应目录）：

```powershell
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
```

## 构建与检查

```powershell
cd aura-folio\launcher-tauri

# 快速编译检查 + 纯 Rust 单元测试
cargo check
cargo test

# 1) 安装器（NSIS，per-user，内嵌 WebView2 引导）
npx --yes @tauri-apps/cli@2 build
#    -> target/release/bundle/nsis/AuraFolio_<ver>_x64-setup.exe

# 2) 免安装 exe（不生成安装包）
npx --yes @tauri-apps/cli@2 build --no-bundle
#    -> target/release/aurafolio.exe

# 3) 源码构建 / 开发
npx --yes @tauri-apps/cli@2 dev
#    或 cargo build --release
```

`cargo check`/`cargo test` 只验证 Rust 与前端资源嵌入；托盘图标、单实例、关窗隐藏与退出清理仍应以真实窗口/安装包验证（T21），其中托盘菜单点击与 NSIS 安装态尚未验证。首次拉取新依赖（托盘 feature、`tauri-plugin-single-instance`）如遇网络问题，可设置代理后再重跑。

安装器与免安装包都会带上 `packages/`、`docs/`（安装后落在安装根目录，与 exe 平级）。`bundle.resources` 直接引用仓库里的 `../packages`、`../docs`、`../launcher/known-good.json`，不需要预复制。cloudflared 体积大（约 55 MB），只有免安装 zip 会带，安装器按需另放。

一键出「安装器 + 免安装 zip + bare exe」：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ..\scripts\package-tauri.ps1
#    -> release/AuraFolio-tauri-<ver>-win-x64.zip
```

## 产物对照

| 产物 | 大小（0.1.0 早期实测，随依赖变化以实际构建为准） | 适用 |
|---|---|---|
| `aurafolio.exe` | 约 6.6 MB | 源码构建输出 / 调试 |
| `AuraFolio_0.1.0_x64-setup.exe` | 见构建日志 | 普通用户，一键安装 + 卸载项 |
| `AuraFolio-tauri-0.1.0-win-x64.zip` | 约 20 MB（含 cloudflared） | 免安装 |

## 与 Electron 版的边界

Electron 版（`launcher/`）仍是**功能完整**的启动器：托盘完整菜单（手机远程、更新、开机自启）、单实例、崩溃重启、残留清理、手机远程代理、完整文件桥、更新器。Tauri 版已接入托盘 / 单实例 / 关窗到托盘 / 子进程清理与首启插件安装（隔离 stub-dsh 冒烟验证了窗口启动、托盘创建、单实例聚焦与关窗隐藏），尚未移植外部 Host 检测、更新器、手机通路与文件桥全量；迁移顺序与剩余项见上表、`docs/AURAFOLIO-ARCH.md` 与仓库 README 的路线图。
