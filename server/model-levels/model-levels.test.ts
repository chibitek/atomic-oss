// LMArena, the keyless source of model classes: parsing real rows,
// conservative alias matching, percentiles to classes (with the
// confidence-interval rule), and the cache that keeps the last good rows
// when a refresh fails. The rows under fixtures/ were recorded from the
// Hugging Face datasets server on 2026-09-25; nothing here touches the
// network. Artificial Analysis and the source chain are in classes.test.ts.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { MODEL_CATALOG, bareModelId, catalogIdFor, matchSnapshots, normalizeName, withOfferedModels } from "./aliases.ts";
import { BASELINE } from "./baseline.ts";
import { CACHE_FILE, readCache } from "./cache.ts";
import { fetchSource, type FetchLike } from "./fetch.ts";
import { classForPercentile, classWithInterval, gradeCapabilities, overallPercentile, sourcePercentiles } from "./grade.ts";
import { createModelLevels } from "./index.ts";
import { OVERRIDES_FILE, parseOverrides } from "./overrides.ts";
import { SOURCES, parseLeaderboardRows, type SourceDef } from "./sources.ts";
import type { CatalogModel, LeaderboardRow, SourceSnapshot } from "./types.ts";

const fixture = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const agentPage = fixture("lmarena-agent-page0.json") as { rows: Array<{ row: unknown }>; num_rows_total: number };
const textPage4 = fixture("lmarena-text-page4.json") as { rows: Array<{ row: unknown }>; num_rows_total: number };
const searchRows = fixture("lmarena-search-rows.json") as unknown[];

const tempDir = () => mkdtempSync(join(tmpdir(), "model-levels-"));
const row = (name: string, score: number, spread = 0): LeaderboardRow =>
  ({ name, organization: "test", score, lower: score - spread, upper: score + spread, rank: 0 });
const snapshot = (source: string, rows: LeaderboardRow[]): SourceSnapshot =>
  ({ source, publishDate: "2026-09-24", fetchedAt: "2026-09-25T00:00:00.000Z", rows });
const model = (id: string, names: string[] = [id]): CatalogModel => ({ id, label: id, leaderboard: names, runs: [{ driverKind: "fake", model: id }] });

describe("parsing real LMArena rows", () => {
  it("reads the agent boards' score schema with confidence intervals", () => {
    const { rows, publishDate } = parseLeaderboardRows(agentPage.rows.map((entry) => entry.row));
    expect(rows).toHaveLength(43);
    expect(publishDate).toBe("2026-09-24");
    expect(rows[0]).toMatchObject({ name: "Claude Fable 5.1 (Max)", organization: "anthropic", rank: 1 });
    expect(rows[0]!.lower).toBeLessThan(rows[0]!.score);
    expect(rows[0]!.upper).toBeGreaterThan(rows[0]!.score);
  });

  it("reads the arena boards' rating schema", () => {
    const { rows, publishDate } = parseLeaderboardRows(searchRows);
    expect(rows).toHaveLength(34);
    expect(publishDate).toBe("2026-08-24");
    expect(rows[0]).toMatchObject({ name: "gpt-5.6-sol-xhigh", rank: 1 });
    expect(rows[0]!.score).toBeGreaterThan(1000);
    expect(rows[0]!.upper).toBeGreaterThan(rows[0]!.score);
  });

  it("keeps only the overall category and drops rows without a score", () => {
    const { rows } = parseLeaderboardRows(textPage4.rows.map((entry) => entry.row));
    expect(rows).toHaveLength(2);
    const broken = parseLeaderboardRows([{ model_name: "x", category: "overall" }, { model_name: "", score: 1 }, null]);
    expect(broken.rows).toEqual([]);
  });
});

