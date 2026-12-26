# 大肥鱼：Folio 的聊天桌宠

大肥鱼是 Folio Desktop 自带的一只透明、置顶的小桌宠。它只有聊天、名字与性格、可选择的大小、自己的独立记忆、设置、清空确认，以及可选的 DSH 官方语音输入和语音输出。普通聊天不打开工作区、不运行工具或 Agent，也不写入 DSH Session 或 DSH 记忆。用户主动开启“代办”时，它才会另建一个真实的 DSH 会话，把明确委派的任务交给 DSH 执行。

## 打开、移动与隐藏

启动 Folio Desktop 后，透明、置顶、无边框的大肥鱼窗口会自动显示；平时画面里只有鱼本体。点本体才会弹出底部的选项浮层，里面是状态、历史、输入框、麦克风以及设置、隐藏、收起按钮。点浮层外的空白、再点本体、点 X 或按 Esc 都可收起，收起后键盘焦点回到鱼本体。

- **拖动位置**：在鱼本体上按住鼠标并移动超过约 6 像素，会拖动整个窗口；松开后停在当前位置。没有超过阈值的短按仍是打开浮层。底部浮层的标题栏也可拖动。
- **聊天**：输入文字按 Enter 发送，Shift+Enter 换行；等待回复时不能重复发送。发送后浮层收起，思考、错误和回复气泡显示在鱼上方。
- **代办**：浮层标题栏的“代办”按钮会进入代办模式；此时发送的内容交给新建的 DSH 会话，而不是放进大肥鱼的聊天记忆。当前为受限 MVP（默认只读，可单次确认后改默认工作区文件），详见下文。
- **鲸鱼气泡**：气泡的正文区域是圆角矩形的暖纸色底，外围只有一圈蓝色虚线边框，右上方接鲸鱼尾鳍——鲸鱼外轮廓就是气泡本身，不是叠在图标上的椭圆。长回复在气泡内滚动，文字本身保持普通可选中的 DOM 文本。
- **动作**：空闲时会忽而移位、伸懒腰、探头、摆尾、跳舞、打盹再醒来、挥手或行礼；不调用模型。
- **设置**：名字、性格、大小、聊天记忆、清空确认与“回复朗读”开关。打开设置或开始新消息时，当前朗读会停止。
- **大小**：设置里有「大肥鱼的大小」，可选 70%、80%、90%、100%、110%、120%。整只等比缩放，窗口、鲸鱼气泡和设置面板一起缩放；默认 80%，即最初 396×664 的 80%（约 317×532），调整立即生效。选择会写入 `settings.json`，下次打开仍保留。
- **麦克风**：使用 DSH 官方语音输入，把录音转成可编辑草稿；不会自动发送。
- **隐藏**：点浮层里的“—”会把它藏到 Folio 托盘，之后从托盘的 **显示大肥鱼** 再打开；语音朗读中隐藏窗口会停止播放。

## 独立保存的内容

大肥鱼不把聊天放进 DSH Session。它自己的资料和记忆保存在 Folio 的应用数据目录：

