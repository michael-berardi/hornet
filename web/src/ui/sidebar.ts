import { escapeHtml } from "../protocol/markdown.ts";
import { isSameOriginAsRelay } from "../protocol/nostr.ts";
import { avatarColor, HornetStore, initialsOf } from "../store.ts";
import type { Channel } from "../types.ts";
import { ICONS } from "./icons.ts";

export function renderCommunityRail(store: HornetStore): string {
  const { communities, activeCommunityId, relayStatus } = store.state;

  const tiles = communities
    .map((comm) => {
      const active = comm.id === activeCommunityId;
      const status = relayStatus[comm.id] ?? "disconnected";
      const unread = store.getCommunityUnread(comm.id);
      const color = avatarColor(comm.id);
      const initials = initialsOf(comm.name);
      const badge =
        unread.mentionCount > 0
          ? `<span class="rail-badge mention">${unread.mentionCount > 99 ? "99+" : unread.mentionCount}</span>`
          : unread.unreadCount > 0
            ? `<span class="rail-badge dot"></span>`
            : "";

      return `
        <button
          type="button"
          class="rail-tile ${active ? "active" : ""}"
          data-select-community="${escapeHtml(comm.id)}"
          title="${escapeHtml(comm.name)} (${escapeHtml(status)})"
          aria-label="${escapeHtml(comm.name)}"
        >
          <span class="rail-pill"></span>
          <span class="rail-avatar" style="background:${color}">
            ${comm.icon && (comm.icon.startsWith("data:") || comm.icon.startsWith("blob:") || isSameOriginAsRelay(comm.icon, comm.httpUrl)) ? `<img src="${escapeHtml(comm.icon)}" alt="" />` : escapeHtml(initials)}
          </span>
          <span class="rail-status ${status}"></span>
          ${badge}
        </button>
      `;
    })
    .join("");

  return `
    <nav class="community-rail" aria-label="Communities">
      <div class="rail-traffic-spacer" data-titlebar-drag></div>
      <div class="rail-list">
        ${tiles}
        <button type="button" class="rail-tile rail-add" data-open-modal="add-community" title="Add Community" aria-label="Add Community">
          <span class="rail-avatar add">${ICONS.plus}</span>
        </button>
      </div>
      <div class="rail-bottom">
        <button type="button" class="rail-icon-btn" data-open-settings="agents" title="Local CLI Agents" aria-label="Local CLI Agents">
          ${ICONS.terminal}
        </button>
        <button type="button" class="rail-icon-btn" data-open-settings="identity" title="Settings (Cmd+,)" aria-label="Settings">
          ${ICONS.settings}
        </button>
      </div>
    </nav>
  `;
}

function renderChannelRow(
  store: HornetStore,
  channel: Channel,
  section: "starred" | "channels" | "dms",
  communityId: string
): string {
  const active = channel.id === store.state.activeChannelId;
  const unread = store.getChannelUnread(communityId, channel.id);
  const label = store.getChannelLabel(channel);

  let leading: string = channel.isPrivate ? ICONS.lock : ICONS.hash;
  if (channel.isDm) {
    const myPk = store.state.identity?.pubkey;
    const peerPk = channel.participants.find((p) => p !== myPk) ?? channel.id;
    const profile = store.state.profiles[peerPk];
    const color = avatarColor(peerPk);
    const botBadge = profile?.bot || profile?.agent_type ? `<span class="mini-bot-dot" title="Agent"></span>` : "";
    leading = `<span class="dm-mini-avatar" style="background:${color}">${escapeHtml(initialsOf(label))}${botBadge}</span>`;
  }

  const badge =
    unread.mentionCount > 0
      ? `<span class="row-badge mention">${unread.mentionCount}</span>`
      : unread.unreadCount > 0
        ? `<span class="row-badge unread">${unread.unreadCount}</span>`
        : "";

  return `
    <div
      class="sidebar-row ${active ? "active" : ""} ${unread.unreadCount > 0 ? "has-unread" : ""}"
      data-channel-row="${escapeHtml(channel.id)}"
      data-section="${section}"
      role="button"
      tabindex="0"
      aria-current="${active ? "page" : "false"}"
    >
      <span class="row-grip" title="Drag to reorder">${ICONS.grip}</span>
      <span class="row-icon">${leading}</span>
      <span class="row-label">${escapeHtml(label)}</span>
      ${badge}
    </div>
  `;
}

