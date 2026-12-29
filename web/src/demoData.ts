import { encodeSidebarOrder } from "./protocol/sidebarOrder.ts";
import type {
  AgentHarness,
  Channel,
  ChannelMember,
  ChatMessage,
  Community,
  IdentityInfo,
  Nip11Info,
  PluginRecord,
  ReadStateData,
  SidebarSortState,
  UserProfile
} from "./types.ts";

export interface DemoBundle {
  identity: IdentityInfo;
  communities: Community[];
  nip11: Record<string, Nip11Info>;
  channels: Record<string, Channel[]>;
  members: Record<string, ChannelMember[]>;
  profiles: Record<string, UserProfile>;
  messages: Record<string, ChatMessage[]>;
  reactions: Record<string, { emoji: string; pubkey: string; eventId: string }[]>;
  stars: Record<string, string[]>;
  readState: Record<string, ReadStateData>;
  sidebarSort: Record<string, SidebarSortState>;
  plugins: PluginRecord[];
  harnesses: AgentHarness[];
}

const DEMO_SVG_CARD =
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320" viewBox="0 0 640 320">` +
      `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
      `<stop offset="0%" stop-color="#1f2330"/><stop offset="100%" stop-color="#11131a"/></linearGradient></defs>` +
      `<rect width="640" height="320" rx="16" fill="url(#g)"/>` +
      `<rect x="28" y="28" width="584" height="264" rx="12" fill="none" stroke="#f59e0b" stroke-opacity="0.35"/>` +
      `<text x="48" y="76" fill="#f59e0b" font-family="system-ui,sans-serif" font-size="13" font-weight="700" letter-spacing="1.2">HORNET BENCHMARK SNAPSHOT</text>` +
      `<text x="48" y="122" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="26" font-weight="700">Cold Start: 268 ms · Active RAM: 70 MB</text>` +
      `<text x="48" y="154" fill="#cbd5e1" font-family="system-ui,sans-serif" font-size="15" font-weight="600">1.55 MB bundle · 819 KB native binary</text>` +
      `<rect x="48" y="178" width="544" height="18" rx="6" fill="#2a2e3d"/>` +
      `<rect x="48" y="178" width="156" height="18" rx="6" fill="#f59e0b"/>` +
      `<text x="48" y="226" fill="#cbd5e1" font-family="ui-monospace,monospace" font-size="12">Hornet (Bezel + C11 Nostr/NIP-44) — native desktop workspace</text>` +
      `<text x="48" y="256" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="11.5">Blossom SHA-256 verified attachment · imeta preview</text>` +
      `</svg>`
  );

export function createDemoBundle(): DemoBundle {
  const now = Math.floor(Date.now() / 1000);
  const me = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
  const nova = "1111222233334444555566667777888899990000aaaabbbbccccddddeeee1111";
  const tessa = "222233334444555566667777888899990000aaaabbbbccccddddeeeeffff2222";
  const kieran = "33334444555566667777888899990000aaaabbbbccccddddeeeeffff11113333";
  const buildBot = "4444555566667777888899990000aaaabbbbccccddddeeeeffff111122224444";
  const relayOps = "555566667777888899990000aaaabbbbccccddddeeeeffff1111222233335555";

  const c1 = "comm-hornet";
  const c2 = "comm-nostr-lab";

  const communities: Community[] = [
    {
      id: c1,
      name: "Hornet Collective",
      relayUrl: "wss://relay.example.org",
      httpUrl: "https://relay.example.org",
      description: "Open-source Nostr workspace & native client engineering.",
      addedAt: now - 86400 * 14
    },
    {
      id: c2,
      name: "Protocol Lab",
      relayUrl: "wss://lab.nostr.example",
      httpUrl: "https://lab.nostr.example",
      description: "NIP-29 relay groups, NIP-44 encryption & Blossom media specs.",
      addedAt: now - 86400 * 6
    }
  ];

  const nip11: Record<string, Nip11Info> = {
    [c1]: {
      name: "Hornet Collective Relay",
      description: "NIP-29 moderated group relay with Blossom media storage.",
      supported_nips: [1, 9, 10, 11, 29, 44, 78, 98],
      software: "hornet-relay",
      version: "1.4.2"
    },
    [c2]: {
      name: "Protocol Lab Relay",
      description: "Open protocol testing & interoperability relay.",
      supported_nips: [1, 11, 29, 44, 78],
      software: "strfry-nip29",
      version: "0.9.8"
    }
  };

  const profiles: Record<string, UserProfile> = {
    [me]: {
      pubkey: me,
      display_name: "Alex Rivera",
      name: "alex",
      title: "Systems Maintainer",
      nip05: "alex@example.org",
      about: "Building fast native Nostr clients."
    },
    [nova]: {
      pubkey: nova,
      display_name: "Nova Chen",
      name: "nova",
      title: "Protocol Engineer",
      nip05: "nova@example.org",
      about: "NIP-29, NIP-44 & WebSocket transport."
    },
    [tessa]: {
      pubkey: tessa,
      display_name: "Tessa Park",
      name: "tessa",
      title: "Design Systems",
      nip05: "tessa@example.org",
      about: "Typography, motion, and accessible desktop UI."
    },
    [kieran]: {
      pubkey: kieran,
      display_name: "Kieran Patel",
      name: "kieran",
      title: "Security & Crypto",
      nip05: "kieran@example.org",
      about: "C11 libsecp256k1 & ChaCha20-Poly1305 reviews."
    },
    [buildBot]: {
      pubkey: buildBot,
      display_name: "BuildBot",
      name: "buildbot",
      title: "CI & Release Runner",
      agent_type: "ci-agent",
      bot: true,
      about: "Automated build verification and binary checksums."
    },
    [relayOps]: {
      pubkey: relayOps,
      display_name: "RelayOps",
      name: "relayops",
      title: "Relay Telemetry Agent",
      agent_type: "ops-agent",
      bot: true,
      about: "Monitors NIP-29 relay health and Blossom availability."
    }
  };

  const channels: Record<string, Channel[]> = {
    [c1]: [
      {
        id: "general",
        communityId: c1,
        name: "general",
        about: "Announcements, coordination, and community updates.",
        isPrivate: false,
        isClosed: false,
        isDm: false,
        participants: [],
        createdAt: now - 86400 * 30,
        lastMessageAt: now - 140
      },
      {
        id: "engineering",
        communityId: c1,
        name: "engineering",
        about: "Native Bezel shell, C11 NIP-44 crypto, and WebView IPC.",
        isPrivate: false,
        isClosed: false,
        isDm: false,
        participants: [],
        createdAt: now - 86400 * 28,
        lastMessageAt: now - 42
      },
      {
        id: "design",
        communityId: c1,
        name: "design",
        about: "Buzz visual parity, themes, accents, and interaction polish.",
        isPrivate: false,
        isClosed: false,
        isDm: false,
        participants: [],
        createdAt: now - 86400 * 25,
        lastMessageAt: now - 1800
      },
      {
        id: "security",
        communityId: c1,
        name: "security",
        about: "Keychain isolation, Blossom origin checks, and XSS hardening.",
        isPrivate: true,
        isClosed: true,
        isDm: false,
        participants: [],
        createdAt: now - 86400 * 20,
        lastMessageAt: now - 3600
      },
      {
        id: "releases",
        communityId: c1,
        name: "releases",
        about: "Release artifacts, checksums, and changelog notes.",
        isPrivate: false,
        isClosed: true,
        isDm: false,
        participants: [],
        createdAt: now - 86400 * 18,
        lastMessageAt: now - 7200
      },
      {
        id: "dm-nova",
        communityId: c1,
        name: "Nova Chen",
        about: "Direct Message",
        isPrivate: true,
        isClosed: true,
        isDm: true,
        participants: [me, nova],
        createdAt: now - 86400 * 5,
        lastMessageAt: now - 210
      },
      {
        id: "dm-buildbot",
        communityId: c1,
        name: "BuildBot",
        about: "Direct Message",
        isPrivate: true,
        isClosed: true,
        isDm: true,
        participants: [me, buildBot],
        createdAt: now - 86400 * 3,
        lastMessageAt: now - 5400
      }
    ],
    [c2]: [
      {
        id: "nip-29",
        communityId: c2,
        name: "nip-29",
        about: "Group relay membership and admin moderation events.",
        isPrivate: false,
        isClosed: false,
        isDm: false,
        participants: [],
        createdAt: now - 86400 * 10,
        lastMessageAt: now - 900
      },
      {
        id: "blossom",
        communityId: c2,
        name: "blossom",
        about: "Content-addressed media upload, kind 24242 auth, and imeta tags.",
        isPrivate: false,
        isClosed: false,
        isDm: false,
        participants: [],
        createdAt: now - 86400 * 9,
        lastMessageAt: now - 2400
      }
    ]
  };

  const allMembers: ChannelMember[] = [
    { pubkey: me, roles: ["admin"] },
    { pubkey: nova, roles: ["admin"] },
    { pubkey: tessa, roles: ["member"] },
    { pubkey: kieran, roles: ["member"] },
    { pubkey: buildBot, roles: ["bot"] },
    { pubkey: relayOps, roles: ["bot"] }
  ];

  const members: Record<string, ChannelMember[]> = {
    [`${c1}:general`]: allMembers,
    [`${c1}:engineering`]: allMembers,
    [`${c1}:design`]: [allMembers[0], allMembers[2], allMembers[1]],
    [`${c1}:security`]: [allMembers[0], allMembers[3], allMembers[1]],
    [`${c1}:releases`]: allMembers,
    [`${c2}:nip-29`]: [allMembers[0], allMembers[1], allMembers[5]],
    [`${c2}:blossom`]: [allMembers[0], allMembers[1], allMembers[3]]
  };

  const messages: Record<string, ChatMessage[]> = {
    [`${c1}:engineering`]: [
      {
        id: "msg-eng-1",
        communityId: c1,
        channelId: "engineering",
        pubkey: nova,
        createdAt: now - 3400,
        content:
          "Just landed the **kind 30078** NIP-44 sidebar sort register codec. It auto-detects any existing `plugin:<id>/v1.<codes>/order` prefix on the relay and preserves it on write so Buzz Desktop plugins stay 100% in sync.",
        tags: [["h", "engineering"]],
        mentions: [],
        attachments: []
      },
      {
        id: "msg-eng-2",
        communityId: c1,
        channelId: "engineering",
        pubkey: kieran,
        createdAt: now - 3100,
        content:
          "Verified the C11 NIP-44 v2 conversation key + ChaCha20 + HMAC-SHA256 vectors:\n\n```c\nint hornet_nip44_encrypt(const uint8_t sk[32], const uint8_t pk[32],\n                         const char *plaintext, char *out_b64, size_t out_cap);\n```\n\nAll 42 official test vectors pass with zero heap leaks.",
        tags: [["h", "engineering"]],
        mentions: [],
        attachments: []
      },
      {
        id: "msg-eng-3",
        communityId: c1,
        channelId: "engineering",
        pubkey: tessa,
        createdAt: now - 1900,
        content:
          "Sharing the latest memory & startup snapshot from Bezel testing — 1.55 MB app bundle (819 KB native binary), 268 ms cold start, and 70 MB active RAM matching #design spacing tokens:",
        tags: [["h", "engineering"]],
        mentions: [],
        attachments: [
          {
            url: DEMO_SVG_CARD,
            mimeType: "image/svg+xml",
            filename: "hornet-benchmark-snapshot.svg",
            size: 1420,
            sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
          }
        ]
      },
      {
        id: "msg-eng-4",
        communityId: c1,
        channelId: "engineering",
        pubkey: buildBot,
        createdAt: now - 920,
        content:
          "**Build #184 passed** across `macos-arm64` and `macos-x86_64`.\n- [x] C11 crypto unit suite (42/42)\n- [x] Sidebar sort register & XSS sanitizer tests\n- [x] Native Bezel IPC contract verified",
        tags: [["h", "engineering"]],
        mentions: [me],
        attachments: []
      },
      {
        id: "msg-eng-5",
        communityId: c1,
        channelId: "engineering",
        pubkey: nova,
        createdAt: now - 420,
        content: "Quick voice update on the Blossom LRU cache tuning & kind 24242 auth flow:",
        tags: [["h", "engineering"]],
        mentions: [],
        attachments: [
          {
            url: "demo://voice-note-1",
            mimeType: "audio/webm",
            filename: "blossom-cache-notes.webm",
            size: 48200,
            duration: 18.4,
            waveform: [22, 48, 72, 61, 88, 95, 52, 34, 65, 81, 90, 74, 43, 58, 77, 62, 39, 28, 54, 69, 45, 31, 20, 14]
          }
        ]
      },
      {
        id: "msg-eng-1-r1",
        communityId: c1,
        channelId: "engineering",
        pubkey: tessa,
        createdAt: now - 2800,
        rootId: "msg-eng-1",
        replyToId: "msg-eng-1",
        content: "Pointer drag-and-drop feels buttery smooth — no native drag ghost flicker in WebKit!",
        tags: [["h", "engineering"], ["e", "msg-eng-1", "", "root"]],
        mentions: [],
        attachments: []
      },
      {
        id: "msg-eng-1-r2",
        communityId: c1,
        channelId: "engineering",
        pubkey: me,
        createdAt: now - 2400,
        rootId: "msg-eng-1",
        replyToId: "msg-eng-1-r1",
        content: "And dragging a row in Starred or Channels preserves foreign `plugin:*` prefixes automatically.",
        tags: [["h", "engineering"], ["e", "msg-eng-1", "", "root"], ["e", "msg-eng-1-r1", "", "reply"]],
        mentions: [],
        attachments: []
      },
      {
        id: "msg-eng-6",
        communityId: c1,
        channelId: "engineering",
        pubkey: tessa,
        createdAt: now - 42,
        content: "Hey @alex — try dragging rows in the sidebar or pressing `Cmd+K` to jump between channels!",
        tags: [["h", "engineering"], ["p", me]],
        mentions: [me],
        attachments: []
      }
    ],
    [`${c1}:general`]: [
      {
        id: "msg-gen-1",
        communityId: c1,
        channelId: "general",
        pubkey: nova,
        createdAt: now - 4800,
        content:
          "Welcome to **Hornet**! Native Bezel + C11 Nostr workspace with full NIP-29 channels, NIP-44 sync, Blossom media, and local CLI agent harnesses.",
        tags: [["h", "general"]],
        mentions: [],
        attachments: []
      },
      {
        id: "msg-gen-2",
        communityId: c1,
        channelId: "general",
        pubkey: relayOps,
        createdAt: now - 140,
        content: "Relay latency steady at **11 ms** p95. All 5 channels and NIP-11 metadata healthy.",
        tags: [["h", "general"]],
        mentions: [],
        attachments: []
      }
    ],
    [`${c1}:design`]: [
      {
        id: "msg-des-1",
        communityId: c1,
        channelId: "design",
        pubkey: tessa,
        createdAt: now - 1800,
        content:
          "All 6 Buzz accents (**Hornet Amber**, **Magenta**, **Iris**, **Cobalt**, **Citrus**, **Mono**) plus Light/Dark/System themes are live in Settings -> Appearance.",
        tags: [["h", "design"]],
        mentions: [],
        attachments: []
      }
    ],
    [`${c1}:security`]: [
      {
        id: "msg-sec-1",
        communityId: c1,
        channelId: "security",
        pubkey: kieran,
        createdAt: now - 3600,
        content:
          "Markdown sanitizer strips raw HTML, `javascript:` URIs, and event attributes before render. Media fetches enforce strict same-origin Blossom URL checks.",
        tags: [["h", "security"]],
        mentions: [],
        attachments: []
      }
    ],
    [`${c1}:releases`]: [
      {
        id: "msg-rel-1",
        communityId: c1,
        channelId: "releases",
        pubkey: buildBot,
        createdAt: now - 7200,
        content: "### Hornet v0.1.0\n- Native macOS overlay titlebar with traffic-light clearance\n- Built-in drag-and-drop sidebar order sync\n- 1-click Buzz Desktop identity & plugin import",
        tags: [["h", "releases"]],
        mentions: [],
        attachments: []
      }
    ],
    [`${c1}:dm-nova`]: [
      {
        id: "msg-dm-1",
        communityId: c1,
        channelId: "dm-nova",
        pubkey: nova,
        createdAt: now - 210,
        content: "NIP-44 encrypted DM channel (kind 41010) is ready for testing whenever you are!",
        tags: [["h", "dm-nova"], ["p", me]],
        mentions: [me],
        attachments: [],
        isDm: true
      }
    ],
    [`${c1}:dm-buildbot`]: [
      {
        id: "msg-dm-2",
        communityId: c1,
        channelId: "dm-buildbot",
        pubkey: buildBot,
        createdAt: now - 5400,
        content: "Nightly dist bundle size check: **PASS** (<150 KB gzipped).",
        tags: [["h", "dm-buildbot"], ["p", me]],
        mentions: [me],
        attachments: [],
        isDm: true
      }
    ],
    [`${c2}:nip-29`]: [
      {
        id: "msg-lab-1",
        communityId: c2,
        channelId: "nip-29",
        pubkey: nova,
        createdAt: now - 900,
        content: "Testing kind `9007` group creation and kind `9002` metadata updates on Protocol Lab.",
        tags: [["h", "nip-29"]],
        mentions: [],
        attachments: []
      }
    ],
    [`${c2}:blossom`]: [
      {
        id: "msg-lab-2",
        communityId: c2,
        channelId: "blossom",
        pubkey: kieran,
        createdAt: now - 2400,
        content: "Kind `24242` Blossom upload auth headers verified with SHA-256 `x` tag matching.",
        tags: [["h", "blossom"]],
        mentions: [],
        attachments: []
      }
    ]
  };

  const reactions: Record<string, { emoji: string; pubkey: string; eventId: string }[]> = {
    "msg-eng-1": [
      { emoji: "🔥", pubkey: tessa, eventId: "r-1" },
      { emoji: "🔥", pubkey: kieran, eventId: "r-2" },
      { emoji: "🐝", pubkey: me, eventId: "r-3" }
    ],
    "msg-eng-2": [
      { emoji: "⚡", pubkey: nova, eventId: "r-4" },
      { emoji: "✅", pubkey: me, eventId: "r-5" }
    ],
    "msg-eng-3": [
      { emoji: "🚀", pubkey: nova, eventId: "r-6" },
      { emoji: "👀", pubkey: kieran, eventId: "r-7" }
    ]
  };

  const stars: Record<string, string[]> = {
    [c1]: ["engineering", "general"],
    [c2]: ["nip-29"]
  };

  const readState: Record<string, ReadStateData> = {
    [c1]: {
      read: {
        engineering: now - 10,
        general: now - 500,
        design: now - 100,
        security: now - 100,
        releases: now - 100,
        "dm-nova": now - 400,
        "dm-buildbot": now - 100
      },
      unread: {}
    },
    [c2]: {
      read: {
        "nip-29": now - 1200,
        blossom: now - 100
      },
      unread: {}
    }
  };

  const sidebarSort: Record<string, SidebarSortState> = {
    [c1]: {
      dTag: "channel-workspace-sort",
      pluginId: "hornet.sidebar-order",
      starredRegister: encodeSidebarOrder(["engineering", "general"]),
      channelsRegister: encodeSidebarOrder(["general", "engineering", "design", "security", "releases"]),
      dmsRegister: encodeSidebarOrder(["dm-nova", "dm-buildbot"]),
      rawRegister: encodeSidebarOrder(["general", "engineering", "design", "security", "releases"]),
      format: "buzz",
      updatedAt: now - 600
    },
    [c2]: {
      dTag: "channel-workspace-sort",
      pluginId: "hornet.sidebar-order",
      starredRegister: encodeSidebarOrder(["nip-29"]),
      channelsRegister: encodeSidebarOrder(["nip-29", "blossom"]),
      dmsRegister: "",
      rawRegister: encodeSidebarOrder(["nip-29", "blossom"]),
      format: "buzz",
      updatedAt: now - 600
    }
  };

  const plugins: PluginRecord[] = [
    {
      id: "hornet.sidebar-order",
      name: "Sidebar Order Sync",
      version: "1.0.0",
      apiVersion: 1,
      description: "Built-in drag-and-drop sidebar ordering synced via kind 30078 NIP-44 registers.",
      enabled: true,
      builtin: true
    }
  ];

  const harnesses: AgentHarness[] = [
    { id: "claude", name: "Claude Code", bin: "/usr/local/bin/claude", version: "1.0.0", available: true },
    { id: "codex", name: "Codex CLI", bin: "/usr/local/bin/codex", version: "0.9.0", available: true },
    { id: "goose", name: "Goose", bin: null, version: null, available: false },
    { id: "pi", name: "Pi Agent", bin: "/usr/local/bin/pi", version: "0.8.0", available: true },
    { id: "gauss", name: "Gauss", bin: "/usr/local/bin/gauss", version: "1.0.0", available: true }
  ];

  return {
    identity: {
      pubkey: me,
      npub: "npub15xev84897cr3s2f6fdwx6l50jzsmyg75uhmgx7pf8f94kmt737gqdemo00",
      hasBuzzDesktopKey: true
    },
    communities,
    nip11,
    channels,
    members,
    profiles,
    messages,
    reactions,
    stars,
    readState,
    sidebarSort,
    plugins,
    harnesses
  };
}
