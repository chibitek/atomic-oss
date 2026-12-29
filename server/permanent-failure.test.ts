// Failures only the person can end (server/permanent-failure.ts). Three real
// ones from the owner's engine-rest.json on 2026-12-23 were read as passing
// trouble, so each engine came back after a minute or half an hour and was
// tried again all day (6, 5 and 59 times): one turn walked four broken
// engines for three minutes before it reached one that worked.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { RuntimeEvent } from "./contracts.ts";
import { FailoverGate, type FailoverTurn } from "./engine-failover.ts";
import { classifyEngineFailure } from "./engine-failure.ts";
import { EngineProbes } from "./engine-probe.ts";
import { AUTH_REST_MS, EngineRestStore, KEY_EXPIRED_REST_MS, KEY_PROBE_BASE_MS, PROVIDER_ERROR_REST_BASE_MS } from "./engine-rest.ts";
import { resolveLadder } from "./engine-tiers.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import { failureRest, modelScope } from "./injected-model-rest.ts";
import { isPermanentFailure, permanentCause } from "./permanent-failure.ts";

const KIMI_PLAN = "Kimi: 403 Your current subscription does not have access to Kimi Code right now. Upgrade your plan to keep cod";
const RETIRED = 'upstream HTTP 404: {"status":404,"message":"This model has been retired. Please select a different model to continue!"}';
const DEAD_TOKEN = 'upstream HTTP 401: {"error":{"code":"invalid_api_key","message":"invalid access token or token expired","type":"invalid_request_error"}}';
const TRANSIENT = 'upstream HTTP 500: {"error":{"message":"Internal server error","type":"server_error"}}';
// Sign-in fixes these: an OAuth login that lapsed, a stale bearer.
const SIGN_IN_401 = 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. Please obtain a new token or refresh your existing token."}}';
const MISSING_BEARER = "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header";

const NOW = Date.parse("2026-12-23T22:06:00Z");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const engine = (instanceId: string, driverKind: string, models: string[]): EngineCandidate => ({
  instanceId, driverKind, displayName: instanceId, snapshot: { state: "available", authenticated: true },
  models: { default: models[0]!, options: models.map((id) => ({ id, label: id })) }, capabilities: { agentsMcp: true },
});
const KIMI = engine("kimi", "kimiAgent", ["kimi-code/k3"]);
// Coding plans on OpenAI-compatible accounts: flat plans, so they walk with the subscriptions.
const COMPAT: EngineCandidate = { ...engine("compat-minimax", "openai-compat", ["MiniMax-M2.5", "MiniMax-M3"]), billing: "subscription" };
const QWEN: EngineCandidate = { ...engine("compat-qwen", "openai-compat", ["qwen3-coder-plus"]), billing: "subscription" };
const CLAUDE = engine("claude", "claudeAgent", ["claude-opus-5-5"]);
const HERMES = engine("hermes", "hermesAgent", ["nous:moonshotai/kimi-k3", "deepinfra:zai/glm-5"]);
const ATOMIC = engine("atomic-engine", "customAcp", ["atomic/auto"]);

let counter = 0;
const event = (fields: Record<string, unknown>, instanceId: string): RuntimeEvent => ({
  eventId: `ev-${++counter}`, provider: "test", providerInstanceId: instanceId, threadId: "t1", createdAt: new Date(NOW).toISOString(), turnId: "turn-a", ...fields,
} as RuntimeEvent);

/** The failure the gate hands the server when a turn on `instanceId` fails with these words. */
function failed(instanceId: string, error: Record<string, unknown>): NonNullable<FailoverTurn["failure"]> {
  const seen: FailoverTurn[] = [];
  const gate = new FailoverGate((turn) => { seen.push(turn); return []; }, () => NOW);
  gate.track({ threadId: "t1", botId: "b1", generation: "g1", instanceId });
  gate.filter(event({ type: "turn.started" }, instanceId));
  gate.filter(event({ type: "runtime.error", ...error }, instanceId));
  gate.filter(event({ type: "turn.completed", ok: false, stopReason: "error" }, instanceId));
  return seen[0]!.failure!;
}

