import type {
  Channel,
  ChannelMember,
  ChatMessage,
  MediaAttachment,
  MessageEdit,
  NostrEvent,
  UnsignedNostrEvent,
  UserProfile
} from "../types.ts";
import { encodeQrMatrix, renderQrSvg } from "./qr.ts";

export { encodeQrMatrix, renderQrSvg };
export type { QrEcLevel, QrMatrix } from "./qr.ts";

export const KIND_PROFILE = 0;
export const KIND_DELETION = 5;
export const KIND_REACTION = 7;
export const KIND_CHAT_MESSAGE = 9;
export const KIND_ADMIN_PUT_USER = 9000;
export const KIND_ADMIN_REMOVE_USER = 9001;
export const KIND_ADMIN_EDIT_METADATA = 9002;
export const KIND_CREATE_CHANNEL = 9007;
export const KIND_JOIN_CHANNEL = 9021;
export const KIND_LEAVE_CHANNEL = 9022;
export const KIND_AUTH = 22242;
export const KIND_APP_DATA = 30078;
export const KIND_CHANNEL_METADATA = 39000;
export const KIND_CHANNEL_MEMBERS = 39002;
export const KIND_AGENT_MESSAGE = 40002;
export const KIND_MESSAGE_EDIT = 40003;
export const KIND_DM_CREATE = 41010;
export const KIND_MEMBERSHIP_ADDED = 44100;
export const KIND_MEMBERSHIP_REMOVED = 44101;

const HEX64_RE = /^[0-9a-f]{64}$/i;
const NIP44_B64_RE = /^[A-Za-z0-9+/]+=*$/;

/**
 * Returns true if `content` looks like a NIP-44 v2 base64 payload
 * (no whitespace, >= 132 base64 characters).
 */
export function looksLikeNip44Ciphertext(content: string): boolean {
  if (!content || content.length < 132) return false;
  if (/\s/.test(content)) return false;
  return NIP44_B64_RE.test(content);
}

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === "string" && HEX64_RE.test(value);
}

export function relayWsToHttp(relayUrl: string): string {
  const trimmed = relayUrl.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("wss://")) return `https://${trimmed.slice(6)}`;
  if (trimmed.startsWith("ws://")) return `http://${trimmed.slice(5)}`;
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) return trimmed;
  return `https://${trimmed}`;
}

export function normalizeRelayUrl(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("wss://") || trimmed.startsWith("ws://")) return trimmed;
  if (trimmed.startsWith("https://")) return `wss://${trimmed.slice(8)}`;
  if (trimmed.startsWith("http://")) return `ws://${trimmed.slice(7)}`;
  return `wss://${trimmed}`;
}

export interface ParsedDeepLink {
  relayUrl: string | null;
  channelId: string | null;
  inviteCode: string | null;
  action: "join" | "open" | "dm";
  targetPubkey: string | null;
}

/**
 * Parse `buzz://`, `hornet://`, `wss://`, or `https://` community / channel / invite links.
 */
