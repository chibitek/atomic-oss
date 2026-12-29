import { Children, createElement, type ChangeEvent, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppState, Bot, InstanceInfo } from "@/state/store";
import type { EffortLevel } from "../../shared/wire";
import type { BotClassChoices } from "../../shared/engine-tiers";

// The picker reads the engine catalog off the store, and the store module
// touches window/localStorage at import time — the same shape
// ComputerPanel.browser.test.ts uses to render a store-backed component
// under vitest's "node" environment.
const fixture = vi.hoisted(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  return { instances: [] as InstanceInfo[], modelVariantSessions: {} as AppState["modelVariantSessions"], dispatch: vi.fn() };
});
vi.mock("@/state/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/store")>()),
  useStore: () => ({
    state: { instances: fixture.instances, modelVariantSessions: fixture.modelVariantSessions },
    dispatch: fixture.dispatch,
    refreshInstances: vi.fn(),
    refreshModels: vi.fn(),
  }),
}));

const { ClassMenu, ClaudeAccountSelect, DefaultActions, EffortRow, ModelEngineRail, ModelPicker, ModelVariantRow, modelSelectionForPick, nextPickerPane,
  pickerModeForClick } = await import("./ModelPicker");
const { setModelClassesReport } = await import("@/lib/model-classes");

afterAll(() => vi.unstubAllGlobals());

function engine(effortLevels?: readonly EffortLevel[]): InstanceInfo {
  return {
    instanceId: "codex",
    driverKind: "codex",
    displayName: "Codex",
    snapshot: { state: "available", version: "1.0.0" },
    models: { default: "gpt-5.6", options: [{ id: "gpt-5.6", label: "GPT-5.6" }] },
    ...(effortLevels ? { capabilities: { effortLevels } } : {}),
  };
}

function bot(effort?: EffortLevel): Bot {
  return {
    id: "atlas",
    threadId: "thread-atlas",
    name: "Atlas",
    title: "",
    description: "",
    notifications: true,
    color: "green",
    unread: false,
    modelSelection: { instanceId: "codex", model: "gpt-5.6", ...(effort ? { effort } : {}) },
    messages: [],
  };
}

/** Every effort button as rendered, with the state a screen reader announces. */
function levelButtons(markup: string): Array<{ label: string; pressed: boolean }> {
  return [...markup.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>([^<]+)</g)].map((match) => ({
    label: match[2],
    pressed: match[1] === "true",
  }));
}

function renderEffort(instances: InstanceInfo[], effort?: EffortLevel): string {
  fixture.instances = instances;
  return renderToStaticMarkup(createElement(EffortRow, { bot: bot(effort) }));
}

describe("EffortRow", () => {
  it("can apply effort to the pinned thread and bot default together", () => {
    fixture.instances = [engine(["high"])];
    const row = EffortRow({ bot: bot(), threadId: "thread-atlas", updateBotDefault: true })!;
    const levels = Children.toArray(row.props.children).at(-1) as ReactElement<{ children: ReactNode }>;
    const high = Children.toArray(levels.props.children)[1] as ReactElement<{ onClick: () => void }>;
    high.props.onClick();
    expect(fixture.dispatch).toHaveBeenLastCalledWith({ type: "setModel", botId: "atlas", threadId: "thread-atlas", updateBotDefault: true, selection: { instanceId: "codex", model: "gpt-5.6", effort: "high" } });
  });
  it("pins thread effort changes without changing profile defaults", () => {
    fixture.instances = [engine(["high"])];
    const row = EffortRow({ bot: bot(), threadId: "independent-thread" })!;
    const levels = Children.toArray(row.props.children).at(-1) as ReactElement<{ children: ReactNode }>;
    const high = Children.toArray(levels.props.children)[1] as ReactElement<{ onClick: () => void }>;
    high.props.onClick();
    expect(fixture.dispatch).toHaveBeenLastCalledWith({ type: "setModel", botId: "atlas", threadId: "independent-thread", selection: { instanceId: "codex", model: "gpt-5.6", effort: "high" } });
  });
  it("renders nothing for an engine that declares no effort levels", () => {
    expect(renderEffort([engine()])).toBe("");
    // an engine that declares an empty list is the same promise as none
    expect(renderEffort([engine([])])).toBe("");
    // and so is a bot whose engine is not in the catalog at all
    expect(renderEffort([])).toBe("");
  });

  it("offers only the levels the selected engine accepts, plus Default", () => {
    const markup = renderEffort([engine(["low", "medium", "high"])]);

    expect(levelButtons(markup).map((button) => button.label)).toEqual(["Default", "Low", "Medium", "High"]);
    // the server rejects a level its engine does not offer, so one that is
    // never shown is one that can never be persisted
    expect(markup).not.toContain(">X-High<");
    expect(markup).not.toContain(">Max<");
  });

  it("keeps Default and None apart — Default sends no level, None sends one", () => {
    const markup = renderEffort([engine(["none", "low"])]);

    expect(levelButtons(markup).map((button) => button.label)).toEqual(["Default", "None", "Low"]);
  });

  it("marks the active level, and Default when the bot carries no level", () => {
    const pressed = (markup: string) => levelButtons(markup).find((button) => button.pressed)?.label;

    expect(pressed(renderEffort([engine(["low", "high"])], "high"))).toBe("High");
    expect(pressed(renderEffort([engine(["low", "high"])]))).toBe("Default");
  });

  it("renames xhigh, the one level that does not capitalize cleanly", () => {
    expect(renderEffort([engine(["xhigh"])])).toContain(">X-High<");
  });
});


