import { describe, expect, it } from "vitest";

import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import {
  DEFAULT_LADDERS, EngineSnapshotCache, MAX_LADDER_LENGTH, botTier, canDriveComputer, checkedLadder, classLadder, deriveTier, engineTierClasses, engineTierLadders,
  generateLadders, localOptions, needsWorkspaceFiles, rebalanceRow, hostingProvider, inferHostingProviderFromError, resolveFailover, resolveLadder, withLadder, withTierClass, type ClassedModel, type FailoverRequest,
} from "./engine-tiers.ts";
import { engineTiersView } from "./engine-tiers-view.ts";
import { computerStopNames } from "./computer-stop-names.ts";
import { ATOMIC_AUTO_RUNG, CHIBI_DEFAULT_RUNG, DEFAULT_TIER_CLASSES, type BotTier, type LadderEntry, type ModelClass } from "../shared/engine-tiers.ts";

const engine = (instanceId: string, driverKind: string, extra: Partial<EngineCandidate> = {}): EngineCandidate => ({
  instanceId,
  driverKind,
  displayName: instanceId,
  snapshot: { state: "available", authenticated: true },
  models: { default: `${instanceId}-default`, options: [{ id: `${instanceId}-default`, label: "default" }, { id: `${instanceId}-mini`, label: "mini" }] },
  capabilities: { agentsMcp: true },
  ...extra,
});

const ATOMIC = engine("atomic-engine", "customAcp");
const CLAUDE = engine("claude", "claudeAgent");
const CODEX = engine("codex", "codex");
const GROK = engine("grok", "grokAgent");
const KIMI = engine("kimi", "kimiAgent");
const GEMINI = engine("antigravity", "antigravityAgent");
const GATEWAY = engine("openaiCompat", "openai-compat");
const OLLAMA = engine("ollamaCloud", "ollamaCloud");
const stored = { instanceId: "claude", model: "claude-default" };

describe("tier derivation", () => {
  it("reads five tiers from the name, title and instructions", () => {
    const bot = (name: string, title = "", soul = "") => ({ name, title, soul });
    expect(deriveTier({ ...bot("Chief of Staff"), chiefOfStaff: true })).toBe("orchestrator");
    expect(deriveTier({ ...bot("Anything"), builtin: "chibi" })).toBe("orchestrator");
    expect(deriveTier(bot("Engineering"))).toBe("engineering");
    expect(deriveTier(bot("Superdoer", "", "Open a pull request for each fix."))).toBe("engineering");
    expect(deriveTier(bot("Ctrl+Alt+PR Research"))).toBe("research");
    expect(deriveTier(bot("T3 Board"))).toBe("routine");
    expect(deriveTier(bot("Drive Upload Helper"))).toBe("routine");
    expect(deriveTier(bot("Uptime", "Health check watcher"))).toBe("routine");
    // A reminder in the instructions does not make an assistant a routine job.
    expect(deriveTier(bot("Executive Assistant", "", "Send reminders before meetings."))).toBe("writing");
    expect(deriveTier(bot("CFO"))).toBe("writing");
  });

  it("keeps a stored tier, and Chibi is always the orchestrator", () => {
    expect(botTier({ name: "Engineering", title: "", tier: "research" })).toBe("research");
    expect(botTier({ name: "Engineering", title: "", tier: "bogus" })).toBe("engineering");
    expect(botTier({ name: "Chibi", title: "", tier: "writing", builtin: "chibi" })).toBe("orchestrator");
  });
});

describe("ladder config", () => {
  it("fills every tier from the defaults and keeps a person's edits", () => {
    const ladders = engineTierLadders({ ladders: { research: [{ engine: "kimiAgent" }, { engine: "nope!" }, { engine: "kimiAgent" }], writing: "bad" } });
    expect(ladders.research).toEqual([ATOMIC_AUTO_RUNG, { engine: "kimiAgent" }]);
    expect(ladders.writing).toEqual(DEFAULT_LADDERS.writing);
    expect(engineTierLadders(undefined).orchestrator).toEqual(DEFAULT_LADDERS.orchestrator);
    // A rung stored with step 3's level reads as its class.
    expect(engineTierLadders({ ladders: { routine: [{ engine: "qwenAgent", model: "qwen3", level: "L4", extra: 1 }] } }).routine)
      .toEqual([ATOMIC_AUTO_RUNG, { engine: "qwenAgent", model: "qwen3", modelClass: "Añejo" }]);
    expect(engineTierLadders({ ladders: { routine: [{ engine: "qwenAgent", modelClass: "Reposado" }] } }).routine)
      .toEqual([ATOMIC_AUTO_RUNG, { engine: "qwenAgent", modelClass: "Reposado" }]);
  });

  it("reads each tier's class, with a person's changes and older L1-L4 values", () => {
    expect(engineTierClasses(undefined)).toEqual({ orchestrator: "Plata", engineering: "Plata", research: "Añejo", writing: "Plata", routine: "Añejo" });
    expect(engineTierClasses({ classes: { research: "Mezcal", routine: "L4", writing: "Gold" } }))
      .toMatchObject({ research: "Mezcal", routine: "Añejo", writing: "Plata" });
    const changed = withTierClass({ ladders: { research: [{ engine: "kimiAgent" }] } }, "routine", "Mezcal");
    expect(changed).toEqual({ ladders: { research: [{ engine: "kimiAgent" }] }, classes: { routine: "Mezcal" } });
    expect(withTierClass(changed, "routine", null)).toEqual({ ladders: { research: [{ engine: "kimiAgent" }] } });
    expect(withTierClass(undefined, "research", DEFAULT_TIER_CLASSES.research)).toEqual({ ladders: {} });
    // Editing a ladder keeps the classes.
    expect(withLadder(changed, "research", null)).toEqual({ ladders: {}, classes: { routine: "Mezcal" } });
  });

  it("stores only tiers that differ from their default, and null resets", () => {
    const edited = withLadder(undefined, "research", [{ engine: "kimiAgent" }]);
    expect(edited).toEqual({ ladders: { research: [ATOMIC_AUTO_RUNG, { engine: "kimiAgent" }] } });
    expect(withLadder(edited, "research", null)).toEqual({ ladders: {} });
    expect(withLadder(edited, "writing", [...DEFAULT_LADDERS.writing])).toEqual(edited);
  });

  it("refuses an invalid or repeated rung in a person's edit", () => {
    expect(checkedLadder([{ engine: "codex" }, { engine: "codex" }]).ok).toBe(false);
    expect(checkedLadder([{ engine: "" }]).ok).toBe(false);
    expect(checkedLadder("codex").ok).toBe(false);
    expect(checkedLadder([{ engine: "codex", model: "gpt" }, { engine: "codex" }])).toEqual({ ok: true, ladder: [{ engine: "codex", model: "gpt" }, { engine: "codex" }] });
  });

  it("ships driver kinds only in the default ladders: no per-install instance ids", () => {
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
    for (const ladder of Object.values(DEFAULT_LADDERS)) {
      expect(ladder.length).toBeGreaterThan(0);
      for (const rung of ladder) expect(rung.engine).not.toMatch(uuid);
    }
  });
});

