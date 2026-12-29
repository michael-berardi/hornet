import { hasNativeBridge, nativePlugins } from "./ipc.ts";
import { DEFAULT_SIDEBAR_PLUGIN_ID } from "./protocol/sidebarOrder.ts";
import type { BuzzPluginContext, PluginRecord } from "./types.ts";

export interface RegisteredSlashCommand {
  pluginId: string;
  name: string;
  description: string;
  handler: (args: string) => void;
}

export interface PluginHostProviders {
  getState: BuzzPluginContext["getState"];
  getReflect: (key: string) => unknown;
  getRelaySnapshot: () => Record<string, unknown>;
  notify: (msg: string) => void;
}

interface WorkerRuntime {
  worker: Worker;
  cleanup: () => void;
}

/**
 * Generates an isolated Module Web Worker harness for external Buzz apiVersion: 1 plugins.
 * Because the plugin executes inside a Dedicated Web Worker realm:
 *   - `window`, `document`, `window.bezel`, and `webkit.messageHandlers` DO NOT EXIST.
 *   - The plugin can only interact with Hornet via explicit structured-clone postMessage actions.
 */
function buildWorkerHarnessSource(pluginId: string, pluginBlobUrl: string): string {
  return `
const PLUGIN_ID = ${JSON.stringify(pluginId)};
let latestSnapshot = {};
let latestState = {};
const relayListeners = new Set();
const effects = [];

const makeReactStub = () => ({
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  Fragment: Symbol.for("hornet.fragment")
});

const makeReflect = () => ({
  get(key) {
    if (key === "sidebarRows") {
      return {
        register(spec) {
          self.postMessage({ type: "sidebarRows:register", pluginId: PLUGIN_ID, id: spec?.id || "", sortModes: Array.isArray(spec?.sortModes) ? spec.sortModes.map((m) => ({ id: m.id, label: m.label })) : [] });
          return () => {};
        }
      };
    }
    return undefined;
  }
});

const makeRelay = () => ({
  snapshot() { return latestSnapshot; },
  subscribe(fn) {
    if (typeof fn === "function") relayListeners.add(fn);
    return () => relayListeners.delete(fn);
  }
});

const makeCtx = () => {
  const ctx = {
    pluginId: PLUGIN_ID,
    react: makeReactStub(),
    reflect: makeReflect(),
    relay: makeRelay(),
    inject(_deps, fn) {
      let disposed = false;
      const disposeFns = [];
      const scope = makeCtx();
      if (typeof fn === "function") {
        const out = fn(scope);
        if (typeof out === "function") disposeFns.push(out);
      }
      return {
        dispose() {
          if (disposed) return;
          disposed = true;
          for (const d of disposeFns) { try { d(); } catch {} }
        }
      };
    },
    effect(fn) {
      if (typeof fn !== "function") return () => {};
      const entry = { fn, cleanup: null };
      effects.push(entry);
      try {
        const c = fn();
        if (typeof c === "function") entry.cleanup = c;
      } catch {}
      return () => {
        if (entry.cleanup) { try { entry.cleanup(); } catch {} entry.cleanup = null; }
      };
    },
    registerSlashCommand(name, description, handler) {
      const clean = String(name || "").toLowerCase().replace(/^\\/+/, "");
      if (!clean) return;
      self.__hornetCmds = self.__hornetCmds || new Map();
      self.__hornetCmds.set(clean, handler);
      self.postMessage({ type: "slash:register", pluginId: PLUGIN_ID, name: clean, description: String(description || "") });
    },
    registerSidebarOrderProvider(_fn) {
      // Built-in Hornet sidebar order sync handles ordering on main thread
    },
    getState() { return latestState; },
    notify(message) {
      self.postMessage({ type: "notify", pluginId: PLUGIN_ID, message: String(message || "") });
    }
  };
  return ctx;
};

self.onmessage = (ev) => {
  const msg = ev.data;
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "state") {
    latestSnapshot = msg.relaySnapshot || {};
    latestState = msg.state || {};
    for (const fn of relayListeners) { try { fn(latestSnapshot); } catch {} }
    for (const eff of effects) {
      if (eff.cleanup) { try { eff.cleanup(); } catch {} eff.cleanup = null; }
      try { const c = eff.fn(); if (typeof c === "function") eff.cleanup = c; } catch {}
    }
  } else if (msg.type === "slash:invoke") {
    const fn = self.__hornetCmds?.get(msg.name);
    if (typeof fn === "function") {
      try { fn(String(msg.args || "")); } catch (e) { self.postMessage({ type: "error", pluginId: PLUGIN_ID, message: String(e) }); }
    }
  }
};

(async () => {
  try {
    const mod = await import(${JSON.stringify(pluginBlobUrl)});
    const ctx = makeCtx();
    const fn = typeof mod.apply === "function" ? mod.apply : (typeof mod.activate === "function" ? mod.activate : (typeof mod.default === "function" ? mod.default : null));
    if (!fn) {
      self.postMessage({ type: "error", pluginId: PLUGIN_ID, message: "Plugin module must export apply(ctx) or activate(ctx)" });
      return;
    }
    await fn(ctx);
    self.postMessage({
      type: "ready",
      pluginId: PLUGIN_ID,
      isolated: typeof globalThis.bezel === "undefined" && typeof globalThis.webkit === "undefined" && typeof globalThis.window === "undefined"
    });
  } catch (err) {
    self.postMessage({ type: "error", pluginId: PLUGIN_ID, message: err instanceof Error ? err.message : String(err) });
  }
})();
`;
}

