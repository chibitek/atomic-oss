import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";

// The store module touches window/localStorage at import time.
vi.hoisted(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
});
afterAll(() => vi.unstubAllGlobals());

const { TierLadderEditor, engineLabelMap, firstChoiceEntry, localOptionText, moveLadderEntry, payPerUseText, restHistoryText, tierEngineChoices } = await import("./EngineTiersSection");
const { accountChoiceEntry, anyAccountEntry } = await import("../../shared/engine-choices");

// Built from local-time parts so the expectations hold in any zone.
const now = new Date(2026, 8, 30, 12, 0).getTime();
const at = (hours: number, minutes = 0, day = 30) => new Date(2026, 8, day, hours, minutes).getTime();
const plain = (text: string) => text.replace(/\s/g, " ");

describe("rest history rows", () => {
  it("names the scope, model, the provider's words, the rest and the return", () => {
    const text = restHistoryText({
      instanceId: "hermes", label: "Hermes (deepinfra)", scope: "deepinfra", reason: "usage_limited", at: at(9), until: at(15),
      model: "kimi-k3", resetText: "resets 3pm (America/New_York)", resetStated: true, backAt: at(15, 2),
    }, now);
    expect(plain(text)).toBe("Hermes (deepinfra) on kimi-k3: Out of tokens, 9:00 AM · the provider said “resets 3pm (America/New_York)” · "
      + "resting until 3:00 PM · back at 3:02 PM");
  });

  it("says estimated when the provider named no time, and falls back to when it ended", () => {
    const text = restHistoryText({
      instanceId: "claude", label: "Claude", reason: "auth_failed", at: at(9, 0, 29), until: at(9, 30, 29), endedAt: at(9, 10, 29), endedBy: "signed-in",
    }, now);
    expect(plain(text)).toBe("Claude: Sign-in failed, Sep 29, 9:00 AM · resting until Sep 29, 9:30 AM (estimated) · back at Sep 29, 9:10 AM (signed in again)");
  });

  it("says a rolling window's end is the latest, and when a silent check found the engine free", () => {
    const text = restHistoryText({
      instanceId: "grok", label: "Grok", reason: "usage_limited", at: at(2, 33), until: at(2, 33, 31), model: "grok-4.7",
      resetText: "Usage resets over a rolling 24-hour window", resetStated: false, known: "probed", probes: 2, endedAt: at(9, 33), endedBy: "probe",
    }, now);
    expect(plain(text)).toBe("Grok on grok-4.7: Out of tokens, 2:33 AM · the provider said “Usage resets over a rolling 24-hour window” · "
      + "resting until Oct 1, 2:33 AM at the latest (checked sooner) · back at 9:33 AM (a check found it free again)");
  });
});

describe("pay-per-use rows", () => {
  it("shows an open episode in progress with its local-models window", () => {
    expect(plain(payPerUseText({ id: "a", startedAt: at(10), turns: 3, localUntil: at(15) }, now)))
      .toBe("Since 10:00 AM, in progress · turns on keys: 3 · on local models until 3:00 PM");
  });

  it("shows an ended episode and whether it was paused", () => {
    expect(plain(payPerUseText({ id: "b", startedAt: at(8), endedAt: at(9), turns: 1, pausedUntil: at(9) }, now)))
      .toBe("8:00 AM to 9:00 AM · turns on keys: 1 · paused");
    expect(plain(payPerUseText({ id: "c", startedAt: at(8), endedAt: at(9) }, now))).toBe("8:00 AM to 9:00 AM · turns on keys: 0");
  });
});

describe("local models in a bot's engine list", () => {
  it("names a usable one, and says why one is greyed", () => {
    expect(localOptionText({ instanceId: "atomic-engine", model: "ollama::qwen3:8b", label: "qwen3:8b (Atomic Engine)" })).toBe("qwen3:8b (Atomic Engine)");
    expect(localOptionText({ instanceId: "apple", model: "ollama::qwen3:8b", label: "qwen3:8b (Apple)", blocked: "delegate" }))
      .toBe("qwen3:8b (Apple): not available, this bot hands work to teammates, which this engine cannot do");
  });
});

describe("ladder ordering", () => {
  const entries = [{ engine: "a" }, { engine: "b" }, { engine: "c" }, { engine: "d" }];

  it("jumps directly to any position without repeated one-step moves", () => {
    expect(moveLadderEntry(entries, 3, 0).map((entry) => entry.engine)).toEqual(["d", "a", "b", "c"]);
    expect(moveLadderEntry(entries, 0, 3).map((entry) => entry.engine)).toEqual(["b", "c", "d", "a"]);
  });

  it("leaves invalid and same-position moves unchanged", () => {
    expect(moveLadderEntry(entries, 1, 1)).toEqual(entries);
    expect(moveLadderEntry(entries, -1, 2)).toEqual(entries);
  });
});

