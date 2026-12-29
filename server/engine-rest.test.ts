import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AUTH_REST_MS, COOL_DOWN_CAP_MS, ENGINE_REST_FILE, EngineRestStore, KEY_EXPIRED_REST_MS, KEY_PROBE_BASE_MS, SIMULATED_REST_MS, coolDownMs, probeDelayMs,
  providerErrorRestMs, rateRestMs, stallRestMs } from "./engine-rest.ts";
import { EngineProbes, type ProbeOutcome } from "./engine-probe.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("coolDownMs", () => {
  it("starts at 30 minutes, doubles on each repeat, and caps at 5 hours", () => {
    expect([1, 2, 3, 4, 5, 6, 40].map(coolDownMs)).toEqual([30 * MINUTE, HOUR, 2 * HOUR, 4 * HOUR, 5 * HOUR, 5 * HOUR, COOL_DOWN_CAP_MS]);
    expect(coolDownMs(0)).toBe(30 * MINUTE);
  });
});

describe("EngineRestStore", () => {
  let dir: string;
  let now: number;
  const store = () => new EngineRestStore(dir, () => now);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omb-engine-rest-"));
    now = Date.parse("2026-09-25T15:00:00Z");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("rests until the reported reset, else for the cool-down, doubling on a repeat", () => {
    const rests = store();
    expect(rests.rest("claude", "erick@example.invalid", "usage_limited", { resetAt: now + 90 * MINUTE }).until).toBe(now + 90 * MINUTE);
    expect(rests.resting("claude", "erick@example.invalid")).toBeDefined();
    // Per account: another sign-in on the same engine is not resting.
    expect(rests.resting("claude", "other@example.invalid")).toBeUndefined();
    now += 91 * MINUTE;
    expect(rests.resting("claude", "erick@example.invalid")).toBeUndefined();
    // A repeat within a day, with no reset time: the count doubles the cool-down.
    expect(rests.rest("claude", "erick@example.invalid", "usage_limited")).toMatchObject({ count: 2, until: now + HOUR });
    now += HOUR + 1;
    expect(rests.rest("claude", "erick@example.invalid", "usage_limited")).toMatchObject({ count: 3, until: now + 2 * HOUR });
    // A day later it starts over.
    now += 2 * HOUR + 25 * HOUR;
    expect(rests.rest("claude", "erick@example.invalid", "usage_limited")).toMatchObject({ count: 1, until: now + 30 * MINUTE });
  });

  it("keeps one rest when two threads hit the same limit at once", () => {
    const rests = store();
    const first = rests.rest("codex", undefined, "usage_limited");
    const second = rests.rest("codex", undefined, "usage_limited");
    expect(second).toMatchObject({ count: 1, since: first.since, until: first.until });
    expect(rests.historyRecords()).toHaveLength(1);
  });

  it("marks a rest that came from a setup failure", () => {
    // A gateway or session that never took the prompt: the engine did not run the turn.
    const rests = store();
    expect(rests.rest("hermes", undefined, "provider_error", { setup: true })).toMatchObject({ setup: true });
    expect(rests.rest("codex", undefined, "provider_error")).not.toHaveProperty("setup");
  });

  it("rests a failed sign-in until a later refresh reports it signed in, or 30 minutes", () => {
    const rests = store();
    expect(rests.rest("grok", undefined, "auth_failed")).toMatchObject({ needsSignIn: true, until: now + AUTH_REST_MS });
    // A refresh right after the failure still carries the old cached answer.
    rests.noteEngines([{ instanceId: "grok", authenticated: true }]);
    expect(rests.resting("grok")).toBeDefined();
    now += 2 * MINUTE;
    rests.noteEngines([{ instanceId: "grok", authenticated: false }]);
    expect(rests.resting("grok")).toBeDefined();
    rests.noteEngines([{ instanceId: "grok", authenticated: true }]);
    expect(rests.resting("grok")).toBeUndefined();
    expect(rests.historyRecords()[0]).toMatchObject({ instanceId: "grok", reason: "auth_failed", endedBy: "signed-in", endedAt: now });
  });

  // 2026-10-19: OpenCode's key expired. The engine still reports "signed
  // in" (the key is configured), so the old rule ended the rest at the next
  // refresh and every turn hit the dead key again.
  it("rests an expired key until it is replaced or a probe finds it working, never ended by a stale signed-in refresh", () => {
    const rests = store();
    const entry = rests.rest("opencodeGo", undefined, "auth_failed", { permanent: true, reportedSignedIn: true, message: "This API key has expired." });
    expect(entry).toMatchObject({ needsSignIn: true, keyExpired: true, until: now + KEY_EXPIRED_REST_MS, nextProbeAt: now + KEY_PROBE_BASE_MS });
    expect(EngineRestStore.state(entry)).toMatchObject({ needsSignIn: true, keyExpired: true });
    now += 5 * MINUTE;
    rests.noteEngines([{ instanceId: "opencodeGo", authenticated: true }]);
    expect(rests.resting("opencodeGo")).toMatchObject({ keyExpired: true });
    // Another thread hitting the same dead key keeps one rest.
    expect(rests.rest("opencodeGo", undefined, "auth_failed", { reportedSignedIn: true })).toMatchObject({ keyExpired: true, since: entry.since });
    // A probe that still fails backs off; one that works ends it.
    now = entry.nextProbeAt!;
    expect(rests.dueProbes().map((due) => due.instanceId)).toEqual(["opencodeGo"]);
    expect(rests.probeFailed(entry)?.nextProbeAt).toBe(now + 2 * KEY_PROBE_BASE_MS);
    expect(rests.probeSucceeded(entry)).toBe(true);
    expect(rests.resting("opencodeGo")).toBeUndefined();
    // Saving a new key ends it at once (server/index.ts clears on persist).
    rests.rest("opencodeGo", undefined, "auth_failed", { permanent: true });
    expect(rests.clear("opencodeGo", "signed-in")).toBe(true);
    // And it survives a restart.
    rests.rest("opencodeGo", undefined, "auth_failed", { permanent: true });
    expect(store().resting("opencodeGo")).toMatchObject({ keyExpired: true });
  });

  it("keeps resting an engine whose provider refused it while it claimed to be signed in", () => {
    const rests = store();
    rests.rest("codex", undefined, "auth_failed", { reportedSignedIn: true, message: "401 Unauthorized: Missing bearer" });
    now += 5 * MINUTE;
    // Codex still says signed in: the 30 minutes run out on their own.
    rests.noteEngines([{ instanceId: "codex", authenticated: true }]);
    expect(rests.resting("codex")).toBeDefined();
    // A real sign-out and sign-in again ends it.
    rests.noteEngines([{ instanceId: "codex", authenticated: false }]);
    rests.noteEngines([{ instanceId: "codex", authenticated: true }]);
    expect(rests.resting("codex")).toBeUndefined();
  });

  it("rests an engine after an unrecognised provider error briefly, doubling, as a circuit breaker", () => {
    expect([1, 2, 3, 4, 5, 9].map(providerErrorRestMs)).toEqual([MINUTE, 2 * MINUTE, 4 * MINUTE, 8 * MINUTE, 16 * MINUTE, 120 * MINUTE]);
    const rests = store();
    expect(rests.rest("kimi", undefined, "provider_error")).toMatchObject({ count: 1, until: now + MINUTE });
    now += MINUTE + 1;
    expect(rests.rest("kimi", undefined, "provider_error")).toMatchObject({ count: 2, until: now + 2 * MINUTE });
    expect(store().resting("kimi")).toMatchObject({ reason: "provider_error" });
  });

  it("rests a silent engine 10 minutes, doubling on a repeat within an hour, capped at an hour", () => {
    expect([1, 2, 3, 4, 9].map(stallRestMs)).toEqual([10 * MINUTE, 20 * MINUTE, 40 * MINUTE, HOUR, HOUR]);
    const rests = store();
    expect(rests.rest("hermes", undefined, "stalled")).toMatchObject({ count: 1, until: now + 10 * MINUTE, notResponding: true });
    expect(EngineRestStore.state(rests.resting("hermes")!)).toEqual({ reason: "stalled", until: now + 10 * MINUTE, notResponding: true });
    // A sign-in coming back does not end it.
    now += 2 * MINUTE;
    rests.noteEngines([{ instanceId: "hermes", authenticated: true }]);
    expect(rests.resting("hermes")).toBeDefined();
    now += 8 * MINUTE + 1;
    expect(rests.rest("hermes", undefined, "stalled")).toMatchObject({ count: 2, until: now + 20 * MINUTE });
    now += 20 * MINUTE + 1;
    expect(rests.rest("hermes", undefined, "stalled")).toMatchObject({ count: 3, until: now + 40 * MINUTE });
    // More than an hour after the last one ended, it starts over.
    now += 40 * MINUTE + HOUR + 1;
    expect(rests.rest("hermes", undefined, "stalled")).toMatchObject({ count: 1, until: now + 10 * MINUTE });
    // And it survives a restart.
    expect(store().resting("hermes")).toMatchObject({ reason: "stalled", notResponding: true });
  });

  it("simulates 10 minutes out of tokens and clears on request", () => {
    const rests = store();
    expect(rests.rest("kimi", undefined, "simulated").until).toBe(now + SIMULATED_REST_MS);
    expect(rests.active().map((entry) => entry.instanceId)).toEqual(["kimi"]);
    expect(rests.clear("kimi")).toBe(true);
    expect(rests.resting("kimi")).toBeUndefined();
    expect(rests.clear("kimi")).toBe(false);
    expect(rests.historyRecords()[0]).toMatchObject({ reason: "simulated", endedBy: "person" });
  });

  it("survives a restart, in a private file", () => {
    store().rest("claude", "erick@example.invalid", "usage_limited", { resetAt: now + 2 * HOUR, message: "Claude AI usage limit reached" });
    const file = join(dir, ENGINE_REST_FILE);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    const reloaded = store();
    expect(reloaded.resting("claude", "erick@example.invalid")).toMatchObject({ reason: "usage_limited", until: now + 2 * HOUR, message: "Claude AI usage limit reached" });
    expect(reloaded.historyRecords()).toHaveLength(1);
    expect(JSON.parse(readFileSync(file, "utf8")).version).toBe(1);
  });

  it("ignores a damaged file and drops malformed entries", () => {
    writeFileSync(join(dir, ENGINE_REST_FILE), "{not json");
    expect(store().active()).toEqual([]);
    writeFileSync(join(dir, ENGINE_REST_FILE), JSON.stringify({ version: 1, entries: [
      { instanceId: "claude", reason: "usage_limited", since: now, until: now + HOUR, count: 1 },
      { instanceId: "", reason: "usage_limited", since: now, until: now + HOUR, count: 1 },
      { instanceId: "codex", reason: "bored", since: now, until: now + HOUR, count: 1 },
    ], history: "nope" }));
    expect(store().active().map((entry) => entry.instanceId)).toEqual(["claude"]);
  });

  it("keeps a scope that never touches the engine's account out of a whole-engine rest", () => {
    const rests = store();
    // The Claude account is at its session limit; an Ollama model its CLI
    // sends elsewhere is not, until it fails on its own.
    rests.rest("claude", "erick@example.invalid", "usage_limited", { resetAt: now + HOUR });
    expect(rests.resting("claude", "erick@example.invalid", "injected")).toMatchObject({ reason: "usage_limited" });
    expect(rests.resting("claude", "erick@example.invalid", "injected", true)).toBeUndefined();
    rests.rest("claude", "erick@example.invalid", "stalled", { scope: "injected" });
    expect(rests.resting("claude", "erick@example.invalid", "injected", true)).toMatchObject({ reason: "stalled", scope: "injected" });
  });

  it("rests one provider of a multi-provider engine alone, and the whole engine for everyone", () => {
    const rests = store();
    rests.rest("hermes", undefined, "usage_limited", { message: "Billing or credits exhausted: HTTP 402", scope: "deepinfra" });
    // DeepInfra rests; Hermes' other providers, and the engine as a whole, do not.
    expect(rests.resting("hermes", undefined, "deepinfra")).toMatchObject({ scope: "deepinfra", reason: "usage_limited", until: now + 30 * MINUTE });
    expect(rests.resting("hermes", undefined, "nous")).toBeUndefined();
    expect(rests.resting("hermes")).toBeUndefined();
    expect(rests.historyRecords()[0]).toMatchObject({ instanceId: "hermes", scope: "deepinfra", reason: "usage_limited" });
    // A restart keeps the scope.
    expect(store().resting("hermes", undefined, "deepinfra")).toMatchObject({ scope: "deepinfra" });
    // A whole-engine rest covers every provider on it; clearing the engine ends both.
    rests.rest("hermes", undefined, "stalled");
    expect(rests.resting("hermes", undefined, "nous")).toMatchObject({ reason: "stalled" });
    rests.clear("hermes");
    expect(rests.resting("hermes", undefined, "deepinfra")).toBeUndefined();
  });

  it("says when the soonest rest of some engines ends", () => {
    const rests = store();
    rests.rest("claude", undefined, "usage_limited", { resetAt: now + 3 * HOUR });
    rests.rest("codex", undefined, "usage_limited", { resetAt: now + HOUR });
    rests.rest("kimi", undefined, "usage_limited", { resetAt: now + 10 * MINUTE });
    expect(rests.earliestEnd(["claude", "codex"])).toBe(now + HOUR);
    expect(rests.earliestEnd(["grok"])).toBeUndefined();
  });
  it("logs each limit with the model, the provider's reset words, and whether it stated the time", () => {
    const rests = store();
    rests.rest("claude", "erick@example.invalid", "usage_limited", { resetAt: now + 4 * HOUR, resetText: "resets 3pm (America/New_York)",
      model: "claude-fable-5-1", message: "You've hit your limit · resets 3pm (America/New_York)" });
    expect(rests.resting("claude", "erick@example.invalid")?.until).toBe(now + 4 * HOUR);
    expect(rests.historyRecords()[0]).toEqual({ instanceId: "claude", account: "erick@example.invalid", reason: "usage_limited", at: now,
      until: now + 4 * HOUR, model: "claude-fable-5-1", resetText: "resets 3pm (America/New_York)", resetStated: true, known: "stated" });
    // No time given: the default cool-down, marked as not stated, and no words kept.
    rests.rest("codex", undefined, "usage_limited", { model: "gpt-6-astra", resetText: "ignored without a reset" });
    expect(rests.historyRecords()[0]).toEqual({ instanceId: "codex", reason: "usage_limited", at: now, until: now + 30 * MINUTE,
      model: "gpt-6-astra", resetStated: false, known: "estimated" });
    // A reset in the past is not a stated one.
    rests.rest("kimi", undefined, "usage_limited", { resetAt: now - MINUTE, resetText: "resets 9am" });
    expect(rests.historyRecords()[0]).toMatchObject({ instanceId: "kimi", until: now + 30 * MINUTE, resetStated: false });
    expect(rests.historyRecords()[0].resetText).toBeUndefined();
    // Other reasons say nothing about a stated reset.
    rests.rest("grok", undefined, "auth_failed", { model: "grok-4.7" });
    expect(rests.historyRecords()[0]).toEqual({ instanceId: "grok", reason: "auth_failed", at: now, until: now + AUTH_REST_MS, model: "grok-4.7" });
    // All of it survives a restart.
    expect(store().historyRecords().map((record) => record.instanceId)).toEqual(["grok", "kimi", "codex", "claude"]);
    expect(store().historyRecords()[3]).toMatchObject({ model: "claude-fable-5-1", resetText: "resets 3pm (America/New_York)", resetStated: true });
  });

  it("never ends a stated rest early, and a later stated reset replaces a guessed one", () => {
    const rests = store();
    // First report without a time (cool-down 30 minutes), then another
    // thread gets the provider's stated reset two hours out.
    rests.rest("codex", undefined, "usage_limited", { model: "gpt-6-astra" });
    rests.rest("codex", undefined, "usage_limited", { resetAt: now + 2 * HOUR, resetText: "try again in 2 hours" });
    expect(rests.resting("codex")?.until).toBe(now + 2 * HOUR);
    expect(rests.historyRecords()).toHaveLength(1);
    expect(rests.historyRecords()[0]).toMatchObject({ until: now + 2 * HOUR, resetText: "try again in 2 hours", resetStated: true, model: "gpt-6-astra" });
    // A stated reset sooner than the rest in force does not shorten it.
    rests.rest("codex", undefined, "usage_limited", { resetAt: now + HOUR, resetText: "try again in 1 hour" });
    expect(rests.resting("codex")?.until).toBe(now + 2 * HOUR);
    expect(rests.historyRecords()[0].resetText).toBe("try again in 2 hours");
    // Still resting a minute before the stated time; free at it.
    now += 2 * HOUR - MINUTE;
    expect(rests.resting("codex")).toBeDefined();
    now += MINUTE;
    expect(rests.resting("codex")).toBeUndefined();
  });

  it("marks when an engine came back: its next successful turn after the rest ended", () => {
    const rests = store();
    rests.rest("claude", "erick@example.invalid", "usage_limited", { resetAt: now + HOUR, resetText: "resets in 1h" });
    // A turn that finishes while the rest is still in force is not a return.
    now += 10 * MINUTE;
    expect(rests.noteBack("claude", "erick@example.invalid")).toBe(false);
    // Another account on the same engine is not this one.
    now += HOUR;
    expect(rests.noteBack("claude", "other@example.invalid")).toBe(false);
    expect(rests.noteBack("claude", "erick@example.invalid")).toBe(true);
    expect(rests.historyRecords()[0].backAt).toBe(now);
    // Only once.
    const back = now;
    now += MINUTE;
    expect(rests.noteBack("claude", "erick@example.invalid")).toBe(false);
    expect(store().historyRecords()[0].backAt).toBe(back);
    // A rest cleared by a person counts as ended when cleared.
    rests.rest("codex", undefined, "usage_limited", { resetAt: now + 5 * HOUR });
    rests.clear("codex");
    now += MINUTE;
    expect(rests.noteBack("codex")).toBe(true);
    expect(rests.historyRecords()[0]).toMatchObject({ instanceId: "codex", endedBy: "person", backAt: now });
    // A provider's rest on a multi-provider engine: back only when that provider ran.
    rests.rest("hermes", undefined, "usage_limited", { scope: "deepinfra" });
    now += HOUR;
    expect(rests.noteBack("hermes", undefined, "nous")).toBe(false);
    expect(rests.noteBack("hermes", undefined, "deepinfra")).toBe(true);
  });

  it("drops history records with malformed new fields on load", () => {
    const base = { instanceId: "claude", reason: "usage_limited", at: now, until: now + HOUR };
    writeFileSync(join(dir, ENGINE_REST_FILE), JSON.stringify({ version: 1, entries: [], history: [
      { ...base, model: "claude-fable-5-1", resetText: "resets 3pm", resetStated: true, backAt: now + 2 * HOUR },
      { ...base, resetStated: "yes" },
      { ...base, backAt: "later" },
      { ...base, resetText: "x".repeat(500) },
      { ...base, model: 42 },
      { ...base, endedBy: "someone" },
      base,
    ] }));
    expect(store().historyRecords()).toEqual([
      { ...base, model: "claude-fable-5-1", resetText: "resets 3pm", resetStated: true, backAt: now + 2 * HOUR },
      base,
    ]);
  });

  it("names the stated reset as the soonest back, not a guessed cool-down", () => {
    const rests = store();
    // Claude said nothing (30-minute cool-down); Codex stated 20 minutes.
    rests.rest("claude", undefined, "usage_limited");
    rests.rest("codex", undefined, "usage_limited", { resetAt: now + 20 * MINUTE, resetText: "try again in 20 minutes" });
    expect(rests.soonestBack(["claude", "codex"])).toMatchObject({ instanceId: "codex", until: now + 20 * MINUTE });
    // A stated reset further out than the cool-down is not the soonest.
    rests.rest("kimi", undefined, "usage_limited", { resetAt: now + 3 * HOUR, resetText: "resets in 3h" });
    expect(rests.soonestBack(["claude", "kimi"])).toMatchObject({ instanceId: "claude", until: now + 30 * MINUTE });
  });

  // Grok's free usage, 2026-10-02: "Usage resets over a rolling 24-hour
  // window", with no time. The rest lasts to the window's end, the latest it
  // can be, and silent probes look for room sooner.
  it("rests a rolling window until its end, and probes for room sooner, doubling", () => {
    const rests = store();
    const entry = rests.rest("grok", "erick@example.invalid", "usage_limited",
      { windowMs: 24 * HOUR, resetText: "Usage resets over a rolling 24-hour window", model: "grok-4.7" });
    expect(entry).toMatchObject({ until: now + 24 * HOUR, basis: "computed", nextProbeAt: now + HOUR, model: "grok-4.7" });
    expect(rests.historyRecords()[0]).toMatchObject({ known: "computed", resetStated: false, resetText: "Usage resets over a rolling 24-hour window" });
    expect(EngineRestStore.state(entry)).toMatchObject({ known: "computed", nextProbeAt: now + HOUR });
    expect(rests.dueProbes()).toEqual([]);
    now += HOUR;
    expect(rests.dueProbes().map((due) => due.instanceId)).toEqual(["grok"]);
    // Still out: the next probe waits twice as long, and the rest stands.
    expect(rests.probeFailed(entry)).toMatchObject({ probes: 1, nextProbeAt: now + 2 * HOUR });
    expect(rests.historyRecords()[0].probes).toBe(1);
    expect(rests.resting("grok", "erick@example.invalid")).toBeDefined();
    now += 2 * HOUR;
    expect(rests.probeFailed(entry)).toMatchObject({ probes: 2, nextProbeAt: now + 4 * HOUR });
    // Room again: it ends now, and the record says a probe found it.
    now += 4 * HOUR;
    expect(rests.probeSucceeded(entry)).toBe(true);
    expect(rests.resting("grok", "erick@example.invalid")).toBeUndefined();
    expect(rests.historyRecords()[0]).toMatchObject({ endedBy: "probe", known: "probed", endedAt: now, probes: 2 });
    // Hitting the limit again within a day rests it again, with a longer
    // wait before the first probe; the window's end still bounds it.
    now += MINUTE;
    const again = rests.rest("grok", "erick@example.invalid", "usage_limited", { windowMs: 24 * HOUR });
    expect(again).toMatchObject({ count: 2, until: now + 24 * HOUR, nextProbeAt: now + 2 * HOUR });
    // It all survives a restart.
    expect(store().resting("grok", "erick@example.invalid")).toMatchObject({ basis: "computed", nextProbeAt: now + 2 * HOUR });
  });

  it("never probes past a rolling window's end, which then ends the rest by itself", () => {
    const rests = store();
    const entry = rests.rest("grok", undefined, "usage_limited", { windowMs: 3 * HOUR });
    now += HOUR;
    // The next probe would fall on the window's end: none is scheduled.
    expect(rests.probeFailed(entry)).toMatchObject({ probes: 1 });
    expect(rests.resting("grok")?.nextProbeAt).toBeUndefined();
    expect(rests.dueProbes()).toEqual([]);
    now += 2 * HOUR;
    expect(rests.resting("grok")).toBeUndefined();
  });

  it("rests a short rate limit briefly, or until its retry time", () => {
    expect([1, 2, 3, 4, 5].map(rateRestMs)).toEqual([2 * MINUTE, 4 * MINUTE, 8 * MINUTE, 15 * MINUTE, 15 * MINUTE]);
    const rests = store();
    expect(rests.rest("gemini", undefined, "rate_limited")).toMatchObject({ until: now + 2 * MINUTE, basis: "estimated" });
    expect(rests.rest("kimi", undefined, "rate_limited", { resetAt: now + 30_000 })).toMatchObject({ until: now + 30_000, basis: "stated" });
    // A "retry" days out is not a short rate limit's time.
    expect(rests.rest("qwen", undefined, "rate_limited", { resetAt: now + 3 * 24 * HOUR })).toMatchObject({ until: now + 2 * MINUTE });
  });

  it("doubles the probe delay on repeats and failed probes", () => {
    expect([probeDelayMs(1, 0), probeDelayMs(1, 1), probeDelayMs(2, 0), probeDelayMs(2, 2)]).toEqual([HOUR, 2 * HOUR, 2 * HOUR, 8 * HOUR]);
  });
});

