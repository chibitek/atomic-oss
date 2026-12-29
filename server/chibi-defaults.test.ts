import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ATOMIC_AUTO_RUNG, BOT_TIERS, CHIBI_DEFAULTS_VERSION, CHIBI_DEFAULT_CLASS, CHIBI_DEFAULT_RUNG, DEFAULT_LADDERS, DEFAULT_TIER_CLASSES } from "../shared/engine-tiers.ts";
import { isProviderModel, subscriptionProvider } from "../shared/subscription-bots.ts";
import { CHIBI_DEFAULTS_FILE, appliedChibiDefaults, applyChibiDefaults, chibiDefaultSelection, withoutTierEdits } from "./chibi-defaults.ts";
import { generateLadders, ladderForClass, resolveLadder } from "./engine-tiers.ts";

const engine = (instanceId: string, driverKind: string, models: string[], extra: { state?: string; authenticated?: boolean } = {}) => ({
  instanceId, driverKind, snapshot: { state: extra.state ?? "available", authenticated: extra.authenticated ?? true },
  models: { options: models.map((id) => ({ id })) },
});
const allowed = () => undefined;

const dirs: string[] = [];
const dataDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "chibi-defaults-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("Chibi's default", () => {
  it("is the Plata class on Atomic Engine (Auto), then Claude Opus 5 (Erick, 2026-12-15)", () => {
    expect(CHIBI_DEFAULT_CLASS).toBe("Plata");
    expect(CHIBI_DEFAULT_RUNG.modelClass).toBe(CHIBI_DEFAULT_CLASS);
    expect(DEFAULT_TIER_CLASSES.orchestrator).toBe(CHIBI_DEFAULT_CLASS);
    expect(ATOMIC_AUTO_RUNG).toEqual({ engine: "atomic-engine", model: "atomic/auto" });
    expect(CHIBI_DEFAULT_RUNG).toEqual({ engine: "claudeAgent", model: "claude-opus-5", modelClass: "Plata" });
    expect(DEFAULT_LADDERS.orchestrator.slice(0, 2)).toEqual([ATOMIC_AUTO_RUNG, CHIBI_DEFAULT_RUNG]);
    expect(CHIBI_DEFAULTS_VERSION).toBe(3);
  });

  it("puts Atomic Engine (Auto) first on every tier's ladder, hand-written and generated", () => {
    const models = [{ modelClass: "Plata" as const, runs: [{ driverKind: "codex", model: "fixture-gpt" }] }];
    const generated = generateLadders(models, DEFAULT_TIER_CLASSES);
    for (const tier of BOT_TIERS) {
      expect(DEFAULT_LADDERS[tier][0]).toEqual(ATOMIC_AUTO_RUNG);
      expect(generated[tier][0]).toEqual(ATOMIC_AUTO_RUNG);
    }
  });

  it("picks Atomic Engine (Auto) when that engine is ready, allowed and lists it", () => {
    const atomic = engine("atomic-engine", "customAcp", ["atomic/auto", "ollama::qwen3:8b"]);
    const claude = engine("claude-ready", "claudeAgent", ["claude-opus-5"]);
    expect(chibiDefaultSelection([claude, atomic], allowed)).toEqual({ instanceId: "atomic-engine", model: "atomic/auto" });
    expect(chibiDefaultSelection([claude, atomic], (candidate) => candidate.instanceId === "atomic-engine" ? "refused" : undefined))
      .toEqual({ instanceId: "claude-ready", model: "claude-opus-5" });
    expect(chibiDefaultSelection([claude, { ...atomic, snapshot: { state: "unavailable", authenticated: true } }], allowed))
      .toEqual({ instanceId: "claude-ready", model: "claude-opus-5" });
    expect(chibiDefaultSelection([claude, engine("atomic-engine", "customAcp", ["claude-opus-5"])], allowed))
      .toEqual({ instanceId: "claude-ready", model: "claude-opus-5" });
  });

  it("follows Atomic Engine (Auto) on the Orchestrator's generated ladder, ahead of the other Plata models", () => {
    const models = [
      { modelClass: "Plata" as const, runs: [{ driverKind: "claudeAgent", model: "fixture-opus" }, { driverKind: "codex", model: "fixture-gpt" }] },
    ];
    const ladders = generateLadders(models, DEFAULT_TIER_CLASSES);
    expect(ladders.orchestrator.slice(0, 2)).toEqual([ATOMIC_AUTO_RUNG, CHIBI_DEFAULT_RUNG]);
    expect(ladders.orchestrator.slice(2)).toContainEqual({ engine: "claudeAgent", model: "fixture-opus", modelClass: "Plata" });
    expect(ladders.writing).not.toContainEqual(CHIBI_DEFAULT_RUNG);
  });

  it("in the Plata class walks the Orchestrator's own ladder, led by Atomic Engine (Auto)", () => {
    const models = [
      { modelClass: "Mezcal" as const, runs: [{ driverKind: "codex", model: "fixture-top" }] },
      { modelClass: "Plata" as const, runs: [{ driverKind: "claudeAgent", model: "fixture-opus" }, { driverKind: "codex", model: "fixture-gpt" }] },
    ];
    const tierLadder = generateLadders(models, DEFAULT_TIER_CLASSES).orchestrator;
    const ladder = ladderForClass(CHIBI_DEFAULT_CLASS, DEFAULT_TIER_CLASSES.orchestrator, tierLadder, models);
    expect(ladder.slice(0, 2)).toEqual([ATOMIC_AUTO_RUNG, CHIBI_DEFAULT_RUNG]);
    expect(ladder).not.toContainEqual(expect.objectContaining({ model: "fixture-top" }));
  });

  it("stays out of the ladder when a person later moves the Orchestrator to another class", () => {
    const models = [{ modelClass: "Mezcal" as const, runs: [{ driverKind: "codex", model: "fixture-top" }] }];
    const ladders = generateLadders(models, { ...DEFAULT_TIER_CLASSES, orchestrator: "Mezcal" });
    expect(ladders.orchestrator).not.toContainEqual(CHIBI_DEFAULT_RUNG);
  });

  it("picks the ready Claude account that lists the model", () => {
    const engines = [
      engine("atomic-engine", "claudeAgent", ["claude-opus-5"]),
      engine("claude-signed-out", "claudeAgent", ["claude-opus-5"], { authenticated: false }),
      engine("claude-old", "claudeAgent", ["fixture-older"]),
      engine("codex-1", "codex", ["claude-opus-5"]),
      engine("claude-ready", "claudeAgent", ["fixture-older", "claude-opus-5"]),
    ];
    expect(chibiDefaultSelection(engines, allowed)).toEqual({ instanceId: "claude-ready", model: "claude-opus-5" });
    expect(chibiDefaultSelection(engines, (candidate) => candidate.instanceId === "claude-ready" ? "refused by policy" : undefined)).toBeUndefined();
    expect(chibiDefaultSelection([], allowed)).toBeUndefined();
  });
});

