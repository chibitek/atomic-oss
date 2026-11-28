import { activeLocale, t } from "@/lib/i18n";

const DAY_MS = 86_400_000;

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** The short stamp a conversation list shows beside a row, in the runtime's
 * timezone: a clock time today, "Yesterday", a weekday within the last week,
 * then a date (with the year once it is not this year). Calendar days, not
 * 24-hour windows, so 23:50 yesterday still reads "Yesterday" at 00:10. */
export function formatConversationTime(at: number, now: number = Date.now(), locale: string = activeLocale()): string {
  if (!Number.isFinite(at) || at <= 0) return "";
  const date = new Date(at);
  const today = new Date(now);
  const days = Math.round((startOfDay(today) - startOfDay(date)) / DAY_MS);
  if (days <= 0) return date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  if (days === 1) return t("chat.day.yesterday");
  if (days < 7) return date.toLocaleDateString(locale, { weekday: "short" });
  return date.getFullYear() === today.getFullYear()
    ? date.toLocaleDateString(locale, { month: "short", day: "numeric" })
    : date.toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" });
}
