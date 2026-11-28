// Delivering the volatile half of a system prompt without re-sending the
// stable half.
//
// A conversation an engine keeps (a Claude session resumed across CLI
// launches, a pooled ACP session, a Codex thread) should see its standing
// instructions once. Only the sections that legitimately change between turns
// (memory, mentions, outstanding teammate work, teammate status, recent work)
// are delivered again, inside the user turn, and only the sections that
// actually changed since that conversation last saw them. Re-sending the whole
// prompt on every turn either broke the provider's prompt cache for the entire
// history (a changed system prompt) or appended another full copy of the
// instructions to the history (ACP prepend, Codex inject), which grew the
// context by the size of the prompt on every turn.
import type { SendTurnInput } from "../contracts.ts";

export type VolatileSection = { id: string; label: string; text: string };

/** The volatile sections of a turn. A caller that only split the prompt into
 * two strings gets a single section, which reproduces the old
 * whole-block-replaces-whole-block behavior. */
export function volatileSectionsOf(turn: Pick<SendTurnInput, "systemVolatile" | "systemVolatileSections">): VolatileSection[] {
  if (turn.systemVolatileSections) return turn.systemVolatileSections.filter((section) => section.text.trim());
  const text = turn.systemVolatile ?? "";
  return text.trim() ? [{ id: "volatile", label: "Notes", text }] : [];
}

/** What one conversation has already been shown, per section id. */
export type DeliveredVolatile = Map<string, { label: string; text: string }>;

/** The in-turn note for the sections that differ from what the conversation
 * has seen, or "" when nothing changed. Updates `delivered` in place. A
 * section that disappeared (memory cleared, a teammate finished) is reported
 * as cleared, so the model does not keep acting on the stale copy. */
export function volatileNote(sections: readonly VolatileSection[], delivered: DeliveredVolatile, first: boolean): string {
  const parts: string[] = [];
  const current = new Set<string>();
  for (const section of sections) {
    current.add(section.id);
    if (delivered.get(section.id)?.text === section.text) continue;
    delivered.set(section.id, { label: section.label, text: section.text });
    parts.push(first ? section.text.trim() : `${section.label} (replaces any earlier copy):\n${section.text.trim()}`);
  }
  for (const [id, seen] of delivered) {
    if (current.has(id)) continue;
    delivered.delete(id);
    parts.push(`${id === "volatile" ? "The notes that were in your instructions" : `The earlier "${seen.label}" notes`} no longer apply; they have been cleared.`);
  }
  if (!parts.length) return "";
  const lead = first
    ? "These notes are part of your instructions for this conversation. Later messages may replace them."
    : "This part of your instructions changed since you last saw it.";
  return `<system-reminder>\n${lead}\n\n${parts.join("\n\n")}\n</system-reminder>`;
}

/** The user text with a note in front of it (the user's own words stay last). */
export function withNote(text: string, note: string): string {
  if (!note) return text;
  return text ? `${note}\n\n${text}` : note;
}
