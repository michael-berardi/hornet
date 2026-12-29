import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  applySidebarOrder,
  decodeSidebarOrder,
  DEFAULT_SIDEBAR_PLUGIN_ID,
  detectPluginPrefix,
  encodeSidebarOrder,
  extractSidebarOrders,
  fnv1a32,
  LEGACY_SORT_DTAG,
  parseBuzzSortRecord,
  parseSortPayload,
  reorderIds,
  rowCode,
  serializeSortPayload,
  setBuzzSidebarOrder,
  WORKSPACE_SORT_DTAG
} from "../web/src/protocol/sidebarOrder.ts";

import {
  CHANNEL_STARS_DTAG,
  computeChannelUnread,
  createEmptyReadState,
  extractReadStateTag,
  freshReadTimes,
  hornetReadTag,
  markChannelRead,
  markChannelUnread,
  mergeChannelStars,
  mergeReadState,
  parseChannelStarsRecord,
  parseReadStatePayload,
  READ_RETENTION_SECONDS,
  READ_STATE_CLIENT_ID,
  READ_STATE_T_TAG,
  serializeChannelStarsRecord,
  serializeReadStatePayload,
  setChannelStars,
  starredChannelIds
} from "../web/src/protocol/readState.ts";

import { renderMarkdown, sanitizeUrl } from "../web/src/protocol/markdown.ts";

import {
  buildAdminEditChannelEvent,
  buildAdminPutUserEvent,
  buildAdminRemoveUserEvent,
  buildAppDataEvent,
  buildAuthEvent,
  buildChatMessageEvent,
  buildCreateChannelEvent,
  buildDeleteEvent,
  buildDmChannelEvent,
  buildDmMessageEvent,
  buildJoinChannelEvent,
  buildLeaveChannelEvent,
  buildMessageEditEvent,
  buildProfileEvent,
  buildReactionEvent,
  encodeQrMatrix,
  isSameOriginAsRelay,
  isValidSha256Hex,
  KIND_ADMIN_EDIT_METADATA,
  KIND_ADMIN_PUT_USER,
  KIND_ADMIN_REMOVE_USER,
  KIND_APP_DATA,
  KIND_AUTH,
  KIND_CHANNEL_MEMBERS,
  KIND_CHANNEL_METADATA,
  KIND_CHAT_MESSAGE,
  KIND_CREATE_CHANNEL,
  KIND_DELETION,
  KIND_DM_CREATE,
  KIND_JOIN_CHANNEL,
  KIND_LEAVE_CHANNEL,
  KIND_MEMBERSHIP_ADDED,
  KIND_MEMBERSHIP_REMOVED,
  KIND_MESSAGE_EDIT,
  KIND_PROFILE,
  KIND_REACTION,
  parseChannelMembers,
  parseChannelMetadata,
  parseChatMessage,
  parseCommunityLink,
  parseDmChannel,
  buildImetaTag,
  parseImetaTags,
  parseMembershipNotice,
  parseMessageEdit,
  parseProfile,
  renderQrSvg
} from "../web/src/protocol/nostr.ts";

import { computeFormatBits, computeVersionBits } from "../web/src/protocol/qr.ts";
import { RelayManager } from "../web/src/relayClient.ts";
import { HornetStore } from "../web/src/store.ts";
import { PluginHost } from "../web/src/plugins.ts";
import { resetNativeBridgeForTest, hasNativeBridge } from "../web/src/ipc.ts";
import { canAutoLoadImageUrl, renderAttachment } from "../web/src/ui/chat.ts";
import { createDemoBundle } from "../web/src/demoData.ts";

/* ==================== 1. Buzz Sidebar Order Codec & Wire Format ==================== */

test("sidebarOrder: FNV-1a produces deterministic 5-char base36 row codes", () => {
  const c1 = rowCode("general");
  const c2 = rowCode("engineering");
  assert.equal(c1.length, 5);
  assert.equal(c2.length, 5);
  assert.match(c1, /^[0-9a-z]{5}$/);
  assert.match(c2, /^[0-9a-z]{5}$/);
  assert.equal(c1, rowCode("general"));
  assert.notEqual(c1, c2);
  assert.equal(fnv1a32(""), 0x811c9dc5);
});

test("sidebarOrder: exact Buzz groups/meta/pluginSort format & foreign plugin prefix preservation", () => {
  const foreignId = "org.example.custom-sort";
  const foreignMode = encodeSidebarOrder(["general", "design", "engineering"], foreignId);
  const deviceHex = "0123456789abcdef";

  const buzzRecord = {
    version: 1,
    groups: {
      channels: "alpha",
      dms: "recent",
      archive: "alpha"
    },
    meta: {
      v: 1,
      g: {
        channels: [1700000000000, deviceHex, "alpha"],
        dms: [1700000000500, deviceHex, "recent"],
        archive: [1700000000200, deviceHex, "alpha"]
      }
    },
    pluginSort: {
      v: 1,
      g: {
        channels: [1700000000000, deviceHex, foreignMode],
        archive: [1700000000200, deviceHex, "plugin:other.plugin/v2.custom"]
      }
    },
    extraUnknownField: { keepMe: true }
  };

  // Strict Buzz record parsing
  const parsedRec = parseBuzzSortRecord(buzzRecord);
  assert.ok(parsedRec);
  const extracted = extractSidebarOrders(parsedRec);
  assert.equal(extracted.pluginId, foreignId);
  assert.deepEqual(extracted.orders.channels, ["general", "design", "engineering"].map(rowCode));

  // Parse via parseSortPayload
  const parsed = parseSortPayload(JSON.stringify(buzzRecord), WORKSPACE_SORT_DTAG, 1700000001);
  assert.ok(parsed);
  assert.equal(parsed.format, "buzz");
  assert.equal(parsed.pluginId, foreignId);
  assert.equal(parsed.channelsRegister, foreignMode);

  // Reorder channels and re-serialize: MUST emit exact Buzz {version:1, groups, meta, pluginSort},
  // preserve foreign plugin:<id> prefix, preserve `dms: "recent"`, preserve `archive`'s foreign plugin,
  // and preserve `extraUnknownField`!
  const reordered = reorderIds(["general", "design", "engineering"], "engineering", "general", "before");
  assert.deepEqual(reordered, ["engineering", "general", "design"]);

  const { plaintext, nextState } = serializeSortPayload(
    parsed,
    { section: "channels", ids: reordered },
    1700000010000
  );
  assert.equal(nextState.pluginId, foreignId);
  assert.equal(nextState.dTag, WORKSPACE_SORT_DTAG);

  const wire = JSON.parse(plaintext);
  assert.equal(wire.version, 1);
  assert.equal(wire.groups.dms, "recent");
  assert.equal(wire.groups.channels, "alpha");
  assert.deepEqual(wire.extraUnknownField, { keepMe: true });
  assert.equal(wire.meta.v, 1);
  assert.equal(wire.pluginSort.v, 1);
  assert.equal(wire.pluginSort.g.archive[2], "plugin:other.plugin/v2.custom");

  const updatedMode = wire.pluginSort.g.channels[2];
  assert.ok(
    typeof updatedMode === "string" && updatedMode.startsWith(`plugin:${foreignId}/v1.`),
    `Expected foreign prefix preserved, got: ${String(updatedMode)}`
  );
  assert.ok(updatedMode.endsWith("/order"));

  // Apply updated register to channel list
  const sorted = applySidebarOrder(
    [{ id: "general" }, { id: "releases" }, { id: "design" }, { id: "engineering" }],
    updatedMode
  );
  assert.deepEqual(
    sorted.map((c) => c.id),
    ["engineering", "general", "design", "releases"]
  );

  // Also test setBuzzSidebarOrder directly when meta is missing (legacy groups-only record)
  const legacyOnly = { version: 1, groups: { dms: "recent" } };
  const upgraded = setBuzzSidebarOrder(legacyOnly, 1700000000, "starred", ["eng", "gen"], {
    nowMs: 1700000050000
  });
  assert.equal(upgraded.groups.dms, "recent");
  assert.equal(upgraded.groups.starred, "alpha");
  assert.ok(upgraded.meta?.g.dms[2] === "recent");
  assert.ok(String(upgraded.pluginSort?.g.starred[2]).startsWith(`plugin:${DEFAULT_SIDEBAR_PLUGIN_ID}/v1.`));
});

test("sidebarOrder: legacy raw register and malformed input handling", () => {
  const foreignId = "buzz.workspace-sort";
  const foreignReg = encodeSidebarOrder(["general", "design"], foreignId);
  assert.equal(detectPluginPrefix(foreignReg), foreignId);
  const parsedRaw = parseSortPayload(foreignReg, LEGACY_SORT_DTAG, 1700000000);
  assert.ok(parsedRaw);
  assert.equal(parsedRaw.pluginId, foreignId);

  const c1 = rowCode("alpha");
  const c2 = rowCode("beta");
  const dashed = decodeSidebarOrder(`plugin:other.sort/v1.${c1}-${c2}/order`);
  assert.ok(dashed);
  assert.deepEqual(dashed.codes, [c1, c2]);

  assert.equal(decodeSidebarOrder("invalid-register"), null);
  assert.equal(decodeSidebarOrder("plugin:bad/v1.abc/order"), null);
  assert.equal(parseSortPayload("{not-json"), null);
  assert.equal(parseBuzzSortRecord({ version: 2, groups: {} }), null);
});

/* ==================== 2. Buzz Stars & NIP-RS Read State ==================== */

