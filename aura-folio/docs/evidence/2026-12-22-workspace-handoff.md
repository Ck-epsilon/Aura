# 工作区交接与 memory 接入移除验证

日期：2026-12-22（UTC+8），后续独立复查与补测更新至 2026-12-23。对象是当前工作树的**未提交源码**，不是已发布安装包。本轮把同工作区跨会话 memory 从 Folio 的产品接入中移除，改为在「交接」面板显式读取、编辑和保存工作区根的 `HANDOFF.md` 与 `AGENTS.md`；由官方指令加载器读取文件，不采集对话、不建索引、不注册记忆工具。

## 验证范围

真实运行证据使用隔离的官方 DSH `0.3.0-rc.4` Host、loader、session 和 agent loop：新官方 runtime 源码从新的隔离 profile 加载本次源码，fixture 在忽略目录 `.aurafolio/handoff-runtime/workspaces/w1`。模型端是本地确定性的回环 SSE，不是云模型；界面由 Playwright Chromium 驱动。没有使用或写入 live `~/.dsh` profile，也没有读取用户的旧 memory、导入档案或附件。

同一轮官方运行得到以下相互对应的证据：

- 浏览器在真实 Host 页面选中 fixture，通过中文界面创建、保存、重新读取两份文件；保存字节与编辑器输入一致，工作区只出现两份普通文件。另验证外部改盘后的陈旧保存返回 409、保留本地草稿且不覆盖外部字节，用户可选择明确覆盖或载回磁盘版本；页签切换和未保存离开提醒也通过。详见 `.aurafolio/handoff-runtime/ui-verification.json`。
- 浏览器发送中文消息后得到确定性回复 `HANDOFF_E2E_OK`；主模型请求有 7 条消息、34 个工具，memory 与 handoff 工具均为 0。请求的指令包含两份 fixture 文件的完整内容，`HANDOFF.md` 的 CRLF 末行在指令中保留。
- 官方持久会话的 seq 10 是 `user/message`，其 `data.source.kind` 为 `agent-instructions`，`baseline` 为 true；落盘指令与捕获的请求指令精确相等。候选顺序是 `HANDOFF.md`、`AGENTS.md`、`CLAUDE.md`，fixture 实际贡献范围只有前两项，指令共 11,217 字符，两份文件的 SHA-256 也已记录。以上数值来自严格断言脚本生成并再次核验的 `.aurafolio/handoff-runtime/agent-injection-evidence.json`（退出码 0），不是从截图目测。

官方加载器仍会按其既有规则纳入用户全局和父目录链，实测中也存在这些范围外的规则（包括真实工作区根的旧规则）。因此这里只证明 fixture 中两份文件被读取并进入请求，不宣称最终指令只有这两份文件，也不把环境里仍存的旧规则当作新设计。保存动作只改工作区文件，不修改已经发出的请求；未测试保存后立即影响正在进行的轮次、后续轮次、resume 或其他动态加载情形。

上述模型请求和持久会话证据是在后端与预设定稿时采集的。其后的多轮复查修复只涉及客户端文档状态、字节显示、旧 Electron 外壳的一处不可达分支和文档，没有修改交接服务端、官方加载器接法或预设；未为这些客户端修复重复发起模型请求。

## 自动化检查

运行日志在忽略目录 `.aurafolio/handoff-runtime/`，不是产品依赖或待发布资产。表中交接客户端与浏览器结果是多轮独立复查修复后、当前客户端源码的重新采集；Rust 结果对应未被后续修改的 Rust 源码。更早的日志保留作历史记录，不混作当前源码的结果。

