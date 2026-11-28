// Token counts out of an answer as it passes through the gateway, for the
// usage ledger. Reads only `usage` objects (OpenAI Responses and Chat
// Completions, Anthropic Messages; whole JSON or event stream); message text
// is never kept past the line or body it arrived in.
const MAX_JSON = 4 * 1024 * 1024;
const MAX_LINE = 256 * 1024;

export interface GatewayUsage { input: number; output: number }

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
const record = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null ? value as Record<string, unknown> : null);

function usageIn(value: unknown): GatewayUsage | null {
  const body = record(value);
  const usage = record(body?.usage) ?? record(record(body?.response)?.usage) ?? record(record(body?.message)?.usage);
  if (!usage) return null;
  return { input: count(usage.input_tokens ?? usage.prompt_tokens), output: count(usage.output_tokens ?? usage.completion_tokens) };
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Feed it the answer's bytes; `total()` is the usage the upstream reported, or null. */
export function usageMeter(contentType: string): { push: (chunk: Uint8Array) => void; total: () => GatewayUsage | null } {
  const stream = contentType.includes("event-stream");
  const decoder = new TextDecoder();
  let pending = "";
  let overflow = false;
  let seen: GatewayUsage | null = null;
  const take = (usage: GatewayUsage | null) => {
    if (usage) seen = { input: Math.max(seen?.input ?? 0, usage.input), output: Math.max(seen?.output ?? 0, usage.output) };
  };
  const line = (text: string) => {
    if (text.startsWith("data:") && text.includes("\"usage\"")) take(usageIn(parsed(text.slice(5))));
  };
  return {
    push(chunk) {
      if (overflow) return;
      pending += decoder.decode(chunk, { stream: true });
      if (stream) {
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const text of lines) line(text.trimEnd());
        if (pending.length > MAX_LINE) pending = "";
      } else if (pending.length > MAX_JSON) {
        overflow = true;
        pending = "";
      }
    },
    total() {
      if (stream) line(pending.trimEnd());
      else if (!overflow) take(usageIn(parsed(pending)));
      pending = "";
      return seen;
    },
  };
}
