// Text escaping for the prompt a routine run is started with (routines.ts
// composeExecutionPrompt).

/** Keep untrusted local paths inside the same quoted tag shape used by chat. */
export function escapeAttachmentPath(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\t", "&#9;")
    .replaceAll("\r", "&#13;")
    .replaceAll("\n", "&#10;");
}

/** Preserve prose while preventing the report from introducing markup. This
 * is formatting, not a guarantee that a model cannot follow injected text. */
export function fenceCarriedReport(output: string): string {
  return output.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
