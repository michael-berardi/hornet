# Hornet Native ↔ WebView IPC Contract

All WebView calls use `window.bezel.invoke("native.<cmd>", payload)` (Bezel 0.7.14).
All async push events from native to WebView use `window.bezel.on("<event>", handler)`.
Zero `@tauri-apps` APIs or `tauri://` URLs are used anywhere.

## Native Commands (`bezel.toml` capabilities)

### 1. Identity & Keychain (`native.identity`)
Payload: `{ "action": "..." , ... }`
- `restore` -> `{ "pubkey": "<64-hex>" | null, "npub": "npub1..." | null, "hasBuzzDesktopKey": boolean }`
- `create` -> `{ "pubkey": "<64-hex>", "npub": "npub1..." }`
- `import` (`{ "secret": "nsec1...|<64-hex>" }`) -> `{ "pubkey": "<64-hex>", "npub": "npub1..." }`
- `importBuzzDesktop` -> attempts to read existing Buzz Desktop keychain item (`xyz.block.buzz.desktop.identity` / `human` or legacy) + Buzz installed plugins/communities; returns `{ "pubkey": "<64-hex>", "npub": "npub1...", "importedPlugins": string[], "legacyCommunities": string[] }` or rejects with named error
- `export` -> `{ "nsec": "nsec1...", "pubkey": "<64-hex>", "npub": "npub1..." }`
- `signOut` -> `{ "ok": true }`
- `signEvent` (`{ "kind": number, "created_at": number, "tags": string[][], "content": string }`) -> signed Nostr event `{ "id", "pubkey", "created_at", "kind", "tags", "content", "sig" }`
- `verifyEvent` (`{ "event": NostrEvent }`) -> `{ "valid": boolean }`
- `nip44Encrypt` (`{ "pubkey": "<64-hex>", "plaintext": string }`) -> `{ "ciphertext": string }` (empty/omitted pubkey means self-encrypt)
- `nip44Decrypt` (`{ "pubkey": "<64-hex>", "ciphertext": string }`) -> `{ "plaintext": string }`
- `nip98Header` (`{ "url": string, "method": string, "body"?: string }`) -> `{ "authorization": "Nostr <b64>" }`
- `blossomAuth` (`{ "verb": "upload" | "get", "sha256": string, "content"?: string }`) -> `{ "authorization": "Nostr <b64>" }`

### 2. Relay WebSocket & HTTP (`native.relay`)
Payload: `{ "action": "...", ... }`
- `connect` (`{ "id": string, "url": "wss://..." }`) -> `{ "id": string, "status": "connecting" | "connected" }`
- `send` (`{ "id": string, "message": string }`) -> `{ "ok": true }`
- `close` (`{ "id": string }`) -> `{ "ok": true }`
- `http` (`{ "url": string, "method"?: string, "headers"?: Record<string,string>, "body"?: string, "nip98"?: boolean }`) -> `{ "status": number, "headers": Record<string,string>, "body": string }`
- `nip11` (`{ "relayUrl": string }`) -> parsed NIP-11 relay info JSON object

Native events emitted:
- `hornet:relay:open` -> `{ "id": string, "url": string }`
- `hornet:relay:message` -> `{ "id": string, "data": string }`
- `hornet:relay:close` -> `{ "id": string, "code": number, "reason": string }`
- `hornet:relay:error` -> `{ "id": string, "error": string }`

### 3. Blossom Media & Cache (`native.media`)
Payload: `{ "action": "...", ... }`
- `upload` (`{ "relayHttpUrl": string, "filename": string, "mimeType": string, "base64": string }`) -> `{ "url": string, "sha256": string, "mimeType": string, "filename": string, "size": number }` (computes SHA-256, sends `Authorization: Nostr <kind 24242>` + `X-SHA-256: <sha256>`)
- `fetch` (`{ "relayHttpUrl": string, "url": string, "sha256"?: string }`) -> `{ "dataUrl": string, "mimeType": string, "size": number, "cached": boolean }` (enforces strict same-origin relay check, signs Blossom `t=get`, caches in bounded LRU disk cache)
- `saveDownload` (`{ "relayHttpUrl": string, "url": string, "filename": string, "sha256"?: string }`) -> `{ "path": string, "size": number }`
- `revealFile` (`{ "path": string }`) -> `{ "ok": true }`
- `copyImage` (`{ "relayHttpUrl": string, "url": string, "sha256"?: string }`) -> `{ "ok": true }`
- `cacheUsage` -> `{ "bytes": number, "files": number, "maxBytes": number }`
- `cacheClear` -> `{ "ok": true, "freedBytes": number }`

