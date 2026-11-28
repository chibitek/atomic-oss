// The opt-in answer check after a model switch (docs/chibitek/engine-tiers.md,
// "Answer checks with Jev"). When a turn was finished by an engine that
// silent failover moved it to, Jev is asked one Noul: "This reply addresses
// the person's request", over the scrubbed request and reply. Below the
// threshold, the same turn runs once more on the next rung of the same
// class; otherwise the reply stands. A check that errors or times out is
// skipped: it never blocks or fails the turn.
import { JevError, noulQuestion, type JevClient } from "./client.ts";
import { jevRefusal, redactForJev, type JevPolicyContext, type JevRefusal } from "./redact.ts";

export const ANSWER_CHECK_STATEMENT = "This reply addresses the person's request";
export const DEFAULT_ANSWER_CHECK_THRESHOLD = 0.35;
export const MIN_ANSWER_CHECK_THRESHOLD = 0.05;
export const MAX_ANSWER_CHECK_THRESHOLD = 0.95;

export interface AnswerCheckSettings {
  enabled: boolean;
  threshold: number;
}

/** config.json's `jevAnswerChecks`, read leniently: off and 0.35 unless set. */
export function answerCheckSettings(raw: unknown): AnswerCheckSettings {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const threshold = typeof value.threshold === "number" && Number.isFinite(value.threshold) &&
    value.threshold >= MIN_ANSWER_CHECK_THRESHOLD && value.threshold <= MAX_ANSWER_CHECK_THRESHOLD
    ? value.threshold : DEFAULT_ANSWER_CHECK_THRESHOLD;
  return { enabled: value.enabled === true, threshold };
}

export type AnswerCheckSkip = JevRefusal | "timeout" | "error" | "rechecked";

export interface AnswerCheck {
  /** keep: the reply stands. rerun: the turn runs again on `rerunTo`.
   * skipped: no check was made (`reason` says why). */
  decision: "keep" | "rerun" | "skipped";
  reason?: AnswerCheckSkip | "no_rung";
  /** Jev's probability that the reply addresses the request. */
  probability?: number;
  threshold: number;
  latencyMs: number;
  costUsd: number;
  inputTokens: number;
  /** The versioned Jev model that answered. */
  model?: string;
  rerunTo?: { instanceId: string; model: string; label: string };
}

/** Rerun only below the threshold, and only once per request. */
export function decideAnswer(probability: number, threshold: number): "keep" | "rerun" {
  return probability < threshold ? "rerun" : "keep";
}

/** The state Jev reads: the request and the reply, scrubbed and capped. */
export function answerCheckState(request: string, reply: string): { request: string; reply: string } {
  return { request: redactForJev(request), reply: redactForJev(reply) };
}

export interface AnswerCheckInput {
  request: string;
  reply: string;
  /** This request was already re-run once after a check. */
  alreadyRechecked: boolean;
}

export interface AnswerCheckDeps {
  settings: AnswerCheckSettings;
  /** Everything jevRefusal needs except `enabled`, which comes from settings. */
  policy: Omit<JevPolicyContext, "enabled">;
  /** A client for the configured route; only called when policy allows. */
  client: () => JevClient;
  /** Start the same turn on the next rung of the same class; null when
   * there is none free. Called at most once. */
  rerun: () => { instanceId: string; model: string; label: string } | null;
  now?: () => number;
}

const skipped = (reason: AnswerCheck["reason"], threshold: number, extra: Partial<AnswerCheck> = {}): AnswerCheck =>
  ({ decision: "skipped", reason, threshold, latencyMs: 0, costUsd: 0, inputTokens: 0, ...extra });

/** Run one check. Never throws: every failure is a skip. */
export async function runAnswerCheck(input: AnswerCheckInput, deps: AnswerCheckDeps): Promise<AnswerCheck> {
  const threshold = deps.settings.threshold;
  const refusal = jevRefusal({ ...deps.policy, enabled: deps.settings.enabled });
  if (refusal) return skipped(refusal, threshold);
  if (input.alreadyRechecked) return skipped("rechecked", threshold);
  const state = answerCheckState(input.request, input.reply);
  if (!state.request || !state.reply) return skipped("empty", threshold);
  const now = deps.now ?? Date.now;
  const started = now();
  let result;
  try {
    result = await deps.client().ask(state, { addresses: noulQuestion(ANSWER_CHECK_STATEMENT, {
      true: "The reply answers or carries out what the person asked for.",
      false: "The reply is off topic, empty, an error, or does not do what was asked.",
    }) });
  } catch (error) {
    const reason = error instanceof JevError && error.kind === "timeout" ? "timeout" : "error";
    return skipped(reason, threshold, { latencyMs: Math.max(0, now() - started) });
  }
  const probability = result.answers.addresses.noul;
  const base = { probability, threshold, latencyMs: result.latencyMs, costUsd: result.costUsd,
    inputTokens: result.usage.inputTokens, model: result.model };
  if (decideAnswer(probability, threshold) === "keep") return { decision: "keep", ...base };
  let rerunTo: AnswerCheck["rerunTo"] | null = null;
  try {
    rerunTo = deps.rerun();
  } catch {
    rerunTo = null;
  }
  return rerunTo ? { decision: "rerun", ...base, rerunTo } : { decision: "keep", reason: "no_rung", ...base };
}
