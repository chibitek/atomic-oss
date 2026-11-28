// One class per model whatever an engine calls it: spellings and effort
// variants of an id, a person's overrides for a model and for one variant,
// leaderboard rows credited by id, and a new version inheriting its
// family's class. The cases are the ones seen on Erick's Mac on 2026-11-22,
// where claude-fable-5-2 was Añejo by default under a rank 1 leaderboard row
// and claude-fable-5-1 had four classes across its spellings. Nothing here
// touches the network.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { MODEL_CATALOG, catalogIdFor, matchSnapshots, withOfferedModels } from "./aliases.ts";
import { classifyModels, gradedFamilies, inheritedClass, matchAaRows } from "./classes.ts";
import { createModelLevels, type ModelLevelsOptions } from "./index.ts";
import { familyOf, lookupKeys, modelKey, newerVersion, variantKeys } from "./model-ids.ts";
import { OVERRIDES_FILE, withClassOverride } from "./overrides.ts";
import type { AaRow, CatalogModel, LeaderboardRow, ModelClass, SourceSnapshot } from "./types.ts";

const row = (name: string, score: number): LeaderboardRow => ({ name, organization: "test", score, lower: score, upper: score, rank: 0 });
const snapshot = (rows: LeaderboardRow[], source = "lmarena:agent"): SourceSnapshot =>
  ({ source, publishDate: "2026-11-18", fetchedAt: "2026-11-22T00:00:00.000Z", rows });
const model = (id: string, extra: Partial<CatalogModel> = {}): CatalogModel =>
  ({ id, label: id, leaderboard: [], runs: [{ driverKind: "fake", model: id }], ...extra });
const aaRow = (name: string, intelligence: number): AaRow =>
  ({ id: name, name, slug: name, creator: "test", releaseDate: null, intelligence, pricePer1M: null, tokensPerSecond: null });

/** Levels over the real catalog with only these LMArena rows, as fetched. */
function levelsWith(rows: LeaderboardRow[], options: Partial<ModelLevelsOptions> & { classes?: Record<string, ModelClass> } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "model-ids-"));
  const { classes, ...rest } = options;
  if (classes) writeFileSync(join(dataDir, OVERRIDES_FILE), JSON.stringify({ classes }));
  return { dataDir, levels: createModelLevels({ dataDir, log: () => {}, apiKey: () => undefined, baseline: [snapshot(rows)], aaBaseline: null, ...rest }) };
}

/** The board of 2026-11-18, cut to what these tests read: Fable 5.2 first. */
const BOARD = [
  row("Claude Fable 5.2 (Max)", 0.27), row("Claude Opus 5.5 (Max)", 0.19), row("GPT-6 Astra (Max)", 0.15), row("Claude Fable 5.1 (Max)", 0.14),
  row("GPT-6 Sol (Max)", 0.06), row("Claude Fable 5 (High)", 0.058), row("Grok 4.7 (xHigh)", 0.035), row("Kimi K3 (Max)", 0.02),
  row("GLM-5.3 (Max)", 0.01), row("Claude Sonnet 5 (High)", 0.005),
];

