// Timers and alarms on this computer (docs/chibitek/timers.md): kept in
// timers.json so a restart loses none, rung by the desktop app
// (electron/timer-alerts.mjs), and answered in chat by rules with no model call.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { parseTimerCommand, spokenDuration, spokenTime, type TimerCommand, type TimerTarget } from "../shared/timer-commands.ts";
import type { AtomicTimer } from "../shared/timers.ts";
import { writeFileAtomic } from "./atomic.ts";

export const MAX_TIMERS = 50;
/** How long something rings when nobody stops it. */
const RING_MS = { timer: 2 * 60_000, alarm: 10 * 60_000 } as const;
/** Node's timers stop while the computer sleeps, so the clock is read again at least this often. */
const LOOK_AGAIN_MS = 5_000;

export interface TimerBookDeps {
  file: string;
  now?: () => number;
  /** Every change, and once at start. */
  changed(timers: AtomicTimer[]): void;
}

const isTimer = (value: unknown): value is AtomicTimer => {
  const t = value as AtomicTimer | null;
  return Boolean(t) && typeof t === "object" && typeof t!.id === "string" && (t!.kind === "timer" || t!.kind === "alarm") &&
    typeof t!.label === "string" && Number.isFinite(t!.endsAt) &&
    (t!.durationMs === null || Number.isFinite(t!.durationMs)) && (t!.ringingSince === null || Number.isFinite(t!.ringingSince));
};

export class TimerBook {
  private timers: AtomicTimer[] = [];
  private wake: ReturnType<typeof setTimeout> | null = null;
  private readonly deps: TimerBookDeps;
  private readonly now: () => number;

