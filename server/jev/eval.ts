// Phase 1 of answer checks with Jev: an offline calibration run
// (docs/chibitek/engine-tiers.md, "Answer checks with Jev", "Calibrating
// the threshold"). Reads a data directory READ-ONLY, pairs each recent
// finished turn's request with its reply, scrubs both the way the live check
// does, and either prints what would be sent with an estimated cost (the
// default, dry run) or, with --live and a key, asks Jev and writes a report:
// a histogram of the probabilities and a suggested threshold.
//
// Sources, both only read:
//   <data>/events/<thread>.ndjson  the RuntimeEvent log: turn.started,
//                                  item.completed (assistant_text), turn.completed,
//                                  turn.engine_failover
//   <data>/messages.db             the person's messages (opened read-only)
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { ANSWER_CHECK_STATEMENT, DEFAULT_ANSWER_CHECK_THRESHOLD, answerCheckState } from "./answer-check.ts";
import { estimateTokens, jevCostUsd, noulQuestion, requestBody, type JevClient } from "./client.ts";

export interface EvalPair {
  /** An anonymous label ("turn-1"): no thread, bot or message ids. */
  label: string;
  /** The turn was finished by an engine failover moved it to. */
  failover: boolean;
  request: string;
  reply: string;
}

interface RawTurn {
  threadId: string;
  turnId: string;
  startedAt: number;
  completedAt: number;
  failover: boolean;
  reply: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Every finished, successful turn in one thread's event log, oldest first. */
export function turnsFromEvents(threadId: string, text: string): RawTurn[] {
  const turns = new Map<string, RawTurn>();
  const replies = new Map<string, string[]>();
  let failoverPending = false;
  const done: RawTurn[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(event) || typeof event.type !== "string") continue;
    const at = typeof event.createdAt === "string" ? Date.parse(event.createdAt) : NaN;
    const turnId = typeof event.turnId === "string" ? event.turnId : undefined;
    switch (event.type) {
      case "turn.engine_failover":
        failoverPending = true;
        break;
      case "turn.started":
        if (turnId && !turns.has(turnId)) {
          turns.set(turnId, { threadId, turnId, startedAt: at, completedAt: at, failover: failoverPending, reply: "" });
          failoverPending = false;
        }
        break;
      case "item.completed":
        if (turnId && event.itemType === "assistant_text" && !event.synthetic && typeof event.text === "string") {
          replies.set(turnId, [...(replies.get(turnId) ?? []), event.text]);
        }
        break;
      case "turn.completed": {
        const turn = turnId ? turns.get(turnId) : undefined;
        if (!turn || event.ok !== true) break;
        turn.completedAt = at;
        turn.reply = (replies.get(turn.turnId) ?? []).join("\n\n");
        if (turn.reply.trim()) done.push(turn);
        break;
      }
    }
  }
  return done;
}

/** The person's last message in the thread at or before `at`, from a
 * read-only handle on messages.db. */
function requestBefore(db: DatabaseSync, threadId: string, at: number): string | undefined {
  const row = db.prepare("SELECT text FROM messages WHERE thread_id = ? AND role = 'user' AND kind = 'text' AND at <= ? ORDER BY at DESC LIMIT 1")
    .get(threadId, at) as { text?: unknown } | undefined;
  return typeof row?.text === "string" && row.text.trim() ? row.text : undefined;
}

export interface CollectOptions {
  dataDir: string;
  /** Only turns finished within this many days. */
  days: number;
  limit: number;
  /** Include turns no failover touched (failovers are rare; ordinary turns
   * give the histogram its shape). */
  allTurns: boolean;
  now?: number;
}

/** Recent request and reply pairs, scrubbed and anonymous, newest first. */
export function collectPairs(options: CollectOptions): EvalPair[] {
  const eventsDir = join(options.dataDir, "events");
  const dbFile = join(options.dataDir, "messages.db");
  if (!existsSync(eventsDir) || !existsSync(dbFile)) return [];
  const since = (options.now ?? Date.now()) - options.days * 24 * 60 * 60_000;
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const turns: RawTurn[] = [];
    for (const file of readdirSync(eventsDir)) {
      const match = /^([\w-]+)\.ndjson$/.exec(file);
      if (!match) continue;
      const path = join(eventsDir, file);
      if (statSync(path).mtimeMs < since) continue;
      for (const turn of turnsFromEvents(match[1]!, readFileSync(path, "utf8"))) {
        if (turn.completedAt >= since && (options.allTurns || turn.failover)) turns.push(turn);
      }
    }
    turns.sort((a, b) => b.completedAt - a.completedAt);
    const pairs: EvalPair[] = [];
    for (const turn of turns) {
      if (pairs.length >= options.limit) break;
      const request = requestBefore(db, turn.threadId, Number.isFinite(turn.startedAt) ? turn.startedAt : turn.completedAt);
      if (!request) continue;
      const state = answerCheckState(request, turn.reply);
      if (!state.request || !state.reply) continue;
      pairs.push({ label: `turn-${pairs.length + 1}`, failover: turn.failover, ...state });
    }
    return pairs;
  } finally {
    db.close();
  }
}