describe("one key per spelling", () => {
  it("folds case, dots and brackets, and takes effort and speed parts off one at a time", () => {
    expect(modelKey("Claude Fable 5.1 (Max)")).toBe("claude-fable-5-1-max");
    expect(modelKey("claude-fable-5.1")).toBe(modelKey("claude-fable-5-1"));
    expect(variantKeys("claude-fable-5-1-thinking-high")).toEqual(["claude-fable-5-1-thinking-high", "claude-fable-5-1-thinking", "claude-fable-5-1"]);
    expect(variantKeys("gpt-5-5-low-fast").at(-1)).toBe("gpt-5-5");
    for (const part of ["minimal", "low", "medium", "high", "xhigh", "max", "fast", "thinking"]) expect(variantKeys(`some-model-2-${part}`).at(-1)).toBe("some-model-2");
    // Not a variant: a different model, a size, a date.
    for (const id of ["gpt-5-5-instant", "gpt-6-astra-pro", "glm-5-3-flash", "claude-haiku-4-5-20251001"]) expect(variantKeys(id)).toEqual([id]);
  });

  it("keeps a last word that names the model", () => {
    expect(variantKeys("qwen3-8-max")).toEqual(["qwen3-8-max"]);
    expect(variantKeys("qwen3-8-max-high")).toEqual(["qwen3-8-max-high", "qwen3-8-max"]);
    expect(variantKeys("grok-4-fast")).toEqual(["grok-4-fast"]);
    expect(variantKeys("grok-4-7-high-fast").at(-1)).toBe("grok-4-7");
  });

  it("takes -latest off only to look a known model up", () => {
    expect(variantKeys("deepseek-v4-flash-latest")).toEqual(["deepseek-v4-flash-latest"]);
    expect(lookupKeys("deepseek-v4-flash-latest")).toEqual(["deepseek-v4-flash-latest", "deepseek-v4-flash"]);
    expect(catalogIdFor("opencodeGo", "opencode/deepseek-v4-flash-latest")).toBe("deepseek-v4-flash");
    expect(catalogIdFor("claudeAgent", "claude-fable-latest")).toBeNull();
  });
});

describe("an engine's id is the model it runs", () => {
  it("maps every spelling and variant of a catalog model's id to it", () => {
    for (const id of ["claude-fable-5-1", "claude-fable-5.1", "Claude-Fable-5.1", "claude-fable-5-1-max", "claude-fable-5-1-thinking-high", "nous:anthropic/claude-fable-5.1"]) {
      expect(catalogIdFor("anyEngine", id), id).toBe("claude-fable-5-1");
    }
    for (const id of ["claude-fable-5-2", "claude-fable-5.2", "claude-fable-5-2-max", "claude-fable-5-2-low-fast", "claude-fable-5.2-fast"]) {
      expect(catalogIdFor("anyEngine", id), id).toBe("claude-fable-5-2");
    }
    expect(catalogIdFor("cursorAgent", "claude-fable-5-max")).toBe("claude-fable-5");
    expect(catalogIdFor("cursorAgent", "cursor-grok-4.5-low-fast")).toBe("grok-4.5");
    expect(catalogIdFor("codex", "kimi-k3-fast")).toBe("kimi-k3");
    // A sibling version, another model of the line, and a local copy are not it.
    expect(catalogIdFor("claudeAgent", "claude-fable-5-3")).toBeNull();
    expect(catalogIdFor("codex", "gpt-6-astra-pro")).toBeNull();
    expect(catalogIdFor("hermesAgent", "custom:local-(localhost:11434):glm-5.3:cloud")).toBeNull();
    expect(catalogIdFor("hermesAgent", "qwen/qwen3.8-max-high")).toBe("qwen3.8-max");
  });

  it("gathers what the engines offer into one entry per model, with one ladder rung per engine", () => {
    const merged = withOfferedModels([model("claude-fable-5-2", { runs: [{ driverKind: "claudeAgent", model: "claude-fable-5-2" }] })], [
      { driverKind: "claudeAgent", model: "claude-fable-5-2", label: "Claude Fable 5.2" },
      { driverKind: "hermesAgent", model: "nous:anthropic/claude-fable-5.2", label: "Claude Fable 5.2" },
      { driverKind: "cursorAgent", model: "claude-fable-5-2-low-fast", label: "Fable 5.2 Low Fast" },
      { driverKind: "cursorAgent", model: "claude-fable-5-2-high", label: "Fable 5.2 High" },
      { driverKind: "cursorAgent", model: "claude-fable-5-2-max", label: "Fable 5.2 Max" },
      { driverKind: "hermesAgent", model: "nous:anthropic/claude-fable-5.2-fast", label: "Claude Fable 5.2 Fast" },
      { driverKind: "opencodeGo", model: "opencode/Kimi-K9", label: "Kimi K9" },
      { driverKind: "hermesAgent", model: "nous:moonshotai/kimi-k9", label: "Kimi K9" },
      { driverKind: "cursorAgent", model: "gemini-9-neon-low", label: "Gemini 9 Neon (Low)" },
      { driverKind: "cursorAgent", model: "gemini-9-neon-medium", label: "Gemini 9 Neon (Medium)" },
    ]);
    expect(merged.map((entry) => entry.id)).toEqual(["claude-fable-5-2", "Kimi-K9", "gemini-9-neon"]);
    expect(merged[0]!.runs).toEqual([
      { driverKind: "claudeAgent", model: "claude-fable-5-2" },
      { driverKind: "hermesAgent", model: "nous:anthropic/claude-fable-5.2" },
      // Cursor offers the model only at named efforts: its high one stands for it.
      { driverKind: "cursorAgent", model: "claude-fable-5-2-high", effort: "high" },
    ]);
    expect(merged[0]!.variantRuns).toEqual([
      { driverKind: "cursorAgent", model: "claude-fable-5-2-low-fast", effort: "low" },
      { driverKind: "cursorAgent", model: "claude-fable-5-2-max", effort: "max" },
      { driverKind: "hermesAgent", model: "nous:anthropic/claude-fable-5.2-fast" },
    ]);
    // Two engines' spellings of one unlisted model are one entry, not two fighting over a name.
    expect(merged[1]!.runs).toEqual([{ driverKind: "opencodeGo", model: "opencode/Kimi-K9" }, { driverKind: "hermesAgent", model: "nous:moonshotai/kimi-k9" }]);
    expect(merged[2]).toMatchObject({ label: "gemini-9-neon", runs: [{ driverKind: "cursorAgent", model: "gemini-9-neon-medium", effort: "medium" }] });
    for (const entry of merged) expect(catalogIdFor("cursorAgent", entry.runs[0]!.model, merged)).toBe(entry.id);
    expect(catalogIdFor("cursorAgent", "claude-fable-5-2-low-fast", merged)).toBe("claude-fable-5-2");
  });
});

