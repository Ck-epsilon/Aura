# 旧 npm 包的弃用处置：已核实的公开事实与可执行决定，尚未改 registry

2026-12-20。状态：**只完成独立公开读回、逐包处置与命令预演；真实 Folio 调查随后指出了建议消息中的无据断言，作者已删去这些句子。仍没有执行弃用，registry 未被改变。** 这是仓库维护中的真实外部遗留问题；下文也记录 Folio 在这一真实问题上返回了什么，不把报告当作产品验收或业务成效。

## 为什么仍值得处理

仓库已经在提交 `0c8db4d2ae7d833fd3ec0367eb46ad559adcd2d9`（2026-12-13 23:29:57 +08:00）以 `chore: retire AuraArgus, AuraCardea, and AuraBasetools` 移除三个独立项目，Aura 此后只保留 AuraFolio。当前工作树的三个顶层目录均不存在，GitHub contents API 对 `main` 上的三者也都返回 404。可是 npm 上的公开旧包仍是最新版本、无任何版本带 `deprecated`，仓库目录和主页仍指向已不存在的目录。消费者按 npm 页面进入时会看到一个没有源码、没有维护说明的旧入口。

本轮没有凭本条就声称做过用户研究或估计受影响人数。能直接确认的只是公开元数据不一致，以及维护者有一个低风险、可清除弃用标记的修正动作；撤回不恢复完整审计状态，见下文。

## 冻结的公开原始响应

用 Node 24.22.3 的内置 `fetch` 原样保存响应正文，未用模型摘要代替原始数据。抓取发生于 `2026-12-19T23:33:44Z` 至 `23:33:47Z`（本地 2026-12-20 07:33）。

| npm 包 | 最新版本 | 版本数（含 `0.0.0-stage`） | 带 `deprecated` 的版本 | registry 最后修改 | 响应字节／SHA-256 |
|---|---:|---:|---:|---|---|
| `aura-argus` | 3.0.1 | 15 | 0 | 2026-10-24T05:36:24.411Z | 59,958／`4878a0302589e87a2f107d46f2f617eaa279eee5858cb2a466da564d4cca3f19` |
| `aura-cardea` | 1.1.0 | 2 | 0 | 2026-10-21T16:21:34.015Z | 11,691／`0ba02a775df54948c7d1136d6920812e1e1c36fcdae321ffa1b4fefc2d61d235` |
| `aura-basetools` | 1.0.4 | 20 | 0 | 2026-10-30T16:00:56.029Z | 51,969／`8040153ff18f6cfb9f403cb3c301dab6daa438f56aab806e8b87086dd6b3771c` |

三个原始 registry 地址分别是 <https://registry.npmjs.org/aura-argus>、<https://registry.npmjs.org/aura-cardea>、<https://registry.npmjs.org/aura-basetools>。三个包的 `repository.url` 均为 `git+https://github.com/Ck-epsilon/Aura.git`，`repository.directory` 分别是 `aura-argus`、`aura-cardea`、`aura-basetools`，`homepage` 也都指向同一仓库中已移除的目录。三个 GitHub contents 响应均为 HTTP 404、127 字节、`e45906ce02e79f16fb87a838d86bb4e497e37a9591f97608fa013bbcd8b9cbc2`。

尝试认证后再次从 registry 读取，三份正文 SHA-256 与冻结响应逐一相同，`time.modified` 未变，仍无任何版本被弃用；这证明本轮没有发生写入，而不是仅凭命令退出码推断。第二次原始响应也另行保存，其抓取时刻为 `2026-12-19T23:39:59Z`；认证脚本的两种失败结果另存为 `EOTP status 401` 与 `ENYI status 401`。

## 给包维护者的决定

建议三个包都**弃用全部已发布版本**，不把它们指向另一个公开 npm 包。作者在仓库工作树核实到 AuraFolio 的 11 个包均为 private（`HEAD` 跟踪其中 10 个，另一为未跟踪的 `@aurafolio/folio`），旧独立工具是退役而非改名为可直接安装的同名后继；这是维护决定的仓库背景，不是冻结 registry 响应本身能证明的事，也不必写进对消费者发布的弃用句。初稿曾把“无直接替代”和卡片的桌面归属写进消息；真实 Folio 调查指出它们在该次冻结来源中没有证据，作者已删除，最终只发布下列有依据的句子：

