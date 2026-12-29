// Silent automatic failover (docs/chibitek/engine-tiers.md, step 2).
//
// A turn whose engine runs out of its usage allowance, turns out to be
// signed out, goes fully silent, or fails in any other way, is not failed:
// the engine rests and the same turn runs on the next engine of the bot's
// ladder, and on the one after that, until an engine answers or none is left
// (Erick, 2026-11-22: "if it fails for any reason, just go to the next one").
// No chat message is added; the client shows a small banner that fades
// (src/lib/engine-switch.ts).
//
// Modelled on OpenRouter's routing (docs/chibitek/engine-tiers.md): any
// error is a reason to try the next candidate, not only the ones we have
// learned to recognise. Recognised failures (a usage limit, a failed or
// dead sign-in, a stall, a rate limit, a reasonless 400) rest the engine
// for as long as that cause lasts; anything else is `provider_error`, which
// rests it briefly (a circuit breaker) so it is not hammered. A failure only
// the person can end (server/permanent-failure.ts: a dead key, a plan
// without access, a retired model) is marked `permanent` here, whatever read
// it, and rests the engine until it works again. Every error an
// engine reports while its turn is watched is held, so the person never sees
// a provider's raw words for a failure the next engine recovers from.
// This module is the part that watches a turn's events:
//
//   - While a turn is tracked, the engine's own report of the limit (a
//     runtime.error, or the text a CLI prints in place of a reply, which the
//     drivers mark `synthetic`) is held back instead of delivered. So is a
//     reply that starts the way an agent's billing error does (Hermes answers
//     "Billing or credits exhausted: HTTP 402: ..." as ordinary text and ends
//     the turn as a success): it waits until the reply is complete, and if it
//     is that error, with no tool run, the turn counts as failed.
//   - When the turn completes failed with a held (or recognisable) limit,
//     `onFailure` decides: it either moves the turn to another engine, and
//     returns the one record that says so (turn.engine_failover), or it stops
//     the turn with one plain line naming the resting engines.
//   - A turn that ends any other way gets everything it held, in order.
//
// The server wires `onFailure` to the ladder, the resting store and
// startTurn (server/index.ts); everything here is pure bookkeeping.
import type { BotTier, EngineMode, LadderEntry, ModelClass } from "../shared/engine-tiers.ts";
import { newEventId, type ModelSelection, type RuntimeEvent } from "./contracts.ts";
import { classifyEngineFailure, statedReset, type EngineFailure } from "./engine-failure.ts";
import { isPermanentFailure } from "./permanent-failure.ts";
import { redactSecretsInText } from "../shared/redact.ts";
import { decoratedReplyFailure, mayBeDecoratedReplyFailure, mayBeQuotaPage, quotaPageReply } from "./quota-page.ts";
import { hermesReplyFailure } from "./hermes-reply-failure.ts";

/** The loop guard, not a budget: a turn moves on until an engine answers or
 * every engine it may use has failed or is resting. Each engine is tried at
 * most once per turn (`tried`), so the walk always ends; this bounds it at
 * the longest ladder (MAX_LADDER_LENGTH). The two-try cap that stood here
 * (2026-10-26) stopped turns with a dozen ready engines left. */
export const MAX_ENGINES_WALKED = 24;

/** Whether a turn has walked as many engines as the guard allows. */
export const triesSpent = (tried: ReadonlySet<string> | readonly string[]): boolean => [...tried].length >= MAX_ENGINES_WALKED;

type TurnCompleted = Extract<RuntimeEvent, { type: "turn.completed" }>;

export interface FailoverTurn {
  threadId: string;
  botId: string;
  /** The harness dispatch generation this attempt belongs to. */
  generation: string;
  /** The engine instance this attempt runs on; its events are watched. */
  instanceId: string;
  /** When this attempt was dispatched (epoch ms), for the switch's log line. */
  startedAt: number;
  turnId?: string;
  /** Events held back until the turn's outcome is known. */
  held: RuntimeEvent[];
  /** The first usage limit or sign-in failure the engine reported. */
  failure?: EngineFailure & { message: string; setup?: boolean };
  /** Model text streamed since the last completed text item: an answer the
   * engine was in the middle of when it stopped. */
  partial: string;
  /** Reply text held while it may still be an agent's billing error. */
  pending: RuntimeEvent[];
  pendingText: string;
  /** The turn delivered model text, or ran a tool: a billing error is then
   * no longer its whole reply. */
  said: boolean;
  tools: boolean;
  /** The failure is the agent's reply itself; the turn it ended "ok" failed. */
  replyFailure?: boolean;
  /** The engine's last error words, for a failure no pattern recognised. */
  lastError?: string;
  /** The CLI printed its own error in place of a reply (`synthetic`) before
   * anything else reached the person: the turn has no answer, however the
   * CLI ended it. */
  syntheticReply?: boolean;
}