export function parseCommunityLink(raw: string): ParsedDeepLink {
  const trimmed = raw.trim();
  const empty: ParsedDeepLink = {
    relayUrl: null,
    channelId: null,
    inviteCode: null,
    action: "join",
    targetPubkey: null
  };
  if (!trimmed) return empty;

  if (/^(buzz|hornet):\/\//i.test(trimmed)) {
    try {
      const normalized = trimmed.replace(/^(buzz|hornet):\/\//i, "https://");
      const url = new URL(normalized);
      const relayParam = url.searchParams.get("relay") ?? url.searchParams.get("r");
      const channelParam =
        url.searchParams.get("channel") ?? url.searchParams.get("c") ?? url.searchParams.get("h");
      const inviteCode = url.searchParams.get("code") ?? url.searchParams.get("invite");
      const pubkey = url.searchParams.get("pubkey") ?? url.searchParams.get("p");

      if (url.hostname === "dm" && pubkey) {
        return {
          relayUrl: relayParam ? normalizeRelayUrl(relayParam) : null,
          channelId: null,
          inviteCode: null,
          action: "dm",
          targetPubkey: pubkey
        };
      }

      const pathParts = url.pathname.split("/").filter(Boolean);
      const relayFromHost =
        url.hostname !== "join" && url.hostname !== "open" && url.hostname !== "community"
          ? normalizeRelayUrl(`${url.hostname}${url.port ? `:${url.port}` : ""}`)
          : null;

      return {
        relayUrl: relayParam ? normalizeRelayUrl(relayParam) : relayFromHost,
        channelId: channelParam ?? pathParts[0] ?? null,
        inviteCode,
        action: url.hostname === "open" ? "open" : "join",
        targetPubkey: pubkey
      };
    } catch {
      return empty;
    }
  }

  try {
    const withProto = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `wss://${trimmed}`;
    const url = new URL(withProto);
    const inviteCode = url.searchParams.get("code") ?? url.searchParams.get("invite");
    const channelId = url.searchParams.get("channel") ?? url.searchParams.get("h");
    const base = `${url.protocol === "http:" || url.protocol === "ws:" ? "ws:" : "wss:"}//${url.host}${url.pathname === "/" ? "" : url.pathname}`;
    return {
      relayUrl: base,
      channelId,
      inviteCode,
      action: "join",
      targetPubkey: null
    };
  } catch {
    return empty;
  }
}

/* ==================== Event Builders ==================== */

export function buildAuthEvent(relayUrl: string, challenge: string): UnsignedNostrEvent {
  return {
    kind: KIND_AUTH,
    created_at: nowSec(),
    tags: [
      ["relay", relayUrl],
      ["challenge", challenge]
    ],
    content: ""
  };
}

export function buildProfileEvent(profile: Omit<UserProfile, "pubkey" | "updatedAt">): UnsignedNostrEvent {
  return {
    kind: KIND_PROFILE,
    created_at: nowSec(),
    tags: [],
    content: JSON.stringify(profile)
  };
}

export function buildImetaTag(att: MediaAttachment): string[] {
  const tag = ["imeta", `url ${att.url}`, `m ${att.mimeType}`];
  if (isValidSha256Hex(att.sha256)) tag.push(`x ${att.sha256.toLowerCase()}`);
  if (att.size !== undefined) tag.push(`size ${att.size}`);
  if (att.filename) {
    tag.push(`filename ${att.filename}`);
    tag.push(`alt ${att.alt ?? att.filename}`);
  } else if (att.alt) {
    tag.push(`alt ${att.alt}`);
  }
  if (att.dim) tag.push(`dim ${att.dim}`);
  if (att.duration !== undefined) tag.push(`duration ${att.duration.toFixed(1)}`);
  if (att.waveform && att.waveform.length > 0) {
    tag.push(`waveform ${att.waveform.map((n) => Math.round(n)).join(" ")}`);
  }
  return tag;
}

export function buildChatMessageEvent(opts: {
  channelId: string;
  content: string;
  rootId?: string;
  replyToId?: string;
  mentions?: string[];
  attachments?: MediaAttachment[];
  relayUrl?: string;
}): UnsignedNostrEvent {
  const tags: string[][] = [["h", opts.channelId]];
  const relayHint = opts.relayUrl ?? "";

  // NIP-10 thread tags
  if (opts.rootId) {
    tags.push(["e", opts.rootId, relayHint, "root"]);
    if (opts.replyToId && opts.replyToId !== opts.rootId) {
      tags.push(["e", opts.replyToId, relayHint, "reply"]);
    }
  } else if (opts.replyToId) {
    tags.push(["e", opts.replyToId, relayHint, "root"]);
  }

  if (opts.mentions) {
    for (const pk of new Set(opts.mentions)) {
      tags.push(["p", pk]);
    }
  }

  if (opts.attachments) {
    for (const att of opts.attachments) {
      tags.push(buildImetaTag(att));
    }
  }

  return {
    kind: KIND_CHAT_MESSAGE,
    created_at: nowSec(),
    tags,
    content: opts.content
  };
}

export function buildMessageEditEvent(opts: {
  channelId: string;
  originalId: string;
  content: string;
}): UnsignedNostrEvent {
  return {
    kind: KIND_MESSAGE_EDIT,
    created_at: nowSec(),
    tags: [
      ["e", opts.originalId],
      ["h", opts.channelId]
    ],
    content: opts.content
  };
}

export function buildReactionEvent(opts: {
  channelId: string;
  targetEventId: string;
  targetPubkey: string;
  emoji: string;
}): UnsignedNostrEvent {
  return {
    kind: KIND_REACTION,
    created_at: nowSec(),
    tags: [
      ["h", opts.channelId],
      ["e", opts.targetEventId],
      ["p", opts.targetPubkey]
    ],
    content: opts.emoji
  };
}

export function buildDeleteEvent(opts: {
  channelId: string;
  eventIds: string[];
  reason?: string;
}): UnsignedNostrEvent {
  const tags: string[][] = [["h", opts.channelId]];
  for (const id of opts.eventIds) {
    tags.push(["e", id]);
  }
  return {
    kind: KIND_DELETION,
    created_at: nowSec(),
    tags,
    content: opts.reason ?? ""
  };
}

export function buildCreateChannelEvent(opts: {
  channelId: string;
  name: string;
  about?: string;
  isPrivate?: boolean;
  isClosed?: boolean;
}): UnsignedNostrEvent {
  const tags: string[][] = [
    ["h", opts.channelId],
    ["name", opts.name]
  ];
  if (opts.about) tags.push(["about", opts.about]);
  if (opts.isPrivate) tags.push(["private"]);
  if (opts.isClosed) tags.push(["closed"]);
  return {
    kind: KIND_CREATE_CHANNEL,
    created_at: nowSec(),
    tags,
    content: ""
  };
}

export function buildJoinChannelEvent(channelId: string, inviteCode?: string): UnsignedNostrEvent {
  const tags: string[][] = [["h", channelId]];
  if (inviteCode) tags.push(["code", inviteCode]);
  return {
    kind: KIND_JOIN_CHANNEL,
    created_at: nowSec(),
    tags,
    content: ""
  };
}

export function buildLeaveChannelEvent(channelId: string): UnsignedNostrEvent {
  return {
    kind: KIND_LEAVE_CHANNEL,
    created_at: nowSec(),
    tags: [["h", channelId]],
    content: ""
  };
}

export function buildAdminPutUserEvent(
  channelId: string,
  pubkey: string,
  role = "member"
): UnsignedNostrEvent {
  return {
    kind: KIND_ADMIN_PUT_USER,
    created_at: nowSec(),
    tags: [
      ["h", channelId],
      ["p", pubkey, role]
    ],
    content: ""
  };
}

export function buildAdminRemoveUserEvent(channelId: string, pubkey: string): UnsignedNostrEvent {
  return {
    kind: KIND_ADMIN_REMOVE_USER,
    created_at: nowSec(),
    tags: [
      ["h", channelId],
      ["p", pubkey]
    ],
    content: ""
  };
}

export function buildAdminEditChannelEvent(opts: {
  channelId: string;
  name?: string;
  about?: string;
  picture?: string;
  isPrivate?: boolean;
  isClosed?: boolean;
}): UnsignedNostrEvent {
  const tags: string[][] = [["h", opts.channelId]];
  if (opts.name !== undefined) tags.push(["name", opts.name]);
  if (opts.about !== undefined) tags.push(["about", opts.about]);
  if (opts.picture !== undefined) tags.push(["picture", opts.picture]);
  if (opts.isPrivate) tags.push(["private"]);
  else if (opts.isPrivate === false) tags.push(["public"]);
  if (opts.isClosed) tags.push(["closed"]);
  else if (opts.isClosed === false) tags.push(["open"]);
  return {
    kind: KIND_ADMIN_EDIT_METADATA,
    created_at: nowSec(),
    tags,
    content: ""
  };
}

export function buildDmChannelEvent(dmId: string, participants: string[]): UnsignedNostrEvent {
  const tags: string[][] = [["d", dmId]];
  for (const pk of new Set(participants)) {
    tags.push(["p", pk]);
  }
  return {
    kind: KIND_DM_CREATE,
    created_at: nowSec(),
    tags,
    content: ""
  };
}

export function buildDmMessageEvent(opts: {
  dmId: string;
  participants: string[];
  encryptedContent: string;
  rootId?: string;
  attachments?: MediaAttachment[];
}): UnsignedNostrEvent {
  const tags: string[][] = [["h", opts.dmId]];
  for (const pk of new Set(opts.participants)) {
    tags.push(["p", pk]);
  }
  if (opts.rootId) tags.push(["e", opts.rootId, "", "root"]);
  if (opts.attachments) {
    for (const att of opts.attachments) tags.push(buildImetaTag(att));
  }
  return {
    kind: KIND_CHAT_MESSAGE,
    created_at: nowSec(),
    tags,
    content: opts.encryptedContent
  };
}

export function buildAppDataEvent(
  dTag: string,
  encryptedContent: string,
  opts?: { tTag?: string; createdAt?: number }
): UnsignedNostrEvent {
  const tags: string[][] = [["d", dTag]];
  if (opts?.tTag) tags.push(["t", opts.tTag]);
  return {
    kind: KIND_APP_DATA,
    created_at: opts?.createdAt ?? nowSec(),
    tags,
    content: encryptedContent
  };
}

/* ==================== Event Parsers ==================== */

function tagVal(tags: string[][], name: string): string | undefined {
  return tags.find((t) => t[0] === name)?.[1];
}

export function parseImetaTags(tags: string[][]): MediaAttachment[] {
  const attachments: MediaAttachment[] = [];
  for (const tag of tags) {
    if (tag[0] !== "imeta") continue;
    const map: Record<string, string> = {};
    for (let i = 1; i < tag.length; i++) {
      const part = tag[i];
      const sp = part.indexOf(" ");
      if (sp > 0) {
        map[part.slice(0, sp)] = part.slice(sp + 1);
      }
    }
    if (!map.url) continue;
    const validSha256 = isValidSha256Hex(map.x) ? map.x.toLowerCase() : undefined;
    const att: MediaAttachment = {
      url: map.url,
      mimeType: map.m ?? "application/octet-stream",
      sha256: validSha256,
      size: map.size ? Number(map.size) : undefined,
      filename: map.filename ?? map.alt ?? map.url.split("/").pop() ?? "attachment",
      dim: map.dim,
      duration: map.duration ? Number(map.duration) : undefined,
      alt: map.alt,
      waveform: map.waveform
        ? map.waveform
            .split(/\s+/)
            .map((n) => Number(n))
            .filter((n) => Number.isFinite(n))
        : undefined
    };
    attachments.push(att);
  }
  return attachments;
}

export function canonicalDmId(participants: string[]): string {
  const sorted = [...new Set(participants.map((p) => p.trim().toLowerCase()))].sort();
  return `dm-${sorted.join("-")}`;
}

export function parseChannelMetadata(event: NostrEvent, communityId: string): Channel | null {
  const id = tagVal(event.tags, "d") ?? tagVal(event.tags, "h");
  if (!id) return null;
  const name = tagVal(event.tags, "name") ?? id;
  const looksLikeDm =
    id.startsWith("dm-") ||
    name.toLowerCase().startsWith("dm-") ||
    event.tags.some((t) => t[0] === "dm") ||
    event.tags.some((t) => t[0] === "t" && t[1]?.toLowerCase() === "dm");
  const participants = looksLikeDm
    ? [
        ...new Set(
          event.tags
            .filter((t) => t[0] === "p" && isValidSha256Hex(t[1]))
            .map((t) => t[1].toLowerCase())
        )
      ].sort()
    : [];
  return {
    id,
    communityId,
    name,
    about: tagVal(event.tags, "about") ?? "",
    picture: tagVal(event.tags, "picture"),
    isPrivate: looksLikeDm || event.tags.some((t) => t[0] === "private"),
    isClosed: looksLikeDm || event.tags.some((t) => t[0] === "closed"),
    isDm: looksLikeDm,
    participants,
    sourceKind: event.kind,
    createdAt: event.created_at,
    lastMessageAt: 0
  };
}

export function parseChannelMembers(event: NostrEvent): { channelId: string; members: ChannelMember[] } | null {
  const channelId = tagVal(event.tags, "d") ?? tagVal(event.tags, "h");
  if (!channelId) return null;
  const members: ChannelMember[] = [];
  for (const t of event.tags) {
    if (t[0] === "p" && t[1]) {
      members.push({ pubkey: t[1], roles: t.slice(2).filter(Boolean) });
    }
  }
  return { channelId, members };
}

export function parseProfile(event: NostrEvent): UserProfile {
  try {
    const raw = JSON.parse(event.content) as Record<string, unknown>;
    return {
      pubkey: event.pubkey,
      display_name: typeof raw.display_name === "string" ? raw.display_name : undefined,
      name: typeof raw.name === "string" ? raw.name : undefined,
      title: typeof raw.title === "string" ? raw.title : undefined,
      about: typeof raw.about === "string" ? raw.about : undefined,
      nip05: typeof raw.nip05 === "string" ? raw.nip05 : undefined,
      picture: typeof raw.picture === "string" ? raw.picture : undefined,
      agent_type: typeof raw.agent_type === "string" ? raw.agent_type : undefined,
      bot: raw.bot === true || typeof raw.agent_type === "string",
      updatedAt: event.created_at
    };
  } catch {
    return { pubkey: event.pubkey, updatedAt: event.created_at };
  }
}

export function parseChatMessage(
  event: NostrEvent,
  communityId: string,
  overrideContent?: string,
  isDm = false
): ChatMessage | null {
  const channelId = tagVal(event.tags, "h") ?? tagVal(event.tags, "d");
  if (!channelId) return null;

  let rootId: string | undefined;
  let replyToId: string | undefined;
  const unmarkedE: string[] = [];

  for (const t of event.tags) {
    if (t[0] !== "e" || !t[1]) continue;
    if (t[3] === "root") rootId = t[1];
    else if (t[3] === "reply") replyToId = t[1];
    else unmarkedE.push(t[1]);
  }
  if (!rootId && unmarkedE.length > 0) {
    rootId = unmarkedE[0];
    if (unmarkedE.length > 1) replyToId = unmarkedE[unmarkedE.length - 1];
  }

  const mentions = event.tags.filter((t) => t[0] === "p" && t[1]).map((t) => t[1]);
  const attachments = parseImetaTags(event.tags);

  return {
    id: event.id,
    communityId,
    channelId,
    pubkey: event.pubkey,
    createdAt: event.created_at,
    content: overrideContent ?? event.content,
    tags: event.tags,
    rootId,
    replyToId,
    mentions,
    attachments,
    isDm
  };
}

export function parseMessageEdit(event: NostrEvent, overrideContent?: string): MessageEdit | null {
  if (event.kind !== KIND_MESSAGE_EDIT) return null;
  const originalId = tagVal(event.tags, "e");
  const channelId = tagVal(event.tags, "h") ?? "";
  if (!originalId) return null;
  return {
    id: event.id,
    originalId,
    channelId,
    pubkey: event.pubkey,
    content: overrideContent ?? event.content,
    createdAt: event.created_at
  };
}

export function parseDmChannel(event: NostrEvent, communityId: string): Channel | null {
  if (event.kind !== KIND_DM_CREATE) return null;
  const id = tagVal(event.tags, "d") ?? tagVal(event.tags, "h") ?? event.id;
  const raw = [event.pubkey, ...event.tags.filter((t) => t[0] === "p" && t[1]).map((t) => t[1])]
    .map((p) => p.trim().toLowerCase())
    .filter((p) => isValidSha256Hex(p));
  const participants = [...new Set(raw)].sort();
  if (participants.length !== 2) return null;
  if (id !== canonicalDmId(participants)) return null;
  return {
    id,
    communityId,
    name: "Direct Message",
    about: "",
    isPrivate: true,
    isClosed: true,
    isDm: true,
    participants,
    sourceKind: KIND_DM_CREATE,
    createdAt: event.created_at,
    lastMessageAt: event.created_at
  };
}

export function parseMembershipNotice(
  event: NostrEvent
): { channelId: string; action: "added" | "removed"; pubkeys: string[] } | null {
  if (event.kind !== KIND_MEMBERSHIP_ADDED && event.kind !== KIND_MEMBERSHIP_REMOVED) return null;
  const channelId = tagVal(event.tags, "h") ?? tagVal(event.tags, "d");
  if (!channelId) return null;
  const pubkeys = event.tags.filter((t) => t[0] === "p" && t[1]).map((t) => t[1]);
  return {
    channelId,
    action: event.kind === KIND_MEMBERSHIP_ADDED ? "added" : "removed",
    pubkeys
  };
}

/**
 * Render a real ISO 18004 scannable QR code SVG (alias kept for callers).
 */
export function renderSimpleQrSvg(data: string, size = 168): string {
  return renderQrSvg(data, size, "M");
}

/**
 * Returns true if `mediaUrl` has the exact same scheme+host+port origin as `relayHttpUrl`.
 */
export function isSameOriginAsRelay(mediaUrl: string, relayHttpUrl?: string | null): boolean {
  if (!mediaUrl || !relayHttpUrl) return false;
  try {
    const a = new URL(mediaUrl);
    const b = new URL(relayHttpUrl);
    return (a.protocol === "https:" || a.protocol === "http:") && a.origin === b.origin;
  } catch {
    return false;
  }
}