| 包 | 建议的完整弃用消息（英文原文，不改写为译文） |
|---|---|
| `aura-argus` | `Retired 2026-12-13: AuraArgus was removed from Ck-epsilon/Aura and is no longer maintained. Repository: https://github.com/Ck-epsilon/Aura` |
| `aura-cardea` | `Retired 2026-12-13: this standalone DSH plugin was removed from Ck-epsilon/Aura and is no longer maintained. Repository: https://github.com/Ck-epsilon/Aura` |
| `aura-basetools` | `Retired 2026-12-13: AuraBasetools was removed from Ck-epsilon/Aura and is no longer maintained. Repository: https://github.com/Ck-epsilon/Aura` |

这里说“不再维护”有提交删除源码、且自各包最新发布至抓取时 registry 未再更新的依据；它只描述这三个旧包，不推论仓库其它项目。`aura-cardea` 的现行 UI 在 AuraFolio 桌面应用内，不能因此把 private 的 `@aurafolio/cardea` 当作可供消费者安装的公开替代。这两点仍可用于维护者自己的取舍，但最终弃用消息不再包含它们。

### 版本范围与预演

范围用 `*` 就能覆盖含 `0.0.0-stage` 的预发布版本：npm 11.12.1 的 `lib/commands/deprecate.js` 以 `semver.satisfies(v, spec, { includePrerelease: true })` 选择版本，不能拿默认排除预发布的 semver 判断。实际对三个包分别执行 `npm deprecate '<包>@*' <预演消息> --dry-run --json`，退出均为 0，通知列出的版本数分别为 15、2、20，与各自 registry 的已发布版本数一致。范围 `>=0.0.0-0` 同样覆盖全部版本，但没有必要把更简单的 `*` 说成有遗漏。三个包都尚未有真实带认证的写入。

拟执行的三条命令如下。`<消息>` 必须逐字取上表对应句，不能把这段文档 Markdown 或换行写进去。

```powershell
npm deprecate 'aura-argus@*' '<aura-argus 的完整消息>'
npm deprecate 'aura-cardea@*' '<aura-cardea 的完整消息>'
npm deprecate 'aura-basetools@*' '<aura-basetools 的完整消息>'
```

执行前以 npm 账户 `epsilonck` 认证并确认 `npm whoami` 为该维护者；若 registry 要求一次性验证码，只由维护者本人当前提供，不写入仓库、证据或长期环境。各命令成功后，要重新读取 registry：三个包的每一个版本都应带对应弃用消息，`dist-tags.latest` 与既有版本列表不变，并保存新的原始响应及哈希。若中途失败，按成功清单逐包核验，不盲重试所有命令。

### 撤回与真实边界

同一版本范围、空字符串消息可清除弃用，例如在 PowerShell 7 中 `npm deprecate 'aura-argus@*' ''`；它是公开元数据修正，不是删除历史版本。Windows PowerShell 5.1 可能丢掉空字符串参数，不能照搬该撤回命令。清除只恢复“没有弃用消息”这一语义（本快照原先各版本都没有弃用消息）；它不会恢复 registry 文档原来的 `_rev` 或 `time.modified`，已经取得旧元数据的缓存、镜像也可能继续保留提示。弃用不会下架 tarball、不会改旧包内容或历史仓库链接，只会让匹配版本的安装/查询发出弃用提示。它不能证明消费者看到了提示或改变行为，更不是 Folio 产出实际工作成果的证明。

## 为什么尚未实际写入

本机 npm 未登录。使用账户保险库中的 npm 条目完成的是由脚本从受保护环境变量取凭据的登录请求；registry 返回 `EOTP status 401`，要求一次性验证码，而保险库里没有 OTP 或恢复码。npm 的标准网页登录流程在发起时被 registry 以 `ENYI status 401` 拒绝（该错误本身不能区分是账户限制还是服务端未支持此入口），所以没有绕过二次验证。未把密码、token 或 OTP 写到命令行、日志、工作树或公开证据，也没有留下临时 `.npmrc` 或登录 URL。此任务的执行只差维护者本人在场完成其账户的 OTP；本轮不把它写成已弃用、已清理或消费者已受益。

