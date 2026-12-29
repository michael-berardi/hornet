# Hornet — Project Rules

Hornet is an open-source native Buzz desktop client built with Bezel and Clack.

- **Zero Tauri:** Never add `@tauri-apps/*`, Rust crates, or `tauri://` origins.
  All desktop shell and native host features live in Clack (`native/*.cl`), C11
  (`native/hornet_crypto.c`), and Objective-C (`native/hornet_macos.m`) on Bezel.
- **Strict OSS hygiene:** Keep this repository provider-neutral and free of
  personal names, private domains, client names, or credentials.
- **Wire compatibility:** Preserve exact Buzz protocol wire compatibility for
  Nostr event kinds (`0`, `5`, `7`, `9`, `24242`, `27235`, `30078`, `39000`,
  `39002`, `9000–9022`, `41010 DMs, 40003 edits, 44100/44101 membership notices, 22242 NIP-42 auth`), NIP-44 v2 records (`read-state:<32-hex>`,
  `channel-stars`, `channel-workspace-sort` / `channel-sort`),
  and Blossom `X-SHA-256` uploads.
- **macOS naming:** Label macOS builds `macOS (Apple Silicon)` or `macOS (Apple Intel)`,
  never `Darwin`.
- **Verification:** Run `tests/crypto_test`, `clack test` / Clack tests,
  `node --test tests/ui_test.mjs`, `bezel bundle --release`, and headless Bezel
  mirror checks before shipping.
