// god-mode-hook — GOD MODE's own stops, as a Claude Code PreToolUse hook.
//
// The Claude driver registers it only for a turn in bypassPermissions, where
// Claude checks nothing. It answers "ask" for the few calls GOD MODE never
// makes by itself (shared/god-mode-run.ts ownChatStop), which sends them to
// Atomic's approval card, and says nothing about any other call, so
// everything else runs at once.
//
// A call it cannot read asks too: silence here means "run it".
//
// stdout is the hook channel — never console.log anything else here.
import { readFileSync } from "node:fs";

import { HARD_LIMIT_TEXT, ownChatStop } from "../../shared/god-mode-run.ts";

function reasonToAsk(): string | null {
  try {
    const call = JSON.parse(readFileSync(0, "utf8")) as { tool_name?: unknown; tool_input?: unknown };
    if (typeof call.tool_name !== "string") return "Atomic could not read this action.";
    const stop = ownChatStop(call.tool_name, call.tool_input, process.env.OMB_GOD_MODE_WORKSPACE);
    return stop && HARD_LIMIT_TEXT[stop];
  } catch {
    return "Atomic could not read this action.";
  }
}

const reason = reasonToAsk();
if (reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason },
  }));
}
