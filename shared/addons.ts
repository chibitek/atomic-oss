/** Add-ons: vetted, pinned third-party (and Chibitek) behaviour packs that
 * Atomic ships or installs on demand and hands to bots on every engine
 * (docs/chibitek/README.md, "Add-ons"). Adding one is a row here plus its
 * vetted copy or pin under `vendored`; the server, Settings and the update
 * workflow read this table. Pure data: the desktop client, the server and
 * scripts all import it. */
import type { BotTier } from "./engine-tiers.ts";

/** What an add-on is, which decides how the server delivers it:
 * - plugin: a Claude plugin folder under resources/plugins (Ponytail)
 * - command-filter: RTK, a bundled program that shortens shell output
 * - skills: skill files a bot loads on demand
 * - mcp-server: an MCP server Atomic installs on demand and mounts per bot
 * - skill-scanner: checks skills before they are installed */
export type AddonKind = "plugin" | "command-filter" | "skills" | "mcp-server" | "skill-scanner";

/** How an engine family receives an add-on:
 * - plugin-dir: its own plugin loader (Claude --plugin-dir)
 * - instructions: rules inside the system prompt Atomic already sends
 * - hook: an Atomic-owned Claude hook and approval rewrite (RTK)
 * - skills: Atomic's skill index and on-demand skill loading
 * - mcp: an MCP server mounted for the turn
 * - scan: Atomic's threat scan engine (server/threat-scan): automatic scans
 *   before installs, the threat_scan tool for an engine with Atomic's tools,
 *   and the add-on's skill only as the escalation a scan asks for. An engine
 *   without Atomic's tools gets the skill when the person asks for a threat
 *   review by name, as `skills` delivers it.
 * - none: not at all */
export type AddonDelivery = "plugin-dir" | "instructions" | "hook" | "skills" | "mcp" | "scan" | "none";

interface AddonCommon {
  id: string;
  /** Proper noun; never translated. */
  name: string;
  /** English one-liner. The client shows `addons.<id>.desc` when a locale has it. */
  description: string;
  license: string;
  /** GitHub owner/repo the vetted copy came from; update checks read its
   * latest release. Null for Chibitek's own add-ons, which have no upstream. */
  upstream: string | null;
  /** The pinned release (or, for Chibitek's own, the shipped revision). */
  version: string;
  /** Upstream commit of that release. */
  commit: string;
  /** Where the vetted copy or the pin lives in this repository. */
  vendored: string;
  kind: AddonKind;
  /** On for a workspace that never touched its switch. */
  defaultOn: boolean;
  /** Tiers a bot left on Default gets it for while the workspace switch is on;
   * a bot set to On gets it whatever its tier. */
  defaultTiers: readonly BotTier[];
  /** Engine families by driver kind; any kind not listed gets `otherEngines`. */
  delivery: Readonly<Record<string, AddonDelivery>>;
  otherEngines: AddonDelivery;
}

export interface PluginAddon extends AddonCommon {
  kind: "plugin";
  /** Folder under resources/plugins (Resources/plugins when packaged). */
  folder: string;
  /** The vetted file whose body (front matter removed) is injected for
   * engines that take `instructions`, under `instructionsTitle`. */
  instructionsFile: string;
  instructionsTitle: string;
}

export interface CommandFilterAddon extends AddonCommon {
  kind: "command-filter";
}

export interface SkillsAddon extends AddonCommon {
  kind: "skills";
  /** Skill capability a bot's turn carries when the add-on applies to it;
   * the add-on's skills declare it in requiredCapabilities. */
  capability: string;
}

export interface McpServerAddon extends AddonCommon {
  kind: "mcp-server";
  /** The official npm package and exact version Atomic installs. */
  npmPackage: string;
  /** Subresource integrity of that exact tarball, from the npm registry. */
  npmIntegrity: string;
  /** Name the server is mounted under for a bot's turn. */
  serverName: string;
}

export interface SkillScannerAddon extends AddonCommon {
  kind: "skill-scanner";
}

