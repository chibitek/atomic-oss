// Model classes in the renderer (docs/chibitek/engine-tiers.md, "Model
// classes"): GET /api/model-levels read once and shared, so the model chip
// can say "Mezcal (Med)" and the picker can badge each model. Settings
// replaces the shared report after "Refresh now" or an override.
import { useEffect, useSyncExternalStore } from "react";

import { api } from "@/state/store";
import { effortShort, type ClassBands, type ModelClass } from "../../shared/engine-tiers";

export type ClassSource = "override" | "chibitek-rankings" | "artificial-analysis" | "lmarena" | "baseline" | "inherited" | "default";

export interface ClassVariantView {
  effort: string;
  name: string;
  intelligence: number;
  costPerTask: number | null;
  pricePer1M: number | null;
  tokensPerSecond: number | null;
  used: boolean;
}

export interface GradedModelView {
  id: string;
  label: string;
  runs: Array<{ driverKind: string; model: string; effort?: string }>;
  /** The model's ids at a named effort or speed: the same class, no rung. */
  variantRuns?: Array<{ driverKind: string; model: string; effort?: string }>;
  overrideOnly?: boolean;
  modelClass: {
    modelClass: ModelClass;
    source: ClassSource;
    baselineOf?: "artificial-analysis" | "lmarena";
    /** For source "inherited": the graded model the class was taken from. */
    inheritedFrom?: string;
    sourceDate?: string;
    score?: number;
    estimated?: "xhigh" | "max-minus-3";
    percentile?: number;
    scored?: { modelClass: ModelClass; source: ClassSource; score?: number; percentile?: number };
    costPerTask?: number;
    pricePer1M?: number;
    tokensPerSecond?: number;
    variants: ClassVariantView[];
  };
}

/** The part of GET /api/model-levels the renderer reads. */
export interface ModelClassesReport {
  attribution: { artificialAnalysis: string; lmarena: string };
  artificialAnalysis: { keyConfigured: boolean; fetchedAt: string | null; origin: "baseline" | "cache" | "live" | null; rows: number;
    /** Set when a fetch on a newer index was put back on the bands' scale. */
    scale?: { pairs: number; slope: number; intercept: number } | null };
  /** The published weekly Chibitek ranking; null until one is published. */
  chibitekRankings?: { week: string; fetchedAt: string; rows: number } | null;
  bands: ClassBands & { custom: boolean };
  classes: Record<ModelClass, string[]>;
  models: GradedModelView[];
  lastRefresh: { at: string; ok: boolean; updated: string[]; errors: string[] } | null;
  refreshEveryDays: number;
}

export interface ClassLookup {
  /** "driverKind\0model" -> class and the effort the id itself names. */
  byRun: Map<string, { modelClass: ModelClass; effort?: string }>;
  /** A model id any engine runs, or an override's id -> class. */
  byModel: Map<string, ModelClass>;
}

const runKey = (driverKind: string, model: string) => `${driverKind}\u0000${model}`;

export function buildClassLookup(report: Pick<ModelClassesReport, "models">): ClassLookup {
  const byRun: ClassLookup["byRun"] = new Map();
  const byModel: ClassLookup["byModel"] = new Map();
  for (const model of report.models) {
    const modelClass = model.modelClass.modelClass;
    byModel.set(model.id, modelClass);
    for (const run of [...model.runs, ...model.variantRuns ?? []]) {
      byRun.set(runKey(run.driverKind, run.model), { modelClass, ...(run.effort ? { effort: run.effort } : {}) });
      if (!byModel.has(run.model)) byModel.set(run.model, modelClass);
    }
  }
  return { byRun, byModel };
}

/** A local model (an Ollama tag, or a model injected into a local engine). */
const isLocalModel = (model: string, local?: boolean) => local === true || /^ollama(?:-launch)?::/.test(model);

/** The class of the model an engine runs, or undefined when nothing grades
 * it. A local model nothing grades is Añejo. */
export function classOfModel(lookup: ClassLookup | null, driverKind: string | undefined, model: string, local?: boolean): { modelClass: ModelClass; effort?: string } | undefined {
  if (!lookup) return undefined;
  const found = (driverKind ? lookup.byRun.get(runKey(driverKind, model)) : undefined);
  if (found) return found;
  const byModel = lookup.byModel.get(model);
  if (byModel) return { modelClass: byModel };
  return isLocalModel(model, local) ? { modelClass: "Añejo" } : undefined;
}

/** What the model chip says: the class and the effort, "Mezcal (Med)". */
export function classChipLabel(modelClass: ModelClass, effort?: string): string {
  const short = effortShort(effort);
  return short ? `${modelClass} (${short})` : modelClass;
}

// One shared report for every chip and picker in the window.
let report: ModelClassesReport | null = null;
let lookup: ClassLookup | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

export function setModelClassesReport(next: ModelClassesReport | null): void {
  report = next;
  lookup = next ? buildClassLookup(next) : null;
  for (const listener of listeners) listener();
}

export function loadModelClasses(force = false): Promise<void> {
  if (loading && !force) return loading;
  if (report && !force) return Promise.resolve();
  loading = api<ModelClassesReport>("/api/model-levels")
    .then((next) => setModelClassesReport(next))
    .catch(() => {
      // Paired clients without Settings access, or an older server: the chip
      // falls back to the model's own name.
    })
    .finally(() => { loading = null; });
  return loading;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The shared class lookup; loads it once. Null until it has loaded. */
export function useModelClasses(): ClassLookup | null {
  const current = useSyncExternalStore(subscribe, () => lookup, () => lookup);
  useEffect(() => { void loadModelClasses(); }, []);
  return current;
}

/** The shared report, for Settings. */
export function useModelClassesReport(): ModelClassesReport | null {
  const current = useSyncExternalStore(subscribe, () => report, () => report);
  useEffect(() => { void loadModelClasses(); }, []);
  return current;
}
