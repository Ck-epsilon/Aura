# 2026-12-19 · Folio 外层首个真实纵向切片

本次验收的对象不是旧 `packages/folio` 的纯 mock，而是 [新总设计](../FOLIO-OUTER-SYSTEM.md) 落地后的独立外层入口 [`aura-folio/folio`](../../folio/README.md)。原始本机日志与数据库保存在已忽略的 `.aurafolio/folio-v1-slice/` 与 `.aurafolio/folio-v1-design/`；本文只摘取不含密钥、配对信息或模型内部推理的结果。

## 环境与入口

- Windows，Node.js `24.22.3`，无第三方 Folio 运行时依赖。
- 本机安装包 `@deepseek-ai/dsh@0.3.0-rc.4`；`folio doctor` 实证可从该安装解析官方 `@deepseek-ai/dsh-sdk-protocol` 的 `JsonRpcLineTransport`。
- 外层入口 `node aura-folio/folio/bin/folio.mjs`，子进程是官方 `lib/bin.js --profile sdk --patch <本地测试路由>`，`DSH_HOME` 指向 Folio home 内的新目录，未指向或修改 live web profile / API Host。
- 模型后端是仅用于本机兼容性试跑的回环 OpenAI-compatible 路由 `folio-local / qwen35-9b-uncensored`；测试时继承一个本地 dummy 环境变量供该路由使用，不写入配置、仓库或本文。Folio 不调用模型 HTTP，只驱动真实 DSH。

## 自动测试

在 `aura-folio/folio` 执行 `node --test test/store.test.mjs test/runner.test.mjs`：**12 tests，12 pass，0 fail**。

- 真实 SQLite 存储验证持久化、投影、重复/冲突回执、序号缺口、只追加触发器和状态转换。
- 模拟传输夹具验证适配器请求顺序、初始化失败不提交、prompt 应答丢失保持未知、无官方终态保持未知、回执缺口不判已返回、丢失传输前已收到明确终态仍可核对为已返回、忽略重复帧及预先取消。
- 这些夹具只验证 Folio 适配器行为，**不证明 DSH 或模型**。下面的真跑另行进行。

## 真跑一：经最终 CLI 由官方 DSH 完成

入口命令为该 CLI 的 `run --json --timeout-ms 240000`；外层进程退出码 **0**，记录的最终状态是 **`returned`（已返回，待核对）**，不是“已通过”。

- mission `mis_3a1d908c-f6f9-4d83-9dd2-fe8887297e9a`
- run `run_e944734f-ba17-4e6d-85e0-0de5c3c670bb`
- 官方 DSH 会话 `ses_folio_512003994ad844f7985f95936e78bd8b`
- 官方初始化返回 serverInfo `deepseek-harness-sdk-runtime / 0.0.1`。这是 SDK wire identity/channel 版本，不是所装 npm 包版本；Folio 按安装包和实际协议核到 rc4。
- 官方 `session/prompt` 入队回执 `messageId=1c806e9a-4e80-4c56-9587-78f1afe89fbc`；回执不是完成。
- 状态审计顺序：`prepared → started → enqueued → returned`，终态依据是真实 `turn/end.data.reason={kind:"completed"}`。

从官方 `session.event` 镜像摘取到的执行链（24 条，seq 0–23，连续，重复忽略 0）：

| seq | 官方事件 | 实测内容 |
|---|---|---|
| 0 | `permission/preset` | `danger-full-access` |
| 1 | `sandbox/mode` | `danger-full-access` |
| 2 | `approval/policy` | `never` |
| 16 | `assistant/message` | 模型请求工具 `read`；只记调用意图，不当执行结果 |
| 17 | `tool/call` | 官方工具请求读该隔离工作区的 `evidence.txt` |
| 18 | `tool/result` | `message.isError=false`；返回 `FOLIO-OUTER-SLICE-2026-12-19` |
| 21 | `assistant/message` | 模型最终文本报告同一标记；标记来自工具返回，不是从提示词复制 |
| 23 | `turn/end` | `{turn:1, reason:{kind:"completed"}}` |

Folio 把官方工具统计投影为：调用 1，结果 1，失败 0。权限生效记录以上面三条官方事件为准；Folio 只把 `DSH_PERMISSION_MODE=danger-full-access` 交给官方子进程，没有实现第二套许可判断。