export type AddonDefinition = PluginAddon | CommandFilterAddon | SkillsAddon | McpServerAddon | SkillScannerAddon;

// Engines with no shell of their own on this Mac (the API engines Atomic
// runs itself, and the Box agent on its cloud desktop; server/workspace.ts):
// a shell-output filter has nothing to act on there.
const API_ENGINES = ["openai-compat", "mistral", "grok", "minimax", "ollamaCloud", "boxAgent"] as const;
const noShell = Object.fromEntries(API_ENGINES.map((kind) => [kind, "none" as const]));

/** Every tier (shared/engine-tiers.ts BOT_TIERS; a test keeps them equal). */
const EVERY_TIER = ["orchestrator", "engineering", "research", "writing", "routine"] as const satisfies readonly BotTier[];

export const ADDONS = [
  {
    id: "ponytail",
    name: "Ponytail",
    description: "Steers bots toward the smallest change that works: no extra abstractions, the standard library first, and never cutting validation, security or accessibility.",
    license: "MIT",
    upstream: "DietrichGebert/ponytail",
    version: "4.8.4",
    commit: "14a0d79",
    vendored: "resources/plugins/ponytail",
    kind: "plugin",
    folder: "ponytail",
    defaultOn: true,
    // Its rules steer code changes and cost ~1.6k tokens a turn: noise to an
    // orchestrator, a researcher or a writer.
    defaultTiers: ["engineering"],
    delivery: {
      claudeAgent: "plugin-dir",
      // a ~4k-token on-device context has no room for the rules
      appleIntelligence: "none",
    },
    otherEngines: "instructions",
    instructionsFile: "skills/ponytail/SKILL.md",
    instructionsTitle: "PONYTAIL MODE ACTIVE — level: full",
  },
  {
    id: "rtk",
    name: "RTK",
    description: "Shortens long command output (tests, builds, git, logs) before a bot reads it, so bots use fewer tokens.",
    license: "Apache-2.0",
    upstream: "rtk-ai/rtk",
    version: "0.50.0",
    commit: "1d87b8e",
    vendored: "third_party/rtk",
    kind: "command-filter",
    defaultOn: true,
    // Same reach as Ponytail: the bots that run tests, builds and git.
    defaultTiers: ["engineering"],
    delivery: {
      claudeAgent: "hook",
      appleIntelligence: "none",
      ...noShell,
    },
    otherEngines: "instructions",
  },
  {
    id: "github-threat-recon",
    name: "GitHub threat review",
    description: "Scans skills, MCP servers and add-ons automatically before they are installed, and repositories bots clone, for backdoors, prompt injection and supply-chain risk. The scan runs inside Atomic and uses no AI tokens; a bot reads the full review only when a scan finds something to check.",
    license: "Apache-2.0",
    upstream: null,
    version: "1.2.0",
    commit: "chibitek",
    vendored: "skills/github-threat-recon",
    kind: "skills",
    capability: "addon:github-threat-recon",
    defaultOn: true,
    // The scan is code and costs no tokens; its skill reaches a model only as
    // the escalation a scan asks for (server/threat-scan/tool.ts).
    defaultTiers: EVERY_TIER,
    delivery: { appleIntelligence: "none" },
    otherEngines: "scan",
  },
  {
    id: "ui-skills",
    name: "UI design skills",
    description: "A reviewed library of interface, motion and accessibility skills bots can load for design and front-end work.",
    license: "MIT and Apache-2.0",
    upstream: "ibelick/ui-skills",
    version: "0.2.4",
    commit: "dc7ab32",
    vendored: "resources/skills/ui-library",
    kind: "skills",
    capability: "addon:ui-skills",
    defaultOn: false,
    defaultTiers: ["engineering"],
    delivery: { appleIntelligence: "none" },
    otherEngines: "skills",
  },
  {
    id: "reticle",
    name: "Reticle",
    description: "Lets bots check that a web or Electron app they changed really works, by running it and reading what happened inside.",
    license: "FSL-1.1-ALv2",
    upstream: "reticlehq/reticle",
    version: "3.3.0",
    commit: "0b8afcc",
    vendored: "resources/addons/reticle",
    kind: "mcp-server",
    npmPackage: "@reticlehq/server",
    npmIntegrity: "sha512-i6nFuSm1k/D2RbsCeVeuwsO8i/LH4ysrtR74e8qjxx64VwuxUUZ9uEKznjMCi5/F6/VG45JrPVLcIJWlxGbmxg==",
    serverName: "atomic_reticle",
    defaultOn: false,
    defaultTiers: ["engineering"],
    delivery: { appleIntelligence: "none" },
    otherEngines: "mcp",
  },
  {
    id: "skillspector",
    name: "SkillSpector",
    description: "Scans a skill for prompt injection, data theft and risky scripts before it is installed. Runs on this Mac only.",
    license: "Apache-2.0",
    upstream: "NVIDIA/SkillSpector",
    version: "2.12.0",
    commit: "7822cb1",
    vendored: ".github/workflows/addon-vetting.yml",
    kind: "skill-scanner",
    defaultOn: false,
    defaultTiers: EVERY_TIER,
    delivery: {},
    otherEngines: "none",
  },
  {
    id: "impeccable",
    name: "Impeccable",
    description: "Checks web pages and UI code for AI design slop with a rule-based detector that uses no AI model. Off until switched on; usage data stays off and nothing is installed globally.",
    license: "Apache-2.0",
    upstream: "pbakaus/impeccable",
    version: "4.7.0",
    commit: "aeeb3d8",
    vendored: "skills/impeccable",
    kind: "skills",
    capability: "addon:impeccable",
    defaultOn: false,
    // Atomic is not on Impeccable's supported-harness list, so only its
    // standalone detect CLI runs, through skills/impeccable/scripts/detect.mjs
    // (pinned, telemetry off, scrubbed env, no hooks, no live mode). It needs a
    // shell, so the API engines and Apple Intelligence get nothing.
    defaultTiers: ["engineering"],
    delivery: { appleIntelligence: "none", ...noShell },
    otherEngines: "skills",
  },
] as const satisfies readonly AddonDefinition[];

