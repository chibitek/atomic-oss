// Structured chat-completions calls. Assistant content is never parsed as a tool.
export interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  /** Gemini's thought signature (`{ google: { thought_signature } }`): sent back with the call, or Gemini rejects the
   * next round with "Function call is missing a thought_signature". */
  extra_content?: Record<string, unknown>;
}

/** The most tool calls in one completion, and in one ordinary turn. */
export const MAX_CHAT_TOOL_CALLS = 32;

/** How far one turn may go. Working a screen takes a call for every look and
 * every click, so a turn with a computer or browser gets more room. */
export function chatTurnLimits(screen: boolean): { rounds: number; toolCalls: number } {
  return screen ? { rounds: 100, toolCalls: 200 } : { rounds: 16, toolCalls: MAX_CHAT_TOOL_CALLS };
}
const MAX_ARGUMENT_CHARS = 256_000;

export class ChatProtocolError extends Error {}

export function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

/** A chat-completions response body, or one streamed chunk of it. */
export interface CompletionJson {
  model?: string;
  id?: string;
  choices?: Array<{
    index?: number;
    message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown; reasoning_details?: unknown; tool_calls?: unknown; function_call?: unknown };
    delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown; reasoning_details?: unknown; tool_calls?: unknown; function_call?: unknown };
    finish_reason?: string | null;
  }>;
  error?: unknown;
  base_resp?: { status_code?: unknown; status_msg?: unknown };
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/** The message of a JSON error body a provider returned with HTTP 200.
 *  MiniMax reports auth, balance, and parameter failures as `base_resp`. */
export function providerError(json: CompletionJson): string | null {
  if (typeof json.error === "string") return json.error;
  const error = object(json.error);
  if (error) return typeof error.message === "string" ? error.message : "unknown error";
  const code = json.base_resp?.status_code;
  if (typeof code === "number" && code !== 0) {
    const msg = typeof json.base_resp?.status_msg === "string" ? json.base_resp.status_msg : "";
    return `upstream error ${code}${msg ? `: ${msg}` : ""}`;
  }
  return null;
}

/** Opaque provider reasoning blocks must keep their original order/signatures.
 * OpenRouter streams the sequence as arrays of blocks, not tool-call deltas. */
export class ChatReasoningDetails {
  readonly blocks: Record<string, unknown>[] = [];
  private chars = 0;

  add(value: unknown): void {
    if (value === undefined || value === null) return;
    if (!Array.isArray(value) || value.some((block) => !object(block))) {
      throw new ChatProtocolError("provider returned invalid reasoning details");
    }
    this.chars += JSON.stringify(value).length;
    if (this.chars > 256_000) throw new ChatProtocolError("provider reasoning details exceeded the size limit");
    this.blocks.push(...value);
  }
}

/** One accumulator per completion: indexes identify deltas; IDs correlate results. */
export class ChatToolCalls {
  private calls: { index: number; call: ChatToolCall }[] = [];
  /** The call each provider index is currently filling. */
  private open = new Map<number, ChatToolCall>();
  private argumentChars = 0;

  add(value: unknown, streaming: boolean): void {
    if (value === undefined || value === null) return;
    if (!Array.isArray(value)) throw new ChatProtocolError("provider returned invalid tool_calls");
    for (const [position, raw] of value.entries()) {
      const delta = object(raw);
      const index = streaming ? delta?.index : position;
      if (!delta || !Number.isInteger(index) || Number(index) < 0 || Number(index) >= MAX_CHAT_TOOL_CALLS) {
        throw new ChatProtocolError("provider returned an invalid tool-call index");
      }
      let call = this.open.get(Number(index));
      // Some Ollama versions send every parallel call whole under index 0. A new
      // id that brings its own function name is the next call; a new id alone is
      // still refused below.
      const nextCall = streaming && call?.id && typeof delta.id === "string" && delta.id !== call.id && Boolean(object(delta.function)?.name);
      if (!call || nextCall) {
        if (this.calls.length >= MAX_CHAT_TOOL_CALLS) throw new ChatProtocolError("tool-call limit reached");
        call = { id: "", type: "function", function: { name: "", arguments: "" } };
        this.calls.push({ index: Number(index), call });
        this.open.set(Number(index), call);
      }
      if (delta.type !== undefined && delta.type !== "function") throw new ChatProtocolError("unsupported tool-call type");
      if (delta.id !== undefined) {
        if (typeof delta.id !== "string" || !delta.id || delta.id.length > 256 || (call.id && call.id !== delta.id)) {
          throw new ChatProtocolError("provider changed or omitted a tool-call ID");
        }
        call.id = delta.id;
      }
      if (delta.function !== undefined) {
        const fn = object(delta.function);
        if (!fn) throw new ChatProtocolError("provider returned an invalid tool-call function");
        for (const field of ["name", "arguments"] as const) {
          if (fn[field] === undefined) continue;
          if (typeof fn[field] !== "string") throw new ChatProtocolError("provider returned invalid tool-call arguments or name");
          call.function[field] += fn[field];
          if (field === "arguments") this.argumentChars += fn[field].length;
        }
      }
      const extra = object(delta.extra_content);
      if (extra) {
        call.extra_content = extra;
        this.argumentChars += JSON.stringify(extra).length;
      }
      if (call.function.name.length > 64 || this.argumentChars > MAX_ARGUMENT_CHARS) {
        throw new ChatProtocolError("provider tool calls exceeded the size limit");
      }
    }
  }

  finish(reason: string | null, malformedFrame: boolean): ChatToolCall[] {
    const calls = this.calls.toSorted((a, b) => a.index - b.index).map(({ call }) => call);
    if (malformedFrame) throw new ChatProtocolError("provider stream contained a malformed completion frame");
    if (reason === "function_call") throw new ChatProtocolError("legacy function_call is unsupported; use structured tool_calls");
    if (reason === "tool_calls" && !calls.length) throw new ChatProtocolError("provider ended for tool calls without a complete call");
    if (!calls.length) return calls;
    if (reason !== null && reason !== "tool_calls" && reason !== "stop") {
      throw new ChatProtocolError("provider tool calls were truncated or malformed");
    }
    const ids = new Set<string>();
    for (const call of calls) {
      if (!call.id || ids.has(call.id) || !/^[A-Za-z0-9_-]{1,64}$/.test(call.function.name)) {
        throw new ChatProtocolError("provider returned an incomplete or duplicate tool call");
      }
      ids.add(call.id);
    }
    return calls;
  }
}

/** Token totals from an OpenAI-style `usage` block, with the request's price
 * in US dollars when the provider reports one (OpenRouter's `usage.cost`). */
export function chatUsage(usage: { prompt_tokens?: number; completion_tokens?: number; cost?: unknown } | undefined): { input: number; output: number; cost?: number } | null {
  if (!usage) return null;
  const cost = typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0 ? usage.cost : undefined;
  return { input: usage.prompt_tokens ?? 0, output: usage.completion_tokens ?? 0, ...(cost !== undefined ? { cost } : {}) };
}
