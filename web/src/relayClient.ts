import { hasNativeBridge, nativeIdentity, nativeRelay } from "./ipc.ts";
import {
  buildAppDataEvent,
  buildAuthEvent,
  KIND_AGENT_MESSAGE,
  KIND_APP_DATA,
  KIND_CHANNEL_MEMBERS,
  KIND_CHANNEL_METADATA,
  KIND_CHAT_MESSAGE,
  KIND_DELETION,
  KIND_DM_CREATE,
  KIND_MEMBERSHIP_ADDED,
  KIND_MEMBERSHIP_REMOVED,
  KIND_MESSAGE_EDIT,
  KIND_PROFILE,
  KIND_REACTION,
  looksLikeNip44Ciphertext,
  nowSec,
  parseChannelMembers,
  parseChannelMetadata,
  parseChatMessage,
  parseDmChannel,
  parseMembershipNotice,
  parseMessageEdit,
  parseProfile
} from "./protocol/nostr.ts";
import {
  CHANNEL_STARS_DTAG,
  extractReadStateTag,
  hornetReadTag,
  parseChannelStarsRecord,
  parseReadStatePayload,
  READ_STATE_T_TAG,
  serializeChannelStarsRecord,
  serializeReadStatePayload
} from "./protocol/readState.ts";
import {
  LEGACY_SORT_DTAG,
  parseSortPayload,
  serializeSortPayload,
  WORKSPACE_SORT_DTAG,
  type SidebarSection
} from "./protocol/sidebarOrder.ts";
import type {
  Channel,
  ChannelMember,
  ChatMessage,
  Community,
  MessageEdit,
  Nip11Info,
  NostrEvent,
  RelayStatus,
  SidebarSortState,
  StarStore,
  UnsignedNostrEvent,
  UserProfile
} from "./types.ts";

export interface RelayCallbacks {
  onStatus: (communityId: string, status: RelayStatus, error?: string) => void;
  onNip11: (communityId: string, info: Nip11Info) => void;
  onChannel: (communityId: string, channel: Channel) => void;
  onMembers: (communityId: string, channelId: string, members: ChannelMember[]) => void;
  onProfile: (profile: UserProfile) => void;
  onMessage: (communityId: string, message: ChatMessage) => void;
  onMessageEdit: (communityId: string, edit: MessageEdit) => void;
  onReaction: (
    communityId: string,
    channelId: string,
    targetEventId: string,
    emoji: string,
    pubkey: string,
    eventId: string
  ) => void;
  onDeletion: (communityId: string, eventIds: string[], pubkey: string) => void;
  onMembershipChange?: (
    communityId: string,
    channelId: string,
    action: "added" | "removed",
    pubkeys: string[]
  ) => void;
  onReadState: (
    communityId: string,
    contexts: Record<string, number>,
    dTag: string,
    createdAt: number
  ) => void;
  onStars: (communityId: string, stars: StarStore, createdAt: number) => void;
  onSidebarSort: (communityId: string, sort: SidebarSortState) => void;
  onClosed?: (communityId: string, subId: string, reason: string) => void;
  isDmChannel?: (communityId: string, channelId: string) => boolean;
  getJoinedChannels?: (communityId: string) => string[];
}

export interface RelayDeps {
  hasBridge?: () => boolean;
  signEvent?: (event: UnsignedNostrEvent) => Promise<NostrEvent>;
  verifyEvent?: (event: NostrEvent) => Promise<{ valid: boolean }>;
  nip44Encrypt?: (plaintext: string, pubkey?: string) => Promise<{ ciphertext: string }>;
  nip44Decrypt?: (ciphertext: string, pubkey?: string) => Promise<{ plaintext: string }>;
  sendRaw?: (communityId: string, message: string) => Promise<{ ok: boolean }>;
  connectRaw?: (communityId: string, url: string) => Promise<{ id: string; status: "connecting" | "connected" }>;
  closeRaw?: (communityId: string) => Promise<{ ok: boolean }>;
  nip11?: (relayUrl: string) => Promise<Nip11Info>;
  publishTimeoutMs?: number;
  authWaitMs?: number;
}