describe("an install without Chibi's default model", () => {
  const graded = [
    { modelClass: "Mezcal" as const, runs: [{ driverKind: "codex", model: "fixture-top" }] },
    { modelClass: "Plata" as const, runs: [{ driverKind: "codex", model: "fixture-plata" }] },
    { modelClass: "Reposado" as const, runs: [{ driverKind: "geminiAgent", model: "Fixture-Flash" }] },
    { modelClass: "Añejo" as const, runs: [{ driverKind: "ollama", model: "fixture-local" }] },
  ];

  it("gets the model it has that grades nearest: its class, then the one below, then above, then the lowest", () => {
    const gemini = engine("gemini-1", "geminiAgent", ["fixture-flash"]);
    const codex = engine("codex-1", "codex", ["fixture-top", "fixture-plata"]);
    const topOnly = engine("codex-2", "codex", ["fixture-top"]);
    const local = engine("ollama-1", "ollama", ["fixture-local"]);
    expect(chibiDefaultSelection([local, gemini, codex], allowed, graded)).toEqual({ instanceId: "codex-1", model: "fixture-plata" });
    expect(chibiDefaultSelection([local, gemini, topOnly], allowed, graded)).toEqual({ instanceId: "gemini-1", model: "fixture-flash" });
    expect(chibiDefaultSelection([local, topOnly], allowed, graded)).toEqual({ instanceId: "codex-2", model: "fixture-top" });
    expect(chibiDefaultSelection([local], allowed, graded)).toEqual({ instanceId: "ollama-1", model: "fixture-local" });
  });

  it("still prefers the default model when its account is here", () => {
    const engines = [engine("codex-1", "codex", ["fixture-plata"]), engine("claude-ready", "claudeAgent", ["claude-opus-5"])];
    expect(chibiDefaultSelection(engines, allowed, graded)).toEqual({ instanceId: "claude-ready", model: "claude-opus-5" });
  });

  it("passes over a signed-out or refused account", () => {
    const signedOut = engine("codex-1", "codex", ["fixture-plata"], { authenticated: false });
    const gemini = engine("gemini-1", "geminiAgent", ["fixture-flash"]);
    expect(chibiDefaultSelection([signedOut, gemini], allowed, graded)).toEqual({ instanceId: "gemini-1", model: "fixture-flash" });
    expect(chibiDefaultSelection([signedOut, gemini], (candidate) => candidate.instanceId === "gemini-1" ? "refused" : undefined, graded)).toBeUndefined();
  });
});

