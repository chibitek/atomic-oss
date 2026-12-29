import { describeNexusFailure, NexusAuthError, NexusClientClosedError, NexusConnectingError, NexusInitializeError, NexusUnavailableError, type NexusToolClient } from "./client.ts";

// One wait per lane (lanes.ts) after Nexus fails: 15 seconds, 30 seconds, 1
// minute, then 2 minutes (the cap) while the outage lasts (unreachable, or a
// refused sign-in that a refresh could not fix). A failure more than ten
// minutes after the previous one is a new blip and starts over at 15 seconds.
// The wait used to climb to 30 minutes, which kept Atomic saying "Nexus not
// available" long after Nexus was back (Dec 10, 2026).
//
// An outage counts once. Every bot's recall, the about-me read and the
// outbox's small writes share the interactive lane's breaker, so one dropped
// bridge fails several calls at the same moment. Counting each of them used
// to jump a single blip straight to the longest wait. A call only counts when
// it started after the last counted failure, so callers already in flight
// when Nexus dropped add nothing.
//
// File transfers have a breaker of their own (lane-clients.ts): a file that
// cannot be sent never starts a wait for anything else.
const WAITS_MS = [15_000, 30_000, 60_000, 120_000] as const;
/** The longest Nexus is left alone after a failure. */
export const NEXUS_MAX_WAIT_MS = WAITS_MS[WAITS_MS.length - 1]!;
const SAME_OUTAGE_MS = 5 * NEXUS_MAX_WAIT_MS;
/** How long a turn's read-back is skipped after one failed (see pauseReads). */
export const READ_PAUSE_MS = 60_000;
/** A short, jittered pause before the one automatic retry. */
const RETRY_PAUSE_MS = 250;
const RETRY_JITTER_MS = 500;
/** Calls that only read can be repeated safely after any outage; a write is
 * repeated only when it never reached Nexus (the handshake failed). */
const READ_TOOL = /_(list|search|get|status)$/;

function waitText(ms: number): string {
  return ms >= 60_000 ? `${Math.ceil(ms / 60_000)} min` : `${Math.ceil(ms / 1_000)} s`;
}

export class UnavailableBackoff {
  private until = 0;
  private failures = 0;
  private lastAt = 0;
  private cause = "";
  private readsUntil = 0;
  private readonly random: () => number;

  /** `random`: 0..1, shortens each wait by up to 20% so many Atomics do not
   * come back at the same second. The default (0) gives the exact waits. */
  constructor(random: () => number = () => 0) {
    this.random = random;
  }

  /** How much longer to wait; 0 when calls may go through. */
  remainingMs(now: number): number {
    return Math.max(0, this.until - now);
  }

  /** A turn's read-back failed or ran out of time. That alone is not an
   * outage (a slow start or one slow answer starts no wait for writes or for
   * a bot's own recall), but the turns right behind it must not each wait
   * for the same slow Nexus: they skip the read for a minute, or until any
   * Nexus call succeeds. */
  pauseReads(now: number): void {
    this.readsUntil = now + READ_PAUSE_MS;
  }

  /** Let turns read again now: what held the read up is over. */
  resumeReads(): void {
    this.readsUntil = 0;
  }

  /** How much longer a turn's read-back is skipped; 0 when it may go out.
   * Covers an outage wait too. */
  readsPausedMs(now: number): number {
    return Math.max(this.remainingMs(now), this.readsUntil - now, 0);
  }

  /** Why the last counted failure happened, in plain words. */
  lastCause(): string {
    return this.cause;
  }

  /** `startedAt`: when the failed call began. A call that began before the
   * last counted failure was caught in that same outage and adds nothing. */
  failed(now: number, startedAt = now, cause = ""): void {
    if (this.failures > 0 && startedAt <= this.lastAt) return;
    if (now - this.lastAt > SAME_OUTAGE_MS) this.failures = 0;
    this.lastAt = now;
    this.failures += 1;
    this.cause = cause;
    const wait = WAITS_MS[Math.min(this.failures - 1, WAITS_MS.length - 1)]!;
    this.until = now + Math.round(wait * (1 - 0.2 * Math.min(Math.max(this.random(), 0), 1)));
  }

  succeeded(): void {
    this.failures = 0;
    this.until = 0;
    this.readsUntil = 0;
    this.cause = "";
  }
}

/** What the guard needs to answer a refused sign-in: a way to get a fresh
 * credential (true when a different one came back). */
export interface NexusSignInRefresh {
  refresh(): Promise<boolean>;
}

