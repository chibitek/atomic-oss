// What proves a webhook delivery already started its run, so a retried delivery never starts a second one.
import { z } from "zod";

export const webhookRunReceiptSchema = z.object({
  webhookId: z.string().min(1).max(200),
  deliveryId: z.string().min(1).max(200),
  runId: z.string().min(1),
  acceptedAt: z.number().finite().nonnegative(),
});
export type WebhookRunReceipt = z.infer<typeof webhookRunReceiptSchema>;
export const WEBHOOK_RETRY_WINDOW_MS = 7 * 24 * 60 * 60_000;
export const MAX_WEBHOOK_RECEIPTS = 20_000;