| 检查 | 结果与边界 |
|---|---|
| `node aura-folio/scripts/test-handoff.cjs` | **14 checks passed**（最终重跑 `final-test-handoff.log`）。包括读写、冲突、边界和 Windows 目录 junction 实测不跟随、不替换。Windows 账户不允许测试创建文件符号链接，该用例打印 skip；测试工具把它计为 ok，不能据此声称实际走过了文件符号链接创建路径。 |
| `node aura-folio/scripts/test-handoff-presets.cjs` | **4 项 PASS**（最终重跑 `final-test-handoff-presets.log`）：standard、ptc、cordis 各保留官方 rc.4 行、只加入指令候选覆盖；bundle 保持四个有序 patch 并打包 preset。这里只验证静态配置，动态真 Host 只测了 standard。 |
| `node aura-folio/scripts/test-handoff-client.cjs` | **9 client checks passed**（`client-test-remount-draft2.log`）。测试加载真实 `client.js` 的组件工厂，由自制的最小 React hook 运行时驱动，**不是真实 React DOM 或浏览器**。除下面列出的旧路径外，新增检查真实卸载并重挂同一组件：已移出列表但仍有草稿的工作区、listed 非首位工作区、以及 `error + draftPreserved` 草稿仍可达、仍标未保存并保留页面级离开保护；明确丢弃或成功保存后才撤保护。旧检查覆盖跨工作区不串草稿、移出列表/最后工作区、作用域重读、双脏、失败重读保留、可读后恢复只读草稿、保存途中输入带新 revision、CRLF 与预算按实际保存字节。 |
| 隔离官方 Host + Playwright Chromium，更新后的真实界面 | 在最终客户端上重跑：原有完整流程 **51 项 PASS**（`ui-rerun-persistent-final.log`，`ui-verification.json`）：读写、冲突、覆盖/载回、页签草稿、重新读取确认、CRLF 往返和 API 拒绝。清空两个隔离 fixture 后，定向回归 **25 项 PASS**（`ui-regression-persistent-final.log`，`ui-regression-verification.json`）：实际把 A 的未保存草稿切到 B，确认提示前两边磁盘都为空，放弃后 B 与新文件干净且返回 A 也无残留；第一次保存已被真实 Host 接受并写盘，浏览器延迟交付该响应，期间继续输入在响应到达后仍显示、仍标未保存，第二次保存才写新输入并使用第一次响应的 revision；真实 CRLF 小文件显示 6 字节而非 LF 计数 4，65,537 字节的已保存 CRLF 大文件显示准确计数并出现每链 65,536 预算警告，重读不改盘。截图见 `shots/regression-01…04-*.png`。 |
| 隔离官方 Host + Chromium，多轮复查的恢复与移出路径 | **31 项 PASS**（`ui-recovery-persistent-final.log`、`ui-recovery-verification.json`，截图 `shots/recovery-01…06-*.png`）。真实页面在编辑器填入 AGENTS 草稿后，重读干净的 HANDOFF 不出现丢弃确认，AGENTS 仍标未保存，切回文字和磁盘字节均未丢；再让两份都脏，确认框只命名 HANDOFF 并说明另一份保留，确认真实 Host 响应后 HANDOFF 是磁盘新版且干净，AGENTS 草稿仍脏、未写盘。随后故意让浏览器的一次 documents 读取 `net::ERR_FAILED`：重读失败显示错误且保留 AGENTS 草稿，下一次 HANDOFF 真实重读成功后 AGENTS 草稿仍从恢复的 cache 保留，并可经真实保存返回 200、写盘字节正确。最后经官方侧栏工作区菜单「删除工作区」移除隔离 disposable w4：官方确认框说明只移出列表、文件夹与会话保留；确认后隔离 registry 不再列 w4，但面板仍显示该草稿和「这个工作区已从官方列表移除 / 它还有 1 份未保存草稿」，选择器明确标为「已移出列表的工作区」，两份磁盘文件字节未变；点「丢弃草稿并切换」才到现有 w1，草稿和移除提示消失。真实页面派发可取消 `beforeunload` Event 时，脏草稿阶段被取消（`defaultPrevented: true`），明确丢弃后不再取消。该测试的真实 HTTP 交互均有记录；非成功响应是三个 `/__aura/*` 路径（不是 handoff API）的 404，另有这次故意中断的 handoff documents 读取和控制台里的对应资源错误；handoff API 的成功响应均为 200，没有未捕获页面错误。 |
| 隔离官方 Host + Chromium，磁盘变不可读时保留草稿 | **26 项 PASS**（`ui-error-draft-persistent-final.log`、`ui-error-draft-verification.json`，截图 `shots/error-preserve-01…04-*.png`）。在 isolation w2 真正输入 AGENTS 草稿，再把磁盘上的 AGENTS 写成无效 UTF-8 字节；真实 documents 返回 200 但 AGENTS 是 error。干净的 HANDOFF 重读不要求丢弃另一份，AGENTS 标签仍是未保存；切到 AGENTS 后错误提示下显示精确原文的只读文本区，真实键盘不能改，没有保存/创建按钮，也无 save 请求。实测此阶段 `beforeunload` Event 被取消；重读该错误文档先确认，选继续编辑不改原文；切别的 workspace 弹丢弃确认且选择器留原处；恢复有效 AGENTS 后重读 HANDOFF，原稿回到可编辑的未保存状态，只有点击保存才真实 200 并写盘精确字节。再输入第二份草稿、重复不可读路径并明确选择「丢弃草稿并重读」，之后无只读稿/未保存标记/保护，恢复磁盘后可重读且不复活已丢弃的稿。此脚本所有 handoff API 响应均 200，`pageerrors: []`；其他三个 `/__aura/*` 404 与对应控制台资源错误仍单独记录。 |
| 隔离官方 Host + Chromium，真实主面板卸载再挂载 | **21 项 PASS**（`ui-remount-final.log`、`ui-remount-verification.json`，截图 `shots/remount-01…04-*.png`）。实际点击官方主面板「插件」，`.auraf-handoff` DOM 从 1 个变为 0 个（真的卸载），此时真实 `beforeunload` Event 仍被取消；点回「交接」后，listed 非首位 w2 仍选回 w2，之前活动的 AGENTS 普通草稿原文/可编辑/未保存标记/保护都在，磁盘未被导航写改；随后显式保存返回 200 才写盘并撤保护。再在 disposable w4 输入第二个草稿，经官方菜单移出工作区并确认隔离 registry 不再列它；仍挂载时保护在，点「插件」后 DOM 为 0 且保护仍在；点回「交接」自动选中 w4 的「已移出列表的工作区」，原稿精确可见、可编辑、dirty、移除告警与保护都在，文件未重写且没有额外 save；明确「丢弃草稿并切换」后才清稿、撤保护。该次真实 HTTP 记录为 6 次 documents（5 次 200；重挂已移出 w4 后的自动刷新 1 次 404，因为官方不再登记该 ws，catch 保留页面快照/草稿）、1 次 save 200，另有三个 `/__aura/*` 404；无未捕获页面错误。复核者还独立实跑了保存后卸载/重挂仍显示已保存值且 clean、确认丢弃后不复活旧稿的纯 Node 驱动。 |
| `folio-desktop/src-tauri`：`cargo test --locked --lib` | **141 passed，0 failed，1 ignored**（最终日志 `cargo-test-lib-final2.log`）。最终源码在 `cargo fmt --all -- --check` 下退出码 0。 |
| `launcher-tauri`：`cargo test --locked` | **142 passed，0 failed，1 ignored**（最终日志 `cargo-test-launcher-tauri-final4.log`）。最终源码的 `cargo fmt --all -- --check` 退出码 0。一次重跑在 tauri-build 复制先前生成的只读 `target/debug/docs` 资源时收到访问拒绝；仅清除这些生成副本的只读属性后重跑通过，没有修改源文档或系统 ACL。 |
| Electron launcher/release/window-actions Node 测试 | **20 passed，0 failed**（清理旧写分支后重跑 `desktop-node-tests-after-dead-branch-removal.log`）。`test-bridge` 的 6 组只读 read/stat 断言、无写协议，`test-scope` 的已删写作用域检查与 `test-update` 均重跑通过。 |
| 其他受影响 JavaScript 回归与语法 | 先前通过的 `test-rail-actions` ALL PASS 87、`test-rail-loop` 35、`test-loop` 173、`test-dsh-compat` 8，及 cardea/cardea-rows、theme-prefs、core-time 结果仍对应未再改动的输入。修复后重新对 `launcher/main.js`、`packages/handoff/client.js` 与新客户端测试做 `node --check`，3 项退出码 0。 |

