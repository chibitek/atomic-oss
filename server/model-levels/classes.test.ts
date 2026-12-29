// Model classes from Artificial Analysis: parsing a response recorded from
// the Data API on 2026-09-25 (fixtures/artificial-analysis-models.json, 30
// rows as returned), the medium/high rule and its estimates, bands and
// overrides, the source chain (Artificial Analysis, LMArena, baseline,
// default), the API key's handling, and the computed classes of the bundled
// baseline. Nothing here touches the network.
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { AA_BASELINE } from "./aa-baseline.ts";
import { MODEL_CATALOG, matchSnapshots, normalizeName } from "./aliases.ts";
import { AA_MODELS_URL, artificialAnalysisKey, fetchArtificialAnalysis, parseAaName, parseAaResponse } from "./artificial-analysis.ts";
import { AA_CACHE_FILE } from "./cache.ts";
import { AA_STALE_AFTER_DAYS, MAX_ESTIMATE_PENALTY, byClass, classifyModels, compareWithinClass, matchAaRows, scoreVariants } from "./classes.ts";
import type { FetchLike } from "./fetch.ts";
import { gradeCapabilities, overallPercentile } from "./grade.ts";
import { CAPABILITY_WEIGHTS } from "./sources.ts";
import { createModelLevels } from "./index.ts";
import { OVERRIDES_FILE } from "./overrides.ts";
import type { AaRow, CatalogModel, LeaderboardRow, ModelClassGrade, SourceSnapshot } from "./types.ts";
import { classForScore, toModelClass } from "../../shared/engine-tiers.ts";

const response = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "artificial-analysis-models.json"), "utf8")) as { data: unknown[] };
const tempDir = () => mkdtempSync(join(tmpdir(), "model-classes-"));
const aaRow = (name: string, intelligence: number, extra: Partial<AaRow> = {}): AaRow => ({
  id: `id-${normalizeName(name)}`, name, slug: normalizeName(name), creator: "test", releaseDate: "2026-09-01",
  intelligence, pricePer1M: 1, tokensPerSecond: 50, ...extra,
});
const model = (id: string, aa: string[] = [id], leaderboard: string[] = [id]): CatalogModel =>
  ({ id, label: id, aa, leaderboard, runs: [{ driverKind: "fake", model: id }] });
const lmRow = (name: string, score: number): LeaderboardRow => ({ name, organization: "test", score, lower: score, upper: score, rank: 0 });
const lmSnapshot = (source: string, rows: LeaderboardRow[], fetchedAt = "2026-09-25T00:00:00.000Z"): SourceSnapshot =>
  ({ source, publishDate: "2026-09-24", fetchedAt, rows });
const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });

describe("the Artificial Analysis response", () => {
  it("reads every row with an Intelligence Index, and nothing else", () => {
    const rows = parseAaResponse(response);
    // 30 rows as returned; GPT-5.5 Pro has no index yet and is dropped.
    expect(response.data).toHaveLength(30);
    expect(rows).toHaveLength(29);
    const high = rows.find((row) => row.slug === "claude-opus-5-5-high")!;
    expect(high).toEqual({
      id: expect.any(String), name: "Claude Opus 5.5 (Adaptive Reasoning, High Effort, Default Fallback)", slug: "claude-opus-5-5-high",
      creator: "Anthropic", releaseDate: "2026-09-22", intelligence: 53.6, pricePer1M: 8, tokensPerSecond: 79.016,
    });
    // A speed of 0 is "not measured".
    expect(rows.find((row) => row.name === "GPT-6 Astra (medium)")!.tokensPerSecond).toBe(44.301);
    expect(rows.find((row) => row.name === "Gemini 3.8 Flash (medium)")!.tokensPerSecond).toBeNull();
  });

  it("refuses a body without a data list", () => {
    expect(() => parseAaResponse({ status: 200 })).toThrow("no data list");
    expect(parseAaResponse({ data: [null, { name: "x" }, { id: "y", name: "y", evaluations: {} }] })).toEqual([]);
  });

  it("splits names into the model and its effort variant", () => {
    expect(parseAaName("Claude Opus 5.5 (Adaptive Reasoning, High Effort, Default Fallback)")).toEqual({ base: "Claude Opus 5.5", effort: "high" });
    expect(parseAaName("Claude Fable 5 (Adaptive Reasoning, Max Effort, Opus 4.8 Fallback)")).toEqual({ base: "Claude Fable 5", effort: "max" });
    expect(parseAaName("GPT-6 Astra (medium)")).toEqual({ base: "GPT-6 Astra", effort: "medium" });
    expect(parseAaName("Grok 4.7 (xhigh)")).toEqual({ base: "Grok 4.7", effort: "xhigh" });
    expect(parseAaName("DeepSeek V4.1 Flash (Reasoning, Max Effort)")).toEqual({ base: "DeepSeek V4.1 Flash", effort: "max" });
    expect(parseAaName("Claude Sonnet 5 (Non-reasoning, High Effort)")).toEqual({ base: "Claude Sonnet 5", effort: "non-reasoning" });
    expect(parseAaName("MiMo-V2.6-Pro")).toEqual({ base: "MiMo-V2.6-Pro", effort: "default" });
    // Anything else in the brackets is part of the model's name.
    expect(parseAaName("Qwen3.8 Max (0902)")).toEqual({ base: "Qwen3.8 Max (0902)", effort: "default" });
  });

  it("credits rows to catalog models by name, keeping each effort, and reports the rest", () => {
    const { byModel, unmatched } = matchAaRows(parseAaResponse(response), MODEL_CATALOG);
    expect(byModel.get("claude-opus-5-5")!.map((variant) => variant.effort)).toEqual(["max", "xhigh", "high", "medium", "low"]);
    expect(byModel.get("claude-sonnet-5")!.map((variant) => variant.effort)).toEqual(["max", "xhigh", "high", "medium", "low", "non-reasoning"]);
    expect(byModel.get("qwen3.8-max")!.map((variant) => variant.name)).toEqual(["Qwen3.8 Max (0902)"]);
    expect(byModel.get("muse-spark-1.3")!.map((variant) => variant.effort)).toEqual(["max", "xhigh"]);
    expect(unmatched.map((entry) => entry.name)).toEqual([]);
    const aliased = matchAaRows([aaRow("Muse Nova 1.0 (max)", 48)], MODEL_CATALOG, { "Muse Nova 1.0": "kimi-k3" });
    expect(aliased.byModel.get("kimi-k3")![0]).toMatchObject({ effort: "max", intelligence: 48 });
  });

  it("sends the key only in the x-api-key header and never names it in an error", async () => {
    const seen: Array<{ url: string; headers?: Record<string, string> }> = [];
    const ok: FetchLike = async (url, init) => { seen.push({ url, headers: init?.headers }); return reply(response); };
    const snapshot = await fetchArtificialAnalysis("aa-test-key-123", { fetch: ok, now: () => new Date("2026-09-25T12:00:00Z") });
    expect(seen).toEqual([{ url: `${AA_MODELS_URL}?page=1`, headers: { accept: "application/json", "x-api-key": "aa-test-key-123" } }]);
    expect(AA_MODELS_URL).toBe("https://artificialanalysis.ai/api/v2/language/models/free");
    expect(snapshot).toMatchObject({ fetchedAt: "2026-09-25T12:00:00.000Z" });
    expect(snapshot.rows).toHaveLength(29);
    const refused = fetchArtificialAnalysis("aa-test-key-123", { fetch: async () => reply({}, 401) });
    await expect(refused).rejects.toThrow("artificial-analysis: HTTP 401 (the API key was refused)");
    await expect(fetchArtificialAnalysis("aa-test-key-123", { fetch: async () => reply({}, 401) })).rejects.not.toThrow("aa-test-key-123");
  });
});

