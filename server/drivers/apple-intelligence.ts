// Apple Intelligence: Apple's on-device model, through the Atomic
// Intelligence helper (server/apple-intelligence.ts). Free, offline and
// private, but its context is 8K tokens, so it is a plain chat engine: no
// tools, MCP or delegation, and each turn carries only the instructions and
// the most recent messages that fit.
import { z } from "zod";
import type { ModelCatalog, ProviderDriver, ProviderInstance, RuntimeEvent, RuntimeEventListener, SendTurnInput } from "../contracts.ts";
import { newEventId, newId } from "../contracts.ts";
import {
  createIntelligenceClient, IntelligenceError, intelligenceErrorMessage, resolveIntelligenceHelper,
  type IntelligenceAvailability, type IntelligenceClient, type IntelligenceRequest,
} from "../apple-intelligence.ts";

export const APPLE_ON_DEVICE_MODEL = "apple-on-device";
const MODELS: ModelCatalog = {
  default: APPLE_ON_DEVICE_MODEL,
  options: [{ id: APPLE_ON_DEVICE_MODEL, label: "Apple on-device model", contextWindow: 8192 }],
};

/** Input budget in tokens, estimated at 4 characters a token. */
export const INPUT_TOKEN_BUDGET = 6000;
/** Room left for the reply inside the model's context. */
export const REPLY_TOKENS = 1500;
const CHARS_PER_TOKEN = 4;

export const estimateTokens = (text: string) => Math.ceil(text.length / CHARS_PER_TOKEN);

const clip = (text: string, tokens: number) => {
  const chars = Math.max(0, tokens * CHARS_PER_TOKEN);
  return text.length <= chars ? text : `${text.slice(0, Math.max(0, chars - 1))}…`;
};

/** The input budget for a model with this context: 6000 tokens, less when
 * the context cannot also hold a full reply. */
export function inputBudget(contextSize: number): number {
  if (!contextSize) return INPUT_TOKEN_BUDGET;
  return Math.max(1000, Math.min(INPUT_TOKEN_BUDGET, contextSize - REPLY_TOKENS - 200));
}

export interface ShapedRequest extends IntelligenceRequest {
  /** Transcript messages left out, oldest first. */
  dropped: number;
}

/** One turn as the helper takes it. Instructions get at most half the
 * budget; the new message always goes in; earlier messages follow newest
 * first while they fit, and the oldest are dropped. */
export function shapeRequest(
  turn: Pick<SendTurnInput, "system" | "transcript" | "text">,
  budget: number = INPUT_TOKEN_BUDGET,
): ShapedRequest {
  const instructions = clip(turn.system?.trim() ?? "", Math.floor(budget / 2));
  let remaining = budget - estimateTokens(instructions);
  const latest = clip(turn.text, Math.max(0, remaining - 50));
  remaining -= estimateTokens(latest) + 50;
  const transcript = turn.transcript ?? [];
  const kept: string[] = [];
  let index = transcript.length - 1;
  for (; index >= 0; index--) {
    const message = transcript[index];
    const line = `${message.role === "user" ? "User" : "Assistant"}: ${message.text}`;
    const cost = estimateTokens(line) + 1;
    if (cost > remaining) break;
    kept.unshift(line);
    remaining -= cost;
  }
  const prompt = kept.length
    ? `Here is our conversation so far:\n\n${kept.join("\n\n")}\n\nUser: ${latest}\n\nAssistant:`
    : latest;
  return { instructions, prompt, maxTokens: REPLY_TOKENS, dropped: index + 1 };
}

/** The engine's status for a helper answer. */
export function availabilitySnapshot(availability: IntelligenceAvailability) {
  if (availability.available) return { state: "available" as const, authenticated: true, version: null };
  return { state: "unavailable" as const, reason: intelligenceErrorMessage(availability.reason ?? "unavailable") };
}

const configSchema = z.object({}).passthrough();
type AppleIntelligenceConfig = z.output<typeof configSchema>;

export interface AppleIntelligenceDeps {
  client?: IntelligenceClient;
}

