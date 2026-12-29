import { setCollaborationReader } from "./peer-roster.ts";
// Who hears about a broken run, how often, and in what words.
import { beforeEach, afterEach, describe, expect, it } from "vitest";

import { chiefForBot, INCIDENT_HARD_LIMIT, INCIDENT_RETRY_LIMIT, IncidentLedger, incidentChip, incidentText, runWentOn, silentFallback, type Incident, type IncidentKind } from "./incidents.ts";

const bots = [
  { id: "clive", name: "Clive", section: "Ops", chiefOfStaff: true },
  { id: "ada", name: "Ada", section: "Ops" },
  { id: "ben", name: "Ben", section: "Research" },
  { id: "rita", name: "Rita", section: "Research", chiefOfStaff: true, hidden: true },
  { id: "maya", name: "Maya", section: "Sales", chiefOfStaff: true, managedSections: ["Research"] },
  { id: "solo", name: "Solo", section: "Alone" },
];

describe("chiefForBot", () => {
  beforeEach(() => setCollaborationReader(() => true));
  afterEach(() => setCollaborationReader(() => false));
  it("picks the Chief of the bot's own section first, then a Chief allowed to coordinate it", () => {
    expect(chiefForBot(bots, bots[1]!)?.id).toBe("clive");
    // Research's own Chief is hidden; Maya may coordinate Research
    expect(chiefForBot(bots, bots[2]!)?.id).toBe("maya");
  });
  it("gives a Chief no Chief, and a section with none goes to the person", () => {
    expect(chiefForBot(bots, bots[0]!)).toBeNull();
    expect(chiefForBot(bots, bots[4]!)).toBeNull();
    expect(chiefForBot(bots, bots[5]!)).toBeNull();
  });
});

describe("chiefForBot with Chibi", () => {
  const chibi = { id: "chibi", name: "Chibi", builtin: "chibi", section: "HQ", chiefOfStaff: true };
  const team = [...bots, chibi];
  it("files Chibi's connector incidents in its own Team incidents, without exposing Private Bot failures", () => {
    expect(chiefForBot(team, chibi, "mcp-unavailable")).toBe(chibi);
    expect(chiefForBot(team, chibi, "failed")).toBeNull();
    expect(chiefForBot(team, { ...chibi, personal: true }, "mcp-unavailable")).toBeNull();
  });
  it("routes every company bot and team Chief through Chibi by default", () => {
    expect(chiefForBot(team, bots[5]!)?.id).toBe("chibi");
    expect(chiefForBot(team, bots[1]!)?.id).toBe("chibi");
    expect(chiefForBot(team, bots[2]!)?.id).toBe("chibi");
    expect(chiefForBot(team, bots[4]!)?.id).toBe("chibi");
  });
  it("never routes a Private Bot's or a hidden-from-the-person bot's incident to Chibi", () => {
    expect(chiefForBot(team, { id: "mine", name: "Mine", personal: true })).toBeNull();
    expect(chiefForBot(team, { id: "hr", name: "Payroll", section: "HR", visibility: { people: ["hr@example.test"] } })).toBeNull();
  });
});

