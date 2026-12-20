# Aura

[![license: MIT](https://img.shields.io/badge/license-MIT-2ea44f)](LICENSE)

[中文](README.zh.md)

**Folio Desktop 0.3.1** is the current Windows app in this repository: a **Tauri 2 + React + Rust** launcher for the official DeepSeek Harness (DSH) Web Host. It owns the window and the Host process it starts, then opens the real official UI in that same window. Folio enhancements remain ordinary `@aurafolio/*` DSH packages loaded by the official Host.

Folio does **not** implement chat, tools, permissions, sessions, models, or credentials. It is not an official DeepSeek product. DSH is installed separately and is not bundled.

![Folio 0.3.0 frameless desktop shell, historical screenshot](aura-folio/docs/evidence/assets/folio-0.3.0-frameless-official.webp)

## What Folio 0.3.1 keeps

- **Official Host, not another assistant.** Folio checks for an existing official Host before touching anything. If one is already running, it only reports that Host's loopback port and does not stop, restart, modify, or inject it. Otherwise it uses the official DSH CLI to prepare the shared `web` profile, starts one Host it owns, and stops only that process tree when appropriate.
- **Nine shipped packages.** The bundle plus eight declared enhancements: `rail`, `cardea`, `tools`, `theme`, `settings`, `core`, `loop`, and `memory`. The retired AuraFolio review plugin is not shipped or declared. The experimental `@aurafolio/folio` directory is not shipped by the app. The bundle's `engines.dsh` range is `>=0.3.0-rc.1 <0.4.0`; the verified baseline is `0.3.0-rc.4`.
- **A real frameless desktop window.** Custom minimize, maximize/restore, and close buttons work on both the local React startup/recovery page and the remote official UI. The official header stays draggable in its blank areas, double-click maximizes, native edge resizing remains available, and official right-side actions are given room instead of being covered. The official loopback page receives only six window actions through a dedicated capability.
- **Native tray.** Show Folio, return to the phone-remote entry in Folio's rail, check for updates (installed NSIS builds only), or quit. A second launch focuses the existing instance. Normal exit cleans up only the Host and remote processes owned by this launcher.
- **Phone remote.** The existing official token/device-session flow, Caddy reverse proxy, Cloudflare tunnel, LAN selection, `auto`, and IPv6 `direct6` modes are available from the Folio rail. Login and device revocation stay with official DSH. Real-phone, public-tunnel, router, and UAC/firewall acceptance remains an explicit unverified boundary.
- **Signed desktop updater.** Updates are manual from the installed tray menu. Tauri's updater verifies the installer's version-bound minisign signature against the embedded public key, with separate download and install confirmations. The update handoff stops only launcher-owned processes and restores an owned Host if the installer cannot start. The minisign signature is not Windows Authenticode signing.

The earlier repository-only 0.2.0 "quiet journey" and SQLite ledger are historical, not a feature of 0.3.x. Folio does not read, migrate, or delete those records. The Electron and experimental `launcher-tauri` trees and their old feeds/docs remain in the repository for history; they are not the current desktop app or update channel.

## Start here

- [Folio Desktop README](aura-folio/folio-desktop/README.md) — use, data locations, build and verification commands.
- [Folio Desktop design](aura-folio/folio-desktop/DESIGN.md) — process/trust boundaries, framing, loopback bridge, remote recovery, update handoff.
- [Folio 0.3.1 release notes](aura-folio/folio-desktop/RELEASE-0.3.1.md) — reader studies, project index, memory controls and retirement of the old review plugin.
- [0.3.0 historical acceptance record](aura-folio/docs/evidence/2026-12-20-folio-desktop-0.3.0.md) — the earlier release's artifacts, isolated checks and acceptance gaps.
- [Privacy policy](aura-folio/docs/PRIVACY.md) · [Download guide](aura-folio/docs/DOWNLOAD.md) · [Code signing policy](aura-folio/docs/CODE_SIGNING_POLICY.md).

## Data and security in one screen

Folio defaults to the official `~/.dsh` (or explicit `DSH_HOME`) and the official `web` profile. It creates no separate task database. Its `%APPDATA%\dev.aurafolio.folio` area holds small launcher preferences/logs and phone-remote preferences (enabled/mode/port only); the reusable pairing value is memory-only and never saved there, and logs avoid startup tokens and pairing material. Remote-mode logs may include the chosen base URL. The local plugin bridge is loopback-only with a per-launch random token and requires a present, exact official-Host Origin; missing Origin is denied. File access is limited to Host-registered workspace roots, with sidecar-only writes, an explicit native display-type allowlist for `open`, and link-alias rejection on write/open. No telemetry, bundled model credentials, or implicit Host upgrade runs at startup.

## Source and release engineering

The maintained desktop project is [`aura-folio/folio-desktop`](aura-folio/folio-desktop). Its locked JavaScript dependencies build the React assets; `cargo test --lib` exercises the Rust launcher. The signed release workflow is `.github/workflows/folio-desktop-feed.yml`: it expects the repository Actions secrets for the minisign private key, produces the NSIS installer plus `.sig`, then assembles `latest.json` and checksums for the separate `folio-desktop-feed` release. Publishing is a separate workflow action. The 0.3.1 installer was built, signed with the production minisign key and verified locally; it was not uploaded or published to the feed.

The packages under [`aura-folio/packages`](aura-folio/packages) are maintained against official DSH compatibility in [`docs/compat.md`](aura-folio/docs/compat.md). Older launcher documentation is preserved but does not override the current Folio docs above.

## License

[MIT](LICENSE). AuraFolio is not an official DeepSeek project; DSH and its plugins retain their own terms.
