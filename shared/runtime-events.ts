/** Canonical runtime-event shapes, as they ride the live wire and the
 * inspector log. Single home in shared/ so the server contracts, the client
 * store, and the inspector panel cannot drift; server/contracts.ts and
 * server/thread-events.ts re-export these under their historical names. */
import type { AskQuestion } from "./ask-question.ts";
import type { EngineFailoverReason, ModelClass } from "./engine-tiers.ts";
import type { GodModeHardLimit } from "./god-mode-run.ts";

export type DriverKind = string;
export type InstanceId = string;
export type ThreadId = string;
export type TurnId = string;

export interface ModelVariantOption {
  id: string;
  label: string;
}

export interface ModelVariantState {
  options: ModelVariantOption[];
  currentValue?: string;
}

// Subset of upstream's 49-member ProviderRuntimeEvent union — the ~12 types
// the recipe says to start with, sharing one base. `raw` carries the
// native protocol message when a consumer needs to see behind the
// normalization.
export interface RuntimeEventBase {
  eventId: string;
  provider: DriverKind;
  providerInstanceId?: InstanceId;
  threadId: ThreadId;
  createdAt: string;
  turnId?: TurnId;
  itemId?: string;
  requestId?: string;
  raw?: { source: string; payload: unknown };
  /** Text the provider's own client produced instead of the model (an API
   * error it reports as a reply). Rendered like any other item, but not a
   * sign that the model received or acted on the prompt. */
  synthetic?: boolean;
}

