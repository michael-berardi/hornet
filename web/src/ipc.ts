import type {
  AgentHarness,
  AppInfo,
  AppSettings,
  BuzzImportResult,
  Community,
  FetchedMedia,
  MediaCacheUsage,
  Nip11Info,
  NostrEvent,
  PersistedStore,
  PluginRecord,
  UnsignedNostrEvent,
  UpdateInfo,
  UploadedMedia
} from "./types.ts";

export interface BezelBridge {
  invoke: <T = unknown>(command: string, payload?: Record<string, unknown>) => Promise<T>;
  on: <T = unknown>(event: string, handler: (payload: T) => void) => (() => void) | void;
}

declare global {
  interface Window {
    bezel?: BezelBridge;
  }
}

let capturedBridge: BezelBridge | null = null;
let bridgeIsolated = false;

function getBridge(): BezelBridge | null {
  if (capturedBridge) return capturedBridge;
  if (typeof window !== "undefined" && typeof window.bezel?.invoke === "function") {
    return window.bezel;
  }
  return null;
}

/**
 * Capture the native Bezel bridge in a module-private closure and remove `window.bezel`
 * so untrusted plugins loaded in the WebView cannot access native IPC directly.
 */
export function isolateNativeBridge(): void {
  if (bridgeIsolated) return;
  if (typeof window !== "undefined" && typeof window.bezel?.invoke === "function") {
    capturedBridge = window.bezel;
    try {
      delete (window as { bezel?: BezelBridge }).bezel;
    } catch {
      try {
        Object.defineProperty(window, "bezel", {
          value: undefined,
          writable: true,
          configurable: true
        });
      } catch {
        // Non-configurable host property
      }
    }
  }
  bridgeIsolated = true;
}

export function resetNativeBridgeForTest(): void {
  capturedBridge = null;
  bridgeIsolated = false;
}

export function hasNativeBridge(): boolean {
  const b = getBridge();
  return b !== null && typeof b.invoke === "function";
}

async function invoke<T>(command: string, payload: Record<string, unknown>): Promise<T> {
  const b = getBridge();
  if (!b) {
    throw new Error(`Native bridge unavailable for ${command}.${String(payload.action ?? "")}`);
  }
  return b.invoke<T>(command, payload);
}

export function onNativeEvent<T>(event: string, handler: (payload: T) => void): () => void {
  const b = getBridge();
  if (!b || typeof b.on !== "function") {
    return () => {};
  }
  const unsub = b.on<T>(event, handler);
  return typeof unsub === "function" ? unsub : () => {};
}

export const nativeIdentity = {
  restore: () =>
    invoke<{ pubkey: string | null; npub: string | null; hasBuzzDesktopKey: boolean }>(
      "native.identity",
      { action: "restore" }
    ),
  create: () =>
    invoke<{ pubkey: string; npub: string }>("native.identity", { action: "create" }),
  import: (secret: string) =>
    invoke<{ pubkey: string; npub: string }>("native.identity", { action: "import", secret }),
  importBuzzDesktop: () =>
    invoke<BuzzImportResult>("native.identity", { action: "importBuzzDesktop" }),
  export: () =>
    invoke<{ nsec: string; pubkey: string; npub: string }>("native.identity", { action: "export" }),
  signOut: () => invoke<{ ok: boolean }>("native.identity", { action: "signOut" }),
  signEvent: (event: UnsignedNostrEvent) =>
    invoke<NostrEvent>("native.identity", { action: "signEvent", ...event }),
  verifyEvent: (event: NostrEvent) =>
    invoke<{ valid: boolean }>("native.identity", { action: "verifyEvent", event }),
  nip44Encrypt: (plaintext: string, pubkey = "") =>
    invoke<{ ciphertext: string }>("native.identity", {
      action: "nip44Encrypt",
      pubkey,
      plaintext
    }),
  nip44Decrypt: (ciphertext: string, pubkey = "") =>
    invoke<{ plaintext: string }>("native.identity", {
      action: "nip44Decrypt",
      pubkey,
      ciphertext
    }),
  nip98Header: (url: string, method: string, body?: string) =>
    invoke<{ authorization: string }>("native.identity", {
      action: "nip98Header",
      url,
      method,
      ...(body !== undefined ? { body } : {})
    }),
  blossomAuth: (verb: "upload" | "get", sha256: string, content?: string) =>
    invoke<{ authorization: string }>("native.identity", {
      action: "blossomAuth",
      verb,
      sha256,
      ...(content !== undefined ? { content } : {})
    })
};

