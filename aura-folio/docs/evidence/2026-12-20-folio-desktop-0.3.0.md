# Folio Desktop 0.3.0 验收记录

日期：2026-12-20（本机 UTC+8）。基线：`acd78fdeded5055f150058ce8277f27e4319759c` 加本轮**未提交**工作树改动。

## 结论与交付状态

Folio 0.3.0 的 Tauri 2 + React + Rust 启动器源码、测试、最终冻结安装器、生产 minisign 签名和隔离真实升级已经形成。最初未找到生产密钥；后续只读核对产物时发现本机已有的生产公钥与 `tauri.conf.json` 内嵌公钥逐字节相同，确实存在对应私钥。遂用该既有生产密钥为**最终冻结安装器**生成了生产 `*.sig`（没有重建或改动安装器字节），以独立 verifier 验证签名及篡改拒绝，并在只信任生产公钥的隔离 0.2.9 → 0.3.0 基线中走通真实下载验签、二次确认、NSIS 覆盖升级、重启与清理。下文保留此前一次性测试密钥的证据；它已被更强的生产信任根实跑补足，但仍是独立的测试信任根证据。

当前交付为**本地生产签名候选**：仓库忽略区和本机独立发布暂存区已有安装器、`.sig`、指向公开发布 URL 的 `latest.json` 与 `SHA256SUMS.txt`；没有上传这些文件到 GitHub、修改公开 `folio-desktop-feed` 清单、提交/推送源码或触发发布 workflow。公开 feed 仍停在撤回 0.2.0 后恢复的 0.1.4 清单。安装器和可执行文件仍为 Windows Authenticode `NotSigned`；这不否定独立的生产 minisign 签名，也不能把本地候选称为已完成公开推送或市场级验收。安装验收阶段没有替换默认安装；验收后用户要求桌面入口使用新版，随后按下列注记完成本机默认升级。

最终冻结源码只构建了一次。安装候选在普通完整性（非 Low）的 Downloads 暂存目录运行，装在单独目录而不是覆盖原安装；验收后卸载候选，并恢复了旧 Folio 0.2.0 的卸载注册和两个快捷方式。验收当时没有将候选安装为用户的默认版本。

### 验收后的本机默认安装（用户要求，2026-12-20 18:30 UTC+8）

用户发来桌面截图，显示快捷方式打开后仍是「版本 0.2.0／从一句话开始」的旧界面，询问为什么以及是否之前版本。核对确认：默认 `%LOCALAPPDATA%\Folio` 当时只有旧版 `folio-desktop.exe`（6,245,888 字节，SHA-256 `50B7A1A2147DBE9292F2ED33340034D361EF3776CA76980BC3144A6B97C4D1DA`）与旧 `uninstall.exe`，注册和两个快捷方式都是 0.2.0；当时没有运行中的 Folio 进程。用户要求使用桌面新版后，先把旧安装两个文件、桌面和开始菜单快捷方式、原卸载注册导出完整备份到本机忽略目录 `.aurafolio/folio-default-upgrade-20261220-1829/`，再将上面同一个生产签名 0.3.0 安装器（SHA-256 与 29,835,984 字节不变）复制到普通完整性 Downloads 暂存，静默安装至默认位置，退出码 0。

安装后 `%LOCALAPPDATA%\Folio\folio-desktop.exe` 为 6,956,544 字节、FileVersion/ProductVersion `0.3.0`、SHA-256 `DEE366A39F8A1E84BA1678DAF8EE905443FDCE60FC0A959A331801CD763880D0`，`uninstall.exe` SHA-256 `FC368E0AA16DD85F92124B0B06D2E03162B2AF39643F70E6A5DEE52A3D0E9DD2`，安装布局含 `known-good.json`、`caddy/`、`cloudflared/` 与十个 `@aurafolio/*` 包。卸载注册现在显示 `Folio 0.3.0`，默认位置为 `%LOCALAPPDATA%\Folio`；桌面和开始菜单快捷方式目标仍是 `%LOCALAPPDATA%\Folio\folio-desktop.exe`，无附加参数。随后通过新应用的已安装 exe 正常启动：CUA 可访问性文本和截屏显示新界面左上角 `Folio DESKTOP`、右上角 `v0.3.0`，不再出现旧版任务输入页。应用日志记录 `starting Folio 0.3.0` 和 `existing official Host on loopback port 3080; no profile or process touched`。界面按设计停在「已有官方 DSH 在运行」并显示 `127.0.0.1:3080`、提供「用默认浏览器打开」；因为当前官方 Host 正供当前会话使用，Folio 不接管、不重启、也不把增强注入它，没有另起竞争 Host。该新窗口保留打开供用户查看；屏幕记录在私有备份目录，不属于公开证据资产。

