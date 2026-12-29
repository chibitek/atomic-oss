// Primary Bot: what the free pre-check finds, when Chibi gets a turn, and
// when (and how often) the person hears about it.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  checkInText, dueSweep, inQuietHours, LOOKBACK_MS, MAX_THREAD_ATTEMPTS, normalizeSettings, parseHandled, preCheck, PRIMARY_BOT_FILE,
  PrimaryBotStore, PrimaryBotSweeper, PRIMARY_BOT_TRIGGER, routesAsSweep, settingsPatchError, STALE_DELEGATION_MS, SWEEP_TURN_MAX_ITEMS, sweepPrompt, WAKE_GAP_MS,
  type PreCheckInput, type SweepThread, type SweepTurnResult,
} from "./primary-bot.ts";
import { DEFAULT_PRIMARY_BOT_SETTINGS } from "../shared/primary-bot.ts";

const MINUTE = 60_000;
const NOW = Date.parse("2026-10-01T15:00:00");

const bots = [
  { id: "chibi", name: "Chibi" },
  { id: "ada", name: "Ada" },
  { id: "ben", name: "Ben" },
  { id: "ghost", name: "Ghost", hidden: true },
];

const thread = (botId: string, threadId: string, extra: Partial<SweepThread> = {}): SweepThread => ({
  botId, threadId, title: `${threadId} title`, running: false, waitingOnPerson: false, unread: false, updatedAt: NOW - 5 * MINUTE, ...extra,
});

const input = (extra: Partial<PreCheckInput> = {}): PreCheckInput => ({
  now: NOW,
  chibiId: "chibi",
  bots,
  threads: [],
  failures: [],
  delegations: [],
  routineRuns: [],
  routineSkips: [],
  waitingMinutes: 30,
  reachable: (botId) => botId !== "ben",
  ...extra,
});

describe("routesAsSweep", () => {
  it("routes the sweep's own turns and its continuations as the sweep", () => {
    expect(routesAsSweep(true, PRIMARY_BOT_TRIGGER)).toBe(true);
    expect(routesAsSweep(true, undefined)).toBe(true);
    expect(routesAsSweep(true, { kind: "bot" })).toBe(true);
  });

  it("runs a person's message on the sweep thread on the engine they chose (Chibi Bad Request, 2026-10-14)", () => {
    expect(routesAsSweep(true, { kind: "owner" })).toBe(false);
    expect(routesAsSweep(true, { kind: "user" })).toBe(false);
  });

  it("never routes another thread as the sweep", () => {
    expect(routesAsSweep(false, PRIMARY_BOT_TRIGGER)).toBe(false);
    expect(routesAsSweep(false, undefined)).toBe(false);
  });
});

