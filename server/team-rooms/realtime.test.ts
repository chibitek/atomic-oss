import { afterEach, describe, expect, it, vi } from "vitest";

import { RoomsRealtime } from "./realtime.ts";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readonly url: string;
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("RoomsRealtime lifecycle", () => {
  afterEach(() => {
    FakeWebSocket.instances = [];
    vi.useRealTimers();
  });

  it("does not open a WebSocket or start a heartbeat timer when stop() runs during token fetch", async () => {
    vi.useFakeTimers();
    const token = deferred<string>();
    const realtime = new RoomsRealtime({
      url: "https://rooms.example.test",
      key: "anon-key",
      token: () => token.promise,
      onChange: () => {},
      WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
    });

    realtime.start();
    realtime.stop();

    token.resolve("rooms-token-1");
    await Promise.resolve();
    await Promise.resolve();

    expect(FakeWebSocket.instances).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it("does not send phx_join or start a heartbeat if a late onopen fires after stop()", async () => {
    vi.useFakeTimers();
    const realtime = new RoomsRealtime({
      url: "https://rooms.example.test",
      key: "anon-key",
      token: async () => "rooms-token-2",
      onChange: () => {},
      WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
    });

    realtime.start();
    await Promise.resolve();
    await Promise.resolve();

    expect(FakeWebSocket.instances).toHaveLength(1);
    const socket = FakeWebSocket.instances[0];

    realtime.stop();
    expect(socket.closed).toBe(true);

    socket.triggerOpen();
    expect(socket.sent).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(socket.sent).toHaveLength(0);
  });

  it("ignores a stale token fetch after stop() and start()", async () => {
    vi.useFakeTimers();
    const first = deferred<string>();
    const second = deferred<string>();
    let calls = 0;
    const realtime = new RoomsRealtime({
      url: "https://rooms.example.test",
      key: "anon-key",
      token: () => {
        calls += 1;
        return calls === 1 ? first.promise : second.promise;
      },
      onChange: () => {},
      WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
    });

    realtime.start();
    realtime.stop();
    realtime.start();

    second.resolve("fresh-token");
    await Promise.resolve();
    await Promise.resolve();
    expect(FakeWebSocket.instances).toHaveLength(1);

    first.resolve("stale-token");
    await Promise.resolve();
    await Promise.resolve();
    expect(FakeWebSocket.instances).toHaveLength(1);

    realtime.stop();
  });
});
