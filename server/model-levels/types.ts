// Shared shapes for model classes (docs/chibitek/engine-tiers.md, "Model
// classes"). Type-only module: import it with `import type`.
import type { ClassBands, ModelClass } from "../../shared/engine-tiers.ts";

export type { ClassBands, ModelClass };

/** What an LMArena board measures. Classes come from Artificial Analysis
 * first; LMArena's capability boards are the keyless fallback. */
export type Capability = "agent" | "tools" | "coding" | "search" | "writing";

/** One model's line on one leaderboard, reduced to what grading reads.
 * Higher `score` is better on every source used here. */
export interface LeaderboardRow {
  name: string;
  organization: string;
  score: number;
  /** Confidence interval; equal to `score` when the source has none. */
  lower: number;
  upper: number;
  rank: number;
}

/** A source's rows as last fetched (or as bundled in the baseline). */
export interface SourceSnapshot {
  /** e.g. "lmarena:agent" */
  source: string;
  /** The leaderboard's own publish date for these rows (YYYY-MM-DD). */
  publishDate: string;
  /** When Atomic read them (ISO time). */
  fetchedAt: string;
  rows: LeaderboardRow[];
}

/** A model Atomic can run, with every engine and model id that runs it. */
export interface CatalogModel {
  /** Canonical id, the model's own id where one engine uses it plainly. */
  id: string;
  label: string;
  /** Artificial Analysis model names with the effort part taken off
   * (parseAaName: "Claude Opus 5.5 (Adaptive Reasoning, High Effort)" is
   * "Claude Opus 5.5"), compared after modelKey. */
  aa?: readonly string[];
  /** LMArena `model_name`s that are this model, in any spelling; compared
   * after modelKey. A row is credited to a model when its name is listed
   * here, or when the name without its effort part is one of the model's
   * ids (aliases.ts, nameResolver). */
  leaderboard: readonly string[];
  /** Engine (driverKind) and the model id that engine uses. `effort` is set
   * when the id itself names an effort (Antigravity's
   * gemini-3.8-flash-medium). */
  runs: ReadonlyArray<{ driverKind: string; model: string; effort?: string }>;
  /** Ids an engine offers for this model at a named effort or speed
   * ("claude-fable-5-2-low-fast"). They take the model's class but are not
   * ladder rungs: one rung per engine is enough (withOfferedModels). */
  variantRuns?: CatalogModel["runs"];
  /** Ollama tags that are this exact model (cloud tags only: a local tag is
   * a quantized copy and gets its level from an override or defaults). */
  ollama?: readonly string[];
}

/** A person's corrections, read from DATA_DIR/model-levels-overrides.json. */
export interface ModelLevelOverrides {
  /** Leaderboard name (LMArena, or an Artificial Analysis name without its
   * effort part) -> catalog model id, or null to ignore the name. */
  aliases: Record<string, string | null>;
  /** Model id -> class. The id may be a catalog id or any model id Atomic
   * runs (for example an Ollama tag). Older files held `levels` with L1-L4;
   * those read as classes (L1 Mezcal ... L4 Añejo). */
  classes: Record<string, ModelClass>;
  /** Intelligence Index cut-offs, when a person changed them. */
  bands?: ClassBands;
}

export interface SourceScore {
  source: string;
  name: string;
  score: number;
  lower: number;
  upper: number;
  /** Percentile among runnable models on this source, 0 (last) to 1 (first). */
  percentile: number;
  /** Percentile the top of the confidence interval would reach. */
  upperPercentile: number;
}

export interface CapabilityGrade {
  modelClass: ModelClass;
  /** Where the class came from: the LMArena boards, or the no-score default. */
  basis: "score" | "default";
  /** Weighted percentile across this capability's sources (basis "score"). */
  percentile?: number;
  upperPercentile?: number;
  /** True when the confidence interval lifted the model into this class. */
  promotedByInterval?: boolean;
  sources?: SourceScore[];
}

