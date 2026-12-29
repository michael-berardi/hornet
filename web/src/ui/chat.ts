import { hasNativeBridge, nativeShell } from "../ipc.ts";
import { escapeHtml, renderMarkdown } from "../protocol/markdown.ts";
import { isSameOriginAsRelay } from "../protocol/nostr.ts";
import { avatarColor, formatBytes, HornetStore, initialsOf } from "../store.ts";
import type { ChatMessage, MediaAttachment } from "../types.ts";
import { ICONS } from "./icons.ts";

const QUICK_EMOJIS = ["👍", "🔥", "❤️", "⚡", "👀", "🚀", "✅", "🐝"];
const PICKER_EMOJIS = [
  "😀", "😄", "😅", "😂", "😊", "😉", "😍", "🤔",
  "😎", "🥳", "🤯", "🙌", "👏", "👍", "👎", "🙏",
  "🔥", "⚡", "✨", "🚀", "🐝", "🎯", "💡", "🛠️",
  "✅", "❌", "⚠️", "👀", "❤️", "💜", "🧡", "🎉"
];

export function formatTime(ts: number): string {
  const d = new Date(ts * 1000);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatDateDivider(ts: number): string {
  const d = new Date(ts * 1000);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return "Today";
  const yesterday = new Date(Date.now() - 86400000);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}

export function formatDuration(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function canAutoLoadImageUrl(
  url: string,
  relayHttpUrl?: string | null,
  cachedDataUrl?: string,
  revealed?: boolean
): boolean {
  if (!url) return false;
  if (url.startsWith("data:") || url.startsWith("blob:")) return true;
  if (cachedDataUrl) return true;
  if (revealed) return true;
  return isSameOriginAsRelay(url, relayHttpUrl);
}

export function renderAttachment(att: MediaAttachment, store: HornetStore, communityId: string): string {
  const cachedDataUrl = store.state.mediaDataUrls[att.url];
  const resolvedUrl = cachedDataUrl ?? att.url;
  const comm = store.state.communities.find((c) => c.id === communityId);
  const relayHttpUrl = comm?.httpUrl ?? null;
  const revealed = Boolean(store.state.revealedExternalMedia[att.url]);

  if (att.mimeType.startsWith("image/")) {
    const isInline = att.url.startsWith("data:") || att.url.startsWith("blob:");
    const sameOrigin = isSameOriginAsRelay(att.url, relayHttpUrl);

    if (!canAutoLoadImageUrl(att.url, relayHttpUrl, cachedDataUrl, revealed)) {
      let hostLabel = "external host";
      try {
        hostLabel = new URL(att.url).host || "external host";
      } catch {
        // keep default
      }
      return `
        <div class="att-privacy-card">
          <div class="att-privacy-info">
            <strong>External image hidden</strong>
            <span class="muted small">${escapeHtml(att.filename ?? "image")} · ${escapeHtml(hostLabel)}${att.size ? ` · ${formatBytes(att.size)}` : ""}</span>
          </div>
          <button type="button" class="btn secondary sm" data-reveal-external-media="${escapeHtml(att.url)}">Load external image</button>
        </div>
      `;
    }

    if (!isInline && !cachedDataUrl && sameOrigin) {
      void store.ensureMediaLoaded(att, communityId);
      if (hasNativeBridge()) {
        return `
          <div class="att-image-card att-image-pending" data-open-lightbox="${escapeHtml(att.url)}" data-att-name="${escapeHtml(att.filename ?? "image")}" data-att-mime="${escapeHtml(att.mimeType)}" data-att-size="${att.size ?? 0}" data-att-sha="${escapeHtml(att.sha256 ?? "")}">
            <div class="att-image-loading">Loading ${escapeHtml(att.filename ?? "image")}…</div>
            <div class="att-image-caption">
              <span>${escapeHtml(att.filename ?? "image")}</span>
              ${att.size ? `<span>${formatBytes(att.size)}</span>` : ""}
            </div>
          </div>
        `;
      }
    }
    return `
      <div class="att-image-card" data-open-lightbox="${escapeHtml(att.url)}" data-att-name="${escapeHtml(att.filename ?? "image")}" data-att-mime="${escapeHtml(att.mimeType)}" data-att-size="${att.size ?? 0}" data-att-sha="${escapeHtml(att.sha256 ?? "")}">
        <img src="${escapeHtml(resolvedUrl)}" alt="${escapeHtml(att.alt ?? att.filename ?? "Image")}" loading="lazy" />
        <div class="att-image-caption">
          <span>${escapeHtml(att.filename ?? "image")}</span>
          ${att.size ? `<span>${formatBytes(att.size)}</span>` : ""}
        </div>
      </div>
    `;
  }

  if (att.mimeType.startsWith("audio/")) {
    const bars =
      att.waveform && att.waveform.length > 0
        ? att.waveform
        : [28, 52, 74, 44, 86, 63, 40, 77, 92, 58, 35, 68, 82, 49, 30, 56, 70, 42, 24, 18];
    const barsHtml = bars
      .slice(0, 28)
      .map((v) => `<span class="voice-bar" style="height:${Math.max(18, Math.min(100, v))}%"></span>`)
      .join("");
    return `
      <div class="voice-card" data-voice-url="${escapeHtml(resolvedUrl)}" data-voice-duration="${att.duration ?? 0}">
        <button type="button" class="voice-play-btn" data-voice-toggle aria-label="Play voice note">
          ${ICONS.play}
        </button>
        <div class="voice-body">
          <div class="voice-bars">${barsHtml}</div>
          <div class="voice-meta">
            <span class="voice-label">Voice Note · ${escapeHtml(att.filename ?? "audio")}</span>
            <span class="voice-time" data-voice-time>${formatDuration(att.duration ?? 0)}</span>
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div class="att-file-card">
      <span class="att-file-ico">${ICONS.paperclip}</span>
      <div class="att-file-info">
        <span class="att-file-name">${escapeHtml(att.filename ?? "attachment")}</span>
        <span class="att-file-meta">${escapeHtml(att.mimeType)}${att.size ? ` · ${formatBytes(att.size)}` : ""}</span>
      </div>
      <button type="button" class="icon-btn" data-download-att="${escapeHtml(att.url)}" data-att-name="${escapeHtml(att.filename ?? "file")}" data-att-sha="${escapeHtml(att.sha256 ?? "")}" title="Download">
        ${ICONS.download}
      </button>
    </div>
  `;
}

export function renderMessageItem(
  msg: ChatMessage,
  store: HornetStore,
  grouped: boolean,
  inThread = false
): string {
  const profile = store.state.profiles[msg.pubkey];
  const name = store.getDisplayName(msg.pubkey);
  const color = avatarColor(msg.pubkey);
  const isMe = store.state.identity?.pubkey === msg.pubkey;
  const reactions = store.getMessageReactions(msg.id);
  const replies = inThread ? [] : store.getThreadReplies(msg.communityId, msg.channelId, msg.id);

  const mdHtml = renderMarkdown(msg.content, {
    resolveMention: (handle) => {
      const found = Object.values(store.state.profiles).find(
        (p) => p.name?.toLowerCase() === handle.toLowerCase()
      );
      return found?.display_name ?? found?.name ?? handle;
    },
    resolveChannel: (chName) => {
      const ch = store.getActiveChannels().find((c) => c.name.toLowerCase() === chName.toLowerCase());
      return ch?.id ?? chName;
    }
  });

  const botPill =
    profile?.bot || profile?.agent_type
      ? `<span class="bot-badge">${ICONS.bot} ${escapeHtml(profile.agent_type || "BOT")}</span>`
      : "";

  const titleTag = profile?.title
    ? `<span class="msg-role-title">${escapeHtml(profile.title)}</span>`
    : "";

  const attHtml =
    msg.attachments.length > 0
      ? `<div class="msg-attachments">${msg.attachments.map((a) => renderAttachment(a, store, msg.communityId)).join("")}</div>`
      : "";

  const reactionsHtml =
    reactions.length > 0
      ? `
        <div class="msg-reactions">
          ${reactions
            .map(
              (r) => `
                <button
                  type="button"
                  class="reaction-pill ${r.reactedByMe ? "mine" : ""}"
                  data-react-msg="${escapeHtml(msg.id)}"
                  data-react-emoji="${escapeHtml(r.emoji)}"
                >
                  <span>${escapeHtml(r.emoji)}</span>
                  <span class="reaction-count">${r.count}</span>
                </button>
              `
            )
            .join("")}
        </div>
      `
      : "";

  const threadPill =
    !inThread && replies.length > 0
      ? `
        <button type="button" class="thread-pill" data-open-thread="${escapeHtml(msg.id)}">
          <span class="ico">${ICONS.thread}</span>
          <span>${replies.length} ${replies.length === 1 ? "reply" : "replies"}</span>
          <span class="thread-last">Last ${formatTime(replies[replies.length - 1].createdAt)}</span>
        </button>
      `
      : "";

  const commForAvatar = store.state.communities.find((c) => c.id === msg.communityId);
  const allowAvatarImg = Boolean(
    profile?.picture &&
      canAutoLoadImageUrl(
        profile.picture,
        commForAvatar?.httpUrl ?? null,
        store.state.mediaDataUrls[profile.picture],
        Boolean(store.state.revealedExternalMedia[profile.picture])
      )
  );
  const avatarHtml = grouped
    ? `<div class="msg-gutter-time">${formatTime(msg.createdAt)}</div>`
    : `
      <div class="msg-avatar" style="background:${color}">
        ${allowAvatarImg && profile?.picture ? `<img src="${escapeHtml(store.state.mediaDataUrls[profile.picture] ?? profile.picture)}" alt="" />` : escapeHtml(initialsOf(name))}
      </div>
    `;

  const headerHtml = grouped
    ? ""
    : `
      <div class="msg-head">
        <span class="msg-author">${escapeHtml(name)}</span>
        ${botPill}
        ${titleTag}
        <span class="msg-time">${formatTime(msg.createdAt)}</span>
        ${msg.edited ? `<span class="msg-edited">(edited)</span>` : ""}
      </div>
    `;

  return `
    <article class="msg-row ${grouped ? "grouped" : ""}" data-msg-id="${escapeHtml(msg.id)}">
      ${avatarHtml}
      <div class="msg-body">
        ${headerHtml}
        ${mdHtml ? `<div class="msg-content">${mdHtml}</div>` : ""}
        ${attHtml}
        ${reactionsHtml}
        ${threadPill}
      </div>
      <div class="msg-hover-bar">
        ${QUICK_EMOJIS.slice(0, 4)
          .map(
            (em) =>
              `<button type="button" class="hover-btn" data-react-msg="${escapeHtml(msg.id)}" data-react-emoji="${em}" title="React ${em}">${em}</button>`
          )
          .join("")}
        ${
          !inThread
            ? `<button type="button" class="hover-btn" data-open-thread="${escapeHtml(msg.id)}" title="Reply in thread">${ICONS.thread}</button>`
            : ""
        }
        ${
          isMe
            ? `
              <button type="button" class="hover-btn" data-edit-msg="${escapeHtml(msg.id)}" title="Edit">${ICONS.edit}</button>
              <button type="button" class="hover-btn danger" data-delete-msg="${escapeHtml(msg.id)}" title="Delete">${ICONS.trash}</button>
            `
            : ""
        }
      </div>
    </article>
  `;
}

export function renderChatArea(store: HornetStore): string {
  const { activeCommunityId, activeChannelId, settings, composerPreview } = store.state;
  const comm = store.getActiveCommunity();
  const channel = store.getActiveChannel();

  if (!comm || !channel || !activeCommunityId || !activeChannelId) {
    return `
      <main class="chat-pane empty-pane">
        <header class="chat-header ${settings.sidebarCollapsed ? "with-traffic-clearance" : ""}" data-bezel-drag-region data-titlebar-drag>
          <div class="chat-header-left">
            ${
              settings.sidebarCollapsed
                ? `<button type="button" class="icon-btn" data-toggle-sidebar title="Show Sidebar (Cmd+\\)" aria-label="Show Sidebar">${ICONS.sidebar}</button>`
                : ""
            }
            <span class="chat-title">${comm ? escapeHtml(comm.name) : "Hornet"}</span>
          </div>
        </header>
        <div class="empty-hero">
          <div class="empty-logo">${ICONS.hornet}</div>
          <h2>${comm ? "Select or create a channel" : "Welcome to Hornet"}</h2>
          <p>${
            comm
              ? "Choose a channel from the sidebar or start a new encrypted conversation."
              : "Connect to a Nostr NIP-29 relay community or preview the interactive demo workspace."
          }</p>
          <div class="empty-actions">
            ${
              comm
                ? `<button type="button" class="btn primary" data-open-modal="create-channel">Create Channel</button>`
                : `
                  <button type="button" class="btn primary" data-open-modal="add-community">Add Community</button>
                  <button type="button" class="btn secondary" data-enable-demo>Preview Demo Workspace</button>
                `
            }
          </div>
        </div>
      </main>
    `;
  }

  const label = store.getChannelLabel(channel);
  const starred = (store.state.stars[activeCommunityId] ?? []).includes(channel.id);
  const membersCount = (store.state.members[`${activeCommunityId}:${channel.id}`] ?? []).length;
  const messages = store.getChannelMessages(activeCommunityId, channel.id);

  let lastDate = "";
  let prevAuthor = "";
  let prevTs = 0;

  const listHtml =
    messages.length > 0
      ? messages
          .map((msg) => {
            const dateLabel = formatDateDivider(msg.createdAt);
            const divider =
              dateLabel !== lastDate
                ? `<div class="date-divider"><span>${escapeHtml(dateLabel)}</span></div>`
                : "";
            const grouped =
              dateLabel === lastDate &&
              msg.pubkey === prevAuthor &&
              msg.createdAt - prevTs < 300;
            lastDate = dateLabel;
            prevAuthor = msg.pubkey;
            prevTs = msg.createdAt;
            return divider + renderMessageItem(msg, store, grouped, false);
          })
          .join("")
      : `
        <div class="channel-start-card">
          <div class="channel-start-ico">${channel.isDm ? ICONS.lock : ICONS.hash}</div>
          <h3>${channel.isDm ? escapeHtml(label) : `#${escapeHtml(label)}`}</h3>
          <p>${escapeHtml(channel.about || "This is the start of the conversation.")}</p>
        </div>
      `;

  const draftKey = store.draftKey(activeCommunityId, activeChannelId);
  const draft = store.state.drafts[draftKey] ?? "";

  const editMsg = store.state.editingMessageId
    ? (store.state.messages[draftKey] ?? []).find((m) => m.id === store.state.editingMessageId)
    : null;
  const replyMsg = store.state.replyToMessageId
    ? (store.state.messages[draftKey] ?? []).find((m) => m.id === store.state.replyToMessageId)
    : null;

  const bannerHtml = editMsg
    ? `
      <div class="composer-banner">
        <span>Editing message</span>
        <button type="button" class="icon-btn tiny" data-cancel-banner>${ICONS.close}</button>
      </div>
    `
    : replyMsg
      ? `
        <div class="composer-banner">
          <span>Replying to <strong>${escapeHtml(store.getDisplayName(replyMsg.pubkey))}</strong>: ${escapeHtml(replyMsg.content.slice(0, 64))}</span>
          <button type="button" class="icon-btn tiny" data-cancel-banner>${ICONS.close}</button>
        </div>
      `
      : "";

  const pendingAttHtml =
    store.state.pendingAttachments.length > 0
      ? `
        <div class="pending-attachments">
          ${store.state.pendingAttachments
            .map(
              (att, idx) => `
                <div class="pending-chip">
                  <span>${escapeHtml(att.filename ?? "file")}</span>
                  ${att.size ? `<span class="muted">${formatBytes(att.size)}</span>` : ""}
                  <button type="button" class="icon-btn tiny" data-remove-pending="${idx}">${ICONS.close}</button>
                </div>
              `
            )
            .join("")}
        </div>
      `
      : "";

  return `
    <main class="chat-pane ${store.state.fileDragging ? "drag-file-over" : ""}" data-drop-upload-zone>
      <header class="chat-header ${settings.sidebarCollapsed ? "with-traffic-clearance" : ""}" data-bezel-drag-region data-titlebar-drag>
        <div class="chat-header-left">
          ${
            settings.sidebarCollapsed
              ? `<button type="button" class="icon-btn" data-toggle-sidebar title="Show Sidebar (Cmd+\\)" aria-label="Show Sidebar">${ICONS.sidebar}</button>`
              : ""
          }
          <span class="chat-channel-ico">${
            channel.isDm
              ? `<span class="dm-mini-avatar" style="background:${avatarColor(channel.participants.find((p) => p !== store.state.identity?.pubkey) ?? channel.id)}">${escapeHtml(initialsOf(label))}</span>`
              : channel.isPrivate ? ICONS.lock : ICONS.hash
          }</span>
          <h1 class="chat-title">${escapeHtml(label)}</h1>
          ${channel.about ? `<span class="chat-topic">${escapeHtml(channel.about)}</span>` : ""}
        </div>

        <div class="chat-header-actions">
          <button type="button" class="icon-btn ${starred ? "active-star" : ""}" data-toggle-star="${escapeHtml(channel.id)}" title="${starred ? "Unstar channel" : "Star channel"}" aria-label="Star channel">
            ${starred ? ICONS.starFilled : ICONS.star}
          </button>
          <button type="button" class="icon-btn" data-open-modal="search" title="Search Messages (Cmd+F)" aria-label="Search">
            ${ICONS.search}
          </button>
          <button type="button" class="icon-btn ${store.state.drawer === "details" ? "active" : ""}" data-toggle-details title="Channel Details & Members" aria-label="Members">
            ${ICONS.users}
            ${membersCount > 0 ? `<span class="btn-count">${membersCount}</span>` : ""}
          </button>
        </div>
      </header>

      <div class="message-stream" id="message-stream">
        ${listHtml}
      </div>

      <div class="composer-wrap">
        <div class="autocomplete-popover hidden" id="composer-autocomplete"></div>
        <div class="emoji-popover hidden" id="composer-emoji-popover">
          ${PICKER_EMOJIS.map((em) => `<button type="button" class="emoji-cell" data-insert-emoji="${em}">${em}</button>`).join("")}
        </div>

        ${bannerHtml}
        ${pendingAttHtml}

        <div class="composer-box">
          <div class="composer-toolbar">
            <div class="composer-tabs">
              <button type="button" class="tab-pill ${!composerPreview ? "active" : ""}" data-composer-mode="write">Write</button>
              <button type="button" class="tab-pill ${composerPreview ? "active" : ""}" data-composer-mode="preview">Preview</button>
            </div>
            <div class="composer-fmt">
              <button type="button" class="fmt-btn" data-md-wrap="**" title="Bold"><strong>B</strong></button>
              <button type="button" class="fmt-btn" data-md-wrap="*" title="Italic"><em>I</em></button>
              <button type="button" class="fmt-btn" data-md-wrap="\`" title="Inline Code">&lt;/&gt;</button>
              <button type="button" class="fmt-btn" data-md-block="\`\`\`\n" title="Code Block">{ }</button>
              <button type="button" class="fmt-btn" data-md-prefix="- " title="List">• List</button>
            </div>
          </div>

          ${
            composerPreview
              ? `<div class="composer-preview">${draft.trim() ? renderMarkdown(draft) : `<span class="muted">Nothing to preview</span>`}</div>`
              : `<textarea
                  id="composer-input"
                  class="composer-input"
                  rows="1"
                  placeholder="Message ${channel.isDm ? escapeHtml(label) : `#${escapeHtml(label)}`} — Markdown, @mentions, #channels, drop files..."
                >${escapeHtml(draft)}</textarea>`
          }

          <div class="composer-footer">
            <div class="composer-tools">
              <input type="file" id="composer-file-input" class="hidden" multiple />
              <button type="button" class="icon-btn" id="btn-attach-file" title="Attach file (Blossom)">${ICONS.paperclip}</button>
              <button type="button" class="icon-btn" id="btn-voice-record" title="Record voice note">${ICONS.mic}</button>
              <button type="button" class="icon-btn" id="btn-emoji-picker" title="Insert emoji">${ICONS.smile}</button>
              ${store.state.uploadingCount > 0 ? `<span class="composer-upload-status">Uploading…</span>` : ""}
            </div>
            <button type="button" class="send-btn" id="btn-send-msg" title="Send message (Enter)">
              ${ICONS.send}
            </button>
          </div>
        </div>
      </div>
    </main>
  `;
}

let activeVoiceAudio: HTMLAudioElement | null = null;
let activeDemoTimer: ReturnType<typeof setInterval> | null = null;
let mediaRecorder: MediaRecorder | null = null;
let recordedChunks: Blob[] = [];
let recordStartTs = 0;
let persistentFileInput: HTMLInputElement | null = null;
let activeUploadStore: HornetStore | null = null;

function ensurePersistentFileInput(): HTMLInputElement | null {
  if (typeof document === "undefined" || !document.body) return null;
  if (!persistentFileInput || !document.body.contains(persistentFileInput)) {
    const el = document.createElement("input");
    el.type = "file";
    el.id = "hornet-persistent-file-input";
    el.className = "hidden";
    el.multiple = true;
    el.addEventListener("change", async () => {
      const st = activeUploadStore;
      if (!st || !el.files || el.files.length === 0) return;
      const files = Array.from(el.files);
      el.value = "";
      let added = false;
      for (const file of files) {
        try {
          const att = await st.uploadFile(file);
          if (att) {
            st.state.pendingAttachments = [...st.state.pendingAttachments, att];
            added = true;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          st.toast(`Upload failed: ${msg}`, "error");
        }
      }
      if (added) st.emit();
    });
    document.body.appendChild(el);
    persistentFileInput = el;
  }
  return persistentFileInput;
}

export function attachChatInteractions(root: HTMLElement, store: HornetStore): void {
  const input = root.querySelector<HTMLTextAreaElement>("#composer-input");
  const autocomplete = root.querySelector<HTMLElement>("#composer-autocomplete");
  const emojiPopover = root.querySelector<HTMLElement>("#composer-emoji-popover");

  // Auto-size textarea
  const autoResize = () => {
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(180, Math.max(36, input.scrollHeight))}px`;
  };
  autoResize();

  // Mention & channel autocomplete
  let acItems: { label: string; insert: string; meta: string }[] = [];
  let acSelected = 0;
  let acTriggerStart = -1;

  const hideAc = () => {
    acItems = [];
    acTriggerStart = -1;
    autocomplete?.classList.add("hidden");
  };

  const renderAc = () => {
    if (!autocomplete || acItems.length === 0) {
      hideAc();
      return;
    }
    autocomplete.classList.remove("hidden");
    autocomplete.innerHTML = acItems
      .map(
        (item, idx) => `
          <button type="button" class="ac-row ${idx === acSelected ? "selected" : ""}" data-ac-idx="${idx}">
            <span class="ac-label">${escapeHtml(item.label)}</span>
            <span class="ac-meta">${escapeHtml(item.meta)}</span>
          </button>
        `
      )
      .join("");
    autocomplete.querySelectorAll<HTMLElement>("[data-ac-idx]").forEach((btn) => {
      btn.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        applyAc(Number(btn.dataset.acIdx));
      });
    });
  };

  const applyAc = (idx: number) => {
    if (!input || !acItems[idx] || acTriggerStart < 0) return;
    const item = acItems[idx];
    const cursor = input.selectionStart;
    const before = input.value.slice(0, acTriggerStart);
    const after = input.value.slice(cursor);
    input.value = `${before}${item.insert} ${after}`;
    const pos = before.length + item.insert.length + 1;
    input.setSelectionRange(pos, pos);
    const comm = store.state.activeCommunityId;
    const ch = store.state.activeChannelId;
    if (comm && ch) store.setDraft(store.draftKey(comm, ch), input.value);
    hideAc();
    input.focus();
  };

  if (input) {
    input.addEventListener("input", () => {
      autoResize();
      const comm = store.state.activeCommunityId;
      const ch = store.state.activeChannelId;
      if (comm && ch) store.setDraft(store.draftKey(comm, ch), input.value);

      const upToCursor = input.value.slice(0, input.selectionStart);
      const mentionMatch = /(?:^|\s)@([a-zA-Z0-9._-]*)$/.exec(upToCursor);
      const chanMatch = /(?:^|\s)#([a-z0-9-_]*)$/.exec(upToCursor);

      if (mentionMatch) {
        const q = mentionMatch[1].toLowerCase();
        acTriggerStart = input.selectionStart - mentionMatch[1].length - 1;
        acItems = Object.values(store.state.profiles)
          .filter(
            (p) =>
              (p.name ?? "").toLowerCase().includes(q) ||
              (p.display_name ?? "").toLowerCase().includes(q)
          )
          .slice(0, 6)
          .map((p) => {
            const handle = p.name || p.display_name?.toLowerCase().replace(/\s+/g, "") || p.pubkey.slice(0, 8);
            return {
              label: `@${handle}`,
              insert: `@${handle}`,
              meta: p.display_name || p.title || ""
            };
          });
        acSelected = 0;
        renderAc();
      } else if (chanMatch) {
        const q = chanMatch[1].toLowerCase();
        acTriggerStart = input.selectionStart - chanMatch[1].length - 1;
        acItems = store
          .getActiveChannels()
          .filter((c) => !c.isDm && c.name.toLowerCase().includes(q))
          .slice(0, 6)
          .map((c) => ({
            label: `#${c.name}`,
            insert: `#${c.name}`,
            meta: c.about.slice(0, 40)
          }));
        acSelected = 0;
        renderAc();
      } else {
        hideAc();
      }
    });

    input.addEventListener("keydown", (e) => {
      if (acItems.length > 0) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          acSelected = (acSelected + 1) % acItems.length;
          renderAc();
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          acSelected = (acSelected - 1 + acItems.length) % acItems.length;
          renderAc();
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          applyAc(acSelected);
          return;
        }
        if (e.key === "Escape") {
          hideAc();
          return;
        }
      }

      if (e.key === "Escape") {
        if (store.state.editingMessageId || store.state.replyToMessageId) {
          store.state.editingMessageId = null;
          store.state.replyToMessageId = null;
          store.emit();
        }
        return;
      }

      if (e.key === "Enter" && !e.shiftKey && store.state.settings.enterToSend) {
        e.preventDefault();
        const text = input.value;
        input.value = "";
        autoResize();
        void store.sendMessage(text);
      }
    });

    // Paste image support (Web Clipboard + native fallback)
    input.addEventListener("paste", async (e) => {
      const items = e.clipboardData?.items;
      if (items) {
        for (const item of items) {
          if (item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (file) {
              e.preventDefault();
              try {
                const att = await store.uploadFile(file, file.name || `paste-${Date.now()}.png`);
                if (att) {
                  store.state.pendingAttachments = [...store.state.pendingAttachments, att];
                  store.emit();
                }
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                store.toast(`Upload failed: ${msg}`, "error");
              }
              return;
            }
          }
        }
      }
      if (hasNativeBridge() && (!e.clipboardData || !e.clipboardData.getData("text"))) {
        const img = await nativeShell.clipboardReadImage().catch(() => null);
        if (img && img.base64) {
          try {
            const binary = atob(img.base64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            const blob = new Blob([bytes], { type: img.mimeType });
            const att = await store.uploadFile(blob, img.filename);
            if (att) {
              store.state.pendingAttachments = [...store.state.pendingAttachments, att];
              store.emit();
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            store.toast(`Upload failed: ${msg}`, "error");
          }
        }
      }
    });
  }

  // Send button
  root.querySelector("#btn-send-msg")?.addEventListener("click", () => {
    const comm = store.state.activeCommunityId;
    const ch = store.state.activeChannelId;
    const text = input ? input.value : comm && ch ? store.state.drafts[store.draftKey(comm, ch)] ?? "" : "";
    if (input) input.value = "";
    void store.sendMessage(text);
  });

  // Formatting buttons
  root.querySelectorAll<HTMLElement>("[data-md-wrap]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!input) return;
      const w = btn.dataset.mdWrap ?? "**";
      const s = input.selectionStart;
      const e = input.selectionEnd;
      const sel = input.value.slice(s, e) || "text";
      input.value = `${input.value.slice(0, s)}${w}${sel}${w}${input.value.slice(e)}`;
      input.focus();
      input.setSelectionRange(s + w.length, s + w.length + sel.length);
      input.dispatchEvent(new Event("input"));
    });
  });

  root.querySelectorAll<HTMLElement>("[data-md-block]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!input) return;
      const s = input.selectionStart;
      const e = input.selectionEnd;
      const sel = input.value.slice(s, e) || "code";
      input.value = `${input.value.slice(0, s)}\`\`\`\n${sel}\n\`\`\`${input.value.slice(e)}`;
      input.focus();
      input.dispatchEvent(new Event("input"));
    });
  });

  root.querySelectorAll<HTMLElement>("[data-md-prefix]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!input) return;
      const pre = btn.dataset.mdPrefix ?? "- ";
      const s = input.selectionStart;
      input.value = `${input.value.slice(0, s)}${pre}${input.value.slice(s)}`;
      input.focus();
      input.dispatchEvent(new Event("input"));
    });
  });

  // File upload button (persistent input survives DOM re-renders while NSOpenPanel is open) & HTML5 drag-drop fallback
  activeUploadStore = store;
  const persistentInput = ensurePersistentFileInput();
  const fileInput = root.querySelector<HTMLInputElement>("#composer-file-input");
  root.querySelector("#btn-attach-file")?.addEventListener("click", () => {
    (persistentInput ?? fileInput)?.click();
  });
  fileInput?.addEventListener("change", async () => {
    if (!fileInput.files) return;
    for (const file of fileInput.files) {
      try {
        const att = await store.uploadFile(file);
        if (att) store.state.pendingAttachments = [...store.state.pendingAttachments, att];
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        store.toast(`Upload failed: ${msg}`, "error");
      }
    }
    fileInput.value = "";
    store.emit();
  });

  const dropZone = root.querySelector<HTMLElement>("[data-drop-upload-zone]");
  if (dropZone) {
    dropZone.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
        dropZone.classList.add("drag-file-over");
      }
    });
    dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-file-over"));
    dropZone.addEventListener("drop", async (e) => {
      dropZone.classList.remove("drag-file-over");
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;
      e.preventDefault();
      let added = false;
      for (const file of files) {
        try {
          const att = await store.uploadFile(file);
          if (att) {
            store.state.pendingAttachments = [...store.state.pendingAttachments, att];
            added = true;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          store.toast(`Upload failed: ${msg}`, "error");
        }
      }
      if (added) store.emit();
    });
  }

  // Emoji picker
  root.querySelector("#btn-emoji-picker")?.addEventListener("click", () => {
    emojiPopover?.classList.toggle("hidden");
  });
  emojiPopover?.querySelectorAll<HTMLElement>("[data-insert-emoji]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const em = btn.dataset.insertEmoji ?? "";
      if (input && em) {
        const s = input.selectionStart;
        input.value = `${input.value.slice(0, s)}${em}${input.value.slice(input.selectionEnd)}`;
        input.focus();
        input.dispatchEvent(new Event("input"));
      }
      emojiPopover.classList.add("hidden");
    });
  });

  // Voice Note Recorder
  const voiceBtn = root.querySelector<HTMLElement>("#btn-voice-record");
  voiceBtn?.addEventListener("click", async () => {
    if (mediaRecorder && mediaRecorder.state === "recording") {
      mediaRecorder.stop();
      voiceBtn.classList.remove("recording");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      // Demo fallback voice note
      const att: MediaAttachment = {
        url: `demo://voice-${Date.now()}`,
        mimeType: "audio/webm",
        filename: `voice-note-${Date.now().toString(36)}.webm`,
        size: 24500,
        duration: 6.2,
        waveform: [24, 48, 82, 65, 90, 54, 38, 76, 62, 44, 30, 58, 40, 22]
      };
      store.state.pendingAttachments = [...store.state.pendingAttachments, att];
      store.toast("Attached voice note clip", "success");
      store.emit();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordedChunks = [];
      recordStartTs = Date.now();
      mediaRecorder = new MediaRecorder(stream);
      mediaRecorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordedChunks.push(ev.data);
      };
      mediaRecorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const duration = Math.max(1, (Date.now() - recordStartTs) / 1000);
        const blob = new Blob(recordedChunks, { type: "audio/webm" });
        const att = await store.uploadFile(blob, `voice-${Date.now().toString(36)}.webm`).catch(() => null);
        if (att) {
          att.duration = duration;
          att.waveform = Array.from({ length: 20 }, (_, i) => 25 + ((i * 37) % 65));
          store.state.pendingAttachments = [...store.state.pendingAttachments, att];
          store.emit();
        }
      };
      mediaRecorder.start();
      voiceBtn.classList.add("recording");
      store.toast("Recording voice note... click mic again to stop", "info");
    } catch (err) {
      store.toast(`Microphone unavailable: ${String(err)}`, "error");
    }
  });

  // Voice Note Playback Cards
  root.querySelectorAll<HTMLElement>(".voice-card").forEach((card) => {
    const toggleBtn = card.querySelector<HTMLElement>("[data-voice-toggle]");
    const timeEl = card.querySelector<HTMLElement>("[data-voice-time]");
    const url = card.dataset.voiceUrl ?? "";
    const dur = Number(card.dataset.voiceDuration ?? "0");

    toggleBtn?.addEventListener("click", () => {
      const wasPlaying = card.classList.contains("playing");
      if (activeVoiceAudio) {
        activeVoiceAudio.pause();
        activeVoiceAudio = null;
      }
      if (activeDemoTimer) {
        clearInterval(activeDemoTimer);
        activeDemoTimer = null;
      }
      root.querySelectorAll(".voice-card.playing").forEach((c) => {
        c.classList.remove("playing");
        const b = c.querySelector("[data-voice-toggle]");
        if (b) b.innerHTML = ICONS.play;
      });
      if (wasPlaying) return;

      card.classList.add("playing");
      toggleBtn.innerHTML = ICONS.pause;

      if (url.startsWith("demo://")) {
        let elapsed = 0;
        const total = Math.max(3, Math.round(dur || 10));
        activeDemoTimer = setInterval(() => {
          elapsed++;
          if (timeEl) timeEl.textContent = `${formatDuration(elapsed)} / ${formatDuration(total)}`;
          if (elapsed >= total) {
            clearInterval(activeDemoTimer!);
            activeDemoTimer = null;
            card.classList.remove("playing");
            toggleBtn.innerHTML = ICONS.play;
            if (timeEl) timeEl.textContent = formatDuration(total);
          }
        }, 1000);
        return;
      }

      const audio = new Audio(url);
      activeVoiceAudio = audio;
      audio.ontimeupdate = () => {
        if (timeEl) timeEl.textContent = `${formatDuration(audio.currentTime)} / ${formatDuration(audio.duration || dur)}`;
      };
      audio.onended = () => {
        card.classList.remove("playing");
        toggleBtn.innerHTML = ICONS.play;
        if (timeEl) timeEl.textContent = formatDuration(dur);
      };
      void audio.play().catch(() => {
        card.classList.remove("playing");
        toggleBtn.innerHTML = ICONS.play;
      });
    });
  });

  // Scroll stream to bottom on fresh channel load
  const stream = root.querySelector<HTMLElement>("#message-stream");
  if (stream && stream.dataset.scrolled !== "1") {
    stream.scrollTop = stream.scrollHeight;
    stream.dataset.scrolled = "1";
  }
}