官方事件携带的最后一条助手 usage 原文为 `inputTokens=93, outputTokens=44, totalTokens=16163, cacheReadTokens=16026`，Folio 只保留原文，**不把它换称金额、账单或成本结论**，也不推断每个字段的计费语义。

官方运行时还在隔离的 Folio DSH home 中为该 session 写入 `session.v4.jsonl.zstd` 及投影缓存；Folio 只观察到这些官方文件的存在，没有解析或改写其内部格式，也没有把官方日志复制进权威账本。

### 退出后复读

在真实运行进程退出后，另一次 Node 进程执行最终 `folio show --home … <runId> --receipts`，退出码 0，仍从 SQLite 读到同一个 `returned`、同一 `sessionId` / `messageId`、同一终态、24 条官方事件及最终文本。再用 Folio 的存储 API 读回完整事件，逐项核对 seq 17 的工具请求、seq 18 的实际成功结果和 seq 23 的完成终态。持久化读取没有把文本主张升级成验收通过。

## 真跑二：真实官方错误没有被写成成功

同一个外层入口第一次试跑时，本地测试 provider 所需的 dummy 环境引用尚未传入。官方已接受入队，随后在真实 `turn/end` 报告 `reason.kind="error"`、`MISSING_CREDENTIAL`。Folio 保留 run `run_6ec77691-cd50-463e-a43e-0bfe3c051f5e` 为 **`ended_other`**，没有写成 `failed_to_start`（任务确实已提交）、`returned` 或工具成功；19 条官方回执连续，工具调用为零。随后只修正外层测试进程的环境变量引用，再由最终入口新跑上面的真跑一；没有自动重发或改写那次失败。

## 边界

这次交付证明：**一个独立 Folio 进程经官方 SDK 在隔离的官方 DSH 运行时里执行了一个真实模型驱动的工具任务，保留了有身份的官方回执，且能在进程退出后复读并区分执行结束与验收。** 它没有证明：

- 多个 DSH 运行/角色的总体调度或真正独立核验，也没有实现假设、证据晋升或人的价值判断台；
- prompt 后失联、进程崩溃或超时后从官方持久化会话恢复对账；这些仍保持未知，不自动重试；
- 任意工具写操作、长任务、高并发或不同模型；本次真跑只有一次真实只读工具任务；
- Folio 设置界面或网页、手机入口或外层远程认证；
- 旧 mock 的任何测试结果可以代替上述真实链路。旧 mock 本身仅更新了定位说明，旧发行版与 live Host 未改。

## 同日追加：只读会话统计与官方公开价目的人民币参考估值

上面的首轮事实保留不改写。此后按用户澄清补上“统计使用量并展示人民币估算，不是收费”：把官方会话用量与官方公开价目组合出来，另外体现每个会话的上下文压缩次数。未启动 live Host 或旧 mock，未改官方 DSH 安装包或旧 `~/.dsh`。

### 自动验证

在 `aura-folio/folio` 用最终代码运行 `npm test`：**25 tests，25 pass，0 fail**（原 12 项仍在，新增 13 项）。

- 新增投影覆盖每条 usage 相加、缺失可选字段不为零、缓存率不补零命中、raw/packed 首 token、TTFT、decode、按总输出/总生成时长合成 tok/s、零时长不计算、空/缺口范围。
- 压缩夹具覆盖成功、provider error、仅有 start、结束但无摘要、未匹配 summary、重复 start、缺 ID，及两次 `compaction/prune` 只计模型无关裁剪。故障/成功分支是官方 rc4 事件形状的测试夹具，不冒称在真实 DSH 模型任务里触发了压缩。
- 价目/节假日解析与参考估值用明确标为合成费率的夹具，验北京时间和节假日档、缓存读/未缓存输入/输出各项、边界、部分覆盖、路线/模型不适用、未知节假日年份、缓存写无表价、损坏快照和 SQLite 关闭重开后重投影一致。没有把夹具金额当官方实时价，也没有测试代码读取外网。

### 真实动态抓取

用最终 CLI 在该真实 Folio home 执行 `prices refresh`、`prices status`，均退出码 0：

