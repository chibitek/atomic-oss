// Connection-cap failover: stay on one approved connection while it can
// still serve the thread; switch only after a genuine plan or quota
// exhaustion, or when a rate limit outlasts the driver's own retries.
//
// This is Capy's documented run-out behavior adapted to Atomic, where each
// signed-in provider account is already an engine instance
// (shared/provider-accounts.ts). Connections run in the order the person
// (or an admin) arranged them. Disabled or unapproved connections are
// skipped. A thread sticks to the same eligible connection until that
// connection is exhausted, turned off, or no longer approved, then may
// move to the next compatible one. Temporary 429s use the drivers' bounded,
// cancellable backoff (server/drivers/retry.ts) first. Pay-per-use
// keys are not used unless the run-out policy allows them (default:
// ask-before-paid), including on a brand-new turn when every subscription
// is already resting and on automatic retries or resume. Tenant and user
// boundaries are preserved. Secrets never
// appear in notices or audit lines. Usage is reported as given, or as
// UNKNOWN; figures are never invented. A warm prompt cache is a reason to
// stay on one connection, not a promise that a cache survives a switch.
import type { ModelClass } from "../shared/engine-tiers.ts";
import {
  DEFAULT_CONNECTION_RUN_OUT, isConnectionRunOutPolicy, type ConnectionRunOutPolicy,
} from "../shared/engine-tiers.ts";
import type { Billing } from "../shared/provider-accounts.ts";
import { redactSecretsInText } from "../shared/redact.ts";
import type { ModelSelection } from "./contracts.ts";
import { MAX_ENGINES_WALKED, restingLine } from "./engine-failover.ts";
import type { EngineFailureKind } from "./engine-failure.ts";
import { computeBackoff, interruptibleDelay, RETRY_MAX_RETRIES } from "./drivers/retry.ts";

export type { ConnectionRunOutPolicy };
export { DEFAULT_CONNECTION_RUN_OUT, interruptibleDelay };

/** Matches the driver retry budget so harness policy and CLI retries agree. */
export const TRANSIENT_RETRY_LIMIT = RETRY_MAX_RETRIES;

export function parseConnectionRunOut(value: unknown): ConnectionRunOutPolicy {
  return isConnectionRunOutPolicy(value) ? value : DEFAULT_CONNECTION_RUN_OUT;
}

/** config.json engineTiers.connectionRunOut: ask-before-paid when absent. */
export function connectionRunOutPolicy(engineTiers: unknown): ConnectionRunOutPolicy {
  const record = engineTiers && typeof engineTiers === "object" && !Array.isArray(engineTiers)
    ? engineTiers as Record<string, unknown> : {};
  return parseConnectionRunOut(record.connectionRunOut);
}

export interface ConnectionRecord {
  id: string;
  label: string;
  ownerId: string;
  tenantId?: string;
  driverKind: string;
  billing: Billing;
  enabled: boolean;
  approved: boolean;
  /** False when Atomic has no supported transport or stored credentials. */
  supported: boolean;
  modelCompatible: boolean;
  /** Account identity used to skip same-route twins (email or organization). */
  accountKey?: string;
}

export function sameConnectionScope(a: { ownerId: string; tenantId?: string }, b: { ownerId: string; tenantId?: string }): boolean {
  return a.ownerId === b.ownerId && a.tenantId === b.tenantId;
}

/** Same provider on the same named account (or on none): not a way out. */
export function sameAccountTwin(a: ConnectionRecord, b: ConnectionRecord): boolean {
  return a.id !== b.id && a.driverKind === b.driverKind && a.accountKey === b.accountKey;
}

export function eligibleConnections(connections: readonly ConnectionRecord[], scope: { ownerId: string; tenantId?: string }): ConnectionRecord[] {
  return connections.filter((connection) => connection.enabled && connection.approved && connection.supported
    && connection.modelCompatible && sameConnectionScope(connection, scope));
}

