# launcher-tauri

AuraFolio 的 Tauri 2 外壳（Windows）。它负责：检查/准备 `dsh` profile 与插件、拉起 `dsh --profile aurafolio`、读它打印的 `dsh web: <url>`、在该 URL 上开 WebView 窗口；单实例、托盘、关窗收进托盘、退出时收回子进程树。

> 状态：**可构建、可产出三种分发物，但仍是实验性外壳，尚不可替代 Electron 版日常使用**。T18 的托盘 / 单实例 / 关窗到托盘 / 子进程树生命周期 / 外部 Host 检测与 `host.json` 残留回收已接入；T16 的首启 profile 创建、插件链接与 `@aurafolio/bundle` 选中校验已接入；T19 的桥已覆盖 Electron 的文件桥（`open`/`read`/`write`/`stat` 已补齐），`remote-*`/`ipv6-*` op 仍会明确返回“尚未在 Tauri 版移植”；窗口状态记忆、Host 崩溃退避重启与重连页、GUI 发布构建和 `launcher.log` 也已接入。
>
> 在正式替代 Electron 之前，安装器的显示名/安装目录/快捷方式暂用 **AuraFolio Tauri**，以免和同机仍安装的 Electron 版 AuraFolio 共用快捷方式与 `Software\aurafolio\AuraFolio` 安装位置值。内部 identifier 仍是 `dev.aurafolio.desktop`。正式替换时再改回 `AuraFolio` 并补迁移。

## 已实现

- **首启/每次启动 bootstrap**：优先复用 `~/.dsh`（`AURAFOLIO_HOME` 可覆盖），没有该目录时用 APPDATA 下的 app-owned home；profile 缺失时用 `web` 模板创建。按 `link:`/`file:` 的真实路径把随包 `packages/` 链接进 profile，并在安装后确认 `dsh.profile.bundles` 包含 `@aurafolio/bundle`。`dsh --version` 与 `known-good.json` 不一致时只告警、不拦截。
- **外部 Host 检测 / 残留回收**：启动自己的 dsh 前扫描所有 dsh Host 及其监听端口；已有 Host 时直接显示带端口号的 busy 页，不启动第二个 Host。托盘“重新检测并启动”走同一条路径。自己的 dsh 启动后写 `host.json`；下次启动只回收 PID 命令行仍匹配 `dsh` 与 `--profile aurafolio` 的残留树。
- **窗口与 Host**：splash 页先显示，后台等 dsh 打印 `dsh web:` 后导航到该 URL；启动 URL 所在的 stdout 行不写日志，之后 stdout 持续排空；stderr 按行（每条最多 400 字符）写入 `launcher.log`。
- **崩溃恢复**：Host 进程退出，或没有打印出可用的启动 URL 时，清空本次 Host 状态并显示 `ui/reconnect.html` 重连页（显示第几次自动重试与下一次等待时间）；自动重启按 1、2、4、8、16、30 秒退避，只有读到有效启动 URL 才清零。托盘“重新检测并启动”会取消待执行的重启、清零退避并立即重开一代 Host；过期的启动/恢复线程会被 generation 检查丢弃。
- **托盘**（`tray-icon` feature）：右键打开原生菜单，包含显示 AuraFolio、重新检测并启动（重启 dsh）、检查更新…和退出。**检查更新…** 目前是禁用占位项，留给 T17 的更新器接线；左键单击托盘图标聚焦窗口。
- **单实例**：`tauri-plugin-single-instance`；第二次启动会转交参数并退出，已有窗口会被显示、取消最小化并聚焦。
- **生命周期**：关闭窗口只隐藏到托盘，不退出；关闭、隐藏和退出前把最新窗口几何落盘。托盘“退出”先停止 dsh 子树、清空 `host.json`，再退出；启动代次（generation）会作废尚未完成的旧启动，重启/退出不会留下旧 dsh。`RunEvent::Exit` 兜底清理子进程。
- **窗口状态**：`<app data>/window-state.json`（Windows 上 app data 为 `%APPDATA%\dev.aurafolio.desktop`）。保存逻辑（DPI 无关）外框位置与客户区内尺寸，默认 1280×880、最小 960×640；移动/缩放后 400 ms 防抖写入，窗口隐藏或退出时立即 flush，最小化时不保存。文件损坏回退默认值，宽高越界被限幅，坐标只有一半时丢弃；启动时若窗口位置不在任何显示器上会尝试居中；Windows 创建窗口时也可能先把极端坐标钳制回可见区域，启动后会记录窗口实际得到的几何。
- **GUI 构建与日志**：Windows 发布 exe 使用 GUI 子系统，无控制台；日志写 `<app data>/launcher.log`，每行带 UTC `[HH:MM:SS]`，超过 5 MB 轮转为 `.1`，并同时镜像到 stderr。从 stdout 读取的 `dsh web:` 启动 URL 行可能携带启动 token，不写入日志。
- **CI（T20）**：`aura-folio` workflow 的 Windows Tauri job 运行 `cargo test --locked`、构建 NSIS 安装器并上传 workflow artifact，不发布到 Release 或更新 feed。
- **文件桥**（T19）：`flash`、`clear`、`unread-read`、`unread-apply`、`loop-read`、`review-read`、`review-set`、`open`、`read`、`write`、`stat`。工作区根只从 dsh 的 `storages/workspace.json` 读取：`write` 只允许已登记工作区的 `.aurafolio/`（md/json/jsonl/txt 或 assets）与该工作区根的 `AGENTS.md`；`open` 只允许已登记工作区内的路径，并按 Electron 的扩展名黑名单拒绝可执行文件；`read`/`stat` 保持 Electron 版的语义，不检查工作区范围。读不到 `storages/workspace.json` 时写入和打开一律拒绝（fail-closed）。桥 token 使用 OS 随机源（`getrandom`）；loopback 服务只接受 dsh Host 当前 origin 的浏览器请求并反射 CORS；请求体上限 16 MiB，单次写入上限 4 MiB；初始化脚本只在本机 hostname 激活，并在注入时绑定原生 `fetch`。`remote-*`/`ipv6-*` op 仍返回明确的“尚未在 Tauri 版移植”。