describe("OpenCode model variants", () => {
  const variants = [
    { id: "none", label: "None" }, { id: "minimal", label: "Minimal" },
    { id: "default", label: "Default" }, { id: "deep/custom", label: "Deep custom" },
  ];
  const opencode = (): InstanceInfo => ({ ...engine(), instanceId: "opencode", driverKind: "opencodeGo",
    capabilities: { modelVariants: true }, models: { default: "provider/model", options: [{ id: "provider/model", label: "Model", variants }] } });
  const selected = (variant?: string): Bot => ({ ...bot(), modelSelection: { instanceId: "opencode", model: "provider/model", ...(variant !== undefined ? { variant } : {}) } });
  beforeEach(() => { fixture.instances = [opencode()]; fixture.modelVariantSessions = {}; fixture.dispatch.mockClear(); });
  const render = (variant?: string) => renderToStaticMarkup(createElement(ModelVariantRow, { bot: selected(variant), threadId: "thread-atlas" }));

  it("offers exact advertised ids without assuming that omission means none or default", () => {
    const markup = render();
    expect(levelButtons(markup)).toEqual([
      { label: "None", pressed: false }, { label: "Minimal", pressed: false },
      { label: "OpenCode default", pressed: false }, { label: "Deep custom", pressed: false },
    ]);
    expect(markup).toContain("No variant selected.");
    expect(fixture.dispatch).not.toHaveBeenCalled();
    expect(levelButtons(render("none")).find((button) => button.pressed)?.label).toBe("None");
  });

  it.each(variants)("persists $id only to the pinned conversation and clears legacy effort", (option) => {
    const configured = selected();
    configured.modelSelection.effort = "high";
    const row = ModelVariantRow({ bot: configured, threadId: "independent-thread" })!;
    const group = Children.toArray(row.props.children).at(-1) as ReactElement<{ children: ReactNode }>;
    const button = Children.toArray(group.props.children)[variants.findIndex((candidate) => candidate.id === option.id)] as ReactElement<{ onClick: () => void }>;
    button.props.onClick();
    expect(fixture.dispatch).toHaveBeenLastCalledWith({ type: "setModel", botId: "atlas", threadId: "independent-thread",
      selection: { instanceId: "opencode", model: "provider/model", variant: option.id } });
  });

  it.each(["none", "default", "minimal", "removed"])("can clear %s to omission without asking for a default or none", (variant) => {
    const row = ModelVariantRow({ bot: selected(variant), threadId: "thread-atlas" })!;
    const clear = Children.toArray(row.props.children).find((child) =>
      typeof child === "object" && "type" in child && child.type === "button") as ReactElement<{ onClick: () => void; title: string }>;
    expect(clear.props.title).toContain("keeps its session or configured setting");
    clear.props.onClick();
    expect(fixture.dispatch).toHaveBeenLastCalledWith({ type: "setModel", botId: "atlas", threadId: "thread-atlas",
      selection: { instanceId: "opencode", model: "provider/model" } });
  });

  it("uses matching session choices, including an empty list, without changing the instance catalog", () => {
    fixture.modelVariantSessions["thread-atlas"] = { instanceId: "opencode", model: "provider/model", turnId: "turn", startedAt: "2026-09-15T00:00:00Z", acceptingUpdates: false,
      variants: { options: [{ id: "minimal", label: "Session minimal" }], currentValue: "minimal" } };
    expect(levelButtons(render()).map((button) => button.label)).toEqual(["Session minimal"]);
    expect(render()).toContain("No variant selected. Session: Session minimal.");
    expect(levelButtons(render()).some((button) => button.pressed)).toBe(false);
    expect(fixture.instances[0].models.options[0].variants).toEqual(variants);
    fixture.modelVariantSessions["thread-atlas"].variants = { options: [] };
    expect(render()).toBe("");
    expect(render("none")).toContain("is unavailable");
    expect(render("none")).not.toContain('aria-label="Reasoning variant"');
  });

  it("ignores another conversation, account, or model's session choices and preserves unavailable saved ids", () => {
    const session = { instanceId: "opencode", model: "provider/model", turnId: "turn", startedAt: "2026-09-15T00:00:00Z", acceptingUpdates: false, variants: { options: [] } };
    fixture.modelVariantSessions["other-thread"] = session;
    expect(levelButtons(render())).toHaveLength(4);
    fixture.modelVariantSessions["thread-atlas"] = { ...session, instanceId: "other-account" };
    expect(levelButtons(render())).toHaveLength(4);
    fixture.modelVariantSessions["thread-atlas"] = { ...session, model: "other-model" };
    expect(levelButtons(render())).toHaveLength(4);
    expect(render("removed")).toContain("Saved variant “removed” has not been checked in this session.");
    expect(fixture.dispatch).not.toHaveBeenCalled();
  });

  it("does not invent default or expose a control on a model without variants", () => {
    fixture.instances[0].models.options[0].variants = [{ id: "minimal", label: "Minimal" }];
    expect(levelButtons(render()).map((button) => button.label)).toEqual(["Minimal"]);
    fixture.instances[0].models.options[0].variants = [];
    expect(render()).toBe("");
    fixture.instances[0].capabilities = {};
    expect(render("none")).toBe("");
  });

  it("does not declare a saved default invalid on reload before ACP announces its choices", () => {
    fixture.instances[0].models.options[0].variants = [{ id: "minimal", label: "Minimal" }];
    const markup = render("default");
    expect(markup).toContain("has not been checked in this session");
    expect(markup).not.toContain("is unavailable");
    expect(levelButtons(markup).map((button) => button.label)).toEqual(["Minimal"]);
    expect(fixture.dispatch).not.toHaveBeenCalled();
  });

  it("keeps the saved choice after reload while allowing profile choices to update the profile", () => {
    expect(levelButtons(render("minimal")).find((button) => button.pressed)?.label).toBe("Minimal");
    const row = ModelVariantRow({ bot: selected(), updateBotDefault: true })!;
    const group = Children.toArray(row.props.children).at(-1) as ReactElement<{ children: ReactNode }>;
    (Children.toArray(group.props.children)[1] as ReactElement<{ onClick: () => void }>).props.onClick();
    expect(fixture.dispatch).toHaveBeenLastCalledWith({ type: "setModel", botId: "atlas", threadId: undefined, updateBotDefault: true,
      selection: { instanceId: "opencode", model: "provider/model", variant: "minimal" } });
  });

  it("drops an opaque variant when switching models/accounts but keeps it when reselecting the same model", () => {
    const selection = selected("minimal").modelSelection;
    expect(modelSelectionForPick(selection, opencode(), "provider/other")).toEqual({ instanceId: "opencode", model: "provider/other" });
    expect(modelSelectionForPick(selection, { ...opencode(), instanceId: "other" }, "provider/model")).toEqual({ instanceId: "other", model: "provider/model" });
    expect(modelSelectionForPick(selection, opencode(), "provider/model")).toEqual(selection);
    expect(modelSelectionForPick({ ...selection, effort: "high" }, opencode(), "provider/other")).not.toHaveProperty("effort");
    expect(modelSelectionForPick(bot("high").modelSelection, engine(["high"]), "other")).toEqual({ instanceId: "codex", model: "other", effort: "high" });
  });
});

