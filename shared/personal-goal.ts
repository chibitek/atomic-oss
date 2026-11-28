/** Operator commands shared by chat and the terminal. Flags precede the objective. */
export type GoalCommand =
  | { action: "start"; objective: string; maxTurns: number; tokenBudget?: number; criteria: string[];
      /** A GOD MODE run of this length (shared/god-mode-run.ts). */
      godModeMs?: number }
  | { action: "status" | "pause" | "resume" | "stop" | "help"; maxTurns?: number; tokenBudget?: number };

export function parseGoalCommand(text: string): GoalCommand | null {
  const godMode = parseGodModeCommand(text);
  if (godMode !== undefined) return godMode;
  const match = /^\/goal(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  let rest = (match[1] ?? "").trim();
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
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1 || (flag[1] === "turns" && number > 1000)) {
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
  if (rest.length > 20_000 || criteria.length > 20 || criteria.some((item) => item.length > 2000)) throw new Error("Goal or completion criteria are too long.");
  return { action: "start", objective: rest, maxTurns: maxTurns ?? 20, tokenBudget, criteria };
}

export const GOAL_HELP = 'Start: /goal [--turns 20] [--tokens N] [--done "criterion"] objective\nControls: /goal status, /goal pause, /goal resume [--turns N] [--tokens N], /goal stop. Resume budgets are total ceilings, not additional allowances. Token limits are checked between turns; a running turn can exceed the limit.';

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
  if (rest.length > 20_000 || criteria.length > 20 || criteria.some((item) => item.length > 2000)) throw new Error("Goal or completion criteria are too long.");
  // Turns are only a loop guard here: the run is bounded by its time.
  return { action: "start", objective: rest, maxTurns: 1000, criteria, godModeMs };
}

export const GOD_MODE_HELP = 'GOD MODE run: /godmode [--hours 2] [--done "criterion"] goal. It works non stop until the goal is done or the time is up, approves every tool, keeps going on pay-per-use keys, and switches engines when one is blocked. It never moves money, deletes data outside the task, deploys to production, force pushes or uses a local Postgres. Stop it with /godmode stop or the Stop button.';
