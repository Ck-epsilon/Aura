# 第三方组件与许可证

AuraFolio 的发行 zip 除 Electron 运行时外，还额外携带一个第三方可执行文件。本文件说明它是什么、版本从哪里来、许可证与来源；源码仓库**不提交**该二进制（`launcher/assets/cloudflared/` 已加入 `.gitignore`）。

## cloudflared

| 项 | 值 |
|---|---|
| 名称 | cloudflared（Cloudflare Tunnel 客户端） |
| 用途 | 手机远程：建立 `*.trycloudflare.com` 快速隧道（`手机 → Cloudflare → 本地代理 → dsh`） |
| 包内位置 | Windows：`resources/cloudflared/win32-x64/cloudflared.exe`；macOS：`AuraFolio.app/Contents/Resources/cloudflared/darwin-arm64/cloudflared` 或 `.../darwin-x64/cloudflared` |
| 版本 | 打包时取 GitHub Releases 的 `latest`。本仓库 2026-11-29 的打包产物为 **2026.11.2**（2026-11-23T03:41 UTC 构建）；精确版本以构建日志里的 `cloudflared --version` 为准 |
| 版本与校验值的获取方式 | 打包前运行 `node scripts/prepare-cloudflared.cjs <platform>-<arch>`：从 `https://github.com/cloudflare/cloudflared/releases/latest/download/` 下载，打印 `version`、`bytes`、`sha256`；CI（`.github/workflows/build.yml`）在打包前执行同一脚本，下载失败或文件小于 20 MB 即 job 失败。macOS 副本随后会做 ad-hoc 重签名，签名后的字节数与哈希会与下载时打印的略有差异；Windows 副本原样分发 |
| 运行时选择 | 优先使用包内副本（启动器日志：`remote: using bundled cloudflared (path)`）。只有包内文件缺失、大小不足或不可执行时，才回退到原有行为：从同一个 GitHub Release URL 下载到用户数据目录（日志：`remote: downloading cloudflared`） |
| 许可证 | **Apache License 2.0** |
| 上游源码 | <https://github.com/cloudflare/cloudflared> |
| 上游发布页 | <https://github.com/cloudflare/cloudflared/releases> |
| 许可证全文 | <https://github.com/cloudflare/cloudflared/blob/master/LICENSE> |
| 修改 | 二进制内容未修改。macOS 构建在 CI 中对包内副本做 ad-hoc 重签名（`codesign --force --sign -`），以便未签名的 AuraFolio.app 能执行该子进程；这不会改变上游代码或版本 |

Apache-2.0 要求分发时保留版权与许可证声明；本文件随每个 zip 的 `resources/docs/THIRD-PARTY.md` 一起分发。若移除包内 `cloudflared` 或改用其他隧道客户端，请同步更新本文件。

## 为什么要随包携带

首次开启手机远程时再下载会让「能不能用」依赖 GitHub 的可达性。随包携带后，打开开关即可建立隧道；下载只作为兜底。代价是解压后增加 39.6–55.5 MB（Windows x64 55.5 MB、macOS arm64 39.6 MB、macOS x64 42.6 MB）；Windows zip 实测增加约 18 MB。详见 [PRODUCT.md](PRODUCT.md)。
