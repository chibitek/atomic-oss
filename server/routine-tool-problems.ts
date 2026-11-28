import { redactSecretsInText } from "./redact.ts";

// A routine's model turn can end "ok" while the tools it needed never
// worked: a server that would not start, or one that stopped mid-turn. The
// model then writes a polite reply and the run used to be filed as
// completed (the 2026-10-29 incident in
// docs/verification/mcp-discovery-recovery.md). What the gates reported
// against a run is kept here until the run settles, so the receipt can say
// the work may not have happened.

const MAX_DETAILS = 5;
const MAX_RUNS = 200;

export class RoutineToolProblems {
  private readonly byRun = new Map<string, string[]>();

  note(runId: string, detail: string): void {
    const text = redactSecretsInText(detail).trim().slice(0, 200);
    if (!text) return;
    const details = this.byRun.get(runId) ?? [];
    if (details.includes(text) || details.length >= MAX_DETAILS) return;
    // Re-inserting keeps the map ordered by latest note, so a run that
    // never settles here (stopped, failed elsewhere) ages out first.
    this.byRun.delete(runId);
    this.byRun.set(runId, [...details, text]);
    while (this.byRun.size > MAX_RUNS) this.byRun.delete(this.byRun.keys().next().value as string);
  }

  /** The receipt's failure text when this run's tools failed, else null. The
   * record is consumed: a run settles once. */
  settle(runId: string): string | null {
    const details = this.byRun.get(runId);
    this.byRun.delete(runId);
    if (!details?.length) return null;
    return `Tools failed during this run, so the work may not have been done: ${details.join("; ")}`;
  }
}
