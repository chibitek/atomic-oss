// Where server/index.ts asks "is a GOD MODE run working here?", and what it
// does then with a card that would wait for the person.
import { HARD_LIMIT_TEXT, type GodModeStopKind } from "../shared/god-mode-run.ts";
import type { AutoVerdict } from "./auto-approve.ts";
import { connectionRunOutPolicy, type ConnectionRunOutPolicy } from "./connection-cap-failover.ts";
import type { ProviderAdapter } from "./contracts.ts";
import { appendDecision } from "./decision-log.ts";
import { decideGodModeStop, godModeRunLive, logGodModeRun } from "./god-mode-goal.ts";
import type { PersonalGoals } from "./personal-goals.ts";

/** Whether a GOD MODE run is working on this conversation now. */
export function godModeRunOn(goals: PersonalGoals, threadId: string | undefined): boolean {
  return Boolean(threadId) && godModeRunLive(goals.get(threadId!), Date.now());
}

/** The pay-per-use policy for a conversation: a GOD MODE run is the
 * person's "Keep going" for its whole time, so it never stops at the paid-key
 * ask. An explicit pause the person chose still wins (paidKeysApproved). */
export function godModeRunOutPolicy(goals: PersonalGoals, threadId: string, engineTiers: unknown): ConnectionRunOutPolicy {
  return godModeRunOn(goals, threadId) ? "keep-going" : connectionRunOutPolicy(engineTiers);
}

/** A run-only override of an ordinary refusal (a subscription bot's provider
 * lock, the paid-key ask): true when a run is working on the conversation.
 * Logged once a minute per kind, because ladder walks ask many times. */
export function godModeRunOverrides(goals: PersonalGoals, threadId: string | undefined, stop: GodModeStopKind, detail: string): boolean {
  if (!threadId) return false;
  const goal = goals.get(threadId);
  const now = Date.now();
  if (!godModeRunLive(goal, now)) return false;
  const last = goal.godMode.log.findLast((entry) => entry.stop === stop);
  if (!last || now - last.at > 60_000) {
    logGodModeRun(goal, now, { stop, action: "switched", detail });
    goals.touch(goal);
  }
  return true;
}

export interface GodModeRunRequest {
  goals: PersonalGoals;
  dataDir: string;
  threadId: string;
  requestId: string | undefined;
  permission: boolean;
  tool: string;
  summary: string;
  verdict: AutoVerdict | null | undefined;
  bot?: { id: string; name: string } | null;
  adapter: Pick<ProviderAdapter, "respondToRequest"> | undefined;
  /** Show one line in the transcript. */
  note: (text: string, ok: boolean) => void;
}

/** A card that reached this point would wait for the person. On a running
 * GOD MODE run it does not: an approval is logged and goes ahead as usual
 * (false), a question is answered for the absent person and a hard limit is
 * refused to the bot, which keeps working another way (true: handled, no
 * card). False whenever no run is working here. */
export function handleGodModeRunRequest(request: GodModeRunRequest): boolean {
  const goal = request.goals.get(request.threadId);
  const now = Date.now();
  if (!request.requestId || !godModeRunLive(goal, now)) return false;
  const { verdict, permission, tool, summary } = request;
  if (permission && verdict?.approve) {
    decideGodModeStop(goal, now, { kind: "tool-permission", tool, input: summary, detail: summary });
    request.goals.touch(goal);
    return false;
  }
  const limit = permission ? verdict?.limit : undefined;
  if (permission && !limit) return false;
  const decision = decideGodModeStop(goal, now, permission
    ? { kind: "tool-permission", tool, input: summary, detail: summary }
    : { kind: "question", tool, question: summary });
  request.goals.touch(goal);
  if (!decision || !request.adapter) return false;
  const message = limit ? `${HARD_LIMIT_TEXT[limit]} Do not retry it; skip that step, say so, and finish the rest of the goal.` : decision.note;
  const behavior = limit ? "deny" : "answer";
  void request.adapter.respondToRequest(request.threadId, request.requestId, { behavior, message }).then((outcome) => {
    request.note(limit ? `GOD MODE refused ${tool}: ${HARD_LIMIT_TEXT[limit]}` : `GOD MODE answered for you: ${summary || tool}`, outcome !== "unavailable");
  }, () => request.note(`GOD MODE could not answer ${tool}.`, false));
  appendDecision(request.dataDir, {
    threadId: request.threadId, requestId: request.requestId, botId: request.bot?.id, botName: request.bot?.name,
    tool, summary, decision: limit ? "auto-denied" : "auto-answered", source: "god-mode-run", rule: limit,
  });
  return true;
}