const QUESTION = { addresses: noulQuestion(ANSWER_CHECK_STATEMENT, {
  true: "The reply answers or carries out what the person asked for.",
  false: "The reply is off topic, empty, an error, or does not do what was asked.",
}) };

/** What one pair costs to check, from the request body's size. */
export function estimatePair(pair: EvalPair): { tokens: number; costUsd: number } {
  const tokens = estimateTokens(JSON.stringify(requestBody({ request: pair.request, reply: pair.reply }, QUESTION)));
  return { tokens, costUsd: jevCostUsd(tokens) };
}

export interface EvalResult {
  label: string;
  failover: boolean;
  probability?: number;
  error?: string;
  inputTokens: number;
  costUsd: number;
}

/** Ask Jev about each pair, one at a time. A failed pair is recorded, not fatal. */
export async function scorePairs(pairs: readonly EvalPair[], client: JevClient): Promise<EvalResult[]> {
  const results: EvalResult[] = [];
  for (const pair of pairs) {
    try {
      const result = await client.ask({ request: pair.request, reply: pair.reply }, QUESTION);
      results.push({ label: pair.label, failover: pair.failover, probability: result.answers.addresses.noul,
        inputTokens: result.usage.inputTokens, costUsd: result.costUsd });
    } catch (error) {
      results.push({ label: pair.label, failover: pair.failover, error: error instanceof Error ? error.message : "error", inputTokens: 0, costUsd: 0 });
    }
  }
  return results;
}

/** Ten equal bins from 0 to 1. */
export function histogram(probabilities: readonly number[]): number[] {
  const bins = Array.from({ length: 10 }, () => 0);
  for (const p of probabilities) bins[Math.min(9, Math.max(0, Math.floor(p * 10)))]! += 1;
  return bins;
}

/** A starting threshold without labels: the 10th percentile of the
 * probabilities, so about one checked reply in ten would be re-run, rounded
 * to 0.05 and kept within 0.05 to 0.95. The default when there is no data. */
export function suggestThreshold(probabilities: readonly number[]): number {
  if (probabilities.length === 0) return DEFAULT_ANSWER_CHECK_THRESHOLD;
  const sorted = [...probabilities].sort((a, b) => a - b);
  const p10 = sorted[Math.floor((sorted.length - 1) * 0.1)]!;
  return Math.min(0.95, Math.max(0.05, Math.round(p10 * 20) / 20));
}

/** The Markdown report written after a live run. Scores only: no text. */
export function calibrationReport(results: readonly EvalResult[], at: Date = new Date()): string {
  const scored = results.filter((result) => typeof result.probability === "number");
  const probabilities = scored.map((result) => result.probability!);
  const bins = histogram(probabilities);
  const max = Math.max(1, ...bins);
  const suggested = suggestThreshold(probabilities);
  const cost = results.reduce((sum, result) => sum + result.costUsd, 0);
  const share = (threshold: number) => probabilities.length ? probabilities.filter((p) => p < threshold).length / probabilities.length : 0;
  const lines = [
    `# Jev answer-check calibration, ${at.toISOString().slice(0, 10)}`,
    "",
    `Pairs checked: ${scored.length} of ${results.length} (${results.length - scored.length} errors). Failover turns: ${scored.filter((result) => result.failover).length}.`,
    `Jev cost: $${cost.toFixed(6)} for ${results.reduce((sum, result) => sum + result.inputTokens, 0)} input tokens.`,
    "",
    "## Histogram of P(the reply addresses the request)",
    "",
    "| Range | Replies | |",
    "|---|---:|---|",
    ...bins.map((count, index) => `| ${(index / 10).toFixed(1)} to ${((index + 1) / 10).toFixed(1)} | ${count} | ${"#".repeat(Math.round((count / max) * 30))} |`),
    "",
    "## Threshold",
    "",
    `Suggested: ${suggested.toFixed(2)} (the 10th percentile, so about one reply in ten would be re-run). Default: ${DEFAULT_ANSWER_CHECK_THRESHOLD.toFixed(2)}.`,
    "",
    "| Threshold | Share re-run |",
    "|---:|---:|",
    ...[0.2, 0.25, 0.3, 0.35, 0.4, 0.5].map((threshold) => `| ${threshold.toFixed(2)} | ${(share(threshold) * 100).toFixed(1)}% |`),
    "",
    "Read the lowest-scoring replies yourself before changing the setting: the suggestion has no labels behind it.",
    "",
  ];
  return lines.join("\n");
}