type RouteEngine = { instanceId: string; driverKind: string; snapshot: { account?: { email?: string; organization?: string } } };
const accountOf = (engine: RouteEngine) => engine.snapshot.account?.email ?? engine.snapshot.account?.organization;

/** Another instance of the same engine on the same account (or on none): it
 * sends a model down the route a failure just broke (two OpenCode instances
 * share one install's OpenRouter key), so it is no way out of that failure.
 * Engines signed in to different accounts (two Claude logins) never match.
 * ponytail: instances on no named account with separate keys for the same
 * model id also match; compare their keys' homes if that ever bites. */
export const sameRoute = (a: RouteEngine, b: RouteEngine): boolean =>
  a.instanceId !== b.instanceId && a.driverKind === b.driverKind && accountOf(a) === accountOf(b);

/** Whether the model rests on this engine, or on a twin of it (sameRoute)
 * that last failed on that very model. */
export function restingOnRoute<C extends RouteEngine>(candidate: C, model: string | undefined,
  candidates: readonly C[], restOf: (entry: C) => { model?: string } | undefined): boolean {
  if (restOf(candidate)) return true;
  return Boolean(model) && candidates.some((other) => sameRoute(other, candidate) && restOf(other)?.model === model);
}

/** What the engine said when it ended a turn failed without any words. */
export const NO_ANSWER_FAILURE = "The engine ended the turn without an answer.";

/** Any failure counts: a failed end that no pattern recognises is a
 * provider_error, whether or not part of the answer or a tool run already
 * reached the person (the next engine continues from there, told what was
 * said and which actions ran, as for a usage limit) and whether or not the
 * engine said why. */
function unrecognisedFailure(turn: FailoverTurn): FailoverTurn["failure"] {
  return { kind: "provider_error", message: turn.lastError ?? NO_ANSWER_FAILURE };
}

