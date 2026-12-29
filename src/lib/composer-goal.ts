// What the composer's Goal control knows, kept apart from how it is drawn:
// which goal is open in a conversation, what its capsule says, which
// commands its buttons send, and what a start form may send. The control
// sends the same /goal and /godmode text a person could type.
import type { GroupGoalRunCardData } from "../../shared/group-goal-run";
import { formatGodModeCountdown } from "../../shared/god-mode-run";
import {
  buildGoalCommand, GOAL_CRITERION_MAX, GOAL_DEFAULT_TURNS, GOAL_MAX_TURNS, GOAL_RUN_HOURS, GOAL_TEXT_MAX,
  goalStartDraftFromText, goalStartProblem, type GoalStartDraft,
} from "../../shared/personal-goal";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import type { Message } from "@/state/store";

export type GoalRun = GroupGoalRunCardData;

/** Statuses a goal can still come back from: the control stays lit for these. */
const OPEN = new Set<GoalRun["status"]>(["working", "paused", "needs-input", "blocked", "limit-reached"]);

/** The thread's newest goal receipt, when that goal is still open. */
export function openGoalRun(messages: readonly Message[]): GoalRun | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const run = messages[i]!.kind === "goal.run" ? messages[i]!.goalRun : undefined;
    if (run) return stillOpen(run);
  }
  return undefined;
}

/** The goal, unless it is over. */
export const stillOpen = (run: GoalRun | undefined): GoalRun | undefined => run && OPEN.has(run.status) ? run : undefined;

/** Gold glow for the composer: on when a goal run is open in this thread,
 * or when Goal mode is armed for the next message in a room. */
export function goalGlow(run: GoalRun | undefined, channelMode: "chat" | "goal"): boolean {
  return Boolean(run) || channelMode === "goal";
}

/** "2d 21h 1m 27s", dropping leading zero units. */
export function goalElapsed(ms: number): string {
  let s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400); s %= 86400;
  const h = Math.floor(s / 3600); s %= 3600;
  const m = Math.floor(s / 60); s %= 60;
  const parts: string[] = [];
  if (d) parts.push(`${d}d`);
  if (d || h) parts.push(`${h}h`);
  if (d || h || m) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(" ");
}

/** A timed run: bounded by its clock, not by turns. */
export function isTimedRun(run: GoalRun): run is GoalRun & { godMode: NonNullable<GoalRun["godMode"]> } {
  return Boolean(run.godMode);
}

/** The turn the goal is on, as the transcript's goal card counts it. */
export function goalTurnNumber(run: GoalRun): number {
  return Math.min(run.turnCount + (run.status === "working" ? 1 : 0), run.maxTurns);
}

const STATUS_KEY: Partial<Record<GoalRun["status"], LocaleKey>> = {
  working: "goalControl.status.working",
  paused: "goalControl.status.paused",
  "needs-input": "goalControl.status.needsInput",
  blocked: "goalControl.status.blocked",
  "limit-reached": "goalControl.status.limitReached",
};

/** The goal's state in a word or two. */
export function goalStatusLabel(run: GoalRun): string {
  if (run.status === "limit-reached" && isTimedRun(run)) return t("goalControl.status.timeUp");
  const key = STATUS_KEY[run.status];
  return key ? t(key) : run.status;
}

/** How far along the goal is: the countdown of a timed run, else its turn. */
export function goalProgressLabel(run: GoalRun, now: number): string {
  return isTimedRun(run)
    ? t("goalControl.run.timeLeft", { time: formatGodModeCountdown(run.godMode.endsAt - now) })
    : t("goalControl.run.turn", { turn: goalTurnNumber(run), max: run.maxTurns });
}

/** What the capsule in the composer says: progress while the goal works,
 * otherwise the reason it is waiting. */
export function goalCapsuleLabel(run: GoalRun, now: number): string {
  if (run.status !== "working") return goalStatusLabel(run);
  return isTimedRun(run) ? formatGodModeCountdown(run.godMode.endsAt - now) : goalProgressLabel(run, now);
}