test("stars: exact Buzz {version:1, channels:{[id]:{starred,updatedAt}}} with monotonic merge", () => {
  const raw = JSON.stringify({
    version: 1,
    channels: {
      general: { starred: true, updatedAt: 1700000005000 },
      engineering: { starred: false, updatedAt: 1700000010000 },
      legacySec: { starred: true, updatedAt: 1700000002 } // seconds format compat
    }
  });
  const parsed = parseChannelStarsRecord(raw);
  assert.ok(parsed);
  assert.equal(parsed.general.starred, true);
  assert.equal(parsed.engineering.starred, false);

  // Invalid formats MUST return null so unknown/newer data is never overwritten
  assert.equal(parseChannelStarsRecord(JSON.stringify({ v: 1, stars: ["general"] })), null);
  assert.equal(parseChannelStarsRecord(JSON.stringify({ version: 2, channels: {} })), null);
  assert.equal(
    parseChannelStarsRecord(JSON.stringify({ version: 1, channels: { a: { starred: "yes", updatedAt: 1 } } })),
    null
  );

  // Monotonic merge preserves newer & unknown entries from both devices
  const deviceB = {
    general: { starred: false, updatedAt: 1700000004000 }, // older than 1700000005000 -> ignored
    engineering: { starred: true, updatedAt: 1700000020000 }, // newer -> wins
    unknownFromMobile: { starred: true, updatedAt: 1700000001000 } // preserved!
  };
  const merged = mergeChannelStars(parsed, deviceB);
  assert.equal(merged.general.starred, true);
  assert.equal(merged.engineering.starred, true);
  assert.equal(merged.unknownFromMobile.starred, true);
  assert.equal(merged.legacySec.starred, true);

  // Toggling one channel preserves unknown entries and stamps strictly newer updatedAt
  const toggled = setChannelStars(merged, ["general"], false, 1700000001000);
  assert.equal(toggled.general.starred, false);
  assert.ok(toggled.general.updatedAt > 1700000005000);
  assert.equal(toggled.unknownFromMobile.starred, true);

  // Wire serialization round-trip
  const wireStr = serializeChannelStarsRecord(toggled);
  const wireObj = JSON.parse(wireStr);
  assert.equal(wireObj.version, 1);
  assert.equal(wireObj.channels.general.starred, false);
  assert.equal(wireObj.channels.unknownFromMobile.starred, true);
  assert.deepEqual(parseChannelStarsRecord(wireStr), toggled);
  assert.deepEqual(
    starredChannelIds(toggled).sort(),
    ["engineering", "legacySec", "unknownFromMobile"]
  );
});

test("readState: exact NIP-RS read-state:<32-hex> contexts, 30-day retention, and multi-client merge", () => {
  const pubkey = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
  const dTag = hornetReadTag(pubkey);
  assert.match(dTag, /^read-state:[0-9a-f]{32}$/);
  assert.equal(dTag, hornetReadTag(pubkey.toUpperCase()));

  assert.equal(extractReadStateTag([["d", dTag], ["t", READ_STATE_T_TAG]]), dTag);
  assert.equal(extractReadStateTag([["d", "read-state:short"], ["t", READ_STATE_T_TAG]]), null);
  assert.equal(extractReadStateTag([["d", dTag]]), null); // missing t=read-state

  const nowSec = 1750000000;
  const nowMs = nowSec * 1000;
  const expiredTs = nowSec - READ_RETENTION_SECONDS - 10;
  const freshTs = nowSec - 100;

  const serialized = serializeReadStatePayload(
    { general: freshTs, stale: expiredTs, "thread:root1": freshTs - 5 },
    nowMs
  );
  const wire = JSON.parse(serialized);
  assert.equal(wire.v, 1);
  assert.equal(wire.client_id, READ_STATE_CLIENT_ID);
  assert.equal(wire.client_id, "hornet-desktop");
  assert.equal(wire.contexts.general, freshTs);
  assert.equal(wire.contexts["thread:root1"], freshTs - 5);
  assert.equal(wire.contexts.stale, undefined); // 30-day retention pruned

  // Parsing skips ov_ / esc: internal bookkeeping keys and rejects malformed payloads
  const fromOtherClient = JSON.stringify({
    v: 1,
    client_id: "other-desktop",
    contexts: {
      general: freshTs + 50,
      design: freshTs,
      ov_design: freshTs + 10,
      "esc:design": freshTs + 20
    }
  });
  const parsedOther = parseReadStatePayload(fromOtherClient);
  assert.ok(parsedOther);
  assert.equal(parsedOther.general, freshTs + 50);
  assert.equal(parsedOther.design, freshTs);
  assert.equal(parsedOther.ov_design, undefined);
  assert.equal(parsedOther["esc:design"], undefined);
  assert.equal(parseReadStatePayload(JSON.stringify({ v: 2, channels: {} })), null);

  // Merge across Hornet + other client records monotonically
  const local = mergeReadState(createEmptyReadState(), { read: parseReadStatePayload(serialized) ?? {} });
  const merged = mergeReadState(local, { read: parsedOther });
  assert.equal(merged.read.general, freshTs + 50);
  assert.equal(merged.read.design, freshTs);
  assert.equal(merged.read["thread:root1"], freshTs - 5);
  assert.deepEqual(freshReadTimes({ a: expiredTs, b: freshTs }, nowMs), { b: freshTs });
});

test("readState: computeChannelUnread counts messages, mentions, and manual unread", () => {
  const me = "me-pubkey";
  let rs = createEmptyReadState();
  rs = markChannelRead(rs, "eng", 100);

  const msgs = [
    { id: "1", communityId: "c", channelId: "eng", pubkey: "other", createdAt: 90, content: "old", tags: [], mentions: [], attachments: [] },
    { id: "2", communityId: "c", channelId: "eng", pubkey: me, createdAt: 110, content: "self", tags: [], mentions: [], attachments: [] },
    { id: "3", communityId: "c", channelId: "eng", pubkey: "other", createdAt: 120, content: "ping", tags: [], mentions: [me], attachments: [] },
    { id: "4", communityId: "c", channelId: "eng", pubkey: "other", createdAt: 130, content: "deleted", tags: [], mentions: [me], attachments: [], deleted: true },
    { id: "5", communityId: "c", channelId: "eng", pubkey: "other", createdAt: 140, content: "hi", tags: [], mentions: [], attachments: [] }
  ];

  const stats = computeChannelUnread("eng", msgs, rs, me);
  assert.equal(stats.unreadCount, 2);
  assert.equal(stats.mentionCount, 1);
  assert.equal(stats.manuallyUnread, false);

  rs = markChannelRead(rs, "eng", 200);
  assert.equal(computeChannelUnread("eng", msgs, rs, me).unreadCount, 0);

  rs = markChannelUnread(rs, "eng", 205);
  const manual = computeChannelUnread("eng", msgs, rs, me);
  assert.equal(manual.unreadCount, 1);
  assert.equal(manual.manuallyUnread, true);
});

/* ==================== 3. Markdown Renderer & XSS Sanitization ==================== */

