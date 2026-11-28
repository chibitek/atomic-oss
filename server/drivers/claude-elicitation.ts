// MCP elicitation for Claude bots. Claude Code (2.1.270, stream-json input)
// forwards a configured server's `elicitation/create` to its host as
//
//   {"type":"control_request","request_id":"…","request":{"subtype":"elicitation",
//    "mcp_server_name":"addigy","message":"Delete policy X?","requested_schema":{…}}}
//
// and waits for a control_response on stdin. Addigy's hosted server confirms
// every write this way. A plain confirmation becomes a permission card that
// always needs the person (its tool is an elicitation tool: no approval
// mode, remembered grant or reviewer answers it). Anything else is answered
// `cancel` and never filled in (server/mcp-elicitation.ts).
import { newId, type RuntimeEvent } from "../contracts.ts";
import { elicitationAnswer, elicitationConfirm, elicitationSummary, elicitationTool, type ElicitationResult } from "../mcp-elicitation.ts";
import { claudeControlResponse } from "./claude-stdin.ts";

/** How long a confirmation card waits before it goes back as `cancel`. */
export const ELICITATION_TIMEOUT_MS = 15 * 60_000;

type EventBase = Pick<RuntimeEvent, "eventId" | "provider" | "threadId" | "turnId" | "createdAt">;

export interface ClaudeElicitationContext {
  threadId: string;
  turnId: string;
  /** Write one frame to the CLI's stdin (false when it is gone). */
  write(frame: unknown): void;
  /** The session is closing: nothing new is shown. */
  closing: boolean;
}

export type ElicitationDecision = { behavior: string };

export function createClaudeElicitations(deps: {
  emit(event: RuntimeEvent): void;
  base(threadId: string, turnId: string): EventBase;
  timeoutMs?: number;
}) {
  const open = new Map<string, { threadId: string; finish: (allowed: boolean | null, source: "user" | "timeout" | "system") => void }>();
  return {
    /** A control_request frame from the CLI's stdout. True when it was an
     * elicitation (answered now or once the person decides). */
    handle(frame: unknown, ctx: ClaudeElicitationContext): boolean {
      const o = frame as { request_id?: unknown; request?: { subtype?: unknown; mcp_server_name?: unknown } } | null;
      if (!o || o.request?.subtype !== "elicitation") return false;
      if (typeof o.request_id !== "string") return true;
      const controlId = o.request_id;
      const reply = (result: ElicitationResult) => ctx.write(claudeControlResponse(controlId, result));
      const confirm = elicitationConfirm(o.request);
      if (!confirm || ctx.closing) {
        reply({ action: "cancel" });
        return true;
      }
      const server = typeof o.request.mcp_server_name === "string" ? o.request.mcp_server_name : undefined;
      const requestId = newId();
      const finish = (allowed: boolean | null, source: "user" | "timeout" | "system") => {
        if (!open.delete(requestId)) return;
        clearTimeout(timer);
        reply(allowed === null ? { action: "cancel" } : elicitationAnswer(confirm, allowed));
        deps.emit({ ...deps.base(ctx.threadId, ctx.turnId), type: "request.resolved", requestId, behavior: allowed ? "allow" : "deny", source } as RuntimeEvent);
      };
      const timer = setTimeout(() => finish(null, "timeout"), deps.timeoutMs ?? ELICITATION_TIMEOUT_MS);
      timer.unref?.();
      open.set(requestId, { threadId: ctx.threadId, finish });
      deps.emit({
        ...deps.base(ctx.threadId, ctx.turnId),
        type: "request.opened",
        requestId,
        requestType: "permission",
        tool: elicitationTool(server),
        summary: elicitationSummary(server, confirm),
        requiresExplicitApproval: true,
      } as RuntimeEvent);
      return true;
    },
    /** The person's answer to a card, or null when the card is not one of these. */
    respond(threadId: string, requestId: string, decision: ElicitationDecision): "allowed-once" | "rejected" | "unavailable" | null {
      const entry = open.get(requestId);
      if (!entry) return null;
      if (entry.threadId !== threadId) return "unavailable";
      const allowed = decision.behavior === "allow";
      entry.finish(allowed, "user");
      return allowed ? "allowed-once" : "rejected";
    },
    /** The session ended: every open question goes back as "no answer". */
    endThread(threadId: string): void {
      for (const entry of Array.from(open.values())) if (entry.threadId === threadId) entry.finish(null, "system");
    },
  };
}
