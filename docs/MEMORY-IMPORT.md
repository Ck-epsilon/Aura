# 历史记忆导入（P21 · 阶段一）

> 状态：阶段一已实现（只读清单 + 候选批次 + 回滚）。阶段二已实现（`--apply` / `--unapply` 把提炼结果写回 `dossier.md`；语义提炼本身仍由 agent 产出 extraction）。
> 工具：`scripts/import-history.mjs`（CLI，独立于页面桥，不依赖 F5 / 工作区注册）。
> 测试：`scripts/test-import-history.mjs`（隔离临时目录，不碰真实 `~/.dsh`）。

Folio 安装前的 DSH 历史会话不在 `.aurafolio/` 里。阶段一把它们变成**可审阅的候选批次**，
不做任何语义判断，也不写 `dossier.md`。

## 1. 存储事实（实测，DSH 0.2.2-rc.5 / Node v24.15.0）

### 1.1 路径布局

```
$DSH_HOME/sessions/<projectKey(workspace)>/<encodeSegment(sessionId)>/session[.vN].jsonl[.zstd]
$DSH_HOME/storages/session_projcache/sessions/<encodeSegment(sessionId)>.json   # 投影缓存（元数据索引）
```

`$DSH_HOME` = 环境变量 `DSH_HOME`，否则 `~/.dsh`。会话文件有三种代际：v0 `session.jsonl[.zstd]`、
vN `session.vN.jsonl[.zstd]`；同一会话目录可能同时存在旧代际与迁移后的新代际，**N 最大者为准**。

### 1.2 工作区目录名编码（与 `dsh-session-persistence-jsonl/format.ts` 的 `projectKey` 一致）

1. `/`、`\`、`:` 连续串折叠成**一个** `-`；
2. `[A-Za-z0-9._-]` 原样保留；
3. 其余字符（含 `~`、空格、中文）逐 UTF-16 code unit 转 `~XXXX`（大写十六进制、定长 4 位）；
4. 去掉开头所有 `-`；空串用 `root`；
5. 取前 251 字符，两端包 `--`。

| 工作区路径 | 目录名 |
|---|---|
| `E:\workspace\demo` | `--E-workspaces-deepseekharness--` |
| `C:\Users\example` | `--C-Users-cxk--` |
| `E:\work space\x` | `--E-work~0020space-x--` |
| `E:\~tmp` | `--E-~007Etmp--` |

`sessionId` 用同一个 `encodeSegment`（单段编码，`~` 也转义），所以目录名要**解码**回真实 id。
`session-` 前缀是 id 的一部分，不是命名约定。编码是有损的（分隔符折叠、251 截断），理论上可能碰撞；
脚本按同一规则枚举，与 DSH 自身行为一致，但不要用它做跨工作区唯一键。

### 1.3 元数据索引：可以不解 zstd 就拿到 title / 时间 / 轮数

`storages/session_projcache/sessions/<dirName>.json` 每个会话一个（文件名就是会话目录名 + `.json`），
结构为 `{version, record:{identity, rows}}`：

| 字段 | 含义 |
|---|---|
| `identity.cwd` / `identity.createdAt` | 项目路径 / 创建时间（ms） |
| `rows.title.val` | 会话标题（DSH 自动生成，通常是首条 prompt 的截断） |
| `rows.sessionStats.val.turns` | 轮数（≈ 人机往返数） |
| `rows.titleInput.val.count` | 用户 prompt 数 |
| `rows.sessionListMetadata.val.lastPromptAt` | 最后一次用户输入时间（ms） |
| `rows.sessionListMetadata.val.blank` | 空会话（无 prompt） |

实测覆盖（`E:\workspace\demo`，349 个会话目录）：投影缓存 349/349 命中；
有 title 343、有 turns 310、有 lastPromptAt 304；缺的字段按第 3 节规则降级。
机器全局 1718 个会话目录中 27 个没有投影缓存（探测工作区），所以「缓存缺失」必须当正常情况处理。

两个容易误用的文件：

- `storages/session_projcache.json` 是 2026-09-15 的**旧快照**（32 条），不可作为索引；
- `storages/workspace.json` 只登记了 6 个工作区（deepseekharness 记 43 个会话，实际 349），
  且属于 UI 注册表。脚本**不读**它，因此未注册的工作区同样可导入。

### 1.4 zstd 解码能力

- Node v24.15.0：`zlib.zstdDecompressSync` / `zstdCompressSync` 可用。
- 会话文件是**多帧拼接**（每次追加写一帧）。`zstdDecompressSync` 只返回**第一帧**：
  首帧固定是 session header（`{type:"session", version, id, createdAt, cwd, parentSession?,
  origin?, delegationDepth, agentPreset}`），随后每帧是若干事件行。
- 若阶段二要全量解码：需按 zstd 帧结构逐帧切分（帧头 + 3 字节块头；`last_block` 后若
  frame header 的 checksum 标志为 1，还有 4 字节校验），或换用支持 concatenated frames 的解码器。
  实测忘记 checksum 会把帧边界算错 4 字节。
- 阶段一**完全不解 zstd**：只 `readdir` + `stat` + 读投影缓存。349 个会话的 `--preview` 约 0.2–0.5s。

## 2. 能力与用法

```bash
# 只读清单（分页）
node scripts/import-history.mjs --workspace E:\workspace\demo --preview
node scripts/import-history.mjs --workspace E:\workspace\demo --limit 50 --page 2
node scripts/import-history.mjs --workspace E:\workspace\demo --since 2026-09-01

