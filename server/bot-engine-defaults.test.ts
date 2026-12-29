import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BOT_ENGINE_DEFAULTS_FILE, applyBotEngineDefaults } from "./bot-engine-defaults.ts";
import { localModel, type EngineCandidate } from "./harness-import/engine-policy.ts";

const AUTO = { instanceId: "atomic-engine", model: "atomic/auto" };
const engine = (instanceId: string, driverKind: string, models: string[], state = "available") => ({
  instanceId, driverKind, displayName: instanceId, snapshot: { state, authenticated: true }, models: { default: models[0], options: models.map((id) => ({ id })) },
}) as unknown as EngineCandidate;
const ENGINES = [engine("atomic-engine", "customAcp", ["atomic/auto"]), engine("claude", "claudeAgent", ["claude-sonnet-5"]), engine("qwen", "qwenAgent", ["ollama::qwen3:8b"]), engine("apple", "appleIntelligence", ["apple-on-device"])];

type Bot = Parameters<typeof applyBotEngineDefaults>[0]["store"]["bots"][number];
const bot = (id: string, extra: Partial<Bot> = {}): Bot => ({ id, name: id, title: "", tier: "writing", enginePin: true, modelSelection: { instanceId: "claude", model: "claude-sonnet-5" }, ...extra });

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});
const install = (bots: Bot[], engineTiers?: Record<string, unknown>) => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const dataDir = mkdtempSync(join(tmpdir(), "bot-engine-defaults-"));
  dirs.push(dataDir);
  const cfg: { engineTiers?: Record<string, unknown> } = engineTiers ? { engineTiers } : {};
  const changes = new Map<string, unknown>();
  const threads: Array<[string, string, string]> = [];
  const apply = (id: string, change: { tier?: Bot["tier"]; modelSelection: Bot["modelSelection"] }) => {
    changes.set(id, change);
    Object.assign(bots.find((entry) => entry.id === id)!, { enginePin: undefined, modelClass: undefined, modelSelection: change.modelSelection, ...(change.tier ? { tier: change.tier } : {}) });
  };
  let failAfter = Infinity;
  const run = (engines = ENGINES, refused: (candidate: EngineCandidate) => string | undefined = () => undefined) => applyBotEngineDefaults({
    dataDir, cfg, saveConfig: () => {}, store: { bots, setEngineTier: (id, change) => {
      if (changes.size >= failAfter) throw new Error("disk full");
      apply(id, change);
    }, setThreadEngineClass: (id, threadId, engineClass) => threads.push([id, threadId, engineClass]) }, engines: async () => engines, refused, isLocal: (candidate, model) => localModel(candidate, model) || model === "apple-on-device" });
  return { cfg, changes, threads, run, failAfter: (count: number) => { failAfter = count; }, record: () => JSON.parse(readFileSync(join(dataDir, BOT_ENGINE_DEFAULTS_FILE), "utf8")) };
};