此次后续操作前，端口 3080 已由外部改为 PID 29256（`node.exe`，启动时间 `2026-12-20T18:27:38.6275370+08:00`），验收阶段记录的旧 PID 10624 已不在；不是本轮停止或重启造成。默认安装和启动前后，PID 29256 的启动时间、3080 归属均未变，live `~/.dsh/profiles/web/package.json` SHA-256 仍为 `4C76DBF64265B42B7B56614EAA80732F4B0C1457E05520410E4A97E3C8B3801A`、mtime 仍为 `2026-12-19T16:09:52.6342314Z`。新安装的 Folio 进程只创建了自己的 WebView 子进程，没有自有 `dsh web` 子进程。此次只把安装副本从 Downloads 暂存清理；本地发布源仍保留四件资产。以下各节保留验收当时的范围和表述；其中「旧安装仍为 0.2.0」「没有默认升级」「没有从旧默认安装升级」均指该次隔离验收当时，不描述上述后续用户要求下的默认安装状态。

## 最终构建产物

从冻结工作树运行 `node node_modules/@tauri-apps/cli/tauri.js build --bundles nsis`，Tauri 调用同一工作树的 Vite 构建及 NSIS 打包。没有设置发布签名密钥或使用签名 overlay。构建日志：`.aurafolio/folio-0.3.0-frozen-release-build.log`（本机忽略目录）。

| 产物 | 字节 | SHA-256 | 签名 |
|---|---:|---|---|
| `src-tauri/target/release/folio-desktop.exe`（构建输出） | 6,956,544 | `C4D554EF4307917FE12D02CDCF7C7DB1600CDF4E8F3CBE9ECEC7FC14FBB1B3E1` | Authenticode `NotSigned`；不是更新签名的对象 |
| `src-tauri/target/release/bundle/nsis/Folio_0.3.0_x64-setup.exe` | 29,835,984 | `CDA31E5818B525CB4736BEFE19F9C1BB4FD0F6E290582608E6C7F67F31062F35` | Authenticode `NotSigned`；有下述生产 minisign 签名，字节未变 |
| `...\Folio_0.3.0_x64-setup.exe.sig`（最终冻结安装器的分离签名） | 432 | `946299BD7BADCA8E919E0E6FD722B6FD2FADB6AE6D655E77775ABD1C64826987` | 生产 minisign；绑定文件名、版本 `0.3.0` 和时间戳 |
| 安装器在普通完整性 Downloads 暂存区的副本 | 29,835,984 | `CDA31E5818B525CB4736BEFE19F9C1BB4FD0F6E290582608E6C7F67F31062F35` | 与源产物逐字节相同；仅本地测试候选 |
| 安装到独立目录后的 `folio-desktop.exe` | 6,956,544 | `DEE366A39F8A1E84BA1678DAF8EE905443FDCE60FC0A959A331801CD763880D0` | Authenticode `NotSigned`；由同一最终安装器安装，生产签名升级后复验 |
| 安装到独立目录后的 `uninstall.exe` | 83,860 | `FC368E0AA16DD85F92124B0B06D2E03162B2AF39643F70E6A5DEE52A3D0E9DD2` | 未作为更新签名对象 |

安装后布局的 `folio-desktop.exe` 与直接构建文件哈希不同，二者分别记录；没有把任一哈希当作 Authenticode 签名或公开发布证明。候选暂存位置为本机用户的 `Downloads\Folio-0.3.0-installed-candidate\Folio_0.3.0_x64-setup.exe`，不属于仓库内容；生产签名只新增侧车文件，没有覆盖这份候选或构建产物。

Vite 在生产构建中报告 39 modules transformed，输出 `index.html`、`assets/index-BQJ8mUv9.css`、`assets/index-DdUUawCx.js`。没有运行 `pnpm run build` 或其会改写受跟踪依赖的路径。

## 自动化与独立审查

- **Rust**：最终源码上 `cargo test --locked --offline` 为 **118 passed, 0 failed, 1 ignored**（第二个 `test result` 为 0 项；日志 `.aurafolio/folio-launcher-rust-tests-final2.log`）。覆盖包括启动器所有权/退出、官方配置与兼容、手机远程状态和失败恢复、更新交接、Origin、文件桥路径范围、目录联接逃逸、内部别名写入限制、可执行目标洗白和 `open` 原生白名单。
- **Node**：此前同一前端源码上 launcher 测试 6 项、window-actions 测试 4 项，共 **10 passed**；发布脚本 fixture 的格式检查通过，fixture 签名是伪造的测试输入且 fixture 已移除，不是签名产物。没有把该 fixture 当作真实发布。
- **独立静态复核**：只读复核确认启动器竞态锁、配对仅内存/旧字段清除、缺 Origin 拒绝、读/stat 范围修复通过。随后两轮复核发现并关闭了 canonical 路径策略回退、内部别名越界写入、可执行链接洗白及 `.hta` 写入后打开的缺口。最后一轮结论是复核范围内没有确认的实质绕过。
- **已知验证边界**：Windows 创建文件符号链接的测试分支在本机返回 `PermissionDenied`/1314，因此该分支被明确跳过；目录联接与实际 canonical 复核分支已运行。`write`/`open` 的检查—操作仍有同权限进程并发替换的 TOCTOU 窗口，代码/doc 没有声称原子隔离。新增的启动器并发拥有一致性主要是静态复核和状态测试，没有专门的运行时竞态压力测试；被忽略的既有测试也没有计为通过。
- GitHub Actions workflow 增加 `pnpm test` 的改动**未执行**；本机通过不等于 CI 通过。

