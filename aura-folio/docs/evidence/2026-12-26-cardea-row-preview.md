# Cardea 台账行摘要与未记时占位隐藏（2026-12-26）

## 反馈与原因

- 用户希望在简洁模式的折叠台账里，每条记录不只有序号、名称和箭头，还显示一点内容。实际检查 `cardeaDensityOf`：compact 的 `showText` 和 `showReasoningPreview` 为假，折叠行因此只有已有 `item.preview` 却从不渲染。修复复用已有预览：思考取正文规范化后的开头，工具取参数要点，其他过程项取正文摘要；不是另造摘要，也不是严格按换行切首行。
- 预览上限为规范化后的 200 个 UTF-16 码元。原文（规范化后）不超过 200 字符时，整段文字就是这一行预览；超过上限时只有开头进入预览，其余仅在展开正文中。短正文因此可能整段可见，这不是把长正文泄漏进来。展开数据的读取与截断规则没有因为预览而删除。
- 用户随后指出类别行仍出现“未记时”，怀疑合并遗漏。核对提交与工作树后确认：上一轮只把 `7486c99`（`fix(cardea): hide unmeasured timing placeholders`）提交在 `cardea-hide-untimed` 分支，既未合入 main，也未同步安装副本；不是 merge 丢改动。本会话在主工作树执行 `git merge --no-ff --no-edit cardea-hide-untimed`，得到 main 合并提交 `82e99cf36ebebfa471bf76bc9e3c3072c4a448b0`，父提交为 `914dd8c01614eb02af98670ab9b27edee58bbfd5` 和 `7486c99c7c825866164086f7793f8ebd62f6428c`。主线在合并后跑过 `node --check`、`test-cardea.cjs`、`test-cardea-rows.cjs`，均通过；功能工作树随后 fast-forward 到该提交，再叠加行摘要修改。

## 源码与行为

- `aura-folio/packages/cardea/lib/client.js`，`BUILD = '2026-12-26T17:36'`。`showText` 对 compact、standard、detailed 都为真，只保留 verbose 让给 DSH 原生视图；compact 的 `showReasoningPreview` 为真，standard/detailed 仍按 `settledReasoningPreview`，显式传入 `showPreview:false` 或 `showReasoningPreview:false` 的独立渲染仍可关闭摘要。
- 简洁模式仍由 `showMeta:false` 隐藏条目耗时、绝对时钟、实时细节与结构化失败摘要，类别只在有可信测量时显示组级时长；无实测的组级时长、无时间锚点的序号不渲染。标准/详细模式的计时与显隐规则未改。
- 条目原本已有 `.dcg-item-text` 的单行省略样式。首次安装在 17:22 构建上展开“思考”后，真实画面出现布局回归：预览以 `flex-basis:auto` 抢占宽度，把条目名从“思考”压成“思”。因此 17:27 把 `.dcg-item-text` 改为 `flex:1 1 0`：预览只占名称和元数据排完后的剩余宽度；名称仍完整显示，过长预览继续以省略号截断。没有改动菜单、折叠、计时逻辑或其它组件。
- 恢复预览后的独立只读复核发现，17:27 也把 `model-retry` 原本拼在 `preview` 里的结构化失败 `code`/`message` 带进了紧凑行。17:36 为过程项增加了 `compactPreview`：重试的紧凑摘要只含 `第 N 次重试`，`ItemRow` 在 `showMeta:false` 时用它取代完整预览（包括 title），所以失败代码和消息都不出现在紧凑折叠行；标准/详细仍保留原有失败预览，展开正文也仍保留失败细节。其它类别的预览规则不变。
- 复核同时指出旧证据把“长正文尾部被预览省略”写成了所有正文都只在展开后出现。短正文可以整段作为一行摘要（最多 200 字符）；README 与此证据已改为准确的范围，并加入 14 字符、恰好 200 字符、201 字符及紧凑失败重试的边界断言。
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

17:36 最终构建的退出码均为 0；逻辑脚本输出以 `PASS` 开头，布局脚本输出 `PASS Cardea rows: static rows stay non-interactive; expandable rows and bulk controls are keyboard buttons; ordinals and ranges are visible without an ordering legend`。断言覆盖：

- `compact.showMeta === false && compact.showText === true && compact.showReasoningPreview === true && compact.showLiveDetail === false`。
- 独立 `ItemRow`／`CategoryBody`：紧凑行显示 preview、转义 HTML、与摘要不同的正文仍折叠、条目耗时仍隐藏；`showText:false`、`showPreview:false` 分别仍能关闭；未记时行没有“未记时”或计时、序号占位。
- 经真实 `react-dom/server` 渲染的 `TurnStatusView`：compact/standard/detailed 都保留条目摘要，紧凑模式仍按密度隐藏条目元数据；长思考预览只含 200 字符开头与尾部隔离；短思考的预览可以就是整段原文；200/201 字符边界成立。
- 真实 `model-retry` 节点（`failure:{code:'rate_limit', message:'Rate limit reached; try again in 20s'}`）经真实 `TurnStatusView` 的紧凑展开类别只显示 `第 1 次重试`，markup 不含失败代码或消息；标准密度仍显示旧详情；收集到的正文仍留有失败细节。
- 样式断言 `.dcg-item-text{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`，防止预览再次挤掉条目名。

## 本机安装与真实窗口

