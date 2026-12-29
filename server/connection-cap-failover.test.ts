import { describe, expect, it } from "vitest";

import {
  askBeforeSwitchLine, connectionCapAudit, connectionRunOutPolicy, connectionSwitchNotice, decideConnectionCapFailover,
  decideNewTurnPlacement, eligibleConnections, exhaustedConnectionsLine, finalizeConnectionCapPick, finalizeNewTurnPlacement,
  gateUsageLimitedChoice, isGenuineAllowanceExhaustion, isTransientThrottle, nextCompatibleConnection, nextTransientBackoff,
  paidFallbackAskLine, paidKeysApproved, parseConnectionRunOut, pauseKeyBandForRunOut, pickStickyConnection, sameAccountTwin,
  sameConnectionScope, TRANSIENT_RETRY_LIMIT, transientThrottleStopLine, unsupportedConnectionLine, usageReport,
  type ConnectionRecord,
} from "./connection-cap-failover.ts";
import { interruptibleDelay, RETRY_MAX_RETRIES } from "./drivers/retry.ts";
import { resolveLadder } from "./engine-tiers.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import { ownerAllows } from "./personal-bot.ts";

const formatTime = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
const RESET = Date.UTC(2026, 10, 8, 21, 30);

const connection = (overrides: Partial<ConnectionRecord> & Pick<ConnectionRecord, "id">): ConnectionRecord => ({
  label: overrides.id,
  ownerId: "erick",
  driverKind: "claudeAgent",
  billing: "subscription",
  enabled: true,
  approved: true,
  supported: true,
  modelCompatible: true,
  accountKey: overrides.id,
  ...overrides,
});

const claudePro = connection({ id: "claude-pro", label: "Claude Pro", accountKey: "pro@example.com" });
const claudeMax = connection({ id: "claude-max", label: "Claude Max", accountKey: "max@example.com" });
const anthropicKey = connection({ id: "anthropic-api", label: "Anthropic API", billing: "payPerUse", driverKind: "claudeAgent", accountKey: "api" });
describe("connection run-out policy", () => {
  it("defaults to ask-before-paid and accepts only the three settings", () => {
    expect(parseConnectionRunOut(undefined)).toBe("ask-before-paid");
    expect(parseConnectionRunOut("keep-going")).toBe("keep-going");
    expect(parseConnectionRunOut("ask")).toBe("ask");
    expect(parseConnectionRunOut("silent")).toBe("ask-before-paid");
    expect(connectionRunOutPolicy({ connectionRunOut: "keep-going" })).toBe("keep-going");
    expect(connectionRunOutPolicy({})).toBe("ask-before-paid");
  });
});

describe("ordered eligibility", () => {
  it("keeps user order and skips disabled, unapproved, unsupported or incompatible connections", () => {
    const ordered = [
      claudePro,
      connection({ id: "off", label: "Off", enabled: false }),
      connection({ id: "pending", label: "Pending", approved: false }),
      connection({ id: "broken", label: "Broken", supported: false }),
      connection({ id: "other-model", label: "Other model", modelCompatible: false }),
      claudeMax,
    ];
    expect(eligibleConnections(ordered, { ownerId: "erick" }).map((entry) => entry.id)).toEqual(["claude-pro", "claude-max"]);
  });

  it("never crosses a user or tenant boundary", () => {
    const personal = connection({ id: "personal", ownerId: "erick", tenantId: "home" });
    const company = connection({ id: "company", ownerId: "erick", tenantId: "chibitek" });
    const other = connection({ id: "other", ownerId: "alex", tenantId: "home" });
    expect(sameConnectionScope(personal, company)).toBe(false);
    expect(eligibleConnections([personal, company, other], { ownerId: "erick", tenantId: "home" }).map((entry) => entry.id)).toEqual(["personal"]);
  });

  it("skips a twin of the same account on the same provider", () => {
    const twin = connection({ id: "claude-pro-2", label: "Claude Pro copy", accountKey: claudePro.accountKey });
    expect(sameAccountTwin(claudePro, twin)).toBe(true);
    expect(nextCompatibleConnection(claudePro, [claudePro, twin, claudeMax])?.id).toBe("claude-max");
  });
});