最终清理还删除了 `folio-desktop/src-tauri/src/anchored.rs` 中已不再被 bridge 调用或可达的旧 memory 写入、替换、清理与回滚原语及其专属测试；保留的只是 bridge 实际使用的读取、stat、外部打开 pin 与路径安全检查。`store.rs` 删除仅服务旧 bridged 字节写入的辅助函数，保留与本任务无关的普通应用状态持久化。旧 memory 插件目录、脚本和接入已删除；历史发布记录和旧产物的内容不重写，也不表示当前源码仍接入 memory。

## 独立复查后的修复

一名只读独立复查者在多轮分别审查了源码、文档与测试。第一轮指出两处客户端状态缺陷和若干文档不准确：切换工作区时旧组件状态的草稿可能被缓存到新工作区；保存响应可能用已发送快照覆盖请求期间的新输入；编辑器字节数低估 CRLF；`maxBytes` 被误写成单文件上限；旧 Electron/Tauri 的只读 `read` / `stat` 被误写成受注册根限制。第一轮没有发现交接后端的新缺陷，并指出旧 Electron 批处理中有一条已不可达的写刷新分支。

第一轮的客户端修复把文档快照与所属工作区绑定，切换渲染和缓存只使用匹配工作区的快照；保存响应只确认已发送快照的 `saved` 与 revision，若编辑器内容已变则保留新文本和 dirty 状态，下一次保存基于刚返回的 revision。`documentBytes` 按保存时会写出的换行序列计数；预算警示与编辑器字节读数都用它。旧的写刷新分支已删；旧 Electron/Tauri 未新增任何读或写权限，当前 `folio-desktop` 与已移除的旧 memory 写入协议没有混同。`DETAIL.md`、`WRITE-SCOPES.md` 的术语已随之更正。

