// One live Atomic Live session on This computer: who it is for, whether it is
// running or paused, and what it last did. Per-boot and in memory, like the
// who-is-driving record it leans on (server/computer-control.ts): a live
// session is a fact about the screen right now, not something to restore.
//
// Pausing is the existing hold, not a new mechanism. A pause takes a
// workspace lease on the bot's computer control, so the bot's own tool calls
// are refused by the stdio gate until the person resumes. Releasing only that
// lease means a resume never clears a hold the person took from the panel.
//
// Privacy: the session keeps redacted labels ("Scrolled down", "Typed 12
// characters") and bounded action receipts, never raw typed text or secrets.
// Nothing here is written to disk.
import { randomUUID } from "node:crypto";
import { refusalText } from "./deny-rules.ts";
import { decide, type AtomicLiveDecision } from "./decider.ts";
import type { ScreenInfo } from "./executor.ts";
import type { InstantPlan, AtomicLiveStep } from "./instant-commands.ts";
import { redactSecrets, type PrivacyShieldKind } from "./privacy-guard.ts";
import { resolveVisualTarget, type VisualJudge, type VisualTargetContext } from "./visual-target.ts";

export type AtomicLivePauseReason = "person" | "escape" | "hud" | "voice" | "shield";

export interface AtomicLiveShieldState {
  kind: PrivacyShieldKind;
  reason: string;
}

export interface AtomicLiveReceipt {
  id: string;
  atMs: number;
  kind: "instant" | "visual" | "plan" | "refused" | "control" | "shield";
  label: string;
  durationMs: number | null;
  outcome: "ok" | "refused" | "shielded" | "uncertain";
}

export interface AtomicLiveSnapshot {
  botId: string | null;
  state: "off" | "active" | "paused";
  pausedBy: AtomicLivePauseReason | null;
  /** Plain label of the last thing Atomic Live did itself, never the typed text. */
  lastAction: string | null;
  lastRefusal: string | null;
  startedAtMs: number | null;
  screenChangedAtMs: number | null;
  instantCount: number;
  plannedCount: number;
  /** Incognito/private browser shield (default true). */
  incognitoShield: boolean;
  /** Non-null while a shielded private browser window is active. */
  shielded: AtomicLiveShieldState | null;
  /** Bounded list of recent action receipts with timing and redacted labels. */
  receipts: AtomicLiveReceipt[];
}

export type UtteranceResult =
  | { kind: "ignored" }
  | { kind: "control"; action: "pause" | "resume" | "stop"; snapshot: AtomicLiveSnapshot }
  | { kind: "instant"; label: string; durationMs: number; point: { x: number; y: number } | null; snapshot: AtomicLiveSnapshot }
  | { kind: "refused"; reason: string; snapshot: AtomicLiveSnapshot }
  | { kind: "plan"; message: string; snapshot: AtomicLiveSnapshot };

export interface AtomicLiveControlPort {
  acquireLease(botId: string, leaseId: string, holdReason?: string): { owned: boolean };
  releaseLease(botId: string, leaseId: string): unknown;
}

/** What a computer call refused by a pause is told. */
const PAUSE_CAUSE: Record<AtomicLivePauseReason, string> = {
  hud: "the person paused it",
  escape: "the person pressed Escape",
  voice: "the person asked it to pause",
  shield: "a private browser window is open",
  person: "the person used the mouse or keyboard",
};
const pausedText = (cause: string): string =>
  `Atomic Live is paused because ${cause}, so this call was NOT performed. Do not retry it. ` +
  "Pause this task, tell the person it continues when Atomic Live resumes, and take a fresh screenshot before your next action.";

export interface AtomicLiveSessionDeps {
  control: AtomicLiveControlPort;
  /** Runs an instant plan's steps on This computer. */
  run: (steps: readonly AtomicLiveStep[], options: { screen?: ScreenInfo | null; waitForChange: (sinceMs: number, timeoutMs: number) => Promise<boolean> }) => Promise<void>;
  platform: string;
  now?: () => number;
  onChange?: (snapshot: AtomicLiveSnapshot) => void;
  visualJudge?: VisualJudge | null;
  /** Timers and reminders, answered without touching the screen; null when the request is something else. */
  answer?: (text: string) => Promise<string | null>;
}

export const MAX_RECEIPTS = 12;

