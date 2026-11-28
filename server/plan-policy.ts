// Atomic Engineering, 2026-10-31. Harness-owned Plan tool policy.
// Unknown tools, MCP annotations and shell command strings are never trusted.
export const PLAN_READ_TOOLS = ["Read", "Glob", "Grep"] as const;
export const PLAN_REFUSAL = "Plan mode blocked this action. Review the plan and approve it in Atomic before making changes.";
export function planToolAllowed(tool: unknown): boolean {
  return typeof tool === "string" && (PLAN_READ_TOOLS as readonly string[]).includes(tool);
}
export function claudePlanHook(node: string, helper: string) {
  const quote = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
  const command = process.platform === "win32"
    ? '"%OMB_PLAN_NODE%" "%OMB_PLAN_HOOK%" || exit /b 2'
    : `${quote(node)} ${quote(helper)} || exit 2`;
  return [{ matcher: "", hooks: [{ type: "command", command, timeout: 5 }] }];
}
