// Where the bundled add-ons (shared/addons.ts) are on disk, and what one
// bot's turn on one engine receives from them.
//
// Plugins are vetted, unmodified third-party copies under
// resources/plugins/<folder> (dev tree), shipped by electron-builder as
// Resources/plugins/<folder> (packaged app). RTK is a program built from
// third_party/rtk, skills live in the skill catalog, and Reticle is installed
// on demand into Atomic's data folder. Nothing is installed into the
// person's own engine setup (~/.claude, ~/.codex, ~/.qwen, ...).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  ADDONS,
  addonAppliesToBot,
  addonById,
  addonDelivery,
  type AddonDefinition,
  type AddonId,
  type BotAddonOverrides,
  type McpServerAddon,
  type PluginAddon,
  type SkillsAddon,
} from "../shared/addons.ts";
import type { BotTier } from "../shared/engine-tiers.ts";
import { SERVER_ROOT } from "./proxy-paths.ts";
import { reticleInstructions, reticleServer } from "./reticle.ts";
import { rtkHookNote, rtkInstructions, rtkLauncher } from "./rtk.ts";
import { skillLibraryPrompt, skillLibraryRoot } from "./skill-addons.ts";

/** Upper bound on the add-on text one turn's system prompt carries. An
 * add-on whose rules would cross it is left out rather than cut mid-rule. */
export const MAX_ADDON_INSTRUCTIONS_BYTES = 12_000;

/** The directory holding the add-on, or null when this build does not ship
 * it. A directory counts only when it carries a Claude plugin manifest, so a
 * stray empty folder is never passed to a CLI. */
export function addonDir(
  addon: Pick<PluginAddon, "folder">,
  env: NodeJS.ProcessEnv = process.env,
  serverRoot: string = SERVER_ROOT,
): string | null {
  const candidates = [
    // the desktop app says where Resources is
    env.OMB_RESOURCES_PATH ? join(env.OMB_RESOURCES_PATH, "plugins", addon.folder) : null,
    // packaged: Resources/server → Resources/plugins
    join(serverRoot, "..", "plugins", addon.folder),
    // dev tree and a source checkout: server/ → resources/plugins
    join(serverRoot, "..", "resources", "plugins", addon.folder),
  ];
  for (const dir of candidates) {
    if (dir && existsSync(join(dir, ".claude-plugin", "plugin.json"))) return dir;
  }
  return null;
}

const instructionCache = new Map<string, string | null>();

/** The add-on's rules as injected into a system prompt: its title line and
 * the vetted file's body, front matter removed, otherwise byte for byte. */