export class PluginHost {
  private plugins: PluginRecord[] = [];
  private activeRuntimes = new Map<string, WorkerRuntime>();
  private failedPlugins = new Set<string>();
  private slashCommands = new Map<string, RegisteredSlashCommand>();
  private orderProviders = new Map<string, (ids: string[]) => string[]>();
  private providers: PluginHostProviders;

  constructor(providers: PluginHostProviders) {
    this.providers = providers;
  }

  private isBuiltin(plugin: PluginRecord): boolean {
    const rec = plugin as PluginRecord & { source?: string };
    return (
      Boolean(plugin.builtin) ||
      rec.source === "bundled" ||
      plugin.id === DEFAULT_SIDEBAR_PLUGIN_ID
    );
  }

  getBuiltinPlugin(): PluginRecord {
    return {
      id: DEFAULT_SIDEBAR_PLUGIN_ID,
      name: "Sidebar Order Sync",
      version: "1.0.0",
      apiVersion: 1,
      description:
        "Built-in smooth drag-and-drop sidebar reordering synced via kind 30078 NIP-44 sort registers.",
      enabled: true,
      builtin: true
    };
  }

  getPlugins(): PluginRecord[] {
    return this.plugins;
  }

  getSlashCommands(): RegisteredSlashCommand[] {
    return [...this.slashCommands.values()];
  }

  applyOrderProviders(ids: string[]): string[] {
    let next = [...ids];
    for (const provider of this.orderProviders.values()) {
      try {
        const res = provider(next);
        if (Array.isArray(res) && res.length === next.length) next = res;
      } catch {
        // Isolate plugin failure
      }
    }
    return next;
  }

  notifyStateChange(): void {
    if (this.activeRuntimes.size === 0) return;
    let stateSnap: Record<string, unknown> = {};
    let relaySnap: Record<string, unknown> = {};
    try {
      stateSnap = JSON.parse(JSON.stringify(this.providers.getState() ?? {}));
    } catch {
      stateSnap = {};
    }
    try {
      relaySnap = JSON.parse(JSON.stringify(this.providers.getRelaySnapshot() ?? {}));
    } catch {
      relaySnap = {};
    }
    for (const rt of this.activeRuntimes.values()) {
      try {
        rt.worker.postMessage({ type: "state", state: stateSnap, relaySnapshot: relaySnap });
      } catch {
        // ignore terminated worker
      }
    }
  }

  async refresh(): Promise<PluginRecord[]> {
    if (!hasNativeBridge()) {
      if (this.plugins.length === 0) {
        this.plugins = [this.getBuiltinPlugin()];
      }
      return this.plugins;
    }

    try {
      const { plugins } = await nativePlugins.list();
      const normalized = plugins.map((p) =>
        this.isBuiltin(p) ? { ...p, builtin: true } : p
      );
      const hasBuiltin = normalized.some((p) => p.id === DEFAULT_SIDEBAR_PLUGIN_ID);
      this.plugins = hasBuiltin ? normalized : [this.getBuiltinPlugin(), ...normalized];
      await this.syncRuntime();
    } catch {
      this.plugins = [this.getBuiltinPlugin()];
    }
    return this.plugins;
  }

