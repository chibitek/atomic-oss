// The fast decider: what to do with one thing the person said or typed in a
// Atomic Live session, decided by code in well under a millisecond.
//
// Freefall (github.com/walidboulanouar/freefall, MIT License) splits a fast
// decision step from the planner so the big model only plans. Atomic keeps
// that split but, per LOCK 2026-10-07 (code first, not AI first), the fast
// step is deterministic code rather than a second model: session controls,
// the instant command grammar and the safety rules are all rule lists. Only
// "plan" reaches a model, and it does so as an ordinary message to the bot,
// so the bot's class (Plata, Reposado, ...), its accounts and the silent quota
// fallback all apply unchanged.
import { classifyKeys, classifyText, type BlockingVerdict, type DenyVerdict } from "./deny-rules.ts";
import { normalizeUtterance, parseInstantCommand, type InstantPlan, type AtomicLiveStep } from "./instant-commands.ts";

export type AtomicLiveControl = "pause" | "resume" | "stop";

export type AtomicLiveDecision =
  | { kind: "ignore" }
  | { kind: "control"; action: AtomicLiveControl }
  | { kind: "instant"; plan: InstantPlan }
  | { kind: "refuse"; verdict: BlockingVerdict }
  | { kind: "plan"; message: string };

export interface DecideContext {
  platform: string;
  paused: boolean;
  last?: InstantPlan | null;
}

const STOP = /^(?:stop|stop it|stop that|stop atomic live|end atomic live|turn off atomic live|turn atomic live off|cancel|quit atomic live|that'?s enough|enough|abort)$/;
const PAUSE = /^(?:pause|pause (?:it|atomic live)|hold on|hang on|hold it|wait|wait up|wait a (?:second|sec|moment|minute)|one (?:second|sec|moment|minute)|freeze)$/;
const RESUME = /^(?:resume|resume atomic live|continue|go on|carry on|unpause|go ahead)$/;
/** Longest request passed to the bot; a dictated paragraph fits. */
const MAX_PLAN_CHARS = 4_000;

/** The strictest verdict over a plan's typed text and key chords. */
export function planVerdict(steps: readonly AtomicLiveStep[]): DenyVerdict {
  let confirm: DenyVerdict | null = null;
  for (const step of steps) {
    const verdict = step.type === "type" ? classifyText(step.text) : step.type === "key" ? classifyKeys(step.key, step.modifiers) : null;
    if (!verdict || verdict.verdict === "allow") continue;
    if (verdict.verdict === "deny") return verdict;
    confirm ??= verdict;
  }
  return confirm ?? { verdict: "allow" };
}

/** The message the bot receives for a request that needs planning. The note
 * keeps the bot short and on the live screen; the person's words come first
 * so the chat still reads as what they said. */
export function plannerMessage(text: string): string {
  return text.trim().slice(0, MAX_PLAN_CHARS) +
    "\n\n(Atomic Live: I'm watching This computer live. Do this now on my screen with your computer tools, one step at a time, and reply in one short line.)";
}

export function decide(text: string, ctx: DecideContext): AtomicLiveDecision {
  const normalized = normalizeUtterance(text);
  if (!normalized) return { kind: "ignore" };
  if (STOP.test(normalized)) return { kind: "control", action: "stop" };
  if (PAUSE.test(normalized)) return { kind: "control", action: "pause" };
  if (RESUME.test(normalized)) return ctx.paused ? { kind: "control", action: "resume" } : { kind: "ignore" };
  const instant = parseInstantCommand(text, { platform: ctx.platform, last: ctx.last });
  if (instant) {
    const verdict = planVerdict(instant.steps);
    return verdict.verdict === "allow" ? { kind: "instant", plan: instant } : { kind: "refuse", verdict };
  }
  // A pasted or dictated command line is refused before any bot sees it.
  const verdict = classifyText(text);
  if (verdict.verdict !== "allow") return { kind: "refuse", verdict };
  return { kind: "plan", message: plannerMessage(text) };
}