# 生成候选批次（默认 50 条，--limit 可改）
node scripts/import-history.mjs --workspace E:\workspace\demo --batch pilot-1

# 回滚：删除该批次的批次文件与账本记录
node scripts/import-history.mjs --workspace E:\workspace\demo --rollback pilot-1

# 阶段二：写回 dossier（extraction 形状见 §12）
node scripts/import-history.mjs --workspace E:\workspace\demo --apply --batch pilot-1 --extraction extraction-pilot-1.json

# 撤销：按批次标记删除整块，校验哈希还原
node scripts/import-history.mjs --workspace E:\workspace\demo --unapply pilot-1
```

| 参数 | 说明 |
|---|---|
| `--workspace <abs>` | 必填；必须存在（目录）。可用相对路径，内部 `path.resolve` |
| `--since YYYY-MM-DD` | 按 `updatedAt` 的**本地日历日**过滤（UTC 时间戳先转本地日期再比较） |
| `--limit N` | 默认 50；同时是分页页大小与单批上限（1..1000） |
| `--page N` | 清单页码，1 起 |
| `--dsh-home <path>` | 默认 `$DSH_HOME` 或 `~/.dsh`；测试用 |
| `--time-budget-ms N` | 扫描墙钟上限，默认 10000；`0` 表示立即截断（测试用） |
| `--preview` | 显式只读；与所有写入模式互斥 |
| `--batch <id>` / `--rollback <id>` | 批次 id：`[A-Za-z0-9][A-Za-z0-9._-]{0,63}`，拒绝路径分隔符/Windows 保留名 |
| `--apply` | 与 `--batch` + `--extraction` 一起用；把提炼结果追加到 dossier（§12） |
| `--extraction <json>` | extraction 文件路径；仅 `--apply` 使用 |
| `--unapply <id>` | 删除该批次的 dossier 块并校验哈希还原（§12） |

退出码：`0` 成功；`2` 参数/输入错误（含 extraction 形状错误）；`3` 状态冲突（工作区/账本/批次不存在、扫描不完整、批次已存在/已应用、哈希不匹配）；
`1` 未预期错误。错误 JSON 写 stderr：`{"error":{"code","message",...}}`，stdout 始终只有结果 JSON。

### 2.1 `--preview` 输出

关键字段（其余为诊断信息）：

```json
{
  "command": "preview",
  "workspace": "E:\\workspaces\\deepseekharness",
  "source": { "dshHome": "...", "projectDir": "...", "projectKey": "--E-workspaces-deepseekharness--", "exists": true },
  "pagination": { "page": 1, "limit": 50, "pageCount": 7, "pageStart": 0 },
  "sessions": [
    {
      "id": "session-14374591-72ee-4e88-a420-f8a0ae0cf4f6",
      "title": "deepseekharness 项目档案阅读约定",
      "titleSource": "cache",
      "updatedAt": "2026-11-28T18:15:34.951Z",
      "date": "2026-11-29",
      "approxMessages": 316,
      "approxMessagesSource": "turns",
      "formatVersion": 4,
      "bytes": 9363265,
      "blank": false,
      "imported": false
    }
  ],
  "total": 349,
  "earliest": "2026-08-14T14:33:16.844Z",
  "latest": "2026-11-28T18:15:34.951Z",
  "counts": { "onDisk": 349, "matched": 349, "imported": 0, "blank": 6, "eligible": 343,
              "withoutTitle": 6, "withoutCount": 0 },
  "batches": [ { "index": 1, "count": 50, "firstUpdatedAt": "...", "lastUpdatedAt": "...",
                 "firstSessionId": "...", "lastSessionId": "..." } ],
  "existingBatches": [],
  "truncated": true,
  "truncatedBy": "limit",
  "scan": { "complete": true, "metadataComplete": true, "cacheHits": 349, "cacheMisses": 0,
            "timeBudgetMs": 10000, "durationMs": 463 }
}
```

- `total` = `--since` 过滤后的会话数；`sessions` 只是当前页，含已导入项（`imported:true`）。
- `batches` 只对 **eligible**（未导入且非空会话）分块，按 `updatedAt` 倒序，最多列 200 批
  （超出时 `batchesTruncated:true`）。
- `truncatedBy`：`"time"`（扫描或元数据没读完，`total` 不完整）、`"limit"`（本页之后还有数据）、
  `null`（已覆盖全部匹配会话）。`--batch` 遇到扫描不完整会直接拒绝（exit 3），避免静默漏会话。

### 2.2 `--batch` 输出

成功时写两个文件并回报：

```json
{
  "command": "batch", "batchId": "pilot-p21-1", "created": true,
  "batchFile": "E:\\workspaces\\deepseekharness\\.aurafolio\\imports\\pilot-p21-1.json",
  "ledger": "E:\\workspaces\\deepseekharness\\.aurafolio\\imports.jsonl",
  "sessionCount": 50,
  "firstUpdatedAt": "2026-11-28T18:15:34.951Z",
  "lastUpdatedAt": "2026-10-17T05:19:52.127Z",
  "eligibleRemaining": 293,
  "counts": { "matched": 349, "eligible": 343, "selected": 50, "imported": 0, "blank": 6, "withoutTitle": 0 },
  "existingBatches": [ { "batchId": "pilot-p21-1", "sessionCount": 50, "generatedAt": "..." } ]
}
```

没有可导入会话时返回 `created:false` + `reason:"no-eligible-sessions"`，不写任何文件（幂等的良性结果）。
批次 id 重复（账本已有记录或批次文件已存在）拒绝，exit 3。

### 2.3 `--rollback` 输出

```json
{
  "command": "rollback", "batchId": "pilot-p21-1",
  "removed": { "ledgerRecords": 1, "batchFiles": 1, "sessionIds": 50 },
  "remaining": { "batches": 0, "sessions": 0 },
  "sourceSessionsTouched": false
}
```

## 3. 元数据降级规则（阶段一的数值口径）

| 字段 | 规则 |
|---|---|
| `updatedAt` | 投影缓存的 `lastPromptAt`；缺失则取所选代际文件的 mtime |
| `title` | `rows.title.val`；缺失则取 `titleInput.first.text` 的首行（截 120 字）；再缺为 `null` |
| `titleSource` | `cache` / `first-prompt` / `none` |
| `approxMessages` | `turns × 2`（一人机往返 ≈ 2 条消息）；缺 turns 时用 `prompts × 2`；都缺为 `0` |
| `approxMessagesSource` | `turns` / `prompts` / `unknown` |
| `blank` | `sessionListMetadata.blank === true`；未知按 `false` 处理（宁可导入，阶段二再判） |
| `formatVersion` | 代际号：0 / 3 / 4 |

`approxMessages` 是**工作量估计**，不含 tool 结果体量；精确体量看 `bytes`。两者都给阶段二做分片预算。
实测 304 个有 lastPromptAt 的会话里，文件 mtime 与它中位差 0.2h，6 个 >48h（格式迁移），
所以优先 lastPromptAt，缺失才用 mtime。

## 4. 批次文件格式

路径：`<workspace>/.aurafolio/imports/<batchId>.json`（UTF-8，2 空格缩进，原子写入：tmp + rename）。

```json
{
  "version": 1,
  "kind": "aurafolio.history-import-batch",
  "batchId": "pilot-p21-1",
  "workspace": "E:\\workspaces\\deepseekharness",
  "generatedAt": "2026-11-28T18:22:12.839Z",
  "stage": 1,
  "source": {
    "dshHome": "C:\\Users\\cxk\\.dsh",
    "sessionsRoot": "C:\\Users\\cxk\\.dsh\\sessions",
    "projectDir": "C:\\Users\\cxk\\.dsh\\sessions\\--E-workspaces-deepseekharness--",
    "projectKey": "--E-workspaces-deepseekharness--"
  },
  "notes": "Phase-1 candidates only. ...",
  "sessions": [
    {
      "sessionId": "session-14374591-72ee-4e88-a420-f8a0ae0cf4f6",
      "title": "deepseekharness 项目档案阅读约定",
      "date": "2026-11-29",
      "updatedAt": "2026-11-28T18:15:34.951Z",
      "approxMessages": 316,
      "approxMessagesSource": "turns",
      "sourceGeneration": 4,
      "sourceFile": "session.v4.jsonl.zstd",
      "extraction": null,
      "extractionStatus": "pending"
    }
  ]
}
```

`extraction: null` / `extractionStatus: "pending"` 就是「待提炼占位」。阶段二**只改这两个字段**
（可追加 `extractedAt` / `extractedBy` / `extractionError`），不得改阶段一字段。

## 5. 账本 `.aurafolio/imports.jsonl`

append-only，一行一个批次：

```json
{"type":"aurafolio.history-import-batch","version":1,"batchId":"pilot-p21-1","generatedAt":"...","workspace":"E:\\workspaces\\deepseekharness","sessionCount":50,"file":".aurafolio/imports/pilot-p21-1.json","sessionIds":["session-14374591-...","2ac336bf-..."]}
```

- `sessionIds` 是**幂等性的唯一依据**：新批次枚举时先读全部历史行，已在任一 `sessionIds` 里的会话不再入选。
- 缺 `sessionIds` 的旧记录会尝试从对应批次文件恢复；恢复失败时在输出 `warnings[]` 里说明（可能重复导入）。
- 账本损坏（非 JSON / 缺 `batchId`）→ exit 3，且不做任何修改。

## 6. 回滚

`--rollback <id>` 精确做三件事：

1. 从 `imports.jsonl` 定位该批次的记录（可多条）；找不到 → exit 3，零改动；
2. 删除 `.aurafolio/imports/<id>.json`（仅当存在）；
3. 重写 `imports.jsonl`，逐行保留其它批次（不重排、不丢空行），原子 tmp + rename。

**不删除**：`~/.dsh` 下任何东西（原始会话、投影缓存都不动）；`.aurafolio/` 的其它文件；
账本文件本身（删到 0 条时保留 0 字节空文件，`imports/` 目录也保留）。若批次文件已丢失但账本记录还在，
回滚仍会清掉记录并报 `batchFiles:0`。

实测（pilot）：`removed={ledgerRecords:1,batchFiles:1,sessionIds:50}`，回滚后 `imports/` 为空、
`imports.jsonl` 0 字节；真实会话存储 353 个非活跃文件 SHA256 前后完全一致。

## 7. 安全边界

- 只读 `$DSH_HOME`：本工具对会话存储只有 `readdir` / `stat` / `readFile`；
- 写操作仅 `<workspace>/.aurafolio/imports/` 与 `<workspace>/.aurafolio/imports.jsonl`；
- 不读 `workspace.json`，不依赖 F5 / 页面桥 / 应用重启；任何工作区（含未注册）都可直接跑；
- 批次 id 做格式校验并断言删除目标位于 `imports/` 内，防路径穿越。

## 8. 规模与边界

- 真机试点：`E:\workspace\demo`，349 会话（354 个代际文件、约 274MB），`--preview` 463ms；
  `earliest=2026-08-14T14:33Z`、`latest=2026-11-28T18:15Z`、计划 7 批（50×6 + 43）。
- 假目录边界（`scripts/test-import-history.mjs`，120 个会话目录，工作区路径含空格与中文）：
  - `--preview`：`total=120`、`pageCount=3`、每页 50/50/20、`batches=[50,50,19]`、`truncatedBy="limit"`；
  - 第 3 页 20 条、`truncatedBy=null`；
  - `--time-budget-ms 0`：`total=0`、`scanComplete=false`、`truncatedBy="time"`；
  - 两批之间无重复 sessionId，回滚后原批次会话重新变为 eligible；
  - 结束哈希校验：假会话存储字节级不变。
- 大规模设计：`readdir`/`stat` 与投影缓存读取都受墙钟预算约束；`--batch` 扫描不完整即失败，
  `--preview` 则标注 `truncated` 并给出已发现数量。真机上 1000 会话的元数据读取约 1–2s。

## 9. 阶段二接口约定（语义提炼，尚未实现）

输入：一个批次文件 + 其中每个 session。读取路径：

```
join(batch.source.sessionsRoot, batch.source.projectKey, encodeSegment(session.sessionId), session.sourceFile)
```

（`encodeSegment` 规则同 §1.2；批次里的 `sessionId` 是解码后的真实 id。）

产物：对每条 session，由 agent 生成并写回批次文件：

```json
{
  "extraction": {
    "decisions": ["采用 append-only imports.jsonl 作为幂等依据"],
    "openQuestions": ["迁移后的 v4 会话是否应重复导入？"],
    "conclusions": ["DSH 会话文件是多帧 zstd，sync 解码只返回首帧"],
    "files": ["scripts/import-history.mjs", "docs/MEMORY-IMPORT.md"]
  },
  "extractionStatus": "done",
  "extractedAt": "2026-11-29T03:00:00.000Z",
  "extractedBy": "agent:<name>"
}
```

约定：

1. 四个字段都是**非空字符串数组**；`files` 用工作区相对路径、正斜杠（可移植），不要绝对路径。
2. `decisions` / `conclusions` 是可复用的结论性陈述，不是聊天记录摘抄；`openQuestions` 只放**未解决**的问题；
   `files` 是本会话实际创建/修改过的文件（不确定就不写，宁缺毋滥）。
3. 内容只来自该会话的原始事件；不得跨会话臆造。默认建议上限：每数组 ≤ 20 条、每条 ≤ 300 字。
4. 失败时写 `extractionStatus:"failed"` + `extractionError`（字符串），其余字段保持 `null`。
5. 幂等：重跑同一会话覆盖 `extraction*` 字段即可；**不得**修改 `sessionId` / `title` / `date` /
   `updatedAt` / `approxMessages` / `sourceFile` 等阶段一字段，也不得动 `imports.jsonl`。
6. 读会话：多帧 zstd 需逐帧解（见 §1.4）。可先只解首帧拿 `origin` / `parentSession` / `delegationDepth`，
   跳过 `origin:"subagent"` 的子代理会话（阶段一不区分，批次里都会出现）。
7. 预算：按 `approxMessages` 与 `bytes` 决定单会话是否分片；单批 50 条是候选清单的默认粒度，
   不是单次 agent 调用的粒度。

阶段二把上面的 extraction 作为独立 JSON 交给 `--apply` 写回 dossier（§12）；批次文件里的 `extraction*` 字段仍由语义提炼步骤维护，本 CLI 不改动它。

## 10. 产物一览

| 路径 | 作用 | 生命周期 |
|---|---|---|
| `<workspace>/.aurafolio/imports.jsonl` | 批次账本（幂等依据 + apply/unapply 回执） | 追加；回滚删对应行 |
| `<workspace>/.aurafolio/imports/<batchId>.json` | 候选批次 + 待提炼占位 | 回滚删除 |
| `<workspace>/.aurafolio/dossier.md` | 阶段二写入目标（`## 历史（导入）`） | 追加；`--unapply` 删除对应块 |
| `<workspace>/.aurafolio/backups/dossier-<ts>.md` | apply/unapply 前的 dossier 原字节 | 保留（审计/手动恢复） |
| `scripts/import-history.mjs` | 阶段一/二 CLI | 提交入库 |
| `scripts/test-import-history.mjs` | 边界/回归测试 | 提交入库 |