describe("the cases from 2026-11-22", () => {
  it("grades Claude Fable 5.2 and every variant of it from its leaderboard rows", () => {
    const { levels } = levelsWith(BOARD);
    for (const [driverKind, id] of [
      ["claudeAgent", "claude-fable-5-2"], ["hermesAgent", "nous:anthropic/claude-fable-5.2"], ["cursorAgent", "claude-fable-5-2-max"],
      ["cursorAgent", "claude-fable-5-2-low-fast"], ["opencodeGo", "opencode/claude-fable-5.2-fast"],
    ] as const) {
      expect(levels.classOf(driverKind, id), id).toEqual({ modelClass: "Mezcal", source: "baseline" });
    }
    expect(levels.report().models.find((entry) => entry.id === "claude-fable-5-2")!.modelClass).toMatchObject({ modelClass: "Mezcal", baselineOf: "lmarena" });
  });

  it("gives one model one class across its spellings and efforts", () => {
    const { levels } = levelsWith(BOARD);
    const want = levels.classOf("claudeAgent", "claude-fable-5-1");
    expect(want).toMatchObject({ source: "baseline" });
    for (const id of ["claude-fable-5.1", "claude-fable-5-1-max", "claude-fable-5-1-thinking-high"]) expect(levels.classOf("anyEngine", id), id).toEqual(want);
    expect(levels.classOf("anyEngine", "claude-fable-5-max")).toEqual(levels.classOf("anyEngine", "claude-fable-5-high"));
    // Offering the spellings changes nothing: they join the model instead of becoming models.
    levels.setOffered(["claude-fable-5.1", "claude-fable-5-1-max", "Claude-Fable-5-1"].map((id) => ({ driverKind: "otherEngine", model: id, label: id })));
    expect(levels.report().models.filter((entry) => modelKey(entry.id).startsWith("claude-fable-5-1")).map((entry) => entry.id)).toEqual(["claude-fable-5-1"]);
    expect(levels.classOf("otherEngine", "claude-fable-5-1-max")).toEqual(want);
  });
});

