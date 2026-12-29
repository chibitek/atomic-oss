import { afterEach, expect, it, vi } from "vitest";
import { recoverMcpCatalog } from "./mcp-recovery.ts";
afterEach(() => vi.useRealTimers());
it("stops a pending retry within 250ms of cancellation without reconnecting", async () => {
  vi.useFakeTimers();
  let stopped = false;
  const retry = vi.fn(); const check = vi.fn(async () => false);
  const result = recoverMcpCatalog({check, ready: value => value, retry, cancelled: () => stopped});
  await vi.advanceTimersByTimeAsync(1000);
  stopped = true;
  await vi.advanceTimersByTimeAsync(250);
  expect(await result).toBeUndefined();
  expect(check).toHaveBeenCalledOnce();
  expect(retry).not.toHaveBeenCalled();
});