- 同步前安装副本：`C:\Users\cxk\AppData\Local\Folio\packages\cardea\lib\client.js` 是 `2026-12-25T21:34`，SHA-256 `7A092EE1E98B43AD0F90502CA9CCBDD78D6B3E118EDC69547C1870BA813AE487`；README SHA-256 `8FFCA31FD96080579A03E36DBD50946249EE60B7369EE3D7157614B3B36F6648`。两者已备份到 `E:\workspaces\Aura-repo\.aurafolio\installed-cardea-before-fix-20261226-1722\`，该目录不在仓库版本控制中。
- 17:27 的首次修订（client SHA-256 `C11436FA3A8A5B16AB64F2E8713A3EE8AEA4A4E4B591C6BA78A7669345C656C3`，README `E4D693927613E752849E83DFFB85AECEA8D8B9B93848C2AED2FB4AFEBD6A9284`）曾在实际窗口重载观察。复核修订前另存到了 `.aurafolio\installed-cardea-before-review-fix-20261226-1736\client.js`（同 C114…）和 `README.md`（同 E4D…），可回退到只有布局修订的版本。
- 最终 17:36 安装副本只同步 `lib/client.js` 与 `README.md`，没有停止或重启 Host、没有改会话数据、没有改其它安装文件。源文件与安装副本逐字节一致：client SHA-256 `4B7A9D55A863659504A1C47709A6285C241AA3E6BCDE9637B39E3DAB180A5F0B`；README SHA-256 `FBB308EF9A782C4BE8D60E469D488DC7306D5312AE1892B2126998663C1B90DE`。对源文件与安装后的 client 运行 `node --check` 通过，并从安装文件读到 `BUILD = '2026-12-26T17:36'`。
- 17:27 在实际 Folio 窗口后台重新载入后，可访问性树里的折叠行从旧的 `思考 本组运行总时长未记时 #1–#304 ×124`、`上下文注入 本组运行总时长未记时 #2–#295 ×16` 变为无计时文本的 `思考 #1–#281 ×93` 等；同次类别控件中没有“未记时”。在窗口展开“思考”，真实可访问名给出 `#281 思考 …`、`#277 思考 …` 等单行摘要；截图确认预览被省略号截断，较长正文的尾部不在折叠行。17:22 首版的截图里左上条目名只剩“思”，17:27 修订后同一位置恢复完整“思考”，同时仍显示省略的摘要。截图包含会话内容，只保存在本机 `.aurafolio/cardea-row-preview-crop.png`（回归）与 `.aurafolio/cardea-row-preview-fixed.png`（复核），未随仓库提交。
- 17:36 的复核修订安装后没有再次刷新用户窗口：可访问性读取显示用户正在另一会话的输入框中有未发送文字，为不打扰用户，未发送刷新键。17:36 的紧凑重试边界与短正文范围由“与安装副本同字节的源码”经真实 React 渲染测试及哈希确认；实际窗口的摘要/名称排版证据是 17:27 版本，最新修订预计在用户下一次正常重载后载入。未把这一步说成已完成对最新 build 的窗口交互复核。
- 以上实际窗口复核覆盖类别未记时占位消失、思考类别展开及名称/单行摘要的实际排版。未逐条打开所有摘要验证，也未把本地改动说成推送、发布或新的安装器构建。

## 本地提交与合入

- 首版功能分支 `cardea-row-preview` 的提交是 `4ffd802657ea554b651e948f0d102aa96a44e654`（父提交 `82e99cf36ebebfa471bf76bc9e3c3072c4a448b0`），提交标题为 `feat(cardea): show compact ledger row previews`。
- 首次合入时 main 已前进到 `c62209f41cd5cc300a21c6950125e62cbeff6a4c`（角色子智能体预设）。`git merge --no-ff --no-edit cardea-row-preview` 生成 `90e89ef80a2f32cf5314c5caf2e537ccf97caee6`，两个父提交为 `c62209f41cd5cc300a21c6950125e62cbeff6a4c` 与 `4ffd802657ea554b651e948f0d102aa96a44e654`；无冲突，原有新 main 改动保留。之后 `6da7a8f` 补记了那次交付证据。
- 独立复核后，main 又收到了 `fb3f2b61329856b8768209a7d7282ae76d12aa0d`（外部链接默认浏览器修复）；功能分支先 fast-forward 到该提交，再以 `5366300c4995863106db9e76cb2f4e912b5dab7a` 提交 17:36 的紧凑重试、短正文边界与文档修正（父提交 `fb3f2b61329856b8768209a7d7282ae76d12aa0d`），标题为 `fix(cardea): keep retry failures out of compact previews`。
- 随后主工作树执行 `git merge --no-ff --no-edit cardea-row-preview`，得到合并提交 `5e853a7b6aac50abac7caf36e24859539d2dc51e`，两个父提交为 `fb3f2b61329856b8768209a7d7282ae76d12aa0d` 与 `5366300c4995863106db9e76cb2f4e912b5dab7a`，无冲突。合并后的 main 再次通过 `git diff --check HEAD^1 HEAD`、`node --check`、`test-cardea.cjs` 与 `test-cardea-rows.cjs`；跟踪文件状态干净，main 的 client/README 与安装副本最终 SHA-256 仍分别为 `4B7A9D55A863659504A1C47709A6285C241AA3E6BCDE9637B39E3DAB180A5F0B` 和 `FBB308EF9A782C4BE8D60E469D488DC7306D5312AE1892B2126998663C1B90DE`。随后仅追加本回执文档，不改代码或安装文件。
- 这些步骤只更新本地 main、功能分支和当前本机 Folio 安装副本；没有 `git push`、没有发布或标签，也没有生成安装器。
