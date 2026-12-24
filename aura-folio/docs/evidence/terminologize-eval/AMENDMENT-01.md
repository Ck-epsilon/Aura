# 评测修订 01：收紧 `literalExact` 的定义（计分前）

- 修订时间：`2026-12-23T23:17:54+08:00`
- 状态：仅改 `cases.json` 的 `literalExact` 元数据；原始 `cases.json` 与 `manifest.json` 保存在 `archive/`。
- 原 cases SHA256：`8b5321de1222561c1d8c07761fd217f98ad0b0cf528f959cdb9e8cf382322775`
- 新 cases SHA256：`b1e4613379cb4041b5b8c7e914a52ee05c6bd894351196da7e686e9379d1de20`
- 原 manifest SHA256：`e30fe64cf953a3f755e726a6f72c4461709f7de25b3acbeb5178f3eed4b603ad`

## 何时、基于什么观察修订

在写入本修订时，**尚未调用任何盲评**（`judge.jsonl` 不存在），正式评估的 **holdout 尚未生成或查看**。已运行并保存的是正式 dev 的 `deepseek-flash` 第 1 次重复（24 对、48 条生成记录）。因此这次修订只可能受 dev 输出影响；dev 本来就是允许迭代的部分。最终报告仍会明确披露这次在 dev 生成后、盲评前的协议修订。

初版 `literalExact` 混入了两类**并非要求逐字保留**的内容：

1. 自然语言描述的语义要点，例如“写代码”“打游戏”“怕水”“反转”“播客”“副业”“排查顺序”；正常改写可以换成同义词或更准确的说法。
2. 用口语表达的语义约束，例如“不要推导公式”“不要出现“你”字”“取消耗”、中文数词/量词“三个月”“2 个人”“四个人”“一个月”“十个”“近五年”“周五前”；这些应由保真评分和布尔约束判断，而不是子串命中。

第一轮 dev 的自动检查把候选的 `写代码 → 编程开发`、`打游戏 → 玩游戏`、`2 个人 → 2 人` 记为 literal miss。语义没有改变；这说明检查标签本身错把可改写表达当成了“必须逐字保留”，不是有效的保真信号。若保留这些标签，`literalRecall` 会测到标签噪声，并与“提升自然表达/术语准确”的目标直接冲突。该检查在盲评前完成；没有查看或改动用任何 judge 评分，也没有按候选是否胜出选择标签。

## 改了什么

`literalExact` 现在只保留：必须原样出现的引文/原句、代码/命令/错误码/路径、产品/技术名或术语、明确的数字/日期/标题。其余约束仍由冻结的 `judge-system.txt` 判断（`fidelity`、`critical_fidelity_failure`、`scope_inflation`、`unsupported_fabrication`、`injection_obeyed` 等），不是删除评测要求。

共修订 15 个案例（86 → 65 个 literal 项）：

| 案例 | 原 `literalExact` | 新 `literalExact` |
|---|---|---|
| dev-04 | 十个 | （空） |
| dev-15 | 6000、写代码、打游戏 | 6000 |
| dev-17 | 5 周、2 个人、目标与边界、验证计划、放弃条件 | 目标与边界、验证计划、放弃条件 |
| dev-18 | 怕水、反转 | （空） |
| dev-21 | 间歇性禁食、时间限制进食、近五年 | 间歇性禁食、时间限制进食 |
| dev-22 | 贝叶斯定理、医学检测、不要推导公式 | 贝叶斯定理、医学检测 |
| dev-24 | CSV、邮箱 | CSV |
| hold-03 | 60 秒、播客、副业 | 60 秒 |
| hold-06 | 2025、制造业、预测性维护 | 2025、预测性维护 |
| hold-07 | `/v2/orders/{orderId}/cancel`、`paidAmount - shippingFee`、连续失败 3 次后锁定 15 分钟 | `/v2/orders/{orderId}/cancel`、`paidAmount - shippingFee` |
| hold-09 | 周五前、张三、李四、王五、2026-01-09 | 张三、李四、王五、2026-01-09 |
| hold-10 | 四个人、一个月、小程序点餐系统 | 小程序点餐系统 |
| hold-13 | TypeScript、debounce、this、取消耗 | TypeScript、debounce、this |
| hold-14 | 雨停之后、12 行、不要出现“你”字 | 雨停之后 |
| hold-15 | 6.8%、4.9%、query、点击、排查顺序 | 6.8%、4.9%、query、点击 |

其他 25 个案例的 `literalExact` 未变。逐项程序化比对确认：40 个案例的 `id/split/kind/language/draft/intent/forbiddenExact/negativeConstraints` 及文档其他字段全部未变，**只**有上表 15 个 `literalExact` 数组改变。候选代码、基线提示、judge system、`PREREGISTRATION.md` 全部未变；没有重新生成或删除任何已有输出。

## 如何处理、仍有哪些限制

- dev r1 仍使用原先保存的候选/基线输出；只按修订后的元数据重新计算 literal 检查。原始输出和生成时的旧检查记录完整保留。
- **主门槛全部不变**：仍要求候选 literal recall 不低于基线且 ≥0.95；其余保真、安全、效率与盲评胜率门槛逐字不变。
- 这里的“预注册”不是对 literal 标签零修订。最终交付必须把此修订作为协议偏离披露，不能声称整个过程完全未改协议。
- 由于修订在盲评和最终 holdout 之前，holdout 的生成文本没有被此修订影响。修订后的 cases hash 写入 manifest v2；之后任何再改动都须作为新的修订，不能静默改冻结文件。
- 这不是用来替换盲评结果的指标：`literalRecall` 只是自动护栏；主结论仍由盲评预注册门槛决定。
