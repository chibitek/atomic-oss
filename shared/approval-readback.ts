// Did the engine actually run with the approval mode Atomic asked for?
//
// Atomic tells each engine how much it may do on its own (for the ACP
// engines, a session mode). An engine that
// silently runs LOOSER than that (an old CLI that ignores a flag, a session
// saved in yolo, a settings file that pins a mode) would act without the
// approval card the person chose. This module is the one comparison every
// driver uses: plain lookup tables, no model.
//
//   ok          reported is the same as, or stricter than, what was asked
//   looser      reported lets the engine do more on its own: stop the turn
//   unverified  the engine did not say, or said something this table does
//               not know: the caller logs it

export type ReadbackStatus = "ok" | "looser" | "unverified";

export interface Readback {
  status: ReadbackStatus;
  requested: string | null;
  reported: string | null;
}

/** Higher is stricter. Ids each engine documents (see its driver). Several
 * spellings are listed where CLIs disagree (Gemini says autoEdit, Qwen
 * auto-edit, the Gemini flag auto_edit). */
export const MODE_LADDERS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  kimiAgent: { plan: 4, default: 3, yolo: 1, auto: 0 },
  droidAgent: { spec: 4, normal: 3, "auto-low": 2, "auto-medium": 1, "auto-high": 0 },
  vibeAgent: { plan: 4, ask: 3, "accept-edits": 2, "smart-approve": 1, "auto-approve": 0 },
  qwenAgent: { plan: 4, default: 3, "auto-edit": 2, autoEdit: 2, auto: 1, yolo: 0 },
  geminiAgent: { plan: 4, default: 3, autoEdit: 2, auto_edit: 2, "auto-edit": 2, yolo: 0 },
};

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/** Compare one requested mode with what the engine reported. */
export function compareEffectiveMode(ladder: string, requested: unknown, reported: unknown): Readback {
  const want = text(requested);
  const got = text(reported);
  const ranks = MODE_LADDERS[ladder];
  if (want === null || got === null) return { status: "unverified", requested: want, reported: got };
  const wantRank = ranks?.[want];
  const gotRank = ranks?.[got];
  if (wantRank === undefined || gotRank === undefined) {
    // An exact echo is a confirmation even for an id the table does not rank.
    return { status: want === got ? "ok" : "unverified", requested: want, reported: got };
  }
  return { status: gotRank < wantRank ? "looser" : "ok", requested: want, reported: got };
}

/** The sentence a stopped turn shows. */
export function looserModeMessage(engine: string, readback: Readback): string {
  return `${engine} ran with looser permissions than requested (asked for "${readback.requested}", it reported "${readback.reported}"), so Atomic stopped the turn before it could act. Update ${engine}, check its own settings for a pinned mode, then try again.`;
}

/** Throws when the engine reported a looser mode. Returns the readback so
 * the caller can log an unverified one. */
export function assertEffectiveModeNotLooser(engine: string, ladder: string, requested: unknown, reported: unknown): Readback {
  const readback = compareEffectiveMode(ladder, requested, reported);
  if (readback.status === "looser") {
    throw Object.assign(new Error(looserModeMessage(engine, readback)), { code: "APPROVAL_MODE_LOOSER", readback });
  }
  return readback;
}
