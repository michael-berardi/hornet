import { escapeHtml } from "../protocol/markdown.ts";
import { avatarColor, HornetStore, initialsOf } from "../store.ts";
import { renderMessageItem } from "./chat.ts";
import { ICONS } from "./icons.ts";

export function renderDrawer(store: HornetStore): string {
  const { drawer, activeCommunityId, activeChannelId, activeThreadId } = store.state;
  if (!drawer || !activeCommunityId || !activeChannelId) return "";

  if (drawer === "thread" && activeThreadId) {
    const key = `${activeCommunityId}:${activeChannelId}`;
    const rootMsg = (store.state.messages[key] ?? []).find((m) => m.id === activeThreadId);
    if (!rootMsg) return "";
    const replies = store.getThreadReplies(activeCommunityId, activeChannelId, activeThreadId);

    return `
      <aside class="right-drawer" aria-label="Thread">
        <div class="drawer-head">
          <div>
            <h3>Thread</h3>
            <span class="drawer-sub">${replies.length} ${replies.length === 1 ? "reply" : "replies"}</span>
          </div>
          <button type="button" class="icon-btn" data-close-drawer aria-label="Close Thread">${ICONS.close}</button>
        </div>

        <div class="drawer-scroll">
          <div class="thread-root">
            ${renderMessageItem(rootMsg, store, false, true)}
          </div>
          <div class="thread-divider"><span>Replies</span></div>
          <div class="thread-replies">
            ${
              replies.length > 0
                ? replies.map((r) => renderMessageItem(r, store, false, true)).join("")
                : `<p class="muted pad-sm">No replies yet. Start the thread below.</p>`
            }
          </div>
        </div>

        <div class="drawer-composer">
          <textarea id="thread-reply-input" class="composer-input" rows="2" placeholder="Reply to thread..."></textarea>
          <button type="button" class="send-btn" id="btn-send-thread" title="Send Reply">${ICONS.send}</button>
        </div>
      </aside>
    `;
  }

  if (drawer === "details") {
    const channel = store.getActiveChannel();
    if (!channel) return "";
    const key = `${activeCommunityId}:${channel.id}`;
    const members = store.state.members[key] ?? [];
    const starred = (store.state.stars[activeCommunityId] ?? []).includes(channel.id);

    const membersHtml =
      members.length > 0
        ? members
            .map((m) => {
              const p = store.state.profiles[m.pubkey];
              const name = store.getDisplayName(m.pubkey);
              const isBot = Boolean(p?.bot || p?.agent_type || m.roles.includes("bot"));
              const isMe = m.pubkey === store.state.identity?.pubkey;
              return `
                <div class="member-row">
                  <span class="member-avatar" style="background:${avatarColor(m.pubkey)}">${escapeHtml(initialsOf(name))}</span>
                  <div class="member-info">
                    <div class="member-name-line">
                      <span class="member-name">${escapeHtml(name)}</span>
                      ${isBot ? `<span class="bot-badge">${escapeHtml(p?.agent_type || "BOT")}</span>` : ""}
                      ${m.roles.includes("admin") ? `<span class="role-badge">admin</span>` : ""}
                    </div>
                    <span class="member-sub">${escapeHtml(p?.title || p?.nip05 || `${m.pubkey.slice(0, 12)}...`)}</span>
                  </div>
                  ${
                    !isMe
                      ? `
                        <div class="member-actions">
                          <button type="button" class="icon-btn tiny" data-start-dm-pk="${escapeHtml(m.pubkey)}" title="Direct Message">${ICONS.thread}</button>
                          <button type="button" class="icon-btn tiny danger" data-remove-member="${escapeHtml(m.pubkey)}" title="Remove member (kind 9001)">${ICONS.close}</button>
                        </div>
                      `
                      : ""
                  }
                </div>
              `;
            })
            .join("")
        : `<p class="muted">No member list published yet.</p>`;

    return `
      <aside class="right-drawer" aria-label="Channel Details">
        <div class="drawer-head">
          <div>
            <h3>${channel.isDm ? escapeHtml(store.getChannelLabel(channel)) : `#${escapeHtml(channel.name)}`}</h3>
            <span class="drawer-sub">${channel.isPrivate ? "Private" : "Public"} · ${members.length} members</span>
          </div>
          <button type="button" class="icon-btn" data-close-drawer aria-label="Close Details">${ICONS.close}</button>
        </div>

        <div class="drawer-scroll pad-md">
          <div class="drawer-action-row">
            <button type="button" class="btn secondary sm" data-toggle-star="${escapeHtml(channel.id)}">
              ${starred ? "Unstar" : "Star"}
            </button>
            <button type="button" class="btn secondary sm" data-mark-unread="${escapeHtml(channel.id)}">
              Mark Unread
            </button>
            ${
              !channel.isDm
                ? `<button type="button" class="btn danger sm" data-leave-channel="${escapeHtml(channel.id)}">Leave</button>`
                : ""
            }
          </div>

          ${
            !channel.isDm
              ? `
                <form class="drawer-form" id="form-edit-channel">
                  <div class="drawer-section-label">Channel Metadata (kind 9002)</div>
                  <label class="field">
                    <span>Name</span>
                    <input type="text" name="name" value="${escapeHtml(channel.name)}" required />
                  </label>
                  <label class="field">
                    <span>Topic / About</span>
                    <textarea name="about" rows="2">${escapeHtml(channel.about)}</textarea>
                  </label>
                  <div class="check-row">
                    <label><input type="checkbox" name="isPrivate" ${channel.isPrivate ? "checked" : ""} /> Private</label>
                    <label><input type="checkbox" name="isClosed" ${channel.isClosed ? "checked" : ""} /> Closed</label>
                  </div>
                  <button type="submit" class="btn primary sm">Save Metadata</button>
                </form>

                <form class="drawer-form" id="form-invite-member">
                  <div class="drawer-section-label">Invite Member (kind 9000)</div>
                  <div class="inline-form">
                    <input type="text" name="pubkey" placeholder="64-char hex pubkey or npub" required />
                    <button type="submit" class="btn secondary sm">Invite</button>
                  </div>
                </form>
              `
              : ""
          }

          <div class="drawer-section-label">Members (${members.length})</div>
          <div class="member-list">
            ${membersHtml}
          </div>
        </div>
      </aside>
    `;
  }

  return "";
}

export function attachDrawerInteractions(root: HTMLElement, store: HornetStore): void {
  const threadInput = root.querySelector<HTMLTextAreaElement>("#thread-reply-input");
  const sendThread = () => {
    if (!threadInput || !store.state.activeThreadId) return;
    const text = threadInput.value.trim();
    if (!text) return;
    threadInput.value = "";
    void store.sendMessage(text, { rootId: store.state.activeThreadId });
  };
  root.querySelector("#btn-send-thread")?.addEventListener("click", sendThread);
  threadInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendThread();
    }
  });

  root.querySelector<HTMLFormElement>("#form-edit-channel")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const ch = store.getActiveChannel();
    if (!ch) return;
    const fd = new FormData(e.currentTarget as HTMLFormElement);
    void store.editChannel({
      channelId: ch.id,
      name: String(fd.get("name") ?? ch.name),
      about: String(fd.get("about") ?? ""),
      isPrivate: fd.get("isPrivate") === "on",
      isClosed: fd.get("isClosed") === "on"
    });
  });

  root.querySelector<HTMLFormElement>("#form-invite-member")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const ch = store.getActiveChannel();
    if (!ch) return;
    const form = e.currentTarget as HTMLFormElement;
    const fd = new FormData(form);
    const pk = String(fd.get("pubkey") ?? "").trim();
    if (pk) {
      void store.inviteMember(ch.id, pk);
      form.reset();
    }
  });
}