  constructor(deps: TimerBookDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    if (!existsSync(deps.file)) return;
    try {
      const saved: unknown = JSON.parse(readFileSync(deps.file, "utf8"));
      // Something that rang as Atomic closed rings again: nobody stopped it.
      if (Array.isArray(saved)) this.timers = saved.filter(isTimer).slice(0, MAX_TIMERS).map((t) => ({ ...t, ringingSince: null }));
    } catch (error) {
      console.error(`[timers] could not read saved timers: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Start ringing what is due and keep looking until nothing is left. */
  start(): void {
    this.deps.changed(this.list());
    this.look();
  }

  stop(): void {
    if (this.wake) clearTimeout(this.wake);
    this.wake = null;
  }

  list(): AtomicTimer[] {
    return this.timers.map((t) => ({ ...t })).sort((a, b) => a.endsAt - b.endsAt);
  }

  add(input: Pick<AtomicTimer, "kind" | "label" | "durationMs" | "endsAt">): AtomicTimer | null {
    if (this.timers.length >= MAX_TIMERS) return null;
    const timer: AtomicTimer = { ...input, id: randomUUID(), ringingSince: null };
    this.save([...this.timers, timer]);
    return { ...timer };
  }

  /** Cancel or stop ringing; false when it is already gone. */
  remove(ids: readonly string[]): boolean {
    const left = this.timers.filter((t) => !ids.includes(t.id));
    if (left.length === this.timers.length) return false;
    this.save(left);
    return true;
  }

  private save(timers: AtomicTimer[]): void {
    writeFileAtomic(this.deps.file, JSON.stringify(timers), { mode: 0o600 });
    this.timers = timers;
    this.deps.changed(this.list());
    this.schedule();
  }

  private look(): void {
    const now = this.now();
    const next = this.timers
      .filter((t) => t.ringingSince === null || now - t.ringingSince < RING_MS[t.kind])
      .map((t) => t.ringingSince === null && t.endsAt <= now ? { ...t, ringingSince: now } : t);
    const same = next.length === this.timers.length && next.every((t, i) => t === this.timers[i]);
    if (same) { this.schedule(); return; }
    try {
      this.save(next);
    } catch (error) {
      // A full disk must not keep an alarm quiet.
      console.error(`[timers] could not save timers: ${error instanceof Error ? error.message : String(error)}`);
      this.timers = next;
      this.deps.changed(this.list());
      this.schedule();
    }
  }

  private schedule(): void {
    this.stop();
    if (!this.timers.length) return;
    const now = this.now();
    const due = Math.min(...this.timers.map((t) => t.ringingSince === null ? t.endsAt : t.ringingSince + RING_MS[t.kind]));
    this.wake = setTimeout(() => this.look(), Math.min(Math.max(due - now, 0), LOOK_AGAIN_MS));
    this.wake.unref?.();
  }
}

const matches = (timer: AtomicTimer, target: TimerTarget) => target === "any" || timer.kind === target;
const noun = (target: TimerTarget) => target === "any" ? "timer" : target;

function named(timer: AtomicTimer): string {
  if (timer.label) return `${timer.label} ${timer.kind}`;
  return timer.durationMs ? `${spokenDuration(timer.durationMs).replace(/s\b/g, "")} timer` : timer.kind;
}
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function status(timer: AtomicTimer, now: number): string {
  if (timer.ringingSince !== null) return `${sentence(named(timer))}: ringing now.`;
  return timer.kind === "alarm"
    ? `${sentence(named(timer))}: ${spokenTime(timer.endsAt, now)}.`
    : `${sentence(named(timer))}: ${spokenDuration(timer.endsAt - now)} left.`;
}

const lines = (timers: AtomicTimer[], now: number) =>
  timers.length === 1 ? status(timers[0], now) : timers.map((t) => `- ${status(t, now)}`).join("\n");

export interface TimerAnswerDeps {
  book: TimerBook;
  now?: () => number;
  /** Adds an Apple reminder; false when the person has not turned that on, so the bot takes the request. */
  remind(title: string, at: number | null): Promise<boolean>;
}

/** What Atomic says back, or null when the request is for the bot. */
export async function answerTimerCommand(text: string, deps: TimerAnswerDeps): Promise<string | null> {
  const now = (deps.now ?? Date.now)();
  const command = parseTimerCommand(text, now);
  return command && runTimerCommand(command, now, deps);
}

async function runTimerCommand(command: TimerCommand, now: number, { book, remind }: TimerAnswerDeps): Promise<string | null> {
  const all = book.list();
  const ringing = all.filter((t) => t.ringingSince !== null);
  switch (command.kind) {
    case "timer": {
      const added = book.add({ kind: "timer", label: command.label, durationMs: command.durationMs, endsAt: now + command.durationMs });
      if (!added) return `You already have ${MAX_TIMERS} timers and alarms. Cancel one first.`;
      const name = command.label ? `${sentence(command.label)} timer` : "Timer";
      return `${name} set for ${spokenDuration(command.durationMs)}. It rings at ${spokenTime(added.endsAt, now)}.`;
    }
    case "alarm": {
      const added = book.add({ kind: "alarm", label: command.label, durationMs: null, endsAt: command.at });
      if (!added) return `You already have ${MAX_TIMERS} timers and alarms. Cancel one first.`;
      return `Alarm set for ${spokenTime(command.at, now)}.`;
    }
    case "reminder":
      try {
        if (!(await remind(command.title, command.at))) return null;
      } catch (error) {
        return error instanceof Error ? error.message : "The reminder could not be added.";
      }
      return command.at === null
        ? `Added to your Apple Reminders: ${command.title}.`
        : `Added to your Apple Reminders for ${spokenTime(command.at, now)}: ${command.title}.`;
    case "query": {
      const found = all.filter((t) => matches(t, command.target));
      if (!found.length) return command.named ? `No ${noun(command.target)}s are running.` : null;
      return lines(found, now);
    }
    case "cancel": {
      const found = all.filter((t) => matches(t, command.target) &&
        (!command.label || t.label.toLowerCase() === command.label.toLowerCase()) &&
        (command.durationMs === null || t.durationMs === command.durationMs));
      const chosen = command.all ? found : ringing.length && !command.label && command.durationMs === null ? found.filter((t) => t.ringingSince !== null) : found;
      if (!chosen.length) return found.length || !all.some((t) => matches(t, command.target)) ? `No ${noun(command.target)}s are running.` : `There is no ${noun(command.target)} like that.\n\n${lines(all.filter((t) => matches(t, command.target)), now)}`;
      if (chosen.length > 1 && !command.all) return `Which one?\n\n${lines(chosen, now)}`;
      book.remove(chosen.map((t) => t.id));
      return chosen.length === 1 ? `${sentence(named(chosen[0]))} cancelled.` : `${chosen.length} ${noun(command.target)}s cancelled.`;
    }
    case "silence":
      if (!ringing.length) return null;
      book.remove(ringing.map((t) => t.id));
      return "Stopped.";
    case "snooze": {
      if (!ringing.length) return null;
      book.remove(ringing.map((t) => t.id));
      for (const t of ringing) book.add({ kind: t.kind, label: t.label, durationMs: t.kind === "timer" ? command.durationMs : null, endsAt: now + command.durationMs });
      return `Snoozed for ${spokenDuration(command.durationMs)}.`;
    }
  }
}