describe("sticky routing", () => {
  it("stays on the thread's connection while that connection is still eligible", () => {
    const picked = pickStickyConnection([claudePro, claudeMax], { ownerId: "erick" }, "claude-max");
    expect(picked?.id).toBe("claude-max");
  });

  it("returns to the first eligible connection when the sticky one is no longer usable", () => {
    const exhausted = { ...claudeMax, enabled: false };
    expect(pickStickyConnection([claudePro, exhausted], { ownerId: "erick" }, "claude-max")?.id).toBe("claude-pro");
  });

  it("picks the first approved connection when the thread has none yet", () => {
    expect(pickStickyConnection([claudePro, claudeMax], { ownerId: "erick" })?.id).toBe("claude-pro");
  });
});

describe("cap versus transient 429", () => {
  it("treats usage_limited as genuine exhaustion and rate_limited as a throttle", () => {
    expect(isGenuineAllowanceExhaustion("usage_limited")).toBe(true);
    expect(isGenuineAllowanceExhaustion("rate_limited")).toBe(false);
    expect(isTransientThrottle("rate_limited")).toBe(true);
    expect(isTransientThrottle("usage_limited")).toBe(false);
  });

  it("switches to the next approved connection only after a genuine cap", () => {
    const switched = decideConnectionCapFailover({
      failureKind: "usage_limited", policy: "ask-before-paid", paidApproved: false,
      current: claudePro, connections: [claudePro, claudeMax], resetAt: RESET, formatTime,
    });
    expect(switched).toMatchObject({ action: "switch", persistThreadDefault: false, next: { id: "claude-max" } });
    if (switched.action === "switch") {
      expect(switched.notice).toBe(connectionSwitchNotice({ fromLabel: "Claude Pro", toLabel: "Claude Max", resetAt: RESET, formatTime }));
      expect(switched.notice).toContain("used up until");
      expect(switched.notice).toContain("Running on Claude Max");
    }
  });

  it("does not switch on a temporary 429, and bounds retries to the driver budget", () => {
    expect(TRANSIENT_RETRY_LIMIT).toBe(RETRY_MAX_RETRIES);
    const first = decideConnectionCapFailover({
      failureKind: "rate_limited", policy: "keep-going", paidApproved: true,
      current: claudePro, connections: [claudePro, claudeMax], formatTime, transientAttempt: 0,
    });
    expect(first).toMatchObject({ action: "backoff", attempt: 0 });
    if (first.action === "backoff") expect(first.delayMs).toBeGreaterThan(0);
    const last = decideConnectionCapFailover({
      failureKind: "rate_limited", policy: "keep-going", paidApproved: true,
      current: claudePro, connections: [claudePro, claudeMax], formatTime, transientAttempt: TRANSIENT_RETRY_LIMIT,
    });
    expect(last).toEqual({ action: "stay-stop", line: transientThrottleStopLine("Claude Pro") });
    expect(nextTransientBackoff(TRANSIENT_RETRY_LIMIT)).toBeUndefined();
    expect(nextTransientBackoff(-1)).toBeUndefined();
  });

  it("cancels a backoff wait instead of launching another try", async () => {
    const signal = new AbortController();
    const wait = interruptibleDelay(60_000, signal.signal);
    signal.abort();
    await expect(wait.promise).resolves.toBe("cancelled");
  });

  it("leaves auth, stall and other failures to the existing engine path", () => {
    expect(decideConnectionCapFailover({
      failureKind: "auth_failed", policy: "ask-before-paid", paidApproved: false,
      current: claudePro, connections: [claudePro, claudeMax], formatTime,
    })).toEqual({ action: "passthrough" });
  });
});