describe("EngineProbes", () => {
  let dir: string;
  let now: number;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omb-engine-probe-"));
    now = Date.parse("2026-10-02T02:37:00Z");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("probes only due rolling-window rests, backs off while out, and ends the rest the moment one finds room", async () => {
    const rests = new EngineRestStore(dir, () => now);
    rests.rest("grok", undefined, "usage_limited", { windowMs: 24 * HOUR, model: "grok-4.7" });
    // Stated and estimated rests are never probed.
    rests.rest("claude", undefined, "usage_limited", { resetAt: now + 48 * HOUR });
    rests.rest("codex", undefined, "usage_limited");
    const outcomes: ProbeOutcome[] = ["limited", "unknown", "available"];
    const probed: string[] = [];
    const probes = new EngineProbes({ rests, probe: async (entry) => {
      probed.push(`${entry.instanceId}:${entry.model}`);
      return outcomes.shift()!;
    } });
    await probes.tick();
    expect(probed).toEqual([]);
    now += HOUR;
    await probes.tick();
    expect(probed).toEqual(["grok:grok-4.7"]);
    expect(rests.resting("grok")).toMatchObject({ probes: 1, nextProbeAt: now + 2 * HOUR });
    // Not due yet: nothing is sent.
    now += HOUR;
    await probes.tick();
    expect(probed).toHaveLength(1);
    now += HOUR;
    // An inconclusive probe backs off like a failed one.
    await probes.tick();
    expect(rests.resting("grok")).toMatchObject({ probes: 2, nextProbeAt: now + 4 * HOUR });
    now += 4 * HOUR;
    await probes.tick();
    expect(probed).toEqual(["grok:grok-4.7", "grok:grok-4.7", "grok:grok-4.7"]);
    expect(rests.resting("grok")).toBeUndefined();
    expect(rests.historyRecords().find((record) => record.instanceId === "grok")).toMatchObject({ endedBy: "probe", known: "probed" });
    expect(rests.resting("claude")).toBeDefined();
  });

  it("treats a probe that throws as inconclusive", async () => {
    const rests = new EngineRestStore(dir, () => now);
    rests.rest("grok", undefined, "usage_limited", { windowMs: 24 * HOUR });
    now += HOUR;
    await new EngineProbes({ rests, probe: async () => { throw new Error("spawn failed"); } }).tick();
    expect(rests.resting("grok")).toMatchObject({ probes: 1 });
  });
});

