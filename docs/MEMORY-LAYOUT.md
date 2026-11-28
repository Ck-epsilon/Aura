# 记忆布局（P22 · 静默记忆）

> 一页契约。`<root>/.aurafolio/` 是项目记忆的唯一事实来源；页面只读，写入只走文件。
> 与 `docs/project-sidecar.md` 冲突时以本文为准。

## 1. 文件归属

| 路径 | 谁写 | 规则 |
|---|---|---|
| `<root>/.aurafolio/dossier.md` | 人 / agent | 人工可编辑；面板保存前把旧内容复制到 `backups/`；目标 < 8 KB |
| `<root>/.aurafolio/journal.md` | agent | **append-only**；每次实质进展追加两行（做了什么 / 为什么）；不改写旧行 |
| `<root>/.aurafolio/imports/`、`imports.jsonl` | `scripts/import-history.mjs` | P21 导入脚本独占写；页面与 agent 只读 |
| `<root>/.aurafolio/backups/` | 面板 / 静默协议 | 覆盖或追加前的旧副本；`dossier.md` 的副本进撤销索引，`AGENTS.md` 的副本只留档 |
| `<root>/.aurafolio/skills.md` | 旧版 | 保留文件；不再读写，也不再有任何入口 |
| `<root>/AGENTS.md` | AuraFolio（只动标记段） | 工作区根的协议文件，见 §4；**不在 `.aurafolio/` 里** |
| `state.json` / `ledger.jsonl` / `index.md` / `assets.md` / `plan.*` 等 | 各自工具 | 仍存在，但不属于本契约的只读摘要字段 |

## 2. dossier 的导入段

历史导入的结论只追加进 `<root>/.aurafolio/dossier.md` 的一个固定小节：

```markdown
## 历史（导入）

- 一句话结论（可多行缩进）。
  来源: session-14374591-72ee-4e88-a420-f8a0ae0cf4f6 · 2026-11-29
- 另一条结论。
  来源: session-5a1ea02f-ac69-42fc-a342-623b96985552 · 2026-11-28
```

- 一个条目 = 一个顶层 `- ` 项目 + **恰好一行** `来源: session-… · YYYY-MM-DD`（本地日历日）；
- `session-` 前缀属于 id；日期是导入判定日，不是会话发生日；
- 只追加，不改旧条目；同一 session 不重复导入；
- 阶段一导入脚本只写 `imports/` 与 `imports.jsonl`；阶段二的 `--apply` 写入本段（先备份、临时文件 + rename 原子替换），`--unapply` 按批次标记删除并校验哈希还原，见 [MEMORY-IMPORT.md](./MEMORY-IMPORT.md) §12。

## 3. 只读摘要的派生字段

项目栈面板的「记忆」卡只显示下列字段；每次打开面板从磁盘重算，不缓存、不推断：

| 字段 | 来源 | 算法 |
|---|---|---|
| 约定 N 条 | dossier `## 约定` | 顶层 `- ` 条目数 |
| 最近 3 条决策 | dossier `## 决策` | 该节最后 3 个顶层 `- ` 条目，按文件顺序 |
| 未决 N 条 | dossier `## 未决` | 顶层 `- ` 条目数 |
| 最后更新 | `dossier.md` + `journal.md` | 两个文件 mtime 的较大值，本地 `YYYY-MM-DD HH:mm` |
| 导入 N 条 | dossier `## 历史（导入）` | `来源:` 行的数量 |

缺文件或缺节 = 0 / 空列表 / `—`。卡片无按钮、无 chip、不可编辑；编辑仍走原有档案编辑器（本轮范围外）。

## 4. AGENTS.md 静默协议

- 位置：`<root>/AGENTS.md`（工作区根）。DSH 会把它作为工作区指令自动加载；**不放进 `.aurafolio/`**。
- 只对已有 `.aurafolio/` 的工作区生效。
- 没有该文件（或文件为空）：创建（≤15 行）= 一行标题 + 下面这个标记段；写明开工读 dossier 摘要 + journal 末条、收尾两行 append journal 不改旧行、导入见 `## 历史（导入）`。
- 已有非空文件：**只在末尾追加一个标记段**，原文先备份到 `.aurafolio/backups/AGENTS-<timestamp>.md`：

```markdown
<!-- aurafolio:memory -->
## 项目记忆（AuraFolio）

- 开工：读 `.aurafolio/dossier.md` 的摘要（约定 / 决策 / 未决），再读 `.aurafolio/journal.md` 最后一条。
- 收尾：把两行（做了什么 / 为什么）追加到 `.aurafolio/journal.md`；不改写旧行。
- 导入的历史结论见 `dossier.md` 的 `## 历史（导入）`。
<!-- /aurafolio:memory -->
```

- 幂等：`<!-- aurafolio:memory -->` 已存在即不再追加（重复打开页面也不重复）。
- **不做会话级注入**：不写 composer、不发 prompt、不写 `auraf.inject.*`。
- 页面已删除注入回执 chip、收尾 chip、`composeBrief` / `composeResume`；`＋` 与菜单项只调用 `startSession(workspaceId)`（无 `prompt`）。升级后每个工作区第一次新开会话会清掉旧 brief 草稿（`auraf.p22.draft-cleared.*` 标记），之后保留用户自己的草稿。