## 11. 验证

```bash
node --check scripts/import-history.mjs
node --check scripts/test-import-history.mjs
node scripts/test-import-history.mjs          # 30 项检查，全绿
node scripts/import-history.mjs --workspace E:\workspace\demo --preview

# 写回 / 撤销（任选一个隔离工作区验证）
node scripts/import-history.mjs --workspace <ws> --apply --batch <id> --extraction <json>
node scripts/import-history.mjs --workspace <ws> --unapply <id>
```

## 12. 写回 dossier（阶段二：`--apply` / `--unapply`）

阶段二把 agent 产出的提炼结果写进 `<workspace>/.aurafolio/dossier.md` 的固定小节
`## 历史（导入）`。工具只写 `.aurafolio/`；不读 `$DSH_HOME`，不改批次文件与阶段一字段。

### 12.1 输入与校验

```bash
node scripts/import-history.mjs --workspace <abs> --apply --batch <batchId> --extraction <extraction.json>
node scripts/import-history.mjs --workspace <abs> --unapply <batchId>
```

Extraction 文件：

```json
{
  "batchId": "pilot-p21-1",
  "entries": [
    {
      "sessionId": "session-14374591-72ee-4e88-a420-f8a0ae0cf4f6",
      "decisions": ["..."],
      "openQuestions": [],
      "conclusions": ["..."],
      "files": ["scripts/import-history.mjs"]
    }
  ]
}
```

