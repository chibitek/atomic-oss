// The Settings window's map: a few top-level groups, each with tabs. Every
// tab's id is an AppSettingsSection, and every section id the app ever
// shipped is still a tab here (or an alias of one), so a deep link such as
// toggleAppSettings({ section: "addons" }) keeps opening the right place.
// docs/chibitek/settings-map.md has the old-to-new table.
//
// `labelKey`, not a label: t() reads the active pack when it is called. The
// English keywords stay untranslated — they are a search index, and a pack
// that omits them still matches what people type.
import type { LocaleKey } from "@/locales";
import type { AppSettingsSection } from "@/state/store";

export type SettingsGroupId =
  | "general"
  | "marketplace"
  | "personalBot"
  | "ai"
  | "devices"
  | "projects"
  | "admin"
  | "experimental";

export interface SettingsTab {
  id: AppSettingsSection;
  labelKey: LocaleKey;
  keywords: string[];
}

export interface SettingsGroup {
  id: SettingsGroupId;
  labelKey: LocaleKey;
  tabs: SettingsTab[];
}

export const SETTINGS_GROUPS: SettingsGroup[] = [
  {
    id: "general",
    labelKey: "settings.section.general",
    tabs: [
      { id: "general", labelKey: "settings.tab.basics", keywords: ["god mode", "full access", "permissions", "approval", "profile", "name", "email", "icm", "paw", "personal ai workspace", "about me", "workspace", "context folder", "ai context", "language", "dictation", "dictate", "microphone", "mic", "keyboard", "shortcut", "hotkey", "updates", "early updates", "beta", "tour", "welcome", "diagnostics", "feedback", "report a bug", "bug report", "chibitek", "stiki", "chibitek account", "sign in", "sign out", "company", "team rooms"] },
      { id: "permissions", labelKey: "settings.section.permissions", keywords: ["permissions", "auto-review", "auto review", "rules", "allow", "ask", "block", "approval", "approvals", "this computer", "local", "run tasks", "open files", "app permissions", "apps", "tools"] },
      { id: "memory", labelKey: "settings.section.memory", keywords: ["memory", "nexus", "remember", "save", "outcomes", "handoffs", "documents", "media", "forget", "hipaa", "always save", "paw", "obsidian", "memory.md"] },
      { id: "appearance", labelKey: "settings.section.appearance", keywords: ["skin", "theme", "appearance", "tools", "tool calls", "threads", "show threads", "hide threads", "sidebar", "display"] },
      { id: "botDefaults", labelKey: "settings.tab.botDefaults", keywords: ["effort", "new bots", "default", "reasoning", "threads", "parallel", "concurrency", "swarm", "cleanup", "retention", "event log", "event-log", "log size", "primary bot", "chibi", "proactive", "sweep", "check in", "quiet hours", "turn length", "room"] },
      // System-wide dictation (docs/chibitek/dictation.md) and the workspace HIPAA switch.
      { id: "dictation", labelKey: "settings.section.dictation", keywords: ["dictation", "dictate", "show and tell", "point", "pointer", "screen", "screenshot", "voice", "speech", "microphone", "typing", "hotkey", "shortcut", "transcribe", "parakeet", "hipaa", "patient", "accessibility", "input monitoring", "auto-correct", "autocorrect"] },
      { id: "clipboard", labelKey: "settings.section.clipboard", keywords: ["clipboard", "copy", "paste", "clips", "retention", "capture"] },
      { id: "voice", labelKey: "settings.section.voice", keywords: ["voice", "voices", "speak", "speech", "read aloud", "spoken replies", "text to speech", "tts", "elevenlabs", "fish audio", "grok", "chibi", "alerts"] },
      // Watch-Along's transcript sources (apps/docs/content/docs/features/watch-along.mdx); shown only to people with access.
      { id: "watchAlong", labelKey: "settings.section.watchAlong", keywords: ["watch-along", "watch along", "youtube", "video", "transcript", "captions", "speech recognition", "system audio"] },
      { id: "setup", labelKey: "settings.section.setup", keywords: ["setup", "wizard", "checklist", "get started", "finish", "onboarding", "plans", "skipped", "rerun", "run again"] },
    ],
  },
  {
    id: "marketplace",
    labelKey: "settings.section.marketplace",
    tabs: [
      { id: "marketplace", labelKey: "settings.tab.discover", keywords: ["marketplace", "store", "add", "install", "featured", "mcp", "registry", "github", "vercel", "supabase", "tools", "integrations", "plugins", "apps", "capability"] },
      { id: "mcpServers", labelKey: "connectors.tab.mcp", keywords: ["mcp", "mcp servers", "servers", "custom", "command", "url", "test", "turn on", "connected apps", "connect", "connect an app", "oauth", "sign in", "vendor", "official", "slack", "notion", "apps"] },
      { id: "addons", labelKey: "settings.section.addons", keywords: ["add-ons", "addons", "plugins", "extensions", "ponytail", "minimal", "smallest change", "yagni"] },
    ],
  },
  {
    id: "personalBot",
    labelKey: "settings.section.personalBot",
    tabs: [
      { id: "vault", labelKey: "vault.title", keywords: ["vault", "passwords", "logins", "cards", "contact info", "autofill", "saved", "secure"] },
      { id: "personalBot", labelKey: "settings.section.personalBot", keywords: ["personal", "private bot", "personal bot", "my bot", "own", "private", "persona", "local ai", "owner", "company", "personal account"] },
    ],
  },
  {
    id: "ai",
    labelKey: "settings.section.aiAccounts",
    tabs: [
      { id: "engines", labelKey: "settings.aiProviders.subscriptions", keywords: ["models", "claude", "grok", "codex", "chatgpt", "gemini", "google", "workspace", "antigravity", "kimi", "qwen", "cursor", "droid", "hermes", "copilot", "microsoft", "github", "meta", "llama", "mistral", "le chat", "perplexity", "minimax", "glm", "providers", "ai providers", "subscriptions", "subscription", "plan", "sign in", "log in", "login", "personal", "company", "cli", "engines", "opencode", "ollama", "ollama team", "local models", "memory", "kv cache", "flash attention"] },
      { id: "connections", labelKey: "settings.aiProviders.keys", keywords: ["keys", "api", "api keys", "xai", "mistral", "pay per use", "connections"] },
      { id: "freeModels", labelKey: "settings.aiProviders.free", keywords: ["free", "free models", "free tier", "openrouter", "groq", "cerebras", "nvidia", "google ai studio", "sign up"] },
      { id: "engineTiers", labelKey: "settings.aiProviders.classes", keywords: ["tiers", "classes", "mezcal", "plata", "reposado", "anejo", "ladder", "rebalance", "failover", "automatic", "pin"] },
      { id: "accounts", labelKey: "settings.tab.googleMicrosoft", keywords: ["google", "microsoft", "gmail", "outlook", "calendar", "drive", "onedrive", "email", "mail", "office", "365", "sign in", "accounts"] },
      { id: "assistants", labelKey: "settings.section.assistants", keywords: ["claude code", "codex", "atomic/auto", "assistant", "mcp", "connect", "token", "revoke", "external", "delegate"] },
    ],
  },
  {
    id: "devices",
    labelKey: "settings.section.devices",
    tabs: [
      { id: "companion", labelKey: "settings.section.companion", keywords: ["companion", "device", "phone", "iphone", "desktop", "client", "host", "pair", "pairing", "mobile", "https", "secure", "tailscale", "wifi", "remote", "advanced", "domain", "dns", "self-hosted", "server", "caddy"] },
      { id: "computer", labelKey: "settings.section.computers", keywords: ["vm", "virtual", "desktop", "computers", "box", "cloud", "vps", "hosting", "server"] },
    ],
  },
  {
    id: "projects",
    labelKey: "settings.section.workspacesRepos",
    tabs: [
      { id: "repos", labelKey: "settings.section.repos", keywords: ["repo", "repos", "repository", "git", "github", "worktree", "branch", "pull request", "folder", "code"] },
      { id: "desktopWorkspaces", labelKey: "settings.section.desktopWorkspaces", keywords: ["workspace", "cloud", "hosted", "vps", "server", "connect", "pair", "switch", "local"] },
      { id: "backups", labelKey: "settings.section.backups", keywords: ["backup", "backups", "export", "import", "restore", "full backup", "password", "recovery"] },
    ],
  },
  {
    id: "admin",
    labelKey: "settings.section.usageAdmin",
    tabs: [
      { id: "usage", labelKey: "settings.section.usage", keywords: ["usage", "tokens", "cost", "billing", "spend"] },
      { id: "people", labelKey: "settings.section.people", keywords: ["people", "users", "invite", "sign in", "members", "admins", "access"] },
      { id: "activity", labelKey: "settings.section.activity", keywords: ["activity", "audit", "log", "history", "who changed", "approvals", "decisions", "admin"] },
      { id: "workspaces", labelKey: "settings.tab.clientWorkspaces", keywords: ["clients", "tenants", "fleet", "workspaces"] },
      { id: "organization", labelKey: "settings.section.organization", keywords: ["company", "organization", "organisation", "sign in", "enroll", "managed", "mdm", "models", "disconnect"] },
    ],
  },
  {
    id: "experimental",
    labelKey: "settings.section.experimental",
    tabs: [
      { id: "experimental", labelKey: "settings.section.experimental", keywords: ["early", "preview", "learn", "skill", "authoring", "browser", "profiles"] },
    ],
  },
];

