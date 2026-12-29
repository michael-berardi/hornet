import type { ChatMessage, ReadStateData, StarEntry, StarStore } from "../types.ts";

export const READ_STATE_T_TAG = "read-state";
export const READ_STATE_CLIENT_ID = "hornet-desktop";
export const READ_RETENTION_SECONDS = 30 * 24 * 60 * 60;
export const CHANNEL_STARS_DTAG = "channel-stars";

const READ_STATE_DTAG_RE = /^read-state:[0-9a-f]{32}$/;
const MAX_READ_CONTEXTS = 10_000;
const MAX_STAR_ENTRIES = 500;

/* ==================== Minimal Pure-TS SHA-256 (for deterministic read-state d-tag) ==================== */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 9 + 63) & ~63);
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < padLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, "0"))
    .join("");
}

function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length;
}

/* ==================== NIP-RS Read State (kind 30078, d=read-state:<32-hex>, t=read-state) ==================== */

export function hornetReadTag(selfPubkey: string): string {
  const digest = sha256Hex(`${READ_STATE_CLIENT_ID}:${selfPubkey.trim().toLowerCase()}`);
  return `read-state:${digest.slice(0, 32)}`;
}

export function extractReadStateTag(tags: string[][]): string | null {
  const dTags = tags.filter((t) => t[0] === "d");
  const tTags = tags.filter((t) => t[0] === "t" && t[1] === READ_STATE_T_TAG);
  if (dTags.length !== 1 || tTags.length !== 1) return null;
  const d = dTags[0][1] ?? "";
  return READ_STATE_DTAG_RE.test(d) ? d : null;
}

export function createEmptyReadState(): ReadStateData {
  return { read: {}, unread: {} };
}

/**
 * Filter out read timestamps older than the 30-day NIP-RS retention window.
 */
export function freshReadTimes(times: Record<string, number>, nowMs = Date.now()): Record<string, number> {
  const oldest = Math.floor(nowMs / 1000) - READ_RETENTION_SECONDS;
  const out: Record<string, number> = {};
  for (const [k, ts] of Object.entries(times)) {
    if (Number.isInteger(ts) && ts > oldest && ts <= 0xffffffff) {
      out[k] = ts;
    }
  }
  return out;
}

/**
 * Parse NIP-44 decrypted kind 30078 `read-state:<32-hex>` payload:
 * `{ v: 1, client_id: string, contexts: Record<string, number> }`.
 * Returns null if the payload is not valid NIP-RS format.
 */
export function parseReadStatePayload(plaintext: string): Record<string, number> | null {
  if (!plaintext || typeof plaintext !== "string") return null;
  try {
    const blob = JSON.parse(plaintext) as Record<string, unknown>;
    if (!blob || typeof blob !== "object" || Array.isArray(blob)) return null;
    if (blob.v !== 1) return null;
    const clientId = blob.client_id;
    if (typeof clientId !== "string" || clientId.length < 1 || [...clientId].length > 64) {
      return null;
    }
    const contexts = blob.contexts;
    if (!contexts || typeof contexts !== "object" || Array.isArray(contexts)) return null;
    const entries = Object.entries(contexts as Record<string, unknown>);
    if (entries.length > MAX_READ_CONTEXTS) return null;

    const times: Record<string, number> = {};
    for (const [key, ts] of entries) {
      if (/^(ov_|esc:)/.test(key) || utf8Length(key) > 256) continue;
      if (typeof ts === "number" && Number.isInteger(ts) && ts >= 0 && ts <= 0xffffffff) {
        times[key] = ts;
      }
    }
    return times;
  } catch {
    return null;
  }
}

/**
 * Serialize Hornet's read-state payload in exact Buzz NIP-RS format with 30-day retention.
 */
export function serializeReadStatePayload(
  times: Record<string, number>,
  nowMs = Date.now()
): string {
  return JSON.stringify({
    v: 1,
    client_id: READ_STATE_CLIENT_ID,
    contexts: freshReadTimes(times, nowMs)
  });
}

/**
 * Monotonic max merge for timestamp maps.
 */
export function mergeTimestampMaps(
  local: Record<string, number>,
  remote: Record<string, number>
): Record<string, number> {
  let merged = local;
  for (const [id, ts] of Object.entries(remote)) {
    if (typeof ts !== "number" || !Number.isFinite(ts) || ts < 0) continue;
    const floored = Math.floor(ts);
    if (floored <= (merged[id] ?? 0)) continue;
    if (merged === local) merged = { ...local };
    merged[id] = floored;
  }
  return merged;
}

/**
 * Merge local and remote read/unread states and reconcile:
 * - Both `read` and `unread` merge monotonically via max timestamp.
 * - Any explicit unread marker whose timestamp <= read timestamp is pruned (already read).
 */
export function mergeReadState(local: ReadStateData, remote: Partial<ReadStateData>): ReadStateData {
  const read = mergeTimestampMaps(local.read, remote.read ?? {});
  const rawUnread = mergeTimestampMaps(local.unread, remote.unread ?? {});
  const unread: Record<string, number> = {};

  for (const [id, unreadAt] of Object.entries(rawUnread)) {
    const readAt = read[id] ?? 0;
    if (unreadAt > readAt) {
      unread[id] = unreadAt;
    }
  }

  return { read, unread };
}