/** Stay on the thread's connection while it is still eligible; otherwise the first in order. */
export function pickStickyConnection(connections: readonly ConnectionRecord[], scope: { ownerId: string; tenantId?: string },
  threadConnectionId?: string): ConnectionRecord | undefined {
  const usable = eligibleConnections(connections, scope);
  if (threadConnectionId) {
    const sticky = usable.find((connection) => connection.id === threadConnectionId);
    if (sticky) return sticky;
  }
  return usable[0];
}

export function nextCompatibleConnection(current: ConnectionRecord, connections: readonly ConnectionRecord[]): ConnectionRecord | undefined {
  return eligibleConnections(connections, current).find((connection) => connection.id !== current.id && !sameAccountTwin(connection, current));
}

export function isGenuineAllowanceExhaustion(kind: EngineFailureKind | undefined): boolean {
  return kind === "usage_limited";
}

export function isTransientThrottle(kind: EngineFailureKind | undefined): boolean {
  return kind === "rate_limited";
}

/** Delay before harness retry `attempt` (0-based), or undefined once the bound is reached. */
export function nextTransientBackoff(attempt: number, random: () => number = Math.random): number | undefined {
  if (!Number.isInteger(attempt) || attempt < 0 || attempt >= TRANSIENT_RETRY_LIMIT) return undefined;
  return computeBackoff(attempt, random);
}

export type UsageReport =
  | { status: "accurate"; input: number; output: number; cachedInput?: number }
  | { status: "unknown" };

/** Report the provider's own counts, or UNKNOWN. Never invent a missing figure. */
export function usageReport(usage?: { input?: number | null; output?: number | null; cachedInput?: number | null } | null): UsageReport {
  if (!usage || !Number.isFinite(usage.input) || !Number.isFinite(usage.output)) return { status: "unknown" };
  if (usage.cachedInput !== undefined && usage.cachedInput !== null && !Number.isFinite(usage.cachedInput)) return { status: "unknown" };
  return {
    status: "accurate",
    input: usage.input!,
    output: usage.output!,
    ...(typeof usage.cachedInput === "number" ? { cachedInput: usage.cachedInput } : {}),
  };
}

export function connectionSwitchNotice(input: { fromLabel: string; toLabel: string; resetAt?: number; formatTime: (at: number) => string }): string {
  const when = input.resetAt !== undefined ? ` until ${input.formatTime(input.resetAt)}` : "";
  return `${input.fromLabel} is used up${when}. Running on ${input.toLabel}.`;
}

export function paidFallbackAskLine(input: { fromLabel: string; resetAt?: number; formatTime: (at: number) => string }): string {
  const when = input.resetAt !== undefined ? ` until ${input.formatTime(input.resetAt)}` : "";
  return `${input.fromLabel} is used up${when}. This turn stopped before using a pay-per-use API key, so nothing was charged. Allow pay-per-use (Keep going) or wait until a subscription is back.`;
}

export function askBeforeSwitchLine(input: { fromLabel: string; toLabel: string; resetAt?: number; formatTime: (at: number) => string }): string {
  const when = input.resetAt !== undefined ? ` until ${input.formatTime(input.resetAt)}` : "";
  return `${input.fromLabel} is used up${when}. This turn stopped before switching to ${input.toLabel}.`;
}

export function transientThrottleStopLine(label: string): string {
  return `${label} is briefly rate-limited, so this turn stayed on it and stopped instead of switching connections.`;
}

export function rateLimitedAloneLine(label: string): string {
  return `${label} is briefly rate-limited and no other engine is free, so this turn stopped. Try again in a minute.`;
}

export function unsupportedConnectionLine(label: string): string {
  return `${label} cannot be used: Atomic has no supported transport or stored credentials for that connection. This turn stopped.`;
}

export function exhaustedConnectionsLine(label: string, resetAt: number | undefined, formatTime: (at: number) => string): string {
  const when = resetAt !== undefined ? ` until ${formatTime(resetAt)}` : "";
  return `${label} is used up${when}, and no other approved connection can serve this thread, so this turn stopped.`;
}