describe("ladder resolution", () => {
  const context = (candidates: EngineCandidate[], extra = {}) => ({ candidates, needsDelegation: false, ...extra });
  const engineering: LadderEntry[] = [{ engine: "claudeAgent" }, { engine: "codex" }, { engine: "kimiAgent" }];

  it("takes the first ready engine and skips unavailable and signed-out ones", () => {
    const signedOut = engine("grok", "grokAgent", { snapshot: { state: "available", authenticated: false } });
    const missing = engine("antigravity", "antigravityAgent", { snapshot: { state: "unavailable", reason: "not installed" } });
    const result = resolveLadder([{ engine: "grokAgent" }, { engine: "antigravityAgent" }, { engine: "kimiAgent" }], stored, context([CLAUDE, signedOut, missing, KIMI]));
    expect(result.choice?.selection).toEqual({ instanceId: "kimi", model: "kimi-default" });
    expect(result.skipped.map((skip) => skip.reason)).toEqual(["signed-out", "unavailable"]);
  });

  it("skips a pinned -high Gemini rung the account is not offered and lands on the effort it is", () => {
    // Antigravity's catalog once a session has listed what this Google account is offered
    const offered = engine("antigravity", "antigravityAgent", {
      models: { default: "gemini-3.8-flash-medium", options: [{ id: "gemini-3.8-flash-medium", label: "Medium" }, { id: "gemini-3.8-flash-low", label: "Low" }] },
    });
    const ladder: LadderEntry[] = [
      { engine: "antigravityAgent", model: "gemini-3.8-flash-high" },
      { engine: "antigravityAgent", model: "gemini-3.8-flash-medium" },
      { engine: "antigravityAgent", model: "gemini-3.8-flash-low" },
    ];
    const result = resolveLadder(ladder, { instanceId: "antigravity", model: "gemini-3.8-flash-high" }, context([offered]));
    expect(result.choice?.selection).toEqual({ instanceId: "antigravity", model: "gemini-3.8-flash-medium" });
    expect(result.skipped).toEqual([expect.objectContaining({ step: 0, instanceId: "antigravity", reason: "no-model" })]);
  });

  it("puts pay-per-token engines last, automatically, and counts Ollama Cloud as a subscription", () => {
    const apiKeyClaude = engine("claude", "claudeAgent", { snapshot: { state: "available", authenticated: true, account: { method: "api-key" } } });
    // Subscriptions on the ladder come first even when a paid engine is named earlier.
    expect(resolveLadder([{ engine: "claudeAgent" }, { engine: "codex" }], stored, context([apiKeyClaude, GATEWAY, CODEX])).choice)
      .toMatchObject({ selection: { instanceId: "codex" }, band: "subscription" });
    // Ollama Cloud is a flat plan used through a key: a subscription, on every ladder, before any key.
    const meteredOllama = engine("ollamaCloud", "ollamaCloud", { snapshot: { state: "available", authenticated: true, billing: "metered" } });
    expect(resolveLadder(DEFAULT_LADDERS.writing, stored, context([GATEWAY, apiKeyClaude, meteredOllama])).choice)
      .toMatchObject({ selection: { instanceId: "ollamaCloud" }, band: "subscription" });
    // With no subscription ready, key-based engines are used: those the rungs name, then the rest.
    expect(resolveLadder([{ engine: "claudeAgent" }], stored, context([GATEWAY, apiKeyClaude])).choice)
      .toMatchObject({ selection: { instanceId: "claude", model: "claude-default" }, band: "key" });
    expect(resolveLadder(DEFAULT_LADDERS.writing, stored, context([GATEWAY])).choice?.selection.instanceId).toBe("openaiCompat");
  });

  it("requires delegation for the orchestrator", () => {
    const noDelegate = engine("atomic-engine", "customAcp", { capabilities: { agentsMcp: false } });
    const orchestrator: LadderEntry[] = [{ engine: "claudeAgent" }, { engine: "atomic-engine" }, { engine: "codex" }];
    const result = resolveLadder(orchestrator, stored, context([noDelegate, CODEX], { needsDelegation: true }));
    expect(result.choice?.selection.instanceId).toBe("codex");
    expect(result.skipped).toEqual([{ step: 1, instanceId: "atomic-engine", reason: "cannot-delegate", band: "subscription" }]);
    expect(resolveLadder(orchestrator, stored, context([ATOMIC, CLAUDE], { needsDelegation: true })).choice?.selection.instanceId).toBe("atomic-engine");
  });

  it("honours per-turn refusals and the resting hook step 2 plugs into", () => {
    const refuse = (candidate: EngineCandidate) => candidate.instanceId === "claude" ? "approval" as const : undefined;
    expect(resolveLadder(engineering, stored, context([CLAUDE, CODEX], { refuse })).choice?.selection.instanceId).toBe("codex");
    const resting = (candidate: EngineCandidate) => candidate.instanceId === "codex";
    const result = resolveLadder(engineering, stored, context([CLAUDE, CODEX, KIMI], { refuse, resting }));
    expect(result.choice?.selection.instanceId).toBe("kimi");
    expect(result.skipped.map((skip) => skip.reason)).toEqual(["approval", "resting"]);
  });

  it("keeps the stored selection exactly when the ladder lands on its engine", () => {
    const withEffort = { instanceId: "claude", model: "claude-mini", effort: "high" as const };
    expect(resolveLadder(engineering, withEffort, context([CODEX, CLAUDE])).choice?.selection).toEqual(withEffort);
    // A model the engine no longer offers is replaced by its default.
    expect(resolveLadder(engineering, { instanceId: "claude", model: "retired" }, context([CLAUDE])).choice?.selection)
      .toEqual({ instanceId: "claude", model: "claude-default" });
  });

  it("does not substitute a resting stored model for an available default", () => {
    const choice = resolveLadder([{ engine: "codex" }], { instanceId: "codex", model: "codex-mini" },
      context([CODEX], { resting: (_candidate: EngineCandidate, model?: string) => model === "codex-mini" })).choice;
    expect(choice?.selection).toEqual({ instanceId: "codex", model: "codex-default" });
  });

  it("matches a rung's model by id, then by part of an id", () => {
    expect(resolveLadder([{ engine: "codex", model: "codex-mini" }], stored, context([CODEX])).choice?.selection.model).toBe("codex-mini");
    expect(resolveLadder([{ engine: "codex", model: "MINI" }], stored, context([CODEX])).choice?.selection.model).toBe("codex-mini");
    const result = resolveLadder([{ engine: "codex", model: "absent" }], stored, context([CODEX]));
    expect(result.choice).toBeUndefined();
    expect(result.skipped[0]?.reason).toBe("no-model");
  });

  it("walks the subscription band in rung order, Ollama Cloud after the rungs when none names it", () => {
    const order = (candidates: EngineCandidate[], ladder: LadderEntry[]) => {
      const resting = new Set<string>();
      const out: string[] = [];
      for (;;) {
        const choice = resolveLadder(ladder, stored, context(candidates, { resting: (candidate: EngineCandidate) => resting.has(candidate.instanceId) })).choice;
        if (!choice) return out;
        out.push(choice.selection.instanceId);
        resting.add(choice.selection.instanceId);
      }
    };
    expect(order([KIMI, OLLAMA, GROK, CLAUDE], [{ engine: "kimiAgent" }, { engine: "ollamaCloud" }, { engine: "grokAgent" }, { engine: "claudeAgent" }]))
      .toEqual(["kimi", "ollamaCloud", "grok", "claude"]);
    expect(order([KIMI, OLLAMA, GROK, CLAUDE, GATEWAY], [{ engine: "claudeAgent" }, { engine: "kimiAgent" }, { engine: "grokAgent" }]))
      .toEqual(["claude", "kimi", "grok", "ollamaCloud", "openaiCompat"]);
  });

  it("counts a flat plan used through a key (the Qwen Coding Plan) as a subscription, tried before a pay-per-token key", () => {
    // Both are OpenAI-compatible endpoints with metered snapshots; the account's billing decides.
    const qwenPlan = engine("qwen-plan", "openai-compat", { billing: "subscription", snapshot: { state: "available", authenticated: true, billing: "metered" } });
    const openai = engine("openai", "openai-compat", { billing: "payPerUse", snapshot: { state: "available", authenticated: true, billing: "metered" } });
    const ladder = [{ engine: "openai" }, { engine: "qwen-plan" }];
    expect(resolveLadder(ladder, stored, context([openai, qwenPlan])).choice).toMatchObject({ selection: { instanceId: "qwen-plan" }, band: "subscription" });
    expect(resolveLadder(ladder, stored, context([openai, qwenPlan], { resting: (candidate: EngineCandidate) => candidate.instanceId === "qwen-plan" })).choice)
      .toMatchObject({ selection: { instanceId: "openai" }, band: "key" });
  });

  it("puts a model billed per token on a multi-provider engine in the key band, and prefers the flat plan's copy", () => {
    const hermes = engine("hermes", "hermesAgent", { models: { default: "hermes-default", options: [
      { id: "hermes-default", label: "config" },
      { id: "deepinfra:XiaomiMiMo/MiMo-V2.6-Pro", label: "DeepInfra MiMo" },
      { id: "nous:xiaomi/mimo-v2.6-pro", label: "Nous MiMo" },
    ] } });
    const opencode = engine("opencodeGo", "opencodeGo", { models: { default: "opencode-go/mimo-v2.6-pro", options: [{ id: "opencode-go/mimo-v2.6-pro", label: "MiMo" }] } });
    const ladder = [{ engine: "hermesAgent", model: "mimo-v2.6-pro" }, { engine: "opencodeGo", model: "mimo-v2.6-pro" }];
    // The rung names MiMo; Hermes offers it from DeepInfra (per token) and Nous (a plan): the plan's copy is taken.
    expect(resolveLadder(ladder, stored, context([hermes, opencode])).choice)
      .toMatchObject({ selection: { instanceId: "hermes", model: "nous:xiaomi/mimo-v2.6-pro" }, band: "subscription" });
    // Only the DeepInfra copy left: a key, after OpenCode Go's flat plan.
    const deepinfraOnly = { ...hermes, models: { default: "hermes-default", options: [{ id: "deepinfra:XiaomiMiMo/MiMo-V2.6-Pro", label: "DeepInfra MiMo" }] } };
    const onDeepinfra = { instanceId: "hermes", model: "deepinfra:XiaomiMiMo/MiMo-V2.6-Pro" };
    expect(resolveLadder(ladder, onDeepinfra, context([deepinfraOnly, opencode])).choice)
      .toMatchObject({ selection: { instanceId: "opencodeGo" }, band: "subscription" });
    expect(resolveLadder(ladder, onDeepinfra, context([deepinfraOnly])).choice)
      .toMatchObject({ selection: onDeepinfra, band: "key" });
    // A thread stored on the DeepInfra copy does not keep it while the plan's copy is free.
    expect(resolveLadder(ladder, onDeepinfra, context([hermes])).choice?.selection.model).toBe("nous:xiaomi/mimo-v2.6-pro");
  });

  it("asks the resting hook about the model, so one provider on a multi-provider engine rests alone", () => {
    const hermes = engine("hermes", "hermesAgent", { models: { default: "nous:a/m", options: [{ id: "nous:a/m", label: "m" }, { id: "kimi-coding:k3", label: "k3" }] } });
    const resting = (_candidate: EngineCandidate, model: string) => model.startsWith("nous:");
    expect(resolveLadder([{ engine: "hermesAgent", model: "nous:a/m" }, { engine: "hermesAgent", model: "kimi-coding:k3" }], stored,
      context([hermes], { resting })).choice?.selection.model).toBe("kimi-coding:k3");
  });

  it("passes over the key band while pay-per-use is paused", () => {
    const result = resolveLadder(DEFAULT_LADDERS.writing, stored, context([GATEWAY], { keyBandPaused: true }));
    expect(result.choice).toBeUndefined();
    expect(result.skipped).toEqual([{ step: DEFAULT_LADDERS.writing.length, instanceId: "openaiCompat", reason: "paused", band: "key" }]);
  });

  it("walks free accounts after subscriptions and before keys, only when Allow free models is on", () => {
    const free = engine("groq", "openai-compat", { billing: "free" });
    const apiKeyClaude = engine("claude", "claudeAgent", { snapshot: { state: "available", authenticated: true, account: { method: "api-key" } } });
    const off = resolveLadder(DEFAULT_LADDERS.writing, stored, context([free]));
    expect(off.choice).toBeUndefined();
    expect(off.skipped).toEqual([expect.objectContaining({ instanceId: "groq", reason: "free-off", band: "free" })]);
    expect(resolveLadder([{ engine: "claudeAgent" }], stored, context([free, apiKeyClaude])).choice).toMatchObject({ selection: { instanceId: "claude" }, band: "key" });
    expect(resolveLadder([{ engine: "codex" }], stored, context([free, apiKeyClaude, CODEX], { includeFree: true })).choice)
      .toMatchObject({ selection: { instanceId: "codex" }, band: "subscription" });
    expect(resolveLadder([{ engine: "claudeAgent" }], stored, context([free, apiKeyClaude], { includeFree: true })).choice)
      .toMatchObject({ selection: { instanceId: "groq" }, band: "free" });
    expect(resolveLadder([{ engine: "claudeAgent" }], stored, context([free, apiKeyClaude], { includeFree: true, resting: (candidate: EngineCandidate) => candidate.instanceId === "groq" })).choice)
      .toMatchObject({ selection: { instanceId: "claude" }, band: "key" });
  });

  it("returns no choice when nothing is usable, so the caller keeps the stored selection", () => {
    expect(resolveLadder(DEFAULT_LADDERS.research, stored, context([])).choice).toBeUndefined();
  });
});

