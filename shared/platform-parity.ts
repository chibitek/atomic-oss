// What the terminal version (`chibi`, docs/specs/terminal-platform) offers for
// each feature the apps have. Every route the iPhone app calls belongs to one
// feature here; `terminal` names the chibi command that covers it, or null
// while it is still a gap. server/platform-parity.test.ts keeps it honest.
// Routes use ":id" for any id segment.

export interface ParityFeature {
  feature: string;
  routes: string[];
  /** The chibi command, or null while the terminal lacks it. */
  terminal: string | null;
  /** Set when the feature cannot exist in a terminal, and why. */
  notInTerminal?: string;
}

export const PLATFORM_PARITY: ParityFeature[] = [
  {
    feature: "Pair devices and sign them out",
    routes: ["POST /api/pair", "POST /api/auth/pair", "POST /api/auth/logout", "GET /api/companion/endpoints"],
    terminal: "chibi pair",
  },
  {
    feature: "Server status",
    routes: ["GET /api/health", "GET /.well-known/openmausbot/environment", "GET /api/instances", "GET /api/config"],
    terminal: "chibi status",
  },
  {
    feature: "AI sign-in and keys",
    routes: ["PUT /api/config", "POST /api/instances/museCode/auth/start", "POST /api/instances/museCode/auth/cancel", "GET /api/instances/museCode/auth/status"],
    terminal: "chibi setup",
  },
  {
    feature: "Bots: list, create, profile, organize",
    routes: [
      "GET /api/bots",
      "POST /api/bots",
      "GET /api/bots/:id/overview",
      "PATCH /api/bots/:id",
      "PATCH /api/bots/:id/profile",
      "POST /api/bots/:id/avatar/generate",
      "POST /api/sidebar-sections",
      "PUT /api/pins/order",
    ],
    terminal: null,
  },
  {
    feature: "Chat with a bot",
    routes: [
      "GET /api/events",
      "POST /api/bots/:id/messages",
      "POST /api/bots/:id/messages/:id/edit",
      "POST /api/bots/:id/interrupt",
      "POST /api/bots/:id/read",
      "POST /api/bots/:id/active-branch",
      "POST /api/bots/:id/always-allow",
      "POST /api/bots/:id/secret-cards/:id/provide",
      "GET /api/threads/:id/messages",
      "GET /api/threads/:id/messages/:id/image",
      "POST /api/threads/:id/messages/:id/file",
      "POST /api/threads/:id/messages/:id/reactions",
      "GET /api/threads/:id/export",
      "POST /api/threads/:id/respond",
      "POST /api/attachments",
      "POST /api/files",
    ],
    terminal: null,
  },
  {
    feature: "Rooms",
    routes: [
      "POST /api/groups",
      "PATCH /api/groups/:id",
      "POST /api/groups/:id/messages",
      "POST /api/groups/:id/interrupt",
      "POST /api/groups/:id/read",
      "GET /api/team-rooms",
      "GET /api/team-rooms/:id",
      "POST /api/team-rooms/:id/messages",
      "POST /api/team-rooms/:id/read",
      "POST /api/team-rooms",
      "POST /api/team-rooms/join",
      "POST /api/team-rooms/join/preview",
      "POST /api/team-rooms/:id/archive",
      "POST /api/team-rooms/:id/leave",
      "GET /api/team-rooms/:id/invites",
      "GET /api/team-rooms/:id/files/:id",
      "POST /api/team-rooms/:id/invites",
      "DELETE /api/team-rooms/invites/:id",
      "POST /api/team-rooms/:id/bots",
      "DELETE /api/team-rooms/bots/:id",
      "DELETE /api/team-rooms/:id/members/:id",
      "POST /api/team-rooms/:id/save-to-nexus",
    ],
    terminal: null,
  },
  {
    feature: "Tasks",
    routes: [
      "POST /api/bots/:id/tasks",
      "POST /api/bots/:id/tasks/:id",
      "PATCH /api/bots/:id/tasks/:id",
      "DELETE /api/bots/:id/tasks/:id",
      "POST /api/bots/:id/tasks/:id/opened",
      "POST /api/groups/:id/tasks",
      "POST /api/groups/:id/tasks/:id",
      "PATCH /api/groups/:id/tasks/:id",
      "DELETE /api/groups/:id/tasks/:id",
    ],
    terminal: null,
  },
  { feature: "Ready for you review", routes: ["POST /api/bots/:id/tasks/:id/review"], terminal: null },
  {
    feature: "Models and engines",
    routes: [
      "PATCH /api/bots/:id/model",
      "GET /api/bots/:id/model-classes",
      "GET /api/model-levels",
      "GET /api/engine-tiers",
      "PUT /api/engine-tiers/include-free",
      "POST /api/engine-tiers/pay-per-use/local",
      "POST /api/engine-tiers/pay-per-use/pause",
    ],
    terminal: null,
  },
  {
    feature: "Routines",
    routes: ["GET /api/routines", "POST /api/routines", "PATCH /api/routines/:id", "DELETE /api/routines/:id", "POST /api/routines/:id/run"],
    terminal: null,
  },
  { feature: "Search", routes: ["GET /api/search"], terminal: null },
  {
    feature: "Personal AI Workspace",
    routes: ["GET /api/paw", "GET /api/paw/suggestable", "POST /api/paw/suggestions", "POST /api/paw/sync", "PUT /api/paw/about-me", "PUT /api/paw/interview"],
    terminal: null,
  },
  {
    feature: "Repositories",
    routes: [
      "GET /api/repos",
      "GET /api/repos/discover",
      "GET /api/repos/github",
      "POST /api/repos/github/clone",
      "PATCH /api/repos/threads/:id",
      "POST /api/repos/threads/:id/link",
    ],
    terminal: null,
  },
  {
    feature: "Connected tools",
    routes: [
      "GET /api/mcp/defaults",
      "POST /api/mcp/registry/add",
      "GET /api/nexus-memory/import-offer",
      "POST /api/nexus-memory/import-offer",
      "GET /api/marketplace/catalog",
      "PATCH /api/marketplace/preferences",
      "PATCH /api/marketplace/servers/:id",
    ],
    terminal: null,
  },
  {
    feature: "Read aloud",
    routes: ["GET /api/tts/voices", "POST /api/tts/speak"],
    terminal: null,
    notInTerminal: "spoken replies need the app's audio player",
  },
  {
    feature: "Live voice conversation",
    routes: [
      "GET /api/gemini-live/status",
      "POST /api/gemini-live/session",
      "POST /api/gemini-live/session/revoke",
      "POST /api/gemini-live/control",
      "POST /api/gemini-live/delegate",
      "GET /api/gemini-live/delegations/:id",
    ],
    terminal: null,
    notInTerminal: "live full-duplex voice needs the app's microphone and audio session",
  },
  {
    feature: "Watch and control a bot's computer",
    routes: [
      "POST /api/bots/:id/computer/join",
      "POST /api/bots/:id/computer/control",
      "POST /api/bots/:id/computer/remote-frame",
      "POST /api/bots/:id/computer/remote-input",
    ],
    terminal: null,
    notInTerminal: "a live screen view needs a display",
  },
  {
    feature: "Terminal on a bot's computer",
    routes: [
      "POST /api/bots/:id/terminal",
      "GET /api/terminal/:id/stream",
      "POST /api/terminal/:id/input",
      "DELETE /api/terminal/:id",
    ],
    terminal: "chibi terminal",
  },
];
