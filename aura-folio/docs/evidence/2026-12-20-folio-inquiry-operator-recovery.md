# Folio inquiry 的显式人工声明接管：释放未完成尝试，不伪装旧运行已失败

> 2026-12-20。范围仅是本地工程实现与假传输自动测试，不是新一次官方 DSH 轮次、独立验收或用户团队成效。
> 本轮没有启动官方 DSH 会话，没有调用官方 CLI 或 judge，没有联网，也没有改动官方已有登记、第四轮、v2/blind-v2、旧审计、旧报告或旧的官方证据。
> 入口名是 `inquiry recover`，但 Folio 不能确认旧进程或会话是否已停；这里的 recover 指**操作员明确声明并释放一个未完成尝试**，不是自动崩溃恢复。

## 1. 补的是哪一小段

第 9 轮的显式 `inquiry retry` 只处理最新、未决定且恰有一个当前失败的 `blocked` 周期。如果运行器在角色只被计划、运行已附着而未到终态，或官方已返回而报告尚未记下的时候消失，账本会如实留下 `planned`、`running` 或 `awaiting_report`。这些都不是 `blocked`：旧运行没有被改写成失败，`retry` 也拒绝接管。周期因此可能一直停在不能继续、又不能明确重试的状态。

本轮新增**必须由操作员指明尝试并陈述理由**的 `inquiry recover`。它不猜测崩溃在哪里，不通过扫描进程或官方会话决定谁还活着，而是让操作员对一个当前唯一的未完成尝试作出声明：旧执行不会再使用这个周期，请在同一轮内把它释放为被新尝试替代。Folio 保留旧任务和旧运行的真实记录，只追加替代任务及一个刚预留的新运行。若旧执行其实仍在工作，两边可能重叠并重复消耗工作；这不是 Folio 能认证或排除的事。

这也不是把 `blocked` 改走另一入口：有明确当前失败仍用 `retry`；未完成尝试才用 `recover`；人的决定、已完成综合及旧无字段周期都不在本次范围。

## 2. 调用、理由与哪些尝试能被释放

入口仍是现有 CLI，没有新增服务或界面：

```powershell
node aura-folio\folio\bin\folio.mjs inquiry recover <missionId> --home <隔离home> `
  --task <未完成taskId> --reason "<操作员声明>" `
  [--run <该任务已附着的runId>] [--cycle <周期id>] [--timeout-ms <毫秒>] [--json]
```

通常先从 `inquiry show <missionId> --json` 读取当前周期的 taskId、状态、runId 与运行器给它的会话说明。`--task` 与 `--reason` 必填；理由去除首尾空白后保存，最长 4000 字符，不认证说话者身份，也不核验其真假。

1. **只认最新、未决定、仍有未完成阶段的周期。** 省略 `--cycle` 取最新；给旧周期也被拒。已决定周期不能接管，综合已形成、周期为 `awaiting_human` 时也不接受。可接管周期的投影须为 `framing`、`frame_recorded`、`working` 或 `integrating`，且目标存在、尚未被替代、状态属于 `planned`、`running` 或 `awaiting_report`。它还必须恰是当前**唯一**未完成的任务；歧义状态报 `INQUIRY_RECOVERY_UNSUPPORTED`，不替操作员猜该释放谁。`blocked` 走既有 retry，不由此入口吞掉失败。
2. **需要旧 run 时必须精确匹配。** `planned` 没有已附着运行，必须省略 `--run`；误传报 `INQUIRY_RECOVERY_RUN_MISMATCH`。`running` 与 `awaiting_report` 必须传该任务当前的 `--run`：漏传是 `INQUIRY_RECOVERY_RUN_REQUIRED`，传别的运行是 `INQUIRY_RECOVERY_RUN_MISMATCH`。`running` 包含运行记录仍为 `prepared`、`started` 或 `enqueued` 等非终态，不是只看进程是否还能响应。`awaiting_report` 表示运行记录已返回但报告尚未入账，旧运行不会被假装成失败。
3. **不把参数当作新方向或新输入。** 只接受 home、cycle、task、run、reason、timeout-ms 与 json。CLI 对多余选项、缺 task/reason、错位置参数及非正超时直接拒绝，不进入运行器。运行时沿用本轮持久化的原始目的、标题、预算、次序、受管来源与已有报告，不接受新来源、新工作包、新方向、结果或预算。旧周期若没有持久化可核验的 `maxInquiries` 或任务次序，报 `INQUIRY_RECOVERY_UNSUPPORTED`，不猜测预算。
4. **改动来源或复用材料，先拒绝再取得尝试。** 取得新尝试前，运行器重算本轮全部受管来源，缺失或摘要不符报 `SOURCE_SNAPSHOT_CHANGED`；重算未被替代且已有报告的任务所登记的规范化报告和支撑文件，缺失或不符报 `INQUIRY_RECOVERY_ARTIFACT_CHANGED`。被替代旧任务的报告不当作仍需复用的当前材料。拒绝时不写新任务、不启动提示；把字节逐字恢复后可以再显式调用。这只是当时的本地摘要检查，不是文件锁，也不证明内容真实或角色实际读过。

