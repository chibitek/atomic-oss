/** Matches the marker in electron/elevation-confirm.mjs. Electron prefixes a
 * rejected invoke's message, so this is a substring match. */
const ELEVATION_CANCELLED_MARKER = "[elevation-cancelled]";

/** The person chose Cancel in the desktop app's own confirmation window.
 * That is a decision, not a failure: restore state, show no error. */
export function isElevationCancelled(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return message.includes(ELEVATION_CANCELLED_MARKER);
}
