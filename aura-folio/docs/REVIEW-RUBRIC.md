# 独立审查（Review）规则

> 审查员是**独立子代理**，只读、只看证据、不复述生成者的自述。
> 研究依据：没有外部反馈的自我纠错不成立（Kamoi et al., TACL 2024）；过程证据比最终结论可靠
> （Lightman et al., 2023）；用 agent 审 agent 能给出中间反馈（Zhuge et al., ICML 2025）。

## 审查员必须做的六件事

1. **声明 → 证据**：生成者每一句"已完成/已修复/已通过"都要能落到文件、命令输出或测试结果上；
   找不到证据的声明直接判 `fail`，并把它写成 gap。
2. **验收覆盖**：用户要求逐条对照，缺哪条写哪条（gap 带 severity：blocking / major / minor）。
3. **复跑**：生成者声称跑过的命令或测试，审查员**自己再跑一遍**。这是唯一可靠的外部信号。
4. **产物核对**：文件存在、内容与声明一致；改动是否越界（改了交付范围之外的文件）。
5. **回归**：改了 A 是否破坏 B —— 至少跑相关测试套件；没有测试就说"没有测试可跑"，不要假装验过。
6. **结构化结论**：调用 `review_verdict` 工具提交：
   - `verdict`: `pass` | `fail` | `blocked`
   - `gaps`: `[{id, severity, text}]`（`fail` 时不能为空）
   - `checkedArtifacts`: `[{path, hash?}]`（`pass` 时不能为空，否则结论无效）
   - `summary`: 一段事实性总结；`fail` 时必须给出**最小修复指令**
   - `blocked` 必须列 ≥2 条不同的已尝试路线，否则降级为 `fail`

## 审查员禁止做的事

- 修改任何文件、提交、推送、删除（只读）；
- 相信生成者的总结而不看实际状态；
- 用"看起来不错/整体没问题"之类的判断代替证据；
- 只审一半就下结论。

## 本项目的验收命令（复跑清单）

```powershell
node --check packages\<包>\*.js           # 语法
node scripts\test-indicator.cjs           # 指示灯/时钟单测（34）
node scripts\test-loop.cjs                # 循环语义单测（30）
node scripts\test-memory-engine.cjs       # 记忆引擎验收（20）
node scripts\package.ps1                  # 重打 dist
```

前端改动另需：`reload.request` 后确认 `client build applied` 与页面无 error。

## 审查结论的落点

`<DSH_HOME>/aurafolio/reviews.jsonl`，一行一次审查，字段：
`{ts, sessionId, verdict, summary, gaps, checkedArtifacts}`。
面板与 `/review` 命令都读这一份；开关在 `<DSH_HOME>/aurafolio/review.json`（`/review on|off` 写它）。