interface PendingPublish {
  communityId: string;
  event: NostrEvent;
  resolve: (event: NostrEvent) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface QueuedFrame {
  kind: "REQ" | "EVENT";
  payload: string;
  eventId?: string;
}

const DEFAULT_PUBLISH_TIMEOUT_MS = 15_000;

export class RelayManager {
  private callbacks: RelayCallbacks;
  private deps: RelayDeps;
  private communities = new Map<string, Community>();
  private reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private reconnectAttempts = new Map<string, number>();
  private myPubkey: string | null = null;
  private demoMode = false;
  private unsubs: (() => void)[] = [];

  // Active subscriptions on the current socket vs all joined channels that must stay subscribed across reconnects
  private subscribedChannels = new Map<string, Set<string>>();
  private joinedChannels = new Map<string, Set<string>>();

  // NIP-42 AUTH & OK tracking
  private nip11Info = new Map<string, Nip11Info>();
  private awaitingInitialAuth = new Set<string>();
  private openAuthTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private authPending = new Set<string>();
  private authEventToCommunity = new Map<string, string>();
  private needsResubAfterAuth = new Set<string>();
  private outboundQueues = new Map<string, QueuedFrame[]>();
  private pendingPublishes = new Map<string, PendingPublish>();

  // Monotonic head created_at per community for replaceable kind 30078 records
  private readStateHeadAt = new Map<string, number>();
  private starsHeadAt = new Map<string, number>();
  private sortHeadTag = new Map<string, "channel-workspace-sort" | "channel-sort">();

  constructor(callbacks: RelayCallbacks, deps: RelayDeps = {}) {
    this.callbacks = callbacks;
    this.deps = deps;

    if (!deps.sendRaw && hasNativeBridge()) {
      this.unsubs.push(
        nativeRelay.onOpen(({ id }) => {
          this.handleOpen(id);
        }),
        nativeRelay.onMessage(({ id, data }) => {
          void this.handleRawMessage(id, data);
        }),
        nativeRelay.onClose(({ id, reason }) => {
          this.handleClose(id, reason);
        }),
        nativeRelay.onError(({ id, error }) => {
          this.handleError(id, error);
        })
      );
    }
  }

  private bridgeAvailable(): boolean {
    return this.deps.hasBridge ? this.deps.hasBridge() : hasNativeBridge();
  }

  private sign(event: UnsignedNostrEvent): Promise<NostrEvent> {
    return this.deps.signEvent ? this.deps.signEvent(event) : nativeIdentity.signEvent(event);
  }

  private verify(event: NostrEvent): Promise<{ valid: boolean }> {
    return this.deps.verifyEvent ? this.deps.verifyEvent(event) : nativeIdentity.verifyEvent(event);
  }

  private encrypt(plaintext: string, pubkey = ""): Promise<{ ciphertext: string }> {
    return this.deps.nip44Encrypt
      ? this.deps.nip44Encrypt(plaintext, pubkey)
      : nativeIdentity.nip44Encrypt(plaintext, pubkey);
  }

  private decrypt(ciphertext: string, pubkey = ""): Promise<{ plaintext: string }> {
    return this.deps.nip44Decrypt
      ? this.deps.nip44Decrypt(ciphertext, pubkey)
      : nativeIdentity.nip44Decrypt(ciphertext, pubkey);
  }

  private sendRaw(communityId: string, payload: string): Promise<{ ok: boolean }> {
    return this.deps.sendRaw
      ? this.deps.sendRaw(communityId, payload)
      : nativeRelay.send(communityId, payload);
  }

  setMyPubkey(pubkey: string | null): void {
    this.myPubkey = pubkey ? pubkey.toLowerCase() : null;
  }

  setDemoMode(demo: boolean): void {
    this.demoMode = demo;
  }

  registerCommunity(community: Community): void {
    this.communities.set(community.id, community);
  }

