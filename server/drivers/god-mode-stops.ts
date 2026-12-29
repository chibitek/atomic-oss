// How each engine's permission request reaches GOD MODE's own stops
// (shared/god-mode-run.ts ownChatStop). Under Full no engine runs its own
// never-ask mode: it asks, and Atomic answers at once unless a stop applies.
import { ownChatStop, type GodModeHardLimit } from "../../shared/god-mode-run.ts";
import { SPAWNED_PROXIES } from "../proxy-paths.ts";

/** The parts of an ACP tool call that say what it does. */
interface AcpToolCall {
  kind?: string;
  title?: string;
  rawInput?: Record<string, unknown>;
  locations?: { path?: unknown }[];
}

/** ACP names the kind of action; its title is the tool's name only for a
 * connected app's tool. */
export function acpStop(toolCall: AcpToolCall, cwd: string | undefined): GodModeHardLimit | null {
  switch (toolCall.kind) {
    case "execute":
      return ownChatStop("shell", toolCall.rawInput?.command ?? toolCall.title ?? "", cwd);
    case "delete": {
      const located = (Array.isArray(toolCall.locations) ? toolCall.locations : []).map((location) => location?.path);
      const paths = [...located, toolCall.rawInput?.path, toolCall.rawInput?.file_path].filter((path) => typeof path === "string");
      return paths.length ? ownChatStop("shell", `rm -rf ${paths.join(" ")}`, cwd) : "delete-user-data";
    }
    case "read": case "edit": case "move": case "search": case "think": case "fetch": case "switch_mode":
      return null;
    default:
      return ownChatStop(String(toolCall.title ?? ""), toolCall.rawInput, cwd);
  }
}

/** Codex: file edits and sandbox widening are never stops. */
export function codexStop(tool: string, input: unknown, cwd: string | undefined): GodModeHardLimit | null {
  return tool === "edit" || tool === "permissions" ? null : ownChatStop(tool, input ?? "", cwd);
}

/** Muse Code names a command in the approval's subject. */
export function museStop(toolName: string | undefined, subject: { command?: string; toolName?: string }, cwd: string): GodModeHardLimit | null {
  return ownChatStop(subject.command ? "shell" : toolName || subject.toolName || "", subject.command ?? subject, cwd);
}

/** Claude: what the hook below found, for the card the harness holds. */
export function claudeStop(ask: { kind: string; tool?: unknown; input?: unknown }, cwd: string): { stop?: GodModeHardLimit } {
  const stop = ask.kind === "permission" && typeof ask.tool === "string" ? ownChatStop(ask.tool, ask.input, cwd) : null;
  return stop ? { stop } : {};
}

/** Claude: the PreToolUse hook (hooks/god-mode-hook.ts) for a
 * bypassPermissions turn, where Claude checks nothing itself. It runs for
 * commands and connected apps' tools only, so reading and editing files costs
 * nothing extra. */
export function godModeHook(cwd: string): { settings: unknown[]; env: Record<string, string> } {
  const helper = SPAWNED_PROXIES.godModeHook;
  const command = process.platform === "win32"
    ? '"%OMB_GOD_MODE_NODE%" "%OMB_GOD_MODE_HOOK%"'
    : [process.execPath, helper].map((path) => `'${path.replace(/'/g, "'\\''")}'`).join(" ");
  return {
    settings: [{ matcher: "Bash|PowerShell|mcp__.*", hooks: [{ type: "command", command, timeout: 10 }] }],
    env: {
      OMB_GOD_MODE_WORKSPACE: cwd,
      OMB_GOD_MODE_NODE: process.execPath,
      OMB_GOD_MODE_HOOK: helper,
      ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
    },
  };
}
