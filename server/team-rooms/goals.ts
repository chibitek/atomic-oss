// A Goal in a Channel or Team Room. The owner sets it on their own Chibi from
// the room's message box; the room sees one request and, when the Goal ends or
// pauses, one answer. Its turns run one at a time like any request to that
// Chibi here, under the same sharing rules, and other people's requests are
// answered between them (server/team-rooms/host.ts).
import { parseGoalCommand, type GoalCommand } from "../../shared/personal-goal.ts";
import { parseGroupGoalDecision } from "../group-goal-run.ts";
import type { PersonalGoal } from "../personal-goals.ts";
import { RoomsApiError } from "./backend.ts";
import { localBinding } from "./channel.ts";
import type { BotRow, RoomRow, TeamRoomsDeps } from "./types.ts";

/** The room gives up on a request two hours after it was claimed, so a Goal
 * pauses and answers well before that. */
export const ROOM_GOAL_MS = 90 * 60_000;

/** A command that starts turns, and so becomes a request in the room. */
export type RoomGoalStart = Extract<GoalCommand, { action: "start" | "replace" }> | { action: "resume"; maxTurns?: number; tokenBudget?: number };

/** What the host needs from this computer's Goals. */
export interface RoomGoalRuntime {
  get: (threadId: string) => PersonalGoal | undefined;
  command: (botId: string, threadId: string, command: GoalCommand) => Promise<string>;
}

const refuse = (message: string): never => { throw new RoomsApiError(400, "bad_request", message); };
export const goalOpen = (goal: PersonalGoal | undefined): goal is PersonalGoal => Boolean(goal && goal.status !== "completed" && goal.status !== "stopped");

/** The goal command in a room message, or null for an ordinary message. */
export function roomGoalCommand(text: string): GoalCommand | null {
  try { return parseGoalCommand(text); }
  catch (error) { return refuse(error instanceof Error ? error.message : "That Goal could not be read."); }
}

/** Refuse what a room cannot run, before anything is posted. */
export function checkRoomGoal(command: GoalCommand, goal: PersonalGoal | undefined): void {
  if (command.action === "status" || command.action === "help") refuse("Use the Goal button beside the message box to set a Goal and see how it is going.");
  if ("godModeMs" in command && command.godModeMs) refuse("Timed GOD MODE runs are not available in Channels. Set a Goal without a length here, or start the run in a chat with your Chibi.");
  if (command.action === "start" && goalOpen(goal)) refuse("Your Chibi already has a Goal here. Stop it before setting a new one.");
  if ((command.action === "pause" || command.action === "stop" || command.action === "resume") && !goalOpen(goal)) refuse("There is no open Goal here.");
}

/** What everyone in the room reads when the owner sets or resumes a Goal. */
export function roomGoalRequest(command: RoomGoalStart, bot: Pick<BotRow, "display_name">, goal: PersonalGoal | undefined): string {
  if (command.action === "resume") return `@${bot.display_name} Continue the Goal: ${goal?.objective ?? ""}`.trim();
  return [`@${bot.display_name} Goal: ${command.objective}`, ...command.criteria.map((criterion) => `Done when: ${criterion}`)].join("\n");
}

/** A goal command typed or sent from the room's message box. Pause and stop
 * act on this computer at once; the open request then answers the room.
 * Starting or resuming returns the request to post. Null: not a command. */
export async function prepareRoomGoal(deps: TeamRoomsDeps, state: { room: RoomRow; bots: BotRow[] }, me: string, text: string): Promise<{ body: string; mentions: string[]; start: RoomGoalStart } | "done" | null> {
  const command = roomGoalCommand(text);
  if (!command) return null;
  const own = state.bots.map((bot) => ({ bot, ...localBinding(deps, state.room, bot, me) })).find((entry) => entry.localThreadId);
  if (!own || !deps.goals) return refuse("Goals here run on your own Chibi on this computer. Add it to the room first.");
  const goal = deps.goals.get(own.localThreadId!);
  checkRoomGoal(command, goal);
  if (command.action === "pause" || command.action === "stop") {
    await deps.goals.command(own.localBotId!, own.localThreadId!, command);
    return "done";
  }
  const start = command as RoomGoalStart;
  return { body: roomGoalRequest(start, own.bot, goal), mentions: [own.bot.id], start };
}

const PROGRESS_CHARS = 20_000;

/** One Goal turn's text. Every room turn starts a fresh session, so the Goal
 * carries its own earlier work along. */
export function roomGoalTurnText(request: string, progress: readonly string[]): string {
  if (!progress.length) return request;
  return [request, "", "Your work on this Goal so far (oldest first):", progress.join("\n\n").slice(-PROGRESS_CHARS), "", "Continue the Goal."].join("\n");
}

export const visibleGoalText = (text: string) => parseGroupGoalDecision(text).visibleText.trim();

const ENDED: Partial<Record<PersonalGoal["status"], string>> = {
  completed: "Goal completed.", paused: "Goal paused.", stopped: "Goal stopped.", failed: "Goal failed.",
  "needs-input": "The Goal needs an answer.", blocked: "The Goal is blocked.", "limit-reached": "The Goal reached its limit.",
};

/** The one answer the room gets for a Goal. */
export function roomGoalAnswer(goal: PersonalGoal, lastText: string, timeUp: boolean): string {
  const status = timeUp ? "Goal paused after 90 minutes. Resume it from the Goal button to continue." : `${ENDED[goal.status] ?? ""} ${goal.detail}`.trim();
  return [lastText, status].filter(Boolean).join("\n\n");
}