describe("preCheck", () => {
  it("shares exact review state with the queue while allowing a newer report", () => {
    const report = thread("ada", "review", { unread: true, lastRole: "bot", updatedAt: NOW - 60 * MINUTE, readyResult: { id: "first", at: NOW - 60 * MINUTE }, reviewedResultId: "first" });
    expect(preCheck(input({ threads: [report] }))).toEqual([]);
    expect(preCheck(input({ threads: [{ ...report, readyResult: { id: "next", at: NOW - 60 * MINUTE } }] }))[0]).toMatchObject({ kind: "unread-report", resultId: "next" });
  });
  it("finds nothing in an empty or healthy workspace", () => {
    expect(preCheck(input())).toEqual([]);
    expect(preCheck(input({ threads: [thread("ada", "t1"), thread("ada", "t2", { running: true })] }))).toEqual([]);
  });

  it("finds a thread waiting on the person only once it has waited long enough, and never makes it Chibi's", () => {
    const card = { messageId: "m1", at: NOW - 45 * MINUTE, kind: "approval" as const, summary: "git push origin main" };
    const waiting = thread("ada", "t1", { waitingOnPerson: true, pendingCard: card });
    const [finding] = preCheck(input({ threads: [waiting] }));
    expect(finding).toMatchObject({ kind: "waiting-on-person", botId: "ada", threadId: "t1", actionable: false, fingerprint: "waiting:t1:m1" });
    expect(finding!.detail).toBe("Approve: git push origin main");
    expect(preCheck(input({ threads: [{ ...waiting, pendingCard: { ...card, at: NOW - 10 * MINUTE } }] }))).toEqual([]);
    // archived, closed, or on a hidden bot: not the person's problem any more
    expect(preCheck(input({ threads: [{ ...waiting, archived: true }] }))).toEqual([]);
    expect(preCheck(input({ threads: [{ ...waiting, closed: true }] }))).toEqual([]);
    expect(preCheck(input({ threads: [{ ...waiting, botId: "ghost" }] }))).toEqual([]);
  });

  it("says what broke in words, never a bare stop code (Windows check-ins, 2026-10-14)", () => {
    const at = NOW - 20 * MINUTE;
    const detail = (code: string) =>
      preCheck(input({ threads: [thread("chibi", "t1")], failures: [{ botId: "chibi", threadId: "t1", kind: "failed", detail: code, at }] }))[0]!.detail;
    expect(detail("spawn_error")).toBe('failed: "the engine could not be started on this computer"');
    expect(detail("stop_sequence")).not.toContain("stop_sequence");
    expect(detail("credential_refresh_conflict")).toMatch(/another Claude process was renewing it/);
    // an engine's own sentence is kept as it was said
    expect(detail("`claude` isn't installed, or isn't on this app's PATH")).toBe('failed: "`claude` isn\'t installed, or isn\'t on this app\'s PATH"');
  });

  it("finds a broken run, actionable when Chibi can reach the bot, until it runs again", () => {
    const failure = { botId: "ada", threadId: "t1", kind: "failed" as const, detail: "exit_before_result", at: NOW - 20 * MINUTE };
    const [finding] = preCheck(input({ threads: [thread("ada", "t1")], failures: [failure] }));
    // a stop code noted by an older build still reads as words
    expect(finding).toMatchObject({ kind: "failed-run", actionable: true, detail: 'failed: "the engine closed before it finished"', fingerprint: `failed:t1:${failure.at}` });
    // a stall reads as one; Ben is on a team Chibi cannot reach; Chibi's own thread is the person's
    expect(preCheck(input({ threads: [thread("ada", "t1")], failures: [{ ...failure, kind: "stalled" }] }))[0]!.detail).toMatch(/^stopped responding/);
    expect(preCheck(input({ threads: [thread("ben", "t1")], failures: [{ ...failure, botId: "ben" }] }))[0]!.actionable).toBe(false);
    expect(preCheck(input({ threads: [thread("chibi", "t1")], failures: [{ ...failure, botId: "chibi" }] }))[0]!.actionable).toBe(false);
    // running again, or older than a day: nothing to do
    expect(preCheck(input({ threads: [thread("ada", "t1", { running: true })], failures: [failure] }))).toEqual([]);
    expect(preCheck(input({ threads: [thread("ada", "t1")], failures: [{ ...failure, at: NOW - LOOKBACK_MS - 1 }] }))).toEqual([]);
    // only the newest failure of a thread counts
    const newer = { ...failure, at: NOW - MINUTE, detail: "later" };
    expect(preCheck(input({ threads: [thread("ada", "t1")], failures: [failure, newer] }))).toHaveLength(1);
  });

  it("finds a handoff that never started after an hour", () => {
    const delegation = { id: "d1", sourceBotId: "chibi", toBotId: "ada", queuedAt: NOW - STALE_DELEGATION_MS - MINUTE, reason: "Draft the memo" };
    const [finding] = preCheck(input({ delegations: [delegation] }));
    expect(finding).toMatchObject({ kind: "stale-delegation", botId: "ada", title: "Draft the memo", actionable: true, fingerprint: "delegation:d1" });
    expect(preCheck(input({ delegations: [{ ...delegation, queuedAt: NOW - 10 * MINUTE }] }))).toEqual([]);
  });

  it("finds a failed or missed routine run nobody has seen, and skipped runs as a note for the person", () => {
    const run = { id: "r1", routineId: "rt", routineName: "Nightly report", botId: "ada", threadId: "rt1", status: "failed" as const,
      finishedAt: NOW - 10 * MINUTE, error: "exit_before_result", seen: false };
    const [failed] = preCheck(input({ threads: [thread("ada", "rt1")], routineRuns: [run] }));
    expect(failed).toMatchObject({ kind: "routine-failed", title: "Nightly report", actionable: true, fingerprint: "routine:r1" });
    expect(preCheck(input({ threads: [thread("ada", "rt1")], routineRuns: [{ ...run, seen: true }] }))).toEqual([]);
    expect(preCheck(input({ routineRuns: [{ ...run, status: "missed", threadId: undefined }] }))[0]).toMatchObject({ detail: 'missed its run: "exit_before_result"', actionable: false });
    const [skipped] = preCheck(input({ routineSkips: [{ routineId: "rt", routineName: "Nightly report", botId: "ada", skippedRuns: 2, lastSkippedAt: NOW - MINUTE }] }));
    expect(skipped).toMatchObject({ kind: "routine-skipped", actionable: false, detail: "skipped 2 runs while an earlier run was still going" });
  });

  it("finds unread reports a bot finished a while ago, but not Chibi's own threads", () => {
    const report = thread("ada", "t1", { unread: true, lastRole: "bot", updatedAt: NOW - 40 * MINUTE });
    expect(preCheck(input({ threads: [report] }))[0]).toMatchObject({ kind: "unread-report", actionable: false });
    expect(preCheck(input({ threads: [{ ...report, lastRole: "user" }] }))).toEqual([]);
    expect(preCheck(input({ threads: [{ ...report, updatedAt: NOW - 5 * MINUTE }] }))).toEqual([]);
    expect(preCheck(input({ threads: [{ ...report, botId: "chibi" }] }))).toEqual([]);
  });
});

