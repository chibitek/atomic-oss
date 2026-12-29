// Model classes: every model Atomic can run is Mezcal, Plata, Reposado or
// Añejo (docs/chibitek/engine-tiers.md, "Model classes"), graded from
// Artificial Analysis' Intelligence Index when an API key is set, from the
// keyless LMArena boards for what that leaves out, and from the bundled
// baselines before either has been fetched. Refreshed weekly, or when a
// person presses "Refresh now" in Settings.
//
// Rows start from the bundled baselines, are replaced by the cached rows in
// DATA_DIR, and then by each successful refresh. A source that fails to
// refresh keeps its last good rows. Tier ladders and failover read the
// classes through `graded` and `classOf`.
import { statSync } from "node:fs";
import { join } from "node:path";

import { DEFAULT_CLASS_BANDS, type ClassBands, type ModelClass } from "../../shared/engine-tiers.ts";
import { AA_BASELINE } from "./aa-baseline.ts";
import { MODEL_CATALOG, bareModelId, catalogIdFor, localTag, matchSnapshots, onDeviceModel, withOfferedModels, type OfferedModel } from "./aliases.ts";
import { AA_ATTRIBUTION, AA_MODELS_URL, artificialAnalysisKey, fetchArtificialAnalysis } from "./artificial-analysis.ts";
import { BASELINE } from "./baseline.ts";
import { AA_CACHE_FILE, CACHE_FILE, readAaCache, readCache, validSnapshots, writeAaCache, writeCache } from "./cache.ts";
import { setPublishedHarnessWeights } from "../ladder-order.ts";
import { CHIBITEK_RANKINGS_CACHE, fetchRankings, parseRankings, readRankingsCache, writeRankingsCache, type ChibitekRankings } from "./chibitek-rankings.ts";
import { aaScale, incomparableIndex, onBaselineScale, type AaScale } from "./aa-scale.ts";
import { AA_STALE_AFTER_DAYS, byClass, classifyModels, gradedFamilies, inheritedClass, matchAaRows, type LmarenaInput } from "./classes.ts";
import { fetchSource, type FetchLike } from "./fetch.ts";
import { PERCENTILE_CUTOFFS, gradeCapabilities } from "./grade.ts";
import { OVERRIDES_FILE, readOverrides, withClassOverride, writeOverrides } from "./overrides.ts";
import { ATTRIBUTION, CAPABILITY_WEIGHTS, SKIPPED_SOURCES, SOURCES, type SourceDef } from "./sources.ts";
import type { AaSnapshot, CatalogModel, GradedModel, ModelClassGrade, ModelLevelOverrides, SourceSnapshot, UnmatchedName } from "./types.ts";

export type { ModelClass } from "../../shared/engine-tiers.ts";
export type { GradedModel, ModelClassGrade } from "./types.ts";
export { catalogIdFor, MODEL_CATALOG, type OfferedModel } from "./aliases.ts";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** Rows older than this are refreshed: weekly, a little early so an hourly
 * check lands on the week instead of missing it by minutes. */
const REFRESH_AFTER_MS = 7 * DAY_MS - HOUR_MS;
/** After a refresh that left something stale (a source down), wait this long
 * before trying again rather than calling out every hour. */
const RETRY_AFTER_MS = 6 * HOUR_MS;

type Origin = "baseline" | "cache" | "live";