describe("which failures are permanent", () => {
  it("knows the three the owner's engines kept hitting", () => {
    expect(permanentCause("provider_error", KIMI_PLAN)).toBe("plan-without-access");
    expect(permanentCause("provider_error", RETIRED)).toBe("retired-model");
    expect(permanentCause("auth_failed", DEAD_TOKEN)).toBe("dead-credential");
    expect(classifyEngineFailure(DEAD_TOKEN, NOW)).toEqual({ kind: "auth_failed", permanent: true });
  });

  it.each([
    ["a plan that leaves the product out", "provider_error", "403 Forbidden: your plan does not include access to Kimi Code."],
    ["an account without the product", "provider_error", "Your account doesn't have access to this service. Upgrade your subscription to continue."],
    ["a deprecated model", "provider_error", "The model `gpt-5-turbo` has been deprecated. Learn more: https://example.test/deprecations"],
    ["a model that is gone", "provider_error", "HTTP 410: model glm-4 is no longer available"],
    ["a decommissioned model", "provider_error", "The model `llama3-70b` has been decommissioned and is no longer supported."],
    ["an expired access token on a key account", "auth_failed", 'HTTP 401 {"code":"invalid_api_key","message":"access token expired"}'],
    ["an expired key (as before)", "auth_failed", "Internal error: This API key has expired. Signing in again will not renew this key."],
  ])("reads %s by what it means", (_label, kind, text) => {
    expect(isPermanentFailure(kind, text), text).toBe(true);
  });

  it.each([
    ["a server error", "provider_error", TRANSIENT],
    ["an overloaded provider", "provider_error", 'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}'],
    ["an engine that said nothing", "provider_error", "The engine ended the turn without an answer."],
    ["a retirement that has not happened yet", "provider_error", "Warning: the model claude-opus-5 is deprecated and will be retired on 2027-03-01."],
    ["a tool that has no access to a file", "provider_error", "The agent does not have access to /etc/hosts on this plan of record."],
    ["a lapsed OAuth login", "auth_failed", SIGN_IN_401],
    ["a missing bearer", "auth_failed", MISSING_BEARER],
    ["a wrong key with no word on the token", "auth_failed", '401 {"error":{"code":"invalid_api_key","message":"Incorrect API key provided."}}'],
    ["an expired token that is not a 401 on a key", "auth_failed", "Your session token expired. Please log in again."],
    // The cause follows the kind: a usage limit is never permanent, whatever else it says.
    ["a usage limit", "usage_limited", KIMI_PLAN],
  ])("leaves %s alone", (_label, kind, text) => {
    expect(isPermanentFailure(kind, text), text).toBe(false);
  });

  it("keeps what the classifier already read: a model the plan does not open, and a sign-in", () => {
    expect(classifyEngineFailure('API Error: 403 {"type":"error","error":{"type":"permission_error","message":"Your plan does not include access to claude-fable-5-2."}}', NOW))
      .toEqual({ kind: "request_rejected" });
    expect(classifyEngineFailure(SIGN_IN_401, NOW)).toEqual({ kind: "auth_failed" });
    expect(classifyEngineFailure(MISSING_BEARER, NOW)).toEqual({ kind: "auth_failed" });
    // Not recognised: the gate moves the turn as a provider_error.
    expect(classifyEngineFailure(KIMI_PLAN, NOW)).toBeNull();
    expect(classifyEngineFailure(RETIRED, NOW)).toBeNull();
    expect(classifyEngineFailure(TRANSIENT, NOW)).toBeNull();
  });
});

describe("the failover gate marks a permanent failure, however it was read", () => {
  it("from the engine's own words, a driver's tag, or the classifier", () => {
    expect(failed("kimi", { message: KIMI_PLAN })).toMatchObject({ kind: "provider_error", permanent: true, message: KIMI_PLAN });
    expect(failed("compat-minimax", { message: RETIRED })).toMatchObject({ kind: "provider_error", permanent: true });
    expect(failed("compat-minimax", { message: RETIRED, failure: "provider_error" })).toMatchObject({ kind: "provider_error", permanent: true });
    expect(failed("compat-qwen", { message: DEAD_TOKEN })).toMatchObject({ kind: "auth_failed", permanent: true });
    expect(failed("compat-qwen", { message: DEAD_TOKEN, failure: "auth_failed" })).toMatchObject({ kind: "auth_failed", permanent: true });
  });

  it("and leaves a server error and an ordinary 401 as they were", () => {
    expect(failed("compat-minimax", { message: TRANSIENT })).toEqual({ kind: "provider_error", message: TRANSIENT });
    expect(failed("claude", { message: SIGN_IN_401 })).toEqual({ kind: "auth_failed", message: SIGN_IN_401 });
    expect(failed("codex", { message: MISSING_BEARER, failure: "auth_failed" })).toEqual({ kind: "auth_failed", message: MISSING_BEARER });
  });
});