describe("paid approval and stop", () => {
  it("asks before a pay-per-use key by default, and never charges silently", () => {
    const decision = decideConnectionCapFailover({
      failureKind: "usage_limited", policy: "ask-before-paid", paidApproved: false,
      current: claudePro, connections: [claudePro, anthropicKey], resetAt: RESET, formatTime,
    });
    expect(decision).toEqual({
      action: "ask",
      line: paidFallbackAskLine({ fromLabel: "Claude Pro", resetAt: RESET, formatTime }),
    });
    expect(decision.action === "ask" && decision.line).toContain("nothing was charged");
  });

  it("moves onto a pay-per-use key only after Keep going, or when the policy is keep-going", () => {
    const approved = decideConnectionCapFailover({
      failureKind: "usage_limited", policy: "ask-before-paid", paidApproved: true,
      current: claudePro, connections: [claudePro, anthropicKey], formatTime,
    });
    expect(approved).toMatchObject({ action: "switch", next: { id: "anthropic-api" } });
    const keepGoing = decideConnectionCapFailover({
      failureKind: "usage_limited", policy: "keep-going", paidApproved: false,
      current: claudePro, connections: [claudePro, anthropicKey], formatTime,
    });
    expect(keepGoing).toMatchObject({ action: "switch", next: { id: "anthropic-api" } });
  });

  it("stops before any next connection when the policy is ask", () => {
    const decision = decideConnectionCapFailover({
      failureKind: "usage_limited", policy: "ask", paidApproved: false,
      current: claudePro, connections: [claudePro, claudeMax], resetAt: RESET, formatTime,
    });
    expect(decision).toEqual({
      action: "ask",
      line: askBeforeSwitchLine({ fromLabel: "Claude Pro", toLabel: "Claude Max", resetAt: RESET, formatTime }),
    });
  });

  it("stops when no other approved connection remains", () => {
    const decision = decideConnectionCapFailover({
      failureKind: "usage_limited", policy: "keep-going", paidApproved: true,
      current: claudePro, connections: [claudePro], resetAt: RESET, formatTime,
    });
    expect(decision).toEqual({ action: "stop", line: exhaustedConnectionsLine("Claude Pro", RESET, formatTime) });
  });
});

describe("unsupported transport and isolation", () => {
  it("reports a blocked unsupported next connection instead of extracting credentials", () => {
    const blocked = connection({ id: "copilot", label: "GitHub Copilot", supported: false, approved: true, enabled: true });
    const decision = decideConnectionCapFailover({
      failureKind: "usage_limited", policy: "keep-going", paidApproved: true,
      current: claudePro, connections: [claudePro, blocked], formatTime,
    });
    expect(decision).toEqual({ action: "unsupported", line: unsupportedConnectionLine("GitHub Copilot") });
    expect(decision.action === "unsupported" && decision.line).toContain("no supported transport");
  });

  it("does not offer another user's or tenant's connection", () => {
    const other = connection({ id: "other", label: "Other Claude", ownerId: "alex" });
    const decision = decideConnectionCapFailover({
      failureKind: "usage_limited", policy: "keep-going", paidApproved: true,
      current: claudePro, connections: [claudePro, other], formatTime,
    });
    expect(decision.action).toBe("stop");
  });
});

describe("usage and audit redaction", () => {
  it("reports accurate usage or UNKNOWN, and never invents missing counts", () => {
    expect(usageReport({ input: 12, output: 4, cachedInput: 3 })).toEqual({ status: "accurate", input: 12, output: 4, cachedInput: 3 });
    expect(usageReport({ input: 12, output: 4 })).toEqual({ status: "accurate", input: 12, output: 4 });
    expect(usageReport(undefined)).toEqual({ status: "unknown" });
    expect(usageReport({ input: 12 })).toEqual({ status: "unknown" });
    expect(usageReport({ input: Number.NaN, output: 1 })).toEqual({ status: "unknown" });
    expect(usageReport({ input: 1, output: 1, cachedInput: Number.NaN })).toEqual({ status: "unknown" });
    expect(usageReport({ input: 0, output: 0 })).toEqual({ status: "accurate", input: 0, output: 0 });
  });

  it("redacts secrets from audit details and never copies them into ids", () => {
    const audit = connectionCapAudit({
      threadId: "thread-1", action: "switch", fromId: "claude-pro", toId: "claude-max",
      detail: "Bearer sk-ant-secret-token-value failed for user",
    });
    expect(audit.detail).toBeDefined();
    expect(audit.detail).not.toContain("sk-ant-secret-token-value");
    expect(audit.fromId).toBe("claude-pro");
    expect(JSON.stringify(audit)).not.toContain("sk-ant-secret-token-value");
  });
});

