import type { ApprovalMode } from "../../shared/approval-mode.ts";

// Explicit on start, resume and every turn so elevated permissions never stick.
export function namedApprovalParams(mode: Exclude<ApprovalMode, "custom">): { thread: Record<string, unknown>; turn: Record<string, unknown> } {
  if (mode === "plan") return {
    thread: { approvalPolicy: "never", approvalsReviewer: "user", sandbox: "read-only" },
    turn: { approvalPolicy: "never", approvalsReviewer: "user", sandboxPolicy: { type: "readOnly" } },
  };
  if (mode === "full") {
    return {
      thread: {
        approvalPolicy: "never",
        approvalsReviewer: "user",
        sandbox: "danger-full-access",
      },
      turn: {
        approvalPolicy: "never",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "dangerFullAccess" },
      },
    };
  }
  return {
    thread: {
      approvalPolicy: "on-request",
      approvalsReviewer: mode === "auto" ? "auto_review" : "user",
      sandbox: "workspace-write",
    },
    turn: {
      approvalPolicy: "on-request",
      approvalsReviewer: mode === "auto" ? "auto_review" : "user",
      sandboxPolicy: { type: "workspaceWrite" },
    },
  };
}
