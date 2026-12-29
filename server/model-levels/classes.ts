// Model classes (docs/chibitek/engine-tiers.md, "Model classes"): every
// model Atomic can run is Mezcal, Plata, Reposado or Añejo.
//
// Scoring (Artificial Analysis): a model is graded on its medium and high
// reasoning-effort variants only. Its score is the mean of the two
// Intelligence Index scores when both exist, else whichever exists, else its
// default (or non-reasoning) variant. A model listed only at other efforts
// gets a documented estimate, flagged as such: its xhigh score, else its max
// score minus 3. A model listed only at low or minimal effort has no score
// (a low row says little about the model at the efforts it is run at), and
// the next source decides. The score is banded (Mezcal >= 50,
// Plata >= 44, Reposado >= 38, else Añejo; editable).
//
// Sources, per model, first one with a score wins:
//   1. a person's override
//   2. Artificial Analysis, fetched with a key (live or its cache); rows
//      fetched more than AA_STALE_AFTER_DAYS ago give way to a newer
//      LMArena grade, and still supply cost and speed
//   3. LMArena, fetched without a key (live or its cache): the model's
//      overall percentile among runnable models, by quartile
//   4. the bundled baseline: Artificial Analysis rows, then LMArena rows
//   5. the newest graded version of the same family, for a version newer
//      than every graded one (claude-fable-5-3 while 5-2 is the newest
//      graded): a new release is not worse than the one it replaces, and
//      the default would hide it from every ladder until a board lists it
//   6. Añejo, as a default
import { MODEL_CLASSES, classForScore, DEFAULT_CLASS_BANDS, type ClassBands, type ModelClass } from "../../shared/engine-tiers.ts";
import { bareModelId, nameResolver, normalizeName, suggestionFor } from "./aliases.ts";
import { parseAaName } from "./artificial-analysis.ts";
import type { ChibitekRankings } from "./chibitek-rankings.ts";
import { classForPercentile, overallPercentile } from "./grade.ts";
import { compareVersions, familyOf, modelKey, newerVersion, type ModelFamily } from "./model-ids.ts";
import type {
  AaEffort, AaRow, Capability, CapabilityGrade, CatalogModel, ClassVariant, GradedModel, ModelClassGrade, ModelLevelOverrides, UnmatchedName,
} from "./types.ts";

/** Fetched Artificial Analysis rows older than this no longer outrank a
 * newer LMArena grade: a cache left behind by a key that is gone, or a fetch
 * that keeps failing, would otherwise decide classes for good. */
export const AA_STALE_AFTER_DAYS = 14;

/** How far below its max score a model listed only at max is placed. */
export const MAX_ESTIMATE_PENALTY = 3;

const EFFORT_ORDER: readonly AaEffort[] = ["max", "xhigh", "high", "medium", "low", "minimal", "default", "non-reasoning"];

export interface VariantScore {
  score: number;
  used: AaEffort[];
  estimated?: "xhigh" | "max-minus-3";
}

const round1 = (value: number) => Math.round(value * 10) / 10;
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** The score a model's variants give it, or undefined when it has none. */
export function scoreVariants(variants: ReadonlyArray<Pick<ClassVariant, "effort" | "intelligence">>): VariantScore | undefined {
  const at = (effort: AaEffort) => variants.find((variant) => variant.effort === effort);
  const graded = [at("medium"), at("high")].filter((variant) => variant !== undefined);
  if (graded.length) return { score: round1(mean(graded.map((variant) => variant.intelligence))), used: graded.map((variant) => variant.effort) };
  const plain = at("default") ?? at("non-reasoning");
  if (plain) return { score: plain.intelligence, used: [plain.effort] };
  const xhigh = at("xhigh");
  if (xhigh) return { score: xhigh.intelligence, used: ["xhigh"], estimated: "xhigh" };
  const max = at("max");
  if (max) return { score: round1(max.intelligence - MAX_ESTIMATE_PENALTY), used: ["max"], estimated: "max-minus-3" };
  return undefined;
}

