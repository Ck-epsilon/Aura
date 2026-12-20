# Folio inquiry 的决定时漂移闸门：不让人在已改变的材料上静默作决定

> 2026-12-20。范围仅是本地工程实现、假传输自动测试与临时 SQLite 上的 CLI 验证；不是新一次官方 DSH 轮次、独立验收或用户团队成效。
> 本轮没有启动官方 DSH 会话，没有调用官方 CLI 或 judge，没有联网，也没有改动官方已有登记、第四轮、v2/blind-v2、旧审计、旧报告或旧的官方证据。

## 1. 已能看出的漂移，原先挡不住新的决定

Folio 已经为 inquiry 的规范化报告、报告登记的支撑文件和受管输入快照登记 SHA-256 与字节数。`inquiry show` 或 `inquiryArtifacts` / `inquirySources` 会重算当前文件并显示 `unchanged`、`changed` 或 `missing_or_unreadable`；运行器在角色返回或显式 retry/recover 前也检查过部分登记字节。

但人的决定入口 `recordInquiryDecision` / `inquiry judge` 原先不检查这些当前观察。综合报告形成后，即使规范化报告、支撑文件或本轮受管来源快照已经被改写、删除或不可读，调用者仍可静默记录 `accept`、`continue`、`stop` 或 `reject`。决定事件也不保留“作决定时已有漂移”这一事实，之后从账本无法区分操作员是知情还是没看见。人的决定可能因此建立在一份当前已不匹配登记摘要的材料上。

本轮补的是**决定写入前的本地字节比较与显式承认记录**，不是新的调查轮次，也不是自动复算、证据真实性判断或依赖失效传播。

## 2. 入口、检查范围与默认拒绝

原入口保留，只增加一个默认关闭的显式承认开关：

```powershell
node aura-folio\folio\bin\folio.mjs inquiry judge <missionId> --home <隔离home> `
  --outcome continue|accept|stop|reject [--option <综合选项序号>] [--rationale <理由>] `
  [--acknowledge-drift] [--json]
```

程序调用是 `recordInquiryDecision(missionId, { ..., acknowledgeDrift: true })`；省略时为 `false`，非布尔值按 `INVALID_ARGUMENT` 拒绝。

1. **检查所选周期当前任务的登记产物。** 重算该 `cycleId` 中未被替代、且有 `report` 的任务所登记的规范化报告 artifact，以及其 `supportingFiles` 中每份已登记支撑文件的当前 SHA-256 与字节数。执行者工作包与核验者都可以登记支撑文件，二者都在这一个 `supportingFiles` 列表里，不做角色区别。和登记值相同才是 `unchanged`；不同是 `changed`；读不到或不存在是 `missing_or_unreadable`。
2. **同时检查该周期的受管来源快照。** 重算这一周期登记的全部 `snapshot` 当前摘要与字节数，只比较复制到 Folio 受管目录的固定副本，不比较用户原始路径。原路径之后改变不进入本轮决定闸门。
3. **只针对正在决定的那一轮当前记录。** 同一 mission 先前已决定周期的漂移仍然展示在 `inquiryArtifacts` / `inquirySources` 中，但不阻挡新一轮的决定；被替代的旧尝试不属于当前任务，也不参加这次闸门。其它 mission、总体层 `mission` 证据、未登记文件或外部来源都不是此次比较对象。已经写入的决定不被追溯改写，也没有被重新打开。
4. **所有决定结果都经过同一闸门。** 在原有周期存在、尚未决定、综合已形成、选项有效与继续方向等检查之后，账本在追加事件前计算漂移。只要有任一项不是 `unchanged` 且没有显式承认，就不追加任何事件，抛出 `INQUIRY_DRIFT_ACK_REQUIRED`；错误的 `details.drift` 带逐项观察。已有无效输入仍按原错误码优先拒绝，决定失败不会改变原状态、事件数或哈希链头。
5. **恢复精确字节后可走普通路径。** 操作员可先用 `inquiry show` 看见哪份文件已改变、缺失或不可读，恢复原始登记内容并重跑 `inquiry judge`，不需要承认开关。恢复后摘要与字节数必须都吻合，才回到普通成功路径；恢复不是自动动作，Folio 不提供备份恢复或内容修复。

## 3. 显式承认记下什么，事务保证什么

若操作员已经看到漂移，仍可带 `--acknowledge-drift` 记录自己的决定。此时不把文件当作未变，也不修复任何文件；决定照原有结果语义写入，同一个 `inquiry/decision-recorded` 事件增加 `acknowledgedDrift` 数组，保存入账前的逐项观察：