describe("words", () => {
  it("gives Chibi a compact, labelled list with the ids it needs and the rules", () => {
    const failure = preCheck(input({ threads: [thread("ada", "t1")], failures: [{ botId: "ada", threadId: "t1", kind: "failed", detail: "boom", at: NOW }] }))[0]!;
    const prompt = sweepPrompt([{ label: "F1", finding: failure }]);
    expect(prompt).toContain("[Primary Bot sweep from Atomic, not from the person.");
    expect(prompt).toContain('F1. Ada\'s thread "t1 title" failed: "boom" (bot_id "ada", thread_id "t1").');
    expect(prompt).toContain("retry_thread");
    // A sweep turn is a bounded coordination turn: delegate_bot is not in its
    // catalog and the harness refuses it, so the prompt names coordinate_bots.
    expect(prompt).toContain("coordinate_bots");
    expect(prompt).not.toMatch(/Use delegate_bot/);
    expect(prompt).toContain("Never answer an approval or a question for the person");
    expect(prompt).not.toMatch(/—/);
  });

  it("reads which items Chibi handled from its last Handled line", () => {
    expect([...parseHandled("Done.\nHandled: F1, F3")]).toEqual(["F1", "F3"]);
    expect([...parseHandled("Handled: F2\nmore\n**Handled:** none")]).toEqual([]);
    expect([...parseHandled("I retried F1.")]).toEqual([]);
  });

  it("writes plain outcomes without raw errors or markdown links", () => {
    const findings = preCheck(input({
      threads: [
        thread("ada", "t1", { waitingOnPerson: true, pendingCard: { messageId: "m1", at: NOW - 45 * MINUTE, kind: "question", summary: "Which account?" } }),
        thread("ada", "rt1"),
      ],
      routineRuns: [{ id: "r1", routineId: "rt", routineName: "Nightly report", botId: "ada", threadId: "rt1", status: "failed", finishedAt: NOW - MINUTE, error: "boom", seen: false }],
    }));
    const text = checkInText(findings, NOW);
    expect(text).toBe([
      "2 things need you",
      "t1 title needs your decision; open it to answer or approve.",
      "Nightly report did not finish; open it to review what is needed.",
    ].join("\n\n"));
    expect(text).not.toContain("boom");
    expect(text).not.toContain("chibi://");
    expect(text).not.toMatch(/—/);
  });
});