## 3. 释放、新任务与新运行怎样一起入账

运行器在实际到达目标角色时，先让 Folio 自己的运行表预留一个新的 `prepared` 运行；此时尚未启动官方子进程或发送角色提示。随后账本在同一个 SQLite 事务里重投影，再检查周期与目标状态、唯一未完成性、旧 run 精确匹配、旧配置字段，以及新 run 确属本 mission、仍为 `prepared` 且尚未附着任何 inquiry 任务。

全部通过后，同一事务依次追加：

- `inquiry/task-planned`：新 `taskId`，`attempt = 旧 attempt + 1`，`recoveryOfTaskId = 旧 taskId`，`recoveredFromRunId = 旧 runId`（若旧状态是 planned 则为 `null`），以及操作员的 `recoveryReason`。角色、标题、问题、工作包键、交付物、定量标记、依赖与次序来自旧任务；新任务没有 `retryOfTaskId`。
- `inquiry/run-attached`：把这条新任务附着到刚预留的新 run。

任一检查失败，两条事件都不追加；已预留但未取得任务的运行由运行器按原失败路径收束，旧任务仍是原状态。新运行与旧 run 是两个不同的身份，恢复不复用旧会话、旧运行或旧最终文本。附着之后、取得官方终态之前，新 run 的非终态只把新任务投影为 `running`，不会再误判为 `blocked`。

投影仍以运行记录和已记下的事件为准。旧任务的原状态、原 run、原报告或拒绝原因不删除、不改写为失败，只增加 `supersededByTaskId` 与 `supersededAt`，表示它由新尝试替代。当前周期状态只看未被替代的尝试。`inquiry show` 会显示新任务的尝试编号及“人工声明接管”的旧 taskId、旧 runId 和理由，也保留旧任务并标出已被替代。取走目标后重复或迟到地再接管它会报 `INQUIRY_TASK_SUPERSEDED`；旧尝试不能接受迟到的报告或失败写入。

这里的“原子”只覆盖本地账本事件和已存在的 Folio 运行记录，不覆盖官方会话启动、模型调用、工具写盘或整个进程生命周期。

## 4. 一次显式接管怎样继续同一轮

入口带 `recoveryOfTaskId` 进入原有 `executeInquiryWork`，等流程走到该角色时才取得新尝试并清掉待处理标记；若持久状态已变化，使要做的角色与释放目标不符，则报 `INQUIRY_RECOVERY_MISMATCH`，不把接管误用到别的角色。取得之后的新任务仍走正常的官方会话、工具回执、报告契约、产物登记与综合校验，不绕过任何失败码。