export interface GoalRunActions {
  /** Park a working goal. A timed run has no pause: its clock keeps going. */
  pause?: string;
  /** Carry on from a pause, a question or a blocker. */
  resume?: string;
  /** At the turn limit: carry on with this many more turns. */
  moreTurns?: { count: number; command: string };
  stop: string;
  /** Ask before stopping. A timed run approves everything on its own, so its
   * Stop takes effect at once. */
  confirmStop: boolean;
}

/** The commands a goal's buttons send, for the state it is in. Only what the
 * server will accept in that state is offered. */
export function goalRunActions(run: GoalRun): GoalRunActions {
  const timed = isTimedRun(run);
  const actions: GoalRunActions = { stop: timed ? "/godmode stop" : "/goal stop", confirmStop: !timed };
  if (run.status === "working") {
    if (!timed) actions.pause = "/goal pause";
  } else if (run.status === "limit-reached") {
    // A resume at the limit is refused unless it raises the total; a timed
    // run whose time is up cannot be resumed at all.
    const total = Math.min(GOAL_MAX_TURNS, run.maxTurns + GOAL_DEFAULT_TURNS);
    if (!timed && total > run.maxTurns) actions.moreTurns = { count: total - run.maxTurns, command: `/goal resume --turns ${total}` };
  } else {
    actions.resume = "/goal resume";
  }
  return actions;
}

/** The start form as the person edits it. `hours` null is "No time limit". */
export interface GoalForm {
  objective: string;
  hours: number | null;
  turns: string;
  criterion: string;
}

/** A fresh form: empty, or carrying what the composer already holds. A timed
 * length is kept only when it is on offer here. */
export function goalFormFromComposer(text: string, timedAvailable: boolean): GoalForm {
  const draft = goalStartDraftFromText(text);
  const offered = (GOAL_RUN_HOURS as readonly number[]).includes(draft?.hours ?? Number.NaN);
  return {
    objective: draft?.objective ?? "",
    hours: timedAvailable && offered ? draft!.hours! : null,
    turns: String(draft?.maxTurns ?? GOAL_DEFAULT_TURNS),
    criterion: draft?.criterion ?? "",
  };
}

export function goalFormDraft(form: GoalForm): GoalStartDraft {
  return {
    objective: form.objective,
    criterion: form.criterion,
    ...(form.hours === null ? { maxTurns: /^\d+$/.test(form.turns.trim()) ? Number(form.turns.trim()) : Number.NaN } : { hours: form.hours }),
  };
}

export interface GoalFormContext {
  /** Workspace GOD MODE is on: the server accepts a timed run only then. */
  timedAvailable: boolean;
  /** Set in a Channel or Team Room, where a goal has no length to choose. */
  inRoom?: boolean;
  /** The bot is in a turn: the server refuses a start until it settles. */
  busy: boolean;
  botName: string;
}

/** Why Start is unavailable, in one line, or null when the form can be sent.
 * An empty goal has no line: the field itself is marked required. */
export function goalFormBlock(form: GoalForm, context: GoalFormContext): string | null {
  if (form.hours !== null && !context.timedAvailable) return t("goalControl.start.timedNeedsGodMode");
  switch (goalStartProblem(goalFormDraft(form))) {
    case "objective-too-long": return t("goalControl.problem.objectiveTooLong", { max: GOAL_TEXT_MAX });
    case "objective-flag": return t("goalControl.problem.objectiveFlag");
    case "criterion-too-long": return t("goalControl.problem.criterionTooLong", { max: GOAL_CRITERION_MAX });
    case "criterion-quotes": return t("goalControl.problem.criterionQuotes");
    case "turns": return t("goalControl.problem.turns", { max: GOAL_MAX_TURNS });
    case "hours": return t("goalControl.start.timedNeedsGodMode");
    case "objective-empty": return null;
    case null: return context.busy ? t("goalControl.problem.busy", { name: context.botName }) : null;
  }
}

/** The command Start sends, or null while the form cannot be sent. */
export function goalFormCommand(form: GoalForm, context: GoalFormContext): string | null {
  if (context.busy || (form.hours !== null && !context.timedAvailable)) return null;
  const draft = goalFormDraft(form);
  return goalStartProblem(draft) ? null : buildGoalCommand(draft);
}
