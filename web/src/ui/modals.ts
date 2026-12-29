import { hasNativeBridge, nativeIdentity, nativeMedia, nativeRelay, nativeShell } from "../ipc.ts";
import { escapeHtml, stripMarkdownPreview } from "../protocol/markdown.ts";
import { parseCommunityLink, renderSimpleQrSvg } from "../protocol/nostr.ts";
import { formatBytes, HornetStore, type SettingsTab } from "../store.ts";
import type { AccentName, ThemeMode } from "../types.ts";
import { formatTime } from "./chat.ts";
import { ICONS } from "./icons.ts";

const ACCENTS: { id: AccentName; label: string; swatch: string }[] = [
  { id: "amber", label: "Hornet Amber", swatch: "#f59e0b" },
  { id: "magenta", label: "Magenta", swatch: "#e11d74" },
  { id: "iris", label: "Iris", swatch: "#6366f1" },
  { id: "cobalt", label: "Cobalt", swatch: "#2563eb" },
  { id: "citrus", label: "Citrus", swatch: "#84cc16" },
  { id: "mono", label: "Mono", swatch: "#71717a" }
];

const SETTINGS_TABS: { id: SettingsTab; label: string }[] = [
  { id: "identity", label: "Identity" },
  { id: "appearance", label: "Appearance" },
  { id: "notifications", label: "Notifications" },
  { id: "plugins", label: "Plugins" },
  { id: "agents", label: "Local CLI Agents" },
  { id: "shortcuts", label: "Shortcuts" },
  { id: "cache", label: "Media Cache" },
  { id: "updates", label: "Updates" }
];

function renderOnboardingModal(store: HornetStore): string {
  return `
    <div class="modal-backdrop">
      <div class="modal-card onboarding-card" role="dialog" aria-modal="true" aria-label="Welcome to Hornet">
        <div class="onboarding-brand">
          <div class="brand-hex">${ICONS.hornet}</div>
          <div>
            <h2>Welcome to Hornet</h2>
            <p class="muted">Native Nostr workspace — NIP-29 communities, NIP-44 sync, Blossom media.</p>
          </div>
        </div>

        <div class="onboarding-grid">
          <button type="button" class="onboard-action primary" id="btn-onboard-buzz">
            <strong>Import from Buzz Desktop</strong>
            <span>1-click transfer of Keychain identity, communities & plugins${store.state.hasBuzzDesktopKey ? " (Detected)" : ""}</span>
          </button>

          <button type="button" class="onboard-action" id="btn-onboard-create">
            <strong>Create New Identity</strong>
            <span>Generate a fresh secp256k1 keypair stored in macOS Keychain</span>
          </button>
        </div>

        <form class="onboard-import-form" id="form-onboard-import">
          <label class="field">
            <span>Or import existing key (nsec1... or 64-char hex)</span>
            <div class="inline-form">
              <input type="password" name="secret" placeholder="nsec1..." autocomplete="off" />
              <button type="submit" class="btn secondary">Import Key</button>
            </div>
          </label>
        </form>

        <div class="modal-foot space-between">
          <span class="muted small">Keys never leave native Keychain storage.</span>
          <button type="button" class="btn ghost sm" data-enable-demo>Preview Demo Mode</button>
        </div>
      </div>
    </div>
  `;
}

