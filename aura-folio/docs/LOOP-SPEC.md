# LOOP 语义（`/loop` → AuraFolio）

> 2026-12-05；2026-12-22 补充暂停/恢复、省略提示词与消息来源的实现语义。目标是**逐条**对齐 Claude Code 的 `/loop`，并且每条都有可观察回执。
> 语义真源：<https://code.claude.com/docs/zh-CN/scheduled-tasks>（2026-12-05 抓取）。

## 1. 权威语义

| # | 规则 | Claude Code 的行为 |
|---|---|---|
| 1 | 形态 | `/loop [间隔] [提示词]`，两者都可省；省什么决定行为 |
| 2 | 间隔单位 | `s` / `m` / `h` / `d`；可写在提示词前，也可写成 `every 2 hours` |
| 3 | 取整 | cron 粒度 1 分钟 → 秒向上取整；非整齐步长（7m、90m）舍入到最近可映射值，**并告知实际选了哪个** |
| 4 | 省间隔 | 动态间隔：每次迭代后由模型在 1 分钟–1 小时之间选下一次延迟，**输出所选延迟与理由** |
| 5 | 省提示词 | 内置维护提示词（存在 `loop.md` 时优先，见规则 6），顺序：继续未完成工作 → 处理当前分支 PR（评审意见/失败 CI/冲突）→ 无待办时清理（找 bug/简化代码） |
| 6 | `loop.md` | 项目级优先、用户级次之；纯 Markdown；>25,000 字节截断；**每轮重新读取**（编辑下一轮生效）；命令行给了提示词时忽略 |
| 7 | 触发时机 | 只在**回合之间**触发，绝不在模型正在响应时打断；忙则等到回合结束（最多补一次，不堆积） |
| 8 | 停止 | 等待按 Esc / 空闲按 Ctrl+C 取消 → 回执 `Pending wakeup cancelled`；也可按 8 字符任务 ID 取消 |
| 9 | 任务管理 | 每会话最多 50 个；任务有 8 字符 ID；可列出/取消 |
| 10 | 过期 | 重复任务 30 天后自动过期：最后触发一次然后自删 |
| 11 | 抖动 | 重复任务每次延后至多「间隔的一半、且 ≤30 分钟」；`*/5` 不延后；整点/半点的单次任务可提前至多 90 秒 |
| 12 | 恢复 | `--resume` 恢复未过期任务；恢复后**不补跑**停机期间的轮次；已过期与已过时的单次任务不恢复 |
| 13 | 权限 | 每次运行照常走会话权限检查，推送/删除前也要 |
| 14 | 开关 | 没有开关：用就建任务，不用就没有任务；停止是 `/loop stop`（删任务，不是关能力） |

## 2. DSH 现状（已有 / 缺口）

| 能力 | DSH 里是什么 | 差在哪 |
|---|---|---|
| 目标续跑 | `goal` + `goal-round-driver` | 由目标驱动，不是按间隔；语义目标不同 |
| cron 调度 | `schedule` + `tool-schedule`（host 级） | 不是会话内、不与对话共享上下文、不按「回合之间」节流 |
| 全新 agent 循环 | `dsh-tool-ralph`（实验 bundle，**未安装**） | 是"每轮换新上下文直到完成"，不是间隔轮询 |
| 注入 seam | **`Agent.followup()`** + `ctx.agents.get(id)`（goal-round-driver 就是这么注入的） | 可直接复用 |

结论：`/loop` 需要 AuraFolio 自己的 host 插件 `@aurafolio/loop`，复用 `Agent.followup()` 注入，
不碰 `agent-loop` 本体。

## 3. 设计

**host 侧 `@aurafolio/loop`**

- 任务模型（实现）：`{ id(8), sessionId, prompt, dynamic, cwd, intervalMs, note, nextRunAt, createdAt, expiresAt(+30d), runs, awaitingDelay, lastDelayReason, paused, pausedAt }`。`prompt: ''` 表示省略提示词：每轮 `resolvePrompt` 按 显式提示词 > 项目 `.aurafolio/loop.md` > 用户 `<DSH_HOME>/aurafolio/loop.md` > `MAINTENANCE_PROMPT` 解析；`loop.md` 每轮重读，按 UTF-8 截断到 25,000 字节。
- 调度器：1 秒 tick；**只在 agent 空闲时**注入；忙则挂起到回合结束，最多补一次。
- 间隔解析：规则 2/3；取整结果与原值一起记进任务，UI 显示"你给 7m，实际用 10m"。
- 动态间隔：注入提示要求模型调用 `loop_delay(seconds, reason)`（60–3600 秒）；取整并 clamp 后写入 `nextRunAt` 与 `lastDelayReason`。模型没调用时按动态上限（1 小时）继续。
- 维护提示词：规则 5 的三段顺序；`.aurafolio/loop.md` 覆盖它（规则 6）。
- 停止/过期/上限：规则 7–10（规则 11 的抖动尚未实现；当前过期 tick 直接删除，不补跑最后一轮）。
- 权限：注入消息的 `role` 仍是 `user`，按会话既定 preset 与审批执行，不绕过；来源是 `source.kind = 'schedule'`（见下），不是直接人类输入。

### 暂停 / 恢复（2026-12-22 实现）

