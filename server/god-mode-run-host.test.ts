// What a running GOD MODE run does with a card that would wait for the
// person: approvals go ahead and are logged, questions are answered, hard
// limits are refused to the bot. Without a run nothing changes.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { autoVerdict, approvalHeldNote } from "./auto-approve.ts";
import { finalizeNewTurnPlacement, paidKeysApproved } from "./connection-cap-failover.ts";
import { godModeRunOn, godModeRunOutPolicy, godModeRunOverrides, handleGodModeRunRequest, type GodModeRunRequest } from "./god-mode-run-host.ts";
import { PersonalGoals } from "./personal-goals.ts";

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(run = true) {
  const dir = mkdtempSync(join(tmpdir(), "atomic-god-mode-host-")); dirs.push(dir);
  const goals = new PersonalGoals(join(dir, "goals.json"));
  if (run) goals.start("bot", "thread", { objective: "Ship", criteria: [], maxTurns: 1000, godModeMs: 60 * 60_000 });
  const answers: Array<{ behavior: string; message?: string }> = [];
  const notes: string[] = [];
  const request = (overrides: Partial<GodModeRunRequest>): GodModeRunRequest => ({
    goals, dataDir: dir, threadId: "thread", requestId: "req-1", permission: true, tool: "Bash", summary: "pnpm test",
    verdict: null, bot: { id: "bot", name: "Bot" },
    adapter: { respondToRequest: async (_thread, _id, decision) => { answers.push(decision); return "answered"; } },
    note: (text) => notes.push(text),
    ...overrides,
  });
  return { goals, answers, notes, request };
}

describe("GOD MODE run requests", () => {
  it("lets an approval go ahead and logs it for review", () => {
    const { goals, answers, request } = fixture();
    const verdict = autoVerdict("ask", "Bash", { godMode: true, godModeLimits: { summary: "pnpm test" } });
    expect(handleGodModeRunRequest(request({ verdict }))).toBe(false);
    expect(answers).toEqual([]);
    expect(goals.get("thread")?.godMode?.log.at(-1)).toMatchObject({ stop: "tool-permission", action: "approved" });
  });

  it("answers a question instead of waiting for the person", async () => {
    const { goals, answers, notes, request } = fixture();
    expect(handleGodModeRunRequest(request({ permission: false, tool: "AskUserQuestion", summary: "Which branch?" }))).toBe(true);
    await vi.waitFor(() => expect(notes).toHaveLength(1));
    expect(answers[0]).toMatchObject({ behavior: "answer", message: expect.stringContaining("will not answer") });
    expect(goals.get("thread")?.godMode?.log.at(-1)).toMatchObject({ stop: "question", action: "answered" });
  });

  it("refuses a hard-limit action to the bot, which keeps working", async () => {
    const { goals, answers, notes, request } = fixture();
    const verdict = autoVerdict("ask", "Bash", { godMode: true, godModeLimits: { summary: "git push --force origin main" } });
    expect(verdict).toMatchObject({ approve: null, source: "god-mode-limit", limit: "force-push" });
    expect(handleGodModeRunRequest(request({ verdict, summary: "git push --force origin main" }))).toBe(true);
    await vi.waitFor(() => expect(notes).toHaveLength(1));
    expect(answers[0]).toMatchObject({ behavior: "deny", message: expect.stringContaining("never force pushes") });
    expect(notes[0]).toContain("GOD MODE refused");
    expect(goals.get("thread")?.godMode?.log.at(-1)).toMatchObject({ action: "blocked" });
  });

  it("changes nothing without a run", () => {
    const { answers, request } = fixture(false);
    expect(handleGodModeRunRequest(request({ permission: false, tool: "AskUserQuestion" }))).toBe(false);
    expect(answers).toEqual([]);
  });

  it("changes nothing once the run's time is up", () => {
    vi.useFakeTimers({ now: 0 });
    const { goals, request } = fixture();
    vi.setSystemTime(61 * 60_000);
    expect(godModeRunOn(goals, "thread")).toBe(false);
    expect(handleGodModeRunRequest(request({ permission: false, tool: "AskUserQuestion" }))).toBe(false);
  });

  it("overrides a provider lock only on a run's conversation, logging once a minute", () => {
    const { goals } = fixture();
    expect(godModeRunOverrides(goals, "other", "provider-restriction", "x")).toBe(false);
    expect(godModeRunOverrides(goals, "thread", "provider-restriction", "left the provider")).toBe(true);
    expect(godModeRunOverrides(goals, "thread", "provider-restriction", "left the provider")).toBe(true);
    expect(goals.get("thread")?.godMode?.log.filter((entry) => entry.stop === "provider-restriction")).toHaveLength(1);
  });
});

describe("GOD MODE hard limits on approvals", () => {
  it("holds a hard-limit card under workspace GOD MODE with its reason", () => {
    const verdict = autoVerdict("ask", "Bash", { godMode: true, godModeLimits: { summary: "vercel --prod" } });
    expect(verdict).toMatchObject({ approve: null, source: "god-mode-limit", limit: "production-deploy" });
    expect(approvalHeldNote({ source: verdict.source, permission: true })).toBe("approval.held.godModeLimit");
  });

  it("applies to a Full bot that GOD MODE covers", () => {
    expect(autoVerdict("full", "Bash", { godModeLimits: { summary: "brew services start postgresql" } })).toMatchObject({ source: "god-mode-limit", limit: "local-postgres" });
  });

  it("still approves ordinary work", () => {
    expect(autoVerdict("ask", "Bash", { godMode: true, godModeLimits: { summary: "pnpm test" } })).toMatchObject({ source: "god-mode", approve: expect.any(String) });
  });

  it("leaves Full alone where GOD MODE does not cover the bot", () => {
    expect(autoVerdict("full", "Bash", {})).toMatchObject({ source: "full-access" });
  });
});

describe("GOD MODE run and pay-per-use", () => {
  const placement = (policy: ReturnType<typeof godModeRunOutPolicy>, pausedUntil?: number) => () => finalizeNewTurnPlacement({
    policy, paidApproved: false, choice: { band: "key" as const, selection: { instanceId: "key", model: "m" } }, skipped: [],
    pausedUntil, currentLabel: "A subscription", formatTime: String, persist: false, announceWaiting: () => {}, book: () => {}, pausedLine: () => "paused",
  });

  it("asks before a paid key without a run", () => {
    const { goals } = fixture(false);
    expect(placement(godModeRunOutPolicy(goals, "thread", undefined))).toThrow(expect.objectContaining({ code: "pay_per_use_ask" }));
  });

  it("keeps going on a paid key during a run", () => {
    const { goals } = fixture();
    expect(godModeRunOutPolicy(goals, "thread", undefined)).toBe("keep-going");
    expect(placement(godModeRunOutPolicy(goals, "thread", undefined))()).toEqual({ selection: { instanceId: "key", model: "m" }, persist: false });
    expect(paidKeysApproved({ policy: godModeRunOutPolicy(goals, "thread", undefined), paidApproved: false })).toBe(true);
  });

  it("still honors a pause the person chose", () => {
    const { goals } = fixture();
    expect(paidKeysApproved({ policy: godModeRunOutPolicy(goals, "thread", undefined), paidApproved: false, pausedUntil: Date.now() + 1000 })).toBe(false);
  });
});
