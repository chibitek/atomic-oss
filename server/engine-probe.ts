// Silent probes for a resting engine (docs/chibitek/engine-tiers.md,
// "Knowing when an engine is back"). A rest whose end Atomic computed from a
// rolling window ("Usage resets over a rolling 24-hour window") lasts until
// the window's end, the latest the allowance can come back; before that,
// Atomic asks the engine a tiny question on a hidden probe thread at
// increasing intervals (server/engine-rest.ts, probeDelayMs). The moment one
// finds room, the rest ends and the next new turn goes back to the bot's
// preferred engine. A probe never touches a conversation, never shows
// anything to anyone, and is the only thing ever sent to a resting engine:
// no real turn is.
//
// Pure scheduling: the server supplies how to probe (the engine's adapter on
// a probe thread) and the rest store; tests drive tick() directly.
import type { EngineRestEntry, EngineRestStore } from "./engine-rest.ts";

/** What a probe found: room again; still out of its allowance; or nothing
 * conclusive (an error that is not a limit, a timeout, an engine gone),
 * which backs off like "limited" so a broken engine is not hammered. */
export type ProbeOutcome = "available" | "limited" | "unknown";

export type EngineProbe = (entry: EngineRestEntry) => Promise<ProbeOutcome>;

/** How often due probes are looked for. */
export const PROBE_TICK_MS = 60_000;

export class EngineProbes {
  private readonly rests: EngineRestStore;
  private readonly probe: EngineProbe;
  private readonly tickMs: number;
  private readonly onResult?: (entry: EngineRestEntry, outcome: ProbeOutcome) => void;
  private readonly running = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: { rests: EngineRestStore; probe: EngineProbe; tickMs?: number;
    onResult?: (entry: EngineRestEntry, outcome: ProbeOutcome) => void }) {
    this.rests = options.rests;
    this.probe = options.probe;
    this.tickMs = options.tickMs && options.tickMs > 0 ? options.tickMs : PROBE_TICK_MS;
    this.onResult = options.onResult;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Run every due probe once (one at a time per rest). Resolves when they
   * have all finished; never throws. */
  async tick(): Promise<void> {
    const due = this.rests.dueProbes().filter((entry) => !this.running.has(keyOf(entry)));
    await Promise.all(due.map(async (entry) => {
      const key = keyOf(entry);
      this.running.add(key);
      try {
        let outcome: ProbeOutcome;
        try {
          outcome = await this.probe(entry);
        } catch {
          outcome = "unknown";
        }
        if (outcome === "available") this.rests.probeSucceeded(entry);
        else this.rests.probeFailed(entry);
        this.onResult?.(entry, outcome);
      } finally {
        this.running.delete(key);
      }
    }));
  }
}

const keyOf = (entry: Pick<EngineRestEntry, "instanceId" | "account" | "scope">) =>
  `${entry.instanceId}\u0000${entry.account ?? ""}\u0000${entry.scope ?? ""}`;

/** The probe's whole prompt: the smallest question that makes an engine
 * call its model, with an answer of one word. */
export const PROBE_PROMPT = "Reply with the single word OK. Do not use any tools.";

/** The hidden thread a probe of this engine runs on. Never a conversation:
 * the server drops every event on it before anyone sees it. */
export const probeThreadId = (instanceId: string) => `engine-probe-${instanceId.replace(/[^A-Za-z0-9_-]/g, "_")}`;
export const isProbeThread = (threadId: string) => threadId.startsWith("engine-probe-");