export function connectionCapAudit(entry: { threadId: string; action: string; fromId?: string; toId?: string; detail?: string }):
  { threadId: string; action: string; fromId?: string; toId?: string; detail?: string } {
  return {
    threadId: entry.threadId,
    action: entry.action,
    ...(entry.fromId ? { fromId: entry.fromId } : {}),
    ...(entry.toId ? { toId: entry.toId } : {}),
    ...(entry.detail ? { detail: redactSecretsInText(entry.detail) } : {}),
  };
}

export type ConnectionCapDecision =
  | { action: "backoff"; delayMs: number; attempt: number }
  | { action: "stay-stop"; line: string }
  | { action: "switch"; notice: string; persistThreadDefault: false; next: ConnectionRecord }
  | { action: "ask"; line: string }
  | { action: "stop"; line: string }
  | { action: "unsupported"; line: string }
  | { action: "passthrough" };

export function decideConnectionCapFailover(input: {
  failureKind: EngineFailureKind | undefined;
  policy: ConnectionRunOutPolicy;
  paidApproved: boolean;
  current: ConnectionRecord;
  connections: readonly ConnectionRecord[];
  resetAt?: number;
  formatTime: (at: number) => string;
  transientAttempt?: number;
  cancelled?: boolean;
}): ConnectionCapDecision {
  if (input.cancelled) return { action: "stay-stop", line: transientThrottleStopLine(input.current.label) };
  if (isTransientThrottle(input.failureKind)) {
    const attempt = input.transientAttempt ?? 0;
    const delayMs = nextTransientBackoff(attempt, () => 0.5);
    if (delayMs !== undefined) return { action: "backoff", delayMs, attempt };
    return { action: "stay-stop", line: transientThrottleStopLine(input.current.label) };
  }
  if (!isGenuineAllowanceExhaustion(input.failureKind)) return { action: "passthrough" };

  const remaining = input.connections.filter((connection) => connection.id !== input.current.id && !sameAccountTwin(connection, input.current)
    && sameConnectionScope(connection, input.current) && connection.modelCompatible);
  const next = nextCompatibleConnection(input.current, input.connections);
  if (!next) {
    const blocked = remaining.find((connection) => !connection.supported);
    if (blocked) return { action: "unsupported", line: unsupportedConnectionLine(blocked.label) };
    return { action: "stop", line: exhaustedConnectionsLine(input.current.label, input.resetAt, input.formatTime) };
  }
  if (input.policy === "ask") {
    return { action: "ask", line: askBeforeSwitchLine({ fromLabel: input.current.label, toLabel: next.label, resetAt: input.resetAt, formatTime: input.formatTime }) };
  }
  if (next.billing === "payPerUse" && input.policy === "ask-before-paid" && !input.paidApproved) {
    return { action: "ask", line: paidFallbackAskLine({ fromLabel: input.current.label, resetAt: input.resetAt, formatTime: input.formatTime }) };
  }
  return {
    action: "switch",
    notice: connectionSwitchNotice({ fromLabel: input.current.label, toLabel: next.label, resetAt: input.resetAt, formatTime: input.formatTime }),
    persistThreadDefault: false,
    next,
  };
}

type FailoverChoice = { selection: ModelSelection; modelClass: ModelClass; dropped?: boolean; band?: "subscription" | "key" | "free" };

