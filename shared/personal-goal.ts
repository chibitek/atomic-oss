import { GOD_MODE_RUN_MAX_MS, GOD_MODE_RUN_MIN_MS } from "./god-mode-run.ts";

/** Turn limit of a `/goal` that names none, and the most one may ask for. */
export const GOAL_DEFAULT_TURNS = 20;
export const GOAL_MAX_TURNS = 1000;
/** Longest goal text and longest single completion criterion. */
export const GOAL_TEXT_MAX = 20_000;
export const GOAL_CRITERION_MAX = 2000;

/** Operator commands shared by chat and the terminal. Flags precede the objective. */
export type GoalCommand =
  | { action: "start" | "replace"; objective: string; maxTurns: number; tokenBudget?: number; criteria: string[];
      /** A GOD MODE run of this length (shared/god-mode-run.ts). */
      godModeMs?: number }
  | { action: "status" | "pause" | "resume" | "stop" | "help"; maxTurns?: number; tokenBudget?: number };

export function parseGoalCommand(text: string): GoalCommand | null {
  const godMode = parseGodModeCommand(text);
  if (godMode !== undefined) return godMode;
  const match = /^\/goal(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  let rest = (match[1] ?? "").trim();
  const replacing = /^replace(?:\s|$)/i.test(rest);
  if (replacing) rest = rest.slice("replace".length).trim();
  const action = /^(status|pause|resume|stop|help)(?:\s|$)/i.exec(rest);
  if (action) rest = rest.slice(action[0].length).trim();
  let maxTurns: number | undefined;
  let tokenBudget: number | undefined;
  const criteria: string[] = [];
  while (rest.startsWith("--")) {
    const flag = /^--(turns|tokens|done)\s+(?:"([^"\n]+)"|'([^'\n]+)'|(\S+))(?:\s|$)/.exec(rest);
    if (!flag) throw new Error('Use --turns N, --tokens N, or --done "completion criterion" before the objective.');
    const value = flag[2] ?? flag[3] ?? flag[4]!;
    if (flag[1] === "done") criteria.push(value);
    else {
      const number = Number(value);
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1 || (flag[1] === "turns" && number > GOAL_MAX_TURNS)) {
        throw new Error("Budgets must be positive whole numbers; the turn limit cannot exceed 1000.");
      }
      if (flag[1] === "turns") maxTurns = number;
      else tokenBudget = number;
    }
    rest = rest.slice(flag[0].length).trim();
  }
  if (action) {
    if (rest || criteria.length || (action[1]!.toLowerCase() !== "resume" && (maxTurns || tokenBudget))) {
      throw new Error("Only /goal resume accepts --turns and --tokens; other controls take no arguments.");
    }
    return { action: action[1]!.toLowerCase() as "status" | "pause" | "resume" | "stop" | "help", maxTurns, tokenBudget };
  }
  if (!rest) return { action: "help" };
  if (rest.length > GOAL_TEXT_MAX || criteria.length > 20 || criteria.some((item) => item.length > GOAL_CRITERION_MAX)) throw new Error("Goal or completion criteria are too long.");
  return { action: replacing ? "replace" : "start", objective: rest, maxTurns: maxTurns ?? GOAL_DEFAULT_TURNS, tokenBudget, criteria };
}

export const GOAL_HELP = 'Start: /goal [--turns 20] [--tokens N] [--done "criterion"] objective\nReplace the current goal: /goal replace [--turns 20] [--tokens N] [--done "criterion"] objective (cancels the current goal first)\nControls: /goal status, /goal pause, /goal resume [--turns N] [--tokens N], /goal stop. Resume budgets are total ceilings, not additional allowances. Token limits are checked between turns; a running turn can exceed the limit.';

/** `/godmode [--hours N | --minutes N] [--done "criterion"] objective`: a goal
 * that runs non stop under GOD MODE until it is done or the time is up
 * (default two hours). `/godmode stop` and `/godmode status` control it like
 * `/goal`. Undefined when the text is not a /godmode command. */
function parseGodModeCommand(text: string): GoalCommand | null | undefined {
  const match = /^\/god-?mode(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return undefined;
  let rest = (match[1] ?? "").trim();
  const control = /^(status|stop|help)$/i.exec(rest);
  if (control) return { action: control[1]!.toLowerCase() as "status" | "stop" | "help" };
  let godModeMs = 2 * 60 * 60_000;
  const criteria: string[] = [];
  while (rest.startsWith("--")) {
    const flag = /^--(hours|minutes|done)\s+(?:"([^"\n]+)"|'([^'\n]+)'|(\S+))(?:\s|$)/.exec(rest);
    if (!flag) throw new Error('Use --hours N, --minutes N, or --done "completion criterion" before the goal.');
    const value = flag[2] ?? flag[3] ?? flag[4]!;
    if (flag[1] === "done") criteria.push(value);
    else {
      const number = Number(value);
      if (!Number.isFinite(number) || number <= 0) throw new Error("The run length must be a positive number.");
      godModeMs = Math.round(number * (flag[1] === "hours" ? 60 * 60_000 : 60_000));
      if (godModeMs < 5 * 60_000 || godModeMs > 8 * 60 * 60_000) throw new Error("A GOD MODE run lasts between 5 minutes and 8 hours.");
    }
    rest = rest.slice(flag[0].length).trim();
  }
  if (!rest) return { action: "help" };
  if (rest.length > GOAL_TEXT_MAX || criteria.length > 20 || criteria.some((item) => item.length > GOAL_CRITERION_MAX)) throw new Error("Goal or completion criteria are too long.");
  // Turns are only a loop guard here: the run is bounded by its time.
  return { action: "start", objective: rest, maxTurns: GOAL_MAX_TURNS, criteria, godModeMs };
}