export type AddonId = (typeof ADDONS)[number]["id"];
export const ADDON_IDS: readonly AddonId[] = ADDONS.map((addon) => addon.id);

/** A bot's own choice for one add-on; absent means Default. */
export type AddonOverride = "on" | "off";
export type BotAddonOverrides = Partial<Record<AddonId, AddonOverride>>;

export function isAddonId(value: unknown): value is AddonId {
  return typeof value === "string" && (ADDON_IDS as readonly string[]).includes(value);
}

export function addonById<Id extends AddonId>(id: Id): Extract<(typeof ADDONS)[number], { id: Id }> {
  return ADDONS.find((addon) => addon.id === id) as Extract<(typeof ADDONS)[number], { id: Id }>;
}

export function addonDelivery(addon: AddonDefinition, driverKind: string): AddonDelivery {
  return addon.delivery[driverKind] ?? addon.otherEngines;
}

/** Whether `addon` applies to a bot: its own On/Off wins; Default follows the
 * workspace switch and the add-on's tiers. */
export function addonAppliesToBot(
  addon: AddonDefinition,
  workspaceOn: boolean,
  bot: { tier: BotTier; addons?: BotAddonOverrides },
): boolean {
  const override = (bot.addons as Record<string, AddonOverride | undefined> | undefined)?.[addon.id];
  if (override) return override === "on";
  return workspaceOn && addon.defaultTiers.includes(bot.tier);
}

/** Dotted numeric versions, optionally prefixed with "v"; null when unparseable. */
function versionParts(version: string): number[] | null {
  const match = /^v?(\d+(?:\.\d+)*)$/.exec(version.trim());
  return match ? match[1]!.split(".").map(Number) : null;
}

/** True only when `candidate` parses and is strictly newer than `current`. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const next = versionParts(candidate);
  const now = versionParts(current);
  if (!next || !now) return false;
  for (let index = 0; index < Math.max(next.length, now.length); index++) {
    const difference = (next[index] ?? 0) - (now[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}