describe("ModelPicker trigger", () => {
  const renderTrigger = (effort?: EffortLevel) => {
    fixture.instances = [engine(["low", "high"])];
    return renderToStaticMarkup(createElement(ModelPicker, { bot: bot(effort) }));
  };

  /** The visible effort suffix, not the tooltip that also names the level. */
  const effortChip = (markup: string) =>
    markup.match(/<span data-model-effort[^>]*>(.*?)<\/span>/s)?.[1].replace(/<!--.*?-->/g, "").trim();

  it("names the thread in busy header help and the bot in profile settings", () => {
    fixture.instances = [engine()];
    for (const threadId of ["independent-thread", undefined]) {
      const markup = renderToStaticMarkup(createElement(ModelPicker, { bot: { ...bot(), busy: true }, threadId }));
      expect(markup).toContain(`Stop this ${threadId ? "thread" : "bot"}&#x27;s turn before changing its model`);
    }
  });

  it("shows the model and its effort together in the header", () => {
    const markup = renderTrigger("high");

    expect(markup).toContain("GPT-5.6");
    expect(effortChip(markup)).toBe("· High");
    expect(markup).toContain("Codex · GPT-5.6 · High effort");
  });

  it("says nothing about effort when the bot sends no level", () => {
    const markup = renderTrigger();

    expect(markup).toContain("GPT-5.6");
    expect(effortChip(markup)).toBeUndefined();
    expect(markup).not.toContain("effort");
    expect(markup).toContain("@max-4xl/chathead:size-[30px]");
    expect(markup).not.toContain("data-model-account-compact");
  });

  it("visibly identifies the selected account when Claude has multiple instances", () => {
    fixture.instances = [
      { ...engine(), instanceId: "claude-personal", driverKind: "claudeAgent", displayName: "Personal" },
      { ...engine(), instanceId: "claude-work", driverKind: "claudeAgent", displayName: "Work" },
    ];
    const markup = renderToStaticMarkup(createElement(ModelPicker, {
      bot: { ...bot(), modelSelection: { instanceId: "claude-work", model: "gpt-5.6" } },
    }));
    expect(markup).toMatch(/<span data-model-account[^>]*>Work · <\/span>/);
    expect(markup).not.toMatch(/<span data-model-account[^>]*>Personal/);
    // The account remains a compact-only sibling of the hidden model label,
    // and its button no longer squeezes into the icon-only 30px square.
    expect(markup).toMatch(/<span data-model-account-compact="true" class="hidden max-w-20 truncate @max-4xl\/chathead:inline">Work<\/span><span class="[^"]*@max-4xl\/chathead:hidden"/);
    expect(markup).not.toContain("@max-4xl/chathead:size-[30px]");
  });
});

