# AuraFolio 核心

`@aurafolio/core` 提供 AuraFolio 客户端服务 `aurafolio`、一项不依赖面板挂载的移动端输入补丁，以及纯 Web Audio 的提示音服务。Host 半 `index.js` 的 `apply()` 为空；服务状态和监听都在浏览器端。包的 `package.json` 标为 `platform: "web"`、`immediately: true`，并在 `files` 中包含本详情。

## 注入的服务

客户端 `apply(ctx)` 调用 `ctx.provide('aurafolio', { version, formatRelative, shortPath, prefs, sounds })`。这是共享的显示事实、偏好与提示音入口，不是主题、工作区文档或 Host 设置服务。

- `version`：当前 `client.js` 的字面量是 `'0.3.5'`，与 Folio Desktop 发布版本一致，并由发布前检查守卫。它不同于 core 包自己的 `package.json` 版本 `0.1.4`；设置页显示的是注入的服务版本，这个值本身不是安装包、签名或运行版本的独立证明。
- `formatRelative(ts, now = Date.now())`：中文字面时间。`ts` 或 `now` 不是有限数字或超出 Date 毫秒范围时返回空串；差值小于一分钟（包括未来时间）返回「刚刚」。同一本地日历日内按已过时间返回「N 分钟前」或「N 小时前」；日历日差一为「昨天」，二至六为「N 天前」，更早为两位月两位日的 `MM-DD`，不带年份。`now` 可显式传入以比较指定时刻。
- `shortPath(path, max = 32)`：非字符串返回空串；默认 `max = 32`。只有 `max` 为不小于2的整数时，超长字符串才只留末尾 `max - 1` 个 UTF-16 单元并加前缀省略号 `…`。函数不校验 `max`：例如长度超过1的字符串传1时仍保留全文，只在前面加省略号；非空字符串传0会从 `slice(1)` 起取余下字符再加前缀；其他越界值也按 JavaScript `slice` 的转换规则处理。它是显示截短，不解析、规范化或脱敏路径。
- `prefs`：一个由 `createPrefs()` 创建的浏览器本地显示偏好实例，接口见下节。
- `sounds`：一个由 `createSoundService(prefs)` 创建的浏览器提示音服务，接口见「提示音」一节。它只负责 `decision`／`complete` 两枚由代码合成的木槌式三音，不含音频资源、媒体元素或网络请求。

## 显示偏好

```js
ctx.aurafolio.prefs.get()                 // 返回当前 { motion, railLayers, sound, soundVolume } 的快照副本，不通知
ctx.aurafolio.prefs.set(patch)            // 返回更新后的快照；非对象／null 原样返回，不写不通知
ctx.aurafolio.prefs.subscribe(listener)   // 返回取消订阅函数；非函数被忽略，返回空操作
```

- 默认 `motion: true`、`railLayers: 6`、`sound: true`、`soundVolume: 60`。只读取和保存这四个键；`motion` 与 `sound` 必须是布尔值，`railLayers` 经数字转换后必须是 3–8 的整数，`soundVolume` 经数字转换后必须是 0–100 的整数（UI 以 5 为步长，偏好层接受该范围内的任意整数）；未知或无效值忽略。AuraFolio 的唯一构成主义主题不属于这四个显示偏好，也没有主题选择服务；它只随官方浅／深色切换。工作区文档也不经过这里。
- `set` 接受对象后先更新有效字段，尝试写入，再同步调用已注册回调 `listener(next)`；`get()` 不触发回调。对象 patch 即使没有任何有效字段也会写回当前快照并通知。监听器抛出的异常被吞掉，不阻止其他监听器。保存在 `window.localStorage` 的 `aurafolio.prefs` 键下；读取不到、JSON 损坏或存储抛错时采用可用的默认／内建值，写入抛错也被吞掉，但内存快照已经改变，监听器仍会收到通知。
- 这里没有跨标签页的 `storage` 事件同步，也没有 Host 写入或账本持久化；不能把它当成跨设备同步、原子存储或已写入磁盘的保证。core 持久化并广播这四个键，但自己不读 `matchMedia`、不实施动画：`motion` 与 `railLayers` 由 Rail、Cardea、Settings 等消费者读取或订阅；提示音服务订阅 `sound` 与 `soundVolume`。消费者侧的 reduced-motion 规则仍会限制动画，保存 `true` 不能覆盖系统 `prefers-reduced-motion: reduce`；诊断读到保存偏好也不等于实际渲染已逐帧测量。

## 提示音

`sounds` 是惰性创建单个共享 `AudioContext` 的服务。每枚声音由 3 个音符组成，每个音符使用正弦基波加两项非谐分音（共 9 个振荡器）；每个振荡器与增益节点在浏览器内构造，不加载采样、不请求网络。`decision` 用 D4–G♯4–D5 的 √2 中点、更短的衰减来表达悬问；`complete` 用 D4–A4–D5 的 3∶2／4∶3 纯律收束。具体频率、分音、包络与设计边界见 [提示音设计](../../../docs/SOUND.md)。

