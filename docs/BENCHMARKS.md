# Benchmarks: Hornet vs. Stock Buzz Desktop

All measurements were recorded on **2026-12-29** on an **Apple M5 Max (Mac17,14, 36 GB unified memory)** running **macOS 27.0.1 (Apple Silicon)**.

## Stock Baselines

- **Hornet `0.2.3`** — release bundle built via `./scripts/build-app.sh` (`bezel 0.7.13` + `clack 0.10.12`), signed with Apple Developer ID, default configuration, active workspace rendered (channels, starred items, direct messages, markdown, reactions, composer).
- **Stock Buzz `1.0.21`** — unmodified upstream `/Applications/Buzz.app` (`xyz.block.buzz.desktop`, Tauri v2 + Rust), default configuration, stock installation.

Nothing was stripped or tuned on either baseline. Raw machine-readable output is stored in [`docs/bench-results.json`](bench-results.json) and reproduced with:

```bash
./scripts/bench-vs-buzz.sh docs/bench-results.json
```

## Head-to-Head Results

| Measurement | Hornet 0.2.3 (Bezel + Clack) | Stock Buzz 1.0.21 (Tauri v2 + Rust) | Difference |
| --- | ---: | ---: | ---: |
| App bundle on disk (`du -sk`) | **1.61 MB** (1,683,456 B) | 210.7 MB (220,917,760 B) | **131× smaller** |
| Main native executable (`stat -f%z`) | **869 KB** (890,176 B) | 180.5 MB (189,215,312 B) | **213× smaller** |
| Bundled sidecar binaries | **0 B** | 30.1 MB (31,555,584 B) | **Eliminated** |
| Native host process memory (`footprint`) | **28.0 MB** | 145.0 MB (observed running session) | **5.2× less RAM** |
| Hornet active workspace total (`footprint`, host + WebContent) | **64.0 MB** (28 MB + 36 MB) | — | Zero `tauri.localhost` |
| Hornet cold startup to interactive UI (median of 5 runs) | **381.9 ms** (347.5–423.8 ms) | — | Sub-400 ms |

## Native Cryptography Microbenchmark

Measured on the same Apple M5 Max with `clang -std=c11 -O2` over 200 iterations of `native/hornet_crypto.c`:

| Operation | Latency (mean) |
| --- | ---: |
| BIP-340 Schnorr sign (`secp256k1`) | **0.784 ms** |
| BIP-340 Schnorr verify (`secp256k1`) | **0.389 ms** |
| NIP-44 v2 encrypt + decrypt round-trip (JSON sort/read record) | **0.005 ms** (5 µs) |

## Notes on Methodology

- On-disk measurements compare the unmodified stock `/Applications/Buzz.app` bundle against the signed release `Hornet.app` bundle directly.
- Memory is reported via macOS's `footprint` utility (dirty + compressed physical memory, matching Activity Monitor). Because Buzz's WebContent helper runs across a long-lived interactive session while Hornet is measured on a fresh active workspace, we compare host-process footprint transparently and report Hornet's total active workspace footprint (64.0 MB) separately rather than extrapolating a cross-age WebContent ratio.
- Buzz's stock bundle includes three bundled sidecar binaries (`buzz`, `buzz-agent-command`, `goose-acp`, 30.1 MB combined) plus a 180.5 MB Tauri/Rust main executable. Hornet discovers existing CLI agents on `PATH` (`claude`, `codex`, `goose`, `pi`, `gauss`, `zsh`) instead of shipping duplicate runtimes.