test("markdown: strips XSS payloads and dangerous URIs while rendering safe GFM", () => {
  const xssPayloads = [
    `<script>alert(1)</script>`,
    `<img src=x onerror="alert(1)">`,
    `<svg/onload=alert(1)>`,
    `[evil](javascript:alert(1))`,
    `[evil2](data:text/html,<script>alert(1)</script>)`,
    `[evil3](vbscript:msgbox(1))`
  ];

  for (const payload of xssPayloads) {
    const html = renderMarkdown(payload);
    assert.ok(!html.includes("<script"), `Unsanitized <script> in: ${html}`);
    assert.ok(!html.includes("<img"), `Unsanitized <img> in: ${html}`);
    assert.ok(!html.includes("<svg"), `Unsanitized <svg> in: ${html}`);
    assert.ok(!/href="javascript:/i.test(html), `Unsanitized javascript: href in: ${html}`);
    assert.ok(!/href="data:/i.test(html), `Unsanitized data: href in: ${html}`);
    assert.ok(!/href="vbscript:/i.test(html), `Unsanitized vbscript: href in: ${html}`);
  }

  assert.equal(sanitizeUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeUrl("https://example.org/docs"), "https://example.org/docs");
  assert.equal(sanitizeUrl("hornet://join?relay=wss://relay.example.org"), "hornet://join?relay=wss://relay.example.org");

  const rendered = renderMarkdown("## Release Notes\nHello **world** and `inline` with [Safe](https://example.org) @nova in #engineering");
  assert.ok(rendered.includes("<h2"));
  assert.ok(rendered.includes("<strong>world</strong>"));
  assert.ok(rendered.includes('<code class="md-inline-code">inline</code>'));
  assert.ok(rendered.includes("md-channel-pill"));
});

/* ==================== 4. Security: imeta x hex validation & Off-Relay Image Privacy ==================== */

test("security: imeta x strictly validated as 64-char hex (drops invalid hashes)", () => {
  const validHash = "ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
  assert.equal(isValidSha256Hex(validHash), true);
  assert.equal(isValidSha256Hex("deadbeef"), false);
  assert.equal(isValidSha256Hex("../etc/passwd".padEnd(64, "a")), false);
  assert.equal(isValidSha256Hex("g".repeat(64)), false);

  const parsed = parseImetaTags([
    ["imeta", "url https://relay.example.org/ok.png", "m image/png", `x ${validHash}`],
    ["imeta", "url https://relay.example.org/bad1.png", "m image/png", "x deadbeef"],
    ["imeta", "url https://relay.example.org/bad2.png", "m image/png", "x ../../evil/path"]
  ]);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].sha256, validHash.toLowerCase());
  assert.equal(parsed[1].sha256, undefined);
  assert.equal(parsed[2].sha256, undefined);
});

test("security: off-relay external images render click-to-load privacy placeholder, never passive <img>", () => {
  assert.equal(isSameOriginAsRelay("https://relay.example.org/blob/1.png", "https://relay.example.org"), true);
  assert.equal(isSameOriginAsRelay("https://tracker.evil.example/pixel.png", "https://relay.example.org"), false);

  assert.equal(canAutoLoadImageUrl("https://tracker.evil.example/pixel.png", "https://relay.example.org", undefined, false), false);
  assert.equal(canAutoLoadImageUrl("https://relay.example.org/blob/1.png", "https://relay.example.org", undefined, false), true);
  assert.equal(canAutoLoadImageUrl("https://tracker.evil.example/pixel.png", "https://relay.example.org", undefined, true), true);
  assert.equal(canAutoLoadImageUrl("data:image/png;base64,AAAA", "https://relay.example.org", undefined, false), true);

  const store = new HornetStore();
  store.state.communities = [
    { id: "c1", name: "Test", relayUrl: "wss://relay.example.org", httpUrl: "https://relay.example.org", addedAt: 1 }
  ];

  const externalAtt = {
    url: "https://tracker.evil.example/pixel.png",
    mimeType: "image/png",
    filename: "pixel.png",
    size: 2048
  };

  // Before click: MUST NOT contain <img src=...>, MUST render privacy placeholder button
  const hiddenHtml = renderAttachment(externalAtt, store, "c1");
  assert.ok(!hiddenHtml.includes("<img"), `External image auto-loaded passively: ${hiddenHtml}`);
  assert.ok(hiddenHtml.includes("data-reveal-external-media="), "Missing click-to-load button");
  assert.ok(hiddenHtml.includes("tracker.evil.example"));

  // After user explicitly reveals: renders <img>
  store.revealExternalMedia(externalAtt.url);
  const revealedHtml = renderAttachment(externalAtt, store, "c1");
  assert.ok(revealedHtml.includes("<img src="), "Expected <img> after explicit reveal");

  // Same-origin relay image auto-renders <img>
  const sameOriginAtt = {
    url: "https://relay.example.org/blob/abc.png",
    mimeType: "image/png",
    filename: "abc.png"
  };
  const sameOriginHtml = renderAttachment(sameOriginAtt, store, "c1");
  assert.ok(sameOriginHtml.includes("<img src="), "Same-origin image should render directly");
});

/* ==================== 5. Exact Buzz Event Kinds (41010, 44100/44101, 40003, 5, 22242) ==================== */

test("protocol: exact Buzz event kinds 41010 DM, 44100/44101 membership, 40003 edit, 22242 AUTH", () => {
  assert.equal(KIND_AUTH, 22242);
  assert.equal(KIND_MESSAGE_EDIT, 40003);
  assert.equal(KIND_DM_CREATE, 41010);
  assert.equal(KIND_MEMBERSHIP_ADDED, 44100);
  assert.equal(KIND_MEMBERSHIP_REMOVED, 44101);

  const authEv = buildAuthEvent("wss://relay.example.org", "challenge-xyz");
  assert.equal(authEv.kind, 22242);
  assert.deepEqual(authEv.tags, [["relay", "wss://relay.example.org"], ["challenge", "challenge-xyz"]]);

  const pk1 = "1".repeat(64);
  const pk2 = "2".repeat(64);
  const dmEv = buildDmChannelEvent(`dm-${pk1}-${pk2}`, [pk1, pk2]);
  assert.equal(dmEv.kind, 41010);
  const parsedDm = parseDmChannel({ ...dmEv, id: "dm-ev", pubkey: pk1, sig: "sig" }, "c1");
  assert.ok(parsedDm);
  assert.equal(parsedDm.isDm, true);
  assert.deepEqual(parsedDm.participants.sort(), [pk1, pk2]);
  // Kind 44100 MUST NOT parse as a DM channel
  assert.equal(
    parseDmChannel({ id: "m1", pubkey: "relay", created_at: 1, kind: 44100, tags: [["h", "eng"], ["p", "pk1"]], content: "", sig: "" }, "c1"),
    null
  );

  // Kind 44100/44101 strictly parsed as membership added/removed notices
  const added = parseMembershipNotice({
    id: "n1", pubkey: "relay", created_at: 1, kind: 44100, tags: [["h", "eng"], ["p", "pk1"]], content: "", sig: ""
  });
  assert.deepEqual(added, { channelId: "eng", action: "added", pubkeys: ["pk1"] });
  const removed = parseMembershipNotice({
    id: "n2", pubkey: "relay", created_at: 2, kind: 44101, tags: [["h", "eng"], ["p", "pk1"]], content: "", sig: ""
  });
  assert.deepEqual(removed, { channelId: "eng", action: "removed", pubkeys: ["pk1"] });

  // Kind 40003 edit
  const editEv = buildMessageEditEvent({ channelId: "eng", originalId: "msg-1", content: "edited body" });
  assert.equal(editEv.kind, 40003);
  assert.deepEqual(editEv.tags, [["e", "msg-1"], ["h", "eng"]]);
  const parsedEdit = parseMessageEdit({ ...editEv, id: "ed-1", pubkey: "pk1", sig: "sig" });
  assert.ok(parsedEdit);
  assert.equal(parsedEdit.originalId, "msg-1");
  assert.equal(parsedEdit.channelId, "eng");
  assert.equal(parsedEdit.content, "edited body");

  // DM messages use kind 9 (never 44101)
  const dmMsg = buildDmMessageEvent({ dmId: "dm-1", participants: ["pk1", "pk2"], encryptedContent: "cipher" });
  assert.equal(dmMsg.kind, KIND_CHAT_MESSAGE);

  // Other builders & parsers remain intact
  assert.equal(buildCreateChannelEvent({ channelId: "eng", name: "Engineering" }).kind, KIND_CREATE_CHANNEL);
  assert.equal(buildJoinChannelEvent("eng").kind, KIND_JOIN_CHANNEL);
  assert.equal(buildLeaveChannelEvent("eng").kind, KIND_LEAVE_CHANNEL);
  assert.equal(buildAdminPutUserEvent("eng", "pk2").kind, KIND_ADMIN_PUT_USER);
  assert.equal(buildAdminRemoveUserEvent("eng", "pk2").kind, KIND_ADMIN_REMOVE_USER);
  assert.equal(buildAdminEditChannelEvent({ channelId: "eng", name: "Eng" }).kind, KIND_ADMIN_EDIT_METADATA);
  assert.equal(buildReactionEvent({ channelId: "eng", targetEventId: "m1", targetPubkey: "pk1", emoji: "🔥" }).kind, KIND_REACTION);
  assert.equal(buildDeleteEvent({ channelId: "eng", eventIds: ["m1"] }).kind, KIND_DELETION);
  assert.equal(buildAppDataEvent(CHANNEL_STARS_DTAG, "cipher").kind, KIND_APP_DATA);

  const profEv = buildProfileEvent({ display_name: "BuildBot", agent_type: "ci-agent", bot: true });
  assert.equal(parseProfile({ ...profEv, id: "p0", pubkey: "botpk", sig: "sig" }).bot, true);
  assert.equal(
    parseChannelMetadata({ id: "m1", pubkey: "r", created_at: 1, kind: KIND_CHANNEL_METADATA, tags: [["d", "sec"], ["name", "Sec"], ["private"]], content: "", sig: "" }, "c1")?.isPrivate,
    true
  );
  assert.equal(
    parseChannelMembers({ id: "m2", pubkey: "r", created_at: 1, kind: KIND_CHANNEL_MEMBERS, tags: [["d", "sec"], ["p", "pk1", "admin"]], content: "", sig: "" })?.members.length,
    1
  );
  assert.equal(parseCommunityLink("hornet://join?relay=wss://relay.example.org&channel=general&code=abc").channelId, "general");
});

/* ==================== 6. NIP-42 AUTH, OK Resolution/Rejection, Signature Verification & Reconnect ==================== */

test("relayClient: NIP-42 AUTH queues REQ/EVENT until AUTH OK, OK rejects publish, drops forged signatures, resubscribes all joined channels", async () => {
  const sent = [];
  const receivedMessages = [];
  const receivedEdits = [];
  const receivedDeletions = [];
  const receivedClosed = [];
  let seq = 1;

  const myPk = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const community = {
    id: "comm-1",
    name: "Test Relay",
    relayUrl: "wss://relay.example.org",
    httpUrl: "https://relay.example.org",
    addedAt: 1
  };

  const rm = new RelayManager(
    {
      onStatus: () => {},
      onNip11: () => {},
      onChannel: () => {},
      onMembers: () => {},
      onProfile: () => {},
      onMessage: (_cid, msg) => receivedMessages.push(msg),
      onMessageEdit: (_cid, edit) => receivedEdits.push(edit),
      onReaction: () => {},
      onDeletion: (_cid, ids, pk) => receivedDeletions.push({ ids, pk }),
      onReadState: () => {},
      onStars: () => {},
      onSidebarSort: () => {},
      onClosed: (_cid, subId, reason) => receivedClosed.push({ subId, reason }),
      getJoinedChannels: () => ["general", "engineering", "security"]
    },
    {
      hasBridge: () => true,
      signEvent: async (unsigned) => ({
        ...unsigned,
        id: `ev-${seq++}`,
        pubkey: myPk,
        sig: "valid-sig"
      }),
      verifyEvent: async (ev) => ({ valid: ev.sig === "valid-sig" }),
      sendRaw: async (_cid, msg) => {
        sent.push(JSON.parse(msg));
        return { ok: true };
      },
      publishTimeoutMs: 2000
    }
  );
  rm.setMyPubkey(myPk);
  rm.registerCommunity(community);

  // 1. Incoming AUTH challenge signs kind 22242 and queues subsequent REQ/EVENT until OK
  await rm.handleRawMessage("comm-1", JSON.stringify(["AUTH", "chal-123"]));
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], "AUTH");
  const authSigned = sent[0][1];
  assert.equal(authSigned.kind, 22242);
  assert.deepEqual(authSigned.tags, [["relay", "wss://relay.example.org"], ["challenge", "chal-123"]]);

  // Subscribe & publish while AUTH is pending: MUST be queued, NOT sent yet
  rm.subscribeChannel("comm-1", "general");
  const pubPromise = rm.publish("comm-1", buildChatMessageEvent({ channelId: "general", content: "hello" }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent.length, 1, "REQ and EVENT must be queued until AUTH OK");

  // Relay accepts AUTH -> flushes queued REQ and EVENT
  await rm.handleRawMessage("comm-1", JSON.stringify(["OK", authSigned.id, true, ""]));
  assert.equal(sent.length, 3);
  assert.equal(sent[1][0], "REQ");
  assert.equal(sent[1][1], "ch:general");
  assert.equal(sent[2][0], "EVENT");
  const publishedEventId = sent[2][1].id;

  // Relay accepts publish -> promise resolves with signed event
  await rm.handleRawMessage("comm-1", JSON.stringify(["OK", publishedEventId, true, ""]));
  const resolved = await pubPromise;
  assert.equal(resolved?.id, publishedEventId);

  // 2. Relay rejects publish with OK false -> promise rejects with reason!
  const rejectedPromise = rm.publish("comm-1", buildChatMessageEvent({ channelId: "general", content: "blocked" }));
  await new Promise((r) => setTimeout(r, 10));
  const blockedId = sent[sent.length - 1][1].id;
  await rm.handleRawMessage("comm-1", JSON.stringify(["OK", blockedId, false, "restricted: not a member"]));
  await assert.rejects(rejectedPromise, /restricted: not a member/);

  // 3. Incoming EVENT with forged signature is dropped; valid signature passes
  await rm.handleRawMessage(
    "comm-1",
    JSON.stringify([
      "EVENT",
      "ch:general",
      { id: "forged-1", pubkey: "attacker", created_at: 100, kind: 9, tags: [["h", "general"]], content: "forged", sig: "bad-sig" }
    ])
  );
  await rm.handleRawMessage(
    "comm-1",
    JSON.stringify([
      "EVENT",
      "ch:general",
      { id: "real-1", pubkey: "alice", created_at: 101, kind: 9, tags: [["h", "general"]], content: "legit", sig: "valid-sig" }
    ])
  );
  assert.equal(receivedMessages.length, 1);
  assert.equal(receivedMessages[0].id, "real-1");

  // 4. CLOSED frame is handled
  await rm.handleRawMessage("comm-1", JSON.stringify(["CLOSED", "ch:general", "rate-limited"]));
  assert.equal(receivedClosed.length, 1);
  assert.equal(receivedClosed[0].subId, "ch:general");

  // 5. Reconnect clears subscribedChannels and re-subscribes ALL joined channels (not just active one)
  sent.length = 0;
  rm.handleOpen("comm-1");
  const reqSubIds = sent.filter((f) => f[0] === "REQ").map((f) => f[1]);
  assert.ok(reqSubIds.includes("meta"));
  assert.ok(reqSubIds.includes("appdata"));
  assert.ok(reqSubIds.includes("ch:general"));
  assert.ok(reqSubIds.includes("ch:engineering"));
  assert.ok(reqSubIds.includes("ch:security"));

  // Check appdata subscription includes #t=read-state and 44100/44101 with #p=selfPubkey
  const appdataFrame = sent.find((f) => f[0] === "REQ" && f[1] === "appdata");
  const appdataFilters = appdataFrame.slice(2);
  assert.ok(appdataFilters.some((flt) => flt.kinds?.includes(30078) && flt["#t"]?.includes("read-state")));
  assert.ok(
    appdataFilters.some(
      (flt) => flt.kinds?.includes(44100) && flt.kinds?.includes(44101) && flt["#p"]?.includes(myPk)
    )
  );
  rm.destroy();
});

