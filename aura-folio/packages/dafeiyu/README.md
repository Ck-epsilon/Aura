# @aurafolio/dafeiyu

Folio 大肥鱼桌宠的内部通道，只接受 Folio 自启 Host 注入的随机令牌
（`x-folio-dafeiyu-token`）。没有 `FOLIO_DAFEIYU_TOKEN` 时不注册任何路由。

- `POST /auraf-dafeiyu/chat`：用 DSH 当前默认模型完成一次不带 `sessionId`、工具或
  Agent 的模型调用。名字、内部核心性格文本和对话记忆由 Folio 桌面程序保存在
  `%APPDATA%\dev.aurafolio.folio\dafeiyu`；核心性格文本不会通过桌面状态或设置界面
  暴露给用户。本包不读写 DSH 会话或存储。
- `GET /auraf-dafeiyu/speech`：可选地读取 DSH 官方 `speechController.catalog()`；
  官方语音输入插件未启用时返回 `{available:false}`，不影响文字聊天。
- `POST /auraf-dafeiyu/speech`：把桌宠录好的 WAV 交给 DSH 官方
  `speechController.transcribe()`，复用官方 `speechToText` provider。本包不调用
  聊天模型、不写 Session/附件，也不把录音或转写写入桌面记忆；普通聊天里结果交给
  桌宠放进可编辑草稿，用户按发送后才进入桌宠自己的对话历史；应用内通话里，录音
  结束后的转写会作为当前通话消息发送。
- `GET /auraf-dafeiyu/speech-output`：只读列出 DSH 官方 `ctx.textToSpeech` 的
  provider 就绪情况，供桌宠“回复朗读”显示；没有官方朗读插件或未选 provider 时
  返回 `{available:false, reason}`，不影响文字聊天。
- `POST /auraf-dafeiyu/speech-output`：把一段纯文本交给同一个官方
  `ctx.textToSpeech.resolve()` / `synthesize()`，原样返回 24 kHz 16 位单声道 PCM
  （`{audioBase64, sampleRate}`），由桌宠的 WebView `AudioContext` 临时播放。
  本包不落盘音频、不写 Session、不把朗读加到模型请求；没有服务返回 503，上游
  失败保留官方错误码。是否朗读由桌宠自己的 `settings.json`
  （`voiceOutputEnabled`，默认 `false`）决定，不是本包的全局开关；同一个
  `settings.json` 还保存 Folio 窗口大小 `sizePercent`（默认 `80`）、显示开关
  `enabled`（默认 `true`）与主动打招呼 `proactiveGreetingEnabled`（默认 `true`）。
- `POST /auraf-dafeiyu/operator`：在 DSH 默认工作区新建一个名为「大肥鱼代办」的真实
  会话，通过 `sessionController.create()`、`prompt()`、`rename()` 和 `wait()` 把用户
  明确委派的一件事交给 DSH Agent。返回 `{sessionId, status, reply}`；`status` 为
  `replied`（最新助手消息是未中断、无工具调用的最终文字，不代表目标已达成）、
  `ended-without-reply`（停下但无最终汇报）、
  `input-required` 或 `waiting`。默认 Host 级 `ctx.tools.guard` 只放行
  `read`、`glob`、`grep`，且路径必须解析到默认工作区内。请求体设 `workspaceWrite: true`
  （浮层的明确勾选触发）会为本次任务额外放行默认工作区内的 `write`/`edit`，仍拒绝
  `apply_patch`、终端、网络工具、越界路径和沙箱提权。该授权只在本次任务进行中有效：
  任务终态、取消或出错即撤销，`waiting` 时最多保留到每次获知等待结果后的 2 分钟；
  下一次任务必须重新确认。
  它仍不是完整动作风险表，不含外部发送、花费、系统变更等语义风险和高风险确认流程。
  该路由不读写 `memory.json`；任务和工具过程属于 DSH 自己的会话。
- `POST /auraf-dafeiyu/operator-wait`：对当前 Host 已经创建的代办会话再次调用
  `sessionController.wait()`，只接收 `{sessionId}`。它不会新建会话或再提交任务；
  不属于当前 Host 的会话 ID 返回 404 `operator-session-unknown`。浮层的「再等一分钟」
  按钮使用它继续等待 `waiting` 的代办。
- `POST /auraf-dafeiyu/operator-cancel`：只接收 `{sessionId}`，并且只对当前 Host
  发出的代办会话调用 `sessionController.cancel()`；未知 ID 返回 404。DSH 未接受时
  返回 409 `operator-cancel-not-accepted`，成功时状态为 `cancelled`。浮层的
  「取消代办」按钮使用它。

语音路由只转发识别，不负责启用官方语音插件、登录或下载模型。要使用语音，必须先在
DSH 中启用官方语音输入并让当前选中的 provider 可用；本地模型未下载或需要登录时，
桌宠会显示原因，文字聊天仍可用。

回复朗读是另一个独立的、默认关闭的桌宠选项，使用前须在 DSH 中启用官方朗读
Bundle（`@deepseek-ai/dsh-read-aloud-bundle`）并登录 DeepSeek 账号或配置 API
Key。它使用 DeepSeek 云端语音合成，按提交合成的字符计费（官方 provider 说明
一个汉字计 2 单位，每次请求最多 10,000 单位，因此每段最多 5,000 字符串单元）。
停止只保证不再提交后面的段，已经发出的当前段仍可能已计费；回复朗读失败不会
改坏已保存的文字回复，也不会自动重试。完整使用、隐私、分段和停止边界见
[`docs/DAFEIYU.md`](../../docs/DAFEIYU.md)。

## 许可

桌宠使用的大肥鱼新绘图集及其许可全文见
`licenses/codex-deepseek-pet/`。作者：YunYueSama；仓库：
https://github.com/YunYueSama/codex-deepseek-pet 。这是自定义的《大肥鱼项目署名
许可 1.0》，非 MIT，也不是 OSI 开源许可；其 `ASSET_LICENSE.md` 明确不授予底层
社区参考图、角色设计等第三方内容的权利。Folio 使用了所选图集子集并重排播放（经
修改），详见该目录的 `README.md`。

运行本包测试：`node --test packages/dafeiyu/test/dafeiyu.test.mjs`（工作目录 `aura-folio/`）。