describe("provider choices", () => {
  const tierEngine = (instanceId: string, driverKind: string, label: string, models: string[], health: "ready" | "signed-out" | "unavailable" = "ready") =>
    ({ instanceId, driverKind, label, health, paid: false, models: models.map((id) => ({ id, label: id, paid: false })) });
  const instance = (instanceId: string, displayName: string, owner: "company" | "personal") =>
    ({ instanceId, displayName, owner, snapshot: { state: "available" as const }, models: { default: "", options: [] } });
  const names = (choices: ReturnType<typeof tierEngineChoices>) => choices.map((choice) => choice.available ? choice.label : `${choice.label} (${choice.reason})`);

  it("tags two Claude accounts Company and Personal from their owners", () => {
    const choices = tierEngineChoices(
      [tierEngine("claude", "claudeAgent", "Claude", ["sonnet"]), tierEngine("claude-2", "claudeAgent", "Personal", ["sonnet"])],
      [instance("claude", "Claude", "company"), instance("claude-2", "Personal", "personal")],
    );
    expect(names(choices)).toEqual(["Claude · Company", "Claude · Personal"]);
    expect(engineLabelMap(choices).get("claude-2")).toBe("Claude · Personal");
  });

  it("lists OpenCode with a Go plan and an OpenRouter key as two entries, each with only its own models", () => {
    const engines = [tierEngine("opencode", "opencodeGo", "OpenCode", ["opencode-go/glm-5.2", "openrouter/anthropic/claude-fable", "openrouter/openai/gpt-6-sol"])];
    const choices = tierEngineChoices(engines, [instance("opencode", "OpenCode", "company")]);
    expect(choices.map((choice) => [choice.label, choice.models])).toEqual([
      ["OpenCode Go", ["opencode-go/glm-5.2"]],
      ["OpenRouter", ["openrouter/anthropic/claude-fable", "openrouter/openai/gpt-6-sol"]],
    ]);
    // Nothing from a host OpenCode has no plan or key for.
    expect(choices.flatMap((choice) => choice.models).some((id) => id.startsWith("ollama-cloud/") || id.startsWith("openai/"))).toBe(false);
  });

  it("keeps a stored rung readable under its host", () => {
    const engines = [tierEngine("opencode", "opencodeGo", "OpenCode", ["opencode-go/glm-5.2", "openrouter/anthropic/claude-fable"])];
    const choices = tierEngineChoices(engines, [instance("opencode", "OpenCode", "company")], [{ engine: "opencode", model: "openrouter/x-ai/grok-9" }]);
    expect(choices.map((choice) => choice.label)).toEqual(["OpenCode Go", "OpenRouter"]);
  });

  it("puts what cannot run at the bottom of its group, with the reason", () => {
    const choices = tierEngineChoices(
      [tierEngine("droid", "droidAgent", "Droid", [], "unavailable"), tierEngine("pi", "piAgent", "pi", ["pi/a"]), tierEngine("atomic-engine", "customAcp", "Atomic Engine", ["auto"])],
      [],
    );
    expect(names(choices)).toEqual(["Atomic Engine", "pi", "Droid (Unavailable)"]);
  });

  it("adds the best unused model of the entry instead of a duplicate route", () => {
    const choice = { instanceId: "claude", models: ["sonnet", "opus"] };
    const classOf = (id: string) => (id === "opus" ? "Mezcal" as const : id === "sonnet" ? "Plata" as const : undefined);
    expect(firstChoiceEntry(choice, [], classOf)).toEqual({ engine: "claude", model: "opus" });
    expect(firstChoiceEntry(choice, [{ engine: "claude", model: "opus" }], classOf)).toEqual({ engine: "claude", model: "sonnet" });
    expect(firstChoiceEntry(choice, [{ engine: "claude", model: "OPUS" }, { engine: "claude", model: "sonnet" }], classOf)).toBeUndefined();
    expect(firstChoiceEntry({ instanceId: "pi", models: [] }, [])).toEqual({ engine: "pi" });
  });
});


