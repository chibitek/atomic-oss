// Atomic as a model source for Claude Code and Codex: the model id
// `atomic/auto` (docs/chibitek/model-source.md, docs/specs/atomic-model-source).
//   GET  /api/v1/models             atomic/auto, then every model Ollama serves
//   POST /api/v1/responses          OpenAI Responses (Codex)
//   POST /api/v1/chat/completions   OpenAI Chat Completions (OpenCode, Cline)
//   POST /api/v1/messages           Anthropic Messages (Claude Code, ANTHROPIC_BASE_URL)
// Each call is passed through to the local Ollama daemon unchanged except for
// the model, walking the `atomic/auto` ladder until one model answers; the
// caller's token never leaves Atomic. Loopback only, and only with a
// connected assistant's token (request-auth.ts ASSISTANT_ALLOW). Prompt and
// completion text are never logged. Under /api/ because the static app
// answers every other GET path.
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import { hostApiKey, localHost } from "../drivers/local-inject.ts";
import { DEFAULT_IDLE_TIMEOUT_MS } from "../drivers/openai-compat.ts";
import { PASS, type RouteContext, type RouteHandler } from "../routes/table.ts";
import { firstAnswer, GatewayRests } from "./failover.ts";
import { ATOMIC_AUTO_GATEWAY_MODEL, modelsFor } from "./ladder.ts";
import { usageMeter } from "./usage.ts";
import type { UsageRow } from "../usage-ledger.ts";

const PREFIX = "/api/v1/";
const PASS_THROUGH = new Set(["responses", "chat/completions", "messages"]);
const MAX_BODY = 32 * 1024 * 1024;

export interface ModelGatewayDeps {
  fetchImpl?: typeof fetch;
  /** The upstream's OpenAI-compatible base, ending in /v1. */
  upstream?: () => { baseUrl: string; apiKey?: string } | null;
  rests?: GatewayRests;
  log?: (line: string) => void;
  /** How long the upstream may stay silent, before its first byte or between two. */
  idleTimeoutMs?: number;
  /** Throws the spend cap's refusal (server/spend.ts assertWithinBudget). */
  withinBudget?: () => void;
  /** Books one answered call in the usage ledger. */
  book?: (row: Omit<UsageRow, "at" | "costSource">) => void;
}

const LOG_MAX = 120;

/** A caller's string made safe for one log line: printable ASCII, bounded. */
export function forLog(value: string): string {
  return value.slice(0, LOG_MAX).replace(/[^\x20-\x7e]/g, "?") + (value.length > LOG_MAX ? "..." : "");
}

