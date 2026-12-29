import { createDemoBundle } from "./demoData.ts";
import {
  hasNativeBridge,
  nativeAgents,
  nativeIdentity,
  nativeMedia,
  nativePlugins,
  nativeRelay,
  nativeShell,
  nativeStore
} from "./ipc.ts";
import { PluginHost } from "./plugins.ts";
import {
  buildAdminEditChannelEvent,
  buildAdminPutUserEvent,
  buildAdminRemoveUserEvent,
  buildChatMessageEvent,
  buildCreateChannelEvent,
  buildDeleteEvent,
  buildDmChannelEvent,
  canonicalDmId,
  buildDmMessageEvent,
  buildJoinChannelEvent,
  buildLeaveChannelEvent,
  buildMessageEditEvent,
  buildProfileEvent,
  buildReactionEvent,
  isSameOriginAsRelay,
  isValidSha256Hex,
  KIND_DM_CREATE,
  normalizeRelayUrl,
  nowSec,
  parseCommunityLink,
  relayWsToHttp
} from "./protocol/nostr.ts";
import {
  computeChannelUnread,
  createEmptyReadState,
  markChannelRead,
  markChannelUnread,
  mergeChannelStars,
  mergeReadState,
  setChannelStars,
  starredChannelIds
} from "./protocol/readState.ts";
import {
  applySidebarOrder,
  createEmptySidebarSortState,
  reorderIds
} from "./protocol/sidebarOrder.ts";
import { RelayManager } from "./relayClient.ts";
import type {
  AgentHarness,
  AppInfo,
  AppSettings,
  Channel,
  ChannelMember,
  ChatMessage,
  Community,
  IdentityInfo,
  MediaAttachment,
  MediaCacheUsage,
  MessageEdit,
  Nip11Info,
  NostrEvent,
  PluginRecord,
  PtySession,
  ReactionSummary,
  ReadStateData,
  RelayStatus,
  SidebarSortState,
  StarStore,
  UnsignedNostrEvent,
  UpdateInfo,
  UserProfile
} from "./types.ts";

export type ModalType =
  | null
  | "onboarding"
  | "add-community"
  | "create-channel"
  | "new-dm"
  | "quick-switcher"
  | "search"
  | "settings"
  | "lightbox";

export type SettingsTab =
  | "identity"
  | "appearance"
  | "notifications"
  | "plugins"
  | "agents"
  | "shortcuts"
  | "cache"
  | "updates";

export type DrawerType = null | "thread" | "details";

export interface ToastItem {
  id: number;
  message: string;
  kind: "info" | "success" | "error";
}

export interface LightboxItem {
  url: string;
  dataUrl?: string;
  filename: string;
  mimeType: string;
  size?: number;
  sha256?: string;
  relayHttpUrl: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "dark",
  accent: "amber",
  density: "comfortable",
  fontSize: 14,
  sidebarWidth: 256,
  sidebarCollapsed: false,
  notificationsEnabled: true,
  notificationsMentionsOnly: false,
  soundEnabled: true,
  dockBadgeEnabled: true,
  enterToSend: true
};

export interface AppState {
  ready: boolean;
  demoMode: boolean;
  identity: IdentityInfo | null;
  hasBuzzDesktopKey: boolean;
  communities: Community[];
  activeCommunityId: string | null;
  activeChannelId: string | null;
  relayStatus: Record<string, RelayStatus>;
  relayErrors: Record<string, string>;
  nip11: Record<string, Nip11Info>;
  channels: Record<string, Channel[]>;
  members: Record<string, ChannelMember[]>;
  profiles: Record<string, UserProfile>;
  messages: Record<string, ChatMessage[]>;
  reactions: Record<string, { emoji: string; pubkey: string; eventId: string }[]>;
  stars: Record<string, string[]>;
  starStore: Record<string, StarStore>;
  readState: Record<string, ReadStateData>;
  sidebarSort: Record<string, SidebarSortState>;
  drafts: Record<string, string>;
  settings: AppSettings;
  modal: ModalType;
  settingsTab: SettingsTab;
  drawer: DrawerType;
  activeThreadId: string | null;
  replyToMessageId: string | null;
  editingMessageId: string | null;
  pendingAttachments: MediaAttachment[];
  uploadingCount: number;
  fileDragging: boolean;
  mediaDataUrls: Record<string, string>;
  revealedExternalMedia: Record<string, boolean>;
  lightbox: LightboxItem | null;
  plugins: PluginRecord[];
  harnesses: AgentHarness[];
  ptySessions: PtySession[];
  activePtyId: string | null;
  mediaCache: MediaCacheUsage;
  appInfo: AppInfo;
  updateInfo: UpdateInfo | null;
  notificationPermission: "granted" | "denied" | "prompt";
  toasts: ToastItem[];
  composerPreview: boolean;
  searchQuery: string;
  switcherQuery: string;
  pendingDeepLink: string | null;
  workspaceMenuOpen: boolean;
}

type Listener = () => void;

export class HornetStore {
  state: AppState;
  private pendingEdits = new Map<string, MessageEdit[]>();
  private pendingDeletions = new Map<string, Set<string>>();
  private inFlightMedia = new Set<string>();
  private userSelectedChannel = new Set<string>();
  relay: RelayManager;
  pluginHost: PluginHost;
  private listeners = new Set<Listener>();
  private toastSeq = 1;
  private renderScheduled = false;
  private unsubs: (() => void)[] = [];
  private mediaQueryList: MediaQueryList | null = null;

