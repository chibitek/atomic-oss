// Name: model-evidence; author: Atomic Engineering; date: 2026-10-27.
// Append-only identity history beside the existing usage ledger, without prompts.
import { randomUUID } from "node:crypto";
import { mkdirSync, appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RuntimeEvent } from "./contracts.ts";
import { modelEvidenceMetrics, type ModelEvidenceRow, type ModelExpectation } from "../shared/model-evidence.ts";
export { modelEvidenceMetrics };
const safe = (value: unknown): string | undefined => typeof value === "string" && /^[\w .:/@+()[\]-]{1,200}$/u.test(value) ? value : undefined;
interface Attempt { expected: ModelExpectation; logicalTurnId: string; attemptId: string; turnId?: string }
export class ModelEvidenceLedger {
  private active = new Map<string, Attempt>();
  private byTurn = new Map<string, Attempt>();
  private failures = 0;
  private readonly dataDir: string;
  constructor(dataDir: string) { this.dataDir = dataDir; }
  /** `standIn`: the turn starts on an engine other than the thread's own
   * (its own was resting, signed out or not installed), so no mid-turn
   * switch will record the hop: it is written as a fallback here. */
  begin(expected: ModelExpectation, continuation = false, standIn?: string) {
    const prior = this.active.get(expected.threadId);
    const attempt = { expected: { ...expected, ...(continuation && prior ? { label: prior.expected.label, modelClass: prior.expected.modelClass, model: prior.expected.model } : {}) }, logicalTurnId: continuation && prior ? prior.logicalTurnId : randomUUID(), attemptId: randomUUID() };
    this.active.set(expected.threadId, attempt);
    this.write(attempt, { kind: "dispatch", level: expected.requestedModel || expected.model ? "requested-only" : "unknown" });
    if (standIn) this.write(attempt, { kind: "fallback", level: "unknown", reason: standIn });
    return attempt.attemptId;
  }
  finishDispatch(threadId: string, attemptId: string) {
    const attempt = this.active.get(threadId);
    if (attempt?.attemptId === attemptId) this.write(attempt, { kind: "completed", level: "unknown", ok: false, reason: "dispatch ended before provider completion" });
  }
  private write(attempt: Attempt, fields: Partial<ModelEvidenceRow> & Pick<ModelEvidenceRow, "kind" | "level">) {
    const row: ModelEvidenceRow = { ...attempt.expected, version: 1, id: randomUUID(), at: new Date().toISOString(),
      logicalTurnId: attempt.logicalTurnId, attemptId: attempt.attemptId, ...(attempt.turnId ? { turnId: attempt.turnId } : {}), ...fields };
    try {
      const directory = join(this.dataDir, "model-evidence");
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      appendFileSync(join(directory, `${row.at.slice(0, 7)}.jsonl`), JSON.stringify(row) + "\n", { mode: 0o600 });
    } catch {
      this.failures++;
      if (this.failures === 1) console.error("[model-evidence] Cannot persist model history; queries will report incomplete evidence.");
    }
  }
  observe(event: RuntimeEvent, expectation: () => ModelExpectation | null) {
    if (!["turn.started", "session.started", "model.evidence", "model.call", "turn.retrying", "turn.engine_failover", "session.model-fallback", "turn.completed", "session.exited"].includes(event.type)) return;
    const turnKey = event.turnId ? JSON.stringify([event.threadId, event.providerInstanceId ?? event.provider, event.turnId]) : undefined;
    let attempt = turnKey ? this.byTurn.get(turnKey) : undefined;
    if (!attempt) {
      attempt = this.active.get(event.threadId);
      if (!attempt || (event.type === "turn.started" && attempt.turnId && attempt.turnId !== event.turnId)) {
        const expected = expectation(); if (!expected) return;
        this.begin(expected); attempt = this.active.get(event.threadId)!;
      }
      if (event.turnId) { attempt.turnId = event.turnId; this.byTurn.set(turnKey!, attempt); }
    }
    const base = { provider: event.provider, instanceId: event.providerInstanceId ?? attempt.expected.instanceId };
    switch (event.type) {
      case "turn.started": this.write(attempt, { ...base, kind: "start", level: "requested-only" }); break;
      case "model.call": this.write(attempt, { ...base, kind: "call", level: "unknown", callId: event.callId }); break;
      case "model.evidence": this.write(attempt, { ...base, kind: "evidence", level: safe(event.model) ? event.level : "unknown",
        ...(safe(event.model) ? { reportedModel: safe(event.model) } : {}), callId: event.callId, responseId: safe(event.responseId) }); break;
      case "session.started": this.write(attempt, { ...base, kind: "evidence", level: safe(event.model) ? event.modelEvidenceLevel ?? "requested-only" : "unknown", reportedModel: safe(event.model) }); break;
      case "turn.retrying": {
        this.write(attempt, { ...base, kind: "retry", level: "unknown", reason: safe(event.reason) });
        // CLI retries reuse their native turn id, but are distinct attempts.
        this.begin(attempt.expected, true);
        const retry = this.active.get(event.threadId)!;
        retry.turnId = event.turnId;
        if (turnKey) this.byTurn.set(turnKey, retry);
        break;
      }
      case "turn.engine_failover": case "session.model-fallback": this.write(attempt, { ...base, kind: "fallback", level: "unknown", reason: safe(event.reason) ?? "provider fallback" }); break;
      case "turn.completed": this.write(attempt, { ...base, kind: "completed", level: "unknown", ok: event.ok }); break;
      case "session.exited": this.write(attempt, { ...base, kind: "exited", level: "unknown" }); break;
    }
    // ponytail: bounded correlation cache; durable history remains on disk.
    if (this.byTurn.size > 10000) this.byTurn.delete(this.byTurn.keys().next().value!);
    if (this.active.size > 10000) this.active.delete(this.active.keys().next().value!);
  }
  query(botId: string, threadId: string, from: Date, to: Date) {
    const directory = join(this.dataDir, "model-evidence");
    const rows: ModelEvidenceRow[] = []; let incomplete = this.failures > 0;
    let files: string[] = [];
    try { files = readdirSync(directory).filter(file => /^\d{4}-\d{2}\.jsonl$/.test(file)).sort(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") incomplete = true; }
    for (const file of files) {
      if (file.slice(0, 7) < from.toISOString().slice(0, 7) || file.slice(0, 7) > to.toISOString().slice(0, 7)) continue;
      try { for (const line of readFileSync(join(directory, file), "utf8").split("\n").filter(Boolean)) {
        try { const row = JSON.parse(line) as ModelEvidenceRow;
          if (row.version !== 1 || !row.logicalTurnId || !row.attemptId) { incomplete = true; continue; }
          if (row.botId === botId && row.threadId === threadId && row.at >= from.toISOString() && row.at <= to.toISOString()) rows.push(row);
        } catch { incomplete = true; }
      } } catch { incomplete = true; }
    }
    const latestDispatch = rows.findLast(row => row.kind === "dispatch");
    const latest = latestDispatch && rows.findLast(row => row.attemptId === latestDispatch.attemptId);
    // Late exit/events from an older attempt must not settle a newer attempt.
    const running = latest && !rows.some(row => row.attemptId === latest.attemptId && ["completed", "exited"].includes(row.kind));
    return { rows, metrics: modelEvidenceMetrics(rows), incomplete, writeFailures: this.failures,
      current: running && this.active.has(threadId) ? latest.logicalTurnId : null,
      interrupted: Boolean(running && !this.active.has(threadId)), last: latest?.logicalTurnId ?? null };
  }
}
