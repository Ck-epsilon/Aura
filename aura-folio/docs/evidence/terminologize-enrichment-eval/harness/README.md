# 评估驱动归档

这不是产品代码。这里保存 2026-12-26 真实模型比较所用的脚本，供复核方法、匿名顺序、rubric 与聚合算法。没有凭据、Host 地址、隔离 profile、登录 URL 或运行日志。

| 文件 | 作用 |
|---|---|
| `run-eval.mjs` | 加载指定 `prompts.js`，调用隔离运行时默认模型路由的 `/auraf-eval-llm`，保存每例两阶段输出。生成 `deepseek-flash/max`。 |
| `judge-eval.mjs` | 匿名两序盲评；一序左为基线、右为候选，另一序相反。生成 `deepseek-v4-pro/max` 的逐维分、偏好与理由。 |
| `eval-llm-plugin.mjs` | 隔离 Host 独有的临时路由，只把 `system`/`user`/模型选择交给既有 `ctx.llm.stream`；不属于产品包，也没有被安装。 |
| `build-evidence.mjs` | 把运行结果和匿名原判按版本映射成 `data/*.json`。映射发生在评委返回后。 |
| `verify-evidence.mjs` | 不需要 Host 的只读核对：逐项比对原始匿名评分与整理结果，重算均值、确认胜、偏好计数，核对提示散列与两阶段输出存在。 |

归档时仅做了去本机配置：原执行脚本中的绝对工作目录、临时入口地址与证据输出目录换成环境变量；算法与提示文本未改。`run-eval.mjs`、`judge-eval.mjs`、`build-evidence.mjs` 需要 `AURAF_TERMINOLOGIZE_EVAL_DIR`，前两者还需要 `AURAF_TERMINOLOGIZE_EVAL_ENDPOINT`（指向隔离运行时的 `/auraf-eval-llm`）。它们还依赖运行时目录里的登录握手文件 `url.txt`。这些文件没有随仓库提供，**仓库本身不能一键重跑真实 Host**；只运行证据聚合可把 `AURAF_TERMINOLOGIZE_EVAL_DIR` 指向含有 `runs/`、`judges/` 和本目录 `cases.json` 副本的临时目录。

实际上，`run-eval.mjs` 直接加载提示词构造器，向临时路由发阶段消息，不经过产品 `POST /auraf-terminologize`；每个阶段外层对请求错误最多尝试三次，而生产只对输出协议错误重试一次。因此它支持提示词质量判断，不是生产路由或弹窗端到端测试，详见 [实施补记 02](../AMENDMENT-02.md)。

匿名评分原判在 `../data/raw-judges/<label>/<id>-o<order>.json`。`orientation=0` 时 `left` 是基线、`right` 是候选；`orientation=1` 反过来。`judge-eval.mjs` 的 `judgeRequest()` 含完整盲评 system prompt，它不接收版本名或作者结论。`judge-eval.mjs` 给出的是 LLM 盲评而非事实核验；报告另保留人工字面约束检查、R4 的忠实性代价与 R5 缺失。

运行环境：Node 24 与隔离 Host 的默认模型选择。隔离运行时不在仓库内；这里只保留可审阅实现，没有把它声称为可独立复现的评估服务。只核对归档数据时运行 `node aura-folio/docs/evidence/terminologize-enrichment-eval/harness/verify-evidence.mjs`，无需 Host、网络或模型。
