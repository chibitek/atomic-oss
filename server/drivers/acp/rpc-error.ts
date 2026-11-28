// The Error an ACP agent's JSON-RPC error becomes (server/drivers/acp/core.ts).
import { parseResetAt, resetHintFromData } from "../../engine-failure.ts";
import { redactSecretsInText } from "../../redact.ts";

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** ACP vendors put the actionable cause in error.data while keeping the
 * JSON-RPC message generic. Only surface known text fields, never a response
 * body/config dump, and redact before bounding the displayed diagnostic. */
export function acpRpcError(value: unknown, method: string): Error {
  const raw = (value && typeof value === "object" ? value : {}) as { message?: unknown; code?: unknown; data?: unknown };
  const message = typeof raw.message === "string" ? raw.message : "ACP request failed";
  const data = raw.data;
  const fields = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const nested = (fields.error && typeof fields.error === "object" ? fields.error : {}) as { message?: unknown };
  const detail = typeof data === "string" ? data
    : typeof fields.details === "string" ? fields.details
    : typeof fields.message === "string" ? fields.message
    : text(nested.message);
  const context = [
    method,
    typeof fields.service === "string" ? `service: ${fields.service}` : "",
    text(fields.errorName),
  ].filter(Boolean).join(", ");
  const said = detail && detail !== message ? `${message}: ${detail}` : message;
  // A reset the agent sent only as data (Gemini's RetryInfo retryDelay, a
  // resetsAt) joins the words, so the harness rests the engine until then.
  const reset = parseResetAt(said) === undefined ? resetHintFromData(data) : undefined;
  const diagnostic = `${said}${reset ? ` (${reset})` : ""} (${context})`;
  const error = new Error(redactSecretsInText(diagnostic).slice(0, 1500));
  return Object.assign(error, { code: raw.code, data,
    // -32603 is JSON-RPC's internal error. Invalid params, unsupported
    // methods and auth refusals are user/configuration issues, not evidence
    // of a broken process. Preserve their session instead of retrying them.
    acpSessionFailure: raw.code === -32603,
  });
}
