# 2026-12-24 术语化发送 UI 复核（隔离副本，无 pstack）

这是对 `@aurafolio/terminologize` 的 **隔离 UI/Host 状态机验收**，不是真实模型质量评测。临时复制的 profile（不是 live `~/.dsh`）中已移除 `dsh-pstack`；隔离 Host 的 bundle 列表只有 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@aurafolio/bundle`，页面模型只有 `Deterministic Loopback`，扫描到的 pstack 按钮标签为空。浏览器通过 CDP 操作真实 Web 控件；最终环境记录在 [result-final-ui-environment.json](terminologize-eval/ui-mock-2026-12-24/results/result-final-ui-environment.json)（capturedAt `2026-12-23T19:14:09.103Z`，即北京时间 2026-12-24 03:14:09）。

14 次最终脚本调用均 exit 0；[verification.json](terminologize-eval/ui-mock-2026-12-24/verification.json) 对最终结果做了 19 条断言（全部通过）并登记 21 个文件的 SHA-256。`pstackButtonLabels=[]` 只说明隔离 profile 的 UI 没有该入口；在上述隔离验收期间它不表示 live profile 已卸载 pstack。此后用户单独授权，已于 2026-12-24 20:11 +08:00 卸载真实 `dsh-pstack`；见[live pstack 卸载记录](2026-12-24-folio-terminologize-live-uninstall.md)。

## 1. 隔离环境与工具边界

- 隔离 Host：`http://127.0.0.1:16976`，临时复制的 home/profile；本次 Host 启动时 bundle 列表不含 `dsh-pstack`。live `http://127.0.0.1:25287` 和 live `~/.dsh` 在本轮未被更改、重启或导航。
- 模型：确定性的 loopback server，没有真实模型质量结论；只观测请求顺序、消息内容中的提示边界、页面状态、输入框和持久化状态。
- 浏览器：使用同一隔离 Host 的实际 Web 页面，CDP 键盘/鼠标输入；不是直接调用候选函数。
- 原始结果：`docs/evidence/terminologize-eval/ui-mock-2026-12-24/results/result-*.json`；mock 请求日志：同目录上一级 `mock-llm-requests.jsonl`；本轮确认过的截图是下列带 `2026-12-24` 日期的图片。

![开启术语化后第一次发送只出现确认提示；底部只有“术语化”和 Deterministic Loopback，没有 pstack 入口](assets/terminologize/2026-12-24-terminologize-prompt.png)

![确认后处于 sharpen 阶段；输入框仍是原稿，中间稿不写回](assets/terminologize/2026-12-24-terminologize-sharpen.png)

![两阶段完成后只写回最终稿，提示“请检查后自行发送”](assets/terminologize/2026-12-24-terminologize-final-draft.png)

![第二阶段上游失败时保留原稿并显示失败原因，没有发送](assets/terminologize/2026-12-24-terminologize-failure.png)

![仅空白正文触发同一阶段的一次协议重试后的最终稿；修改后的提示未对外显示](assets/terminologize/2026-12-24-terminologize-retry.png)

## 2. 最终逐项结果

每条记录都是本轮隔离运行时最终结果；计数是相对运行开始时的增量。不同脚本使用唯一草稿并核对模型请求计数，避免把旧会话内容误当成本次成功。初次 `test-default` 因等待旧会话文本可能提前返回，改为“唯一草稿 + 新请求计数增量”后重跑；下面只采用最终记录。

