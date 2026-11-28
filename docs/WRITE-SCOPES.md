# 写入范围（write scopes）

> 一页契约。每个会写磁盘的功能先声明一个 scope，由 `launcher/workspace-scope.js` 统一判定；
> 功能自己不再复制注册表检查、路径边界或拒绝文案。

## 1 唯一实现

`launcher/workspace-scope.js` 是唯一实现，导出三个函数：

| 函数 | 作用 |
|---|---|
| `loadRoots(storePath)` | 读 dsh 的 `workspace` storage-json（`<DSH_HOME>/storages/workspace.json`），返回 `tables.workspaces[].path` 里的绝对路径（去重、保序）。domain、schema version、表结构任一不对就抛错，调用方按 fail-closed 处理。 |
| `withinRoot(roots, target)` | 纯词法判断：`target` 是否在任一 root 内。`..` 逃逸与跨盘符都判外部；不访问磁盘。 |
| `assertScope({ roots, root, scope, target })` | 返回 `{ ok: true, root, target }` 或 `{ ok: false, code: 'outside-scope' \| 'no-roots', message }`。`root` 对 `workspace` 必填，对 `memory` 可选（由路径反推所属已注册 root）。 |

拒绝是**数据**不是异常：bridge 把 `message` 放进单个 op 的 `error`；main.js 的 roots 缓存把
`loadRoots` 的异常记成“没有可信 roots”。没有任何 roots 时一律返回 `no-roots`。

## 2 两类 scope

| scope | 允许 | 拒绝 | 谁在用 |
|---|---|---|---|
| `memory` | `<root>/.aurafolio/**` 下扩展名为 `md` / `json` / `jsonl` / `txt` 的文件；`<root>/.aurafolio/assets/**` 下任意扩展名；以及工作区根的唯一协议文件 `<root>/AGENTS.md` | 其它扩展名、root 下的普通文件、嵌套的 `sub/AGENTS.md`、root 外的 `.aurafolio`、`..` 逃逸、跨盘符、无 roots | 文件桥 `write`：dossier / journal / ledger / imports / assets / 静默协议 |
| `workspace` | 显式命名、且命中注册表的 root 内部路径；root 本身可作为扫描锚点 | 未注册 / 相对 / 缺失 / 符号链接的 root；保留目录 `.git`、`.aurafolio`、`node_modules`；已存在的符号链接祖先；`..` 与跨盘符逃逸 | organizer 的 `organize-scan` / `organize-apply` / `organize-undo` |

### `memory` 的细节

- `.aurafolio` 可以位于 root 的子目录（`root/sub/.aurafolio/x.md`），与迁移前一致；`.aurafolio`
  前面的目录必须真实存在。
- `AGENTS.md` 只允许在工作区根；`sub/AGENTS.md` 会为别人的树订阅 DSH 指令，拒绝。
- `assets/` 只认 `.aurafolio` 下的第一层 `assets` 目录，且其下必须有文件名（`assets` 目录本身不算文件）。

### `workspace` 的细节

- scope 只回答两件事：**是不是这个已注册工作区里的路径**、**路径本身是否安全**。
- 隐藏项、递归 3 层、项目目录、只移动不覆盖、500 条 / 8 秒上限仍是 organizer 自己的规则
  （见 `packages/organizer/docs/DETAIL.md`）。功能规则可以比 scope 更严，但不能更宽。
- organizer 还会对每个 apply 的源和目标再问一次 scope，作为最后一道门；功能层的具体拒绝文案
  （`skipped entry`、`project directory`、`nested deeper than…`）保持不变。

## 3 注册表与 fail-closed

- 唯一可信来源是 dsh 持久化的 `workspace` storage-json：`<DSH_HOME>/storages/workspace.json`，
  记录在 `tables.workspaces`，unit 为 `{ name: 'workspace', version: 2 }`。
- 页面永远不提交 root：`memory` 只提交 path；organizer 的 root 必须命中 main.js 的注册表缓存。
- 读不到、JSON 不是对象、domain 不对、version 不是 2、没有 workspaces 表 → 没有 roots → 全部拒绝。
- main.js 按 store 的 mtime 刷新缓存，并在写 / 整理批次前刷新：新建的工作区不用重启就能写。
- Windows 跨盘符时 `path.relative` 返回绝对路径，因此判“外部”；不依赖路径是否存在。

## 4 新增写功能怎么声明

1. **先选现有 scope**：页面写项目副档 / 协议 → `memory`；对某个已注册工作区做文件操作 → `workspace`。
2. 调 `assertScope`，不要自己写 `path.relative`、扩展名白名单、注册表解析或拒绝文案。
3. 功能自己的规则（文件类型、深度、命名、只移动不覆盖）放在功能层，且必须是 scope 的子集。
4. 行为变化要进 `scripts/test-scope.cjs` 的矩阵；功能测试继续断言自己的接受 / 拒绝集合。
5. 只有现有两类真的不够时，才在 `workspace-scope.js` 加第三类 scope：同时加矩阵测试、更新本文件，
   再让功能使用。禁止先写功能、再补一套私有校验。

## 5 不要为单个功能新开 op

- `ALLOWED_OPS` 是封闭集合：`read` / `write` / `stat` / `organize-scan` / `organize-apply` / `organize-undo`。
- 新增“写某个文件”不新增 op，而是复用 `write` + scope 判定；整理能力的变化扩展已有
  `organize-*` 的 payload。每个 op 都是一条页面 → 主进程的路径，op 越多，可写范围越难审计；
  scope 是唯一的横切判定点。
- 如果确实需要新的目标形态（例如多 root 批量操作），先改 scope / op 契约和测试，再改页面，
  并在本文件写明它为什么不能复用现有 op。

## 6 迁移对照

| 原实现 | 现实现 |
|---|---|
| `bridge.js` 的 `memoryTarget` + `protocolTarget` | `assertScope({ scope: 'memory', target })` |
| `bridge.js` 的 `readWorkspaceRoots` / `legacyWorkspaceRoots` | `loadRoots`（`readWorkspaceRoots` 仅为既有 bridge 测试保留的别名） |
| `bridge.js` 的 `requireRegisteredRoot`（organizer） | `assertScope({ scope: 'workspace', root, target: root })`；apply 的源 / 目标再各判一次 |
| `main.js` 的 roots 缓存 | `loadScope().loadRoots(WORKSPACE_STORE)`，与 bridge 相同的按调用热加载规则 |

## 7 测试

```powershell
node scripts/test-scope.cjs      # 允许/拒绝矩阵、无 roots、跨盘符、..、assets、注册表 domain/version
node scripts/test-bridge.cjs     # 文件桥往返 + 记忆范围不变
node scripts/test-organize.cjs   # organizer 接受/拒绝集合不变
```
