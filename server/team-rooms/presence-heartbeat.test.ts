import { describe, expect, it } from "vitest";

import { RoomsBackend } from "./backend.ts";
import { FakeRoomsBackend, type FakePerson } from "./testing/fake-rooms-backend.ts";

const KEVIN: FakePerson = { id: "11111111-1111-4111-8111-111111111111", name: "Kevin Moore", realm: "aaaaaaaa-0000-4000-8000-000000000001", realmName: "Moveen" };

describe("presence heartbeat write", () => {
  it("keeps last_seen fresh on every beat, not only the first", async () => {
    const fake = new FakeRoomsBackend({ "stiki-kevin": KEVIN });
    const backend = new RoomsBackend({ url: "http://rooms.test", key: "k", stikiToken: async () => "stiki-kevin", fetch: fake.fetch });
    const key = { user_id: KEVIN.id, install_id: "mac 1" };

    await backend.upsert("room_presence", key, { device: "mac", hosted_bot_ids: [], last_seen: "2026-11-12T00:00:00.000Z" });
    await backend.upsert("room_presence", key, { device: "mac", hosted_bot_ids: ["b1"], last_seen: "2026-11-12T00:01:00.000Z" });

    expect(fake.tables.room_presence).toEqual([
      { ...key, device: "mac", hosted_bot_ids: ["b1"], last_seen: "2026-11-12T00:01:00.000Z" },
    ]);
  });
});