const OFF: AtomicLiveSnapshot = {
  botId: null, state: "off", pausedBy: null, lastAction: null, lastRefusal: null,
  startedAtMs: null, screenChangedAtMs: null, instantCount: 0, plannedCount: 0,
  incognitoShield: true, shielded: null, receipts: [],
};

export class AtomicLiveError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export class AtomicLiveSessions {
  private snap: AtomicLiveSnapshot = { ...OFF, receipts: [] };
  private leaseId: string | null = null;
  private last: InstantPlan | null = null;
  private waiters = new Set<{ since: number; resolve: (changed: boolean) => void }>();
  private deps: AtomicLiveSessionDeps;
  private now: () => number;

  constructor(deps: AtomicLiveSessionDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  snapshot(): AtomicLiveSnapshot {
    return {
      ...this.snap,
      shielded: this.snap.shielded ? { ...this.snap.shielded } : null,
      receipts: this.snap.receipts.map((r) => ({ ...r })),
    };
  }

  /** Start (or move) the one session to this bot. Starting for another bot
   * ends the first: there is one screen. */
  start(botId: string): AtomicLiveSnapshot {
    const keepIncognitoShield = this.snap.incognitoShield;
    if (this.snap.botId && this.snap.botId !== botId) this.stop();
    if (this.snap.botId === botId) return this.snapshot();
    this.last = null;
    return this.set({ ...OFF, botId, state: "active", startedAtMs: this.now(), incognitoShield: keepIncognitoShield, receipts: [] });
  }

  stop(): AtomicLiveSnapshot {
    const keepIncognitoShield = this.snap.incognitoShield;
    this.releaseHold();
    this.last = null;
    for (const waiter of this.waiters) waiter.resolve(false);
    this.waiters.clear();
    return this.set({ ...OFF, incognitoShield: keepIncognitoShield, receipts: [] });
  }

  /** Pause the bot's hands: its computer tool calls are refused until resume. */
  pause(reason: AtomicLivePauseReason): AtomicLiveSnapshot {
    const botId = this.requireSession();
    if (this.snap.state === "paused") return this.snapshot();
    if (!this.leaseId) {
      const leaseId = randomUUID();
      if (this.deps.control.acquireLease(botId, leaseId, pausedText(PAUSE_CAUSE[reason])).owned) this.leaseId = leaseId;
    }
    return this.set({ ...this.snap, state: "paused", pausedBy: reason });
  }

  resume(): AtomicLiveSnapshot {
    this.requireSession();
    if (this.snap.shielded) {
      throw new AtomicLiveError(this.snap.shielded.reason, 409);
    }
    if (this.snap.state !== "paused") return this.snapshot();
    this.releaseHold();
    return this.set({ ...this.snap, state: "active", pausedBy: null });
  }

  /** Toggle the default-on Incognito Shield. */
  setIncognitoShield(enabled: boolean): AtomicLiveSnapshot {
    const nextEnabled = Boolean(enabled);
    let next: AtomicLiveSnapshot = { ...this.snap, incognitoShield: nextEnabled };
    if (!nextEnabled && next.shielded?.kind === "incognito") {
      next = { ...next, shielded: null };
      if (next.state === "paused" && next.pausedBy === "shield") {
        this.releaseHold();
        next = { ...next, state: "active", pausedBy: null };
      }
    }
    return this.set(next);
  }

  /** Report whether a shielded private browser window is active. */
  reportShield(hit: AtomicLiveShieldState | null): AtomicLiveSnapshot {
    if (this.snap.state === "off") return this.snapshot();
    if (hit) {
      if (hit.kind === "incognito" && !this.snap.incognitoShield) return this.snapshot();
      const safeReason = redactSecrets(hit.reason);
      const alreadySame = this.snap.shielded?.kind === hit.kind && this.snap.shielded.reason === safeReason;
      const botId = this.requireSession();
      if (this.snap.state === "active" && !this.leaseId) {
        const leaseId = randomUUID();
        if (this.deps.control.acquireLease(botId, leaseId, pausedText(PAUSE_CAUSE.shield)).owned) this.leaseId = leaseId;
      }
      const nextState = this.snap.state === "active" ? "paused" : this.snap.state;
      const nextPausedBy = this.snap.state === "active" ? "shield" : this.snap.pausedBy;
      const receipts = alreadySame
        ? this.snap.receipts
        : this.appendReceipt(this.snap.receipts, {
            kind: "shield",
            label: "Incognito shield active",
            durationMs: null,
            outcome: "shielded",
          });
      return this.set({
        ...this.snap,
        state: nextState,
        pausedBy: nextPausedBy,
        shielded: { kind: hit.kind, reason: safeReason },
        receipts,
      });
    }
    if (!this.snap.shielded) return this.snapshot();
    let next: AtomicLiveSnapshot = { ...this.snap, shielded: null };
    if (next.state === "paused" && next.pausedBy === "shield") {
      this.releaseHold();
      next = { ...next, state: "active", pausedBy: null };
    }
    return this.set(next);
  }

  /** The desktop app saw the person move the mouse or type while Atomic Live was
   * active: yield at once. */
  humanInput(): AtomicLiveSnapshot {
    if (this.snap.state !== "active") return this.snapshot();
    return this.pause("person");
  }

  /** The change-gated sampler saw the screen change. */
  screenChanged(atMs = this.now()): AtomicLiveSnapshot {
    if (this.snap.state === "off") return this.snapshot();
    for (const waiter of this.waiters) {
      if (atMs > waiter.since) {
        this.waiters.delete(waiter);
        waiter.resolve(true);
      }
    }
    return this.set({ ...this.snap, screenChangedAtMs: atMs });
  }

  /** Resolves true once the screen changes after "since", false at the timeout. */
  waitForChange(sinceMs: number, timeoutMs: number): Promise<boolean> {
    if ((this.snap.screenChangedAtMs ?? -Infinity) > sinceMs) return Promise.resolve(true);
    return new Promise((resolve) => {
      const waiter = { since: sinceMs, resolve: (changed: boolean) => { clearTimeout(timer); resolve(changed); } };
      const timer = setTimeout(() => {
        this.waiters.delete(waiter);
        resolve(false);
      }, timeoutMs);
      this.waiters.add(waiter);
    });
  }

  async utterance(botId: string, text: string, screen?: ScreenInfo | null, visual?: VisualTargetContext | null): Promise<UtteranceResult> {
    if (this.snap.botId !== botId) throw new AtomicLiveError("Atomic Live is not on for this bot", 409);
    const answered = await this.deps.answer?.(text);
    if (answered) {
      const receipts = this.appendReceipt(this.snap.receipts, { kind: "instant", label: answered, durationMs: 0, outcome: "ok" });
      return { kind: "instant", label: answered, durationMs: 0, point: null, snapshot: this.set({ ...this.snap, lastAction: answered, lastRefusal: null, instantCount: this.snap.instantCount + 1, receipts }) };
    }
    const decision: AtomicLiveDecision = decide(text, { platform: this.deps.platform, paused: this.snap.state === "paused", last: this.last });
    switch (decision.kind) {
      case "ignore":
        return { kind: "ignored" };
      case "control": {
        if (decision.action === "resume" && this.snap.shielded) {
          const reason = this.snap.shielded.reason;
          const receipts = this.appendReceipt(this.snap.receipts, { kind: "shield", label: reason, durationMs: null, outcome: "shielded" });
          return { kind: "refused", reason, snapshot: this.set({ ...this.snap, lastRefusal: reason, receipts }) };
        }
        const snapshot = decision.action === "stop" ? this.stop() : decision.action === "pause" ? this.pause("voice") : this.resume();
        return { kind: "control", action: decision.action, snapshot };
      }
      case "refuse": {
        const reason = redactSecrets(refusalText(decision.verdict));
        const receipts = this.appendReceipt(this.snap.receipts, { kind: "refused", label: reason, durationMs: null, outcome: "refused" });
        return { kind: "refused", reason, snapshot: this.set({ ...this.snap, lastRefusal: reason, receipts }) };
      }
      case "instant": {
        if (this.snap.shielded) {
          const reason = this.snap.shielded.reason;
          const receipts = this.appendReceipt(this.snap.receipts, { kind: "shield", label: reason, durationMs: null, outcome: "shielded" });
          return { kind: "refused", reason, snapshot: this.set({ ...this.snap, lastRefusal: reason, receipts }) };
        }
        const startMs = this.now();
        await this.deps.run(decision.plan.steps, { screen, waitForChange: (since, timeout) => this.waitForChange(since, timeout) });
        const durationMs = Math.max(0, Math.round(this.now() - startMs));
        this.last = decision.plan;
        const safeLabel = redactSecrets(decision.plan.label);
        const receipts = this.appendReceipt(this.snap.receipts, { kind: "instant", label: safeLabel, durationMs, outcome: "ok" });
        const snapshot = this.set({
          ...this.snap,
          lastAction: safeLabel,
          lastRefusal: null,
          instantCount: this.snap.instantCount + 1,
          receipts,
        });
        // Where the overlay points: a scroll lands at the screen's center.
        const point = screen && decision.plan.steps.some((step) => step.type === "scroll")
          ? { x: Math.round(screen.width / 2), y: Math.round(screen.height / 2) }
          : null;
        return { kind: "instant", label: safeLabel, durationMs, point, snapshot };
      }
      case "plan": {
        if (this.snap.shielded) {
          const reason = this.snap.shielded.reason;
          const receipts = this.appendReceipt(this.snap.receipts, { kind: "shield", label: reason, durationMs: null, outcome: "shielded" });
          return { kind: "refused", reason, snapshot: this.set({ ...this.snap, lastRefusal: reason, receipts }) };
        }
        if (visual && visual.controls.length > 0) {
          const visualVerdict = await resolveVisualTarget({
            utterance: text,
            context: visual,
            shielded: this.snap.shielded,
            judge: this.deps.visualJudge ?? null,
            now: this.now,
          });
          if (visualVerdict?.kind === "block") {
            const reason = redactSecrets(visualVerdict.reason);
            const receipts = this.appendReceipt(this.snap.receipts, {
              kind: "refused",
              label: reason,
              durationMs: visualVerdict.durationMs,
              outcome: "refused",
            });
            return { kind: "refused", reason, snapshot: this.set({ ...this.snap, lastRefusal: reason, receipts }) };
          }
          if (visualVerdict?.kind === "click") {
            if (this.snap.state === "paused") this.resume();
            const startMs = this.now();
            await this.deps.run(
              [{ type: "click", x: visualVerdict.x, y: visualVerdict.y, button: "left", count: 1 }],
              { screen, waitForChange: (since, timeout) => this.waitForChange(since, timeout) },
            );
            const durationMs = Math.max(0, Math.round(this.now() - startMs) + visualVerdict.durationMs);
            const safeLabel = redactSecrets(visualVerdict.label);
            const receipts = this.appendReceipt(this.snap.receipts, {
              kind: "visual",
              label: safeLabel,
              durationMs,
              outcome: "ok",
            });
            const snapshot = this.set({
              ...this.snap,
              lastAction: safeLabel,
              lastRefusal: null,
              instantCount: this.snap.instantCount + 1,
              receipts,
            });
            return {
              kind: "instant",
              label: safeLabel,
              durationMs,
              point: { x: visualVerdict.x, y: visualVerdict.y },
              snapshot,
            };
          }
        }
        // The person asked the bot for something: their words are the go-ahead.
        if (this.snap.state === "paused") this.resume();
        const receipts = this.appendReceipt(this.snap.receipts, { kind: "plan", label: "Sent to bot", durationMs: null, outcome: "ok" });
        const snapshot = this.set({ ...this.snap, lastRefusal: null, plannedCount: this.snap.plannedCount + 1, receipts });
        return { kind: "plan", message: decision.message, snapshot };
      }
    }
  }

  private appendReceipt(
    existing: readonly AtomicLiveReceipt[],
    entry: Omit<AtomicLiveReceipt, "id" | "atMs">,
  ): AtomicLiveReceipt[] {
    const next: AtomicLiveReceipt = {
      id: randomUUID(),
      atMs: this.now(),
      ...entry,
      label: redactSecrets(entry.label).slice(0, 160),
    };
    const combined = [...existing, next];
    return combined.length > MAX_RECEIPTS ? combined.slice(combined.length - MAX_RECEIPTS) : combined;
  }

  private requireSession(): string {
    if (!this.snap.botId) throw new AtomicLiveError("Atomic Live is not on", 409);
    return this.snap.botId;
  }

  private releaseHold(): void {
    if (this.leaseId && this.snap.botId) this.deps.control.releaseLease(this.snap.botId, this.leaseId);
    this.leaseId = null;
  }

  private set(next: AtomicLiveSnapshot): AtomicLiveSnapshot {
    this.snap = next;
    const copy = this.snapshot();
    this.deps.onChange?.(copy);
    return copy;
  }
}
