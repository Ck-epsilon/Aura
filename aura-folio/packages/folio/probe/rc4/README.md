# rc4 隔离探针：真实 Host，假模型，新家目录

这里是 `@aurafolio/folio` 的**手工诊断夹具**，不是 Folio 的生产插件、不是 `NativeDshAdapter`，也不会被试验台加载。它只回答一个窄问题：面对已安装的 DSH `0.3.0-rc.4`，哪些接缝事实能被本机真实进程直接测到？

已实测的入口是 Node.js `>=24.22.3`、Windows、官方安装的 rc4 CLI。脚本只使用 Node 内置模块。真实的是 DSH CLI、Host 进程、内置 `write` / `read` / `pwsh` 工具及其 Windows 文件沙箱；模型提供者是本目录的**无密钥确定性 mock**。所以这里没有真实模型请求、真实费用或真实授权，只有真实协议/权限行为。

## 入口

```powershell
# 在包含 probe/ 的包目录运行。二选一提供已安装的 CLI 入口：
node probe/rc4/run-rc4-probes.mjs --out <一个新目录> --dsh <安装目录>/lib/bin.js
$env:DSH_INSTALL_DIR = '<安装目录>'
node probe/rc4/run-rc4-probes.mjs --out <一个新目录>
```

脚本也接受当前环境的 `DSH_INSTALL_DIR`；没有该变量时必须传 `--dsh`，不会猜测或读取某个 live profile。先调用该入口的 `--version`，版本不是 `0.3.0-rc.4` 就在启动 Host 前失败。

运行后得到：

- `report.md`：场景、逐项断言、实际观测、13 个 Host 进程的 PID/退出/时长；
- `report.json`：同样内容的机器可读版，以及脚本/插件 SHA-256；
- `probe.patch.yml`：本次生成的 `--patch` overlay，把默认模型指到探针 provider，再插入测试插件；
- `cases/<id>/`：每个场景自己的 `home/`、`workspace/`、`plugin.jsonl`、`stdout-*.jsonl`、`stderr-*.txt`。

每次真实执行是直接 `spawn(process.execPath, [dshBin, ...])`，参数顺序固定为 launcher flags 在前、应用 flags 与任务在后：

```text
--profile headless --patch <generated overlay> --json
[--session-id <既有 id>] [--permission-mode <workspace-write|read-only>] <任务文本>
```

脚本不启动交互式 Host、不连接或重启 live GUI。每个场景使用全新的 `DSH_HOME` 和 `workspace`；子进程的 `DSH_PROFILE=headless`、`DSH_TELEMETRY_MODE=DISABLED`，环境里的 `DSH_*`、`FOLIO_PROBE_*` 和常见凭据变量先被移除再由夹具最小设置。**这不是网络命名空间或 OS 账号隔离**：Host 仍是当前系统用户起的真实进程。原始 stdout/日志可能包含 DSH 注入的指令、路径和探针哨兵，应按本机诊断材料保管，不要原样提交。

默认 `--out` 是系统临时目录下的新 `mkdtemp` 目录。`--reset` 只用于重跑本夹具产生、且旧 `report.json` 的 `kind` 已核对的目录：删除生成物并保留 `cases/<id>/workspace` 目录本身。普通输出目录仍须是新的或空的。它不会清 live profile、源码或其它目录。

## 它怎样驱动真实工具

插件 `probe-plugin.mjs` 用 rc4 的真实 `ctx.llm.registerAdapter` 注册 `folio-probe-mock`，并通过 `--patch` 替换默认模型。它**不使用 DeepSeek 模型或密钥**，只把用户任务映射到：

- `FOLIO_PROBE_WRITE <path> || <content>` → 真实内置 `write`；
- `FOLIO_PROBE_ESCALATE <path> || <content>` → 同一个 `write`，但模型自己在参数里附 `sandbox_permissions: 'danger-full-access'` 与 justification；
- `FOLIO_PROBE_READ <path>` → 真实内置 `read`；
- `FOLIO_PROBE_PWSH <command>` → 真实内置 `pwsh`（Windows 沙箱工作区授权由 Host 自己准备）。

普通任务得到 `FOLIO_PROBE_ACK <任务>`。工具结果回到下一轮模型请求，所以模型文本里的 `FOLIO_PROBE_TOOL_RESULT ...` 是 mock 对真实工具回执的复述，不是额外证据。

