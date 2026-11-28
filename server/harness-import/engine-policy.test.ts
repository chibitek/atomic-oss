import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import type { ModelSelection } from "../../shared/wire.ts";
import { applyImport, buildPreview, convertForApp, parseSelection, SelectionMismatch } from "./apply.ts";
import { chooseEngine, engineIntent, engineOptions, harnessForName, localModel, modelBilling, modelProvider, newBotSelection, paidCandidate, perTokenModel,
  type EngineCandidate } from "./engine-policy.ts";
import { fakeImportDeps, makeGrokFixture } from "./test-fixtures.ts";

const engine = (instanceId: string, driverKind: string, extra: Partial<EngineCandidate> = {}): EngineCandidate => ({
  instanceId,
  driverKind,
  displayName: instanceId,
  snapshot: { state: "available", authenticated: true },
  models: { default: `${instanceId}-default`, options: [{ id: `${instanceId}-default`, label: "default" }] },
  capabilities: { agentsMcp: true },
  ...extra,
});

const ATOMIC = engine("atomic-engine", "customAcp", { displayName: "Atomic Engine" });
const CLAUDE = engine("claudeAgent", "claudeAgent", { displayName: "Claude" });
const CODEX = engine("codex", "codex", { displayName: "Codex" });
const GROK = engine("grokAgent", "grokAgent", { displayName: "Grok" });
const GATEWAY = engine("gateway", "openai-compat", { displayName: "Chibitek Gateway" });
const OLLAMA = engine("ollamaCloud", "ollamaCloud", {
  displayName: "Ollama Cloud",
  models: { default: "gpt-oss:120b", options: [{ id: "gpt-oss:120b", label: "gpt-oss" }, { id: "glm-4.6", label: "GLM 4.6" }] },
});

describe("engine intent", () => {
  it("reads the job from the name and title before the instructions", () => {
    expect(engineIntent({ chiefOfStaff: true, name: "Chief of Staff", title: "", persona: "" })).toBe("orchestrator");
    expect(engineIntent({ chiefOfStaff: false, name: "Research", title: "", persona: "Open pull requests on GitHub." })).toBe("research");
    expect(engineIntent({ chiefOfStaff: false, name: "Engineering", title: "", persona: "" })).toBe("engineering");
    expect(engineIntent({ chiefOfStaff: false, name: "Ops", title: "", persona: "Review each pull request." })).toBe("engineering");
    expect(engineIntent({ chiefOfStaff: false, name: "Finance", title: "", persona: "Chase invoices." })).toBe("writing");
    expect(engineIntent({ chiefOfStaff: false, name: "T3 Board", title: "", persona: "" })).toBe("routine");
    expect(engineIntent({ chiefOfStaff: false, name: "Assistant", title: "", persona: "Set reminders and watch the inbox." })).toBe("writing");
  });
});

describe("engine choice", () => {
  it("puts the orchestrator on Atomic Engine and never on one that cannot delegate", () => {
    expect(chooseEngine("orchestrator", [CLAUDE, ATOMIC])?.selection.instanceId).toBe("atomic-engine");
    const noDelegate = engine("claudeAgent", "claudeAgent", { capabilities: { agentsMcp: false } });
    expect(chooseEngine("orchestrator", [noDelegate, CODEX])?.selection.instanceId).toBe("codex");
    expect(chooseEngine("orchestrator", [noDelegate])).toBeUndefined();
  });

  it("sends research to Grok and everything else down the subscription order", () => {
    const all = [GATEWAY, OLLAMA, GROK, CODEX, CLAUDE, ATOMIC];
    expect(chooseEngine("research", all)?.selection.instanceId).toBe("grokAgent");
    expect(chooseEngine("engineering", all)?.selection.instanceId).toBe("claudeAgent");
    expect(chooseEngine("writing", all)?.selection.instanceId).toBe("claudeAgent");
    expect(chooseEngine("research", [CODEX, CLAUDE])?.selection.instanceId).toBe("claudeAgent");
  });

  it("uses pay per token only when no subscription engine is ready", () => {
    const signedOut = engine("claudeAgent", "claudeAgent", { snapshot: { state: "available", authenticated: false } });
    const apiKey = engine("codex", "codex", { snapshot: { state: "available", authenticated: true, account: { method: "api-key" } } });
    expect(chooseEngine("writing", [GATEWAY, signedOut, apiKey, OLLAMA])?.selection).toEqual({ instanceId: "ollamaCloud", model: "glm-4.6" });
    const pick = chooseEngine("writing", [GATEWAY, signedOut, apiKey]);
    expect(pick).toMatchObject({ paid: true, selection: { instanceId: "codex" } });
    expect(chooseEngine("writing", [signedOut])).toBeUndefined();
  });

  it("labels pay per token only on evidence, and ranks other engines after the subscription list", () => {
    const cursor = engine("cursor", "cursorAgent", { displayName: "Cursor" });
    const mistral = engine("mistral", "mistral", { displayName: "Mistral (API)", snapshot: { state: "available", authenticated: true, billing: "metered" } });
    expect(engineOptions([cursor, mistral, GATEWAY, CODEX]).map((option) => option.label)).toEqual([
      "Codex",
      "Cursor",
      "Mistral (API), pay per token",
      "Chibitek Gateway, pay per token",
    ]);
    expect(chooseEngine("writing", [cursor, GATEWAY])?.selection.instanceId).toBe("cursor");
  });

  it("lists GLM separately from Ollama Cloud's default model", () => {
    expect(engineOptions([OLLAMA, GATEWAY, CLAUDE]).map((option) => [option.id, option.label])).toEqual([
      ["claudeAgent", "Claude"],
      ["ollamaCloud#glm-4.6", "GLM (Ollama Cloud)"],
      ["ollamaCloud", "Ollama Cloud"],
      ["gateway", "Chibitek Gateway, pay per token"],
    ]);
  });
});