describe("alias matching", () => {
  const real = (source: string, raw: unknown[]) => snapshot(source, parseLeaderboardRows(raw).rows);

  it("normalizes display names and slugs to one spelling", () => {
    expect(normalizeName("Claude Fable 5.1 (Max)")).toBe("claude-fable-5.1-max");
    expect(normalizeName("gpt-5.6-sol-xhigh (codex-harness)")).toBe("gpt-5.6-sol-xhigh-codex-harness");
  });

  it("matches exact names and listed aliases, keeping the best variant", () => {
    const { matches } = matchSnapshots([real("lmarena:agent", agentPage.rows.map((e) => e.row))], MODEL_CATALOG);
    expect(matches.get("claude-fable-5-1")?.get("lmarena:agent")?.name).toBe("Claude Fable 5.1 (Max)");
    // Opus 5 is listed at High and Max; High scores higher on this board.
    expect(matches.get("claude-opus-5")?.get("lmarena:agent")?.name).toBe("Claude Opus 5 (High)");
    expect(matches.get("kimi-k3")?.get("lmarena:agent")?.name).toBe("Kimi K3 (Max)");
  });

  it("reports unlisted names instead of guessing, with at most a suggestion", () => {
    const { matches, unmatched } = matchSnapshots([real("lmarena:search", searchRows)], MODEL_CATALOG);
    const names = unmatched.map((entry) => entry.name);
    // A sibling version is not the same model.
    expect(names).toContain("claude-opus-4-6-search");
    expect(names).toContain("grok-4.3");
    expect(matches.has("grok-4.6")).toBe(false);
    expect(unmatched.find((entry) => entry.name === "grok-4.3")?.suggestion).toBeUndefined();
    const suggested = matchSnapshots([snapshot("lmarena:webdev", [row("deepseek-v4-pro-high-preview", 1)])], MODEL_CATALOG).unmatched;
    expect(suggested).toEqual([{ name: "deepseek-v4-pro-high-preview", organization: "test", sources: ["lmarena:webdev"], suggestion: "deepseek-v4-pro" }]);
  });

  it("applies a person's alias overrides, including ignoring a name", () => {
    const snap = snapshot("lmarena:agent", [row("Qwen3.8 Flash Next", 1), row("Solar Pro 4", 0)]);
    const { matches, unmatched } = matchSnapshots([snap], MODEL_CATALOG, { "qwen3.8-flash-next": "qwen3.8-max", "Solar Pro 4": null });
    expect(matches.get("qwen3.8-max")?.get("lmarena:agent")?.name).toBe("Qwen3.8 Flash Next");
    expect(unmatched).toEqual([]);
  });

  it("maps an engine's model id, including cloud Ollama tags, back to the catalog", () => {
    expect(catalogIdFor("claudeAgent", "claude-sonnet-5")).toBe("claude-sonnet-5");
    expect(catalogIdFor("kimiAgent", "kimi-code/k3")).toBe("kimi-k3");
    expect(catalogIdFor("grokAgent", "ollama::glm-5.3:cloud")).toBe("glm-5.3");
    expect(catalogIdFor("grokAgent", "ollama::qwen3.8:27b-mlx")).toBeNull();
    expect(catalogIdFor("claudeAgent", "claude-sonnet-9")).toBeNull();
    // An id another engine lists is the same model (Atomic Engine running a Hermes id).
    expect(catalogIdFor("customAcp", "nous:anthropic/claude-opus-5.5")).toBe("claude-opus-5-5");
  });

  it("lists every catalog leaderboard name only once", () => {
    const seen = new Map<string, string>();
    for (const entry of MODEL_CATALOG) {
      for (const name of entry.leaderboard) {
        const key = normalizeName(name);
        expect(seen.get(key) ?? entry.id, `${name} is listed for two models`).toBe(entry.id);
        seen.set(key, entry.id);
      }
    }
  });
});