  registerJoinedChannel(communityId: string, channelId: string): void {
    if (!channelId) return;
    let set = this.joinedChannels.get(communityId);
    if (!set) {
      set = new Set();
      this.joinedChannels.set(communityId, set);
    }
    set.add(channelId);
  }

  unregisterJoinedChannel(communityId: string, channelId: string): void {
    this.joinedChannels.get(communityId)?.delete(channelId);
    this.subscribedChannels.get(communityId)?.delete(channelId);
  }

  setNip11Info(communityId: string, info: Nip11Info): void {
    this.nip11Info.set(communityId, info);
  }

  private clearOpenAuthTimer(communityId: string): void {
    const t = this.openAuthTimers.get(communityId);
    if (t) {
      clearTimeout(t);
      this.openAuthTimers.delete(communityId);
    }
    this.awaitingInitialAuth.delete(communityId);
  }

  private finishOpenAndSubscribe(communityId: string): void {
    this.callbacks.onStatus(communityId, "connected");
    this.sendInitialSubscriptions(communityId);
    this.resubscribeAllJoinedChannels(communityId);
    this.flushQueue(communityId);
  }

  handleOpen(communityId: string): void {
    this.reconnectAttempts.set(communityId, 0);
    // Fresh WebSocket has zero server-side subscriptions: clear tracked state and re-subscribe all
    this.subscribedChannels.delete(communityId);
    this.authPending.delete(communityId);
    this.needsResubAfterAuth.delete(communityId);
    this.clearOpenAuthTimer(communityId);

    const authRequired = Boolean(this.nip11Info.get(communityId)?.limitation?.auth_required);
    const waitMs =
      this.deps.authWaitMs !== undefined
        ? this.deps.authWaitMs
        : authRequired || !this.deps.sendRaw
          ? 800
          : 0;

    if (waitMs > 0) {
      this.awaitingInitialAuth.add(communityId);
      this.callbacks.onStatus(communityId, "connecting");
      const timer = setTimeout(() => {
        this.openAuthTimers.delete(communityId);
        if (!this.awaitingInitialAuth.has(communityId)) return;
        this.awaitingInitialAuth.delete(communityId);
        if (this.authPending.has(communityId)) return;
        this.finishOpenAndSubscribe(communityId);
      }, waitMs);
      this.openAuthTimers.set(communityId, timer);
      return;
    }

    this.finishOpenAndSubscribe(communityId);
  }

  handleClose(communityId: string, reason = ""): void {
    this.clearOpenAuthTimer(communityId);
    this.subscribedChannels.delete(communityId);
    this.authPending.delete(communityId);
    this.rejectCommunityPublishes(communityId, reason || "Relay connection closed");
    this.callbacks.onStatus(communityId, "disconnected", reason || undefined);
    this.scheduleReconnect(communityId);
  }

  handleError(communityId: string, error: string): void {
    this.clearOpenAuthTimer(communityId);
    this.subscribedChannels.delete(communityId);
    this.authPending.delete(communityId);
    this.rejectCommunityPublishes(communityId, error || "Relay error");
    this.callbacks.onStatus(communityId, "error", error);
    this.scheduleReconnect(communityId);
  }

  private rejectCommunityPublishes(communityId: string, reason: string): void {
    for (const [eventId, pending] of [...this.pendingPublishes.entries()]) {
      if (pending.communityId === communityId) {
        clearTimeout(pending.timer);
        this.pendingPublishes.delete(eventId);
        pending.reject(new Error(reason));
      }
    }
    this.outboundQueues.delete(communityId);
    for (const [authId, cid] of [...this.authEventToCommunity.entries()]) {
      if (cid === communityId) this.authEventToCommunity.delete(authId);
    }
  }

  async connect(community: Community): Promise<void> {
    this.communities.set(community.id, community);
    if (!this.bridgeAvailable()) return;

    this.callbacks.onStatus(community.id, "connecting");
    try {
      const info = await (this.deps.nip11
        ? this.deps.nip11(community.relayUrl)
        : nativeRelay.nip11(community.relayUrl));
      if (info && typeof info === "object") {
        this.nip11Info.set(community.id, info);
        this.callbacks.onNip11(community.id, info);
      }
    } catch {
      // NIP-11 is best-effort
    }

    try {
      const res = await (this.deps.connectRaw
        ? this.deps.connectRaw(community.id, community.relayUrl)
        : nativeRelay.connect(community.id, community.relayUrl));
      if (res.status === "connected") {
        this.handleOpen(community.id);
      }
    } catch (err) {
      this.handleError(community.id, String(err));
    }
  }

