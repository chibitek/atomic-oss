// Client for the Atomic Intelligence helper (electron/resources/
// intelligence-helper.swift): one long-lived child speaking line-delimited
// JSON, requests matched to replies by id. The child starts on first use and
// again after it exits; a request in flight when it exits fails.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { join } from "node:path";

import { SERVER_ROOT } from "./proxy-paths.ts";

export interface IntelligenceAvailability {
  available: boolean;
  /** not-enabled, device-not-eligible, model-not-ready, os-too-old,
   * unsupported-hardware, helper-missing, helper-failed. */
  reason?: string;
  contextSize: number;
}

export interface IntelligenceRequest {
  instructions: string;
  prompt: string;
  maxTokens?: number;
}

export interface IntelligenceClient {
  availability(): Promise<IntelligenceAvailability>;
  respond(request: IntelligenceRequest, signal?: AbortSignal): Promise<string>;
  /** Resolves with the whole text once the helper says done. */
  stream(request: IntelligenceRequest, onDelta: (delta: string) => void, signal?: AbortSignal): Promise<string>;
  dispose(): void;
}

export class IntelligenceError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(intelligenceErrorMessage(code));
    this.name = "IntelligenceError";
    this.code = code;
  }
}

const MESSAGES: Record<string, string> = {
  "not-enabled": "Turn on Apple Intelligence in System Settings → Apple Intelligence & Siri.",
  "device-not-eligible": "This Mac cannot run Apple Intelligence.",
  "model-not-ready": "Apple Intelligence is still downloading its model. Try again in a few minutes.",
  "os-too-old": "Apple Intelligence on this Mac needs macOS 26 or later.",
  "unsupported-hardware": "Apple Intelligence needs a Mac with Apple silicon.",
  "helper-missing": "This build of Atomic does not include the Apple Intelligence helper.",
  "helper-failed": "The Apple Intelligence helper stopped unexpectedly.",
  "context-window-exceeded": "The conversation is too long for Apple Intelligence on this Mac.",
  "guardrail-violation": "Apple Intelligence declined this request.",
  "refusal": "Apple Intelligence declined this request.",
  "unsupported-language": "Apple Intelligence does not support this language yet.",
  "assets-unavailable": "Apple Intelligence is still downloading its model. Try again in a few minutes.",
  "rate-limited": "Apple Intelligence is busy. Try again in a moment.",
  "concurrent-requests": "Apple Intelligence is busy. Try again in a moment.",
  "timeout": "Apple Intelligence took too long to answer.",
};

export function intelligenceErrorMessage(code: string): string {
  return MESSAGES[code] ?? `Apple Intelligence failed (${code}).`;
}

const HELPER = join("Atomic Intelligence.app", "Contents", "MacOS", "intelligence-helper");

