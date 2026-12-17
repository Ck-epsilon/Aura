# launcher-tauri

AuraFolio 的 Tauri 2 外壳（Windows）。它负责：检查/准备 `dsh` profile 与插件、拉起 `dsh --profile aurafolio`、读它打印的 `dsh web: <url>`、在该 URL 上开 WebView 窗口；单实例、托盘、关窗收进托盘、退出时收回子进程树。

> 状态：**可构建、可产出三种分发物，但仍是实验性外壳，尚不可替代 Electron 版日常使用**。T18 的托盘 / 单实例 / 关窗到托盘 / 子进程树生命周期 / 外部 Host 检测与 `host.json` 残留回收已接入；T16 的首启 profile 创建、插件链接与 `@aurafolio/bundle` 选中校验已接入；T19 的桥已覆盖 Electron 的文件桥（`open`/`read`/`write`/`stat` 已补齐），`remote-*`/`ipv6-*` op 仍会明确返回“尚未在 Tauri 版移植”。
>
> 在正式替代 Electron 之前，安装器的显示名/安装目录/快捷方式暂用 **AuraFolio Tauri**，以免和同机仍安装的 Electron 版 AuraFolio 共用快捷方式与 `Software\aurafolio\AuraFolio` 安装位置值。内部 identifier 仍是 `dev.aurafolio.desktop`。正式替换时再改回 `AuraFolio` 并补迁移。

## 已实现

- **首启/每次启动 bootstrap**：优先复用 `~/.dsh`（`AURAFOLIO_HOME` 可覆盖），没有该目录时用 APPDATA 下的 app-owned home；profile 缺失时用 `web` 模板创建。按 `link:`/`file:` 的真实路径把随包 `packages/` 链接进 profile，并在安装后确认 `dsh.profile.bundles` 包含 `@aurafolio/bundle`。`dsh --version` 与 `known-good.json` 不一致时只告警、不拦截。
- **外部 Host 检测 / 残留回收**：启动自己的 dsh 前扫描所有 dsh Host 及其监听端口；已有 Host 时直接显示带端口号的 busy 页，不启动第二个 Host。托盘“重新检测并启动”走同一条路径。自己的 dsh 启动后写 `host.json`；下次启动只回收 PID 命令行仍匹配 `dsh` 与 `--profile aurafolio` 的残留树。
- **窗口与 Host**：splash 页先显示，后台等 dsh 打印 `dsh web:` 后导航到该 URL；dsh 的 stderr 继承到控制台。
- **托盘**（`tray-icon` feature）：显示 AuraFolio、重新检测并启动（重启 dsh）、退出。**检查更新…** 目前是禁用占位项，留给 T17 的更新器接线。左键单击托盘图标聚焦窗口，右键打开菜单。
- **单实例**：`tauri-plugin-single-instance`；第二次启动会转交参数并退出，已有窗口会被显示、取消最小化并聚焦。
- **生命周期**：关闭窗口只隐藏到托盘，不退出；托盘“退出”用 `taskkill /T /F` 结束 `cmd` 包装器与 dsh 子树后再退出。启动代次（generation）会作废尚未完成的旧启动，重启/退出不会留下旧 dsh。`RunEvent::Exit` 兜底清理子进程。
- **文件桥**（T19）：`flash`、`clear`、`unread-read`、`unread-apply`、`loop-read`、`review-read`、`review-set`、`open`、`read`、`write`、`stat`。工作区根只从 dsh 的 `storages/workspace.json` 读取：`write` 只允许已登记工作区的 `.aurafolio/`（md/json/jsonl/txt 或 assets）与该工作区根的 `AGENTS.md`；`open` 只允许已登记工作区内的路径，并按 Electron 的扩展名黑名单拒绝可执行文件；`read`/`stat` 保持 Electron 版的语义，不检查工作区范围。读不到 `storages/workspace.json` 时写入和打开一律拒绝（fail-closed）。桥 token 使用 OS 随机源（`getrandom`）；loopback 服务只接受 dsh Host 当前 origin 的浏览器请求并反射 CORS；请求体上限 16 MiB，单次写入上限 4 MiB；初始化脚本只在本机 hostname 激活，并在注入时绑定原生 `fetch`。`remote-*`/`ipv6-*` op 仍返回明确的“尚未在 Tauri 版移植”。