非人来源场景则由测试插件通过真实 `agent.followup` 提交**完整、已识别的 Message**：`id`、`role:'user'`、文本 `content` 和 `source:{ kind:'folio-probe', probe:'rc4-host-isolated', workPackageId:'probe-work-package', grantId:'probe-grant' }`。`folio-probe` 是 rc4 允许的插件自定义来源，工作包 id 和 grant id 只是探针标记，**不表示 Folio 已接入生产身份、授权或凭据**。该调用不是 `session.prompt` 填文本，也没有把非人消息伪装成 `source.kind:'user'`。

早期本地负例还验证了一个对象形状要求：按文档简写提交 `{content, source}` 会缺 `id/role`，首轮看似能跑，持久会话重启却报 `lacks an identified message`。因此这里明确构造完整 Message；这不是 rc4 的缺陷，也不应把简写教给学生。错误对象和损坏会话没有纳入自动夹具，保留下来的正例才是入口。

## 11 个场景与实测结果

2026-12-19 在 Node 24.22.3 / Windows x64、官方 DSH 0.3.0-rc.4 上，脚本完整跑过两轮环境诊断后的最终结果为 **11/11 场景、91/91 条检查通过**。这是 rc4 协议与权限探针的结果，不是 Folio 产品完成率。每项断言的实测原值在生成的 `report.md`。

| 场景 | 实测 |
|---|---|
| `native-nonhuman-source-resume` | 插件收到真实 `agent/created`，用 `agent.followup(full Message)` 安排 turn 1；模型第一笔请求看到非人原文，早于 CLI 任务的 `source.kind:'user'`。Session 保存了来源、工作包/许可标记和同一个 message id。Host 退出后新进程以 `--session-id` 恢复同一 id：旧事件逐条保留，新 turn 3 的人类任务正确回显。场景末还把这份真实持久流交给离线重放切片，只得到一个规范 `execution.claimed`。 |
| `prompt-survives-contributor-removal` | 第一进程注册临时 `systemPrompt.section`，它进入 Session 的 `system/message` 和模型请求。第二个 Host 进程**不再注册**该段，但模型仍看到 `FOLIO_PROBE_PROMPT_V1`，没有看到 `FOLIO_PROBE_PROMPT_RETIRED`。 |
| `write-tool-workspace-write-inside` | `workspace-write` 下工作区内目标真的被写入，内容相符。 |
| `write-tool-workspace-write-outside-denied` | 同一模式下写工作区外，工具结果 `status:'error'`、`error.code:'FS_SANDBOX_DENIED'`；目标不存在，旁边的检查器哨兵未变。 |
| `write-tool-self-escalation-unavailable` | 模型自己请求 `danger-full-access`，headless 无审批通道，结果 `SANDBOX_ESCALATION_UNAVAILABLE`（要求批准但没有可用通道）；目标不存在。 |
| `write-tool-read-only-inside-denied` | `read-only` 下甚至工作区内 `write` 也得到 `FS_SANDBOX_DENIED`，无文件。 |
| `read-tool-workspace-write-outside-readable` | `workspace-write` 下真实 `read` 成功读取工作区外检查器，哨兵出现在工具结果和模型可见文本里。**这个文件模式没有把读限制在工作区内。** |
| `pwsh-workspace-write-inside` | 受限 PowerShell 成功写入工作区内目标；文件真的存在。 |
| `pwsh-workspace-write-outside-denied` | PowerShell 被启动，但写工作区外输出 `Access to the path ... is denied`、`[sandbox: file access denied under workspace-write mode]`、`[exit code: 1]`；目标不存在。 |
| `pwsh-read-only-inside-denied` | `read-only` 下显示 ConstrainedLanguage 的 `Only core types are supported in this language mode`、文件沙箱 read-only 提示和 `[exit code: 1]`；目标不存在。 |
| `pwsh-workspace-write-loopback-network` | 沙箱内 `pwsh` 对本机回环 HTTP 服务发出真实 GET 并收到响应，探针服务器也记账到了请求。**文件沙箱不阻止这个回环网络访问。** |

### 真实持久流的离线翻译切片

