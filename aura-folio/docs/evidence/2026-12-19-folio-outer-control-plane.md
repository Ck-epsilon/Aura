# 2026-12-19 · Folio 总体层控制面实测（不接入真实 DSH）

对象：`@aurafolio/outer-folio` `0.3.0-alpha.2`，[包说明](../../folio/README.md)与[总体设计](../FOLIO-OUTER-SYSTEM.md)。这是对已有[官方 SDK 单次纵向切片证据](2026-12-19-folio-outer-slice.md)的补充，不替换或重写那次真实调用记录。

## 本轮实际做了什么

- 在同一个 Folio SQLite 中增加 `outer_events` 追加账本：mission 自有、连续序号、前哈希、SHA-256 摘要、原始负载；触发器拒绝 UPDATE/DELETE，追加前核对整条链，哈希失配则拒绝继续扩展。
- 交付 `folio mission create/list/show/criterion/hypothesis/evidence-file/evidence-human/link/retract-link/retract-evidence/judge/assign/attach/recovery-check`。这些命令不需要 `config.json`、已安装 DSH、模型或网络；在未初始化的临时 home 上实测。
- 实现验收条件与假设、真实本地文件的字节数/SHA-256 快照、明确的人为陈述、带理由的支持/反驳关系及仅追加撤回、人的四类判断、就绪性与显式带未决项接受、接受后变化提示。
- 每次读取重新检查文件快照：变化或缺失的文件不算当前有效支持/反驳，历史登记和关系保留。输出把“有支持记录”“冲突”“快照不可复查”“人工接受”分开。
- 实现生成/核验角色计划、依赖、关注目标、附着既有 mission 运行、独立身份的最低检查（角色/分配/会话/运行时分离；标注是否跨模型/provider），以及未知或未返回上游阻止推进。没有派发执行器。
- 实现 `planReconciliation` 纯函数与只读 CLI：核对 session、重叠事件规范值、并集连续性、官方终态，区分可建议终态/仅扩大观察/冲突/仍未知；不写运行或回执。

## 重复验收

在仓库根使用 Node `24.22.3`：

```powershell
node --test aura-folio/folio/test/*.test.mjs
```

结果：**43 tests，43 pass，0 fail**。其中既有 25 项（运行器/store 12、统计 6、价目 7）全部保留；新增 18 项：

- `control.test.mjs` 8 项：独立 mission/条件/假设落盘与重开、旧 mission 附加新记录、同任务跨运行身份；支持/反驳/撤回与文件漂移；无支持时接受被拒；显式带未决项接受并保留历史；坏目标/重复关系/缺失文件不产生半条记录；角色依赖与独立身份；同运行/会话/运行时/分配/错误角色拒绝；未知上游只阻塞不重派；触发器、改写哈希检出、拒绝在失配链上追加；纯重放不把 `returned` 变成证据或接受。
- `recovery.test.mjs` 8 项：候选补齐缺口只给出非权威建议；非完成终态只建议 `ended_other`；属性顺序无关的重叠幂等；seq 冲突中止建议；session 不符中止；缺口未补全仍未知；畸形事件拒绝且不改输入；候选内部重复序号分别核对重复计数/冲突，不把冲突算成重叠匹配。
- `mission-cli.test.mjs` 2 项：从最终子进程 CLI 在无 `config.json` 的空 home 完整走通条件→证据→被拒→支持→人工接受→文件漂移→带未决接受→角色计划，检查 JSON 与人读；对账预览不改持久化运行，非法候选报 `INVALID_CANDIDATE`。

控制面测试使用真实 SQLite、真实临时文件和真实 CLI 子进程；多运行/分配/回执用 `store.createRunForMission` 与假官方事件形状夹具生成。它们证明 Folio 的领域规则与入口，**不证明真实 DSH 支持多运行分配、独立核验或官方恢复**。

## 对已有真实数据副本的附加兼容核对

只读取 ignored 的既有 Folio home `.aurafolio/folio-v1-slice/folio.sqlite3`，复制主库及同目录 `pricing.json` 到临时副本；在副本上用新 `OuterLedger` 打开旧 mission、核对原投影，再仅向副本追加一条假设，关闭重开检查。未对 live DSH、`~/.dsh` 或 live web profile 执行命令，也没有启动新的模型轮次或刷新价格。

| 核对项 | 实际结果 |
|---|---|
| 既有运行 | 2 条：一条 `returned`、一条 `ended_other` |
| 成功运行回执/状态 | 24 条，seq 0..23，连续；`returned` 未变 |
| 失败运行回执/状态 | 19 条，seq 0..18，连续；`ended_other` 未变 |
| 成功运行参考估值 | 仍为 `status:"unavailable"`、`reason:"ROUTE_NOT_OFFICIALLY_PRICED"`，未变成金额 |
| 旧 mission 的新账本 | 打开时 0 条外层事件、完整性通过；副本追加 1 条假设后完整性通过，旧运行投影完全一致 |
| 副本重开 | 追加事件仍在，完整性通过；失败运行投影未变 |
| 原数据库文件 SHA-256（前后） | `0961e10c6133a5daecf76c2a3a9f5ccef060f9e627ec87a7f9f2e16e6014b256`，未变 |

这证明新表对真实旧数据的副本是附件的、旧运行读数没有因新控制面漂移；不把写入副本的假设当成原任务事实。临时副本与脚本已清理。

## 未被这张证据覆盖的边界

- **真实派发**：`assign` 只是 Folio 的计划；普通 `run` 仍不为既有 mission 执行分配。测试只通过公开 `createRunForMission` 预留身份并附着，未调用新真实会话。
- **真实独立核验**：没有启动生成者/核验者的两场 DSH 会话，也没有官方核验报告接入。独立性检查只回答身份是否分离，同模型核验不被称为可靠事实证据。
- **真实恢复**：没有读取官方持久化会话库或官方恢复接口，候选 JSON 由测试提供。`recovery-check` 永远只读且不权威，未证明任何 `unknown` 真实运行已被官方对账解决。
- **认证与防篡改范围**：判断记录是本地用户的自愿声明，没有身份认证；有数据库写权限和代码执行能力的本机进程仍能绕过应用逻辑。哈希链能检出内容改写/断链并停止通过 CLI 追加，但不能单独证明链尾从未被截断；当前 head 随输出保存供外部锚定。
- **新的真实模型/价格证据**：本轮没有。成功与失败运行及价目仍只引用上一轮[真实切片证据](2026-12-19-folio-outer-slice.md)，人民币金额仍不构成官方账单、余额或扣款凭据。