describe("the API key", () => {
  const envFile = (text: string) => {
    const path = join(tempDir(), ".env");
    writeFileSync(path, text);
    return path;
  };

  it("comes from the environment first", () => {
    expect(artificialAnalysisKey({ ARTIFICIAL_ANALYSIS_API_KEY: " from-env " }, envFile("ARTIFICIAL_ANALYSIS_API_KEY=from-file\n"))).toBe("from-env");
  });

  it("reads KEY=value and export KEY=\"value\" lines from the env file", () => {
    expect(artificialAnalysisKey({}, envFile("OTHER=1\nARTIFICIAL_ANALYSIS_API_KEY=plain-value\n"))).toBe("plain-value");
    expect(artificialAnalysisKey({}, envFile('# comment\nexport ARTIFICIAL_ANALYSIS_API_KEY="quoted value"\n'))).toBe("quoted value");
    expect(artificialAnalysisKey({}, envFile("  export ARTIFICIAL_ANALYSIS_API_KEY = 'single'  \r\n"))).toBe("single");
    expect(artificialAnalysisKey({}, envFile("ARTIFICIAL_ANALYSIS_API_KEY=\n"))).toBeUndefined();
    expect(artificialAnalysisKey({}, envFile("NOT_ARTIFICIAL_ANALYSIS_API_KEY=x\n"))).toBeUndefined();
    expect(artificialAnalysisKey({}, join(tempDir(), "missing.env"))).toBeUndefined();
  });
});