/** Where the helper is, or null on a build or machine without it. */
export function resolveIntelligenceHelper(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  serverRoot: string = SERVER_ROOT,
): string | null {
  if (platform !== "darwin" || arch !== "arm64") return null;
  const candidates = [
    env.ATOMIC_INTELLIGENCE_HELPER,
    env.OMB_RESOURCES_PATH && join(env.OMB_RESOURCES_PATH, HELPER),
    join(serverRoot, "..", HELPER),
    join(serverRoot, "..", "dist-native", "arm64", HELPER),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  return null;
}

interface Pending {
  onLine(message: Record<string, unknown>): void;
  fail(error: Error): void;
}

export interface IntelligenceClientOptions {
  /** The helper executable, or null when there is none. */
  command: string | null;
  args?: string[];
  /** A request with no reply by then fails with `timeout`. */
  requestTimeoutMs?: number;
  /** How long a successful availability answer is reused. */
  availabilityTtlMs?: number;
  now?: () => number;
}

export function createIntelligenceClient(options: IntelligenceClientOptions): IntelligenceClient {
  const requestTimeoutMs = options.requestTimeoutMs ?? 120_000;
  const availabilityTtlMs = options.availabilityTtlMs ?? 30_000;
  const now = options.now ?? Date.now;
  const pending = new Map<string, Pending>();
  let child: ChildProcessWithoutNullStreams | null = null;
  let counter = 0;
  let cached: { at: number; value: IntelligenceAvailability } | null = null;
  let disposed = false;

  const failAll = (error: Error) => {
    for (const entry of pending.values()) entry.fail(error);
  };

  const start = (): ChildProcessWithoutNullStreams => {
    if (child) return child;
    const proc = spawn(options.command!, options.args ?? [], { stdio: ["pipe", "pipe", "pipe"] });
    child = proc;
    let buffer = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 4_000_000) {
        proc.kill();
        return;
      }
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let message: unknown;
        try { message = JSON.parse(line); } catch { continue; }
        if (!message || typeof message !== "object" || Array.isArray(message)) continue;
        const id = (message as Record<string, unknown>).id;
        if (typeof id === "string") pending.get(id)?.onLine(message as Record<string, unknown>);
      }
    });
    proc.stderr.resume();
    const gone = () => {
      if (child !== proc) return;
      child = null;
      cached = null;
      failAll(new IntelligenceError("helper-failed"));
    };
    proc.on("error", gone);
    proc.on("exit", gone);
    proc.stdin.on("error", () => {});
    return proc;
  };

  const send = (message: Record<string, unknown>) => {
    start().stdin.write(`${JSON.stringify(message)}\n`);
  };

  const request = <T>(
    body: Record<string, unknown>,
    handle: (message: Record<string, unknown>, settle: (result: { value: T } | { error: Error }) => void) => void,
    signal?: AbortSignal,
  ): Promise<T> => new Promise<T>((resolve, reject) => {
    if (disposed) return reject(new IntelligenceError("helper-failed"));
    if (!options.command) return reject(new IntelligenceError("helper-missing"));
    if (signal?.aborted) return reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    const id = `r${++counter}`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (result: { value: T } | { error: Error }) => {
      if (!pending.delete(id)) return;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if ("value" in result) resolve(result.value);
      else reject(result.error);
    };
    const onAbort = () => {
      if (!pending.has(id)) return;
      try { child?.stdin.write(`${JSON.stringify({ id, op: "cancel" })}\n`); } catch {}
      settle({ error: signal!.reason ?? new DOMException("Aborted", "AbortError") });
    };
    pending.set(id, { onLine: (message) => handle(message, settle), fail: (error) => settle({ error }) });
    timer = setTimeout(() => {
      try { child?.stdin.write(`${JSON.stringify({ id, op: "cancel" })}\n`); } catch {}
      settle({ error: new IntelligenceError("timeout") });
    }, requestTimeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      send({ ...body, id });
    } catch (error) {
      settle({ error: error instanceof Error ? error : new Error(String(error)) });
    }
  });

  const errorOf = (message: Record<string, unknown>) =>
    typeof message.error === "string" ? new IntelligenceError(message.error) : null;

  const generation = (request: IntelligenceRequest) => ({
    instructions: request.instructions,
    prompt: request.prompt,
    ...(request.maxTokens ? { maxTokens: request.maxTokens } : {}),
  });

  return {
    async availability() {
      if (cached && now() - cached.at < availabilityTtlMs) return cached.value;
      if (!options.command) return { available: false, reason: "helper-missing", contextSize: 0 };
      try {
        const value = await request<IntelligenceAvailability>({ op: "availability" }, (message, settle) => {
          const error = errorOf(message);
          if (error) return settle({ error });
          settle({ value: {
            available: message.available === true,
            ...(typeof message.reason === "string" ? { reason: message.reason } : {}),
            contextSize: typeof message.contextSize === "number" ? message.contextSize : 0,
          } });
        });
        cached = { at: now(), value };
        return value;
      } catch (error) {
        return { available: false, reason: error instanceof IntelligenceError ? error.code : "helper-failed", contextSize: 0 };
      }
    },
    respond(req, signal) {
      return request<string>({ op: "respond", ...generation(req) }, (message, settle) => {
        const error = errorOf(message);
        if (error) return settle({ error });
        if (typeof message.text === "string") settle({ value: message.text });
      }, signal);
    },
    stream(req, onDelta, signal) {
      return request<string>({ op: "stream", ...generation(req) }, (message, settle) => {
        const error = errorOf(message);
        if (error) return settle({ error });
        if (typeof message.delta === "string" && message.delta) onDelta(message.delta);
        if (message.done === true) settle({ value: typeof message.text === "string" ? message.text : "" });
      }, signal);
    },
    dispose() {
      disposed = true;
      failAll(new IntelligenceError("helper-failed"));
      const proc = child;
      child = null;
      proc?.stdin.end();
      proc?.kill();
    },
  };
}
