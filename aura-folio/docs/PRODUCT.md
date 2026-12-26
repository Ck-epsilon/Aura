# AuraFolio 产品简介

> 一句话：AuraFolio 是 DeepSeek Harness（DSH）的**桌面使用方式**——一个自带启动器的窗口，加上一组把项目、手机访问和主题做顺手的客户端插件。

> **方向修订（2026-12-19）：** 本页描述的是已发行 AuraFolio 外壳与插件。新的 Folio 是 DSH **之外**的总体任务/证据/核验层，复用 DSH 官方运行时、设置与远程实现，不另造 harness。新工作的职责、权威边界和首切片验收以[《Folio 总体设计：DSH 之外的总体层》](FOLIO-OUTER-SYSTEM.md)为准；不能用本页的桌面功能清单代替 Folio 的交付验收。

## 1 核心能力

| 能力 | 你得到什么 |
|---|---|
| **项目栈** | 工作区即项目、会话即卡片。每个项目有状态（运行中 / 静默 N 天 / 待写盘）、档案、会话谱系（DAG）；滚轮/方向键翻卡，单击开顶卡，双击摊开。它是加法式面板，不替换官方侧栏。每次整页打开且用户尚未开始操作时，默认先回到概览：显示距上次打开多久，以及最近会话的真实 Timeline 进度、按官方优先级选出的下一任务或目标，可直达对应会话；Timeline 投影暂时读取失败时有限重试，不编造进度。 |
| **交接与规则** | 「交接」面板读取当前注册工作区的根目录 `HANDOFF.md` 与 `AGENTS.md`。`HANDOFF.md` 在每个合格的本机普通顶层会话进入收尾钩子时由 `@aurafolio/handoff` 自动整理并写入当前工作区，用户可直接审阅、编辑、保存；整理会额外调用当前会话的模型路由并消耗 token，失败时保留旧稿。`AGENTS.md` 仍只在用户点击保存时写入。`HANDOFF.md` 用于当前阶段的目标、决定和下一步，`AGENTS.md` 用于长期规则。官方 DSH 指令加载器在新会话／恢复会话时读取。自动摘要只取当前会话中存储的 role／source 为 `user/user` 和 `assistant/model` 的文字块以及已有交接；`user` 是生产来源类别，不是亲手输入的证明，官方插件用同来源加入的自动续跑、附件说明等也可能被整理。不含其他来源注入的规则、运行时上下文、system、推理或工具结果；不建独立对话账本、索引、嵌入、自动召回或记忆工具。用户保存和自动更新都使用原始字节哈希检测外部修改，冲突不自动覆盖；草稿只在当前页面内存。两份是未加密的普通 Markdown，写入内容会进入官方指令上下文。也可选另一个已登记的目标工作区，一键由官方新建会话，把固定开场提示追加到草稿；已有文字与附件保留、不自动发送。详见[交接面板详情](../packages/handoff/docs/DETAIL.md)和[隐私说明](PRIVACY.md)。旧版本记忆不再接入、不再读取或自动删除。 |
| **手机远程** | 官方侧栏的「手机远程」入口打开 rail 面板，界面列出局域网（同一 Wi-Fi）、IPv6 直连（需稳定的公网 IPv6 与入站放行）与 Cloudflare 隧道三张模式卡；自建中继卡禁用并注明尚未接入，`auto` 仍留在后端与客户端的遗留分支中，但界面没有可选入口。通过二维码配对，登录、会话与设备吊销由官方 DSH Host 负责；随包配置把官方 authentication-token 插件的登录 Cookie 有效期设为 `cookieMaxAgeDays: 365` 天（官方默认 30 天），官方校验与吊销仍然适用；Folio 负责本地配对、helper、反代／隧道和 IPv6 防火墙接线。Caddy 与 cloudflared 随应用作私有资源安装。当前 0.3.5 对 cloudflared 依次接受达到 20 MiB 下限的随包件或缓存，这两者只按普通文件与最小大小门槛接受，不重算哈希；两者都不可用时，显式启用的隧道只下载固定版本的 Windows x64 cloudflared `2026.11.2`，并按内建 SHA-256 校验后才替换缓存并执行，其它平台没有这种可信下载。Caddy 缺失直接报错。可手动停止，正常退出会停止本进程拥有的手机远程。正常的 0.3.5 构建忽略继承的测试环境变量覆盖；替换 Caddy、隧道命令与参数或改变远程期限只存在于显式启用的编译期 `folio-test-harness` 测试构建，见[隐私政策](PRIVACY.md#L13)。上述正常路径的界面能力不代表真实手机配对、公网／蜂窝链路或防火墙行为已验收。详见 [Folio Desktop 说明](../folio-desktop/README.md#L14-L19)、[手机远程面板详情](../packages/rail/docs/DETAIL.md#L47-L52) 与[隐私政策](PRIVACY.md#L13-L15)。 |
| **主题** | 0.3.5 的唯一主题是北窗（North Light）：暖瓷纸、冷蓝四格窗、暖金日晕与 Noto Serif SC 长读为主体，主页面与弹层统一衬线标题并延伸到设置与子页面，39rem 窄书页保留。颜色只随官方浅色／深色切换，第四轮已加深夜色，不再提供 AuraFolio 的皮肤选择、选中态或切换服务；设置里的外观只是一张静态身份卡。轻动效与项目栏纸叠厚度（3–8）仍可在「设置 → AuraFolio」调整。实现与实测范围见[单一主题实现记录](evidence/2026-12-24-northlight-single-theme.md)。 |

## 2 与 DSH 的关系

**AuraFolio 不是另一个 harness。** 它不实现模型调用、工具、权限、会话存储；这些全部由 DSH Host 提供，AuraFolio 只替换"怎么启动、怎么显示"。

- **当前桌面应用**：Folio Desktop 0.3.5（`folio-desktop/`）是 Tauri 2 + React + Rust 外壳。正常启动先探测已有官方 Host；发现则停在只读提示页，不接管、修改或重启，也不向它加载本次增强。默认构建不读取并发 Host 测试覆盖；显式 `folio-test-harness` 特性仅用于测试构建。没有已有 Host 时才通过官方 `dsh plugin --profile web add` 核对并链接随包插件，再由 Folio 启动和监管自己的官方 `dsh web` Host。对话、工具、权限、会话、模型与插件加载仍由官方 Host 负责；本地 React 页只呈现检查、准备、启动与恢复状态，探测、准备、启动和监管由 Rust 启动器执行。Folio 另外提供无边框原生窗、托盘、手机远程和手动签名更新；0.2.0 的独立任务／依据／SQLite 账本已归档，不是当前运行层。详见[Folio Desktop 说明](../folio-desktop/README.md)与[设计说明](../folio-desktop/DESIGN.md)。
- **随包增强**：0.3.5 的安装资源包括 `@aurafolio/bundle` 及其声明的九个插件 `rail`、`cardea`、`tools`、`theme`、`settings`、`core`、`loop`、`handoff`、`terminologize`；由官方 Host 通过官方插件机制加载。`handoff` 提供工作区根 `HANDOFF.md`／`AGENTS.md` 的编辑面板，官方 `agent-instructions` 负责读取；当前源码分支另在该面板加入 `HANDOFF.md` 的自动整理（本段所述 0.3.5 已签名安装包不含这项源码改动）。当前源码中的 `terminologize` 在输入区工具栏提供「术语化」按钮，点开独立弹窗查看本包内置的 `reframe → sharpen` 两步状态，手动修改后显式发送；不拦截原生发送，没有开关、二次确认或超时，也不读取或依赖已安装的 pstack 技能。这套弹窗流程属于 0.3.5 的签名安装包发布范围。没有独立的跨会话记忆账本、索引、召回或记忆工具；自动整理只把交接写进普通文件，不建立额外持久库。试验性的 `@aurafolio/folio` 总体层 mock 不在这些安装资源内。主动补全版本的[预注册、真实模型盲评和结论范围](evidence/terminologize-enrichment-eval/RESULTS.md)记录本轮提示词修改；早先的[真实模型对照评测](evidence/2026-12-24-folio-terminologize-real-eval.md)与[2026-12-25 隔离 UI 复核](evidence/2026-12-25-folio-terminologize-dialog-ui.md)保留为旧提示词与弹窗证据，旧评测的 §2.1 说明其 rubric 与当时的候选提示同源，独立效度仍未解决；旧开关流程的 2026-12-24 UI 记录仅作历史保留。**已发布并签名的 0.3.5 安装资源是 bundle 加九个增强，包含 terminologize；见 [RELEASE-0.3.5.md](../folio-desktop/RELEASE-0.3.5.md)。**
- **共用官方环境**：默认沿用当前用户的 `~/.dsh`，显式 `DSH_HOME` 优先；使用共享的 `web` profile，由官方 CLI 增补 Folio 的引用，不改用旧外壳的私有 home，也不把 0.2.0 的旧账本当作当前数据。安装版的日志、手机远程偏好以及启动器读取的 `settings.json` 位于 `%APPDATA%\dev.aurafolio.folio`；官方 Host 的会话与凭据仍由 DSH 数据目录管理，而随包插件的动效、纸叠厚度、提示音等界面偏好保存在 WebView 的 `localStorage`，不属于上述启动器状态目录。北窗没有独立的皮肤偏好，只跟随官方浅／深色；已退役的 `auraf.aesthetic.study` 在主题安装时清除，不读作当前选择。
- **兼容与历史边界**：兼容范围取随包 bundle 的 `engines.dsh`（当前 `>=0.3.0-rc.1 <0.4.0`），`known-good.json` 只是推荐基线。当前 `folio-desktop` 启动器在区间内直接沿用，不要求所有权检查；缺失、版本无法读取或低于范围但无法确认由 npm 管理的入口只阻断并说明。当前版本低于支持范围且已确认是 npm 管理的全局安装时，才可对同时满足 bundle 范围和当前 Node 引擎要求的官方 `latest` 提供用户显式点击的受保护升级：重新核对没有官方 Host 且版本未变，校验备份后在同一 npm 前缀安装，以真实入口重探，并有有限的程序/数据回滚边界；这不是后台升级、一键降级、跨通道切换或签名兼容推荐。完整契约见 [0.3.5 发布说明](../folio-desktop/RELEASE-0.3.5.md)。历史实验 `launcher-tauri/` 的旧安装实现不属于当前应用；旧 Electron 启动器、`launcher-tauri/` 与 `preview/` 不再是 0.3.5 的入口、数据所有者或更新通道。`launcher/known-good.json` 仍被映射为随包资源、`launcher/assets/` 下的 Caddy 与 cloudflared 仍是随包资源与发布构建输入，但当前启动器不读取随包 known-good。当前更新端点在 `folio-desktop` 的配置中，指向 `folio-desktop-feed`，不使用这些旧外壳的 feed。

## 3 发布配置与随包资源

当前 Folio Desktop 0.3.5 面向 Windows x64（[说明](../folio-desktop/README.md)）。[Tauri 打包配置](../folio-desktop/src-tauri/tauri.conf.json)只声明 `nsis` 目标，按当前用户安装，语言为简体中文和英文，WebView 运行时配置为静默下载引导（`downloadBootstrapper`）。0.3.5 的 CI 在精确标签上以项目生产 Tauri minisign 密钥签名，独立验签，经不可变上传与公开 readback 发布到 `folio-desktop-feed`；公开资产包括安装器、`.sig`、`latest.json`、`SHA256SUMS.txt` 和 `release-receipt.json`。这是更新签名，不是 Authenticode，也不能替代用户机器上的实际安装验收。0.3.1 是上一版仅本地签名、安装与回退演练的历史产物，没有上传公开 feed 或生成发布收据。旧 Electron/Tauri 实验外壳的包不是当前发布配置或随包资源。

**发布边界：** 下文资源清单描述 0.3.5 的安装资源，包含 bundle 与九个增强（含 terminologize）。实际公开分发以精确标签工作流生成的签名安装包与公开收据为准；源码清单、隔离浏览器验证不等同于已在本机安装或已做真人音频验收。

[Tauri 配置的 `bundle.resources`](../folio-desktop/src-tauri/tauri.conf.json#L49-L62)列出的全部随包资源如下（左侧为源，右侧为映射到的资源名）：

- `packages/bundle`、`packages/cardea`、`packages/core`、`packages/handoff`、`packages/loop`、`packages/rail`、`packages/settings`、`packages/terminologize`、`packages/theme`、`packages/tools` → 同名资源目录。共 `@aurafolio/bundle` 与九个声明插件，不含试验性的 `@aurafolio/folio`。
- `launcher/known-good.json` → `known-good.json`；`launcher/assets/caddy` → `caddy`；`launcher/assets/cloudflared` → `cloudflared`。Caddy 与 cloudflared 仍是当前随包资源；源路径位于旧 `launcher/` 不代表旧 Electron 外壳仍是当前入口。发布装配前缺少这两个 Windows x64 二进制会拒绝继续。

Folio 不随包分发官方 DSH、Node、pnpm 或模型凭据，也不把 DSH 或 `@aurafolio/folio` 列为安装资源。手机远程如何使用随包工具、缓存与下载回退，见上文[手机远程能力](PRODUCT.md#L13)及其所链详情；许可证与来源见 [THIRD-PARTY.md](THIRD-PARTY.md)。

## 4 数据与隐私边界

**本地数据。** Folio Desktop 不创建 Folio 账号，不含自营的遥测、广告或崩溃上报；除用户配置的模型提供方外，不自行上传项目与对话。官方 Host 的会话、凭据与模型设置归 DSH 管理：默认沿用 `%USERPROFILE%\.dsh`，非空 `DSH_HOME` 优先。0.3.5 不再提供旧式工作区记忆采集、账本、索引或自动召回。用户可在「交接」面板审阅、编辑并显式保存当前工作区根目录的 `HANDOFF.md` 与 `AGENTS.md`；当前源码分支的自动交接会在合格轮次收尾时，把存储的 role／source 为 `user/user` 和 `assistant/model` 的文字块、已有交接再次发给所配模型提供方（`user` 来源类别也可能含官方插件生成的续跑、附注，不是亲手输入的证明；不含其他来源注入的规则、运行时上下文、system、推理或工具结果），并把摘要写入 `HANDOFF.md`（不在已签名 0.3.5 包内）。两份都是未加密的普通文本，也可能被官方指令加载器读入并发送给模型提供方，细节见[隐私说明](PRIVACY.md)。旧 `.aurafolio\memory`、自定义记忆根与 DSH 旧提示快照不读取、不自动删除。Folio 自己的数据位于 `%APPDATA%\dev.aurafolio.folio`，包括偏好设置、诊断文本日志、本机结构化操作记录、未读消息 ID、手机远程偏好与临时配置和可选的 cloudflared 缓存，以及 `dsh-default-bundles-v1.json`（记录哪些规范化 DSH home 已接收一次性默认官方插件）和 `backups\dsh-upgrades`（未加密的 DSH 持久数据与旧程序快照，可能含会话、配置与凭据，保留到用户清理）。自动交接运行状态只留在 Host 进程内存，不新增持久数据文件。可复用的手机配对值只在进程内保存，不写入 `remote-state.json`。

**迁移与旧版隔离。** 0.3.5 不导入旧 Electron 的 `%APPDATA%\aurafolio-launcher` 或实验 Tauri 的 `%APPDATA%\dev.aurafolio.desktop` 数据，默认不写 Run 开机自启项（只有安装版托盘由用户显式启用时才写当前用户的 `Run`／`StartupApproved` 状态并回读），不注册 `aurafolio://` 深链，也不执行旧版的启动清 WebView2 缓存；官方页面仍可能在 WebView2 中留下 Cookie、站点存储和缓存。无已有 Host 的受控启动准备前，0.3.5 的 `profile_migration` 只为已存在的共用 `web` profile 清理被移除的 `@aurafolio/review`：备份 manifest、移除匹配依赖/选择、解除指定目录链接并原子替换，跳过真实文件/目录与非匹配引用，不触碰其他插件或聊天数据。它是定向迁移，不是全盘清理或通用修复器。0.3.1 历史产物的本地记录则确认没有这项维护；不得把当前源码行为倒推成 0.3.1 已交付。

**网络访问。** 运行中的 Folio 外壳自身不直接调用模型 API，也没有自营遥测端点；你配置的官方 DSH Host、工具与插件按各自规则访问模型服务、联网工具和其他集成。当前源码分支的 `handoff` 插件会在合格轮次收尾时通过 Host 的 `llm` 服务发起一次额外模型请求（见上文与[隐私说明](PRIVACY.md)）；这仍是发往你配置的模型提供方，不是 Folio 的服务器。官方 CLI 在执行包管理或插件操作时也可能访问其软件源。运行期 Folio 自身直接联网的路径包括：手机远程所需的隧道／工具下载、你在托盘发起的 Folio 更新，以及只在已安装 DSH 低于支持范围且为可确认的 npm 全局安装时，通过现有 npm 进行的官方包 `latest` 元数据只读查询（沿用 npm 配置的 registry）；只有你按下“备份并升级 DSH”后才会以同一 npm 前缀运行 `npm install`（按其需要访问软件源）。另外，安装阶段若未检测到 WebView2 且不是更新模式，NSIS 安装器会从 Microsoft 下载并运行 WebView2 引导程序。

**手机远程与到达范围。** 远程服务关闭时不启动 Caddy、helper 或 cloudflared；曾经启用且未手动断开的偏好会在 Folio 自己的 Host 就绪后自动恢复。界面可选的 `lan` 与 `direct6` 直接在非回环的本机端口上提供 HTTP 到达路径，分别依赖可信局域网或公网 IPv6 与入站放行，不经 Cloudflare；`direct6` 还可能申请管理员权限写入 Windows 入站防火墙规则。只有 `tunnel`（以及可能遗留的 `auto` 隧道分支）启动 cloudflared，经 Cloudflare Quick Tunnel 将手机流量中转到本机，流量会经过 Cloudflare；随包及缓存都不可用时，0.3.5 只下载固定的 Windows x64 cloudflared `2026.11.2`，并在校验内建 SHA-256 后才替换缓存并执行；随包件或缓存仍只按普通文件与 20 MiB 最小大小门槛接受，不重算哈希。正常的 0.3.5 构建忽略继承的测试环境变量覆盖；替换 Caddy 或隧道工具／参数、改变远程期限的接缝只存在于显式启用的编译期 `folio-test-harness` 测试构建，日常使用不要设置；见[隐私政策](PRIVACY.md#L13)。关闭窗口或托盘「退出 Folio」会结束应用并停止本进程拥有的远程服务；在面板「断开连接」则只停止本次服务并清除启用偏好。

**二维码与官方会话。** 二维码／配对链接中是 Folio 的入口和随机配对值，不是 DSH 启动 token；helper 验证配对后，才用启动器持有的 DSH 启动 token 向回环 Host 换取官方会话 Cookie，该 Cookie 的 `HttpOnly` 由官方提供。Folio 随包的 bundle 配置把官方 authentication-token 插件的 `cookieMaxAgeDays` 设为 365 天，长于官方默认的 30 天；这延长了登录 Cookie 的绝对有效期，不改变官方对凭据的校验或设备吊销能力。配对不是一次性券：在 Host 可达且配对仍有效时，任何拿到二维码或链接的人都能完成配对并访问该 Host，直到进程重启或本地配对被吊销；同一进程里扫描不会使其失效，界面「断开连接」只停服务，不注销已发给手机的官方会话。在 DSH 的官方设备／远程设置中吊销，只注销已发出的官方会话，不会清除 Folio 进程内的本地配对：在 Folio 重启前，旧二维码或链接仍可再次换取官方会话。当前面板「断开连接」也不清除该配对。要让旧二维码／链接失效，请退出并重新启动 Folio；重启会生成新配对，随后仍需在官方设置中撤销旧手机已持有的会话。二维码、配对码和链接都按凭据保管。

**反代改写了什么。** 对发往官方 Host 的代理请求，Caddy 会把 `Host` 与 `Origin` 覆写为回环上游；响应的 `Set-Cookie` 会去掉 `Domain` 并把 `SameSite=Strict` 改为 `SameSite=Lax`，指向该回环上游的绝对 `Location` 会改为相对路径。`Lax` 放宽了跨站隔离，使顶层跨站导航可能携带该 Cookie；这些改写服务于多入口兼容，不是额外认证。`tunnel` 的公网入口由 Cloudflare 提供 HTTPS，局域网与 IPv6 直连是明文 HTTP，只应在可信网络中使用。[反代规则](../folio-desktop/src-tauri/src/remote.rs#L3009-L3090)

**日志与诊断。** Folio 启动器日志在 `%APPDATA%\dev.aurafolio.folio\logs\folio-launcher.log`；每次启动时，若已有文件超过 2 MiB，会尝试将其轮转为同目录的 `folio-launcher.previous.log`，运行中不轮转。写入 `folio-launcher.log` 时，每条日志的消息正文最多保留前 1,000 个字符（时间戳另计），但它不是脱敏文本，可能含本机路径、端口或地址、CLI 错误等。官方 Host 的 stderr 只在管道关闭时把最后 12 条非空行（每行最多 400 字符）写入同目录的 `host-stderr.log`，且只对 `token=` 查询值及部分凭据请求头做有限替换；它不是全量 Host 日志，也不保证其余错误文本已脱敏。官方 Host 自己的日志路径、轮转与匿名标识规则由 DSH 管理。分享诊断前请先检查，不要把整个日志或应用数据目录当作可公开材料。[日志初始化](../folio-desktop/src-tauri/src/lib.rs#L37-L70)、[stderr 保留与脱敏](../folio-desktop/src-tauri/src/launcher.rs#L442-L463)

**更新由你发起。** 启动器不在启动时或后台检查更新；只有检测到同目录卸载器的已安装 Windows 版才会启用托盘的「检查更新…」，点击后通过 HTTPS 访问 `folio-desktop-feed` 的 `latest.json`。发现更新先询问是否下载，签名校验通过后再单独确认安装，任一确认拒绝都不会安装；内嵌 minisign 公钥与签名版本要求校验下载物及其版本绑定，签名不是 Windows Authenticode，仍可能出现未知发布者提示。应用交接安装器前，只停止 Folio 启动器拥有的 Host 与手机远程；安装器未能启动时，当前版本继续运行并尝试重新启动自己拥有的 Host，若该 Host 成功就绪且仍保存启用偏好，手机远程也会自动恢复。安装器成功启动后 Folio 退出，NSIS 接手；此后失败、取消或半安装不再由应用回滚，请保留上一版安装器。更新器会把安装器解到系统临时目录，Folio 启动及安装器启动失败时清理自身可识别的更新目录残留。[更新配置](../folio-desktop/src-tauri/tauri.conf.json#L19-L29)、[更新流程](../folio-desktop/src-tauri/src/updater.rs#L175-L374)

## 5 版本与支持范围

- Folio Desktop 当前版本为 0.3.5。`folio-desktop/package.json`、`src-tauri/Cargo.toml` 与 `src-tauri/tauri.conf.json` 的三处版本声明必须一致；发布脚本据此核对发布身份、校验安装器名称并绑定更新签名版本。[版本读取与发布装配](../folio-desktop/scripts/prepare-release.mjs#L27-L33)、[发布身份检查](../folio-desktop/scripts/check-release.mjs#L9-L19)。随包插件包以各自的 `0.1.x` 版本独立标识，不与桌面壳版本混写。
- 官方 DSH 的兼容范围取自随包 `packages/bundle/package.json` 的 `engines.dsh`，当前为 `>=0.3.0-rc.1 <0.4.0`。需要由 Folio 启动自己的 Host 时，启动器用 `dsh --version` 探测：区间内直接沿用现有官方 DSH，不要求所有权检查；缺失、版本无法读取或不在区间内则阻断并说明，且除下述受保护路径外不擅自安装或升级。只有当前版本低于支持范围且入口经确认是 npm 管理的全局安装时，Folio 才通过现有 npm 只读查询该官方包的 `latest` 元数据；仅在目标也在支持范围内且当前 Node 满足其引擎要求时显示升级 offer。点击“备份并升级 DSH”后才再次确认无官方 Host 且版本未变，校验 DSH 持久数据（顶层 `cache`、`logs`、`.tmp`、`tmp` 除外）与旧程序的完整快照，再在同一 npm 前缀安装并用真实入口重探。安装失败只自动恢复旧程序；版本不符或 Host 就绪前准备失败会尝试恢复程序与数据，但另一个 Host 正在运行或状态无法确认时不自动恢复，Host 就绪后的写入也不回滚。备份保留在 `%APPDATA%\dev.aurafolio.folio\backups\dsh-upgrades`。`launcher/known-good.json` 是随包保留的推荐基线资料，当前 `dsh` 值为 `0.3.0-rc.4`；它不是精确锁，当前启动器不读取它，也不是自动安装目标。[受保护升级说明](../folio-desktop/README.md#受保护的官方-dsh-升级与默认插件)、[兼容分类](../folio-desktop/src-tauri/src/dsh_setup.rs#L303-L327)、[升级计划](../folio-desktop/src-tauri/src/dsh_upgrade.rs#L821-L863)。
- 当前发布配置只声明 Windows x64 的按当前用户安装的 NSIS 安装包，没有 macOS 或便携 zip 发布目标。Folio 不随包分发官方 DSH、Node、pnpm 或模型凭据，使用前需另行安装兼容的官方 DSH。[打包配置](../folio-desktop/src-tauri/tauri.conf.json#L31-L47)。更新安装包使用 Tauri minisign 签名并校验版本绑定，这不是 Windows Authenticode；当前没有声明 Authenticode 发布者签名，Windows 仍可能显示未知发布者。本节说明当前配置与支持范围，不是任何候选已通过签名、安装或升级验收的证明。

## 6 文档

- 当前桌面：[Folio Desktop 说明](../folio-desktop/README.md)（使用、托盘／手机／更新、数据边界与验证缺口）、[0.3.5 发布说明](../folio-desktop/RELEASE-0.3.5.md)和[设计说明](../folio-desktop/DESIGN.md)。
- 获取与真实性：[下载说明](DOWNLOAD.md)、[代码签名政策](CODE_SIGNING_POLICY.md)和[隐私政策](PRIVACY.md)。
- 仓库资料：[兼容映射](compat.md)、[验收表](acceptance.md)（仅旧外壳历史记录，不是 0.3.5 验收）、[第三方组件与许可证](THIRD-PARTY.md)（当前 Folio Desktop 的来源与许可边界，不是法律合规认证）以及 [0.3.0 历史验收记录](evidence/2026-12-20-folio-desktop-0.3.0.md)。
- [Windows 安装、更新与卸载说明](INSTALL-windows.md)适用于当前 Folio Desktop 0.3.5；旧 Electron／实验性 Tauri 外壳的安装说明、便携 zip 与旧 feed 只作历史，仓库当前没有 macOS 安装文档，也不把旧安装器名当作当前安装或更新入口。
