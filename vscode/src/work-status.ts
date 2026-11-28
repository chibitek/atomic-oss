// The working status line and the "Worked for 34s · 6 steps" summary. Pure,
// so the webview bundle and the tests share it.

/** "8s", "1m 05s", "1h 02m". Negative or unknown spans read as 0s. */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(Number.isFinite(ms) ? ms / 1_000 : 0));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** The live line under the transcript while a bot works. */
export function workingLabel(since: number | undefined, now: number): string {
  return since ? `Working… ${formatElapsed(now - since)}` : "Working…";
}

/** The collapsed line for a turn's tool calls. */
export function stepsLabel(input: { count: number; failed: number; live: boolean; durationMs?: number }): string {
  const count = `${input.count} ${input.count === 1 ? "step" : "steps"}`;
  const failed = input.failed ? ` · ${input.failed} failed` : "";
  if (input.live) return `Working · ${count}${failed}`;
  const took = input.durationMs !== undefined && input.durationMs >= 1_000 ? ` for ${formatElapsed(input.durationMs)}` : "";
  return `Worked${took} · ${count}${failed}`;
}