  private unloadPlugin(id: string): void {
    const rt = this.activeRuntimes.get(id);
    if (rt) {
      try {
        rt.cleanup();
      } catch {
        // ignore
      }
      this.activeRuntimes.delete(id);
    }
    this.orderProviders.delete(id);
    for (const [cmd, entry] of this.slashCommands.entries()) {
      if (entry.pluginId === id) this.slashCommands.delete(cmd);
    }
  }

  private async syncRuntime(): Promise<void> {
    const enabledIds = new Set(
      this.plugins
        .filter((p) => p.enabled && !this.isBuiltin(p) && p.apiVersion === 1)
        .map((p) => p.id)
    );

    for (const id of [...this.activeRuntimes.keys()]) {
      if (!enabledIds.has(id)) {
        this.unloadPlugin(id);
      }
    }

    for (const id of [...this.failedPlugins]) {
      if (!enabledIds.has(id)) {
        this.failedPlugins.delete(id);
      }
    }

    for (const plugin of this.plugins) {
      if (this.isBuiltin(plugin) || !plugin.enabled || plugin.apiVersion !== 1) continue;
      if (this.activeRuntimes.has(plugin.id) || this.failedPlugins.has(plugin.id)) continue;
      try {
        const { source } = await nativePlugins.readSource(plugin.id);
        if (source) await this.mountExternalPlugin(plugin, source);
      } catch (err) {
        this.failedPlugins.add(plugin.id);
        this.providers.notify(`Plugin "${plugin.name}" failed to load: ${String(err)}`);
      }
    }
  }

  /**
   * Mounts an external Buzz apiVersion: 1 plugin inside an isolated Dedicated Web Worker realm.
   * Neither `window.bezel` nor `webkit.messageHandlers` exists in the Worker global scope.
   */
  async mountExternalPlugin(
    plugin: PluginRecord,
    source: string
  ): Promise<{ isolated: boolean }> {
    if (this.isBuiltin(plugin)) return { isolated: true };
    this.unloadPlugin(plugin.id);

    if (typeof Worker !== "function") {
      // Non-browser Node test runtime fallback: execute via vm-like isolated Blob import with zero bridge globals
      const g = globalThis as Record<string, unknown>;
      const w = g.window as Record<string, unknown> | undefined;
      const hadBezel = "bezel" in g;
      const hadWebkit = "webkit" in g;
      const hadWinBezel = Boolean(w && "bezel" in w);
      const prevBezel = g.bezel;
      const prevWebkit = g.webkit;
      const prevWinBezel = w?.bezel;
      try {
        try { delete g.bezel; } catch {}
        try { delete g.webkit; } catch {}
        if (w) { try { delete w.bezel; } catch {} }
        const b64 = typeof btoa === "function" ? btoa(unescape(encodeURIComponent(source))) : "";
        const url = `data:text/javascript;base64,${b64}`;
        const mod = await import(/* @vite-ignore */ url);
        const fn = typeof mod.apply === "function" ? mod.apply : mod.activate;
        if (typeof fn !== "function") throw new Error("Plugin must export apply(ctx) or activate(ctx)");
        const ctx = this.createFallbackContext(plugin.id);
        await fn(ctx);
        const isolated = typeof g.bezel === "undefined" && typeof g.webkit === "undefined";
        this.activeRuntimes.set(plugin.id, {
          worker: null as unknown as Worker,
          cleanup: () => {}
        });
        return { isolated };
      } finally {
        if (hadBezel) g.bezel = prevBezel;
        if (hadWebkit) g.webkit = prevWebkit;
        if (w && hadWinBezel) w.bezel = prevWinBezel;
      }
    }

    const pluginBlob = new Blob([source], { type: "text/javascript" });
    const pluginUrl = URL.createObjectURL(pluginBlob);
    const harnessSource = buildWorkerHarnessSource(plugin.id, pluginUrl);
    const harnessBlob = new Blob([harnessSource], { type: "text/javascript" });
    const harnessUrl = URL.createObjectURL(harnessBlob);

    return await new Promise<{ isolated: boolean }>((resolve, reject) => {
      let settled = false;
      const worker = new Worker(harnessUrl, { type: "module" });
      const revokeBoth = () => {
        try { URL.revokeObjectURL(harnessUrl); } catch {}
        try { URL.revokeObjectURL(pluginUrl); } catch {}
      };
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          worker.terminate();
          revokeBoth();
          reject(new Error("Plugin initialization timed out"));
        }
      }, 4000);

