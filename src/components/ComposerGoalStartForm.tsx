import { useId } from "react";
import { Target } from "lucide-react";

import { GOAL_MAX_TURNS, GOAL_RUN_HOURS } from "../../shared/personal-goal";
import { goalFormBlock, goalFormCommand, type GoalForm, type GoalFormContext } from "@/lib/composer-goal";
import { t } from "@/lib/i18n";

const FIELD = "w-full rounded-lg border border-hairline/40 bg-inset px-2.5 py-1.5 text-[13px] text-ink outline-none placeholder:text-ink-secondary/70 focus:border-accent-border disabled:cursor-not-allowed disabled:opacity-55";
const LABEL = "mb-1 block text-[12px] font-medium text-ink";
const HINT = "mt-1 text-[11.5px] leading-snug text-ink-secondary";

/** What the Goal control asks before a goal starts: what it is, how long,
 * how many turns and when it counts as done. A choice the server would refuse
 * is switched off with the reason beside it, never offered and then failed. */
export function ComposerGoalStartForm({ form, context, onChange, onStart, onCancel }: {
  form: GoalForm;
  context: GoalFormContext;
  onChange: (next: GoalForm) => void;
  /** The exact command to send, as a person would type it. */
  onStart: (command: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const timed = form.hours !== null;
  const block = goalFormBlock(form, context);
  const command = goalFormCommand(form, context);
  const submit = () => { if (command) onStart(command); };
  const lengths: ReadonlyArray<number | null> = [null, ...GOAL_RUN_HOURS];
  return (
    <form
      data-testid="composer-goal-start"
      className="flex max-h-[min(34rem,70vh)] flex-col gap-3 overflow-y-auto p-4"
      onSubmit={(event) => { event.preventDefault(); submit(); }}
    >
      <div>
        <div className="flex items-center gap-2 text-[14px] font-medium text-ink">
          <Target size={16} className="shrink-0 text-accent" aria-hidden="true" />
          {t("goalControl.start.title")}
        </div>
        <p className={HINT}>{t("goalControl.start.intro", { name: context.botName })}</p>
      </div>

      <div>
        <label htmlFor={`${id}-goal`} className={LABEL}>{t("goalControl.start.goal")}</label>
        <textarea
          id={`${id}-goal`}
          autoFocus
          required
          rows={3}
          dir="auto"
          className={`${FIELD} resize-none`}
          placeholder={t("goalControl.start.goalPlaceholder")}
          value={form.objective}
          onChange={(event) => onChange({ ...form, objective: event.target.value })}
          onKeyDown={(event) => {
            // Enter adds a line, as in any text box; with Cmd or Ctrl it starts.
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); submit(); }
          }}
        />
      </div>

      {context.inRoom ? <p className={HINT}>{t("goalControl.start.roomNote")}</p> : <fieldset aria-describedby={context.timedAvailable ? undefined : `${id}-length-hint`}>
        <legend className={LABEL}>{t("goalControl.start.length")}</legend>
        <div className="flex flex-wrap gap-0.5 rounded-lg bg-inset p-0.5">
          {lengths.map((hours) => (
            <label key={hours ?? "none"} className="flex-auto">
              <input
                type="radio"
                name={`${id}-length`}
                className="peer sr-only"
                checked={form.hours === hours}
                disabled={hours !== null && !context.timedAvailable}
                onChange={() => onChange({ ...form, hours })}
              />
              <span className="block cursor-pointer whitespace-nowrap rounded-md px-2 py-1 text-center text-[12px] text-ink-secondary hover:text-ink peer-checked:bg-raised peer-checked:text-ink peer-checked:shadow-sm peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-focus peer-disabled:cursor-not-allowed peer-disabled:opacity-45 peer-disabled:hover:text-ink-secondary">
                {hours === null ? t("goalControl.start.noLimit") : t("goalControl.start.hours", { hours })}
              </span>
            </label>
          ))}
        </div>
        {!context.timedAvailable && <p id={`${id}-length-hint`} className={HINT}>{t("goalControl.start.timedNeedsGodMode")}</p>}
        {timed && context.timedAvailable && <p className={HINT}>{t("goalControl.start.timedNote")}</p>}
      </fieldset>}

      <div>
        <label htmlFor={`${id}-turns`} className={LABEL}>{t("goalControl.start.turns")}</label>
        <input
          id={`${id}-turns`}
          type="number"
          inputMode="numeric"
          min={1}
          max={GOAL_MAX_TURNS}
          step={1}
          disabled={timed}
          aria-describedby={`${id}-turns-hint`}
          className={`${FIELD} w-24 tabular-nums`}
          value={timed ? "" : form.turns}
          onChange={(event) => onChange({ ...form, turns: event.target.value })}
        />
        <p id={`${id}-turns-hint`} className={HINT}>
          {timed ? t("goalControl.start.turnsTimed") : t("goalControl.start.turnsHint", { max: GOAL_MAX_TURNS })}
        </p>
      </div>

      <div>
        <label htmlFor={`${id}-done`} className={LABEL}>{t("goalControl.start.done")}</label>
        <input
          id={`${id}-done`}
          type="text"
          dir="auto"
          className={FIELD}
          placeholder={t("goalControl.start.donePlaceholder")}
          value={form.criterion}
          onChange={(event) => onChange({ ...form, criterion: event.target.value })}
        />
      </div>

      {block && <p id={`${id}-block`} role="status" data-testid="composer-goal-block" className="text-[12px] leading-snug text-ink">{block}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="rounded-lg px-3 py-1.5 text-[12.5px] text-ink-secondary hover:bg-control hover:text-ink" onClick={onCancel}>
          {t("goalControl.start.cancel")}
        </button>
        <button
          type="submit"
          disabled={!command}
          aria-describedby={block ? `${id}-block` : undefined}
          className="rounded-lg bg-accent px-3.5 py-1.5 text-[12.5px] font-medium hover:brightness-110"
        >
          {t("goalControl.start.submit")}
        </button>
      </div>
    </form>
  );
}