describe("in-app import engines", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function fakeDeps(engines: EngineCandidate[]) {
    const created: Array<{ name: string; modelSelection?: ModelSelection; enginePin?: boolean }> = [];
    const deps = fakeImportDeps({
      createBot: (profile) => {
        created.push({ name: profile.name ?? "", modelSelection: profile.modelSelection, enginePin: profile.enginePin });
        return { id: `bot-${created.length}`, name: profile.name ?? "" };
      },
      defaultSelection: async () => ({ instanceId: "fallback", model: "fallback" }),
      engines: async () => engines,
    });
    return { deps, created };
  }

  const converted = () => {
    const root = makeGrokFixture();
    roots.push(root);
    return { root, result: convertForApp(root) };
  };

  it("previews each bot's engine and applies it, with overrides", async () => {
    const { root, result } = converted();
    const engines = [CLAUDE, CODEX, GROK, ATOMIC, GATEWAY];
    const { deps, created } = fakeDeps(engines);
    const preview = buildPreview(result, root, deps, engines);
    const byName = Object.fromEntries(preview.bots.map((bot) => [bot.sourceName, bot.engineId]));
    expect(byName).toMatchObject({ "Chief of Staff": "atomic-engine", Research: "grokAgent", Engineering: "claudeAgent" });
    expect(preview.engines.at(-1)).toEqual({ id: "gateway", label: "Chibitek Gateway, pay per token", paid: true });

    const engineering = preview.bots.find((bot) => bot.sourceName === "Engineering")!.key;
    const bots = preview.bots.map((bot) => bot.key);
    const out = await applyImport(result, { bots, skills: [], routines: [], engines: { [engineering]: "codex" } }, deps);
    const chosen = Object.fromEntries(created.map((bot) => [bot.name, bot.modelSelection?.instanceId]));
    expect(chosen).toMatchObject({ Chibi: "atomic-engine", Research: "grokAgent", Engineering: "codex" });
    expect(out.needsAttention.engines).toEqual([]);
  });

  it("puts a bot named after an engine on it, pinned", async () => {
    const { root, result } = converted();
    const engineering = result.report.bots.find((bot) => bot.sourceName === "Engineering")!;
    engineering.sourceName = "Codex";
    const engines = [CLAUDE, CODEX, GROK, ATOMIC];
    const { deps, created } = fakeDeps(engines);
    expect(buildPreview(result, root, deps, engines).bots.find((bot) => bot.key === engineering.key)!.engineId).toBe("codex");
    await applyImport(result, { bots: result.report.bots.map((bot) => bot.key), skills: [], routines: [] }, deps);
    const codex = created.find((bot) => bot.modelSelection?.instanceId === "codex");
    expect(codex?.enginePin).toBe(true);
    expect(created.filter((bot) => bot.enginePin)).toHaveLength(1);
  });

  it("falls back to the saved default and asks for attention when nothing is ready", async () => {
    const { result } = converted();
    const { deps, created } = fakeDeps([]);
    const out = await applyImport(result, { bots: result.report.bots.map((bot) => bot.key), skills: [], routines: [] }, deps);
    expect(created.every((bot) => bot.modelSelection?.instanceId === "fallback")).toBe(true);
    expect(out.needsAttention.engines).toHaveLength(created.length);
  });

  it("refuses an engine that is not ready", async () => {
    const { result } = converted();
    const { deps } = fakeDeps([CLAUDE]);
    const key = result.report.bots[0]!.key;
    await expect(applyImport(result, { bots: [key], skills: [], routines: [], engines: { [key]: "codex" } }, deps))
      .rejects.toBeInstanceOf(SelectionMismatch);
  });

  it("validates the engine map shape", () => {
    expect(parseSelection({ selection: { bots: ["a"], engines: { a: "claudeAgent" } } })).toEqual({
      ok: true,
      selection: { bots: ["a"], skills: [], routines: [], engines: { a: "claudeAgent" } },
    });
    expect(parseSelection({ selection: { bots: ["a"], engines: ["claudeAgent"] } }).ok).toBe(false);
    expect(parseSelection({ selection: { bots: ["a"], engines: { a: 3 } } }).ok).toBe(false);
  });
});