  constructor() {
    this.state = {
      ready: false,
      demoMode: false,
      identity: null,
      hasBuzzDesktopKey: false,
      communities: [],
      activeCommunityId: null,
      activeChannelId: null,
      relayStatus: {},
      relayErrors: {},
      nip11: {},
      channels: {},
      members: {},
      profiles: {},
      messages: {},
      reactions: {},
      stars: {},
      starStore: {},
      readState: {},
      sidebarSort: {},
      drafts: {},
      settings: { ...DEFAULT_SETTINGS },
      modal: null,
      settingsTab: "identity",
      drawer: null,
      activeThreadId: null,
      replyToMessageId: null,
      editingMessageId: null,
      pendingAttachments: [],
      uploadingCount: 0,
      fileDragging: false,
      mediaDataUrls: {},
      revealedExternalMedia: {},
      lightbox: null,
      plugins: [],
      harnesses: [],
      ptySessions: [],
      activePtyId: null,
      mediaCache: { bytes: 0, files: 0, maxBytes: 256 * 1024 * 1024 },
      appInfo: {
        name: "Hornet",
        version: "0.2.2",
        bezelVersion: "0.7.12",
        clackVersion: "0.10.12",
        platform: "macos"
      },
      updateInfo: null,
      notificationPermission: "prompt",
      toasts: [],
      composerPreview: false,
      searchQuery: "",
      switcherQuery: "",
      pendingDeepLink: null,
      workspaceMenuOpen: false
    };

    this.pluginHost = new PluginHost({
      getState: () => ({
        activeCommunityId: this.state.activeCommunityId,
        activeChannelId: this.state.activeChannelId,
        pubkey: this.state.identity?.pubkey ?? null
      }),
      getReflect: (key: string) => {
        const commId = this.state.activeCommunityId;
        if (key === "sidebarRows") {
          if (!commId) return { starred: [], channels: [], dms: [] };
          const sections = this.getOrderedSections(commId);
          return {
            starred: sections.starred.map((c) => ({ id: c.id, name: c.name, isDm: c.isDm })),
            channels: sections.channels.map((c) => ({ id: c.id, name: c.name, isDm: c.isDm })),
            dms: sections.dms.map((c) => ({ id: c.id, name: c.name, isDm: c.isDm }))
          };
        }
        if (key === "activeCommunity") {
          const comm = this.getActiveCommunity();
          return comm ? { id: comm.id, name: comm.name, relayUrl: comm.relayUrl } : null;
        }
        if (key === "activeChannel") {
          const ch = this.getActiveChannel();
          return ch ? { id: ch.id, name: ch.name, isDm: ch.isDm } : null;
        }
        return undefined;
      },
      getRelaySnapshot: () => {
        const comm = this.getActiveCommunity();
        const commId = comm?.id ?? null;
        return {
          activeCommunityId: commId,
          relayUrl: comm?.relayUrl ?? null,
          status: commId ? (this.state.relayStatus[commId] ?? "disconnected") : "disconnected",
          channels: commId
            ? (this.state.channels[commId] ?? []).map((c) => ({
                id: c.id,
                name: c.name,
                isDm: c.isDm,
                isPrivate: c.isPrivate
              }))
            : [],
          stars: commId ? [...(this.state.stars[commId] ?? [])] : []
        };
      },
      notify: (msg) => this.toast(msg, "info")
    });

    this.relay = new RelayManager({
      onStatus: (communityId, status, err) => {
        this.state.relayStatus[communityId] = status;
        if (err) this.state.relayErrors[communityId] = err;
        else delete this.state.relayErrors[communityId];
        this.emit();
      },
      onNip11: (communityId, info) => {
        this.state.nip11[communityId] = info;
        const comm = this.state.communities.find((c) => c.id === communityId);
        if (comm && info.name && comm.name === comm.relayUrl.replace(/^wss?:\/\//, "")) {
          comm.name = info.name;
          comm.description = info.description ?? comm.description;
          comm.icon = info.icon ?? comm.icon;
          void this.persistCommunities();
        }
        this.emit();
      },
      onChannel: (communityId, channel) => {
        const myPk = this.state.identity?.pubkey?.toLowerCase();
        if (channel.isDm && channel.participants.length > 0) {
          const normalized = [
            ...new Set(
              channel.participants
                .map((p) => p.trim().toLowerCase())
                .filter((p) => isValidSha256Hex(p))
            )
          ].sort();
          if (channel.sourceKind === KIND_DM_CREATE) {
            if (normalized.length !== 2) return;
            if (myPk && !normalized.includes(myPk)) return;
            if (channel.id !== canonicalDmId(normalized)) return;
          }
          channel = { ...channel, participants: normalized };
        }
        const list = this.state.channels[communityId] ?? [];
        const idx = list.findIndex((c) => c.id === channel.id);
        if (idx >= 0) {
          const prev = list[idx];
          // Never allow a known non-DM group channel to be hijacked into a DM
          if (!prev.isDm && channel.isDm) return;
          const keepDm = Boolean(prev.isDm || prev.id.startsWith("dm-") || channel.isDm);
          // DM participants are strictly immutable once established; never let a forged event redirect encryption
          const keepParticipants = keepDm
            ? (prev.participants.length > 0 ? prev.participants : channel.participants)
            : [];
          list[idx] = {
            ...prev,
            ...channel,
            isDm: keepDm,
            isPrivate: keepDm ? true : channel.isPrivate,
            participants: keepParticipants,
            lastMessageAt: Math.max(prev.lastMessageAt, channel.lastMessageAt)
          };
        } else {
          list.push(channel);
        }
        this.state.channels[communityId] = list;
        // Subscribe to every discovered/joined channel so unread counts & notifications stay live
        this.relay.subscribeChannel(communityId, channel.id);
        if (communityId === this.state.activeCommunityId) {
          const incoming = list.find((c) => c.id === channel.id) ?? channel;
          if (!this.state.activeChannelId) {
            this.selectChannel(incoming.id, false);
          } else if (!this.userSelectedChannel.has(communityId)) {
            const cur = list.find((c) => c.id === this.state.activeChannelId);
            const isIncomingGeneral =
              !incoming.isDm &&
              (incoming.name.toLowerCase() === "general" || incoming.id.toLowerCase() === "general");
            const isCurGeneral =
              Boolean(cur) &&
              !cur!.isDm &&
              (cur!.name.toLowerCase() === "general" || cur!.id.toLowerCase() === "general");
            if ((cur?.isDm && !incoming.isDm) || (!isCurGeneral && isIncomingGeneral)) {
              this.selectChannel(incoming.id, false);
            }
          }
        }
        this.emit();
      },
      onMembers: (communityId, channelId, members) => {
        this.state.members[`${communityId}:${channelId}`] = members;
        const ch = (this.state.channels[communityId] ?? []).find((c) => c.id === channelId);
        if (ch && ch.isDm && ch.participants.length === 0 && members.length > 0) {
          const pks = [
            ...new Set(
              members
                .map((m) => m.pubkey.trim().toLowerCase())
                .filter((p) => isValidSha256Hex(p))
            )
          ].sort();
          if (pks.length > 0) {
            ch.participants = pks;
          }
        }
        this.emit();
      },
      onProfile: (profile) => {
        const key = profile.pubkey.toLowerCase();
        const existing = this.state.profiles[key] ?? this.state.profiles[profile.pubkey];
        if (!existing || (profile.updatedAt ?? 0) >= (existing.updatedAt ?? 0)) {
          const merged = { ...existing, ...profile, pubkey: key };
          this.state.profiles[key] = merged;
          if (profile.pubkey !== key) {
            this.state.profiles[profile.pubkey] = merged;
          }
          this.emit();
        }
      },
      onMessage: (communityId, msg) => {
        this.ingestMessage(communityId, msg, true);
      },
      onMessageEdit: (communityId, edit) => {
        this.applyIncomingEdit(communityId, edit);
      },
      onReaction: (_communityId, _channelId, targetEventId, emoji, pubkey, eventId) => {
        const arr = this.state.reactions[targetEventId] ?? [];
        if (!arr.some((r) => r.eventId === eventId)) {
          arr.push({ emoji, pubkey, eventId });
          this.state.reactions[targetEventId] = arr;
          this.emit();
        }
      },
      onDeletion: (communityId, eventIds, deletionPubkey) => {
        this.applyIncomingDeletion(communityId, eventIds, deletionPubkey);
      },
      onMembershipChange: (communityId, channelId, action, pubkeys) => {
        const myPk = this.state.identity?.pubkey;
        if (action === "removed" && myPk && (pubkeys.length === 0 || pubkeys.includes(myPk))) {
          this.state.channels[communityId] = (this.state.channels[communityId] ?? []).filter(
            (c) => c.id !== channelId
          );
          if (this.state.activeCommunityId === communityId && this.state.activeChannelId === channelId) {
            this.state.activeChannelId = this.state.channels[communityId]?.[0]?.id ?? null;
          }
          this.emit();
        } else if (action === "added") {
          this.relay.subscribeChannel(communityId, channelId);
        }
      },
      onReadState: (communityId, contexts) => {
        const current = this.state.readState[communityId] ?? createEmptyReadState();
        this.state.readState[communityId] = mergeReadState(current, { read: contexts });
        if (hasNativeBridge()) {
          void nativeStore.mergeSeen(communityId, contexts).catch(() => {});
        }
        this.syncDockBadge();
        this.emit();
      },
      onStars: (communityId, remoteStarStore) => {
        const merged = mergeChannelStars(this.state.starStore[communityId] ?? {}, remoteStarStore);
        this.state.starStore[communityId] = merged;
        this.state.stars[communityId] = starredChannelIds(merged);
        this.emit();
      },
      onSidebarSort: (communityId, sort) => {
        const prev = this.state.sidebarSort[communityId];
        if (!prev || sort.updatedAt >= prev.updatedAt) {
          this.state.sidebarSort[communityId] = sort;
          this.emit();
        }
      },
      onClosed: (_communityId, subId, reason) => {
        if (reason && !/auth-required/i.test(reason)) {
          this.toast(`Subscription ${subId} closed: ${reason}`, "info");
        }
      },
      isDmChannel: (communityId, channelId) => {
        const list = this.state.channels[communityId] ?? [];
        return list.some((c) => c.id === channelId && c.isDm);
      },
      getJoinedChannels: (communityId) => {
        return (this.state.channels[communityId] ?? []).map((c) => c.id);
      }
    });
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(): void {
    if (this.renderScheduled) return;
    this.renderScheduled = true;
    queueMicrotask(() => {
      this.renderScheduled = false;
      this.pluginHost.notifyStateChange();
      for (const fn of this.listeners) fn();
    });
  }

  toast(message: string, kind: "info" | "success" | "error" = "info"): void {
    const id = this.toastSeq++;
    this.state.toasts = [...this.state.toasts.slice(-3), { id, message, kind }];
    this.emit();
    setTimeout(() => {
      this.state.toasts = this.state.toasts.filter((t) => t.id !== id);
      this.emit();
    }, 3600);
  }

  private async publishOrToast(
    communityId: string,
    unsigned: UnsignedNostrEvent,
    actionLabel: string
  ): Promise<{ ok: boolean; signed: NostrEvent | null }> {
    try {
      const signed = await this.relay.publish(communityId, unsigned);
      return { ok: true, signed };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.toast(`Failed to ${actionLabel}: ${msg}`, "error");
      return { ok: false, signed: null };
    }
  }

  applyAppearance(): void {
    if (typeof document === "undefined") return;
    const { theme, accent, density, fontSize } = this.state.settings;
    let resolvedTheme: "dark" | "light" = "dark";
    if (theme === "system") {
      const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
      resolvedTheme = dark ? "dark" : "light";
    } else {
      resolvedTheme = theme;
    }
    const root = document.documentElement;
    root.dataset.theme = resolvedTheme;
    root.dataset.accent = accent;
    root.dataset.density = density;
    root.style.setProperty("--font-size-base", `${fontSize}px`);
  }

  async init(): Promise<void> {
    if (typeof window !== "undefined" && window.matchMedia) {
      this.mediaQueryList = window.matchMedia("(prefers-color-scheme: dark)");
      this.mediaQueryList.addEventListener("change", () => {
        if (this.state.settings.theme === "system") this.applyAppearance();
      });
    }

    const params = typeof window !== "undefined" && window.location ? new URLSearchParams(window.location.search) : null;
    if (params?.get("demo") === "1") {
      this.enableDemoMode();
      return;
    }

    if (!hasNativeBridge()) {
      this.applyAppearance();
      this.state.ready = true;
      this.state.modal = "onboarding";
      this.emit();
      return;
    }

    // Bind native shell & agent events
    this.unsubs.push(
      nativeShell.onDeepLink(({ url }) => this.handleDeepLink(url)),
      nativeShell.onDragEnter(() => {
        if (!this.state.fileDragging) {
          this.state.fileDragging = true;
          this.emit();
        }
      }),
      nativeShell.onDragLeave(() => {
        if (this.state.fileDragging) {
          this.state.fileDragging = false;
          this.emit();
        }
      }),
      nativeShell.onFileDrop(({ paths }) => {
        this.state.fileDragging = false;
        this.emit();
        if (Array.isArray(paths) && paths.length > 0) {
          void this.uploadDroppedPaths(paths);
        }
      }),
      nativeShell.onNotificationClick(({ communityId, channelId }) => {
        if (communityId) this.selectCommunity(communityId);
        if (channelId) this.selectChannel(channelId);
      }),
      nativeAgents.onData(({ id, data }) => {
        const session = this.state.ptySessions.find((s) => s.id === id);
        if (session) {
          session.output = (session.output + data).slice(-64000);
          this.emit();
        }
      }),
      nativeAgents.onExit(({ id, code }) => {
        const session = this.state.ptySessions.find((s) => s.id === id);
        if (session) {
          session.running = false;
          session.exitCode = code;
          session.output += `\n[Process exited with code ${code}]\n`;
          this.emit();
        }
      })
    );

    try {
      const [idRes, persisted, appInfo, permRes] = await Promise.all([
        nativeIdentity.restore().catch(() => ({ pubkey: null, npub: null, hasBuzzDesktopKey: false })),
        nativeStore.load().catch(() => null),
        nativeShell.appInfo().catch(() => this.state.appInfo),
        nativeShell.notificationPermission(false).catch(() => ({ state: "prompt" as const }))
      ]);

      this.state.appInfo = appInfo;
      this.state.notificationPermission = permRes.state;
      this.state.hasBuzzDesktopKey = Boolean(idRes.hasBuzzDesktopKey);

      if (persisted) {
        this.state.settings = { ...DEFAULT_SETTINGS, ...persisted.settings };
        this.state.drafts = persisted.drafts ?? {};
        this.state.communities = persisted.communities ?? [];
        this.state.activeCommunityId =
          persisted.activeCommunityId ?? this.state.communities[0]?.id ?? null;

        // Load seen state per community (seen[communityId]) rather than flattening
        if (persisted.seen && typeof persisted.seen === "object") {
          for (const [k, val] of Object.entries(persisted.seen)) {
            if (val && typeof val === "object" && !Array.isArray(val)) {
              const entries: Record<string, number> = {};
              for (const [chId, ts] of Object.entries(val as Record<string, unknown>)) {
                if (typeof ts === "number" && Number.isFinite(ts) && ts >= 0) {
                  entries[chId] = Math.floor(ts);
                }
              }
              this.state.readState[k] = mergeReadState(
                this.state.readState[k] ?? createEmptyReadState(),
                { read: entries }
              );
            } else if (
              typeof val === "number" &&
              Number.isFinite(val) &&
              val >= 0 &&
              this.state.activeCommunityId
            ) {
              const cid = this.state.activeCommunityId;
              this.state.readState[cid] = mergeReadState(
                this.state.readState[cid] ?? createEmptyReadState(),
                { read: { [k]: Math.floor(val) } }
              );
            }
          }
        }
      }

      this.applyAppearance();

      if (idRes.pubkey && idRes.npub) {
        this.state.identity = {
          pubkey: idRes.pubkey,
          npub: idRes.npub,
          hasBuzzDesktopKey: idRes.hasBuzzDesktopKey
        };
        this.relay.setMyPubkey(idRes.pubkey);
      } else {
        this.state.modal = "onboarding";
      }

      this.state.plugins = await this.pluginHost.refresh();
      this.state.ready = true;
      this.emit();

      // Connect configured communities only once an identity is available
      if (this.state.identity) {
        for (const comm of this.state.communities) {
          void this.relay.connect(comm);
        }
      }

      // Check queued deep links
      const dl = await nativeShell.takeDeepLinks().catch(() => ({ urls: [] }));
      for (const url of dl.urls) this.handleDeepLink(url);
    } catch (err) {
      this.state.ready = true;
      this.toast(`Startup error: ${String(err)}`, "error");
      this.emit();
    }
  }

  enableDemoMode(): void {
    const demo = createDemoBundle();
    this.state.demoMode = true;
    this.relay.setDemoMode(true);
    this.state.ready = true;
    this.state.identity = demo.identity;
    this.state.hasBuzzDesktopKey = true;
    this.state.communities = demo.communities;
    this.state.activeCommunityId = demo.communities[0].id;
    this.state.activeChannelId = "engineering";
    this.state.nip11 = demo.nip11;
    this.state.channels = demo.channels;
    this.state.members = demo.members;
    this.state.profiles = demo.profiles;
    this.state.messages = demo.messages;
    this.state.reactions = demo.reactions;
    this.state.stars = demo.stars;
    const nowMs = Date.now();
    this.state.starStore = {};
    for (const [cid, ids] of Object.entries(demo.stars)) {
      this.state.starStore[cid] = setChannelStars({}, ids, true, nowMs);
    }
    this.state.readState = demo.readState;
    this.state.sidebarSort = demo.sidebarSort;
    this.state.plugins = demo.plugins;
    this.state.harnesses = demo.harnesses;
    this.state.mediaCache = { bytes: 14_280_000, files: 38, maxBytes: 256 * 1024 * 1024 };
    for (const c of demo.communities) {
      this.state.relayStatus[c.id] = "connected";
    }
    this.state.modal = null;
    this.applyAppearance();
    this.emit();
  }

  /* ==================== Identity Actions ==================== */

  async reconnectCommunity(communityId: string): Promise<void> {
    const comm = this.state.communities.find((c) => c.id === communityId);
    if (!comm) return;
    this.state.workspaceMenuOpen = false;
    delete this.state.relayErrors[communityId];
    this.state.relayStatus[communityId] = "connecting";
    this.emit();
    if (this.state.demoMode && !hasNativeBridge()) {
      this.state.relayStatus[communityId] = "connected";
      this.emit();
      return;
    }
    await this.relay.reconnect(comm);
  }

  private async reconnectAllCommunities(skipIds?: Set<string>): Promise<void> {
    const targets = this.state.communities.filter((c) => !skipIds?.has(c.id));
    await Promise.allSettled(targets.map((comm) => this.relay.reconnect(comm)));
  }

  async createIdentity(): Promise<void> {
    if (!hasNativeBridge()) {
      this.enableDemoMode();
      this.toast("Created demo identity", "success");
      return;
    }
    const res = await nativeIdentity.create();
    this.state.identity = { pubkey: res.pubkey, npub: res.npub };
    this.relay.setMyPubkey(res.pubkey);
    await this.reconnectAllCommunities();
    this.state.modal = this.state.communities.length === 0 ? "add-community" : null;
    this.toast("New Nostr identity created", "success");
    this.emit();
  }

  async importIdentity(secret: string): Promise<void> {
    if (!secret.trim()) throw new Error("Enter an nsec or 64-char hex key");
    if (!hasNativeBridge()) {
      this.enableDemoMode();
      this.toast("Imported demo identity", "success");
      return;
    }
    const res = await nativeIdentity.import(secret.trim());
    this.state.identity = { pubkey: res.pubkey, npub: res.npub };
    this.relay.setMyPubkey(res.pubkey);
    await this.reconnectAllCommunities();
    this.state.modal = this.state.communities.length === 0 ? "add-community" : null;
    this.toast("Identity imported to Keychain", "success");
    this.emit();
  }

  async importFromBuzzDesktop(): Promise<void> {
    if (!hasNativeBridge()) {
      this.enableDemoMode();
      this.toast("Imported demo profile from Buzz Desktop", "success");
      return;
    }
    const res = await nativeIdentity.importBuzzDesktop();
    const pkKey = res.pubkey.toLowerCase();
    this.state.identity = { pubkey: res.pubkey, npub: res.npub, hasBuzzDesktopKey: true };
    this.relay.setMyPubkey(res.pubkey);

    if (res.importedProfile && typeof res.importedProfile === "object") {
      const existing = this.state.profiles[pkKey] ?? this.state.profiles[res.pubkey];
      const merged: UserProfile = {
        ...existing,
        pubkey: pkKey,
        ...(res.importedProfile.name ? { name: res.importedProfile.name } : {}),
        ...(res.importedProfile.display_name
          ? { display_name: res.importedProfile.display_name }
          : res.importedProfile.name && !existing?.display_name
            ? { display_name: res.importedProfile.name }
            : {}),
        ...(res.importedProfile.picture ? { picture: res.importedProfile.picture } : {}),
        ...(res.importedProfile.about ? { about: res.importedProfile.about } : {})
      };
      this.state.profiles[pkKey] = merged;
      if (res.pubkey !== pkKey) {
        this.state.profiles[res.pubkey] = merged;
      }
    }

    const legacyCommunities = Array.isArray(res.legacyCommunities) ? res.legacyCommunities : [];
    const importedIdentityPlugins = Array.isArray(res.importedPlugins) ? res.importedPlugins : [];

    const existingByUrl = new Map<string, Community>();
    for (const c of this.state.communities) {
      existingByUrl.set(normalizeRelayUrl(c.relayUrl).toLowerCase(), c);
    }

    const newlyAddedIds = new Set<string>();
    let addedCommunities = 0;
    let updatedExistingName = false;
    for (const entry of legacyCommunities) {
      const rawUrl = typeof entry === "string" ? entry : entry?.url;
      const customName = typeof entry === "string" ? undefined : entry?.name;
      if (typeof rawUrl !== "string" || !rawUrl.trim()) continue;
      const normUrl = normalizeRelayUrl(rawUrl).toLowerCase();
      const existing = existingByUrl.get(normUrl);
      if (existing) {
        const hostOnly = existing.relayUrl.replace(/^wss?:\/\//, "").split("/")[0];
        if (customName?.trim() && existing.name === hostOnly) {
          existing.name = customName.trim();
          updatedExistingName = true;
        }
        continue;
      }
      try {
        const added = await this.addCommunity(rawUrl, customName);
        existingByUrl.set(normalizeRelayUrl(added.relayUrl).toLowerCase(), added);
        newlyAddedIds.add(added.id);
        addedCommunities++;
      } catch {
        // Continue importing remaining communities
      }
    }

    if (updatedExistingName) {
      await this.persistCommunities();
    }

    if (typeof res.selectedCommunity === "string" && res.selectedCommunity.trim()) {
      const target = existingByUrl.get(normalizeRelayUrl(res.selectedCommunity).toLowerCase());
      if (target) {
        this.state.activeCommunityId = target.id;
        await this.persistCommunities();
      }
    }

    // Reconnect any pre-existing configured communities with the newly imported identity
    await this.reconnectAllCommunities(newlyAddedIds);

    const pluginImport = await nativePlugins
      .importFromBuzz()
      .catch(() => ({ imported: [] as PluginRecord[] }));
    const importedPluginIds = new Set<string>([
      ...importedIdentityPlugins,
      ...(Array.isArray(pluginImport.imported) ? pluginImport.imported.map((p: unknown) => typeof p === "string" ? p : (p as PluginRecord)?.id).filter((v): v is string => Boolean(v)) : [])
    ]);

    this.state.plugins = await this.pluginHost.refresh();
    this.state.modal = this.state.communities.length === 0 ? "add-community" : null;
    this.toast(
      `Imported Buzz identity (${addedCommunities} communities, ${importedPluginIds.size} plugins)`,
      "success"
    );
    this.emit();
  }

  async signOut(): Promise<void> {
    if (hasNativeBridge()) {
      await nativeIdentity.signOut().catch(() => {});
    }
    for (const c of this.state.communities) {
      await this.relay.disconnect(c.id);
    }
    this.state.identity = null;
    this.state.demoMode = false;
    this.relay.setDemoMode(false);
    this.relay.setMyPubkey(null);
    this.state.modal = "onboarding";
    this.emit();
  }

  async updateProfile(profile: Omit<UserProfile, "pubkey" | "updatedAt">): Promise<void> {
    if (!this.state.identity) return;
    const pk = this.state.identity.pubkey;
    this.state.profiles[pk] = {
      ...this.state.profiles[pk],
      ...profile,
      pubkey: pk,
      updatedAt: nowSec()
    };
    const event = buildProfileEvent(profile);
    let anyFailed = false;
    for (const comm of this.state.communities) {
      const res = await this.publishOrToast(comm.id, event, `publish profile to ${comm.name}`);
      if (!res.ok) anyFailed = true;
    }
    if (!anyFailed) this.toast("Profile published", "success");
    this.emit();
  }

  /* ==================== Communities & Channels ==================== */

  handleDeepLink(rawUrl: string): void {
    const parsed = parseCommunityLink(rawUrl);
    if (parsed.relayUrl) {
      const existing = this.state.communities.find(
        (c) => normalizeRelayUrl(c.relayUrl) === normalizeRelayUrl(parsed.relayUrl!)
      );
      if (existing) {
        this.selectCommunity(existing.id);
        if (parsed.channelId) this.selectChannel(parsed.channelId);
        return;
      }
      this.state.pendingDeepLink = rawUrl;
      this.state.modal = "add-community";
      this.emit();
    } else if (parsed.channelId && this.state.activeCommunityId) {
      this.selectChannel(parsed.channelId);
    }
  }

  async addCommunity(rawInput: string, customName?: string): Promise<Community> {
    const parsed = parseCommunityLink(rawInput);
    const relayUrl = parsed.relayUrl ?? normalizeRelayUrl(rawInput);
    const httpUrl = relayWsToHttp(relayUrl);
    const id = `comm-${relayUrl.replace(/[^a-z0-9]/gi, "").slice(0, 16)}-${Date.now().toString(36)}`;
    const fallbackName = relayUrl.replace(/^wss?:\/\//, "").split("/")[0];

    let nip11: Nip11Info | null = null;
    if (hasNativeBridge()) {
      nip11 = await nativeRelay.nip11(relayUrl).catch(() => null);
    }

    const community: Community = {
      id,
      name: customName?.trim() || nip11?.name || fallbackName,
      relayUrl,
      httpUrl,
      icon: nip11?.icon,
      description: nip11?.description,
      inviteCode: parsed.inviteCode ?? undefined,
      addedAt: nowSec()
    };

    this.state.communities = [...this.state.communities, community];
    if (nip11) this.state.nip11[id] = nip11;
    this.state.activeCommunityId = id;
    this.state.activeChannelId = null;
    this.state.channels[id] = this.state.channels[id] ?? [];

    await this.persistCommunities();
    if (this.state.demoMode && !hasNativeBridge()) {
      this.state.relayStatus[id] = "connected";
      this.state.channels[id] = [
        {
          id: "general",
          communityId: id,
          name: "general",
          about: `Welcome to ${community.name}`,
          isPrivate: false,
          isClosed: false,
          isDm: false,
          participants: [],
          createdAt: nowSec(),
          lastMessageAt: nowSec()
        }
      ];
      this.state.activeChannelId = "general";
    } else {
      await this.relay.connect(community);
      if (parsed.channelId) {
        await this.joinChannel(parsed.channelId, parsed.inviteCode ?? undefined);
      }
    }

    this.state.modal = null;
    this.state.pendingDeepLink = null;
    this.toast(`Connected to ${community.name}`, "success");
    this.emit();
    return community;
  }

  async removeCommunity(communityId: string): Promise<void> {
    await this.relay.disconnect(communityId);
    this.state.communities = this.state.communities.filter((c) => c.id !== communityId);
    if (this.state.activeCommunityId === communityId) {
      this.state.activeCommunityId = this.state.communities[0]?.id ?? null;
      const nextCh = this.getActiveChannels()[0];
      this.state.activeChannelId = nextCh?.id ?? null;
    }
    await this.persistCommunities();
    this.syncDockBadge();
    this.emit();
  }

  private async persistCommunities(): Promise<void> {
    if (!hasNativeBridge()) return;
    await nativeStore
      .saveCommunities(this.state.communities, this.state.activeCommunityId)
      .catch(() => {});
  }

  selectCommunity(communityId: string): void {
    this.state.workspaceMenuOpen = false;
    if (this.state.activeCommunityId === communityId) {
      this.emit();
      return;
    }
    this.state.activeCommunityId = communityId;
    this.state.drawer = null;
    this.state.activeThreadId = null;
    this.state.replyToMessageId = null;
    this.state.editingMessageId = null;
    const sections = this.getOrderedSections(communityId);
    const nonDmAll = [...sections.starred, ...sections.channels].filter((c) => !c.isDm);
    const general = nonDmAll.find(
      (c) => c.name.toLowerCase() === "general" || c.id.toLowerCase() === "general"
    );
    const first = general ?? nonDmAll[0] ?? sections.starred[0] ?? sections.dms[0] ?? null;
    this.state.activeChannelId = first?.id ?? null;
    if (first) {
      this.relay.subscribeChannel(communityId, first.id);
      this.markRead(communityId, first.id);
    }
    void this.persistCommunities();
    this.emit();
  }

  selectChannel(channelId: string, userInitiated = true): void {
    const communityId = this.state.activeCommunityId;
    if (!communityId) return;
    if (userInitiated) {
      this.userSelectedChannel.add(communityId);
    }
    this.state.workspaceMenuOpen = false;
    this.state.activeChannelId = channelId;
    this.state.drawer = null;
    this.state.activeThreadId = null;
    this.state.replyToMessageId = null;
    this.state.editingMessageId = null;
    this.relay.subscribeChannel(communityId, channelId);
    this.markRead(communityId, channelId);
    this.emit();
  }

  async createChannel(opts: {
    name: string;
    about: string;
    isPrivate: boolean;
    isClosed: boolean;
  }): Promise<void> {
    const communityId = this.state.activeCommunityId;
    if (!communityId) return;
    const slug =
      opts.name
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, "-")
        .replace(/^-+|-+$/g, "") || `ch-${Date.now().toString(36)}`;

    const channel: Channel = {
      id: slug,
      communityId,
      name: opts.name.trim() || slug,
      about: opts.about.trim(),
      isPrivate: opts.isPrivate,
      isClosed: opts.isClosed,
      isDm: false,
      participants: [],
      createdAt: nowSec(),
      lastMessageAt: nowSec()
    };

    const res = await this.publishOrToast(
      communityId,
      buildCreateChannelEvent({
        channelId: slug,
        name: channel.name,
        about: channel.about,
        isPrivate: channel.isPrivate,
        isClosed: channel.isClosed
      }),
      `create #${channel.name}`
    );
    if (!res.ok) return;

    const list = this.state.channels[communityId] ?? [];
    if (!list.some((c) => c.id === slug)) {
      this.state.channels[communityId] = [...list, channel];
    }

    this.state.modal = null;
    this.selectChannel(slug);
    this.toast(`Created #${channel.name}`, "success");
  }

  async joinChannel(channelId: string, inviteCode?: string): Promise<void> {
    const communityId = this.state.activeCommunityId;
    if (!communityId) return;
    const res = await this.publishOrToast(
      communityId,
      buildJoinChannelEvent(channelId, inviteCode),
      `join #${channelId}`
    );
    if (!res.ok) return;
    this.relay.subscribeChannel(communityId, channelId);
    this.selectChannel(channelId);
  }

  async leaveChannel(channelId: string): Promise<void> {
    const communityId = this.state.activeCommunityId;
    if (!communityId) return;
    const res = await this.publishOrToast(
      communityId,
      buildLeaveChannelEvent(channelId),
      `leave #${channelId}`
    );
    if (!res.ok) return;
    this.relay.unregisterJoinedChannel(communityId, channelId);
    this.state.channels[communityId] = (this.state.channels[communityId] ?? []).filter(
      (c) => c.id !== channelId
    );
    if (this.state.activeChannelId === channelId) {
      this.state.activeChannelId = this.state.channels[communityId]?.[0]?.id ?? null;
    }
    this.state.drawer = null;
    this.toast("Left channel", "info");
    this.emit();
  }

  async editChannel(opts: {
    channelId: string;
    name: string;
    about: string;
    isPrivate: boolean;
    isClosed: boolean;
  }): Promise<void> {
    const communityId = this.state.activeCommunityId;
    if (!communityId) return;
    const res = await this.publishOrToast(
      communityId,
      buildAdminEditChannelEvent(opts),
      "update channel metadata"
    );
    if (!res.ok) return;
    const ch = (this.state.channels[communityId] ?? []).find((c) => c.id === opts.channelId);
    if (ch) {
      ch.name = opts.name.trim() || ch.name;
      ch.about = opts.about.trim();
      ch.isPrivate = opts.isPrivate;
      ch.isClosed = opts.isClosed;
    }
    this.toast("Channel metadata updated", "success");
    this.emit();
  }

  async inviteMember(channelId: string, pubkey: string, role = "member"): Promise<void> {
    const communityId = this.state.activeCommunityId;
    if (!communityId || !pubkey.trim()) return;
    const clean = pubkey.trim();
    const res = await this.publishOrToast(
      communityId,
      buildAdminPutUserEvent(channelId, clean, role),
      "invite member"
    );
    if (!res.ok) return;
    const key = `${communityId}:${channelId}`;
    const list = this.state.members[key] ?? [];
    if (!list.some((m) => m.pubkey === clean)) {
      this.state.members[key] = [...list, { pubkey: clean, roles: [role] }];
    }
    this.toast("Member invited", "success");
    this.emit();
  }

  async removeMember(channelId: string, pubkey: string): Promise<void> {
    const communityId = this.state.activeCommunityId;
    if (!communityId) return;
    const res = await this.publishOrToast(
      communityId,
      buildAdminRemoveUserEvent(channelId, pubkey),
      "remove member"
    );
    if (!res.ok) return;
    const key = `${communityId}:${channelId}`;
    this.state.members[key] = (this.state.members[key] ?? []).filter((m) => m.pubkey !== pubkey);
    this.toast("Member removed", "info");
    this.emit();
  }

  async startDm(peerPubkey: string): Promise<void> {
    const communityId = this.state.activeCommunityId;
    const myPk = this.state.identity?.pubkey;
    if (!communityId || !myPk || !peerPubkey.trim()) return;
    const peer = peerPubkey.trim();
    const participants = [myPk, peer].sort();
    const dmId = canonicalDmId(participants);
    const existing = (this.state.channels[communityId] ?? []).find((c) => c.id === dmId);
    if (!existing) {
      const res = await this.publishOrToast(
        communityId,
        buildDmChannelEvent(dmId, participants),
        "start direct message"
      );
      if (!res.ok) return;
      const profile = this.state.profiles[peer];
      const dm: Channel = {
        id: dmId,
        communityId,
        name: profile?.display_name ?? profile?.name ?? `${peer.slice(0, 10)}...`,
        about: "Encrypted Direct Message",
        isPrivate: true,
        isClosed: true,
        isDm: true,
        participants,
        createdAt: nowSec(),
        lastMessageAt: nowSec()
      };
      this.state.channels[communityId] = [...(this.state.channels[communityId] ?? []), dm];
    }
    this.state.modal = null;
    this.selectChannel(dmId);
  }

  /* ==================== Messages, Threads, Reactions, Media ==================== */

  applyIncomingEdit(communityId: string, edit: MessageEdit): boolean {
    const candidateKeys = edit.channelId
      ? [`${communityId}:${edit.channelId}`]
      : Object.keys(this.state.messages).filter((k) => k.startsWith(`${communityId}:`));

    for (const key of candidateKeys) {
      const list = this.state.messages[key];
      if (!list) continue;
      const target = list.find((m) => m.id === edit.originalId);
      if (!target) continue;
      // Enforce strict authorship: only the original author can edit their message
      if (target.pubkey !== edit.pubkey) return false;
      if ((target.editedAt ?? 0) > edit.createdAt) return false;
      target.content = edit.content;
      target.edited = true;
      target.editedAt = edit.createdAt;
      this.emit();
      return true;
    }
    const pKey = `${communityId}:${edit.originalId}`;
    const queued = this.pendingEdits.get(pKey) ?? [];
    if (!queued.some((q) => q.id === edit.id)) {
      queued.push(edit);
      this.pendingEdits.set(pKey, queued);
    }
    return false;
  }

  applyIncomingDeletion(communityId: string, eventIds: string[], deletionPubkey: string): boolean {
    const idSet = new Set(eventIds);
    let anyChanged = false;

    for (const [key, list] of Object.entries(this.state.messages)) {
      if (!key.startsWith(`${communityId}:`)) continue;
      for (const m of list) {
        // Enforce strict authorship on kind 5 deletions
        if (idSet.has(m.id) && m.pubkey === deletionPubkey) {
          m.deleted = true;
          anyChanged = true;
        }
      }
    }

    for (const [targetId, reacts] of Object.entries(this.state.reactions)) {
      const filtered = reacts.filter((r) => !(idSet.has(r.eventId) && r.pubkey === deletionPubkey));
      if (filtered.length !== reacts.length) {
        this.state.reactions[targetId] = filtered;
        anyChanged = true;
      }
    }

    for (const eid of eventIds) {
      const dKey = `${communityId}:${eid}`;
      const set = this.pendingDeletions.get(dKey) ?? new Set<string>();
      set.add(deletionPubkey);
      this.pendingDeletions.set(dKey, set);
    }
    if (anyChanged) this.emit();
    return anyChanged;
  }

  private ingestMessage(communityId: string, msg: ChatMessage, notifyIfNew: boolean): void {
    const key = `${communityId}:${msg.channelId}`;
    const list = this.state.messages[key] ?? [];
    if (list.some((m) => m.id === msg.id)) return;
    const dKey = `${communityId}:${msg.id}`;
    const pendDel = this.pendingDeletions.get(dKey);
    if (pendDel && pendDel.has(msg.pubkey)) {
      msg = { ...msg, deleted: true };
    }
    const pendEdits = this.pendingEdits.get(dKey);
    if (pendEdits && pendEdits.length > 0) {
      const valid = pendEdits.filter((e) => e.pubkey === msg.pubkey).sort((a, b) => a.createdAt - b.createdAt);
      const latest = valid[valid.length - 1];
      if (latest && latest.createdAt >= (msg.editedAt ?? 0)) {
        msg = { ...msg, content: latest.content, edited: true, editedAt: latest.createdAt };
      }
      this.pendingEdits.delete(dKey);
    }
    list.push(msg);
    list.sort((a, b) => a.createdAt - b.createdAt);
    this.state.messages[key] = list;

    const ch = (this.state.channels[communityId] ?? []).find((c) => c.id === msg.channelId);
    if (ch && msg.createdAt >= ch.lastMessageAt) {
      ch.lastMessageAt = msg.createdAt;
      ch.lastMessagePreview = msg.content.slice(0, 80);
    }

    const isViewing =
      communityId === this.state.activeCommunityId && msg.channelId === this.state.activeChannelId;
    if (isViewing) {
      this.markRead(communityId, msg.channelId, msg.createdAt);
    } else if (notifyIfNew && msg.pubkey !== this.state.identity?.pubkey) {
      this.maybeNotify(communityId, msg);
    }
    this.syncDockBadge();
    this.emit();
  }

  private maybeNotify(communityId: string, msg: ChatMessage): void {
    if (!this.state.settings.notificationsEnabled || !hasNativeBridge()) return;
    const myPk = this.state.identity?.pubkey;
    const isMention = Boolean(myPk && msg.mentions.includes(myPk));
    if (this.state.settings.notificationsMentionsOnly && !isMention) return;
    const sender = this.getDisplayName(msg.pubkey);
    const ch = (this.state.channels[communityId] ?? []).find((c) => c.id === msg.channelId);
    const title = ch?.isDm ? sender : `${sender} in #${ch?.name ?? msg.channelId}`;
    void nativeShell.notify(title, msg.content.slice(0, 140), communityId, msg.channelId).catch(() => {});
  }

  async sendMessage(
    content: string,
    opts?: { rootId?: string; replyToId?: string; attachments?: MediaAttachment[] }
  ): Promise<void> {
    const communityId = this.state.activeCommunityId;
    const channelId = this.state.activeChannelId;
    const myPk = this.state.identity?.pubkey;
    if (!communityId || !channelId || !myPk) return;

    const trimmed = content.trim();
    const attachments = opts?.attachments ?? this.state.pendingAttachments;
    if (!trimmed && attachments.length === 0) return;

    // Handle plugin slash commands
    if (trimmed.startsWith("/")) {
      const [cmdRaw, ...rest] = trimmed.slice(1).split(/\s+/);
      const cmd = this.pluginHost.getSlashCommands().find((c) => c.name === cmdRaw.toLowerCase());
      if (cmd) {
        cmd.handler(rest.join(" "));
        this.setDraft(this.draftKey(communityId, channelId), "");
        return;
      }
    }

    const ch = this.getActiveChannel();
    if (!ch) {
      this.toast("Message not sent: unknown channel", "error");
      return;
    }

    // Handle editing an existing message via upstream Buzz kind 40003
    if (this.state.editingMessageId && !opts?.rootId) {
      const key = `${communityId}:${channelId}`;
      const existing = (this.state.messages[key] ?? []).find(
        (m) => m.id === this.state.editingMessageId
      );
      if (!existing) {
        this.state.editingMessageId = null;
        this.emit();
        return;
      }
      if (existing.pubkey !== myPk) {
        this.toast("You can only edit your own messages", "error");
        this.state.editingMessageId = null;
        this.emit();
        return;
      }

      let wireEditContent = trimmed;
      if ((ch?.isDm || ch?.id.startsWith("dm-")) && hasNativeBridge()) {
        const peer = ch.participants.find((p) => p !== myPk) ?? "";
        if (!peer) {
          this.toast("Encryption failed — edit not sent: missing DM recipient", "error");
          return;
        }
        try {
          const enc = await nativeIdentity.nip44Encrypt(trimmed, peer);
          if (!enc?.ciphertext) throw new Error("Empty ciphertext");
          wireEditContent = enc.ciphertext;
        } catch (err) {
          this.toast(`Encryption failed — edit not sent: ${String(err)}`, "error");
          return;
        }
      }

      const editUnsigned = buildMessageEditEvent({
        channelId,
        originalId: existing.id,
        content: wireEditContent
      });
      const res = await this.publishOrToast(communityId, editUnsigned, "edit message");
      if (!res.ok) return;

      existing.content = trimmed;
      existing.edited = true;
      existing.editedAt = res.signed?.created_at ?? nowSec();
      this.state.editingMessageId = null;
      this.setDraft(this.draftKey(communityId, channelId), "");
      this.emit();
      return;
    }

    // Resolve @mentions to pubkeys
    const mentions: string[] = [];
    const mentionMatches = trimmed.matchAll(/@([a-zA-Z0-9._-]{2,48})/g);
    for (const m of mentionMatches) {
      const handle = m[1].toLowerCase();
      for (const p of Object.values(this.state.profiles)) {
        if (
          p.name?.toLowerCase() === handle ||
          p.display_name?.toLowerCase().replace(/\s+/g, "") === handle
        ) {
          mentions.push(p.pubkey);
        }
      }
    }

    const comm = this.getActiveCommunity();
    const rootId = opts?.rootId;
    const replyToId =
      opts?.replyToId ?? (rootId ? undefined : this.state.replyToMessageId ?? undefined);

    let eventId = `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    let createdAt = nowSec();
    let tags: string[][] = [["h", channelId]];

    if (ch.isDm || ch.id.startsWith("dm-")) {
      const dmPlaintext =
        trimmed ||
        attachments
          .map((a) =>
            a.mimeType.startsWith("image/")
              ? `![${a.filename ?? "image"}](<${a.url}>)`
              : `[${a.filename ?? "attachment"}](<${a.url}>)`
          )
          .join("\n");
      let wireContent = dmPlaintext;
      const peer = ch.participants.find((p) => p !== myPk) ?? "";
      if (hasNativeBridge()) {
        if (!peer) {
          this.toast("Encryption failed — message not sent: missing DM recipient", "error");
          return;
        }
        try {
          const enc = await nativeIdentity.nip44Encrypt(dmPlaintext, peer);
          if (!enc?.ciphertext) throw new Error("Empty ciphertext returned");
          wireContent = enc.ciphertext;
        } catch (err) {
          // Fail closed: NEVER silently fall back to plaintext on encryption failure
          this.toast(`Encryption failed — message not sent: ${String(err)}`, "error");
          return;
        }
      }
      const unsigned = buildDmMessageEvent({
        dmId: channelId,
        participants: ch.participants,
        encryptedContent: wireContent,
        rootId,
        attachments
      });
      tags = unsigned.tags;
      const res = await this.publishOrToast(communityId, unsigned, "send direct message");
      if (!res.ok) return;
      if (res.signed) {
        eventId = res.signed.id;
        createdAt = res.signed.created_at;
      }
    } else {
      const unsigned = buildChatMessageEvent({
        channelId,
        content: trimmed,
        rootId,
        replyToId,
        mentions,
        attachments,
        relayUrl: comm?.relayUrl
      });
      tags = unsigned.tags;
      const res = await this.publishOrToast(communityId, unsigned, "send message");
      if (!res.ok) return;
      if (res.signed) {
        eventId = res.signed.id;
        createdAt = res.signed.created_at;
      }
    }

    const msg: ChatMessage = {
      id: eventId,
      communityId,
      channelId,
      pubkey: myPk,
      createdAt,
      content: trimmed,
      tags,
      rootId: rootId ?? replyToId,
      replyToId,
      mentions,
      attachments: [...attachments],
      isDm: ch?.isDm
    };

    if (!opts?.rootId) {
      this.state.pendingAttachments = [];
      this.state.replyToMessageId = null;
      this.setDraft(this.draftKey(communityId, channelId), "");
    }

    this.ingestMessage(communityId, msg, false);
  }

  async toggleReaction(message: ChatMessage, emoji: string): Promise<void> {
    const myPk = this.state.identity?.pubkey;
    if (!myPk) return;
    const list = this.state.reactions[message.id] ?? [];
    const existing = list.find((r) => r.emoji === emoji && r.pubkey === myPk);
    if (existing) {
      const res = await this.publishOrToast(
        message.communityId,
        buildDeleteEvent({ channelId: message.channelId, eventIds: [existing.eventId] }),
        "remove reaction"
      );
      if (!res.ok) return;
      this.state.reactions[message.id] = list.filter((r) => r !== existing);
    } else {
      const unsigned = buildReactionEvent({
        channelId: message.channelId,
        targetEventId: message.id,
        targetPubkey: message.pubkey,
        emoji
      });
      const res = await this.publishOrToast(message.communityId, unsigned, "add reaction");
      if (!res.ok) return;
      const eventId = res.signed?.id ?? `react-${Date.now().toString(36)}`;
      this.state.reactions[message.id] = [...list, { emoji, pubkey: myPk, eventId }];
    }
    this.emit();
  }

  async deleteMessage(message: ChatMessage): Promise<void> {
    const myPk = this.state.identity?.pubkey;
    if (myPk && message.pubkey !== myPk) {
      this.toast("You can only delete your own messages", "error");
      return;
    }
    const res = await this.publishOrToast(
      message.communityId,
      buildDeleteEvent({ channelId: message.channelId, eventIds: [message.id] }),
      "delete message"
    );
    if (!res.ok) return;
    message.deleted = true;
    this.toast("Message deleted", "info");
    this.emit();
  }

  async uploadFile(file: File | Blob, filename?: string): Promise<MediaAttachment | null> {
    const comm = this.getActiveCommunity();
    if (!comm) {
      throw new Error("No active workspace selected for upload");
    }
    const name = filename || (file instanceof File ? file.name : `upload-${Date.now()}.bin`);
    const mimeType = file.type || "application/octet-stream";

    this.state.uploadingCount += 1;
    this.emit();
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;

      if (hasNativeBridge()) {
        const uploaded = await nativeMedia.upload(comm.httpUrl, name, mimeType, base64);
        const att: MediaAttachment = {
          url: uploaded.url,
          sha256: uploaded.sha256,
          mimeType: uploaded.mimeType,
          filename: uploaded.filename,
          size: uploaded.size,
          ...(uploaded.dim ? { dim: uploaded.dim } : {})
        };
        this.state.mediaDataUrls[uploaded.url] = dataUrl;
        return att;
      }

      // Demo / offline preview mode
      const url = dataUrl;
      const att: MediaAttachment = {
        url,
        mimeType,
        filename: name,
        size: file.size
      };
      this.state.mediaDataUrls[url] = dataUrl;
      return att;
    } finally {
      this.state.uploadingCount = Math.max(0, this.state.uploadingCount - 1);
      this.emit();
    }
  }

  async uploadFilePath(path: string): Promise<MediaAttachment | null> {
    const comm = this.getActiveCommunity();
    if (!comm || !hasNativeBridge()) return null;
    this.state.uploadingCount += 1;
    this.emit();
    try {
      const uploaded = await nativeMedia.uploadPath(comm.httpUrl, path);
      const att: MediaAttachment = {
        url: uploaded.url,
        sha256: uploaded.sha256,
        mimeType: uploaded.mimeType,
        filename: uploaded.filename,
        size: uploaded.size,
        ...(uploaded.dim ? { dim: uploaded.dim } : {})
      };
      if (uploaded.previewDataUrl) {
        this.state.mediaDataUrls[uploaded.url] = uploaded.previewDataUrl;
      }
      return att;
    } finally {
      this.state.uploadingCount = Math.max(0, this.state.uploadingCount - 1);
      this.emit();
    }
  }

  async uploadDroppedPaths(paths: string[]): Promise<void> {
    if (!this.state.activeChannelId || !this.getActiveCommunity()) {
      this.toast("Select a channel before dropping files to upload", "error");
      return;
    }
    let added = false;
    for (const p of paths) {
      try {
        const att = await this.uploadFilePath(p);
        if (att) {
          this.state.pendingAttachments = [...this.state.pendingAttachments, att];
          added = true;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.toast(`Upload failed: ${msg}`, "error");
      }
    }
    if (added) this.emit();
  }

  revealExternalMedia(url: string): void {
    if (!url) return;
    this.state.revealedExternalMedia[url] = true;
    this.emit();
  }

  async ensureMediaLoaded(att: MediaAttachment, communityId: string): Promise<string> {
    if (att.url.startsWith("data:") || att.url.startsWith("blob:") || att.url.startsWith("demo:")) {
      return att.url;
    }
    if (this.state.mediaDataUrls[att.url]) return this.state.mediaDataUrls[att.url];
    const comm = this.state.communities.find((c) => c.id === communityId);
    if (!comm || !hasNativeBridge()) return att.url;
    // Only auto-fetch via authenticated Blossom fetch if strictly same-origin with active relay
    if (!isSameOriginAsRelay(att.url, comm.httpUrl)) {
      return att.url;
    }
    if (this.inFlightMedia.has(att.url)) {
      return att.url;
    }
    this.inFlightMedia.add(att.url);
    try {
      const fetched = await nativeMedia.fetch(comm.httpUrl, att.url, att.sha256);
      this.state.mediaDataUrls[att.url] = fetched.dataUrl;
      this.emit();
      return fetched.dataUrl;
    } catch {
      return att.url;
    } finally {
      this.inFlightMedia.delete(att.url);
    }
  }

  /* ==================== Read State, Stars, Sidebar Drag Reorder ==================== */

  markRead(communityId: string, channelId: string, ts?: number): void {
    const key = `${communityId}:${channelId}`;
    const msgs = this.state.messages[key] ?? [];
    const latest = msgs.length > 0 ? msgs[msgs.length - 1].createdAt : nowSec();
    const targetTs = Math.max(ts ?? latest, nowSec());
    const current = this.state.readState[communityId] ?? createEmptyReadState();
    const next = markChannelRead(current, channelId, targetTs);
    this.state.readState[communityId] = next;

    if (hasNativeBridge()) {
      void nativeStore.mergeSeen(communityId, { [channelId]: targetTs }).catch(() => {});
      void this.relay.publishReadState(communityId, next.read).catch((err) => {
        this.toast(`Failed to sync read state: ${String(err)}`, "error");
      });
    }
    this.syncDockBadge();
  }

  markUnread(communityId: string, channelId: string): void {
    const current = this.state.readState[communityId] ?? createEmptyReadState();
    const next = markChannelUnread(current, channelId, nowSec());
    this.state.readState[communityId] = next;
    this.syncDockBadge();
    this.emit();
  }

  toggleStar(channelId: string): void {
    const communityId = this.state.activeCommunityId;
    if (!communityId) return;
    const currentStore = this.state.starStore[communityId] ?? {};
    const currentlyStarred = currentStore[channelId]?.starred ?? (this.state.stars[communityId] ?? []).includes(channelId);
    const nextStore = setChannelStars(currentStore, [channelId], !currentlyStarred);
    this.state.starStore[communityId] = nextStore;
    this.state.stars[communityId] = starredChannelIds(nextStore);
    void this.relay.publishStars(communityId, nextStore).catch((err) => {
      this.toast(`Failed to sync channel stars: ${String(err)}`, "error");
    });
    this.emit();
  }

  async reorderSidebarSection(
    section: "starred" | "channels" | "dms",
    draggedId: string,
    targetId: string,
    position: "before" | "after"
  ): Promise<void> {
    const communityId = this.state.activeCommunityId;
    if (!communityId) return;

    const ordered = this.getOrderedSections(communityId);
    const listIds = ordered[section].map((c) => c.id);
    const nextSectionIds = reorderIds(listIds, draggedId, targetId, position);

    const existing = this.state.sidebarSort[communityId] ?? createEmptySidebarSortState();
    try {
      const nextSort = await this.relay.publishSidebarSort(communityId, existing, {
        section,
        ids: nextSectionIds
      });
      this.state.sidebarSort[communityId] = nextSort;
      this.emit();
    } catch (err) {
      this.toast(`Failed to sync sidebar order: ${String(err)}`, "error");
    }
  }

  /* ==================== Drafts, Settings, Plugins, Agents, Cache ==================== */

  draftKey(communityId: string, channelId: string): string {
    return `${communityId}:${channelId}`;
  }

  setDraft(key: string, text: string): void {
    this.state.drafts[key] = text;
    if (hasNativeBridge()) {
      void nativeStore.saveDraft(key, text).catch(() => {});
    }
  }

  async updateSettings(patch: Partial<AppSettings>): Promise<void> {
    this.state.settings = { ...this.state.settings, ...patch };
    this.applyAppearance();
    this.syncDockBadge();
    if (hasNativeBridge()) {
      await nativeStore.saveSettings(this.state.settings).catch(() => {});
    }
    this.emit();
  }

  async refreshPlugins(): Promise<void> {
    this.state.plugins = await this.pluginHost.refresh();
    this.emit();
  }

  async togglePlugin(id: string, enabled: boolean): Promise<void> {
    if (hasNativeBridge()) {
      await nativePlugins.setEnabled(id, enabled);
      await this.refreshPlugins();
    } else {
      const p = this.state.plugins.find((x) => x.id === id);
      if (p) p.enabled = enabled;
      this.emit();
    }
  }

  async removePlugin(id: string): Promise<void> {
    if (hasNativeBridge()) {
      await nativePlugins.remove(id);
      await this.refreshPlugins();
    } else {
      this.state.plugins = this.state.plugins.filter((p) => p.id !== id);
      this.emit();
    }
    this.toast("Plugin removed", "info");
  }

  async importPluginUrl(id: string, url: string): Promise<void> {
    if (hasNativeBridge()) {
      await nativePlugins.importUrl(id, url);
      await this.refreshPlugins();
    } else {
      this.state.plugins = [
        ...this.state.plugins,
        {
          id,
          name: id,
          version: "1.0.0",
          apiVersion: 1,
          enabled: true,
          sourceUrl: url
        }
      ];
      this.emit();
    }
    this.toast(`Installed plugin ${id}`, "success");
  }

  async importPluginFolder(path?: string): Promise<void> {
    if (!hasNativeBridge()) {
      this.toast("Folder import requires native Bezel host", "info");
      return;
    }
    const { plugin } = await nativePlugins.importFolder(path);
    await this.refreshPlugins();
    this.toast(`Installed plugin ${plugin.name}`, "success");
  }

  async importPluginsFromBuzz(): Promise<void> {
    if (!hasNativeBridge()) {
      this.toast("Imported Buzz Desktop plugin registry (demo)", "success");
      return;
    }
    const { imported } = await nativePlugins.importFromBuzz();
    await this.refreshPlugins();
    this.toast(`Imported ${imported.length} plugin(s) from Buzz Desktop`, "success");
  }

  async detectAgents(): Promise<void> {
    if (hasNativeBridge()) {
      const res = await nativeAgents.detectHarnesses().catch(() => ({ harnesses: [] }));
      this.state.harnesses = res.harnesses;
    }
    this.emit();
  }

  async spawnAgent(harness: AgentHarness, cwd?: string): Promise<void> {
    const id = `pty-${harness.id}-${Date.now().toString(36)}`;
    const command = harness.id === "shell" ? "zsh" : harness.id;
    if (hasNativeBridge()) {
      const res = await nativeAgents.spawn({ id, command, cwd, cols: 92, rows: 24 });
      this.state.ptySessions = [
        ...this.state.ptySessions,
        {
          id: res.id,
          harnessId: harness.id,
          command,
          pid: res.pid,
          running: true,
          exitCode: null,
          output: `Hornet PTY · ${harness.name} (${command}) [pid ${res.pid}]\r\n`
        }
      ];
      this.state.activePtyId = res.id;
    } else {
      this.state.ptySessions = [
        ...this.state.ptySessions,
        {
          id,
          harnessId: harness.id,
          command,
          pid: 4200 + this.state.ptySessions.length,
          running: true,
          exitCode: null,
          output:
            `Hornet Local PTY (${harness.name} ${harness.version ?? ""})\n` +
            `Type a prompt below and press Enter.\n> `
        }
      ];
      this.state.activePtyId = id;
    }
    this.emit();
  }

  async writeAgent(id: string, data: string): Promise<void> {
    if (hasNativeBridge()) {
      await nativeAgents.write(id, data).catch(() => {});
      return;
    }
    const session = this.state.ptySessions.find((s) => s.id === id);
    if (session && session.running) {
      const clean = data.replace(/\r?\n$/, "");
      session.output += `${clean}\n[${session.harnessId}] Executed in demo sandbox: "${clean}"\n> `;
      this.emit();
    }
  }

  async killAgent(id: string): Promise<void> {
    if (hasNativeBridge()) {
      await nativeAgents.kill(id).catch(() => {});
    }
    const session = this.state.ptySessions.find((s) => s.id === id);
    if (session) {
      session.running = false;
      session.exitCode = 0;
      session.output += "\n[Session terminated]\n";
    }
    this.emit();
  }

  async refreshMediaCache(): Promise<void> {
    if (hasNativeBridge()) {
      this.state.mediaCache = await nativeMedia.cacheUsage().catch(() => this.state.mediaCache);
      this.emit();
    }
  }

  async clearMediaCache(): Promise<void> {
    if (hasNativeBridge()) {
      const res = await nativeMedia.cacheClear();
      this.toast(`Cleared ${formatBytes(res.freedBytes)} from media cache`, "success");
      await this.refreshMediaCache();
    } else {
      this.state.mediaCache = { ...this.state.mediaCache, bytes: 0, files: 0 };
      this.toast("Media cache cleared", "success");
      this.emit();
    }
  }

  async checkUpdates(): Promise<void> {
    if (hasNativeBridge()) {
      this.state.updateInfo = await nativeShell.checkUpdate().catch(() => null);
    } else {
      this.state.updateInfo = {
        current: this.state.appInfo.version,
        latest: this.state.appInfo.version,
        updateAvailable: false,
        releaseUrl: null
      };
    }
    this.emit();
  }

  /* ==================== Selectors ==================== */

  getActiveCommunity(): Community | null {
    return this.state.communities.find((c) => c.id === this.state.activeCommunityId) ?? null;
  }

  getActiveChannels(): Channel[] {
    if (!this.state.activeCommunityId) return [];
    return this.state.channels[this.state.activeCommunityId] ?? [];
  }

  getActiveChannel(): Channel | null {
    return this.getActiveChannels().find((c) => c.id === this.state.activeChannelId) ?? null;
  }

  getOrderedSections(communityId: string): {
    starred: Channel[];
    channels: Channel[];
    dms: Channel[];
  } {
    const all = this.state.channels[communityId] ?? [];
    const starSet = new Set(this.state.stars[communityId] ?? []);
    const sort = this.state.sidebarSort[communityId];

    let starred = all.filter((c) => starSet.has(c.id));
    let channels = all.filter((c) => !c.isDm && !starSet.has(c.id));
    let dms = all.filter((c) => c.isDm && !starSet.has(c.id));

    if (sort) {
      if (sort.starredRegister) starred = applySidebarOrder(starred, sort.starredRegister);
      if (sort.channelsRegister) channels = applySidebarOrder(channels, sort.channelsRegister);
      if (sort.dmsRegister) dms = applySidebarOrder(dms, sort.dmsRegister);
    }

    return { starred, channels, dms };
  }

  getChannelMessages(communityId: string, channelId: string): ChatMessage[] {
    return (this.state.messages[`${communityId}:${channelId}`] ?? []).filter(
      (m) => !m.deleted && !m.rootId
    );
  }

  getThreadReplies(communityId: string, channelId: string, rootId: string): ChatMessage[] {
    return (this.state.messages[`${communityId}:${channelId}`] ?? []).filter(
      (m) => !m.deleted && m.rootId === rootId
    );
  }

  getMessageReactions(messageId: string): ReactionSummary[] {
    const myPk = this.state.identity?.pubkey;
    const raw = this.state.reactions[messageId] ?? [];
    const grouped = new Map<string, ReactionSummary>();
    for (const r of raw) {
      let entry = grouped.get(r.emoji);
      if (!entry) {
        entry = { emoji: r.emoji, count: 0, pubkeys: [], reactedByMe: false };
        grouped.set(r.emoji, entry);
      }
      if (!entry.pubkeys.includes(r.pubkey)) {
        entry.pubkeys.push(r.pubkey);
        entry.count++;
      }
      if (myPk && r.pubkey === myPk) {
        entry.reactedByMe = true;
        entry.myEventId = r.eventId;
      }
    }
    return [...grouped.values()];
  }

  getChannelUnread(
    communityId: string,
    channelId: string
  ): {
    unreadCount: number;
    mentionCount: number;
    manuallyUnread: boolean;
  } {
    const msgs = this.state.messages[`${communityId}:${channelId}`] ?? [];
    const rs = this.state.readState[communityId] ?? createEmptyReadState();
    return computeChannelUnread(channelId, msgs, rs, this.state.identity?.pubkey ?? null);
  }

  getCommunityUnread(communityId: string): { unreadCount: number; mentionCount: number } {
    const channels = this.state.channels[communityId] ?? [];
    let unreadCount = 0;
    let mentionCount = 0;
    for (const ch of channels) {
      const u = this.getChannelUnread(communityId, ch.id);
      unreadCount += u.unreadCount;
      mentionCount += u.mentionCount;
    }
    return { unreadCount, mentionCount };
  }

  syncDockBadge(): void {
    if (!hasNativeBridge()) return;
    if (!this.state.settings.dockBadgeEnabled) {
      void nativeShell.setBadge(0, false).catch(() => {});
      return;
    }
    let totalMentions = 0;
    let hasUnread = false;
    for (const c of this.state.communities) {
      const u = this.getCommunityUnread(c.id);
      totalMentions += u.mentionCount;
      if (u.unreadCount > 0) hasUnread = true;
    }
    void nativeShell.setBadge(totalMentions, hasUnread).catch(() => {});
  }

  private getProfile(pubkey: string): UserProfile | undefined {
    return this.state.profiles[pubkey] ?? this.state.profiles[pubkey.toLowerCase()];
  }

  getDisplayName(pubkey: string): string {
    const p = this.getProfile(pubkey);
    return p?.display_name || p?.name || `${pubkey.slice(0, 8)}...`;
  }

  getHandle(pubkey: string): string {
    const p = this.getProfile(pubkey);
    return p?.name || p?.display_name?.toLowerCase().replace(/\s+/g, "") || pubkey.slice(0, 8);
  }

  getChannelLabel(channel: Channel): string {
    if (!channel.isDm) return channel.name;
    const myPk = this.state.identity?.pubkey?.toLowerCase();
    const peers = channel.participants.filter((p) => p.toLowerCase() !== myPk);
    if (peers.length > 0) {
      const resolvedNames = peers.map((p) => {
        const prof = this.getProfile(p);
        return prof?.display_name || prof?.name || null;
      });
      if (resolvedNames.every((n): n is string => Boolean(n))) {
        return resolvedNames.join(", ");
      }
      const fallback = formatDmChannelName(channel.name, myPk ? this.getProfile(myPk) : undefined);
      if (fallback) return fallback;
      return peers.map((p) => this.getDisplayName(p)).join(", ");
    }
    return formatDmChannelName(channel.name, myPk ? this.getProfile(myPk) : undefined) || channel.name;
  }
}


function formatDmChannelName(rawName: string, myProfile?: UserProfile): string {
  const trimmed = rawName.trim();
  if (!trimmed || trimmed === "Direct Message") return "";
  if (/^dm-[0-9a-f]{64}-[0-9a-f]{64}$/i.test(trimmed)) return "";
  if (!trimmed.toLowerCase().startsWith("dm-")) return trimmed;
  const parts = trimmed
    .slice(3)
    .split(/[-_]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return "";
  const myTokens = new Set<string>();
  if (myProfile?.name) myTokens.add(myProfile.name.trim().toLowerCase());
  if (myProfile?.display_name) {
    myTokens.add(myProfile.display_name.trim().toLowerCase());
    const first = myProfile.display_name.trim().split(/\s+/)[0];
    if (first) myTokens.add(first.toLowerCase());
  }
  const filtered = parts.length > 1 ? parts.filter((p) => !myTokens.has(p.toLowerCase())) : parts;
  const chosen = filtered.length > 0 ? filtered : parts;
  return chosen.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(", ");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function avatarColor(seed: string): string {
  const palette = ["#f59e0b", "#e11d74", "#6366f1", "#2563eb", "#10b981", "#ec4899", "#06b6d4", "#8b5cf6"];
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return palette[h % palette.length];
}

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}
