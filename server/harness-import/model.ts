// Neutral harness model: what a source adapter (Grok Bot, Hermes) reads out
// of a backup, before any Atomic-specific mapping. Every text field here is raw
// source data and must pass the secret scanner before it reaches an output.

export interface SourceBot {
  /** Stable id from the source (Grok: the agent folder uuid). */
  sourceId: string;
  /** Path relative to the backup root, for the review report. */
  sourcePath: string;
  name: string;
  title: string;
  /** The whole persona / standing prompt. */
  persona: string;
  avatarShape?: string;
  avatarColor?: string;
  /** The bot's own notes: memory/profile.md, other memory/*.md topic files,
   * and memory/log/YYYY-MM.md monthly logs. `file` is relative to memory/. */
  memory: SourceMemoryFile[];
  /** The engine this bot keeps in Atomic unless the person picks another
   * (Hermes: the hermesAgent engine pointed at the bot's own profile). */
  engine?: SourceEngine;
  /** Facts for the review report that are not carried over (channels to
   * reconnect, approval settings, an external memory provider). */
  notes?: string[];
}

export interface SourceEngine {
  driverKind: string;
  /** Preview label, e.g. "Hermes (back-office profile)". */
  label: string;
  /** Instance environment that points the engine at this bot's data. */
  environment: Record<string, string>;
  /** Environment keys that identify an existing instance as the same one. */
  identity: string[];
  /** Instance id to create when no existing instance matches. */
  instanceIdBase: string;
  /** Model id that makes the engine use its own configured model. */
  model: string;
}

export interface SourceMemoryFile {
  file: string;
  sourcePath: string;
  content: string;
}

export type SourceTrigger =
  | { type: "cron"; expression: string; timeZone?: string }
  | { type: "interval"; minutes: number; anchorAt?: number }
  | { type: "slack"; channel: string; match: string }
  | { type: "unknown"; kind: string };

export interface SourceRoutine {
  sourcePath: string;
  slug: string;
  botSourceId: string;
  name: string;
  prompt: string;
  trigger: SourceTrigger;
  enabled: boolean;
  provenance: "user" | "untrusted" | "unknown";
  /** Where the job sent its result in Grok Bot (a Slack channel, a Drive
   * folder, an email), from a scheduled-comms handoff inventory when present. */
  delivery?: string;
  /** Skills the job asked the source to load, by slug. */
  skills?: string[];
  /** The model the source job pinned, for the report only. */
  modelHint?: string;
  /** Review flags the adapter raised (a delivery target Atomic cannot reach). */
  flags?: string[];
}

export interface SourceSkillFile {
  /** File name inside the skill folder, e.g. SKILL.md or PROCESS.md. */
  file: string;
  sourcePath: string;
  content: string;
}

export interface SourceSkill {
  slug: string;
  sourcePath: string;
  /** SKILL.md first, then reference .md files sorted by name. */
  files: SourceSkillFile[];
  /** Bots that had this skill in the source. When set, they own it in
   * Atomic; otherwise ownership comes from which bots mention it. */
  ownerSourceIds?: string[];
}

export interface SourceRoom {
  sourceId: string;
  sourcePath: string;
  name: string;
  memberSourceIds: string[];
}

/** An MCP server a source harness used. Values are raw source data. */
export interface SourceMcpServer {
  name: string;
  sourcePath: string;
  spec: { command: string; args: string[]; env: Record<string, string> } | { type: "http" | "sse"; url: string; headers: Record<string, string> };
  enabledInSource: boolean;
  /** Source ids of the bots that had it configured. */
  botSourceIds: string[];
}

export interface HarnessSource {
  /** The adapter id: "grokbot", "hermes". */
  kind: string;
  /** Display name of the source harness: "Grok Bot", "Hermes". */
  label?: string;
  root: string;
  bots: SourceBot[];
  routines: SourceRoutine[];
  skills: SourceSkill[];
  rooms: SourceRoom[];
  /** Vendor stock skills: names only. */
  vendorSkills: string[];
  /** Their SKILL.md files, read only when the in-app import asks for them. */
  vendorSkillFiles?: SourceSkill[];
  /** Source id of the hub/orchestrator bot, when one can be identified. */
  orchestratorSourceId?: string;
  activeBotSourceId?: string;
  /** Source id of the bot the person used as their Primary Bot (Grok Bot's
   * main agent), when the source records one. In Atomic the Primary Bot is
   * always Chibi, so this bot merges into Chibi: never a Primary Bot of its own. */
  primaryBotSourceId?: string;
  mcpServers?: SourceMcpServer[];
  /** Source-wide facts for the review report. */
  notes?: string[];
}
