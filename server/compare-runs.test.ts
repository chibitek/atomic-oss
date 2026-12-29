import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { CompareRuns } from "./compare-runs.ts";
import { recoverModelAccess } from "./model-access-recovery.ts";
import { RoomHandoffs } from "./room-handoffs.ts";

it("dispatches a comparison through handoffs, saves fallback and partial failure, and retries one private task", async () => {
  const dir = mkdtempSync(join(tmpdir(), "atomic-compare-"));
  try {
    let offline = true;
    const keys: unknown[] = [];
    const runs = new CompareRuns(join(dir, "runs.json"), () => ({ close: async () => {}, call: async (tool, args) => {
      if (tool === "create_task") {
        keys.push(args.idempotency_key);
        if (offline) throw new Error("offline");
        return { data: { id: "task", is_private: true, idempotency_key: args.idempotency_key }, replayed: true };
      }
      return {};
    } }));
    const requested = { instanceId: "engine-a", model: "model-a" };
    const fallback = { instanceId: "engine-b", model: "model-b" };
    const recovery = recoverModelAccess(requested, fallback, {
      ladder: [{ engine: "engine-b" }], modelClass: "Añejo", mayDrop: true, classOf: () => "Añejo",
      context: { candidates: [{ instanceId: "engine-b", driverKind: "claudeAgent", displayName: "Sample model",
        snapshot: { state: "available", authenticated: true }, capabilities: { agentsMcp: true },
        models: { default: "model-b", options: [] } }], needsDelegation: true },
    }, selection => selection.instanceId === requested.instanceId ? "unavailable" : undefined);
    expect(recovery?.selection).toEqual(fallback);
    const run = runs.begin("chief", "thread", "compare-1", "Review <script>unsafe</script>", dir,
      ["first", "second"].map(botId => ({ botId, requested })));
    const engine = new RoomHandoffs(join(dir, "handoffs.json"), {
      validate: () => undefined, busy: () => false, changed: () => {},
      run: async node => {
        runs.dispatched(node.id, recovery!.selection);
        return node.botId === "first" ? { ok: true, text: "First result <script>alert(1)</script>" } : { ok: false, text: "Provider disconnected" };
      }, report: child => runs.settled(child.id, child.status, child.result),
    });
    for (const entry of run.entries) {
      const { node } = engine.enqueue({ botId: "chief", threadId: "thread" }, "turn", undefined,
        { botId: entry.botId, threadId: entry.botId }, entry.botId, run.prompt);
      runs.attach(run, entry.botId, node.id);
    }
    engine.tick(); await new Promise(resolve => setTimeout(resolve, 20)); engine.tick();
    expect(run.entries.map(e => e.status)).toEqual(["completed", "failed"]);
    expect(run.entries[0]?.actual).toEqual(fallback);
    expect(readFileSync(run.entries[1]!.outputPath, "utf8")).toBe("Provider disconnected");
    let html = readFileSync(join(run.folder, "index.html"), "utf8");
    expect(html).toContain("Fallback used");
    expect(html).toContain("Same actual model as another result");
    expect(html).not.toContain("<script>");
    await runs.sync(); expect(run.taskLogging).toBe("Task logging pending");
    offline = false; await runs.sync(); await runs.sync();
    expect(keys).toHaveLength(2); expect(keys[0]).toBe(keys[1]);
    expect(run.taskLogging).toBe("Logged");
    expect(runs.begin("chief", "thread", "compare-1", run.prompt, dir, ["first", "second"].map(botId => ({ botId, requested })))).toBe(run);
    expect(() => runs.begin("chief", "thread", "compare-1", "different", dir, ["first", "second"].map(botId => ({ botId, requested })))).toThrow("different prompt");
    html = readFileSync(join(run.folder, "index.html"), "utf8"); expect(html).toContain("Logged");
    const restored = new CompareRuns(join(dir, "runs.json"), () => null);
    expect(restored.begin("chief", "thread", "compare-1", run.prompt, dir, ["first", "second"].map(botId => ({ botId, requested }))).taskId).toBe("task");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("withholds full output on revoked access and resumes task update after restart without another create", async () => {
  const dir = mkdtempSync(join(tmpdir(), "atomic-compare-retry-"));
  try {
    const calls: string[] = [];
    let rejectUpdate = true;
    const client = () => ({ close: async () => {}, call: async (tool: string, args: Record<string, unknown>) => {
      calls.push(tool);
      if (tool === "create_task") return { data: { id: "private-task", is_private: true, idempotency_key: args.idempotency_key }, replayed: false };
      if (rejectUpdate) throw new Error("Connection lost after create");
      return {};
    } });
    const file = join(dir, "runs.json");
    let runs = new CompareRuns(file, client);
    const targets = ["first", "second"].map(botId => ({ botId, requested: { instanceId: "sample", model: "sample" } }));
    const run = runs.begin("owner", "thread", "retry", "Review", dir, targets);
    runs.attach(run, "first", "request");
    runs.output("request", "Response that is no longer authorized");
    runs.settled("request", "failed", "Result withheld", true);
    runs.attach(run, "second", undefined, "Could not dispatch");
    expect(readFileSync(run.entries[0]!.outputPath, "utf8")).toBe("Result withheld");
    await runs.sync();
    expect(run.taskLogging).toBe("Task logging pending");
    rejectUpdate = false;
    runs = new CompareRuns(file, client);
    await runs.sync(); await runs.sync();
    expect(calls).toEqual(["create_task", "update_task", "update_task"]);
    expect(runs.begin("owner", "thread", "retry", "Review", dir, targets).taskLogging).toBe("Logged");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("does not send comparison details when private-task support is missing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "atomic-compare-private-"));
  try {
    const calls: string[] = [];
    const runs = new CompareRuns(join(dir, "runs.json"), () => ({ close: async () => {}, call: async tool => {
      calls.push(tool); return { data: { id: "unsupported-task", is_private: false } };
    } }));
    const run = runs.begin("owner", "thread", "private", "Sensitive prompt", dir,
      ["first", "second"].map(botId => ({ botId, requested: { instanceId: "sample", model: "sample" } })));
    for (const entry of run.entries) runs.attach(run, entry.botId, undefined, "Dispatch unavailable");
    await runs.sync();
    expect(calls).toEqual(["create_task", "delete_task"]);
    expect(run.taskLogging).toBe("Task logging pending");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