`%APPDATA%\dev.aurafolio.folio\dafeiyu\`

| 文件 | 内容 |
| --- | --- |
| `profile.json` | 名字和性格 |
| `memory.json` | 大肥鱼自己的聊天记忆 |
| `settings.json` | 桌宠设置；`voiceOutputEnabled` 默认 `false`，`sizePercent` 默认 `80` |

名字（最多 24 字）、性格（最多 2000 字）和聊天记录由 Folio 的 Rust 端写入并做长度、版本校验。一次聊天成功拿到完整回复后才保存这一轮；失败不会留下半条回复。清空聊天记忆只清 `memory.json`，保留名字、性格、大小和“回复朗读”设置。设置从旧版升级时若还没有 `settings.json`，会建立默认关闭、大小 80% 的文件；旧 `settings.json` 缺少 `sizePercent` 时也按 80% 读取。

## 文字聊天

`@aurafolio/dafeiyu` 是 Folio 启动的 Host 内的内部通道，只接受本次启动时注入、每次随机生成的令牌（`x-folio-dafeiyu-token`）；没有令牌时不注册路由。聊天由 `POST /auraf-dafeiyu/chat` 调用 DSH 当前默认模型的一次 `ctx.llm.stream`：请求没有 `sessionId`、工具或 Agent，不创建 Session，也不调用 DSH 的记忆插件或会话列表。改动名字或性格后，下一条发给模型的系统说明会立即使用新内容。

## 官方语音输入

先在 DSH 的插件中启用官方语音输入 Bundle，并在其设置里选择一个可用的识别 provider（例如本地 `sensevoice-local`，需要模型已下载；或需要相应登录/凭据的 DeepSeek ASR）。大肥鱼设置页会显示当前的语音输入就绪状态；没有启用时仅不影响文字聊天。

点麦克风后录音，再点一次结束；最长时长取官方 `maxDurationSeconds`。Folio 把录音转成 16 kHz 单声道 WAV，通过同一个令牌保护的 `POST /auraf-dafeiyu/speech` 交给 DSH 的官方 `speechController.transcribe()`。转写文字只放进输入框，由你检查后按发送；不会自动发出去。取消或隐藏窗口会停止这次录音；如果在“正在转写”阶段取消或隐藏，已经发出的转写请求可能仍到达官方 provider，但它的结果会被丢弃，不会写回输入框、桌宠记忆或 DSH Session。本包和 Folio 不把录音或转写另写入 DSH Session、附件或桌宠记忆。

## 官方语音输出（回复朗读）

这是**默认关闭**的桌宠开关，不是浏览器 `speechSynthesis`，也不是第三方 TTS。打开「设置 → 回复朗读」后，只有之后新收到的助手回复会朗读；不会自动重读旧聊天。开关自己保存在 `settings.json`，重启后仍保留；默认安装是关闭的。

使用前要：

1. 在 DSH 的插件中启用官方 **朗读** Bundle（`@deepseek-ai/dsh-read-aloud-bundle`），它会提供 `text-to-speech`、DeepSeek 官方合成 provider 和朗读界面。
2. 登录 DeepSeek 账号，或配置 DeepSeek API Key，让官方的 `deepseek-tts` provider 就绪。大肥鱼设置页会显示实际状态，例如“官方朗读插件未启用”“没有选择提供方”或“需登录 DeepSeek 账号或配置 API Key”。
3. 打开大肥鱼的「回复朗读」开关。开关打开本身不会发送文本或合成请求。

实现链路是：大肥鱼用 DSH 官方 `ctx.textToSpeech` 的 `snapshot()`、`resolve()`、`synthesize()`；Host 的令牌保护路由 `GET/POST /auraf-dafeiyu/speech-output` 只返回短暂 PCM16LE 音频（不落盘、不进 Session 或模型），Folio 的 Rust 端 `dafeiyu_speak` 再把它交给 WebView 的 `AudioContext` 播放。没有官方 `textToSpeech` 服务时，路由和界面会说明不可用；文字聊天、语音输入仍可单独工作。

**计费与隐私：** 朗读使用 DeepSeek 云端语音合成，由 DeepSeek 账号或 API Key 按提交合成的字符计费（官方 provider 说明：一个汉字计 2 单位，每次请求最多 10,000 单位，所以每段最多 5,000 个字符串单元）。文本会经 Folio 本机 Host 发送给官方 provider 及 DeepSeek 语音接口；Folio 不另存音频，也不把朗读加入模型上下文或 DSH Session。语音输入和朗读都不需要、也不会自动发消息。

**分段与停止：** 回复按官方朗读约 30 秒一段的规则切分，按顺序逐段合成和播放；只有播放到下一段时才提交下一段。点“停止”、发送新消息、开始录音、打开设置、隐藏窗口或页面不可见，都会停止当前播放并不再提交后续段；**已经发出的当前段可能已提交并计费**。朗读失败会保留已生成的文字回复，并显示对应原因（例如需要登录、Key 无效、额度不足、限流、文本超长或网络失败）；不会自动重试。官方朗读插件的默认朗读按钮用于 DSH 现有会话，大肥鱼没有调用它，只复用了同一个官方文本转语音服务。

## 代办模式（受限 MVP）

浮层标题栏的 **“代办”** 支持把一件事交给真正的 DSH Agent 会话。开启后输入框会改为代办提示，发送后：

1. Folio 通过 DSH 的 `workspaceController.initializeDefault()` 取得真正的默认工作区，在其中新建一个独立会话，标题为 `大肥鱼代办 · 时间`。
2. 通过 `POST /auraf-dafeiyu/operator` 和 DSH 的 `sessionController` 向会话提交带边界说明的任务，不伪造 Agent、不绕过 DSH 的工具循环。
3. 当 DSH 会话停下，而且最新一条助手消息是未被中断的最终文字（没有工具调用）时，它才回到大肥鱼的鲸鱼气泡，状态为 `replied`——这只表示 DSH 返回了文字，不证明任务目标已经达成。中途的工具说明、被中断片段或没有最终文字时显示 `ended-without-reply`，不会当作完成；需要用户确认时显示 `input-required`；60 秒内还在运行时显示 `waiting`，并提示到 Folio 主窗口的「大肥鱼代办」会话继续处理。

处于 `waiting` 时，浮层会显示「再等一分钟」按钮。它通过 `POST /auraf-dafeiyu/operator-wait` 只对当前 Host 创建的代办会话再次调用 `sessionController.wait()`，不会新建会话或再次提交任务；不属于本 Host 的会话 ID 会得到 404。仍可到 Folio 主窗口直接查看会话。

同一区域还有「取消代办」按钮：它通过 `POST /auraf-dafeiyu/operator-cancel` 调用 DSH 的 `sessionController.cancel()`。只有当前 Host 发出的会话 ID 才能取消，未知 ID 返回 404；DSH 没有接受请求时界面会显示错误，不会显示成已取消。取消只停止这个代办会话当前的运行，不会删除会话记录和已有回复。

当前提供两档，默认只读。Host 插件通过 `ctx.tools.guard` 对代办会话的每次工具执行做白名单，而且所有放行路径都必须是默认工作区内的路径（含真实路径校验，越界和无法解析的路径都会拒绝）：

- **只读（默认）**：只放行 `read`、`glob`、`grep`；终端/PowerShell、写入、安装、删除、改配置、申请提权及其他工具都在宿主层拒绝。
- **本次允许改工作区文件**：用户必须在发送前手动勾选浮层里的「允许本次修改默认工作区文件（仅 write/edit，不含终端）」。这会为**这一次任务**额外放行 `write`、`edit`，路径仍限制在默认工作区内；`apply_patch`、终端/PowerShell、网络工具、越界路径和沙箱提权仍被宿主层拒绝。发送后界面自动取消勾选；Host 在任务返回 `replied`、`ended-without-reply`、`input-required`，或取消、出错时立即撤销写入资格。`waiting` 说明任务仍在同一轮中，写入资格最多保留到每次获知 `waiting` 后的 2 分钟，逾期自动失效；下一次任务必须重新确认。

即使勾选了改文件，这仍不是完整的动作风险表，未覆盖外部发送、花钱、系统变更等语义风险，也还没有通用的高风险确认流程，不能把本版当成全能力代理或最终安全边界。代办会话及其工具过程按 DSH 正常规则记录在 DSH 中；大肥鱼自己的 `memory.json` 不记录代办内容。每次调用返回结果后，这个一次性模式会自动切回普通聊天。

## 许可与署名

新绘大肥鱼图集来自 YunYueSama 的 [codex-deepseek-pet](https://github.com/YunYueSama/codex-deepseek-pet)，源提交 `15aa825e16c832a049800797789506e639ddba09`。Folio 使用其中的 12 张 WebP 图集，按 `manifest.v4.json` 的帧与时长重排播放，属于修改。旧的非商用素材已替换。

许可为《大肥鱼项目署名许可 1.0》——**自定义许可，不是 MIT，也不是 OSI 认可的开源许可**。它要求保留作者、仓库、完整许可与修改说明；`ASSET_LICENSE.md` 明确作者只能授权自己的贡献，不授予底层社区参考图、角色设计等第三方权利，相关权利尚未厘清。分发时必须保留 LICENSE 全文与边界说明。随包来源文件在 [`folio-desktop/public/dafeiyu-assets/`](../folio-desktop/public/dafeiyu-assets/README.md)，源码与许可副本在 [`packages/dafeiyu/licenses/codex-deepseek-pet/`](../packages/dafeiyu/licenses/codex-deepseek-pet/README.md)。鲸鱼气泡使用 [Simple Icons 的 DeepSeek 轮廓](https://cdn.simpleicons.org/deepseek) 来勾出尾鳍；DeepSeek 名称和标记属于其各自权利人，不代表官方认可。

## 开发与验证入口

- 源码：`folio-desktop/src/dafeiyu/`（React）、`folio-desktop/src-tauri/src/dafeiyu.rs`（Rust 状态、存储与 Tauri 命令）、`packages/dafeiyu/index.js`（Host 路由）。
- 构建界面：在 `folio-desktop/` 运行 `pnpm build`。
- 测试：Host 在 `aura-folio/` 运行 `node --test packages/dafeiyu/test/dafeiyu.test.mjs`；桌面在 `folio-desktop/` 运行 `pnpm test`；Rust 在 `folio-desktop/src-tauri/` 运行 `cargo test --lib dafeiyu -- --nocapture`（离线环境可加 `--offline`）。
- 隔离调试：用 `pnpm tauri build --debug --no-bundle --features folio-test-harness` 构建后，必须同时设置 `FOLIO_TEST_APP_DATA_DIR`、`FOLIO_TEST_TEMP_DIR`、`FOLIO_TEST_WEBVIEW_DATA_DIR`、`DSH_HOME` 的绝对路径，并在隔离的临时副本上运行；不要把测试构建当正式签名安装包，也不要对着真实 `~/.dsh` 或正在运行的 Host 做隔离测试。正式发布要另走 Folio 的签名发布流程。
- 相关通道说明： [`packages/dafeiyu/README.md`](../packages/dafeiyu/README.md)。
