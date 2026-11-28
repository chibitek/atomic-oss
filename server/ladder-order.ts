// The order of a generated ladder and the "Any subscription" rung
// (docs/chibitek/engine-tiers.md, "Harness-aware order"). Pure: the server
// hands it the graded catalog, the tests plain rungs.
import { modelHost } from "../shared/engine-choices.ts";
import type { LadderEntry, ModelClass } from "../shared/engine-tiers.ts";
import { harnessWeight, type HarnessWeights } from "../shared/harness-weights.ts";
import { subscriptionProviderForDriver } from "../shared/subscription-bots.ts";

/** A model with a class, in ladder order, with every engine that runs it. */
export interface ClassedModel {
  modelClass: ModelClass;
  runs: ReadonlyArray<{ driverKind: string; model: string }>;
}

/** Weights from the published rankings document, when it carries any. */
let published: HarnessWeights | undefined;
export function setPublishedHarnessWeights(weights: HarnessWeights | undefined): void {
  published = weights;
}
export const rungWeight = (entry: LadderEntry): number => harnessWeight(entry.engine, published);

/** The plan a rung is paid from: the subscription provider whose harness the
 * engine is, else the host its model comes from on a harness that reaches
 * several (Nous Portal on Hermes, OpenCode Go), else the engine itself. */
export const rungProvider = (entry: LadderEntry): string =>
  subscriptionProviderForDriver(entry.engine)?.id ?? (entry.model ? modelHost(entry.engine, { id: entry.model }) : undefined) ?? entry.engine;

/** A generated ladder's order. No provider has a reserved place (Erick,
 * 2026-11-13). Rungs are sorted by harness weight, the model's rank in the
 * class deciding between equal harnesses; then every provider takes one
 * rung per round, so each plan a person has gets used before any provider's
 * second model. */
export function orderRungs(rungs: readonly LadderEntry[]): LadderEntry[] {
  const ranked = rungs.map((entry, rank) => ({ entry, rank })).sort((a, b) => rungWeight(b.entry) - rungWeight(a.entry) || a.rank - b.rank);
  const providers = new Map<string, LadderEntry[]>();
  for (const { entry } of ranked) {
    const provider = rungProvider(entry);
    providers.set(provider, [...providers.get(provider) ?? [], entry]);
  }
  const out: LadderEntry[] = [];
  const longest = Math.max(0, ...[...providers.values()].map((group) => group.length));
  for (let round = 0; round < longest; round++) {
    for (const group of providers.values()) if (group[round]) out.push(group[round]);
  }
  return out;
}

const sameRung = (a: LadderEntry, b: LadderEntry) => a.engine === b.engine && (a.model ?? "") === (b.model ?? "");

/** Every engine that runs the model a rung names, the rung's own first,
 * the others by harness weight; undefined when the catalog does not know
 * the model on that engine. */
export function modelRuns(entry: LadderEntry, models: readonly ClassedModel[]): LadderEntry[] | undefined {
  if (!entry.model) return undefined;
  const model = models.find((item) => item.runs.some((run) => run.driverKind === entry.engine && run.model === entry.model));
  if (!model) return undefined;
  const others = model.runs.filter((run) => !(run.driverKind === entry.engine && run.model === entry.model))
    .map((run): LadderEntry => ({ engine: run.driverKind, model: run.model, modelClass: entry.modelClass ?? model.modelClass, anyAccount: true }));
  return [{ engine: entry.engine, model: entry.model, modelClass: entry.modelClass ?? model.modelClass, anyAccount: true },
    ...others.map((rung, rank) => ({ rung, rank })).sort((a, b) => rungWeight(b.rung) - rungWeight(a.rung) || a.rank - b.rank).map(({ rung }) => rung)];
}

/** The ladder a turn walks: each "<Model> · Any subscription" rung becomes
 * one rung per engine that runs that model, every account of each, in its
 * place on the ladder. A route the ladder already names keeps its own
 * place and settings. Keys still join only the last band (resolveLadder). */
export function expandAnySubscription(ladder: readonly LadderEntry[], models: readonly ClassedModel[]): LadderEntry[] {
  if (!ladder.some((entry) => entry.anySubscription)) return ladder.map((entry) => ({ ...entry }));
  const out: LadderEntry[] = [];
  for (const entry of ladder) {
    const runs = entry.anySubscription ? modelRuns(entry, models) : undefined;
    if (!runs) {
      out.push({ ...entry });
      continue;
    }
    for (const [index, rung] of runs.entries()) {
      if (index && [...ladder, ...out].some((other) => sameRung(other, rung))) continue;
      out.push(rung);
    }
  }
  return out;
}
