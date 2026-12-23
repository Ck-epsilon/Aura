# Windows 安装、更新与卸载（Folio Desktop 0.3.2）

本文适用于 **Folio Desktop 0.3.2**：`folio-desktop` 中的 Tauri 2 Windows x64 应用（产品名 **Folio**，应用标识 `dev.aurafolio.folio`）。它是官方 DeepSeek Harness（DSH）Web Host 的桌面入口，不是独立的聊天、任务或模型运行时。功能与数据边界见[桌面说明](../folio-desktop/README.md)；本版变更、签名与验证范围见 [0.3.2 发布说明](../folio-desktop/RELEASE-0.3.2.md) 和[代码签名政策](CODE_SIGNING_POLICY.md)。**0.3.1 是上一版仅本地签名/安装的历史记录，不是公开下载版本。**

## 1. 安装前

- **系统与 WebView2。** 面向 Windows x64，只产出 NSIS 安装包，没有当前便携 zip 或 macOS 入口。窗口用系统 Microsoft Edge WebView2；当前配置为 `downloadBootstrapper`，缺失时由 Tauri／安装器触发 Microsoft 获取机制，需要网络并适用 Microsoft 条款，不随包携带完整运行时。
- **官方 DSH 要另行准备。** 确认当前用户的官方 `dsh` 可运行（可查 `dsh --version`）。随包插件兼容范围是 **`>=0.3.0-rc.1 <0.4.0`**，推荐基线 `0.3.0-rc.4`。Folio 不随包分发或自动安装、升级 DSH、Node、pnpm、模型凭据。
- **两种签名不同。** 更新安装包由项目生产 Tauri minisign 密钥签名，由内置更新器以随包公钥验签；它不是 Windows Authenticode，Windows 仍可能显示未知发布者或 SmartScreen 警告。SignPath/其他 Authenticode 签名未被声称为本版已启用。

## 2. 安装

1. 以[下载说明](DOWNLOAD.md)与公开的 `folio-desktop-feed` Release 为准。当前安装器文件名为 `Folio_<版本>_x64-setup.exe`，同页有分离 `.sig`、`latest.json`、`SHA256SUMS.txt` 与 `release-receipt.json`。`.sig` 由内置更新器核验，不是 Authenticode 签名，也不是需要单独运行的安装器。
2. 运行该 NSIS 安装器并按提示完成安装。`installMode` 是 `currentUser`，通常不需要管理员权限；缺少 WebView2 时可能进入上一节的 Microsoft 获取步骤。
3. 安装后的产品名是 **Folio**，Windows“设置 → 应用”中有卸载项。旧的 `AuraFolio-Setup-*.exe`、`AuraFolio-*.zip`、`aurafolio-feed` 与 `aurafolio-tauri-feed` 是历史分发物，不是当前下载或更新入口。

## 3. 首次启动会做什么

1. **先看有没有官方 Host。** 正常启动先探测已有官方 Host；若存在，Folio 只显示其回环端口的只读提示，不接管、不停止、不重启、不修改或注入，也不会另起第二个 Host。回到原入口，关闭它后再让 Folio 自建 Host。状态无法确认时同样停下。0.3.2 默认构建不读取测试环境覆盖；`folio-test-harness` 只在显式启用的测试构建中存在。
2. **仅清理指定的旧审查插件。** 无已有 Host 时，受控启动路径会在准备前处理旧 manifest 中选择的 `@aurafolio/review` 与其 `packages/review` 链接：匹配的依赖/选择移除，链接本身解除（即使目标还存在），真实文件/目录跳过，manifest 备份并原子写回。它不是全盘清理，也不删除官方会话或记忆；真实升级路径的故障恢复仍有文档列出的边界。
3. **检查官方 DSH。** 只有找到可用且在兼容区间内的官方 `dsh` 才继续。缺失、不兼容或版本检测失败时，启动页说明原因并停下；不自动安装、升级或降级官方组件。
4. **准备并启动。** 通过官方 CLI 的插件机制把随包 bundle 与增强链接到共用的 `web` profile，启动并监管本进程拥有的官方 `dsh web` Host，随后同一窗口进入其回环界面。聊天、工具、权限、会话和模型仍由官方 Host 负责。准备或启动失败时留在 Folio 恢复页。

