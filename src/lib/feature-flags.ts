import { t } from "./i18n";

export interface FeatureFlagConfig {
  features?: { skillAuthoring?: boolean; showToolCalls?: boolean; browser?: boolean; sharedComputers?: boolean; terminal?: boolean; localTerminal?: boolean; claudeUserMcp?: boolean };
  addons?: Record<string, { enabled: boolean }>;
  browserEngine?: { kind: "engine" | "unavailable"; reason?: string; installable?: boolean; installing?: boolean; installError?: string };
  godMode?: { enabled: boolean; available: boolean };
}

/** Whether this server can give a bot a browser: the agent-browser engine is
 * installed there. Servers from before the engine report nothing: no browser. */
export function browserAvailable(config: FeatureFlagConfig | null | undefined): boolean {
  return config?.browserEngine?.kind === "engine";
}

/** Why a bot cannot have a browser right now, in the user's words. */
export function browserUnavailableReason(config: FeatureFlagConfig | null | undefined): string {
  const engine = config?.browserEngine;
  if (engine?.kind === "unavailable" && engine.installable) return t("browser.notInstalled");
  if (engine?.kind === "unavailable" && engine.reason) return engine.reason;
  return t("browser.noEngine");
}

/** Bots may draft skills (the Verify card's Save as skill, /learn,
 * skill_manage) for the user's review. On unless the Settings toggle was
 * switched off — the same rule as the server's skillAuthoringEnabled. */
export function skillAuthoringEnabled(config: FeatureFlagConfig | null | undefined): boolean {
  return config?.features?.skillAuthoring !== false;
}

/** The experimental built-in browser is unavailable until the person using
 * the app explicitly opts in. Each bot also has its own switch. */
export function builtInBrowserEnabled(config: FeatureFlagConfig | null | undefined): boolean {
  return config?.features?.browser === true;
}

/** GOD MODE: every bot, thread and routine runs at the highest level its
 * engine supports. Read-only here; the server decides (godModeActive). */
export function godModeEnabled(config: FeatureFlagConfig | null | undefined): boolean {
  return config?.godMode?.enabled === true;
}

/** Tool-run chips in the transcript. Off by default — the mascot already
 * shows that work is happening. */
export function showToolCallsEnabled(config: FeatureFlagConfig | null | undefined): boolean {
  return config?.features?.showToolCalls === true;
}

/** Opt-in computer sharing — lending this desktop's folders, terminal or
 * computer control to a connected workspace. Off unless this server was
 * explicitly switched on in its config.json; there is no Settings toggle, so
 * the controls simply are not offered. */
export function sharedComputersEnabled(config: FeatureFlagConfig | null | undefined): boolean {
  return config?.features?.sharedComputers === true;
}

/** Claude bots also see the MCP servers of this machine's own Claude Code
 * setup (Plugins → MCP servers). Off by default — every extra tool costs
 * tokens on each message — and mirrors the server's claudeUserMcpEnabled. */
export function claudeUserMcpEnabled(config: FeatureFlagConfig | null | undefined): boolean {
  return config?.features?.claudeUserMcp === true;
}

/** The workspace switch for one add-on (Settings → Add-ons); the add-on's
 * own default until the server says otherwise — mirrors the server's
 * addonEnabled. */
export function addonEnabled(config: FeatureFlagConfig | null | undefined, addon: { id: string; defaultOn: boolean }): boolean {
  return config?.addons?.[addon.id]?.enabled ?? addon.defaultOn;
}

/** The Computer panel's Terminal tab (docs/computer-terminal.md). On unless
 * turned off; mirrors the server's terminalEnabled. */
export function terminalEnabled(config: FeatureFlagConfig | null | undefined): boolean {
  return config?.features?.terminal !== false;
}

/** A shell on this computer from the Terminal tab; needs the tab too. */
export function localTerminalEnabled(config: FeatureFlagConfig | null | undefined): boolean {
  return terminalEnabled(config) && config?.features?.localTerminal === true;
}
