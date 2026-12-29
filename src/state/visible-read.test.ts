import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialState, reducer, type Bot } from "./store";
import { acknowledgeVisibleRead, VISIBLE_READ_MAX_RETRIES, visibleReadRetryDelayMs, visibleReadTarget } from "./visible-read";

const bot: Bot = {
  id: "chibi", builtin: "chibi", name: "Chibi", threadId: "open", soul: "", description: "", title: "",
  notifications: true, color: "green", unread: true, messages: [],
  modelSelection: { instanceId: "test", model: "test" },
  tasks: [
    { threadId: "open", title: "Open", createdAt: 1, unread: true, activity: "waiting-on-you" },
    { threadId: "other", title: "Other", createdAt: 2, unread: true },
  ],
};
const hydrate = () => reducer(initialState, { type: "hydrate", bots: [bot], groups: [], computerControl: {} });

describe("visible conversation read acknowledgement", () => {
  it("acknowledges the landing conversation after hydration without a selection event", () => {
    const state = hydrate();
    expect(visibleReadTarget(state)).toEqual({ path: "/api/bots/chibi/read", threadId: "open" });
    expect(state.bots[0].tasks?.[0].activity).toBe("waiting-on-you");
  });
  it("does not clear a different unread conversation or pending approval", () => {
    const state = reducer(hydrate(), { type: "select", id: bot.id });
    expect(state.bots[0].unread).toBe(true);
    expect(visibleReadTarget(state)).toBeNull();
    expect(state.bots[0].tasks?.[0].activity).toBe("waiting-on-you");
    expect(state.bots[0].tasks?.[1].unread).toBe(true);
  });
  it("acknowledges again when a reconnect restores an unread snapshot", () => {
    const read = reducer(hydrate(), { type: "select", id: bot.id });
    const restored = reducer(read, { type: "hydrate", bots: [bot], groups: [], computerControl: {} });
    expect(visibleReadTarget(restored)?.threadId).toBe("open");
  });
  it("does not acknowledge another view or a transcript still loading", () => {
    const state = hydrate();
    expect(visibleReadTarget({ ...state, activeView: "board" })).toBeNull();
    expect(visibleReadTarget({ ...state, bots: [{ ...bot, awaitingThreadSnapshot: true }] })).toBeNull();
  });
});

describe("visible read acknowledgement retries", () => {
  const path = "/api/bots/chibi/read";
  const flush = () => vi.advanceTimersByTimeAsync(0);
  const apiError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("backs off exponentially instead of retrying every 3 seconds", async () => {
    const request = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    const cancel = acknowledgeVisibleRead(path, "open", request);
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenLastCalledWith(path, { method: "POST", body: JSON.stringify({ threadId: "open" }) });

    const expectedDelays = [3_000, 6_000, 12_000, 24_000, 48_000, 60_000];
    let calls = 1;
    for (const delay of expectedDelays) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(request).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1);
      calls += 1;
      expect(request).toHaveBeenCalledTimes(calls);
    }
    cancel();
  });

  it("stops after the retry cap and never loops forever", async () => {
    const request = vi.fn(() => Promise.reject(apiError(503)));
    acknowledgeVisibleRead(path, "open", request);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    // First attempt plus VISIBLE_READ_MAX_RETRIES retries, then silence.
    expect(request).toHaveBeenCalledTimes(1 + VISIBLE_READ_MAX_RETRIES);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(request).toHaveBeenCalledTimes(1 + VISIBLE_READ_MAX_RETRIES);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([400, 401, 403, 404, 410])("stops at once on a permanent %i answer", async (status) => {
    const request = vi.fn(() => Promise.reject(apiError(status)));
    acknowledgeVisibleRead(path, "open", request);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([0, 408, 429, 500, 502])("keeps retrying a temporary %i failure", async (status) => {
    const request = vi.fn(() => Promise.reject(apiError(status)));
    const cancel = acknowledgeVisibleRead(path, "open", request);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(request).toHaveBeenCalledTimes(2);
    cancel();
  });

  it("stops retrying once an attempt succeeds (recovery)", async () => {
    const request = vi.fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockRejectedValueOnce(apiError(503))
      .mockResolvedValueOnce({ ok: true });
    acknowledgeVisibleRead(path, "open", request);
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(request).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(request).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a pending retry on unmount or chat change", async () => {
    const request = vi.fn(() => Promise.reject(apiError(500)));
    const cancel = acknowledgeVisibleRead(path, "open", request);
    await flush();
    expect(vi.getTimerCount()).toBe(1);
    cancel();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("ignores a failure that arrives after cancellation", async () => {
    let reject!: (error: unknown) => void;
    const request = vi.fn(() => new Promise<unknown>((_resolve, rej) => { reject = rej; }));
    const cancel = acknowledgeVisibleRead(path, "open", request);
    cancel();
    reject(apiError(500));
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives a restarted acknowledgement a fresh retry budget (reset)", async () => {
    const request = vi.fn(() => Promise.reject(apiError(503)));
    const cancel = acknowledgeVisibleRead(path, "open", request);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(request).toHaveBeenCalledTimes(1 + VISIBLE_READ_MAX_RETRIES);
    cancel();
    // The hook cancels and starts again when the target changes or returns.
    acknowledgeVisibleRead(path, "open", request);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(request).toHaveBeenCalledTimes(2 * (1 + VISIBLE_READ_MAX_RETRIES));
  });

  it("caps the backoff delay at one minute", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 40].map(visibleReadRetryDelayMs)).toEqual(
      [3_000, 6_000, 12_000, 24_000, 48_000, 60_000, 60_000, 60_000],
    );
  });
});
