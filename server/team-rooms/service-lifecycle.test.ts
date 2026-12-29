import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RoomsBackend, type RoomsSession } from "./backend.ts";
import { RoomsRealtime } from "./realtime.ts";
import { TeamRoomsService } from "./service.ts";
import { FakeRoomsBackend, type FakePerson } from "./testing/fake-rooms-backend.ts";

const KEVIN: FakePerson = { id: "11111111-1111-4111-8111-111111111111", name: "Kevin Moore", realm: "aaaaaaaa-0000-4000-8000-000000000001", realmName: "Moveen" };
const MIKE: FakePerson = { id: "22222222-2222-4222-8222-222222222222", name: "Mike Smith", realm: "bbbbbbbb-0000-4000-8000-000000000002", realmName: "Chibitek" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSession(person: FakePerson, token: string): RoomsSession {
  return {
    token,
    userId: person.id,
    name: person.name,
    realm: person.realm,
    realmName: person.realmName,
    expiresAt: Date.now() + 3_600_000,
  };
}

describe("TeamRoomsService.start() lifecycle races", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "atomic-rooms-lifecycle-"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    rmSync(dataDir, { recursive: true, force: true });
  });

  function makeService(backend: RoomsBackend) {
    return new TeamRoomsService({
      dataDir,
      backend,
      installId: "install-1",
      device: "mac",
      localBots: () => [],
      runTurn: async () => ({ ok: true, reply: "ok" }),
      notify: () => {},
      changed: () => {},
      realtime: true,
      pollMs: 20_000,
    });
  }

  it("does not start Realtime or polling timers when stop() runs during backend.session()", async () => {
    vi.useFakeTimers();
    const fake = new FakeRoomsBackend({ "stiki-kevin": KEVIN });
    const backend = new RoomsBackend({ url: "http://rooms.test", key: "k", stikiToken: async () => "stiki-kevin", fetch: fake.fetch });
    const sessionGate = deferred<RoomsSession>();
    vi.spyOn(backend, "session").mockReturnValue(sessionGate.promise);
    const realtimeStart = vi.spyOn(RoomsRealtime.prototype, "start").mockImplementation(() => {});

    const service = makeService(backend);
    const startPromise = service.start();
    service.stop();

    sessionGate.resolve(makeSession(KEVIN, "rooms-kevin"));
    await startPromise;

    expect(service.currentStatus()).toEqual({ state: "signed_out" });
    expect(realtimeStart).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not start Realtime or polling timers when stop() runs during initial sync()", async () => {
    vi.useFakeTimers();
    const fake = new FakeRoomsBackend({ "stiki-kevin": KEVIN });
    const backend = new RoomsBackend({ url: "http://rooms.test", key: "k", stikiToken: async () => "stiki-kevin", fetch: fake.fetch });
    const selectGate = deferred<unknown[]>();
    vi.spyOn(backend, "session").mockResolvedValue(makeSession(KEVIN, "rooms-kevin"));
    vi.spyOn(backend, "select").mockReturnValue(selectGate.promise as never);
    const realtimeStart = vi.spyOn(RoomsRealtime.prototype, "start").mockImplementation(() => {});

    const service = makeService(backend);
    const startPromise = service.start();
    await Promise.resolve();
    await Promise.resolve();

    service.stop();
    selectGate.resolve([]);
    await startPromise;

    expect(service.currentStatus()).toEqual({ state: "signed_out" });
    expect(realtimeStart).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores a stale start() when restart() supersedes it mid-session", async () => {
    vi.useFakeTimers();
    const fake = new FakeRoomsBackend({ "stiki-kevin": KEVIN, "stiki-mike": MIKE });
    const backend = new RoomsBackend({ url: "http://rooms.test", key: "k", stikiToken: async () => "stiki-mike", fetch: fake.fetch });
    const firstSession = deferred<RoomsSession>();
    const secondSession = deferred<RoomsSession>();
    let calls = 0;
    vi.spyOn(backend, "session").mockImplementation(() => {
      calls += 1;
      return calls === 1 ? firstSession.promise : secondSession.promise;
    });
    vi.spyOn(backend, "select").mockResolvedValue([] as never);
    vi.spyOn(backend, "upsert").mockResolvedValue(undefined as never);
    const realtimeStart = vi.spyOn(RoomsRealtime.prototype, "start").mockImplementation(() => {});

    const service = makeService(backend);
    const firstStart = service.start();
    const restarted = service.restart();

    secondSession.resolve(makeSession(MIKE, "rooms-mike"));
    await restarted;
    expect(service.currentStatus()).toMatchObject({ state: "ready", userId: MIKE.id });
    expect(realtimeStart).toHaveBeenCalledTimes(1);

    firstSession.resolve(makeSession(KEVIN, "rooms-kevin"));
    await firstStart;
    expect(service.currentStatus()).toMatchObject({ state: "ready", userId: MIKE.id });
    expect(realtimeStart).toHaveBeenCalledTimes(1);

    service.stop();
  });
});