export const nativeRelay = {
  connect: (id: string, url: string) =>
    invoke<{ id: string; status: "connecting" | "connected" }>("native.relay", {
      action: "connect",
      id,
      url
    }),
  send: (id: string, message: string) =>
    invoke<{ ok: boolean }>("native.relay", { action: "send", id, message }),
  close: (id: string) =>
    invoke<{ ok: boolean }>("native.relay", { action: "close", id }),
  http: (
    url: string,
    opts?: { method?: string; headers?: Record<string, string>; body?: string; nip98?: boolean }
  ) =>
    invoke<{ status: number; headers: Record<string, string>; body: string }>("native.relay", {
      action: "http",
      url,
      ...opts
    }),
  nip11: (relayUrl: string) =>
    invoke<Nip11Info>("native.relay", { action: "nip11", relayUrl }),
  onOpen: (fn: (p: { id: string; url: string }) => void) =>
    onNativeEvent("hornet:relay:open", fn),
  onMessage: (fn: (p: { id: string; data: string }) => void) =>
    onNativeEvent("hornet:relay:message", fn),
  onClose: (fn: (p: { id: string; code: number; reason: string }) => void) =>
    onNativeEvent("hornet:relay:close", fn),
  onError: (fn: (p: { id: string; error: string }) => void) =>
    onNativeEvent("hornet:relay:error", fn)
};

export const nativeMedia = {
  upload: (relayHttpUrl: string, filename: string, mimeType: string, base64: string) =>
    invoke<UploadedMedia>("native.media", {
      action: "upload",
      relayHttpUrl,
      filename,
      mimeType,
      base64
    }),
  uploadPath: (relayHttpUrl: string, path: string) =>
    invoke<UploadedMedia>("native.media", {
      action: "uploadPath",
      relayHttpUrl,
      path
    }),
  fetch: (relayHttpUrl: string, url: string, sha256?: string) =>
    invoke<FetchedMedia>("native.media", {
      action: "fetch",
      relayHttpUrl,
      url,
      ...(sha256 ? { sha256 } : {})
    }),
  saveDownload: (relayHttpUrl: string, url: string, filename: string, sha256?: string) =>
    invoke<{ path: string; size: number }>("native.media", {
      action: "saveDownload",
      relayHttpUrl,
      url,
      filename,
      ...(sha256 ? { sha256 } : {})
    }),
  revealFile: (path: string) =>
    invoke<{ ok: boolean }>("native.media", { action: "revealFile", path }),
  copyImage: (relayHttpUrl: string, url: string, sha256?: string) =>
    invoke<{ ok: boolean }>("native.media", {
      action: "copyImage",
      relayHttpUrl,
      url,
      ...(sha256 ? { sha256 } : {})
    }),
  cacheUsage: () => invoke<MediaCacheUsage>("native.media", { action: "cacheUsage" }),
  cacheClear: () => invoke<{ ok: boolean; freedBytes: number }>("native.media", { action: "cacheClear" })
};

export const nativeStore = {
  load: () => invoke<PersistedStore>("native.store", { action: "load" }),
  saveCommunities: (communities: Community[], activeCommunityId: string | null) =>
    invoke<{ ok: boolean }>("native.store", {
      action: "saveCommunities",
      communities,
      activeCommunityId
    }),
  saveSettings: (settings: AppSettings) =>
    invoke<{ ok: boolean }>("native.store", { action: "saveSettings", settings }),
  saveDraft: (key: string, text: string) =>
    invoke<{ ok: boolean }>("native.store", { action: "saveDraft", key, text }),
  mergeSeen: (community: string, entries: Record<string, number>) =>
    invoke<{ merged: Record<string, number> }>("native.store", {
      action: "mergeSeen",
      community,
      entries
    })
};