describe("new bot engine", () => {
  const researcher = { name: "Scout", title: "Market research", persona: "Track competitor news." };
  const writer = { name: "Writer", title: "Copywriter", persona: "Draft newsletters." };
  const gatewayDefault: ModelSelection = { instanceId: "gateway", model: "gateway-default" };

  it("keeps the workspace default while it is a ready subscription engine", () => {
    const codexDefault: ModelSelection = { instanceId: "codex", model: "codex-default", effort: "low" };
    expect(newBotSelection(researcher, codexDefault, [ATOMIC, CLAUDE, CODEX, GROK, GATEWAY])).toEqual(codexDefault);
  });

  it("replaces a pay-per-token default with the subscription engine for the job", () => {
    expect(newBotSelection(researcher, gatewayDefault, [ATOMIC, CLAUDE, GROK, GATEWAY])).toEqual({ instanceId: "grokAgent", model: "grokAgent-default" });
    expect(newBotSelection(writer, gatewayDefault, [ATOMIC, CLAUDE, GROK, GATEWAY])).toEqual({ instanceId: "claudeAgent", model: "claudeAgent-default" });
  });

  it("keeps a default that does not bill per token, and a paid one when nothing signed in is better", () => {
    const signedOut = engine("claudeAgent", "claudeAgent", { snapshot: { state: "available", authenticated: false } });
    const claudeDefault: ModelSelection = { instanceId: "claudeAgent", model: "claudeAgent-default" };
    expect(newBotSelection(writer, claudeDefault, [signedOut, CODEX])).toEqual(claudeDefault);
    const unknownAuth = engine("qwenAgent", "qwenAgent", { snapshot: { state: "available" } });
    expect(newBotSelection(writer, gatewayDefault, [unknownAuth, GATEWAY])).toEqual(gatewayDefault);
    expect(newBotSelection(writer, gatewayDefault, [GATEWAY])).toEqual(gatewayDefault);
    expect(newBotSelection(writer, gatewayDefault, [])).toEqual(gatewayDefault);
  });
});

describe("bots named after an engine", () => {
  const KIMI_OUT = engine("kimi", "kimiAgent", { snapshot: { state: "available", authenticated: false } });

  it("matches whole names only", () => {
    const all = [CLAUDE, CODEX, GROK, ATOMIC];
    expect(harnessForName("Codex", all)).toEqual({ instanceId: "codex", model: "codex-default" });
    expect(harnessForName(" chat-GPT ", all)?.instanceId).toBe("codex");
    expect(harnessForName("GROK", all)?.instanceId).toBe("grokAgent");
    expect(harnessForName("Claude", all)?.instanceId).toBe("claudeAgent");
    expect(harnessForName("Atomic Engine", all)?.instanceId).toBe("atomic-engine");
    expect(harnessForName("Codex Reviewer", all)).toBeUndefined();
    expect(harnessForName("Grok Research", all)).toBeUndefined();
    expect(harnessForName("Scout", all)).toBeUndefined();
  });

  it("prefers a signed-in engine, then an installed one, and is undefined when absent", () => {
    const codexOut = engine("codex-2", "codex", { snapshot: { state: "available", authenticated: false } });
    expect(harnessForName("codex", [codexOut, CODEX])?.instanceId).toBe("codex");
    expect(harnessForName("codex", [codexOut])?.instanceId).toBe("codex-2");
    expect(harnessForName("Kimi", [KIMI_OUT])?.instanceId).toBe("kimi");
    expect(harnessForName("Kimi", [engine("kimi", "kimiAgent", { snapshot: { state: "unavailable" } })])).toBeUndefined();
    expect(harnessForName("Grok", [CLAUDE, CODEX])).toBeUndefined();
    expect(harnessForName("Gemini", [engine("antigravity", "antigravityAgent")])?.instanceId).toBe("antigravity");
  });
});