describe("failover choice", () => {
  const ladder = [{ engine: "claudeAgent" }, { engine: "codex" }, { engine: "kimiAgent" }];
  const request = (overrides: Partial<FailoverRequest> = {}, grades: Record<string, ModelClass> = {}): FailoverRequest => ({
    ladder,
    failed: stored,
    context: { candidates: [CLAUDE, CODEX, KIMI, GATEWAY], needsDelegation: false },
    tried: new Set(["claude"]),
    modelClass: "Mezcal",
    mayDrop: false,
    classOf: (candidate) => grades[candidate.instanceId],
    ...overrides,
  });

  it("does not retain an Añejo model when the same engine offers the requested Plata class", () => {
    const choice = resolveFailover(request({
      ladder: [{ engine: "codex" }],
      failed: { instanceId: "codex", model: "codex-mini" },
      context: { candidates: [CODEX], needsDelegation: false }, tried: new Set(), modelClass: "Plata",
      classOf: (_candidate, model) => model === "codex-mini" ? "Añejo" : "Plata",
    })).choice;
    expect(choice).toMatchObject({ selection: { instanceId: "codex", model: "codex-default" }, modelClass: "Plata", dropped: false });
  });

  it("takes the next subscription rung, passing over the engine that failed and resting ones", () => {
    expect(resolveFailover(request()).choice).toMatchObject({ selection: { instanceId: "codex" }, band: "subscription", modelClass: "Mezcal", dropped: false });
    const resting = resolveFailover(request({ context: { candidates: [CLAUDE, CODEX, KIMI], needsDelegation: false, resting: (candidate) => candidate.instanceId === "codex" } }));
    expect(resting.choice?.selection.instanceId).toBe("kimi");
    expect(resting.skipped).toEqual(expect.arrayContaining([{ step: 0, instanceId: "claude", reason: "tried", band: "subscription" },
      { step: 1, instanceId: "codex", reason: "resting", band: "subscription" }]));
  });

  it("keeps to the class: a graded model outside it is passed over, a rung nobody grades is vouched for by its ladder", () => {
    const choice = resolveFailover(request({}, { codex: "Plata", kimi: "Mezcal" })).choice;
    expect(choice?.selection.instanceId).toBe("kimi");
    expect(resolveFailover(request({}, { codex: "Plata" })).choice?.selection.instanceId).toBe("kimi");
    // A class written on the rung wins over the grade.
    expect(resolveFailover(request({ ladder: [{ engine: "claudeAgent" }, { engine: "codex", modelClass: "Mezcal" }] }, { codex: "Reposado" })).choice?.selection.instanceId).toBe("codex");
  });

  it("uses every subscription the person has, in any class, before an API key (Erick's rule, 2026-10-02)", () => {
    const grades = { codex: "Plata", kimi: "Plata", openaiCompat: "Mezcal" } as Record<string, ModelClass>;
    // Only the same class (Jev's rerun): the key in the class.
    expect(resolveFailover(request({}, grades)).choice).toMatchObject({ selection: { instanceId: "openaiCompat" }, band: "key" });
    // Every other turn: the lower-class subscription first, then the key.
    expect(resolveFailover(request({ mayDrop: true }, grades)).choice)
      .toMatchObject({ selection: { instanceId: "codex" }, band: "subscription", modelClass: "Plata", dropped: true });
    const resting = (ids: string[]) => ({ candidates: [CLAUDE, CODEX, KIMI, GATEWAY], needsDelegation: false,
      resting: (candidate: EngineCandidate) => ids.includes(candidate.instanceId) });
    expect(resolveFailover(request({ mayDrop: true, context: resting(["codex", "kimi"]) }, grades)).choice)
      .toMatchObject({ selection: { instanceId: "openaiCompat" }, band: "key", modelClass: "Mezcal", dropped: false });
    const noKeys = request({ context: { candidates: [CLAUDE, CODEX, KIMI], needsDelegation: false } }, grades);
    expect(resolveFailover(noKeys).choice).toBeUndefined();
    expect(resolveFailover({ ...noKeys, mayDrop: true }).choice).toMatchObject({ selection: { instanceId: "codex" }, modelClass: "Plata", dropped: true });
    // An ungraded key-based engine no rung names counts as Añejo: last, but still used before stopping.
    expect(resolveFailover(request({ context: { candidates: [CLAUDE, GATEWAY], needsDelegation: false }, mayDrop: true })).choice)
      .toMatchObject({ selection: { instanceId: "openaiCompat" }, band: "key", modelClass: "Añejo", dropped: true });
  });

  it("walks the classes closest first: lower ones, then higher ones, subscriptions before any key", () => {
    const grades = { claude: "Plata", codex: "Mezcal", kimi: "Añejo", grok: "Reposado", openaiCompat: "Plata" } as Record<string, ModelClass>;
    const all = [CLAUDE, CODEX, KIMI, GROK, GATEWAY];
    const walk = (resting: string[]) => resolveFailover(request({ modelClass: "Plata", mayDrop: true, ladder: [{ engine: "claudeAgent" }],
      context: { candidates: all, needsDelegation: false, resting: (candidate) => resting.includes(candidate.instanceId) } }, grades)).choice;
    expect(walk([])).toMatchObject({ selection: { instanceId: "grok" }, modelClass: "Reposado" });
    expect(walk(["grok"])).toMatchObject({ selection: { instanceId: "kimi" }, modelClass: "Añejo" });
    expect(walk(["grok", "kimi"])).toMatchObject({ selection: { instanceId: "codex" }, modelClass: "Mezcal", band: "subscription" });
    expect(walk(["grok", "kimi", "codex"])).toMatchObject({ selection: { instanceId: "openaiCompat" }, band: "key" });
    // Everything resting: nothing, with every engine named for the stop line.
    const none = resolveFailover(request({ modelClass: "Plata", mayDrop: true, context: { candidates: all, needsDelegation: false, resting: () => true } }, grades));
    expect(none.choice).toBeUndefined();
    expect(none.skipped.filter((skip) => skip.reason === "resting").map((skip) => skip.instanceId).sort()).toEqual(["claude", "codex", "grok", "kimi", "openaiCompat"]);
  });

  it("uses a class-graded local model after every subscription and before a key", () => {
    const local = engine("ollama", "ollama", { models: { default: "ollama::qwen3:8b", options: [{ id: "ollama::qwen3:8b", label: "qwen3" }] } });
    const grades = { claude: "Plata", codex: "Reposado", openaiCompat: "Plata", ollama: "Mezcal" } as Record<string, ModelClass>;
    const base = request({ modelClass: "Mezcal", mayDrop: true, ladder: [{ engine: "claudeAgent" }],
      context: { candidates: [CLAUDE, CODEX, GATEWAY, local], needsDelegation: false }, tried: new Set(["claude"]) }, grades);
    expect(resolveFailover(base).choice).toMatchObject({ selection: { instanceId: "codex" }, band: "subscription", modelClass: "Reposado" });
    const sameClass = request({ modelClass: "Reposado", mayDrop: true, ladder: base.ladder, context: base.context, tried: base.tried }, { ...grades, ollama: "Reposado" });
    expect(resolveFailover(sameClass).choice).toMatchObject({ selection: { instanceId: "codex" }, band: "subscription" });
    const subsOut = { ...base, context: { ...base.context, resting: (candidate: EngineCandidate) => candidate.instanceId === "codex" } };
    expect(resolveFailover(subsOut).choice).toMatchObject({ selection: { instanceId: "ollama", model: "ollama::qwen3:8b" }, modelClass: "Mezcal" });
    const unsuitable = { ...subsOut, context: { ...subsOut.context, accept: (candidate: EngineCandidate) => candidate.instanceId === "ollama" ? "local" as const : undefined } };
    expect(resolveFailover(unsuitable).choice).toMatchObject({ selection: { instanceId: "openaiCompat" }, band: "key" });
    const localOut = { ...subsOut, context: { ...subsOut.context, resting: (candidate: EngineCandidate) => candidate.instanceId === "codex" || candidate.instanceId === "ollama" } };
    expect(resolveFailover(localOut).choice).toMatchObject({ selection: { instanceId: "openaiCompat" }, band: "key" });
    expect(resolveFailover(localOut).choice?.selection.instanceId).not.toBe("ollama");
  });

  it("walks subscriptions, then local models, then free models, then keys", () => {
    const free = engine("groq", "openai-compat", { billing: "free" });
    const ollama = engine("ollama", "hermesAgent", { models: { default: "ollama::qwen3:8b", options: [{ id: "ollama::qwen3:8b", label: "q" }] } });
    const grades = { claude: "Plata", codex: "Reposado", openaiCompat: "Plata", groq: "Plata", ollama: "Reposado" } as Record<string, ModelClass>;
    const base = request({ modelClass: "Plata", mayDrop: true, ladder: [{ engine: "claudeAgent" }], failed: { instanceId: "claude", model: "claude-default" },
      tried: new Set(["claude"]), context: { candidates: [CLAUDE, GATEWAY, free, ollama, CODEX], needsDelegation: false, includeFree: true } }, grades);
    const after = (...tried: string[]) => resolveFailover({ ...base, tried: new Set(["claude", ...tried]) }).choice;
    expect(after()).toMatchObject({ selection: { instanceId: "codex" }, band: "subscription", modelClass: "Reposado" });
    expect(after("codex")).toMatchObject({ selection: { instanceId: "ollama" } });
    expect(after("codex", "ollama")).toMatchObject({ selection: { instanceId: "groq" }, band: "free" });
    expect(after("codex", "ollama", "groq")).toMatchObject({ selection: { instanceId: "openaiCompat" }, band: "key" });
    expect(resolveFailover({ ...base, tried: new Set(["claude", "codex", "ollama"]), context: { ...base.context, includeFree: false } }).choice)
      .toMatchObject({ selection: { instanceId: "openaiCompat" }, band: "key" });
  });

  it("takes a free account's best graded model, not the first one its provider lists", () => {
    const nvidia = engine("nvidia", "openai-compat", { billing: "free", models: { default: "vendor/embed-1", options: ["vendor/embed-1", "z-ai/small", "moonshotai/kimi"].map((id) => ({ id, label: id })) } });
    const graded = { "z-ai/small": "Añejo", "moonshotai/kimi": "Reposado" } as Record<string, ModelClass>;
    const base = { ...request({ modelClass: "Plata", mayDrop: true, ladder: [{ engine: "claudeAgent" }], failed: { instanceId: "claude", model: "claude-default" },
      tried: new Set(["claude"]), context: { candidates: [CLAUDE, nvidia], needsDelegation: false, includeFree: true } }, {}),
      classOf: (_candidate: EngineCandidate, model: string) => graded[model] };
    expect(resolveFailover(base).choice).toMatchObject({ selection: { instanceId: "nvidia", model: "moonshotai/kimi" }, band: "free", modelClass: "Reposado" });
  });

  it("keeps a pinned Plata bot on subscriptions when only lower classes are free, and reports a paused key band", () => {
    const grades = { grok: "Plata", claude: "Reposado", openaiCompat: "Plata" } as Record<string, ModelClass>;
    const pinned = request({ modelClass: "Plata", mayDrop: true, ladder: [{ engine: "grokAgent" }], failed: { instanceId: "grok", model: "grok-default" },
      tried: new Set(["grok"]), context: { candidates: [GROK, CLAUDE, GATEWAY], needsDelegation: false } }, grades);
    expect(resolveFailover(pinned).choice).toMatchObject({ selection: { instanceId: "claude" }, band: "subscription", modelClass: "Reposado", dropped: true });
    const paused = resolveFailover({ ...pinned, context: { ...pinned.context, keyBandPaused: true, resting: (candidate) => candidate.instanceId === "claude" } });
    expect(paused.choice).toBeUndefined();
    expect(paused.skipped).toEqual(expect.arrayContaining([expect.objectContaining({ instanceId: "openaiCompat", reason: "paused" })]));
  });

  it("applies the per-bot refusal (the personal line) in every class", () => {
    const grades = { codex: "Plata", kimi: "Añejo" } as Record<string, ModelClass>;
    const refuse = (candidate: EngineCandidate) => (candidate.instanceId === "codex" ? "owner" as const : undefined);
    const choice = resolveFailover(request({ mayDrop: true, context: { candidates: [CLAUDE, CODEX, KIMI], needsDelegation: false, refuse } }, grades)).choice;
    expect(choice).toMatchObject({ selection: { instanceId: "kimi" }, modelClass: "Añejo" });
  });

  it("moves to another account of the same provider only on a rung a person set to Any account", () => {
    const work = engine("claude-work", "claudeAgent", { displayName: "Work" });
    const pinned = request({ context: { candidates: [CLAUDE, work, CODEX], needsDelegation: false } });
    expect(resolveFailover(pinned).choice?.selection.instanceId).not.toBe("claude-work");
    const anyAccount = ladder.map((rung) => rung.engine === "claudeAgent" || rung.engine === "claude" ? { ...rung, anyAccount: true as const } : rung);
    expect(resolveFailover({ ...pinned, ladder: anyAccount }).choice).toMatchObject({ selection: { instanceId: "claude-work", model: "claude-work-default" }, band: "subscription" });
    const personal = engine("openai-compat-personal", "openai-compat");
    const team = engine("openai-compat-team", "openai-compat");
    const keyed = resolveFailover(request({
      ladder: [{ engine: "openai-compat" }],
      failed: { instanceId: "openai-compat-personal", model: "openai-compat-personal-default" },
      context: { candidates: [personal, team], needsDelegation: false },
      tried: new Set(["openai-compat-personal"]),
    }));
    expect(keyed.choice).toMatchObject({ selection: { instanceId: "openai-compat-team" }, band: "key" });
  });

  it("stays in the same class: a better class is not the same class", () => {
    expect(resolveFailover(request({ modelClass: "Plata" }, { codex: "Mezcal", kimi: "Plata" })).choice?.selection.instanceId).toBe("kimi");
  });

  it("walks the next class's own ladder when it drops", () => {
    const noKeys = request({ context: { candidates: [CLAUDE, CODEX, KIMI, GROK], needsDelegation: false }, mayDrop: true },
      { codex: "Añejo", kimi: "Añejo", grok: "Plata" });
    expect(resolveFailover({ ...noKeys, dropLadder: [{ engine: "grokAgent", modelClass: "Plata" }] }).choice)
      .toMatchObject({ selection: { instanceId: "grok" }, modelClass: "Plata", dropped: true });
    // With no ladder for the class, any subscription graded in it is still found.
    expect(resolveFailover(noKeys).choice).toMatchObject({ selection: { instanceId: "grok" }, modelClass: "Plata", dropped: true });
  });

  it("uses a local model a ladder names like any rung, Engineering and above included", () => {
    const local = engine("local", "qwenAgent", { models: { default: "ollama::qwen3:8b", options: [{ id: "ollama::qwen3:8b", label: "qwen3" }] } });
    const isLocal = (_candidate: EngineCandidate, model: string) => model.startsWith("ollama::");
    // Erick, 2026-10-24: a local model on the ladder is a normal fallback step;
    // the rung vouches for the class (Mezcal here), as for any engine.
    const named = request({ ladder: [{ engine: "claudeAgent" }, { engine: "qwenAgent" }], context: { candidates: [CLAUDE, local], needsDelegation: false }, isLocal });
    expect(resolveFailover(named).choice).toMatchObject({ selection: { instanceId: "local" }, modelClass: "Mezcal", dropped: false });
    expect(resolveFailover({ ...named, localAllowed: false }).skipped).not.toEqual(expect.arrayContaining([expect.objectContaining({ reason: "local" })]));
  });

  // 2026-10-13, Atomic 0.1.134: Chibi pinned to Kimi, Works on "This
  // computer", Kimi resting after a failed sign-in. The next subscription in
  // Kimi's class was Ollama Cloud, which has no computer tools, so every turn
  // failed at mount instead of moving on.
  describe("the turn's computer", () => {
    const local = { agentsMcp: true, computerMcp: true, localComputerMcp: true };
    const kimi = engine("kimi", "kimiAgent", { capabilities: local });
    const ollama = engine("ollamaCloud", "ollamaCloud", { capabilities: { agentsMcp: true } });
    const claude = engine("claude", "claudeAgent", { capabilities: local });
    const grades = { kimi: "Reposado", ollamaCloud: "Reposado", claude: "Mezcal" } as Record<string, ModelClass>;
    const incident = (candidates: EngineCandidate[], computer: "local" | "vm" | "vps" | undefined) => resolveFailover(request({
      ladder: [{ engine: "kimiAgent" }], failed: { instanceId: "kimi", model: "kimi-default" }, tried: new Set(["kimi"]),
      modelClass: "Reposado", mayDrop: true,
      context: { candidates, needsDelegation: true, computer, resting: (candidate) => candidate.instanceId === "kimi" },
    }, grades));

    it("tests each place once: this computer needs local tools, the Local VM and a VPS computer tools off the Box", () => {
      expect(canDriveComputer(ollama, undefined)).toBe(true);
      expect(canDriveComputer(ollama, "local")).toBe(false);
      expect(canDriveComputer(claude, "local")).toBe(true);
      expect(canDriveComputer(engine("vmOnly", "x", { capabilities: { computerMcp: true } }), "local")).toBe(false);
      expect(canDriveComputer(engine("vmOnly", "x", { capabilities: { computerMcp: true } }), "vm")).toBe(true);
      expect(canDriveComputer(engine("box", "boxAgent", { capabilities: { computerMcp: true } }), "vps")).toBe(false);
      expect(canDriveComputer(ollama, "vps")).toBe(false);
    });

    it("sorts skipped engines for the stop line: cannot drive, signed out, unavailable", () => {
      const codex = engine("codex", "codex", { capabilities: local, snapshot: { state: "available", authenticated: false } });
      const pi = engine("pi", "pi", { capabilities: local, snapshot: { state: "unavailable" } });
      const skip = (instanceId: string, reason?: string) => ({ instanceId, ...(reason ? { reason } : {}) });
      expect(computerStopNames([kimi, ollama, claude, codex, pi],
        [skip("ollamaCloud", "unavailable"), skip("codex", "signed-out"), skip("pi", "unavailable"), skip("claude", "resting"), skip("codex", "signed-out"), skip("gone", "signed-out")], "local"))
        .toEqual({ engines: ["ollamaCloud"], signedOut: ["codex"], unavailable: ["pi"] });
      // The ladder's reason decides: a signed-out engine it refused for another
      // reason is not one sign-in away. The bot's own engine has no reason and is read from its health.
      expect(computerStopNames([codex, pi], [skip("codex", "refused"), skip("pi", "no-model")], "local")).toEqual({ engines: [], signedOut: [], unavailable: [] });
      expect(computerStopNames([codex, pi], [skip("codex"), skip("codex", "refused")], "local")).toEqual({ engines: [], signedOut: [], unavailable: [] });
      expect(computerStopNames([codex, pi], [skip("codex"), skip("pi")], "local")).toEqual({ engines: [], signedOut: ["codex"], unavailable: ["pi"] });
    });

    it("passes over a subscription that cannot drive the computer and runs on a later rung that can", () => {
      const moved = incident([kimi, ollama, claude], "local");
      expect(moved.choice).toMatchObject({ selection: { instanceId: "claude" }, band: "subscription", modelClass: "Mezcal" });
      expect(moved.skipped).toEqual(expect.arrayContaining([expect.objectContaining({ instanceId: "ollamaCloud", reason: "computer" })]));
      // Without a computer to drive, Ollama Cloud is the right next engine.
      expect(incident([kimi, ollama, claude], undefined).choice?.selection.instanceId).toBe("ollamaCloud");
    });

    it("finds nothing when no free engine can drive it, and says which were passed over", () => {
      const none = incident([kimi, ollama], "local");
      expect(none.choice).toBeUndefined();
      expect(none.skipped).toEqual(expect.arrayContaining([expect.objectContaining({ instanceId: "ollamaCloud", reason: "computer" })]));
    });

    it("applies to a turn start's ladder walk too", () => {
      // Ollama Cloud's rung comes before Qwen's: it is passed over.
      const qwen = engine("qwen", "qwenAgent", { capabilities: local });
      const walk = resolveLadder([{ engine: "kimiAgent" }, { engine: "ollamaCloud" }, { engine: "qwenAgent" }], stored,
        { candidates: [kimi, ollama, qwen], needsDelegation: false, computer: "local", resting: (candidate) => candidate.instanceId === "kimi" });
      expect(walk.choice?.selection.instanceId).toBe("qwen");
      expect(walk.skipped).toEqual(expect.arrayContaining([expect.objectContaining({ instanceId: "ollamaCloud", reason: "computer" })]));
    });
  });

  it("returns nothing when every engine was tried", () => {
    const none = resolveFailover(request({ tried: new Set(["claude", "codex", "kimi", "openaiCompat"]) }));
    expect(none.choice).toBeUndefined();
    expect(none.skipped.every((skip) => skip.reason === "tried")).toBe(true);
  });
});