## 尚未实现

- **T17 更新器**：`tauri-plugin-updater` + minisign、更新前停止 dsh、安装与回滚；托盘里的“检查更新…”目前禁用。
- **T22 通路移植**：Caddy / cloudflared、反向代理 / WS / 隧道 / IPv6 防火墙 / LAN 选路，以及手机远程与“手机远程…”托盘入口；桥里的 `remote-*` / `ipv6-*` op 也随 T22 未移植。
- **桌面细节与迁移**：开机自启、`aurafolio://` 深链、`extra-plugins.json` 额外插件、启动时清理 WebView 缓存，以及与 Electron 版现有 userData/设置的迁移（Tauri app data 目录与 Electron 不同）。
- **T21 验证缺口**：无其它 Host 时由 Tauri 自己启动真实 dsh Host 并进入会话、真实 Host 的崩溃恢复，以及在 Windows 通知区域用鼠标实际点击 Tauri 托盘图标，尚未验证。已通过的项目见下文“验证状态”。

## 验证状态

截至 2026-12-18，在隔离测试环境中（Host 使用受控 stub；真实 `:3080` Host 未被停止或占用）验证：

- **首启与生命周期**：Tauri 进程驱动真实 dsh 0.3.0-rc.1 创建 profile 并链接 10 个插件包；隔离 Host 的启动、托盘重启、退出清理（Host 树结束、`host.json` 清除）通过。真实 dsh Host 的启动与恢复仍未验证。
- **崩溃恢复**：结束 Host 后出现重连页（第 1 次/1000 ms、第 3 次/4000 ms），日志显示 1、2、4 秒退避；其余档位与上限由单元测试覆盖；模式恢复为可启动后自动重连成功。
- **窗口**：150% DPI 下保存的 1000×650、位置 70,50 恢复为客户区 1500×975、外框位置 105,75；移动后立即关窗会立即写入新几何。保存 x=50000 与 x=-2000 的窗口启动后都出现在可见区域，随后文件中的坏坐标被实际几何覆盖。
- **托盘与安装**：关窗隐藏、托盘左键显示、托盘命令重启与退出通过（Windows 通知区域的实体鼠标点击未验证）；最终 NSIS 安装器的静默安装/卸载、与 Electron 并装互不覆盖，以及安装态在真实 `:3080` Host 存在时显示 busy 页且不启动第二个 Host，均通过。
- **CI（T20）**：`aura-folio` workflow 的 Windows Tauri job 已通过（Rust 测试、`--locked` NSIS 构建与 artifact 上传）。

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
cargo check --locked
cargo test --locked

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

`cargo check --locked`/`cargo test --locked` 只验证 Rust 与前端资源嵌入；托盘图标、单实例、关窗隐藏、退出清理和安装态路径仍应以真实窗口/安装包验证（见上文“验证状态”）。其中托盘实体点击与真实 Host 启动尚未验证。首次拉取新依赖（托盘 feature、`tauri-plugin-single-instance`）如遇网络问题，可设置代理后再重跑。

安装器与免安装包都会带上 `packages/`、`docs/`（安装后落在安装根目录，与 exe 平级）。`bundle.resources` 直接引用仓库里的 `../packages`、`../docs`、`../launcher/known-good.json`，不需要预复制。cloudflared 体积大（约 55 MB），只有免安装 zip 会带，安装器按需另放。

一键出「安装器 + 免安装 zip + bare exe」：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ..\scripts\package-tauri.ps1
#    -> release/AuraFolio-tauri-<ver>-win-x64.zip
```

## 产物对照

| 产物 | 大小（0.1.0 早期实测，随依赖变化以实际构建为准） | 适用 |
|---|---|---|
| `aurafolio.exe` | 约 6.7 MB | 源码构建输出 / 调试 |
| `AuraFolio Tauri_0.1.0_x64-setup.exe` | 约 3.6 MB | 普通用户，一键安装 + 卸载项（与 Electron 版并装互不覆盖） |
| `AuraFolio-tauri-0.1.0-win-x64.zip` | 约 20 MB（含 cloudflared） | 免安装 |

## 与 Electron 版的边界

Electron 版（`launcher/`）仍是**功能完整**的启动器：托盘完整菜单（手机远程、更新、开机自启）、单实例、崩溃重启、残留清理、手机远程代理、完整文件桥、更新器。Tauri 版已接入托盘 / 单实例 / 关窗到托盘 / 子进程清理、首启插件安装、外部 Host 检测、文件桥、窗口状态、崩溃恢复与文件日志；尚未移植更新器、手机通路、IPv6 防火墙、其余桥 op 与其余桌面细节。迁移顺序与剩余项见上表、`docs/AURAFOLIO-ARCH.md` 与仓库 README 的路线图。