describe("percentiles and bands", () => {
  it("places models by the share of others they beat", () => {
    const p = sourcePercentiles([{ id: "a", row: row("a", 3) }, { id: "b", row: row("b", 2) }, { id: "c", row: row("c", 1) }]);
    expect(p.get("a")).toEqual({ percentile: 1, upperPercentile: 1 });
    expect(p.get("b")).toEqual({ percentile: 0.5, upperPercentile: 0.5 });
    expect(p.get("c")).toEqual({ percentile: 0, upperPercentile: 0 });
    expect(sourcePercentiles([{ id: "solo", row: row("solo", 1) }]).get("solo")).toEqual({ percentile: 1, upperPercentile: 1 });
  });

  it("cuts classes at the quartiles: 0.75, 0.50 and 0.25", () => {
    expect([1, 0.75, 0.74, 0.5, 0.49, 0.25, 0.24, 0].map(classForPercentile))
      .toEqual(["Mezcal", "Mezcal", "Plata", "Plata", "Reposado", "Reposado", "Añejo", "Añejo"]);
  });

  it("keeps the higher class when the interval overlaps the edge, one class at most", () => {
    expect(classWithInterval(0.7, 0.8)).toEqual({ modelClass: "Mezcal", promoted: true });
    expect(classWithInterval(0.7, 0.72)).toEqual({ modelClass: "Plata", promoted: false });
    expect(classWithInterval(0.1, 1)).toEqual({ modelClass: "Reposado", promoted: true });
  });

  it("grades each capability from its weighted sources, rescaled to what a model has", () => {
    const catalog = ["a", "b", "c", "d", "e"].map((id) => model(id));
    const agent = snapshot("lmarena:agent", [row("a", 5), row("b", 4), row("c", 3), row("d", 2), row("e", 1)]);
    // On the lighter-weighted board the order is reversed; "a" is missing.
    const outcome = snapshot("lmarena:agent_task_outcome_explicit", [row("b", 1), row("c", 2), row("d", 3), row("e", 4)]);
    const { matches } = matchSnapshots([agent, outcome], catalog);
    const graded = new Map([...gradeCapabilities(catalog, matches)].map(([id, capabilities]) => [id, capabilities.agent]));
    // "a" is graded on the agent board alone.
    expect(graded.get("a")).toMatchObject({ modelClass: "Mezcal", basis: "score", percentile: 1 });
    // "b": 0.5 * 0.75 + 0.3 * 0 over 0.8 = 0.469.
    expect(graded.get("b")).toMatchObject({ modelClass: "Reposado", percentile: 0.469 });
    expect(graded.get("b")!.sources!.map((s) => s.source)).toEqual(["lmarena:agent", "lmarena:agent_task_outcome_explicit"]);
  });

  it("uses the confidence interval against the others' point scores", () => {
    const catalog = ["a", "b", "c", "d", "e"].map((id) => model(id));
    // "c" sits at 0.5; its interval top passes "b" (0.75) but not "a".
    const board = snapshot("lmarena:webdev", [row("a", 10), row("b", 8), row("c", 7, 1.5), row("d", 2), row("e", 1)]);
    const coding = new Map([...gradeCapabilities(catalog, matchSnapshots([board], catalog).matches)].map(([id, capabilities]) => [id, capabilities.coding]));
    expect(coding.get("c")).toMatchObject({ modelClass: "Mezcal", promotedByInterval: true, percentile: 0.5, upperPercentile: 0.75 });
    expect(coding.get("d")).toMatchObject({ modelClass: "Reposado", percentile: 0.25 });
  });

  it("defaults a capability with no score to Añejo, and averages scored capabilities overall", () => {
    const catalog = [model("a"), model("b"), model("local")];
    const board = snapshot("lmarena:webdev", [row("a", 2), row("b", 1)]);
    const text = snapshot("lmarena:text", [row("a", 1), row("b", 2)]);
    const graded = gradeCapabilities(catalog, matchSnapshots([board, text], catalog).matches);
    expect(graded.get("local")!.coding).toEqual({ modelClass: "Añejo", basis: "default" });
    expect(overallPercentile(graded.get("local")!)).toBeUndefined();
    // "a": coding 1, writing 0 (text is its only writing board): 0.5 overall.
    expect(overallPercentile(graded.get("a")!)).toBe(0.5);
  });

  it("rejects malformed overrides entry by entry, and reads legacy levels as classes", () => {
    const { overrides, problems } = parseOverrides({
      aliases: { good: "a", bad: 3 },
      levels: { a: { coding: "L9", agent: "L2" }, b: "L1", c: { "*": "L1" } },
      classes: { d: "Reposado", e: "Gold", f: "L4" },
      bands: { Mezcal: 40, Plata: 44, Reposado: 38 },
    });
    expect(overrides).toEqual({ aliases: { good: "a" }, classes: { a: "Plata", c: "Mezcal", d: "Reposado", f: "Añejo" } });
    expect(problems).toHaveLength(4);
    expect(parseOverrides({ bands: { Mezcal: 52, Plata: 45, Reposado: 39.5 } }).overrides.bands).toEqual({ Mezcal: 52, Plata: 45, Reposado: 39.5 });
  });
});

