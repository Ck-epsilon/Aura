# Aura

[![license: MIT](https://img.shields.io/badge/license-MIT-2ea44f)](LICENSE)

[中文](README.zh.md)

**Folio Desktop 0.3.1** is the current Windows app in this repository: a **Tauri 2 + React + Rust** launcher for the official DeepSeek Harness (DSH) Web Host. It owns the window and the Host process it starts, then opens the real official UI in that same window. Folio enhancements remain ordinary `@aurafolio/*` DSH packages loaded by the official Host.

Folio does **not** implement chat, tools, permissions, sessions, models, or credentials. It is not an official DeepSeek product. DSH is installed separately and is not bundled.

![Folio 0.3.0 frameless desktop shell, historical screenshot](aura-folio/docs/evidence/assets/folio-0.3.0-frameless-official.webp)

## What Folio 0.3.1 keeps

- **Official Host, not another assistant.** On a normal launch, before changing configuration, Folio checks for an existing official Host. If one is already running, it only reports that Host's loopback port and does not stop, restart, modify, or inject it. Otherwise it uses the official DSH CLI to prepare the shared `web` profile, starts one Host it owns, and stops only that process tree when appropriate. The signed 0.3.1 binary still accepts an explicitly set `FOLIO_TEST_ALLOW_CONCURRENT_HOST` override for isolated concurrent tests; leave it unset for normal use.
- **Nine shipped packages.** The bundle plus eight declared enhancements: `rail`, `cardea`, `tools`, `theme`, `settings`, `core`, `loop`, and `memory`. The retired AuraFolio review plugin is no longer shipped or declared by the bundle. That does not remove every artifact from an existing profile: its old manifest entry for `@aurafolio/review` and a dangling junction were still present in the final local evidence, and signed 0.3.1 does not automatically clean them up. The experimental `@aurafolio/folio` directory is not shipped by the app. The bundle's `engines.dsh` range is `>=0.3.0-rc.1 <0.4.0`; the verified baseline is `0.3.0-rc.4`.
- **A real frameless desktop window.** Custom minimize, maximize/restore, and close buttons work on both the local React startup/recovery page and the remote official UI. The official header stays draggable in its blank areas, double-click maximizes, native edge resizing remains available, and official right-side actions are given room instead of being covered. The official loopback page receives only six window actions through a dedicated capability.
- **Native tray.** Show Folio, bring its window up for the phone-remote entry (the tray action only shows/focuses; choose the rail entry in the window), check for updates (installed NSIS builds only), or quit. A second launch focuses the existing instance. Normal exit cleans up only the Host and remote processes owned by this launcher.
- **Phone remote.** The rail exposes LAN, IPv6 `direct6`, and Cloudflare tunnel cards; the self-hosted relay card is disabled and marked not implemented. Legacy backend branches still recognize `auto`, but the signed 0.3.1 UI exposes no auto card or entry. Folio uses the official token/device-session flow plus its own Caddy helper and reverse proxy. Login and device revocation stay with official DSH. The bundled configuration extends the official authentication-token login Cookie to 365 days instead of the official 30-day default; official validation and revocation still apply. The frozen build also unconditionally accepts inherited test overrides for Caddy/tunnel commands and arguments or remote lifetime; do not set them in normal use. Real-phone, public-tunnel, router, and UAC/firewall acceptance remains an explicit unverified boundary.
- **Signed desktop updater.** Updates are manual from the installed tray menu. Tauri's updater verifies the installer's version-bound minisign signature against the embedded public key, with separate download and install confirmations. The update handoff stops only launcher-owned processes and restores an owned Host if the installer cannot start. The minisign signature is not Windows Authenticode signing.

The earlier repository-only 0.2.0 "quiet journey" and SQLite ledger are historical, not a feature of 0.3.x. Folio does not read, migrate, or delete those records. The Electron and experimental `launcher-tauri` trees and their old feeds/docs remain in the repository for history; they are not the current desktop app or update channel.

## Start here

- [Folio Desktop README](aura-folio/folio-desktop/README.md) — use, data locations, build and verification commands.
- [Folio Desktop design](aura-folio/folio-desktop/DESIGN.md) — process/trust boundaries, framing, loopback bridge, remote recovery, update handoff.
- [Folio 0.3.1 release notes](aura-folio/folio-desktop/RELEASE-0.3.1.md) — reader studies, project index, memory controls and retirement of the old review plugin.
- [0.3.0 historical acceptance record](aura-folio/docs/evidence/2026-12-20-folio-desktop-0.3.0.md) — the earlier release's artifacts, isolated checks and acceptance gaps.
- [Privacy policy](aura-folio/docs/PRIVACY.md) · [Download guide](aura-folio/docs/DOWNLOAD.md) · [Code signing policy](aura-folio/docs/CODE_SIGNING_POLICY.md).

## Data and security in one screen

Folio defaults to the official `~/.dsh` (or explicit `DSH_HOME`) and the official `web` profile. It creates no separate task database. Its `%APPDATA%\dev.aurafolio.folio` area holds small launcher preferences/logs, unread markers and phone-remote preferences (`remotePref`, `remoteMode`, `remoteLanPort`, and the saved `direct6` boolean; an automatically selected IPv6 address is not saved); while remote is active it also temporarily writes Caddy/helper configuration there. In the exceptional fallback where bundled cloudflared is absent or unusable, delivered code may also download and keep a third-party executable under that directory's `tools\` subdirectory (the recorded local smoke did not show this fallback occurring). The reusable pairing value is memory-only and never saved there. Logs avoid startup tokens and pairing material, but are not sanitized text: each launcher-log message is length-limited while the live file can grow until a startup-time rotation attempt, and the separately retained Host stderr is only a limited tail with partial replacement. Remote-mode logs may include the chosen base URL. The local plugin bridge is loopback-only with a per-launch random token and requires a present, exact official-Host Origin; missing Origin is denied. File access is limited to Host-registered workspace roots. Writes are limited to permitted `.aurafolio/**` sidecar content and the workspace-root `AGENTS.md`; `open` uses an explicit native display-type allowlist, and `write`/`open` reject link aliases and recheck the real target. No telemetry, bundled model credentials, or implicit Host upgrade runs at startup.

## Source and release engineering

The maintained desktop project is [`aura-folio/folio-desktop`](aura-folio/folio-desktop). **0.3.2 is the current public release**; the local signing, installation and rollback record for 0.3.1 and its frozen baseline is preserved as history, not as evidence of a public update. The Windows x64 NSIS installer for 0.3.2 is built by [`.github/workflows/folio-desktop-feed.yml`](.github/workflows/folio-desktop-feed.yml) on the exact `folio-desktop-v0.3.2` tag for an explicit publish: locked Node, plugin and Rust regressions run first; the gated `desktop:build` script compiles without signing secrets, invokes the separate Tauri signer only for the signing step, and independently verifies the signature against the shipped public key before assembly and verification upload the immutable installer and metadata to `folio-desktop-feed`. `prepare-release.mjs` produces `latest.json`, `SHA256SUMS.txt` and `release-receipt.json`; public metadata, hashes, version and signatures can be checked independently. See the [0.3.2 release notes](aura-folio/folio-desktop/RELEASE-0.3.2.md), [download guide](aura-folio/docs/DOWNLOAD.md) and [code-signing policy](aura-folio/docs/CODE_SIGNING_POLICY.md). This is Tauri updater minisign, not Windows Authenticode; Windows may still show an unknown publisher, and NSIS offers no rollback once installation starts.

The packages under [`aura-folio/packages`](aura-folio/packages) are maintained against official DSH compatibility in [`docs/compat.md`](aura-folio/docs/compat.md). Older launcher documentation is preserved but does not override the current Folio docs above.

## License

[MIT](LICENSE). AuraFolio is not an official DeepSeek project; DSH and its plugins retain their own terms.