## 最终安装候选的隔离实跑

目的不是用一个截图替代真实入口，而是从最终安装器走一遍安装、启动、真实官方 Host、原生窗口动作、退出、卸载和回滚。

1. **安装。** 从普通完整性 Downloads 副本静默安装到同一 Downloads 下的独立测试目录，退出码 0。版本资源为 `0.3.0`。安装布局包含 `folio-desktop.exe`、`uninstall.exe`、`caddy/`、`cloudflared/`、`packages/`（10 个 `@aurafolio/*`：bundle、cardea、core、loop、memory、rail、review、settings、theme、tools）以及 `known-good.json`。原 `%LOCALAPPDATA%\Folio` 的 0.2.0 文件没有被覆盖。
2. **隔离边界。** 启动的是**已安装目录中的 exe**，使用全新独立 `DSH_HOME`、独立 WebView 用户数据目录和仅用于本机检查的回环调试端口。因为 live Host 正在 3080 运行，进程显式设置 `FOLIO_TEST_ALLOW_CONCURRENT_HOST=1` 跳过并发 Host 发现，由启动器以随机回环端口拉起自己的真实官方 `dsh`。这是仓库已有的测试隔离开关；本次没有停/改 live Host，也没有把这个带开关的通过说成普通双实例共存路径的实测。
3. **官方链路。** 启动器日志记录 Folio 0.3.0 启动、隔离开关生效、首次官方 profile 准备完成（**10 linked entries, created=true**）、启动拥有的官方 Host、报告就绪并导航。全新 home 只产生隔离状态；没有使用用户 live 凭据。WebView 的真实文档标题变为 `DeepSeek Harness`，协议/主机检查为回环 HTTP；页面显示 Folio rail 注入的「手机远程」「项目栈」「自动化任务」，也显示官方首次使用提示（登录账号或添加 API Key）。没有登录、没有绑定手机、没有发送模型请求。
4. **安装版页面与原生窗口。** 用 CUA 捕获安装版实际窗口。截图如下，SHA-256 `34597009CB07534A1EFFD8BCDB11D85FDD2949CDEE5AB7CAA3B95DCEF03796CA`，60,268 字节；这是未签名安装候选的进程，不是调试构建。截图时官方通知尚未出现，没有遮住 Folio rail/主题/窗口按钮。

   ![最终安装候选启动真实官方 Host 后的 Folio 窗口](assets/folio-0.3.0-installed-official.webp)

   DOM 检查发现三个注入的 `data-folio-window-action`：`minimize`、`toggleMaximize`、`close`，中文无障碍标签分别为「最小化窗口」「最大化窗口」「关闭窗口」。通过窗口定向的 CUA 点击：最大化把原生边界从 1920×1230 改为 3840×2160；一次点击后观察到窗口进入最小化、无法捕获，后台 `show` 后恢复为最大化；随后还原回到 1920×1230；点击右上角关闭按钮后，应用窗口/进程消失。输入只作用于本次隔离安装版。
5. **退出回收。** 关闭后安装版进程不存在，直接后代为 0，启动器日志在退出前记录 `stopped launcher-owned official Host tree` 与启动器退出；未留下该应用拥有的监听进程或编译/打包进程。没有在最终安装版上另行人工点击托盘菜单；托盘已创建、安装态更新入口选择由源码/测试与启动日志支持，不等同于更新已签名可用的证明。
6. **卸载与恢复。** 运行隔离目录的卸载器退出码 0，独立安装目录和其卸载注册项被删除。NSIS 使用同一产品注册键/快捷方式名，因此卸载也移除了旧 0.2.0 的注册键及开始菜单/桌面快捷方式；已从测试前备份恢复。恢复后旧安装文件逐字节保持：

   - `folio-desktop.exe` 6,245,888 字节，SHA-256 `50B7A1A2147DBE9292F2ED33340034D361EF3776CA76980BC3144A6B97C4D1DA`；
   - `uninstall.exe` 83,205 字节，SHA-256 `554C0F0F5C4CE0A6872F72E29DFF7DAEEF8FC280C89136B55C63EEE8A86998D8`；
   - 卸载注册显示 `Folio`, `0.2.0`，安装位置仍为原 `%LOCALAPPDATA%\Folio`；开始菜单与桌面的 Folio 快捷方式均指向其中旧 exe。

   本次测试创建的 `%APPDATA%\dev.aurafolio.folio`、`%LOCALAPPDATA%\dev.aurafolio.folio` 和旧调试暂存已清理；候选安装器保留在 Downloads 供用户自行试装，旧安装保留。私有运行日志和隔离 home 留在本机忽略的 `.aurafolio/folio-0.3.0-installed-verification/`，不随仓库发布。

