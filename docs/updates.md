<!-- update-contract: v1 -->
# Updates

Hornet checks for stable updates anonymously and never interrupts active work.

## How update checks work

- **Source:** One anonymous HTTPS GET to `https://api.github.com/repos/michael-berardi/hornet/releases/latest` using the fixed User-Agent `hornet-update-check` (4-second timeout). No user ID, machine ID, or usage telemetry is sent.
- **Cadence:** At most once every 24 hours, triggered asynchronously after the window opens (never on the startup path).
- **Disabled automatically:** In headless or mirror runs, under `CI`, or when `HORNET_NO_UPDATE_CHECK=1` or `BEZEL_NO_UPDATE_CHECK=1` is set.
- **In-app controls:** Open **Hornet → Check for Updates Automatically** in the macOS menu bar, or open **Settings → Updates** to check manually, view the current version, or open the latest release page. When a newer stable release is found, Bezel's non-blocking bottom notice offers **Open release page**, **Later** (24 h), and **Skip** (until a newer version).

## Verified installation & rollback

Installing or updating via `scripts/install.sh`:

1. Downloads `Hornet-<version>-macos-arm64.tar.gz` and `SHA256SUMS` from GitHub Releases.
2. Verifies the archive SHA-256 checksum against `SHA256SUMS` before unpacking.
3. Verifies the unpacked `Hornet.app` Apple Developer ID code signature (`com.paretocybernetics.hornet`, Team ID `T63VT9UAY2`, hardened runtime).
4. Saves the previous installation in `~/Library/Application Support/Hornet/rollback/Hornet.app.previous` before atomically swapping `/Applications/Hornet.app`.

## Local files

- `~/Library/Caches/hornet/update.json` — last check timestamp, result, and skipped version (`0600`).
- `~/Library/Application Support/hornet/updates-off` — present only when automatic checks are turned off in the menu bar.
- `~/Library/Application Support/Hornet/rollback/Hornet.app.previous` — durable rollback copy kept across upgrades.