describe("every bot on Atomic Engine (Auto)", () => {
  it("moves pinned and classed bots, and leaves the ones that run on their own account, or on this computer", async () => {
    const { changes, run } = install([
      bot("CIO"), bot("Desk", { enginePin: undefined, modelClass: "Mezcal" }), bot("Chibi", { builtin: "chibi" }), bot("Morpheus", { personal: true }),
      bot("Claude (Work)", { subscription: { provider: "claude", instanceId: "claude" } }),
      bot("Live", { modelSelection: { instanceId: "qwen", model: "ollama::qwen3:8b" } }),
      bot("Phone", { modelSelection: { instanceId: "apple", model: "apple-on-device" } }),
      bot("Unplugged", { modelSelection: { instanceId: "gone", model: "ollama::qwen3:8b" } }),
    ]);
    expect(await run()).toBe(true);
    expect([...changes.keys()]).toEqual(["CIO", "Desk"]);
    expect(changes.get("CIO")).toEqual({ enginePin: false, modelClass: null, modelSelection: AUTO, followThreads: [], keepThreads: [] });
  });

  it("puts a bot named for engineering on the Engineering tier, and keeps a tier a person chose", async () => {
    const { changes, run } = install([bot("Vision Engineering"), bot("Release Engineering", { tier: "routine" }), bot("CFO")]);
    await run();
    expect(changes.get("Vision Engineering")).toMatchObject({ tier: "engineering" });
    expect(changes.get("Release Engineering")).not.toHaveProperty("tier");
    expect(changes.get("CFO")).not.toHaveProperty("tier");
  });

  it("moves threads with their own model or class by the same rule, and records what they were on", async () => {
    const claude = { instanceId: "claude", model: "claude-sonnet-5" };
    const local = { instanceId: "qwen", model: "ollama::qwen3:8b" };
    const picked = (threadId: string, modelSelection = claude) => ({ threadId, modelSelection, modelPicked: true as const });
    const { changes, threads, run, record } = install([
      bot("CIO", { tasks: [picked("cio-picked"), { threadId: "cio-class", modelSelection: claude, modelAuto: true, engineClass: "Mezcal" },
        { threadId: "cio-plain", modelSelection: claude }, picked("cio-local", local), { threadId: "cio-was-local", modelSelection: local }] }),
      bot("Live", { modelSelection: local, tasks: [picked("live-cloud"), { threadId: "live-plain", modelSelection: local }] }),
      bot("Chibi", { builtin: "chibi", tasks: [picked("chibi")] }), bot("Morpheus", { personal: true, tasks: [picked("private")] }),
      bot("Claude (Work)", { subscription: { provider: "claude", instanceId: "claude" }, tasks: [picked("subscription")] }),
    ]);
    await run();
    expect([...changes.keys()]).toEqual(["CIO"]);
    expect(changes.get("CIO")).toMatchObject({ followThreads: ["cio-picked", "cio-class"], keepThreads: ["cio-local", "cio-was-local"] });
    expect(threads).toEqual([["Live", "live-cloud", "tier"]]);
    expect(record().previous.threads).toEqual([{ botId: "CIO", ...picked("cio-picked") },
      { botId: "CIO", threadId: "cio-class", modelSelection: claude, engineClass: "Mezcal" }, { botId: "Live", ...picked("live-cloud") }]);
  });

  it("puts Engineering back on its default class and order, and records what it replaced", async () => {
    const saved = { ladders: { engineering: [{ engine: "codex", model: "gpt-6-astra", modelClass: "Mezcal" }], writing: [{ engine: "kimi" }] }, includeFree: false };
    const { cfg, run, record } = install([bot("CIO")], saved);
    await run();
    expect(cfg.engineTiers).toEqual({ ladders: { writing: [{ engine: "kimi" }] }, includeFree: false });
    expect(record()).toMatchObject({ version: 1, previous: { engineTiers: saved, bots: [{ id: "CIO", enginePin: true, modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } }] } });
  });

  it("runs once, and waits for a start where Atomic Engine is ready and allowed", async () => {
    const { changes, run } = install([bot("CIO")]);
    expect(await run([engine("atomic-engine", "customAcp", ["atomic/auto"], "unavailable")])).toBe(false);
    expect(await run(ENGINES, () => "refused")).toBe(false);
    expect(changes.size).toBe(0);
    expect(await run()).toBe(true);
    changes.clear();
    expect(await run()).toBe(false);
    expect(changes.size).toBe(0);
  });

  it("finishes on the next start when one stops halfway, without touching what changed since", async () => {
    const before = { instanceId: "claude", model: "claude-sonnet-5" };
    const thread = (threadId: string) => ({ threadId, modelSelection: before, modelPicked: true as const });
    const bots = [bot("CIO"), bot("CFO", { tasks: [thread("old"), thread("since")] }), bot("COO")];
    const { changes, run, failAfter, record } = install(bots, { ladders: { engineering: [{ engine: "codex" }] } });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    failAfter(1);
    expect(await run()).toBe(false);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("disk full"));
    expect(record()).not.toHaveProperty("version");
    bots[2].modelSelection = { instanceId: "claude", model: "claude-opus-5" };
    bots[1].tasks![1].modelSelection = { instanceId: "claude", model: "claude-opus-5" };
    changes.clear();
    failAfter(Infinity);
    expect(await run()).toBe(true);
    expect([...changes.keys()]).toEqual(["CFO"]);
    expect(changes.get("CFO")).toMatchObject({ followThreads: ["old"] });
    expect(record()).toMatchObject({ version: 1, previous: { engineTiers: { ladders: { engineering: [{ engine: "codex" }] } } } });
    expect(record().previous.bots.map((entry: Bot) => entry.modelSelection)).toEqual([before, before, before]);
    expect(await run()).toBe(false);
  });
});
