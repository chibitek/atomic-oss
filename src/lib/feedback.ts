// The in-app feedback form. Any entry point (Help menu, profile menu,
// Settings, the sidebar button) opens it through one window event, so the
// form needs no store state and no prop threading. The report itself is sent
// by the desktop shell (electron/feedback.mjs) to Chibitek's feedback intake;
// in a plain browser or on a remote server's page there is no bridge, and the
// entry points fall back to the repository's issue page.
import { FEEDBACK_URL, openExternalLink } from "@/lib/app-links";

export type FeedbackKind = "bug" | "idea";

export const OPEN_FEEDBACK_EVENT = "atomic:open-feedback";

/** True when this window can send a report in-app. */
export function inAppFeedbackAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.ogb?.submitFeedback === "function";
}

/** Open the feedback form, or the issue page where there is no desktop
 * bridge. `description` starts the form with words the person can edit,
 * such as a bot's "Please add QuickBooks to the Marketplace". */
export function openFeedback(kind: FeedbackKind = "idea", description?: string): void {
  if (!inAppFeedbackAvailable()) {
    void openExternalLink(FEEDBACK_URL);
    return;
  }
  const detail: FeedbackKind | FeedbackRequest = description ? { kind, description } : kind;
  window.dispatchEvent(new CustomEvent(OPEN_FEEDBACK_EVENT, { detail }));
}

export interface FeedbackRequest {
  kind: FeedbackKind;
  description?: string;
}

/** The kind an open request carries; anything unexpected is an idea. */
export function feedbackKindFrom(value: unknown): FeedbackKind {
  const kind = value && typeof value === "object" ? (value as { kind?: unknown }).kind : value;
  return kind === "bug" ? "bug" : "idea";
}

/** The starting text an open request carries, if any. */
export function feedbackDescriptionFrom(value: unknown): string {
  const description = value && typeof value === "object" ? (value as { description?: unknown }).description : undefined;
  return typeof description === "string" ? description.slice(0, 2_000) : "";
}

/** The email the form starts with: an address the person already typed this
 * session wins; otherwise their profile email from Settings, so the report
 * reaches Mochii under their name instead of "anonymous". The field stays
 * editable, so clearing it before sending still sends no email. */
export function feedbackEmailSeed(current: string, profileEmail: string | null | undefined): string {
  return current.trim() ? current : (profileEmail ?? "").trim();
}