/** Aborts when nothing has arrived for `ms`; `touch` on every byte. */
function idleWatch(ms: number): { signal: AbortSignal; touch: () => void; clear: () => void } {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const clear = () => clearTimeout(timer);
  const touch = () => {
    clear();
    timer = setTimeout(() => controller.abort(new Error(`no answer in ${Math.round(ms / 1000)} seconds`)), ms);
  };
  touch();
  return { signal: controller.signal, touch, clear };
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"]);

/** The socket and the Host header both name this computer. */
export function fromLoopback(remoteAddress: string | undefined, host: string | undefined): boolean {
  if (!remoteAddress || !LOOPBACK.has(remoteAddress)) return false;
  if (!host) return true;
  const name = host.startsWith("[") ? host.slice(1, host.indexOf("]")) : host.replace(/:\d+$/, "");
  return LOOPBACK.has(name.toLowerCase());
}

function ollama(): { baseUrl: string; apiKey?: string } | null {
  const host = localHost("ollama");
  return host ? { baseUrl: host.baseUrl.replace(/\/+$/, ""), apiKey: hostApiKey(host) } : null;
}

export function createModelGatewayRoutes(deps: ModelGatewayDeps = {}): RouteHandler {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const rests = deps.rests ?? new GatewayRests();
  const log = deps.log ?? ((line: string) => console.info(line));
  const upstream = () => (deps.upstream ?? ollama)();
  const idleMs = deps.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;

  async function served(gone: AbortSignal): Promise<string[]> {
    const base = upstream();
    if (!base) return [];
    try {
      const res = await fetchImpl(`${base.baseUrl}/models`, { headers: base.apiKey ? { authorization: `Bearer ${base.apiKey}` } : {}, signal: AbortSignal.any([AbortSignal.timeout(5_000), gone]) });
      const body = res.ok ? await res.json() as { data?: Array<{ id?: unknown }> } : {};
      return (body.data ?? []).map((row) => row.id).filter((id): id is string => typeof id === "string" && id.length > 0);
    } catch {
      return [];
    }
  }

  return async ({ req, res, path, method, auth, json, readBody }: RouteContext) => {
    if (!path.startsWith(PREFIX)) return PASS;
    const tail = path.slice(PREFIX.length);
    if (!(tail === "models" && method === "GET") && !(PASS_THROUGH.has(tail) && method === "POST")) return PASS;
    if (!fromLoopback(req.socket.remoteAddress, req.headers.host)) return json(res, 403, { error: "Atomic's model source answers only on this computer." });
    if (auth.kind !== "assistant") return json(res, 401, { error: "Send a connected assistant's token from Atomic Settings → Connected assistants." });

    if (method === "POST") {
      try {
        deps.withinBudget?.();
      } catch (error) {
        return json(res, 409, { error: error instanceof Error ? error.message : String(error), code: "spend_cap" });
      }
    }
    // A caller that hangs up takes its upstream request with it.
    const closed = new AbortController();
    res.on("close", () => closed.abort());
    const available = await served(closed.signal);
    if (tail === "models") {
      const ids = [ATOMIC_AUTO_GATEWAY_MODEL, ...available];
      return json(res, 200, { object: "list", data: ids.map((id) => ({ id, object: "model", owned_by: id === ATOMIC_AUTO_GATEWAY_MODEL ? "atomic" : "ollama", ...(id === ATOMIC_AUTO_GATEWAY_MODEL ? { display_name: "Atomic Engine (Auto)" } : {}) })) });
    }

    let body: Record<string, unknown>;
    try {
      body = await readBody(req, MAX_BODY);
    } catch (error) {
      return json(res, (error as { status?: number }).status ?? 400, { error: (error as Error).message });
    }
    const asked = typeof body.model === "string" ? body.model : "";
    const models = modelsFor(asked, available, rests.resting);
    if (!models.length) {
      return json(res, 404, { error: available.length ? `Atomic does not serve "${asked}". Use ${ATOMIC_AUTO_GATEWAY_MODEL} or a model from /api/v1/models.` : "No model is available behind Atomic right now. Start Ollama, or sign in to Ollama for its cloud models." });
    }
    const base = upstream()!;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (base.apiKey) headers.authorization = `Bearer ${base.apiKey}`;
    if (tail === "messages") {
      headers["x-api-key"] = base.apiKey ?? "ollama";
      headers["anthropic-version"] = String(req.headers["anthropic-version"] ?? "2023-06-01");
    }
    let watch: ReturnType<typeof idleWatch> | undefined;
    const send = (model: string) => {
      watch?.clear();
      watch = idleWatch(idleMs);
      return fetchImpl(`${base.baseUrl}/${tail}`, { method: "POST", headers, body: JSON.stringify({ ...body, model }), signal: AbortSignal.any([closed.signal, watch.signal]) });
    };
    const answer = await firstAnswer(models, send, rests, closed.signal);
    log(`[model-gateway] ${tail} asked=${forLog(asked)} used=${answer.ok ? forLog(answer.model) : "none"} failovers=${forLog(answer.failovers.join(",")) || "none"}`);
    if (closed.signal.aborted) return void watch?.clear();
    if (!answer.ok) return void (watch?.clear(), json(res, answer.status === 404 ? 503 : answer.status, { error: answer.error }));

    const type = answer.response.headers.get("content-type") ?? "application/json";
    const meter = usageMeter(type);
    res.writeHead(answer.response.status, { "content-type": type, "cache-control": "no-cache", "x-atomic-model": forLog(answer.model) });
    // Past the first byte there is no failing over: the harness has started reading.
    if (answer.response.body) await new Promise<void>((resolve) => {
      const stream = Readable.fromWeb(answer.response.body as unknown as NodeReadableStream);
      stream.on("data", (chunk: Uint8Array) => { watch?.touch(); meter.push(chunk); });
      stream.on("error", () => { res.destroy(); resolve(); });
      res.on("close", () => { stream.destroy(); resolve(); });
      stream.pipe(res).on("finish", () => resolve());
    });
    else res.end();
    watch?.clear();
    if (!answer.response.ok) return;
    const usage = meter.total();
    deps.book?.({
      botId: `assistant:${auth.assistant.id}`, botName: auth.assistant.label, threadId: "model-gateway", instanceId: "ollama", driverKind: "ollama",
      model: answer.model, input: usage?.input ?? 0, output: usage?.output ?? 0, costUsd: null, trigger: { kind: "owner" }, source: "atomic/auto",
    });
  };
}
