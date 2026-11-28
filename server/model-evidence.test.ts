import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ModelEvidenceLedger } from "./model-evidence.ts";
import type { RuntimeEvent } from "./contracts.ts";
import { modelEvidenceMetrics, servedBy, type ModelExpectation } from "../shared/model-evidence.ts";
it("persists response evidence, retries, switches, missing metadata and restart state without mixing threads", () => {
  const dir = mkdtempSync(join(tmpdir(), "model-evidence-"));
  const ledger = new ModelEvidenceLedger(dir);
  const expected: ModelExpectation = { botId: "bot", threadId: "thread", label: "Plata", modelClass: "Plata", model: "expected", instanceId: "engine", provider: "claudeAgent" };
  let seq = 0;
  const emit = (fields: Partial<RuntimeEvent>) => ledger.observe({ eventId: String(seq++), threadId: "thread", turnId: "turn", provider: "claudeAgent", createdAt: new Date().toISOString(), ...fields } as RuntimeEvent, () => expected);
  const query = (l = ledger, bot = "bot", thread = "thread") => l.query(bot, thread, new Date("2020-01-01"), new Date("2099-01-01"));
  try {
    ledger.begin(expected); emit({ type: "turn.started" });
    emit({ type: "session.started", sessionId: "resumed", model: "requested" });
    emit({ type: "model.call", callId: "one" });
    emit({ type: "model.evidence", callId: "one", model: "actual", responseId: "response-1", level: "response-reported" });
    emit({ type: "model.call", callId: "two" });
    emit({ type: "model.evidence", callId: "two", level: "unknown" });
    emit({ type: "turn.retrying", attempt: 1, delayMs: 1, reason: "network" });
    emit({ type: "session.model-fallback", requested: "expected", model: "next", reason: "unavailable" });
    ledger.begin({ ...expected, model: "next" }, true);
    emit({ type: "turn.started", turnId: "turn-2" });
    emit({ type: "model.evidence", turnId: "turn-2", callId: "three", model: "next", level: "response-reported" });
    expect(query().metrics).toMatchObject({ turns: 1, observedCalls: 3, confirmedCalls: 2, comparableCalls: 2, mismatches: 2, fallbackTurns: 1 });
    expect(query().metrics.counts).toEqual({ "claudeAgent: actual": 1, "claudeAgent: next": 1 });
    expect(query(new ModelEvidenceLedger(dir)).interrupted).toBe(true);
    expect(query(ledger, "other").rows).toEqual([]);
    expect(query(ledger, "bot", "other").rows).toEqual([]);
    emit({ type: "turn.completed", turnId: "turn-2", ok: true, cost: null, stopReason: null });
    expect(query(new ModelEvidenceLedger(dir)).current).toBeNull();
    expect(query(new ModelEvidenceLedger(dir)).interrupted).toBe(false);
    expect(query().rows.some(row => row.kind === "retry")).toBe(true);
    expect(new Set(query().rows.map(row => row.attemptId)).size).toBe(3);
    expect(new Set(query().rows.map(row => row.model))).toEqual(new Set(["expected"]));
    // A fresh turn is not part of the preceding fallback; late old events cannot close it.
    ledger.begin(expected);
    emit({ type: "turn.started", turnId: "turn-3" });
    emit({ type: "session.exited", turnId: "turn-2", reason: "exit" });
    expect(query().current).not.toBeNull();
    const failed = ledger.begin(expected);
    ledger.finishDispatch("thread", failed);
    expect(query().current).toBeNull();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("books a stand-in engine at start as a fallback and names the engine that served", () => {
  const dir = mkdtempSync(join(tmpdir(), "model-evidence-"));
  const ledger = new ModelEvidenceLedger(dir);
  const expected: ModelExpectation = { botId: "bot", threadId: "thread", label: "Local · llama", modelClass: "Plata", model: "llama", instanceId: "local", provider: "ollama" };
  let seq = 0;
  const emit = (fields: Partial<RuntimeEvent>) => ledger.observe({ eventId: String(seq++), threadId: "thread", turnId: "turn", provider: "claudeAgent", createdAt: new Date().toISOString(), ...fields } as RuntimeEvent, () => expected);
  const rows = () => ledger.query("bot", "thread", new Date("2020-01-01"), new Date("2099-01-01")).rows;
  try {
    // Own engine resting at start: one attempt on the stand-in, still one fallback.
    ledger.begin({ ...expected, requestedModel: "claude-x", instanceId: "cloud", provider: "claudeAgent" }, false, "own engine unavailable at start");
    emit({ type: "turn.started" });
    emit({ type: "model.evidence", callId: "one", model: "claude-x-served", responseId: "r1", level: "response-reported" });
    emit({ type: "turn.completed", ok: true, cost: null, stopReason: null });
    expect(modelEvidenceMetrics(rows())).toMatchObject({ turns: 1, fallbackTurns: 1 });
    expect(rows().find(row => row.kind === "fallback")).toMatchObject({ reason: "own engine unavailable at start", instanceId: "cloud", model: "llama" });
    expect(servedBy(rows())).toEqual({ provider: "claudeAgent", model: "claude-x-served" });
    // A turn that stayed home names nobody.
    ledger.begin(expected);
    emit({ type: "turn.started", turnId: "turn-2" });
    const home = rows().filter(row => row.turnId === "turn-2" || row.kind === "dispatch").slice(-2);
    expect(servedBy(home)).toBeNull();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
