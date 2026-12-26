# Cardea 台账行摘要与未记时占位隐藏（2026-12-26）

## 反馈与原因

- 用户希望在简洁模式的折叠台账里，每条记录不只有序号、名称和箭头，还显示一点内容。实际检查 `cardeaDensityOf`：compact 的 `showText` 和 `showReasoningPreview` 为假，折叠行因此只有已有 `item.preview` 却从不渲染。修复复用已有预览：思考取正文规范化后的开头（最多 200 字符），工具取参数要点，其他过程项取正文摘要；不是另造摘要，也不是严格按换行切首行。正文仍只在展开后出现，没有预览的行不补写内容。
- 用户随后指出类别行仍出现“未记时”，怀疑合并遗漏。核对提交与工作树后确认：上一轮只把 `7486c99`（`fix(cardea): hide unmeasured timing placeholders`）提交在 `cardea-hide-untimed` 分支，既未合入 main，也未同步安装副本；不是 merge 丢改动。本会话在主工作树执行 `git merge --no-ff --no-edit cardea-hide-untimed`，得到 main 合并提交 `82e99cf36ebebfa471bf76bc9e3c3072c4a448b0`，父提交为 `914dd8c01614eb02af98670ab9b27edee58bbfd5` 和 `7486c99c7c825866164086f7793f8ebd62f6428c`。主线在合并后跑过 `node --check`、`test-cardea.cjs`、`test-cardea-rows.cjs`，均通过；功能工作树随后 fast-forward 到该提交，再叠加行摘要修改。

## 源码与行为

- `aura-folio/packages/cardea/lib/client.js`，`BUILD = '2026-12-26T17:27'`。`showText` 对 compact、standard、detailed 都为真，只保留 verbose 让给 DSH 原生视图；compact 的 `showReasoningPreview` 为真，standard/detailed 仍按 `settledReasoningPreview`，显式传入 `showPreview:false` 或 `showReasoningPreview:false` 的独立渲染仍可关闭摘要。
- 简洁模式仍由 `showMeta:false` 隐藏条目耗时、绝对时钟、实时细节与失败文字，类别只在有可信测量时显示组级时长；无实测的组级时长、无时间锚点的序号不渲染。标准/详细模式的计时与显隐规则未改。
- 条目原本已有 `.dcg-item-text` 的单行省略样式。首次安装在 17:22 构建上展开“思考”后，真实画面出现布局回归：预览以 `flex-basis:auto` 抢占宽度，把条目名从“思考”压成“思”。因此 17:27 把 `.dcg-item-text` 改为 `flex:1 1 0`：预览只占名称和元数据排完后的剩余宽度；名称仍完整显示，过长预览继续以省略号截断。没有改动菜单、折叠、计时逻辑或其它组件。
- `README.md` 的简洁/标准模式表、行内线索、测试范围和安装验证入口同步更新。此前 2026-12-25 的证据与旧 build 的历史读数保留不改。

## 自动检查

在工作树 `E:\workspaces\Aura-repo\.agents\worktrees\cardea-row-preview\aura-folio` 的上一级仓库根运行：

```powershell
git diff --check
& 'E:\software\node-v24.22.3\node.exe' --check 'aura-folio\packages\cardea\lib\client.js'
& 'E:\software\node-v24.22.3\node.exe' 'aura-folio\scripts\test-cardea.cjs'
$env:NODE_PATH = 'E:\workspaces\Aura-repo\aura-folio\folio-desktop\node_modules'
& 'E:\software\node-v24.22.3\node.exe' 'aura-folio\scripts\test-cardea-rows.cjs'
```

最终构建的退出码均为 0；逻辑脚本输出以 `PASS` 开头，布局脚本输出 `PASS Cardea rows: static rows stay non-interactive; expandable rows and bulk controls are keyboard buttons; ordinals and ranges are visible without an ordering legend`。新增断言覆盖：

- `compact.showMeta === false && compact.showText === true && compact.showReasoningPreview === true && compact.showLiveDetail === false`。
- 独立 `ItemRow`／`CategoryBody`：紧凑行显示 preview、转义 HTML、不渲染完整正文或条目耗时；`showText:false`、`showPreview:false` 分别仍能关闭；真实数据里的思考预览只含开头、不含尾部正文，未记时行没有“未记时”或计时、序号占位。
- 经真实 `react-dom/server` 渲染的 `TurnStatusView`：compact/standard/detailed 都保留条目摘要，紧凑模式仍按密度隐藏条目元数据。
- 样式断言 `.dcg-item-text{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`，防止预览再次挤掉条目名。