- `batchId` 必须与 `--batch` 一致；`entries` 必须是数组。
- 每条 entry 的 `sessionId` 非空且不含换行；四个字段必须是字符串数组（数组可空，元素去空白后不能为空）。
- 同一 `sessionId` 在 entries 内重复 → 拒绝；四数组全空（只有 `files`）→ 拒绝，因为没有可写内容。
- 若 `.aurafolio/imports/<batchId>.json` 存在，entries 的 `sessionId` 必须属于该批次；批次文件不存在只记 warning（试点/合成 extraction 可用）。
- `files` 只校验，不写入 dossier。
- 错误 extraction（JSON 坏、形状错、`batchId` 不符、无可写内容）→ exit 2，零写入。

### 12.2 块格式

```markdown
<!-- import:pilot-p21-1 -->
- 结论一；结论二
  来源: session-14374591-72ee-4e88-a420-f8a0ae0cf4f6 · 2026-11-29
<!-- /import:pilot-p21-1 -->
```

- 每个 session 一个顶层 `- ` 条目；内容 = `conclusions`（非空时），否则 `decisions` + `openQuestions`，用全角分号 `；` 连接。
- 下一行恰好是 `  来源: <sessionId> · YYYY-MM-DD`；日期是**导入判定日**（本地日历日），不是会话日期。
- 整批一个块；只追加到 `## 历史（导入）` 节末尾，节不存在则在文件末尾创建；块外字节不改。
- `--unapply` 以两个标记为边界删除整块。

