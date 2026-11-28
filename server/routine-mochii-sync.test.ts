import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AppConfig } from "./config.ts";
import type { NexusToolClient } from "./nexus-memory/client.ts";
import { idempotencyKey, RoutineMochiiSync } from "./routine-mochii-sync.ts";
import type { Routine, RoutineRun } from "./routines.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const enabled = { features: { routineMochiiSync: true }, mcpServers: { mochii: { command: "npx", args: ["mochii-mcp"] } } } as unknown as AppConfig;

function routine(over: Partial<Routine> = {}): Routine {
  return {
    id: "r1", name: "Morning brief", prompt: "Summarize my inbox", target: "bot", botId: "b1", runOn: "maus", enabled: true,
    schedule: { type: "daily", time: "08:00", weekdays: [1, 2, 3, 4, 5] }, durationMinutes: 30,
    nextRunAt: Date.UTC(2026, 9, 28, 12), createdAt: 1, updatedAt: 1, ...over,
  };
}

function run(id: string, finishedAt: number, over: Partial<RoutineRun> = {}): RoutineRun {
  return { id, routineId: "r1", routineName: "Morning brief", target: "bot", botId: "b1", runOn: "maus", scheduledFor: finishedAt, createdAt: finishedAt, status: "completed", manual: false, finishedAt, output: `report ${id}`, ...over };
}

/** A Mochii that honors the private-task contract, or an older one that ignores it. */
function fakeMochii(contract = true) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const byKey = new Map<string, string>();
  const client: NexusToolClient = {
    async call(tool, args) {
      calls.push({ tool, args });
      if (tool !== "create_task") return { data: { id: args.id ?? args.task_id } };
      if (!contract) return { data: { id: "t-legacy", is_private: false } };
      const key = String(args.idempotency_key);
      const replayed = byKey.has(key);
      if (!replayed) byKey.set(key, `t${byKey.size + 1}`);
      return { data: { id: byKey.get(key), is_private: args.is_private === true, idempotency_key: key }, replayed };
    },
    async close() {},
  };
  return { client, calls };
}

function setup(opts: { cfg?: AppConfig; contract?: boolean; routines?: Routine[]; runs?: RoutineRun[]; dir?: string } = {}) {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), "routine-mochii-"));
  dirs.push(dir);
  const mochii = fakeMochii(opts.contract);
  const world = { routines: opts.routines ?? [routine()], runs: opts.runs ?? [] as RoutineRun[], now: Date.UTC(2026, 9, 27) };
  const sync = new RoutineMochiiSync({
    dataDir: dir, config: () => opts.cfg ?? enabled, listRoutines: () => world.routines, listRuns: () => world.runs,
    botName: () => "Atomic Engineering", timeZone: () => "America/New_York", clientFor: () => mochii.client, now: () => world.now, log: () => {},
  });
  return { sync, world, dir, ...mochii };
}

describe("routine Mochii sync", () => {
  it("sends nothing unless the install turns it on", async () => {
    const { sync, calls } = setup({ cfg: { mcpServers: enabled.mcpServers } as AppConfig });
    await sync.pass();
    expect(calls).toEqual([]);
  });

  it("creates a content-free private task first, then fills it in and backfills only recent runs", async () => {
    const runs = Array.from({ length: 8 }, (_, i) => run(`run${i}`, 1_000 + i));
    const { sync, calls } = setup({ runs });
    await sync.pass();
    expect(calls[0]).toEqual({ tool: "create_task", args: { title: "Atomic routine", is_private: true, idempotency_key: idempotencyKey("r1") } });
    expect(JSON.stringify(calls[0])).not.toContain("Morning brief");
    expect(calls[1]!.tool).toBe("update_task");
    expect(calls[1]!.args).toMatchObject({ id: "t1", title: "Routine: Morning brief", status: "pending", due_date: "2026-10-28T12:00:00.000Z" });
    expect(String(calls[1]!.args.description)).toContain("Summarize my inbox");
    const comments = calls.filter((c) => c.tool === "add_comment").map((c) => String(c.args.content));
    expect(comments).toHaveLength(5);
    expect(comments[0]).toContain("report run3");
    expect(comments[4]).toContain("report run7");
  });

  it("only sends what changed on later passes, and survives a restart", async () => {
    const first = setup({ runs: [run("a", 1_000)] });
    await first.sync.pass();
    first.calls.length = 0;
    await first.sync.pass();
    expect(first.calls).toEqual([]);

    const second = setup({ dir: first.dir, runs: [run("a", 1_000), run("b", 2_000, { status: "failed", error: "engine offline" })] });
    second.world.routines = [routine({ enabled: false })];
    await second.sync.pass();
    expect(second.calls.map((c) => c.tool)).toEqual(["update_task", "add_comment"]);
    expect(second.calls[0]!.args).toMatchObject({ title: "Routine: Morning brief (paused)" });
    expect(second.calls[0]!.args.due_date).toBeUndefined();
    expect(second.calls[1]!.args.content).toMatch(/^Run failed .*\n\nengine offline$/);
  });

  it("fails closed against a Mochii without private tasks: removes the stray task, sends no routine content, waits", async () => {
    const { sync, calls, world } = setup({ contract: false, runs: [run("a", 1_000)] });
    await sync.pass();
    expect(calls.map((c) => c.tool)).toEqual(["create_task", "delete_task"]);
    expect(calls[1]!.args).toEqual({ id: "t-legacy" });
    expect(JSON.stringify(calls)).not.toMatch(/Morning brief|Summarize|report a/);
    expect(sync.status()).toMatchObject({ mirrored: 0, blockedReason: expect.stringContaining("private") });
    calls.length = 0;
    world.now += 60 * 60_000;
    await sync.pass();
    expect(calls).toEqual([]);
    world.now += 6 * 60 * 60_000;
    await sync.pass();
    expect(calls[0]!.tool).toBe("create_task");
  });

  it("closes the task when the routine is deleted", async () => {
    const { sync, calls, world } = setup();
    await sync.pass();
    calls.length = 0;
    world.routines = [];
    await sync.pass();
    expect(calls.map((c) => c.tool)).toEqual(["update_task", "add_comment"]);
    expect(calls[0]!.args).toEqual({ id: "t1", status: "cancelled" });
    expect(sync.status().mirrored).toBe(0);
  });
});
