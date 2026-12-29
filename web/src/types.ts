export type ThemeMode = "dark" | "light" | "system";
export type AccentName = "amber" | "magenta" | "iris" | "cobalt" | "citrus" | "mono";
export type DensityMode = "comfortable" | "compact";

export interface IdentityInfo {
  pubkey: string;
  npub: string;
  hasBuzzDesktopKey?: boolean;
}

export interface ImportedLegacyCommunity {
  url: string;
  name?: string;
}

export interface ImportedBuzzProfile {
  name?: string;
  display_name?: string;
  picture?: string;
  about?: string;
}

export interface BuzzImportResult {
  pubkey: string;
  npub: string;
  importedPlugins?: string[];
  legacyCommunities?: (string | ImportedLegacyCommunity)[];
  selectedCommunity?: string;
  importedProfile?: ImportedBuzzProfile;
}

export interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

export interface UnsignedNostrEvent {
  kind: number;
  created_at: number;
  tags: string[][];
  content: string;
}

export interface Nip11Info {
  name?: string;
  description?: string;
  pubkey?: string;
  contact?: string;
  supported_nips?: number[];
  software?: string;
  version?: string;
  icon?: string;
  limitation?: Record<string, unknown>;
}

export interface Community {
  id: string;
  name: string;
  relayUrl: string;
  httpUrl: string;
  icon?: string;
  description?: string;
  inviteCode?: string;
  addedAt: number;
}

export interface UserProfile {
  pubkey: string;
  display_name?: string;
  name?: string;
  title?: string;
  about?: string;
  nip05?: string;
  picture?: string;
  agent_type?: string;
  bot?: boolean;
  updatedAt?: number;
}

export interface Channel {
  id: string;
  communityId: string;
  name: string;
  about: string;
  picture?: string;
  isPrivate: boolean;
  isClosed: boolean;
  isDm: boolean;
  participants: string[];
  sourceKind?: number;
  createdAt: number;
  lastMessageAt: number;
  lastMessagePreview?: string;
}

export interface ChannelMember {
  pubkey: string;
  roles: string[];
}

export interface MediaAttachment {
  url: string;
  mimeType: string;
  sha256?: string;
  size?: number;
  filename?: string;
  dim?: string;
  duration?: number;
  alt?: string;
  waveform?: number[];
}

export interface ChatMessage {
  id: string;
  communityId: string;
  channelId: string;
  pubkey: string;
  createdAt: number;
  content: string;
  tags: string[][];
  rootId?: string;
  replyToId?: string;
  mentions: string[];
  attachments: MediaAttachment[];
  edited?: boolean;
  editedAt?: number;
  deleted?: boolean;
  isDm?: boolean;
}

export interface MessageEdit {
  id: string;
  originalId: string;
  channelId: string;
  pubkey: string;
  content: string;
  createdAt: number;
}

export interface ReactionSummary {
  emoji: string;
  count: number;
  pubkeys: string[];
  reactedByMe: boolean;
  myEventId?: string;
}

export interface ReadStateData {
  read: Record<string, number>;
  unread: Record<string, number>;
}

export interface StarEntry {
  starred: boolean;
  updatedAt: number;
}

export type StarStore = Record<string, StarEntry>;

export type SortRegister = [number, string, unknown];

export interface BuzzSortRecord {
  version: 1;
  groups: Record<string, unknown>;
  meta?: { v: 1; g: Record<string, SortRegister> };
  pluginSort?: { v: 1; g: Record<string, SortRegister> };
  [field: string]: unknown;
}

export interface SidebarSortState {
  dTag: "channel-workspace-sort" | "channel-sort";
  pluginId: string;
  starredRegister: string;
  channelsRegister: string;
  dmsRegister: string;
  rawRegister: string;
  format: "buzz" | "raw" | "sections";
  updatedAt: number;
  headCreatedAt?: number;
  record?: BuzzSortRecord;
}

export interface AppSettings {
  theme: ThemeMode;
  accent: AccentName;
  density: DensityMode;
  fontSize: number;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  notificationsEnabled: boolean;
  notificationsMentionsOnly: boolean;
  soundEnabled: boolean;
  dockBadgeEnabled: boolean;
  enterToSend: boolean;
}

export interface PluginRecord {
  id: string;
  name: string;
  version: string;
  apiVersion: number;
  description?: string;
  enabled: boolean;
  builtin?: boolean;
  sourceUrl?: string;
}

export interface AgentHarness {
  id: string;
  name: string;
  bin: string | null;
  version: string | null;
  available: boolean;
}

export interface PtySession {
  id: string;
  harnessId: string;
  command: string;
  pid: number;
  running: boolean;
  exitCode: number | null;
  output: string;
}

export interface AppInfo {
  name: string;
  version: string;
  bezelVersion: string;
  clackVersion: string;
  platform: string;
}

export interface UpdateInfo {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  releaseUrl: string | null;
}

export interface MediaCacheUsage {
  bytes: number;
  files: number;
  maxBytes: number;
}

export interface PersistedStore {
  communities: Community[];
  activeCommunityId: string | null;
  drafts: Record<string, string>;
  settings: AppSettings;
  seen: Record<string, Record<string, number>> | Record<string, number>;
}

export interface UploadedMedia {
  url: string;
  sha256: string;
  mimeType: string;
  filename: string;
  size: number;
  dim?: string;
  previewDataUrl?: string;
}

export interface FetchedMedia {
  dataUrl: string;
  mimeType: string;
  size: number;
  cached: boolean;
}

export type RelayStatus = "disconnected" | "connecting" | "connected" | "error";

export interface BuzzPluginContext {
  apiVersion: 1;
  pluginId: string;
  getState: () => {
    activeCommunityId: string | null;
    activeChannelId: string | null;
    pubkey: string | null;
  };
  registerSidebarOrderProvider: (fn: (ids: string[]) => string[]) => void;
  registerSlashCommand: (name: string, description: string, handler: (args: string) => void) => void;
  notify: (message: string) => void;
  reflect: {
    get: (key: string) => unknown;
  };
  relay: {
    snapshot: () => Record<string, unknown>;
  };
  effect: (fn: () => (() => void) | void) => () => void;
}