**第二轮复查又发现两处仍会静默丢掉未保存草稿的客户端缺陷**，不是旧 memory 的设计依据，也不是仅测试缺口：

- 原「重新读取」只检查全局是否有草稿。AGENTS 脏而当前 HANDOFF 干净或读取报错时，重读 HANDOFF 不提示却会清空 AGENTS；两份都脏时提示也只说替换 HANDOFF，确认后却清两份。现在只为当前文档请求确认并仅删除目标文档的草稿 cache 与冲突；草稿按工作区和文档分别保留，重读请求期间仍保留同工作区的文档快照；读取失败时保留并可恢复其他脏草稿的 cache。确认文案明确说明另一份会保留。
- 原来自动跟随官方工作区列表的 effect 在 active 工作区被移除时直接切到首个工作区，把仍有草稿的 A 隐藏为选择器不可达的 cache，并撤下离开保护。现在只有无脏草稿时才自动切走；带脏草稿的已移除工作区继续显示其文档和「已移出列表的工作区」，明确提示草稿只在本页、没有写盘或丢弃，并提供留在当前或明确丢弃再切换。最后一份工作区被移除时也保留渲染，直到明确丢弃。列表变化本身不写盘、不清草稿。

第二轮修复后，7 项 hook-runtime 检查与上述真实 Host 恢复/移出流程覆盖了这两处缺陷、失败路径和明确丢弃后的保护撤下，但复查者随后仍找出两条会静默丢稿的路径：

**第三次复查指出另一份文档变不可读时仍会丢稿。** 若成功的 documents 响应中，未保存草稿所在的另一份文档变成 `incoming.error`（非 UTF-8、符号链接、目录或超限），旧 error 分支会把它当作新错误文档并用空值覆盖 cache。现在有缓存草稿的 error 文档仍保留精确原文、原基准 revision、dirty 标记及页面级保护；界面在错误提示下显示原文的**只读**文本区，明确说明草稿只在这个页面、重读会先确认，不提供保存/创建按钮，也不能键入，因为不可读磁盘文件不是可写目标。重读此错误文档只在该文件上先确认；若之后该文件恢复可读，下一次成功响应把缓存原文恢复为可编辑的未保存状态，只有用户显式保存才写盘。明确丢弃才删除缓存，正常重新读取或重挂不复活它。对应 `client-test-final4.log` 的 8 项 hook-runtime 检查与 `ui-error-draft-final.log` 的真实错误路径 26 项检查通过；这些是在下一次修改之前采集的日志，最终源码上的复跑见上表。

