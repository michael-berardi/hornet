import type { BuzzSortRecord, SidebarSortState, SortRegister } from "../types.ts";

export const DEFAULT_SIDEBAR_PLUGIN_ID = "hornet.sidebar-order";
export const WORKSPACE_SORT_DTAG = "channel-workspace-sort";
export const LEGACY_SORT_DTAG = "channel-sort";

export type SidebarSection = "starred" | "channels" | "dms";

const BASE36_5_MOD = 36 ** 5; // 60,466,176
const REGISTER_RE = /^plugin:([^/\s]+)\/v1\.([0-9a-z._-]*)\/order$/;
const HEX16_RE = /^[0-9a-f]{16}$/;
const OLDER_DEVICE = "0".repeat(16);
const MAX_GROUPS = 205;

function makeDeviceId(): string {
  const bytes = new Uint8Array(8);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 8; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const RUNTIME_DEVICE_ID = makeDeviceId();

/**
 * Standard 32-bit FNV-1a hash (unsigned).
 */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Deterministic 5-character lowercase base36 row code from FNV-1a.
 */
export function rowCode(channelId: string): string {
  const value = fnv1a32(channelId) % BASE36_5_MOD;
  return value.toString(36).padStart(5, "0");
}

export interface DecodedRegister {
  pluginId: string;
  version: 1;
  codes: string[];
  raw: string;
}

export function encodeSidebarOrderFromCodes(
  codes: readonly string[],
  pluginId: string = DEFAULT_SIDEBAR_PLUGIN_ID
): string {
  const safePluginId = pluginId.trim() || DEFAULT_SIDEBAR_PLUGIN_ID;
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const code of codes) {
    if (!code || !/^[0-9a-z]{5}$/.test(code) || seen.has(code)) continue;
    seen.add(code);
    deduped.push(code);
  }
  return `plugin:${safePluginId}/v1.${deduped.join("")}/order`;
}

/**
 * Encode an ordered list of channel IDs into Buzz's exact plugin sort register format:
 * `plugin:<id>/v1.<codes>/order`
 */
export function encodeSidebarOrder(
  channelIds: readonly string[],
  pluginId: string = DEFAULT_SIDEBAR_PLUGIN_ID
): string {
  const safePluginId = pluginId.trim() || DEFAULT_SIDEBAR_PLUGIN_ID;
  const seen = new Set<string>();
  const codes: string[] = [];
  for (const id of channelIds) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    codes.push(rowCode(id));
  }
  return `plugin:${safePluginId}/v1.${codes.join("")}/order`;
}

/**
 * Decode a `plugin:<id>/v1.<codes>/order` register string.
 * Accepts concatenated 5-char codes or dot/dash/underscore separated 5-char codes.
 */
export function decodeSidebarOrder(register: unknown): DecodedRegister | null {
  if (typeof register !== "string") return null;
  const trimmed = register.trim();
  const match = REGISTER_RE.exec(trimmed);
  if (!match) return null;

  const pluginId = match[1];
  const body = match[2];
  const codes: string[] = [];

  if (body.length > 0) {
    if (/[._-]/.test(body)) {
      for (const part of body.split(/[._-]+/)) {
        if (part.length === 5 && /^[0-9a-z]{5}$/.test(part)) {
          codes.push(part);
        } else if (part.length > 5 && part.length % 5 === 0 && /^[0-9a-z]+$/.test(part)) {
          for (let i = 0; i < part.length; i += 5) {
            codes.push(part.slice(i, i + 5));
          }
        } else if (part.length > 0) {
          return null;
        }
      }
    } else if (body.length % 5 === 0 && /^[0-9a-z]+$/.test(body)) {
      for (let i = 0; i < body.length; i += 5) {
        codes.push(body.slice(i, i + 5));
      }
    } else {
      return null;
    }
  }

  return { pluginId, version: 1, codes, raw: trimmed };
}

/**
 * Detect any existing `plugin:<id>/v1.<codes>/order` prefix inside a raw string or JSON payload.
 */