describe("generated ladders", () => {
  const models: ClassedModel[] = [
    { modelClass: "Mezcal", runs: [{ driverKind: "claudeAgent", model: "claude-opus-5-5" }, { driverKind: "hermesAgent", model: "nous:anthropic/claude-opus-5.5" }] },
    { modelClass: "Mezcal", runs: [{ driverKind: "codex", model: "gpt-6-astra" }] },
    { modelClass: "Plata", runs: [{ driverKind: "grokAgent", model: "grok-4.7" }] },
    { modelClass: "Plata", runs: [{ driverKind: "claudeAgent", model: "claude-opus-5" }] },
    { modelClass: "Reposado", runs: [{ driverKind: "antigravityAgent", model: "gemini-3.8-flash-medium" }, { driverKind: "kimiAgent", model: "kimi-code/k3" }] },
  ];
  // The shipped defaults, with Engineering at Mezcal, Research at Plata and
  // Routine at Reposado, so each class this catalog grades has a tier.
  const CLASSES: Record<BotTier, ModelClass> = { ...DEFAULT_TIER_CLASSES, engineering: "Mezcal", research: "Plata", routine: "Reposado" };

  it("gives each tier every model in its class, in the order given, with the class on each rung", () => {
    const ladders = generateLadders(models, CLASSES);
    // Every tier: Atomic Engine (Auto) first. Chibi: then Claude's Plata models, then Claude's default, then the rest of Plata.
    expect(ladders.orchestrator).toEqual([
      ATOMIC_AUTO_RUNG,
      { engine: "claudeAgent", model: "claude-opus-5", modelClass: "Plata" },
      { engine: "claudeAgent" },
      { engine: "grokAgent", model: "grok-4.7", modelClass: "Plata" },
    ]);
    // Makers' own harnesses first, in the class's rank order; then Hermes.
    expect(ladders.engineering.map((rung) => rung.model)).toEqual(["atomic/auto", "claude-opus-5-5", "gpt-6-astra", "nous:anthropic/claude-opus-5.5"]);
    // No reserved rung after Atomic Engine (Auto): Grok ranks first in Plata here, so it leads.
    expect(ladders.research).toEqual([
      ATOMIC_AUTO_RUNG,
      { engine: "grokAgent", model: "grok-4.7", modelClass: "Plata" },
      { engine: "claudeAgent", model: "claude-opus-5", modelClass: "Plata" },
    ]);
    expect(ladders.routine.map((rung) => rung.engine)).toEqual(["atomic-engine", "antigravityAgent", "kimiAgent"]);
    expect(classLadder(models, "Añejo")).toEqual([]);
  });

  it("follows a tier's class, falls back to the hand-written ladder for an empty class, and caps the length", () => {
    const ladders = generateLadders(models, { ...CLASSES, writing: "Reposado", routine: "Añejo" });
    expect(ladders.writing.map((rung) => rung.model)).toEqual(["atomic/auto", "gemini-3.8-flash-medium", "kimi-code/k3"]);
    expect(ladders.routine).toEqual(DEFAULT_LADDERS.routine);
    const many: ClassedModel[] = Array.from({ length: 40 }, (_, index) => ({ modelClass: "Plata", runs: [{ driverKind: "hermesAgent", model: `m${index}` }] }));
    expect(generateLadders(many, CLASSES).research).toHaveLength(MAX_LADDER_LENGTH);
  });

  it("stores an edit against the generated default, so an unedited tier follows the next refresh", () => {
    const defaults = generateLadders(models, CLASSES);
    expect(engineTierLadders(undefined, defaults).research).toEqual(defaults.research);
    expect(withLadder(undefined, "research", [...defaults.research], defaults)).toEqual({ ladders: {} });
    const view = engineTiersView(undefined, [GROK], undefined, defaults);
    expect(view.tiers.find((tier) => tier.tier === "research")).toMatchObject({ custom: false, modelClass: "Añejo", classCustom: false,
      ladder: [ATOMIC_AUTO_RUNG, { engine: "grokAgent", model: "grok-4.7", modelClass: "Plata" }, { engine: "claudeAgent", model: "claude-opus-5", modelClass: "Plata" }] });
  });

  describe("spread across providers (Erick, 2026-10-23)", () => {
    const plata = (driverKind: string, model: string): ClassedModel => ({ modelClass: "Plata", runs: [{ driverKind, model }] });
    // Claude and ChatGPT grade best, so the class catalog order puts all of theirs first.
    const catalog: ClassedModel[] = [
      plata("claudeAgent", "claude-a"), plata("codex", "gpt-a"), plata("claudeAgent", "claude-b"), plata("codex", "gpt-b"),
      plata("claudeAgent", "claude-c"), plata("codex", "gpt-c"), plata("claudeAgent", "claude-d"), plata("codex", "gpt-d"),
      plata("antigravityAgent", "gemini-a"), plata("grokAgent", "grok-a"), plata("antigravityAgent", "gemini-b"), plata("kimiAgent", "kimi-a"),
      plata("ollamaCloud", "kimi-k3"), plata("cursorAgent", "cursor-a"), plata("qwenAgent", "qwen-a"), plata("opencodeGo", "opencode-go/glm-a"),
      // Hermes reaches several hosts: Nous Portal and OpenRouter are separate providers.
      plata("hermesAgent", "nous:nousresearch/hermes-5"), plata("hermesAgent", "openrouter:z-ai/glm-a"), plata("hermesAgent", "nous:anthropic/claude-x"),
    ];
    const models = (ladder: readonly LadderEntry[]) => ladder.map((rung) => rung.model ?? `${rung.engine} default`);

    it("reserves no rung for Claude or ChatGPT: harness weight first, then one rung per provider per round", () => {
      expect(models(generateLadders(catalog, CLASSES).research)).toEqual([
        "atomic/auto",
        // Makers' own harnesses, each provider's best model first, in catalog order.
        "claude-a", "gpt-a", "gemini-a", "grok-a", "kimi-a", "qwen-a",
        // Hermes (Nous Portal, then OpenRouter), then the other multi-model harnesses, then plain API plans.
        "nous:nousresearch/hermes-5", "openrouter:z-ai/glm-a", "cursor-a", "opencode-go/glm-a", "kimi-k3",
        "claude-b", "gpt-b", "gemini-b", "nous:anthropic/claude-x",
        "claude-c", "gpt-c", "claude-d", "gpt-d",
      ]);
      // A class's own generated ladder (a bot's chosen class, failover) is ordered the same way.
      expect(classLadder(catalog, "Plata")).toEqual(generateLadders(catalog, CLASSES).research.slice(1));
    });

    it("puts a lower-ranked model on a strong harness ahead of a higher-ranked one on a plain API plan", () => {
      const ranked = [plata("ollamaCloud", "top-model"), plata("grokAgent", "grok-a")];
      expect(models(classLadder(ranked, "Plata"))).toEqual(["grok-a", "top-model"]);
    });

    it("keeps Chibi on Claude right after Atomic Engine (Auto), starting on its default model", () => {
      expect(models(generateLadders(catalog, CLASSES).orchestrator).slice(0, 9)).toEqual([
        "atomic/auto", "claude-opus-5", "claude-a",
        "claude-b", "gpt-a", "gemini-a", "grok-a", "kimi-a", "qwen-a",
      ]);
      const noClaude = catalog.filter((model) => model.runs[0]!.driverKind !== "claudeAgent");
      expect(generateLadders(noClaude, CLASSES).orchestrator.slice(0, 3)).toEqual([ATOMIC_AUTO_RUNG, CHIBI_DEFAULT_RUNG, { engine: "claudeAgent" }]);
    });

    it("leaves a person's saved ladder as they set it, after Atomic Engine (Auto)", () => {
      const saved = [{ engine: "codex", model: "codex-mini" }, { engine: "claudeAgent" }, { engine: "kimiAgent" }];
      const defaults = generateLadders(catalog, CLASSES);
      const config = { ladders: { orchestrator: saved } };
      expect(engineTierLadders(config, defaults).orchestrator).toEqual([ATOMIC_AUTO_RUNG, ...saved]);
      expect(withLadder(config, "research", null, defaults)).toEqual({ ladders: { orchestrator: saved } });
      expect(engineTiersView(config, [CLAUDE, CODEX], undefined, defaults).tiers.find((tier) => tier.tier === "orchestrator"))
        .toMatchObject({ custom: true, ladder: [ATOMIC_AUTO_RUNG, ...saved] });
      // And its turns walk it in that order (no Atomic Engine on this machine).
      expect(resolveLadder(engineTierLadders(config, defaults).orchestrator, stored, { candidates: [KIMI, CLAUDE, CODEX], needsDelegation: false }).choice?.selection)
        .toEqual({ instanceId: "codex", model: "codex-mini" });
    });
  });
});

