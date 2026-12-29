# aura

aura is the umbrella repository for several independent subprojects. Its root only holds this overview and submodule references; each subproject keeps its own commits, tags, CI, releases, and update channels in its own repository.

## Subprojects

- [aura-folio](https://github.com/Ck-epsilon/aura-folio) — AuraFolio / Folio Desktop: a Windows desktop shell and official plugin enhancements for DeepSeek Harness (DSH).
- [aura-muran](https://github.com/Ck-epsilon/aura-muran) — 幕间：离线私人聆听室，带 Tauri 签名自动更新。
- [aura-margin](https://github.com/Ck-epsilon/aura-margin) — Aura Margin 源码。
- [aura-margin-releases](https://github.com/Ck-epsilon/aura-margin-releases) — Aura Margin 安装包与更新清单。
- [aura-vision](https://github.com/Ck-epsilon/aura-vision) — Aura Vision：DSH Web 的图像识别插件。

## Working copy

Clone with submodules:

```powershell
git clone --recurse-submodules https://github.com/Ck-epsilon/aura.git
```

The umbrella directory is for overview and integration only. Write code inside the owning
subproject. For DSH, register each subproject directory as its own workspace instead of
registering this umbrella directory.