关闭窗口会结束 Folio（不是隐藏到托盘常驻）；也可选托盘 **退出 Folio**。正常退出会先回收本进程拥有的 Host、Caddy、隧道和相关子进程。外部已有的 Host 不归它停止。异常终止、强杀或安装器启动后的行为不被这项正常退出保证覆盖。

## 4. 更新与回滚边界

- **入口只属于安装版。** 可执行文件旁存在 NSIS `uninstall.exe` 时托盘 **检查更新…** 才可用。启动时不检查；只有用户点选后才请求配置的 `folio-desktop-feed/latest.json`。
- **下载和安装要分别确认。** 内置更新器用随应用嵌入的 Tauri minisign 公钥验证下载包、签名注释中的版本与清单一致，只接受同一信任链的载荷。传输哈希不能代替签名；minisign 不是 Authenticode，不消除未知发布者提示。
- **交接不回滚已开始的 NSIS。** 确认安装后、安装器启动前只停止本次拥有并会恢复的 Host 与远程进程；如果 Windows 根本无法启动安装器，Folio 尝试重启其停掉的 Host。NSIS 一旦开始执行，其失败处理由安装器负责，不能承诺自动回退；保留上一版安装器是有用的手动恢复准备。
- **0.3.2 的公开验收。** 发布的 NSIS 由 GitHub Actions 在精确标签上以生产密钥签名、独立验签，经不可变发布和公开 readback 校验。作者侧只确认公开资产/签名/哈希/版本，以及现有已安装 0.3.1 的内置更新器能发现 0.3.2；实际点击下载、安装、UAC 和安装后使用由用户在本机触发。0.3.1 的本地覆盖、回退演练属于历史，不能冒充 0.3.2 的公开升级验收。

## 5. 数据与卸载

Folio 自己的启动器日志、未读标记、窗口/启动偏好与手机远程偏好位于 `%APPDATA%\dev.aurafolio.folio`；远程启用期间临时写 Caddy/helper 配置，cloudflared 缺失的例外回退可下载并校验官方固定版本到其 `tools\`。配对材料不落盘。官方 DSH 默认仍用当前用户的 `%USERPROFILE%\.dsh`（尊重显式 `DSH_HOME`），不是 Folio 私有副本；当前版本不再提供工作区记忆采集；在 Folio「交接」面板可显式编辑工作区根 `HANDOFF.md` 与 `AGENTS.md`。旧 `.aurafolio\memory` 归档不会被自动删除。日志不是脱敏附件，不要公开整个数据目录。

从 Windows“设置 → 应用”中的 **Folio** 卸载，或运行安装目录的 NSIS 卸载器。默认只移除程序文件，不删除官方 DSH home、会话、凭据、工作区记忆或 0.2.0 旧账本。非更新的交互式卸载若选择删除应用数据，会递归删除 `%APPDATA%\dev.aurafolio.folio` 与 `%LOCALAPPDATA%\dev.aurafolio.folio`，含其中的偏好、日志和自定义数据；不想删除就不要勾选。带 `/UPDATE` 的更新卸载保留这两棵树。完整范围以[隐私政策](PRIVACY.md)为准。

## 6. 核对来源

版本、产品名、标识、NSIS/currentUser、WebView2 与资源在 [tauri.conf.json](../folio-desktop/src-tauri/tauri.conf.json)；发布门控在生产 workflow 与 `scripts/build-signed-release.mjs`、`prepare-release.mjs`、`verify-release.mjs`。Host 探测、兼容门禁与官方 CLI 链接在 `src-tauri/src/launcher.rs`，旧引用迁移在 `profile_migration.rs`，所属进程监管在 `owned_process.rs`，手动更新器在 `updater.rs`。源码和自动化证据说明实现边界，不等同于每台机器的实机验收；历史 0.3.0/0.3.1 记录另见 `RELEASE-0.3.1.md` 与 `evidence/2026-12-20-folio-desktop-0.3.0.md`。旧 Electron／`launcher-tauri` 的安装、更新、隐藏行为不适用于当前应用。
