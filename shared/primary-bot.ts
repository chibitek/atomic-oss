// Primary Bot (docs/chibitek/grokbot-fidelity.md, "Primary Bot"). In Atomic
// the Primary Bot is always Chibi, the Chief of Staff: there is no chooser
// and no second one. Chibi works proactively through a "sweep": a free,
// deterministic pre-check over Atomic's own state, and a cheap turn only when
// that pre-check finds something to unblock. Chibi checks in with the person
// only when it needs them. These are the shapes the server and the desktop
// client share.

import { CHIEF_OF_STAFF_BUILTIN } from "./chief-of-staff.ts";

/** The Primary Bot is the built-in Chibi, on every install, for branding. It
 * is set here and nowhere else, the same way shared/chief-of-staff.ts locks
 * Chibi's name and look: no setting, request, import or bot tool chooses
 * another one. A bot someone used as their go-to can move INTO Chibi
 * (server/move-into-chibi.ts); its name and look are not kept. */
export const PRIMARY_BOT_BUILTIN = CHIEF_OF_STAFF_BUILTIN;
export const PRIMARY_BOT_LOCKED = "Chibi is Atomic's Primary Bot. No other bot can take that role; move a bot into Chibi instead.";

/** Whether this bot is the Primary Bot. */
export function isPrimaryBot(bot: { builtin?: string }): boolean {
  return bot.builtin === PRIMARY_BOT_BUILTIN;
}

/** Request fields that would name a Primary Bot. Any of them, on any route,
 * is refused with PRIMARY_BOT_LOCKED rather than silently ignored. */
const PRIMARY_BOT_FIELDS = ["primaryBot", "primaryBotId", "isPrimaryBot", "mainAgent", "mainAgentId", "primary"] as const;

/** The first field in a request body that tries to choose a Primary Bot, or undefined. */
export function primaryBotChoiceField(body: Record<string, unknown>): string | undefined {
  return PRIMARY_BOT_FIELDS.find((field) => Object.hasOwn(body, field));
}

/** How often the sweep runs while Atomic is open; 0 is off (no automatic
 * sweeps, including at start and on wake). */
export const PRIMARY_BOT_INTERVALS = [15, 30, 60, 120, 0] as const;
export type PrimaryBotInterval = (typeof PRIMARY_BOT_INTERVALS)[number];

export function isPrimaryBotInterval(value: unknown): value is PrimaryBotInterval {
  return typeof value === "number" && (PRIMARY_BOT_INTERVALS as readonly number[]).includes(value);
}

/** Minutes past local midnight, 0 to 1439. */
export type MinuteOfDay = number;

export interface PrimaryBotQuietHours {
  enabled: boolean;
  /** Check-ins stop at this local time... */
  start: MinuteOfDay;
  /** ...and resume at this one. Start after end spans midnight. */
  end: MinuteOfDay;
}

export interface PrimaryBotSettings {
  enabled: boolean;
  intervalMinutes: PrimaryBotInterval;
  quietHours: PrimaryBotQuietHours;
  /** A thread waiting on the person, or an unread report, counts once it is
   * this old. Not shown in Settings; the default suits people. */
  waitingMinutes: number;
}

export const DEFAULT_PRIMARY_BOT_SETTINGS: Readonly<PrimaryBotSettings> = {
  enabled: true,
  intervalMinutes: 30,
  quietHours: { enabled: true, start: 22 * 60, end: 7 * 60 },
  waitingMinutes: 30,
};

export const MAX_WAITING_MINUTES = 24 * 60;

/** What started a sweep. */
export type PrimaryBotSweepReason = "schedule" | "start" | "wake" | "manual";

/** One sweep, as Settings lists it. */
export interface PrimaryBotSweepRecord {
  id: string;
  at: number;
  reason: PrimaryBotSweepReason;
  /** What the free pre-check found. */
  findings: number;
  /** Whether Chibi got a turn (only when something was left to unblock). */
  turn: boolean;
  /** Why a needed turn did not run: no free engine, Chibi busy, an error. */
  turnSkipped?: string;
  /** What that turn cost, as the usage ledger booked it; 0 without a turn,
   * null when the engine reported no price. */
  costUsd: number | null;
  /** Items Chibi handled on its own. */
  handled: number;
  /** Whether a check-in went to the person. */
  checkIn: boolean;
  /** A check-in was due but quiet hours held it back. */
  quiet?: boolean;
  durationMs: number;
}

export interface PrimaryBotView {
  settings: PrimaryBotSettings;
  /** Newest first. */
  history: PrimaryBotSweepRecord[];
  running: boolean;
  /** When the intro card was dismissed on any device; absent until then. */
  introSeenAt?: number;
  /** The id of Chibi, the Primary Bot, when it exists. */
  botId?: string;
}

/** The one-time intro, shown after the update that introduced Primary Bot. */
export const PRIMARY_BOT_INTRO_KEY = "atomic.primaryBot.introSeen";

/** Structured check-in; text remains available to older clients. */
export interface CheckInData {
  headline: string;
  items: Array<{ id: string; sentence: string; resultId?: string; target?: { botId: string; threadId: string; title: string } }>;
}
