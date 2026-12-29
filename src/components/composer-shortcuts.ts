/**
 * Keyboard shortcuts for Queue vs Steer in the session composer while a turn
 * is running.
 *
 *   Enter                 the composer's default action (unchanged)
 *   Cmd/Ctrl+Enter        Steer: send this draft into the running turn
 *   Option/Alt+Enter      Queue: hold this draft until the running turn ends
 *
 * Shift+Enter stays a newline, and an Enter that confirms an IME composition
 * never submits. While the slash-command or @mention picker is open, Enter
 * (with or without modifiers) keeps picking, exactly as before. When no turn
 * is running every Enter chord sends as it always did.
 */

/** What an Enter press in the composer asks for. */
export type ComposerSubmitIntent = "send" | "steer" | "queue";

/** The subset of a React keyboard event the decision reads. */
export interface ComposerKeyLike {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  nativeEvent: { isComposing?: boolean };
}

export interface ComposerKeyContext {
  /** A turn is running on this thread (1:1 bot or room). */
  busy: boolean;
  /** The slash-command or @mention picker owns Enter. */
  pickerOpen: boolean;
}

/**
 * Decide what an Enter keydown means, or null when the composer should leave
 * the key alone (newline, IME, picker, or not Enter at all).
 */
export function composerSubmitIntent(
  event: ComposerKeyLike,
  { busy, pickerOpen }: ComposerKeyContext,
): ComposerSubmitIntent | null {
  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return null;
  if (pickerOpen) return null;
  if (!busy) return "send";
  const command = event.metaKey || event.ctrlKey;
  if (command && !event.altKey) return "steer";
  if (event.altKey && !command) return "queue";
  return "send";
}

/** Short platform labels for the two shortcuts, for tooltips. */
export function composerFollowUpShortcutLabels(isMac: boolean): { steer: string; queue: string } {
  return isMac ? { steer: "⌘↩", queue: "⌥↩" } : { steer: "Ctrl+Enter", queue: "Alt+Enter" };
}

/**
 * Tooltip for the composer's send button. While a turn runs it names the
 * action Enter takes and the shortcut for the other one.
 */
export function composerSendButtonTitle(options: {
  busy: boolean;
  canSteer: boolean;
  isMac: boolean;
  labels: { steer: string; queue: string; queueHint: string; send: string };
}): string {
  const { busy, canSteer, isMac, labels } = options;
  if (!busy) return labels.send;
  const keys = composerFollowUpShortcutLabels(isMac);
  if (canSteer) return `${labels.steer} (${keys.steer}) · ${labels.queue} (${keys.queue})`;
  return `${labels.queueHint} (${keys.queue})`;
}