describe("schedule and quiet hours", () => {
  it("keeps quiet hours across midnight, and not when off", () => {
    const settings = { quietHours: { enabled: true, start: 22 * 60, end: 7 * 60 } };
    expect(inQuietHours(settings, new Date(2026, 9, 1, 23, 30))).toBe(true);
    expect(inQuietHours(settings, new Date(2026, 9, 1, 6, 59))).toBe(true);
    expect(inQuietHours(settings, new Date(2026, 9, 1, 7, 0))).toBe(false);
    expect(inQuietHours(settings, new Date(2026, 9, 1, 12, 0))).toBe(false);
    expect(inQuietHours({ quietHours: { enabled: true, start: 9 * 60, end: 17 * 60 } }, new Date(2026, 9, 1, 12, 0))).toBe(true);
    expect(inQuietHours({ quietHours: { ...settings.quietHours, enabled: false } }, new Date(2026, 9, 1, 23, 30))).toBe(false);
  });

  it("sweeps on the interval, after a wake, and never when the interval is off", () => {
    expect(dueSweep({ now: NOW, lastTickAt: NOW - MINUTE, lastSweepAt: NOW - 31 * MINUTE, intervalMinutes: 30 })).toBe("schedule");
    expect(dueSweep({ now: NOW, lastTickAt: NOW - MINUTE, lastSweepAt: NOW - 10 * MINUTE, intervalMinutes: 30 })).toBeNull();
    expect(dueSweep({ now: NOW, lastTickAt: NOW - WAKE_GAP_MS, lastSweepAt: NOW - 10 * MINUTE, intervalMinutes: 30 })).toBe("wake");
    expect(dueSweep({ now: NOW, lastTickAt: NOW - WAKE_GAP_MS, lastSweepAt: undefined, intervalMinutes: 0 })).toBeNull();
  });

  it("checks every settings edit and fills stored settings from the defaults", () => {
    expect(settingsPatchError({ intervalMinutes: 45 })).toMatch(/15, 30, 60, 120 or 0/);
    expect(settingsPatchError({ quietHours: { start: 1440 } })).toMatch(/0 to 1439/);
    expect(settingsPatchError({ surprise: true })).toBe("unknown setting: surprise");
    expect(settingsPatchError({ enabled: false, intervalMinutes: 0, quietHours: { enabled: false } })).toBeUndefined();
    expect(normalizeSettings({ intervalMinutes: 45, quietHours: { start: 60 } })).toEqual({ ...DEFAULT_PRIMARY_BOT_SETTINGS, quietHours: { ...DEFAULT_PRIMARY_BOT_SETTINGS.quietHours, start: 60 } });
  });
});

