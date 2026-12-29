// Atomic Live's input guard and kill switch (docs/atomic-live.md). Pure: the clock is
// injected, so electron/atomic-live-guard.test.mjs drives it without Electron.
//
// The guard yields to the person: when the mouse moves or the system idle
// time resets outside a short grace window after the bot's own input, the
// session pauses. The kill switch: one Esc pauses, a second Esc within
// KILL_WINDOW_MS stops. Ideas adapted from Opensky's input guard
// (github.com/saadkamal/opensky, MIT License; see NOTICE). Original code.

/** How long after the bot's own click or keypress a cursor jump or idle reset
 * still counts as the bot's. */
export const BOT_GRACE_MS = 700;
/** Smaller cursor movement is jitter (trackpad noise, scaling rounding). */
export const CURSOR_JITTER_PX = 4;
/** A second Esc within this window stops instead of pausing again. */
export const KILL_WINDOW_MS = 700;

/**
 * @param {{ now?: () => number, graceMs?: number, jitterPx?: number }} [options]
 */
export function createInputGuard(options = {}) {
  const now = options.now ?? Date.now;
  const graceMs = options.graceMs ?? BOT_GRACE_MS;
  const jitterPx = options.jitterPx ?? CURSOR_JITTER_PX;
  /** @type {{ x: number, y: number } | null} */
  let cursor = null;
  /** @type {number | null} */
  let idleSeconds = null;
  let botActedAt = -Infinity;

  return {
    /** The bot is about to act (or just did): its own input is not the person's. */
    noteBotAction() {
      botActedAt = now();
    },
    /** Forget the baseline, for example after a resume. */
    reset() {
      cursor = null;
      idleSeconds = null;
    },
    /**
     * One sample of the cursor and the system idle time. True when the person
     * took over since the last sample.
     * @param {{ cursor?: { x: number, y: number } | null, idleSeconds?: number | null }} sample
     */
    sample(sample) {
      const inGrace = now() - botActedAt < graceMs;
      let human = false;
      const next = sample.cursor ?? null;
      if (next && cursor) {
        const moved = Math.hypot(next.x - cursor.x, next.y - cursor.y) > jitterPx;
        if (moved && !inGrace) human = true;
      }
      const idle = typeof sample.idleSeconds === "number" && Number.isFinite(sample.idleSeconds) ? sample.idleSeconds : null;
      // Idle time only ever grows until someone touches a key or the mouse.
      if (idle !== null && idleSeconds !== null && idle < idleSeconds && !inGrace) human = true;
      if (next) cursor = { x: next.x, y: next.y };
      if (idle !== null) idleSeconds = idle;
      return human;
    },
  };
}

/**
 * @param {{ now?: () => number, windowMs?: number }} [options]
 */
export function createKillSwitch(options = {}) {
  const now = options.now ?? Date.now;
  const windowMs = options.windowMs ?? KILL_WINDOW_MS;
  let lastAt = -Infinity;
  return {
    /** @returns {"pause" | "stop"} */
    press() {
      const at = now();
      const second = at - lastAt <= windowMs;
      lastAt = second ? -Infinity : at;
      return second ? "stop" : "pause";
    },
    /** True while a second press would still stop. */
    armed() {
      return now() - lastAt <= windowMs;
    },
  };
}