### 4. Local State, Communities, Seen & Drafts (`native.store`)
Payload: `{ "action": "...", ... }`
- `load` -> full persisted state `{ "communities": Community[], "activeCommunityId": string | null, "drafts": Record<string,string>, "settings": AppSettings, "seen": Record<string,number> }`
- `saveCommunities` (`{ "communities": Community[], "activeCommunityId": string | null }`) -> `{ "ok": true }`
- `saveSettings` (`{ "settings": AppSettings }`) -> `{ "ok": true }`
- `saveDraft` (`{ "key": string, "text": string }`) -> `{ "ok": true }`
- `mergeSeen` (`{ "community": string, "entries": Record<string,number> }`) -> `{ "merged": Record<string,number> }`

### 5. Plugins (`native.plugins`)
Payload: `{ "action": "...", ... }`
- `list` -> `{ "plugins": PluginRecord[] }` (includes built-in `hornet.sidebar-order` + any installed Buzz `apiVersion: 1` plugins)
- `importUrl` (`{ "id": string, "url": string, "sha256"?: string }`) -> `{ "plugin": PluginRecord }`
- `importFolder` (`{ "path"?: string }`) -> `{ "plugin": PluginRecord }`
- `importFromBuzz` -> scans `~/Library/Application Support/xyz.block.buzz.desktop/profiles/default/registry.json` and copies enabled plugins into Hornet's plugin store -> `{ "imported": PluginRecord[] }`
- `setEnabled` (`{ "id": string, "enabled": boolean }`) -> `{ "ok": true }`
- `remove` (`{ "id": string }`) -> `{ "ok": true }`
- `readSource` (`{ "id": string }`) -> `{ "source": string }`

### 6. OS Shell: Dock, Notifications, Deep Links, Clipboard, Window, Updates (`native.shell`)
Payload: `{ "action": "...", ... }`
- `setBadge` (`{ "count": number, "unread": boolean }`) -> `{ "ok": true }`
- `notify` (`{ "title": string, "body": string, "communityId"?: string, "channelId"?: string }`) -> `{ "ok": true }`
- `notificationPermission` (`{ "request"?: boolean }`) -> `{ "state": "granted" | "denied" | "prompt" }`
- `takeDeepLinks` -> `{ "urls": string[] }`
- `openUrl` (`{ "url": string }`) -> `{ "ok": true }`
- `clipboardReadImage` -> `{ "base64": string, "mimeType": string, "filename": string } | null`
- `keepAwake` (`{ "hold": boolean }`) -> `{ "ok": true }`
- `appInfo` -> `{ "name": "Hornet", "version": "0.1.0", "bezelVersion": string, "clackVersion": string, "platform": "macos" }`
- `titleBarDoubleClick` -> `{ "ok": true }`
- `checkUpdate` -> `{ "current": string, "latest": string | null, "updateAvailable": boolean, "releaseUrl": string | null }`

Native events emitted:
- `hornet:deep-link` -> `{ "url": string }`
- `hornet:notification-click` -> `{ "communityId": string, "channelId": string }`

### 7. Local CLI Agents & PTY Terminal (`native.agents`)
Payload: `{ "action": "...", ... }`
- `detectHarnesses` -> `{ "harnesses": { "id": string, "name": string, "bin": string | null, "version": string | null, "available": boolean }[] }` (detects `claude`, `codex`, `goose`, `pi`, `gauss` on user PATH — zero bundled sidecars)
- `spawn` (`{ "id": string, "command": string, "args"?: string[], "cwd"?: string, "cols"?: number, "rows"?: number }`) -> `{ "id": string, "pid": number }`
- `write` (`{ "id": string, "data": string }`) -> `{ "ok": true }`
- `resize` (`{ "id": string, "cols": number, "rows": number }`) -> `{ "ok": true }`
- `kill` (`{ "id": string }`) -> `{ "ok": true }`

Native events emitted:
- `hornet:pty:data` -> `{ "id": string, "data": string }`
- `hornet:pty:exit` -> `{ "id": string, "code": number }`