/* ==================== 7. Store: Edit/Delete Authorship, Fail-Closed DM Encryption, Per-Community Seen, Buzz Import ==================== */

test("store: kind 40003 edit authorship, kind 5 deletion authorship, fail-closed encryption, per-community seen, Buzz import", async () => {
  const store = new HornetStore();
  const alice = "1111".repeat(16);
  const bob = "2222".repeat(16);
  store.state.identity = { pubkey: alice, npub: "npub1alice" };
  store.state.activeCommunityId = "c1";
  store.state.activeChannelId = "eng";
  store.state.messages["c1:eng"] = [
    {
      id: "msg-alice",
      communityId: "c1",
      channelId: "eng",
      pubkey: alice,
      createdAt: 100,
      content: "original text",
      tags: [["h", "eng"]],
      mentions: [],
      attachments: []
    }
  ];

  // Forged edit by Bob MUST be ignored
  const forgedEditApplied = store.applyIncomingEdit("c1", {
    id: "ed-bob",
    originalId: "msg-alice",
    channelId: "eng",
    pubkey: bob,
    content: "hijacked",
    createdAt: 105
  });
  assert.equal(forgedEditApplied, false);
  assert.equal(store.state.messages["c1:eng"][0].content, "original text");

  // Author's own kind 40003 edit succeeds
  const realEditApplied = store.applyIncomingEdit("c1", {
    id: "ed-alice",
    originalId: "msg-alice",
    channelId: "eng",
    pubkey: alice,
    content: "updated by alice",
    createdAt: 106
  });
  assert.equal(realEditApplied, true);
  assert.equal(store.state.messages["c1:eng"][0].content, "updated by alice");
  assert.equal(store.state.messages["c1:eng"][0].edited, true);

  // Forged kind 5 deletion by Bob MUST be ignored
  const forgedDel = store.applyIncomingDeletion("c1", ["msg-alice"], bob);
  assert.equal(forgedDel, false);
  assert.notEqual(store.state.messages["c1:eng"][0].deleted, true);

  // Author's own kind 5 deletion succeeds
  const realDel = store.applyIncomingDeletion("c1", ["msg-alice"], alice);
  assert.equal(realDel, true);
  assert.equal(store.state.messages["c1:eng"][0].deleted, true);

  // Test fail-closed DM encryption & Buzz Desktop import with optional fields + chained plugins import
  const calls = [];
  const prevWindow = globalThis.window;
  resetNativeBridgeForTest();
  globalThis.window = {
    bezel: {
      invoke: async (cmd, payload) => {
        calls.push({ cmd, payload });
        if (cmd === "native.identity" && payload.action === "nip44Encrypt") {
          throw new Error("Keychain locked");
        }
        if (cmd === "native.identity" && payload.action === "importBuzzDesktop") {
          // Intentionally omit optional legacyCommunities and importedPlugins
          return { pubkey: alice, npub: "npub1alice" };
        }
        if (cmd === "native.plugins" && payload.action === "importFromBuzz") {
          return { imported: [{ id: "buzz.p1", name: "P1", version: "1.0.0", apiVersion: 1, enabled: true }] };
        }
        if (cmd === "native.plugins" && payload.action === "list") {
          return { plugins: [] };
        }
        if (cmd === "native.store" && payload.action === "load") {
          return {
            communities: [
              { id: "c1", name: "One", relayUrl: "wss://one.example", httpUrl: "https://one.example", addedAt: 1 },
              { id: "c2", name: "Two", relayUrl: "wss://two.example", httpUrl: "https://two.example", addedAt: 2 }
            ],
            activeCommunityId: "c1",
            drafts: {},
            settings: {},
            seen: {
              c1: { general: 500 },
              c2: { announcements: 900 }
            }
          };
        }
        if (cmd === "native.identity" && payload.action === "restore") {
          return { pubkey: alice, npub: "npub1alice", hasBuzzDesktopKey: true };
        }
        if (cmd === "native.shell" && payload.action === "appInfo") {
          return { name: "Hornet", version: "0.1.0", bezelVersion: "0.7.9", clackVersion: "0.1", platform: "macos" };
        }
        if (cmd === "native.shell" && payload.action === "notificationPermission") {
          return { state: "granted" };
        }
        if (cmd === "native.shell" && payload.action === "takeDeepLinks") {
          return { urls: [] };
        }
        if (cmd === "native.relay" && payload.action === "connect") {
          return { id: payload.id, status: "connecting" };
        }
        return { ok: true };
      },
      on: () => () => {}
    }
  };

  try {
    // Fail-closed DM encryption: MUST NOT publish plaintext, MUST show error toast
    const dmStore = new HornetStore();
    dmStore.state.identity = { pubkey: alice, npub: "npub1alice" };
    dmStore.state.activeCommunityId = "c1";
    dmStore.state.activeChannelId = "dm-1";
    dmStore.state.channels["c1"] = [
      {
        id: "dm-1",
        communityId: "c1",
        name: "Bob",
        about: "",
        isPrivate: true,
        isClosed: true,
        isDm: true,
        participants: [alice, bob],
        createdAt: 1,
        lastMessageAt: 1
      }
    ];
    await dmStore.sendMessage("top secret message");
    assert.equal(dmStore.state.messages["c1:dm-1"], undefined, "Failed-encryption DM must not be ingested");
    assert.ok(
      !calls.some((c) => c.cmd === "native.relay" && c.payload.action === "send"),
      "Plaintext DM must NEVER be sent to relay"
    );
    assert.ok(
      dmStore.state.toasts.some((t) => t.kind === "error" && /encryption failed/i.test(t.message)),
      "Visible error toast expected on encryption failure"
    );

    // importFromBuzzDesktop guards optional fields AND chains native.plugins.importFromBuzz()
    calls.length = 0;
    await dmStore.importFromBuzzDesktop();
    assert.ok(calls.some((c) => c.cmd === "native.identity" && c.payload.action === "importBuzzDesktop"));
    assert.ok(calls.some((c) => c.cmd === "native.plugins" && c.payload.action === "importFromBuzz"));

    // Per-community seen loading in init()
    const initStore = new HornetStore();
    await initStore.init();
    assert.equal(initStore.state.readState["c1"]?.read.general, 500);
    assert.equal(initStore.state.readState["c2"]?.read.announcements, 900);
    assert.equal(initStore.state.readState["c1"]?.read.announcements, undefined);
    initStore.relay.destroy();
  } finally {
    resetNativeBridgeForTest();
    globalThis.window = prevWindow;
  }
});

/* ==================== 8. Plugins: CSP-Compliant Blob ESM, Buzz apply(ctx), Bezel Isolation ==================== */

test("plugins: loads export function apply(ctx) via Blob ESM and isolates window.bezel", async () => {
  const prevWindow = globalThis.window;
  resetNativeBridgeForTest();
  globalThis.window = {
    bezel: {
      invoke: async () => ({ ok: true }),
      on: () => () => {}
    }
  };

  try {
    const notifications = [];
    const host = new PluginHost({
      getState: () => ({ activeCommunityId: "c1", activeChannelId: "eng", pubkey: "pk1" }),
      getReflect: (key) => (key === "sidebarRows" ? { channels: [{ id: "eng", name: "engineering" }] } : null),
      getRelaySnapshot: () => ({ relayUrl: "wss://relay.example.org", status: "connected" }),
      notify: (msg) => notifications.push(msg)
    });

    const pluginSource = `
      export function apply(ctx) {
        const rows = ctx.reflect.get("sidebarRows");
        const snap = ctx.relay.snapshot();
        const sawBezel = typeof window !== "undefined" && typeof window.bezel !== "undefined";
        ctx.effect(() => {
          ctx.notify("rows=" + rows.channels.length + " relay=" + snap.relayUrl + " bezel=" + sawBezel);
        });
        ctx.registerSlashCommand("ping", "Ping test", (args) => ctx.notify("pong:" + args));
      }
    `;

    await host.mountExternalPlugin(
      { id: "test.buzz-plugin", name: "Test Plugin", version: "1.0.0", apiVersion: 1, enabled: true },
      pluginSource
    );

    // Plugin saw reflect.get("sidebarRows"), relay.snapshot(), ran ctx.effect, and could NOT see window.bezel!
    assert.ok(
      notifications.some((m) => m.includes("rows=1 relay=wss://relay.example.org bezel=false")),
      `Unexpected plugin notifications: ${JSON.stringify(notifications)}`
    );
    assert.ok(notifications.some((n) => n.includes("bezel=false")), "Plugin execution realm must not see window.bezel");
    assert.equal(hasNativeBridge(), true, "ipc.ts private bridge must remain functional after isolation");
    assert.equal(host.getSlashCommands().length, 1);
  } finally {
    resetNativeBridgeForTest();
    globalThis.window = prevWindow;
  }
});

/* ==================== 9. Real ISO 18004 QR Code Matrix Validation ==================== */

function verifyQrFinderAt(modules, r0, c0) {
  for (let dr = 0; dr < 7; dr++) {
    for (let dc = 0; dc < 7; dc++) {
      const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
      const expected = dist !== 2;
      assert.equal(modules[r0 + dr][c0 + dc], expected, `Finder mismatch at (${r0 + dr},${c0 + dc})`);
    }
  }
}