- 登记产物项包含 `kind: "inquiry-artifact"`、`taskId`、`taskKind`、`role`（`materialized-report` 或 `supporting-file`）、`path`、`status`、登记时的 `recordedSha256` / `recordedBytes`，以及当时可读时的 `currentSha256` / `currentBytes`。
- 受管来源项包含 `kind: "inquiry-source"`、`sourceId`、`name`、`original`、`snapshot`、`status`、登记的 `recordedSha256` / `recordedBytes`，以及当时可读时的当前摘要与字节数。
- 缺失或不可读的项把当前摘要与字节数记为 `null`，并保留本地读取错误文本。没有漂移时 `acknowledgedDrift` 是空数组；带承认开关但全部未变也一样。决定仍保留原 `actor`、`evidenceCutoffSeq`、`evidenceHeadHash` 等字段与原有本机记录语义。

文件和摘要重算发生在记录决定的同一个同步 SQLite 事务之内：先由已有账本状态确认决定有效，再读文件、比较、必要时检查承认，最后才追加事件。任何拒绝都发生在追加前，因而不留下“有一半决定事件”或新状态；事件追加及哈希链仍由原账本事务负责。这里的原子性只覆盖本地账本记录，不把文件系统变成事务资源，也不是锁。

若没有显式承认而决定被拒，旧决定没有写入；若带承认写入，决定只证明操作员在此刻作出了知情记录，不证明其判断正确、证据可用或后续变化会通知任何人。

## 4. 人和机器从哪里看见

- `inquiry judge --json` 或账本的 `cycle.decision` 直接给出决定及其 `acknowledgedDrift`。非 JSON 成功输出在存在漂移时另打一条注意，说明已显式确认的数量与“不表示这些内容仍可用”。
- `inquiry show` 的人读输出现在也逐项列出任务登记的规范化报告和支撑文件的路径与未变／已改变／缺失或不可读状态；之前只有受管来源快照有这种状态行。决定带承认时，还列出决定时确认的每一项路径或快照、状态和数量，并说明那只是当时观察。JSON 的完整当前观察仍包含摘要、字节数和错误文本。
- `--acknowledge-drift` 是 `inquiry judge` 的动作专属布尔选项。只有该入口可以解析它；`show`、`inquiry show`、`inquiry run`、`inquiry retry`、`inquiry recover` 等仍报 `unknown option --acknowledge-drift`，不会静默忽略。它也不绕过既有尚未决定、综合已形成、选项与继续方向检查。

## 5. 自动测试和实际入口验证了什么

测试在 `aura-folio/folio` 内用 Node.js 24.22.3 运行。除临时 SQLite 账本、临时文件系统、注入假传输和真实本地 CLI 进程外，没有启动真实官方 SDK 或模型。最终源码状态下：

- `node --test test/meta.test.mjs`：**38 项通过、0 失败**（原有 35 项加新增 3 项）。
- `node --test test/*.test.mjs`：**82 项通过、0 失败**。
- `node bin/folio.mjs --help` 与 `node bin/folio.mjs inquiry judge --help`：均退出 0，列出新开关与检查边界；扩充后的既有 `mission-cli` 入口回归用例 3 项通过。
- 另直接调用最终本地 CLI：`show`、`list`、`mission show`、`inquiry show`、`inquiry run`、`inquiry retry`、`inquiry recover` 带 `--acknowledge-drift` 的七种不相关调用均退出 1 并报 `unknown option --acknowledge-drift`；`inquiry judge --acknowledge-drift` 缺少 missionId 时退出 1，但报的是该动作自己的 `inquiry judge needs a missionId`，不是未知选项。这里只验证真实入口的解析边界，没有调用真实模型或官方 judge。

新增三组 inquiry 用例的实际断言：

1. **四种结果都被闸门挡住，无承认就不写入；恢复后可正常决定。** 夹具先完成一个带受管来源的四角色 inquiry，共五条当前登记产物观察。改写核验支撑文件后，`accept`、`stop`、`reject`、带合法方向和理由的 `continue` 四次调用都抛 `INQUIRY_DRIFT_ACK_REQUIRED`，并带同一支撑文件的 `changed` 观察、登记摘要与当前摘要；事件数、哈希链头、`awaiting_human` 和 `decision: null` 全部未变。再删除一份生产者规范化报告，错误 `details.drift` 有两项：支撑文件 `changed`，报告 `missing_or_unreadable`、登记摘要仍在而当前摘要与字节为 `null`；仍无新事件。逐字写回原支撑文件和原报告后，不带承认的普通 `accept` 成功，`acknowledgedDrift` 为空，重新观察全部当前产物和来源均为 `unchanged`，哈希链完整。
2. **真实本地 CLI 的拒绝与承认、逐项快照、持久化和展示。** 同一夹具上改写支撑文件、删除生产者规范化报告、改写受管来源快照，共三项漂移。先由真实本地 CLI 进程运行 `inquiry judge ... --outcome accept --json`（无承认）：退出 1，错误码是 `INQUIRY_DRIFT_ACK_REQUIRED`，重新打开账本仍无决定且事件数未变。随后加 `--acknowledge-drift --json`：退出 0，决定记录三项观察，分别是 `changed` 的核验支撑文件（登记与实际当前摘要、字节数）、`missing_or_unreadable` 的生产者报告（登记摘要、当前空值与错误文本）、`changed` 的受管来源快照（来源 id、原名、原路径、快照路径及登记／当前摘要）。重开 SQLite 后决定仍是 `decided`、哈希链完整、事件只多一条；被承认的文件仍是改写后的字节、被删除的报告仍不存在、来源仍是 `changed`。再运行真实 `inquiry show` 人读输出，能看见决定理由、三项承认清单、登记产物缺失或不可读及来源改变。这里成功写入发生在临时 SQLite 和夹具报告上，不代表任何真实官方轮次。
3. **旧轮漂移可见但不混入当前轮决定。** 夹具完成第一轮，人不带承认记录合法 `continue`；随后改写第一轮生产者报告，再显式开启并完成第二轮。此时 `inquiryArtifacts` 仍显示第一轮报告 `changed`、第一轮决定保持 `continue`；第二轮无人为改写，不带承认记录第二轮 `accept` 成功且 `acknowledgedDrift` 为空。旧周期范围由该用例覆盖；被替代任务的排除是当前公开状态机下不可达的防御性筛选（retry/recover 只替代未完成任务，报告入账又拒绝对被替代任务写入），本用例没有构造“被替代且有报告”的任务，不把它说成已获独立测试。

