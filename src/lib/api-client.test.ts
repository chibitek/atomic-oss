import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, ApiTimeoutError, DEFAULT_API_TIMEOUT_MS, LONG_API_TIMEOUT_MS, createApi, defaultApiTimeoutMs } from "./api-client";

/** A server that accepts the request and never answers, like a stalled harness. */
function stalled() {
  const signals: (AbortSignal | null | undefined)[] = [];
  const api = createApi((_path, init) => new Promise<Response>((_resolve, reject) => {
    signals.push(init.signal);
    init.signal?.addEventListener("abort", () => reject(init.signal!.reason));
  }));
  return { api, signals };
}

async function outcome(request: Promise<unknown>) {
  let state: "pending" | "resolved" | Error = "pending";
  request.then(() => { state = "resolved"; }, (error: Error) => { state = error; });
  return async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); return state; };
}

describe("api default timeout", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("rejects a stalled request after 30 seconds with a plain message", async () => {
    const { api } = stalled();
    const after = await outcome(api("/api/nexus-memory"));
    expect(await after(DEFAULT_API_TIMEOUT_MS - 1)).toBe("pending");
    const error = await after(1);
    expect(error).toBeInstanceOf(ApiTimeoutError);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as Error).name).toBe("TimeoutError");
    expect((error as Error).message).toBe("The request took longer than 30 seconds and was stopped. Check that Atomic is running, then try again.");
  });

  it("lets a caller choose a shorter or longer timeout", async () => {
    const short = await outcome(stalled().api("/api/vault", { timeoutMs: 5_000 }));
    expect(await short(5_000)).toBeInstanceOf(ApiTimeoutError);
    const long = await outcome(stalled().api("/api/board", { timeoutMs: 90_000 }));
    expect(await long(60_000)).toBe("pending");
    expect(await long(30_000)).toBeInstanceOf(ApiTimeoutError);
  });

  it("never times out when the caller opts out with null", async () => {
    const { api, signals } = stalled();
    const after = await outcome(api("/api/nexus-memory", { timeoutMs: null }));
    expect(await after(LONG_API_TIMEOUT_MS * 6)).toBe("pending");
    expect(signals[0]).toBeUndefined();
  });

  it("leaves cancellation to a caller that brings its own signal", async () => {
    const { api } = stalled();
    const controller = new AbortController();
    const after = await outcome(api("/api/team-computers", { signal: controller.signal }));
    expect(await after(LONG_API_TIMEOUT_MS * 2)).toBe("pending");
    controller.abort(new DOMException("gone", "AbortError"));
    const error = await after(0);
    expect((error as Error).name).toBe("AbortError");
    expect(error).not.toBeInstanceOf(ApiTimeoutError);
  });

  it("never times out large workspace backup transfers", async () => {
    for (const [path, method] of [
      ["/api/workspace-backup/export", "POST"], ["/api/workspace-backup/upload", "POST"],
      ["/api/workspace-backup/preview", "POST"], ["/api/workspace-backup/restore", "POST"],
      ["/api/workspace-backup/saved/import", "POST"],
    ] as const) {
      expect(defaultApiTimeoutMs(path, method), path).toBeNull();
    }
    const { api, signals } = stalled();
    const after = await outcome(api("/api/workspace-backup/export", { method: "POST" }));
    expect(await after(LONG_API_TIMEOUT_MS * 6)).toBe("pending");
    expect(signals[0]).toBeUndefined();
  });

  it("does not cut off long-running work at 30 seconds", async () => {
    for (const [path, method] of [
      ["/api/instances/claude/install", "POST"], ["/api/addons/x/install", "POST"], ["/api/browser-engine/install", "POST"],
      ["/api/repos/github/clone", "POST"], ["/api/keys/test", "POST"], ["/api/bots/b1/avatar/generate", "POST"],
      ["/api/bots/b1/messages", "POST"], ["/api/harness-import/grok/apply", "POST"], ["/api/accounts/connect", "POST"],
    ] as const) {
      expect(defaultApiTimeoutMs(path, method), path).toBe(LONG_API_TIMEOUT_MS);
    }
    const after = await outcome(stalled().api("/api/instances/claude/install", { method: "POST" }));
    expect(await after(DEFAULT_API_TIMEOUT_MS * 4)).toBe("pending");
    expect(await after(LONG_API_TIMEOUT_MS)).toBeInstanceOf(ApiTimeoutError);
  });

  it("keeps ordinary reads and saves on the 30 second default", () => {
    for (const [path, method] of [
      ["/api/nexus-memory", "GET"], ["/api/bot-defaults", "GET"], ["/api/bots?messages=200", "GET"],
      ["/api/threads/t1/messages?before=9", "GET"], ["/api/nexus-memory/settings", "PUT"], ["/api/webhooks", "POST"],
    ] as const) {
      expect(defaultApiTimeoutMs(path, method), path).toBe(DEFAULT_API_TIMEOUT_MS);
    }
  });

  it("answers normally and clears its timer when the server responds", async () => {
    const api = createApi(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await expect(api("/api/config")).resolves.toEqual({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
    const failing = createApi(async () => new Response(JSON.stringify({ error: "Nope" }), { status: 403 }));
    await expect(failing("/api/config")).rejects.toMatchObject({ name: "ApiError", status: 403, message: "Nope" });
  });
});
