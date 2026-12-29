// LMArena percentiles to classes: the keyless signal, used for a model
// Artificial Analysis has no score for (docs/chibitek/engine-tiers.md,
// "Model classes").
//
// 1. On each source, a model's percentile is its standing among the models
//    in Atomic's own catalog that appear on that source: the share of the others it
//    scores above, from 0 (last) to 1 (first). A lone model is 1.
// 2. A capability's percentile is the weighted mean of its sources'
//    percentiles (CAPABILITY_WEIGHTS), rescaled over the sources the model is
//    on. The same is done with the top of each confidence interval, scored
//    against the others' point scores ("upper percentile").
// 3. Quartiles: Mezcal at 0.75 and above, Plata at 0.50, Reposado at 0.25,
//    Añejo below.
// 4. When the interval reaches over a quartile edge (the upper percentile is
//    in a better class than the point percentile), the model keeps the higher
//    class: one class up at most, so a very wide interval cannot lift it
//    further.
// 5. No score on any of a capability's sources: Añejo, basis "default".
// 6. A model's overall LMArena percentile is the mean of its scored
//    capabilities' percentiles, cut at the same quartiles.
import { CAPABILITIES, CAPABILITY_WEIGHTS } from "./sources.ts";
import { MODEL_CLASSES, type ModelClass } from "../../shared/engine-tiers.ts";
import type { Capability, CapabilityGrade, CatalogModel, LeaderboardRow, SourceScore } from "./types.ts";

export const PERCENTILE_CUTOFFS: ReadonlyArray<{ modelClass: ModelClass; minPercentile: number }> = [
  { modelClass: "Mezcal", minPercentile: 0.75 },
  { modelClass: "Plata", minPercentile: 0.5 },
  { modelClass: "Reposado", minPercentile: 0.25 },
  { modelClass: "Añejo", minPercentile: 0 },
];

export function classForPercentile(percentile: number): ModelClass {
  for (const cut of PERCENTILE_CUTOFFS) if (percentile >= cut.minPercentile) return cut.modelClass;
  return "Añejo";
}

/** Is `a` a better class than `b`? */
export const betterClass = (a: ModelClass, b: ModelClass): boolean => MODEL_CLASSES.indexOf(a) < MODEL_CLASSES.indexOf(b);

/** Class from the point percentile, lifted one class when the interval's
 * top reaches over the edge above. */
export function classWithInterval(percentile: number, upperPercentile: number): { modelClass: ModelClass; promoted: boolean } {
  const point = classForPercentile(percentile);
  const upper = classForPercentile(upperPercentile);
  if (!betterClass(upper, point)) return { modelClass: point, promoted: false };
  return { modelClass: MODEL_CLASSES[MODEL_CLASSES.indexOf(point) - 1]!, promoted: true };
}

/** Percentile and upper percentile of every entry on one source, measured
 * against the entries in `field` (all of them when absent, or when none of
 * the source's are in it). */
export function sourcePercentiles(entries: ReadonlyArray<{ id: string; row: LeaderboardRow }>, field?: ReadonlySet<string>): Map<string, { percentile: number; upperPercentile: number }> {
  const out = new Map<string, { percentile: number; upperPercentile: number }>();
  const inField = field ? entries.filter((entry) => field.has(entry.id)) : entries;
  const measured = inField.length ? inField : entries;
  for (const { id, row } of entries) {
    const others = measured.filter((entry) => entry.id !== id).length;
    if (others === 0) {
      out.set(id, { percentile: 1, upperPercentile: 1 });
      continue;
    }
    let below = 0;
    let belowUpper = 0;
    for (const other of measured) {
      if (other.id === id) continue;
      if (other.row.score < row.score) below += 1;
      if (other.row.score < row.upper) belowUpper += 1;
    }
    out.set(id, { percentile: below / others, upperPercentile: belowUpper / others });
  }
  return out;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Grades every catalog model on every capability from the LMArena boards.
 * `matches` is matchSnapshots' result: catalog id -> source -> that model's
 * row on that source. `field` names the models a percentile is measured
 * against: the bundled catalog, so connecting an account never moves the
 * class of a model already graded.
 */
export function gradeCapabilities(
  catalog: readonly CatalogModel[],
  matches: ReadonlyMap<string, ReadonlyMap<string, LeaderboardRow>>,
  field?: ReadonlySet<string>,
): Map<string, Record<Capability, CapabilityGrade>> {
  // Percentiles per source, among catalog models on that source.
  const bySource = new Map<string, Array<{ id: string; row: LeaderboardRow }>>();
  for (const model of catalog) {
    for (const [source, row] of matches.get(model.id) ?? []) {
      let list = bySource.get(source);
      if (!list) bySource.set(source, (list = []));
      list.push({ id: model.id, row });
    }
  }
  const percentiles = new Map<string, Map<string, { percentile: number; upperPercentile: number }>>();
  for (const [source, entries] of bySource) percentiles.set(source, sourcePercentiles(entries, field));

  const scored = (id: string, capability: Capability): CapabilityGrade => {
    const sources: SourceScore[] = [];
    let weight = 0;
    let sum = 0;
    let sumUpper = 0;
    for (const [source, w] of Object.entries(CAPABILITY_WEIGHTS[capability])) {
      const row = matches.get(id)?.get(source);
      const p = percentiles.get(source)?.get(id);
      if (!row || !p) continue;
      weight += w;
      sum += w * p.percentile;
      sumUpper += w * p.upperPercentile;
      sources.push({
        source, name: row.name, score: row.score, lower: row.lower, upper: row.upper,
        percentile: round(p.percentile), upperPercentile: round(p.upperPercentile),
      });
    }
    if (weight === 0) return { modelClass: "Añejo", basis: "default" };
    const percentile = sum / weight;
    const upperPercentile = sumUpper / weight;
    const { modelClass, promoted } = classWithInterval(percentile, upperPercentile);
    return {
      modelClass, basis: "score", percentile: round(percentile), upperPercentile: round(upperPercentile),
      ...(promoted ? { promotedByInterval: true } : {}), sources,
    };
  };

  return new Map(catalog.map((model) => [model.id,
    Object.fromEntries(CAPABILITIES.map((capability) => [capability, scored(model.id, capability)])) as Record<Capability, CapabilityGrade>]));
}

/** A model's overall LMArena percentile: the mean of its scored
 * capabilities' percentiles; undefined when no board scores it. */
export function overallPercentile(capabilities: Record<Capability, CapabilityGrade>): number | undefined {
  const scored = Object.values(capabilities).filter((grade) => grade.basis === "score" && grade.percentile !== undefined);
  if (scored.length === 0) return undefined;
  return round(scored.reduce((sum, grade) => sum + grade.percentile!, 0) / scored.length);
}