## 生产 minisign 签名与生产信任根实跑

### 密钥对应关系、签名与独立验签

- **只读核对。** 本机既有生产公钥文件与 `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey` 完全相同；包装解码后的标准 minisign 公钥 ID 为 `2AD1207FC92EEF49`，公钥字节 SHA-256 为 `85BC2E2B99B2973BEA4E3C741A3B10D523BA84F467DEC12E9181B785D03B410E`。文件和历史发布工件确认这是既有生产密钥，不是一次性测试密钥。私钥内容和任何口令未写入报告、日志或命令输出；签名由 Tauri signer 读取本机既有密钥完成。
- **签的是最终冻结安装器。** 先对同目录名的安装器副本用 `tauri signer sign --app-version 0.3.0` 签名，再由 `.sig` 与生产公钥验签；最后将同一 `.sig` 放为最终冻结安装器的侧车。签名后安装器仍为 29,835,984 字节、SHA-256 `CDA31E5818B525CB4736BEFE19F9C1BB4FD0F6E290582608E6C7F67F31062F35`，mtime 与构建时相同；未改安装器或可执行文件字节，也未重建。`.sig` 为 432 字节、SHA-256 `946299BD7BADCA8E919E0E6FD722B6FD2FADB6AE6D655E77775ABD1C64826987`，其可信注释绑定 `file:Folio_0.3.0_x64-setup.exe`、`version:0.3.0`、`timestamp:1797759769`。
- **独立库验签。** 在忽略目录用与产品锁文件同版本 `minisign-verify 0.3.2` 建了独立小 verifier；它不依赖应用的更新流程。用生产公钥验证新最终安装器签名成功（exit 0，读取到上述可信注释，payload 29,835,984 字节）；同一个历史生产公钥还验证了暂存的 0.1.4 和 0.2.0 真实生产签名，说明验签方法和公钥解释没有把测试根误当生产根。对新安装器副本仅翻转最后一字节，得到同长度、SHA-256 `C12324D53CBCD21544A7F766A0645ECCEFD5F5BC2BCE68B9F02EA05CC39962F8` 的副本，再验签报 `InvalidSignature`（exit 101）。这是库级生产信任根负向检查，不是生产密钥下的原生 UI 负向实跑；原生 UI 拒绝证据仍是下节的一次性信任根实跑。
- **本地发布资产已装配，未上传。** `prepare-release.mjs` 从已签名冻结安装器生成独立发布暂存目录中的四个资产：安装器（同上）、`.sig`（同上）、`latest.json` 4,875 字节 SHA-256 `FD9AC40BBFB1E7F9794CCE67B80906BDD5A8C388A397CDE2C765CD8034DA9512`、`SHA256SUMS.txt` 188 字节 SHA-256 `49A8F81EDCDE3148EDFC1CEF3F0A7023F8827113F2014885F5F34E8EECB78960`。清单 `version=0.3.0`，`pub_date=2026-12-20T09:54:34.518Z`，两个目标都是 `windows-x86_64-nsis` / `windows-x86_64`，URL 指向公开发布路径 `https://github.com/Ck-epsilon/Aura/releases/download/folio-desktop-feed/Folio_0.3.0_x64-setup.exe`，两条 `signature` 与侧车逐字符相同；校验文件的两项摘要均与实物匹配。该目录是本地暂存，发布 URL 尚不能作为可用公开下载证明。后续默认安装使用说明更新了 `RELEASE-0.3.0.md`，清单的可读 `notes` 由脚本据此重新生成并保留同一 `pub_date`，安装器和 `.sig` 字节未变。

### 只信任生产公钥的隔离升级实跑

为让生产信任根走真实更新入口，另建仅用于验收的 0.2.9 基线：给冻结源码临时加入只在 `FOLIO_SIGNED_UPDATE_E2E` 设置时延迟 10 秒调用既有 `updater::check_for_updates` 的钩子，overlay 只改基线版本、回环 `http://127.0.0.1:9341/latest.json` 和允许该 HTTP 回环的测试项，显式保留生产公钥、`requireSignedVersion=true` 与 passive 安装模式；用独立 `CARGO_TARGET_DIR` 离线构建。NSIS 基线完成后 Tauri 的自动签名子步骤因未收到可用的签名凭据环境而报错退出；没有重跑构建，改为用已成功的 signer CLI 对这份已完成基线单独签名。该基线安装器为 29,843,351 字节、SHA-256 `5FC36FBFD0DDE55539C2486CB560DF7CA801343A834FAE58BFE59E8C1DD3181B`，签名 432 字节、SHA-256 `AAD98DA6465A1453649CD3D7FA2337B9BE0F1DC657D48C3787C37077B35B0ECF`，仅留在忽略目录供本机复验，不发布。随即从冻结备份逐字节恢复源码：SHA-256 仍为 `0F5456A7D83FEAC3D55A9AAA2BE513EFC23C463C5B6FEDEA5E858CE3D4961090`，测试钩子匹配 0；没有重建或替换生产产物。