describe("a person's overrides", () => {
  it("apply to the model at every spelling and effort, and an exact id's override wins for that id", () => {
    const { levels } = levelsWith(BOARD, { classes: { "claude-fable-5-1": "Reposado", "claude-fable-5-1-max": "Añejo", "claude-opus-5.5": "Plata" } });
    levels.setOffered([{ driverKind: "cursorAgent", model: "claude-fable-5-1-max", label: "Fable 5.1 Max" }, { driverKind: "cursorAgent", model: "claude-fable-5-1-low", label: "Fable 5.1 Low" }]);
    const override = (modelClass: ModelClass) => ({ modelClass, source: "override" });
    for (const id of ["claude-fable-5-1", "claude-fable-5.1", "claude-fable-5-1-low", "claude-fable-5-1-thinking-high"]) expect(levels.classOf("cursorAgent", id), id).toEqual(override("Reposado"));
    expect(levels.classOf("cursorAgent", "claude-fable-5-1-max")).toEqual(override("Añejo"));
    expect(levels.classOf("hermesAgent", "nous:anthropic/claude-fable-5-1-max")).toEqual(override("Añejo"));
    // Written in the other spelling, it is still the model's override.
    for (const id of ["claude-opus-5-5", "claude-opus-5-5-high-fast"]) expect(levels.classOf("claudeAgent", id), id).toEqual(override("Plata"));
    // The variant is listed apart, with its own rung, and leaves its model's.
    const models = levels.report().models;
    expect(models.find((entry) => entry.id === "claude-fable-5-1-max")).toMatchObject({ overrideOnly: true, runs: [{ driverKind: "cursorAgent", model: "claude-fable-5-1-max" }] });
    const base = models.find((entry) => entry.id === "claude-fable-5-1")!;
    expect([...base.runs, ...base.variantRuns ?? []].map((run) => run.model)).not.toContain("claude-fable-5-1-max");
    expect(base.variantRuns).toEqual([{ driverKind: "cursorAgent", model: "claude-fable-5-1-low", effort: "low" }]);
    expect(models.filter((entry) => entry.id === "claude-opus-5.5")).toEqual([]);
  });

  it("are set and cleared across spellings", () => {
    const start = { aliases: {}, classes: { "claude-opus-4-6": "Añejo", "gpt-5.5-high": "Reposado" } as Record<string, ModelClass> };
    expect(withClassOverride(start, "claude-opus-4.6", "Plata").classes).toEqual({ "gpt-5.5-high": "Reposado", "claude-opus-4.6": "Plata" });
    expect(withClassOverride(start, "claude-opus-4.6", null).classes).toEqual({ "gpt-5.5-high": "Reposado" });
    const { dataDir, levels } = levelsWith(BOARD, { classes: { "claude-opus-5.5": "Plata" } });
    levels.setClassOverride("claude-opus-5-5", null);
    expect(JSON.parse(readFileSync(join(dataDir, OVERRIDES_FILE), "utf8"))).toEqual({});
    expect(levels.classOf("claudeAgent", "claude-opus-5-5")).toMatchObject({ source: "baseline" });
  });
});

