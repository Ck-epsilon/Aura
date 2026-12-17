# Privacy policy

AuraFolio is a local Windows shell and plugin set for DeepSeek Harness (DSH). AuraFolio itself does not include analytics, telemetry, advertising, or crash reporting, and it does not create an account or sell or share user data.

## Data stored on your computer

- DSH stores its sessions, settings, credentials, and workspace data in the configured DSH home. That storage belongs to DSH and is governed by DSH's own behavior and your configuration.
- AuraFolio stores its preferences in local browser storage and application data, and writes logs locally.
- The updater does not run at startup and contacts a release feed only after you choose an update action. The Electron updater downloads installers into a local update cache. The experimental Tauri updater downloads and extracts the installer into a temporary folder; this version does not remove that folder automatically.

## Network connections

AuraFolio itself contacts another system only for a function you request:

- **Update check / install.** When you choose “检查更新…” (or accept an update prompt), the Electron launcher requests `latest.yml` and the installer from the project's `aurafolio-feed` GitHub Release, and the experimental Tauri shell requests `latest.json`, the installer, and its `.exe.sig` from the separate `aurafolio-tauri-feed` pre-release.
- **Phone access.** If you enable the phone remote feature, AuraFolio starts the bundled Caddy reverse proxy and, when selected, a Cloudflare Quick Tunnel. Connections from your phone reach your local DSH UI through those components; Cloudflare carries traffic while the tunnel is active. The feature is off unless you start it.
- **Deep links and local files.** Opening a local file or a transcript path happens only in response to your action.
- **DSH and model providers.** AuraFolio launches the DSH you installed. DSH and any model provider or integration you configure communicate with their own endpoints under their own terms and privacy policies. AuraFolio does not bundle DSH or model credentials.

AuraFolio includes third-party open-source components. Their licenses and privacy terms apply when they are used; the bundled licenses are listed in [THIRD-PARTY.md](THIRD-PARTY.md). The links below identify the relevant projects and privacy policies.

- **Electron** — the application framework: <https://www.electronjs.org/>. Electron adds no analytics to AuraFolio's behavior; network connections are those described above.
- **Tauri and its official updater/dialog plugins** — the experimental Rust/Tauri shell and its update client: <https://tauri.app/>. The updater contacts only the configured feed when you choose an update action and adds no analytics.
- **Caddy** — the bundled local reverse proxy: <https://caddyserver.com/>. The Caddy server has no telemetry; it only proxies the connections you configure.
- **cloudflared / Cloudflare Quick Tunnel** — <https://github.com/cloudflare/cloudflared>. When you enable the optional quick tunnel, traffic passes through Cloudflare; Cloudflare's privacy policy: <https://www.cloudflare.com/privacypolicy/>.
- **qrcode-svg** — a local QR code generator library; it makes no network connections.
- **Microsoft WebView2** — the experimental Tauri prototype may use the WebView2 runtime: <https://learn.microsoft.com/microsoft-edge/webview2/>. WebView2's data and privacy documentation: <https://learn.microsoft.com/microsoft-edge/webview2/concepts/data-privacy>; Microsoft privacy statement: <https://www.microsoft.com/en-us/privacy/privacystatement>. The Tauri prototype may use the WebView2 bootstrapper, which can download the runtime from Microsoft if it is not already installed.
- **DeepSeek Harness (DSH)** — installed by the user, not bundled; DeepSeek Harness privacy policy: <https://www.deepseek.com/en/harness/privacy/>.

## SignPath code signing

Once code signing is active, release artifacts are built by the project's GitHub Actions workflow and submitted to SignPath.io for signing. Signing concerns the build artifact, not information gathered from users on their machines. See the [code signing policy](CODE_SIGNING_POLICY.md).

## This program and network transfer

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it, or required by a component the user chooses to use (for example DSH, a model provider, or a phone-remote tunnel).

## Contact

Questions about this policy can be raised in the public repository's issue tracker: <https://github.com/Ck-epsilon/Aura/issues>.