- `sounds.play(kind)`：供自动提醒调用，`kind` 仅接受 `'decision'`、`'complete'`。总开关为 `false`、音量为 0、尚未解锁或无 Web Audio 时返回 `false`；**不会创建 AudioContext，也不保存此前的提醒等手势后补播**。已有 `AudioContext` 仅在状态为 `running` 时调度并返回 `true`；挂起时只请求 `resume()` 后返回 `false`。新声会先淡出并停止仍在响的旧声。
- `sounds.preview(kind)`：设置页试听。它**忽略总开关 `sound`**，但 `soundVolume` 为 0 时无声；可在点击处理器中创建并恢复 `AudioContext`，恢复后调度；环境不支持或已释放时返回 `false`。若上下文已运行，返回值表示本轮能否调度；若需恢复，返回值表示是否已发起恢复请求，`resume()` 的 Promise 兑现后才调度，拒绝或同步抛错都不补播（前者调用时已返回 `true`，后者返回 `false`）。若在等待兑现期间总开关从开启变成关闭，或音量变成 0，这次待播试听撤回，不创建振荡器；总开关本来关闭时点的显式试听仍允许，只要兑现时音量仍大于 0。预览也会在开始时停止旧声。
- `sounds.unlock()`：仅在总开关不是 `false` 且音量大于 0 时，创建（若尚未创建）并请求恢复共享 `AudioContext`，不播放任何声音；静音、音量为 0、环境不支持或已释放时返回 `false`，也不为这次手势建图或恢复上下文。`unlock()` 返回 `true` 只表示请求已发起；`resume()` 同步抛错或 Promise 拒绝不会使这个返回值变为 `false`，也不标记不可用，下一次手势可再试。`apply(ctx)` 通过 `ctx.effect` 在文档的 `pointerdown`、`keydown` 捕获阶段只调用它，卸载时移除这些监听并 `dispose()`。设置组件另外在两种恢复动作的同一次可信控件事件里调用它：把总开关从关点开到开且音量大于 0，或总开关开着时把音量从 0 调高。写入偏好后这次调用读到新值，因此不需要用户再找一次无关手势。其他程序化偏好修改不会获得这次解锁；若仍没有运行中的上下文，要等下一次点击／按键。浏览器是否把某次事件判作有效用户激活由其自动播放策略决定。
- `sounds.supported()`：仅在未释放、未遇到 `AudioContext` 构造或共享图构造失败，且 `window.AudioContext` 或 `window.webkitAudioContext` 是函数时为真。它不主动试建上下文：没有构造器时立即为假；构造器存在但第一次实际解锁或试听在创建 `AudioContext`／共享图时抛错，则该次尝试后改为假。`resume()` 抛错或拒绝不是建图失败，`supported()` 仍为真，只让当次解锁／试听／自动提醒不成功；下一次可信手势可重试。不能播放时 `play` 返回假，设置页禁用音量滑块与试听按钮（试听或设置声音控件尝试解锁返回假会触发重渲染），总开关仍能切换并保存，音量保留已存值而暂时不能调整。即使支持 Web Audio，首次手势前自动提醒也不会建立上下文。
- `sounds.dispose()`：取消偏好订阅、停止旧声、关闭上下文（若已创建）并标记为已释放；之后 `play`／`preview` 不会重新建图。偏好变化时，已创建的 master 增益会平滑更新到新的线性振幅（`soundVolume / 100`）；关闭总开关会切断正在响的声音。这个数值不是经过校准的响度（不是 dB SPL 或等响承诺）。
- `sounds` 由 `apply(ctx)` 通过 `ctx.provide` 注入，并由同一 `ctx.effect` 生命周期释放；不提供独立 Host 接口、离线渲染、频谱分析或录音。

## 移动端输入补丁

`apply(ctx)` 还通过 `ctx.effect` 安装文档级捕获监听，供手机软键盘在 DSH 编辑器里换行。它只在以下路径上介入：

1. 每次按键判断移动设备：UA 含 Android、iPhone、iPad 或 iPod，或 `platform === 'MacIntel'` 且 `maxTouchPoints > 1`。
2. 是无 Shift／Ctrl／Alt／Meta 的普通 Enter（含个别输入法报告的 `Unidentified` 且 `keyCode === 13`），未被取消；不在输入法组合中（`isComposing` 为假），且 `keyCode !== 229`（即使 `isComposing` 为假也直接跳过）。也不在最近20ms保护窗内：文档级任意 `compositionend` 都会重置该窗口，并不限于来自 composer 的组合结束事件。目标是 HTMLElement 且向上找到 `[data-composer-input]`。
3. `[data-composer-overlay]` 不存在，或其内没有 `listbox`／`menu` 角色且没有非空可见文字。弹层候选属于命令菜单／提及时，这次 Enter 不归本补丁。

满足条件时阻止原事件默认路径和立即冒泡，并在同一目标上派发一次合成的 `keydown`：`key` 为 Enter，`code` 保留原值（空则 Enter），`shiftKey: true`、`keyCode: 13`、可冒泡、可取消、`composed: true`，派发期间防重入。它依赖官方 composer 把 Shift+Enter 解释为该输入框的换行，发送留给界面按钮；没有给其他输入框、非移动设备或弹层选择添加新的键盘行为。返回的清理函数移除 `keydown` 与 `compositionend` 两个捕获监听。这是源码行为描述；真实手机、输入法候选、不同 WebView 和最后实际换行效果未由本页验证。

## 使用与验证范围

需要按序加载 core 的 `rail`、`cardea`、`tools`、`settings` 在各自 `package.json` 的 `dsh.client.inject` 中列出 `@aurafolio/core`。例如 rail 与 settings 的客户端 `inject` 包含 `aurafolio` 后从 `ctx.aurafolio` 取 `prefs`、`sounds`、`formatRelative` 或 `version`；Cardea 则从作用域 `ctx.get('aurafolio')` 取得并允许缺失。其它包需要哪些字段由各自实现决定，不能仅凭此页推断都有相同依赖。

本页是当前源码的静态说明，替代早期把 core 写成 `0.1.0`、把 rail 当占位包等待注入的验证记录。没有在运行中的客户端查询 Service 目录、操作真实手机或证明字体／可访问性；冻结候选也没有因这页说明而重建或重签。提示音的可执行测试与隔离 Chrome 证据见 [提示音设计](../../../docs/SOUND.md#验证与未验范围)，这些证据不等于真实听感、真实桌面安装或辅助技术验收。