  async reconnect(community: Community): Promise<void> {
    this.clearOpenAuthTimer(community.id);
    const timer = this.reconnectTimers.get(community.id);
    if (timer) {
      clearTimeout(timer);
      this.reconnectTimers.delete(community.id);
    }
    this.reconnectAttempts.set(community.id, 0);
    this.subscribedChannels.delete(community.id);
    this.authPending.delete(community.id);
    this.needsResubAfterAuth.delete(community.id);
    if (this.bridgeAvailable()) {
      try {
        await (this.deps.closeRaw
          ? this.deps.closeRaw(community.id)
          : nativeRelay.close(community.id));
      } catch {
        // ignore
      }
    }
    await this.connect(community);
  }

  async disconnect(communityId: string): Promise<void> {
    this.clearOpenAuthTimer(communityId);
    this.communities.delete(communityId);
    this.nip11Info.delete(communityId);
    this.subscribedChannels.delete(communityId);
    this.joinedChannels.delete(communityId);
    this.rejectCommunityPublishes(communityId, "Disconnected from relay");
    const timer = this.reconnectTimers.get(communityId);
    if (timer) {
      clearTimeout(timer);
      this.reconnectTimers.delete(communityId);
    }
    if (this.bridgeAvailable()) {
      try {
        await (this.deps.closeRaw
          ? this.deps.closeRaw(communityId)
          : nativeRelay.close(communityId));
      } catch {
        // ignore
      }
    }
  }

  destroy(): void {
    for (const timer of this.openAuthTimers.values()) clearTimeout(timer);
    this.openAuthTimers.clear();
    this.awaitingInitialAuth.clear();
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
    this.reconnectTimers.clear();
    for (const pending of this.pendingPublishes.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("RelayManager destroyed"));
    }
    this.pendingPublishes.clear();
    for (const unsub of this.unsubs) unsub();
    this.unsubs = [];
  }