export const GOD_MODE_HELP = 'GOD MODE run: /godmode [--hours 2] [--done "criterion"] goal. It works non stop until the goal is done or the time is up, approves every tool, keeps going on pay-per-use keys, and switches engines when one is blocked. It never moves money, deletes data outside the task, deploys to production, force pushes or uses a local Postgres. Stop it with /godmode stop or the Stop button.';

/** What a start control collects: the composer's Goal control builds its
 * command from this, so a click and a typed command are the same message. */
export interface GoalStartDraft {
  objective: string;
  /** A timed run of this many hours (`/godmode`). Leave out for a `/goal`
   * bounded by turns. */
  hours?: number;
  /** Turn limit of a `/goal`. A timed run takes none: its time bounds it. */
  maxTurns?: number;
  /** One completion criterion ("done when"), on one line. */
  criterion?: string;
}

/** Why a draft cannot be sent as a command the parser reads back unchanged. */
export type GoalStartProblem =
  | "objective-empty" | "objective-too-long" | "objective-flag"
  | "criterion-too-long" | "criterion-quotes" | "turns" | "hours";

/** Lengths offered for a timed run, in hours. */
export const GOAL_RUN_HOURS = [1, 2, 4, 8] as const;

const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, " ").trim();

export function goalStartProblem(draft: GoalStartDraft): GoalStartProblem | null {
  const objective = draft.objective.trim();
  if (!objective) return "objective-empty";
  if (objective.length > GOAL_TEXT_MAX) return "objective-too-long";
  // Flags precede the objective, so the parser reads a leading "--" as one more flag.
  if (objective.startsWith("--")) return "objective-flag";
  const criterion = oneLine(draft.criterion ?? "");
  if (criterion.length > GOAL_CRITERION_MAX) return "criterion-too-long";
  // The grammar has no escapes: a criterion is wrapped in the quote it does not contain.
  if (criterion.includes('"') && criterion.includes("'")) return "criterion-quotes";
  if (draft.hours !== undefined) {
    const ms = draft.hours * 3_600_000;
    if (!Number.isFinite(ms) || ms < GOD_MODE_RUN_MIN_MS || ms > GOD_MODE_RUN_MAX_MS) return "hours";
  } else {
    const turns = draft.maxTurns ?? GOAL_DEFAULT_TURNS;
    if (!Number.isSafeInteger(turns) || turns < 1 || turns > GOAL_MAX_TURNS) return "turns";
  }
  return null;
}

/** The command a start sends: `/godmode --hours N [--done "..."] goal` for a
 * timed run, `/goal --turns N [--done "..."] goal` otherwise. parseGoalCommand
 * reads the result back to the same goal, criterion and limit. Throws when
 * goalStartProblem names a problem. */
export function buildGoalCommand(draft: GoalStartDraft): string {
  const problem = goalStartProblem(draft);
  if (problem) throw new Error(`This goal cannot be sent as a command: ${problem}.`);
  const criterion = oneLine(draft.criterion ?? "");
  const done = criterion ? ` --done ${criterion.includes('"') ? `'${criterion}'` : `"${criterion}"`}` : "";
  const objective = draft.objective.trim();
  return draft.hours !== undefined
    ? `/godmode --hours ${draft.hours}${done} ${objective}`
    : `/goal --turns ${draft.maxTurns ?? GOAL_DEFAULT_TURNS}${done} ${objective}`;
}

/** What a start control begins with when the composer already holds text:
 * plain text is the goal, and a typed `/goal` or `/godmode` start is read
 * back into its parts. Null when there is nothing to start from. */
export function goalStartDraftFromText(text: string): GoalStartDraft | null {
  const typed = text.trim();
  if (!typed) return null;
  let command: GoalCommand | null;
  try { command = parseGoalCommand(typed); } catch { return null; }
  if (!command) return { objective: typed };
  if (command.action !== "start" && command.action !== "replace") return null;
  return {
    objective: command.objective,
    ...(command.godModeMs ? { hours: command.godModeMs / 3_600_000 } : { maxTurns: command.maxTurns }),
    ...(command.criteria[0] ? { criterion: command.criteria[0] } : {}),
  };
}