/** Production hook used by failoverPick: keep existing stop lines, and gate cap switches. */
export function finalizeConnectionCapPick(input: {
  choice?: FailoverChoice;
  subscriptionLine?: string;
  failureKind?: string;
  pausedUntil?: number;
  skipped: ReadonlyArray<{ reason: string; instanceId: string; band?: string }>;
  payPerUsePausedLine: (paused: number) => string;
  announceWaiting?: () => void;
  restingNamed: (ids: Iterable<string>) => Parameters<typeof restingLine>[0];
  failedInstanceId: string;
  alreadyTried: readonly string[];
  cannotDrive?: Parameters<typeof restingLine>[2];
  triedCount: number;
  policy: ConnectionRunOutPolicy;
  paidApproved: boolean;
  local: boolean;
  currentLabel: string;
  nextLabel?: string;
  nextBand?: "subscription" | "key" | "free";
  resetAt?: number;
  formatTime: (at: number) => string;
  bookChoice: () => void;
}): { passthrough: true } | { line: string; category?: "account" | "failover_exhausted" } | { choice: FailoverChoice } {
  const { choice } = input;
  // The driver already waited and retried (server/drivers/retry.ts): a turn
  // still refused moves on like any other failure (Erick, 2026-12-23). Only
  // "ask before switching" keeps it here.
  if (input.failureKind === "rate_limited" && choice && input.policy === "ask") {
    return { line: transientThrottleStopLine(input.currentLabel), category: "failover_exhausted" };
  }
  if (!choice) {
    if (input.pausedUntil !== undefined && input.skipped.some((skip) => skip.reason === "paused")) {
      return { line: input.payPerUsePausedLine(input.pausedUntil) };
    }
    // A paid key is the one way left: ask before anything else, so the
    // person gets the notice rather than an engine's raw error.
    const waiting = decideNewTurnPlacement({
      policy: input.policy, paidApproved: input.paidApproved,
      skippedPausedKey: input.skipped.some((skip) => skip.reason === "paused"),
      currentLabel: input.currentLabel, resetAt: input.resetAt, formatTime: input.formatTime,
    });
    if (waiting.action === "ask") {
      input.announceWaiting?.();
      return { line: waiting.line, category: "failover_exhausted" };
    }
    if (input.failureKind === "rate_limited" && input.triedCount <= 1) {
      return { line: rateLimitedAloneLine(input.currentLabel), category: "failover_exhausted" };
    }
    // The turn's only engine failed in a way nothing recognises and there is
    // nowhere to move: its own words say more than "no engine is free".
    if (input.failureKind === "provider_error" && input.triedCount <= 1) return { passthrough: true };
    const resting = input.skipped.filter((skip) => skip.reason === "resting" || skip.reason === "tried").map((skip) => skip.instanceId);
    const named = input.restingNamed([input.failedInstanceId, ...input.alreadyTried, ...resting]);
    return {
      line: restingLine(named, input.formatTime, input.cannotDrive, { capped: input.triedCount >= MAX_ENGINES_WALKED }),
      category: named.some((engine) => engine.needsSignIn || engine.keyExpired) || input.cannotDrive?.signedOut?.length ? "account" : "failover_exhausted",
    };
  }
  if (input.failureKind === "usage_limited") {
    const gated = gateUsageLimitedChoice({
      policy: input.policy,
      paidApproved: input.paidApproved,
      local: input.local,
      nextBand: input.nextBand ?? choice.band,
      currentLabel: input.currentLabel,
      nextLabel: input.nextLabel ?? choice.selection.instanceId,
      resetAt: input.resetAt,
      formatTime: input.formatTime,
    });
    if (gated) {
      input.announceWaiting?.();
      return gated;
    }
  }
  input.bookChoice();
  return { choice };
}

export function gateUsageLimitedChoice(input: {
  policy: ConnectionRunOutPolicy;
  paidApproved: boolean;
  local: boolean;
  nextBand?: "subscription" | "key" | "free";
  currentLabel: string;
  nextLabel: string;
  resetAt?: number;
  formatTime: (at: number) => string;
}): { line: string; category: "failover_exhausted" } | undefined {
  const paid = input.nextBand === "key" && !input.local;
  if (input.policy === "ask") {
    return { line: askBeforeSwitchLine({ fromLabel: input.currentLabel, toLabel: input.nextLabel, resetAt: input.resetAt, formatTime: input.formatTime }), category: "failover_exhausted" };
  }
  if (paid && input.policy === "ask-before-paid" && !input.paidApproved) {
    return { line: paidFallbackAskLine({ fromLabel: input.currentLabel, resetAt: input.resetAt, formatTime: input.formatTime }), category: "failover_exhausted" };
  }
  return undefined;
}

