// A turn that failed before the agent accepted its prompt (the handshake,
// session/new, session/load, a session setting, a child that exited first)
// never ran on that engine. `setup` on the error says so: the failover layer
// reads it as a failure of the whole engine and does not count the attempt as
// a try. Only a failed sign-in carried it before, so Hermes refusing
// session/new over its MCP server cap looked like a turn that had run.
import type { EngineFailoverReason } from "../../../shared/engine-tiers.ts";
import { classifyEngineFailure } from "../../engine-failure.ts";

/** The `setup` and `failure` fields of a runtime.error. The failover layer
 * keeps `setup` only beside a failure it can name, and reads the message
 * itself when the driver names none: a setup failure whose words say nothing
 * to it is named `provider_error`, which is what it would have settled on. */
export function failureFields(setup: boolean, failure: EngineFailoverReason | undefined, message: string): { setup?: true; failure?: EngineFailoverReason } {
  const named = failure ?? (setup && !classifyEngineFailure(message) ? "provider_error" : undefined);
  return { ...(setup ? { setup: true as const } : {}), ...(named ? { failure: named } : {}) };
}