**第四次复查指出切换官方主面板时正常卸载会丢草稿及其保护。** 官方 `AppFrame` 按活动主面板渲染，切换「插件」等面板会卸载 `HandoffPanel`，再点回「交接」重新挂载。旧实现的选中工作区、活动页签、文档快照和 `beforeunload` 监听都是组件局部状态；卸载会撤下保护，重挂会重置为首个工作区。若 A 已从官方列表移出且唯一草稿在 cache，A 不再在官方列表中，重挂后选择器不可达它；若非首位 listed B 有草稿，重挂会暂时切到首项，虽仍能手动选回 B，但期间标为干净且保护消失。现在当前页面有一个模块级会话快照（工作区、活动文档、已加载文档）和以草稿缓存内容驱动的页面级保护：有草稿时即使 `HandoffPanel` 不在 DOM 也保留同一个 unload 监听，只有明确保存并变干净或明确丢弃导致缓存清空才撤下。挂载时只从当前会话选中的工作区及仍在该 ws 的草稿缓存恢复，cache 的最新原文和基准覆盖旧快照，因此不跨 ws 串稿，也不把已保存、已丢弃或已清空的旧快照复活；普通的后台刷新仍会在恢复后进行并用真实磁盘/错误响应校正。已移出但有草稿的工作区在重挂时自动选回其本地草稿并显示原有「已移出列表的工作区」警告；没有草稿的已移出项仍自动切到首个现有项。草稿仍只是这个页面的内存，不跨新页面/窗口、刷新、关闭或崩溃恢复。

第四轮修复后的最终源码：hook-runtime **9 项通过**（`client-test-remount-draft2.log`），除新增真实卸载/重挂的三种草稿路径外，旧 8 项均通过；真实官方隔离 Host 的主面板导航与移出流程 **21 项通过**（`ui-remount-final.log`、`ui-remount-verification.json`），包括 `.auraf-handoff` 真实脱离 DOM 时保护仍生效、重挂后 listed 草稿可继续显式保存、removed 草稿可见可编辑且磁盘未写；随后 final 源码的 26、51、25、31 项真实浏览器回归均再次通过，见上表。

对这版最终客户端，只读复查者又实跑了最新 9 项 hook-runtime 检查，并用其自己编写、不复用测试断言的纯 Node 驱动验证：普通草稿保存成功后保护撤下，卸载/重挂仍回原 ws/活动文档并显示已保存值且为 clean；再输入第二稿、确认重读并成功取回磁盘版本后也是 clean 且无保护，再次卸载/重挂不复活旧稿。其源码检查确认缓存键仍为 ws×文档、恢复只收仍缓存的当前会话文档、保存仍走原 revision/409 规则、成功 reload/保存的清理同链撤保护；对上一轮 removed 卸载路径判断已闭合，未发现新的实质反例。该复查范围是源码、hook-runtime 与阅读真实浏览器记录；复查者没有独立启动官方 rc.4 Host/Chromium，也没有独立重跑 Rust、后端或模型请求，真实浏览器计数和模型证据仍以本记录中的实际运行/采集为据。这只是对已列出路径和边界的复核，不称已证明不存在其他缺陷或已完成全面验收。

## 尚未验证或交付

- **没有部署到 live Folio。** 当前 `127.0.0.1:36838` 的 live GUI/Host 仍是改动前的 memory 版本；本轮没有停止、重启或改写 live Host/profile，也没有在真实 live Folio 窗口进行验收。隔离验收用的 Host 和回环模型服务已停止，不影响 live 端口。
- **没有重新打包、签名或发布。** 现有 release 记录、安装器、便携产物和图标等历史产物不是本次源码的构建结果；源码已验证不等于用户已经装上并运行了新版。
- 未使用真实云模型，未测试 live 用户工作区写入，未动态验证 ptc/cordis、其他官方 preset、续轮、resume 或真正的跨进程同时写入；文件符号链接创建也未实测。已通过的隔离 UI、官方指令注入和单元/回归检查不覆盖这些缺口。
- 未声称实测了 headless Chromium 的原生离开确认弹框：真实页面派发可取消的 `beforeunload` Event 已确认 dirty 时被取消、明确丢弃后不再取消，hook runtime 也检查了监听器的注册与移除；但诊断 `probe-beforeunload.log` 中 headless 的 `page.close(run_before_unload=True)` 没有呈现 dialog，页面直接关闭。原生浏览器是否显示提示由浏览器决定，不能用该 headless 诊断声称其已实际弹出或用户已点击。
- 用户既有的 `.aurafolio/memory`、历史导入资料和附件明确保留，未读取、迁移、改写或自动删除；删除产品功能不是删除这些个人历史数据。