describe("resting an engine after a permanent failure", () => {
  let dir: string;
  let now: number;
  let rests: EngineRestStore;
  const candidates = [KIMI, COMPAT, QWEN, CLAUDE];

  /** What server/index.ts does with a failed turn: rest the engine it ran on. */
  const restAfter = (candidate: EngineCandidate, model: string, error: Record<string, unknown>) => {
    const failure = failed(candidate.instanceId, error);
    const { scope, permanent } = failureRest(candidate, model, failure);
    return rests.rest(candidate.instanceId, undefined, failure.kind, { message: failure.message, model, ...(permanent ? { permanent: true } : {}), ...(scope ? { scope } : {}) });
  };
  /** Whether a ladder walk passes the engine over, as a turn start decides it. */
  const isResting = (candidate: EngineCandidate, model: string) =>
    Boolean(rests.resting(candidate.instanceId, undefined) ?? rests.resting(candidate.instanceId, undefined, modelScope(model), true));
  const walk = (ladder: Array<{ engine: string; model?: string }>) =>
    resolveLadder(ladder, { instanceId: "claude", model: "claude-opus-5-5" }, { candidates, needsDelegation: false, resting: isResting });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omb-permanent-failure-"));
    now = NOW;
    rests = new EngineRestStore(dir, () => now);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("rests Kimi until the plan is fixed, and no turn is sent to it meanwhile", () => {
    const entry = restAfter(KIMI, "kimi-code/k3", { message: KIMI_PLAN });
    expect(entry).toMatchObject({ reason: "provider_error", permanent: true, until: now + KEY_EXPIRED_REST_MS, nextProbeAt: now + KEY_PROBE_BASE_MS });
    expect(entry).not.toHaveProperty("scope");
    // Not an expired key: Settings must not say to replace one.
    expect(entry).not.toHaveProperty("keyExpired");
    expect(EngineRestStore.state(entry)).not.toHaveProperty("keyExpired");
    // The old rule: back after a minute, then two, then four, all day.
    for (const later of [2 * MINUTE, 3 * 60 * MINUTE, 3 * DAY]) {
      now = NOW + later;
      const resolution = walk([{ engine: "kimiAgent", model: "kimi-code/k3" }, { engine: "claudeAgent" }]);
      expect(resolution.choice?.selection.instanceId, `${later} ms later`).toBe("claude");
      expect(resolution.skipped).toContainEqual(expect.objectContaining({ instanceId: "kimi", reason: "resting" }));
    }
    // Another thread that hits it meanwhile keeps the one long rest.
    expect(rests.rest("kimi", undefined, "provider_error", { message: "anything" })).toMatchObject({ permanent: true, since: NOW, count: 1 });
    // And it survives a restart.
    expect(new EngineRestStore(dir, () => now).resting("kimi")).toMatchObject({ permanent: true });
  });

  it("rests a retired model on its account, and leaves the account's other models free", () => {
    const entry = restAfter(COMPAT, "MiniMax-M2.5", { message: RETIRED });
    expect(entry).toMatchObject({ reason: "provider_error", permanent: true, scope: "model:MiniMax-M2.5", until: now + KEY_EXPIRED_REST_MS, nextProbeAt: now + KEY_PROBE_BASE_MS });
    now += DAY;
    expect(walk([{ engine: "compat-minimax", model: "MiniMax-M2.5" }, { engine: "claudeAgent" }]).choice?.selection.instanceId).toBe("claude");
    // The person's fix: another model on the same account runs at once.
    expect(walk([{ engine: "compat-minimax", model: "MiniMax-M3" }, { engine: "claudeAgent" }]).choice?.selection).toEqual({ instanceId: "compat-minimax", model: "MiniMax-M3" });
  });

  it("rests an account whose access token is dead like an expired key", () => {
    const entry = restAfter(QWEN, "qwen3-coder-plus", { message: DEAD_TOKEN });
    expect(entry).toMatchObject({ reason: "auth_failed", permanent: true, keyExpired: true, needsSignIn: true, until: now + KEY_EXPIRED_REST_MS, nextProbeAt: now + KEY_PROBE_BASE_MS });
    expect(entry).not.toHaveProperty("scope");
    // It was 30 minutes, 59 times over. A refresh that still sees the key configured does not end it.
    now += 31 * MINUTE;
    rests.noteEngines([{ instanceId: "compat-qwen", authenticated: true }]);
    expect(walk([{ engine: "compat-qwen" }, { engine: "claudeAgent" }]).choice?.selection.instanceId).toBe("claude");
    // Saving a new key ends it at once (server/index.ts clears the rest).
    expect(rests.clear("compat-qwen", "signed-in")).toBe(true);
    expect(walk([{ engine: "compat-qwen" }, { engine: "claudeAgent" }]).choice?.selection.instanceId).toBe("compat-qwen");
  });

  it("comes back by itself when a silent probe finds the engine working again", async () => {
    restAfter(KIMI, "kimi-code/k3", { message: KIMI_PLAN });
    const outcomes: Array<"available" | "unknown"> = ["unknown", "available"];
    const probed: string[] = [];
    const probes = new EngineProbes({ rests, probe: async (entry) => { probed.push(entry.instanceId); return outcomes.shift()!; } });
    await probes.tick();
    expect(probed).toEqual([]);
    now = NOW + KEY_PROBE_BASE_MS;
    await probes.tick();
    // Still refused: the next probe waits twice as long, on the dead-key schedule.
    expect(rests.resting("kimi")).toMatchObject({ probes: 1, nextProbeAt: now + 2 * KEY_PROBE_BASE_MS });
    now += 2 * KEY_PROBE_BASE_MS;
    await probes.tick();
    expect(probed).toEqual(["kimi", "kimi"]);
    expect(rests.resting("kimi")).toBeUndefined();
    expect(walk([{ engine: "kimiAgent" }, { engine: "claudeAgent" }]).choice?.selection.instanceId).toBe("kimi");
  });

  it("still rests a server error for a minute, doubling", () => {
    const entry = restAfter(COMPAT, "MiniMax-M2.5", { message: TRANSIENT });
    expect(entry).toMatchObject({ reason: "provider_error", count: 1, until: now + PROVIDER_ERROR_REST_BASE_MS });
    expect(entry).not.toHaveProperty("permanent");
    expect(entry).not.toHaveProperty("nextProbeAt");
    now += PROVIDER_ERROR_REST_BASE_MS + 1;
    expect(walk([{ engine: "compat-minimax" }, { engine: "claudeAgent" }]).choice?.selection.instanceId).toBe("compat-minimax");
    expect(restAfter(COMPAT, "MiniMax-M2.5", { message: TRANSIENT })).toMatchObject({ count: 2, until: now + 2 * PROVIDER_ERROR_REST_BASE_MS });
  });

  it("still rests an ordinary 401 for half an hour, ended by a new sign-in", () => {
    const entry = restAfter(CLAUDE, "claude-opus-5-5", { message: SIGN_IN_401 });
    expect(entry).toMatchObject({ reason: "auth_failed", needsSignIn: true, until: now + AUTH_REST_MS });
    expect(entry).not.toHaveProperty("permanent");
    expect(entry).not.toHaveProperty("keyExpired");
    expect(entry).not.toHaveProperty("nextProbeAt");
    now += 2 * MINUTE;
    rests.noteEngines([{ instanceId: "claude", authenticated: false }]);
    rests.noteEngines([{ instanceId: "claude", authenticated: true }]);
    expect(rests.resting("claude")).toBeUndefined();
  });

  it("rests one provider of an engine that runs many, and never Atomic Engine itself", () => {
    // Hermes' Nous plan lost the product: its DeepInfra models stay free.
    expect(restAfter(HERMES, "nous:moonshotai/kimi-k3", { message: KIMI_PLAN })).toMatchObject({ permanent: true, scope: "nous" });
    expect(rests.resting("hermes", undefined, "deepinfra")).toBeUndefined();
    // Atomic Engine runs other engines' accounts and owns none: what broke is
    // one of them, so the engine every bot starts on rests like any failure.
    expect(failureRest(ATOMIC, "atomic/auto", failed("atomic-engine", { message: KIMI_PLAN }))).toEqual({ scope: undefined, permanent: false });
    expect(failureRest(ATOMIC, "atomic/auto", failed("atomic-engine", { message: RETIRED }))).toEqual({ scope: undefined, permanent: false });
    expect(failureRest(ATOMIC, "atomic/auto", failed("atomic-engine", { message: DEAD_TOKEN }))).toEqual({ scope: undefined, permanent: false });
    const entry = restAfter(ATOMIC, "atomic/auto", { message: RETIRED });
    expect(entry).toMatchObject({ reason: "provider_error", until: now + PROVIDER_ERROR_REST_BASE_MS });
    expect(entry).not.toHaveProperty("permanent");
  });
});