export interface ModelLevelsReport {
  generatedAt: string;
  /** Attribution lines, shown next to the classes wherever they appear. */
  attribution: { artificialAnalysis: string; lmarena: string };
  artificialAnalysis: {
    url: string;
    /** Whether an API key is set (the key itself is never reported). */
    keyConfigured: boolean;
    fetchedAt: string | null;
    origin: Origin | null;
    rows: number;
    /** The fit that puts a fetch on a newer index back on the bands' scale
     * (aa-scale.ts); null when none was needed. */
    scale: AaScale | null;
  };
  /** The published weekly rankings, when one has been fetched. */
  chibitekRankings: { week: string; fetchedAt: string; rows: number } | null;
  /** The LMArena boards, the keyless source. */
  sources: Array<{
    id: string; dataset: string; config: string; url: string;
    publishDate: string | null; fetchedAt: string | null; rows: number; origin: Origin | null;
  }>;
  skippedSources: typeof SKIPPED_SOURCES;
  weights: typeof CAPABILITY_WEIGHTS;
  /** LMArena percentiles to classes. */
  percentileCutoffs: typeof PERCENTILE_CUTOFFS;
  /** Intelligence Index cut-offs in use; `custom` when a person set them. */
  bands: ClassBands & { custom: boolean };
  /** Model ids per class, in ladder order (compareWithinClass). */
  classes: Record<ModelClass, string[]>;
  models: GradedModel[];
  unmatched: UnmatchedName[];
  overrides: { file: string; problems: string[] };
  lastRefresh: { at: string; ok: boolean; updated: string[]; errors: string[] } | null;
  refreshEveryDays: number;
}

export interface ModelLevelsOptions {
  dataDir: string;
  /** Absent: the global fetch. */
  fetch?: FetchLike;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
  /** The Artificial Analysis key, read fresh on each refresh. Absent: the
   * process environment, else ~/.atomic/.env. */
  apiKey?: () => string | undefined;
  catalog?: readonly CatalogModel[];
  sources?: readonly SourceDef[];
  baseline?: readonly SourceSnapshot[];
  aaBaseline?: AaSnapshot | null;
}

/** A model's class as tiers and failover read it. `local` marks a local
 * Ollama model no source grades (Añejo unless overridden). */
export type ClassOf = Pick<ModelClassGrade, "modelClass" | "source" | "inheritedFrom"> & { local?: boolean };

export interface ModelLevels {
  report(): ModelLevelsReport;
  /** The graded models, cached until rows or overrides change. */
  graded(): GradedModel[];
  /** The class of the model an engine runs; undefined when nothing grades it. */
  classOf(driverKind: string, model: string): ClassOf | undefined;
  refresh(): Promise<NonNullable<ModelLevelsReport["lastRefresh"]>>;
  setClassOverride(id: string, modelClass: ModelClass | null): void;
  setBands(bands: ClassBands | null): void;
  /** The models the configured engines offer. Every one is graded, so any
   * model a bot can pick has a class, not only the bundled catalog's. */
  setOffered(models: readonly OfferedModel[]): void;
  /** True when any source's rows are older than `maxAgeMs`. */
  stale(maxAgeMs?: number): boolean;
  /** Weekly refresh: checks every `intervalMs` (default hourly) and refreshes
   * when the rows are about a week old. The first check waits `firstDelayMs`
   * so a boot (or a short-lived test server) never waits on the network.
   * Timers are unref'd. */
  start(options?: { intervalMs?: number; firstDelayMs?: number }): void;
  stop(): void;
  /** Called after the classes may have changed (a refresh or an override). */
  onChange(listener: () => void): void;
}

const dateOf = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : "");

