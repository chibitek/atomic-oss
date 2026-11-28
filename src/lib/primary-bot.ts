// Primary Bot (Chibi) in the desktop app: the Settings section and the
// one-time intro card. Pure helpers here, so they are tested without React.
import { PRIMARY_BOT_INTRO_KEY, type PrimaryBotSweepRecord } from "../../shared/primary-bot";
import { t } from "@/lib/i18n";

/** "HH:MM" for an <input type="time">, from minutes past midnight. */
export function minutesToTime(minutes: number): string {
  const clamped = Math.min(Math.max(Math.trunc(minutes), 0), 24 * 60 - 1);
  return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
}

/** Minutes past midnight from "HH:MM"; null for anything else. */
export function timeToMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

export function readIntroSeen(): boolean {
  try {
    return localStorage.getItem(PRIMARY_BOT_INTRO_KEY) !== null;
  } catch {
    return false;
  }
}

export function markIntroSeenLocally(): void {
  try {
    localStorage.setItem(PRIMARY_BOT_INTRO_KEY, new Date().toISOString());
  } catch {
    // Storage off: the server flag still keeps it from coming back.
  }
}

/** The intro shows once per install: never after it was dismissed on this
 * computer or recorded by the server, and only to someone who can change
 * the setting it points to, once the welcome flow is behind them. */
export function introDue(input: { seenLocally: boolean; serverSeenAt: number | undefined; canManage: boolean; welcomeDone: boolean }): boolean {
  return input.canManage && input.welcomeDone && !input.seenLocally && input.serverSeenAt === undefined;
}

export function intervalLabel(minutes: number): string {
  if (minutes === 0) return t("primaryBot.interval.off");
  if (minutes < 60) return t("primaryBot.interval.minutes", { count: minutes });
  return minutes === 60 ? t("primaryBot.interval.hour") : t("primaryBot.interval.hours", { count: minutes / 60 });
}

export function costLabel(cost: number | null): string {
  if (cost === null) return t("primaryBot.history.costUnknown");
  if (cost === 0) return t("primaryBot.history.free");
  return cost < 0.01 ? t("primaryBot.history.costUnderCent") : `$${cost.toFixed(2)}`;
}

/** One line per sweep: what it found and what it did. */
export function sweepSummary(record: PrimaryBotSweepRecord): string {
  const found = record.findings === 0 ? t("primaryBot.history.nothing") : t("primaryBot.history.found", { count: record.findings });
  const parts = [found];
  if (record.turn) parts.push(t("primaryBot.history.turn", { handled: record.handled }));
  else if (record.turnSkipped) parts.push(t("primaryBot.history.turnSkipped", { reason: record.turnSkipped }));
  if (record.checkIn) parts.push(t("primaryBot.history.checkIn"));
  else if (record.quiet) parts.push(t("primaryBot.history.quiet"));
  return parts.join(" · ");
}