export function addonInstructions(addon: PluginAddon, dir: string): string | null {
  const key = join(dir, addon.instructionsFile);
  if (instructionCache.has(key)) return instructionCache.get(key)!;
  let text: string | null = null;
  try {
    const body = readFileSync(key, "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n\s*/, "").trim();
    text = body ? `${addon.instructionsTitle}\n\n${body}` : null;
  } catch {
    text = null;
  }
  instructionCache.set(key, text);
  return text;
}

export interface AddonMcpServer {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** Everything an add-on needs from this machine, looked up per turn. Tests
 * pass their own. */
export interface AddonResources {
  pluginDir(addon: PluginAddon): string | null;
  /** Atomic's RTK launcher, or null when this build has no RTK. */
  rtk(): string | null;
  /** The installed, pinned MCP server, or null until it is installed. */
  mcpServer(addon: McpServerAddon): AddonMcpServer | null;
  /** Root of a vendored skill library, or null when the add-on has none. */
  skillLibrary(addon: SkillsAddon): string | null;
}

export const LOCAL_ADDON_RESOURCES: AddonResources = {
  pluginDir: (addon) => addonDir(addon),
  rtk: () => rtkLauncher(),
  mcpServer: (addon) => reticleServer(addon),
  skillLibrary: (addon) => skillLibraryRoot(addon),
};

export interface AddonTurn {
  /** Plugin folders for an engine that loads them itself (Claude). */
  pluginDirs: string[];
  /** Rules for the system prompt; "" when none. */
  instructions: string;
  /** Skill capabilities (`addon:<id>`) the turn's skill selection may use. */
  skillCapabilities: string[];
  /** RTK for an engine Atomic hooks itself (Claude). */
  rtk?: { command: string };
  /** MCP servers to mount, by name. */
  mcpServers: Record<string, AddonMcpServer>;
  /** Which add-ons this turn carries, however delivered. */
  applied: AddonId[];
}

export interface AddonTurnOptions {
  /** The turn runs on this Mac (not a cloud run), so bundled programs and
   * files are reachable. */
  local: boolean;
  /** The engine reads files itself, so an index can point at SKILL.md files. */
  fileTools: boolean;
  /** The turn mounts Atomic's own tools (the agents integration), so a
   * `scan` add-on reaches the model through threat_scan, not the prompt. */
  agentTools?: boolean;
}

const LOCAL_TURN: AddonTurnOptions = { local: true, fileTools: true };

/** The skill capabilities (`addon:<id>`) a bot's turn on `driverKind`
 * carries: one per skill add-on that applies to the bot there. A `scan`
 * add-on's skill is selectable only on a turn without Atomic's tools; with
 * them, it reaches the model inside a threat_scan result or not at all. */
export function addonSkillCapabilities(
  enabled: (id: AddonId) => boolean,
  bot: { tier: BotTier; addons?: BotAddonOverrides },
  driverKind: string,
  options: { agentTools: boolean } = { agentTools: false },
): string[] {
  return (ADDONS as readonly AddonDefinition[]).flatMap((addon) => {
    if (addon.kind !== "skills" || !addonAppliesToBot(addon, enabled(addon.id as AddonId), bot)) return [];
    const delivery = addonDelivery(addon, driverKind);
    return delivery === "skills" || (delivery === "scan" && !options.agentTools) ? [addon.capability] : [];
  });
}

/** Whether Atomic's threat scan (the GitHub threat review add-on) acts for
 * a bot on `driverKind`: its automatic scans, its tool and its escalation. */
export function threatScanApplies(
  enabled: (id: AddonId) => boolean,
  bot: { tier: BotTier; addons?: BotAddonOverrides },
  driverKind: string,
): boolean {
  const addon = addonById("github-threat-recon");
  return addonDelivery(addon, driverKind) === "scan" && addonAppliesToBot(addon, enabled(addon.id), bot);
}

/** What one bot's turn on `driverKind` gets. Each add-on reaches an engine
 * one way only: an engine that loads the plugin never also gets its text. */
export function addonTurn(
  enabled: (id: AddonId) => boolean,
  bot: { tier: BotTier; addons?: BotAddonOverrides },
  driverKind: string,
  resources: AddonResources = LOCAL_ADDON_RESOURCES,
  options: AddonTurnOptions = LOCAL_TURN,
): AddonTurn {
  const turn: AddonTurn = { pluginDirs: [], instructions: "", skillCapabilities: [], mcpServers: {}, applied: [] };
  const addText = (addon: AddonDefinition, rules: string): boolean => {
    const source = addon.upstream ? `${addon.license}, github.com/${addon.upstream}` : "Chibitek";
    const block = `\n\nAdd-on: ${addon.name} ${addon.version} (${source})\n\n${rules}`;
    if (Buffer.byteLength(turn.instructions + block, "utf8") > MAX_ADDON_INSTRUCTIONS_BYTES) return false;
    turn.instructions += block;
    return true;
  };
  for (const addon of ADDONS as readonly AddonDefinition[]) {
    if (!addonAppliesToBot(addon, enabled(addon.id as AddonId), bot)) continue;
    const delivery = addonDelivery(addon, driverKind);
    if (delivery === "none") continue;
    switch (addon.kind) {
      case "plugin": {
        const dir = resources.pluginDir(addon);
        if (!dir) continue;
        if (delivery === "plugin-dir") {
          turn.pluginDirs.push(dir);
        } else {
          const rules = addonInstructions(addon, dir);
          if (!rules || !addText(addon, rules)) continue;
        }
        break;
      }
      case "command-filter": {
        if (!options.local) continue;
        const command = resources.rtk();
        if (!command) continue;
        if (!addText(addon, delivery === "hook" ? rtkHookNote(command) : rtkInstructions(command))) continue;
        if (delivery === "hook") turn.rtk = { command };
        break;
      }
      case "skills": {
        if (delivery === "scan" && options.agentTools) break;
        turn.skillCapabilities.push(addon.capability);
        const root = resources.skillLibrary(addon);
        if (root) {
          const prompt = skillLibraryPrompt(root, { fileTools: options.fileTools && options.local });
          if (prompt && !addText(addon, prompt)) continue;
        }
        break;
      }
      case "mcp-server": {
        if (!options.local) continue;
        const server = resources.mcpServer(addon);
        if (!server || !addText(addon, reticleInstructions(addon.serverName))) continue;
        turn.mcpServers[addon.serverName] = server;
        break;
      }
      case "skill-scanner":
        continue;
    }
    turn.applied.push(addon.id as AddonId);
  }
  return turn;
}