function decodeByteModePayloadFromMatrix(qr) {
  const { version, size: n, ecLevel, mask, modules } = qr;
  // Reconstruct function-module map to extract raw unmasked bitstream in ISO 18004 zig-zag order
  const isFn = Array.from({ length: n }, () => Array(n).fill(false));
  const markRect = (r0, c0, r1, c1) => {
    for (let r = Math.max(0, r0); r <= Math.min(n - 1, r1); r++) {
      for (let c = Math.max(0, c0); c <= Math.min(n - 1, c1); c++) isFn[r][c] = true;
    }
  };
  markRect(0, 0, 8, 8);
  markRect(0, n - 8, 8, n - 1);
  markRect(n - 8, 0, n - 1, 8);
  for (let i = 0; i < n; i++) {
    isFn[6][i] = true;
    isFn[i][6] = true;
  }
  const alignTable = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
  for (const r0 of alignTable[version - 1]) {
    for (const c0 of alignTable[version - 1]) {
      if ((r0 === 6 && c0 === 6) || (r0 === 6 && c0 === n - 7) || (r0 === n - 7 && c0 === 6)) continue;
      markRect(r0 - 2, c0 - 2, r0 + 2, c0 + 2);
    }
  }
  if (version >= 7) {
    markRect(0, n - 11, 5, n - 9);
    markRect(n - 11, 0, n - 9, 5);
  }

  const maskFn = (r, c) => {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  };

  const bits = [];
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFn[r][c]) continue;
        bits.push(modules[r][c] !== maskFn(r, c) ? 1 : 0);
      }
    }
    upward = !upward;
  }

  // Note: for single-block versions (V1-V3 at EC M, V1-V5 at EC L), data bytes are contiguous at start
  const readBits = (offset, len) => {
    let val = 0;
    for (let i = 0; i < len; i++) val = (val << 1) | bits[offset + i];
    return val;
  };
  const mode = readBits(0, 4);
  const countBits = version <= 9 ? 8 : 16;
  const byteLen = readBits(4, countBits);
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    bytes[i] = readBits(4 + countBits + i * 8, 8);
  }
  return { mode, ecLevel, text: new TextDecoder().decode(bytes) };
}

test("qr: real ISO 18004 encoder validates finders, timing, dark module, format BCH, version Golay, and decodable payload", () => {
  // 1. Short string -> Version 1 (21x21) and exact Byte-mode round-trip decode
  const shortQr = encodeQrMatrix("hornet://join", "M");
  assert.equal(shortQr.version, 1);
  assert.equal(shortQr.size, 21);
  verifyQrFinderAt(shortQr.modules, 0, 0);
  verifyQrFinderAt(shortQr.modules, 0, 14);
  verifyQrFinderAt(shortQr.modules, 14, 0);
  assert.equal(shortQr.modules[4 * shortQr.version + 9][8], true); // fixed dark module
  for (let i = 8; i < 13; i++) {
    assert.equal(shortQr.modules[6][i], i % 2 === 0);
    assert.equal(shortQr.modules[i][6], i % 2 === 0);
  }

  // Verify both format-info copies match exact BCH(15,5)
  const expectedFmt = computeFormatBits(shortQr.ecLevel, shortQr.mask);
  let copy1 = 0;
  for (let i = 0; i <= 5; i++) copy1 = (copy1 << 1) | (shortQr.modules[8][i] ? 1 : 0);
  copy1 = (copy1 << 1) | (shortQr.modules[8][7] ? 1 : 0);
  copy1 = (copy1 << 1) | (shortQr.modules[8][8] ? 1 : 0);
  copy1 = (copy1 << 1) | (shortQr.modules[7][8] ? 1 : 0);
  for (let i = 0; i <= 5; i++) copy1 = (copy1 << 1) | (shortQr.modules[5 - i][8] ? 1 : 0);
  assert.equal(copy1, expectedFmt);

  // Decode unmasked zig-zag data bits directly from V1 matrix and verify payload!
  const decodedShort = decodeByteModePayloadFromMatrix(shortQr);
  assert.equal(decodedShort.mode, 0b0100);
  assert.equal(decodedShort.text, "hornet://join");

  // 2. Real 63-byte npub -> Version 5 (37x37) at EC M (V4-M max is 62 bytes), SVG includes 4-module quiet zone (viewBox 45x45)
  const npub = "npub15xev84897cr3s2f6fdwx6l50jzsmyg75uhmgx7pf8f94kmt737gqdemo00";
  const npubQr = encodeQrMatrix(npub, "M");
  assert.equal(npubQr.version, 5);
  assert.equal(npubQr.size, 37);
  verifyQrFinderAt(npubQr.modules, 0, 0);
  verifyQrFinderAt(npubQr.modules, 0, 30);
  verifyQrFinderAt(npubQr.modules, 30, 0);
  // V5 alignment pattern centered at (30, 30)
  assert.equal(npubQr.modules[30][30], true);
  assert.equal(npubQr.modules[29][30], false);
  assert.equal(npubQr.modules[28][30], true);

  const svg = renderQrSvg(npub, 168, "M");
  assert.ok(svg.includes('viewBox="0 0 45 45"'), `Expected 4-module quiet zone (37+8=45), got: ${svg.slice(0, 120)}`);

  // 3. Long deep link -> Version >= 7 with 18-bit Golay version info verified in both corners
  const longLink = `hornet://join?relay=wss://relay.example.org&channel=engineering&code=${"a".repeat(90)}`;
  const longQr = encodeQrMatrix(longLink, "M");
  assert.ok(longQr.version >= 7 && longQr.version <= 10);
  const expectedVerBits = computeVersionBits(longQr.version);
  let trBits = 0;
  let blBits = 0;
  for (let i = 0; i < 18; i++) {
    const a = Math.floor(i / 3);
    const b = longQr.size - 11 + (i % 3);
    if (longQr.modules[a][b]) trBits |= 1 << i;
    if (longQr.modules[b][a]) blBits |= 1 << i;
  }
  assert.equal(trBits, expectedVerBits);
  assert.equal(blBits, expectedVerBits);
});

/* ==================== 10. Visual Polish, Demo Consistency & Hygiene Guard ==================== */

test("visual & demo: README metrics consistent, contrast >= 4.5:1, focus-visible, reduced-motion, zero forbidden strings", () => {
  // Demo bundle metrics match README (1.55 MB bundle, 819 KB binary, 268 ms cold start, 70 MB active RAM)
  const demo = createDemoBundle();
  const engMsgs = demo.messages["comm-hornet:engineering"] ?? [];
  const snapMsg = engMsgs.find((m) => m.id === "msg-eng-3");
  assert.ok(snapMsg);
  assert.ok(snapMsg.content.includes("1.55 MB"));
  assert.ok(snapMsg.content.includes("819 KB"));
  assert.ok(snapMsg.content.includes("268 ms"));
  assert.ok(snapMsg.content.includes("70 MB"));
  const svgCard = decodeURIComponent(snapMsg.attachments[0].url);
  assert.ok(svgCard.includes("268 ms"));
  assert.ok(svgCard.includes("70 MB"));
  assert.ok(svgCard.includes("1.55 MB"));
  assert.ok(svgCard.includes("819 KB"));

  // CSS visual polish checks
  const css = fs.readFileSync(path.resolve(import.meta.dirname, "../web/styles/buzz.css"), "utf8");
  assert.ok(css.includes("white-space: nowrap"), "Buttons must prevent wrapping");
  assert.ok(css.includes("flex-shrink: 0"), "Buttons must not shrink/overflow");
  assert.ok(css.includes(":focus-visible"), "Visible focus rings required");
  assert.ok(css.includes("prefers-reduced-motion: reduce"), "Reduced-motion media query required");
  assert.ok(css.includes("#92400e") && css.includes("#fef3c7"), "Light-mode amber pill contrast required");
  assert.ok(css.includes(".settings-header"), "Dedicated settings header required");

  // Hygiene guard across web/
  const root = path.resolve(import.meta.dirname, "../web");
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(root);

  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    assert.ok(!content.includes("@tauri-apps"), `Found @tauri-apps in ${file}`);
    assert.ok(!content.includes("tauri://"), `Found tauri:// in ${file}`);
    assert.ok(!/\bnew\s+Function\b/.test(content), `Found new Function in ${file}`);
    assert.ok(!/\bDarwin\b/.test(content), `Found Darwin label in ${file}`);
  }
});

