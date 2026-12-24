# 第三方组件与许可证

本页说明当前 **Folio Desktop 0.3.4**（`folio-desktop/`）随包或编译使用的第三方组件及其来源；它是一份仓库说明，不是完整许可证清单、法律意见或“已履行全部告知义务”的认证。产品的版本、支持范围和签名边界见 [PRODUCT.md](PRODUCT.md#L54-L65) 与 [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md)。

本页以 0.3.4 的公开更新配置、当前源码与暂存资源为边界，描述这些输入所定义的 0.3.4；0.3.1 的本地签名、安装与回退记录只属历史。当前仓库中的加固或测试入口不能倒推成 0.3.1 已交付，本页的静态观察也不是 0.3.4 安装器已完成运行验收或已履行全部许可义务的证明。

当前入口是 Tauri 2 应用 Folio Desktop。旧 Electron 外壳（`launcher/`）和试验性 Tauri 外壳（`launcher-tauri/`）是历史软件，其 zip、便携包、旧更新 feed、macOS 路径和签名说明都不描述 0.3.4。`launcher/assets/` 仍是当前随包二进制在仓库中的暂存来源，但该路径本身不代表旧外壳仍在发行。

## 随包的独立第三方可执行文件

当前 [Tauri 发布配置](../folio-desktop/src-tauri/tauri.conf.json#L49-L62)把 `launcher/assets/caddy` 映射为资源 `caddy`，把 `launcher/assets/cloudflared` 映射为资源 `cloudflared`。两个源目录都被 [`.gitignore`](../.gitignore#L10-L14) 排除，不随源码提交。当前发布工作流在编译前先暂存这两个资源（[工作流步骤](../../.github/workflows/folio-desktop-feed.yml#L49-L57)）：`prepare-caddy.cjs` 或 `prepare-cloudflared.cjs` 失败会中止 job，缺少资源不会进入编译。0.3.4 的公开发布由该工作流构建；0.3.1 的本地构建记录没有这些步骤，不能当作 0.3.4 的资源或发布证据。

### Caddy

- **用途。** 手机远程使用的本机反向代理：把手机侧请求转到本机官方 DSH Host，并为 Folio 自己的入口 helper 分流。它不自行创建账号；开启手机远程时由 Folio 启动，并随该会话停止。
- **版本与来源。** 固定 **2.11.9**（[上游版本常量](../launcher/remote.js#L29-L44)）；当前暂存文件的 PE `FileVersion` / `ProductVersion` 均为 `2.11.9`。源码为 <https://github.com/caddyserver/caddy>，发布页为 <https://github.com/caddyserver/caddy/releases>。
- **当前暂存指纹。** `launcher/assets/caddy/win32-x64/caddy.exe`：**52,010,496 字节**，SHA-256 `2622e239c79df700b0eb92cbd950d1edee365e155a7859f358f0e55f002df591`。该值是对当前工作区文件的静态观察，不是上游签名。同一目录还包含上游 `LICENSE`（文本为 Apache License 2.0）和 `README.md`；整个目录是当前资源映射的源。
- **许可证。** 上游项目按 **Apache License 2.0** 发布，许可证文本见 <https://github.com/caddyserver/caddy/blob/v2.11.9/LICENSE>。暂存脚本下载上游归档并取出文件，不修改源码；当前 Windows x64 路径不重签该二进制。
- **获取与运行期选择。** 新下载由 [`prepare-caddy.cjs`](../scripts/prepare-caddy.cjs#L74-L105) 对照上游 `caddy_2.11.9_checksums.txt` 校验归档 SHA-512，并要求解出文件至少 10 MiB；未指定 `--force` 时，若目标文件已存在且达到下限，脚本不重新下载，也不把现有文件与上游校验值比对；`report()` 仍会重新计算并输出其本地 SHA-512。0.3.4 运行时正常从随包候选选择至少 10 MiB 的普通文件，只检查可用性与大小门槛，不重算哈希（[选择流程](../folio-desktop/src-tauri/src/remote.rs#L2619-L2641)）。正常的 0.3.4 构建不读取继承的 `AURAFOLIO_CADDY`；该测试覆盖只存在于显式启用的编译期 `folio-test-harness` 测试构建：此时若它指向已存在的普通文件和至少 1 字节，就优先于随包候选并绕过 10 MiB 门槛。它不是用户配置，也不在发布版中。它**没有运行时下载兜底**；缺失或过小会报错。

### cloudflared

- **用途。** 可选的 Cloudflare Quick Tunnel 客户端，用于手机远程的隧道入口：`tunnel` 模式会启动它，`auto` 模式也会尝试。Folio 以 `tunnel --url http://127.0.0.1:<port> --no-autoupdate` 启动它，并从其输出识别 `*.trycloudflare.com` 入口（[启动参数](../folio-desktop/src-tauri/src/remote.rs#L498-L505)、[入口识别](../folio-desktop/src-tauri/src/remote.rs#L3446-L3470)）；纯局域网和 IPv6 直连模式不启动它。
- **版本与来源。** 随包／暂存的 Windows x64 来源是 **2026.11.2**（[暂存常量](../launcher/remote.js#L29-L44)）。0.3.4 的 Rust 运行时也固定 **2026.11.2**，并且只有 Windows x64 拥有内建的 SHA-256 下载摘要 `555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113`（[版本与摘要常量](../folio-desktop/src-tauri/src/remote.rs#L45-L51)、[下载地址与平台限制](../folio-desktop/src-tauri/src/remote.rs#L3232-L3245)）。随包或已缓存文件仍只按普通文件和最小大小门槛接受，不重算摘要。上游源码为 <https://github.com/cloudflare/cloudflared>，发布页为 <https://github.com/cloudflare/cloudflared/releases>。
- **当前暂存指纹。** `launcher/assets/cloudflared/win32-x64/cloudflared.exe`：**55,470,800 字节**，SHA-256 `555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113`，与暂存脚本固定版本的上游摘要一致；该指纹是暂存来源的静态记录，不是运行时会对随包或缓存件重新摘要的证据。当前暂存目录只有这个可执行文件，没有随附 `LICENSE` 或 `NOTICE` 文本。
- **许可证。** 上游项目按 **Apache License 2.0** 发布，许可证文本见 <https://github.com/cloudflare/cloudflared/blob/master/LICENSE>。暂存脚本解出原始发布文件，当前 Windows x64 路径不修改其内容，也不重签。
- **获取与运行期选择。** [`prepare-cloudflared.cjs`](../scripts/prepare-cloudflared.cjs#L65-L101) 按固定版本 SHA-256 校验暂存下载，并要求至少 20 MiB。0.3.4 运行时正常先试随包副本，再试应用数据目录的 `tools/cloudflared.exe` 缓存，只检查它是普通文件且至少 20 MiB，不重算摘要；两者均不可用时，只对 Windows x64 从固定版本 `2026.11.2` 的发布地址下载，写临时文件，并按内建 SHA-256 校验通过后才替换缓存，失败或取消会尝试清理，其它平台没有可信下载会报错（[选择流程](../folio-desktop/src-tauri/src/remote.rs#L2643-L2673)、[可用性判定](../folio-desktop/src-tauri/src/remote.rs#L3371-L3408)、[校验下载](../folio-desktop/src-tauri/src/remote.rs#L3262-L3336)）。正常的 0.3.4 构建不读取 `AURAFOLIO_TUNNEL_CMD`、`AURAFOLIO_TUNNEL_ARGS` 或 `AURAFOLIO_REMOTE_TTL_MS`；这些覆盖连同 `AURAFOLIO_CADDY` 只存在于显式启用的编译期 `folio-test-harness` 测试构建（[环境读取](../folio-desktop/src-tauri/src/remote.rs#L107-L135)），此时可指定任意本地隧道可执行文件，并经 `AURAFOLIO_TUNNEL_ARGS`（JSON 字符串数组）传入参数，绕过随包、缓存、大小门槛和下载路径；`AURAFOLIO_REMOTE_TTL_MS` 可改变手机远程会话期限。它们不是用户配置，也不在发布版中。

## 编译进应用的库和前端依赖

以下组件不是单独的随包可执行文件，但属于交付应用的一部分；其各自许可证和版权声明仍适用。

- **Tauri 2 与官方插件。** 当前 0.3.4 的 Cargo 清单直接依赖 `tauri` 2（启用托盘图标）及官方的 `tauri-plugin-single-instance`、`tauri-plugin-dialog`、`tauri-plugin-updater`；声明了 `folio-test-harness = []` 测试特性（默认特性为空，发布版不启用它）和 Windows 目标依赖 `windows-sys`，并直接使用 `sha2`（[Cargo.toml](../folio-desktop/src-tauri/Cargo.toml#L13-L45)）。没有声明深链插件；安装版托盘显式启用的开机自启由 `windows-sys` 直接读写当前用户注册表，不是自启插件、服务或预定计划。
- **直接使用的 Rust crate。** 当前 0.3.4 的清单直接使用 `serde`、`serde_json`、`sha2`、`semver`、`url`、`getrandom`、`open`、`tiny_http`、`ureq`、`qrcodegen`、`if-addrs`，Windows 目标还直接依赖 `windows-sys`；`tauri-build` 是构建依赖，`tempfile` 是测试依赖，不应当作随包功能（[Cargo.toml](../folio-desktop/src-tauri/Cargo.toml#L23-L48)）。这些是当前清单，不是最终安装物的完整 SBOM，不能仅凭它断言签名二进制实际编入了哪些版本；传递依赖与精确版本在 [Cargo.lock](../folio-desktop/src-tauri/Cargo.lock) 固定。各 crate 的许可证应以其发布元数据和随附文本为准；本页不逐一断言其许可证类型。
- **前端直接依赖。** `@tauri-apps/api`、`react`、`react-dom` 是运行时依赖，`@tauri-apps/cli`、`@vitejs/plugin-react`、`vite` 是开发/构建依赖（[package.json](../folio-desktop/package.json#L15-L24)）；精确解析版本由 [pnpm-lock.yaml](../folio-desktop/pnpm-lock.yaml) 固定。Tauri 前端、Vite 打包产物及其内联的第三方代码仍受各自许可证约束。
- **Microsoft Edge WebView2。** 应用使用系统 WebView2 运行时，不把自己的 Rust 依赖或浏览器引擎作为单独可执行文件列入上述资源映射。当前 Windows 配置为 `downloadBootstrapper`（[Tauri 配置](../folio-desktop/src-tauri/tauri.conf.json#L39-L43)）：缺少运行时由 Tauri/安装器触发 Microsoft 的获取机制，适用 Microsoft 的条款；它不因此成为 Folio 自有组件。
- **不随包的组件。** 官方 DSH、Node、pnpm、模型服务和模型凭据不由此安装包分发（[已列随包资源与排除项](PRODUCT.md#L29-L34)），它们分别受自身许可证和服务条款约束。

## 分发前仍需核对的事项

按当前 `bundle.resources` 明细，发行配置显式映射的是十个第一方 `packages/*` 目录、`known-good.json` 以及 Caddy/cloudflared 两组资源；它没有把本文件、`docs/` 或许可证汇总声明列为资源。Caddy 的源目录确实带有 `LICENSE` 和 `README.md`；cloudflared 的源目录没有许可证副本；Rust crate 与 npm 依赖的许可证文本也没有在该映射中汇总。因此：

- 本页只说明来源和已知边界，不能用来证明某个安装器已携带完整第三方声明或许可证文本，也不是对 Apache-2.0 或其它许可证义务已经履行完毕的法律结论。
- `scripts/package.ps1` 和旧安装文档里“把 `THIRD-PARTY.md` 复制到 `resources/docs`”的描述，以及 `scripts/package-tauri.ps1` 把整个 `docs/` 目录复制到旧便携包根目录的做法，都属于旧外壳分发流程，不是当前 `folio-desktop` 的配置。
- 正式对外分发前，发布负责人仍需要按实际最终安装产物核对（必要时调整打包清单）各组件的许可证与通知义务；这一步不能由修改本页代替。更新签名只保护更新包及版本绑定，不改变任何上游组件的许可证或发布者身份。