describe("IncidentLedger", () => {
  it("lets the Chief retry twice, then says so, then goes quiet on a crash loop", () => {
    let now = 1_000_000;
    const ledger = new IncidentLedger({ now: () => now });
    const seen = Array.from({ length: INCIDENT_HARD_LIMIT + 1 }, () => ledger.note("t1"));
    expect(seen.map((entry) => entry.count)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(seen.map((entry) => entry.mayRetry)).toEqual([true, true, false, false, false, false]);
    expect(seen.map((entry) => entry.muted)).toEqual([false, false, false, false, false, true]);
    expect(INCIDENT_RETRY_LIMIT).toBe(2);
    // another thread is its own count; an hour later the first is fresh again
    expect(ledger.note("t2")).toEqual({ count: 1, mayRetry: true, muted: false });
    now += 61 * 60_000;
    expect(ledger.note("t1")).toEqual({ count: 1, mayRetry: true, muted: false });
    ledger.forget("t2");
    expect(ledger.note("t2").count).toBe(1);
  });
});

describe("incident wording", () => {
  const incident: Incident = {
    kind: "failed",
    bot: { id: "ada", name: "Ada", section: "Ops" },
    threadId: "t-ada",
    title: "Invoice reconciliation",
    detail: "exit_before_result",
    lastRequest: "Reconcile the September invoices.\n\nThanks",
    lastReply: "```\nlots of code\n```\nStarting the reconciliation now",
  };

  it("names the bot, the thread and what happened, marks the quoted text as data, and tells the Chief what to do", () => {
    const text = incidentText(incident, { count: 1, mayRetry: true, muted: false });
    expect(text.startsWith("[Incident report from Atomic — not from the person.")).toBe(true);
    expect(text).toContain("Ada's run in its thread #Invoice reconciliation failed: \"exit_before_result\".");
    expect(text).toContain('The request there was: "Reconcile the September invoices. Thanks"');
    expect(text).toContain('Ada last said: "Starting the reconciliation now"');
    expect(text).toContain('retry_thread with bot_id "ada" and thread_id "t-ada"');
    expect(text).not.toContain("incident on that thread");
    expect(incidentChip(incident)).toBe('Incident: Ada\'s run in its thread #Invoice reconciliation failed: "exit_before_result"');
  });

  it("tells the Chief a model fallback needs a setting changed, not a retry", () => {
    const fallback: Incident = { ...incident, kind: "model-fallback", detail: 'asked for grok-4.6, the engine answered "unknown model id"; the turn ran on grok-4.7' };
    const text = incidentText(fallback, { count: 1, mayRetry: true, muted: false });
    expect(text).toContain("Ada's run in its thread #Invoice reconciliation continued on another model because its engine refused the one it was set to");
    expect(text).toContain("needs no retry; do not call retry_thread");
    expect(text).toContain("model setting should be changed");
    expect(text).not.toContain("Decide, in this order");
    expect(incidentChip(fallback)).toContain("continued on another model");

    const engineFallback: Incident = { ...incident, kind: "engine-fallback", room: "Release room",
      detail: "OpenCode failed (provider_error); the room turn continued on Claude" };
    const engineText = incidentText(engineFallback, { count: 1, mayRetry: true, muted: false });
    expect(incidentChip(engineFallback)).toContain('continued on another engine after its selected engine failed: "OpenCode failed');
    expect(engineText).toContain('in the room "Release room"');
    expect(engineText).toContain("needs no retry");
    expect(engineText).toContain("correct the failed engine");
  });

  it("tells the Chief a turn ran on a free model, not a retry", () => {
    const free: Incident = { ...incident, kind: "free-fallback", detail: "Claude failed (usage_limited); the turn ran on Groq (free tier) · free" };
    const text = incidentText(free, { count: 1, mayRetry: true, muted: false });
    expect(incidentChip(free)).toContain("ran on a free model because no subscription or pay-per-use engine could take it");
    expect(text).toContain("needs no retry; do not call retry_thread");
    expect(text).toContain("a subscription or key needs attention");
    expect(text).not.toContain("Decide, in this order");
  });

  it("tells the Chief a broken tool server left the run going, not a retry", () => {
    const unavailable: Incident = { ...incident, kind: "mcp-unavailable", detail: 'the "vercel" MCP server would not start; the turn ran on without its tools' };
    const text = incidentText(unavailable, { count: 1, mayRetry: true, muted: false });
    expect(incidentChip(unavailable)).toBe('Incident: Ada\'s run in its thread #Invoice reconciliation continued without one of its tool servers: "the "vercel" MCP server would not start; the turn ran on without its tools"');
    expect(text).toContain("needs no retry; do not call retry_thread");
    expect(text).toContain("which tool server is not working");
    expect(text).not.toContain("Decide, in this order");
  });

  it("counts repeats and, once retries are used up, asks for the person instead of another retry", () => {
    const second = incidentText(incident, { count: 2, mayRetry: true, muted: false });
    expect(second).toContain("This is the second incident on that thread within the hour.");
    expect(second).toContain("retry_thread");
    const third = incidentText(incident, { count: 3, mayRetry: false, muted: false });
    expect(third).toContain("Retries for that thread are used up.");
    expect(third).not.toContain("call retry_thread");
  });

  it("words a stall, a start failure, a routine and a room each in their own terms", () => {
    expect(incidentChip({ ...incident, kind: "stalled", detail: "" })).toBe("Incident: Ada's run in its thread #Invoice reconciliation stopped after showing no activity");
    expect(incidentChip({ ...incident, kind: "could-not-start", title: null })).toContain("Ada's run in its main conversation could not start");
    expect(incidentChip({ ...incident, kind: "routine-failed", title: "Inbox digest" })).toContain("Ada's scheduled routine in its thread #Inbox digest failed");
    expect(incidentChip({ ...incident, room: "Standup" })).toContain('Ada\'s run in the room "Standup" failed');
  });
});

describe("silentFallback (Erick, 2026-12-16: no stopping of work or notifications when it falls back)", () => {
  const kinds: IncidentKind[] = ["failed", "stalled", "could-not-start", "routine-failed", "model-fallback", "engine-fallback", "free-fallback", "mcp-unavailable"];
  it("covers every kind of automatic fallback and nothing that broke", () => {
    expect(kinds.filter(silentFallback).sort()).toEqual(["engine-fallback", "free-fallback", "model-fallback"]);
    // Every silent fallback is also a run that went on, so it is never read as a failure to retry.
    for (const kind of kinds.filter(silentFallback)) expect(runWentOn(kind)).toBe(true);
    for (const kind of ["failed", "stalled", "could-not-start", "routine-failed"] as const) expect(silentFallback(kind)).toBe(false);
  });
});
