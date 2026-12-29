import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseGoalCommand } from "../../shared/personal-goal.ts";
import { PersonalGoalRuntime } from "../personal-goal-runtime.ts";
import type { PersonalGoal } from "../personal-goals.ts";
import { ROOM_GOAL_MS, checkRoomGoal, roomGoalCommand, roomGoalRequest, type RoomGoalStart } from "./goals.ts";
import { TeamRoomsHost, type ActiveRoomTurn } from "./host.ts";
import type { RoomTurnOutcome, RoomTurnRun } from "./service.ts";
import { roomPromptSections } from "./turn.ts";

const envelope = (value: object) => `<openmaus-goal>${JSON.stringify(value)}</openmaus-goal>`;
const more = (text: string) => `${text}\n${envelope({ status: "continue", next: "self", instruction: "go on", detail: "half way" })}`;
const finished = (text: string) => `${text}\n${envelope({ status: "completed", detail: "Both parts are written." })}`;
const start = parseGoalCommand("/goal --turns 5 write both parts") as RoomGoalStart;
const share = { tasks: false, memories: false, accounts: false, files: false, paw: false, connections: false, freeBusy: false };

describe("a Goal in a room", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "omb-room-goals-")); });
  afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });

  /** The host with real Goals and a scripted engine. */
  function setup(replies: (string | Promise<string>)[]) {
    const seen: { kind: "goal" | "ask"; active: ActiveRoomTurn | undefined }[] = [];
    let host!: TeamRoomsHost;
    const interrupted = vi.fn();
    const goals = new PersonalGoalRuntime(join(dir, "goals.json"), {
      busy: () => false,
      interrupt: async () => { interrupted(); },
      changed: (goal) => host?.goalChanged(goal),
      run: (goal) => host.goalTurn(goal, async () => {
        seen.push({ kind: "goal", active: host.active.get(goal.threadId) });
        return { ok: true, text: await replies.shift()!, tools: 1 };
      }),
    });
    host = new TeamRoomsHost({
      dataDir: dir, enabled: () => true, localBots: () => [],
      createThread: () => "thread-1", threadExists: () => true, deleteThread: () => {},
      startTurn: async (_bot, threadId) => { seen.push({ kind: "ask", active: host.active.get(threadId) }); host.turnSettled(threadId, true); },
      replySince: () => "answer", notify: () => {}, changed: () => {},
      goals: { get: (threadId) => goals.goals.get(threadId), command: (bot, thread, command) => goals.command(bot, thread, command, { kind: "owner" }) },
    });
    const run = (patch: Partial<RoomTurnRun> = {}, byOwner = true) => (host as unknown as { runTurn(run: RoomTurnRun): Promise<RoomTurnOutcome> }).runTurn({
      localBotId: "bot", text: "the conversation",
      restriction: { roomId: "room", roomTitle: "chieOS", turnId: "t", botDisplayName: "Chibi", share, crossCompany: true, requestedByOwner: byOwner, requestedByName: byOwner ? "Erick" : "Mike", workDir: dir },
      ...patch,
    });
    return { host, goals, seen, run, interrupted };
  }

  it("runs until it is done, answers once, and keeps the room's limits on every turn", async () => {
    const { host, seen, run } = setup([more("Part one."), finished("Part two.")]);
    const outcome = await run({ goal: start });
    expect(outcome).toMatchObject({ ok: true, reply: "Part two.\n\nGoal completed. Both parts are written." });
    expect(seen.map((turn) => turn.active?.share)).toEqual([share, share]);
    expect(seen.every((turn) => turn.active?.goal && turn.active.crossCompany)).toBe(true);
    expect(seen[0]!.active!.text).toBe("the conversation");
    expect(seen[1]!.active!.text).toContain("Part one.");
    expect(seen[1]!.active!.text).not.toContain("openmaus-goal");
    expect(host.active.size).toBe(0);
  });

  it("answers someone else between two of its turns, without the Goal's instructions", async () => {
    let release!: (text: string) => void;
    const { seen, run } = setup([new Promise((resolve) => { release = resolve; }), finished("Done.")]);
    const goal = run({ goal: start });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    const asked = run({}, false);
    release(more("Part one."));
    expect(await asked).toMatchObject({ ok: true, reply: "answer" });
    await goal;
    expect(seen.map((turn) => turn.kind)).toEqual(["goal", "ask", "goal"]);
    expect(seen[1]!.active).toMatchObject({ requestedByOwner: false });
    const sections = [{ id: "personal-goal", label: "Active goal", text: "objective" }];
    expect(roomPromptSections(seen[1]!.active, sections).map((s) => s.id)).toEqual(["team-room"]);
    expect(roomPromptSections(seen[0]!.active, sections).map((s) => s.id)).toEqual(["team-room", "personal-goal"]);
  });

  it("pausing cuts the turn short and answers the room; resuming is a new request", async () => {
    let release!: (text: string) => void;
    const { goals, seen, run, interrupted } = setup([new Promise((resolve) => { release = resolve; }), finished("Done.")]);
    const goal = run({ goal: start });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    await goals.command("bot", "thread-1", { action: "pause" });
    release("");
    expect(await goal).toMatchObject({ ok: true, reply: "Goal paused. Paused by you." });
    expect(interrupted).toHaveBeenCalledOnce();
    await vi.waitFor(async () => expect(await run({ goal: { action: "resume" } })).toMatchObject({ ok: true, reply: "Done.\n\nGoal completed. Both parts are written." }));
  });

  it("pauses itself before the room gives up on the request", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let release!: (text: string) => void;
    const { seen, run } = setup([new Promise((resolve) => { release = resolve; })]);
    const goal = run({ goal: start });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(ROOM_GOAL_MS);
    release(more("Part one."));
    expect((await goal).reply).toBe("Part one.\n\nGoal paused after 90 minutes. Resume it from the Goal button to continue.");
  });

  it("leaves a Goal set in an ordinary chat alone", async () => {
    const { host } = setup([]);
    const turn = vi.fn(async () => ({ ok: true, text: "x", tools: 0 }));
    await host.goalTurn({ threadId: "chat", status: "working" } as PersonalGoal, turn);
    expect(turn).toHaveBeenCalledOnce();
  });

  it("refuses what a room cannot run, and reads as a request to everyone else", () => {
    const working = { status: "working", objective: "write both parts" } as PersonalGoal;
    expect(roomGoalCommand("what is the goal?")).toBeNull();
    expect(() => roomGoalCommand("/goal --turns 0 x")).toThrow();
    expect(() => checkRoomGoal(parseGoalCommand("/godmode --hours 2 x")!, undefined)).toThrow(/Timed/);
    expect(() => checkRoomGoal(start, working)).toThrow(/already has a Goal/);
    expect(() => checkRoomGoal({ action: "pause" }, undefined)).toThrow(/no open Goal/);
    expect(() => checkRoomGoal({ action: "pause" }, working)).not.toThrow();
    expect(roomGoalRequest(start, { display_name: "Chibi · Erick" }, undefined)).toBe("@Chibi · Erick Goal: write both parts");
    expect(roomGoalRequest({ action: "resume" }, { display_name: "Chibi · Erick" }, working)).toBe("@Chibi · Erick Continue the Goal: write both parts");
  });
});