- 成功读取官方 `https://api-docs.deepseek.com/zh-cn/quick_start/pricing.md`；快照 `fetchedAt=2026-12-19T10:19:18.242Z`，正文 SHA-256 `d8af508ff7f08e0aa2e78775c1d84dfbae34c5efd96243562936786210043a5f`。实际从正文解析出当时人民币表：`deepseek-flash`（DeepSeek-V4.1-Flash-1214）缓存命中空闲 0.02 / 高峰 0.04、未命中 1 / 2、输出 4 / 8；`deepseek-v4-pro`（DeepSeek-V4-Pro-0813）命中 0.15 / 0.30、未命中 4.5 / 9、输出 13.5 / 27，单位元/百万 tokens。它们是本次抓取的证据快照，不在源码里写死。
- 同时读取中国政府网官方通知 `https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm`（国办发明电〔2025〕7号），解析出 2026 年 7 个放假区间、33 个放假日历日。包括周末；只有工作日高峰候选时段才需要判断节假日，周末/时段外直接空闲。
- 峰谷规则原文同时保存在 Folio home 的 `pricing.json`：北京时间周一至周五（不含中国法定节假日）9:00–12:00、14:00–18:00 高峰，其余含周末/法定节假日全天空闲。窗口边界“开始含、结束不含”是 Folio 的展示约定，不是从官方账单核出的秒级边界。价目为抓取时快照，历史运行也按当前快照重估，不声称是历史账单。

### 原真实成功运行的重投影

进程退出后再次经最终入口 `show --home .aurafolio/folio-v1-slice run_e944734f-ba17-4e6d-85e0-0de5c3c670bb`（人读与 `--json`）读取，仍是 `returned`、seq 0–23 连续 24 条、无改写。旧 `projection.usage` 仍是最后一条原文；新统计从所有回执重算：

| 读数组 | 原真实成功运行的重投影结果 |
|---|---|
| 覆盖 | 官方 session `ses_folio_512003994ad844f7985f95936e78bd8b`，截至 seq 23 的连续前缀；不是整个 live Host |
| 用量 | 2 条助手回复均带 usage；未缓存输入 16,033、缓存读 16,026、输出 131、官方 total 合计 32,190 tokens；缓存写、推理未报告保持 `null` |
| 缓存读取率 | 1/2 条回复有可用 `cacheRead` 样本且提示为正；16,026 / (93+16,026)=**99.423%**，另一条未报告 cacheRead 不补零进分母 |
| 首 token / 速度 | TTFT 2/2 可测，分别 45,025 ms、730 ms，合计 45,755 ms；生成时长分别 7,954 ms、4,122 ms，合计 12,076 ms；131 / 12.076 秒 = **10.848 tok/s**（显示 10.85）。这是本地测试模型经官方 DSH 的真实计时，受该回环模型速度影响，不代表生产模型或任务质量 |
| 上下文压缩 | 完成 0、开始 0、失败 0、未闭合 0、无错误结束但无摘要 0、未匹配 0、异常 0；模型无关 prune 0。证据只证明这个已完整观察的新会话没有压缩，不证明真实压缩生命周期已触发 |
| 人民币参考估值 | **未估算**，`status=unavailable`、`amountCNY=null`、理由 `ROUTE_NOT_OFFICIALLY_PRICED`。官方 request/header 的实际路线是本地测试 `folio-local / qwen35-9b-uncensored`，不是官方 DeepSeek 付费 API；虽有价目快照也不得套用成 ¥0 或虚假金额 |

原失败运行 `run_6ec77691-cd50-463e-a43e-0bfe3c051f5e` 仍为 `ended_other`，连续 19 条回执；它没有助手用量，重投影保持 token/速度/估价不可用，压缩观察计数为零，不冒充成功完成。

**尚未实证**：本机进程环境没有官方 DeepSeek API 凭据，本次未向官方付费路线发真实模型请求。因此“真实刷新官方价目 + 真实会话读数 + 未定价路线拒绝套算”已真跑；人民币金额的逐调用算账式仅由合成费率夹具和存储重开测试验证。官方模型正式调用时的实际 provider 标识、价目页未来变化与年度节假日通知的持续覆盖仍需在相应条件下验收。