describe("finalizeConnectionCapPick production hook", () => {
  const named = [{ label: "Claude Pro", until: RESET }];
  const base = {
    subscriptionLine: undefined, pausedUntil: undefined, skipped: [] as Array<{ reason: string; instanceId: string }>,
    payPerUsePausedLine: (until: number) => `paused until ${until}`,
    restingNamed: () => named, failedInstanceId: "claude-pro", alreadyTried: ["claude-pro"], cannotDrive: undefined,
    triedCount: 1, policy: "ask-before-paid" as const, paidApproved: false, local: false, currentLabel: "Claude Pro",
    nextLabel: "Claude Max", nextBand: "subscription" as const, resetAt: RESET, formatTime,
    bookChoice: () => undefined,
  };
  const choice = { selection: { instanceId: "claude-max", model: "claude-sonnet-5" }, modelClass: "Reposado" as const, band: "subscription" as const };

  it("names signed-out engines that could drive the computer in the stop line (2026-11-10)", () => {
    const result = finalizeConnectionCapPick({ ...base, failureKind: "auth_failed", choice: undefined,
      restingNamed: () => [{ label: "Claude", until: RESET, needsSignIn: true }],
      cannotDrive: { place: "this computer", engines: ["Ollama Cloud"], signedOut: ["Codex"], unavailable: ["OpenCode"] } });
    expect(result).toEqual({
      line: "No engine that can work on this computer is free, so this turn stopped: Claude needs sign-in; Codex needs sign-in; OpenCode is unavailable; Ollama Cloud can't control this computer. Fix it in Settings > AI & accounts.",
      category: "account",
    });
  });

  it("calls a stop an account one when the only way back is a signed-out engine", () => {
    const result = finalizeConnectionCapPick({ ...base, failureKind: "usage_limited", choice: undefined,
      restingNamed: () => [{ label: "Claude", until: RESET }],
      cannotDrive: { place: "this computer", engines: [], signedOut: ["Codex"], unavailable: [] } });
    expect(result).toMatchObject({ category: "account" });
  });

  it("takes the next connection when a 429 outlasts the driver's retries, unless switching has to be asked for", () => {
    let booked = 0;
    expect(finalizeConnectionCapPick({ ...base, failureKind: "rate_limited", choice })).toEqual({ choice });
    const result = finalizeConnectionCapPick({ ...base, policy: "ask", failureKind: "rate_limited", choice, bookChoice: () => { booked += 1; } });
    expect(result).toEqual({ line: transientThrottleStopLine("Claude Pro"), category: "failover_exhausted" });
    expect(booked).toBe(0);
  });

  it("switches to the next subscription on a cap, and asks before a paid key", () => {
    let booked = 0;
    expect(finalizeConnectionCapPick({ ...base, failureKind: "usage_limited", choice, bookChoice: () => { booked += 1; } }))
      .toEqual({ choice });
    expect(booked).toBe(1);
    expect(finalizeConnectionCapPick({
      ...base, failureKind: "usage_limited", choice: { ...choice, band: "key", selection: { instanceId: "anthropic-api", model: "claude-sonnet-5" } },
      nextBand: "key", nextLabel: "Anthropic API", bookChoice: () => { booked += 1; },
    })).toEqual({
      line: paidFallbackAskLine({ fromLabel: "Claude Pro", resetAt: RESET, formatTime }),
      category: "failover_exhausted",
    });
    expect(booked).toBe(1);
  });

  it("does not treat a local-model stand-in as a paid fallback", () => {
    expect(gateUsageLimitedChoice({
      policy: "ask-before-paid", paidApproved: false, local: true, nextBand: "key",
      currentLabel: "Claude Pro", nextLabel: "Ollama", formatTime,
    })).toBeUndefined();
  });

  it("keeps the existing provider_error passthrough when nothing else is free", () => {
    expect(finalizeConnectionCapPick({ ...base, failureKind: "provider_error", choice: undefined })).toEqual({ passthrough: true });
  });

  it("stops with a plain line, not the engine's raw text, once the turn had moved", () => {
    const pick = finalizeConnectionCapPick({ ...base, failureKind: "provider_error", choice: undefined, triedCount: 2 });
    expect(pick).not.toHaveProperty("passthrough");
    expect(pick).toMatchObject({ category: "failover_exhausted" });
  });
});

describe("notices", () => {
  it("writes explicit switch copy without promising a cache will survive", () => {
    const notice = connectionSwitchNotice({ fromLabel: "Codex", toLabel: "OpenAI team key", resetAt: RESET, formatTime });
    expect(notice).toBe(`Codex is used up until ${formatTime(RESET)}. Running on OpenAI team key.`);
    expect(notice.toLowerCase()).not.toContain("cache");
  });
});