- **只计划过、尚无运行的总体定性、执行、核验或综合任务**可用 `--task` 释放。新尝试 `attempt` 递增；新框架若成功，继续原预算内尚未完成的执行、核验和综合。其他已完成报告复用，不重新派发已报告的工作包。
- **已附着的操作员工作包或核验运行**须用 `--run` 匹配。旧 run 保留原非终态或已返回记录，新运行走自己的身份。已完成的框架、生产报告或其他已报告角色仍按原记录复用。
- **核验角色的目录按尝试号隔离。** 核验目录规则是首次 `verification/<cycleId>/<key>/`，第 n 次（n > 1）`verification/<cycleId>/<key>/attempt-n/`。若目标本身是 `inquiry retry` 留下的第 2 次未完成核验，接管得到的是第 3 次，提示与新报告只能登记 `attempt-3/` 内的新文件。旧失败和第 1 次遗留文件既不清理，也不冒充新证据。
- **成功后仍回到同一个周期、同一 ordinal、`awaiting_human`、`decision: null`。** 不新增 `inquiry/cycle-opened` 或 `inquiry/decision-recorded`，不把接管当作人的继续方向、接受或独立核验。要记录人的决定仍须另行执行原有 `inquiry judge`；要开下一轮仍须另有人定方向与显式命令。

取消与失败边界也保留：在预留前已取消的调用报 `ABORTED_BEFORE_RUN`，不写新尝试、不替代旧任务，旧未完成状态不变；之后可另行显式调用。若新任务与新 run 已入账，随后进度回调抛错，该新 run 会由运行器收束为未启动失败，新任务投影为 `run_not_returned`、周期为 `blocked`。此时旧目标已被替代；操作员若要继续，须另行用普通 `retry` 对当前失败的新尝试取得下一 attempt（实测为第 4 次），不能声称第一次接管已成功。它证明受控的回调失败能收束，不证明硬杀整个进程也能自动收束。

## 5. 自动测试与真实入口实际验证了什么

测试在 `aura-folio/folio` 内用 Node.js 24.22.3 运行。没有启动真实官方 SDK 或模型；可注入假传输、真实本地 SQLite 账本、真实运行器与临时文件系统验证事件、投影、提示和文件响应。部分中止状态由夹具在 `planned` 回调中断、低层账本附着后受控地改变 run 状态来构造，代表已持久化的崩溃边界，不是实际断电或硬杀进程。

本轮最终源码状态下：

- `node --test test/meta.test.mjs`：**35 项通过、0 失败**（原有 27 项加新增 8 项）。
- `node --test test/*.test.mjs`：**79 项通过、0 失败**。

新增八项的实际断言：

