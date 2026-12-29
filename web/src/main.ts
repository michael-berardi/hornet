import "../styles/buzz.css";
import { hasNativeBridge, nativeMedia, nativeShell } from "./ipc.ts";
import { escapeHtml } from "./protocol/markdown.ts";
import { HornetStore, type SettingsTab } from "./store.ts";
import type { AccentName, AppSettings, DensityMode, ThemeMode } from "./types.ts";
import { attachChatInteractions, renderChatArea } from "./ui/chat.ts";
import { attachDrawerInteractions, renderDrawer } from "./ui/drawers.ts";
import { attachModalInteractions, renderModal } from "./ui/modals.ts";
import { attachSidebarInteractions, renderSidebar } from "./ui/sidebar.ts";

const store = new HornetStore();
const appRoot = document.getElementById("app")!;

function renderToasts(): string {
  if (store.state.toasts.length === 0) return "";
  return `
    <div class="toast-stack" role="status" aria-live="polite">
      ${store.state.toasts
        .map((t) => `<div class="toast ${t.kind}">${escapeHtml(t.message)}</div>`)
        .join("")}
    </div>
  `;
}

function render(): void {
  const prevStream = appRoot.querySelector<HTMLElement>("#message-stream");
  const prevScrollTop = prevStream ? prevStream.scrollTop : -1;
  const wasNearBottom = prevStream
    ? prevStream.scrollHeight - prevStream.scrollTop - prevStream.clientHeight < 64
    : true;
  const prevFocusId =
    document.activeElement instanceof HTMLElement ? document.activeElement.id : "";
  const prevSelectionStart =
    document.activeElement instanceof HTMLInputElement ||
    document.activeElement instanceof HTMLTextAreaElement
      ? document.activeElement.selectionStart
      : null;

  appRoot.innerHTML = `
    <div class="hornet-shell">
      ${renderSidebar(store)}
      ${renderChatArea(store)}
      ${renderDrawer(store)}
      ${renderModal(store)}
      ${renderToasts()}
    </div>
  `;

  attachSidebarInteractions(appRoot, store);
  attachChatInteractions(appRoot, store);
  attachDrawerInteractions(appRoot, store);
  attachModalInteractions(appRoot, store);

  const nextStream = appRoot.querySelector<HTMLElement>("#message-stream");
  if (nextStream) {
    if (wasNearBottom || prevScrollTop < 0) {
      nextStream.scrollTop = nextStream.scrollHeight;
    } else {
      nextStream.scrollTop = prevScrollTop;
    }
    nextStream.dataset.scrolled = "1";
  }

  if (prevFocusId) {
    const el = appRoot.querySelector<HTMLElement>(`#${CSS.escape(prevFocusId)}`);
    if (el) {
      el.focus();
      if (
        prevSelectionStart !== null &&
        (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)
      ) {
        try {
          el.setSelectionRange(prevSelectionStart, prevSelectionStart);
        } catch {
          // ignore
        }
      }
    }
  }
}

