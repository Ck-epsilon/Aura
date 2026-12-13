# AuraFolio 核心

提供客户端 Cordis 服务 `aurafolio`，是 AuraFolio 各包之间**唯一的共享通道**（不跨包 import 模块）。

## 接口

```js
ctx.aurafolio.version        // '0.1.0'
ctx.aurafolio.formatRelative(ts)   // 刚刚 / N 分钟前 / N 小时前 / 昨天 / MM-DD
ctx.aurafolio.shortPath(path, max) // 超长路径取尾部，前缀省略号
```

## 使用

其它包在 `package.json` 的 `dsh.client.inject` 里声明 `@aurafolio/core`（加载顺序），并在 client 模块的 `inject: [...]` 里声明 `aurafolio`（服务注入）。

## 验证状态

- 结构：待（`cordis_inspect_query` client Service 目录应出现 `aurafolio`）
- 跨包：待（rail 占位包注入并渲染版本号）
