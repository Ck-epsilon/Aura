# Aura

[![license: MIT](https://img.shields.io/badge/license-MIT-2ea44f)](LICENSE)

[中文](README.zh.md)

Aura is the home of **AuraFolio** — a Windows desktop shell for DeepSeek Harness (DSH): a launcher that owns the `dsh` process and the window, plus client plugins that turn projects, turns, tool calls, and theme into one product.

AuraFolio does not reimplement chat, tools, permissions, or session storage. Those stay the official DSH implementation; AuraFolio replaces how the app is started and how it is displayed.

---

## AuraFolio

- **Shell.** Electron today, Tauri 2 in migration. Windows only.
- **Plugins.** Project stack (`rail`), process ledger with per-category aggregation and DSH work-details modes (`cardea`), tool cards (`tools`), paper theme (`theme`), settings section (`settings`), composer behaviour (`core`).
- **Host services.** Workspace memory (append-only records, rebuildable index), in-session loop, independent review (`/review` + `review_verdict`).
- **Prerequisite.** Official DSH and its own dependencies; AuraFolio never bundles DSH.
- **Compatibility.** `engines.dsh = ">=0.3.0-rc.1 <0.4.0"` — allows the whole 0.3 line, including 0.3.0 final; the recommended baseline verified on 0.3.0-rc.4, and older in-range versions such as 0.3.0-rc.1 remain accepted without forced upgrades.

### Install from a clone

```powershell
$r = '<this repo>\aura-folio\packages'
dsh plugin --profile web add "$r\core" "$r\rail" "$r\tools" "$r\theme" "$r\settings" "$r\cardea" "$r\loop" "$r\memory" "$r\review" "$r\bundle"
```

Sub-packages must be added explicitly: the bundle's `link:` dependencies do not land in the profile root, and only the bundle declares `dsh.bundle`.

`web` is the profile the browser UI (`dsh web`) uses. AuraFolio installs into that same user layer, so sessions, credentials, pstack and model/UI settings stay shared. An older `aurafolio` profile is left on disk but is no longer used; after the browser's Host restarts, it loads AuraFolio too.

### Code signing policy

AuraFolio has applied to the SignPath Foundation for free open-source Windows code signing; the application was submitted on 2026-12-17 and is pending review, and current builds are not Authenticode-signed. The experimental Tauri update feed carries a separate minisign signature for in-app update verification; that is not an Authenticode signature. The [Code signing policy](aura-folio/docs/CODE_SIGNING_POLICY.md) records the project, roles, planned signing scope, and release process. The [privacy policy](aura-folio/docs/PRIVACY.md) describes local data and network behavior, and the [download guide](aura-folio/docs/DOWNLOAD.md) lists the Electron and experimental Tauri artifacts and describes what AuraFolio does.

### Artifacts

| Artifact | How | Output |
|---|---|---|
| Tauri NSIS installer (experimental) | prepare Caddy/cloudflared as described in `launcher-tauri/README.md`, then `npx @tauri-apps/cli@2 build -- --locked` in `aura-folio/launcher-tauri` | `target/release/bundle/nsis/*-setup.exe` |
| Tauri signed update feed (experimental) | workflow tag `folio-tauri-v<version>` or dispatch with `publish_tauri_feed=true`; build uses `tauri.release.conf.json` and repository signing secrets | pre-release `aurafolio-tauri-feed`: `AuraFolio-Tauri-Setup-<version>.exe`, `.exe.sig`, `latest.json` |
| Tauri portable zip | `aura-folio/scripts/package-tauri.ps1` | `aura-folio/release/*-win-x64.zip` |
| Electron NSIS installer (updatable) | `electron-builder --win --publish never` in `aura-folio/launcher`; CI publishes the stable feed only from `folio-v<version>` | `aura-folio/dist/installers/AuraFolio-Setup-<version>.exe` |
| Electron portable dist/zip | local `package.ps1` or CI build on every change under `aura-folio/` | `aura-folio/dist/AuraFolio` / GitHub pre-release `ci-win-*` |

The Tauri installer carries `packages/`, `docs/`, `known-good.json`, `caddy/` and `cloudflared/` at its install root and embeds the WebView2 bootstrapper. The Tauri shell remains experimental: isolated Host tests cover startup, tray show/hide/restart/quit actions, single-instance focus, close-to-tray, crash backoff with a reconnect page, and window-state save/restore. Its phone access supports the cloudflared tunnel, tunnel-plus-LAN auto mode, LAN mode and IPv6 direct mode, with the official token/cookie session flow, Caddy helper, QR pairing, address rotation, Windows firewall/UAC planning, revocation and reconnect logic covered by Rust integration tests; real UAC/firewall prompts and a real phone are still unverified. The NSIS installer was installed and uninstalled side-by-side with Electron, and the installed binary showed the busy page without starting a second dsh Host while another Host held the port. Starting its own real dsh Host when no other Host is running is still pending. The Electron launcher is the feature-complete one. Electron's NSIS install shows **检查更新…** in its tray, and the Tauri shell has the separate manual tray updater described below; the portable zip stays manual-update only. A later desktop-parity pass added cloudflared runtime download fallback, IPv6 DDNS hostname settings, one-time Electron userData migration, tray autostart, `aurafolio://` deep-link registration, `extra-plugins.json`, and selective WebView2 cache cleanup; see the [Tauri parity evidence](aura-folio/docs/evidence/2026-12-18-tauri-parity.md).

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

- The GitHub Actions workflow `aura-folio` builds the Electron NSIS installer and portable zip from `aura-folio/` on changes, and publishes a `ci-win-*` pre-release. The stable update feed (`aurafolio-feed`) is published only from an explicit `folio-v<version>` tag or manual dispatch. Release 0.1.3 was published to the feed and a real `0.1.2 → 0.1.3` NSIS update was verified on 2026-12-17 (see the [update evidence](aura-folio/docs/evidence/2026-12-17-folio-updater-0.1.3.md)).
- The experimental Tauri feed (`aurafolio-tauri-feed`) is a separate pre-release. The workflow publishes `AuraFolio-Tauri-Setup-<version>.exe`, its `.exe.sig`, and `latest.json` only from an explicit `folio-tauri-v<version>` tag or a manual dispatch with `publish_tauri_feed=true`; the minisign signature is for in-app update verification and is not Authenticode. The first release of this feed is 0.1.1 (source tag `folio-tauri-v0.1.1`); a production-feed 0.1.0 → 0.1.1 update was verified on 2026-12-18 (see the [Tauri update evidence](aura-folio/docs/evidence/2026-12-18-tauri-updater.md)). Installed Tauri builds check this feed only when you choose **检查更新…** from the tray.
- The Tauri trio (installer, portable zip, bare exe) was built, and the installer was verified by silent install/uninstall alongside Electron: `packages/` and `docs/` land at the install root, the Tauri install identity and shortcuts are separate from Electron's, and the uninstaller removes the installed tree. The current installer and portable zip also carry `caddy/`, `cloudflared/` and `known-good.json`; their resource layout was checked, but a fresh install/uninstall with these assets has not been repeated.
- Tauri status: first-run profile/package bootstrap, tray, single-instance, close-to-tray, the external-Host guard with `host.json` residue reclamation, window-state memory, crash recovery with a reconnect page, GUI-subsystem release logging, the manual updater, and the Electron file-bridge operations (workspace-scoped `open`/`write`, plus `read`/`stat` which are unscoped as in Electron) are in the tree. The updater stops only the launcher-owned Host and phone remote before installing, restores the Host if the installer cannot be started, verifies minisign signatures bound to the manifest version, and best-effort cleans matching stale update temp folders at startup and after a failed installer launch. Phone access now covers the cloudflared tunnel, tunnel-plus-LAN auto mode, LAN mode and IPv6 direct mode, with a bundled Caddy helper proxy, the official DSH token/cookie session flow, QR pairing, Device Hub revocation, reconnect, host-lifecycle hooks, stable-address detection, an address-rotation watcher, a program-scoped Windows firewall rule/UAC flow and first-scan verification; the `ipv6-*` bridge operations are wired, and the Caddy/helper/tunnel/IPv6 integration tests pass. The parity pass added cloudflared runtime download fallback, IPv6 DDNS hostname, one-time Electron userData migration, tray autostart, `aurafolio://` registration (received links are only logged and focus the window), `extra-plugins.json`, and selective WebView2 cache cleanup. The NSIS and portable layouts carry the remote binaries, and the Windows Tauri CI job prepares those untracked binaries before testing and building the installer; it uploads the installer, and publishes the signed updater feed only on an explicit tag or dispatch. Isolated Host tests, the crash-restart/reconnect path, window-state save/restore, the real-host busy path, and NSIS install/uninstall checks passed. Still pending: a real dsh Host started by Tauri itself when no other Host runs, physically clicking the notification-area tray icon, a real UAC/firewall prompt and a real phone check, and runtime verification of the new migration, autostart, deep-link handling, DDNS, extra-plugin loading, WebView2 cache cleanup, real cloudflared downloading, and post-update temp cleanup. Electron's `--set-autostart=on|off` and `--self-check` headless modes remain unported. See [launcher-tauri/README.md](aura-folio/launcher-tauri/README.md) for the current split.

## License

[MIT](LICENSE). AuraFolio is not an official DeepSeek project; DSH itself is distributed under its own terms and is not included here.
