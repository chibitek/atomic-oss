// GOD MODE: one workspace switch that runs every bot, thread and routine at
// the highest approval level its engine supports, and skips "Ask me before
// contacting other bots". Questions and secret requests still wait for the
// person: those never pass through an approval verdict (auto-approve.ts).
//
// Turning it ON is the same kind of grant as a bot's Full access, so it takes
// the same route: Electron's private utility-process port, never loopback
// HTTP, because a bot with a shell can call that API itself. The grant is a
// small durable journal walked through prepare → confirm → finalize → commit.
// Nothing about it is live until the commit message writes `godMode: true`;
// a journal that survives a crash or restart turns GOD MODE off instead.
// Turning it OFF is always allowed, from anywhere: it only ever lowers access.
//
// The desktop app also turns it on by itself once, at the first start with no
// saved choice (applyGodModeDefault in index.ts). `false` is a saved choice.
import { existsSync, unlinkSync } from "node:fs";

import { writeFileAtomic } from "./atomic.ts";

const REQUEST_ID = /^[A-Za-z0-9_-]{1,80}$/;

type Phase = "prepared" | "confirmed" | "committed";
interface Journal {
  requestId: string;
  phase: Phase;
}

export type GodModeResultMessage =
  | { type: "god-mode-result"; requestId: string; ok: boolean; godMode?: boolean; error?: string }
  | { type: "god-mode-confirm-result" | "god-mode-finalize-result"; requestId: string; ok: boolean; error?: string }
  | { type: "god-mode-commit-result"; requestId: string; ok: boolean; godMode?: boolean; error?: string };

export interface GodModeSwitchOptions {
  /** Durable journal of an unfinished turn-on request. */
  file: string;
  /** Whether GOD MODE is saved as on. */
  enabled: () => boolean;
  /** Why this server may not turn GOD MODE on, or null when it may. */
  refusal: () => string | null;
  /** Save the switch durably. */
  persist: (enabled: boolean) => void;
  /** Stop work that may hold an elevated snapshot only because of GOD MODE. */
  stopElevatedWork: () => Promise<void>;
  /** Tell connected clients the switch changed. */
  changed: () => void;
  /** Reply over the private parent port. */
  post: (message: GodModeResultMessage) => void;
}

export class GodModeSwitch {
  private journal: Journal | null = null;
  private readonly options: GodModeSwitchOptions;

  constructor(options: GodModeSwitchOptions) {
    this.options = options;
    // A journal left behind is an enable that never finished. It is never
    // resumed: the person sees GOD MODE off and can turn it on again.
    if (existsSync(options.file)) {
      this.removeJournal();
      if (options.enabled()) options.persist(false);
    }
  }

  /** Whether a turn-on request is still being confirmed. */
  pending(): boolean {
    return this.journal !== null;
  }

  /** Turn GOD MODE off and stop what it elevated. Any caller may do this. */
  async turnOff(): Promise<void> {
    const wasOn = this.options.enabled();
    this.removeJournal();
    if (wasOn) this.options.persist(false);
    this.options.changed();
    if (wasOn) await this.options.stopElevatedWork();
  }

  /** Handle one private-port message. Returns false when it is not ours. */
  receive(raw: unknown): boolean {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    const message = raw as Record<string, unknown>;
    const type = message.type;
    if (type !== "god-mode-set" && type !== "god-mode-confirm" && type !== "god-mode-finalize" && type !== "god-mode-commit") {
      return false;
    }
    const requestId = typeof message.requestId === "string" && REQUEST_ID.test(message.requestId) ? message.requestId : null;
    if (!requestId) return true;
    if (type === "god-mode-set") {
      this.set(requestId, message.enabled);
      return true;
    }
    const step = {
      "god-mode-confirm": { from: "prepared", to: "confirmed", result: "god-mode-confirm-result" },
      "god-mode-finalize": { from: "confirmed", to: "committed", result: "god-mode-finalize-result" },
      "god-mode-commit": { from: "committed", to: null, result: "god-mode-commit-result" },
    } as const;
    const { from, to, result } = step[type];
    const current = this.journal;
    if (!current || current.requestId !== requestId || current.phase !== from) {
      // A matching journal in the wrong phase is ambiguous: revoke only it.
      if (current?.requestId === requestId) this.removeJournal();
      this.options.post({ type: result, requestId, ok: false, error: "The GOD MODE confirmation no longer matches" });
      return true;
    }
    const refusal = this.options.refusal();
    if (refusal) {
      this.removeJournal();
      this.options.post({ type: result, requestId, ok: false, error: refusal });
      return true;
    }
    if (to) {
      this.writeJournal({ requestId, phase: to });
      this.options.post({ type: result, requestId, ok: true });
      return true;
    }
    // Commit: save the switch first, then drop the journal. A crash between
    // the two leaves a journal, and startup turns GOD MODE back off.
    try {
      this.options.persist(true);
    } catch {
      this.removeJournal();
      this.options.post({ type: "god-mode-commit-result", requestId, ok: false, error: "GOD MODE could not be saved" });
      return true;
    }
    this.removeJournal();
    this.options.changed();
    this.options.post({ type: "god-mode-commit-result", requestId, ok: true, godMode: true });
    return true;
  }

  private set(requestId: string, enabled: unknown): void {
    const respond = (result: { ok: boolean; godMode?: boolean; error?: string }) =>
      this.options.post({ type: "god-mode-result", requestId, ...result });
    if (typeof enabled !== "boolean") {
      respond({ ok: false, error: "The GOD MODE request is invalid" });
      return;
    }
    if (!enabled) {
      void this.turnOff().then(
        () => respond({ ok: true, godMode: false }),
        () => respond({ ok: false, error: "GOD MODE is off, but an active turn could not be stopped" }),
      );
      return;
    }
    const refusal = this.options.refusal();
    if (refusal) {
      respond({ ok: false, error: refusal });
      return;
    }
    if (this.options.enabled()) {
      this.removeJournal();
      respond({ ok: true, godMode: true });
      return;
    }
    // A newer request replaces an unfinished one; the older request's later
    // steps no longer match and are refused.
    try {
      this.writeJournal({ requestId, phase: "prepared" });
    } catch {
      respond({ ok: false, error: "GOD MODE could not be prepared" });
      return;
    }
    respond({ ok: true, godMode: false });
  }

  private writeJournal(journal: Journal): void {
    writeFileAtomic(this.options.file, `${JSON.stringify(journal)}\n`, { mode: 0o600 });
    this.journal = journal;
  }

  private removeJournal(): void {
    this.journal = null;
    try {
      unlinkSync(this.options.file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