1. **计划后被留下的执行任务可释放，并保留原状态。** 夹具在总体定性已报告、执行任务刚被计划时抛错，留下唯一 `planned` 且无 run 的执行任务。错 task、错 run、空理由均拒绝且事件与提示数不变。显式接管保存去除首尾空白后的理由，旧执行任务仍为 `planned`、报告仍空，只多出被替代引用；新任务为第 2 次尝试，带 `recoveryOfTaskId`、`recoveryReason`、`recoveredFromRunId: null`，没有重试字段，新 runId 非旧。随后只新增执行、核验、综合三次假传输提示，总体定性不重跑，最终仍只有一轮、无人的决定。对已到 `awaiting_human` 的周期再次接管被拒且不新增提示。
2. **已附着的未完成 run 必须精确指名，接管与新 run 原子提交。** 对真实被拒后留下的 blocked 执行失败，用低层账本附着一个新的 `prepared` retry run，得到当前唯一 `running` 的第 2 次尝试。漏 run、错 run、已替代的旧失败目标都被拒；直接向账本提交不存在的 run 报 `RUN_NOT_IN_MISSION`，提交非 `prepared` 的旧 run 报 `INQUIRY_RECOVERY_RUN_NOT_RESERVED`，事件数均不变。显式接管后，原第 1 次失败和第 2 次已附着任务都保留并各有替代引用，旧 run 仍为 `prepared` 而非被写成失败；新任务是第 3 次，带接管自第 2 次、旧 runId 与理由。仅新增执行、核验、综合三次提示，完成同一周期，哈希链完整。
3. **已被 retry 过的未完成核验得到新的 attempt-3 目录。** 夹具先让首次核验写文件后以官方非完成终态中止，再低层附着第 2 次 retry 核验使其停在 `prepared`。显式接管后，第 1 次失败、第 2 次仍 `running` 且被替代，新核验是第 3 次并报告 `recoveryOfTaskId`。提示明确带 `verification/<cycleId>/<key>/attempt-3/`，登记的支撑文件真实存在且属于该目录；旧目录遗留文件摘要未被改写或登记。已报告执行者的 taskId 与报告 artifact 原样复用，没有新执行提示；只新增核验与综合两次假传输提示。
4. **已返回而报告未入账也可接管，started/enqueued 仍是 running。** 在不启动官方运行的前提下，为刚计划的任务附着预留 run，受控经过 `prepared → started → enqueued → returned`：前三个非终态读到 `running`，最后无报告读到 `awaiting_report`，周期仍 `working`。漏 run 或错 run 在写事件前拒绝。显式接管保存旧任务为 `awaiting_report` 并标被替代，旧 run 仍为 `returned`，新任务第 2 次成功报告后只补执行、核验、综合，仍停在 `decision: null`。
5. **预留前已取消，不消耗尝试。** 对由夹具抛错留下的 `planned` 目标传已 abort 的 signal，入口报 `ABORTED_BEFORE_RUN`；事件数、任务数、提示数不变，目标仍 `planned` 且没有替代引用。随后另行显式调用成功得到第 2 次尝试并完成，证明取消未偷走唯一接管机会。
6. **入账后进度回调抛错，转成可被普通 retry 继续的明确失败。** 对低层附着为 `running` 的第 2 次 retry 执行任务发出显式接管，在 `recovery-claimed` 回调抛错。旧目标状态仍为 `running` 且被替代；新任务已是第 3 次，带操作员理由，投影 `run_not_returned`，其新 run 为 `failed_to_start`，周期 `blocked`，没有新角色提示。随后用普通显式 retry 为这个当前失败取得第 4 次并补完，最终仍无人的决定；这验证受控失败路径，不是硬杀恢复。
7. **来源或复用报告字节变动，在取得尝试前拒绝；恢复后可继续。** 带一个受管来源并留下 planned 执行任务的夹具中，修改受管快照字节后接管报 `SOURCE_SNAPSHOT_CHANGED`，事件数与提示数不变；恢复原字节并摘要吻合后再修改已报告框架的规范化报告 artifact，接管报 `INQUIRY_RECOVERY_ARTIFACT_CHANGED` 同样不入账；逐字恢复报告后显式接管成功，来源与所有登记产物重新为未变，只新增执行、核验、综合。
8. **歧义状态不猜目标，不先预留 run。** 在一个 planned 执行任务之外再由低层账本计划第二个当前未完成任务，直接账本与公开入口均报 `INQUIRY_RECOVERY_UNSUPPORTED`，事件数、运行数、提示数不变，也未代替操作员选择目标。这是对控制面可造成状态形状的守卫测试，不是多进程压力测试。

原有 27 项 inquiry 用例仍全部通过，包括正常四角色、续轮、核验成果、来源登记与第 9 轮 retry 路径。另从最终真实 CLI 入口跑过 `--help`：退出 0，列出 `inquiry recover`，并写明只重派一个未完成角色、理由随账本保存、不停止或探测旧运行器/官方会话、可能重叠且不是 lease、自动崩溃恢复或 exactly-once。实际执行八种拒绝调用（缺 task 与 reason、缺 reason、多余 `--goal`、多余 `--workspace`、非正 `--timeout-ms`、缺 missionId、与接管无关的 `inquiry show --task`、带任务参数的 `inquiry retry`），全部退出 1 并在加载 home 或启动运行前给出明确错误。新增一个 `mission-cli` 回归用例专门锁定：`--task`/`--reason` 只对 `inquiry recover` 及其显式白名单的 `inquiry retry` 入口可见，`show`、`list`、`mission show`、`inquiry run` 仍按旧行为报 `unknown option`，不会被静默忽略；全包因此比上一轮多一项入口用例。**成功接管与后续角色流程只由假传输运行器测试验证；没有使用真实 CLI 对真实官方运行时做一次成功接管，也没有真实官方 `inquiry recover` 证据。**

