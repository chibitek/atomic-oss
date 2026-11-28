import { describe, expect, it } from "vitest";

import {
  accountsToName, choiceFor, engineChoices, engineLabels, groupEngineChoices, isNousPortal, modelHost, personGivenName, type ChoiceEngine,
} from "./engine-choices.ts";

const engine = (instanceId: string, driverKind: string, displayName: string, extra: Partial<ChoiceEngine> = {}): ChoiceEngine =>
  ({ instanceId, driverKind, displayName, owner: "company", models: [{ id: `${instanceId}-model` }], ...extra });

/** The engine list from Erick's screenshot of the Orchestrator ladder (2026-10-23). */
export const ERICK_ENGINES: ChoiceEngine[] = [
  engine("grok", "grokAgent", "Grok"),
  engine("kimi", "kimiAgent", "Kimi"),
  engine("droid", "droidAgent", "Droid", { available: false, reason: "Unavailable" }),
  engine("cursor", "cursorAgent", "Cursor"),
  engine("claude", "claudeAgent", "Claude"),
  engine("codex", "codex", "Codex"),
  engine("antigravity", "antigravityAgent", "Antigravity"),
  engine("opencode", "opencodeGo", "OpenCode", { models: [
    { id: "opencode-go/glm-5.2" }, { id: "openrouter/anthropic/claude-fable" }, { id: "openai/gpt-6-sol" }, { id: "ollama-cloud/gemma4:31b" },
  ] }),
  engine("openai-compat", "openai-compat", "OpenAI-compatible (Ollama by default)", { available: false, reason: "Unavailable" }),
  engine("mistral", "mistral", "Mistral (API)"),
  engine("qwen", "qwenAgent", "Qwen"),
  engine("hermes", "hermesAgent", "Hermes", { models: [{ id: "hermes-default", provider: "nous" }, { id: "nous:Hermes-4-405B" }, { id: "nous:openai/gpt-6-sol" }] }),
  engine("pi", "piAgent", "pi"),
  engine("atomic-engine", "customAcp", "Atomic Engine"),
  engine("claude-personal", "claudeAgent", "Personal", { owner: "personal" }),
  engine("ollamaCloud", "ollamaCloud", "Ollama Cloud", { available: false, reason: "Unavailable" }),
  engine("appleIntelligence", "appleIntelligence", "Apple Intelligence (on this Mac)"),
  engine("chibitek", "openai-compat", "ChibitekTeam"),
  engine("ollama-key", "ollamaCloud", "Ollama Cloud", { providerAccount: { provider: "ollamaCloud", label: "Ollama Cloud", kind: "apiKey" } }),
  engine("opencode-go", "opencodeGo", "OpenCode Go", {
    providerAccount: { provider: "opencodeGo", label: "OpenCode Go", kind: "apiKey" }, models: [{ id: "opencode-go/kimi-k3" }],
  }),
  engine("grok-personal", "grokAgent", "Personal", { owner: "personal" }),
];

const render = (engines: readonly ChoiceEngine[]) => groupEngineChoices(engineChoices(engines))
  .map(({ group, choices }) => [group, choices.map((choice) => `${choice.label}${choice.available ? "" : ` (${choice.reason})`}`)]);