## 尚未实现

- **T17 更新器**：`tauri-plugin-updater` + minisign、更新前停止 dsh、安装与回滚；托盘里的“检查更新…”目前禁用。
- **T22 通路移植**：Caddy / cloudflared、反向代理 / WS / 隧道 / IPv6 防火墙 / LAN 选路，以及手机远程与“手机远程…”托盘入口；桥里的 `remote-*` / `ipv6-*` op 也随 T22 未移植。
- **崩溃恢复 / 桌面细节**：dsh 异常退出后的自动重启/退避与重连页；窗口位置/大小记忆、开机自启、`aurafolio://` 深链、`extra-plugins.json` 额外插件、启动时清理 WebView 缓存；发布构建目前仍是 Console 子系统（stderr 进控制台），尚未改为 GUI 子系统并落文件日志。
- **T21 / 移动端**：完整 GUI 冒烟、Android/iOS 目标。T20 的 Tauri CI job 已接入并在 2026-12-17 的 Windows run 中通过（Windows + Rust stable + `cargo test --locked` + `npx @tauri-apps/cli@2 build`，只上传 workflow artifact，不发布到 Release 或更新 feed）。已验证：隔离 stub-dsh 冒烟（启动、托盘创建、单实例聚焦、关窗隐藏）；真实 `:3080` Host 存在时的外部 Host 检测（busy 页带端口、未启动第二个 Host、未写 `host.json`）；受控进程验证残留 PID 回收；用 Tauri bootstrap 的等价 dsh 命令验证真实 dsh 0.3.0-rc.1 + pnpm 11.22.0 的隔离首启（profile 创建、10 个包链接、`@aurafolio/bundle` 选中）；2026-12-17 的 NSIS 安装器静默安装/卸载与 Electron 并装验证（`AuraFolio Tauri` 的 ARP、快捷方式与安装目录独立，Electron 的 ARP、快捷方式和文件哈希未变）；安装后的 Tauri 二进制在真实 Host 占用端口时显示 busy 页、未启动第二个 Host。尚未点验：托盘菜单的重启/退出点击、无其它 Host 时 Tauri 自己启动真实 dsh 并进入会话、以及本机进程内的真实首启 bootstrap（当前机器始终有 `:3080` Host，需另找无 Host 的窗口或 VM）。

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
#    -> target/release/bundle/nsis/AuraFolio Tauri_<ver>_x64-setup.exe

# 2) 免安装 exe（不生成安装包）
npx --yes @tauri-apps/cli@2 build --no-bundle
#    -> target/release/aurafolio.exe

# 3) 源码构建 / 开发
npx --yes @tauri-apps/cli@2 dev
#    或 cargo build --release
```

`cargo check`/`cargo test` 只验证 Rust 与前端资源嵌入；托盘图标、单实例、关窗隐藏与退出清理仍应以真实窗口/安装包验证（T21）。其中托盘菜单点击与真实 Host 启动尚未点验，NSIS 安装态已按上文中的记录验证。首次拉取新依赖（托盘 feature、`tauri-plugin-single-instance`）如遇网络问题，可设置代理后再重跑。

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
| `AuraFolio Tauri_0.1.0_x64-setup.exe` | 见构建日志 | 普通用户，一键安装 + 卸载项（与 Electron 版并装互不覆盖） |
| `AuraFolio-tauri-0.1.0-win-x64.zip` | 约 20 MB（含 cloudflared） | 免安装 |

## 与 Electron 版的边界

Electron 版（`launcher/`）仍是**功能完整**的启动器：托盘完整菜单（手机远程、更新、开机自启）、单实例、崩溃重启、残留清理、手机远程代理、完整文件桥、更新器。Tauri 版已接入托盘 / 单实例 / 关窗到托盘 / 子进程清理、首启插件安装、外部 Host 检测与文件桥；尚未移植更新器、手机通路、IPv6 防火墙、窗口状态与崩溃恢复。迁移顺序与剩余项见上表、`docs/AURAFOLIO-ARCH.md` 与仓库 README 的路线图。