describe("views", () => {
  const DEFAULTS: Record<BotTier, readonly LadderEntry[]> = { ...DEFAULT_LADDERS,
    research: [{ engine: "grokAgent" }, { engine: "antigravityAgent" }, { engine: "kimiAgent" }],
    writing: [{ engine: "antigravityAgent" }, { engine: "kimiAgent" }, { engine: "codex" }, { engine: "claudeAgent" }] };

  it("shows each rung's health and marks key-based engines", () => {
    const view = engineTiersView({ ladders: { research: [{ engine: "grokAgent" }, { engine: "openaiCompat" }] } }, [GROK, GATEWAY]);
    const research = view.tiers.find((tier) => tier.tier === "research")!;
    expect(research.custom).toBe(true);
    expect(research.ladder.slice(1).map((rung) => [rung.label, rung.health, rung.paid])).toEqual([["grok", "ready", false], ["openaiCompat", "ready", true]]);
    expect(view.engines[0]).toMatchObject({ instanceId: "grok", defaultModel: "grok-default", models: [
      { id: "grok-default", label: "default", paid: false }, { id: "grok-mini", label: "mini", paid: false },
    ] });
    expect(view.tiers.find((tier) => tier.tier === "routine")!.ladder[1]).toMatchObject({ label: "Gemini (Antigravity) (gemini-3.8-flash-low)", health: "unavailable" });
  });

  it("previews every tier's engine for a bot", () => {
    const row = rebalanceRow({ id: "b1", name: "Grok", title: "Research lead", tier: "writing", enginePin: true, modelSelection: stored },
      undefined, [CLAUDE, GROK, CODEX], undefined, DEFAULTS);
    expect(row).toMatchObject({ tier: "writing", pinned: true, proposedTier: "research", current: { instanceId: "claude" } });
    expect(row.proposals.research?.instanceId).toBe("grok");
    expect(row.proposals.writing?.instanceId).toBe("codex");
    expect(row.proposals.routine).toBeNull();
  });

  it("sends writing to its first free rung, in rung order", () => {
    const row = rebalanceRow({ id: "b2", name: "CFO", title: "", modelSelection: stored }, undefined, [CLAUDE, CODEX, GEMINI], undefined, DEFAULTS);
    expect(row).toMatchObject({ proposedTier: "writing", pinned: false });
    // Writing's hand-written rungs are Gemini, Kimi, Codex, Claude.
    expect(row.proposals.writing?.instanceId).toBe("antigravity");
    expect(rebalanceRow({ id: "b4", name: "CFO", title: "", modelSelection: stored }, undefined, [CLAUDE, CODEX], undefined, DEFAULTS).proposals.writing?.instanceId)
      .toBe("codex");
    expect(rebalanceRow({ id: "b3", name: "CFO", title: "", modelSelection: stored }, undefined, [KIMI, GEMINI], undefined, DEFAULTS).proposals.writing?.instanceId)
      .toBe("antigravity");
  });
});