describe("anyAccountEntry", () => {
  const engine = {
    instanceId: "claude-2", driverKind: "claudeAgent", label: "Personal", health: "ready", paid: false,
    models: [{ id: "sonnet", label: "sonnet", paid: false }, { id: "opus", label: "opus", paid: false }],
  };

  it("returns a specific-account rung to the driver, keeping its model", () => {
    expect(anyAccountEntry({ engine: "claude-2", model: "sonnet" }, engine, [])).toEqual({ engine: "claudeAgent", model: "sonnet" });
  });

  it("drops a model the driver no longer offers", () => {
    expect(anyAccountEntry({ engine: "claude-2", model: "legacy" }, engine, [])).toEqual({ engine: "claudeAgent" });
  });

  it("takes the driver's first free model when the route is already on the ladder", () => {
    expect(anyAccountEntry({ engine: "claude-2", model: "sonnet" }, engine, [{ engine: "claudeAgent", model: "sonnet" }]))
      .toEqual({ engine: "claudeAgent", model: "opus" });
    expect(anyAccountEntry({ engine: "claude-2" }, engine, [{ engine: "claudeAgent" }])).toEqual({ engine: "claudeAgent", model: "sonnet" });
  });

  it("leaves the rung unchanged when no free route is left or the engine is unknown", () => {
    const full = [{ engine: "claudeAgent" }, { engine: "claudeAgent", model: "sonnet" }, { engine: "claudeAgent", model: "opus" }];
    expect(anyAccountEntry({ engine: "claude-2" }, engine, full)).toBeUndefined();
    expect(anyAccountEntry({ engine: "claude-2" }, undefined, [])).toBeUndefined();
  });
});

describe("the Any account option of a ladder rung", () => {
  const engine = (instanceId: string, label: string) => ({
    instanceId, driverKind: "claudeAgent", label, health: "ready" as const, paid: false,
    models: [{ id: "sonnet", label: "sonnet", paid: false }, { id: "opus", label: "opus", paid: false }],
  });
  const engines = [engine("claude", "Claude"), engine("claude-2", "Personal")];
  const instances = [
    { instanceId: "claude", driverKind: "claudeAgent", displayName: "Claude", owner: "company" as const, snapshot: { state: "available" as const }, models: { default: "", options: [] } },
    { instanceId: "claude-2", driverKind: "claudeAgent", displayName: "Personal", owner: "personal" as const, snapshot: { state: "available" as const }, models: { default: "", options: [] } },
  ];
  const noop = () => {};
  const renderRungs = (entries: Array<{ engine: string; model?: string }>) =>
    renderToStaticMarkup(createElement(TierLadderEditor, {
      tierView: {
        tier: "orchestrator", modelClass: "Plata", classCustom: false, custom: true,
        ladder: entries.map((entry) => ({ ...entry, label: "", health: "ready" as const, paid: false })),
      },
      engines, instances, entries, saving: false, onEntries: noop, onSave: noop, onReset: noop, onClass: noop,
    }));

  it("stays selectable on a specific-account rung, named after the brand", () => {
    const markup = renderRungs([{ engine: "claude-2", model: "sonnet" }]);
    expect(markup).toContain("Claude · Any account");
    // the rung itself still shows its account entry, not the Any option
    expect(markup).toContain("Claude · Personal");
  });

  it("keeps naming a driver rung as before", () => {
    expect(renderRungs([{ engine: "claudeAgent", model: "sonnet" }])).toContain("Claude · Any account");
  });
});

describe("accountChoiceEntry", () => {
  const engine = { driverKind: "claudeAgent", models: [{ id: "sonnet" }, { id: "opus" }] };

  it("names the driver for Default account, and marks only the choice a person made", () => {
    expect(accountChoiceEntry("default", { engine: "claude-2", model: "sonnet" }, engine, [], "sonnet")).toEqual({ engine: "claudeAgent", model: "sonnet" });
    expect(accountChoiceEntry("any", { engine: "claude-2", model: "sonnet" }, engine, [], "sonnet")).toEqual({ engine: "claudeAgent", model: "sonnet", anyAccount: true });
    expect(accountChoiceEntry("subscription", { engine: "claude-2", model: "sonnet" }, engine, [], "sonnet"))
      .toEqual({ engine: "claudeAgent", model: "sonnet", anySubscription: true });
  });

  it("gives an Any subscription rung the model shown when the rung named none", () => {
    expect(accountChoiceEntry("subscription", { engine: "claudeAgent" }, engine, [], "opus")).toEqual({ engine: "claudeAgent", model: "opus", anySubscription: true });
    expect(accountChoiceEntry("subscription", { engine: "claudeAgent" }, engine, [], "")).toEqual({ engine: "claudeAgent" });
    expect(accountChoiceEntry("subscription", { engine: "claudeAgent" }, undefined, [], "opus")).toBeUndefined();
  });
});