// The request itself was too big for the model's context window: Anthropic
// "prompt is too long", OpenAI "context_length_exceeded" / "maximum context
// length", Codex's "model_context_window_exceeded" stop, Gemini "The input
// token count (N) exceeds the maximum number of tokens allowed".
const CONTEXT_OVERFLOW = /\bprompt is too long\b|\bcontext[_ ]length[_ ]exceeded\b|\bmaximum context length\b|\bmodel_context_window_exceeded\b|\bcontext window (?:exceeded|is full)\b|\bexceeds? (?:the )?(?:model'?s? )?context window\b|\binput token count\b[^.]{0,60}\bexceeds the maximum number of tokens\b/i;

/** Whether a failure is this request's fault, not the engine's: it
 * overflowed the model's context window. The turn still moves (the next
 * engine may have a larger window), but nothing rests: a rest would bench
 * the engine for every other thread over one oversized request. */
export function isRequestScoped(failure: FailoverTurn["failure"], stopReason?: string | null): boolean {
  return failure?.kind === "provider_error" && [failure.message, stopReason].some((text) => Boolean(text) && CONTEXT_OVERFLOW.test(text!));
}

/** Stops that must not dispatch the request again: cancellation, a broken
 * checkpoint whose accepted prompt may already have executed actions, and a
 * turn ended over denied tool runs (tool_error): another engine must not
 * settle a turn the person refused.
 * The next explicit turn rebuilds that checkpoint from retained history. */
const NOT_A_PROVIDER_FAILURE = new Set(["interrupted", "cancelled", "invalid_checkpoint", "tool_error"]);

export class FailoverGate {
  private readonly turns = new Map<string, FailoverTurn>();
  private readonly onFailure: (turn: FailoverTurn, completion: TurnCompleted) => RuntimeEvent[];
  private readonly now: () => number;

  constructor(onFailure: (turn: FailoverTurn, completion: TurnCompleted) => RuntimeEvent[], now: () => number = () => Date.now()) {
    // Every failed turn leaves through here, so this is where a failure is
    // marked permanent, however it was read on the way.
    this.onFailure = (turn, completion) => onFailure(turn.failure && !turn.failure.permanent && isPermanentFailure(turn.failure.kind, turn.failure.message)
      ? { ...turn, failure: { ...turn.failure, permanent: true } } : turn, completion);
    this.now = now;
  }

  /** Watch this attempt. A newer attempt on the same thread replaces it. */
  track(entry: { threadId: string; botId: string; generation: string; instanceId: string }): void {
    this.turns.set(entry.threadId, { ...entry, startedAt: this.now(), held: [], partial: "", pending: [], pendingText: "", said: false, tools: false });
  }

  /** Stop watching: the attempt never dispatched, or the thread is gone.
   * With a generation, only that attempt. Returns what it held. */
  untrack(threadId: string, generation?: string): RuntimeEvent[] {
    const turn = this.turns.get(threadId);
    if (!turn || (generation !== undefined && turn.generation !== generation)) return [];
    this.turns.delete(threadId);
    return turn.held;
  }

  tracked(threadId: string): FailoverTurn | undefined {
    return this.turns.get(threadId);
  }

  /** What to deliver for one published event, in order: usually the event
   * itself; nothing while it is held; at the end of a turn, whatever the
   * outcome calls for. */
  filter(event: RuntimeEvent): RuntimeEvent[] {
    const turn = this.turns.get(event.threadId);
    if (!turn || event.providerInstanceId !== turn.instanceId) return [event];
    if (turn.turnId && event.turnId && event.turnId !== turn.turnId) return [event];
    switch (event.type) {
      case "turn.started":
        turn.turnId ??= event.turnId;
        return [event];
      case "content.delta": {
        if (event.streamKind !== "assistant_text") return [event];
        if (event.synthetic) {
          turn.held.push(event);
          return [];
        }
        // Hermes terminal copy arrives whole, even after progress or tools.
        // Hold leading whitespace before real text arrives so a leading newline/space
        // never flips turn.said before a provider refusal or quota page streams in.
        const buffered = turn.pendingText + event.delta;
        if (hermesReplyFailure(buffered) !== null || (!turn.said && !turn.tools && (!/\S/.test(buffered) || mayBeDecoratedReplyFailure(buffered))) ||
            mayBeQuotaPage(buffered)) {
          turn.pending.push(event);
          turn.pendingText = buffered;
          return [];
        }
        const released = release(turn);
        turn.partial += event.delta;
        turn.said = true;
        return [...released, event];
      }
      case "item.started":
        if (event.itemType !== "tool") return [event];
        turn.tools = true;
        return [...release(turn), event];
      case "item.completed": {
        if (event.itemType === "tool") {
          turn.tools = true;
          return [...release(turn), event];
        }
        if (event.itemType !== "assistant_text") return [event];
        if (!event.synthetic) {
          const failure = hermesReplyFailure(event.text, this.now()) ?? (turn.said || turn.tools ? quotaPageReply(event.text, this.now()) : decoratedReplyFailure(event.text, this.now()));
          if (failure) {
            turn.held.push(...turn.pending, event);
            turn.pending = [];
            turn.pendingText = "";
            turn.failure ??= { ...failure, message: event.text };
            turn.replyFailure = true;
            return [];
          }
          const released = release(turn);
          turn.said = true;
          turn.partial = "";
          return [...released, event];
        }
        turn.held.push(event);
        const failure = classifyEngineFailure(event.text, this.now());
        if (failure) turn.failure ??= { ...failure, message: event.text };
        // Claude Code's "API Error: Connection error." after its own retries
        // matched no pattern, and no runtime.error came with it: the turn
        // ended with that line as its reply instead of moving.
        if (!turn.said && !turn.tools) {
          turn.syntheticReply = true;
          turn.lastError ??= event.text;
        }
        return [];
      }
      case "runtime.error": {
        // Every error is held until the turn's outcome is known: a turn the
        // next engine finishes never shows the first engine's error, and a
        // turn that ends well gets its warnings back in order.
        turn.held.push(event);
        // A terminal report is the driver saying the whole turn failed (the
        // chat runtime's "fetch failed", Muse Code's provider error): it moves
        // the turn like any other while nothing has reached the person. It
        // used to stop failover outright, so a network or provider outage on
        // those engines never moved to the next engine of the class.
        if (event.message) turn.lastError = event.message;
        // A structured failure still carries the provider's words: its reset
        // is read from them as from any other report (and whether it is
        // permanent, when the turn ends: see the constructor).
        const failure = event.failure
          ? { kind: event.failure, ...(event.failure === "usage_limited" ? statedReset(event.message, this.now()) : {}) }
          : classifyEngineFailure(event.message, this.now());
        if (failure) turn.failure ??= { ...failure, message: event.message, ...(event.setup ? { setup: true } : {}) };
        return [];
      }
      case "turn.completed": {
        this.turns.delete(event.threadId);
        if (turn.replyFailure && !NOT_A_PROVIDER_FAILURE.has(event.stopReason ?? "")) {
          // It ended "ok", but its terminal reply was the provider's refusal.
          return this.onFailure(turn, { ...event, ok: false, stopReason: event.stopReason ?? turn.failure!.kind });
        }
        if (event.ok && turn.syntheticReply && !turn.said && !turn.tools && turn.lastError) {
          // It ended "ok" with only the CLI's own error line: not an answer.
          const failure = turn.failure ?? { kind: "provider_error" as const, message: turn.lastError };
          return this.onFailure({ ...turn, failure }, { ...event, ok: false, stopReason: event.stopReason ?? failure.kind });
        }
        const released = release(turn);
        const failure = event.ok || NOT_A_PROVIDER_FAILURE.has(event.stopReason ?? "") ? undefined
          : turn.failure ?? stopReasonFailure(event.stopReason, this.now()) ?? unrecognisedFailure(turn);
        if (!failure) return [...released, ...turn.held, event];
        return this.onFailure({ ...turn, failure }, event);
      }
      default:
        return [event];
    }
  }
}

/** Deliver reply text held while it might have been a billing error: it
 * was not. */
function release(turn: FailoverTurn): RuntimeEvent[] {
  if (!turn.pending.length) return [];
  const out = turn.pending;
  turn.partial += turn.pendingText;
  turn.said = true;
  turn.pending = [];
  turn.pendingText = "";
  return out;
}

function stopReasonFailure(stopReason: string | null | undefined, now: number): FailoverTurn["failure"] {
  const failure = stopReason ? classifyEngineFailure(stopReason, now) : null;
  return failure ? { ...failure, message: stopReason! } : undefined;
}

/** What the next engine is told when the engine before it had already
 * answered part of the turn or run tools: the person has seen that part, and
 * the actions happened. It is sent with the person's request, never instead
 * of it, and no tool is ever run again by the harness. */
export function continuationNote(partial: readonly string[], actions: readonly string[], refused: readonly string[] = []): string {
  // `actions` lists every tool call, a refused one too: it never ran.
  const tools = [...actions];
  for (const name of refused) if (tools.includes(name)) tools.splice(tools.lastIndexOf(name), 1);
  const said = partial.map((text) => text.trim()).filter(Boolean).join("\n\n");
  if (!said && tools.length === 0 && refused.length === 0) return "";
  const lines = ["[Atomic: the engine that started this turn stopped partway, and you are continuing the same turn."];
  if (said) lines.push("The person has already seen this part of the answer:", '"""', said.slice(0, 8_000), '"""');
  if (tools.length) lines.push(`These actions already ran and their effects stand, so do not run them again: ${[...new Set(tools)].slice(0, 30).join(", ")}.`);
  if (refused.length) lines.push(`These actions were refused and did not run, so do not try them again or work around the refusal: ${[...new Set(refused)].slice(0, 30).join(", ")}.`);
  lines.push("Continue from where it stopped, without repeating what was already said.]");
  return lines.join("\n");
}

/** One log line per switch: why, from which engine to which, how long the
 * failed attempt ran, and the start of what the engine said. Secrets are
 * masked before the cut, so a key is never left half-printed, and the words
 * are quoted on one line. */
export function failoverLogLine(turn: Pick<FailoverTurn, "threadId" | "startedAt" | "failure">, from: string, to: string, attempt: number,
  where = "", now = Date.now()): string {
  const said = redactSecretsInText(turn.failure?.message ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  return `[omb-failover] ${where}thread=${turn.threadId} ${turn.failure?.kind}: ${from} -> ${to} (attempt ${attempt}, ${Math.max(0, now - turn.startedAt)}ms) ${JSON.stringify(said)}`;
}

/** Where the person fixes an account's sign-in or key. */
export const ACCOUNTS_HINT = "Fix it in Settings > AI & accounts.";

/** The one line a turn stops with when every engine it may use is resting.
 * It names each engine and why, in the person's terms: never a setting or an
 * environment variable, never the provider's raw words. `computer` names the
 * engines passed over because they cannot work on the turn's "Works on"
 * place (`place`, "this computer"). When an account needs the person (a
 * sign-in, an expired key), the line says where to fix it. */
export function restingLine(engines: ReadonlyArray<{ label: string; until: number; needsSignIn?: boolean; keyExpired?: boolean; notResponding?: boolean }>, formatTime: (at: number) => string,
  computer?: { place: string; engines: readonly string[]; signedOut?: readonly string[]; unavailable?: readonly string[] }, options: { capped?: boolean } = {}): string {
  const seen = new Set<string>();
  const listed = engines.filter((engine) => !seen.has(engine.label) && seen.add(engine.label));
  const parts = listed.map((engine) => (engine.keyExpired ? `${engine.label}'s API key has expired`
      : engine.needsSignIn ? `${engine.label} needs sign-in`
      : engine.notResponding ? `${engine.label} is not responding`
      : `${engine.label} is resting until ${formatTime(engine.until)}`));
  // Engines that could work on the place but were passed over before any
  // rest was read: signed out, or not ready on this computer. Named so the
  // line never hides a way back (an engine one sign-in away).
  const fresh = (labels: readonly string[] | undefined) => (labels ?? []).filter((label) => !seen.has(label) && seen.add(label));
  const signedOut = fresh(computer?.signedOut).map((label) => `${label} needs sign-in`);
  const unavailable = fresh(computer?.unavailable).map((label) => `${label} is unavailable`);
  const hint = listed.some((engine) => engine.keyExpired || engine.needsSignIn) || signedOut.length ? ` ${ACCOUNTS_HINT}` : "";
  const cannot = fresh(computer?.engines).map((label) => `${label} can't control ${computer!.place}`);
  // At the walk's guard the capped line says more, unless an engine cannot
  // control the place at all; the passed-over engines are named either way.
  if (cannot.length || ((signedOut.length || unavailable.length) && !options.capped)) {
    return `No engine that can work on ${computer!.place} is free, so this turn stopped: ${[...parts, ...signedOut, ...unavailable, ...cannot].join("; ")}.${hint}`;
  }
  parts.push(...signedOut, ...unavailable);
  // The guard, not an empty ladder: say so, with what each engine hit.
  if (options.capped) {
    return parts.length
      ? `This turn stopped after ${MAX_ENGINES_WALKED} engines failed: ${parts.join(", ")}.${hint}`
      : `This turn stopped after ${MAX_ENGINES_WALKED} engines failed.`;
  }
  if (parts.length === 0) return "No engine is available for this turn, so it stopped.";
  if (parts.length === 1) return `${parts[0]}, and no other engine at the same level is free, so this turn stopped.${hint}`;
  return `Every engine this bot can use is resting, so this turn stopped: ${parts.join(", ")}.${hint}`;
}

/** The engine plan captured when a turn starts, retained across retries. */
export interface EnginePlan {
  tier: BotTier;
  mode: EngineMode;
  modelClass: ModelClass;
  ladder: LadderEntry[];
}

export interface TurnFailover {
  selection: ModelSelection;
  /** Record the engine on the thread (a tier-managed thread), or run this
   * turn on it alone (a pinned bot's stand-in). */
  persist: boolean;
  /** Instances this turn already ran on. */
  tried: string[];
  /** Switches so far in this turn. */
  attempt: number;
  /** The turn's own text, before any continuation note. */
  originalText: string;
  plan: EnginePlan;
}

/** A new harness event about the same provider turn as `event`. */
export const eventBase = (event: RuntimeEvent) => ({
  eventId: newEventId(), provider: event.provider, threadId: event.threadId, createdAt: new Date().toISOString(),
  ...(event.providerInstanceId ? { providerInstanceId: event.providerInstanceId } : {}), ...(event.turnId ? { turnId: event.turnId } : {}),
});

export const restTime = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