export type RuntimeEvent = RuntimeEventBase &
  (
    | {
        type: "session.started"; sessionId: string | null; model?: string | null;
        modelEvidenceLevel?: "session-reported" | "requested-only" | "unknown";
        /** the provider refused the turn's resumeCursor and this new session
         * was started from the turn's recoveryText */
        rebuilt?: boolean;
      }
    | { type: "model.call"; callId: string }
    | { type: "model.evidence"; callId?: string; model?: string | null; responseId?: string; level: "response-reported" | "session-reported" | "requested-only" | "unknown" }
    | { type: "session.model-variants"; model: string; variants: ModelVariantState }
    | {
        /** The engine refused the model this turn asked for (gone from its
         * catalog, unknown id), so the same turn continues on `model`: a
         * quiet note in the thread and an incident to the Chief, never a
         * stopped turn. */
        type: "session.model-fallback";
        requested: string;
        model: string;
        /** what the engine answered, bounded */
        reason: string;
      }
    | { type: "session.exited"; reason?: string }
    | { type: "turn.started" }
    | {
        type: "turn.retrying";
        /** 1-based: the retry about to be launched (1 = first relaunch). */
        attempt: number;
        delayMs: number;
        /** Why this failure was judged retry-worthy (classifyError's reason). */
        reason: string;
      }
    | {
        /** The turn's engine ran out of its usage allowance, was signed
         * out, or went fully silent, so the harness rested it and is running the same turn on the
         * next engine (docs/chibitek/engine-tiers.md, "Automatic failover").
         * Recorded for the inspector and the turn's details, and shown as
         * the engine-switch banner (src/lib/engine-switch.ts, iOS
         * EngineSwitch) unless the person turned it off: never a chat
         * message or notification. */
        type: "turn.engine_failover";
        reason: EngineFailoverReason;
        from: { instanceId: string; model: string; label: string };
        to: { instanceId: string; model: string; label: string };
        /** When the engine it left rests until (epoch ms). */
        restingUntil: number;
        /** 1-based: the first switch in this turn is 1. */
        attempt: number;
        /** The new engine's model class (docs/chibitek/engine-tiers.md,
         * "Model classes"); the same as the old one's unless it dropped. */
        toClass?: ModelClass;
        /** The new engine is in another class than the turn asked for (the
         * next subscription the person has, below or above it). */
        droppedClass?: boolean;
      }
    | {
        /** The opt-in Jev answer check ran after a turn that silent failover
         * had moved (docs/chibitek/engine-tiers.md, "Answer checks with
         * Jev"). Recorded for the inspector, the turn's details and the
         * usage ledger; the chat adds nothing. */
        type: "turn.answer_check";
        decision: "keep" | "rerun" | "skipped";
        /** Why it was skipped, or "no_rung" when a rerun had nowhere to go. */
        reason?: string;
        /** Jev's probability that the reply addresses the request. */
        probability?: number;
        threshold: number;
        latencyMs: number;
        costUsd: number;
        /** The versioned Jev model that answered. */
        model?: string;
        rerunTo?: { instanceId: string; model: string; label: string };
      }
    | {
        type: "turn.completed";
        ok: boolean;
        stopReason?: string | null;
        cost?: number | null;
        denials?: string[];
        /** THIS turn's token total, as the provider reports it at the end.
         * The one figure the harness accumulates — thread.token-usage.updated
         * is a live indicator whose meaning differs per driver (a per-call
         * delta, a thread total, a per-step figure) and must never be summed. */
        usage?: { input: number; output: number; cachedInput?: number };
      }
    | {
        type: "turn.wait_started";
        /** The computer resource this turn queued behind (e.g. "computer:box:bx_…"). */
        resource: string;
        /** Who held the computer when the wait began, if the holder was known. */
        holder?: { name: string; task?: string };
      }
    | {
        type: "turn.wait_ended";
        resource: string;
        holder?: { name: string; task?: string };
        /** How long the turn actually waited. */
        waitedMs: number;
        /** acquired: the claim landed; stopped: the turn was stopped or
         * cancelled while waiting; gave_up: the wait ceiling fired. */
        outcome: "acquired" | "gave_up" | "stopped";
      }
    | {
        type: "item.started";
        itemType: "tool" | "reasoning";
        title?: string;
        /** The shell command the call runs, on one redacted line of at most
         * 200 characters, for the chip and the Verify card. Absent for calls
         * that run no command (a Read, a fetch). */
        summary?: string;
        /** Bounded, redacted display preview; never raw tool arguments. */
        input?: string;
      }
    | { type: "item.updated"; itemType: "tool" | "reasoning"; tokens?: number | null }
    | { type: "item.completed"; itemType: "tool"; ok: boolean; output?: string }
    | { type: "item.completed"; itemType: "assistant_text"; text: string }
    /** Provider-generated raster bytes. This event is folded into the
     * private attachment store and is never forwarded to renderer SSE: a
     * multi-megabyte base64 result belongs in one durable message URL, not
     * duplicated through every connected window. */
    | { type: "item.completed"; itemType: "assistant_image"; data: string; alt?: string }
    | { type: "content.delta"; streamKind: "assistant_text" | "reasoning_text"; delta: string }
    | {
        type: "request.opened";
        requestType: "permission" | "question";
        tool: string;
        summary: string;
        choices?: string[];
        /** A provider's structured ask (Claude's AskUserQuestion): the whole
         * set of questions, each with its own options, so the card can offer
         * them instead of an Allow/Deny a person cannot answer. */
        questions?: AskQuestion[];
        approvalScope?: "local-computer";
        /** Provider asks to widen its configured sandbox. Only explicit Full
         * access may answer this automatically; Auto/remembered grants may not. */
        requiresExplicitApproval?: boolean;
        /** GOD MODE's own stop (shared/god-mode-run.ts ownChatStop), found by
         * the driver in the whole input and the turn's folder: `summary` may
         * be cut short. Null: checked, none. Absent: not checked. */
        stop?: GodModeHardLimit | null;
        /** Whether the provider's own automatic reviewer was running when it
         * raised this request. Only providers that can tell set it: Claude
         * reports the effective permission mode in its init frame, and starts
         * in Manual without a word when Auto is unavailable for the model.
         * "inactive" means this ask is not a reviewer's verdict, so the app's
         * own safe-Auto rules may answer it; unset means nobody knows. */
        nativeReview?: "active" | "inactive";
        /** The provider can keep an allow for the rest of its session
         * ("Always allow this session"): Claude through its own suggested
         * permission rules, ACP agents through `allow_always` or the
         * driver's per-session memory. Unset when answers are one-shot. */
        allowSession?: boolean;
        /** Set when the driver knows the ask is one tool of a configured MCP
         * server: which server (its configured name) and tool, and the
         * tool's own annotations when the driver saw its tools/list. `{}`
         * means "seen, and it has no hints"; absent means "not known". The
         * harness may skip the card for a read-only tool (mcp-tool-hints). */
        mcpTool?: {
          server: string;
          tool: string;
          annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
        };
      }
    | {
        type: "request.resolved";
        behavior: "allow" | "deny" | "answer";
        /** who decided: a person, auto mode, the ask's own timeout, the
         * harness (turn ended / settings changed), or nobody — the answerer
         * was already gone and the action never ran */
        source: "user" | "auto" | "timeout" | "system" | "unavailable" | "peer";
        approvalScope?: "local-computer";
      }
    | {
        type: "thread.token-usage.updated"; input: number; output: number; cachedInput?: number;
        /** What the model's window held on the most recent model call — the
         * whole prompt, cache reads included — and the window's size when the
         * driver knows it. The figure that predicts the next message's cost. */
        contextTokens?: number; contextWindow?: number;
      }
    // `setup: true` marks a failure the user fixes by installing or
    // configuring something, not by retrying — the UI offers setup instead.
    // `terminal: true` records failure of the complete turn, rather than a
    // transient error or a legacy provider's diagnostic during cancellation.
    //
    // `failure` is a driver's structured reading of why the engine refused
    // the turn (a provider code), when it has one; the harness reads the
    // message itself otherwise (server/engine-failure.ts).
    //
    // `category` tells every surface (desktop, iPhone) what kind of failure
    // the person is looking at, so a model failure on a reachable computer
    // is never shown as a lost connection.
    | { type: "runtime.error"; message: string; setup?: boolean; terminal?: boolean; failure?: EngineFailoverReason; category?: TurnErrorCategory }
  );

/** What kind of failure a turn error is: the phone could not reach the
 * computer (`connectivity`), the model or provider failed (`provider`), an
 * account needs the person, a sign-in or a new key (`account`), or every
 * engine the bot may use was tried or is resting (`failover_exhausted`). */
export type TurnErrorCategory = "connectivity" | "provider" | "account" | "failover_exhausted";
export const TURN_ERROR_CATEGORIES: readonly TurnErrorCategory[] = ["connectivity", "provider", "account", "failover_exhausted"];

export type RuntimeEventListener = (event: RuntimeEvent) => void;

