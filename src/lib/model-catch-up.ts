// The catch-up line (BitRig parity, Erick 2026-10-26): when the person moves a
// thread that already has messages to another engine, the new engine starts a
// fresh session, so the old session's prompt cache does not come along. The
// harness replays the conversation into that session (server/delta-context.ts);
// this line says so at the top of the chat: waiting for the next message, then
// "Bringing <model> up to speed…" while that turn runs, then a short "up to
// speed" that fades. Window-local, like the engine-switch banner.

export type CatchUpPhase = "ready" | "catching-up" | "caught-up";

export interface ModelCatchUp {
  threadId: string;
  model: string;
  /** When this window raised it; tells two switches in a row apart. */
  at: number;
  phase: CatchUpPhase;
}

/** How long "up to speed" stays before it fades. */
export const CATCH_UP_DONE_MS = 8_000;

/** Whether picking `next` on a thread starts a new provider session that has
 * to be caught up: the thread has history and the engine instance changes. */
export function switchNeedsCatchUp(currentInstanceId: string | undefined, nextInstanceId: string, messageCount: number): boolean {
  return messageCount > 0 && currentInstanceId !== nextInstanceId;
}

/** The phase after the thread's busy flag changes: a turn starting moves a
 * waiting line to catching up; that turn ending marks it caught up. */
export function nextCatchUpPhase(phase: CatchUpPhase, busy: boolean): CatchUpPhase {
  if (phase === "ready" && busy) return "catching-up";
  if (phase === "catching-up" && !busy) return "caught-up";
  return phase;
}

let entries: ReadonlyMap<string, ModelCatchUp> = new Map();
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };

export function subscribeModelCatchUp(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const modelCatchUps = (): ReadonlyMap<string, ModelCatchUp> => entries;

function put(entry: ModelCatchUp | null, threadId: string): void {
  const next = new Map(entries);
  if (entry) next.set(threadId, entry); else next.delete(threadId);
  entries = next;
  notify();
}

/** The person switched `threadId` to `model`: raise its line. */
export function markModelCatchUp(threadId: string, model: string, now = Date.now()): ModelCatchUp {
  const previous = entries.get(threadId);
  const entry: ModelCatchUp = { threadId, model, at: previous && previous.at >= now ? previous.at + 1 : now, phase: "ready" };
  put(entry, threadId);
  return entry;
}

/** Move the line along as the thread's turn starts and ends. */
export function advanceModelCatchUp(threadId: string, busy: boolean): void {
  const entry = entries.get(threadId);
  if (!entry) return;
  const phase = nextCatchUpPhase(entry.phase, busy);
  if (phase !== entry.phase) put({ ...entry, phase }, threadId);
}

/** Take the line down: the one raised at `at`, unless a newer switch replaced it. */
export function clearModelCatchUp(threadId: string, at?: number): void {
  const entry = entries.get(threadId);
  if (!entry || (at !== undefined && entry.at !== at)) return;
  put(null, threadId);
}
