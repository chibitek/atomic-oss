import { useState } from "react";
import { Pause, Play, Plus, Square, Target } from "lucide-react";

import { cn } from "@/lib/cn";
import { goalElapsed, goalProgressLabel, goalRunActions, goalStatusLabel, isTimedRun, type GoalRun } from "@/lib/composer-goal";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";

const ACTION_KEY: Record<string, LocaleKey> = {
  approved: "goalControl.log.approved",
  continued: "goalControl.log.continued",
  switched: "goalControl.log.switched",
  answered: "goalControl.log.answered",
  blocked: "goalControl.log.blocked",
};

const BUTTON = "flex min-h-8 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium";
const QUIET = "border border-hairline/40 text-ink hover:bg-control";

/** Everything a timed run approved or decided for the person, newest first. */
function GoalRunLog({ run }: { run: GoalRun & { godMode: NonNullable<GoalRun["godMode"]> } }) {
  return (
    <details className="border-t border-hairline/30 pt-2 text-[12px] leading-relaxed">
      <summary className="cursor-pointer text-ink-secondary hover:text-ink">{t("goalControl.run.log")}</summary>
      <div className="mt-1.5 max-h-40 space-y-1 overflow-y-auto">
        {run.godMode.log.length === 0 ? <p className="text-ink-secondary">{t("goalControl.run.logEmpty")}</p> : [...run.godMode.log].reverse().map((entry, index) => (
          <p key={`${entry.at}-${index}`} className={cn("break-words", entry.action === "blocked" ? "text-danger" : "text-ink-secondary")}>
            <span className="tabular-nums">{new Date(entry.at).toLocaleTimeString()}</span>{" "}
            <span className="font-medium">{ACTION_KEY[entry.action] ? t(ACTION_KEY[entry.action]!) : entry.action}</span> {entry.detail}
          </p>
        ))}
      </div>
    </details>
  );
}

/** The open goal behind the composer's capsule: what it is, how far along,
 * and the controls. Each button sends the /goal or /godmode command a person
 * could type, and only the ones the goal's state accepts are shown. */
export function ComposerGoalRunPanel({ run, now, busy, botName, onCommand }: {
  run: GoalRun;
  now: number;
  /** The bot is in a turn: the server refuses a resume until it settles. */
  busy: boolean;
  botName: string;
  onCommand: (text: string) => void;
}) {
  const [confirmingStop, setConfirmingStop] = useState(false);
  const working = run.status === "working";
  const timed = isTimedRun(run);
  const actions = goalRunActions(run);
  const timeUp = timed && run.status === "limit-reached";
  // A goal that is not working while the bot is: the bot is answering
  // something else, and the goal can carry on once that reply is in.
  const waitForTurn = busy && Boolean(actions.resume ?? actions.moreTurns);
  return (
    <div data-testid="composer-goal-run" className="flex max-h-[min(34rem,70vh)] flex-col gap-3 overflow-y-auto p-4">
      <div className="flex items-center gap-2">
        <span className="flex min-w-0 flex-1 items-center gap-2 text-[14px] font-medium text-ink">
          <Target size={16} className="shrink-0" aria-hidden="true" />
          {t("goalControl.label")}
        </span>
        <span className={cn("shrink-0 rounded-full border px-2 py-0.5 text-[11.5px] font-semibold",
          working ? "border-accent/50 bg-accent/15 text-accent-text" : "border-warning/40 bg-warning/10 text-ink")}>
          {goalStatusLabel(run)}
        </span>
      </div>
      <p dir="auto" className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-inset px-2.5 py-2 text-[13px] leading-relaxed text-ink">{run.goal}</p>
      {run.detail && <p dir="auto" className="break-words text-[12px] leading-snug text-ink-secondary">{run.detail}</p>}
      <p className="flex flex-wrap gap-x-3 text-[12px] tabular-nums text-ink-secondary">
        {!timeUp && <span>{goalProgressLabel(run, now)}</span>}
        {timed
          ? <span>{t("goalControl.run.attempt", { count: run.godMode.attempts + 1 })}</span>
          : <span>{t("goalControl.run.elapsed", { time: goalElapsed(now - run.startedAt) })}</span>}
      </p>
      {timeUp && <p className="text-[12px] leading-snug text-ink-secondary">{t("goalControl.run.timeUpHint")}</p>}
      {confirmingStop ? (
        <div role="group" aria-label={t("goalControl.run.stopConfirm")} className="flex flex-col gap-2">
          <p className="text-[12.5px] text-ink">{t("goalControl.run.stopConfirm")}</p>
          <div className="flex gap-2">
            <button type="button" autoFocus className={cn(BUTTON, QUIET)} onClick={() => setConfirmingStop(false)}>{t("goalControl.run.stopNo")}</button>
            <button type="button" className={cn(BUTTON, "bg-danger hover:brightness-110")} onClick={() => onCommand(actions.stop)}>
              <Square size={12} aria-hidden="true" /> {t("goalControl.run.stop")}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {actions.pause && (
            <button type="button" className={cn(BUTTON, QUIET)} onClick={() => onCommand(actions.pause!)}>
              <Pause size={13} aria-hidden="true" /> {t("goalControl.run.pause")}
            </button>
          )}
          {actions.resume && (
            <button type="button" disabled={waitForTurn} className={cn(BUTTON, "bg-accent hover:brightness-110")} onClick={() => onCommand(actions.resume!)}>
              <Play size={13} aria-hidden="true" /> {t("goalControl.run.resume")}
            </button>
          )}
          {actions.moreTurns && (
            <button type="button" disabled={waitForTurn} className={cn(BUTTON, "bg-accent hover:brightness-110")} onClick={() => onCommand(actions.moreTurns!.command)}>
              <Plus size={13} aria-hidden="true" /> {t("goalControl.run.moreTurns", { count: actions.moreTurns.count })}
            </button>
          )}
          <button
            type="button"
            className={cn(BUTTON, "border border-danger/40 text-danger hover:bg-danger/10")}
            onClick={() => (actions.confirmStop ? setConfirmingStop(true) : onCommand(actions.stop))}
          >
            <Square size={12} aria-hidden="true" /> {t("goalControl.run.stop")}
          </button>
        </div>
      )}
      {waitForTurn && <p role="status" className="text-[12px] leading-snug text-ink">{t("goalControl.run.busy", { name: botName })}</p>}
      {timed && <GoalRunLog run={run} />}
    </div>
  );
}
