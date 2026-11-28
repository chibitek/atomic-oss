// Atomic Engineering, 2026-10-31. Claude PreToolUse Plan guard.
import { readFileSync } from "node:fs";
import { planToolAllowed, PLAN_REFUSAL } from "../plan-policy.ts";
try {
  const event = JSON.parse(readFileSync(0, "utf8"));
  if (event.hook_event_name === "PreToolUse" && planToolAllowed(event.tool_name)) {
    // No permission override: reads still obey Claude's normal access checks.
  } else { process.stderr.write(PLAN_REFUSAL); process.exitCode = 2; }
} catch { process.stderr.write(PLAN_REFUSAL); process.exitCode = 2; }