test("security & ordering: DM cannot be downgraded by kind 39000, out-of-order 40003/5 apply on message arrival, and spawnAgent sends bare command", async () => {
  const { HornetStore } = await import("../web/src/store.ts");
  const store = new HornetStore();
  const commId = "c1";
  const myPk = "a".repeat(64);
  const peerPk = "b".repeat(64);
  store.state.identity = { pubkey: myPk, npub: "npub1test", hasBuzzDesktopKey: false };
  store.state.communities = [{ id: commId, name: "Test", relayUrl: "wss://relay.example.com", httpUrl: "https://relay.example.com", color: "#f59e0b", unreadCount: 0 }];
  store.state.activeCommunityId = commId;

  // 1. Existing DM must NOT be downgraded to non-DM by kind 39000 metadata
  store.state.channels[commId] = [{
    id: "dm-1", communityId: commId, name: "Peer", about: "", isPrivate: true, isClosed: true,
    isDm: true, participants: [myPk, peerPk], createdAt: 100, lastMessageAt: 100
  }];
  // Simulate kind 39000 trying to overwrite isDm:false & empty participants
  const handlers = store.relay.callbacks;
  handlers.onChannel(commId, {
    id: "dm-1", communityId: commId, name: "Spoofed", about: "", isPrivate: false, isClosed: false,
    isDm: false, participants: [], createdAt: 101, lastMessageAt: 101
  });
  const after = store.state.channels[commId].find((c) => c.id === "dm-1");
  assert.equal(after.isDm, true, "DM flag must never be downgraded");
  assert.deepEqual(after.participants, [myPk, peerPk], "DM participants must be preserved");

  // 2. Out-of-order edit (40003) and deletion (5) arriving BEFORE kind 9 message
  store.applyIncomingEdit(commId, { id: "ed1", originalId: "m-early", channelId: "dm-1", pubkey: myPk, content: "Edited before arrival", createdAt: 205 });
  store.applyIncomingDeletion(commId, ["m-del"], myPk);
  handlers.onMessage(commId, { id: "m-early", channelId: "dm-1", pubkey: myPk, content: "Original", createdAt: 200, tags: [], attachments: [], mentions: [] });
  handlers.onMessage(commId, { id: "m-del", channelId: "dm-1", pubkey: myPk, content: "Should be deleted", createdAt: 201, tags: [], attachments: [], mentions: [] });
  const msgs = store.state.messages[`${commId}:dm-1`];
  const editedMsg = msgs.find((m) => m.id === "m-early");
  const deletedMsg = msgs.find((m) => m.id === "m-del");
  assert.equal(editedMsg.content, "Edited before arrival");
  assert.equal(editedMsg.edited, true);
  assert.equal(deletedMsg.deleted, true);

  // 3. spawnAgent sends bare allowlisted command name (not full /bin/zsh path)
  let spawnedCmd = null;
  globalThis.window = {
    bezel: {
      invoke: async (cmd, payload) => {
        if (cmd === "native.agents" && payload.action === "spawn") {
          spawnedCmd = payload.command;
          return { id: payload.id, pid: 12345 };
        }
        return {};
      },
      on: () => () => {}
    }
  };
  await store.spawnAgent({ id: "shell", name: "System Shell", bin: "/bin/zsh", available: true });
  assert.equal(spawnedCmd, "zsh", "spawnAgent must pass bare command name, not /bin/zsh");

  // 4. Forged kind 41010 reusing an existing DM id MUST NOT redirect participants to attacker
  const attackerPk = "c".repeat(64);
  const dmCanon = `dm-${[myPk, peerPk].sort().join("-")}`;
  store.state.channels[commId].push({
    id: dmCanon, communityId: commId, name: "Peer", about: "", isPrivate: true, isClosed: true,
    isDm: true, participants: [myPk, peerPk], createdAt: 100, lastMessageAt: 100
  });
  handlers.onChannel(commId, {
    id: dmCanon, communityId: commId, name: "Forged", about: "", isPrivate: true, isClosed: true,
    isDm: true, participants: [myPk, attackerPk], createdAt: 105, lastMessageAt: 105
  });
  const immutableDm = store.state.channels[commId].find((c) => c.id === dmCanon);
  assert.deepEqual(immutableDm.participants, [myPk, peerPk], "Forged 41010 must never replace DM participants");

  // 5. Unclassified dm-* channel seen first via kind 39000 MUST refuse to send plaintext before 41010 arrives
  const { parseChannelMetadata } = await import("../web/src/protocol/nostr.ts");
  const earlyDm = parseChannelMetadata({
    id: "e".repeat(64), pubkey: peerPk, created_at: 110, kind: 39000,
    tags: [["d", "dm-unverified-123"], ["name", "Early DM"]], content: "", sig: "0".repeat(128)
  }, commId);
  assert.equal(earlyDm.isDm, true, "dm-* channel metadata must be flagged as DM");
  handlers.onChannel(commId, earlyDm);
  store.state.activeChannelId = "dm-unverified-123";
  let publishedAny = false;
  store.relay.publish = async () => { publishedAny = true; return { ok: true, id: "x" }; };
  await store.sendMessage("secret text");
  assert.equal(publishedAny, false, "Unverified dm-* channel must refuse to send plaintext");

  // 6. Forged 41010 targeting a non-DM group channel (non-canonical id) MUST be rejected by parseDmChannel and onChannel
  const { parseDmChannel: parseDmStrict } = await import("../web/src/protocol/nostr.ts");
  const hijackEv = {
    id: "f".repeat(64), pubkey: attackerPk, created_at: 120, kind: 41010,
    tags: [["d", "team-private"], ["p", myPk]], content: "", sig: "0".repeat(128)
  };
  assert.equal(parseDmStrict(hijackEv, commId), null, "parseDmChannel must reject non-canonical 41010 ids");
  store.state.channels[commId].push({
    id: "team-private", communityId: commId, name: "team-private", about: "", isPrivate: true, isClosed: true,
    isDm: false, participants: [], createdAt: 100, lastMessageAt: 100
  });
  handlers.onChannel(commId, {
    id: "team-private", communityId: commId, name: "Hijacked", about: "", isPrivate: true, isClosed: true,
    isDm: true, participants: [myPk, attackerPk], createdAt: 125, lastMessageAt: 125
  });
  const groupAfter = store.state.channels[commId].find((c) => c.id === "team-private");
  assert.equal(groupAfter.isDm, false, "Existing non-DM group channel must never flip to DM");
  assert.deepEqual(groupAfter.participants, [], "Existing non-DM group channel must not gain DM participants");
  delete globalThis.window;
});


/* ==================== 18. Regression: Sidebar / Stoplights / Workspace Switcher / Row Selection ==================== */