describe("scoring", () => {
  const variants = (entries: Array<[string, number]>) => entries.map(([effort, intelligence]) => ({ effort, intelligence }) as Parameters<typeof scoreVariants>[0][number]);

  it("averages the medium and high variants and never counts max, xhigh or low", () => {
    expect(scoreVariants(variants([["max", 57.6], ["xhigh", 56], ["high", 53.6], ["medium", 51.2], ["low", 42.3]])))
      .toEqual({ score: 52.4, used: ["medium", "high"] });
  });

  it("takes whichever of medium and high exists, else the default or non-reasoning variant", () => {
    expect(scoreVariants(variants([["xhigh", 46.4], ["high", 46.3]]))).toEqual({ score: 46.3, used: ["high"] });
    expect(scoreVariants(variants([["default", 46.3]]))).toEqual({ score: 46.3, used: ["default"] });
    expect(scoreVariants(variants([["max", 39.5], ["non-reasoning", 24.7]]))).toEqual({ score: 24.7, used: ["non-reasoning"] });
  });

  it("estimates a model listed only at other efforts, and flags it", () => {
    expect(scoreVariants(variants([["max", 48.1], ["xhigh", 45.1]]))).toEqual({ score: 45.1, used: ["xhigh"], estimated: "xhigh" });
    expect(scoreVariants(variants([["max", 43.6], ["low", 34.5]]))).toEqual({ score: 43.6 - MAX_ESTIMATE_PENALTY, used: ["max"], estimated: "max-minus-3" });
    expect(scoreVariants([])).toBeUndefined();
  });

  it("gives no score to a model listed only at low or minimal effort", () => {
    // Kimi K3 was Añejo from its Low row (17.4) alone on 2026-11-22.
    expect(scoreVariants(variants([["low", 17.4]]))).toBeUndefined();
    expect(scoreVariants(variants([["low", 30], ["minimal", 20]]))).toBeUndefined();
    const catalog = [model("kimi", ["Kimi"]), model("other", ["Other"])];
    const lmarena = { capabilities: gradeCapabilities(catalog, matchSnapshots([lmSnapshot("lmarena:agent", [lmRow("kimi", 2), lmRow("other", 1)])], catalog).matches), date: "2026-11-18" };
    const [kimi] = classifyModels({ catalog, aa: { match: matchAaRows([aaRow("Kimi (Low)", 17.4)], catalog), date: "2026-11-20" }, lmarena, overrides: { classes: {} } });
    expect(kimi!.modelClass).toMatchObject({ modelClass: "Mezcal", source: "lmarena" });
    expect(kimi!.modelClass.variants).toEqual([expect.objectContaining({ effort: "low", used: false })]);
  });

  it("lets a newer LMArena grade decide over Artificial Analysis rows fetched too long ago", () => {
    const catalog = [model("a", ["Model A"]), model("b", ["Model B"]), model("c", ["Model C"])];
    const aa = (date: string, stale: boolean) => ({ match: matchAaRows([aaRow("Model A (high)", 20, { costPerTask: 2 }), aaRow("Model C (high)", 60)], catalog), date, stale });
    const lmarena = { capabilities: gradeCapabilities(catalog, matchSnapshots([lmSnapshot("lmarena:agent", [lmRow("a", 2), lmRow("b", 1)])], catalog).matches), date: "2026-11-18" };
    const grade = (input: Partial<Parameters<typeof classifyModels>[0]>) => classifyModels({ catalog, overrides: { classes: {} }, ...input }).map((entry) => entry.modelClass);
    // Fresh rows keep their place above LMArena.
    expect(grade({ aa: aa("2026-11-20", false), lmarena })[0]).toMatchObject({ modelClass: "Añejo", source: "artificial-analysis", score: 20 });
    // Stale rows give way, and still supply cost and speed.
    expect(grade({ aa: aa("2026-11-04", true), lmarena })[0]).toMatchObject({ modelClass: "Mezcal", source: "lmarena", sourceDate: "2026-11-18", costPerTask: 2, tokensPerSecond: 50 });
    // Not to an LMArena grade that is no newer, to bundled LMArena rows, or for a model LMArena does not grade.
    expect(grade({ aa: aa("2026-11-04", true), lmarena: { ...lmarena, date: "2026-11-01" } })[0]).toMatchObject({ source: "artificial-analysis" });
    expect(grade({ aa: aa("2026-11-04", true), lmarenaBaseline: lmarena })[0]).toMatchObject({ source: "artificial-analysis" });
    expect(grade({ aa: aa("2026-11-04", true), lmarena })[2]).toMatchObject({ modelClass: "Mezcal", source: "artificial-analysis", score: 60 });
    expect(AA_STALE_AFTER_DAYS).toBe(14);
  });

  it("marks cached Artificial Analysis rows stale after 14 days", () => {
    const dir = tempDir();
    writeFileSync(join(dir, AA_CACHE_FILE), JSON.stringify({ version: 1, snapshot: { fetchedAt: "2026-11-04T20:00:00.000Z", rows: [aaRow("Model A (high)", 20)] } }));
    writeFileSync(join(dir, "model-levels.json"), JSON.stringify({ version: 2, snapshots: [{ ...lmSnapshot("lmarena:agent", [lmRow("a", 2), lmRow("b", 1)]), publishDate: "2026-11-18" }], classes: {} }));
    const at = (now: string) => createModelLevels({ dataDir: dir, catalog: [model("a", ["Model A"]), model("b", ["Model B"])], aaBaseline: null, baseline: [],
      apiKey: () => undefined, log: () => {}, now: () => new Date(now) }).classOf("fake", "a");
    expect(at("2026-11-18T00:00:00Z")).toEqual({ modelClass: "Añejo", source: "artificial-analysis" });
    expect(at("2026-11-22T00:00:00Z")).toEqual({ modelClass: "Mezcal", source: "lmarena" });
  });

  it("gives the saturated tool-hallucination board no weight", () => {
    expect(CAPABILITY_WEIGHTS.tools).toEqual({});
    const catalog = [model("a"), model("b")];
    const snapshots = [lmSnapshot("lmarena:agent", [lmRow("a", 1), lmRow("b", 2)]), lmSnapshot("lmarena:agent_tool_hallucination", [lmRow("a", 2), lmRow("b", 1)])];
    const capabilities = gradeCapabilities(catalog, matchSnapshots(snapshots, catalog).matches);
    expect(capabilities.get("a")!.tools).toEqual({ modelClass: "Añejo", basis: "default" });
    // Only the agent board counts: a is last on it.
    expect(overallPercentile(capabilities.get("a")!)).toBe(0);
    expect(overallPercentile(capabilities.get("b")!)).toBe(1);
  });

  it("bands scores at 50, 44 and 38 by default, or at a person's bands", () => {
    expect([50, 49.9, 44, 43.9, 38, 37.9].map((score) => classForScore(score))).toEqual(["Mezcal", "Plata", "Plata", "Reposado", "Reposado", "Añejo"]);
    expect(classForScore(50, { Mezcal: 52, Plata: 45, Reposado: 40 })).toBe("Plata");
  });

  it("reads the old L1-L4 levels as classes", () => {
    expect(["L1", "L2", "L3", "L4", "Añejo", "L5", "anejo"].map(toModelClass)).toEqual(["Mezcal", "Plata", "Reposado", "Añejo", "Añejo", undefined, undefined]);
  });

  it("orders a class by cost per task, then price per token, then speed", () => {
    const grade = (costPerTask?: number, pricePer1M?: number, tokensPerSecond?: number): ModelClassGrade =>
      ({ modelClass: "Mezcal", source: "artificial-analysis", variants: [], costPerTask, pricePer1M, tokensPerSecond });
    const sorted = [grade(undefined, 1, 10), grade(1.8, 8), grade(1.6, 20), grade(undefined, 1, 90)].sort(compareWithinClass);
    expect(sorted.map((entry) => [entry.costPerTask, entry.tokensPerSecond])).toEqual([[1.6, undefined], [1.8, undefined], [undefined, 90], [undefined, 10]]);
  });
});