describe("local models for a bot, by hand", () => {
  const localCatalog = { default: "claude-default", options: [{ id: "claude-default", label: "default" }, { id: "ollama::qwen3:8b", label: "qwen3:8b" },
    { id: "ollama::gemma4", label: "gemma4" }] };
  const withLocal = (instanceId: string, driverKind: string, extra: Partial<EngineCandidate> = {}) =>
    engine(instanceId, driverKind, { models: { ...localCatalog, default: `${instanceId}-default`, options: [{ id: `${instanceId}-default`, label: "d" }, ...localCatalog.options.slice(1)] }, ...extra });

  it("lists every local model once, on Atomic Engine first, for any bot, whatever the ladders say", () => {
    const options = localOptions({ name: "CFO", title: "" }, [withLocal("claude", "claudeAgent"), withLocal("atomic-engine", "customAcp")]);
    expect(options).toEqual([
      { instanceId: "atomic-engine", model: "ollama::qwen3:8b", label: "qwen3:8b (atomic-engine)" },
      { instanceId: "atomic-engine", model: "ollama::gemma4", label: "gemma4 (atomic-engine)" },
    ]);
    // In the preview row too, though no ladder names a local model.
    expect(rebalanceRow({ id: "b", name: "CFO", title: "", modelSelection: stored }, undefined, [withLocal("claude", "claudeAgent")]).localOptions).toHaveLength(2);
  });

  it("greys one a bot cannot use with the reason, and prefers an engine that can", () => {
    const chatOnly = withLocal("apple", "appleIntelligence", { capabilities: { chatOnly: true } });
    const noDelegate = withLocal("qwen", "qwenAgent", { capabilities: { agentsMcp: false } });
    expect(localOptions({ name: "CFO", title: "" }, [chatOnly])[0]).toMatchObject({ instanceId: "apple", blocked: "chatOnly" });
    expect(localOptions({ name: "Chief", title: "", chiefOfStaff: true }, [noDelegate])[0]).toMatchObject({ instanceId: "qwen", blocked: "delegate" });
    expect(localOptions({ name: "Chief", title: "", chiefOfStaff: true }, [noDelegate, withLocal("claude", "claudeAgent")])[0])
      .toEqual({ instanceId: "claude", model: "ollama::qwen3:8b", label: "qwen3:8b (claude)" });
    expect(localOptions({ name: "CFO", title: "" }, [withLocal("claude", "claudeAgent")], () => "approval")[0]).toMatchObject({ blocked: "refused" });
  });
});

