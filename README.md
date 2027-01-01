# Hornet

A native Bezel and Clack desktop client for Buzz relays — 131× smaller on disk and 213× smaller binary than stock Buzz, with zero Tauri and zero bundled runtimes.

**1.61 MB app bundle, 869 KB native binary, and 381.9 ms cold startup vs. 210.7 MB and 180.5 MB for stock Buzz.**

[Website](https://paretocybernetics.com/projects/hornet/) · [Benchmarks](docs/BENCHMARKS.md) · [Architecture](docs/ARCHITECTURE.md) · [Releases](https://github.com/michael-berardi/hornet/releases) · [Changelog](CHANGELOG.md)

| Metric (Apple M5 Max, macOS 27.0.1, 2026-12-29) | Hornet 0.2.3 (Bezel + Clack) | Stock Buzz 1.0.21 (Tauri v2) | Advantage |
| --- | ---: | ---: | ---: |
| App bundle on disk | **1.61 MB** | 210.7 MB | **131× smaller** |
| Main native executable | **869 KB** | 180.5 MB | **213× smaller** |
| Bundled sidecar binaries | **0 B** | 30.1 MB | **Eliminated** |
| Native host process memory (`footprint`) | **28.0 MB** | 145.0 MB (running session) | **5.2× less RAM** |
| Hornet active workspace total (host + WebContent) | **64.0 MB** | — | Zero `tauri.localhost` |
| Hornet cold startup to interactive UI | **381.9 ms** (median of 5) | — | **Sub-400 ms** |

Measured stock vs. stock with `scripts/bench-vs-buzz.sh`. Full methodology and native cryptography timings are in [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

![Hornet 0.2.3 desktop workspace on macOS showing community rail, drag-and-drop sidebar sections, channels, markdown messages, reactions, and composer](docs/assets/hornet-workspace.webp)

## Why Hornet

- **Full Buzz protocol parity without the Tauri tax.** Connect to any Buzz relay over native TLS 1.3 WebSockets with NIP-42 relay sign-in, NIP-29 channels, direct messages (kind 41010, membership notices 44100/44101), NIP-10 threads, message edits (kind 40003), emoji reactions, deletions, NIP-44 v2 encrypted read-state and starred chats, and Blossom media (X-SHA-256 uploads and SHA-256-verified same-origin reads).
- **Drag-and-drop sidebar ordering built in.** Reorder Starred chats, Channels, and Direct Messages directly in the sidebar. Hornet reads and writes Buzz's exact encrypted channel-workspace-sort CRDT register format (automatically preserving existing plugin prefixes) so your order stays synced across Hornet, Buzz Desktop, and web clients.
- **Native macOS Keychain custody and one-click Buzz import.** Private keys live in macOS Keychain and sign natively in C11 (0.78 ms BIP-340 Schnorr, 5 µs NIP-44 v2 round-trip). Import your existing Buzz Desktop Keychain identity and installed v1 plugins in one click.
- **Zero bundled sidecar bloat.** Hornet discovers local CLI agents already on your `PATH` (Claude Code, Codex, Goose, Pi, Gauss) and runs them in an integrated PTY terminal instead of shipping 30 MB of duplicate binaries.
- **Native macOS desktop integration.** Runs on the Bezel origin (zero `tauri.localhost` process) with overlay titlebar, native Dock unread badge, macOS User Notifications with click-to-jump routing, `hornet://` and `buzz://` deep links, bounded 256 MB Blossom media cache, and non-blocking daily update checks.

## Install

Requires macOS 14+ on Apple Silicon.

```bash
curl -fsSL https://raw.githubusercontent.com/michael-berardi/hornet/main/scripts/install.sh | sh
```

Or build from source with [Bezel 0.7.13+](https://github.com/michael-berardi/bezel) and [Clack 0.10.13+](https://github.com/michael-berardi/clack):

```bash
git clone https://github.com/michael-berardi/hornet.git
cd hornet
cd web && npm ci && cd ..
./scripts/build-app.sh
```

## First use

Open `/Applications/Hornet.app` (or launch `dist/Hornet.app`). On first launch, choose **Import from Buzz Desktop** to bring over your Keychain identity and installed plugins in one click, paste an existing private key, or create a new secp256k1 identity. Click **+** in the community rail (or open any Buzz or Hornet invite link) to connect to your relay.

## Updates

Hornet checks GitHub Releases anonymously at most once every 24 hours via Bezel's built-in updater, never interrupts active work, and verifies SHA-256 checksums and Apple Developer ID signatures while keeping a rollback copy in `~/Library/Application Support/Hornet/rollback/`. Disable update checks from the app menu or by setting `HORNET_NO_UPDATE_CHECK=1`.

## Compatibility and limitations

- Prebuilt signed binaries target **macOS (Apple Silicon)** (macOS 14+). Intel macOS and Linux builds are supported from source via Bezel and Clack.
- Hornet implements Buzz's open Nostr, Blossom, NIP-44, and v1 plugin protocols. Proprietary cloud account sync is not included; standard Nostr keys, Buzz Desktop Keychain import, and self-hosted relays work out of the box.

## Privacy

- Zero telemetry, zero analytics, and zero third-party tracking endpoints.
- Private keys stay in macOS Keychain; relay traffic connects directly over TLS 1.2+/1.3 to relays you choose.
- Signed Blossom media headers are strictly locked to the active relay origin; cached media is capped at 256 MB locally.
- Full details are in [PRIVACY.md](PRIVACY.md).

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