describe("withoutTierEdits", () => {
  it("drops one tier's ladder and class and keeps everything else", () => {
    const stored = {
      ladders: { orchestrator: [{ engine: "codex" }], writing: [{ engine: "claudeAgent" }] },
      classes: { orchestrator: "Mezcal", research: "Plata" },
      includeFree: true,
    };
    expect(withoutTierEdits(stored, "orchestrator")).toEqual({
      ladders: { writing: [{ engine: "claudeAgent" }] }, classes: { research: "Plata" }, includeFree: true,
    });
    expect(withoutTierEdits({ ladders: {}, classes: { orchestrator: "Añejo" } }, "orchestrator")).toEqual({ ladders: {} });
  });

  it("is undefined when the tier was never edited", () => {
    expect(withoutTierEdits(undefined, "orchestrator")).toBeUndefined();
    expect(withoutTierEdits({ ladders: { writing: [] }, includeFree: true }, "orchestrator")).toBeUndefined();
  });
});

describe("applyChibiDefaults", () => {
  const setup = (engines = [engine("claude-ready", "claudeAgent", ["claude-opus-5"])]) => {
    const calls: unknown[][] = [];
    const cfg: { engineTiers?: Record<string, unknown> } = { engineTiers: { ladders: { orchestrator: [{ engine: "codex" }] }, classes: { orchestrator: "Añejo" }, includeFree: true } };
    const saved: unknown[] = [];
    const deps = {
      dataDir: dataDir(), cfg, saveConfig: (patch: unknown) => { saved.push(patch); },
      store: {
        builtinChibi: () => ({ id: "chibi-1", tasks: [{ threadId: "t1" }, { threadId: "t2" }] }),
        setEngineTier: (...args: unknown[]) => { calls.push(["setEngineTier", ...args]); },
      },
      engines: async () => engines, refused: allowed, models: () => [],
    };
    return { deps, calls, cfg, saved };
  };

  it("overwrites whatever the install had: tier edits gone, Chibi in Plata on the default model, threads following", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { deps, calls, cfg, saved } = setup();
    expect(await applyChibiDefaults(deps)).toBe(true);
    expect(cfg.engineTiers).toEqual({ ladders: {}, includeFree: true });
    expect(saved).toEqual([{ engineTiers: { ladders: {}, includeFree: true } }]);
    expect(calls).toEqual([
      ["setEngineTier", "chibi-1", { enginePin: false, modelClass: "Plata", modelSelection: { instanceId: "claude-ready", model: "claude-opus-5" },
        followThreads: ["t1", "t2"] }],
    ]);
    expect(JSON.parse(readFileSync(join(deps.dataDir, CHIBI_DEFAULTS_FILE), "utf8")).version).toBe(CHIBI_DEFAULTS_VERSION);
  });

  it("runs once: a later change by a person is left alone", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { deps, calls } = setup();
    await applyChibiDefaults(deps);
    calls.length = 0;
    expect(await applyChibiDefaults(deps)).toBe(false);
    expect(calls).toEqual([]);
    expect(appliedChibiDefaults(deps.dataDir)).toBe(CHIBI_DEFAULTS_VERSION);
  });

  it("still goes to Plata when nothing graded is ready, keeping the model Chibi has", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { deps, calls } = setup([]);
    expect(await applyChibiDefaults(deps)).toBe(true);
    expect(calls[0]).toEqual(["setEngineTier", "chibi-1", { enginePin: false, modelClass: "Plata", followThreads: ["t1", "t2"] }]);
  });

  it("does nothing, and records nothing, on an install with no Chibi yet", async () => {
    const { deps, calls } = setup();
    deps.store.builtinChibi = () => undefined as never;
    expect(await applyChibiDefaults(deps)).toBe(false);
    expect(calls).toEqual([]);
    expect(appliedChibiDefaults(deps.dataDir)).toBe(0);
  });
});

