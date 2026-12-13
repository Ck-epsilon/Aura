# Aura

[![license: MIT](https://img.shields.io/badge/license-MIT-2ea44f)](LICENSE)

[English](README.md)

Aura 是 **AuraFolio** 的仓库：DSH（DeepSeek Harness）的 Windows 桌面外壳——一个接管 `dsh` 进程与窗口的启动器，加上一组把项目、回合、工具调用和主题做成一个产品的客户端插件。

AuraFolio 不重写聊天、工具、权限、会话存储：这些全部复用官方 DSH 实现，它只替换“怎么启动、怎么显示”。

---

## AuraFolio

- **外壳**：当前 Electron，迁移目标是 Tauri 2；仅支持 Windows。
- **插件**：项目栈（`rail`）、回合折叠与分类耗时（`cardea`）、工具卡（`tools`）、纸感主题（`theme`）、设置分节（`settings`）、输入框行为（`core`）。
- **宿主服务**：工作区记忆（append-only 原文 + 可重建索引）、会话内循环、独立审查（`/review` + `review_verdict`）。
- **前提**：用户机器上已有官方 DSH 及其依赖；AuraFolio 不打包 DSH。
- **兼容区间**：`engines.dsh = ">=0.2.2-rc.5 <0.4.0"`——放行整个 0.3 线（含 0.3.0 正式版）；已在 0.2.2-rc.5 与 0.3.0-rc.1 上核对。

### 从克隆安装

```powershell
$r = '<本仓库>\aura-folio\packages'
dsh plugin --profile aurafolio add "$r\core" "$r\cardea" "$r\rail" "$r\tools" "$r\theme" "$r\settings" "$r\bundle"
```

子包必须显式添加：bundle 的 `link:` 依赖不会落到 profile 根，且只有 bundle 声明 `dsh.bundle`。

### 产物

| 产物 | 做法 | 输出 |
|---|---|---|
| NSIS 安装器 | 在 `aura-folio/launcher-tauri` 执行 `npx @tauri-apps/cli@2 build` | `target/release/bundle/nsis/*-setup.exe` |
| 免安装 zip | `aura-folio/scripts/package-tauri.ps1` | `aura-folio/release/*-win-x64.zip` |
| Electron 便携包 | 改动 `aura-folio/` 时由 CI 构建 | GitHub 预发布 `ci-win-*` |

Tauri 安装器在安装根目录带 `packages/` 与 `docs/`，并内嵌 WebView2 引导程序。GUI 冒烟尚未做；功能完整度仍以 Electron 版为准。

### 源码结构

```
aura-folio/
  packages/        客户端插件 + 宿主插件（由 bundle 汇总）
  launcher/        Electron 启动器：拉起 dsh、窗口、托盘、手机代理、文件桥
  launcher-tauri/  Tauri 2 外壳：NSIS 安装器、免安装 zip、源码构建
  preview/         工具卡与项目栈预览壳
  docs/            产品、架构、兼容映射、验收
  scripts/         打包与开发脚本
```

## 状态

- GitHub Actions 工作流 `aura-folio` 在每次触及 `aura-folio/` 的 push 上构建 Electron 便携包，并发布 `ci-win-*` 预发布。
- Tauri 三件套（安装器、免安装 zip、bare exe）已构建，安装器做过静默安装验证：`packages/` 与 `docs/` 落在安装根目录、卸载可清干净。
- 尚未验证：Tauri GUI 启动、首启装插件、更新器、托盘/文件桥/手机通路的等价性。

## 许可

[MIT](LICENSE)。AuraFolio 不是 DeepSeek 官方项目；DSH 按其自身条款分发，本仓库不包含它。
