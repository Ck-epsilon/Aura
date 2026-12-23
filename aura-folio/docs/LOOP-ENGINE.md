# Loop Engine：自动化 · 量化 · 可迭代的最小闭环

> 2026-12-06。用户的产品定义：**自动化 + 量化 + 可迭代的最小闭环 → 广度**。
> 本文是这条定义的可执行版本：原子是什么、记录长什么样、谁判定验收、第一个实例、以及广度怎么来。

## 1. 原子

一条 loop 只有五段，缺一段就不是闭环：

| 段 | 问题 | 归谁 |
|---|---|---|
| 触发 | 什么时候跑 | 调度器（时间/事件） |
| 执行 | 跑什么 | 会话里的模型（注入一条 user-role、`source.kind = 'schedule'` 的消息） |
| **验收** | 怎么算成了 | **机器**：命令退出码 / 文件断言 / 指标阈值 |
| 记录 | 留什么痕迹 | 一条 JSONL |
| 调度 | 下一步 | 引擎（继续 / 停 / 换间隔） |

**核心决定：验收不归模型。** 模型说"做好了"不是验收，是汇报。验收必须是引擎能独立复算的东西——否则整条 loop 变成自证循环，量化立刻失效。

## 2. 现有资产（都已经在仓库里）

| 资产 | 现在干什么 | 在引擎里的位置 |
|---|---|---|
| `packages/loop/index.js` | 任务表 + `Agent.followup` 注入 + 间隔/上限/过期 | 触发 + 执行 + 调度 |
| `packages/rail/client.js` 的 `__auraf*` 钩子 | 页面内可读的状态 | 验收数据源（DOM/状态） |
| `launcher/main.js` + `remote.js` | 读 `DSH_HOME/aurafolio/*`，手机 helper `/__aura/unread` | 跨端上报（手机看同一份） |
| `scripts/test-*.cjs` | 单元契约 | 验收判定器的复用件 |
| `scripts/__measure__.cjs`（待写） | 端到端跑一遍并出数 | 量化器 |

## 3. 记录（量化的载体）

一次运行 = 一行 JSONL，追加到 `<DSH_HOME>/aurafolio/loop-runs.jsonl`：

```json
{"loopId":"green-gate","runId":"7f3a","startedAt":1765…,"endedAt":1765…,
 "passed":true,"checks":[{"name":"L1","value":0.42,"ok":true}],
 "humanTouches":0,"cost":{"tokens":0,"steps":0}}
```

四个字段就是"可迭代"的全部依据：

- `humanTouches`：这一轮人被打扰了几次（目标 0，最大的成本项）；
- `passed` + `checks`：哪条断言没过、差距多少；
- 时长：`endedAt - startedAt`；
- `cost`：token / 步数（有就记，没有写 0）。

## 4. 验收判定器

四类 check，都是引擎能独立算的：

1. `shell`：命令退出码 + stdout 匹配（如 `node scripts/test-indicator.cjs`）；
2. `file`：路径存在/内容匹配（如 `evidence/hmr-probe.log` 有新行）；
3. `dom`：左端 launcher eval 读页面状态（如 `[data-auraf-reading]` 是否存在）；
4. `metric`：从第二条来源读到的数（如手机 helper `GET /__aura/unread` 的计数）。

一条 loop 的 `checks` 是这四类的数组；全过才算 `passed`。

## 5. 第一个实例：`green-gate`（绿灯闭环）

| 项 | 值 |
|---|---|
| 触发 | 每 60 秒 |
| 执行 | 不注入提示词——纯采样型 loop |
| 验收 | L1 信号延迟 ≤1s、L2 确认延迟 ≤1s、L3 三方计数一致、L4 误报漏报 0 |
| 记录 | 每次一行 JSONL |
| 调度 | 连续 3 轮通过 → 间隔拉长到 5 分钟；任意一轮失败 → 回到 60 秒并**自动发一条报告进会话** |

这条 loop 自己就是"自动化 + 量化"的示范：没有人盯着它，它每 60 秒自己判一次，失败时主动叫人。

**自举**：先用它验证引擎本身（引擎跑通没跑通，由它的 JSONL 说话）。

## 6. 广度从哪来

- **并发** = 引擎的一个上限参数（`maxConcurrentPerSession`），不是新架构：任务表本来就是 Map，`planTick` 对每条独立决策。
- **新能力** = 一条新 loop + 一个指标，而不是一个新功能页。主题、手机端一致性、粘贴修尾，都可以挂成 loop。
- 广度不是"加功能"，是"加 loop"——每条 loop 自带验收和记录，所以广度不会稀释质量。

## 7. 迭代规则（这一条让"可迭代"成立）

每周看一轮 `loop-runs.jsonl`，按 `humanTouches` 排序：

1. 人工介入最多的那条 → 下一轮优先自动化它；
2. `passed=false` 最多的那条 → 优先修它；
3. 连续 14 天 0 介入、0 失败的 loop → 降频，把注意力让给新 loop。

## 8. 顺序

| 步 | 产物 | 验收 |
|---|---|---|
| **S1** | 记录格式 + `green-gate` 定义 + 量具脚本 | 跑一次，`loop-runs.jsonl` 多一行，四个字段齐全 |
| **S2** | 判定器（shell/file/dom/metric）+ 失败自动报告 | 故意造一次失败（比如把阈值调成 1ms），自动报告出现 |
| **S3** | 并发上限 + 面板列出每条 loop 的四个数字 | 面板截图 |
| **S4** | 把 `humanTouches` 最高的三个点自动化（auto-ack / auto-restart / auto-report） | 同一量具重跑，`humanTouches` 下降 |

## 9. 边界（现在就能指出的）

- **loop 插件还没激活**（启动器跑的是 14:29 的旧进程，`@aurafolio/loop` 没进 profile）——S1 的"跑一次"需要一次重启；
- **HMR 不热重组**（README 原文 + 两次阴性实验），所以 loop 引擎自身的迭代也受重启窗口限制，除非做启动器自动重启；
- `green-gate` 的 L1/L2 需要真实的"跑完→变绿→已读"过程，不能靠注入伪造——否则量的是假的。