describe("ModelPicker class chip", () => {
  const astra: InstanceInfo = {
    ...engine(["low", "medium", "high"]),
    models: { default: "gpt-6-astra", options: [{ id: "gpt-6-astra", label: "GPT-6 Astra" }, { id: "gpt-6-sol", label: "GPT-6 Sol" }] },
  };
  const report = {
    attribution: { artificialAnalysis: "", lmarena: "" },
    artificialAnalysis: { keyConfigured: false, fetchedAt: null, origin: "baseline" as const, rows: 0 },
    bands: { Mezcal: 50, Plata: 44, Reposado: 38, custom: false },
    classes: { Mezcal: ["gpt-6-astra"], Plata: [], Reposado: ["gpt-6-sol"], "Añejo": [] },
    models: [
      { id: "gpt-6-astra", label: "GPT-6 Astra", runs: [{ driverKind: "codex", model: "gpt-6-astra" }], modelClass: { modelClass: "Mezcal" as const, source: "baseline" as const, variants: [] } },
      { id: "gpt-6-sol", label: "GPT-6 Sol", runs: [{ driverKind: "hermesAgent", model: "nous:openai/gpt-6-sol" }], modelClass: { modelClass: "Reposado" as const, source: "baseline" as const, variants: [] } },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5", runs: [{ driverKind: "claudeAgent", model: "claude-opus-5-5" }], modelClass: { modelClass: "Mezcal" as const, source: "baseline" as const, variants: [] } },
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash",
        runs: [{ driverKind: "antigravityAgent", model: "gemini-3.8-flash-medium", effort: "medium" }], modelClass: { modelClass: "Reposado" as const, source: "baseline" as const, variants: [] } },
    ],
    lastRefresh: null,
    refreshEveryDays: 7,
  };
  const chip = (markup: string) => markup.match(/<span data-model-class[^>]*>(.*?)<\/span>/s)?.[1];
  const render = (selection: Bot["modelSelection"], instances: InstanceInfo[] = [astra]) => {
    fixture.instances = instances;
    return renderToStaticMarkup(createElement(ModelPicker, { bot: { ...bot(), modelSelection: selection }, threadId: "thread-atlas" }));
  };
  afterAll(() => setModelClassesReport(null));

  it("shows the class and effort instead of the model, with the model in the tooltip", () => {
    setModelClassesReport(report);
    const markup = render({ instanceId: "codex", model: "gpt-6-astra", effort: "medium" });
    expect(chip(markup)).toBe("Mezcal (Med)");
    expect(markup).not.toContain("data-model-effort");
    expect(markup).toContain("Codex · GPT-6 Astra · Medium effort · Mezcal");
    expect(chip(render({ instanceId: "codex", model: "gpt-6-astra", effort: "high" }))).toBe("Mezcal (High)");
    expect(chip(render({ instanceId: "codex", model: "gpt-6-astra", effort: "low" }))).toBe("Mezcal (Low)");
    expect(chip(render({ instanceId: "codex", model: "gpt-6-astra" }))).toBe("Mezcal");
  });

  it("names only the class at every width, never the engine, account or model", () => {
    setModelClassesReport(report);
    const claude = (instanceId: string, displayName: string): InstanceInfo => ({ ...engine(["medium"]), instanceId, driverKind: "claudeAgent", displayName,
      models: { default: "claude-opus-5-5", options: [{ id: "claude-opus-5-5", label: "Claude Opus 5.5" }] } });
    const markup = render({ instanceId: "claude-work", model: "claude-opus-5-5", effort: "medium" },
      [claude("claude-personal", "Claude"), claude("claude-work", "Work")]);
    expect(chip(markup)).toBe("Mezcal (Med)");
    expect(markup).not.toContain("data-model-account");
    expect(markup).not.toContain("@max-4xl/chathead:hidden");
    expect(markup).not.toContain("@max-4xl/chathead:size-[30px]");
    expect(markup.replace(/title="[^"]*"/, "")).not.toMatch(/Claude|Work/);
  });

  it("keeps the same label when failover moves the turn to another model of the class", () => {
    setModelClassesReport(report);
    const claude: InstanceInfo = { ...engine(["medium"]), instanceId: "claude", driverKind: "claudeAgent", displayName: "Claude",
      models: { default: "claude-opus-5-5", options: [{ id: "claude-opus-5-5", label: "Claude Opus 5.5" }] } };
    const before = chip(render({ instanceId: "claude", model: "claude-opus-5-5", effort: "medium" }, [claude, astra]));
    const after = chip(render({ instanceId: "codex", model: "gpt-6-astra", effort: "medium" }, [claude, astra]));
    expect(before).toBe("Mezcal (Med)");
    expect(after).toBe(before);
  });

  it("reads the effort from a model id that names it, and calls a local model Añejo", () => {
    setModelClassesReport(report);
    const gemini: InstanceInfo = { ...engine(), instanceId: "antigravity", driverKind: "antigravityAgent", displayName: "Gemini",
      models: { default: "gemini-3.8-flash-medium", options: [{ id: "gemini-3.8-flash-medium", label: "Gemini 3.8 Flash (Medium)" }] } };
    expect(chip(render({ instanceId: "antigravity", model: "gemini-3.8-flash-medium" }, [gemini]))).toBe("Reposado (Med)");
    const local: InstanceInfo = { ...engine(), instanceId: "ollama", driverKind: "ollamaLocal", displayName: "Ollama", access: "custom",
      models: { default: "qwen3.8:27b", options: [{ id: "qwen3.8:27b", label: "qwen3.8:27b", custom: true }] } };
    expect(chip(render({ instanceId: "ollama", model: "qwen3.8:27b" }, [local]))).toBe("Añejo");
  });

  it("falls back to the model name when nothing grades it or before the classes load", () => {
    setModelClassesReport(null);
    expect(chip(render({ instanceId: "codex", model: "gpt-6-astra", effort: "medium" }))).toBeUndefined();
    setModelClassesReport(report);
    const markup = render({ instanceId: "codex", model: "gpt-5.6" }, [engine()]);
    expect(chip(markup)).toBeUndefined();
    expect(markup).toContain("GPT-5.6");
  });
});