// Delegated click handler on appRoot
appRoot.addEventListener("click", async (e) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;

  // Close modal on backdrop click
  if (target.hasAttribute("data-close-modal-bg") && store.state.modal !== "onboarding") {
    store.state.modal = null;
    store.state.lightbox = null;
    store.emit();
    return;
  }

  // Close workspace switcher popover on outside click
  if (store.state.workspaceMenuOpen && !target.closest(".sidebar-workspace-bar")) {
    store.state.workspaceMenuOpen = false;
    store.emit();
  }

  const btn = target.closest<HTMLElement>("[data-toggle-workspace-menu],[data-reconnect-community],[data-select-community],[data-open-modal],[data-open-settings],[data-close-modal],[data-close-drawer],[data-toggle-sidebar],[data-toggle-star],[data-toggle-details],[data-open-thread],[data-react-msg],[data-edit-msg],[data-delete-msg],[data-cancel-banner],[data-remove-pending],[data-composer-mode],[data-open-lightbox],[data-reveal-external-media],[data-download-att],[data-jump-channel],[data-copy-code],[data-copy-text],[data-enable-demo],[data-leave-channel],[data-mark-unread],[data-remove-member],[data-start-dm-pk],[data-switch-kind],[data-jump-search-ch],[data-settings-tab],[data-set-theme],[data-set-accent],[data-set-density],[data-remove-plugin],[data-spawn-harness],[data-select-pty],[data-kill-pty],[data-open-external]");
  if (!btn) return;

  if (btn.hasAttribute("data-toggle-workspace-menu")) {
    store.state.workspaceMenuOpen = !store.state.workspaceMenuOpen;
    store.emit();
    return;
  }
  if (btn.dataset.reconnectCommunity) {
    void store.reconnectCommunity(btn.dataset.reconnectCommunity);
    return;
  }
  if (btn.dataset.selectCommunity) {
    store.selectCommunity(btn.dataset.selectCommunity);
    return;
  }
  if (btn.dataset.openModal) {
    const m = btn.dataset.openModal as typeof store.state.modal;
    store.state.workspaceMenuOpen = false;
    store.state.modal = m;
    if (m === "quick-switcher") store.state.switcherQuery = "";
    if (m === "search") store.state.searchQuery = "";
    store.emit();
    return;
  }
  if (btn.dataset.openSettings) {
    const tab = btn.dataset.openSettings as SettingsTab;
    store.state.modal = "settings";
    store.state.settingsTab = tab;
    if (tab === "agents") void store.detectAgents();
    if (tab === "cache") void store.refreshMediaCache();
    if (tab === "plugins") void store.refreshPlugins();
    store.emit();
    return;
  }
  if (btn.hasAttribute("data-close-modal")) {
    store.state.modal = null;
    store.state.lightbox = null;
    store.emit();
    return;
  }
  if (btn.hasAttribute("data-close-drawer")) {
    store.state.drawer = null;
    store.state.activeThreadId = null;
    store.emit();
    return;
  }
  if (btn.hasAttribute("data-toggle-sidebar")) {
    void store.updateSettings({ sidebarCollapsed: !store.state.settings.sidebarCollapsed });
    return;
  }
  if (btn.dataset.toggleStar) {
    store.toggleStar(btn.dataset.toggleStar);
    return;
  }
  if (btn.hasAttribute("data-toggle-details")) {
    store.state.drawer = store.state.drawer === "details" ? null : "details";
    store.state.activeThreadId = null;
    store.emit();
    return;
  }
  if (btn.dataset.openThread) {
    store.state.drawer = "thread";
    store.state.activeThreadId = btn.dataset.openThread;
    store.emit();
    return;
  }
  if (btn.dataset.reactMsg && btn.dataset.reactEmoji) {
    const commId = store.state.activeCommunityId;
    const chId = store.state.activeChannelId;
    if (!commId || !chId) return;
    const msg = (store.state.messages[`${commId}:${chId}`] ?? []).find(
      (m) => m.id === btn.dataset.reactMsg
    );
    if (msg) void store.toggleReaction(msg, btn.dataset.reactEmoji);
    return;
  }
  if (btn.dataset.editMsg) {
    const commId = store.state.activeCommunityId;
    const chId = store.state.activeChannelId;
    if (!commId || !chId) return;
    const key = `${commId}:${chId}`;
    const msg = (store.state.messages[key] ?? []).find((m) => m.id === btn.dataset.editMsg);
    if (msg) {
      store.state.editingMessageId = msg.id;
      store.state.replyToMessageId = null;
      store.setDraft(key, msg.content);
      store.emit();
    }
    return;
  }
  if (btn.dataset.deleteMsg) {
    const commId = store.state.activeCommunityId;
    const chId = store.state.activeChannelId;
    if (!commId || !chId) return;
    const msg = (store.state.messages[`${commId}:${chId}`] ?? []).find(
      (m) => m.id === btn.dataset.deleteMsg
    );
    if (msg) void store.deleteMessage(msg);
    return;
  }
  if (btn.hasAttribute("data-cancel-banner")) {
    store.state.editingMessageId = null;
    store.state.replyToMessageId = null;
    store.emit();
    return;
  }
  if (btn.dataset.removePending !== undefined) {
    const idx = Number(btn.dataset.removePending);
    store.state.pendingAttachments = store.state.pendingAttachments.filter((_, i) => i !== idx);
    store.emit();
    return;
  }
  if (btn.dataset.composerMode) {
    store.state.composerPreview = btn.dataset.composerMode === "preview";
    store.emit();
    return;
  }
  if (btn.dataset.revealExternalMedia) {
    store.revealExternalMedia(btn.dataset.revealExternalMedia);
    return;
  }
  if (btn.dataset.openLightbox) {
    const comm = store.getActiveCommunity();
    const url = btn.dataset.openLightbox;
    store.state.lightbox = {
      url,
      dataUrl: store.state.mediaDataUrls[url],
      filename: btn.dataset.attName || "image",
      mimeType: btn.dataset.attMime || "image/png",
      size: Number(btn.dataset.attSize || "0") || undefined,
      sha256: btn.dataset.attSha || undefined,
      relayHttpUrl: comm?.httpUrl ?? ""
    };
    store.state.modal = "lightbox";
    store.emit();
    return;
  }
  if (btn.dataset.downloadAtt) {
    const comm = store.getActiveCommunity();
    const url = btn.dataset.downloadAtt;
    const filename = btn.dataset.attName || "download";
    if (hasNativeBridge() && comm) {
      const saved = await nativeMedia.saveDownload(comm.httpUrl, url, filename, btn.dataset.attSha || undefined);
      store.toast(`Downloaded ${filename}`, "success");
      await nativeMedia.revealFile(saved.path).catch(() => {});
    } else {
      store.toast(`Prepared download: ${filename}`, "info");
    }
    return;
  }
  if (btn.dataset.jumpChannel) {
    store.selectChannel(btn.dataset.jumpChannel);
    return;
  }
  if (btn.dataset.copyCode !== undefined) {
    await navigator.clipboard?.writeText(btn.dataset.copyCode).catch(() => {});
    store.toast("Code copied to clipboard", "success");
    return;
  }
  if (btn.dataset.copyText !== undefined) {
    await navigator.clipboard?.writeText(btn.dataset.copyText).catch(() => {});
    store.toast("Copied to clipboard", "success");
    return;
  }
  if (btn.hasAttribute("data-enable-demo")) {
    store.enableDemoMode();
    return;
  }
  if (btn.dataset.leaveChannel) {
    void store.leaveChannel(btn.dataset.leaveChannel);
    return;
  }
  if (btn.dataset.markUnread && store.state.activeCommunityId) {
    store.markUnread(store.state.activeCommunityId, btn.dataset.markUnread);
    store.toast("Marked channel unread", "info");
    return;
  }
  if (btn.dataset.removeMember && store.state.activeChannelId) {
    void store.removeMember(store.state.activeChannelId, btn.dataset.removeMember);
    return;
  }
  if (btn.dataset.startDmPk) {
    void store.startDm(btn.dataset.startDmPk);
    return;
  }
  if (btn.dataset.switchKind) {
    const kind = btn.dataset.switchKind;
    const id = btn.dataset.switchId ?? "";
    const commId = btn.dataset.switchComm ?? "";
    store.state.modal = null;
    if (kind === "channel") {
      if (commId && commId !== store.state.activeCommunityId) store.selectCommunity(commId);
      store.selectChannel(id);
    } else if (id === "create-channel") {
      store.state.modal = "create-channel";
    } else if (id === "add-community") {
      store.state.modal = "add-community";
    } else if (id === "settings-agents") {
      store.state.modal = "settings";
      store.state.settingsTab = "agents";
      void store.detectAgents();
    } else if (id === "settings-appearance") {
      store.state.modal = "settings";
      store.state.settingsTab = "appearance";
    } else if (id === "search") {
      store.state.modal = "search";
    }
    store.emit();
    return;
  }
  if (btn.dataset.jumpSearchCh) {
    const chId = btn.dataset.jumpSearchCh;
    const msgId = btn.dataset.jumpSearchMsg;
    store.state.modal = null;
    store.selectChannel(chId);
    setTimeout(() => {
      if (msgId) {
        const el = appRoot.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(msgId)}"]`);
        el?.scrollIntoView({ behavior: "smooth", block: "center" });
        el?.classList.add("msg-highlight");
        setTimeout(() => el?.classList.remove("msg-highlight"), 1600);
      }
    }, 40);
    return;
  }
  if (btn.dataset.settingsTab) {
    const tab = btn.dataset.settingsTab as SettingsTab;
    store.state.settingsTab = tab;
    if (tab === "agents") void store.detectAgents();
    if (tab === "cache") void store.refreshMediaCache();
    if (tab === "plugins") void store.refreshPlugins();
    store.emit();
    return;
  }
  if (btn.dataset.setTheme) {
    void store.updateSettings({ theme: btn.dataset.setTheme as ThemeMode });
    return;
  }
  if (btn.dataset.setAccent) {
    void store.updateSettings({ accent: btn.dataset.setAccent as AccentName });
    return;
  }
  if (btn.dataset.setDensity) {
    void store.updateSettings({ density: btn.dataset.setDensity as DensityMode });
    return;
  }
  if (btn.dataset.removePlugin) {
    void store.removePlugin(btn.dataset.removePlugin);
    return;
  }
  if (btn.dataset.spawnHarness) {
    const h = store.state.harnesses.find((x) => x.id === btn.dataset.spawnHarness);
    if (h) void store.spawnAgent(h);
    return;
  }
  if (btn.dataset.selectPty) {
    store.state.activePtyId = btn.dataset.selectPty;
    store.emit();
    return;
  }
  if (btn.dataset.killPty) {
    void store.killAgent(btn.dataset.killPty);
    return;
  }
  if (btn.dataset.openExternal) {
    if (hasNativeBridge()) void nativeShell.openUrl(btn.dataset.openExternal);
    else window.open(btn.dataset.openExternal, "_blank", "noopener,noreferrer");
  }
});

