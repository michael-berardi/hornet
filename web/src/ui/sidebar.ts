import { escapeHtml } from "../protocol/markdown.ts";
import { isSameOriginAsRelay } from "../protocol/nostr.ts";
import { avatarColor, HornetStore, initialsOf } from "../store.ts";
import type { Channel, Community, RelayStatus } from "../types.ts";
import { ICONS } from "./icons.ts";

function renderCommunityBadge(comm: Community, sizeClass = "workspace-badge"): string {
  const color = avatarColor(comm.id);
  const initials = initialsOf(comm.name);
  const safeIcon =
    comm.icon &&
    (comm.icon.startsWith("data:") ||
      comm.icon.startsWith("blob:") ||
      isSameOriginAsRelay(comm.icon, comm.httpUrl));
  return `<span class="${sizeClass}" style="background:${color}">${
    safeIcon ? `<img src="${escapeHtml(comm.icon!)}" alt="" />` : escapeHtml(initials)
  }</span>`;
}

function statusMeta(status: RelayStatus, error?: string): { label: string; title: string } {
  switch (status) {
    case "connected":
      return { label: "Connected", title: "Connected to relay" };
    case "connecting":
      return { label: "Connecting…", title: "Connecting to relay" };
    case "error":
      return { label: "Connection error", title: error || "Relay connection error" };
    default:
      return { label: "Disconnected", title: error || "Disconnected from relay" };
  }
}