describe("rest in the view", () => {
  it("shows each engine's rest, prefers a rested-free engine for a rung, and names the history", () => {
    const view = engineTiersView({ ladders: { research: [{ engine: "grokAgent" }] } }, [GROK, KIMI], {
      rest: (candidate) => (candidate.instanceId === "grok" ? { reason: "usage_limited", until: 5 } : undefined),
      history: () => [{ instanceId: "grok", reason: "usage_limited", at: 1, until: 5 }],
    });
    expect(view.engines.find((entry) => entry.instanceId === "grok")?.rest).toEqual({ reason: "usage_limited", until: 5 });
    expect(view.engines.find((entry) => entry.instanceId === "kimi")?.rest).toBeUndefined();
    expect(view.tiers.find((tier) => tier.tier === "research")?.ladder[1]).toMatchObject({ instanceId: "grok", rest: { until: 5 } });
    expect(view.restHistory).toEqual([{ instanceId: "grok", label: "grok", reason: "usage_limited", at: 1, until: 5 }]);
  });
});

describe("snapshot cache", () => {
  it("serves what it has and refreshes in the background when old", async () => {
    let now = 0;
    let loads = 0;
    const cache = new EngineSnapshotCache(async () => { loads++; return [CODEX]; }, 1_000, () => now);
    expect(cache.current()).toBeUndefined();
    await cache.refresh();
    expect(cache.current()).toEqual([CODEX]);
    const before = loads;
    now = 5_000;
    cache.note([CLAUDE]);
    expect(cache.current()).toEqual([CLAUDE]);
    now = 7_000;
    expect(cache.current()).toEqual([CLAUDE]);
    await cache.refresh();
    expect(loads).toBeGreaterThan(before);
    expect(cache.current()).toEqual([CODEX]);
  });
});

