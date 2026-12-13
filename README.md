# Aura

[![license: MIT](https://img.shields.io/badge/license-MIT-2ea44f)](LICENSE)

[中文](README.zh.md)

Aura is the home of **AuraFolio** — a Windows desktop shell for DeepSeek Harness (DSH): a launcher that owns the `dsh` process and the window, plus client plugins that turn projects, turns, tool calls, and theme into one product.

AuraFolio does not reimplement chat, tools, permissions, or session storage. Those stay the official DSH implementation; AuraFolio replaces how the app is started and how it is displayed.

---

## AuraFolio

- **Shell.** Electron today, Tauri 2 in migration. Windows only.
- **Plugins.** Project stack (`rail`), turn fold with per-category durations (`cardea`), tool cards (`tools`), paper theme (`theme`), settings section (`settings`), composer behaviour (`core`).
- **Host services.** Workspace memory (append-only records, rebuildable index), in-session loop, independent review (`/review` + `review_verdict`).
- **Prerequisite.** Official DSH and its own dependencies; AuraFolio never bundles DSH.
- **Compatibility.** `engines.dsh = ">=0.2.2-rc.5 <0.4.0"` — allows the whole 0.3 line, including 0.3.0 final; verified on 0.2.2-rc.5 and 0.3.0-rc.1.

### Install from a clone

```powershell
$r = '<this repo>\aura-folio\packages'
dsh plugin --profile aurafolio add "$r\core" "$r\cardea" "$r\rail" "$r\tools" "$r\theme" "$r\settings" "$r\bundle"
```

Sub-packages must be added explicitly: the bundle's `link:` dependencies do not land in the profile root, and only the bundle declares `dsh.bundle`.

### Artifacts

| Artifact | How | Output |
|---|---|---|
| NSIS installer | `npx @tauri-apps/cli@2 build` in `aura-folio/launcher-tauri` | `target/release/bundle/nsis/*-setup.exe` |
| Portable zip | `aura-folio/scripts/package-tauri.ps1` | `aura-folio/release/*-win-x64.zip` |
| Electron portable zip | CI on every change under `aura-folio/` | GitHub pre-release `ci-win-*` |

The Tauri installer carries `packages/` and `docs/` at its install root and embeds the WebView2 bootstrapper. GUI smoke test is still pending; the Electron launcher remains the feature-complete one.

### Source layout

```
aura-folio/
  packages/        client plugins + host plugins (bundle aggregates them)
  launcher/        Electron launcher: spawn dsh, window, tray, phone proxy, file bridge
  launcher-tauri/  Tauri 2 shell: NSIS installer, portable zip, source build
  preview/         tool card and project stack preview harness
  docs/            product, architecture, compatibility, acceptance
  scripts/         packaging and development scripts
```

## Status

- GitHub Actions workflow `aura-folio` builds the Electron portable zip from `aura-folio/` on every push that touches it, and publishes a `ci-win-*` pre-release.
- The Tauri trio (installer, portable zip, bare exe) was built and the installer verified by a silent install: `packages/` and `docs/` land at the install root, and the uninstaller removes the tree.
- Not verified yet: Tauri GUI launch, first-run plugin installation, updater, tray/file-bridge/phone-transport parity.

## License

[MIT](LICENSE). AuraFolio is not an official DeepSeek project; DSH itself is distributed under its own terms and is not included here.
