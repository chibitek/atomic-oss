// Opt-in timing of a direct turn's setup, for performance work.
//
// With OMB_TURN_TIMING=1 the server prints one stderr line per turn:
//
//   [omb-turn-timing] thread=… admitted=3 context=5 setup=41 dispatched=412 first-event=415 first-output=1260
//
// Each figure is milliseconds since the message was accepted: admitted (the
// synchronous checks done, HTTP answered), context (compaction and replay
// selected), setup (integrations, computer, workspace and checkpoint ready;
// the system prompt is built next), dispatched (the engine adapter accepted
// the turn: its process spawned and handshaken), first-event (the engine's
// first runtime event), first-output (its first streamed text or item).
// Off by default: nothing is recorded or printed.
const enabled = () => process.env.OMB_TURN_TIMING === "1";
const turns = new Map<string, { start: number; marks: Array<[string, number]> }>();

export function turnTimingStart(threadId: string): void {
  if (!enabled()) return;
  turns.set(threadId, { start: performance.now(), marks: [] });
}

export function turnTimingMark(threadId: string, name: string): void {
  const turn = turns.get(threadId);
  if (!turn || turn.marks.some(([mark]) => mark === name)) return;
  turn.marks.push([name, Math.round(performance.now() - turn.start)]);
}

/** Print and forget the turn's marks. */
export function turnTimingFinish(threadId: string, name?: string): void {
  const turn = turns.get(threadId);
  if (!turn) return;
  if (name) turnTimingMark(threadId, name);
  turns.delete(threadId);
  console.error(`[omb-turn-timing] thread=${threadId} ${turn.marks.map(([mark, ms]) => `${mark}=${ms}`).join(" ")}`);
}