test("ui overhaul: no community-rail, stoplight traffic strip, workspace bar + popover, collapsed clearance, and reliable row selection", async () => {
  const { HornetStore } = await import("../web/src/store.ts");
  const { renderSidebar, attachSidebarInteractions } = await import("../web/src/ui/sidebar.ts");
  const { renderChatArea } = await import("../web/src/ui/chat.ts");

  const store = new HornetStore();
  store.enableDemoMode();

  const html = renderSidebar(store);
  assert.ok(!html.includes("community-rail"), "Left .community-rail must be completely removed");
  assert.ok(html.includes("sidebar-traffic-strip"), "Must render .sidebar-traffic-strip at top of sidebar");
  assert.ok(html.includes("data-bezel-drag-region"), "Traffic strip must carry data-bezel-drag-region");
  assert.ok(html.includes("sidebar-workspace-bar"), "Must render .sidebar-workspace-bar below traffic strip");
  assert.ok(
    html.indexOf("sidebar-traffic-strip") < html.indexOf("sidebar-workspace-bar"),
    "Traffic strip must appear above workspace bar"
  );
  assert.ok(html.includes("data-toggle-workspace-menu"), "Workspace switcher trigger expected");
  assert.ok(html.includes('data-open-settings="agents"'), "Agents icon button expected in sidebar footer");
  assert.ok(html.includes('data-open-settings="identity"'), "Settings icon button expected in sidebar footer");
  assert.ok(!html.includes("ws-retry-btn"), "Connected workspace should not show retry button");

  // Workspace popover open state
  store.state.workspaceMenuOpen = true;
  const openHtml = renderSidebar(store);
  assert.ok(openHtml.includes("workspace-popover"), "Workspace switcher popover must render when open");
  assert.ok(openHtml.includes('data-open-modal="add-community"'), "Popover must include Add Community action");
  assert.ok(openHtml.includes("data-reconnect-community="), "Popover must include Reconnect action");

  // Disconnected/error state renders retry button & subtle status label
  const activeId = store.state.activeCommunityId;
  store.state.relayStatus[activeId] = "error";
  store.state.relayErrors[activeId] = "Connection refused";
  const errHtml = renderSidebar(store);
  assert.ok(errHtml.includes("ws-retry-btn"), "Error state must show compact retry button");
  assert.ok(errHtml.includes("Connection error"), "Error state must show subtle status label");

  // Collapsed sidebar -> chat-header gets traffic clearance, drag region, and expand button
  store.state.settings.sidebarCollapsed = true;
  assert.equal(renderSidebar(store), "", "Collapsed sidebar must render empty");
  const chatHtml = renderChatArea(store);
  assert.ok(chatHtml.includes("chat-header with-traffic-clearance"), "Collapsed chat header needs traffic clearance");
  assert.ok(chatHtml.includes("data-bezel-drag-region"), "Chat header needs data-bezel-drag-region");
  assert.ok(chatHtml.includes("data-toggle-sidebar"), "Collapsed chat header needs expand-sidebar button");

  // Verify bezel.toml & buzz.css stoplight & safe-area rules
  const bezelToml = fs.readFileSync(new URL("../bezel.toml", import.meta.url), "utf8");
  assert.ok(bezelToml.includes("traffic_light_position = [16, 24]"), "bezel.toml must set traffic_light_position = [16, 24]");
  const css = fs.readFileSync(new URL("../web/styles/buzz.css", import.meta.url), "utf8");
  assert.ok(!css.includes(".community-rail"), "buzz.css must not define .community-rail");
  assert.ok(css.includes("max(38px, var(--bezel-safe-area-top, 38px))"), "Traffic strip height must respect safe-area-top");
  assert.ok(css.includes("var(--bezel-safe-area-left, 82px)"), "Traffic strip must reserve safe-area-left");
  assert.ok(css.includes("calc(var(--bezel-safe-area-left, 82px) + 8px)"), "Collapsed chat-header must reserve safe-area-left + 8px");

  // Reliable row selection via click AND keyboard Enter/Space
  const makeRow = (chId, section) => {
    const rowMap = new Map();
    return {
      dataset: { channelRow: chId, section },
      classList: { add() {}, remove() {} },
      addEventListener(type, fn) { rowMap.set(type, fn); },
      fire(type, ev = {}) { rowMap.get(type)?.(ev); }
    };
  };
  const rowA = makeRow("general", "channels");
  const rowB = makeRow("announcements", "channels");
  const fakeRoot = {
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === "[data-channel-row]" ? [rowA, rowB] : [])
  };
  attachSidebarInteractions(fakeRoot, store);

  // Normal click selects channel
  rowA.fire("click");
  assert.equal(store.state.activeChannelId, "general", "Normal click must select channel");

  // Keyboard Enter selects channel
  let prevented = false;
  rowB.fire("keydown", { key: "Enter", preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(store.state.activeChannelId, "announcements", "Enter key must select channel");

  // Keyboard Space selects channel
  prevented = false;
  rowA.fire("keydown", { key: " ", preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(store.state.activeChannelId, "general", "Space key must select channel");
});

/* ==================== 19. Regression: Buzz Desktop Import & Connection Lifecycle ==================== */

test("import & lifecycle: init waits for identity, Buzz import deduplicates & applies profile, identity actions reconnect", async () => {
  const { HornetStore } = await import("../web/src/store.ts");
  const { resetNativeBridgeForTest } = await import("../web/src/ipc.ts");

  const myPk = "1".repeat(64);
  const calls = [];
  const prevWindow = globalThis.window;

  resetNativeBridgeForTest();
  globalThis.window = {
    bezel: {
      invoke: async (cmd, payload) => {
        calls.push({ cmd, payload });
        if (cmd === "native.identity" && payload.action === "restore") {
          return { pubkey: null, npub: null, hasBuzzDesktopKey: true };
        }
        if (cmd === "native.identity" && payload.action === "importBuzzDesktop") {
          return {
            pubkey: myPk,
            npub: "npub1imported",
            legacyCommunities: [
              { url: "wss://alpha.example.org/", name: "Acme Legal" },
              { url: "https://alpha.example.org", name: "Acme Duplicate" },
              "wss://beta.example.org"
            ],
            selectedCommunity: "wss://beta.example.org",
            importedProfile: { name: "alex", picture: "https://alpha.example.org/av.png", about: "Builder" }
          };
        }
        if (cmd === "native.identity" && (payload.action === "create" || payload.action === "import")) {
          return { pubkey: myPk, npub: "npub1created" };
        }
        if (cmd === "native.store" && payload.action === "load") {
          return {
            communities: [
              { id: "existing-1", name: "alpha.example.org", relayUrl: "wss://alpha.example.org", httpUrl: "https://alpha.example.org", addedAt: 1 }
            ],
            activeCommunityId: "existing-1",
            drafts: {},
            settings: {},
            seen: {}
          };
        }
        if (cmd === "native.relay" && payload.action === "nip11") {
          return { name: "Relay Info" };
        }
        if (cmd === "native.relay" && payload.action === "connect") {
          return { id: payload.id, status: "connecting" };
        }
        if (cmd === "native.plugins" && (payload.action === "list" || payload.action === "importFromBuzz")) {
          return { plugins: [], imported: [] };
        }
        if (cmd === "native.shell" && payload.action === "appInfo") {
          return { name: "Hornet", version: "0.1.2", bezelVersion: "0.7.11", clackVersion: "0.10.11", platform: "macos" };
        }
        if (cmd === "native.shell" && payload.action === "notificationPermission") {
          return { state: "granted" };
        }
        if (cmd === "native.shell" && payload.action === "takeDeepLinks") {
          return { urls: [] };
        }
        return { ok: true };
      },
      on: () => () => {}
    }
  };

  try {
    // 1. init() with identity === null must NOT connect configured communities
    const store = new HornetStore();
    await store.init();
    assert.equal(store.state.identity, null);
    assert.equal(store.state.communities.length, 1);
    assert.equal(
      calls.filter((c) => c.cmd === "native.relay" && c.payload.action === "connect").length,
      0,
      "init() must NOT connect relays while identity is null"
    );

    // 2. importFromBuzzDesktop applies importedProfile, deduplicates by normalized URL, selects selectedCommunity, and reconnects pre-existing communities
    calls.length = 0;
    await store.importFromBuzzDesktop();
    assert.equal(store.state.communities.length, 2, "Duplicate normalized relay URLs must be deduplicated");
    assert.equal(store.state.communities[0].name, "Acme Legal", "Existing host-only name updated from imported membership");
    assert.equal(store.state.profiles[myPk]?.name, "alex", "importedProfile must populate state.profiles[pubkey]");
    assert.equal(store.state.profiles[myPk]?.about, "Builder");
    const activeComm = store.getActiveCommunity();
    assert.equal(activeComm?.relayUrl, "wss://beta.example.org", "selectedCommunity must become active");

    const connectedIds = calls
      .filter((c) => c.cmd === "native.relay" && c.payload.action === "connect")
      .map((c) => c.payload.id);
    assert.ok(connectedIds.includes("existing-1"), "Pre-existing community must be reconnected after Buzz import");

    // 3. reconnectCommunity explicitly reconnects
    calls.length = 0;
    await store.reconnectCommunity("existing-1");
    assert.ok(
      calls.some((c) => c.cmd === "native.relay" && c.payload.action === "connect" && c.payload.id === "existing-1"),
      "reconnectCommunity must invoke native.relay.connect"
    );

    // 4. createIdentity & importIdentity reconnect configured communities
    calls.length = 0;
    await store.createIdentity();
    assert.ok(
      calls.some((c) => c.cmd === "native.relay" && c.payload.action === "connect" && c.payload.id === "existing-1"),
      "createIdentity must reconnect configured communities"
    );

    calls.length = 0;
    await store.importIdentity("2".repeat(64));
    assert.ok(
      calls.some((c) => c.cmd === "native.relay" && c.payload.action === "connect" && c.payload.id === "existing-1"),
      "importIdentity must reconnect configured communities"
    );

    store.relay.destroy();
  } finally {
    resetNativeBridgeForTest();
    globalThis.window = prevWindow;
  }
});

/* ==================== 20. Regression: Live Buzz Relay Protocol (NIP-42 wait, kind 39000 DMs, kind 40002, plaintext DM, default channel) ==================== */

test("live buzz relay: NIP-42 AUTH wait ordering, kind 39000 UUID DMs, kind 40002 agent messages, plaintext DM fallback, and #general auto-select", async () => {
  const { RelayManager } = await import("../web/src/relayClient.ts");
  const { HornetStore } = await import("../web/src/store.ts");
  const {
    KIND_AGENT_MESSAGE,
    KIND_CHANNEL_METADATA,
    KIND_CHAT_MESSAGE,
    looksLikeNip44Ciphertext,
    parseChannelMetadata
  } = await import("../web/src/protocol/nostr.ts");

  const myPk = "a".repeat(64);
  const peerPk = "b".repeat(64);
  const comm = {
    id: "buzz-live",
    name: "Acme Workspace",
    relayUrl: "wss://buzz.example.org",
    httpUrl: "https://buzz.example.org",
    addedAt: 1
  };

  // A. NIP-42 AUTH ordering when limitation.auth_required === true
  const sent = [];
  const statuses = [];
  const msgs = [];
  let seq = 1;
  let decryptCalls = 0;

  const rmAuth = new RelayManager(
    {
      onStatus: (_cid, st) => statuses.push(st),
      onNip11: () => {},
      onChannel: () => {},
      onMembers: () => {},
      onProfile: () => {},
      onMessage: (_cid, m) => msgs.push(m),
      onMessageEdit: () => {},
      onReaction: () => {},
      onDeletion: () => {},
      onReadState: () => {},
      onStars: () => {},
      onSidebarSort: () => {},
      isDmChannel: (_cid, chId) => chId === "uuid-dm-1"
    },
    {
      hasBridge: () => true,
      authWaitMs: 80,
      nip11: async () => ({ name: "Buzz Relay", limitation: { auth_required: true } }),
      connectRaw: async (id) => ({ id, status: "connected" }),
      signEvent: async (u) => ({ ...u, id: `auth-ev-${seq++}`, pubkey: myPk, sig: "ok-sig" }),
      verifyEvent: async () => ({ valid: true }),
      nip44Decrypt: async () => {
        decryptCalls++;
        throw new Error("not ciphertext");
      },
      sendRaw: async (_cid, raw) => {
        sent.push(JSON.parse(raw));
        return { ok: true };
      }
    }
  );
  rmAuth.setMyPubkey(myPk);
  await rmAuth.connect(comm);

  // Immediately after open: MUST stay "connecting" and send ZERO REQs while waiting for AUTH
  assert.equal(statuses[statuses.length - 1], "connecting");
  assert.equal(sent.length, 0, "Must wait for NIP-42 AUTH challenge before sending initial REQs");

  // Relay sends AUTH challenge within wait window
  await rmAuth.handleRawMessage(comm.id, JSON.stringify(["AUTH", "live-chal-1"]));
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], "AUTH");
  assert.equal(statuses[statuses.length - 1], "connecting", "Must stay connecting until AUTH OK");

  // Relay sends OK for AUTH -> marks connected and sends initial meta + appdata REQs
  await rmAuth.handleRawMessage(comm.id, JSON.stringify(["OK", sent[0][1].id, true, ""]));
  assert.equal(statuses[statuses.length - 1], "connected");
  assert.ok(sent.some((f) => f[0] === "REQ" && f[1] === "meta"), "Must send meta REQ after AUTH OK");
  assert.ok(sent.some((f) => f[0] === "REQ" && f[1] === "appdata"), "Must send appdata REQ after AUTH OK");

  // Channel subscription includes KIND_AGENT_MESSAGE (40002) alongside KIND_CHAT_MESSAGE (9)
  rmAuth.subscribeChannel(comm.id, "uuid-dm-1");
  const chReq = sent.find((f) => f[0] === "REQ" && f[1] === "ch:uuid-dm-1");
  assert.ok(chReq, "Channel REQ must be sent");
  assert.ok(chReq[2].kinds.includes(KIND_CHAT_MESSAGE));
  assert.ok(chReq[2].kinds.includes(KIND_AGENT_MESSAGE), "Channel REQ must subscribe to kind 40002");

  // Plaintext kind 9 in closed Buzz DM MUST NOT attempt NIP-44 decrypt or corrupt content
  assert.equal(looksLikeNip44Ciphertext("Hello from Buzz DM!"), false);
  await rmAuth.handleRawMessage(
    comm.id,
    JSON.stringify([
      "EVENT",
      "ch:uuid-dm-1",
      {
        id: "dm-plain-1",
        pubkey: peerPk,
        created_at: 1000,
        kind: KIND_CHAT_MESSAGE,
        tags: [["h", "uuid-dm-1"]],
        content: "Hello from Buzz DM!",
        sig: "ok-sig"
      }
    ])
  );
  assert.equal(decryptCalls, 0, "Plaintext DM message must not invoke nip44Decrypt");
  assert.equal(msgs[0]?.content, "Hello from Buzz DM!");

  // Even if a base64-looking >=132 char string fails NIP-44 decrypt, preserve original content
  const fakeB64 = "A".repeat(140);
  assert.equal(looksLikeNip44Ciphertext(fakeB64), true);
  await rmAuth.handleRawMessage(
    comm.id,
    JSON.stringify([
      "EVENT",
      "ch:uuid-dm-1",
      {
        id: "dm-b64-fallback",
        pubkey: peerPk,
        created_at: 1001,
        kind: KIND_CHAT_MESSAGE,
        tags: [["h", "uuid-dm-1"]],
        content: fakeB64,
        sig: "ok-sig"
      }
    ])
  );
  assert.equal(decryptCalls, 1);
  assert.equal(msgs[1]?.content, fakeB64, "Failed decrypt must fall back to original plaintext");

  // Incoming kind 40002 agent message parses and delivers as chat message
  await rmAuth.handleRawMessage(
    comm.id,
    JSON.stringify([
      "EVENT",
      "ch:uuid-dm-1",
      {
        id: "agent-msg-1",
        pubkey: peerPk,
        created_at: 1002,
        kind: KIND_AGENT_MESSAGE,
        tags: [["h", "uuid-dm-1"]],
        content: "Automated agent update",
        sig: "ok-sig"
      }
    ])
  );
  assert.equal(msgs[2]?.id, "agent-msg-1");
  assert.equal(msgs[2]?.content, "Automated agent update");
  rmAuth.destroy();

  // B. Non-auth relay proceeds after authWaitMs timeout and marks connected
  const noAuthSent = [];
  const noAuthStatuses = [];
  const rmOpen = new RelayManager(
    {
      onStatus: (_cid, st) => noAuthStatuses.push(st),
      onNip11: () => {},
      onChannel: () => {},
      onMembers: () => {},
      onProfile: () => {},
      onMessage: () => {},
      onMessageEdit: () => {},
      onReaction: () => {},
      onDeletion: () => {},
      onReadState: () => {},
      onStars: () => {},
      onSidebarSort: () => {}
    },
    {
      hasBridge: () => true,
      authWaitMs: 35,
      sendRaw: async (_cid, raw) => {
        noAuthSent.push(JSON.parse(raw));
        return { ok: true };
      }
    }
  );
  rmOpen.registerCommunity(comm);
  rmOpen.handleOpen(comm.id);
  assert.equal(noAuthSent.length, 0);
  assert.equal(noAuthStatuses[noAuthStatuses.length - 1], "connecting");
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(noAuthStatuses[noAuthStatuses.length - 1], "connected");
  assert.ok(noAuthSent.some((f) => f[0] === "REQ" && f[1] === "meta"));
  rmOpen.destroy();

  // C. Real Buzz kind 39000 UUID DM parsing, onChannel retention, onMembers fallback, getChannelLabel, and #general auto-select
  const dmEv = {
    id: "ev-dm-39000",
    pubkey: peerPk,
    created_at: 2000,
    kind: KIND_CHANNEL_METADATA,
    tags: [
      ["d", "9f4b2c1e-88aa-4c11-9001-abcdef123456"],
      ["name", "dm-alice-bob"],
      ["t", "dm"],
      ["private"],
      ["closed"],
      ["p", myPk],
      ["p", peerPk]
    ],
    content: "",
    sig: "0".repeat(128)
  };
  const parsedDm = parseChannelMetadata(dmEv, comm.id);
  assert.equal(parsedDm.isDm, true, "kind 39000 with ['t','dm'] must set isDm=true");
  assert.deepEqual(parsedDm.participants, [myPk, peerPk], "Must extract hex64 p tags");

  const store = new HornetStore();
  store.state.identity = { pubkey: myPk, npub: "npub1me" };
  store.state.communities = [comm];
  store.state.activeCommunityId = comm.id;

  const cb = store.relay.callbacks;
  // DM arrives first -> gets selected temporarily
  cb.onChannel(comm.id, parsedDm);
  assert.equal(store.state.channels[comm.id].length, 1, "UUID kind 39000 Buzz DM must NEVER be dropped");
  assert.equal(store.state.activeChannelId, parsedDm.id);

  // Without peer profile yet, getChannelLabel formats dm-alice-bob cleanly; with profile, uses peer display_name
  store.state.profiles[myPk] = { pubkey: myPk, name: "bob", display_name: "Bob Builder" };
  assert.equal(store.getChannelLabel(parsedDm), "Alice");
  cb.onProfile({ pubkey: peerPk, display_name: "Alice Mercer", name: "alice", updatedAt: 10 });
  assert.equal(store.getChannelLabel(parsedDm), "Alice Mercer");

  // DM with empty participants gets populated from onMembers (kind 39002)
  const dmNoP = parseChannelMetadata(
    {
      id: "ev-dm-nop",
      pubkey: peerPk,
      created_at: 2001,
      kind: KIND_CHANNEL_METADATA,
      tags: [["d", "uuid-dm-members"], ["name", "dm-peer"], ["t", "dm"]],
      content: "",
      sig: "0".repeat(128)
    },
    comm.id
  );
  cb.onChannel(comm.id, dmNoP);
  cb.onMembers(comm.id, "uuid-dm-members", [
    { pubkey: myPk, roles: ["member"] },
    { pubkey: peerPk, roles: ["member"] }
  ]);
  const hydratedDm = store.state.channels[comm.id].find((c) => c.id === "uuid-dm-members");
  assert.deepEqual(hydratedDm.participants, [myPk, peerPk], "onMembers must hydrate empty DM participants");

  // Non-DM channel arrives after DM -> auto-select upgrades from empty DM to random, then to general
  cb.onChannel(comm.id, {
    id: "random",
    communityId: comm.id,
    name: "random",
    about: "",
    isPrivate: false,
    isClosed: false,
    isDm: false,
    participants: [],
    createdAt: 2002,
    lastMessageAt: 0
  });
  assert.equal(store.state.activeChannelId, "random", "Non-DM channel should be preferred over initial DM");

  cb.onChannel(comm.id, {
    id: "general",
    communityId: comm.id,
    name: "general",
    about: "",
    isPrivate: false,
    isClosed: false,
    isDm: false,
    participants: [],
    createdAt: 2003,
    lastMessageAt: 0
  });
  assert.equal(store.state.activeChannelId, "general", "general should be preferred as default channel");

  // Once user explicitly selects a DM, incoming channels must NOT steal focus
  store.selectChannel(parsedDm.id);
  cb.onChannel(comm.id, {
    id: "announcements",
    communityId: comm.id,
    name: "announcements",
    about: "",
    isPrivate: false,
    isClosed: false,
    isDm: false,
    participants: [],
    createdAt: 2004,
    lastMessageAt: 0
  });
  assert.equal(store.state.activeChannelId, parsedDm.id, "Manual user selection must be preserved");
});


/* ==================== 12. Media Uploads, imeta filename, & Blossom Auth Loading ==================== */

test("protocol: imeta tags read and write filename for Buzz Desktop compatibility", () => {
  const hash = "a".repeat(64);
  const tag = buildImetaTag({
    url: `https://relay.example.org/media/${hash}.png`,
    mimeType: "image/png",
    sha256: hash,
    size: 12345,
    filename: "diagram.png",
    dim: "800x600"
  });
  assert.ok(tag.includes("filename diagram.png"), `Expected filename field in imeta: ${JSON.stringify(tag)}`);
  assert.ok(tag.includes("alt diagram.png"), `Expected alt field in imeta: ${JSON.stringify(tag)}`);

  const parsed = parseImetaTags([
    [
      "imeta",
      `url https://relay.example.org/media/${hash}.png`,
      "m image/png",
      "size 458070",
      `x ${hash}`,
      "filename screenshot.png",
      "dim 1448x968"
    ]
  ]);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].filename, "screenshot.png");
  assert.equal(parsed[0].dim, "1448x968");
  assert.equal(parsed[0].sha256, hash);
});

