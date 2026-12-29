// rtk-hook — the RTK add-on's Claude Code PreToolUse hook (Bash only).
//
// The Claude driver registers it only for a turn in bypassPermissions, where
// only god-mode-hook reads the command, and it reads it as the model wrote it,
// so handing Claude the RTK form here changes what runs and nothing that is
// judged. In every other mode the
// command is approved as the model wrote it and rewritten in the approval
// answer instead (drivers/claude.ts, rtkInputOnAllow).
//
// Like omb-hook it always exits 0 and prints nothing unless it has a
// rewrite: a hook that fails must never block the bot's next step. It never
// answers a permission decision. A command any Bash permission rule in the
// project's or the machine's Claude settings names is left alone, so a deny
// rule still sees exactly the command it names.
//
// stdout is the hook channel — never console.log anything else here.
import { readFileSync } from "node:fs";

import { claudeRuleFiles, commandHasPermissionRule, rtkRewrite } from "../rtk-rewrite.ts";

const launcher = process.env.OMB_RTK_COMMAND ?? "";
const done = (out?: string) => {
  if (out === undefined) process.exit(0);
  process.stdout.write(out, () => process.exit(0));
};
process.stdout.on("error", () => process.exit(0));
setTimeout(() => done(), 4_000).unref();

function main(): void {
  let payload: { tool_name?: unknown; tool_input?: unknown; cwd?: unknown };
  try {
    payload = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return done();
  }
  const input = payload.tool_input && typeof payload.tool_input === "object" && !Array.isArray(payload.tool_input)
    ? payload.tool_input as Record<string, unknown>
    : null;
  const cwd = typeof payload.cwd === "string" ? payload.cwd : undefined;
  if (!launcher.startsWith("/") || payload.tool_name !== "Bash" || typeof input?.command !== "string") return done();
  if (commandHasPermissionRule(input.command, claudeRuleFiles(cwd))) return done();
  const command = rtkRewrite(launcher, input.command, { cwd, timeoutMs: 2_500 });
  if (!command) return done();
  done(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...input, command } } }));
}

main();