  private scheduleReconnect(communityId: string): void {
    const community = this.communities.get(communityId);
    if (!community || this.reconnectTimers.has(communityId)) return;
    const attempts = (this.reconnectAttempts.get(communityId) ?? 0) + 1;
    this.reconnectAttempts.set(communityId, attempts);
    const delay = Math.min(30000, 1000 * Math.pow(2, Math.min(attempts, 5)));
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(communityId);
      if (this.communities.has(communityId)) {
        void this.connect(community);
      }
    }, delay);
    this.reconnectTimers.set(communityId, timer);
  }

  private enqueueOrSend(communityId: string, frame: QueuedFrame): void {
    if (!this.bridgeAvailable()) return;
    if (this.authPending.has(communityId) || this.awaitingInitialAuth.has(communityId)) {
      const q = this.outboundQueues.get(communityId) ?? [];
      q.push(frame);
      this.outboundQueues.set(communityId, q);
      return;
    }
    void this.sendRaw(communityId, frame.payload).catch((err) => {
      if (frame.eventId) {
        const pending = this.pendingPublishes.get(frame.eventId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingPublishes.delete(frame.eventId);
          pending.reject(err instanceof Error ? err : new Error(String(err)));
        }
      }
    });
  }

  private flushQueue(communityId: string): void {
    const q = this.outboundQueues.get(communityId);
    if (!q || q.length === 0) return;
    this.outboundQueues.delete(communityId);
    for (const frame of q) {
      void this.sendRaw(communityId, frame.payload).catch((err) => {
        if (frame.eventId) {
          const pending = this.pendingPublishes.get(frame.eventId);
          if (pending) {
            clearTimeout(pending.timer);
            this.pendingPublishes.delete(frame.eventId);
            pending.reject(err instanceof Error ? err : new Error(String(err)));
          }
        }
      });
    }
  }

  private sendReq(communityId: string, subId: string, filters: Record<string, unknown>[]): void {
    if (!this.bridgeAvailable()) return;
    const payload = JSON.stringify(["REQ", subId, ...filters]);
    this.enqueueOrSend(communityId, { kind: "REQ", payload });
  }

  private sendInitialSubscriptions(communityId: string): void {
    this.sendReq(communityId, "meta", [
      { kinds: [KIND_CHANNEL_METADATA, KIND_CHANNEL_MEMBERS], limit: 250 },
      { kinds: [KIND_PROFILE], limit: 250 }
    ]);

    if (this.myPubkey) {
      this.sendReq(communityId, "appdata", [
        {
          kinds: [KIND_APP_DATA],
          authors: [this.myPubkey],
          "#t": [READ_STATE_T_TAG],
          limit: 200
        },
        {
          kinds: [KIND_APP_DATA],
          authors: [this.myPubkey],
          "#d": [CHANNEL_STARS_DTAG, WORKSPACE_SORT_DTAG, LEGACY_SORT_DTAG],
          limit: 10
        },
        {
          kinds: [KIND_DM_CREATE],
          "#p": [this.myPubkey],
          limit: 200
        },
        {
          kinds: [KIND_MEMBERSHIP_ADDED, KIND_MEMBERSHIP_REMOVED],
          "#p": [this.myPubkey],
          limit: 200
        }
      ]);
    }
  }

  private resubscribeAllJoinedChannels(communityId: string): void {
    const allIds = new Set<string>(this.joinedChannels.get(communityId) ?? []);
    if (this.callbacks.getJoinedChannels) {
      for (const id of this.callbacks.getJoinedChannels(communityId)) {
        if (id) allIds.add(id);
      }
    }
    for (const chId of allIds) {
      this.subscribeChannel(communityId, chId);
    }
  }

  subscribeChannel(communityId: string, channelId: string): void {
    if (!channelId) return;
    this.registerJoinedChannel(communityId, channelId);
    if (!this.bridgeAvailable()) return;
    if (this.awaitingInitialAuth.has(communityId)) return;
    let set = this.subscribedChannels.get(communityId);
    if (!set) {
      set = new Set();
      this.subscribedChannels.set(communityId, set);
    }
    if (set.has(channelId)) return;
    set.add(channelId);
    this.sendReq(communityId, `ch:${channelId}`, [
      {
        kinds: [KIND_CHAT_MESSAGE, KIND_AGENT_MESSAGE, KIND_MESSAGE_EDIT, KIND_REACTION, KIND_DELETION],
        "#h": [channelId],
        limit: 150
      }
    ]);
  }

  async publish(communityId: string, unsigned: UnsignedNostrEvent): Promise<NostrEvent | null> {
    if (!this.bridgeAvailable()) return null;
    const signed = await this.sign(unsigned);
    const payload = JSON.stringify(["EVENT", signed]);
    const timeoutMs = this.deps.publishTimeoutMs ?? DEFAULT_PUBLISH_TIMEOUT_MS;

    return new Promise<NostrEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingPublishes.delete(signed.id);
        reject(new Error("Relay did not acknowledge event in time"));
      }, timeoutMs);

      this.pendingPublishes.set(signed.id, {
        communityId,
        event: signed,
        resolve,
        reject,
        timer
      });

      this.enqueueOrSend(communityId, { kind: "EVENT", payload, eventId: signed.id });
    });
  }

  async publishReadState(
    communityId: string,
    contexts: Record<string, number>,
    nowMs = Date.now()
  ): Promise<void> {
    if (!this.bridgeAvailable() || !this.myPubkey) return;
    const dTag = hornetReadTag(this.myPubkey);
    const plaintext = serializeReadStatePayload(contexts, nowMs);
    const { ciphertext } = await this.encrypt(plaintext, "");
    const head = this.readStateHeadAt.get(communityId) ?? 0;
    const createdAt = Math.max(Math.floor(nowMs / 1000), head + 1);
    const published = await this.publish(
      communityId,
      buildAppDataEvent(dTag, ciphertext, { tTag: READ_STATE_T_TAG, createdAt })
    );
    if (published) {
      this.readStateHeadAt.set(communityId, Math.max(head, published.created_at));
    }
  }

  async publishStars(communityId: string, starStore: StarStore): Promise<void> {
    if (!this.bridgeAvailable() || !this.myPubkey) return;
    const plaintext = serializeChannelStarsRecord(starStore);
    const { ciphertext } = await this.encrypt(plaintext, "");
    const head = this.starsHeadAt.get(communityId) ?? 0;
    const createdAt = Math.max(nowSec(), head + 1);
    const published = await this.publish(
      communityId,
      buildAppDataEvent(CHANNEL_STARS_DTAG, ciphertext, { createdAt })
    );
    if (published) {
      this.starsHeadAt.set(communityId, Math.max(head, published.created_at));
    }
  }

  async publishSidebarSort(
    communityId: string,
    sortState: SidebarSortState,
    updatedIds?: {
      section?: SidebarSection;
      ids?: readonly string[];
      starred?: readonly string[];
      channels?: readonly string[];
      dms?: readonly string[];
      all?: readonly string[];
    }
  ): Promise<SidebarSortState> {
    const { plaintext, nextState, createdAt } = serializeSortPayload(sortState, updatedIds);
    if (this.bridgeAvailable() && this.myPubkey) {
      const { ciphertext } = await this.encrypt(plaintext, "");
      await this.publish(
        communityId,
        buildAppDataEvent(nextState.dTag, ciphertext, {
          tTag: nextState.dTag,
          createdAt
        })
      );
    }
    return nextState;
  }

  async handleRawMessage(communityId: string, raw: string): Promise<void> {
    let frame: unknown;
    try {
      frame = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(frame) || frame.length < 2) return;
    const type = frame[0];

    if (type === "AUTH") {
      const challenge = typeof frame[1] === "string" ? frame[1] : "";
      if (challenge) {
        await this.handleAuthChallenge(communityId, challenge);
      }
      return;
    }

    if (type === "OK") {
      const eventId = typeof frame[1] === "string" ? frame[1] : "";
      const accepted = Boolean(frame[2]);
      const reason = typeof frame[3] === "string" ? frame[3] : "";
      this.handleOkFrame(communityId, eventId, accepted, reason);
      return;
    }

    if (type === "CLOSED") {
      const subId = typeof frame[1] === "string" ? frame[1] : "";
      const reason = typeof frame[2] === "string" ? frame[2] : "";
      this.handleClosedFrame(communityId, subId, reason);
      return;
    }

    if (type !== "EVENT" || !frame[2] || typeof frame[2] !== "object") return;

    const event = frame[2] as NostrEvent;

    // Verify cryptographic signature via native.identity.verifyEvent (skipping demo mode)
    if (!this.demoMode && this.bridgeAvailable()) {
      try {
        const verified = await this.verify(event);
        if (!verified?.valid) return;
      } catch {
        return;
      }
    }

    await this.handleEvent(communityId, event);
  }

  private async handleAuthChallenge(communityId: string, challenge: string): Promise<void> {
    const community = this.communities.get(communityId);
    if (!community || !this.bridgeAvailable()) return;

    if (this.awaitingInitialAuth.has(communityId)) {
      this.clearOpenAuthTimer(communityId);
      this.needsResubAfterAuth.add(communityId);
    }
    this.authPending.add(communityId);
    try {
      const unsigned = buildAuthEvent(community.relayUrl, challenge);
      const signed = await this.sign(unsigned);
      this.authEventToCommunity.set(signed.id, communityId);
      await this.sendRaw(communityId, JSON.stringify(["AUTH", signed]));
    } catch (err) {
      this.authPending.delete(communityId);
      this.rejectCommunityPublishes(communityId, `NIP-42 AUTH signing failed: ${String(err)}`);
      this.callbacks.onStatus(communityId, "error", `AUTH failed: ${String(err)}`);
    }
  }

  private handleOkFrame(
    communityId: string,
    eventId: string,
    accepted: boolean,
    reason: string
  ): void {
    // Check if this OK responds to a NIP-42 AUTH event
    const authCommunityId = this.authEventToCommunity.get(eventId);
    if (authCommunityId) {
      this.authEventToCommunity.delete(eventId);
      this.authPending.delete(authCommunityId);
      if (accepted) {
        this.callbacks.onStatus(authCommunityId, "connected");
        const shouldResub = this.needsResubAfterAuth.has(authCommunityId);
        this.needsResubAfterAuth.delete(authCommunityId);
        if (shouldResub) {
          this.subscribedChannels.delete(authCommunityId);
          this.sendInitialSubscriptions(authCommunityId);
          this.resubscribeAllJoinedChannels(authCommunityId);
        }
        this.flushQueue(authCommunityId);
      } else {
        const msg = reason || "NIP-42 authentication rejected";
        this.rejectCommunityPublishes(authCommunityId, msg);
        this.callbacks.onStatus(authCommunityId, "error", msg);
      }
      return;
    }

    const pending = this.pendingPublishes.get(eventId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingPublishes.delete(eventId);

    if (accepted) {
      pending.resolve(pending.event);
    } else {
      pending.reject(new Error(reason || `Relay rejected event ${eventId} on ${communityId}`));
    }
  }

  private handleClosedFrame(communityId: string, subId: string, reason: string): void {
    if (subId.startsWith("ch:")) {
      const chId = subId.slice(3);
      this.subscribedChannels.get(communityId)?.delete(chId);
    }
    if (/auth-required/i.test(reason)) {
      this.needsResubAfterAuth.add(communityId);
    }
    this.callbacks.onClosed?.(communityId, subId, reason);
  }

  private async handleEvent(communityId: string, event: NostrEvent): Promise<void> {
    switch (event.kind) {
      case KIND_CHANNEL_METADATA: {
        const ch = parseChannelMetadata(event, communityId);
        if (ch) this.callbacks.onChannel(communityId, ch);
        break;
      }
      case KIND_CHANNEL_MEMBERS: {
        const parsed = parseChannelMembers(event);
        if (parsed) this.callbacks.onMembers(communityId, parsed.channelId, parsed.members);
        break;
      }
      case KIND_PROFILE: {
        this.callbacks.onProfile(parseProfile(event));
        break;
      }
      case KIND_DM_CREATE: {
        const dm = parseDmChannel(event, communityId);
        if (dm) {
          this.callbacks.onChannel(communityId, dm);
          this.subscribeChannel(communityId, dm.id);
        }
        break;
      }
      case KIND_MEMBERSHIP_ADDED:
      case KIND_MEMBERSHIP_REMOVED: {
        const notice = parseMembershipNotice(event);
        if (notice) {
          if (notice.action === "added") {
            this.subscribeChannel(communityId, notice.channelId);
          } else {
            this.unregisterJoinedChannel(communityId, notice.channelId);
          }
          this.callbacks.onMembershipChange?.(
            communityId,
            notice.channelId,
            notice.action,
            notice.pubkeys
          );
        }
        break;
      }
      case KIND_CHAT_MESSAGE:
      case KIND_AGENT_MESSAGE: {
        const channelId = event.tags.find((t) => t[0] === "h")?.[1] ?? event.tags.find((t) => t[0] === "d")?.[1];
        const isDm = Boolean(channelId && this.callbacks.isDmChannel?.(communityId, channelId));
        let content = event.content;
        if (isDm && this.bridgeAvailable() && content && looksLikeNip44Ciphertext(content)) {
          const peer =
            event.pubkey.toLowerCase() === this.myPubkey
              ? event.tags.find((t) => t[0] === "p" && t[1] && t[1].toLowerCase() !== this.myPubkey)?.[1] ?? ""
              : event.pubkey;
          if (peer) {
            try {
              const dec = await this.decrypt(content, peer);
              if (typeof dec?.plaintext === "string") {
                content = dec.plaintext;
              }
            } catch {
              content = event.content;
            }
          }
        }
        const msg = parseChatMessage(event, communityId, content, isDm);
        if (msg) this.callbacks.onMessage(communityId, msg);
        break;
      }
      case KIND_MESSAGE_EDIT: {
        const channelId = event.tags.find((t) => t[0] === "h")?.[1] ?? "";
        const isDm = Boolean(channelId && this.callbacks.isDmChannel?.(communityId, channelId));
        let content = event.content;
        if (isDm && this.bridgeAvailable() && content && looksLikeNip44Ciphertext(content)) {
          const peer =
            event.pubkey.toLowerCase() === this.myPubkey
              ? event.tags.find((t) => t[0] === "p" && t[1] && t[1].toLowerCase() !== this.myPubkey)?.[1] ?? ""
              : event.pubkey;
          if (peer) {
            try {
              const dec = await this.decrypt(content, peer);
              if (typeof dec?.plaintext === "string") {
                content = dec.plaintext;
              }
            } catch {
              content = event.content;
            }
          }
        }
        const edit = parseMessageEdit(event, content);
        if (edit) this.callbacks.onMessageEdit(communityId, edit);
        break;
      }
      case KIND_REACTION: {
        const chId = event.tags.find((t) => t[0] === "h")?.[1] ?? "";
        const targetId = event.tags.find((t) => t[0] === "e")?.[1];
        if (targetId && event.content) {
          this.callbacks.onReaction(
            communityId,
            chId,
            targetId,
            event.content,
            event.pubkey,
            event.id
          );
        }
        break;
      }
      case KIND_DELETION: {
        const ids = event.tags.filter((t) => t[0] === "e" && t[1]).map((t) => t[1]);
        if (ids.length > 0) this.callbacks.onDeletion(communityId, ids, event.pubkey);
        break;
      }
      case KIND_APP_DATA: {
        if (!this.myPubkey || event.pubkey.toLowerCase() !== this.myPubkey) return;
        let plaintext = event.content;
        if (this.bridgeAvailable() && plaintext) {
          try {
            const dec = await this.decrypt(plaintext, "");
            plaintext = dec.plaintext;
          } catch {
            return;
          }
        }

        // 1. NIP-RS read-state:<32-hex> with t=read-state (merge across all clients)
        const readDTag = extractReadStateTag(event.tags);
        if (readDTag) {
          const contexts = parseReadStatePayload(plaintext);
          if (contexts) {
            if (readDTag === hornetReadTag(this.myPubkey)) {
              const prevHead = this.readStateHeadAt.get(communityId) ?? 0;
              this.readStateHeadAt.set(communityId, Math.max(prevHead, event.created_at));
            }
            this.callbacks.onReadState(communityId, contexts, readDTag, event.created_at);
          }
          return;
        }

        const dTag = event.tags.find((t) => t[0] === "d")?.[1];
        if (!dTag) return;

        // 2. Buzz channel-stars
        if (dTag === CHANNEL_STARS_DTAG) {
          const parsedStars = parseChannelStarsRecord(plaintext);
          if (parsedStars) {
            const prevHead = this.starsHeadAt.get(communityId) ?? 0;
            this.starsHeadAt.set(communityId, Math.max(prevHead, event.created_at));
            this.callbacks.onStars(communityId, parsedStars, event.created_at);
          }
          return;
        }

        // 3. Buzz channel-workspace-sort / channel-sort (prefer workspace-sort over legacy)
        if (dTag === WORKSPACE_SORT_DTAG || dTag === LEGACY_SORT_DTAG) {
          const currentTag = this.sortHeadTag.get(communityId);
          if (dTag === LEGACY_SORT_DTAG && currentTag === WORKSPACE_SORT_DTAG) {
            return;
          }
          const parsed = parseSortPayload(plaintext, dTag, event.created_at);
          if (parsed) {
            this.sortHeadTag.set(communityId, dTag);
            this.callbacks.onSidebarSort(communityId, parsed);
          }
        }
        break;
      }
    }
  }
}
