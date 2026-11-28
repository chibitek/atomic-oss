// Every image intake — a clipboard paste, the attach button, a window drop —
// uploads through the factory below, so the per-message image cap lives here
// too. The cap mirrors the server's admission rule (server/turn-images.ts,
// TURN_IMAGE_MAX_COUNT): four maximum-sized images stay bounded to 40 MiB
// before a provider is asked to ingest them. Without a client gate the
// message composed fine and only failed on Send, which read as a dead submit
// button; now the fifth image is refused when it arrives, with the cap named.
import {
  handoffAttachmentImagePreview,
  imageAttachmentFromFile,
  optimisticImageAttachment,
  releaseAttachmentImagePreview,
  type Attachment,
} from "./composer-attachments.js";
import { appendDraftAttachments, currentDraftAttachments, replaceDraftAttachment } from "./drafts.js";
import { t } from "./i18n.js";

/** Matches the server's TURN_IMAGE_MAX_COUNT — checked client-side so an
 * over-cap paste is refused at intake, not reported by a failed send. */
export const IMAGE_MAX_COUNT = 4;

export function imageAttachmentCount(attachments: readonly Attachment[]): number {
  return attachments.reduce((total, item) => total + (item.kind === "image" ? 1 : 0), 0);
}

/** The one sentence both gates use, so an intake refusal and a refused send
 * describe the same cap in the same words. */
export function tooManyImagesMessage(): string {
  return t("composer.error.tooManyImages", { count: IMAGE_MAX_COUNT });
}

/** Build the image uploader for one composer's keyed draft. Chips land in
 * the durable draft itself (the caller returns null so intake loops do not
 * append a duplicate), which also makes this safe after its Composer
 * unmounts. The gate counts that draft synchronously before the optimistic
 * chip is appended, so images arriving in parallel cannot pass one another. */
export function createComposerImageUploader(
  draftId: string,
): (file: File) => Promise<Attachment | null> {
  return async (file: File): Promise<Attachment | null> => {
    if (imageAttachmentCount(currentDraftAttachments(draftId)) >= IMAGE_MAX_COUNT) {
      throw new Error(tooManyImagesMessage());
    }
    const optimistic = optimisticImageAttachment(file);
    if (!optimistic) return null;
    appendDraftAttachments(draftId, [optimistic]);
    try {
      const completed = await imageAttachmentFromFile(file, optimistic);
      if (!completed) {
        replaceDraftAttachment(draftId, optimistic.id, null);
        releaseAttachmentImagePreview(optimistic);
        return null;
      }
      handoffAttachmentImagePreview(completed.path, completed.previewUrl);
      if (!replaceDraftAttachment(draftId, optimistic.id, completed)) {
        // The user removed the chip while its upload was completing.
        releaseAttachmentImagePreview(completed);
      }
      // The keyed draft already owns the completed attachment; returning it
      // would make intakeFiles append a duplicate chip.
      return null;
    } catch (error) {
      replaceDraftAttachment(draftId, optimistic.id, null);
      releaseAttachmentImagePreview(optimistic);
      throw error;
    }
  };
}
