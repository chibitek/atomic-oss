// The pay-per-use notice (docs/chibitek/engine-tiers.md, "Pay-per-use
// notice"): the one thing the app ever says about engines and billing.
// Atomic moves onto pay-per-use API keys by itself once every subscription
// that could serve a turn is resting; the app says so once per episode, on
// this computer, and offers local models or a pause instead. Everything
// else about engines stays silent.
import { activeLocale, t } from "@/lib/i18n";
import type { PayPerUseEpisode } from "../../shared/engine-tiers";

export const PAY_PER_USE_SHOWN_KEY = "atomic.payPerUse.shown";
/** Episode ids remembered; the server keeps 50 episodes, so this never
 * forgets one it could still replay. */
const SHOWN_LIMIT = 50;
const DAY_MS = 86_400_000;

/** The episode is open and turns are spending on keys right now: not ended,
 * not paused, not on local models. */
export function spendingOnKeys(episode: PayPerUseEpisode, now: number): boolean {
  return episode.endedAt === undefined
    && !(episode.pausedUntil !== undefined && episode.pausedUntil > now)
    && !(episode.localUntil !== undefined && episode.localUntil > now);
}

/** A later frame for a shown episode that takes the notice down: it ended,
 * or the person paused it or chose local models (from here or elsewhere). */
export function closesNotice(episode: PayPerUseEpisode): boolean {
  return episode.endedAt !== undefined || episode.pausedUntil !== undefined || episode.localUntil !== undefined;
}

function readShown(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(PAY_PER_USE_SHOWN_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** Claim the notice for this episode: true the first time this computer sees
 * it, false after (an SSE replay on reconnect, a second window). Storage
 * off means the notice may show again after a reload, never twice live. */
export function claimNotice(id: string): boolean {
  const shown = readShown();
  if (shown.includes(id)) return false;
  try {
    localStorage.setItem(PAY_PER_USE_SHOWN_KEY, JSON.stringify([id, ...shown].slice(0, SHOWN_LIMIT)));
  } catch {
    // Private storage off: the window's own state still shows it once.
  }
  return true;
}

export interface WhenOptions {
  now?: number;
  locale?: string;
  /** IANA zone; the runtime's own when absent. Tests pin it. */
  timeZone?: string;
}

interface FormatWhenOptions extends WhenOptions {
  /** Read after "until" rather than a verb: today is a bare "9:00 AM". */
  bare?: boolean;
}

/** Calendar day number of `at` in the zone, for whole-day differences. */
function dayNumber(at: number, timeZone: string | undefined): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(at);
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value);
  return Math.round(Date.UTC(part("year"), part("month") - 1, part("day")) / DAY_MS);
}

/** When a subscription is back, in the person's local time, read after a
 * verb: "at 9:00 AM" today ("9:00 AM" when bare), "tomorrow at 9:00 AM",
 * "Thursday at 9:00 AM" within a week, else "Oct 12 at 9:00 AM". Calendar
 * days, not 24 hours. */
export function formatWhen(at: number, { now = Date.now(), locale = activeLocale(), timeZone, bare = false }: FormatWhenOptions = {}): string {
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: "numeric", minute: "2-digit" }).format(at);
  const days = dayNumber(at, timeZone) - dayNumber(now, timeZone);
  if (days === 0) return t(bare ? "payPerUse.when.todayBare" : "payPerUse.when.today", { time });
  if (days === 1) return t("payPerUse.when.tomorrow", { time });
  if (days > 1 && days < 7) {
    return t("payPerUse.when.weekday", { day: new Intl.DateTimeFormat(locale, { timeZone, weekday: "long" }).format(at), time });
  }
  return t("payPerUse.when.date", { date: new Intl.DateTimeFormat(locale, { timeZone, month: "short", day: "numeric" }).format(at), time });
}

/** A past moment for Settings: a clock time today, else a short date and
 * time ("Sep 29, 9:00 AM"). */
export function formatStamp(at: number, { now = Date.now(), locale = activeLocale(), timeZone }: WhenOptions = {}): string {
  if (dayNumber(at, timeZone) === dayNumber(now, timeZone)) {
    return new Intl.DateTimeFormat(locale, { timeZone, hour: "numeric", minute: "2-digit" }).format(at);
  }
  return new Intl.DateTimeFormat(locale, { timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at);
}

/** The notice's words: what happened, then when a subscription is back if
 * the server knows. */
export function payPerUseBody(episode: PayPerUseEpisode, options?: WhenOptions): string {
  // The Private Bot's own notice asks first: its keys are used only after a yes.
  const lead = episode.scope !== "personal" ? t("payPerUse.body") : episode.company ? t("payPerUse.personal.companyBody") : t("payPerUse.personal.body");
  if (episode.resumesAt === undefined) return lead;
  const when = formatWhen(episode.resumesAt, options);
  const back = episode.resumesLabel ? t("payPerUse.backNamed", { engine: episode.resumesLabel, when }) : t("payPerUse.back", { when });
  return `${lead} ${back}`;
}

/** The pause button's words: until the known return, or for now. */
export function pauseLabel(episode: PayPerUseEpisode, options?: WhenOptions): string {
  return episode.resumesAt === undefined ? t("payPerUse.pauseForNow") : t("payPerUse.pauseUntil", { when: formatWhen(episode.resumesAt, { ...options, bare: true }) });
}

/** The Private Bot's own episode (shared/personal-bot.ts): its endpoints,
 * and the words that ask before its own pay-per-use key is spent. */
export function payPerUseScope(episode: PayPerUseEpisode): { base: string; title: string; keepGoing: string } {
  return episode.scope === "personal"
    ? { base: "/api/personal-bot/pay-per-use", title: t("payPerUse.personal.title"),
      keepGoing: episode.company ? t("payPerUse.personal.companyKeepGoing") : t("payPerUse.personal.keepGoing") }
    : { base: "/api/engine-tiers/pay-per-use", title: t("payPerUse.title"), keepGoing: t("payPerUse.keepGoing") };
}
