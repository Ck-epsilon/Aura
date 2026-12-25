# Code signing and release authenticity

This page describes **Folio Desktop 0.3.5**, the current Tauri 2 Windows app in [aura-folio/folio-desktop](../folio-desktop/README.md).

## Two different signatures

| Mechanism | What it proves | Current status for Folio 0.3.5 |
|---|---|---|
| Tauri updater **minisign** signature over the NSIS installer | The payload matches the private key for the public key embedded in the app; the signed comment identifies the installer filename and version | CI signs the current release installer with the project production key in a dedicated signer step, verifies the detached `.sig` with the shipped public key, and publishes the result to the feed only after gated checks. Public metadata, receipt, and the downloaded files' hashes and signature can be checked independently. |
| Windows **Authenticode** publisher signature | Windows can identify the signing certificate/publisher for the PE installer | No active Authenticode signing service is claimed for 0.3.5. Expect an unknown publisher and possible SmartScreen warning. |

Minisign protects in-app update delivery and integrity; it is **not** Authenticode, does not establish a Windows publisher identity, and does not by itself clear SmartScreen warnings. `SHA256SUMS.txt` is only a transport checksum, not a signature. `release-receipt.json` is a machine-readable record, not a signature.

## How 0.3.5 is built and published

The `.github/workflows/folio-desktop-feed.yml` workflow is pinned to commit SHAs for its Actions. It first checks the declared package/Cargo/Tauri version, release notes and inputs, builds the desktop resources, runs the frozen Node dependencies' tests, Rust library tests and plugin regressions. `pnpm desktop:build` points to `scripts/build-signed-release.mjs`: it removes Tauri signing variables while compiling and bundling the unsigned NSIS installer with `tauri.unsigned.conf.json`, then restores the repository-provided secret only in the environment of the dedicated Tauri signer child for that installer. The script fails on absent credentials, verifies the detached signature against the app's embedded public key, and refuses to overwrite a same-version installer or signature. Private keys, passwords, decoded key material and signing commands must never be committed, printed in logs, attached to a report or included in app logs. Folio Desktop reads only the dedicated `FOLIO_DESKTOP_SIGNING_PRIVATE_KEY` repository secret in its workflow. The legacy `TAURI_SIGNING_PRIVATE_KEY` secrets belong to the older `aura-folio.yml` launcher channel and have a different key id; the workflow test rejects that mapping. Public key material is intentionally public and its private counterpart is not in the repository.

A tag push alone builds testable Actions artifacts and does not publish. The separately gated publish job requires `publish=true` and the exact immutable tag `folio-desktop-v0.3.5` whose peeled commit matches the workflow commit. Publishing downloads the verified staging assets, refuses immutable installer/signature replacement, uploads the `.exe` and `.sig`, then the rolling metadata (`latest.json`, `release-receipt.json`, `SHA256SUMS.txt`) and release notes to the `folio-desktop-feed` Release. `prepare-release.mjs` validates declared versions, installer, signature and size inputs and generates the manifest and receipt; `verify-release.mjs` independently checks generated signatures, hashes, version and URLs. The final public URL readback is part of the workflow.

The configured endpoint is:

`https://github.com/Ck-epsilon/Aura/releases/download/folio-desktop-feed/latest.json`

The embedded updater public key is in `src-tauri/tauri.conf.json`. The updater is manual, checks that the signed version matches the manifest, and asks separately before download and install. It does not run at startup. CI publication and independent public-file checks establish release availability; they do not prove that a particular user's installation, UAC flow or post-NSIS rollback succeeded.

## Signing scope, limits and history

- The signed-update subject is the Windows x64 per-user NSIS installer. Folio bundles Caddy and cloudflared as private resources; WebView2 is a separately acquired Microsoft runtime, not a bundled Folio binary. Upstream components retain their own provenance and licenses and are not re-signed by Folio.
- `latest.json`, `.sig`, checksums, release notes, source archives and the embedded updater public key are metadata, not Authenticode-signed PE files. An Authenticode signature would not replace Tauri's update signature; neither substitutes for code or secrets-handling review.
- On installer handoff the launcher stops only the official Host/phone remote it owns. Failure before the NSIS process starts can restore its stopped Host. Once the installer runs, its own behavior governs, and a failure after NSIS started is not rolled back by this application.
- **0.3.1 is history:** its installer was produced locally, signed offline with the production Tauri key, independently verified, installed and part of a rollback drill; it was never uploaded to the public feed and had no receipt. Its build command's signing step first exited 1 without the key environment, after which the official Tauri signer signed the already-built installer offline. That sequence is not how 0.3.5 is built. See [the 0.3.1 release notes](../folio-desktop/RELEASE-0.3.1.md).
- The older Electron/Tauri `0.1.x` and `0.2.0` feeds and installer names are legacy. Their records do not establish the status of Folio 0.3.5. The earlier SignPath Foundation application for old-shell signing remained pending and is not evidence that SignPath or any other Authenticode signing is active. Any future certificate claim must name the verified publisher identity and scope.

## Project and release handling

Repository: <https://github.com/Ck-epsilon/Aura> — [MITNC-1.0](../LICENSE) source-available license (not OSI open source); source, issue tracker and CI history are public. Maintainer: [Ck-epsilon](https://github.com/Ck-epsilon). Releases come from the reviewed source commit, pinned dependencies and tag-gated production run; do not present an ad-hoc local build as if it were that run.

[Privacy policy](PRIVACY.md) · [Download guide](DOWNLOAD.md) · [Current release notes](../folio-desktop/RELEASE-0.3.5.md).