原有 35 项 inquiry 用例继续通过，覆盖正常四角色、续轮、核验成果、来源登记、显式 retry 与 recover。扩充的既有 `mission-cli` 入口回归共 девять个不相关调用（其中五个针对新选项）均按预期报未知选项；新选项放在 `inquiry judge` 位置时越过选项作用域守卫，正常到达该动作自己的缺 missionId 错误，而不是被当作未知选项。**新增成功承认与决定落账只由假传输运行器、临时 SQLite 和本地 CLI 夹具验证；没有真实官方 `inquiry judge`、官方 CLI 或真实模型使用该路径的证据。**

实现主要在 `src/control.js`（抽取 inquiry 观察、事务内决定前检查、`acknowledgedDrift` 入账）、`src/meta-cli.js`（人读状态、决定警告与参数传递）、`src/cli.js`（帮助、布尔选项及 judge 专属作用域）；`test/meta.test.mjs` 加三组，`test/mission-cli.test.mjs` 扩充原入口回归，README 与总体工作法同步说明。

## 6. 这还不能说明什么

- **只是决定时刻的本地观察，不是锁或持续有效性。** 摘要在事务内、追加前读取并比较，文件却不属于 SQLite 事务。读取后、提交前或决定后它都可能再改变；并发写、原子替换与部分读取也没有被冻结或串行化。这个路径不阻止任何外部写盘，不保持“以后也不会漂移”，不自动撤销已写决定，也不得把无漂移视为内容稳定、正确或值得接受的证明。
- **只比较已登记的当前周期字节。** Folio 不读内容真伪、不验证生产者方法与推导、不执行核验脚本、不比较输出覆盖或复算主张；无法知道角色是否实际读了某文件、是否使用它、是否引用它，也无法知道被改的是否是语义上关键的部分或会影响哪些下游结论。它没有依赖图、失效标记传播、证据分级、内容隔离、自动备份、自动恢复或自动重新核验。未登记文件、外部数据库、网络来源、缓存、工具状态以及用户原路径都不在闸门内。
- **显式承认不是认证，更不是判断正确。** `--acknowledge-drift` 允许操作员把已知漂移连同自己的决定写入本机账本，仍保留 `actor.authentication: "none"` 的记录口径；Folio 不会问“你为什么仍接受”或要求理由。把承认写进决定，不排除官方工具回执、历史报告、旧验收或过时材料继续被引用；不重置、替代或被冒充为独立核验、新数据、新的官方轮次或人的真实授权。带承认的 `continue` 仍是继续，原有状态机与续轮行为未改变；一个接受决定也不会变成带保留条件的科学结论。
- **测试有限，整体目标更远。** 只在本地临时目录、假传输、真实 SQLite 与真实本地 CLI 进程上验证；没有并发改文件、权限竞态、断电、多操作员、真实官方 judge 或用户团队数据实测。此前公开数据的有限结果、规格重实现暴露的问题、v2/blind-v2 与旧审计均未被重评。自动取得授权数据、证明角色实际使用、从原始数据复算、依赖失效传播和证据分级仍是缺口，不能把本轮窄闸门称为它们已完成。

因此本轮能支持的说法只有：**Folio 现在会在记录 inquiry 人的决定前，按登记摘要重算所选周期当前任务报告、支撑文件和受管来源；不一致时默认不写入，或在操作员明确知情确认后把逐项漂移与该决定一起记入本机账本。** 它是一个可复读的决定时工程守卫，不是真实官方使用、证据真实性或总体成效的证明。
