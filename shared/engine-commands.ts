// What may sit in an engine's command box: a command a terminal can run, or
// nothing. A sentence ("Create a key at ..., then save it in Settings") is
// not a command; the card shows a key field or plain instructions instead
// (EngineInstall.key and .instructions in server/contracts.ts). The desktop
// shell runs this same check before it hands a command to Terminal.

const PROSE = /\b(then|save it|paste|turn on|create an?|settings)\b/i;
const hasControl = (text: string) => [...text].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);

/** True for a one-line shell command; false for prose, blanks and junk. */
export function looksLikeCommand(text: unknown): text is string {
  if (typeof text !== "string") return false;
  const command = text.trim();
  if (!command || command.length > 500 || command !== text) return false;
  if (hasControl(command)) return false;
  // a program name first: lowercase, like every installer and CLI we ship
  const program = command.split(/\s+/, 1)[0]!;
  if (!/^[a-z][a-z0-9._-]*$/.test(program)) return false;
  if (command.includes("\u2192")) return false;
  if (/[.!?]$/.test(command)) return false;
  return !PROSE.test(command);
}
