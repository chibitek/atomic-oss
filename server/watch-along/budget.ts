// Watch-Along per-session budget (spec, "Cost controls"; decision 5): 60 live
// calls, 20 frames and one summary, with a soft warning at 80 percent, plus
// a cap on live calls per wall-clock minute so 2x playback cannot double the
// call rate (a window held back by the cap is merged into the next one).
// Counters only; the calls themselves are booked in the usage ledger like
// any other turn.

export interface WatchBudgetLimits {
  liveCalls: number;
  frames: number;
  summaries: number;
  /** Share of any limit at which the header warns, 0 to 1. */
  warnAt: number;
  /** Live calls allowed in any 60 s of wall time. */
  callsPerMinute: number;
}

export const DEFAULT_WATCH_BUDGET: Readonly<WatchBudgetLimits> = Object.freeze({
  liveCalls: 60,
  frames: 20,
  summaries: 1,
  warnAt: 0.8,
  callsPerMinute: 3,
});

const BOUNDS: Readonly<Record<keyof WatchBudgetLimits, [number, number]>> = {
  liveCalls: [0, 600],
  frames: [0, 200],
  summaries: [0, 1],
  warnAt: [0.1, 1],
  callsPerMinute: [1, 12],
};

/** Limits from config.json `watchAlong.budget`, each clamped to its bounds;
 * anything missing or malformed keeps the default. */
export function budgetLimits(raw: unknown): WatchBudgetLimits {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const limits = { ...DEFAULT_WATCH_BUDGET };
  for (const key of Object.keys(BOUNDS) as Array<keyof WatchBudgetLimits>) {
    const value = source[key];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const [min, max] = BOUNDS[key];
    const clamped = Math.min(max, Math.max(min, value));
    limits[key] = key === "warnAt" ? clamped : Math.round(clamped);
  }
  return limits;
}

export type BudgetKind = "live" | "frame" | "summary";

export interface BudgetUse {
  liveCalls: number;
  frames: number;
  summaries: number;
}

export type BudgetCheck = { ok: true } | { ok: false; reason: "cap" | "rate" };

export interface BudgetSnapshot {
  limits: WatchBudgetLimits;
  used: BudgetUse;
  /** Any counter at or past the warning share. */
  warn: boolean;
  /** Live calls are used up: commentary has stopped. */
  liveExhausted: boolean;
  framesExhausted: boolean;
}

const MINUTE_MS = 60_000;
const FIELD: Readonly<Record<BudgetKind, keyof BudgetUse>> = { live: "liveCalls", frame: "frames", summary: "summaries" };

export class SessionBudget {
  private readonly limits: WatchBudgetLimits;
  private readonly used: BudgetUse = { liveCalls: 0, frames: 0, summaries: 0 };
  private readonly liveTimes: number[] = [];

  constructor(limits: WatchBudgetLimits = DEFAULT_WATCH_BUDGET) {
    this.limits = { ...limits };
  }

  /** Whether one more call of this kind may run now. Spends nothing. */
  check(kind: BudgetKind, nowMs: number): BudgetCheck {
    const field = FIELD[kind];
    if (this.used[field] >= this.limits[field]) return { ok: false, reason: "cap" };
    if (kind === "live" && this.recentLive(nowMs) >= this.limits.callsPerMinute) return { ok: false, reason: "rate" };
    return { ok: true };
  }

  /** Book one call. Refuses (and books nothing) when check would. */
  spend(kind: BudgetKind, nowMs: number): BudgetCheck {
    const verdict = this.check(kind, nowMs);
    if (!verdict.ok) return verdict;
    this.used[FIELD[kind]] += 1;
    if (kind === "live") this.liveTimes.push(nowMs);
    return verdict;
  }

  /** Give back a call that was booked but never sent (the engine refused it
   * before it started). `spentAtMs` is the time it was booked at, so its own
   * per-minute slot is freed and not a newer call's. */
  refund(kind: BudgetKind, spentAtMs?: number): void {
    const field = FIELD[kind];
    if (this.used[field] > 0) this.used[field] -= 1;
    if (kind !== "live") return;
    if (spentAtMs === undefined) {
      this.liveTimes.pop();
      return;
    }
    const slot = this.liveTimes.indexOf(spentAtMs);
    if (slot >= 0) this.liveTimes.splice(slot, 1);
  }

  snapshot(): BudgetSnapshot {
    const share = (field: keyof BudgetUse) => this.limits[field] ? this.used[field] / this.limits[field] : 1;
    return {
      limits: { ...this.limits },
      used: { ...this.used },
      warn: (["liveCalls", "frames"] as const).some((field) => share(field) >= this.limits.warnAt),
      liveExhausted: this.used.liveCalls >= this.limits.liveCalls,
      framesExhausted: this.used.frames >= this.limits.frames,
    };
  }

  private recentLive(nowMs: number): number {
    while (this.liveTimes.length && nowMs - this.liveTimes[0]! >= MINUTE_MS) this.liveTimes.shift();
    return this.liveTimes.length;
  }
}