// Delegated change handler for checkboxes
appRoot.addEventListener("change", (e) => {
  const input = e.target as HTMLInputElement | null;
  if (!input) return;
  if (input.dataset.settingToggle) {
    const key = input.dataset.settingToggle as keyof AppSettings;
    void store.updateSettings({ [key]: input.checked } as Partial<AppSettings>);
    return;
  }
  if (input.dataset.togglePlugin) {
    void store.togglePlugin(input.dataset.togglePlugin, input.checked);
  }
});

// External links inside markdown open via native.shell.openUrl when on Bezel
appRoot.addEventListener("click", (e) => {
  const link = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a.md-link");
  if (!link || !link.href) return;
  if (link.href.startsWith("hornet:") || link.href.startsWith("buzz:")) {
    e.preventDefault();
    store.handleDeepLink(link.href);
    return;
  }
  if (hasNativeBridge()) {
    e.preventDefault();
    void nativeShell.openUrl(link.href).catch(() => {});
  }
});

// macOS overlay titlebar double-click to zoom
appRoot.addEventListener("dblclick", (e) => {
  const target = e.target as HTMLElement | null;
  if (!target?.closest("[data-bezel-drag-region],[data-titlebar-drag]")) return;
  if (target.closest("button, input, a")) return;
  if (hasNativeBridge()) {
    void nativeShell.titleBarDoubleClick().catch(() => {});
  }
});

