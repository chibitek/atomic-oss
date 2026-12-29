// Atomic Engineering, 2026-12-01. Recover model access mismatches without changing grants.
import { approvalModeFor, modelSwitchNeedsAsk } from "../shared/approval-mode.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import type { RoutineRunOn } from "./routines.ts";
import type { BotRecord } from "./store.ts";
import type { ModelSelection } from "../shared/wire.ts";
import { resolveFailover, resolveLadder, type FailoverRequest, type LadderContext } from "./engine-tiers.ts";

export interface ModelRecovery {
  requested: ModelSelection;
  selection: ModelSelection;
  reason: string;
}

function eligibleRecoveryModel(selection: ModelSelection, context: LadderContext): boolean {
  const candidates = context.candidates.filter(candidate => candidate.instanceId === selection.instanceId &&
    (candidate.models.default === selection.model || candidate.models.options.some(model => model.id === selection.model)));
  return Boolean(resolveLadder([{ engine: selection.instanceId, model: selection.model }], selection,
    { ...context, candidates, keyBandPaused: true }).choice);
}

/** A shared decision for dispatch and reviewed setup. The caller supplies the
 * same permission/account/computer boundaries as ordinary engine selection.
 * No state, permission or account is changed while making this decision. */
export function recoverModelAccess(requested: ModelSelection, fallback: ModelSelection,
  request: Omit<FailoverRequest, "failed" | "tried">,
  refusal: (selection: ModelSelection) => string | undefined): ModelRecovery | undefined {
  const reason = refusal(requested);
  if (!reason) return undefined;
  const eligible = (selection: ModelSelection) => !refusal(selection) && eligibleRecoveryModel(selection, request.context);
  // Recovery cannot introduce metered spending. Normal paid routing retains its
  // own approval path; this preflight may use only the existing non-key bands.
  request = { ...request, context: { ...request.context, keyBandPaused: true } };
  const choice = eligible(fallback) ? fallback : resolveFailover({ ...request, failed: requested,
    tried: new Set([requested.instanceId]) }).choice?.selection;
  if (!choice || !eligible(choice)) throw Object.assign(new Error(
    `No authorized available replacement model: ${reason}. Review this bot's model and access settings.`), { status: 409 });
  return { requested, selection: { instanceId: choice.instanceId, model: choice.model }, reason };
}

/** Recheck the reviewed effective choice without silently substituting another
 * model after the person saw the proposal. */
export function validateSetupModel(selection: ModelSelection, current: BotRecord | undefined, deps: {
  check(selection: ModelSelection): { ok: true; selection: ModelSelection } | { ok: false; error: string };
  ownerError(bot: BotRecord, selection: ModelSelection): string | null | undefined;
  driver(instanceId: string): string | undefined;
  workspaceGrant(bot: BotRecord): boolean;
}): string | null {
  const checked = deps.check(selection);
  if (!checked.ok) return checked.error;
  const owned = deps.ownerError(current ?? ({ id: "" } as BotRecord), checked.selection);
  if (owned) return owned;
  if (current?.approvalGrant) return "Wait for the approval-level confirmation before changing this bot's model";
  if (current && modelSwitchNeedsAsk(approvalModeFor(current), deps.driver(current.modelSelection.instanceId),
    deps.driver(selection.instanceId), deps.workspaceGrant(current))) {
    return `@${current.name}'s existing permissions are incompatible with that provider. Review its model and access settings.`;
  }
  return null;
}

export function createModelAccessRecovery(deps: {
  enabled(bot: BotRecord): boolean;
  fallback(bot: BotRecord): ModelSelection;
  request(bot: BotRecord, runOn?: RoutineRunOn): Omit<FailoverRequest, "failed" | "tried">;
  notify(bot: BotRecord, detail: string, dedupeKey: string): void;
}) {
  const recover = (bot: BotRecord, requested: ModelSelection, runOn?: RoutineRunOn) => {
    if (!deps.enabled(bot)) return undefined;
    const request = deps.request(bot, runOn);
    return recoverModelAccess(requested, deps.fallback(bot), request, selection => {
      const candidate = request.context.candidates.find(entry => entry.instanceId === selection.instanceId);
      const reason = candidate ? request.context.refuse?.(candidate) : "unavailable";
      return reason ? `Model access is incompatible (${reason})` : undefined;
    });
  };
  return { recover, validate(bot: BotRecord, selection: ModelSelection): string | null {
    return deps.enabled(bot) && eligibleRecoveryModel(selection, deps.request(bot).context) ? null
      : "The replacement model is no longer authorized and available. Review a new setup proposal.";
  }, forTurn(bot: BotRecord, requested: ModelSelection, runOn?: RoutineRunOn) {
    const recovery = recover(bot, requested, runOn);
    if (!recovery) return undefined;
    deps.notify(bot, `${requested.instanceId}/${requested.model}: ${recovery.reason}; selected ${recovery.selection.instanceId}/${recovery.selection.model}`,
      `${bot.id}:${requested.instanceId}:model-access`);
    return recovery.selection;
  } };
}

/** Includes the currently selected engine: a stale pin is not a grant. */
export function modelAccessRefusal(bot: BotRecord, deps: {
  driver?: string;
  workspaceGrant: boolean;
  available: (candidate: EngineCandidate) => boolean;
  policy: (candidate: EngineCandidate) => string | null | undefined;
  owner: (candidate: EngineCandidate) => boolean;
  provider: (candidate: EngineCandidate) => boolean;
}): NonNullable<LadderContext["refuse"]> {
  return candidate => {
    if (!deps.available(candidate)) return "unavailable";
    if (deps.policy(candidate)) return "refused";
    if (!deps.owner(candidate)) return "owner";
    if (!deps.provider(candidate)) return "provider";
    if (modelSwitchNeedsAsk(approvalModeFor(bot), deps.driver, candidate.driverKind, deps.workspaceGrant)) return "approval";
    return undefined;
  };
}
