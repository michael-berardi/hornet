# Changelog

## 0.2.6 — 2027-01-02

### Changed

- Rebuilt on Clack 0.12.0 and Bezel 0.7.14.

## 0.2.5 — 2027-01-02

### Changed

- Rebuilt on Clack 0.11.0 and Bezel 0.7.13.

## 0.2.4 — 2027-01-01

### Changed

- Rebuilt on Clack 0.10.13 (fixing borrowed-view use-after-free in `splitn`/`rsplitn` and view-returning calls) and Bezel 0.7.13.

## 0.2.3 — 2026-12-29

### Changed

- Rebuilt on Clack 0.10.12 and Bezel 0.7.13.
- Refreshed stock Hornet vs. Buzz benchmarks on Hornet 0.2.3 (Bezel 0.7.13 + Clack 0.10.12).

## 0.2.2 — 2026-12-29

### Changed

- Rebuilt on Clack 0.10.12 and Bezel 0.7.12.

## 0.2.1 — 2026-12-29

### Fixed

- **Native Drag-and-Drop Uploads (`bezel:drop` + `native.media.uploadPath`)**: Handle Bezel native Finder file-drop events directly and stream bytes from disk to Blossom `PUT /upload` (with `X-SHA-256` and local cache population) instead of relying on HTML5 `drop` events intercepted by `BezelDropView`.
- **Resilient File Picker & Clipboard Image Paste**: Keep the file picker `<input type="file">` mounted outside `#app` so relay-triggered re-renders never cancel an open `NSOpenPanel` selection; support Finder-copied image files in `clipboardReadImage`; surface upload errors cleanly as toasts with an uploading indicator instead of swallowing failures.
- **Authenticated Blossom Image Loading**: Render a loading placeholder instead of an unauthenticated `<img src>` while Blossom `t=get` media fetch is in flight in native mode, deduplicate concurrent fetches per URL, and read/write `filename` in `imeta` tags for full Buzz Desktop compatibility.
- **Image-Only Direct Messages**: Encrypt a non-empty Buzz-compatible markdown payload when sending a DM containing attachments with no caption so NIP-44 v2 encryption never fails on empty plaintext.
- **Version Metadata**: Derive the native `User-Agent` and `appInfo.version` from the bundle version (`0.2.1`).

## 0.2.0 — 2026-12-29

### Fixed & Improved

- **Sidebar & macOS Stoplights**: Removed the left community rail bar and placed macOS traffic lights cleanly above the workspace header using Bezel 0.7.12 live safe-area CSS vars (`--bezel-safe-area-top`, `--bezel-safe-area-left`, `data-bezel-drag-region`), with a workspace switcher popover (`Workspace ▾`), connection status indicator + retry action, and Agents/Settings footer buttons.
- **Buzz Desktop Import**: `Import from Buzz Desktop` now reads Buzz Desktop's WebKit LocalStorage (`buzz-client.v1:<pubkey>`) in addition to macOS Keychain to import communities and profile metadata, deduplicates existing communities, and immediately connects/reconnects all configured relays after identity import.
- **Live Buzz Relay Compatibility**: Waits for NIP-42 `AUTH` challenge & `OK` before sending initial `REQ`s on auth-required relays, parses Buzz `kind: 39000` `["t", "dm"]` channels with human peer names under Direct Messages, subscribes to `kind: 40002` agent messages alongside `kind: 9`, preserves plaintext DM messages safely, auto-selects `#general` on connect, and supports click/keyboard/drag channel selection.
- Rebuilt on Bezel 0.7.12 with automatic traffic-light collision verification in `--mirror`.

## 0.1.2 — 2026-12-29

- Rebuild on Bezel 0.7.10 for clean `--help` / `-h` exit-0 CLI handling without launching a GUI window, and align fallback Clack/Bezel version metadata.

## 0.1.1 — 2026-12-29

- Add Update Contract v1 documentation (`docs/updates.md`) covering anonymous 24-hour GitHub Release checks, opt-out controls, SHA-256 + Apple Developer ID verification, and durable rollback.

## 0.1.0 — 2026-12-29

Initial open-source release of Hornet — a native Bezel + Clack desktop client for Buzz.

- Native macOS Keychain custody (`com.paretocybernetics.hornet`) with one-click
  import from existing Buzz Desktop installations and `nsec1` / hex keys.
- Native C11 cryptography verified against official BIP-340 Schnorr and NIP-44 v2
  test vectors, plus NIP-98 HTTP auth and Blossom `kind 24242` (`X-SHA-256`) media auth.
- Full Buzz messaging workflow: multi-community switcher, public & private channels,
  direct messages (kind `41010`, membership notices `44100`/`44101`, edits `40003`, NIP-42 `22242`), threads (NIP-10), emoji reactions (`kind 7`),
  deletions (`kind 5`), GFM markdown, `@mention` and `#channel` autocomplete, voice
  notes, image lightbox, full-text search (`Cmd+F`), and quick switcher (`Cmd+K`).
- Built-in drag-and-drop sidebar ordering synced across devices via Buzz's encrypted
  `channel-workspace-sort` NIP-44 register format, plus Buzz `apiVersion: 1` plugin
  loader and Buzz plugin import.
- Cross-device encrypted read-state (NIP-RS `read-state:<32-hex>`),
  starred chats (`channel-stars`), native macOS Dock unread badge, macOS notifications,
  `hornet://` & `buzz://` deep links, bounded 256 MB Blossom media cache, and local
  CLI agent runner using tools already on `PATH`.