export function createModelLevels(options: ModelLevelsOptions): ModelLevels {
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message: string) => console.log(message));
  const apiKey = options.apiKey ?? (() => artificialAnalysisKey());
  const baseCatalog = options.catalog ?? MODEL_CATALOG;
  let catalog: readonly CatalogModel[] = baseCatalog;
  const field = new Set(baseCatalog.map((model) => model.id));
  let offeredKey = "";
  const sources = options.sources ?? SOURCES;
  const known = new Set(sources.map((source) => source.id));
  const cachePath = join(options.dataDir, CACHE_FILE);
  const aaCachePath = join(options.dataDir, AA_CACHE_FILE);
  const overridesPath = join(options.dataDir, OVERRIDES_FILE);

  const baselineSnapshots = validSnapshots(options.baseline ?? BASELINE.snapshots, known);
  const snapshots = new Map<string, SourceSnapshot>();
  const origins = new Map<string, Origin>();
  for (const snapshot of baselineSnapshots) {
    snapshots.set(snapshot.source, snapshot);
    origins.set(snapshot.source, "baseline");
  }
  for (const snapshot of readCache(cachePath, known)) {
    snapshots.set(snapshot.source, snapshot);
    origins.set(snapshot.source, "cache");
  }
  const aaBaseline = options.aaBaseline === undefined ? AA_BASELINE : options.aaBaseline;
  let aaFetched: AaSnapshot | null = readAaCache(aaCachePath);
  let aaOrigin: Origin | null = aaFetched ? "cache" : aaBaseline ? "baseline" : null;
  const rankingsCachePath = join(options.dataDir, CHIBITEK_RANKINGS_CACHE);
  let rankings: ChibitekRankings | null = readRankingsCache(rankingsCachePath, baseCatalog);
  setPublishedHarnessWeights(rankings?.harnesses);

  let lastRefresh: ModelLevelsReport["lastRefresh"] = null;
  let inFlight: Promise<NonNullable<ModelLevelsReport["lastRefresh"]>> | null = null;
  let firstTimer: ReturnType<typeof setTimeout> | null = null;
  let weeklyTimer: ReturnType<typeof setInterval> | null = null;
  const listeners: Array<() => void> = [];
  const changed = () => {
    memo = null;
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        log(`[model-levels] change listener failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };

  const current = () => sources.flatMap((source) => snapshots.get(source.id) ?? []);

  const lmarenaInput = (list: readonly SourceSnapshot[], aliases: ModelLevelOverrides["aliases"]): LmarenaInput & { unmatched: UnmatchedName[] } => {
    const { matches, unmatched } = matchSnapshots(list, catalog, aliases);
    const date = list.reduce<string | null>((newest, snapshot) => (!newest || snapshot.publishDate > newest ? snapshot.publishDate : newest), null);
    return { capabilities: gradeCapabilities(catalog, matches, field), date, unmatched };
  };

  const classify = () => {
    const { overrides, problems } = readOverrides(overridesPath);
    const fetchedLmarena = current().filter((snapshot) => origins.get(snapshot.source) !== "baseline");
    const lmarena = lmarenaInput(current(), overrides.aliases);
    // A fetch on a newer Intelligence Index is read on the baseline's scale,
    // the one the bands were set on (aa-scale.ts).
    const scale = aaFetched && aaBaseline ? aaScale(aaFetched.rows, aaBaseline.rows) : null;
    const aa = aaFetched ? matchAaRows(onBaselineScale(aaFetched, scale).rows, catalog, overrides.aliases) : undefined;
    const aaBase = aaBaseline ? matchAaRows(aaBaseline.rows, catalog, overrides.aliases) : undefined;
    const models = classifyModels({
      catalog,
      ...(rankings ? { rankings } : {}),
      ...(aa ? { aa: { match: aa, date: dateOf(aaFetched!.fetchedAt), stale: now().getTime() - Date.parse(aaFetched!.fetchedAt) > AA_STALE_AFTER_DAYS * DAY_MS } } : {}),
      ...(aaBase ? { aaBaseline: { match: aaBase, date: dateOf(aaBaseline!.fetchedAt) } } : {}),
      // Fetched LMArena rows rank above the baselines; while only bundled
      // rows are known, LMArena is the last baseline.
      ...(fetchedLmarena.length ? { lmarena } : { lmarenaBaseline: lmarena }),
      overrides,
      ...(overrides.bands ? { bands: overrides.bands } : {}),
    });
    const unmatched = new Map<string, UnmatchedName>();
    for (const entry of [...(aa ?? aaBase)?.unmatched ?? [], ...lmarena.unmatched]) unmatched.set(`${entry.sources[0]}:${entry.name}`, entry);
    return { models, unmatched: [...unmatched.values()], problems, bands: overrides.bands, scale };
  };

  // Classes are read on every turn start and failover; they are cached until
  // a refresh, an override, or a change to the overrides file on disk.
  let memo: { key: string; value: ReturnType<typeof classify> } | null = null;
  const overridesKey = () => {
    try {
      const stat = statSync(overridesPath);
      return `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return "none";
    }
  };
  const classified = () => {
    const key = overridesKey();
    if (!memo || memo.key !== key) memo = { key, value: classify() };
    return memo.value;
  };

  const report = (): ModelLevelsReport => {
    const { models, unmatched, problems, bands, scale } = classified();
    return {
      generatedAt: now().toISOString(),
      attribution: { artificialAnalysis: AA_ATTRIBUTION, lmarena: ATTRIBUTION },
      artificialAnalysis: {
        url: AA_MODELS_URL,
        keyConfigured: Boolean(apiKey()),
        fetchedAt: (aaFetched ?? aaBaseline)?.fetchedAt ?? null,
        origin: aaOrigin,
        rows: (aaFetched ?? aaBaseline)?.rows.length ?? 0,
        scale,
      },
      chibitekRankings: rankings
        ? { week: rankings.week, fetchedAt: rankings.fetchedAt, rows: rankings.rows.length }
        : null,
      sources: sources.map((source) => {
        const snapshot = snapshots.get(source.id);
        return {
          id: source.id, dataset: source.dataset, config: source.config,
          url: `https://huggingface.co/datasets/${source.dataset}/viewer/${source.config}/${source.split}`,
          publishDate: snapshot?.publishDate ?? null, fetchedAt: snapshot?.fetchedAt ?? null,
          rows: snapshot?.rows.length ?? 0, origin: origins.get(source.id) ?? null,
        };
      }),
      skippedSources: SKIPPED_SOURCES,
      weights: CAPABILITY_WEIGHTS,
      percentileCutoffs: PERCENTILE_CUTOFFS,
      bands: { ...(bands ?? DEFAULT_CLASS_BANDS), custom: Boolean(bands) },
      classes: byClass(models),
      models,
      unmatched,
      overrides: { file: overridesPath, problems },
      lastRefresh,
      refreshEveryDays: 7,
    };
  };

  const graded = () => classified().models;

  // Built once per grading: classOf runs on every turn start and failover.
  const lookups = new WeakMap<GradedModel[], { byId: Map<string, GradedModel>; families: ReturnType<typeof gradedFamilies> }>();
  const lookupOf = (models: GradedModel[]) => {
    let lookup = lookups.get(models);
    if (!lookup) lookups.set(models, (lookup = { byId: new Map(models.map((entry) => [entry.id, entry])), families: gradedFamilies(models) }));
    return lookup;
  };

  const classOf = (driverKind: string, model: string): ClassOf | undefined => {
    const { byId, families } = lookupOf(graded());
    const of = ({ modelClass }: GradedModel): ClassOf =>
      ({ modelClass: modelClass.modelClass, source: modelClass.source, ...(modelClass.inheritedFrom ? { inheritedFrom: modelClass.inheritedFrom } : {}) });
    // An override written for exactly this id ("opencode-go/kimi-k3", or one
    // effort's "gpt-5.5-high") names this id alone; the model it belongs to
    // keeps its own class under every other id.
    const exact = byId.get(model) ?? byId.get(bareModelId(model));
    if (exact?.overrideOnly) return of(exact);
    const found = byId.get(catalogIdFor(driverKind, model, catalog) ?? model);
    if (found && found.modelClass.source !== "default") return of(found);
    if (localTag(model) !== undefined || onDeviceModel(driverKind, model)) return { modelClass: "Añejo", source: "default", local: true };
    if (found) return { modelClass: found.modelClass.modelClass, source: "default" };
    // An id no engine has listed yet: a version newer than every graded one
    // of its family takes that family's newest class (classes.ts).
    const inherited = inheritedClass(bareModelId(model), families);
    return inherited ? { ...inherited, source: "inherited" } : undefined;
  };

  const runRefresh = async () => {
    const fetch = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
    const updated: string[] = [];
    const errors: string[] = [];
    // The Chibitek rankings first: cheap, public, and the classes' top source.
    // A 404 means Chibitek has not published yet: skip quietly, never an error.
    try {
      const document = await fetchRankings({ fetch, now });
      const parsed = parseRankings(document, catalog, now().toISOString());
      if (!parsed) throw new Error("chibitek-rankings: no usable rows");
      rankings = parsed.rankings;
      setPublishedHarnessWeights(rankings.harnesses);
      writeRankingsCache(rankingsCachePath, document, now());
      updated.push("chibitek-rankings");
    } catch (error) {
      if (!(error instanceof Error && error.message.endsWith("HTTP 404"))) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    const key = apiKey();
    if (key) {
      try {
        const live = await fetchArtificialAnalysis(key, { fetch, now });
        const incomparable = aaBaseline && incomparableIndex(live, aaBaseline.rows);
        if (incomparable) throw new Error(incomparable);
        // A row without a cost per task keeps the bundled figure for the same
        // row (Artificial Analysis ids are stable).
        const costs = new Map((aaBaseline?.rows ?? []).filter((row) => row.costPerTask !== undefined).map((row) => [row.id, row.costPerTask!]));
        aaFetched = { ...live, rows: live.rows.map((row) => (row.costPerTask === undefined && costs.has(row.id) ? { ...row, costPerTask: costs.get(row.id)! } : row)) };
        aaOrigin = "live";
        updated.push("artificial-analysis");
        writeAaCache(aaCachePath, aaFetched, now());
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    let lmarenaUpdated = 0;
    for (const source of sources) {
      try {
        const snapshot = await fetchSource(source, { fetch, now, sleep: options.sleep });
        snapshots.set(source.id, snapshot);
        origins.set(source.id, "live");
        updated.push(source.id);
        lmarenaUpdated += 1;
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    memo = null;
    if (lmarenaUpdated > 0) {
      try {
        writeCache(cachePath, current(), graded(), now());
      } catch (error) {
        errors.push(`cache write failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    lastRefresh = { at: now().toISOString(), ok: errors.length === 0, updated, errors };
    if (errors.length) log(`[model-levels] refreshed ${updated.length} source(s); kept last good rows for the rest: ${errors.join("; ")}`);
    else log(`[model-levels] refreshed ${updated.length} source(s)`);
    changed();
    return lastRefresh;
  };

  const refresh = () => {
    inFlight ??= runRefresh().finally(() => { inFlight = null; });
    return inFlight;
  };

  const stale = (maxAgeMs = REFRESH_AFTER_MS) => {
    const cutoff = now().getTime() - maxAgeMs;
    const old = (iso: string | undefined) => {
      const at = Date.parse(iso ?? "");
      return !Number.isFinite(at) || at < cutoff;
    };
    if (apiKey() && old(aaFetched?.fetchedAt)) return true;
    if (rankings && old(rankings.fetchedAt)) return true;
    return sources.some((source) => old(snapshots.get(source.id)?.fetchedAt));
  };

  const tick = () => {
    if (!stale()) return;
    if (lastRefresh && now().getTime() - Date.parse(lastRefresh.at) < RETRY_AFTER_MS) return;
    void refresh().catch((error) => log(`[model-levels] refresh failed: ${error instanceof Error ? error.message : String(error)}`));
  };

  const saveOverrides = (update: (overrides: ModelLevelOverrides) => ModelLevelOverrides) => {
    writeOverrides(overridesPath, update(readOverrides(overridesPath).overrides));
    changed();
  };

  return {
    report,
    graded,
    classOf,
    refresh,
    stale,
    setClassOverride(id, modelClass) {
      saveOverrides((overrides) => withClassOverride(overrides, id, modelClass));
    },
    setBands(bands) {
      saveOverrides(({ bands: _old, ...overrides }) => (bands ? { ...overrides, bands } : overrides));
    },
    setOffered(models) {
      const key = models.map((entry) => `${entry.driverKind}\u0000${entry.model}\u0000${entry.label}`).sort().join("\n");
      if (key === offeredKey) return;
      offeredKey = key;
      catalog = withOfferedModels(baseCatalog, models);
      changed();
    },
    onChange(listener) {
      listeners.push(listener);
    },
    start({ intervalMs = HOUR_MS, firstDelayMs = 10 * 60_000 } = {}) {
      if (firstTimer || weeklyTimer) return;
      firstTimer = setTimeout(() => { firstTimer = null; tick(); }, firstDelayMs);
      firstTimer.unref?.();
      weeklyTimer = setInterval(tick, intervalMs);
      weeklyTimer.unref?.();
    },
    stop() {
      if (firstTimer) clearTimeout(firstTimer);
      if (weeklyTimer) clearInterval(weeklyTimer);
      firstTimer = null;
      weeklyTimer = null;
    },
  };
}