export interface AaMatch {
  /** Catalog id -> its variants, one per effort (the best row when a board
   * lists two), in effort order. `used` is not set yet. */
  byModel: Map<string, ClassVariant[]>;
  unmatched: UnmatchedName[];
}

/** Credits each Artificial Analysis row to a catalog model by its name
 * without the effort part: a name the catalog's `aa` names or a person's
 * alias override list, or one that is a model's id ("Claude Sonnet 5.5" is
 * claude-sonnet-5-5); anything else is reported, never guessed. */
export function matchAaRows(
  rows: readonly AaRow[],
  catalog: readonly CatalogModel[],
  aliasOverrides: ModelLevelOverrides["aliases"] = {},
): AaMatch {
  const resolve = nameResolver(catalog, (model) => model.aa ?? [], aliasOverrides);
  const ids = new Set(catalog.map((model) => model.id));

  const byModel = new Map<string, Map<AaEffort, ClassVariant>>();
  const unmatched = new Map<string, UnmatchedName>();
  for (const row of rows) {
    const { base, effort } = parseAaName(row.name);
    const id = resolve(base);
    if (id === null) continue;
    if (id === undefined) {
      const key = normalizeName(base);
      if (!unmatched.has(key)) {
        const suggestion = suggestionFor(key, ids);
        unmatched.set(key, { name: base, organization: row.creator, sources: ["artificial-analysis"], ...(suggestion ? { suggestion } : {}) });
      }
      continue;
    }
    let efforts = byModel.get(id);
    if (!efforts) byModel.set(id, (efforts = new Map()));
    const seen = efforts.get(effort);
    if (seen && seen.intelligence >= row.intelligence) continue;
    efforts.set(effort, {
      effort, name: row.name, intelligence: row.intelligence, costPerTask: row.costPerTask ?? null,
      pricePer1M: row.pricePer1M, tokensPerSecond: row.tokensPerSecond, used: false,
    });
  }
  return {
    byModel: new Map([...byModel].map(([id, efforts]) => [id,
      [...efforts.values()].sort((a, b) => EFFORT_ORDER.indexOf(a.effort) - EFFORT_ORDER.indexOf(b.effort))])),
    unmatched: [...unmatched.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

const meanOf = (values: ReadonlyArray<number | null>): number | undefined => {
  const known = values.filter((value): value is number => value !== null);
  return known.length ? Math.round(mean(known) * 1000) / 1000 : undefined;
};

/** Scored grade from one model's Artificial Analysis variants. */
function aaGrade(variants: readonly ClassVariant[], bands: ClassBands): Omit<ModelClassGrade, "source"> | undefined {
  const scored = scoreVariants(variants);
  if (!scored) return undefined;
  const marked = variants.map((variant) => ({ ...variant, used: scored.used.includes(variant.effort) }));
  const used = marked.filter((variant) => variant.used);
  const costPerTask = meanOf(used.map((variant) => variant.costPerTask));
  const pricePer1M = meanOf(used.map((variant) => variant.pricePer1M));
  const tokensPerSecond = meanOf(used.map((variant) => variant.tokensPerSecond));
  return {
    modelClass: classForScore(scored.score, bands), score: scored.score,
    ...(scored.estimated ? { estimated: scored.estimated } : {}),
    ...(costPerTask !== undefined ? { costPerTask } : {}),
    ...(pricePer1M !== undefined ? { pricePer1M } : {}),
    ...(tokensPerSecond !== undefined ? { tokensPerSecond } : {}),
    variants: marked,
  };
}

export interface AaInput {
  match: AaMatch;
  /** YYYY-MM-DD of the fetch (or of the baseline). */
  date: string;
  /** Fetched more than AA_STALE_AFTER_DAYS ago. */
  stale?: boolean;
}

export interface LmarenaInput {
  capabilities: Map<string, Record<Capability, CapabilityGrade>>;
  /** Newest publish date among its sources. */
  date: string | null;
}

export interface ClassifyInput {
  catalog: readonly CatalogModel[];
  /** The published weekly rankings (live or cached); absent when never fetched. */
  rankings?: ChibitekRankings;
  /** Fetched with a key (live or cached); absent without a key or a fetch. */
  aa?: AaInput;
  aaBaseline?: AaInput;
  /** Fetched LMArena rows; absent while only the baseline's are known. */
  lmarena?: LmarenaInput;
  lmarenaBaseline?: LmarenaInput;
  overrides: Pick<ModelLevelOverrides, "classes">;
  bands?: ClassBands;
}

const lmarenaClass = (input: LmarenaInput | undefined, id: string) => {
  const capabilities = input?.capabilities.get(id);
  const percentile = capabilities ? overallPercentile(capabilities) : undefined;
  return percentile === undefined ? undefined : { modelClass: classForPercentile(percentile), percentile };
};

type Sibling = { id: string; family: ModelFamily; modelClass: ModelClass };

/** The models a source or a person grades, by family (model-ids.ts). */
export function gradedFamilies(models: readonly GradedModel[]): Map<string, Sibling[]> {
  const families = new Map<string, Sibling[]>();
  for (const model of models) {
    const { source, modelClass } = model.modelClass;
    const family = model.overrideOnly || source === "default" || source === "inherited" ? undefined : familyOf(modelKey(model.id));
    if (family && !family.latest) families.set(family.family, [...families.get(family.family) ?? [], { id: model.id, family, modelClass }]);
  }
  return families;
}

/** The class an ungraded id takes from its family: that of the newest
 * graded version, and only when the id is newer than every graded one. An
 * older or in-between version stays ungraded, another family never counts,
 * and an id still carrying a provider or a tag (a local or routed copy) is
 * not a plain model name. */
export function inheritedClass(id: string, families: ReadonlyMap<string, readonly Sibling[]>): { modelClass: ModelClass; inheritedFrom: string } | undefined {
  if (/[:/]/.test(id)) return undefined;
  const family = familyOf(modelKey(id));
  const siblings = family && families.get(family.family);
  if (!family || !siblings?.every((sibling) => newerVersion(family, sibling.family))) return undefined;
  const newest = siblings.reduce((best, sibling) => (compareVersions(sibling.family.version, best.family.version) > 0 ? sibling : best));
  return { modelClass: newest.modelClass, inheritedFrom: newest.id };
}

/** Every catalog model's class, and every id a class override names apart
 * from its model. A person's override for a model's id, in any spelling,
 * is the model's class at every effort; an override for one variant's id
 * ("gpt-5.5-high") is that id's class alone. */
export function classifyModels(input: ClassifyInput): GradedModel[] {
  const bands = input.bands ?? DEFAULT_CLASS_BANDS;
  const emptyCapabilities = (): Record<Capability, CapabilityGrade> => ({
    agent: { modelClass: "Añejo", basis: "default" }, tools: { modelClass: "Añejo", basis: "default" },
    coding: { modelClass: "Añejo", basis: "default" }, search: { modelClass: "Añejo", basis: "default" },
    writing: { modelClass: "Añejo", basis: "default" },
  });

  const ranked = new Map((input.rankings?.rows ?? []).map((row) => [row.catalogId, row]));

  const scoredGrade = (id: string): ModelClassGrade => {
    // Variants (and ordering data) from the freshest Artificial Analysis rows
    // that list the model, whichever source decides its class.
    const variants = input.aa?.match.byModel.get(id) ?? input.aaBaseline?.match.byModel.get(id) ?? [];
    const fetched = input.aa?.match.byModel.get(id);
    const fromAa = fetched ? aaGrade(fetched, bands) : undefined;
    // The weekly Chibitek rankings outrank every graded source; a person's
    // override still wins (withOverride wraps this).
    const ranking = ranked.get(id);
    if (ranking) {
      const metrics = variants.length ? aaGrade(variants, bands) : undefined;
      return {
        modelClass: ranking.modelClass, source: "chibitek-rankings", sourceDate: input.rankings!.week,
        rank: ranking.rank, variants: metrics?.variants ?? [],
        ...(metrics?.costPerTask !== undefined ? { costPerTask: metrics.costPerTask } : {}),
        ...(metrics?.pricePer1M !== undefined ? { pricePer1M: metrics.pricePer1M } : {}),
        ...(metrics?.tokensPerSecond !== undefined ? { tokensPerSecond: metrics.tokensPerSecond } : {}),
      };
    }
    const live = lmarenaClass(input.lmarena, id);
    const outdated = Boolean(input.aa?.stale && live && (input.lmarena!.date ?? "") > input.aa.date);
    if (fromAa && !outdated) return { ...fromAa, source: "artificial-analysis", sourceDate: input.aa!.date };
    const metrics = variants.length ? aaGrade(variants, bands) : undefined;
    // Rows that give no score (low effort only) are still listed, unused.
    const withVariants = { variants: metrics?.variants ?? variants,
      ...(metrics?.costPerTask !== undefined ? { costPerTask: metrics.costPerTask } : {}),
      ...(metrics?.pricePer1M !== undefined ? { pricePer1M: metrics.pricePer1M } : {}),
      ...(metrics?.tokensPerSecond !== undefined ? { tokensPerSecond: metrics.tokensPerSecond } : {}) };
    if (live) return { ...withVariants, ...live, source: "lmarena", ...(input.lmarena!.date ? { sourceDate: input.lmarena!.date } : {}) };
    const baseline = input.aaBaseline?.match.byModel.get(id);
    const fromBaseline = baseline ? aaGrade(baseline, bands) : undefined;
    if (fromBaseline) return { ...fromBaseline, source: "baseline", baselineOf: "artificial-analysis", sourceDate: input.aaBaseline!.date };
    const old = lmarenaClass(input.lmarenaBaseline, id);
    if (old) {
      return { ...withVariants, ...old, source: "baseline", baselineOf: "lmarena",
        ...(input.lmarenaBaseline!.date ? { sourceDate: input.lmarenaBaseline!.date } : {}) };
    }
    return { ...withVariants, modelClass: "Añejo", source: "default" };
  };

  const withOverride = (modelClass: ModelClass | undefined, grade: ModelClassGrade): ModelClassGrade => {
    if (!modelClass) return grade;
    const { modelClass: scoredClass, source, score, percentile, ...rest } = grade;
    return {
      ...rest, modelClass, source: "override",
      ...(source !== "override" && source !== "default" && source !== "inherited"
        ? { scored: { modelClass: scoredClass, source, ...(score !== undefined ? { score } : {}), ...(percentile !== undefined ? { percentile } : {}) } }
        : {}),
      ...(score !== undefined ? { score } : {}),
    };
  };

  const overrides = input.overrides.classes;
  const overrideIds = Object.keys(overrides).sort();
  const spelled = new Map<string, string>();
  for (const id of overrideIds) if (!spelled.has(modelKey(id))) spelled.set(modelKey(id), id);
  const applied = new Set<string>();
  const scored = new Map<string, ModelClassGrade>();

  const capabilitiesOf = (id: string) => input.lmarena?.capabilities.get(id) ?? input.lmarenaBaseline?.capabilities.get(id) ?? emptyCapabilities();
  const graded: GradedModel[] = input.catalog.map((model) => {
    const overrideId = overrides[model.id] ? model.id : spelled.get(modelKey(model.id));
    if (overrideId !== undefined) applied.add(overrideId);
    const grade = scoredGrade(model.id);
    scored.set(model.id, grade);
    return {
      id: model.id, label: model.label, runs: model.runs, ...(model.variantRuns ? { variantRuns: model.variantRuns } : {}),
      modelClass: withOverride(overrideId === undefined ? undefined : overrides[overrideId], grade),
      capabilities: capabilitiesOf(model.id),
    };
  });

  const families = gradedFamilies(graded);
  for (const model of graded) {
    if (model.modelClass.source !== "default") continue;
    const inherited = inheritedClass(model.id, families);
    if (inherited) model.modelClass = { ...model.modelClass, ...inherited, source: "inherited" };
  }

  for (const id of overrideIds) {
    if (applied.has(id)) continue;
    // The engine ids that are exactly this id leave their model: its class
    // is the model's everywhere but here.
    const mine = (run: { model: string }) => run.model === id || bareModelId(run.model) === id;
    const owner = graded.find((model) => !model.overrideOnly && [...model.runs, ...model.variantRuns ?? []].some(mine));
    const runs = owner ? [...owner.runs, ...owner.variantRuns ?? []].filter(mine) : [];
    if (owner) {
      owner.runs = owner.runs.filter((run) => !mine(run));
      if (owner.variantRuns) owner.variantRuns = owner.variantRuns.filter((run) => !mine(run));
    }
    graded.push({
      id, label: id, runs, overrideOnly: true,
      modelClass: withOverride(overrides[id], (owner && scored.get(owner.id)) ?? { modelClass: "Añejo", source: "default", variants: [] }),
      capabilities: owner?.capabilities ?? emptyCapabilities(),
    });
  }
  return withStrength(graded);
}

/** A version newer than the graded one it takes its class from goes just
 * ahead of it; newer than one the weekly report ranks (which may have no
 * score), ahead of every model the report does not rank. */
const NEWER_VERSION = 0.0001;

/** Every model's strength on one 0 to 1 scale, so models graded by different
 * sources can be ordered: its standing among the Artificial Analysis scores,
 * else its LMArena percentile, else that of the version it inherits from. A
 * person's override moves a model's class, not its strength. */
function withStrength(graded: GradedModel[]): GradedModel[] {
  const scores = graded.flatMap(({ modelClass: { score } }) => score ?? []);
  const own = ({ score, percentile, scored }: ModelClassGrade): number | undefined =>
    score !== undefined ? (scores.length === 1 ? 1 : scores.filter((other) => other < score).length / (scores.length - 1)) : percentile ?? scored?.percentile;
  const byId = new Map(graded.map((model) => [model.id, own(model.modelClass)]));
  const ranks = new Map(graded.map(({ id, modelClass }) => [id, modelClass.rank]));
  for (const { id, modelClass } of graded) {
    const parent = modelClass.inheritedFrom;
    const parentRank = parent === undefined ? undefined : ranks.get(parent);
    const inherited = parent === undefined ? undefined : parentRank !== undefined ? 1 + 1 / (1 + parentRank) : byId.get(parent);
    const strength = byId.get(id) ?? (inherited === undefined ? undefined : inherited + NEWER_VERSION);
    if (strength !== undefined) modelClass.strength = strength;
  }
  return graded;
}

/** Better class first. Inside a class, the weekly report's rank (ranked
 * before unranked, lower rank first). Then Mezcal, the class a turn asks for
 * to get the best model, puts the strongest first whatever it costs (Erick,
 * 2026-12-23); every other class puts the cheapest per task first, then the
 * cheapest per token, then the fastest. A model without a figure goes after
 * those with one. */
export function compareWithinClass(a: ModelClassGrade, b: ModelClassGrade): number {
  const byClassFirst = MODEL_CLASSES.indexOf(a.modelClass) - MODEL_CLASSES.indexOf(b.modelClass);
  if (byClassFirst) return byClassFirst;
  const rank = (a.rank ?? Infinity) - (b.rank ?? Infinity);
  if (rank) return rank;
  if (a.modelClass === "Mezcal" && a.strength !== b.strength) return (b.strength ?? -1) - (a.strength ?? -1);
  const cost = (a.costPerTask ?? Infinity) - (b.costPerTask ?? Infinity);
  if (cost) return Number.isNaN(cost) ? 0 : cost;
  const price = (a.pricePer1M ?? Infinity) - (b.pricePer1M ?? Infinity);
  if (price) return Number.isNaN(price) ? 0 : price;
  return (b.tokensPerSecond ?? 0) - (a.tokensPerSecond ?? 0);
}

/** Model ids per class, in ladder order. */
export function byClass(models: readonly GradedModel[]): Record<ModelClass, string[]> {
  const out = Object.fromEntries(MODEL_CLASSES.map((modelClass) => [modelClass, [] as string[]])) as Record<ModelClass, string[]>;
  for (const model of [...models].sort((a, b) => compareWithinClass(a.modelClass, b.modelClass) || a.id.localeCompare(b.id))) {
    out[model.modelClass.modelClass].push(model.id);
  }
  return out;
}