1. **安装与隔离。** 将基线安装器及签名复制到普通完整性 Downloads 暂存，静默安装到同一暂存下独立 `baseline-install`，退出码 0；安装布局 exe 6,958,080 字节、SHA-256 `6DB2C966C871AF0C0773C32AFD4E6D67EC2435940EF0F2362D813C5B0A2E1639`。使用独立 `DSH_HOME`、WebView 数据、`%TEMP%`，显式设置 `FOLIO_TEST_ALLOW_CONCURRENT_HOST=1` 与验收用更新钩子，启动的仅是这份已安装基线；从未执行或替换 `%LOCALAPPDATA%\Folio` 的旧 0.2.0。
2. **真实官方 Host 与可用版本。** 基线初始化隔离 home 的 `web` profile（`official profile ready: 10 linked entries, true created`），启动其拥有的真实官方 Host 并就绪于回环端口 41900。日志之后记录 `updater: checking for updates`、`updater: v0.3.0 available (running v0.2.9)`。回环服务真实响应 `GET /latest.json`（HTTP 200，1,333 字节；该测试清单是生产签名的回环分发副本，SHA-256 `CEEA530DB75F17219CCB12C669142CEAF8D6AB7D7D24BA7336B90B4B9E5A2980`，不是上面指向 GitHub 的已装配发布清单）。CUA 读取原生提示：当前 v0.2.9、可用 v0.3.0，说明明确标出这是未发布的本地验收；见[生产信任根可用版本提示](assets/folio-0.3.0-production-update-available.png)（25,500 字节，SHA-256 `66085C3D37DF2618E7BAF793D133AD6789C8F1A11C4EA59A42A0F18390FBC19D`）。
3. **真实下载与生产签名校验。** 点击「下载更新」后，回环服务记录 `2026-12-20T09:52:33.442Z GET /Folio_0.3.0_x64-setup.exe 200 29835984`，原生确认框变为「Folio v0.3.0 已下载完成并通过签名校验。」并列出「立即重启并安装」「稍后」；日志记录 `updater: downloading update`、`updater: download complete (29835984 bytes)`。该成功路径只嵌生产公钥，证明 Tauri 原生 updater 在生产信任根下接受了上述真实签名和版本绑定，不是测试公钥结果；见[生产信任根验签完成与二次确认](assets/folio-0.3.0-production-update-verified.png)（25,945 字节，SHA-256 `21E7B89B4ABD9AF3356BA343F53F63777E0248CED0465F853A4096C4CEC29309`）。
4. **真实 NSIS 覆盖升级与重启。** 点击「立即重启并安装」后，临时目录解出本次 updater 自己的安装器并执行；启动器记录安装交接、`stopped launcher-owned official Host tree` 及停止自有手机远程，原基线退出。重新启动的新进程来自同一隔离安装目录，日志记录 `updater: removed 1 stale temporary update directory (startup)`、已有 profile 不再重建（`0 linked entries, false created`）、自有官方 Host 再次就绪及打开官方 UI。CUA 捕获[升级重启后的 Folio 官方界面](assets/folio-0.3.0-production-update-relaunched.webp)（65,602 字节，SHA-256 `033DC63BDB4BFF7B4875E8668D126675BDF02A60B421BF9A6602FAD020767F0E`）；此时仍是隔离环境，未配置模型凭据或发送会话请求。安装布局 `folio-desktop.exe` 为 6,956,544 字节、FileVersion/ProductVersion `0.3.0`、SHA-256 `DEE366A39F8A1E84BA1678DAF8EE905443FDCE60FC0A959A331801CD763880D0`，`uninstall.exe` 83,860 字节、SHA-256 `FC368E0AA16DD85F92124B0B06D2E03162B2AF39643F70E6A5DEE52A3D0E9DD2`，与此前从最终安装器安装出的两个文件相同；Authenticode 仍 `NotSigned`。更新后的 exe 是最终生产载荷本身，不含验收钩子或测试公钥。
5. **退出、卸载与恢复。** 向升级后自有进程发送正常关闭信号（非强制终止），日志记录 `stopped launcher-owned official Host tree` 和启动器退出；随后隔离目录卸载器退出 0，测试 staging、验收应用数据、回环服务均清理。旧 0.2.0 的注册信息与两份快捷方式由测试前备份恢复，旧安装文件哈希未变。

此节闭合的是“最终 0.3.0 有真实生产 minisign 签名、原生 updater 在内嵌生产公钥下可接受并完成隔离升级”。没有做的是公开上传、从旧默认安装直接升级、Windows Authenticode 或真实手机/网络；不能把本地验收说成公开发布，也不能把库级篡改拒绝冒充生产密钥下的原生失败弹窗。

## 一次性测试密钥的签名更新实跑（不是发布）

