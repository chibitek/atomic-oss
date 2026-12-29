// Codex app-server notices that are not part of a turn's reply.
import { commandSummary } from "../tool-summary.ts";

/** The HTTP status Codex reports inside a retry notice's codexErrorInfo
 * ({"responseStreamDisconnected": {"httpStatusCode": 401}}), if any. */
export function codexRetryHttpStatus(info: unknown): number | undefined {
  if (!info || typeof info !== "object" || Array.isArray(info)) return undefined;
  for (const value of Object.values(info as Record<string, unknown>)) {
    const status = value && typeof value === "object" ? (value as Record<string, unknown>).httpStatusCode : undefined;
    if (typeof status === "number") return status;
  }
  return undefined;
}

interface ReviewParams {
  message?: unknown;
  reviewId?: unknown;
  review?: { status?: unknown };
  action?: { type?: unknown; command?: unknown };
}

const NEXT_STEP = "Retry stays Auto. Select Ask for human approval in approval settings.";

/** Reports the failed automatic reviews of one app turn, each once. A timeout
 * warning no review explained is reported when the turn completes. */
export function codexReviewNotices(notify: (message: string) => void) {
  const seen = new Set<string>();
  let warned = false;
  let timedOut = false;
  return {
    handle(method: string, params: ReviewParams): void {
      if (method === "guardianWarning") {
        if (typeof params.message === "string" && /automatic approval review.*timed out/i.test(params.message)) warned = true;
      } else if (method === "turn/completed") {
        if (warned && !timedOut) notify(`Codex automatic review reported a timeout. Check what ran before retrying. ${NEXT_STEP}`);
      } else if (method === "item/autoApprovalReview/completed") {
        const status = params.review?.status;
        if (status !== "timedOut" && status !== "denied") return;
        // Without a reviewId, distinct failures cannot be told from duplicate notifications.
        if (typeof params.reviewId !== "string" || !params.reviewId || seen.has(params.reviewId)) return;
        seen.add(params.reviewId);
        if (status === "timedOut") timedOut = true;
        const command = params.action?.type === "command" ? commandSummary({ command: params.action.command }) : undefined;
        const target = command ? `: "${command.slice(0, 30)}"` : " for the requested action";
        notify(`Codex automatic review ${status === "timedOut" ? "timed out" : "denied"}${target}. Action did not run. ${NEXT_STEP}`);
      }
    },
  };
}
