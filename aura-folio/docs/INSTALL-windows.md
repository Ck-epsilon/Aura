# Windows 安装、更新与卸载（Folio Desktop 0.3.5）

本文适用于 **Folio Desktop 0.3.5**：`folio-desktop` 中的 Tauri 2 Windows x64 应用（产品名 **Folio**，应用标识 `dev.aurafolio.folio`）。它是官方 DeepSeek Harness（DSH）Web Host 的桌面入口，不是独立的聊天、任务或模型运行时。功能与数据边界见[桌面说明](../folio-desktop/README.md)；本版变更、签名与验证范围见 [0.3.5 发布说明](../folio-desktop/RELEASE-0.3.5.md) 和[代码签名政策](CODE_SIGNING_POLICY.md)。**0.3.3 是上一版公开版本，其验收记录见 [0.3.3 发布说明](../folio-desktop/RELEASE-0.3.3.md)；本版公开证据以对应的 folio-desktop-feed 与工作流记录为准。**

## 1. 安装前

- **系统与 WebView2。** 面向 Windows x64，只产出 NSIS 安装包，没有当前便携 zip 或 macOS 入口。窗口用系统 Microsoft Edge WebView2；当前配置为 `downloadBootstrapper`，缺失时由 Tauri／安装器触发 Microsoft 获取机制，需要网络并适用 Microsoft 条款，不随包携带完整运行时。
- **官方 DSH 要另行准备。** 确认当前用户的官方 `dsh` 可运行（可查 `dsh --version`）。随包插件兼容范围是 **`>=0.3.0-rc.1 <0.4.0`**，推荐基线 `0.3.0-rc.4`。Folio 不随包分发 DSH、Node、pnpm 或模型凭据。只有受保护升级条件满足且你按下升级按钮时，才由现有 npm 在同一前缀安装官方 DSH `latest`；不会自动或后台升级。
- **两种签名不同。** 更新安装包由项目生产 Tauri minisign 密钥签名，由内置更新器以随包公钥验签；它不是 Windows Authenticode，Windows 仍可能显示未知发布者或 SmartScreen 警告。SignPath/其他 Authenticode 签名未被声称为本版已启用。

## 2. 安装

1. 以[下载说明](DOWNLOAD.md)与公开的 `folio-desktop-feed` Release 为准。当前安装器文件名为 `Folio_<版本>_x64-setup.exe`，同页有分离 `.sig`、`latest.json`、`SHA256SUMS.txt` 与 `release-receipt.json`。`.sig` 由内置更新器核验，不是 Authenticode 签名，也不是需要单独运行的安装器。
2. 运行该 NSIS 安装器并按提示完成安装。`installMode` 是 `currentUser`，通常不需要管理员权限；缺少 WebView2 时可能进入上一节的 Microsoft 获取步骤。
3. 安装后的产品名是 **Folio**，Windows“设置 → 应用”中有卸载项。旧的 `AuraFolio-Setup-*.exe`、`AuraFolio-*.zip`、`aurafolio-feed` 与 `aurafolio-tauri-feed` 是历史分发物，不是当前下载或更新入口。

## 3. 首次启动会做什么