describe("fetching", () => {
  const agent = SOURCES.find((s) => s.id === "lmarena:agent")!;
  const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });

  it("reads a source from the datasets server and stamps the fetch time", async () => {
    const urls: string[] = [];
    const fetch: FetchLike = async (url) => { urls.push(url); return reply(agentPage); };
    const snap = await fetchSource(agent, { fetch, now: () => new Date("2026-09-25T12:00:00Z"), sleep: async () => {} });
    expect(urls).toEqual(["https://datasets-server.huggingface.co/rows?dataset=lmarena-ai%2Fleaderboard-dataset&config=agent&split=latest&offset=0&length=100"]);
    expect(snap).toMatchObject({ source: "lmarena:agent", publishDate: "2026-09-24", fetchedAt: "2026-09-25T12:00:00.000Z" });
    expect(snap.rows).toHaveLength(43);
  });

  it("pages until the overall rows end, and retries a rate limit", async () => {
    const text: SourceDef = { ...agent, id: "lmarena:text", config: "text" };
    const overall = agentPage.rows.map((e) => ({ row: { ...(e.row as object), category: "overall" } }));
    const pages = [reply({}, 429), reply({ rows: [...overall, ...overall, ...overall.slice(0, 14)], num_rows_total: 10606 }), reply(textPage4)];
    const offsets: string[] = [];
    const fetch: FetchLike = async (url) => { offsets.push(new URL(url).searchParams.get("offset")!); return pages.shift()!; };
    const snap = await fetchSource(text, { fetch, sleep: async () => {} });
    expect(offsets).toEqual(["0", "0", "100"]);
    expect(snap.rows).toHaveLength(102);
  });

  it("fails on a source with no usable rows", async () => {
    await expect(fetchSource(agent, { fetch: async () => reply({ rows: [], num_rows_total: 0 }), sleep: async () => {} })).rejects.toThrow("no usable rows");
  });
});