describe("a leaderboard row reaches a model by its id", () => {
  const catalog = withOfferedModels([model("qwen9"), model("qwen9-max")], [
    { driverKind: "cursorAgent", model: "gemini-9-neon", label: "gemini-9-neon" },
    { driverKind: "hermesAgent", model: "nous:anthropic/claude-sonnet-9.5", label: "claude-sonnet-9.5" },
  ]);

  it("credits a row whose name without its effort is the id, and nothing looser", () => {
    const { matches, unmatched } = matchSnapshots([snapshot([
      row("Gemini 9 Neon (High)", 5), row("Gemini 9 Neon (Low)", 3), row("Claude Sonnet 9.5 (xHigh)", 4), row("Qwen9-Max", 2),
      row("Gemini 9 Neon Pro (High)", 9), row("Gemini 9 (High)", 9), row("Claude Sonnet 9.6", 9),
    ])], catalog);
    expect(matches.get("gemini-9-neon")?.get("lmarena:agent")?.name).toBe("Gemini 9 Neon (High)");
    expect(matches.get("claude-sonnet-9.5")?.get("lmarena:agent")?.name).toBe("Claude Sonnet 9.5 (xHigh)");
    // "Max" is the model here, not an effort of qwen9.
    expect(matches.get("qwen9-max")?.get("lmarena:agent")?.name).toBe("Qwen9-Max");
    expect(matches.has("qwen9")).toBe(false);
    expect(unmatched.map((entry) => entry.name)).toEqual(["Claude Sonnet 9.6", "Gemini 9 (High)", "Gemini 9 Neon Pro (High)"]);
  });

  it("does the same for Artificial Analysis names, and a listed name still wins", () => {
    // The bundled catalog comes first, so its hand-written name beats an engine's id.
    const listed = [model("other", { aa: ["Gemini 9 Neon"] }), ...catalog];
    expect([...matchAaRows([aaRow("Claude Sonnet 9.5 (High)", 40), aaRow("Gemini 9 Neon (medium)", 50)], catalog).byModel.keys()]).toEqual(["claude-sonnet-9.5", "gemini-9-neon"]);
    expect([...matchAaRows([aaRow("Gemini 9 Neon (medium)", 50)], listed).byModel.keys()]).toEqual(["other"]);
  });
});