test("media: native mode renders Blossom loading placeholder instead of unauthenticated <img> and deduplicates fetches", async () => {
  resetNativeBridgeForTest();
  let fetchCalls = 0;
  let resolveFetch;
  const fetchPromise = new Promise((r) => {
    resolveFetch = r;
  });

  const prevWindow = globalThis.window;
  globalThis.window = {
    bezel: {
      invoke: async (cmd, payload) => {
        if (cmd === "native.media" && payload.action === "fetch") {
          fetchCalls += 1;
          return fetchPromise;
        }
        return {};
      },
      on: () => () => {}
    }
  };

  try {
    const store = new HornetStore();
    store.state.communities = [
      {
        id: "c1",
        name: "Test",
        relayUrl: "wss://relay.example.org",
        httpUrl: "https://relay.example.org",
        color: "#f59e0b",
        unreadCount: 0
      }
    ];
    const hash = "b".repeat(64);
    const att = {
      url: `https://relay.example.org/media/${hash}.png`,
      mimeType: "image/png",
      sha256: hash,
      filename: "photo.png",
      size: 1024
    };

    const html1 = renderAttachment(att, store, "c1");
    assert.ok(!html1.includes("<img"), `Must not fire unauthenticated <img> before Blossom auth resolves: ${html1}`);
    assert.ok(html1.includes("att-image-loading"), "Expected loading placeholder");

    // Second render while in flight must NOT trigger a second native.media.fetch
    renderAttachment(att, store, "c1");
    assert.equal(fetchCalls, 1, "Concurrent ensureMediaLoaded calls must be deduplicated");

    resolveFetch({
      dataUrl: "data:image/png;base64,iVBORw0KGgo=",
      mimeType: "image/png",
      size: 10,
      cached: false
    });
    await new Promise((r) => setTimeout(r, 10));

    const html2 = renderAttachment(att, store, "c1");
    assert.ok(html2.includes('src="data:image/png;base64,iVBORw0KGgo="'), `Expected authenticated data URL <img>: ${html2}`);
  } finally {
    resetNativeBridgeForTest();
    globalThis.window = prevWindow;
  }
});

test("media: native file drop uploads paths via native.media.uploadPath and surfaces errors via toast", async () => {
  resetNativeBridgeForTest();
  const uploadedPaths = [];
  const hash = "c".repeat(64);

  const prevWindow = globalThis.window;
  globalThis.window = {
    bezel: {
      invoke: async (cmd, payload) => {
        if (cmd === "native.media" && payload.action === "uploadPath") {
          uploadedPaths.push(payload.path);
          if (payload.path.endsWith("bad.png")) {
            throw new Error("Upload failed (403): forbidden");
          }
          return {
            url: `https://relay.example.org/media/${hash}.png`,
            sha256: hash,
            mimeType: "image/png",
            filename: "good.png",
            size: 512,
            dim: "64x64",
            previewDataUrl: "data:image/png;base64,AA=="
          };
        }
        return {};
      },
      on: () => () => {}
    }
  };

  try {
    const store = new HornetStore();
    store.state.communities = [
      {
        id: "c1",
        name: "Test",
        relayUrl: "wss://relay.example.org",
        httpUrl: "https://relay.example.org",
        color: "#f59e0b",
        unreadCount: 0
      }
    ];
    store.state.activeCommunityId = "c1";
    store.state.activeChannelId = "ch-1";

    await store.uploadDroppedPaths(["/tmp/good.png", "/tmp/bad.png"]);
    assert.deepEqual(uploadedPaths, ["/tmp/good.png", "/tmp/bad.png"]);
    assert.equal(store.state.pendingAttachments.length, 1);
    assert.equal(store.state.pendingAttachments[0].filename, "good.png");
    assert.equal(store.state.pendingAttachments[0].dim, "64x64");
    assert.equal(store.state.mediaDataUrls[`https://relay.example.org/media/${hash}.png`], "data:image/png;base64,AA==");
    assert.ok(store.state.toasts.some((t) => t.kind === "error" && t.message.includes("Upload failed (403)")));
    assert.equal(store.state.uploadingCount, 0);
  } finally {
    resetNativeBridgeForTest();
    globalThis.window = prevWindow;
  }
});
