# AuraFolio 项目级架构（实现说明）

> 状态：代码完成并可运行；**写盘与 Host 插件激活各差一次应用重启**（原因见「未闭合项」）。
> 所有数字来自工具输出或运行期断言，不是估算。

## 一句话

DSH 的实体是会话，价值单位是项目。这一层给每个工作区一份**项目副档**（`.aurafolio/`），让项目的记忆、状态、工作图在会话之间延续，并且全部是人类可读的普通文件。

## 分层与渐进披露

| 层 | 出现位置 | 数据来源 | 体量 |
|---|---|---|---|
| **L0** 状态 | 项目栈每个项目标题行 | session 列表（`running`/`updatedAt`/`parentId`）+ 本地已看时间 + 队列 | 1 个 chip |
| **L1** 档案 | `⋯ → 项目档案…` / `编辑档案…` | 本地覆盖 → 文件桥读 `dossier.md` | 一屏 |
| **L2** 记忆 | 项目栈面板「记忆（只读）」卡 + 工作区根 `AGENTS.md` | dossier 的派生数字（约定 / 最近决策 / 未决 / 最后更新 / 导入） | 只读，无注入 |
| **L3** 回执 | 会话头部 `改 N 文件 · 跑 M 命令 · 查看` | `legacy.nodes` 里的 `tool-result` | 折叠面板 |
| **DAG** 工作图 | `⋯ → 会话谱系…` | session 父子关系 + `state.json` 任务节点 | 可滚动 SVG |
| **自检** | `⋯ → 副档自检…` | 以上所有来源 + 写盘统计 | 7 行表格 |

## 关键实现点（都有断言）

1. **L0 状态**：`workspaceStatus()` 只用 `running`/`updatedAt` + `localStorage` 的 seen 时间；没有基线时不谎称“有新会话”。实测：`[运行中, 静默 25 天, 静默 32 天, 静默 34 天, 静默 35 天, 静默 51 天]`。
2. **静默记忆（P22）**：`＋` 与菜单项只调用 `startSession(workspaceId)`，不合成 brief、不写 composer；`auraf.inject.*` 在模块加载时清除。`AGENTS.md` 是唯一的协议载体（无则创建、有则幂等追加标记段，追加前备份）。只读卡从 `dossier.md` / `journal.md` 现算。契约见 [MEMORY-LAYOUT.md](./MEMORY-LAYOUT.md)。
3. **回执**：`useChat` 的 `snapshot.nodes` 是 Map，不能直接遍历；正确来源是 `snapshot.legacy.nodes`（`ConversationNode[]`），且每个 `tool-result` 的 `args` 是 `PartialArguments` 读器（`args.text('file_path')`），不是普通对象。实测：117 节点 / 63 个 tool-result → `改 14 文件 · 跑 29 命令`。
4. **DAG**：`mergeGraph(sessionNodes, taskNodes)` 统一加命名空间并丢环；Kahn 拓扑排序断言 `acyclic: true`（fixture 4/4；真实 `state.json` 8 节点 7 边 8/8）。
5. **写档**：本地覆盖立即生效 → 队列 → 写盘。只有确认写成功才显示「已写入」，否则 `待写盘 N`。实测：`flush {attempts:2, written:0}`，界面显示 `待写盘 1`。

## 文件形态

```
<workspace>/.aurafolio/
  dossier.md      # 约定 / 决策 / 被否决的路径 / 未决问题
  state.json      # { version, status, updatedAt, graph:{nodes, edges} }
  ledger.jsonl    # 每回合世界改变（尚未写入通道）
```

schema、写入链路、agent 工具的细节见 [project-sidecar.md](./project-sidecar.md)。

## 未闭合项（诚实清单）