describe("a provider's bot runs only that provider's own models", () => {
  const provider = (id: string) => subscriptionProvider(id)!;

  it("Claude: Anthropic's Claude only, not Claude or anything else from another host", () => {
    expect(isProviderModel(provider("claude"), "claude-opus-5")).toBe(true);
    expect(isProviderModel(provider("claude"), "claude-opus-5-5")).toBe(true);
    expect(isProviderModel(provider("claude"), "ollama::claude-fixture:cloud")).toBe(false);
    expect(isProviderModel(provider("claude"), "ollama::fixture-model")).toBe(false);
    expect(isProviderModel(provider("claude"), "fixturerouter/Fixture-Model")).toBe(false);
  });

  it("every provider refuses a model injected from another host", () => {
    for (const id of ["chatgpt", "gemini", "grok", "kimi", "qwen", "cursor", "meta", "mistral", "minimax", "nous", "zai"]) {
      expect(isProviderModel(provider(id), "ollama::fixture-model"), id).toBe(false);
    }
  });

  it("keeps each provider's own models", () => {
    expect(isProviderModel(provider("chatgpt"), "fixture-gpt")).toBe(true);
    expect(isProviderModel(provider("meta"), "fixture-muse")).toBe(true);
    expect(isProviderModel(provider("minimax"), "Fixture-M2")).toBe(true);
    expect(isProviderModel(provider("gemini"), "gemini-fixture")).toBe(true);
    expect(isProviderModel(provider("nous"), "nous:fixture/model")).toBe(true);
  });
});

describe("a rung naming a provider uses one account unless a person chose Any account", () => {
  const a = { instanceId: "claude-a" };
  const b = { instanceId: "claude-b" };

  it("takes the first account by default (the bot's own is sorted first by the caller)", async () => {
    const { rungAccounts } = await import("../shared/engine-tiers.ts");
    expect(rungAccounts({ engine: "claudeAgent" }, [b, a])).toEqual([b]);
    expect(rungAccounts({ engine: "claudeAgent" }, [a])).toEqual([a]);
    expect(rungAccounts({ engine: "claudeAgent" }, [])).toEqual([]);
  });

  it("passes over an account refused for this turn, and keeps one to report when all are", async () => {
    const { rungAccounts } = await import("../shared/engine-tiers.ts");
    expect(rungAccounts({ engine: "claudeAgent" }, [a, b], (account) => account === a ? "owner" : undefined)).toEqual([b]);
    expect(rungAccounts({ engine: "claudeAgent" }, [a, b], () => "owner")).toEqual([a]);
  });

  it("takes the bot's own account when it can run, whatever order the accounts are in", async () => {
    const { rungAccounts } = await import("../shared/engine-tiers.ts");
    expect(rungAccounts({ engine: "claudeAgent" }, [a, b], undefined, "claude-b")).toEqual([b]);
    // its own account is signed out or refused: the first that can run
    expect(rungAccounts({ engine: "claudeAgent" }, [a, b], (account) => account === b ? "signed-out" : undefined, "claude-b")).toEqual([a]);
  });

  it("a signed-out first account never holds the provider's rung while another account is ready", () => {
    // Erick, 2026-11-14: Chibi's turn skipped every Claude rung and stopped on OpenCode Go,
    // because the first Claude profile on the computer was signed out and Chibi's own was not.
    const account = (instanceId: string, authenticated: boolean) => engine(instanceId, "claudeAgent", ["claude-opus-5"], { authenticated });
    const candidates = [account("claude", false), account("claude-work", true), engine("opencodeGo", "opencodeGo", ["openrouter/anthropic/claude-opus-5.5"])] as unknown as Parameters<typeof resolveLadder>[2]["candidates"];
    const ladder = [{ engine: "claudeAgent", model: "claude-opus-5" }, { engine: "opencodeGo", model: "openrouter/anthropic/claude-opus-5.5" }];
    const stored = { instanceId: "opencodeGo", model: "openrouter/anthropic/claude-opus-5.5" };
    const { choice } = resolveLadder(ladder, stored, { candidates, needsDelegation: false, own: "claude-work" });
    expect(choice?.selection).toEqual({ instanceId: "claude-work", model: "claude-opus-5" });
    // with no bot account named, still the first that is signed in
    expect(resolveLadder(ladder, stored, { candidates, needsDelegation: false }).choice?.selection.instanceId).toBe("claude-work");
  });

  it("uses every account when a person chose Any account, or the rung names one account", async () => {
    const { rungAccounts } = await import("../shared/engine-tiers.ts");
    expect(rungAccounts({ engine: "claudeAgent", anyAccount: true }, [a, b])).toEqual([a, b]);
    expect(rungAccounts({ engine: "claude-b" }, [b])).toEqual([b]);
  });

  it("is stored only when set, and Chibi's default rung never sets it", async () => {
    const { parseLadderEntry } = await import("./engine-tiers.ts");
    expect(parseLadderEntry({ engine: "claudeAgent", anyAccount: true })).toEqual({ engine: "claudeAgent", anyAccount: true });
    expect(parseLadderEntry({ engine: "claudeAgent", anyAccount: "yes" })).toEqual({ engine: "claudeAgent" });
    expect(CHIBI_DEFAULT_RUNG).not.toHaveProperty("anyAccount");
    expect(DEFAULT_LADDERS.orchestrator.some((rung) => rung.anyAccount)).toBe(false);
  });
});