| 场景 | 最终观测 | 最终证据 |
| --- | --- | --- |
| 默认关闭的普通发送 | 初始 `toggle=false`、草稿为空；点击发送后 `ordinary` +1、无 reframe/sharpen，草稿清空，开关保持 `false`。唯一草稿收到了新回复。 | `results/result-default.json`；`shot-default-off-sent.png`（运行时，未入库） |
| 3 秒无操作 | 开启后按 Enter，`promptShownAtMs=26` 出现确认；`clearedAtMs=3040` 清除并 `originalWasSent=true`。`ordinary` +1，`afterCounts` 中没有 reframe/sharpen；开关仍为 true、stored `"1"`。 | `results/result-prompt-timeout.json` |
| 关闭开关、持久化、原生发送 | 关闭后 `toggle=false`、stored `"0"`，刷新仍为关闭；关闭时真实发送 `ordinary` +1。重新开启、显示确认后点关闭：提示消失，notice 为“已关闭术语化，未发送；草稿保留。”；3600 ms 后草稿完整且计数不变。 | `results/result-toggle-off.json` |
| 键盘 Enter 两次确认 | 第一次 Enter 只显示确认；第二次才 reframe → sharpen，各 +1，`ordinary` 不变。最终草稿为 `FINAL_TERMINOLOGIZED_TEXT_并发访问需以信号量界定临界区并保证互斥。`，settled 未漂移；notice 为已写回未发送。中间稿没有成为输入框内容。 | `results/result-confirm.json`；`shot-working-reframe.png`、`shot-working-sharpen.png`、`shot-final-draft.png`（运行时） |
| 鼠标两次点发送确认 | 第一次点击只显示确认，第二次点击进入工作；最终只有 `CLICK_FINAL_术语化后的最终稿只留在输入框中等待人工发送。`，reframe/sharpen 各 +1、`ordinary` 不变，提示未发送。 | `results/result-click-confirm.json` |
| Ctrl+Enter 两次 | 只有第二次 Gesture 后才 reframe/sharpen 各 +1，ordinary 不变；最终是 `CTRL_FINAL_同一种 Ctrl+Enter 手势再次发送才写回最终稿。`。 | `results/result-ctrl-enter.json` |
| Meta+Enter 两次 | 同上，最终 `META_FINAL_Meta+Enter 确认后只写回最终稿，不发送。`。 | `results/result-meta-enter.json` |
| 确认层按 Esc | `escapedMs=40`、`sentMs=142`，确认层和草稿清空；`ordinary` +1，reframe/sharpen 不变。 | `results/result-esc.json` |
| reframe 中按 Esc | `clearedMs=44`、`sentMs=131`；`ordinary` +1、reframe +1、sharpen 不变；没有第二阶段，也没有旧稿回写。 | `results/result-working-esc.json` |
| 确认时继续输入/编辑 | 编辑使拦截取消；settled 草稿是“编辑后的内容仍留在输入框”，`prompt=null`；3600 ms 内 ordinary/reframe/sharpen 均未增加。 | `results/result-edit-cancel.json` |
| reframe 中人工编辑 | 保留“当前输入被人工修改。”；`ordinary` 不变、reframe +1、sharpen 不变；再等 3400 ms 没有旧稿覆盖。 | `results/result-working-edit.json` |
| sharpen 上游 500 | 原稿完整保留，显示“术语化失败，原稿仍保留且未发送：模型没有正常结束：500: {"message":"deterministic upstream failure"}”；ordinary 不变；3500 ms 后再看仍未发送。 | `results/result-failure.json` |
| 无 pstack 下的 Host 边界 | 直接请求 `/auraf-terminologize`：GET 405 + `Allow: POST`；坏 JSON 400；仅空白 400；超过 1 MiB 的请求 413。 | `results/result-http.json` |
| v4 仅空白正文的协议重试探针 | 首轮 reframe 只返回三个空格。随后 `reframe(无 correction) → reframe(带 correction) → sharpen`；reframe 计数 +2、sharpen +1、ordinary 不变；最终 `V4_RETRY_FINAL_仅空白正文命中协议重试后只写回最终稿。`，提示已写回未发送。 | `results/result-v4-empty-retry.json`；`shot-v4-empty-retry.png`（运行时） |

## 3. 重试与失败关闭的边界

`@aurafolio/terminologize` 的 v4 只把 `outputProtocol` 类的协议错误在**同一阶段、同一组随机标记**下重试一次，不修改阶段提示的语义路线，也不放宽标记提取器；普通拒绝、截断或上游/传输错误不在插件内重试。正式真实模型评测的 320 条最终行 `infraAttempts` 长度均为 1，只能确认 runner 的基础设施重试未触发；候选插件的协议重试没有独立计数，不能从正式记录判断是否发生过。协议重试的覆盖来自 13 项包内单元测试及本节唯一成功路径探针；本页不提供 runner 基础设施重试的触发证据。

唯一成功的 UI 探针注入的是**仅空白正文**，因此走到同一输出协议校验分支。探索性对照还观察到：确定性 loopback provider 对**严格零长度**的完成会在进入插件校验前就抛出 provider 级 `model "deterministic" returned a completed response with no content`；这不是 `outputProtocol` 错误，本轮没有重试，产品按失败关闭保留原稿。不能把该探索结果说成“零长度响应已重试成功”，也无法据此断言其他 provider 的零长度错误形状。严格零长度协议错误路径只由单元测试中的模拟错误覆盖。

## 4. 本轮覆盖与未覆盖

已覆盖：默认关闭；开启确认；Enter/鼠标/Ctrl+Enter/Meta+Enter 二次确认；reframe → sharpen 的真实两阶段请求顺序；仅最终稿写回；3 秒超时；关开关清待确认和持久化；两阶段 Esc；两阶段人工编辑；上游失败关闭；HTTP 路由边界；带随机标记的仅空白协议有界重试；页面无 pstack 入口。

未覆盖/不计为证明：真实模型术语质量（见 [真实模型评测记录](2026-12-24-folio-terminologize-real-eval.md)）、slash 命令和附件上传、关闭存储后的持久化、多窗口争用、安装器/桌面端签名发布、真实 profile 的卸载、长时间运行稳定性。这是单页单窗口的确定性 mock；它验证的是交互契约和失败路径，不是新的通用质量结论。

早先 pstack 时期的 UI 记录、全技能文本比较和截图已经归档，不再作为本轮结果；它的旧结论（如依赖 `ctx.skills.get` 或旧耗时）不适用于本页。旧文件已从交付 docs 移除，归档在隔离运行时以保留历史。本轮的具体 live 边界与真实模型门槛见 [主评测记录](2026-12-24-folio-terminologize-real-eval.md)。
