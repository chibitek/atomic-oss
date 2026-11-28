import { NexusAuthError, NexusInitializeError, NexusUnavailableError, type NexusToolClient } from "./client.ts";

// One shared wait after Nexus fails: 1, 5, 15, then 30 minutes while the
// outage lasts (unreachable, or a refused sign-in that a refresh could not
// fix). A failure more than an hour after the previous one is a
// new blip and starts over at one minute, so a night of Wi-Fi drops does
// not leave every later call blocked for half an hour.
const WAITS_MS = [60_000, 300_000, 900_000, 1_800_000] as const;
const SAME_OUTAGE_MS = 2 * WAITS_MS[WAITS_MS.length - 1]!;

export class UnavailableBackoff {
  private until = 0;
  private failures = 0;
  private lastAt = 0;

  /** How much longer to wait; 0 when calls may go through. */
  remainingMs(now: number): number {
    return Math.max(0, this.until - now);
  }

  failed(now: number): void {
    if (now - this.lastAt > SAME_OUTAGE_MS) this.failures = 0;
    this.lastAt = now;
    this.failures += 1;
    this.until = now + WAITS_MS[Math.min(this.failures - 1, WAITS_MS.length - 1)]!;
  }

  succeeded(): void {
    this.failures = 0;
    this.until = 0;
  }
}

/** What the guard needs to answer a refused sign-in: a way to get a fresh
 * credential (true when a different one came back). */
export interface NexusSignInRefresh {
  refresh(): Promise<boolean>;
}

/** One failed initialize is retried and does not count. The retry failing
 * trips the breaker. A refused sign-in (NexusAuthError) is not an outage: it
 * refreshes the Chibitek sign-in and retries at once on a client built with
 * the new token; only when no new token comes back does it trip the breaker.
 * Any other outage trips immediately.
 *
 * `client` may be a getter so a retry after a refresh reaches the client the
 * new token built (nexus-memory/index.ts rebuilds it when the spec changes). */
export function guardNexusClient(
  client: NexusToolClient | (() => NexusToolClient | null),
  backoff: UnavailableBackoff,
  now: () => number,
  log: (message: string) => void,
  signIn?: NexusSignInRefresh,
): NexusToolClient {
  const current = (): NexusToolClient => {
    const resolved = typeof client === "function" ? client() : client;
    if (!resolved) throw new NexusUnavailableError("Nexus is not connected on this computer");
    return resolved;
  };
  const finish = async (tool: string, args: Record<string, unknown>, timeoutMs?: number) => {
    try {
      const result = await current().call(tool, args, timeoutMs);
      backoff.succeeded();
      return result;
    } catch (error) {
      if (!(error instanceof NexusInitializeError) && !(error instanceof NexusAuthError) && error instanceof NexusUnavailableError) backoff.failed(now());
      throw error;
    }
  };
  const afterSignInRefused = async (error: NexusAuthError, tool: string, args: Record<string, unknown>, timeoutMs?: number) => {
    if (signIn && await signIn.refresh().catch(() => false)) {
      log("Nexus refused the sign-in; refreshed the Chibitek sign-in and retrying now");
      try {
        return await finish(tool, args, timeoutMs);
      } catch (again) {
        if (again instanceof NexusAuthError || again instanceof NexusInitializeError) backoff.failed(now());
        throw again;
      }
    }
    // Nothing new to try: wait like any outage rather than resend a refused token.
    backoff.failed(now());
    throw error;
  };
  return {
    call: async (tool, args, timeoutMs) => {
      const remaining = backoff.remainingMs(now());
      if (remaining > 0) throw new NexusUnavailableError(`waiting before trying Nexus again (next try in ${Math.ceil(remaining / 60_000)} min)`);
      try {
        return await finish(tool, args, timeoutMs);
      } catch (error) {
        if (error instanceof NexusAuthError) return afterSignInRefused(error, tool, args, timeoutMs);
        if (!(error instanceof NexusInitializeError)) throw error;
        log("Nexus initialize failed; retrying once");
        try {
          return await finish(tool, args, timeoutMs);
        } catch (again) {
          if (again instanceof NexusAuthError) return afterSignInRefused(again, tool, args, timeoutMs);
          if (again instanceof NexusInitializeError) backoff.failed(now());
          throw again;
        }
      }
    },
    close: () => current().close(),
  };
}
