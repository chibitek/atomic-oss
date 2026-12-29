import { AlarmClock, Timer, X } from "lucide-react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { removeTimer, useTimers } from "@/lib/timers";
import { countdown, type AtomicTimer } from "../../shared/timers";

const SHOWN = 4;

export function TimerRow({ timer, now, onRemove }: { timer: AtomicTimer; now: number; onRemove: (id: string) => void }) {
  const ringing = timer.ringingSince !== null;
  const Icon = timer.kind === "alarm" ? AlarmClock : Timer;
  const name = timer.label || t(timer.kind === "alarm" ? "timers.alarm" : "timers.timer");
  const left = timer.kind === "alarm"
    ? new Date(timer.endsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : countdown(timer.endsAt - now);
  return (
    <li className={cn("flex items-center gap-2.5 rounded-xl border bg-card px-3 py-2 text-[13px] text-ink shadow-lg", ringing ? "border-accent" : "border-hairline/50")}>
      <Icon size={15} aria-hidden className={cn("shrink-0", ringing ? "animate-pulse text-accent" : "text-ink-secondary")} />
      <span className="min-w-0 flex-1 truncate first-letter:uppercase">{name}</span>
      <span className="shrink-0 font-medium tabular-nums">{ringing ? t("timers.ringing") : left}</span>
      {ringing ? (
        <button type="button" onClick={() => onRemove(timer.id)} className="shrink-0 rounded-lg bg-accent px-2.5 py-1 font-medium text-white">{t("timers.stop")}</button>
      ) : (
        <button type="button" onClick={() => onRemove(timer.id)} aria-label={t("timers.cancel", { name })} className="shrink-0 rounded-md p-1 text-ink-secondary hover:bg-control hover:text-ink">
          <X size={14} aria-hidden />
        </button>
      )}
    </li>
  );
}

/** Running timers and alarms, counting down in the corner of every page. */
export function TimerStrip() {
  const { timers, now } = useTimers();
  if (!timers.length) return null;
  return (
    <ul aria-label={t("timers.title")} className="animate-panel-in fixed right-4 top-14 z-50 flex w-[260px] flex-col gap-1.5">
      {timers.slice(0, SHOWN).map((timer) => <TimerRow key={timer.id} timer={timer} now={now} onRemove={(id) => void removeTimer(id)} />)}
      {timers.length > SHOWN && <li className="px-3 text-[12px] text-ink-secondary">{t("timers.more", { count: timers.length - SHOWN })}</li>}
    </ul>
  );
}