前文验证了最终安装版的安装、真实官方 Host、窗口动作、退出与卸载；发现并使用既有生产密钥之前，安装候选尚无生产签名。为单独验证「检查更新 → 展示可用版本 → 下载 → 验签 → 二次确认 → 停自有 Host → NSIS 升级 → 重启与清理」这条真实链路，曾先做了以下**本机隔离、仅测试信任根**的试验。该组试验本身没有使用或修改生产私钥、生产公钥、生产发布配置或公开 feed，也没有上传任何测试产物；其结论保持为测试信任根证据，随后由上面的生产信任根正向实跑补足生产签名验收。

- **一次性密钥和测试基线。** 用 Tauri CLI 生成一次性的测试专用 minisign 密钥对；只有测试公钥进入忽略的测试 overlay。为触发启动时检查，临时给冻结的 `src-tauri/src/lib.rs` 加了仅由 `FOLIO_SIGNED_UPDATE_E2E` 环境变量启用的测试钩子，并在独立 `CARGO_TARGET_DIR` 中、离线构建了一个**测试基线** 0.2.9。测试 overlay 只配置测试公钥、回环 `http://127.0.0.1:9341/latest.json` 和给该回环地址用的 `dangerousInsecureTransportProtocol`；随后从备份恢复源码，源码 SHA-256 与冻结值 `0F5456A7D83FEAC3D55A9AAA2BE513EFC23C463C5B6FEDEA5E858CE3D4961090` 相同，测试钩子匹配为 0。没有重新构建生产产物。
- **测试产物，均不可发布。** 测试基线安装器 29,840,257 字节，SHA-256 `E1A5BB60CAFA7CA16E8C39F43D92C667910D9B7C64C40776D8963BBF81110985`，Windows `NotSigned`；它生成的测试 `.sig` 432 字节，SHA-256 `02DB79BE35A601EC1FB8E2C7DFEA0AE97EE61A75302D98CF195D88D9F9FCC118`。供测试的更新源仅复制了上表最终冻结安装器到忽略目录，副本仍为 29,835,984 字节、SHA-256 `CDA31E5818B525CB4736BEFE19F9C1BB4FD0F6E290582608E6C7F67F31062F35`；**仅对这个隔离副本**用一次性密钥生成签名（432 字节，SHA-256 `FDAAC323C30D870341571906CCA38E5176FF762EDE7B0B5BE743FE16BB8CE7B3`），并组装测试用 `latest.json`（1,286 字节，SHA-256 `A16AC392003C1ED5208F6690C6C785A199589795945D72B4308BA1BC8B460170`）。测试源只绑定 `127.0.0.1:9341`；回环服务已停止，临时私钥已删除，只留下公钥与测试样本在忽略目录供本地复核。没有发布这些文件或该公钥。
- **可用版本与下载。** 测试基线从普通完整性 Downloads 暂存区静默安装到单独目录，记为运行中 0.2.9（安装布局 exe 6,958,080 字节，SHA-256 `091EC59370B1ACD13D7D17418612A0A41732CE111FD3A525002722F311062053`），原 `%LOCALAPPDATA%\Folio` 0.2.0 未被替换。以隔离的测试 `DSH_HOME`、独立 WebView 数据目录、`FOLIO_TEST_ALLOW_CONCURRENT_HOST=1` 和测试钩子环境变量启动后，测试自有官方 Host 就绪，日志相继记录 `updater: checking for updates`、`updater: v0.3.0 available (running v0.2.9)`。CUA 读取到真实原生更新对话框：当前版本 v0.2.9、可用版本 v0.3.0、测试说明明确写着 `Throwaway-key isolated updater verification. Not a published release.`，按钮为「下载更新」「稍后」。点击「下载更新」后回环服务真实返回安装器 HTTP 200 和 29,835,984 字节；日志记录 `updater: downloading update`，随后记录 `updater: download complete (29835984 bytes)`。该完成日志位于 Tauri updater 的下载与签名验证成功返回之后。
- **二次确认与真实 NSIS 升级。** 下载后出现新的原生确认框，显示「Folio v0.3.0 已下载完成并通过签名校验。」以及「立即重启并安装」「稍后」。点击安装后，测试启动器记录更新器交接、停止其拥有的官方 Host 与手机远程，再启动 NSIS 更新安装器；旧基线进程退出，新 0.3.0 安装完成并自行重启。更新后的隔离目录中 `folio-desktop.exe` 为 6,956,544 字节、FileVersion/ProductVersion 0.3.0、SHA-256 `DEE366A39F8A1E84BA1678DAF8EE905443FDCE60FC0A959A331801CD763880D0`，`uninstall.exe` 为 83,860 字节、SHA-256 `FC368E0AA16DD85F92124B0B06D2E03162B2AF39643F70E6A5DEE52A3D0E9DD2`，与上表从最终安装候选安装出的两个文件逐字节相同。更新后的 exe 是最终生产载荷本身，不含测试钩子或测试公钥。
- **重启后与清理。** 日志随后记录 `starting Folio 0.3.0`、`updater: removed 1 stale temporary update directory (startup)`、官方 profile 保留（首轮基线创建了 10 个链接；更新后的启动没有重建，隔离 home 中 `@aurafolio` 仍有 10 个链接）、测试自有官方 Host 再次就绪，CUA 捕获到标题为 `Folio` 的新窗口。关闭自定义标题栏按钮后窗口与进程消失，日志记录停止自有官方 Host。此次试验也实测了成功升级后的下次启动清理更新临时目录。随后运行更新后安装目录的卸载器退出码 0，已恢复旧 0.2.0 的注册信息和两个快捷方式；测试应用数据与暂存目录已清理，测试前旧安装两个文件的哈希、版本与入口见上一节，保持原值。