describe("PrimaryBotSweeper", () => {
  let dir: string;
  let now: number;
  let state: Omit<PreCheckInput, "now" | "waitingMinutes">;
  let checkIns: string[];
  let turns: string[];
  let reply: string;
  let afterTurn: (() => void) | undefined;
  const ledger = vi.fn();

  const sweeper = (store = new PrimaryBotStore(dir)) => new PrimaryBotSweeper({
    store,
    now: () => now,
    snapshot: () => state,
    runTurn: async (prompt): Promise<SweepTurnResult> => {
      turns.push(prompt);
      afterTurn?.();
      return { ran: true, reply, costUsd: 0.004 };
    },
    postCheckIn: (text) => {
      checkIns.push(text);
      return true;
    },
    ledger,
  });

  const stuck = () => ({
    threads: [
      thread("ada", "t1", { waitingOnPerson: true, pendingCard: { messageId: "m1", at: now - 45 * MINUTE, kind: "approval" as const, summary: "git push" } }),
      thread("ada", "rt1"),
    ],
    routineRuns: [{ id: "r1", routineId: "rt", routineName: "Nightly report", botId: "ada", threadId: "rt1", status: "failed" as const, finishedAt: now - MINUTE, seen: false }],
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omb-primary-bot-"));
    now = NOW;
    state = { ...input(), now: undefined, waitingMinutes: undefined } as unknown as Omit<PreCheckInput, "now" | "waitingMinutes">;
    checkIns = [];
    turns = [];
    reply = "Handled: none";
    afterTurn = undefined;
    ledger.mockReset();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("costs nothing when there is nothing to do: no turn, no check-in, a free ledger row", async () => {
    const record = await sweeper().sweep("schedule");
    expect(turns).toEqual([]);
    expect(checkIns).toEqual([]);
    expect(record).toMatchObject({ findings: 0, turn: false, checkIn: false, costUsd: 0, reason: "schedule" });
    expect(ledger).toHaveBeenCalledTimes(1);
  });

  it("gives Chibi one turn for what it can act on, then checks in once about what is left, and not again", async () => {
    state = { ...state, ...stuck() };
    const primary = sweeper();
    const first = await primary.sweep("schedule");
    expect(turns).toHaveLength(1);
    // only the actionable routine reached Chibi; the approval is the person's
    expect(turns[0]).toContain('F1. Ada\'s routine "Nightly report" failed');
    expect(turns[0]).not.toContain("git push");
    expect(checkIns).toHaveLength(1);
    expect(checkIns[0]).toContain("needs your decision");
    expect(checkIns[0]).not.toContain("Nightly report");
    expect(first).toMatchObject({ findings: 2, turn: true, checkIn: true, handled: 0, costUsd: 0.004 });

    now += 30 * MINUTE;
    const second = await primary.sweep("schedule");
    expect(turns).toHaveLength(1);
    expect(checkIns).toHaveLength(1);
    expect(second).toMatchObject({ findings: 2, turn: false, checkIn: false, costUsd: 0 });
    // the state survives a restart
    const reloaded = await sweeper(new PrimaryBotStore(dir)).sweep("start");
    expect(reloaded).toMatchObject({ turn: false, checkIn: false });
    expect(JSON.parse(readFileSync(join(dir, PRIMARY_BOT_FILE), "utf8")).history).toHaveLength(3);
  });

  it("leaves out of the check-in what Chibi handled, by its own word or by retrying the thread", async () => {
    state = { ...state, ...stuck() };
    reply = "Retried it.\nHandled: F1";
    await sweeper().sweep("manual");
    expect(checkIns[0]).toContain("needs your decision");
    expect(checkIns[0]).not.toContain("Routines");

    rmSync(join(dir, PRIMARY_BOT_FILE));
    checkIns = [];
    reply = "Handled: none";
    const primary = sweeper();
    afterTurn = () => primary.noteRetried("rt1");
    const record = await primary.sweep("manual");
    expect(record).toMatchObject({ handled: 1 });
    expect(checkIns[0]).not.toContain("Routines");
  });

  it("checks in again only when an item changes", async () => {
    state = { ...state, ...stuck() };
    const primary = sweeper();
    await primary.sweep("schedule");
    // a new card in the same thread is a new item
    state = { ...state, threads: [thread("ada", "t1", { waitingOnPerson: true, pendingCard: { messageId: "m2", at: now - 40 * MINUTE, kind: "approval", summary: "rm" } }), thread("ada", "rt1")] };
    now += 30 * MINUTE;
    await primary.sweep("schedule");
    expect(checkIns).toHaveLength(2);
    expect(checkIns[1]).toContain("needs your decision");
    expect(checkIns[1]).not.toContain("Routines");
  });

  it("holds the check-in during quiet hours, still lets Chibi unblock, and sends it after", async () => {
    const store = new PrimaryBotStore(dir);
    const hour = new Date(now).getHours();
    store.updateSettings({ quietHours: { enabled: true, start: ((hour + 23) % 24) * 60, end: ((hour + 1) % 24) * 60 } });
    state = { ...state, ...stuck() };
    const primary = sweeper(store);
    const quiet = await primary.sweep("schedule");
    expect(quiet).toMatchObject({ turn: true, checkIn: false, quiet: true });
    expect(checkIns).toEqual([]);
    now += 2 * 60 * MINUTE;
    state = { ...state, ...stuck() };
    const later = await primary.sweep("schedule");
    expect(later).toMatchObject({ turn: false, checkIn: true });
    expect(checkIns).toHaveLength(1);
  });

  it("does nothing at all when off", async () => {
    const store = new PrimaryBotStore(dir);
    store.updateSettings({ enabled: false });
    state = { ...state, ...stuck() };
    expect(await sweeper(store).sweep("manual")).toBeNull();
    expect(turns).toEqual([]);
    expect(checkIns).toEqual([]);
    expect(ledger).not.toHaveBeenCalled();
    expect(store.history()).toEqual([]);
  });

  it("does not spend when no engine is free, and tries again next time", async () => {
    state = { ...state, ...stuck() };
    const store = new PrimaryBotStore(dir);
    const runTurn = vi.fn(async (): Promise<SweepTurnResult> => ({ ran: false, skipped: "no free engine" }));
    const primary = new PrimaryBotSweeper({ store, now: () => now, snapshot: () => state, runTurn, postCheckIn: (text) => (checkIns.push(text), true) });
    expect(await primary.sweep("schedule")).toMatchObject({ turn: false, turnSkipped: "no free engine", costUsd: 0, checkIn: true });
    now += 30 * MINUTE;
    await primary.sweep("schedule");
    expect(runTurn).toHaveBeenCalledTimes(2);
  });

  it("hands Chibi a bounded batch on a big workspace and keeps the rest for the next sweep, not the person", async () => {
    const count = SWEEP_TURN_MAX_ITEMS + 3;
    const ids = Array.from({ length: count }, (_, i) => `b${i}`);
    state = {
      ...state,
      bots: [...bots, ...ids.map((id) => ({ id, name: id.toUpperCase() }))],
      reachable: () => true,
      threads: ids.map((id) => thread(id, `t-${id}`)),
      routineRuns: ids.map((id, i) => ({ id: `r-${id}`, routineId: "rt", routineName: `Job ${i}`, botId: id, threadId: `t-${id}`, status: "failed" as const, finishedAt: now - (count - i) * MINUTE, seen: false })),
    };
    const primary = sweeper();
    await primary.sweep("schedule");
    expect(turns[0]).toContain(`F${SWEEP_TURN_MAX_ITEMS}.`);
    expect(turns[0]).not.toContain(`F${SWEEP_TURN_MAX_ITEMS + 1}.`);
    expect(checkIns.join("\n")).not.toContain(`Job ${count - 1}`);
    now += 30 * MINUTE;
    await primary.sweep("schedule");
    expect(turns).toHaveLength(2);
    expect(turns[1]).toContain(`Job ${count - 1}`);
    expect(turns[1]).not.toContain("Job 0\"");
  });

  it("gives Chibi at most two turns a day about one thread", async () => {
    const failure = (at: number) => ({ botId: "ada", threadId: "t1", kind: "failed" as const, detail: "boom", at });
    const primary = sweeper();
    for (let attempt = 0; attempt < MAX_THREAD_ATTEMPTS + 1; attempt++) {
      state = { ...state, threads: [thread("ada", "t1")], failures: [failure(now - MINUTE)] };
      await primary.sweep("schedule");
      now += 30 * MINUTE;
    }
    expect(turns).toHaveLength(MAX_THREAD_ATTEMPTS);
  });

  it("escalates only after two actual failed retries, survives restart, and never repeats the episode", async () => {
    let store = new PrimaryBotStore(dir);
    state = { ...state, threads: [thread("ada", "t1", { title: "Daily inbox check" })] };
    const fail = () => {
      store.noteFailure({ botId: "ada", threadId: "t1", kind: "failed", detail: "session/new: raw_error", at: ++now });
      state = { ...state, failures: store.failures() };
    };
    fail();
    const primary = sweeper(store);
    afterTurn = () => primary.noteRetried("t1");
    await primary.sweep("manual");
    expect(checkIns).toEqual([]);
    fail();
    await primary.sweep("manual");
    expect(checkIns).toEqual([]);
    fail();
    afterTurn = undefined;
    store = new PrimaryBotStore(dir);
    await sweeper(store).sweep("manual");
    expect(checkIns).toHaveLength(1);
    expect(checkIns[0]).toContain("Daily inbox check did not finish");
    expect(checkIns[0]).not.toMatch(/session|raw_error|\]\(/);
    fail();
    store = new PrimaryBotStore(dir);
    await sweeper(store).sweep("manual");
    expect(checkIns).toHaveLength(1);
  });

  it("retries fast failures that settle inside the sweep and counts no mere inspection as a retry", async () => {
    const store = new PrimaryBotStore(dir);
    state = { ...state, threads: [thread("ada", "t1")] };
    const fail = () => {
      store.noteFailure({ botId: "ada", threadId: "t1", kind: "could-not-start", detail: "session/new", at: ++now });
      state = { ...state, failures: store.failures() };
    };
    fail();
    const primary = sweeper(store);
    afterTurn = () => { primary.noteRetried("t1"); fail(); };
    await primary.sweep("manual");
    expect(checkIns).toEqual([]);
    await primary.sweep("manual");
    expect(checkIns).toEqual([]);
    afterTurn = undefined;
    await primary.sweep("manual");
    expect(turns).toHaveLength(2);
    expect(checkIns).toHaveLength(1);
    store.clearFailure("t1");
    expect(store.failedRetries("t1")).toBe(0);
  });

  it("counts failed retry outcomes once, not retry requests or duplicate callbacks", () => {
    const store = new PrimaryBotStore(dir);
    const failure = { botId: "ada", threadId: "t1", kind: "failed" as const, detail: "session/new", at: now };
    store.noteRetry("t1");
    store.noteRetry("t1");
    expect(store.failedRetries("t1")).toBe(0);
    store.noteFailure(failure);
    store.noteFailure(failure);
    expect(store.failedRetries("t1")).toBe(1);
    store.noteRetry("t1");
    expect(store.failedRetries("t1")).toBe(0);
    store.noteFailure(failure);
    expect(store.failedRetries("t1")).toBe(2);
    store.clearFailure("t1");
    expect(store.failedRetries("t1")).toBe(0);
  });

  it("keeps Chibi and internal maintenance failures out even after two failed retries", async () => {
    const store = new PrimaryBotStore(dir);
    state = { ...state, threads: [thread("chibi", "t0"), thread("ada", "t1", { title: "Team incidents" }), thread("ada", "t2", { title: "Primary Bot sweeps" })] };
    for (const item of state.threads) {
      for (let i = 0; i < 2; i++) {
        store.noteRetry(item.threadId);
        store.noteFailure({ botId: item.botId, threadId: item.threadId, kind: "stalled", detail: "no activity for 20 minutes", at: now - 1 });
      }
    }
    state = { ...state, failures: store.failures() };
    await sweeper(store).sweep("manual");
    expect(checkIns).toEqual([]);
  });

  it("preserves delivery identity for a failure saved by an older build", () => {
    const failure = { botId: "ada", threadId: "t1", kind: "failed" as const, detail: "old error", at: now };
    const fingerprint = `failed:t1:${now}`;
    writeFileSync(join(dir, PRIMARY_BOT_FILE), JSON.stringify({ version: 1, failures: [failure], checkedIn: { [fingerprint]: now } }));
    const store = new PrimaryBotStore(dir);
    store.noteFailure({ ...failure, at: now + MINUTE });
    const [finding] = preCheck(input({ threads: [thread("ada", "t1")], failures: store.failures() }));
    expect(finding!.fingerprint).toBe(fingerprint);
    expect(store.checkedIn(finding!.fingerprint)).toBe(true);
  });

  it("keeps delivery receipts across a missing snapshot", async () => {
    state = { ...state, ...stuck() };
    const primary = sweeper();
    await primary.sweep("manual");
    const original = state;
    state = { ...state, threads: [], routineRuns: [] };
    await primary.sweep("manual");
    state = original;
    await primary.sweep("manual");
    expect(checkIns).toHaveLength(1);
  });

  it("joins a sweep already running instead of starting a second", async () => {
    state = { ...state, ...stuck() };
    let release!: () => void;
    const store = new PrimaryBotStore(dir);
    const runTurn = vi.fn(() => new Promise<SweepTurnResult>((resolve) => { release = () => resolve({ ran: true, reply: "" }); }));
    const primary = new PrimaryBotSweeper({ store, now: () => now, snapshot: () => state, runTurn, postCheckIn: () => true });
    const first = primary.sweep("manual");
    const second = primary.sweep("schedule");
    expect(primary.isRunning()).toBe(true);
    await vi.waitFor(() => expect(runTurn).toHaveBeenCalled());
    release();
    expect(await first).toBe(await second);
    expect(runTurn).toHaveBeenCalledTimes(1);
  });
});