describe("a newer version inherits its family's class", () => {
  it("reads a family and a version from a key", () => {
    expect(familyOf("claude-fable-5-2")).toEqual({ family: "claude-fable-#", version: ["5", "2"] });
    expect(familyOf("claude-fable-5-2-max-fast")).toEqual(familyOf("claude-fable-5-2"));
    expect(familyOf("gpt-6-2-astra")).toEqual({ family: "gpt-#astra", version: ["6", "2"] });
    expect(familyOf("claude-opus-4-20250514")).toEqual({ family: "claude-opus-#20250514", version: ["4"] });
    expect(familyOf("claude-fable-latest")).toEqual({ family: "claude-fable-#", version: [], latest: true });
    expect(familyOf("mistral-large-2407")).toBeUndefined();
    expect(familyOf("apple-on-device")).toBeUndefined();
    const version = (id: string) => familyOf(id)!;
    expect(newerVersion(version("claude-fable-5-3"), version("claude-fable-5-2"))).toBe(true);
    expect(newerVersion(version("claude-fable-5-1"), version("claude-fable-5"))).toBe(true);
    expect(newerVersion(version("claude-fable-5-2"), version("claude-fable-5-2"))).toBe(false);
    // 4.20 after 4.7 as a count, before it as a decimal: not known to be newer.
    expect(newerVersion(version("grok-4-20"), version("grok-4-7"))).toBe(false);
    expect(newerVersion(version("grok-4-7"), version("grok-4-20"))).toBe(false);
  });

  it("takes the newest graded version's class, with its own source", () => {
    const { levels } = levelsWith(BOARD);
    expect(levels.classOf("claudeAgent", "claude-fable-5-3")).toEqual({ modelClass: "Mezcal", source: "inherited", inheritedFrom: "claude-fable-5-2" });
    expect(levels.classOf("cursorAgent", "claude-fable-5-3-high-fast")).toEqual({ modelClass: "Mezcal", source: "inherited", inheritedFrom: "claude-fable-5-2" });
    expect(levels.classOf("claudeAgent", "claude-fable-latest")).toMatchObject({ source: "inherited", inheritedFrom: "claude-fable-5-2" });
    // Once an engine offers it, it is a graded model with rungs: not "default", so ladders list it.
    levels.setOffered([{ driverKind: "claudeAgent", model: "claude-fable-5-3", label: "Claude Fable 5.3" }]);
    const offered = levels.graded().find((entry) => entry.id === "claude-fable-5-3")!;
    expect(offered.modelClass).toMatchObject({ modelClass: "Mezcal", source: "inherited", inheritedFrom: "claude-fable-5-2" });
    expect(offered.runs).toEqual([{ driverKind: "claudeAgent", model: "claude-fable-5-3" }]);
    expect(levels.report().classes.Mezcal).toContain("claude-fable-5-3");
  });

  it("never inherits across families, downward, or for an older version", () => {
    const { levels } = levelsWith(BOARD);
    // Kimi K3 is graded; no Kimi "K9 Pro" is, and Fable's class is not Opus's.
    expect(levels.classOf("opencodeGo", "opencode/kimi-k9-pro")).toBeUndefined();
    expect(levels.classOf("claudeAgent", "claude-opus-5-9")).toMatchObject({ inheritedFrom: "claude-opus-5-5" });
    expect(levels.classOf("claudeAgent", "claude-fable-4-9")).toBeUndefined();
    expect(levels.classOf("claudeAgent", "claude-fable-5-15")).toBeUndefined();

    const grade = (modelClass: ModelClass, source: "lmarena" | "default" = "lmarena") => ({ modelClass, source, variants: [] });
    const graded = (id: string, modelClass: ModelClass, source?: "default") =>
      ({ id, label: id, runs: [], modelClass: grade(modelClass, source), capabilities: {} as never });
    // 5 is worse than 5.1; 5.2 is listed but ungraded: 5.3 takes 5.1's class, not 5's.
    const families = gradedFamilies([graded("fam-5", "Reposado"), graded("fam-5-1", "Mezcal"), graded("fam-5-2", "Añejo", "default"), graded("other-9", "Plata")]);
    expect(inheritedClass("fam-5-3", families)).toEqual({ modelClass: "Mezcal", inheritedFrom: "fam-5-1" });
    expect(inheritedClass("fam-5-0", families)).toBeUndefined();
    expect(inheritedClass("fam-pro-5-3", families)).toBeUndefined();
  });

  it("leaves an inherited class to a source or a person as soon as one grades the model", () => {
    const catalog = [model("fam-5-2", { leaderboard: ["fam-5-2"] }), model("fam-5-3", { leaderboard: ["fam-5-3"] })];
    const input = (rows: LeaderboardRow[], classes: Record<string, ModelClass> = {}) => {
      const { levels } = levelsWith(rows, { catalog, classes });
      return levels.report().models.find((entry) => entry.id === "fam-5-3")!.modelClass;
    };
    expect(input([row("fam-5-2", 1)])).toMatchObject({ source: "inherited", inheritedFrom: "fam-5-2" });
    expect(input([row("fam-5-2", 2), row("fam-5-3", 1)])).toMatchObject({ modelClass: "Añejo", source: "baseline" });
    expect(input([row("fam-5-2", 1)], { "fam-5-3": "Plata" })).toMatchObject({ modelClass: "Plata", source: "override" });
    expect(classifyModels({ catalog, overrides: { classes: {} } }).map((entry) => entry.modelClass.source)).toEqual(["default", "default"]);
  });

  it("never applies to a local Ollama tag", () => {
    const { levels } = levelsWith(BOARD);
    for (const id of ["ollama::claude-fable-5-3", "ollama::claude-fable-5-3:latest", "ollama-launch::claude-fable-5-3:8b"]) {
      expect(levels.classOf("claudeAgent", id), id).toEqual({ modelClass: "Añejo", source: "default", local: true });
    }
    // A local copy served through a router keeps its provider in its id.
    expect(levels.classOf("hermesAgent", "custom:local-(localhost:11434):claude-fable-5-3")).toBeUndefined();
    levels.setOffered([{ driverKind: "hermesAgent", model: "custom:local-(localhost:11434):claude-fable-5-3:cloud", label: "claude-fable-5-3" }]);
    expect(levels.classOf("hermesAgent", "custom:local-(localhost:11434):claude-fable-5-3:cloud")).toEqual({ modelClass: "Añejo", source: "default" });
  });

  it("names every bundled model's own id for the model itself", () => {
    for (const entry of MODEL_CATALOG) {
      expect(catalogIdFor("anyEngine", entry.id), entry.id).toBe(entry.id);
      for (const run of entry.runs) expect(catalogIdFor(run.driverKind, run.model), run.model).toBe(entry.id);
    }
  });
});