三张轨迹截图均只用于这次一次性信任根试验，不是生产更新源或发布证明：[可用版本原生提示](assets/folio-0.3.0-throwaway-updater-available.webp)（SHA-256 `8DE9632765F45F9AE3218DF7C6237B51FABD1E07506F7DB857A46D39F0243A51`）、[下载后签名校验与安装确认](assets/folio-0.3.0-throwaway-updater-verified.webp)（SHA-256 `7FE8050C6AC7A5A6F17C6FF7890F9A5008C83296D204E4D3C81E4EDC7C079BCF`）、[升级重启后的 Folio 窗口](assets/folio-0.3.0-throwaway-update-relaunched.webp)（SHA-256 `1A59F5BC32504CFC1EE5A4A00414255BAC2E28295578EDC8FA7EFC0C41852881`）。前两张在两个确认节点截取；随后完成实际安装的是修正测试 TEMP 后的第二次运行，界面相同。一次试跑曾把更新器 `TEMP` 指向带 Low 标签的工作区，解压出的安装器继承 Low 后无法覆写普通完整性安装目录，停在可重试的「无法打开要写入的文件」提示；已只终止该测试安装器、卸载该次基线并把运行 TEMP 改到普通完整性 Downloads 后重试成功。这是测试暂存的完整性继承问题，不是据此认定的产品缺陷。测试安装器为未签 Authenticode 的 `NotSigned` PE，首轮还实际出现了 Windows 的「打开文件 - 安全警告／未知发布者」提示；测试 minisign 只覆盖更新元数据与载荷真实性，不提供 Windows 发布者信誉。

### 同一次测试信任根的负向实跑

正向升级之后，又在普通完整性 Downloads 重新安装同一个一次性测试基线（不重建、不修改已留存测试样本，不恢复已删除的私钥），用仅绑定回环的测试源验证两种拒绝路径。两次均只操作该隔离安装，旧 `%LOCALAPPDATA%\Folio` 没有被执行或替换，也没有生产配置改动。

- **清单版本与签名内版本不一致。** 只把测试用 `latest.json` 顶层 `version` 从 0.3.0 改为 0.3.1，保留原签名与原安装器；变体清单 SHA-256 `6778BBB64BF45A384D60CE32420756A4A49B29619C6DC8267594AEF2CD409033`。测试基线启动后先显示「可用版本：v0.3.1」；这说明 `check()` 阶段展示的版本号和更新说明来自尚未验真的清单，不能把「发现更新」提示本身当作真实性证明。点击「下载更新」时回环服务确实返回了完整安装器 HTTP 200（29,835,984 字节），随后日志明确记录 `updater: download failed: The update was signed for version 0.3.0 but the update endpoint announced version 0.3.1. The endpoint response may have been tampered with to force installing a different release.`。原生错误框显示 `下载更新失败。`、该签名版本不匹配说明及「当前版本继续运行，可稍后从托盘重试。」；没有出现 `download complete`、签名校验完成确认框或安装器启动日志。进程仍为 0.2.9（exe 6,958,080 字节、SHA-256 `091EC59370B1ACD13D7D17418612A0A41732CE111FD3A525002722F311062053`），[版本不匹配拒绝原生错误框](assets/folio-0.3.0-throwaway-reject-version.webp)（SHA-256 `D24773405BCC73CFBFCEF01180EDF0084FE2877AA65B4EFBAE4519F5BCCD36EC`）记录了结果。`requireSignedVersion` 在下载校验阶段实际拒绝了不一致版本。
- **清单和签名保持原样，安装器字节被改动。** 测试源继续提供原始有效清单（SHA-256 `A16AC392003C1ED5208F6690C6C785A199589795945D72B4308BA1BC8B460170`），只把该源隔离副本的安装器在距末尾 1024 字节处翻转 1 bit。篡改后长度仍为 29,835,984 字节，SHA-256 从原签名载荷的 `CDA31E58…31062F35` 变为 `B64887A65E932F2FFD3F55D3D3D8E3919450C0AFDEA1D6D7D39124BFB03867BA`。基线显示 0.3.0 可用；点击下载后服务真实返回该篡改副本 HTTP 200 及完整 29,835,984 字节，日志记录 `updater: downloading update` 后为 `updater: download failed: The signature verification failed`。原生错误框显示「下载更新失败。The signature verification failed／当前版本继续运行，可稍后从托盘重试。」，见[载荷签名校验失败的原生错误框](assets/folio-0.3.0-throwaway-reject-signature.webp)（SHA-256 `69A7E705B5CC407AE43F09336FCC50A5657BEE2B079691B03F90D49973641A93`）。没有 `download complete`、第二次确认、安装器启动、停自有 Host 或版本变化；进程仍存活且安装目录 exe 仍为 0.2.9 的原测试哈希。关闭基线后日志确认其自有官方 Host 被停止；随后卸载测试基线、恢复旧 0.2.0 注册/快捷方式，并停止回环服务、清理测试应用数据与暂存副本。