export function renderSidebar(store: HornetStore): string {
  const { settings, activeCommunityId, relayStatus, identity } = store.state;
  if (settings.sidebarCollapsed) return "";

  const comm = store.getActiveCommunity();
  const width = Math.max(190, Math.min(420, settings.sidebarWidth));

  if (!comm || !activeCommunityId) {
    return `
      <aside class="sidebar" style="width:${width}px">
        <div class="sidebar-header" data-titlebar-drag>
          <span class="sidebar-comm-name">Hornet</span>
        </div>
        <div class="sidebar-empty">
          <p>No community connected yet.</p>
          <button type="button" class="btn primary" data-open-modal="add-community">Add Community</button>
        </div>
        <div class="sidebar-resizer" data-sidebar-resizer></div>
      </aside>
    `;
  }

  const status = relayStatus[activeCommunityId] ?? "disconnected";
  const sections = store.getOrderedSections(activeCommunityId);
  const sortState = store.state.sidebarSort[activeCommunityId];
  const myProfile = identity ? store.state.profiles[identity.pubkey] : null;
  const myName = identity ? store.getDisplayName(identity.pubkey) : "Guest";

  const starredHtml =
    sections.starred.length > 0
      ? `
        <div class="sidebar-section" data-drop-section="starred">
          <div class="section-head">
            <span class="section-title">${ICONS.star} Starred</span>
            <span class="section-count">${sections.starred.length}</span>
          </div>
          <div class="section-rows">
            ${sections.starred.map((c) => renderChannelRow(store, c, "starred", activeCommunityId)).join("")}
          </div>
        </div>
      `
      : "";

  const channelsHtml = `
    <div class="sidebar-section" data-drop-section="channels">
      <div class="section-head">
        <span class="section-title">Channels</span>
        <button type="button" class="icon-btn tiny" data-open-modal="create-channel" title="Create Channel" aria-label="Create Channel">${ICONS.plus}</button>
      </div>
      <div class="section-rows">
        ${
          sections.channels.length > 0
            ? sections.channels.map((c) => renderChannelRow(store, c, "channels", activeCommunityId)).join("")
            : `<div class="section-empty">No channels yet</div>`
        }
      </div>
    </div>
  `;

  const dmsHtml = `
    <div class="sidebar-section" data-drop-section="dms">
      <div class="section-head">
        <span class="section-title">Direct Messages</span>
        <button type="button" class="icon-btn tiny" data-open-modal="new-dm" title="New Direct Message" aria-label="New Direct Message">${ICONS.plus}</button>
      </div>
      <div class="section-rows">
        ${
          sections.dms.length > 0
            ? sections.dms.map((c) => renderChannelRow(store, c, "dms", activeCommunityId)).join("")
            : `<div class="section-empty">No direct messages</div>`
        }
      </div>
    </div>
  `;

  const syncTag = sortState?.pluginId
    ? `<span class="sort-sync-hint" title="Synced kind 30078 register: ${escapeHtml(sortState.pluginId)}">Order · ${escapeHtml(sortState.pluginId.split(".").pop() ?? "sync")}</span>`
    : "";

  return `
    <aside class="sidebar" style="width:${width}px" aria-label="Channels">
      <div class="sidebar-header" data-titlebar-drag>
        <div class="sidebar-comm-title">
          <span class="sidebar-comm-name">${escapeHtml(comm.name)}</span>
          <span class="status-pill ${status}">${escapeHtml(status)}</span>
        </div>
        <button type="button" class="icon-btn" data-toggle-sidebar title="Collapse Sidebar (Cmd+\\)" aria-label="Collapse Sidebar">
          ${ICONS.sidebar}
        </button>
      </div>

      <div class="sidebar-search-wrap">
        <button type="button" class="sidebar-search-btn" data-open-modal="quick-switcher">
          <span class="ico">${ICONS.search}</span>
          <span>Jump to channel...</span>
          <kbd>⌘K</kbd>
        </button>
      </div>

      <div class="sidebar-scroll">
        ${starredHtml}
        ${channelsHtml}
        ${dmsHtml}
      </div>

      <div class="sidebar-footer">
        <button type="button" class="profile-chip" data-open-settings="identity">
          <span class="profile-avatar" style="background:${avatarColor(identity?.pubkey ?? "me")}">
            ${escapeHtml(initialsOf(myName))}
          </span>
          <span class="profile-meta">
            <span class="profile-name">${escapeHtml(myName)}</span>
            <span class="profile-sub">${escapeHtml(myProfile?.nip05 || myProfile?.title || (store.state.demoMode ? "Preview Mode" : "Online"))}</span>
          </span>
        </button>
        ${syncTag}
      </div>

      <div class="sidebar-resizer" data-sidebar-resizer title="Resize sidebar"></div>
    </aside>
  `;
}

/**
 * Smooth pointer-based drag-and-drop row reordering & sidebar resize handler.
 * Works natively in WKWebView/Bezel without HTML5 DnD ghost glitches.
 */