/** Section ids that were renamed rather than kept as a tab. */
const SECTION_ALIASES: Partial<Record<string, AppSettingsSection>> = {
  remote: "companion",
};

/** The tab a requested section lands on: its own tab, or what it became. */
export function canonicalSection(section: AppSettingsSection): AppSettingsSection {
  return SECTION_ALIASES[section] ?? section;
}

export function groupOfSection(section: AppSettingsSection): SettingsGroup {
  const id = canonicalSection(section);
  return SETTINGS_GROUPS.find((group) => group.tabs.some((tab) => tab.id === id)) ?? SETTINGS_GROUPS[0];
}

export function tabOfSection(section: AppSettingsSection): SettingsTab | undefined {
  const id = canonicalSection(section);
  for (const group of SETTINGS_GROUPS) {
    const tab = group.tabs.find((entry) => entry.id === id);
    if (tab) return tab;
  }
  return undefined;
}

/** Does a tab match a search? The group's own name counts for each of its
 * tabs, so "AI" finds every tab under AI & accounts. `translate` is passed
 * in so this module stays free of the active language pack. */
export function tabMatches(
  group: SettingsGroup,
  tab: SettingsTab,
  query: string,
  translate: (key: LocaleKey) => string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [translate(group.labelKey), translate(tab.labelKey), ...tab.keywords]
    .some((part) => part.toLowerCase().includes(q));
}