export interface NexusGuardOptions {
  /** Pause before the retry; tests pass an instant one. */
  sleep?: (ms: number) => Promise<void>;
  /** 0..1, for the retry pause's jitter. */
  random?: () => number;
  /** What a refused call is told Atomic is waiting to do again. Each lane
   * (lanes.ts) has its own wait, so the file-transfer lane says so. */
  waitingBefore?: string;
}

/** One failed try is retried once, after a short jittered pause, before Nexus
 * is called unavailable: an initialize that failed (nothing was sent, so any
 * call may be repeated) and, for a call that only reads, any outage. The retry
 * failing trips the breaker. A refused sign-in (NexusAuthError) is not an
 * outage: it refreshes the Chibitek sign-in and retries at once on a client
 * built with the new token; only when no new token comes back does it trip the
 * breaker. A caller that merely stopped waiting for a slow start
 * (NexusConnectingError) and Atomic closing its own bridge start no wait.
 *
 * `client` may be a getter so a retry after a refresh reaches the client the
 * new token built (nexus-memory/index.ts rebuilds it when the spec changes). */
export function guardNexusClient(
  client: NexusToolClient | (() => NexusToolClient | null),
  backoff: UnavailableBackoff,
  now: () => number,
  log: (message: string) => void,
  signIn?: NexusSignInRefresh,
  options: NexusGuardOptions = {},
): NexusToolClient {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const random = options.random ?? Math.random;
  const waitingBefore = options.waitingBefore ?? "trying Nexus again";
  const current = (): NexusToolClient => {
    const resolved = typeof client === "function" ? client() : client;
    if (!resolved) throw new NexusUnavailableError("Nexus is not connected on this computer", "bridge");
    return resolved;
  };
  // Atomic closing its own bridge (a refreshed sign-in replaced it) and a
  // caller giving up on a slow start are not Nexus being down, so neither
  // starts a wait.
  const outage = (error: unknown): error is NexusUnavailableError =>
    error instanceof NexusUnavailableError && !(error instanceof NexusClientClosedError) && !(error instanceof NexusConnectingError);
  const attempt = async (tool: string, args: Record<string, unknown>, timeoutMs?: number) => {
    const result = await current().call(tool, args, timeoutMs);
    backoff.succeeded();
    return result;
  };
  /** Say which part failed in the error itself, so the person and the log
   * read "Nexus did not answer in time (timeout)" and not just "failed". */
  const explain = (error: unknown): void => {
    if (error instanceof NexusUnavailableError && !(error instanceof NexusClientClosedError)) error.message = describeNexusFailure(error);
  };
  const count = (error: unknown, startedAt: number): void => {
    explain(error);
    if (outage(error)) backoff.failed(now(), startedAt, describeNexusFailure(error));
  };
  const afterSignInRefused = async (error: NexusAuthError, tool: string, args: Record<string, unknown>, startedAt: number, timeoutMs?: number) => {
    if (signIn && await signIn.refresh().catch(() => false)) {
      log("Nexus refused the sign-in; refreshed the Chibitek sign-in and retrying now");
      try {
        return await attempt(tool, args, timeoutMs);
      } catch (again) {
        count(again, startedAt);
        throw again;
      }
    }
    // Nothing new to try: wait like any outage rather than resend a refused token.
    count(error, startedAt);
    throw error;
  };
  return {
    call: async (tool, args, timeoutMs) => {
      const startedAt = now();
      const remaining = backoff.remainingMs(startedAt);
      if (remaining > 0) {
        const cause = backoff.lastCause();
        throw new NexusUnavailableError(`${cause ? `${cause}; ` : ""}waiting before ${waitingBefore} (next try in ${waitText(remaining)})`);
      }
      try {
        return await attempt(tool, args, timeoutMs);
      } catch (error) {
        if (error instanceof NexusAuthError) return afterSignInRefused(error, tool, args, startedAt, timeoutMs);
        const retryable = error instanceof NexusInitializeError || (READ_TOOL.test(tool) && outage(error));
        if (!retryable) {
          count(error, startedAt);
          throw error;
        }
        log(error instanceof NexusInitializeError
          ? `Nexus initialize failed (${describeNexusFailure(error)}); retrying once`
          : `Nexus call ${tool} failed (${describeNexusFailure(error)}); retrying once`);
        await sleep(RETRY_PAUSE_MS + Math.floor(random() * RETRY_JITTER_MS));
        try {
          return await attempt(tool, args, timeoutMs);
        } catch (again) {
          if (again instanceof NexusAuthError) return afterSignInRefused(again, tool, args, startedAt, timeoutMs);
          if (outage(again)) log(`Nexus failed again (${describeNexusFailure(again)}); waiting before the next try`);
          count(again, startedAt);
          throw again;
        }
      }
    },
    close: () => current().close(),
  };
}
