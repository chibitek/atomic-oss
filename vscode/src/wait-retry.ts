// Follows a thread until the bot settles, and decides whether a failed
// wait_thread call can ever succeed again and how long to wait before the
// next try, so a permanent failure stops instead of retrying every 5 seconds
// forever.

import type { WaitResult, WaitStatus } from "./atomic";

/** Consecutive transient failures after which the wait loop gives up. */
export const WAIT_RETRY_MAX_FAILURES = 8;
/** First backoff after a transient failure; doubles on each further failure. */
export const WAIT_RETRY_BASE_MS = 2_000;
/** Longest backoff between transient retries. */
export const WAIT_RETRY_CAP_MS = 60_000;

/**
 * Permanent failures: retrying cannot help until a person changes something
 * (reconnects the editor, picks another thread, updates Atomic). Everything
 * else (server restarts, timeouts, 5xx, 408, 429) counts as transient.
 */
const PERMANENT_PATTERNS: readonly RegExp[] = [
  /\b40[0-7]\b|\b4(?:09|1\d|2[0-8])\b/, // HTTP 400-407, 409-428 (not 408 timeout or 429 rate limit)
  /unauthori[sz]ed|forbidden|revoked|refused this editor|refused this request/i,
  /assistant token|token file|chmod 600/i,
  /unknown tool|method not found|not supported|unsupported/i,
  /bot not found|channel not found|thread not found|task not found/i,
  /does not belong|no longer belongs/i,
  /invalid atomic url|must use https?|must not contain credentials|must be an origin|not an atomic server/i,
  /only talks to atomic on this computer/i,
  /ENOENT|EACCES|spawn .* ENOENT/i,
];

export function isPermanentWaitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  // "Atomic is not running" style connection errors are transient even if they mention a port.
  if (/ECONNREFUSED|fetch failed|not running|not connected|connection (closed|restarted)|stopped|did not answer|timed? ?out/i.test(message)) {
    return false;
  }
  return PERMANENT_PATTERNS.some((pattern) => pattern.test(message));
}

/** Backoff before retry number `failures` (1-based), capped. */
export function waitRetryDelayMs(failures: number): number {
  return Math.min(WAIT_RETRY_CAP_MS, WAIT_RETRY_BASE_MS * 2 ** Math.max(0, failures - 1));
}

/** A delay the chat can cut short when it is disposed. */
export class CancellableDelay {
  private wake?: () => void;

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = undefined;
        resolve();
      }, ms);
      this.wake = () => {
        clearTimeout(timer);
        this.wake = undefined;
        resolve();
      };
    });
  }

  cancel(): void {
    this.wake?.();
  }
}

export interface WaitLoopHost {
  disposed(): boolean;
  /** False once the chat moved to another thread. */
  onThread(threadId: string): boolean;
  api(): { waitThread(bot: string, threadId: string, timeoutSeconds: number): Promise<WaitResult> } | undefined;
  reload(): Promise<void>;
  status(status: WaitStatus): void;
  transientError(error: unknown): void;
  gaveUp(error: unknown): void;
  delay: CancellableDelay;
}

/** The status the turn ended with; undefined when the chat moved on, closed, or stopped following. */
export async function runWaitLoop(host: WaitLoopHost, botId: string, threadId: string): Promise<WaitStatus | undefined> {
  let poll: ReturnType<typeof setInterval> | undefined = setInterval(() => void host.reload(), 1_000);
  const stopPoll = () => {
    if (poll) clearInterval(poll);
    poll = undefined;
  };
  const gone = () => host.disposed() || !host.onThread(threadId);
  let failures = 0;
  try {
    for (;;) {
      if (gone()) return;
      const api = host.api();
      if (!api) return;
      let result: WaitResult;
      try {
        result = await api.waitThread(botId, threadId, 20);
      } catch (error) {
        if (gone()) return;
        failures++;
        if (isPermanentWaitError(error) || failures >= WAIT_RETRY_MAX_FAILURES) {
          stopPoll();
          host.gaveUp(error);
          return;
        }
        // Transient: back off, and pause the 1s re-read while waiting to retry.
        stopPoll();
        host.transientError(error);
        await host.delay.sleep(waitRetryDelayMs(failures));
        if (gone()) return;
        poll = setInterval(() => void host.reload(), 1_000);
        continue;
      }
      failures = 0;
      if (!host.onThread(threadId)) return;
      host.status(result.status);
      if (result.status === "timed-out") continue;
      if (result.status === "needs-person") {
        await host.delay.sleep(5_000);
        continue;
      }
      return result.status;
    }
  } finally {
    stopPoll();
  }
}