function renderAddCommunityModal(store: HornetStore): string {
  const prefill = store.state.pendingDeepLink ?? "";
  return `
    <div class="modal-backdrop" data-close-modal-bg>
      <div class="modal-card" role="dialog" aria-modal="true" aria-label="Add Community">
        <div class="modal-head">
          <h3>Add Community</h3>
          <button type="button" class="icon-btn" data-close-modal aria-label="Close" title="Close">${ICONS.close}</button>
        </div>
        <form id="form-add-community" class="modal-body">
          <label class="field">
            <span>Relay URL, Invite Link, or hornet:// / buzz:// Deep Link</span>
            <div class="inline-form">
              <input type="text" name="url" id="input-community-url" value="${escapeHtml(prefill)}" placeholder="wss://relay.example.org or hornet://join?relay=..." required autofocus />
              <button type="button" class="btn secondary sm" id="btn-preview-nip11">Inspect</button>
            </div>
          </label>
          <div id="nip11-preview" class="nip11-box hidden"></div>
          <label class="field">
            <span>Display Name (optional — auto-filled from NIP-11)</span>
            <input type="text" name="name" placeholder="My Community" />
          </label>
          <div class="modal-foot">
            <button type="button" class="btn ghost" data-close-modal>Cancel</button>
            <button type="submit" class="btn primary">Connect Community</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function renderCreateChannelModal(): string {
  return `
    <div class="modal-backdrop" data-close-modal-bg>
      <div class="modal-card" role="dialog" aria-modal="true" aria-label="Create Channel">
        <div class="modal-head">
          <h3>Create Channel</h3>
          <button type="button" class="icon-btn" data-close-modal aria-label="Close" title="Close">${ICONS.close}</button>
        </div>
        <form id="form-create-channel" class="modal-body">
          <label class="field">
            <span>Channel Name</span>
            <input type="text" name="name" placeholder="design-review" required autofocus />
          </label>
          <label class="field">
            <span>Topic / About</span>
            <textarea name="about" rows="2" placeholder="What is this channel about?"></textarea>
          </label>
          <div class="check-row">
            <label><input type="checkbox" name="isPrivate" /> Private (invite-only)</label>
            <label><input type="checkbox" name="isClosed" /> Closed (admin-managed membership)</label>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn ghost" data-close-modal>Cancel</button>
            <button type="submit" class="btn primary">Create Channel</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function renderNewDmModal(store: HornetStore): string {
  const myPk = store.state.identity?.pubkey;
  const peers = Object.values(store.state.profiles).filter((p) => p.pubkey !== myPk);
  return `
    <div class="modal-backdrop" data-close-modal-bg>
      <div class="modal-card" role="dialog" aria-modal="true" aria-label="New Direct Message">
        <div class="modal-head">
          <h3>New Direct Message (NIP-44)</h3>
          <button type="button" class="icon-btn" data-close-modal aria-label="Close" title="Close">${ICONS.close}</button>
        </div>
        <div class="modal-body">
          <form id="form-new-dm" class="inline-form">
            <input type="text" name="pubkey" placeholder="Paste 64-char hex pubkey..." required />
            <button type="submit" class="btn primary sm">Start DM</button>
          </form>
          ${
            peers.length > 0
              ? `
                <div class="dm-picker-list">
                  ${peers
                    .map(
                      (p) => `
                        <button type="button" class="picker-row" data-start-dm-pk="${escapeHtml(p.pubkey)}">
                          <span><strong>${escapeHtml(p.display_name || p.name || p.pubkey.slice(0, 12))}</strong></span>
                          <span class="muted small">${escapeHtml(p.nip05 || p.title || p.pubkey.slice(0, 14))}</span>
                        </button>
                      `
                    )
                    .join("")}
                </div>
              `
              : ""
          }
        </div>
      </div>
    </div>
  `;
}

function renderQuickSwitcher(store: HornetStore): string {
  const q = store.state.switcherQuery.trim().toLowerCase();
  const items: { kind: string; id: string; commId?: string; label: string; sub: string }[] = [];

  for (const comm of store.state.communities) {
    for (const ch of store.state.channels[comm.id] ?? []) {
      const label = ch.isDm ? store.getChannelLabel(ch) : `#${ch.name}`;
      if (!q || label.toLowerCase().includes(q) || comm.name.toLowerCase().includes(q)) {
        items.push({ kind: "channel", id: ch.id, commId: comm.id, label, sub: comm.name });
      }
    }
  }

  const actions = [
    { id: "create-channel", label: "Create Channel", sub: "Action · New NIP-29 group" },
    { id: "add-community", label: "Add Community", sub: "Action · Connect relay" },
    { id: "settings-agents", label: "Local CLI Agents Terminal", sub: "Action · Launch PTY harness" },
    { id: "settings-appearance", label: "Appearance & Buzz Accents", sub: "Action · Theme & colors" },
    { id: "search", label: "Full-Text Message Search", sub: "Action · Cmd+F" }
  ];
  for (const act of actions) {
    if (!q || act.label.toLowerCase().includes(q)) {
      items.push({ kind: "action", id: act.id, label: act.label, sub: act.sub });
    }
  }

  return `
    <div class="modal-backdrop" data-close-modal-bg>
      <div class="modal-card switcher-card" role="dialog" aria-modal="true" aria-label="Quick Switcher">
        <div class="switcher-input-wrap">
          <span class="ico">${ICONS.search}</span>
          <input type="text" id="input-quick-switcher" value="${escapeHtml(store.state.switcherQuery)}" placeholder="Jump to channel, DM, community, or command..." autofocus />
          <kbd>ESC</kbd>
        </div>
        <div class="switcher-list">
          ${
            items.length > 0
              ? items
                  .slice(0, 14)
                  .map(
                    (it, idx) => `
                      <button
                        type="button"
                        class="switcher-row ${idx === 0 ? "selected" : ""}"
                        data-switch-kind="${it.kind}"
                        data-switch-id="${escapeHtml(it.id)}"
                        data-switch-comm="${escapeHtml(it.commId ?? "")}"
                      >
                        <span class="switcher-label">${escapeHtml(it.label)}</span>
                        <span class="switcher-sub">${escapeHtml(it.sub)}</span>
                      </button>
                    `
                  )
                  .join("")
              : `<div class="muted pad-md">No matching channels or commands.</div>`
          }
        </div>
      </div>
    </div>
  `;
}

function renderSearchModal(store: HornetStore): string {
  const q = store.state.searchQuery.trim().toLowerCase();
  const commId = store.state.activeCommunityId;
  const results: { channelId: string; channelName: string; author: string; time: string; snippet: string; msgId: string }[] = [];

  if (q && commId) {
    for (const ch of store.state.channels[commId] ?? []) {
      const msgs = store.state.messages[`${commId}:${ch.id}`] ?? [];
      for (const m of msgs) {
        if (m.deleted) continue;
        const author = store.getDisplayName(m.pubkey);
        if (m.content.toLowerCase().includes(q) || author.toLowerCase().includes(q)) {
          results.push({
            channelId: ch.id,
            channelName: ch.isDm ? store.getChannelLabel(ch) : `#${ch.name}`,
            author,
            time: formatTime(m.createdAt),
            snippet: stripMarkdownPreview(m.content).slice(0, 140),
            msgId: m.id
          });
        }
      }
    }
  }

  return `
    <div class="modal-backdrop" data-close-modal-bg>
      <div class="modal-card search-card" role="dialog" aria-modal="true" aria-label="Search Messages">
        <div class="switcher-input-wrap">
          <span class="ico">${ICONS.search}</span>
          <input type="text" id="input-fulltext-search" value="${escapeHtml(store.state.searchQuery)}" placeholder="Search messages in current community..." autofocus />
          <button type="button" class="icon-btn" data-close-modal aria-label="Close" title="Close">${ICONS.close}</button>
        </div>
        <div class="search-results">
          ${
            !q
              ? `<div class="muted pad-md">Type keywords or sender name to search messages.</div>`
              : results.length === 0
                ? `<div class="muted pad-md">No messages matched "${escapeHtml(store.state.searchQuery)}".</div>`
                : results
                    .slice(0, 30)
                    .map(
                      (r) => `
                        <button type="button" class="search-row" data-jump-search-ch="${escapeHtml(r.channelId)}" data-jump-search-msg="${escapeHtml(r.msgId)}">
                          <div class="search-row-top">
                            <strong>${escapeHtml(r.author)}</strong>
                            <span class="muted small">in ${escapeHtml(r.channelName)} · ${escapeHtml(r.time)}</span>
                          </div>
                          <div class="search-row-snippet">${escapeHtml(r.snippet)}</div>
                        </button>
                      `
                    )
                    .join("")
          }
        </div>
      </div>
    </div>
  `;
}

function renderLightboxModal(store: HornetStore): string {
  const lb = store.state.lightbox;
  if (!lb) return "";
  const src = lb.dataUrl || store.state.mediaDataUrls[lb.url] || lb.url;
  return `
    <div class="modal-backdrop lightbox-bg" data-close-modal-bg>
      <div class="lightbox-wrap" role="dialog" aria-modal="true" aria-label="Image Lightbox">
        <div class="lightbox-bar">
          <div class="lightbox-title">
            <strong>${escapeHtml(lb.filename)}</strong>
            ${lb.size ? `<span class="muted small">${formatBytes(lb.size)}</span>` : ""}
          </div>
          <div class="lightbox-actions">
            <button type="button" class="btn secondary sm" id="btn-lb-copy">${ICONS.copy} Copy</button>
            <button type="button" class="btn secondary sm" id="btn-lb-download">${ICONS.download} Save</button>
            <button type="button" class="icon-btn" data-close-modal aria-label="Close" title="Close">${ICONS.close}</button>
          </div>
        </div>
        <div class="lightbox-stage">
          <img src="${escapeHtml(src)}" alt="${escapeHtml(lb.filename)}" id="lightbox-img" />
        </div>
      </div>
    </div>
  `;
}

function renderSettingsTabBody(store: HornetStore): string {
  const tab = store.state.settingsTab;
  const { identity, settings, plugins, harnesses, ptySessions, activePtyId, mediaCache, appInfo, updateInfo } =
    store.state;

  if (tab === "identity") {
    const profile = identity ? store.state.profiles[identity.pubkey] : null;
    const qrSvg = identity ? renderSimpleQrSvg(identity.npub, 132) : "";
    return `
      <h4>Nostr Identity</h4>
      ${
        identity
          ? `
            <div class="identity-card">
              <div class="qr-box">${qrSvg}</div>
              <div class="identity-keys">
                <label class="field">
                  <span>Public Key (npub)</span>
                  <div class="inline-form">
                    <input type="text" readonly value="${escapeHtml(identity.npub)}" />
                    <button type="button" class="btn secondary sm" data-copy-text="${escapeHtml(identity.npub)}">Copy</button>
                  </div>
                </label>
                <label class="field">
                  <span>Hex Pubkey</span>
                  <input type="text" readonly value="${escapeHtml(identity.pubkey)}" />
                </label>
                <div class="btn-row">
                  <button type="button" class="btn secondary sm" id="btn-export-nsec">Reveal & Export nsec</button>
                  <button type="button" class="btn danger sm" id="btn-sign-out">Sign Out</button>
                </div>
                <div id="nsec-export-box" class="nsec-box hidden"></div>
              </div>
            </div>

            <form id="form-profile" class="settings-form">
              <h5>Profile Metadata (kind 0)</h5>
              <div class="grid-2">
                <label class="field">
                  <span>Display Name</span>
                  <input type="text" name="display_name" value="${escapeHtml(profile?.display_name ?? "")}" placeholder="Alex Rivera" />
                </label>
                <label class="field">
                  <span>Handle</span>
                  <input type="text" name="name" value="${escapeHtml(profile?.name ?? "")}" placeholder="alex" />
                </label>
                <label class="field">
                  <span>Title / Role</span>
                  <input type="text" name="title" value="${escapeHtml(profile?.title ?? "")}" placeholder="Protocol Engineer" />
                </label>
                <label class="field">
                  <span>NIP-05 Identifier</span>
                  <input type="text" name="nip05" value="${escapeHtml(profile?.nip05 ?? "")}" placeholder="name@example.org" />
                </label>
              </div>
              <label class="field">
                <span>Avatar URL</span>
                <input type="url" name="picture" value="${escapeHtml(profile?.picture ?? "")}" placeholder="https://..." />
              </label>
              <label class="field">
                <span>Bio</span>
                <textarea name="about" rows="2">${escapeHtml(profile?.about ?? "")}</textarea>
              </label>
              <button type="submit" class="btn primary sm">Publish Profile</button>
            </form>
          `
          : `<p class="muted">No active identity.</p>`
      }
    `;
  }

  if (tab === "appearance") {
    const themes: { id: ThemeMode; label: string }[] = [
      { id: "dark", label: "Dark" },
      { id: "light", label: "Light" },
      { id: "system", label: "System" }
    ];
    return `
      <h4>Appearance</h4>
      <div class="settings-block">
        <div class="block-label">Theme</div>
        <div class="segmented">
          ${themes
            .map(
              (t) =>
                `<button type="button" class="seg-btn ${settings.theme === t.id ? "active" : ""}" data-set-theme="${t.id}">${t.label}</button>`
            )
            .join("")}
        </div>
      </div>

      <div class="settings-block">
        <div class="block-label">Buzz Accent Color</div>
        <div class="accent-grid">
          ${ACCENTS.map(
            (a) => `
              <button type="button" class="accent-chip ${settings.accent === a.id ? "active" : ""}" data-set-accent="${a.id}">
                <span class="accent-dot" style="background:${a.swatch}"></span>
                <span>${a.label}</span>
              </button>
            `
          ).join("")}
        </div>
      </div>

      <div class="settings-block">
        <div class="block-label">Message Density</div>
        <div class="segmented">
          <button type="button" class="seg-btn ${settings.density === "comfortable" ? "active" : ""}" data-set-density="comfortable">Comfortable</button>
          <button type="button" class="seg-btn ${settings.density === "compact" ? "active" : ""}" data-set-density="compact">Compact</button>
        </div>
      </div>

      <div class="settings-block">
        <label class="field">
          <span>Base Font Size (${settings.fontSize}px)</span>
          <input type="range" min="12" max="17" step="1" value="${settings.fontSize}" id="range-font-size" />
        </label>
      </div>
    `;
  }

  if (tab === "notifications") {
    return `
      <h4>Notifications & Dock Badge</h4>
      <div class="settings-block row-between">
        <div>
          <strong>System Notification Permission</strong>
          <div class="muted small">Current state: ${escapeHtml(store.state.notificationPermission)}</div>
        </div>
        <button type="button" class="btn secondary sm" id="btn-req-notif-perm">Request Permission</button>
      </div>

      <label class="toggle-row">
        <span>Enable desktop notifications</span>
        <input type="checkbox" data-setting-toggle="notificationsEnabled" ${settings.notificationsEnabled ? "checked" : ""} />
      </label>
      <label class="toggle-row">
        <span>Notify on @mentions & DMs only</span>
        <input type="checkbox" data-setting-toggle="notificationsMentionsOnly" ${settings.notificationsMentionsOnly ? "checked" : ""} />
      </label>
      <label class="toggle-row">
        <span>Notification sound</span>
        <input type="checkbox" data-setting-toggle="soundEnabled" ${settings.soundEnabled ? "checked" : ""} />
      </label>
      <label class="toggle-row">
        <span>Show macOS Dock badge for unread mentions</span>
        <input type="checkbox" data-setting-toggle="dockBadgeEnabled" ${settings.dockBadgeEnabled ? "checked" : ""} />
      </label>
      <label class="toggle-row">
        <span>Press Enter to send (Shift+Enter for newline)</span>
        <input type="checkbox" data-setting-toggle="enterToSend" ${settings.enterToSend ? "checked" : ""} />
      </label>
    `;
  }

  if (tab === "plugins") {
    return `
      <div class="row-between">
        <h4>Plugins (Buzz apiVersion: 1)</h4>
        <div class="btn-row">
          <button type="button" class="btn secondary sm" id="btn-import-buzz-plugins">Import from Buzz Desktop</button>
          <button type="button" class="btn secondary sm" id="btn-import-folder-plugin">Import Folder</button>
        </div>
      </div>

      <form id="form-import-plugin-url" class="inline-form pad-v">
        <input type="text" name="id" placeholder="plugin-id" required />
        <input type="url" name="url" placeholder="https://example.org/plugin.js" required />
        <button type="submit" class="btn primary sm">Install URL</button>
      </form>

      <div class="plugin-list">
        ${plugins
          .map(
            (p) => `
              <div class="plugin-card">
                <div class="plugin-meta">
                  <div class="plugin-title-row">
                    <strong>${escapeHtml(p.name)}</strong>
                    <span class="role-badge">v${escapeHtml(p.version)}</span>
                    ${p.builtin ? `<span class="bot-badge">Built-in</span>` : `<span class="role-badge">apiVersion:${p.apiVersion}</span>`}
                  </div>
                  <div class="muted small">${escapeHtml(p.description || p.id)}</div>
                </div>
                <div class="plugin-controls">
                  <input type="checkbox" data-toggle-plugin="${escapeHtml(p.id)}" ${p.enabled ? "checked" : ""} ${p.builtin ? "disabled" : ""} />
                  ${
                    !p.builtin
                      ? `<button type="button" class="icon-btn tiny danger" data-remove-plugin="${escapeHtml(p.id)}" title="Remove">${ICONS.trash}</button>`
                      : ""
                  }
                </div>
              </div>
            `
          )
          .join("")}
      </div>
    `;
  }

  if (tab === "agents") {
    const activeSession = ptySessions.find((s) => s.id === activePtyId) ?? ptySessions[0] ?? null;
    return `
      <div class="row-between">
        <h4>Local CLI Agents & PTY Terminal</h4>
        <button type="button" class="btn secondary sm" id="btn-detect-agents">Rescan PATH</button>
      </div>
      <p class="muted small">Detects locally installed CLI harnesses on your PATH — zero bundled sidecars.</p>

      <div class="harness-grid">
        ${
          harnesses.length > 0
            ? harnesses
                .map(
                  (h) => `
                    <div class="harness-card ${h.available ? "" : "unavailable"}">
                      <div>
                        <strong>${escapeHtml(h.name)}</strong>
                        <div class="muted small">${h.available ? escapeHtml(h.version || h.bin || "Ready") : "Not installed"}</div>
                      </div>
                      <button type="button" class="btn ${h.available ? "primary" : "ghost"} sm" data-spawn-harness="${escapeHtml(h.id)}" ${h.available ? "" : "disabled"}>
                        Launch
                      </button>
                    </div>
                  `
                )
                .join("")
            : `<div class="muted small">Click "Rescan PATH" to detect local agent CLIs.</div>`
        }
      </div>

      ${
        activeSession
          ? `
            <div class="pty-panel">
              <div class="pty-tabs">
                ${ptySessions
                  .map(
                    (s) => `
                      <button type="button" class="pty-tab ${s.id === activeSession.id ? "active" : ""}" data-select-pty="${escapeHtml(s.id)}">
                        <span class="status-dot ${s.running ? "connected" : "disconnected"}"></span>
                        ${escapeHtml(s.harnessId)} #${s.pid}
                      </button>
                    `
                  )
                  .join("")}
                ${
                  activeSession.running
                    ? `<button type="button" class="btn danger sm ml-auto" data-kill-pty="${escapeHtml(activeSession.id)}">Stop</button>`
                    : ""
                }
              </div>
              <pre class="pty-output" id="pty-output">${escapeHtml(activeSession.output)}</pre>
              <form id="form-pty-input" class="pty-input-bar">
                <input type="text" name="cmd" placeholder="Send input to ${escapeHtml(activeSession.harnessId)}..." ${activeSession.running ? "" : "disabled"} />
                <button type="submit" class="btn primary sm" ${activeSession.running ? "" : "disabled"}>Send</button>
              </form>
            </div>
          `
          : `<div class="pty-empty muted small">Launch any detected CLI agent above to open an interactive PTY terminal.</div>`
      }
    `;
  }

  if (tab === "shortcuts") {
    const list = [
      ["⌘ K", "Quick Switcher (channels, DMs, commands)"],
      ["⌘ F", "Full-text message search"],
      ["⌘ \\", "Toggle collapsible sidebar"],
      ["⌘ ,", "Open Settings"],
      ["Alt ↑ / ↓", "Previous / Next channel"],
      ["Enter", "Send message"],
      ["Shift + Enter", "Insert newline"],
      ["Esc", "Close modal, drawer, or cancel reply/edit"]
    ];
    return `
      <h4>Keyboard Shortcuts</h4>
      <div class="shortcut-list">
        ${list
          .map(
            ([keys, desc]) =>
              `<div class="shortcut-row"><span>${escapeHtml(desc)}</span><kbd>${escapeHtml(keys)}</kbd></div>`
          )
          .join("")}
      </div>
    `;
  }

  if (tab === "cache") {
    const pct = mediaCache.maxBytes > 0 ? Math.min(100, (mediaCache.bytes / mediaCache.maxBytes) * 100) : 0;
    return `
      <h4>Blossom Media Cache</h4>
      <p class="muted small">Authenticated media blobs are cached locally in a bounded LRU cache.</p>
      <div class="cache-box">
        <div class="row-between">
          <strong>${formatBytes(mediaCache.bytes)}</strong>
          <span class="muted small">${mediaCache.files} files · limit ${formatBytes(mediaCache.maxBytes)}</span>
        </div>
        <div class="cache-bar"><div class="cache-bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
        <div class="btn-row">
          <button type="button" class="btn secondary sm" id="btn-refresh-cache">Refresh Usage</button>
          <button type="button" class="btn danger sm" id="btn-clear-cache">Clear Cache</button>
        </div>
      </div>
    `;
  }

  // Updates
  return `
    <h4>Updates & Runtime</h4>
    <div class="info-grid">
      <div class="info-row"><span class="muted">Application</span><strong>${escapeHtml(appInfo.name)} v${escapeHtml(appInfo.version)}</strong></div>
      <div class="info-row"><span class="muted">Shell Engine</span><strong>Bezel ${escapeHtml(appInfo.bezelVersion)}</strong></div>
      <div class="info-row"><span class="muted">Runtime</span><strong>Clack ${escapeHtml(appInfo.clackVersion)}</strong></div>
      <div class="info-row"><span class="muted">Platform</span><strong>${escapeHtml(appInfo.platform)}</strong></div>
    </div>
    <div class="btn-row pad-v">
      <button type="button" class="btn primary sm" id="btn-check-updates">Check for Updates</button>
      ${
        updateInfo?.updateAvailable && updateInfo.releaseUrl
          ? `<button type="button" class="btn secondary sm" data-open-external="${escapeHtml(updateInfo.releaseUrl)}">Download v${escapeHtml(updateInfo.latest ?? "")}</button>`
          : ""
      }
    </div>
    ${
      updateInfo
        ? `<p class="muted small">${
            updateInfo.updateAvailable
              ? `Update available: v${escapeHtml(updateInfo.latest ?? "")}`
              : `You are running the latest version (v${escapeHtml(updateInfo.current)}).`
          }</p>`
        : ""
    }
  `;
}

function renderSettingsModal(store: HornetStore): string {
  return `
    <div class="modal-backdrop" data-close-modal-bg>
      <div class="modal-card settings-modal" role="dialog" aria-modal="true" aria-label="Settings">
        <div class="settings-nav">
          <div class="settings-nav-head">Settings</div>
          ${SETTINGS_TABS.map(
            (t) => `
              <button type="button" class="settings-tab-btn ${store.state.settingsTab === t.id ? "active" : ""}" data-settings-tab="${t.id}">
                ${t.label}
              </button>
            `
          ).join("")}
        </div>
        <div class="settings-content">
          <div class="settings-header">
            <span class="settings-header-title">${escapeHtml(SETTINGS_TABS.find((t) => t.id === store.state.settingsTab)?.label ?? "Settings")}</span>
            <button type="button" class="icon-btn settings-close" data-close-modal aria-label="Close Settings">${ICONS.close}</button>
          </div>
          <div class="settings-scroll">
            ${renderSettingsTabBody(store)}
          </div>
        </div>
      </div>
    </div>
  `;
}

export function renderModal(store: HornetStore): string {
  switch (store.state.modal) {
    case "onboarding":
      return renderOnboardingModal(store);
    case "add-community":
      return renderAddCommunityModal(store);
    case "create-channel":
      return renderCreateChannelModal();
    case "new-dm":
      return renderNewDmModal(store);
    case "quick-switcher":
      return renderQuickSwitcher(store);
    case "search":
      return renderSearchModal(store);
    case "lightbox":
      return renderLightboxModal(store);
    case "settings":
      return renderSettingsModal(store);
    default:
      return "";
  }
}

export function attachModalInteractions(root: HTMLElement, store: HornetStore): void {
  // Onboarding
  root.querySelector("#btn-onboard-buzz")?.addEventListener("click", () => {
    void store.importFromBuzzDesktop().catch((err) => store.toast(String(err), "error"));
  });
  root.querySelector("#btn-onboard-create")?.addEventListener("click", () => {
    void store.createIdentity().catch((err) => store.toast(String(err), "error"));
  });
  root.querySelector<HTMLFormElement>("#form-onboard-import")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget as HTMLFormElement);
    void store
      .importIdentity(String(fd.get("secret") ?? ""))
      .catch((err) => store.toast(String(err), "error"));
  });

  // Add Community + NIP-11 preview
  root.querySelector("#btn-preview-nip11")?.addEventListener("click", async () => {
    const input = root.querySelector<HTMLInputElement>("#input-community-url");
    const box = root.querySelector<HTMLElement>("#nip11-preview");
    if (!input || !box || !input.value.trim()) return;
    const parsed = parseCommunityLink(input.value.trim());
    const relayUrl = parsed.relayUrl ?? input.value.trim();
    box.classList.remove("hidden");
    box.textContent = "Fetching NIP-11 relay info...";
    if (!hasNativeBridge()) {
      box.innerHTML = `<strong>${escapeHtml(relayUrl)}</strong><div class="muted small">NIP-11 preview ready on native host.</div>`;
      return;
    }
    try {
      const info = await nativeRelay.nip11(relayUrl);
      box.innerHTML = `
        <strong>${escapeHtml(info.name || relayUrl)}</strong>
        <div class="muted small">${escapeHtml(info.description || "NIP-29 Relay")}</div>
        ${info.supported_nips ? `<div class="muted small">NIPs: ${info.supported_nips.join(", ")}</div>` : ""}
      `;
    } catch (err) {
      box.textContent = `Could not inspect relay: ${String(err)}`;
    }
  });

  root.querySelector<HTMLFormElement>("#form-add-community")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget as HTMLFormElement);
    void store
      .addCommunity(String(fd.get("url") ?? ""), String(fd.get("name") ?? ""))
      .catch((err) => store.toast(String(err), "error"));
  });

  // Create Channel
  root.querySelector<HTMLFormElement>("#form-create-channel")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget as HTMLFormElement);
    void store.createChannel({
      name: String(fd.get("name") ?? ""),
      about: String(fd.get("about") ?? ""),
      isPrivate: fd.get("isPrivate") === "on",
      isClosed: fd.get("isClosed") === "on"
    });
  });

  // New DM
  root.querySelector<HTMLFormElement>("#form-new-dm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget as HTMLFormElement);
    void store.startDm(String(fd.get("pubkey") ?? ""));
  });

  // Quick Switcher
  const swInput = root.querySelector<HTMLInputElement>("#input-quick-switcher");
  if (swInput) {
    swInput.focus();
    swInput.setSelectionRange(swInput.value.length, swInput.value.length);
    swInput.addEventListener("input", () => {
      store.state.switcherQuery = swInput.value;
      store.emit();
    });
    swInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const first = root.querySelector<HTMLElement>(".switcher-row");
        first?.click();
      }
    });
  }

  // Full-Text Search
  const srInput = root.querySelector<HTMLInputElement>("#input-fulltext-search");
  if (srInput) {
    srInput.focus();
    srInput.setSelectionRange(srInput.value.length, srInput.value.length);
    srInput.addEventListener("input", () => {
      store.state.searchQuery = srInput.value;
      store.emit();
    });
  }

  // Lightbox actions
  root.querySelector("#btn-lb-copy")?.addEventListener("click", async () => {
    const lb = store.state.lightbox;
    if (!lb) return;
    if (hasNativeBridge()) {
      await nativeMedia.copyImage(lb.relayHttpUrl, lb.url, lb.sha256).catch(() => {});
      store.toast("Image copied to clipboard", "success");
    } else {
      store.toast("Copied image", "success");
    }
  });
  root.querySelector("#btn-lb-download")?.addEventListener("click", async () => {
    const lb = store.state.lightbox;
    if (!lb) return;
    if (hasNativeBridge()) {
      const saved = await nativeMedia.saveDownload(lb.relayHttpUrl, lb.url, lb.filename, lb.sha256);
      store.toast(`Saved to ${saved.path}`, "success");
      await nativeMedia.revealFile(saved.path).catch(() => {});
    } else {
      const a = document.createElement("a");
      a.href = lb.dataUrl || lb.url;
      a.download = lb.filename;
      a.click();
    }
  });

  // Settings Identity
  root.querySelector("#btn-export-nsec")?.addEventListener("click", async () => {
    const box = root.querySelector<HTMLElement>("#nsec-export-box");
    if (!box) return;
    box.classList.remove("hidden");
    if (hasNativeBridge()) {
      try {
        const res = await nativeIdentity.export();
        box.innerHTML = `<code>${escapeHtml(res.nsec)}</code><button type="button" class="btn secondary sm" data-copy-text="${escapeHtml(res.nsec)}">Copy nsec</button>`;
      } catch (err) {
        box.textContent = String(err);
      }
    } else {
      box.innerHTML = `<code>nsec1demo0000000000000000000000000000000000000000000000000000</code>`;
    }
  });

  root.querySelector("#btn-sign-out")?.addEventListener("click", () => void store.signOut());

  root.querySelector<HTMLFormElement>("#form-profile")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget as HTMLFormElement);
    void store.updateProfile({
      display_name: String(fd.get("display_name") ?? "").trim() || undefined,
      name: String(fd.get("name") ?? "").trim() || undefined,
      title: String(fd.get("title") ?? "").trim() || undefined,
      nip05: String(fd.get("nip05") ?? "").trim() || undefined,
      picture: String(fd.get("picture") ?? "").trim() || undefined,
      about: String(fd.get("about") ?? "").trim() || undefined
    });
  });

  // Appearance
  root.querySelector<HTMLInputElement>("#range-font-size")?.addEventListener("input", (e) => {
    const val = Number((e.currentTarget as HTMLInputElement).value);
    void store.updateSettings({ fontSize: val });
  });

  // Notifications
  root.querySelector("#btn-req-notif-perm")?.addEventListener("click", async () => {
    if (!hasNativeBridge()) {
      store.state.notificationPermission = "granted";
      store.emit();
      return;
    }
    const res = await nativeShell.notificationPermission(true).catch(() => ({ state: "denied" as const }));
    store.state.notificationPermission = res.state;
    store.emit();
  });

  // Plugins
  root.querySelector("#btn-import-buzz-plugins")?.addEventListener("click", () => {
    void store.importPluginsFromBuzz().catch((e) => store.toast(String(e), "error"));
  });
  root.querySelector("#btn-import-folder-plugin")?.addEventListener("click", () => {
    void store.importPluginFolder().catch((e) => store.toast(String(e), "error"));
  });
  root.querySelector<HTMLFormElement>("#form-import-plugin-url")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    const fd = new FormData(form);
    void store
      .importPluginUrl(String(fd.get("id") ?? ""), String(fd.get("url") ?? ""))
      .then(() => form.reset())
      .catch((err) => store.toast(String(err), "error"));
  });

  // Agents & PTY
  root.querySelector("#btn-detect-agents")?.addEventListener("click", () => void store.detectAgents());
  const ptyOutput = root.querySelector<HTMLElement>("#pty-output");
  if (ptyOutput) ptyOutput.scrollTop = ptyOutput.scrollHeight;
  root.querySelector<HTMLFormElement>("#form-pty-input")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    const fd = new FormData(form);
    const cmd = String(fd.get("cmd") ?? "");
    const activeId = store.state.activePtyId ?? store.state.ptySessions[0]?.id;
    if (activeId && cmd) {
      void store.writeAgent(activeId, `${cmd}\n`);
      form.reset();
    }
  });

  // Cache & Updates
  root.querySelector("#btn-refresh-cache")?.addEventListener("click", () => void store.refreshMediaCache());
  root.querySelector("#btn-clear-cache")?.addEventListener("click", () => void store.clearMediaCache());
  root.querySelector("#btn-check-updates")?.addEventListener("click", () => void store.checkUpdates());
}