export function createAppleIntelligenceInstance(
  input: { instanceId: string; displayName: string | undefined; enabled: boolean },
  deps: AppleIntelligenceDeps = {},
): ProviderInstance {
  const client = deps.client ?? createIntelligenceClient({ command: resolveIntelligenceHelper() });
  const listeners = new Set<RuntimeEventListener>();
  const active = new Map<string, { abort: AbortController; turnId: string; done: Promise<void> }>();
  const emit = (event: RuntimeEvent) => {
    for (const listener of Array.from(listeners)) listener(event);
  };
  const base = (threadId: string, turnId: string) => ({
    eventId: newEventId(), provider: "appleIntelligence", threadId, turnId, createdAt: new Date().toISOString(),
  });

  const sendTurn = async (turn: SendTurnInput) => {
    if (active.has(turn.threadId)) throw new Error("a turn is already running on this thread");
    const availability = await client.availability();
    if (!availability.available) throw new IntelligenceError(availability.reason ?? "unavailable");
    const turnId = newId();
    const abort = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    active.set(turn.threadId, { abort, turnId, done });
    emit({ ...base(turn.threadId, turnId), type: "turn.started" });
    emit({ ...base(turn.threadId, turnId), type: "session.started", sessionId: null, model: APPLE_ON_DEVICE_MODEL });
    void (async () => {
      let ok = false;
      let failure: string | undefined;
      try {
        const request = shapeRequest(turn, inputBudget(availability.contextSize));
        const text = await client.stream(request, (delta) =>
          emit({ ...base(turn.threadId, turnId), type: "content.delta", streamKind: "assistant_text", delta }), abort.signal);
        if (!text.trim()) throw new Error("Apple Intelligence returned an empty response.");
        emit({ ...base(turn.threadId, turnId), type: "item.completed", itemType: "assistant_text", text });
        ok = true;
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      } finally {
        const interrupted = abort.signal.aborted;
        if (failure && !interrupted) emit({ ...base(turn.threadId, turnId), type: "runtime.error", message: failure, terminal: true });
        active.delete(turn.threadId);
        emit({ ...base(turn.threadId, turnId), type: "turn.completed", ok: ok && !interrupted,
          stopReason: interrupted ? "interrupted" : ok ? null : "error", cost: null });
        resolveDone();
      }
    })();
    return { turnId };
  };

  const stopAll = async () => {
    const turns = [...active.values()];
    for (const turn of turns) turn.abort.abort();
    await Promise.all(turns.map((turn) => turn.done));
  };

  return {
    instanceId: input.instanceId,
    driverKind: "appleIntelligence",
    displayName: input.displayName,
    enabled: input.enabled,
    models: MODELS,
    snapshot: async () => availabilitySnapshot(await client.availability()),
    adapter: {
      provider: "appleIntelligence",
      capabilities: { sessionModelSwitch: "unsupported", chatOnly: true },
      sendTurn,
      interruptTurn: async (threadId, turnId) => {
        const turn = active.get(threadId);
        if (!turn || (turnId && turn.turnId !== turnId)) return;
        turn.abort.abort();
        await turn.done;
      },
      respondToRequest: async () => "unavailable",
      hasSession: (threadId) => active.has(threadId),
      stopAll,
      onEvent: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    generateText: async (prompt, { signal } = {}) => {
      const availability = await client.availability();
      if (!availability.available) throw new IntelligenceError(availability.reason ?? "unavailable");
      return client.respond({ instructions: "", prompt: clip(prompt, inputBudget(availability.contextSize)), maxTokens: REPLY_TOKENS }, signal);
    },
    dispose: async () => {
      await stopAll();
      listeners.clear();
      client.dispose();
    },
  };
}

export const AppleIntelligenceDriver: ProviderDriver<AppleIntelligenceConfig> = {
  driverKind: "appleIntelligence",
  metadata: { displayName: "Apple Intelligence (on this Mac)", access: "custom" },
  models: MODELS,
  install: {
    // A step in System Settings, not something to run in a terminal.
    instructions: "Turn on Apple Intelligence in System Settings → Apple Intelligence & Siri.",
  },
  decodeConfig: (raw) => configSchema.parse(raw ?? {}),
  defaultConfig: () => ({}),
  create: async (input) => createAppleIntelligenceInstance(input),
};
