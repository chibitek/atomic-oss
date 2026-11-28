// Offline calibration (scripts/jev-eval.ts): pairs built read-only from an
// event log and messages.db, scrubbed and anonymous; the histogram, the
// suggested threshold and the report. Jev itself is mocked.
import { mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import type { JevClient } from "./client.ts";
import { calibrationReport, collectPairs, estimatePair, histogram, scorePairs, suggestThreshold, turnsFromEvents } from "./eval.ts";

const THREAD = "7f1c2a9e-0000-4000-8000-000000000001";
const at = (second: number) => new Date(Date.UTC(2026, 8, 25, 10, 0, second)).toISOString();
const ev = (second: number, type: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ eventId: `e${second}`, provider: "p", threadId: THREAD, createdAt: at(second), type, ...extra });

const LOG = [
  ev(1, "turn.started", { turnId: "t1" }),
  ev(2, "item.completed", { turnId: "t1", itemType: "assistant_text", text: "The capital of France is Paris." }),
  ev(3, "turn.completed", { turnId: "t1", ok: true }),
  ev(10, "turn.engine_failover", { reason: "usage_limited" }),
  ev(11, "turn.started", { turnId: "t2" }),
  ev(12, "item.completed", { turnId: "t2", itemType: "assistant_text", text: "Usage limit reached", synthetic: true }),
  ev(13, "item.completed", { turnId: "t2", itemType: "assistant_text", text: "Mail sent to bob@example.com." }),
  ev(14, "turn.completed", { turnId: "t2", ok: true }),
  ev(20, "turn.started", { turnId: "t3" }),
  ev(21, "turn.completed", { turnId: "t3", ok: false }),
  "{torn",
].join("\n");

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "jev-eval-"));
  mkdirSync(join(dir, "events"));
  writeFileSync(join(dir, "events", `${THREAD}.ndjson`), LOG);
  const db = new DatabaseSync(join(dir, "messages.db"));
  db.exec("CREATE TABLE messages (thread_id TEXT, id TEXT, at INTEGER, role TEXT, kind TEXT, text TEXT, json TEXT)");
  const insert = db.prepare("INSERT INTO messages VALUES (?, ?, ?, ?, 'text', ?, '{}')");
  insert.run(THREAD, "m1", Date.parse(at(0)), "user", "What is the capital of France?");
  insert.run(THREAD, "m2", Date.parse(at(9)), "user", "Email the notes to bob@example.com, call 305 555 0142");
  db.close();
  return dir;
}

describe("jev eval", () => {
  it("reads successful turns, their visible replies and which followed a failover", () => {
    const turns = turnsFromEvents(THREAD, LOG);
    expect(turns.map((turn) => [turn.turnId, turn.failover, turn.reply])).toEqual([
      ["t1", false, "The capital of France is Paris."],
      ["t2", true, "Mail sent to bob@example.com."],
    ]);
  });

  it("pairs each reply with its request, scrubbed and anonymous, without writing to the data directory", () => {
    const dir = dataDir();
    const before = statSync(join(dir, "messages.db")).mtimeMs;
    const now = Date.parse(at(60));
    const failovers = collectPairs({ dataDir: dir, days: 14, limit: 10, allTurns: false, now });
    expect(failovers).toEqual([{ label: "turn-1", failover: true, request: "Email the notes to [email], call [phone]", reply: "Mail sent to [email]." }]);
    const all = collectPairs({ dataDir: dir, days: 14, limit: 10, allTurns: true, now });
    expect(all.map((pair) => pair.request)).toEqual(["Email the notes to [email], call [phone]", "What is the capital of France?"]);
    expect(JSON.stringify(all)).not.toContain(THREAD);
    expect(statSync(join(dir, "messages.db")).mtimeMs).toBe(before);
    expect(collectPairs({ dataDir: dir, days: 14, limit: 10, allTurns: true, now: now + 30 * 24 * 60 * 60_000 })).toEqual([]);
    expect(estimatePair(all[0]!).costUsd).toBeGreaterThan(0);
  });

  it("scores pairs one by one, records errors, and reports a histogram and a threshold with no text", async () => {
    const probabilities = [0.9, 0.2, Number.NaN];
    let call = 0;
    const client: JevClient = {
      async ask() {
        const p = probabilities[call++]!;
        if (Number.isNaN(p)) throw new Error("HTTP 529");
        return { model: "jev-1.13.0", answers: { addresses: { type: "noul", noul: p } } as any, usage: { inputTokens: 100, outputTokens: 20 }, costUsd: 0.0000042, latencyMs: 5 };
      },
    };
    const pairs = ["a", "b", "c"].map((label) => ({ label, failover: label === "b", request: `secret request ${label}`, reply: `secret reply ${label}` }));
    const results = await scorePairs(pairs, client);
    expect(results.map((result) => result.probability ?? result.error)).toEqual([0.9, 0.2, "HTTP 529"]);
    const report = calibrationReport(results, new Date("2026-09-26T00:00:00Z"));
    expect(report).toContain("Pairs checked: 2 of 3 (1 errors). Failover turns: 1.");
    expect(report).toContain("| 0.2 to 0.3 | 1 |");
    expect(report).not.toContain("secret");
  });

  it("bins probabilities and suggests the 10th percentile, rounded and bounded", () => {
    expect(histogram([0, 0.05, 0.1, 0.99, 1])).toEqual([2, 1, 0, 0, 0, 0, 0, 0, 0, 2]);
    expect(suggestThreshold([])).toBe(0.35);
    expect(suggestThreshold(Array.from({ length: 11 }, (_, i) => i / 10))).toBe(0.1);
    expect(suggestThreshold([0.001, 0.9])).toBe(0.05);
    expect(suggestThreshold([0.99, 0.99])).toBe(0.95);
  });

  it("finds nothing in an empty data directory", () => {
    expect(collectPairs({ dataDir: mkdtempSync(join(tmpdir(), "jev-eval-empty-")), days: 14, limit: 10, allTurns: true })).toEqual([]);
  });
});
