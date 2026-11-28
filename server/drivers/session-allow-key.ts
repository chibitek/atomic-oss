import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { commandPrefix, isShellTool } from "../approval-grants.ts";

/** What "this action" means for "Always allow this session". The claude CLI
 * calls --permission-prompt-tool with only tool_name, input and tool_use_id,
 * never its own suggested rules, so the harness keeps the allow itself. An
 * MCP tool is allowed by name, the rule Claude would have suggested for it.
 * A shell command is allowed by its program and subcommand (`git push`,
 * `pnpm test`), the same scope a delegated Always allow covers
 * (approval-grants commandPrefix). A literal cd wrapper adds directory scope;
 * other chains and redirects keep exact-input scope. Read/Edit on an existing
 * absolute file cover only that operation on the resolved file. Other tools
 * keep exact-input scope. null when the ask names no tool. */
export function sessionAllowKey(ask: { tool: string; input: Record<string, unknown> }): string | null {
  const tool = typeof ask.tool === "string" ? ask.tool.trim() : "";
  if (!tool) return null;
  if (tool.startsWith("mcp__")) return JSON.stringify(["tool", tool]);
  if ((tool === "Read" || tool === "Edit") && typeof ask.input?.file_path === "string" && isAbsolute(ask.input.file_path)) {
    try { return JSON.stringify(["file", tool, realpathSync(ask.input.file_path)]); }
    catch { /* Unresolved paths keep the exact-input scope below. */ }
  }
  const shell = isShellTool(tool) && typeof ask.input?.command === "string" ? ask.input.command : null;
  // Only one literal absolute-directory wrapper. Expansions, escaped paths,
  // newlines, pipes, redirects and further commands keep exact-input scope.
  const cd = shell && !/[\r\n]/.test(shell)
    ? /^\s*cd\s+(?:--\s+)?(?:"(\/[\w ./-]*)"|'(\/[\w ./-]*)'|(\/[\w./-]*))\s+&&\s+(.+)$/.exec(shell)
    : null;
  const prefix = cd ? commandPrefix(cd[4]!) : null;
  if (cd && prefix) return JSON.stringify(["directory-command", tool, cd[1] ?? cd[2] ?? cd[3], prefix]);
  const command = shell && !/[\r\n]/.test(shell) ? commandPrefix(shell) : null;
  if (command) return JSON.stringify(["command", tool, command]);
  const stable = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(stable)
      : value && typeof value === "object"
        ? Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map((key) => [key, stable((value as Record<string, unknown>)[key])]))
        : value;
  return JSON.stringify(["input", tool, stable(ask.input ?? {})]);
}