第 31 轮又通过已配对的本机 Chrome 打开了任务自己的标签，尝试 npm 的普通网页登录。账户保险库把凭据只交给临时子进程环境，再由桥接送进对应输入框；回执确认用户名和密码都已送达，点击 `Sign In` 后被送到 Cloudflare 的“请稍候…”页面，随后回到 npm 登录页，字段仍在但按钮已禁用。至少 23 秒后读取仍是这一状态，没有到达已认证的包设置页，也没有观察到 OTP 输入、可读错误或登录成功。没有重填、重复提交或绕过挑战，故不能据此判断密码错误或账户被拒；只能确认这条浏览器路径在本次观测中未完成认证。已关闭任务标签、恢复原先三个标签在浏览器中不变并停止临时桥接进程；没有读取或保存会话 cookie，也没有改动 registry。公开包状态仍以第 29 轮两次匿名原始响应为准；本轮没有做新的 registry 写后读回。

## 一次真实 Folio 调查改变了这份建议

作者随后在同一台机器新建隔离的 Folio home、工作区和 mission `mis_de62ff50-b0a6-416d-a4c6-2cd50b607700`，用真实外层运行时与官方 DSH `0.3.0-rc.4`（`deepseek-account`／`deepseek-flash`）运行了这个真实问题。冻结来源是上面三份 registry、三份 GitHub 404、快照清单，以及**修订前**的本文（7,288 字节，SHA-256 `848756b0d3257197fc0a466264976a54eae9c1ebb8c70727a5590fa500f6fb43`）。没有把 Folio 自己的源码或测试交给角色，也没有联网采集新事实或写 registry。

一次总体定性、一个工作包执行者、一个独立核验者和一个综合者各自使用新的官方会话；四次运行全部 `returned`，账面连续回执数为 20、86、68、20，工具调用/结果为 0、12、10、0，均无工具失败或重试。账本 15 个事件、完整性为真，最终周期 `awaiting_human`，mission `undecided`、决定与判断均为 0；全部 10 份登记工件的当前字节均为 `unchanged`。因此这是实际完成的模型工作与可复查报告，不是人的接受、消费者成效或目标完成。

执行者编写并运行离线脚本，从原始响应重算字节、摘要、版本数和范围；独立核验者另写脚本重算，留下检查记录与 19,773／39,140 字节的独立脚本和结果。两者一致得到：三包 15／2／20 个版本，共 37 个；37 个都是有效 semver，现有弃用 0，`latest` 不变，`*` 在 `includePrerelease: true` 语义下覆盖 37/37。这个语义结论不等于实际 npm CLI 已由本轮核验：这八份冻结来源没有带作者第 29 轮 npm 11.12.1 的实际 dry-run 原始输出，官方角色把它如实列为本轮未独立核实，而不是反驳已运行的预演。

更重要的发现针对作者文字：初稿每条消息有五句，共 15 个断言。执行者只能支持其中 12 个、未发现矛盾但另有 3 个无证据：三条“无直接替代／现行桌面 UI 归属”的第 4 句。即使这 12 个“支持”也混合了冻结响应、退休提交与本文自述；严格只看冻结响应，直接支持的只有三条仓库 URL。这个 80% 是执行者自行拆分后的判断，核验者沿用拆分，不是人工盲编码，更不是给消息背书。综合者因此保留“可以处理当前已列版本”与“文案和权限边界未定”的区别，要求删除、限定或补证无据句，并指出清除弃用标记只恢复语义、不能恢复 `_rev` 与 `time.modified`，所以不能把“可撤销”说成完整状态恢复。作者接受这项实质批评，已从最终建议消息删除三句，并保留文中相应的仓库背景说明。

官方本轮提出的一个未决问题是：获得明确授权后，先对一包做真实弃用与撤销的金丝雀，观察 `*` 是否含每包 `0.0.0-stage`、前后原始 JSON、`_rev`、`time.modified` 与权限/OTP；有明确授权前不做写入。官方综合另保留直接全量弃用、只改文档等待权限等选项。作者没有以实验者身份代填人的决定，没有调用 `judge`；修订发生在官方运行之后，原冻结的 7,288 字节版本保留在本次 Folio 受管来源快照中（其登记状态仍为 `unchanged`），不能倒称官方复审了最终措辞。四份正式报告的 SHA-256 分别以 `f58a7a10e39c`（总体定性）、`d8264292a405`（执行）、`d3ecefe0e2ca`（独立核验）、`ec1d56facf8d`（综合）开头，完整内部证据及运行识别信息见仓库被排除的审计目录；本页只记录可公开核对的结果与边界。
