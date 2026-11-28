// The Nexus memory-import offer as the app shows it (server/nexus-memory/import-offer.ts
// decides; this only reads the answer). The offer text is Nexus's, word for word.
export type NexusImportOfferState =
  | { status: "hidden"; reason: string }
  | { status: "signIn"; reason: "signed_out" | "expired" }
  | { status: "offer"; harness: string; consentCopy: string; message: string; botId: string | null };

/** The consent copy's blocks, with its last line (the two choices) left to
 * the real buttons. Everything else is shown exactly as written; `**bold**`
 * is the only markup. */
export function consentBlocks(copy: string): { paragraphs: string[]; choices: string | null } {
  const blocks = copy.split(/\n{2,}/);
  const last = blocks[blocks.length - 1] ?? "";
  const hasChoices = /\[[^\]]+\]\**\s+\[[^\]]+\]\s*$/.test(last);
  return { paragraphs: hasChoices ? blocks.slice(0, -1) : blocks, choices: hasChoices ? last : null };
}

/** [{ text, bold }] runs of one paragraph. */
export function boldRuns(paragraph: string): Array<{ text: string; bold: boolean }> {
  return paragraph
    .split(/(\*\*[^*]+\*\*)/)
    .filter(Boolean)
    .map((part) => (part.startsWith("**") && part.endsWith("**") ? { text: part.slice(2, -2), bold: true } : { text: part, bold: false }));
}

/** Whether `state` is something to put on screen. */
export const offerVisible = (state: NexusImportOfferState | null): state is Exclude<NexusImportOfferState, { status: "hidden" }> =>
  state !== null && state.status !== "hidden";