describe("cache and refresh", () => {
  const sources: SourceDef[] = [
    { id: "lmarena:agent", dataset: "lmarena-ai/leaderboard-dataset", config: "agent", split: "latest" },
    { id: "lmarena:webdev", dataset: "lmarena-ai/leaderboard-dataset", config: "webdev", split: "latest" },
  ];
  const catalog = [model("a"), model("b")];
  const baseline = [snapshot("lmarena:agent", [row("a", 1), row("b", 2)]), snapshot("lmarena:webdev", [row("a", 1), row("b", 2)])];
  const page = (rows: Array<[string, number]>) => ({
    ok: true, status: 200, headers: { get: () => null },
    json: async () => ({ num_rows_total: rows.length, rows: rows.map(([name, score]) => ({ row: { model_name: name, score, category: "overall", leaderboard_publish_date: "2026-09-25" } })) }),
  });
  const quiet = { log: () => {}, sleep: async () => {}, catalog, sources, baseline, aaBaseline: null, apiKey: () => undefined };
  const capability = (report: ReturnType<ReturnType<typeof createModelLevels>["report"]>, id: string, name: "agent" | "coding") =>
    report.models.find((m) => m.id === id)!.capabilities[name].modelClass;

  it("grades from the bundled baseline before any refresh", () => {
    const levels = createModelLevels({ dataDir: tempDir(), ...quiet, fetch: async () => { throw new Error("offline"); } });
    const report = levels.report();
    expect(report.sources.map((s) => s.origin)).toEqual(["baseline", "baseline"]);
    expect(report.classes.Mezcal).toEqual(["b"]);
    expect(report.models.find((m) => m.id === "b")!.modelClass).toMatchObject({ source: "baseline", baselineOf: "lmarena" });
  });

  it("writes fetched rows atomically and reads them back on the next start", async () => {
    const dir = tempDir();
    const levels = createModelLevels({ dataDir: dir, ...quiet, fetch: async (url) => (url.includes("model-rankings.json") ? { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) } : page([["a", 9], ["b", 1]])) });
    const result = await levels.refresh();
    expect(result).toMatchObject({ ok: true, updated: ["lmarena:agent", "lmarena:webdev"], errors: [] });
    const saved = JSON.parse(readFileSync(join(dir, CACHE_FILE), "utf8"));
    expect(saved.classes.a).toBe("Mezcal");
    expect(saved.snapshots[0]).toMatchObject({ source: "lmarena:agent", publishDate: "2026-09-25" });
    const reloaded = createModelLevels({ dataDir: dir, ...quiet, fetch: async () => { throw new Error("offline"); } });
    expect(reloaded.report().sources.map((s) => s.origin)).toEqual(["cache", "cache"]);
    expect(reloaded.report().classes.Mezcal).toEqual(["a"]);
    expect(reloaded.report().models.find((m) => m.id === "a")!.modelClass).toMatchObject({ modelClass: "Mezcal", source: "lmarena" });
  });

  it("keeps the last good rows for a source whose refresh fails", async () => {
    const dir = tempDir();
    const levels = createModelLevels({ dataDir: dir, ...quiet, fetch: async () => page([["a", 9], ["b", 1]]) });
    await levels.refresh();
    const failing = createModelLevels({
      dataDir: dir, ...quiet,
      fetch: async (url) => (url.includes("config=webdev") ? page([["a", 1], ["b", 9]]) : { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) }),
    });
    const result = await failing.refresh();
    expect(result.ok).toBe(false);
    expect(result.updated).toEqual(["lmarena:webdev"]);
    expect(result.errors).toEqual(["lmarena:agent: HTTP 404"]);
    const report = failing.report();
    expect(report.sources.map((s) => s.origin)).toEqual(["cache", "live"]);
    expect(capability(report, "a", "agent")).toBe("Mezcal");
    expect(capability(report, "b", "coding")).toBe("Mezcal");
  });

  it("writes nothing when every source fails, and ignores a corrupt cache", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, CACHE_FILE), "{not json");
    const levels = createModelLevels({ dataDir: dir, ...quiet, fetch: async () => { throw new Error("offline"); } });
    const result = await levels.refresh();
    expect(result.updated).toEqual([]);
    expect(readFileSync(join(dir, CACHE_FILE), "utf8")).toBe("{not json");
    expect(readCache(join(dir, CACHE_FILE), new Set(sources.map((s) => s.id)))).toEqual([]);
    expect(levels.report().sources.map((s) => s.origin)).toEqual(["baseline", "baseline"]);
  });

  it("reads overrides from the data dir on every report", () => {
    const dir = tempDir();
    const levels = createModelLevels({ dataDir: dir, ...quiet, fetch: async () => { throw new Error("offline"); } });
    writeFileSync(join(dir, OVERRIDES_FILE), JSON.stringify({ classes: { a: "Mezcal" }, aliases: { x: 5 } }));
    const report = levels.report();
    expect(report.models.find((m) => m.id === "a")!.modelClass).toMatchObject({ modelClass: "Mezcal", source: "override",
      scored: { modelClass: "Añejo", source: "baseline" } });
    expect(report.overrides.problems).toEqual(["aliases.x: expected a model id or null"]);
  });

  it("treats rows about a week old as stale", () => {
    const at = (iso: string) => () => new Date(iso);
    const fresh = createModelLevels({ dataDir: tempDir(), ...quiet, now: at("2026-09-30T20:00:00Z") });
    expect(fresh.stale()).toBe(false);
    const later = createModelLevels({ dataDir: tempDir(), ...quiet, now: at("2026-10-02T23:30:00Z") });
    expect(later.stale()).toBe(true);
    // With a key, Artificial Analysis rows never fetched are stale at once.
    expect(createModelLevels({ dataDir: tempDir(), ...quiet, apiKey: () => "test-key", now: at("2026-09-25T20:00:00Z") }).stale()).toBe(true);
  });
});