## 本机安装与真实窗口

- 同步前安装副本：`C:\Users\cxk\AppData\Local\Folio\packages\cardea\lib\client.js` 是 `2026-12-25T21:34`，SHA-256 `7A092EE1E98B43AD0F90502CA9CCBDD78D6B3E118EDC69547C1870BA813AE487`；README SHA-256 `8FFCA31FD96080579A03E36DBD50946249EE60B7369EE3D7157614B3B36F6648`。两者已备份到 `E:\workspaces\Aura-repo\.aurafolio\installed-cardea-before-fix-20261226-1722\`，该目录不在仓库版本控制中。
- 只同步安装目录的 `lib/client.js` 与 `README.md`，没有停止或重启 Host、没有改会话数据、没有改其它安装文件。最终源文件与安装副本逐字节哈希一致：client SHA-256 `C11436FA3A8A5B16AB64F2E8713A3EE8AEA4A4E4B591C6BA78A7669345C656C3`；README SHA-256 `E4D693927613E752849E83DFFB85AECEA8D8B9B93848C2AED2FB4AFEBD6A9284`。对安装后的 client 运行 `node --check` 通过，并从文件读到 `BUILD = '2026-12-26T17:27'`。
- 在实际 Folio 窗口后台重新载入后，可访问性树里的折叠行从旧的 `思考 本组运行总时长未记时 #1–#304 ×124`、`上下文注入 本组运行总时长未记时 #2–#295 ×16` 变为无计时文本的 `思考 #1–#281 ×93` 等；同次类别控件中没有“未记时”。在窗口展开“思考”，真实可访问名给出 `#281 思考 …`、`#277 思考 …` 等单行摘要，完整正文不在折叠行；截图确认预览被省略号截断。17:22 首版的截图里左上条目名只剩“思”，17:27 修订后同一位置恢复完整“思考”，同时仍显示省略的摘要。截图包含会话内容，只保存在本机 `.aurafolio/cardea-row-preview-crop.png`（回归）与 `.aurafolio/cardea-row-preview-fixed.png`（复核），未随仓库提交。
- 以上实际窗口复核覆盖安装副本载入、类别未记时占位消失、思考类别展开及名称/单行摘要的实际排版。未逐条打开所有摘要验证完整正文，也未把本地改动说成推送、发布或新的安装器构建。

## 本地提交与合入

- 功能分支 `cardea-row-preview` 的提交是 `4ffd802657ea554b651e948f0d102aa96a44e654`（父提交 `82e99cf36ebebfa471bf76bc9e3c3072c4a448b0`），提交标题为 `feat(cardea): show compact ledger row previews`。
- 合入时 main 已在本轮前一个 hide 合并之后前进到 `c62209f41cd5cc300a21c6950125e62cbeff6a4c`（角色子智能体预设），不是仍停在 82e99cf。主工作树随后执行 `git merge --no-ff --no-edit cardea-row-preview`，生成合并提交 `90e89ef80a2f32cf5314c5caf2e537ccf97caee6`，两个父提交为 `c62209f41cd5cc300a21c6950125e62cbeff6a4c` 与 `4ffd802657ea554b651e948f0d102aa96a44e654`；无冲突，原有新 main 改动保留。
- 合并后的 main 工作树再次通过 `node --check`、`test-cardea.cjs`、`test-cardea-rows.cjs` 与 `git diff --check HEAD^1 HEAD`；`git status --porcelain --untracked-files=no` 为空。main 工作树的 client/README 与已同步安装副本的 SHA-256 仍分别相同：`C11436FA3A8A5B16AB64F2E8713A3EE8AEA4A4E4B591C6BA78A7669345C656C3`、`E4D693927613E752849E83DFFB85AECEA8D8B9B93848C2AED2FB4AFEBD6A9284`。
- 这一步只更新了本地 main、功能分支和当前本机 Folio 安装副本；没有 `git push`、没有发布或标签，也没有生成安装器。
