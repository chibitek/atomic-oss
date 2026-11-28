// What a failed turn is called where a person reads it: the Primary Bot's
// "Stuck work I could not fix" check-in, the Chief's incident thread, and
// Chibi's sweep prompt. Drivers settle a turn with a short machine code
// (`spawn_error`, `exit_before_result`, or whatever the CLI put in its
// result frame), and the engine's own words, when it had any, arrive as a
// runtime.error just before. Both are turned into one plain sentence here,
// so a check-in never says `failed: "spawn_error"` or, for a normal model
// stop like `stop_sequence`, implies the model's stop was the failure.

/** Driver codes and CLI stop reasons, in plain words. A model's normal stop
 * reasons are here too: when one reaches a failed turn, the failure was
 * something else, and saying so is more honest than echoing the code. */
const PLAIN: Readonly<Record<string, string>> = {
  spawn_error: "the engine could not be started on this computer",
  exit_before_result: "the engine closed before it finished",
  stdin_write_failed: "the message could not be handed to the engine",
  auth_required: "the engine needs you to sign in again",
  credential_refresh_conflict: "Claude could not renew its sign-in because another Claude process was renewing it at the same moment",
  api_error: "the AI service returned an error",
  error: "the engine reported an error",
  error_during_execution: "the engine hit an error while working",
  error_max_turns: "it reached its step limit before finishing",
  error_max_budget_usd: "it reached its spending limit before finishing",
  max_tokens: "the reply reached its length limit",
  model_context_window_exceeded: "the conversation grew too long for the model",
  refusal: "the model declined the request",
  failed: "the engine reported an error",
  // normal model stops: not the cause of a failure
  end_turn: "the run ended without a usable result",
  stop_sequence: "the run ended without a usable result",
  tool_use: "the run ended without a usable result",
  pause_turn: "the run ended without a usable result",
};

/** snake_case with at least one underscore: a code, not a word */
const CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

/** A machine code in plain words; anything that already reads as text
 * (including a single word) is returned as it is. */
export function plainStopReason(stopReason: string | null | undefined): string {
  const code = stopReason?.trim();
  if (!code) return "the run ended without a result";
  const known = PLAIN[code];
  if (known) return known;
  return CODE.test(code) ? `the engine stopped (${code.replace(/_/g, " ")})` : code;
}

/** The detail of a failed run: the engine's own error, when it said one,
 * else its stop code in plain words. */
export function failedRunDetail(stopReason: string | null | undefined, lastError?: string | null): string {
  const said = lastError?.replace(/\s+/g, " ").trim();
  if (said) return said;
  return plainStopReason(stopReason);
}