describe("engine choices", () => {
  it("groups, names and orders Erick's engines", () => {
    expect(render(ERICK_ENGINES)).toEqual([
      ["subscriptions", ["Claude · Company", "Claude · Personal", "ChatGPT", "Gemini", "Grok · Company", "Grok · Personal", "Kimi", "Qwen", "Cursor", "Nous Research"]],
      ["flatPlans", ["ChibitekTeam", "Ollama Cloud", "Ollama Cloud (OpenCode)", "OpenCode Go", "OpenAI-compatible endpoint (Unavailable)"]],
      ["apiKeys", ["Mistral", "OpenAI", "OpenRouter"]],
      ["local", ["Apple Intelligence"]],
      ["atomic", ["Atomic Engine", "pi", "Droid (Unavailable)"]],
    ]);
  });

  it("never shows a driver id or the same word twice", () => {
    for (const choice of engineChoices(ERICK_ENGINES)) {
      expect(choice.label).not.toMatch(/droidAgent|grokAgent|claudeAgent|opencodeGo|hermesAgent|^mistral|openai-compat/);
      const words = choice.label.toLowerCase().split(/[\s·()]+/).filter(Boolean);
      expect(new Set(words).size, choice.label).toBe(words.length);
    }
  });

  it("shows an unconfigured slot only when no working account of that provider exists", () => {
    const labels = engineChoices(ERICK_ENGINES).map((choice) => choice.label);
    expect(labels.filter((label) => label === "Ollama Cloud")).toHaveLength(1);
    expect(engineChoices([engine("ollamaCloud", "ollamaCloud", "Ollama Cloud", { available: false, reason: "Add a key" })]).map((choice) => choice.label))
      .toEqual(["Ollama Cloud"]);
  });

  it("puts what cannot run at the bottom of its group, with the reason", () => {
    const choices = engineChoices([
      engine("a", "claudeAgent", "Claude", { available: false, reason: "Signed out" }),
      engine("b", "codex", "Codex"),
    ]);
    expect(choices.map((choice) => [choice.label, choice.available, choice.reason])).toEqual([["ChatGPT", true, undefined], ["Claude", false, "Signed out"]]);
  });

  it("tags two accounts of one provider Company and Personal", () => {
    const labels = engineChoices([
      engine("c1", "claudeAgent", "Claude"),
      engine("c2", "claudeAgent", "Claude", { owner: "personal" }),
    ]).map((choice) => choice.label);
    expect(labels).toEqual(["Claude · Company", "Claude · Personal"]);
  });

  it("tells two accounts of the same owner apart by their names or emails", () => {
    expect(engineChoices([
      engine("c1", "claudeAgent", "Claude Work"),
      engine("c2", "claudeAgent", "Claude", { account: { email: "erick@example.com" } }),
    ]).map((choice) => [choice.label, choice.needsName])).toEqual([["Claude · erick@example.com", false], ["Claude · Work", false]]);
  });

  it("asks for names when two of the same owner have nothing to tell them apart", () => {
    const choices = engineChoices([engine("c1", "claudeAgent", "Claude"), engine("c2", "claudeAgent", "Claude subscription")]);
    expect(choices.every((choice) => choice.needsName)).toBe(true);
    expect(accountsToName(choices)).toEqual([{ brand: "Claude", count: 2 }]);
  });

  it("keeps three accounts' own labels and asks to name the unnamed ones", () => {
    const choices = engineChoices([
      engine("c1", "claudeAgent", "Claude Work"),
      engine("c2", "claudeAgent", "Claude", { owner: "personal" }),
      engine("c3", "claudeAgent", "Claude", { account: { email: "team@example.invalid" } }),
    ]);
    expect(choices.map((choice) => [choice.label, choice.needsName])).toEqual([
      ["Claude · Personal", true], ["Claude · team@example.invalid", true], ["Claude · Work", false],
    ]);
    expect(accountsToName(choices)).toEqual([{ brand: "Claude", count: 3 }]);
    const named = engineChoices([
      engine("c1", "claudeAgent", "Work"), engine("c2", "claudeAgent", "Home"), engine("c3", "claudeAgent", "Studio"),
    ]);
    expect(accountsToName(named)).toEqual([]);
  });

  it("splits a multi-company harness into one entry per host, each with only its own models", () => {
    const choices = engineChoices([engine("opencode", "opencodeGo", "OpenCode", { models: [
      { id: "opencode-go/glm-5.2" }, { id: "opencode-go/kimi-k3" }, { id: "openrouter/anthropic/claude-fable" }, { id: "openrouter/openai/gpt-6-sol" },
    ] })]);
    expect(choices.map((choice) => [choice.label, choice.group, choice.models])).toEqual([
      ["OpenCode Go", "flatPlans", ["opencode-go/glm-5.2", "opencode-go/kimi-k3"]],
      ["OpenRouter", "apiKeys", ["openrouter/anthropic/claude-fable", "openrouter/openai/gpt-6-sol"]],
    ]);
    // A host the person has no plan or key for never gets an entry.
    expect(choices.some((choice) => choice.host === "openai" || choice.host === "ollama-cloud")).toBe(false);
  });

  it("finds a stored rung's entry from its model's host", () => {
    const engines = [engine("opencode", "opencodeGo", "OpenCode", { models: [{ id: "opencode-go/glm-5.2" }, { id: "openrouter/anthropic/claude-fable" }] })];
    const choices = engineChoices(engines);
    expect(choiceFor(choices, engines[0], "opencode", "openrouter/anthropic/claude-fable")?.label).toBe("OpenRouter");
    // A model the catalog no longer lists still lands under its host.
    expect(choiceFor(choices, engines[0], "opencode", "openrouter/x-ai/grok-9")?.label).toBe("OpenRouter");
    expect(choiceFor(choices, engines[0], "opencode")?.label).toBe("OpenCode Go");
  });

  it("names local model servers and says which engine runs them when two do", () => {
    const choices = engineChoices([
      engine("atomic-engine", "customAcp", "Atomic Engine", { models: [{ id: "atomic/auto" }, { id: "ollama::llama4" }] }),
      engine("hermes", "hermesAgent", "Hermes", { models: [{ id: "ollama::llama4" }, { id: "lmstudio::qwen4" }] }),
    ]);
    expect(choices.filter((choice) => choice.group === "local").map((choice) => choice.label))
      .toEqual(["LM Studio", "Ollama (Atomic Engine)", "Ollama (Hermes)"]);
  });

  it("calls a Hermes signed in to Nous Portal Nous Research, and OpenRouter Hermes OpenRouter", () => {
    expect(isNousPortal("hermesAgent", [{ id: "nous:Hermes-4-405B" }])).toBe(true);
    expect(isNousPortal("hermesAgent", [{ id: "hermes-default", provider: "nous" }])).toBe(true);
    expect(isNousPortal("hermesAgent", [{ id: "openrouter:qwen/qwen3.8-max" }])).toBe(false);
    expect(isNousPortal("piAgent", [{ id: "nous:Hermes-4-405B" }])).toBe(false);
    const choices = engineChoices([engine("hermes", "hermesAgent", "Hermes", { models: [{ id: "nous:Hermes-4-405B" }, { id: "openrouter:qwen/qwen3.8-max" }] })]);
    expect(choices.map((choice) => [choice.label, choice.group])).toEqual([["Nous Research", "subscriptions"], ["OpenRouter", "apiKeys"]]);
    expect(modelHost("hermesAgent", { id: "custom:ollama:llama" })).toBeUndefined();
  });

  it("gives one label per engine for single-name places", () => {
    const labels = engineLabels(ERICK_ENGINES);
    expect(labels.get("codex")).toBe("ChatGPT");
    expect(labels.get("claude-personal")).toBe("Claude · Personal");
    expect(labels.get("hermes")).toBe("Nous Research");
    expect(labels.get("mistral")).toBe("Mistral");
  });

  it("reads a person's own account name out of the display name", () => {
    expect(personGivenName({ displayName: "Claude Work" }, "Claude")).toBe("Work");
    expect(personGivenName({ displayName: "Claude subscription" }, "Claude")).toBeUndefined();
    expect(personGivenName({ displayName: "OpenCode Go", providerAccount: { provider: "opencodeGo", label: "OpenCode Go", kind: "apiKey" } }, "OpenCode Go")).toBeUndefined();
  });
});