这些负向实跑验证的是已接入的 Tauri updater 对签名版本绑定与载荷完整性的实际拒绝，不是对全部恶意 feed 或安装器执行后失败场景的穷尽。尤其签名通过后安装器已经启动的故障仍由 NSIS/系统处理，不在自动回滚承诺内。该节是测试信任根的原生拒绝证据；生产签名真实性由上一节独立验签及生产信任根正向升级证明，公开 feed 推送仍未完成。

## 证据分层与仍未闭合的验收

早先同一工作树的**隔离调试构建**曾用真实官方 DSH 0.3.0-rc.4 实跑首次共享 `web` profile、插件链接、官方页面、标题栏空白区拖动/双击、右侧面板避让、主题及原生窗控/托盘路径，并留下 [调试版官方界面截图](assets/folio-0.3.0-frameless-official.webp)（SHA-256 `1CE00DC41DD0CA4AA8F3B9551D2AF3D02D8E294B2744C19C7A12569E1E0D1B0E`）。上面最终安装候选的证据只覆盖该表明确写出的安装/启动/窗口/退出项目；调试运行不能称为已签名或已安装发布。

仍未完成、当前**没有**写成通过：

- **公开推送与发布后升级。** 已有生产签名安装器、分离签名、装配清单和只信任生产公钥的隔离升级证据；没有上传任何 0.3.0 资产到公开 `folio-desktop-feed`，没有修改公开清单（它仍是撤回 0.2.0 后恢复的 0.1.4），没有触发或验证 GitHub Actions 发布工作流，验收阶段也没有从默认安装直接升级或完成真实公开 feed 可达性验收（验收后的本机默认安装见顶部注记，公开推送仍未做）。Windows Authenticode 签名和 SmartScreen 发布者信誉仍未完成；生产 minisign 签名不等于 Authenticode。
- **真实手机/网络。** 没有用真实手机扫码登录、跨公网/蜂窝使用 tunnel，或实测真实 LAN、IPv6 路由器、DDNS、UAC 防火墙弹窗及断网恢复；状态机/mock 单元测试不能替代这些路径。
- **发布面与默认安装。** 正式隔离验收阶段没有把候选覆盖到默认安装路径或保留为新稳定版，也没有全量市场级回归；之后用户明确要求桌面新版，已按顶部注记完成本地默认安装。两次最终安装版验收使用了显式隔离开关与隔离的无凭据 home，不等于真实用户旧数据/凭据模型对话验收。

## 保护 live 的最终核对

- live Host 仍为 PID **10624**（node，启动时间与验收前一致），`127.0.0.1:3080` 的监听仍归它；未停止、重启或向它注入增强，也没有修改其会话或凭据。
- live `~/.dsh/profiles/web/package.json` 的 SHA-256 仍为 `4C76DBF64265B42B7B56614EAA80732F4B0C1457E05520410E4A97E3C8B3801A`，mtime 仍为 `2026-12-19T16:09:52.6342314Z`。
- 生产签名隔离验收后复核（后续默认安装前）：旧安装 `%LOCALAPPDATA%\Folio\folio-desktop.exe` 为 6,245,888 字节、SHA-256 `50B7A1A2147DBE9292F2ED33340034D361EF3776CA76980BC3144A6B97C4D1DA`，`uninstall.exe` SHA-256 `554C0F0F5C4CE0A6872F72E29DFF7DAEEF8FC280C89136B55C63EEE8A86998D8`；注册仍显示 Folio 0.2.0、位置为原 `%LOCALAPPDATA%\Folio`，桌面和开始菜单快捷方式都指回旧 exe。验收 Downloads 暂存、测试创建的两个 `dev.aurafolio.folio` 应用数据目录已清理；旧一次性测试备份仍在忽略区，不是公开内容。后续用户要求安装新版时已将旧文件、注册和快捷方式另存到顶部所述备份目录，默认位置现为 0.3.0。
- 最终核对只见 live Host 监听 `3080`（PID 10624）；回环验收端口 9341 和本次测试 Host 的临时端口均无监听，`folio-desktop`/测试安装器进程清点为 0，测试回环服务 job 已停止。最终冻结源码、构建 exe、安装器、签名与本地发布资产哈希如上；目标构建安装器的 mtime 未因签名而改。
- `git diff --check` 通过；没有暂存/提交/推送。被忽略的 `.aurafolio/`、已有未跟踪 `.dsh/`、根层中文笔记及私有测试资料均未暂存或随包发布。最终生产签名产物在构建目标的忽略目录与本机独立发布暂存区，未放入公开 Git 跟踪文件。