- `/loop pause <id>` / `/loop resume <id>` 只作用于当前会话的 8 字符任务 ID；`/loop pause all` / `/loop resume all` 也只作用于当前会话的全部任务，不是全局。既有 `/loop stop all` 的语义不变，仍是删除所有会话的任务。
- 暂停状态写入 `loop-tasks.json` 的 `paused: true` 与 `pausedAt`，Host 重启后仍然有效。调度器对暂停任务先跳过：不注入、不进入 pending、不因会话消失被删除、不因到期被删除；`loop_delay` 也忽略暂停任务。暂停会清空内存里的 pending/lastWaitReason 与 `awaitingDelay`。
- 重复暂停是幂等成功，不改 `pausedAt`；对运行中的任务重复 resume 也是幂等成功，不改 `nextRunAt`。
- 恢复从当前时刻重新计时，不补跑暂停期间错过的轮次：
  - 固定间隔：`nextRunAt = now + intervalMs`；
  - 动态间隔：`nextRunAt = now + 60s`（与新建动态循环的首次 arm 相同），清空 `awaitingDelay`；暂停前已选但尚未触发的延迟作废，之后仍由模型调用 `loop_delay` 选择下一轮延迟。
- 暂停期间冻结 30 天寿命：恢复时 `expiresAt` 顺延 `now - pausedAt`，所以暂停多久都不会在恢复瞬间过期。未暂停任务的原有过期与去重/合并、上限、ID、`loop_delay` 规则不变；到期 tick 直接删除，不会额外补跑最后一轮。
- `/loop list` 与空 `/loop` 对暂停任务显示 `已暂停（/loop resume <id> 恢复）`，不显示“下次”时间。

### 省略提示词（2026-12-22 实现）

- `/loop 30m`、`/loop 30m   `、`/loop every 2 hours` 作为省略提示词接受（`prompt: ''`），不再报错；每轮按上面的优先级解析 `loop.md` 或 `MAINTENANCE_PROMPT`，大小规则不变。
- `/loop 30m custom prompt` 仍是固定间隔 + 显式提示词，显式提示词优先于 `loop.md`。
- 无间隔的 `/loop <提示词>` 仍是动态间隔。纯空白 `/loop` 等同空命令（列出现有任务或给用法），不会创建任务；`pause` / `resume` / `stop` / `list` 是保留子命令。

### 注入来源（2026-12-22 实现）

- 提交给 `Agent.followup()` 的消息是 `role: 'user'`、`source: { kind: 'schedule' }`，与官方 `@deepseek-ai/dsh-schedule` 使用的 `MessageSource` 一致；不再是 `{ kind: 'user' }` 的直接人类输入。DSH 的 chat `turn-trigger` 会把 `schedule` 显示为定时来源，模型看到的角色仍是 `user`，权限与审批路径不变。

### 无开关（用户 2026-12-05 定，取代“可开关”方案）

“用户用的话就用，不用的话就不用”——没有开关这个概念，所以也就没有 `loop.json`、
没有 `prefs.loopCap`、没有 `/loop off`。落地就是三条：

1. 插件随 bundle 安装，命令一直可用；
2. 没有任务时，调度器每秒扫一遍空表，什么都不做（no-op）；
3. 停止就是 `/loop stop <id|all>`——这是删任务，不是关能力。

这个决定和 core 的偏好设计一致：偏好只影响外观，而能力是否存在由「有没有人用它」决定，
不由一个布尔值决定。

**客户端面（rail）**

- 项目栈卡片：`◔` 标记 + 距下次倒计时；胶囊同色。
- 收件箱：loop 产生的回合照常产出「待查看」绿灯（复用现有机制，不另造一套）。
- 面板「循环」：id / 间隔（或动态）/ 下次 / 已运行轮次 / 停止 / 改间隔 / 上次的动态理由。

> 2026-12-22 注：当前 `folio-desktop` 的 `store::loop_snapshot`、`launcher/main.js` 的 `loopState` 与 `packages/rail/client.js` 已转发并展示 `paused` / `pausedAt`；rail 不计入暂停任务的旧 `nextRunAt` 或延迟提示，旧负载缺字段仍按运行任务兼容。权威状态与恢复提示以 `/loop list` 为准；`launcher-tauri/` 的历史实验副本未跟改，不是当前入口。只读状态映射与文案由 Node/VM 断言、Rust 单元测试核对，未做暂停任务的浏览器/真实 Host 端到端注入验证。

## 4. 验收（每条一个回执）

1. `/loop 1m 检查 X` → 1 分钟后同会话起一轮，提示词可见；
2. 长回合中到点 → 不打断，回合结束后补一次；
3. 省间隔 → 每轮输出所选延迟与理由；
4. 省提示词 → 维护提示词；存在 `.aurafolio/loop.md` 时用它；
5. 停止 → 不再触发，回执 `Pending wakeup cancelled`；
6. 30 天过期 → 下一次 tick 自删（现有实现不额外补跑最后一轮）；
7. 第 51 个任务被拒并说明；
8. 注入回合命中审批 → 照常弹卡（权限未被绕过）。
9. `/loop 30m`（省略提示词）创建成功后，到点按 `loop.md` 或维护提示词注入；显式提示词仍然优先。
10. `/loop pause <id>` 后即使超过原定 `nextRunAt` 与 30 天期限也不注入、不进入 pending、不被删除；`/loop list` 显示已暂停且不显示下次时间；Host 重载后仍保持暂停；`/loop resume <id>` 后从当前时刻重新计时，不补跑。
11. 注入消息的 `source.kind` 为 `schedule` 而非 `user`，不会被 UI 当作直接人类输入。

## 5. 里程碑

- **M1** 固定间隔 + `Agent.followup` 注入 + 停止 + 回执（验收 1、2、5、8）
- **M2** 维护提示词 + `loop.md` + 动态间隔（验收 3、4）
- **M3** 客户端面（卡片标记/倒计时/面板列表）+ 上限与过期（验收 6、7）

每期结束都要：`node --check`、契约测试、活窗口回执、`plan.md` + `STATUS.md` 记录。

## 6. 启动条件

host 插件要装进 profile 并由 host 加载，**需要一次重启窗口**（会中断当前 host 的回合）。
M1 的代码可以先写好，激活与验收放在重启窗口里做。