describe("needsWorkspaceFiles", () => {
  it("skips chat-only API drivers without native shell/file tools for engineering and repo-attached bots", () => {
    const zai = engine("zai", "openai-compat", { billing: "subscription" });
    const ollama = engine("ollamaCloud", "ollamaCloud");
    const claude = engine("claude", "claudeAgent");
    expect(needsWorkspaceFiles("engineering")).toBe(true);
    expect(needsWorkspaceFiles("writing", { repoIds: ["repo-1"] })).toBe(true);
    expect(needsWorkspaceFiles("writing")).toBe(false);

    const res = resolveLadder(
      [{ engine: "openai-compat" }, { engine: "ollamaCloud" }, { engine: "claudeAgent" }],
      { instanceId: "zai", model: "glm-5.3" },
      { candidates: [zai, ollama, claude], needsDelegation: false, needsWorkspaceFiles: true },
    );
    expect(res.choice?.selection.instanceId).toBe("claude");
    expect(res.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({ instanceId: "zai", reason: "no-file-tools" }),
      expect.objectContaining({ instanceId: "ollamaCloud", reason: "no-file-tools" }),
    ]));

    // Failover must also refuse falling onto a tool-less chat driver when the last coding engine rests.
    const failover = resolveFailover({
      ladder: [{ engine: "claudeAgent" }, { engine: "openai-compat" }, { engine: "ollamaCloud" }],
      failed: { instanceId: "claude", model: "claude-opus-5-5" },
      context: { candidates: [zai, ollama, claude], needsDelegation: false, needsWorkspaceFiles: true },
      tried: new Set(["claude"]),
      modelClass: "Mezcal",
      mayDrop: true,
      classOf: () => "Mezcal",
    });
    expect(failover.choice).toBeUndefined();
    expect(failover.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({ instanceId: "zai", reason: "no-file-tools" }),
      expect.objectContaining({ instanceId: "ollamaCloud", reason: "no-file-tools" }),
    ]));
  });
});


describe("cross-hosting-provider failover", () => {
  it("maps sibling drivers and display names to their canonical hosting company", () => {
    expect(hostingProvider(engine("claude", "claudeAgent"))).toBe("anthropic");
    expect(hostingProvider(engine("codex", "codex"))).toBe("openai");
    expect(hostingProvider(engine("openai-key", "openai-compat", { displayName: "OpenAI" }))).toBe("openai");
    expect(hostingProvider(engine("grok", "grokAgent"))).toBe("xai");
    expect(hostingProvider(engine("cursor", "cursorAgent"))).toBe("cursor");
    expect(inferHostingProviderFromError("The model is not supported when using Codex with a ChatGPT account")).toBe("openai");
    expect(inferHostingProviderFromError("Anthropic returned HTTP 529 overloaded")).toBe("anthropic");
  });

  it("skips sibling instances on the failed hosting company and jumps to a different hosting provider", () => {
    const claude1 = engine("claude", "claudeAgent");
    const claude2 = engine("claude-2", "claudeAgent", { displayName: "Claude 2" });
    const codex = engine("codex", "codex");
    const res = resolveFailover({
      ladder: [{ engine: "claude" }, { engine: "claude-2" }, { engine: "codex" }],
      failed: { instanceId: "claude", model: "claude-default" },
      context: { candidates: [claude1, claude2, codex], needsDelegation: false },
      tried: new Set(["claude"]),
      modelClass: "Mezcal",
      mayDrop: true,
      classOf: () => "Mezcal",
    });
    expect(res.choice?.selection.instanceId).toBe("codex");
  });

  it("avoids an underlying hosting company inferred from an Atomic Engine failure", () => {
    const atomic = engine("atomic-engine", "atomicEngine");
    const codex = engine("codex", "codex");
    const claude = engine("claude", "claudeAgent");
    const res = resolveFailover({
      ladder: [{ engine: "atomic-engine" }, { engine: "codex" }, { engine: "claude" }],
      failed: { instanceId: "atomic-engine", model: "atomic/auto" },
      context: { candidates: [atomic, codex, claude], needsDelegation: false },
      tried: new Set(["atomic-engine"]),
      modelClass: "Mezcal",
      mayDrop: true,
      classOf: () => "Mezcal",
      avoidProviders: new Set(["openai"]),
    });
    expect(res.choice?.selection.instanceId).toBe("claude");
  });

  it("falls back to another account on the same hosting company only when zero other providers are free", () => {
    const claude1 = engine("claude", "claudeAgent");
    const claude2 = engine("claude-2", "claudeAgent", { displayName: "Claude 2" });
    const res = resolveFailover({
      ladder: [{ engine: "claude" }, { engine: "claude-2" }],
      failed: { instanceId: "claude", model: "claude-default" },
      context: { candidates: [claude1, claude2], needsDelegation: false },
      tried: new Set(["claude"]),
      modelClass: "Mezcal",
      mayDrop: true,
      classOf: () => "Mezcal",
    });
    expect(res.choice?.selection.instanceId).toBe("claude-2");
  });

  it("does not avoid the bot's own hosting company during initial placement when tried is empty", () => {
    const grok = engine("grok", "grokAgent");
    const claude = engine("claude", "claudeAgent");
    const res = resolveFailover({
      ladder: [{ engine: "grokAgent" }, { engine: "claudeAgent" }],
      failed: { instanceId: "grok", model: "grok-default" },
      context: { candidates: [grok, claude], needsDelegation: false },
      tried: new Set(),
      modelClass: "Mezcal",
      mayDrop: true,
      classOf: () => "Mezcal",
    });
    expect(res.choice?.selection.instanceId).toBe("grok");
  });
});