describe("new-turn paid fallback", () => {
  const storedAskBeforePaid = { ladders: {}, connectionRunOut: "ask-before-paid" };
  const storedKeepGoing = { ladders: {}, connectionRunOut: "keep-going" };
  const storedAsk = { ladders: {}, connectionRunOut: "ask" };
  const storedEpisode = { id: "ppu-1", startedAt: RESET, keptGoingAt: RESET, turns: 0 };

  it("reads stored engineTiers.connectionRunOut and pay-per-use keptGoingAt", () => {
    expect(connectionRunOutPolicy(storedAskBeforePaid)).toBe("ask-before-paid");
    expect(connectionRunOutPolicy(storedKeepGoing)).toBe("keep-going");
    expect(connectionRunOutPolicy(storedAsk)).toBe("ask");
    expect(connectionRunOutPolicy({})).toBe("ask-before-paid");
    expect(paidKeysApproved({ policy: connectionRunOutPolicy(storedAskBeforePaid), paidApproved: Boolean(({} as { keptGoingAt?: number }).keptGoingAt) })).toBe(false);
    expect(paidKeysApproved({ policy: connectionRunOutPolicy(storedAskBeforePaid), paidApproved: Boolean(storedEpisode.keptGoingAt) })).toBe(true);
    expect(paidKeysApproved({ policy: connectionRunOutPolicy(storedKeepGoing), paidApproved: false })).toBe(true);
    expect(paidKeysApproved({ policy: connectionRunOutPolicy(storedAskBeforePaid), paidApproved: true, pausedUntil: RESET })).toBe(false);
  });

  it("pauses the key band unless stored approval allows a paid driver", () => {
    expect(pauseKeyBandForRunOut({ policy: "ask-before-paid", paidApproved: false })).toBe(true);
    expect(pauseKeyBandForRunOut({ policy: "ask", paidApproved: false })).toBe(true);
    expect(pauseKeyBandForRunOut({ policy: "keep-going", paidApproved: false })).toBe(false);
    expect(pauseKeyBandForRunOut({ policy: "ask-before-paid", paidApproved: true })).toBe(false);
    expect(pauseKeyBandForRunOut({ policy: "keep-going", paidApproved: false, pausedUntil: RESET })).toBe(true);
    expect(pauseKeyBandForRunOut({ policy: "ask-before-paid", paidApproved: false, localUntil: RESET })).toBe(false);
    expect(pauseKeyBandForRunOut({ policy: "keep-going", paidApproved: false, subscriptionsOnly: true })).toBe(true);
    expect(pauseKeyBandForRunOut({ policy: "keep-going", paidApproved: false, sweep: true })).toBe(true);
    expect(pauseKeyBandForRunOut({ policy: "ask-before-paid", paidApproved: true, sweep: true })).toBe(false);
  });

  it("stops a new turn when every subscription is resting under ask and ask-before-paid", () => {
    for (const policy of ["ask", "ask-before-paid"] as const) {
      expect(decideNewTurnPlacement({
        policy, paidApproved: false, skippedPausedKey: true, currentLabel: "Claude Pro", resetAt: RESET, formatTime,
      })).toEqual({
        action: "ask",
        line: paidFallbackAskLine({ fromLabel: "Claude Pro", resetAt: RESET, formatTime }),
        announceWaiting: true,
      });
    }
  });

  it("places a paid key only when the policy is keep-going or Keep going is stored", () => {
    expect(decideNewTurnPlacement({
      policy: "keep-going", paidApproved: false, band: "key", currentLabel: "Claude Pro", formatTime,
    })).toEqual({ action: "place" });
    expect(decideNewTurnPlacement({
      policy: "ask-before-paid", paidApproved: true, band: "key", currentLabel: "Claude Pro", formatTime,
    })).toEqual({ action: "place" });
  });

  it("does not place a paid key when the turn was cancelled", () => {
    expect(decideNewTurnPlacement({
      policy: "keep-going", paidApproved: true, band: "key", cancelled: true, currentLabel: "Claude Pro", formatTime,
    })).toEqual({
      action: "ask",
      line: paidFallbackAskLine({ fromLabel: "Claude Pro", formatTime }),
      announceWaiting: false,
    });
  });

  it("applies engineTierRefusal's ownerAllows check in the ladder walk before any paid booking", () => {
    // Production (server/index.ts engineTierRefusal): if (!ownerAllows(bot, ownerCheck(candidate), false)) return "owner".
    // Owner tags name who pays; they are not a wall, except the Private Bot's
    // opt-in to a company local model (server/personal-bot.ts).
    const engine = (instanceId: string, driverKind: string, extra: Partial<EngineCandidate> = {}): EngineCandidate => ({
      instanceId, driverKind, displayName: instanceId,
      snapshot: { state: "available", authenticated: true },
      models: { default: `${instanceId}-model`, options: [{ id: `${instanceId}-model`, label: instanceId }] },
      capabilities: { agentsMcp: true },
      ...extra,
    });
    const claude = engine("claude-personal", "claudeAgent");
    const companyLocal = engine("ollama-company", "customAcp", { billing: "payPerUse" });
    const refuseFor = (bot: { personal?: unknown }) => (candidate: EngineCandidate) => {
      const check = {
        owner: candidate.instanceId === "ollama-company" ? "company" as const : "personal" as const,
        localModel: candidate.instanceId === "ollama-company",
      };
      return ownerAllows(bot, check, false) ? undefined : "owner";
    };
    const restingClaude = (candidate: EngineCandidate) => candidate.instanceId === "claude-personal";

    expect(ownerAllows({ personal: true }, { owner: "company", localModel: true }, false)).toBe(false);
    expect(ownerAllows({}, { owner: "personal" }, false)).toBe(true);

    const blocked = resolveLadder([{ engine: "claudeAgent" }, { engine: "customAcp" }], { instanceId: "claude-personal", model: "claude-personal-model" }, {
      candidates: [claude, companyLocal], needsDelegation: false, refuse: refuseFor({ personal: true }), resting: restingClaude,
    });
    expect(blocked.choice).toBeUndefined();
    expect(blocked.skipped).toContainEqual(expect.objectContaining({ instanceId: "ollama-company", reason: "owner" }));

    let booked = 0;
    expect(finalizeNewTurnPlacement({
      policy: "keep-going", paidApproved: true, choice: blocked.choice, skipped: blocked.skipped,
      currentLabel: "Claude Pro", formatTime, persist: true,
      announceWaiting: () => undefined, book: () => { booked += 1; }, pausedLine: String,
    })).toBeUndefined();
    expect(booked).toBe(0);

    const company = resolveLadder([{ engine: "claudeAgent" }, { engine: "customAcp" }], { instanceId: "claude-personal", model: "claude-personal-model" }, {
      candidates: [claude, companyLocal], needsDelegation: false, refuse: refuseFor({}), resting: restingClaude,
    });
    expect(company.choice?.selection.instanceId).toBe("ollama-company");
  });

  it("throws before booking when the production hook would invoke an unapproved paid key", () => {
    let booked = 0;
    let announced = 0;
    const choice = { selection: { instanceId: "anthropic-api", model: "claude-sonnet-5" }, band: "key" as const };
    expect(() => finalizeNewTurnPlacement({
      policy: connectionRunOutPolicy(storedAskBeforePaid), paidApproved: false, choice,
      skipped: [{ reason: "resting", band: "subscription" }, { reason: "paused", band: "key" }],
      currentLabel: "Claude Pro", resetAt: RESET, formatTime, persist: true,
      announceWaiting: () => { announced += 1; }, book: () => { booked += 1; },
      pausedLine: (until) => `paused ${until}`,
    })).toThrow(/nothing was charged/);
    expect(booked).toBe(0);
    expect(announced).toBe(1);

    expect(finalizeNewTurnPlacement({
      policy: connectionRunOutPolicy(storedKeepGoing), paidApproved: false, choice,
      skipped: [{ reason: "resting", band: "subscription" }],
      currentLabel: "Claude Pro", formatTime, persist: true,
      announceWaiting: () => { announced += 1; }, book: () => { booked += 1; },
      pausedLine: (until) => `paused ${until}`,
    })).toEqual({ selection: choice.selection, persist: true });
    expect(booked).toBe(1);
    expect(announced).toBe(1);
  });
});
