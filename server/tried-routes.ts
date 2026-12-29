// What a turn has already tried, as failover carries it from one attempt to
// the next (engine-tiers.ts resolveFailover).
//
// An engine can hold several ways to run: Hermes reaches many providers, and
// a Claude account whose Fable limit is spent still has Opus. A failure rules
// out exactly what it rests (failureRestScope): one provider, one model, or
// the whole engine. Before 2026-12-23 every failure ruled out the whole
// engine, so one provider's HTTP 500 lost the turn every other plan and key
// set up in Hermes.
//
// An entry is an instance id (the whole engine), or an instance id and a
// rest scope. An attempt still running is listed as its whole engine.
import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import { failureRest, modelScope, restScope } from "./injected-model-rest.ts";

const SEPARATOR = "\u0000";
type Route = Pick<EngineCandidate, "instanceId" | "driverKind">;

const route = (instanceId: string, scope: string | undefined) => (scope ? `${instanceId}${SEPARATOR}${scope}` : instanceId);

/** The engine an entry is on. */
export const triedInstance = (entry: string): string => entry.split(SEPARATOR, 1)[0]!;

/** Whether the turn already failed on this engine at all, on any route. */
export const triedOn = (tried: ReadonlySet<string> | undefined, instanceId: string): boolean =>
  [...tried ?? []].some((entry) => triedInstance(entry) === instanceId);

/** Whether the turn already failed on this engine and model. */
export function wasTried(tried: ReadonlySet<string> | readonly string[], candidate: Route, model: string): boolean {
  const entries = tried instanceof Set ? tried : new Set(tried);
  return entries.has(candidate.instanceId) || [restScope(candidate, model), modelScope(model)]
    .some((scope) => scope !== undefined && entries.has(route(candidate.instanceId, scope)));
}

/** What a turn that starts on a resting model has ruled out: that model (or
 * its provider) when only it rests, the whole engine otherwise. */
export const restingRoute = (candidate: Route, model: string, modelOnly: boolean): string =>
  route(candidate.instanceId, modelOnly ? restScope(candidate, model) ?? modelScope(model) : undefined);

/** `tried` once its running attempt (listed as the whole engine) failed: the
 * entry narrowed to what the failure ruled out. */
export function triedAfter(tried: readonly string[], candidate: Route | undefined, model: string | undefined,
  failure: { kind: string; message: string; permanent?: boolean; setup?: boolean } | undefined): string[] {
  const scope = candidate && failure ? failureRest(candidate, model, failure).scope : undefined;
  if (!candidate || !scope) return [...tried];
  return [...tried.filter((entry) => entry !== candidate.instanceId), route(candidate.instanceId, scope)];
}
