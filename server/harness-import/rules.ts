// Import policy, kept as data so it is easy to review and change without
// touching the conversion code.

export interface EngineRule {
  /** Matches the source bot name (case-insensitive) unless `orchestrator` is set. */
  name?: RegExp;
  orchestrator?: boolean;
  engine: string;
}

export interface ImportRules {
  /** Source bot name of the hub that delegated work to the specialists. */
  orchestratorName: string;
  /** Name and title the orchestrator gets in Atomic. */
  orchestratorRename: { name: string; title: string };
  engines: EngineRule[];
  defaultEngine: string;
  timeZone: string;
  routineDurationMinutes: number;
  /** "flag" converts untrusted-provenance routines paused and flags them;
   * "hold" keeps them out of team.md entirely. */
  untrustedRoutines: "flag" | "hold";
  /** Group rooms from the source are listed but not converted when false. */
  convertRooms: boolean;
  droppedRoomReason: string;
  /** Bots dropped by name when their persona is empty. */
  dropEmptyBotsNamed: string[];
  /** Custom skills that are personal and never converted. */
  personalSkills: string[];
  /** Pairs always flagged as near-duplicates (never merged). */
  nearDuplicatePairs: Array<[string, string]>;
  /** Token-set similarity at or above which two skills are flagged. */
  nearDuplicateThreshold: number;
  /** Package limit: team files carry at most this many skills. */
  maxEmbeddedSkills: number;
  /** Who receives custom skills no bot mentions by name. */
  unreferencedSkillOwner: "orchestrator" | "none";
  /** Grok-only tool names and the Atomic tools that do the same job. */
  toolRewrites: Record<string, string>;
  /** Paths only valid on the Grok box. Flagged, not rewritten. */
  boxPathPattern: RegExp;
  /** Grok avatar colors to Atomic colors. `exact: false` is flagged. */
  colors: Record<string, { color: AtomicColor; exact: boolean }>;
  defaultColor: AtomicColor;
  /** Grok avatar shapes to Atomic mascot bodies. */
  shapes: Record<string, { body: string; exact: boolean }>;
  /** Connector checklist: a keyword in any converted text lists the app. */
  apps: Array<{ slug: string; label: string; pattern: RegExp }>;
}

export type AtomicColor =
  | "green" | "blue" | "red" | "orange" | "purple" | "cyan" | "pink" | "yellow" | "teal" | "coral";

export const DEFAULT_RULES: ImportRules = {
  orchestratorName: "Chief of Staff",
  orchestratorRename: { name: "Chibi", title: "Chief of Staff" },
  engines: [
    { orchestrator: true, engine: "Atomic Engine" },
    { name: /^engineering$/i, engine: "Codex or Claude" },
  ],
  defaultEngine: "Claude",
  timeZone: "America/New_York",
  routineDurationMinutes: 30,
  untrustedRoutines: "flag",
  convertRooms: false,
  droppedRoomReason: "unused group room",
  dropEmptyBotsNamed: ["New Bot"],
  personalSkills: ["make-it-so-memoir-first-draft"],
  nearDuplicatePairs: [
    ["incident-open-kit", "open-a-client-incident"],
    ["chibitek-client-report-brand", "chibitek-client-report-brand-2"],
  ],
  nearDuplicateThreshold: 0.6,
  maxEmbeddedSkills: 20,
  unreferencedSkillOwner: "orchestrator",
  toolRewrites: {
    SendToAgent: "the delegate_bot tool",
    CreateAgent: "the create_bot tool",
    CloudAgent: "a cloud-run agent",
    MessageSubagent: "the ask_bot tool",
    update_state: "the page state update tool",
  },
  boxPathPattern: /\/home\/box\//,
  colors: {
    red: { color: "red", exact: true },
    orange: { color: "orange", exact: true },
    blue: { color: "blue", exact: true },
    green: { color: "green", exact: true },
    cyan: { color: "cyan", exact: true },
    yellow: { color: "yellow", exact: true },
    pink: { color: "pink", exact: true },
    purple: { color: "purple", exact: true },
    teal: { color: "teal", exact: true },
    coral: { color: "coral", exact: true },
    violet: { color: "purple", exact: false },
    magenta: { color: "pink", exact: false },
    brown: { color: "coral", exact: false },
    gray: { color: "teal", exact: false },
  },
  defaultColor: "teal",
  shapes: {
    blob: { body: "blob", exact: true },
    squircle: { body: "squircle", exact: true },
    hex: { body: "hexagon", exact: true },
    teardrop: { body: "drop", exact: true },
    pebble: { body: "circle", exact: false },
    tablet: { body: "capsule", exact: false },
    cloud: { body: "blob", exact: false },
    wedge: { body: "shield", exact: false },
  },
  apps: [
    { slug: "slack", label: "Slack", pattern: /\bslack\b/i },
    { slug: "gmail", label: "Gmail", pattern: /\bgmail\b/i },
    { slug: "outlook", label: "Microsoft Outlook", pattern: /\boutlook\b/i },
    { slug: "googlecalendar", label: "Google Calendar", pattern: /\bgoogle calendar\b/i },
    { slug: "googledrive", label: "Google Drive", pattern: /\bgoogle drive\b|\bdrive upload\b/i },
    { slug: "github", label: "GitHub", pattern: /\bgithub\b/i },
    { slug: "linkedin", label: "LinkedIn", pattern: /\blinkedin\b/i },
    { slug: "youtube", label: "YouTube", pattern: /\byoutube\b/i },
    { slug: "mochii", label: "Mochii", pattern: /\bmochii\b/i },
    { slug: "autotask", label: "Autotask", pattern: /\bautotask\b/i },
    { slug: "heygen", label: "HeyGen", pattern: /\bheygen\b/i },
    { slug: "supabase", label: "Supabase", pattern: /\bsupabase\b/i },
  ],
};
