// Pull PAW from Nexus when the Atomic window comes back into focus, so a
// signed-in computer picks up what another computer changed right away.
// Throttled so ordinary alt-tabbing does not sync on every switch.
import { api } from "./api-client";

export const PAW_FOCUS_SYNC_MIN_GAP_MS = 15_000;

export interface FocusTarget {
  addEventListener: (type: "focus", listener: () => void) => void;
  removeEventListener: (type: "focus", listener: () => void) => void;
}

/** Ask the local server to sync PAW on window focus. Returns a cleanup. */
export function startPawFocusSync(
  target: FocusTarget = window,
  sync: () => Promise<unknown> = () => api("/api/paw/sync", { method: "POST", timeoutMs: 60_000 }),
  now: () => number = Date.now,
): () => void {
  let last = Number.NEGATIVE_INFINITY;
  const onFocus = () => {
    const at = now();
    if (at - last < PAW_FOCUS_SYNC_MIN_GAP_MS) return;
    last = at;
    void sync().catch(() => undefined);
  };
  target.addEventListener("focus", onFocus);
  return () => target.removeEventListener("focus", onFocus);
}