describe("the source chain", () => {
  const catalog = [model("a"), model("b"), model("c"), model("d")];
  const aa = { match: matchAaRows([aaRow("a (high)", 52), aaRow("a (medium)", 50), aaRow("b", 45)], catalog), date: "2026-09-25" };
  const aaBaseline = { match: matchAaRows([aaRow("a", 30), aaRow("b", 30), aaRow("c", 41)], catalog), date: "2026-09-20" };
  const lmarena = (ids: Array<[string, number]>) => {
    const capabilities = new Map(catalog.map((entry) => [entry.id, {
      agent: ids.some(([id]) => id === entry.id)
        ? { modelClass: "Añejo" as const, basis: "score" as const, percentile: ids.find(([id]) => id === entry.id)![1] }
        : { modelClass: "Añejo" as const, basis: "default" as const },
      tools: { modelClass: "Añejo" as const, basis: "default" as const }, coding: { modelClass: "Añejo" as const, basis: "default" as const },
      search: { modelClass: "Añejo" as const, basis: "default" as const }, writing: { modelClass: "Añejo" as const, basis: "default" as const },
    }]));
    return { capabilities, date: "2026-09-24" };
  };
  const classOf = (models: ReturnType<typeof classifyModels>, id: string) => models.find((entry) => entry.id === id)!.modelClass;

  it("tries Artificial Analysis, then LMArena, then the baseline, then Añejo", () => {
    const models = classifyModels({ catalog, aa, aaBaseline, lmarena: lmarena([["b", 0.9], ["c", 0.6]]), overrides: { classes: {} } });
    expect(classOf(models, "a")).toMatchObject({ modelClass: "Mezcal", source: "artificial-analysis", score: 51, sourceDate: "2026-09-25" });
    expect(classOf(models, "b")).toMatchObject({ modelClass: "Plata", source: "artificial-analysis", score: 45 });
    // Artificial Analysis has no score for c: LMArena's quartile, over the baseline's 41.
    expect(classOf(models, "c")).toMatchObject({ modelClass: "Plata", source: "lmarena", percentile: 0.6, sourceDate: "2026-09-24" });
    expect(classOf(models, "d")).toMatchObject({ modelClass: "Añejo", source: "default" });
  });

  it("falls back to the baseline without a key, and to LMArena's baseline after it", () => {
    const models = classifyModels({ catalog, aaBaseline, lmarenaBaseline: lmarena([["d", 0.8]]), overrides: { classes: {} } });
    expect(classOf(models, "c")).toMatchObject({ modelClass: "Reposado", source: "baseline", baselineOf: "artificial-analysis", sourceDate: "2026-09-20" });
    expect(classOf(models, "d")).toMatchObject({ modelClass: "Mezcal", source: "baseline", baselineOf: "lmarena" });
  });

  it("lets a person's override win, flagged, with the scored class beside it", () => {
    const models = classifyModels({ catalog, aa, overrides: { classes: { b: "Mezcal", "ollama::qwen3.8:27b": "Reposado" } } });
    expect(classOf(models, "b")).toMatchObject({ modelClass: "Mezcal", source: "override", scored: { modelClass: "Plata", source: "artificial-analysis", score: 45 } });
    const local = models.find((entry) => entry.id === "ollama::qwen3.8:27b")!;
    expect(local).toMatchObject({ overrideOnly: true, modelClass: { modelClass: "Reposado", source: "override" } });
    expect(classOf(models, "b").scored).toBeDefined();
  });

  it("applies a person's bands", () => {
    const models = classifyModels({ catalog, aa, overrides: { classes: {} }, bands: { Mezcal: 55, Plata: 50, Reposado: 45 } });
    expect(classOf(models, "a").modelClass).toBe("Plata");
    expect(classOf(models, "b").modelClass).toBe("Reposado");
  });
});