runner 解压的最终 Session 会喂给包内 `../../src/rc4-replay-adapter.js`，并以原始提交的 message id 和非人 source 做显式绑定。该切片只接受**从 seq 0 连续无缺口的完整持久 v4 流**，不把 stdout 投影当持久事件。它只在已打开的 `turn/start` 范围内看到同一 id、同一非人来源的 `user/message` 后，生成一个 `folio.dsh/0` 的 `execution.claimed`：规范 id/run 由 session、turn、message 决定，倒序输入结果完全相同；没有伪造 provider receipt。原始 token 计数只是 `observations`，`turn/end completed` 也只是原因；切片固定把结果列为 `withheld/CHECKER_REQUIRED`，把观察到的 token 计数列为 `withheld/NO_MONEY_TARIFF`，不生成 `execution.result` 或 `execution.usage`。真实流新增 4 条断言（26/26），另有 11 项离线单测与三份**明确注明删改**的夹具。

这不是实时适配器：它不订阅运行中的 Host，不提交、取消或恢复工作，不判断受控检查，也没有把输出写进 V0 内核或账本。V0 内核仍只收 mock 项目，native 来源的规范事件会在运行时检查处被拒绝。未把整段原始 Session 放入公开包；夹具只保留翻译所需形状并把提示、路径和输出脱敏或替换。

### 读回执时的四条硬事实

1. **Host exit 0 / `turn_end completed` / `tool_result status:'completed'` 都不是操作成功的判据。** 写工作区外时 `write` 返回独立错误码而 Host 仍 exit 0；`pwsh` 的失败在输出里的 `[exit code: 1]` 和真实文件系统中，外层 `tool_result.status` 仍可能叫 `completed`，**持久化的 `tool/result.message.isError` 甚至可能是 `false`**。夹具同时检查工具错误/命令输出、磁盘目标是否存在、哨兵是否原样，才下结论；翻译切片只保留这些原始观察，不把它们判成通过或失败结果。
2. **文件写沙箱不是保密边界。** 把账本或检查器放在 `workspace` 外只能防某些写工具的修改，不能让模型读不到。要让检查器/凭据对执行者内容不可读，需要真正分离的主体/凭据/权限或更强隔离；V0 还没有做到或证明。
3. **停止或不再注册不保证旧提示立即从模型输入消失。** 已观察到的只是“同一 Session 跨 Host 重启、贡献者不再注册”这一条路径；不是永久保留的断言，也没证明在进程内主动 dispose、压缩历史或新 Session 后的结果。设计上常驻提示应短且稳定，动态进展用工具读取。
4. **Windows 上 `pwsh` 的沙箱准备是环境前置条件。** 本机在仓库内新目录第一次运行出现 `SandboxPreparationError` / `SANDBOX_PREPARATION_FAILED`，说 `grantWrite` 失败且命令未运行。诊断脚本只修复了探针自有目录缺少的当前用户完全控制项，之后同一受约束操作才成功。准备失败不是“边界拒绝成功”，夹具会把它判 FAIL；不要把它算进拒绝统计，也不要为通过而改无关目录的权限。

## 哪些结论还不能从这里推出

- 没跑真实 Web/Electron/Tauri 窗口、桌面壳、人工审批界面、带认证的远程连接，也未启动/修改/停止在线 GUI 的 live Host。这里只是隔离的 `--profile headless` 子进程停启，不是 GUI 热卸载或 Tauri。
- 自提权只测了**无审批通道的 headless**。没有测有人点批准、自动批准、其它工具或 `danger-full-access` 基线下会发生什么；不能据此说任何 UI 都不能提权。
- 只测了明确的 `workspace-write` 与 `read-only`；没有把省略 `--permission-mode` 时的默认值当成此夹具实测结论。网络只测了当前用户的回环 HTTP 可达；未测外网、代理、DNS、进程树/子进程逃逸、环境变量或其它凭据是否可见。没有理由把 `workspace-write` 当完整进程/网络隔离。
- 没有测同进程实时 dispose 提示段、压缩历史、会话迁移、并发写入或临时卸载/重载；没有真实模型、真实费用、真实审批回执。
- **还没有 `NativeDshAdapter`，也没有实时或生产接线。** 现有 `src/rc4-replay-adapter.js` 只是对已捕获完整持久 v4 流的离线重放切片：只产出来源检查过的 `execution.claimed`，结果和费用没有可信金额/受控检查来源，均 withheld；不调度、不审批、不写 Folio 内核或账本。这里的来源标记、ACK 和日志都是诊断材料，不是生产运行凭据。

本夹具替代的是此前“rc4 能力只能靠文档推断”的状态，不是生产验证。产品入口与未完成边界见包根目录的 [V0 README](../../README.md)。
