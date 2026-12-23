# AuraFolio 核心

`@aurafolio/core` 提供 AuraFolio 客户端服务 `aurafolio`，以及一项不依赖面板挂载的移动端输入补丁。Host 半 `index.js` 的 `apply()` 为空；服务状态和监听都在浏览器端。包的 `package.json` 标为 `platform: "web"`、`immediately: true`，并在 `files` 中包含本详情。

## 注入的服务

客户端 `apply(ctx)` 调用 `ctx.provide('aurafolio', { version, formatRelative, shortPath, prefs })`。这是共享的显示事实与偏好入口，不是主题、工作区文档或 Host 设置服务。

- `version`：当前 `client.js` 的字面量是 `'0.3.3'`，与 Folio Desktop 发布版本一致，并由发布前检查守卫。它不同于 core 包自己的 `package.json` 版本 `0.1.4`；设置页显示的是注入的服务版本，这个值本身不是安装包、签名或运行版本的独立证明。
- `formatRelative(ts, now = Date.now())`：中文字面时间。`ts` 或 `now` 不是有限数字或超出 Date 毫秒范围时返回空串；差值小于一分钟（包括未来时间）返回「刚刚」。同一本地日历日内按已过时间返回「N 分钟前」或「N 小时前」；日历日差一为「昨天」，二至六为「N 天前」，更早为两位月两位日的 `MM-DD`，不带年份。`now` 可显式传入以比较指定时刻。
- `shortPath(path, max = 32)`：非字符串返回空串；默认 `max = 32`。只有 `max` 为不小于2的整数时，超长字符串才只留末尾 `max - 1` 个 UTF-16 单元并加前缀省略号 `…`。函数不校验 `max`：例如长度超过1的字符串传1时仍保留全文，只在前面加省略号；非空字符串传0会从 `slice(1)` 起取余下字符再加前缀；其他越界值也按 JavaScript `slice` 的转换规则处理。它是显示截短，不解析、规范化或脱敏路径。
- `prefs`：一个由 `createPrefs()` 创建的浏览器本地显示偏好实例，接口见下节。

## 显示偏好

```js
ctx.aurafolio.prefs.get()                 // 返回当前 { motion, railLayers } 的快照副本，不通知
ctx.aurafolio.prefs.set(patch)            // 返回更新后的快照；非对象／null 原样返回，不写不通知
ctx.aurafolio.prefs.subscribe(listener)   // 返回取消订阅函数；非函数被忽略，返回空操作
```

- 默认 `motion: true`、`railLayers: 6`。只读取和保存这两个键；`motion` 必须是布尔值，`railLayers` 经数字转换后必须是 3–8 的整数，未知或无效值忽略。只有这两个是 core 的显示偏好；朱砂／石序归独立的 `aurafolioTheme` 服务，工作区文件也不经过这里。
- `set` 接受对象后先更新有效字段，尝试写入，再同步调用已注册回调 `listener(next)`；`get()` 不触发回调。对象 patch 即使没有任何有效字段也会写回当前快照并通知。监听器抛出的异常被吞掉，不阻止其他监听器。保存在 `window.localStorage` 的 `aurafolio.prefs` 键下；读取不到、JSON 损坏或存储抛错时采用可用的默认／内建值，写入抛错也被吞掉，但内存快照已经改变，监听器仍会收到通知。
- 这里没有跨标签页的 `storage` 事件同步，也没有 Host 写入或账本持久化；不能把它当成跨设备同步、原子存储或已写入磁盘的保证。core 只持久化并广播 `motion`，不读 `matchMedia`、不实施动画；Rail、Cardea、Settings 等消费者各自读取或订阅并决定其效果。消费者侧的 reduced-motion 规则仍会限制动画，保存 `true` 不能覆盖系统 `prefers-reduced-motion: reduce`；诊断读到保存偏好也不等于实际渲染已逐帧测量。

## 移动端输入补丁

`apply(ctx)` 还通过 `ctx.effect` 安装文档级捕获监听，供手机软键盘在 DSH 编辑器里换行。它只在以下路径上介入：

1. 每次按键判断移动设备：UA 含 Android、iPhone、iPad 或 iPod，或 `platform === 'MacIntel'` 且 `maxTouchPoints > 1`。
2. 是无 Shift／Ctrl／Alt／Meta 的普通 Enter（含个别输入法报告的 `Unidentified` 且 `keyCode === 13`），未被取消；不在输入法组合中（`isComposing` 为假），且 `keyCode !== 229`（即使 `isComposing` 为假也直接跳过）。也不在最近20ms保护窗内：文档级任意 `compositionend` 都会重置该窗口，并不限于来自 composer 的组合结束事件。目标是 HTMLElement 且向上找到 `[data-composer-input]`。
3. `[data-composer-overlay]` 不存在，或其内没有 `listbox`／`menu` 角色且没有非空可见文字。弹层候选属于命令菜单／提及时，这次 Enter 不归本补丁。

满足条件时阻止原事件默认路径和立即冒泡，并在同一目标上派发一次合成的 `keydown`：`key` 为 Enter，`code` 保留原值（空则 Enter），`shiftKey: true`、`keyCode: 13`、可冒泡、可取消、`composed: true`，派发期间防重入。它依赖官方 composer 把 Shift+Enter 解释为该输入框的换行，发送留给界面按钮；没有给其他输入框、非移动设备或弹层选择添加新的键盘行为。返回的清理函数移除 `keydown` 与 `compositionend` 两个捕获监听。这是源码行为描述；真实手机、输入法候选、不同 WebView 和最后实际换行效果未由本页验证。

## 使用与验证范围

需要按序加载 core 的 `rail`、`cardea`、`tools`、`settings` 在各自 `package.json` 的 `dsh.client.inject` 中列出 `@aurafolio/core`。例如 rail 与 settings 的客户端 `inject` 包含 `aurafolio` 后从 `ctx.aurafolio` 取 `prefs`、`formatRelative` 或 `version`；Cardea 则从作用域 `ctx.get('aurafolio')` 取得并允许缺失。其它包需要哪些字段由各自实现决定，不能仅凭此页推断都有相同依赖。

本页是当前源码的静态说明，替代早期把 core 写成 `0.1.0`、把 rail 当占位包等待注入的验证记录。没有在运行中的客户端查询 Service 目录、操作真实手机或证明字体／可访问性；冻结候选也没有因这页说明而重建或重签。