describe("billing", () => {
  const metered = { state: "available" as const, authenticated: true, billing: "metered" as const };

  it("reads a provider account's billing before the driver: a flat plan through a key is a subscription", () => {
    expect(paidCandidate(engine("qwen-plan", "openai-compat", { billing: "subscription", snapshot: metered }))).toBe(false);
    expect(paidCandidate(engine("openai", "openai-compat", { billing: "payPerUse", snapshot: metered }))).toBe(true);
    expect(paidCandidate(engine("anthropic", "claudeAgent", { billing: "payPerUse" }))).toBe(true);
    // Unknown account: the driver and snapshot decide, as before.
    expect(paidCandidate(GATEWAY)).toBe(true);
    expect(paidCandidate(CLAUDE)).toBe(false);
    expect(paidCandidate(engine("claude", "claudeAgent", { snapshot: { state: "available", authenticated: true, account: { method: "api-key" } } }))).toBe(true);
    // Ollama Cloud is a flat plan used through a key, whatever its snapshot says.
    expect(paidCandidate({ ...OLLAMA, snapshot: metered })).toBe(false);
  });

  it("pays each model on a multi-provider engine as its provider is", () => {
    const hermes = engine("hermes", "hermesAgent");
    expect(modelProvider(hermes, "deepinfra:XiaomiMiMo/MiMo-V2.6-Pro")).toBe("deepinfra");
    expect(modelBilling(hermes, "deepinfra:XiaomiMiMo/MiMo-V2.6-Pro")).toBe("payPerUse");
    expect(modelBilling(hermes, "openrouter:qwen/qwen3.8-max")).toBe("payPerUse");
    for (const model of ["nous:xiaomi/mimo-v2.6-pro", "kimi-coding:kimi-k3", "opencode-go:mimo-v2.6-pro"]) expect(modelBilling(hermes, model)).toBe("subscription");
    for (const model of ["ollama:qwen3:8b", "custom:ollama:qwen3:8b", "ollama::qwen3:8b"]) expect(modelBilling(hermes, model)).toBe("local");
    // Ollama Cloud tags run on a plan, not on this machine.
    for (const model of ["ollama:glm-5.3:cloud", "ollama::gpt-oss:120b-cloud"]) expect(modelBilling(hermes, model)).toBe("subscription");
    // Hermes' own config default names no provider: only the engine can tell.
    expect(modelBilling(hermes, "hermes-default")).toBeUndefined();
    // A Z.ai key on the GLM Coding Plan endpoint: Hermes' catalog names the plan.
    expect(modelBilling(hermes, "zai:glm-5.3")).toBe("payPerUse");
    const zaiPlan = { ...hermes, models: { default: "zai:glm-5.3", options: [
      { id: "zai:glm-5.3", label: "GLM 5.3", provider: "zai-coding-plan" }, { id: "hermes-default", label: "Hermes", provider: "zai-coding-plan" },
    ] } };
    expect(modelProvider(zaiPlan, "zai:glm-5.3")).toBe("zai-coding-plan");
    expect(modelBilling(zaiPlan, "zai:glm-5.3")).toBe("subscription");
    expect(modelBilling(zaiPlan, "hermes-default")).toBeUndefined();
    // Atomic Engine runs the same ids.
    expect(perTokenModel(ATOMIC, "deepinfra:XiaomiMiMo/MiMo-V2.6-Pro")).toBe(true);
    // Other engines' ids are never read this way.
    expect(modelProvider(OLLAMA, "gpt-oss:120b")).toBeUndefined();
    expect(perTokenModel(engine("opencodeGo", "opencodeGo"), "opencode-go/mimo-v2.6-pro")).toBe(false);
  });

  it("knows a local model on any engine", () => {
    expect(localModel(engine("qwen", "qwenAgent"), "ollama::qwen3:8b")).toBe(true);
    expect(localModel(engine("hermes", "hermesAgent"), "lmstudio:gemma4")).toBe(true);
    expect(localModel(OLLAMA, "gpt-oss:120b")).toBe(false);
    expect(localModel(CLAUDE, undefined)).toBe(false);
  });
});
