# Privacy

Hornet is a local-first desktop client with zero telemetry, zero analytics, and
zero third-party tracking servers.

- **Key custody:** Your Nostr private key (`nsec`) is generated locally and stored
  in your macOS Keychain (`com.paretocybernetics.hornet`). It never leaves native
  memory in plaintext unless you explicitly export it.
- **Direct relay connections:** Hornet connects directly over TLS 1.2+/1.3 to the
  Buzz relays you add. No proxy, cloud sync service, or telemetry endpoint sits
  in between.
- **Same-origin Blossom media protection:** Signed Blossom media authorization
  headers (`kind 24242`) are attached only to URLs matching the configured relay's
  exact origin, preventing credential leakage to external domains.
- **Bounded local storage:** Settings, community metadata, drafts, and read marks
  live in `~/Library/Application Support/Hornet/` (mode `0700`/`0600`). Cached
  media lives in `~/Library/Caches/com.paretocybernetics.hornet/media/` with an
  automatic 256 MB LRU cap and a one-click clear button in Settings.
- **Update checks:** Hornet checks `https://api.github.com/repos/michael-berardi/hornet/releases/latest`
  at most once per 24 hours with zero identifying headers. You can disable update
  checks from the app menu or by setting `HORNET_NO_UPDATE_CHECK=1`.