/** Stored Keep going (`keptGoingAt`) or an explicit keep-going policy. A pause always wins. */
export function paidKeysApproved(input: { policy: ConnectionRunOutPolicy; paidApproved: boolean; pausedUntil?: number }): boolean {
  if (input.pausedUntil !== undefined) return false;
  return input.policy === "keep-going" || input.paidApproved;
}

/** Close the key band so resolveLadder never selects a pay-per-use engine. */
export function pauseKeyBandForRunOut(input: {
  policy: ConnectionRunOutPolicy; paidApproved: boolean; pausedUntil?: number; localUntil?: number;
  subscriptionsOnly?: boolean; sweep?: boolean;
}): boolean {
  if (input.subscriptionsOnly || input.pausedUntil !== undefined) return true;
  if (input.localUntil !== undefined) return false;
  if (input.sweep) return !input.paidApproved;
  return !paidKeysApproved(input);
}

export type NewTurnPlacementDecision =
  | { action: "place" }
  | { action: "none" }
  | { action: "paused"; until: number }
  | { action: "ask"; line: string; announceWaiting: boolean };

/** New-turn, retry, and resume: stop before constructing a paid driver unless stored approval allows it. */
export function decideNewTurnPlacement(input: {
  policy: ConnectionRunOutPolicy; paidApproved: boolean; local?: boolean;
  band?: "subscription" | "key" | "free"; skippedPausedKey?: boolean; pausedUntil?: number;
  currentLabel: string; resetAt?: number; formatTime: (at: number) => string; cancelled?: boolean;
}): NewTurnPlacementDecision {
  if (input.cancelled) {
    return { action: "ask", line: paidFallbackAskLine({ fromLabel: input.currentLabel, resetAt: input.resetAt, formatTime: input.formatTime }), announceWaiting: false };
  }
  if (input.band === "subscription" || input.band === "free" || (input.band === "key" && input.local)) {
    return { action: "place" };
  }
  if (!input.band && input.pausedUntil !== undefined && input.skippedPausedKey) {
    return { action: "paused", until: input.pausedUntil };
  }
  const wouldUsePaid = input.band === "key" || Boolean(!input.band && input.skippedPausedKey);
  if (wouldUsePaid && !paidKeysApproved(input)) {
    return { action: "ask", line: paidFallbackAskLine({ fromLabel: input.currentLabel, resetAt: input.resetAt, formatTime: input.formatTime }), announceWaiting: true };
  }
  return input.band ? { action: "place" } : { action: "none" };
}

/** Production hook used by placedTurn: throw before booking an unapproved paid driver. */
export function finalizeNewTurnPlacement<C extends { band: "subscription" | "key" | "free"; selection: ModelSelection }>(input: {
  policy: ConnectionRunOutPolicy; paidApproved: boolean; local?: boolean; choice?: C;
  skipped: ReadonlyArray<{ reason: string; band?: string }>; pausedUntil?: number;
  currentLabel: string; resetAt?: number; formatTime: (at: number) => string; cancelled?: boolean; persist: boolean;
  announceWaiting: () => void; book: () => void; pausedLine: (until: number) => string;
}): { selection: C["selection"]; persist: boolean } | undefined {
  const decision = decideNewTurnPlacement({
    policy: input.policy, paidApproved: input.paidApproved, local: input.local, band: input.choice?.band,
    skippedPausedKey: input.skipped.some((skip) => skip.reason === "paused"),
    pausedUntil: input.pausedUntil, currentLabel: input.currentLabel, resetAt: input.resetAt,
    formatTime: input.formatTime, cancelled: input.cancelled,
  });
  if (decision.action === "ask") {
    if (decision.announceWaiting) input.announceWaiting();
    throw Object.assign(new Error(decision.line), { status: 409, code: "pay_per_use_ask", category: "failover_exhausted" as const });
  }
  if (decision.action === "paused") {
    throw Object.assign(new Error(input.pausedLine(decision.until)), { status: 409, code: "pay_per_use_paused", category: "failover_exhausted" as const });
  }
  if (decision.action !== "place" || !input.choice) return undefined;
  input.book();
  return { selection: input.choice.selection, persist: input.persist };
}
