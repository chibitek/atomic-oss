import type { RuntimeEvent } from "./contracts.ts";
import type { Store } from "./store.ts";

/** This identifies an unusable saved session, never permission to replay a
 * submitted prompt. Only a subsequent explicit turn may rebuild the context. */
export function isBrokenAntigravityCheckpoint(driverKind: string | undefined, message: string): boolean {
  return driverKind === "antigravityAgent" && message.includes("could not find doneCh for checkpoint");
}

export function invalidateBrokenCheckpoint(
  store: Store, botId: string, driverKind: string | undefined,
  event: Extract<RuntimeEvent, { type: "runtime.error" }>,
): void {
  if (event.providerInstanceId && isBrokenAntigravityCheckpoint(driverKind, event.message)) {
    // Undefined is absent on disk and engineIsFresh rebuilds from Atomic's
    // transcript on the next send, including after an application restart.
    store.setResumeCursor(botId, event.providerInstanceId, undefined, event.threadId);
  }
}

/** Antigravity also sends its execution failure as a chunked assistant reply
 * followed by end_turn. A quoted error inside a normal answer is not failure. */
export function isAntigravityCheckpointReply(driverKind: string, text: string): boolean {
  return driverKind === "antigravityAgent"
    && /^Agent execution error: could not find doneCh for checkpoint\s*$/.test(text.trim());
}