describe("refresh and the API key", () => {
  const catalog = [model("a", ["Model A"]), model("b", ["Model B"])];
  const sources = [{ id: "lmarena:agent", dataset: "lmarena-ai/leaderboard-dataset", config: "agent", split: "latest" as const }];
  const baseline = [lmSnapshot("lmarena:agent", [lmRow("a", 1), lmRow("b", 2)])];
  const aaBaseline = { fetchedAt: "2026-09-20T00:00:00.000Z", rows: [aaRow("Model A (high)", 30, { id: "a-high", costPerTask: 1.5 })] };
  const lmPage = reply({ num_rows_total: 2, rows: [{ row: { model_name: "a", score: 9, category: "overall", leaderboard_publish_date: "2026-09-25" } },
    { row: { model_name: "b", score: 1, category: "overall", leaderboard_publish_date: "2026-09-25" } }] });
  const aaResponse = { status: 200, data: [
    { id: "a-high", name: "Model A (high)", slug: "model-a-high", model_creator: { name: "Test" }, evaluations: { artificial_analysis_intelligence_index: 51 },
      pricing: { price_1m_blended_3_to_1: 4 }, median_output_tokens_per_second: 70 },
  ] };
  const setup = (key: string | undefined, fetchImpl: FetchLike, dir = tempDir()) => ({
    dir,
    levels: createModelLevels({ dataDir: dir, catalog, sources, baseline, aaBaseline, apiKey: () => key, fetch: fetchImpl,
      log: () => {}, sleep: async () => {}, now: () => new Date("2026-09-25T12:00:00Z") }),
  });

  it("fetches Artificial Analysis with the key, keeps the bundled cost per task, and never stores or reports the key", async () => {
    const urls: string[] = [];
    const { dir, levels } = setup("aa-secret-value", async (url) => { urls.push(url); return url.includes("model-rankings.json") ? reply({}, 404) : url.startsWith(AA_MODELS_URL) ? reply(aaResponse) : lmPage; });
    let changes = 0;
    levels.onChange(() => { changes += 1; });
    const result = await levels.refresh();
    expect(result).toMatchObject({ ok: true, updated: ["artificial-analysis", "lmarena:agent"], errors: [] });
    expect(urls[0]).toContain("model-rankings.json");
    expect(urls[1]).toBe(`${AA_MODELS_URL}?page=1`);
    expect(changes).toBe(1);
    const report = levels.report();
    expect(report.models.find((entry) => entry.id === "a")!.modelClass).toMatchObject({
      modelClass: "Mezcal", source: "artificial-analysis", score: 51, costPerTask: 1.5, pricePer1M: 4, tokensPerSecond: 70, sourceDate: "2026-09-25",
    });
    // b has no Artificial Analysis score: LMArena (fetched) decides.
    expect(report.models.find((entry) => entry.id === "b")!.modelClass).toMatchObject({ modelClass: "Añejo", source: "lmarena" });
    expect(report.artificialAnalysis).toMatchObject({ keyConfigured: true, origin: "live", rows: 1 });
    expect(report.attribution.artificialAnalysis).toContain("https://artificialanalysis.ai/");
    expect(report.attribution.lmarena).toContain("CC BY 4.0");
    expect(JSON.stringify(report)).not.toContain("aa-secret-value");
    for (const file of readdirSync(dir)) expect(readFileSync(join(dir, file), "utf8")).not.toContain("aa-secret-value");
    expect(JSON.parse(readFileSync(join(dir, AA_CACHE_FILE), "utf8")).snapshot.rows[0]).toMatchObject({ id: "a-high", costPerTask: 1.5 });
    // The next start reads the cached rows back.
    const again = setup(undefined, async () => { throw new Error("offline"); }, dir).levels.report();
    expect(again.models.find((entry) => entry.id === "a")!.modelClass).toMatchObject({ source: "artificial-analysis", score: 51 });
    expect(again.artificialAnalysis).toMatchObject({ keyConfigured: false, origin: "cache" });
  });

  it("uses LMArena and the baseline when there is no key, without calling Artificial Analysis", async () => {
    const urls: string[] = [];
    const { levels } = setup(undefined, async (url) => { urls.push(url); return lmPage; });
    expect(levels.report().models.find((entry) => entry.id === "a")!.modelClass).toMatchObject({ source: "baseline", baselineOf: "artificial-analysis" });
    await levels.refresh();
    expect(urls.some((url) => url.startsWith("https://artificialanalysis.ai"))).toBe(false);
    expect(levels.report().models.find((entry) => entry.id === "a")!.modelClass).toMatchObject({ modelClass: "Mezcal", source: "lmarena" });
  });

  it("keeps LMArena and the baseline when Artificial Analysis fails", async () => {
    const { levels } = setup("aa-secret-value", async (url) => (url.includes("model-rankings.json") ? reply({}, 404) : url.startsWith(AA_MODELS_URL) ? reply({}, 429) : lmPage));
    const result = await levels.refresh();
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(["artificial-analysis: HTTP 429 (the daily request limit was reached)"]);
    expect(levels.report().models.find((entry) => entry.id === "a")!.modelClass.source).toBe("lmarena");
  });

  it("writes class overrides and bands, and regrades", () => {
    const { dir, levels } = setup(undefined, async () => { throw new Error("offline"); });
    let changes = 0;
    levels.onChange(() => { changes += 1; });
    levels.setClassOverride("a", "Plata");
    levels.setClassOverride("ollama::gemma4:12b", "Reposado");
    expect(levels.classOf("fake", "a")).toEqual({ modelClass: "Plata", source: "override" });
    expect(levels.classOf("ollamaLocal", "ollama::gemma4:12b")).toEqual({ modelClass: "Reposado", source: "override" });
    // A local model nothing grades is Añejo.
    expect(levels.classOf("ollamaLocal", "ollama::llama9:8b")).toEqual({ modelClass: "Añejo", source: "default", local: true });
    levels.setClassOverride("a", null);
    levels.setBands({ Mezcal: 29, Plata: 20, Reposado: 10 });
    expect(levels.report().bands).toEqual({ Mezcal: 29, Plata: 20, Reposado: 10, custom: true });
    expect(levels.classOf("fake", "a")).toEqual({ modelClass: "Mezcal", source: "baseline" });
    levels.setBands(null);
    expect(levels.report().bands).toEqual({ Mezcal: 50, Plata: 44, Reposado: 38, custom: false });
    expect(JSON.parse(readFileSync(join(dir, OVERRIDES_FILE), "utf8"))).toEqual({ classes: { "ollama::gemma4:12b": "Reposado" } });
    expect(changes).toBe(5);
  });

  it("migrates an older overrides file's L1-L4 levels", () => {
    const { dir, levels } = setup(undefined, async () => { throw new Error("offline"); });
    writeFileSync(join(dir, OVERRIDES_FILE), JSON.stringify({ levels: { a: { "*": "L3" }, b: { coding: "L1" } } }));
    expect(levels.classOf("fake", "a")).toEqual({ modelClass: "Reposado", source: "override" });
    expect(levels.classOf("fake", "b")).toEqual({ modelClass: "Mezcal", source: "override" });
    levels.setClassOverride("a", "Plata");
    expect(JSON.parse(readFileSync(join(dir, OVERRIDES_FILE), "utf8"))).toEqual({ classes: { a: "Plata", b: "Mezcal" } });
  });
});