describe("the bundled baseline", () => {
  it("covers every source with real, dated rows", () => {
    expect(BASELINE.snapshots.map((s) => s.source)).toEqual(SOURCES.map((s) => s.id));
    for (const snap of BASELINE.snapshots) {
      expect(snap.publishDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(snap.rows.length).toBeGreaterThan(0);
    }
  });

  it("places the frontier models in the top quartile for agent work", () => {
    const levels = createModelLevels({ dataDir: tempDir(), log: () => {}, apiKey: () => undefined, fetch: async () => { throw new Error("offline"); } });
    const models = levels.report().models;
    expect(models.find((m) => m.id === "claude-fable-5-1")!.capabilities.agent.modelClass).toBe("Mezcal");
    expect(models.find((m) => m.id === "gpt-6-astra")!.capabilities.agent.modelClass).toBe("Mezcal");
  });
});

describe("every model the engines offer gets a class", () => {
  it("adds unknown models, joins router aliases to their catalog entry, and leaves local tags out", () => {
    const catalog = [model("gpt-6-sol")];
    const merged = withOfferedModels(catalog, [
      { driverKind: "fake", model: "gpt-6-sol", label: "GPT-6 Sol" },
      { driverKind: "hermesAgent", model: "nous:openai/gpt-6-sol", label: "GPT-6 Sol" },
      { driverKind: "kimi", model: "brand-new-9", label: "Brand New 9" },
      { driverKind: "other", model: "router/brand-new-9", label: "Brand New 9" },
      { driverKind: "kimi", model: "ollama::qwen3:8b", label: "qwen3" },
    ]);
    expect(merged.map((entry) => entry.id)).toEqual(["gpt-6-sol", "brand-new-9"]);
    expect(merged[0]!.runs).toContainEqual({ driverKind: "hermesAgent", model: "nous:openai/gpt-6-sol" });
    expect(merged[1]).toMatchObject({ label: "Brand New 9", aa: ["Brand New 9", "brand-new-9"],
      runs: [{ driverKind: "kimi", model: "brand-new-9" }, { driverKind: "other", model: "router/brand-new-9" }] });
    expect(bareModelId("nous:openai/gpt-6-sol")).toBe("gpt-6-sol");
    expect(bareModelId("ollama::qwen3")).toBe("ollama::qwen3");
  });

  it("keeps the model name of an Ollama cloud id instead of its tag", () => {
    expect(bareModelId("qwen3-coder:cloud")).toBe("qwen3-coder");
    expect(bareModelId("qwen3:8b")).toBe("qwen3");
    expect(bareModelId("zai:glm-5.3")).toBe("glm-5.3");
    expect(bareModelId("nous:qwen3-coder:cloud")).toBe("qwen3-coder");

    const merged = withOfferedModels([model("glm-5.3")], [
      { driverKind: "codex", model: "qwen3-coder:cloud", label: "Qwen3 Coder (cloud)" },
      { driverKind: "codex", model: "deepseek-v3.1:cloud", label: "DeepSeek V3.1 (cloud)" },
      { driverKind: "codex", model: "glm-5.3:cloud", label: "GLM 5.3 (cloud)" },
    ]);
    expect(merged.map((entry) => entry.id)).toEqual(["glm-5.3", "qwen3-coder", "deepseek-v3.1"]);
    expect(merged[0]!.runs).toContainEqual({ driverKind: "codex", model: "glm-5.3:cloud" });
  });

  it("grades an offered model from Artificial Analysis by name, and anything unscored as Añejo", () => {
    const levels = createModelLevels({ dataDir: tempDir(), log: () => {}, fetch: async () => { throw new Error("offline"); } });
    const unmatched = levels.report().unmatched.find((entry) => entry.sources.includes("artificial-analysis"));
    expect(unmatched).toBeDefined();
    const id = normalizeName(unmatched!.name);
    expect(levels.classOf("someEngine", id)).toBeUndefined();

    levels.setOffered([
      { driverKind: "someEngine", model: id, label: unmatched!.name },
      { driverKind: "someEngine", model: "nobody-scores-this-1", label: "Nobody Scores This" },
    ]);

    expect(levels.classOf("someEngine", id)?.source).not.toBe("default");
    expect(levels.report().unmatched.some((entry) => entry.name === unmatched!.name)).toBe(false);
    expect(levels.classOf("someEngine", "nobody-scores-this-1")).toEqual({ modelClass: "Añejo", source: "default" });
    expect(levels.report().models.find((entry) => entry.id === "nobody-scores-this-1")?.runs)
      .toEqual([{ driverKind: "someEngine", model: "nobody-scores-this-1" }]);
  });

  it("keeps an override written for an engine's prefixed model id once the engine offers that model", () => {
    const dataDir = tempDir();
    writeFileSync(join(dataDir, "model-levels-overrides.json"), JSON.stringify({ classes: { "router-go/nobody-scores-this-2": "Reposado" } }));
    const levels = createModelLevels({ dataDir, log: () => {}, fetch: async () => { throw new Error("offline"); } });
    expect(levels.classOf("routerGo", "router-go/nobody-scores-this-2")).toEqual({ modelClass: "Reposado", source: "override" });
    // Offered, it joins the catalog as "nobody-scores-this-2"; the person's class still holds.
    levels.setOffered([{ driverKind: "routerGo", model: "router-go/nobody-scores-this-2", label: "Nobody Scores This 2" }]);
    expect(levels.classOf("routerGo", "router-go/nobody-scores-this-2")).toEqual({ modelClass: "Reposado", source: "override" });
  });
});