function renderWorkspacePopover(store: HornetStore): string {
  const { communities, activeCommunityId, relayStatus } = store.state;
  const rows = communities
    .map((comm) => {
      const active = comm.id === activeCommunityId;
      const status = relayStatus[comm.id] ?? "disconnected";
      const unread = store.getCommunityUnread(comm.id);
      const host = comm.relayUrl.replace(/^wss?:\/\//, "");
      const badge =
        unread.mentionCount > 0
          ? `<span class="row-badge mention">${unread.mentionCount > 99 ? "99+" : unread.mentionCount}</span>`
          : unread.unreadCount > 0
            ? `<span class="row-badge unread">${unread.unreadCount > 99 ? "99+" : unread.unreadCount}</span>`
            : "";

      return `
        <button
          type="button"
          class="workspace-menu-item ${active ? "active" : ""}"
          data-select-community="${escapeHtml(comm.id)}"
          role="menuitem"
        >
          ${renderCommunityBadge(comm, "workspace-menu-badge")}
          <span class="workspace-menu-info">
            <span class="workspace-menu-name">${escapeHtml(comm.name)}</span>
            <span class="workspace-menu-host">
              <span class="ws-status-dot ${status}"></span>
              ${escapeHtml(host)}
            </span>
          </span>
          ${badge}
          ${active ? `<span class="workspace-menu-check">${ICONS.check}</span>` : ""}
        </button>
      `;
    })
    .join("");

  return `
    <div class="workspace-popover" role="menu" aria-label="Switch Workspace">
      <div class="workspace-popover-label">Workspaces</div>
      <div class="workspace-popover-list">
        ${rows}
      </div>
      <div class="workspace-popover-sep"></div>
      ${
        activeCommunityId
          ? `
            <button type="button" class="workspace-menu-action" data-reconnect-community="${escapeHtml(activeCommunityId)}" role="menuitem">
              <span class="ico">${ICONS.refresh}</span>
              <span>Reconnect workspace</span>
            </button>
          `
          : ""
      }
      <button type="button" class="workspace-menu-action" data-open-modal="add-community" role="menuitem">
        <span class="ico">${ICONS.plus}</span>
        <span>Add Community…</span>
      </button>
    </div>
  `;
}

function renderSidebarFooter(store: HornetStore): string {
  const { identity } = store.state;
  const myProfile = identity
    ? (store.state.profiles[identity.pubkey] ?? store.state.profiles[identity.pubkey.toLowerCase()])
    : null;
  const myName = identity ? store.getDisplayName(identity.pubkey) : "Guest";

  return `
    <div class="sidebar-footer">
      <button type="button" class="profile-chip" data-open-settings="identity" title="Profile & Identity">
        <span class="profile-avatar" style="background:${avatarColor(identity?.pubkey ?? "me")}">
          ${escapeHtml(initialsOf(myName))}
        </span>
        <span class="profile-meta">
          <span class="profile-name">${escapeHtml(myName)}</span>
          <span class="profile-sub">${escapeHtml(myProfile?.nip05 || myProfile?.title || (identity ? `${identity.npub.slice(0, 14)}…` : "Not signed in"))}</span>
        </span>
      </button>
      <div class="sidebar-footer-actions">
        <button type="button" class="icon-btn" data-open-settings="agents" title="Local CLI Agents" aria-label="Local CLI Agents">
          ${ICONS.terminal}
        </button>
        <button type="button" class="icon-btn" data-open-settings="identity" title="Settings (Cmd+,)" aria-label="Settings">
          ${ICONS.settings}
        </button>
      </div>
    </div>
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
    const myPk = store.state.identity?.pubkey?.toLowerCase();
    const peerPk = channel.participants.find((p) => p.toLowerCase() !== myPk) ?? channel.id;
    const profile = store.state.profiles[peerPk] ?? store.state.profiles[peerPk.toLowerCase()];
    const color = avatarColor(peerPk);
    const botBadge =
      profile?.bot || profile?.agent_type
        ? `<span class="mini-bot-dot" title="Agent"></span>`
        : "";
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
  const { settings, activeCommunityId, relayStatus, relayErrors, workspaceMenuOpen } = store.state;
  if (settings.sidebarCollapsed) return "";

  const comm = store.getActiveCommunity();
  const width = Math.max(210, Math.min(380, settings.sidebarWidth));

  const trafficStrip = `
    <div class="sidebar-traffic-strip" data-bezel-drag-region data-titlebar-drag>
      <div class="sidebar-traffic-spacer" aria-hidden="true"></div>
      <button type="button" class="icon-btn sidebar-collapse-btn" data-toggle-sidebar title="Collapse Sidebar (Cmd+\\)" aria-label="Collapse Sidebar">
        ${ICONS.sidebar}
      </button>
    </div>
  `;

  if (!comm || !activeCommunityId) {
    return `
      <aside class="sidebar" style="width:${width}px" aria-label="Workspace & Channels">
        ${trafficStrip}
        <div class="sidebar-workspace-bar">
          <div class="workspace-static">
            <span class="workspace-badge brand">${ICONS.hornet}</span>
            <span class="sidebar-comm-name">Hornet</span>
          </div>
          <button type="button" class="icon-btn tiny" data-open-modal="add-community" title="Add Community" aria-label="Add Community">
            ${ICONS.plus}
          </button>
        </div>
        <div class="sidebar-empty">
          <p>No workspace connected yet.</p>
          <button type="button" class="btn primary sm" data-open-modal="add-community">Add Community</button>
        </div>
        ${renderSidebarFooter(store)}
        <div class="sidebar-resizer" data-sidebar-resizer></div>
      </aside>
    `;
  }

  const status = relayStatus[activeCommunityId] ?? "disconnected";
  const errMsg = relayErrors[activeCommunityId];
  const meta = statusMeta(status, errMsg);
  const showRetry = status === "disconnected" || status === "error";
  const sections = store.getOrderedSections(activeCommunityId);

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

  return `
    <aside class="sidebar" style="width:${width}px" aria-label="Workspace & Channels">
      ${trafficStrip}

      <div class="sidebar-workspace-bar ${workspaceMenuOpen ? "menu-open" : ""}">
        <button
          type="button"
          class="workspace-trigger"
          data-toggle-workspace-menu
          aria-haspopup="menu"
          aria-expanded="${workspaceMenuOpen ? "true" : "false"}"
          title="${escapeHtml(comm.name)} (${escapeHtml(meta.title)})"
        >
          ${renderCommunityBadge(comm)}
          <span class="workspace-meta">
            <span class="workspace-name-row">
              <span class="sidebar-comm-name">${escapeHtml(comm.name)}</span>
              <span class="ws-status-dot ${status}" title="${escapeHtml(meta.title)}"></span>
            </span>
            ${
              status !== "connected"
                ? `<span class="ws-status-sub ${status}">${escapeHtml(meta.label)}</span>`
                : ""
            }
          </span>
          <span class="workspace-chevron" aria-hidden="true">${ICONS.chevron}</span>
        </button>
        ${
          showRetry
            ? `<button type="button" class="ws-retry-btn" data-reconnect-community="${escapeHtml(comm.id)}" title="${escapeHtml(errMsg || "Reconnect to relay")}" aria-label="Reconnect workspace">${ICONS.refresh}</button>`
            : ""
        }
        ${workspaceMenuOpen ? renderWorkspacePopover(store) : ""}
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

      ${renderSidebarFooter(store)}

      <div class="sidebar-resizer" data-sidebar-resizer></div>
    </aside>
  `;
}

export function attachSidebarInteractions(root: HTMLElement, store: HornetStore): void {
  // 1. Sidebar width resizer (clamped 210..380)
  const resizer = root.querySelector<HTMLElement>("[data-sidebar-resizer]");
  if (resizer) {
    resizer.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = store.state.settings.sidebarWidth;
      resizer.setPointerCapture(e.pointerId);
      const sidebarEl = root.querySelector<HTMLElement>(".sidebar");

      const onMove = (ev: PointerEvent) => {
        const nextWidth = Math.max(210, Math.min(380, startWidth + (ev.clientX - startX)));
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

  // 2. Reliable row selection (click + keyboard Enter/Space) + pointer drag-to-reorder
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
  let suppressNextClickId: string | null = null;

  const clearIndicators = () => {
    root.querySelectorAll(".sidebar-row.drop-before, .sidebar-row.drop-after").forEach((el) => {
      el.classList.remove("drop-before", "drop-after");
    });
  };

  root.querySelectorAll<HTMLElement>("[data-channel-row]").forEach((row) => {
    row.addEventListener("click", () => {
      const channelId = row.dataset.channelRow;
      if (!channelId) return;
      if (suppressNextClickId === channelId) {
        suppressNextClickId = null;
        return;
      }
      store.selectChannel(channelId);
    });

    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        const channelId = row.dataset.channelRow;
        if (!channelId) return;
        e.preventDefault();
        store.selectChannel(channelId);
      }
    });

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

      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
      };

      const onCancel = () => {
        cleanup();
        if (!dragState) return;
        dragState.row.classList.remove("is-dragging");
        dragState.ghost?.remove();
        clearIndicators();
        dragState = null;
      };

      const onUp = () => {
        cleanup();
        if (!dragState) return;
        const finished = dragState;
        dragState = null;

        finished.row.classList.remove("is-dragging");
        finished.ghost?.remove();
        clearIndicators();

        suppressNextClickId = finished.channelId;
        setTimeout(() => {
          if (suppressNextClickId === finished.channelId) suppressNextClickId = null;
        }, 0);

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
      window.addEventListener("pointercancel", onCancel);
    });
  });
}
