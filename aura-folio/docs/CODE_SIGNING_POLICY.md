# Code signing and release authenticity

This page describes **Folio Desktop 0.3.1**, the current Tauri 2 Windows app in [aura-folio/folio-desktop](../folio-desktop/README.md).

## Two different signatures

| Mechanism | What it proves | Current status for Folio 0.3.1 |
|---|---|---|
| Tauri updater **minisign** signature over the NSIS installer | The payload matches the private key corresponding to the public key embedded in the app, and the updater's signed-version check ties it to the offered version | The final frozen 0.3.1 installer has a local production-key signature verified against the production public key with an independent verifier; the original payload was accepted and a one-byte tampered copy was rejected. Assets are staged locally, not uploaded to the public feed; do not infer publication from this source statement. |
| Windows **Authenticode** publisher signature | Windows can identify the signing certificate/publisher for the PE installer | No active signing service is claimed for 0.3.1. Unless a future artifact is independently verified as Authenticode-signed, expect an unknown publisher and possible SmartScreen warning. |

Minisign protects in-app update delivery and integrity; it is **not** Authenticode, does not establish a Windows publisher identity, and does not by itself clear SmartScreen warnings. `SHA256SUMS.txt` is only a transport checksum, not a signature.

## How the current update artifacts are signed

`.github/workflows/folio-desktop-feed.yml` is the intended build-and-upload workflow for `folio-desktop-feed`. Its build step expects repository Actions secrets for `TAURI_SIGNING_PRIVATE_KEY` and, when configured, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. They are injected only into the build process. Private keys, passwords, decoded key material and signing commands containing key values must never be committed, printed, attached to a report or included in app logs.

The release overlay `src-tauri/tauri.release.conf.json` enables updater artifacts. `pnpm desktop:build` passes it to Tauri and is intended to build the x64 NSIS installer plus its detached `.sig`. `scripts/prepare-release.mjs` requires the installer, a matching signature file and the current release notes; it copies installer/signature and emits `latest.json` and `SHA256SUMS.txt`. The configured endpoint is:

`https://github.com/Ck-epsilon/Aura/releases/download/folio-desktop-feed/latest.json`

The embedded updater public key is in `src-tauri/tauri.conf.json`. Public key material is intentionally public; its private counterpart is not in this repository. The updater is manual, checks that the signed version matches the manifest, and asks separately before download and install. It does not run at startup.

Uploading assets to the release feed and triggering a publishing workflow are separate actions from building and signing locally. A source checkout, a test run, a locally signed installer, or the existence of this workflow must not be described as a published signed 0.3.1 release. In the 0.3.1 pass, the Tauri build emitted the NSIS installer but the command exited 1 at its final updater-signing step because the private-key environment was not loaded. The official Tauri signer then signed that installer offline with the production key and exited 0. No public feed upload or GitHub Release publication was performed. The dated [0.3.0 acceptance report](evidence/2026-12-20-folio-desktop-0.3.0.md) is historical; 0.3.1 hashes, independent verification, installation and rollback receipts are retained in the local release working evidence.

## Signing scope and limits

- The current signed-update subject is the per-user NSIS installer produced by the release build. Bundled Caddy, cloudflared, WebView2 and other upstream binaries have their own provenance and licenses; they are not re-signed by Folio.
- `latest.json`, `.sig`, checksums, release notes, source archives and the embedded updater public key are metadata, not Authenticode-signed PE files.
- An Authenticode signature alone would not replace Tauri's update signature. Neither signature substitutes for independent review of the code, release scripts or secrets handling.
- On installer handoff, the launcher stops only the official Host/phone remote it owns. Failure before the NSIS process starts can restore its stopped Host. Once the installer runs, its own rollback and elevation behavior governs.
- The older Electron/Tauri `0.1.x` and `0.2.0` feeds and installer names are legacy and outside this current policy path. Their prior signing or release records do not establish the status of Folio 0.3.1.

## Project and release handling

- Repository: <https://github.com/Ck-epsilon/Aura> — MIT license; source, issue tracker and CI history are public.
- Maintainer: [Ck-epsilon](https://github.com/Ck-epsilon). Releases must come from reviewed source and pinned dependencies; do not publish from a dirty or ad-hoc local tree as if it were the reviewed commit.
- [Privacy policy](PRIVACY.md) · [Download guide](DOWNLOAD.md) · [Current release notes](../folio-desktop/RELEASE-0.3.1.md).

An earlier SignPath Foundation application was submitted for old-shell code signing on 2026-12-17 and remained pending in the records reviewed on 2026-12-20. That application is **not evidence that SignPath signing is active**, and 0.3.1 does not claim SignPath Foundation or any other Authenticode certificate. Any future signing arrangement must be documented with its actual verified publisher identity and scope before release claims change.