| 项 | 卡在哪 | 重启后如何确认 |
|---|---|---|
| 写盘（队列 → `dossier.md`） | 文件桥在主进程，需重启才装载 | 副档自检：`写盘队列 空`、`上次写盘 成功 ≥1`、项目行 `待写盘` 消失 |
| `state.json` 真实任务图进入 DAG 面板 | 同上（现在只有 fixture 验证过） | 副档自检：`状态 running · 8 节点 / 7 边`；会话谱系出现虚线任务节点 |
| `@aurafolio/context` Host 插件 | 已接线：bundle patch 有 `aurafolio-context`、profile 已链接该包、dist 已重打包；插件改成零外部 import，`apply` 里唯一可能失败的 `ctx.tools.register` 有 try/catch，不会拖垮启动 | 重启后让 agent 调 `aurafolio_project` 的 `read_dossier`，应返回 `dossier.md` 内容 |
| `ledger.jsonl` / 撤销 | 回执只读；写通道未设计 | — |

## 为什么没有走 Host Remote 直接读写

实测（三轮、每轮都是运行期断言）：

- `ctx.remote` 需要 `inject: ['remote']`，否则抛 `cannot get property "remote" without inject`；
- `ctx.inject(['remote.workspaceFiles'], …)` 能激活，方法存在；
- 但 `read()` 从插件上下文调用后 **promise 永不 settle**（无 resolve、无 reject、超时无错误）。

因此读写改走两条可验证的通道：启动器文件桥（主进程 `fs`）与 Host 工具插件，而不是继续在 Remote 上碰运气。

## 最终回归（build 164）

| 项 | 实测 |
|---|---|
| 卡槽 | 6 张 |
| 状态 chip | 待写盘 1 / 运行中 / 静默 25 天 / 32 天 / 34 天 / 35 天 / 51 天 |
| 档案面板 | 924 字（磁盘上的真实内容） |
| DAG | 42 节点 / 41 边；合并函数 fixture 4 节点 / 2 边 |
| 写盘队列 | 1 条（已装 924 字正式档案） |
| 注入记录 | 0 条（P22 已删除注入链路） |
| erify-sidecar.ps1 | dossier PASS / state PASS（8 节点 7 边 无环）/ bridge PASS / 往返测试 PASS / ledger FAIL（预期） |

回归中抓到并修复一个退化：重构 `mergeGraph` 后，无 fork 父节点的会话未连到项目根，DAG 变成 42 节点 0 边；补父节点后恢复 41 边。

重启后的验收步骤与启用 Host 插件的操作见 [HANDOFF.md](./HANDOFF.md)。

## 提醒与撤销（build 179）

- **回合结束提醒**：常驻监听（shell.overlay 的 uraf olio-attn）对比 session 的 running 集合；从「在跑」变「停下」时通知外壳 —— 任务栏闪烁、图标红点（ssets/alert-dot.png）、标题前 ● 。窗口聚焦后全部清除。
- **撤销（备份恢复）**：面板保存档案或切换任务状态之前，旧内容复制到 .aurafolio/backups/<file>-<时间>.bak，并写 ackups/index.json；⋯ → 撤销上次保存… 列出备份，点「恢复」写回原文件（档案同时更新本地覆盖）。实测：保存后出现备份 1736 字节 → 恢复后 dossier 回到保存前内容（标记行消失）。
- **ledger 噪音**：命令取首行并过滤 heredoc/赋值片段（$code = @' 等）。旧行清理后 31→24 条；新写入一条 38 条命令、0 条噪音。

## 决策：不做「按 ledger 逐文件回退」（2026-11-28）

评估后放弃，属于伪需求：

- 要覆盖 agent 的每一次工具写入，必须在 Host 侧拦截所有编辑并落快照，存储与清理成本持续增长；
- 恢复语义含糊：一次回合可能改十个文件，用户想要的往往是"回到那个能跑的状态"，那正是 git 的职责；
- 编辑器与 DSH 自带的撤销已经覆盖误改；
- 保留成本低、边界清楚的部分：**面板自己写入的 dossier / state.json** 有备份可恢复（ackups/ + 索引），这部分已实现并验证。

任务图中对应的节点已移除。