/** Effort variants Artificial Analysis lists as separate models. `default`
 * is a model listed without an effort; `non-reasoning` its non-reasoning
 * mode. */
export type AaEffort = "max" | "xhigh" | "high" | "medium" | "low" | "minimal" | "default" | "non-reasoning";

/** One Artificial Analysis model row, reduced to what classes read. */
export interface AaRow {
  /** Artificial Analysis' stable id. */
  id: string;
  name: string;
  slug: string;
  creator: string;
  releaseDate: string | null;
  /** Artificial Analysis Intelligence Index. */
  intelligence: number;
  /** USD per million tokens, blended 3:1 input to output. */
  pricePer1M: number | null;
  /** Median output tokens per second; null when not measured. */
  tokensPerSecond: number | null;
  /** USD to run one task of the Intelligence Index. */
  costPerTask?: number;
}

export interface AaSnapshot {
  /** When Atomic read the rows (ISO time). */
  fetchedAt: string;
  /** The Intelligence Index the scores are on ("5.1"), when the API says. */
  indexVersion?: string;
  rows: AaRow[];
}

/** One effort variant of a graded model, as the Settings matrix lists it. */
export interface ClassVariant {
  effort: AaEffort;
  name: string;
  intelligence: number;
  costPerTask: number | null;
  pricePer1M: number | null;
  tokensPerSecond: number | null;
  /** This variant's score went into the class. */
  used: boolean;
}

/** Where a model's class came from, in the order they are tried:
 * a person's override, the Chibitek rankings (the weekly report, published
 * by Chibitek), Artificial Analysis (fetched with a key), LMArena
 * (fetched, keyless), the bundled baseline, the newest graded version of
 * the same family (a version no source lists yet), then the Añejo default. */
export type ClassSource = "override" | "chibitek-rankings" | "artificial-analysis" | "lmarena" | "baseline" | "inherited" | "default";

export interface ModelClassGrade {
  modelClass: ModelClass;
  source: ClassSource;
  /** For source "baseline" (and a scored class under an override): which
   * snapshot it came from. */
  baselineOf?: "artificial-analysis" | "lmarena";
  /** For source "inherited": the graded model the class was taken from. */
  inheritedFrom?: string;
  /** The date of the data the class came from (YYYY-MM-DD). */
  sourceDate?: string;
  /** Intelligence Index the class was banded from (Artificial Analysis). */
  score?: number;
  /** The score is not a medium or high variant: xhigh, or max minus 3. */
  estimated?: "xhigh" | "max-minus-3";
  /** LMArena's overall percentile among runnable models (source lmarena). */
  percentile?: number;
  /** Under an override: what the data alone would give, and from where. */
  scored?: { modelClass: ModelClass; source: Exclude<ClassSource, "override" | "inherited" | "default">; score?: number; percentile?: number };
  /** The weekly report's order within the class (source chibitek-rankings);
   * 1 is the first fallback choice. Beats cost and speed when present. */
  rank?: number;
  /** How strong the model is among every graded one, 0 to 1, whichever
   * source graded it (withStrength). Orders Mezcal. */
  strength?: number;
  /** Ordering within a class (from the variants the score used). */
  costPerTask?: number;
  pricePer1M?: number;
  tokensPerSecond?: number;
  variants: ClassVariant[];
}

export interface GradedModel {
  id: string;
  label: string;
  runs: CatalogModel["runs"];
  variantRuns?: CatalogModel["runs"];
  /** True for an id a person's override names that is not a model of its
   * own: an id no engine offers, or one variant of a model graded apart. */
  overrideOnly?: boolean;
  modelClass: ModelClassGrade;
  /** LMArena's per-capability classes, the keyless signal. */
  capabilities: Record<Capability, CapabilityGrade>;
}

export interface UnmatchedName {
  name: string;
  organization: string;
  sources: string[];
  /** A catalog id this name probably is, never applied automatically. */
  suggestion?: string;
}
