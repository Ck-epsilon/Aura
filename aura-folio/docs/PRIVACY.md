# Privacy policy

This policy describes the current **Folio Desktop 0.3.1** app. Folio is a local Windows desktop launcher and a set of plugins for DeepSeek Harness (DSH). It contains no analytics, telemetry, advertising or crash reporter, creates no AuraFolio account, and does not sell or share user data. DSH is a separate product with its own behavior and privacy terms.

## Data kept on your computer

- **Official DSH data.** By default Folio uses the existing `~/.dsh`; an explicit `DSH_HOME` takes priority. Sessions, workspace registrations, credentials, installed plugins, model settings and official profile data belong to DSH and remain under its management. Folio links its bundled packages into the shared `web` profile through the official CLI. It does not copy or delete old Folio 0.1.x/0.2.x homes or the 0.2.0 SQLite ledger.
- **Folio launcher data.** The current identifier is `dev.aurafolio.folio`; on the tested Windows account its roaming application-data directory is `%APPDATA%\dev.aurafolio.folio`. It contains small settings/preferences, unread markers, bounded diagnostic logs (`logs\folio-launcher.log` and its previous rotation), phone-remote preferences (enabled/mode/port only) and temporary Caddy/helper configuration while remote access is running. A reusable Folio pairing value is kept only in process memory: it is not written to `remote-state.json`, and a legacy candidate's stored field is dropped and scrubbed on load. Window behavior and preferences are recorded locally. Theme choice, rail thickness and quiet-motion preferences are stored in the WebView's browser-local storage under AuraFolio's own keys; they do not rewrite official DSH theme or font preferences. The old Electron `%APPDATA%\aurafolio-launcher` and experimental `%APPDATA%\dev.aurafolio.desktop` directories are not the current app's state and are not imported by 0.3.1.
- **WebView2.** Microsoft's WebView2 runtime renders both Folio's local page and the official Host. The official web application may keep site data such as cookies, local storage, cache, IndexedDB or service workers in the WebView2 user-data folder. Folio does not install analytics in that page. Current 0.3.1 has no WebView2 cache-clearing, autostart, custom URL protocol/deep-link or legacy-Home migration path; the old shells' features do not describe this app.
- **Diagnostics.** Logs are local, size-bounded text. Folio does not intentionally write Host startup URLs/tokens, bridge tokens, pairing values/URLs, QR contents or chat content to them. Remote-mode diagnostics can include the chosen LAN, tunnel or IPv6 base URL and address; that base URL is not the pairing QR URL and alone does not grant the official login. Treat logs and whole app-data folders as private when sharing diagnostics; errors can include local paths.
- **Bundled remote tools.** Caddy and cloudflared are installed as private resources beside the application, not as system services. If the bundled cloudflared resource is missing or too small, an explicitly enabled tunnel can download a replacement from Cloudflare's GitHub releases into Folio's local application data. Downloads and temporary state are not uploaded to the project.

Uninstalling Folio removes its program files through the NSIS uninstaller. It does not intentionally erase the official DSH home or its sessions/credentials. Remove local app data separately only if you want those preferences and logs gone.

## When the network is used

Folio itself contacts another system only for a function you request or a component you choose to use:

- **Official DSH, models and integrations.** The installed official Host and any provider you configure communicate with their own endpoints under their terms. Folio does not bundle DSH, model credentials or model weights. Opening the official UI may involve the normal resources it requests.
- **Phone access.** Remote access is off until started from Folio. The bundled Caddy reverse proxy publishes only the official Host on the interface/mode you choose. With `tunnel` or an `auto` fallback, a Cloudflare Quick Tunnel carries traffic through Cloudflare while active; Cloudflare's terms and privacy policy apply. LAN and `direct6` connect directly to your chosen local address instead of creating that tunnel. The official DSH login/device session controls access. Pairing URLs, QR contents and login tokens are secrets and are never included in this repository or project logs.
- **Manual updates.** Updates are never checked at startup. Only choosing the installed app's tray update entry contacts the `folio-desktop-feed` GitHub Release for `latest.json`, then downloads the referenced installer and its signature if you confirm. There is no background update poll.
- **Local files/applications.** Opening a registered workspace file, URL or application occurs only in response to an action through the official UI and the authenticated loopback bridge.

## Loopback services

Folio opens a per-launch loopback bridge for the official page's bundled plugins, using a random per-launch token and requiring an exact current-Host `Origin`; a missing `Origin` or a request before Host readiness is denied. File read, stat, write and open operations are confined to registered workspace roots after resolving links/junctions. Writes are further limited to the `.aurafolio` sidecar or root `AGENTS.md`, with type and size restrictions. Open accepts only an explicit native allowlist of document/data/source/image extensions and refuses unknown types, directories, executable/script-host/installer/shortcut/macro types; HTML/SVG are browser content rather than claimed inert content. Write and open reject link aliases below the root and re-check their real target against those restrictions. The bridge is not bound to a public interface. Phone remote, when explicitly started, adds its own loopback reverse-proxy/helper and selected LAN, tunnel or IPv6 listener; this is the network exposure you requested. No generic shell-execution service is exposed by the bridge.

## Third-party components

Their licenses and terms apply when used. The main runtime components relevant to this policy are:

- **Tauri and its official tray, single-instance, dialog and updater components** — desktop framework and local integration: <https://tauri.app/>. The updater contacts only its configured feed after a manual action and adds no analytics.
- **Microsoft Edge WebView2** — local browser runtime: <https://learn.microsoft.com/microsoft-edge/webview2/> and its [data/privacy documentation](https://learn.microsoft.com/microsoft-edge/webview2/concepts/data-privacy). The installer's WebView2 bootstrapper may contact Microsoft only if the runtime needs to be installed.
- **Caddy** — bundled local reverse proxy used for phone access: <https://caddyserver.com/>. It serves the configured reverse proxy while remote access is active.
- **cloudflared / Cloudflare Quick Tunnel** — optional tunnel: <https://github.com/cloudflare/cloudflared/>; [Cloudflare privacy policy](https://www.cloudflare.com/privacypolicy/).
- **Rust `qrcodegen`, `tiny_http`, `ureq`, `getrandom`, `if-addrs`, `semver` and related libraries** — local QR rendering, loopback helper and networking. QR rendering itself makes no network connection. See [THIRD-PARTY.md](THIRD-PARTY.md) for the repository's component notices.
- **DeepSeek Harness (DSH)** — installed separately, not bundled. Refer to DeepSeek's own privacy terms for the Host and configured providers.

The Electron and experimental Tauri launchers in this repository are legacy software. Their old feeds, cache clearing, autostart/deep-link registry entries and state directories are not behavior of Folio 0.3.1 and are not covered as current functionality by this policy.

## Code signing and network transfer

Current minisign signatures authenticate in-app update payloads; they do not identify a Windows publisher, and they do not gather user information. The previously submitted SignPath Foundation application is not an active signing service for 0.3.1; see the [code signing policy](CODE_SIGNING_POLICY.md).

This program does not transfer information to other networked systems unless requested by the user or operator, or required by a component they choose to use, such as DSH, a configured model provider, a phone-remote tunnel, or a manual update. Questions can be raised through the public [issue tracker](https://github.com/Ck-epsilon/Aura/issues) without including tokens, private logs or session content.
