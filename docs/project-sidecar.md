# 项目副档（sidecar）契约

每个工作区可以在自己的根目录下拥有一个 `.aurafolio/` 目录。它是**项目级**的，不随会话消失。

```
<workspace>/.aurafolio/
  dossier.md      # 项目档案：约定 / 决策 / 被否决的路径 / 未决问题（人可编辑的 markdown）
  journal.md      # append-only 日志：每次实质进展两行，不改旧行
  imports/        # P21 候选批次（只由 scripts/import-history.mjs 写）
  imports.jsonl   # P21 批次账本（只由导入脚本写）
  backups/        # 覆盖前的旧副本
  ledger.jsonl    # 每回合的世界改变回执，一行一条（可 git diff）
  state.json      # 项目状态 + 工作流 DAG
```
`<workspace>/AGENTS.md` 是工作区根的静默协议，不在 `.aurafolio/` 里。

## 设计约束

1. **人类可读**：所有文件都是纯文本；用记事本、`git diff`、`grep` 都能处理。
2. **可移植**：跟项目目录走，进版本库，换机器也带走。
3. **单一事实来源**：面板、agent、你的编辑器读同一份文件；没有第二份缓存权威。
4. **只读摘要，不注入**：面板只显示 dossier 的派生数字；新会话永远是空白。协议写在根目录 `AGENTS.md`，由 DSH 作为工作区指令加载。完整契约见 [MEMORY-LAYOUT.md](./MEMORY-LAYOUT.md)。

## `state.json`

```json
{
  "version": 1,
  "status": "idle | running | waiting | failed",
  "updatedAt": "2026-11-28T00:00:00.000Z",
  "lastInjection": { "chars": 820, "at": "2026-11-28T00:00:00.000Z" },
  "graph": {
    "nodes": [
      { "id": "task-1", "kind": "task", "title": "sidecar 契约", "status": "done" },
      { "id": "s-9f2", "kind": "session", "title": "读取会话内容", "parent": "task-1" }
    ],
    "edges": [{ "from": "task-1", "to": "s-9f2", "kind": "depends-on" }]
  }
}
```

节点 `kind` 取值：`task | session | turn | effect`；边的 `kind` 取值：`depends-on | forked-from | produced`。
读取方按 DAG 渲染；遇到环只降级为树（丢边），不报错。

## 写入链路（诚实说明）

面板里的编辑分三步落地：

1. **本地覆盖** `auraf.dossier.<workspaceId>`：立刻生效，刷新不丢；
2. **写盘队列** `auraf.writes`：带 `workspaceRoot` / `sessionId` 作用域，仅本机；
3. **写盘**：两条通道，按可用性选择
   - 桌面外壳文件桥（`window.__aurafBridge` → 主进程 `fs`）；
   - Host Remote `ctx.remote.workspaceFiles.write`（前提是它能 settle）。
   两者都不可用时，队列保留，界面显示 `待写盘 N`；应用重启、桥生效后自动刷盘（桥激活时与模块加载 6 秒后各扫一次）。

**不谎报**：只有写盘确认成功才显示「已写入」，否则一律「已存本地（N 待写盘）」。

## agent 侧：`@aurafolio/context`

`packages/context` 提供一个 Host 工具 `aurafolio_project`：

| action | 作用 |
|---|---|
| `read_dossier` | 读 `dossier.md`（不存在返回空串） |
| `write_dossier` | 覆盖写 `dossier.md`（自动建目录） |
| `read_state` | 读 `state.json` |

**已接线，待重启生效**：`packages/bundle/cordis.patch.yml` 已插入 `aurafolio-context`，profile 已链接 `node_modules/@aurafolio/context` → `dist/AuraFolio/packages/context`，`dsh --profile aurafolio --dump-config` 的输出里可见该条目。插件零外部 import（`link:` 安装的包没有自己的 `node_modules`），`apply` 里唯一可能失败的注册调用有 try/catch，不会拖垮启动；重启应用后用 `aurafolio_project` 的 `read_dossier` 读一次即可确认。

## 客户端如何读

优先读本地覆盖；否则通过外壳文件桥读 `dossier.md` / `state.json`。浏览器预览下没有桥，面板显示 fallback 提示——预期行为，不是错误。

## 静默协议（P22）

新会话不再收到 brief，也不写 composer。记忆协议写在 `<workspace>/AGENTS.md`：

- 没有该文件：创建它（≤15 行），内容是带标记的协议段；
- 已有该文件：只在末尾追加 `<!-- aurafolio:memory -->` … `<!-- /aurafolio:memory -->`，追加前把原文备份到 `.aurafolio/backups/`；
- 幂等：标记段已存在就不再追加；页面加载时在后台完成；
- **不做任何会话级注入**：不写 `prompt`、不写 `auraf.inject.*`、不显示注入回执 chip。

完整格式与只读摘要字段见 [MEMORY-LAYOUT.md](./MEMORY-LAYOUT.md)。

## 回执

会话头部第二个 chip（`改 N 文件 · 跑 M 命令 · 查看`）从本会话的 `tool-result` 节点统计，只读。
撤销需要 `ledger.jsonl`，尚未实现。

## 分层与读写时机

| 文件 | 回答什么 | 写入时机 | 读取时机 | 体量纪律 |
|---|---|---|---|---|
| `dossier.md` | 这个项目**定了什么**（约定 / 决策 / 被否决的路径 / 未决） | 产生新的稳定结论时；人随时可改 | 面板只读摘要；agent 按**小节**读，不通读 | 目标 < 8 KB |
| `index.md` | 档案**有什么**（小节 + 行数 + 更新时间） | 每次保存档案时**自动重建** | 任何会话的第一步 | ≤ 200 字节 |
| `ledger.jsonl` | **改过什么**（文件 / 命令） | 回执面板「写入 ledger」 | 要追溯改动时 grep / 看尾部 | 只追加 |
| `journal.md` | **当时为什么**（做了什么 / 判断） | agent 每次实质性进展追加两行 | 复盘或接手时看尾部 | 只追加，不改旧行 |
| `imports.jsonl` | 导入了**哪些历史会话** | 只由 `scripts/import-history.mjs` 写 | 核对导入条数 / 幂等 | 只追加 |

写回是 **agent 自己的高频闭环**：它在流程中决定写什么、写哪一节；UI 只提供只读摘要与协议文件，不做内容抽取，也不把内容塞进会话。