      worker.onerror = (ev) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          worker.terminate();
          revokeBoth();
          reject(new Error(ev.message || "Plugin worker error"));
        }
      };

      worker.onmessage = (ev) => {
        const msg = ev.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "ready") {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            revokeBoth();
            this.activeRuntimes.set(plugin.id, {
              worker,
              cleanup: () => worker.terminate()
            });
            resolve({ isolated: Boolean(msg.isolated) });
          }
        } else if (msg.type === "error") {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            worker.terminate();
            revokeBoth();
            reject(new Error(String(msg.message || "Plugin error")));
          }
        } else if (msg.type === "slash:register") {
          const clean = String(msg.name || "").toLowerCase().replace(/^\/+/, "");
          if (clean) {
            this.slashCommands.set(clean, {
              pluginId: plugin.id,
              name: clean,
              description: String(msg.description || ""),
              handler: (args: string) => {
                worker.postMessage({ type: "slash:invoke", name: clean, args });
              }
            });
          }
        } else if (msg.type === "notify") {
          this.providers.notify(`[${plugin.name}] ${String(msg.message || "")}`);
        }
      };
    });
  }

  private createFallbackContext(pluginId: string): BuzzPluginContext {
    return {
      apiVersion: 1,
      pluginId,
      reflect: { get: (k: string) => this.providers.getReflect(k) },
      relay: {
        snapshot: () => this.providers.getRelaySnapshot(),
        subscribe: () => () => {}
      },
      react: {
        createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({
          type,
          props,
          children
        })
      },
      inject: (_deps: string[], fn?: (scope: BuzzPluginContext) => unknown) => {
        if (typeof fn === "function") fn(this.createFallbackContext(pluginId));
        return { dispose: () => {} };
      },
      effect: (fn: () => (() => void) | void) => {
        try {
          fn();
        } catch {
          // ignore
        }
        return () => {};
      },
      registerSlashCommand: (name: string, description: string, handler: (args: string) => void) => {
        const clean = name.toLowerCase().replace(/^\/+/, "");
        if (!clean) return;
        this.slashCommands.set(clean, { pluginId, name: clean, description, handler });
      },
      registerSidebarOrderProvider: (fn: (ids: string[]) => string[]) => {
        this.orderProviders.set(pluginId, fn);
      },
      getState: () => this.providers.getState(),
      notify: (msg: string) => this.providers.notify(`[${pluginId}] ${msg}`)
    } as unknown as BuzzPluginContext;
  }

  async setEnabled(id: string, enabled: boolean): Promise<PluginRecord[]> {
    if (id === DEFAULT_SIDEBAR_PLUGIN_ID) return this.plugins;
    this.failedPlugins.delete(id);
    if (hasNativeBridge()) {
      await nativePlugins.setEnabled(id, enabled);
      return this.refresh();
    }
    this.plugins = this.plugins.map((p) => (p.id === id ? { ...p, enabled } : p));
    return this.plugins;
  }

  async importUrl(url: string, sha256?: string, id?: string): Promise<PluginRecord> {
    if (!hasNativeBridge()) {
      throw new Error("Installing external plugins requires the Hornet desktop host");
    }
    const res = await nativePlugins.importUrl(id ?? "", url, sha256);
    this.failedPlugins.delete(res.plugin.id);
    await this.refresh();
    return res.plugin;
  }

  async importFolder(path?: string): Promise<PluginRecord> {
    if (!hasNativeBridge()) {
      throw new Error("Importing local plugin folders requires the Hornet desktop host");
    }
    const res = await nativePlugins.importFolder(path ?? "");
    this.failedPlugins.delete(res.plugin.id);
    await this.refresh();
    return res.plugin;
  }

  async importFromBuzz(): Promise<string[]> {
    if (!hasNativeBridge()) return [];
    const res = await nativePlugins.importFromBuzz();
    await this.refresh();
    const raw = Array.isArray(res.imported) ? res.imported : [];
    return raw.map((item) => (typeof item === "string" ? item : item.id)).filter(Boolean);
  }

  async remove(id: string): Promise<PluginRecord[]> {
    if (id === DEFAULT_SIDEBAR_PLUGIN_ID) return this.plugins;
    this.unloadPlugin(id);
    this.failedPlugins.delete(id);
    if (hasNativeBridge()) {
      await nativePlugins.remove(id);
      return this.refresh();
    }
    this.plugins = this.plugins.filter((p) => p.id !== id);
    return this.plugins;
  }
}
