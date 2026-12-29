# Security

## Cryptographic Design
- **Identity & signing:** BIP-340 Schnorr signatures over secp256k1 and NIP-44 v2
  (secp256k1 ECDH + HKDF-SHA256 + ChaCha20 + HMAC-SHA256 with constant-time MAC
  verification) run natively in C11 (`native/hornet_crypto.c`), using macOS
  CommonCrypto for SHA-256/HMAC and `getentropy` for CSPRNG randomness.
- **Transport security:** All relay WebSocket (`wss://`) and HTTPS connections use
  Apple `NSURLSession` with strict certificate verification, TLS 1.2 minimum, and
  TLS 1.3 with hybrid post-quantum key exchange (`X25519MLKEM768`) where supported
  by the server.
- **Keychain isolation:** Private keys are stored in macOS Keychain under service
  `com.paretocybernetics.hornet` and wiped from transient stack buffers immediately
  after signing or decryption.
- **Same-origin media auth:** Blossom `kind 24242` `Authorization` headers are
  strictly restricted to the active community relay's exact origin.
- **WebView isolation:** Served from `bezel://hornet` with an explicit Content
  Security Policy and capability-gated IPC (`bezel.toml`). No local HTTP server
  or unauthenticated TCP port is opened.

## Reporting Vulnerabilities
Please report security issues privately via GitHub Security Advisories on
`michael-berardi/hornet` or by contacting security@paretocybernetics.com.
