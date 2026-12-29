# Architecture

Hornet replaces Tauri, Rust, and bundled multi-megabyte runtimes with three thin native layers on top of [Bezel](https://github.com/michael-berardi/bezel) and [Clack](https://github.com/michael-berardi/clack):

1. **Clack Host (`native/hornet_host.cl`, `native/hornet_nostr.cl`)**
   - Manages Bezel lifecycle hooks (`bezel_clack_start`, `bezel_clack_ipc`, `bezel_clack_stop`), macOS application menus, atomic local state persistence (`~/Library/Application Support/Hornet/state.json`), and the Buzz `apiVersion: 1` plugin registry (including one-click import from existing Buzz Desktop profiles).
   - Provides deterministic Nostr protocol helpers and FNV-1a base36 sidebar row codes.

2. **Auditable C11 Cryptography (`native/hornet_crypto.h`, `native/hornet_crypto.c`)**
   - Zero external crypto dependencies. Uses Apple CommonCrypto (`CC_SHA256`, `CCHmac`) and `getentropy` on macOS (with portable FIPS 180-4 SHA-256 and `/dev/urandom` fallbacks).
   - Implements constant-time `secp256k1` scalar multiplication, BIP-340 Schnorr signing and verification, unhashed ECDH x-coordinate derivation, RFC 8439 ChaCha20, RFC 5869 HKDF-SHA256, NIP-44 v2 padded encryption with constant-time HMAC verification, and BIP-173 Bech32 (`nsec1`/`npub1`).
   - Verified in `tests/crypto_test.c` against official BIP-340, NIP-44 v2, and NIP-19 test vectors under `-Wall -Wextra -Werror -Wpedantic` and AddressSanitizer/UBSan.

3. **macOS Native Platform Bridge (`native/hornet_macos.m`)**
   - **Keychain custody:** Stores the user's private key in macOS Keychain (`com.paretocybernetics.hornet`) and supports one-click migration from Buzz Desktop (`xyz.block.buzz.desktop.identity`).
   - **Relay WebSocket & HTTP:** Uses `NSURLSession` (`TLSMinimumSupportedProtocolVersion = TLS 1.2`, TLS 1.3 + hybrid ML-KEM preferred) for persistent `wss://` relay connections, NIP-11 metadata, and NIP-98 (`kind 27235`) HTTP requests.
   - **Blossom Media & Bounded LRU Cache:** Computes SHA-256 natively, uploads via `PUT /upload` with both `Authorization: Nostr <kind 24242>` and `X-SHA-256`, enforces strict same-origin relay checks on private `t=get` reads, and maintains a 256 MB LRU disk cache.
   - **OS Integration:** Native Dock unread badge (`NSDockTile`), `UNUserNotificationCenter` notifications with click-to-jump routing, `hornet://` and `buzz://` deep-link handling, clipboard image paste/copy, `~/Downloads` export with Reveal in Finder, `IOPMAssertion` keep-awake, and interactive `forkpty` terminals for local CLI agents on `PATH`.

4. **Zero-Dependency WebView UI (`web/`)**
   - TypeScript + Vite frontend compiling to 185.7 KB total (48.3 KB gzipped) served exclusively from `bezel://hornet` under a strict Content Security Policy.
   - Implements full Buzz wire compatibility: kinds `0`, `5`, `7`, `9`, `9000–9022`, `24242`, `27235`, `30078` (`read-state:<32-hex>`, `channel-stars`, `channel-workspace-sort` / `channel-sort`), `39000`, `39002`, and `41010 DMs, 40003 edits, 44100/44101 membership notices, 22242 NIP-42 auth` DMs.