describe("Claude provider and account selection", () => {
  const personal: InstanceInfo = { ...engine(), instanceId: "claude-personal", driverKind: "claudeAgent", displayName: "Personal" };
  const work: InstanceInfo = { ...engine(), instanceId: "claude-work", driverKind: "claudeAgent", displayName: "Work", access: "custom" };

  it("renders one Claude provider across Cloud and Local, pressed for either account", () => {
    for (const selectedInstance of [personal, work]) {
      const markup = renderToStaticMarkup(createElement(ModelEngineRail, {
        instances: [engine(), personal, work], selectedInstance, claudeInstance: work, onSelect: () => {},
      }));
      expect(markup.match(/aria-label="Claude"/g)).toHaveLength(1);
      expect(markup).toContain('aria-label="Claude" aria-pressed="true"');
      expect(markup).toContain('aria-label="Codex" aria-pressed="false"');
      expect(markup).not.toContain('aria-label="Personal"');
      expect(markup).not.toContain('aria-label="Work"');
      expect(markup).toContain("w-14");
    }
  });

  it("opens the remembered concrete Claude account, falling back to the first account", () => {
    const onSelect = vi.fn();
    for (const claudeInstance of [work, undefined]) {
      const rail = ModelEngineRail({ instances: [personal, work], claudeInstance, onSelect });
      const button = Children.toArray(rail.props.children).find((child) => (child as ReactElement).type === "button") as ReactElement<{ onClick: () => void }>;
      button.props.onClick();
      expect(onSelect).toHaveBeenLastCalledWith(claudeInstance ?? personal);
    }
  });

  it("shows the icon of the concrete Claude account the rail selects", () => {
    const personalIcon: InstanceInfo = { ...personal, icon: { kind: "preset", preset: "anthropic" } };
    const workIcon: InstanceInfo = { ...work, icon: { kind: "preset", preset: "azure" } };
    for (const claudeInstance of [workIcon, undefined]) {
      const target = claudeInstance ?? personalIcon;
      const rail = ModelEngineRail({ instances: [personalIcon, workIcon], claudeInstance, onSelect: () => {} });
      const button = Children.toArray(rail.props.children).find((child) => (child as ReactElement).type === "button") as ReactElement<{ children: ReactNode }>;
      const mark = Children.toArray(button.props.children)[0] as ReactElement<{ instance: InstanceInfo }>;
      expect(mark.props.instance).toBe(target);
    }
  });

  it("maps named native options to concrete instances without committing a model", () => {
    const onSelect = vi.fn();
    const dropdown = ClaudeAccountSelect({ accounts: [personal, work], selectedId: work.instanceId, onSelect });
    const markup = renderToStaticMarkup(dropdown);
    expect(markup).toContain('aria-label="Account"');
    expect(markup).toContain('<option value="claude-personal">Personal</option>');
    expect(markup).toContain('<option value="claude-work" selected="">Work</option>');
    const select = Children.toArray(dropdown.props.children)[1] as ReactElement<{ onChange: (event: ChangeEvent<HTMLSelectElement>) => void }>;
    select.props.onChange({ target: { value: personal.instanceId } } as ChangeEvent<HTMLSelectElement>);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(personal);
  });
});