1. **先看有没有官方 Host。** 正常启动先探测已有官方 Host；若存在，Folio 只显示其回环端口的只读提示，不接管、不停止、不重启、不修改或注入，也不会另起第二个 Host。回到原入口，关闭它后再让 Folio 自建 Host。状态无法确认时同样停下。0.3.5 默认构建不读取测试环境覆盖；`folio-test-harness` 只在显式启用的测试构建中存在。
2. **仅清理指定的已退役 Folio 插件。** 无已有 Host 时，受控启动路径会在准备前处理旧 manifest 中选择的 `@aurafolio/review`／`@aurafolio/loop` 与对应的 `packages/review`／`packages/loop` 链接：匹配的依赖/选择移除，链接本身解除（即使目标还存在），真实文件/目录跳过，manifest 备份并原子写回。它不是全盘清理，也不删除官方会话或记忆；真实升级路径的故障恢复仍有文档列出的边界。
3. **检查官方 DSH。** 只有找到可用且在兼容区间内的官方 `dsh` 才继续。缺失、不兼容或版本检测失败时，启动页说明原因并停下，不静默安装、升级或降级。若当前版本低于支持范围，且命令入口经确认是 npm 管理的全局安装，Folio 会通过现有 npm 只读查询该官方包的 `latest` 元数据；目标也满足 bundle 范围和当前 Node 引擎要求时，启动页会提供“备份并升级 DSH”。只有点击后才备份、在同一 npm 前缀安装、用真实入口重探并继续准备；备份、恢复与失败边界见[受保护升级说明](../folio-desktop/README.md#受保护的官方-dsh-升级与默认插件)。
4. **准备并启动。** 通过官方 CLI 的插件机制把随包 bundle 与增强链接到共用的 `web` profile，启动并监管本进程拥有的官方 `dsh web` Host，随后同一窗口进入其回环界面。没有已有 Host 且由 Folio 自己准备时，也会按规范化 DSH home 一次性选中官方可选 bundle `@deepseek-ai/dsh-timeline` 与 `@deepseek-ai/dsh-experimental-session-search`，记入 `%APPDATA%\dev.aurafolio.folio\dsh-default-bundles-v1.json`；之后你移除的选择不会被再加回。聊天、工具、权限、会话和模型仍由官方 Host 负责。准备或启动失败时留在 Folio 恢复页。

点击主窗口关闭按钮，首次会询问「最小化到托盘」或「退出 Folio」，可勾选记住选择。不选择而关掉询问或按 Esc 会保持窗口打开；询问中的两个选项不会替用户默认选择。记住最小化后，关闭只隐藏窗口，Folio、它拥有的官方 Host 与手机远程继续运行；记住退出后，关闭会先回收本进程拥有的 Host、远程与子进程再退出。托盘 **关闭窗口时重新询问** 清除记忆；托盘 **退出 Folio** 始终直接退出。安装版的托盘 **开机自动启动** 默认关闭，勾选后写当前用户 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `Folio Desktop`（带引号的当前 exe 路径）并清除同名 `StartupApproved\Run` 禁用记录，取消只删除 Run 值；Folio 按回读而非点击结果报告警告或失败。便携版没有这两个可写入口。异常终止、强杀或安装器启动后的行为不被正常退出保证覆盖。

## 4. 更新与回滚边界

- **入口只属于安装版。** 可执行文件旁存在 NSIS `uninstall.exe` 时托盘 **检查更新…** 才可用。启动时不检查；只有用户点选后才请求配置的 `folio-desktop-feed/latest.json`。
- **Folio 更新窗，下载和安装要分别确认。** 手动检查与更新提示在 Folio 自己的 `folio-updater` 窗口中显示，使用构成主义配色与压缩展示字；各阶段沿用随包前端并只接受后端当前快照给出的动作。发现版本默认聚焦下载，下载后先显示无法按百分比计量的验签阶段；只有插件用内嵌公钥、密钥身份与版本绑定验证通过，才请求“立即重启并安装”，并默认把焦点放在“稍后”。已接收 100% 不表示已验签或已安装。已知总长时进度按真实字节显示确定百分比，未知时只显示已接收字节并使用不限定进度，不估算剩余时间；下载没有取消，忙碌时无操作按钮并忽略关闭。minisign 不是 Authenticode，不消除未知发布者提示。
- **交接不回滚已开始的 NSIS。** 确认安装后、安装器启动前只停止本次拥有并会恢复的 Host 与远程进程；如果 Windows 根本无法启动安装器，Folio 尝试重启其停掉的 Host。NSIS 一旦开始执行，其失败处理由安装器负责，不能承诺自动回退；保留上一版安装器是有用的手动恢复准备。
- **官方 DSH 的升级也必须你先点。** 仅当前版本低于支持范围且入口已确认由 npm 在该前缀全局管理时，启动页才可能提供“备份并升级 DSH”；读取该官方包的 `latest` 元数据与安装所有权检查是只读的。点击后重新确认无官方 Host 且版本未变，留存并校验 DSH 持久数据（顶层 `cache`、`logs`、`.tmp`、`tmp` 除外）及旧程序快照，再在同一 npm 前缀安装和重探。安装失败只自动恢复旧程序；版本不符或 Host 就绪前准备失败会尝试恢复程序与数据，但另一个 Host 出现或状态不确定时停止且不自动恢复，Host 就绪后的写入也不回滚。备份未加密，保留在 `%APPDATA%\dev.aurafolio.folio\backups\dsh-upgrades`。这是有边界的受保护升级，不是保证兼容的签名推荐、降级或跨通道切换。
- **0.3.3 的公开验收（历史；0.3.5 以新的 Actions 运行与公开收据为准）。** 发布的 NSIS 由 [GitHub Actions 运行 51338322190](https://github.com/Ck-epsilon/Aura/actions/runs/51338322190) 在精确标签上以生产密钥签名、独立验签，经不可变发布和匿名公开 readback 校验；另下载最终五个资产，用内嵌公钥独立验证了 minisign、版本绑定、清单与 SHA-256。发布后，隔离的 0.3.2 调试构建从[公开更新源](https://github.com/Ck-epsilon/Aura/releases/tag/folio-desktop-feed)真实发现本版、点击下载并收到 29,906,509 字节，观察到大小未知→实际确定的字节进度→不限定进度的验签→通过签名校验后的安装确认，最后实际选择“稍后”，未启动安装器。详见[本次实测记录](evidence/2026-12-23-folio-desktop-0.3.3.md)。这可证明该调试入口上的真实签名更新流程，但不等于公开签名安装版的安装验收：在正式安装的 0.3.2 上点击“立即重启并安装”、UAC／SmartScreen、安装失败恢复和重启后的使用仍须单独验收。本地调试、模拟浏览器渲染、签名门或上一版的行为不能替代这些未测项目。0.3.1 的本地覆盖、回退演练是历史，0.3.2 的公开证据也只描述其发布时的包。

## 5. 数据与卸载

Folio 自己的偏好设置、启动器文本日志、本机结构化操作记录、未读标记、手机远程偏好、默认官方插件一次性 ledger 以及 DSH 升级备份位于 `%APPDATA%\dev.aurafolio.folio`；其中 `backups\dsh-upgrades` 是未加密的 DSH 持久数据与旧程序快照，可能含会话和凭据，保留到用户清理。远程启用期间临时写 Caddy/helper 配置，cloudflared 缺失的例外回退可下载并校验官方固定版本到其 `tools\`。配对材料不落盘。官方 DSH 默认仍用当前用户的 `%USERPROFILE%\.dsh`（尊重显式 `DSH_HOME`），不是 Folio 私有副本；当前版本不再提供旧式工作区记忆采集；在 Folio「交接」面板可编辑工作区根 `HANDOFF.md` 与 `AGENTS.md`。当前源码分支会在普通顶层轮次自然收尾时额外调用模型，只把存储角色／来源为 `user/user` 和 `assistant/model` 的文字块及已有交接发给所配提供方；`user` 是来源类别，不是亲手输入的证明，官方插件用同来源加入的自动续跑、附件说明等也会发送（不发送其他来源注入的规则、运行时上下文、system、推理或工具结果），并自动写入 `HANDOFF.md`（不在已签名 0.3.5 包内），细节见[隐私政策](PRIVACY.md)。旧 `.aurafolio\memory` 归档不会被自动删除。安装版托盘显式启用的开机自启另写当前用户注册表（详见[隐私政策](PRIVACY.md)）。日志不是脱敏附件，不要公开整个数据目录。

从 Windows“设置 → 应用”中的 **Folio** 卸载，或运行安装目录的 NSIS 卸载器。默认只移除程序文件，不删除官方 DSH home、会话、凭据、工作区记忆或 0.2.0 旧账本。非更新的交互式卸载若选择删除应用数据，会递归删除 `%APPDATA%\dev.aurafolio.folio` 与 `%LOCALAPPDATA%\dev.aurafolio.folio`，含其中的偏好、日志和自定义数据；不想删除就不要勾选。带 `/UPDATE` 的更新卸载保留这两棵树。完整范围以[隐私政策](PRIVACY.md)为准。

## 6. 核对来源

版本、产品名、标识、NSIS/currentUser、WebView2 与资源在 [tauri.conf.json](../folio-desktop/src-tauri/tauri.conf.json)；发布门控在生产 workflow 与 `scripts/build-signed-release.mjs`、`prepare-release.mjs`、`verify-release.mjs`。Host 探测、兼容门禁与官方 CLI 链接在 `src-tauri/src/launcher.rs`，旧引用迁移在 `profile_migration.rs`，所属进程监管在 `owned_process.rs`，手动更新器在 `updater.rs`。源码和自动化证据说明实现边界，不等同于每台机器的实机验收；历史 0.3.0/0.3.1 记录另见 `RELEASE-0.3.1.md` 与 `evidence/2026-12-20-folio-desktop-0.3.0.md`。旧 Electron／`launcher-tauri` 的安装、更新、隐藏行为不适用于当前应用。
