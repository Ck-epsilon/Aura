# launcher-tauri

AuraFolio 的 Tauri 2 外壳（Windows）。它负责：拉起 `dsh --profile aurafolio`、读它打印的 `dsh web: <url>`、在该 URL 上开 WebView 窗口、退出时收回子进程。

> 状态：**可构建、可产出三种分发物**；窗口/进程守护已实现，托盘、文件桥、手机通路仍在 Electron 版 `launcher/` 里，尚未迁移。插件安装（首启把 `packages/` 装进 profile）也未实现——当前 exe 假定 profile 里已有 `@aurafolio/bundle`。

## 前置

| 依赖 | 版本 | 说明 |
|---|---|---|
| Rust | stable（MSVC） | 本仓库开发机装在 `E:\rustup` + `E:\cargo` |
| MSVC 生成工具 | VS 2022 生成工具，含"使用 C++ 的桌面开发" | 提供 `link.exe`；本机在 `E:\software\msvc` |
| WebView2 Runtime | Evergreen | Win10/11 一般自带；安装器已内嵌引导程序 |
| Node + 官方 DSH | 由用户自备 | 外壳只调用 `dsh`，不打包 DSH |

`cargo` 不在 PATH 时，用：

```powershell
$env:PATH = "E:\cargo\bin;$env:PATH"
$env:RUSTUP_HOME = "E:\rustup"; $env:CARGO_HOME = "E:\cargo"
```

## 三种产物

```powershell
cd launcher-tauri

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

安装器与免安装包都会带上 `packages/`、`docs/`（安装后落在安装根目录，与 exe 平级）。`bundle.resources` 直接引用仓库里的 `../packages`、`../docs`，不需要预复制。cloudflared 体积大（约 55 MB），只有免安装 zip 会带，安装器按需另放。

一键出「安装器 + 免安装 zip + bare exe」：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ..\scripts\package-tauri.ps1
#    -> release/AuraFolio-tauri-<ver>-win-x64.zip
```

## 产物对照

| 产物 | 大小（0.1.0 实测） | 适用 |
|---|---|---|
| `aurafolio.exe` | 5.9 MB | 源码构建输出 / 调试 |
| `AuraFolio_0.1.0_x64-setup.exe` | 见构建日志 | 普通用户，一键安装 + 卸载项 |
| `AuraFolio-tauri-0.1.0-win-x64.zip` | 20.1 MB（含 cloudflared） | 免安装 |

## 与 Electron 版的边界

Electron 版（`launcher/`）仍是**功能完整**的启动器：托盘、单实例、崩溃重启、手机远程代理、文件桥、版本门。Tauri 版目前只覆盖"起 Host + 开窗 + 收进程"；迁移顺序见 `docs/AURAFOLIO-ARCH.md` 与仓库 README 的路线图。
