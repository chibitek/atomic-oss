export interface RelayRateLimitOptions {
  maxPerBotPerWindow?: number;
  maxPerThreadPerWindow?: number;
  windowMs?: number;
}

export type RelayRateLimitDecision =
  | { allowed: true }
  | { allowed: false; scope: "bot" | "thread"; retryAfterMs: number };

const DEFAULT_MAX_PER_WINDOW = 10;
const DEFAULT_WINDOW_MS = 60_000;

/** Sliding-window rate limiter enforcing both per-bot and per-thread caps
 * (default 10 dispatches / 60s). */
export class RelayRateLimiter {
  private readonly maxPerBot: number;
  private readonly maxPerThread: number;
  private readonly windowMs: number;
  private readonly botHits = new Map<string, number[]>();
  private readonly threadHits = new Map<string, number[]>();

  constructor(opts: RelayRateLimitOptions = {}) {
    this.maxPerBot = opts.maxPerBotPerWindow ?? DEFAULT_MAX_PER_WINDOW;
    this.maxPerThread = opts.maxPerThreadPerWindow ?? DEFAULT_MAX_PER_WINDOW;
    this.windowMs = opts.windowMs ?? DEFAULT_WINDOW_MS;
  }

  private prune(hits: number[], now: number): number[] {
    const cutoff = now - this.windowMs;
    let i = 0;
    while (i < hits.length && hits[i]! <= cutoff) i++;
    return i > 0 ? hits.slice(i) : hits;
  }

  checkAndRecord(botId: string, threadId: string, now = Date.now()): RelayRateLimitDecision {
    const botList = this.prune(this.botHits.get(botId) ?? [], now);
    if (botList.length >= this.maxPerBot) {
      this.botHits.set(botId, botList);
      return {
        allowed: false,
        scope: "bot",
        retryAfterMs: Math.max(1, (botList[0]! + this.windowMs) - now),
      };
    }

    const threadKey = `${botId}:${threadId}`;
    const threadList = this.prune(this.threadHits.get(threadKey) ?? [], now);
    if (threadList.length >= this.maxPerThread) {
      this.threadHits.set(threadKey, threadList);
      return {
        allowed: false,
        scope: "thread",
        retryAfterMs: Math.max(1, (threadList[0]! + this.windowMs) - now),
      };
    }

    botList.push(now);
    threadList.push(now);
    this.botHits.set(botId, botList);
    this.threadHits.set(threadKey, threadList);
    return { allowed: true };
  }
}