describe("organisation policy", () => {
  it("shows an engine the organisation disallows as managed and dimmed, not hidden", () => {
    const blocked: InstanceInfo = { ...engine(), policy: { organizationName: "Fixture Agency", reason: "Fixture Agency allows only company models on this computer. Choose a Company model for this bot." } };
    const markup = renderToStaticMarkup(createElement(ModelEngineRail, { instances: [blocked], onSelect: () => {} }));
    expect(markup).toContain('aria-label="Codex · Managed by Fixture Agency"');
    expect(markup).toContain("opacity-40");
    const allowed = renderToStaticMarkup(createElement(ModelEngineRail, { instances: [engine()], onSelect: () => {} }));
    expect(allowed).not.toContain("Managed by");
  });
});

describe("the pane the open picker moves to as the catalog changes", () => {
  it("shows the local pane while the provider lists no official models yet", () => {
    expect(nextPickerPane({ pane: "main", noOfficial: true, autoCustom: false })).toBe("custom");
    expect(nextPickerPane({ pane: "custom", noOfficial: true, autoCustom: true })).toBeUndefined();
  });

  it("returns to the official models once they arrive, when the local pane was shown only for lack of them", () => {
    expect(nextPickerPane({ pane: "custom", noOfficial: false, autoCustom: true })).toBe("main");
  });

  it("keeps a local pane the person opened, and never moves off the main pane on its own", () => {
    expect(nextPickerPane({ pane: "custom", noOfficial: false, autoCustom: false })).toBeUndefined();
    expect(nextPickerPane({ pane: "main", noOfficial: false, autoCustom: false })).toBeUndefined();
    expect(nextPickerPane({ pane: "main", noOfficial: false, autoCustom: true })).toBeUndefined();
  });
});