// Global keyboard shortcuts
window.addEventListener("keydown", (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === "k") {
    e.preventDefault();
    store.state.modal = store.state.modal === "quick-switcher" ? null : "quick-switcher";
    store.state.switcherQuery = "";
    store.emit();
    return;
  }
  if (mod && e.key.toLowerCase() === "f") {
    e.preventDefault();
    store.state.modal = store.state.modal === "search" ? null : "search";
    store.state.searchQuery = "";
    store.emit();
    return;
  }
  if (mod && e.key === "\\") {
    e.preventDefault();
    void store.updateSettings({ sidebarCollapsed: !store.state.settings.sidebarCollapsed });
    return;
  }
  if (mod && e.key === ",") {
    e.preventDefault();
    store.state.modal = store.state.modal === "settings" ? null : "settings";
    store.emit();
    return;
  }
  if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    const commId = store.state.activeCommunityId;
    if (!commId) return;
    e.preventDefault();
    const sec = store.getOrderedSections(commId);
    const flat = [...sec.starred, ...sec.channels, ...sec.dms];
    if (flat.length === 0) return;
    const idx = flat.findIndex((c) => c.id === store.state.activeChannelId);
    const nextIdx =
      e.key === "ArrowDown"
        ? (idx + 1) % flat.length
        : (idx - 1 + flat.length) % flat.length;
    store.selectChannel(flat[nextIdx].id);
    return;
  }
  if (e.key === "Escape") {
    if (store.state.workspaceMenuOpen) {
      store.state.workspaceMenuOpen = false;
      store.emit();
      return;
    }
    if (store.state.modal && store.state.modal !== "onboarding") {
      store.state.modal = null;
      store.state.lightbox = null;
      store.emit();
    } else if (store.state.drawer) {
      store.state.drawer = null;
      store.state.activeThreadId = null;
      store.emit();
    }
  }
});

store.subscribe(render);
void store.init();