实现主要在 `src/control.js`（释放事务、旧状态保留与唯一未完成性守卫）、`src/meta.js`（接管关系的替代投影）、`src/meta-runner.js`（恢复入口、预留前来源与产物检查、运行器待处理接管、核验尝试目录和失败收束）、`src/meta-cli.js` 与 `src/cli.js`（入口、白名单、拒绝和帮助）、`src/index.js`（导出 `recoverInquiryCycle`）；`test/meta.test.mjs` 增加八组，README 与总体工作法同步说明。

## 6. 这还不能说明什么

- **没有真实官方使用或成效。** 尚无任何真实官方 inquiry 调用 `inquiry recover`；没有新模型报告、工具回执、独立核验、恢复成功率或用户团队结果。旧官方轮次、失败记录、规格重实现问题和所有历史判断保持原样。假传输只证明当前状态机如何响应。
- **理由只是操作员声明，不是 Folio 已核实的停跑证明。** 入口不发送中断、不杀进程、不关闭官方会话、不探测运行器心跳，也不读取 live Host 内部状态来判活。操作员必须自己确认旧执行不会再使用此周期；若它仍存活，官方模型或工具可能继续工作、产生费用或写工作区文件，与接管的新尝试重叠。Folio 自己的账本会拒绝把迟到写入归到已替代旧任务，但不提供跨系统 fencing token、lease、心跳、互斥锁或 exactly-once，更不能收回已发生的重复工作或副作用。
- **不是无人值守的崩溃恢复。** 每次释放都要操作员指出 task（有 run 时还须指出 run）、写理由并另发命令。若接管后的新尝试也卡住，可在投影中看到它的新 task/run，再由操作员确认后显式接管，但不会后台自动再发，也不会自动判定旧 `unknown`、补齐丢回执、恢复官方持久化会话、修改旧周期或迁移旧无字段账本。
- **只覆盖这一窄形状。** 需要最新、未决定、未完成、目标唯一未完成且属于 planned/running/awaiting_report。不接管 blocked（保持显式 retry）、已形成综合或已决定周期；也不覆盖“所有报告已记下，但下个角色尚未计划”的零未完成任务间隙。多工作包并发、进程或磁盘故障、同时多个未完成尝试都不在本切片支持范围，歧义状态会被拒绝而不是猜测。
- **前置检查不是锁，成功落账也不是结果正确。** 来源和报告字节摘要是取得尝试前的本地检查，之后仍可被其他进程改写；角色可能没有读取或使用它们。旧核验目录不会被清空，旧运行的非终态记录不会被改写，新尝试可能再次失败；工具活动不证明结论真实，综合文本不证明独立验证或可接受。
- **没有多进程压力或真实故障注入证据。** 自动测试在同一进程内用低层账本与受控状态转换构造持久边界；已 abort 的 signal、`recovery-claimed` 回调异常与下一次显式 retry 属确定性路径。真实硬杀、断电、操作系统崩溃、官方服务状态未知与多操作员同时操作都没有实测。旧数据、v2/blind-v2、授权团队数据与总体认识质量缺口均未因此补齐。

因此本轮能支持的说法只有：**对一个由本版账本记录、当前唯一未完成的 inquiry 尝试，Folio 现在允许操作员明确指认它、陈述理由，并在同一周期把旧尝试保留为被替代、为一新的角色尝试附着新运行；成功仍只停在人的判断前。** 这由本地假传输、SQLite 与真实 CLI 的拒绝路径支持，不是自动恢复、安全接管、真实官方重试或总体成效的证据。
