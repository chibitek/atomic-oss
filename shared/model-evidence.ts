// Model identity is evidence, never a model's self-description.
export type ModelEvidenceLevel = "response-reported" | "session-reported" | "requested-only" | "unknown";
export interface ModelExpectation {
  botId: string; threadId: string; label: string; modelClass: string | null;
  model: string | null; requestedModel?: string | null; instanceId: string; provider: string;
}
export interface ModelEvidenceRow extends ModelExpectation {
  version: 1; id: string; at: string; logicalTurnId: string; attemptId: string;
  kind: "dispatch" | "start" | "call" | "evidence" | "retry" | "fallback" | "completed" | "exited";
  turnId?: string; callId?: string; responseId?: string;
  reportedModel?: string; level: ModelEvidenceLevel; reason?: string; ok?: boolean;
}
/** The engine that served a logical turn when it was not the one expected
 * (the turn has a fallback row): the last attempt's provider and its
 * best-evidenced model, so a summary never names only the model that was
 * asked for. Null when the turn stayed where it was expected. */
export function servedBy(turnRows: readonly ModelEvidenceRow[]): { provider: string; model: string } | null {
  const last = turnRows.at(-1);
  if (!last || !turnRows.some(row => row.kind === "fallback")) return null;
  const attempt = turnRows.filter(row => row.attemptId === last.attemptId);
  const latest = [...attempt].reverse();
  const reported = latest.find(row => row.level === "response-reported" && row.reportedModel) ?? latest.find(row => row.reportedModel);
  return { provider: last.provider, model: reported?.reportedModel ?? attempt[0]!.requestedModel ?? "Not reported" };
}
export function modelEvidenceMetrics(rows: readonly ModelEvidenceRow[]) {
  const turns = new Set(rows.map(row => row.logicalTurnId));
  const fallbacks = new Set(rows.filter(row => row.kind === "fallback").map(row => row.logicalTurnId));
  const calls = new Map<string, ModelEvidenceRow>();
  for (const row of rows) if (row.callId && (row.kind === "call" || row.kind === "evidence")) {
    const key = `${row.attemptId}:${row.callId}`;
    const old = calls.get(key);
    if (!old || row.level === "response-reported" || old.level !== "response-reported") calls.set(key, row);
  }
  const confirmed = [...calls.values()].filter(row => row.level === "response-reported" && row.reportedModel);
  const comparable = confirmed.filter(row => row.model);
  const mismatches = comparable.filter(row => row.model !== row.reportedModel);
  const counts: Record<string, number> = {};
  for (const row of confirmed) { const key = `${row.provider}: ${row.reportedModel}`; counts[key] = (counts[key] ?? 0) + 1; }
  return { turns: turns.size, observedCalls: calls.size, confirmedCalls: confirmed.length, counts,
    confirmationCoverage: calls.size ? confirmed.length / calls.size : null,
    comparableCalls: comparable.length, mismatches: mismatches.length,
    mismatchRate: comparable.length ? mismatches.length / comparable.length : null,
    fallbackTurns: fallbacks.size, fallbackFrequency: turns.size ? fallbacks.size / turns.size : null };
}