### 12.3 apply 的幂等与备份

- 同一 batch 的最后一条 applied/unapplied 记录是 applied → exit 3 `batch-already-applied`；dossier 里已有该批 marker 也拒绝。
- 写每条前扫描 dossier 全部 `来源:` 行；同一 `sessionId` 已存在即跳过（`skipped` / `skippedSessionIds`）。
- 本次实际写入 > 0 才改 dossier；全部跳过时 `entries:0` 且 `dossierBefore === dossierAfter`，仍写 applied 记录（该批已消费）。
- 改前把原字节复制到 `.aurafolio/backups/dossier-<UTC ts>.md`（毫秒 + 冲突后缀）；dossier 不存在时不写备份。
- 写入用同目录临时文件 + `rename` 原子替换；dossier 必须是合法 UTF-8，否则拒绝。
- 顺序：备份 → 原子写 dossier → 追加 ledger。ledger 追加失败时用原字节原子写回 dossier 再报错（exit 1），备份保留。
- applied 记录：

```json
{"type":"aurafolio.history-import-applied","batchId":"pilot-p21-1","entries":2,"dossierBefore":"<sha256>","dossierAfter":"<sha256>"}
```

### 12.4 `--unapply` 语义

- 从 ledger 找该 batch 最后一条 applied/unapplied 记录；无记录 → exit 3 `batch-not-applied`；最后一条是 unapplied → exit 3 `batch-already-unapplied`。
- 按 `<!-- import:<id> -->` … `<!-- /import:<id> -->` 定位整块（块必须位于 `## 历史（导入）` 内），备份当前 dossier 后删除该块并原子写回。
- 若该节是 apply 新建的、删块后为空：一并删除新建的节与分隔空行，使文件回到应用前字节。
- **写前校验**：候选文本的 sha256 必须等于 applied 记录的 `dossierBefore`；不等 → exit 3 `hash-mismatch`，dossier 与 ledger 都不写。
- unapplied 记录：

```json
{"type":"aurafolio.history-import-unapplied","batchId":"pilot-p21-1","entries":2,"dossierBefore":"<sha256>","dossierAfter":"<sha256>"}
```

`dossierAfter` 必须等于 applied 的 `dossierBefore`。零条目 apply（无块）仍可 unapply：hash 未变时只追加 unapplied 记录。
- 已 applied 的批次禁止 `--rollback`（exit 3 `batch-applied`）；先 `--unapply`。

### 12.5 失败时的不变量

1. 参数/extraction/ledger 校验全部发生在写入之前；失败时 dossier 与 ledger 字节不变。
2. 备份先于 dossier 替换；失败保留备份文件。
3. dossier 通过临时文件 + rename 替换，不会半写；临时文件在 finally 里删除。
4. ledger 追加位于 dossier 替换之后；追加失败会补偿写回旧 dossier，保持「ledger 记录 ⇔ dossier 块」一致。
5. unapply 候选必须与记录的 `dossierBefore` 哈希相等才写；否则零写入。
6. 不修改 `.aurafolio/imports/<batchId>.json`、不修改阶段一字段、不读写 `$DSH_HOME` / `~/.dsh`。