export const nativePlugins = {
  list: () => invoke<{ plugins: PluginRecord[] }>("native.plugins", { action: "list" }),
  importUrl: (id: string, url: string, sha256?: string) =>
    invoke<{ plugin: PluginRecord }>("native.plugins", {
      action: "importUrl",
      id,
      url,
      ...(sha256 ? { sha256 } : {})
    }),
  importFolder: (path?: string) =>
    invoke<{ plugin: PluginRecord }>("native.plugins", {
      action: "importFolder",
      ...(path ? { path } : {})
    }),
  importFromBuzz: () =>
    invoke<{ imported: PluginRecord[] }>("native.plugins", { action: "importFromBuzz" }),
  setEnabled: (id: string, enabled: boolean) =>
    invoke<{ ok: boolean }>("native.plugins", { action: "setEnabled", id, enabled }),
  remove: (id: string) =>
    invoke<{ ok: boolean }>("native.plugins", { action: "remove", id }),
  readSource: (id: string) =>
    invoke<{ source: string }>("native.plugins", { action: "readSource", id })
};

export const nativeShell = {
  setBadge: (count: number, unread: boolean) =>
    invoke<{ ok: boolean }>("native.shell", { action: "setBadge", count, unread }),
  notify: (title: string, body: string, communityId?: string, channelId?: string) =>
    invoke<{ ok: boolean }>("native.shell", {
      action: "notify",
      title,
      body,
      ...(communityId ? { communityId } : {}),
      ...(channelId ? { channelId } : {})
    }),
  notificationPermission: (request?: boolean) =>
    invoke<{ state: "granted" | "denied" | "prompt" }>("native.shell", {
      action: "notificationPermission",
      ...(request !== undefined ? { request } : {})
    }),
  takeDeepLinks: () => invoke<{ urls: string[] }>("native.shell", { action: "takeDeepLinks" }),
  openUrl: (url: string) => invoke<{ ok: boolean }>("native.shell", { action: "openUrl", url }),
  clipboardReadImage: () =>
    invoke<{ base64: string; mimeType: string; filename: string } | null>("native.shell", {
      action: "clipboardReadImage"
    }),
  keepAwake: (hold: boolean) =>
    invoke<{ ok: boolean }>("native.shell", { action: "keepAwake", hold }),
  appInfo: () => invoke<AppInfo>("native.shell", { action: "appInfo" }),
  titleBarDoubleClick: () =>
    invoke<{ ok: boolean }>("native.shell", { action: "titleBarDoubleClick" }),
  checkUpdate: () => invoke<UpdateInfo>("native.shell", { action: "checkUpdate" }),
  onDeepLink: (fn: (p: { url: string }) => void) => onNativeEvent("hornet:deep-link", fn),
  onNotificationClick: (fn: (p: { communityId: string; channelId: string }) => void) =>
    onNativeEvent("hornet:notification-click", fn),
  onFileDrop: (fn: (p: { paths?: string[]; x?: number; y?: number }) => void) =>
    onNativeEvent("bezel:drop", fn),
  onDragEnter: (fn: (p: { paths?: string[]; x?: number; y?: number }) => void) =>
    onNativeEvent("bezel:drag-enter", fn),
  onDragLeave: (fn: () => void) =>
    onNativeEvent("bezel:drag-leave", fn)
};

export const nativeAgents = {
  detectHarnesses: () =>
    invoke<{ harnesses: AgentHarness[] }>("native.agents", { action: "detectHarnesses" }),
  spawn: (opts: {
    id: string;
    command: string;
    args?: string[];
    cwd?: string;
    cols?: number;
    rows?: number;
  }) => invoke<{ id: string; pid: number }>("native.agents", { action: "spawn", ...opts }),
  write: (id: string, data: string) =>
    invoke<{ ok: boolean }>("native.agents", { action: "write", id, data }),
  resize: (id: string, cols: number, rows: number) =>
    invoke<{ ok: boolean }>("native.agents", { action: "resize", id, cols, rows }),
  kill: (id: string) => invoke<{ ok: boolean }>("native.agents", { action: "kill", id }),
  onData: (fn: (p: { id: string; data: string }) => void) =>
    onNativeEvent("hornet:pty:data", fn),
  onExit: (fn: (p: { id: string; code: number }) => void) =>
    onNativeEvent("hornet:pty:exit", fn)
};