export function markChannelRead(
  state: ReadStateData,
  channelId: string,
  timestamp: number
): ReadStateData {
  const ts = Math.max(Math.floor(timestamp), state.read[channelId] ?? 0);
  const nextRead = { ...state.read, [channelId]: ts };
  const nextUnread = { ...state.unread };
  if ((nextUnread[channelId] ?? 0) <= ts) {
    delete nextUnread[channelId];
  }
  return { read: nextRead, unread: nextUnread };
}

export function markChannelUnread(
  state: ReadStateData,
  channelId: string,
  timestamp: number
): ReadStateData {
  const floorTs = Math.max(Math.floor(timestamp), (state.read[channelId] ?? 0) + 1);
  return {
    read: { ...state.read },
    unread: { ...state.unread, [channelId]: floorTs }
  };
}

export function computeChannelUnread(
  channelId: string,
  messages: readonly ChatMessage[],
  state: ReadStateData,
  myPubkey: string | null
): { unreadCount: number; mentionCount: number; manuallyUnread: boolean } {
  const readAt = state.read[channelId] ?? 0;
  const unreadMarker = state.unread[channelId] ?? 0;
  const manuallyUnread = unreadMarker > readAt;

  let unreadCount = 0;
  let mentionCount = 0;

  for (const msg of messages) {
    if (msg.deleted) continue;
    if (msg.pubkey === myPubkey) continue;
    if (msg.createdAt > readAt) {
      unreadCount++;
      if (myPubkey && msg.mentions.includes(myPubkey)) {
        mentionCount++;
      }
    }
  }

  if (manuallyUnread && unreadCount === 0) {
    unreadCount = 1;
  }

  return { unreadCount, mentionCount, manuallyUnread };
}

/* ==================== Buzz Channel Stars (kind 30078, d=channel-stars) ==================== */

/** Older Buzz versions wrote seconds; current ones write milliseconds. */
function starToMillis(updatedAt: number): number {
  return updatedAt >= 1e9 && updatedAt < 1e10 ? updatedAt * 1000 : updatedAt;
}

/**
 * Parse Buzz's exact `channel-stars` record:
 * `{ version: 1, channels: { [id]: { starred: boolean, updatedAt: number } } }`.
 * Returns null if the record is not in the known format.
 */
export function parseChannelStarsRecord(plaintext: string): StarStore | null {
  if (!plaintext || typeof plaintext !== "string") return null;
  try {
    const json = JSON.parse(plaintext) as unknown;
    if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
    const { version, channels } = json as { version?: unknown; channels?: unknown };
    if (
      version !== 1 ||
      typeof channels !== "object" ||
      channels === null ||
      Array.isArray(channels)
    ) {
      return null;
    }
    const store: StarStore = {};
    for (const [id, value] of Object.entries(channels as Record<string, unknown>)) {
      const entry = value as Partial<StarEntry> | null;
      if (
        typeof entry?.starred !== "boolean" ||
        typeof entry.updatedAt !== "number" ||
        !Number.isFinite(entry.updatedAt) ||
        entry.updatedAt < 0
      ) {
        return null;
      }
      store[id] = { starred: entry.starred, updatedAt: entry.updatedAt };
    }
    return store;
  } catch {
    return null;
  }
}

/**
 * Monotonic merge by `updatedAt` (ms). Never overwrites newer or unknown entries.
 */
export function mergeChannelStars(a: StarStore, b: StarStore): StarStore {
  const merged: StarStore = { ...a };
  for (const [id, entry] of Object.entries(b)) {
    if (!merged[id] || starToMillis(entry.updatedAt) > starToMillis(merged[id].updatedAt)) {
      merged[id] = entry;
    }
  }
  return merged;
}

/**
 * Set starred status for one or more channel IDs while preserving all other entries.
 * Stamps `updatedAt` monotonically newer than any replaced entry.
 */
export function setChannelStars(
  store: StarStore,
  channelIds: readonly string[],
  starred: boolean,
  nowMs = Date.now()
): StarStore {
  const next: StarStore = { ...store };
  let changed = false;
  for (const id of channelIds) {
    if (!id) continue;
    const current = next[id];
    if ((current?.starred ?? false) === starred) continue;
    next[id] = {
      starred,
      updatedAt: current ? Math.max(nowMs, starToMillis(current.updatedAt) + 1) : nowMs
    };
    changed = true;
  }
  if (!changed) return store;

  const ids = Object.keys(next);
  if (ids.length > MAX_STAR_ENTRIES) {
    const cleared = ids
      .filter((id) => !next[id].starred && !channelIds.includes(id))
      .sort((a, b) => starToMillis(next[a].updatedAt) - starToMillis(next[b].updatedAt));
    for (const id of cleared.slice(0, ids.length - MAX_STAR_ENTRIES)) {
      delete next[id];
    }
    if (Object.keys(next).length > MAX_STAR_ENTRIES) {
      throw new Error(`You can star up to ${MAX_STAR_ENTRIES} conversations.`);
    }
  }
  return next;
}

export function serializeChannelStarsRecord(store: StarStore): string {
  return JSON.stringify({
    version: 1,
    channels: store
  });
}

export function starredChannelIds(store: StarStore): string[] {
  return Object.keys(store).filter((id) => store[id].starred);
}