describe("class menu and ⌘-click", () => {
  it("opens the classes on a plain click and the models on ⌘- or Ctrl-click", () => {
    const click = (extra: Partial<Parameters<typeof pickerModeForClick>[0]> = {}) =>
      pickerModeForClick({ metaKey: false, ctrlKey: false, classed: true, contained: false, ...extra });
    expect(click()).toBe("classes");
    expect(click({ metaKey: true })).toBe("models");
    expect(click({ ctrlKey: true })).toBe("models");
    // Nothing grades the model, or the settings dialog's picker: always the models.
    expect(click({ classed: false })).toBe("models");
    expect(click({ contained: true })).toBe("models");
  });

  const choices: BotClassChoices = {
    tier: "research",
    tierClass: "Plata",
    bot: { kind: "tier" },
    thread: { kind: "class", modelClass: "Reposado" },
    options: [
      { modelClass: "Mezcal", selection: { instanceId: "claude", model: "claude-opus-5-5" }, label: "Claude · Claude Opus 5.5" },
      { modelClass: "Plata", selection: { instanceId: "grok", model: "grok-4.7" }, label: "Grok · Grok 4.7" },
      { modelClass: "Reposado", selection: { instanceId: "kimi", model: "kimi-code/k3" }, label: "Kimi · Kimi K3" },
      { modelClass: "Añejo" },
    ],
  };
  const menu = (props: Partial<Parameters<typeof ClassMenu>[0]> = {}) =>
    renderToStaticMarkup(createElement(ClassMenu, { choices, mode: choices.bot, mac: true, onChoose: () => {}, onMore: () => {}, ...props }));
  const rows = (markup: string) => [...markup.matchAll(/<button[^>]*role="menuitemradio"[^>]*aria-checked="(true|false)"[^>]*>(.*?)<\/button>/gs)]
    .map((match) => ({ checked: match[1] === "true", text: match[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() }));

  it("lists Atomic Engine (Auto) with the tier's class and every class with the model it would run now", () => {
    expect(rows(menu())).toEqual([
      { checked: true, text: "Atomic Engine (Auto) Plata: Grok · Grok 4.7" },
      { checked: false, text: "Mezcal Claude · Claude Opus 5.5" },
      { checked: false, text: "Plata Grok · Grok 4.7" },
      { checked: false, text: "Reposado Kimi · Kimi K3" },
      { checked: false, text: "Añejo Nothing ready in this class" },
    ]);
    expect(menu()).toMatch(/data-class-item="Añejo"[^>]*disabled=""/);
    expect(menu()).toContain("⌘-click");
    expect(menu({ mac: false })).toContain("Ctrl-click");
  });

  it("offers Allow free models beside Atomic Engine (Auto), checked when it is on", () => {
    expect(menu()).toMatch(/role="menuitemcheckbox" aria-checked="false"[^>]*data-free-toggle="off"/);
    expect(menu()).toContain("Used before pay-per-use. Vendors may train on that data.");
    expect(menu({ choices: { ...choices, includeFree: true } })).toMatch(/aria-checked="true"[^>]*data-free-toggle="on"/);
    expect(menu({ choices: { ...choices, disabled: true } })).not.toContain("data-free-toggle");
  });

  it("marks the chosen class, and none with a note when the model is pinned", () => {
    expect(rows(menu({ mode: choices.thread })).filter((row) => row.checked).map((row) => row.text)).toEqual(["Reposado Kimi · Kimi K3"]);
    const pinned = menu({ mode: { kind: "pinned" } });
    expect(rows(pinned).some((row) => row.checked)).toBe(false);
    expect(pinned).toContain("Pinned to a model. Choose a class to let Atomic pick the model again.");
  });

  it("says it is finding engines, without disabling any class, before the choices arrive", () => {
    const markup = menu({ choices: null, mode: undefined });
    expect(markup.match(/Finding engines/g)).toHaveLength(4);
    expect(markup).not.toContain(`disabled=""`);
  });

  it("chooses a class by name and Automatic as null", () => {
    const onChoose = vi.fn();
    const root = ClassMenu({ choices, mode: choices.bot, mac: true, onChoose, onMore: () => {} }) as ReactElement<{ children: ReactNode }>;
    const scroller = Children.toArray(root.props.children)[0] as ReactElement<{ children: ReactNode }>;
    const items = Children.toArray(scroller.props.children).flat()
      .filter((child) => Boolean((child as ReactElement<{ "data-class-item"?: string }>)?.props?.["data-class-item"])) as Array<ReactElement<{ onClick: () => void }>>;
    items[0].props.onClick();
    items[4].props.onClick();
    expect(onChoose.mock.calls).toEqual([[null], ["Añejo"]]);
  });

  it("saves the thread's model as the bot default, and resets the thread and bot to Automatic", () => {
    fixture.instances = [engine(["high"])];
    const threadBot = { ...bot("high"), modelSelection: { instanceId: "codex", model: "gpt-5.6", effort: "high" as const } };
    const profile = { ...bot(), enginePin: true };
    const element = DefaultActions({ bot: threadBot, profile, threadId: "thread-atlas", automatic: false });
    const [save, reset] = Children.toArray(element.props.children) as Array<ReactElement<{ onClick: () => void; disabled: boolean }>>;
    expect(save.props.disabled).toBe(false);
    expect(reset.props.disabled).toBe(false);
    save.props.onClick();
    expect(fixture.dispatch).toHaveBeenLastCalledWith({ type: "setModel", botId: "atlas", threadId: "thread-atlas", updateBotDefault: true, selection: threadBot.modelSelection });
    reset.props.onClick();
    expect(fixture.dispatch).toHaveBeenLastCalledWith({ type: "setModelClass", botId: "atlas", threadId: "thread-atlas", modelClass: null, updateBotDefault: true });
  });

  it("disables Save when the thread already runs the pinned default, and Reset when everything already follows the tier", () => {
    const pinned = { ...bot(), enginePin: true };
    const [save] = Children.toArray(DefaultActions({ bot: bot(), profile: pinned, automatic: false }).props.children) as Array<ReactElement<{ disabled: boolean }>>;
    expect(save.props.disabled).toBe(true);
    const [, reset] = Children.toArray(DefaultActions({ bot: bot(), profile: bot(), automatic: true }).props.children) as Array<ReactElement<{ disabled: boolean }>>;
    expect(reset.props.disabled).toBe(true);
  });
});


describe("Class menu details", () => {
  it("places model details after model choices and invokes its action", () => {
    const onModelDetails = vi.fn();
    const props = { choices: null, mac: true, onChoose: () => {}, onMore: () => {}, onModelDetails };
    const markup = renderToStaticMarkup(createElement(ClassMenu, props));
    expect(markup.lastIndexOf('data-class-item="details"')).toBeGreaterThan(markup.lastIndexOf('data-class-more'));
    expect(markup).toContain('role="menuitem" data-class-item="details"');
    const root = ClassMenu(props) as ReactElement<{ children: ReactNode }>;
    const action = Children.toArray(root.props.children).at(-1) as ReactElement<{ onClick: () => void }>;
    action.props.onClick();
    expect(onModelDetails).toHaveBeenCalledOnce();
    const busy = ClassMenu({ ...props, disabled: true }) as ReactElement<{ children: ReactNode }>;
    const details = Children.toArray(busy.props.children).at(-1) as ReactElement<{ disabled?: boolean }>;
    expect(details.props.disabled).not.toBe(true);
    const busyMarkup = renderToStaticMarkup(createElement(ClassMenu, { ...props, disabled: true }));
    expect(busyMarkup).toMatch(/data-class-more="true" disabled=""/);
  });
});