export function attachSidebarInteractions(root: HTMLElement, store: HornetStore): void {
  // 1. Sidebar width resizer
  const resizer = root.querySelector<HTMLElement>("[data-sidebar-resizer]");
  if (resizer) {
    resizer.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = store.state.settings.sidebarWidth;
      resizer.setPointerCapture(e.pointerId);
      const sidebarEl = root.querySelector<HTMLElement>(".sidebar");

      const onMove = (ev: PointerEvent) => {
        const nextWidth = Math.max(190, Math.min(420, startWidth + (ev.clientX - startX)));
        if (sidebarEl) sidebarEl.style.width = `${nextWidth}px`;
        store.state.settings.sidebarWidth = nextWidth;
      };
      const onUp = () => {
        resizer.removeEventListener("pointermove", onMove);
        resizer.removeEventListener("pointerup", onUp);
        void store.updateSettings({ sidebarWidth: store.state.settings.sidebarWidth });
      };
      resizer.addEventListener("pointermove", onMove);
      resizer.addEventListener("pointerup", onUp);
    });
  }

  // 2. Smooth pointer drag-and-drop for sidebar channel rows
  let dragState: {
    row: HTMLElement;
    channelId: string;
    section: "starred" | "channels" | "dms";
    startY: number;
    startX: number;
    active: boolean;
    ghost: HTMLElement | null;
    dropTargetId: string | null;
    dropPosition: "before" | "after";
  } | null = null;

  const clearIndicators = () => {
    root.querySelectorAll(".sidebar-row.drop-before, .sidebar-row.drop-after").forEach((el) => {
      el.classList.remove("drop-before", "drop-after");
    });
  };

  root.querySelectorAll<HTMLElement>("[data-channel-row]").forEach((row) => {
    row.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const channelId = row.dataset.channelRow;
      const section = row.dataset.section as "starred" | "channels" | "dms" | undefined;
      if (!channelId || !section) return;

      dragState = {
        row,
        channelId,
        section,
        startY: e.clientY,
        startX: e.clientX,
        active: false,
        ghost: null,
        dropTargetId: null,
        dropPosition: "before"
      };

      const onMove = (ev: PointerEvent) => {
        if (!dragState) return;
        const dy = Math.abs(ev.clientY - dragState.startY);
        const dx = Math.abs(ev.clientX - dragState.startX);

        if (!dragState.active && (dy > 5 || dx > 5)) {
          dragState.active = true;
          dragState.row.classList.add("is-dragging");
          const rect = dragState.row.getBoundingClientRect();
          const ghost = dragState.row.cloneNode(true) as HTMLElement;
          ghost.className = "sidebar-row drag-ghost";
          ghost.style.width = `${rect.width}px`;
          ghost.style.left = `${rect.left}px`;
          ghost.style.top = `${ev.clientY - rect.height / 2}px`;
          document.body.appendChild(ghost);
          dragState.ghost = ghost;
        }

        if (dragState.active && dragState.ghost) {
          dragState.ghost.style.top = `${ev.clientY - 16}px`;
          clearIndicators();

          const sectionEl = root.querySelector<HTMLElement>(
            `[data-drop-section="${dragState.section}"]`
          );
          if (!sectionEl) return;

          const rows = [...sectionEl.querySelectorAll<HTMLElement>("[data-channel-row]")].filter(
            (r) => r.dataset.channelRow !== dragState!.channelId
          );

          let matched: { el: HTMLElement; pos: "before" | "after" } | null = null;
          for (const candidate of rows) {
            const rect = candidate.getBoundingClientRect();
            if (ev.clientY >= rect.top - 8 && ev.clientY <= rect.bottom + 8) {
              const mid = rect.top + rect.height / 2;
              matched = { el: candidate, pos: ev.clientY < mid ? "before" : "after" };
              break;
            }
          }
          if (!matched && rows.length > 0) {
            const firstRect = rows[0].getBoundingClientRect();
            const lastRect = rows[rows.length - 1].getBoundingClientRect();
            if (ev.clientY < firstRect.top) matched = { el: rows[0], pos: "before" };
            else if (ev.clientY > lastRect.bottom) matched = { el: rows[rows.length - 1], pos: "after" };
          }

          if (matched && matched.el.dataset.channelRow) {
            matched.el.classList.add(matched.pos === "before" ? "drop-before" : "drop-after");
            dragState.dropTargetId = matched.el.dataset.channelRow;
            dragState.dropPosition = matched.pos;
          } else {
            dragState.dropTargetId = null;
          }
        }
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        if (!dragState) return;
        const finished = dragState;
        dragState = null;

        finished.row.classList.remove("is-dragging");
        finished.ghost?.remove();
        clearIndicators();

        if (finished.active) {
          if (finished.dropTargetId && finished.dropTargetId !== finished.channelId) {
            void store.reorderSidebarSection(
              finished.section,
              finished.channelId,
              finished.dropTargetId,
              finished.dropPosition
            );
          }
        } else {
          store.selectChannel(finished.channelId);
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });
  });
}