describe("the bundled baseline", () => {
  const levels = createModelLevels({ dataDir: tempDir(), log: () => {}, apiKey: () => undefined, fetch: async () => { throw new Error("offline"); } });
  const report = levels.report();
  const grade = (id: string) => report.models.find((entry) => entry.id === id)!.modelClass;

  it("is dated real rows, credited to the models Atomic runs", () => {
    expect(AA_BASELINE.fetchedAt).toBe("2026-09-25T00:00:00.000Z");
    expect(AA_BASELINE.rows.length).toBeGreaterThan(90);
    expect(report.artificialAnalysis).toMatchObject({ origin: "baseline", keyConfigured: false });
  });

  it("classes the frontier as Mezcal and the rest by their medium and high scores", () => {
    expect(report.classes.Mezcal).toEqual(["claude-opus-5-5", "gpt-6.2-astra", "gpt-6-astra", "claude-fable-5-2", "claude-fable-5-1"]);
    // The bundled rows are older than Claude Fable 5.2 and GPT-6.2 Astra.
    expect(grade("claude-fable-5-2")).toMatchObject({ modelClass: "Mezcal", source: "inherited", inheritedFrom: "claude-fable-5-1" });
    expect(grade("gpt-6.2-astra")).toMatchObject({ modelClass: "Mezcal", source: "inherited", inheritedFrom: "gpt-6-astra" });
    expect(grade("claude-opus-5-5")).toMatchObject({ modelClass: "Mezcal", source: "baseline", score: 52.4, costPerTask: 1.58 });
    expect(grade("claude-fable-5-1")).toMatchObject({ modelClass: "Mezcal", score: 50.1 });
    expect(grade("gpt-6-astra")).toMatchObject({ modelClass: "Mezcal", score: 50.3 });
    expect(grade("grok-4.7")).toMatchObject({ modelClass: "Plata", score: 46.3 });
    expect(grade("claude-opus-5")).toMatchObject({ modelClass: "Plata", score: 46.5 });
    expect(grade("gpt-6-sol")).toMatchObject({ modelClass: "Reposado", score: 41.3 });
    expect(grade("gemini-3.8-flash")).toMatchObject({ modelClass: "Reposado", score: 40.3 });
    expect(grade("kimi-k3")).toMatchObject({ modelClass: "Reposado", score: 40.6, estimated: "max-minus-3" });
    expect(grade("glm-5.3")).toMatchObject({ modelClass: "Reposado", estimated: "max-minus-3" });
    expect(grade("claude-sonnet-5")).toMatchObject({ modelClass: "Añejo", score: 29.9 });
    expect(byClass(report.models).Plata.slice(0, 2)).toEqual(["mimo-v2.6-pro", "grok-4.7"]);
  });
});
