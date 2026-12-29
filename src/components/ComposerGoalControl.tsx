import { useEffect, useId, useRef, useState } from "react";
import { Target } from "lucide-react";

import { cn } from "@/lib/cn";
import { goalCapsuleLabel, goalFormFromComposer, goalProgressLabel, goalStatusLabel, type GoalForm, type GoalRun } from "@/lib/composer-goal";
import { t } from "@/lib/i18n";
import { ComposerGoalRunPanel } from "./ComposerGoalRunPanel";
import { ComposerGoalStartForm } from "./ComposerGoalStartForm";
import { COMPOSER_FOLD_LABEL, COMPOSER_FOLD_TRIGGER, COMPOSER_POPOVER_ANCHOR, COMPOSER_POPOVER_PANEL, useComposerPopover } from "./ComposerPopover";

/** The composer's leading control. With no goal it is "Goal" and opens the
 * start form; while a goal is open it is a capsule with the turn or the
 * countdown, and opens the goal with Pause, Resume and Stop. Starting and
 * every button send the /goal or /godmode text a person could type, through
 * `onSend`, so the server sees one kind of message. */
export function ComposerGoalControl({ botName, busy, run, timedAvailable, inRoom, draftText, onDraftText, onSend, openSignal = 0, defaultOpen = false }: {
  botName: string;
  /** The bot is in a turn: a goal cannot start or resume until it settles. */
  busy: boolean;
  /** This conversation's open goal, from its newest goal receipt. */
  run?: GoalRun;
  /** Workspace GOD MODE is on, which a timed run needs. */
  timedAvailable: boolean;
  /** The goal is set in a Channel or Team Room, which has no timed runs. */
  inRoom?: boolean;
  /** What is typed in the composer: it becomes the goal text on open. */
  draftText: string;
  onDraftText: (next: string) => void;
  /** Send a command; `onError` runs when the server refuses it. */
  onSend: (text: string, onError?: () => void) => void;
  /** Counts up each time something else asks for this control to open (the
   * level picker's "set a Goal" link). */
  openSignal?: number;
  defaultOpen?: boolean;
}) {
  const id = useId();
  const popover = useComposerPopover(defaultOpen);
  const { open, setOpen, close } = popover;
  const [form, setForm] = useState<GoalForm>(() => goalFormFromComposer(draftText, timedAvailable));
  // The composer text the form was filled from, and the composer text now.
  const filledFrom = useRef(draftText);
  const draftNow = useRef(draftText);
  draftNow.current = draftText;
  const panelRef = useRef<HTMLDivElement>(null);
  const hasRun = Boolean(run);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!hasRun) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasRun]);
  // A goal that started, ended or was replaced is a different popover.
  const runId = run?.runId;
  const seenRun = useRef(runId);
  useEffect(() => {
    if (seenRun.current === runId) return;
    seenRun.current = runId;
    setOpen(false);
  }, [runId, setOpen]);
  // The start form focuses its goal field; an open goal has no field, so the
  // dialog itself takes focus and a screen reader reads its name.
  useEffect(() => { if (open && hasRun) panelRef.current?.focus(); }, [open, hasRun]);

  const show = () => {
    if (!run) {
      filledFrom.current = draftText;
      setForm(goalFormFromComposer(draftText, timedAvailable));
    }
    setOpen(true);
  };
  const toggle = () => { if (open) close(); else show(); };
  const showLatest = useRef(show);
  showLatest.current = show;
  const seenSignal = useRef(openSignal);
  useEffect(() => {
    if (seenSignal.current === openSignal) return;
    seenSignal.current = openSignal;
    showLatest.current();
  }, [openSignal]);
  const start = (command: string) => {
    // The typed text became the goal, so it leaves the composer with the
    // send, and comes back with the form if the server refuses the start.
    const typed = filledFrom.current;
    const usedDraft = typed.trim() !== "" && draftNow.current === typed;
    if (usedDraft) onDraftText("");
    close(true);
    onSend(command, () => {
      if (usedDraft && draftNow.current === "") onDraftText(typed);
      setOpen(true);
    });
  };

  const working = run?.status === "working";
  const capsule = run ? goalCapsuleLabel(run, now) : undefined;
  const state = run ? `${goalStatusLabel(run)}. ${goalProgressLabel(run, now)}` : undefined;
  return (
    <div ref={popover.anchorRef} className={COMPOSER_POPOVER_ANCHOR} onBlur={popover.onBlur}>
      <button
        ref={popover.triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-popover` : undefined}
        aria-label={run ? t("goalControl.runAria", { state: state! }) : t("goalControl.idleAria")}
        title={run ? state : t("goalControl.idleTitle", { name: botName })}
        data-testid="composer-goal-control"
        data-goal-state={run ? (working ? "working" : "waiting") : "idle"}
        onClick={toggle}
        className={cn(
          "flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full",
          COMPOSER_FOLD_TRIGGER,
          !run && "text-ink-secondary hover:bg-control hover:text-ink",
          !run && open && "bg-control text-ink",
          run && "border font-semibold",
          run && (working ? "border-accent/50 bg-accent/15 text-accent-text" : "border-warning/40 bg-warning/10 text-ink"),
        )}
      >
        <Target size={16} className={cn("shrink-0", !run && "opacity-80", run && !working && "text-warning")} aria-hidden="true" />
        <span data-testid="composer-goal-label" className={cn(COMPOSER_FOLD_LABEL, run && "tabular-nums")}>
          {capsule ?? t("goalControl.label")}
        </span>
      </button>
      {open && (
        <div
          id={`${id}-popover`}
          ref={panelRef}
          role="dialog"
          tabIndex={-1}
          aria-label={run ? t("goalControl.runDialogAria", { state: state! }) : t("goalControl.start.title")}
          className={cn(COMPOSER_POPOVER_PANEL, "w-[22rem] outline-none")}
        >
          {run ? (
            <ComposerGoalRunPanel run={run} now={now} busy={busy} botName={botName} onCommand={(text) => { close(true); onSend(text); }} />
          ) : (
            <ComposerGoalStartForm
              form={form}
              context={{ timedAvailable, inRoom, busy, botName }}
              onChange={setForm}
              onStart={start}
              onCancel={() => close(true)}
            />
          )}
        </div>
      )}
    </div>
  );
}