export function detectPluginPrefix(payload: string): string | null {
  if (!payload || typeof payload !== "string") return null;
  const direct = decodeSidebarOrder(payload);
  if (direct) return direct.pluginId;

  const embedded = /plugin:([^/\s"']+)\/v1\.[0-9a-z._-]*\/order/.exec(payload);
  return embedded ? embedded[1] : null;
}

/**
 * Merge primary code list with fallback lists, preserving first-seen order.
 */
export function mergeCodeOrders(primary: readonly string[], fallbacks: readonly (readonly string[])[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of [primary, ...fallbacks]) {
    for (const code of list) {
      if (!code || seen.has(code)) continue;
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

/**
 * Apply a decoded register or register string to an array of items with `{ id }`.
 * Matching items appear in register order; new/unlisted items stay stably appended.
 */
export function applySidebarOrder<T extends { id: string }>(
  items: readonly T[],
  registerOrCodes: string | readonly string[]
): T[] {
  let codes: readonly string[];
  if (typeof registerOrCodes === "string") {
    const decoded = decodeSidebarOrder(registerOrCodes);
    if (!decoded || decoded.codes.length === 0) return [...items];
    codes = decoded.codes;
  } else {
    codes = registerOrCodes;
  }

  if (codes.length === 0) return [...items];

  const rank = new Map<string, number>();
  codes.forEach((code, idx) => {
    if (!rank.has(code)) rank.set(code, idx);
  });

  const indexed = items.map((item, originalIndex) => {
    const code = rowCode(item.id);
    const pos = rank.get(code);
    return { item, pos: pos !== undefined ? pos : Number.MAX_SAFE_INTEGER, originalIndex };
  });

  indexed.sort((a, b) => (a.pos !== b.pos ? a.pos - b.pos : a.originalIndex - b.originalIndex));
  return indexed.map((entry) => entry.item);
}

/**
 * Reorder a single item from `draggedId` to before/after `targetId` inside an ordered list.
 */
export function reorderIds(
  orderedIds: readonly string[],
  draggedId: string,
  targetId: string,
  position: "before" | "after" = "before"
): string[] {
  if (draggedId === targetId) return [...orderedIds];
  const next = orderedIds.filter((id) => id !== draggedId);
  const idx = next.indexOf(targetId);
  if (idx < 0) return [...orderedIds];
  const insertAt = position === "after" ? idx + 1 : idx;
  next.splice(insertAt, 0, draggedId);
  return next;
}

/* ==================== Exact Buzz Sort Record (kind 30078) ==================== */

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isRegisterTree(value: unknown): value is { v: 1; g: Record<string, SortRegister> } {
  return (
    isObject(value) &&
    value.v === 1 &&
    isObject(value.g) &&
    Object.keys(value).every((key) => key === "v" || key === "g") &&
    Object.values(value.g).every(
      (reg) =>
        Array.isArray(reg) &&
        reg.length === 3 &&
        Number.isSafeInteger(reg[0]) &&
        typeof reg[1] === "string" &&
        HEX16_RE.test(reg[1])
    )
  );
}

/**
 * Validate and parse an exact Buzz Desktop / web sort record:
 * `{ version: 1, groups: Record<string, unknown>, meta?: { v: 1, g: ... }, pluginSort?: { v: 1, g: ... } }`.
 * Returns null if the value is not a valid Buzz sort record.
 */
export function parseBuzzSortRecord(json: unknown): BuzzSortRecord | null {
  if (
    !isObject(json) ||
    json.version !== 1 ||
    !isObject(json.groups) ||
    (json.meta !== undefined && !isRegisterTree(json.meta)) ||
    (json.pluginSort !== undefined && !isRegisterTree(json.pluginSort))
  ) {
    return null;
  }
  return json as BuzzSortRecord;
}

/**
 * Active plugin sort entries still in force (not superseded by a newer A-Z or Recent choice in `meta`).
 */
function savedPluginModes(record: BuzzSortRecord): [group: string, mode: unknown, at: number][] {
  return Object.entries(record.pluginSort?.g ?? {}).flatMap(([group, [at, by, mode]]) => {
    const base = record.meta?.g[group];
    const current =
      base && base[0] === at && base[1] === by && (base[2] === "alpha" || base[2] === null);
    return current ? [[group, mode, at] as [string, unknown, number]] : [];
  });
}

/**
 * Extract decoded sidebar order registers per group from a BuzzSortRecord,
 * along with any detected plugin prefix (`plugin:<id>/v1.<codes>/order`).
 */
export function extractSidebarOrders(record: BuzzSortRecord): {
  orders: Record<string, string[]>;
  registers: Record<string, string>;
  pluginId: string | null;
} {
  const orders: Record<string, string[]> = {};
  const registers: Record<string, string> = {};
  let pluginId: string | null = null;

  const modes = savedPluginModes(record).sort((a, b) => b[2] - a[2]);
  for (const [group, mode] of modes) {
    const decoded = decodeSidebarOrder(mode);
    if (decoded) {
      orders[group] = decoded.codes;
      registers[group] = decoded.raw;
      if (!pluginId) pluginId = decoded.pluginId;
    }
  }
  return { orders, registers, pluginId };
}

/**
 * Mutate a BuzzSortRecord for one or more sidebar sections, preserving:
 * - Every unknown top-level field
 * - Every other group's sort choice (`alpha`, `recent`, or other plugin registers)
 * - Any foreign `plugin:<id>/v1.<codes>/order` prefix already present in the record
 */
export function setBuzzSidebarOrder(
  record: BuzzSortRecord,
  headCreatedAt: number,
  section: SidebarSection,
  codesOrIds: readonly string[],
  opts?: {
    areCodes?: boolean;
    pluginId?: string;
    nowMs?: number;
    deviceId?: string;
  }
): BuzzSortRecord {
  const nowMs = opts?.nowMs ?? Date.now();
  const deviceId = opts?.deviceId && HEX16_RE.test(opts.deviceId) ? opts.deviceId : RUNTIME_DEVICE_ID;

  const meta: Record<string, SortRegister> = record.meta
    ? { ...record.meta.g }
    : Object.fromEntries(
        Object.entries(record.groups)
          .filter(([, mode]) => mode === "alpha" || mode === "recent")
          .map(([group, mode]) => [group, [headCreatedAt * 1000, OLDER_DEVICE, mode] as SortRegister])
      );

  const modes = savedPluginModes(record).sort((a, b) => b[2] - a[2]);
  const orderModes = modes
    .map(([group, mode]) => ({ group, decoded: decodeSidebarOrder(mode) }))
    .filter((entry): entry is { group: string; decoded: DecodedRegister } => entry.decoded !== null);

  // Preserve any existing foreign plugin prefix from the record
  const preservedPluginId =
    orderModes[0]?.decoded.pluginId ?? opts?.pluginId ?? DEFAULT_SIDEBAR_PLUGIN_ID;

  const sectionCodes = opts?.areCodes
    ? [...codesOrIds]
    : codesOrIds.map((id) => rowCode(id));

  const mergedCodes = mergeCodeOrders(
    sectionCodes,
    orderModes.map((entry) => entry.decoded.codes)
  );
  const encodedMode = encodeSidebarOrderFromCodes(mergedCodes, preservedPluginId);

  const existingStamps = Object.values(meta).map(([stamp]) => stamp + 1);
  const at = Math.max(nowMs, ...existingStamps);

  const pluginSort: Record<string, SortRegister> = Object.fromEntries(
    modes.map(([group]) => [group, record.pluginSort!.g[group]])
  );

  for (const group of new Set<string>([section, ...orderModes.map((e) => e.group)])) {
    meta[group] = [at, deviceId, "alpha"];
    pluginSort[group] = [at, deviceId, encodedMode];
  }

  if (Object.keys(pluginSort).length > MAX_GROUPS) {
    throw new Error("Too many sidebar sections have their own order");
  }

  return {
    ...record,
    version: 1,
    groups: Object.fromEntries(
      Object.entries(meta).flatMap(([group, [, , choice]]) =>
        choice === null ? [] : [[group, choice]]
      )
    ),
    meta: { v: 1, g: meta },
    pluginSort: { v: 1, g: pluginSort }
  };
}

export function createEmptySidebarSortState(
  dTag: "channel-workspace-sort" | "channel-sort" = WORKSPACE_SORT_DTAG,
  pluginId: string = DEFAULT_SIDEBAR_PLUGIN_ID
): SidebarSortState {
  return {
    dTag,
    pluginId,
    starredRegister: "",
    channelsRegister: "",
    dmsRegister: "",
    rawRegister: "",
    format: "buzz",
    updatedAt: 0,
    headCreatedAt: 0,
    record: { version: 1, groups: {} }
  };
}

/**
 * Parse NIP-44 decrypted kind 30078 `channel-workspace-sort` / `channel-sort` payload.
 * Primarily parses Buzz's exact `{ version: 1, groups, meta, pluginSort }` format,
 * while also handling legacy raw `plugin:<id>/v1.<codes>/order` strings gracefully.
 */
export function parseSortPayload(
  plaintext: string,
  dTag: "channel-workspace-sort" | "channel-sort" = WORKSPACE_SORT_DTAG,
  createdAt = 0
): SidebarSortState | null {
  if (!plaintext || typeof plaintext !== "string") return null;
  const trimmed = plaintext.trim();
  if (!trimmed) return null;

  // 1. Legacy raw register string
  const direct = decodeSidebarOrder(trimmed);
  if (direct) {
    return {
      dTag,
      pluginId: direct.pluginId,
      starredRegister: direct.raw,
      channelsRegister: direct.raw,
      dmsRegister: direct.raw,
      rawRegister: direct.raw,
      format: "raw",
      updatedAt: createdAt,
      headCreatedAt: createdAt
    };
  }

  // 2. JSON payload: exact Buzz SortRecord
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const buzzRecord = parseBuzzSortRecord(parsed);
    if (buzzRecord) {
      const { registers, pluginId } = extractSidebarOrders(buzzRecord);
      const detected = pluginId ?? detectPluginPrefix(trimmed) ?? DEFAULT_SIDEBAR_PLUGIN_ID;
      const starredRegister = registers.starred ?? "";
      const channelsRegister = registers.channels ?? "";
      const dmsRegister = registers.dms ?? "";
      const rawRegister = channelsRegister || starredRegister || dmsRegister || Object.values(registers)[0] || "";
      return {
        dTag,
        pluginId: detected,
        starredRegister,
        channelsRegister,
        dmsRegister,
        rawRegister,
        format: "buzz",
        updatedAt: createdAt,
        headCreatedAt: createdAt,
        record: buzzRecord
      };
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Serialize SidebarSortState back to NIP-44 kind 30078 plaintext in exact Buzz format,
 * preserving any foreign `plugin:<id>/v1.<codes>/order` prefix, unknown fields, and
 * non-order group choices.
 */
export function serializeSortPayload(
  state: SidebarSortState,
  updatedIds?: {
    section?: SidebarSection;
    ids?: readonly string[];
    starred?: readonly string[];
    channels?: readonly string[];
    dms?: readonly string[];
    all?: readonly string[];
  },
  nowMs = Date.now()
): { plaintext: string; nextState: SidebarSortState; createdAt: number } {
  const pluginId = state.pluginId || DEFAULT_SIDEBAR_PLUGIN_ID;
  const headCreatedAt = state.headCreatedAt ?? state.updatedAt ?? 0;
  const nextCreatedAt = Math.max(Math.floor(nowMs / 1000), headCreatedAt + 1);

  if (state.format === "raw") {
    const combined =
      updatedIds?.all ??
      updatedIds?.ids ?? [
        ...(updatedIds?.starred ?? []),
        ...(updatedIds?.channels ?? []),
        ...(updatedIds?.dms ?? [])
      ];
    const register =
      combined.length > 0
        ? encodeSidebarOrder(combined, pluginId)
        : state.rawRegister || encodeSidebarOrder([], pluginId);

    const nextState: SidebarSortState = {
      ...state,
      dTag: WORKSPACE_SORT_DTAG,
      pluginId,
      starredRegister: register,
      channelsRegister: register,
      dmsRegister: register,
      rawRegister: register,
      updatedAt: nextCreatedAt,
      headCreatedAt: nextCreatedAt
    };
    return { plaintext: register, nextState, createdAt: nextCreatedAt };
  }

  let record: BuzzSortRecord = state.record ?? { version: 1, groups: {} };

  if (updatedIds?.section && updatedIds.ids) {
    record = setBuzzSidebarOrder(record, headCreatedAt, updatedIds.section, updatedIds.ids, {
      pluginId,
      nowMs
    });
  } else {
    // Apply each provided section while preserving foreign prefix and other groups
    const sections: [SidebarSection, readonly string[] | undefined][] = [
      ["starred", updatedIds?.starred],
      ["channels", updatedIds?.channels],
      ["dms", updatedIds?.dms]
    ];
    let stampMs = nowMs;
    for (const [sec, ids] of sections) {
      if (ids !== undefined) {
        record = setBuzzSidebarOrder(record, headCreatedAt, sec, ids, {
          pluginId,
          nowMs: stampMs
        });
        stampMs += 1;
      }
    }
  }

  const { registers, pluginId: resolvedPluginId } = extractSidebarOrders(record);
  const finalPluginId = resolvedPluginId ?? pluginId;
  const starredRegister = registers.starred ?? state.starredRegister;
  const channelsRegister = registers.channels ?? state.channelsRegister;
  const dmsRegister = registers.dms ?? state.dmsRegister;

  const nextState: SidebarSortState = {
    ...state,
    dTag: WORKSPACE_SORT_DTAG,
    pluginId: finalPluginId,
    starredRegister,
    channelsRegister,
    dmsRegister,
    rawRegister: channelsRegister || starredRegister || dmsRegister,
    format: "buzz",
    updatedAt: nextCreatedAt,
    headCreatedAt: nextCreatedAt,
    record
  };

  return {
    plaintext: JSON.stringify(record),
    nextState,
    createdAt: nextCreatedAt
  };
}
