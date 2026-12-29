// The "Adobe edit" card's data: what the bot plans to change in an Adobe
// app's file, and what the file looked like before and after.
//
// Shared because the server raises the card and the desktop renders it.
// Images are attachment paths (server/attachments.ts names), never data URLs,
// so a card never carries pixels inside the transcript.

/** Which of the two Adobe edit cards this is. */
export type AdobeEditStage = "plan" | "result";

export interface AdobeEditCardData {
  stage: AdobeEditStage;
  /** The app as a person names it, e.g. "Illustrator (Beta)". */
  app: string;
  /** The configured MCP server name the call went to. */
  server: string;
  /** The tool the bot asked to run, as the server names it. */
  tool: string;
  /** The planned change in plain words, one line per tool call. */
  planned: string[];
  /** The file the edit is aimed at, when the call names one. */
  file?: string;
  /** Where Atomic put the working copy the edit happens on. */
  workingCopy?: string;
  /** Attachment path of the preview taken before the change. */
  beforeImage?: string;
  /** Attachment path of the preview taken after the change (result stage). */
  afterImage?: string;
  /** Why a preview is missing, in plain words, when one could not be taken. */
  previewNote?: string;
}

/** The card's own option labels. A result card's Revert is its refusal. */
export const ADOBE_EDIT_PLAN_OPTIONS = ["Allow", "Deny"] as const;
export const ADOBE_EDIT_RESULT_OPTIONS = ["Keep", "Revert"] as const;

/** The card `tool` values the harness raises (server/peer-approval.ts). */
export const ADOBE_EDIT_TOOL = "adobe_edit";
export const ADOBE_EDIT_RESULT_TOOL = "adobe_edit_result";
