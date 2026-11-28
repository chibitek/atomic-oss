// The Chats sidebar's pins through the real HTTP surface: a room PATCH
// accepts `pinned`, the server stamps `pinnedAt`, and bots get the same stamp.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { launchVerificationServer, runControlOmb, type VerificationServer } from "../scripts/control-omb.ts";

describe("sidebar pins over HTTP", () => {
  let session: VerificationServer;

  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${session.info.url}${path}`, {
      method, headers: { "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() as any };
  };

  beforeEach(async () => { session = await launchVerificationServer(); });
  afterEach(async () => { await session?.close(); });

  it("pins and unpins a room and a bot, stamping and clearing the pin time", async () => {
    const bot = (await runControlOmb(["new-bot", "--name", "Atlas", "--url", session.info.url]) as any).bot;
    const created = await api("POST", "/api/groups", {
      memberIds: [bot.id], name: "Launch",
      setup: { bulletin: "", defaultResponder: { kind: "member", botId: bot.id } },
    });
    expect(created.status).toBeLessThan(300);
    const roomId = created.body.group.id;

    const before = Date.now();
    const pinned = await api("PATCH", `/api/groups/${roomId}`, { pinned: true });
    expect(pinned.status).toBe(200);
    expect(pinned.body.group.pinned).toBe(true);
    expect(pinned.body.group.pinnedAt).toBeGreaterThanOrEqual(before);
    const again = await api("PATCH", `/api/groups/${roomId}`, { pinned: true });
    expect(again.body.group.pinnedAt).toBe(pinned.body.group.pinnedAt);

    expect((await api("PATCH", `/api/groups/${roomId}`, { pinned: "yes" })).status).toBe(400);

    const unread = await api("PATCH", `/api/groups/${roomId}`, { unread: true });
    expect(unread.body.group.unread).toBe(true);

    const listed = (await api("GET", "/api/bots?messages=0")).body.groups.find((group: any) => group.id === roomId);
    expect(listed).toMatchObject({ pinned: true, pinnedAt: pinned.body.group.pinnedAt });

    const unpinned = await api("PATCH", `/api/groups/${roomId}`, { pinned: false });
    expect(unpinned.body.group).not.toHaveProperty("pinned");
    expect(unpinned.body.group).not.toHaveProperty("pinnedAt");

    const botPinned = await api("PATCH", `/api/bots/${bot.id}`, { pinned: true });
    expect(botPinned.status).toBe(200);
    expect(botPinned.body.bot.pinnedAt).toBeGreaterThanOrEqual(before);
    const botUnpinned = await api("PATCH", `/api/bots/${bot.id}`, { pinned: false });
    expect(botUnpinned.body.bot.pinnedAt).toBeUndefined();
  });

  it("reorders pins, appends a new pin and drops an unpinned one from the order", async () => {
    const make = async (name: string) => (await runControlOmb(["new-bot", "--name", name, "--url", session.info.url]) as { bot: { id: string } }).bot;
    const [atlas, nova] = [await make("Atlas"), await make("Nova")];
    const room = (await api("POST", "/api/groups", {
      memberIds: [atlas.id], name: "Launch",
      setup: { bulletin: "", defaultResponder: { kind: "member", botId: atlas.id } },
    })).body.group;
    await api("PATCH", `/api/bots/${atlas.id}`, { pinned: true });
    await new Promise((done) => setTimeout(done, 5));
    await api("PATCH", `/api/groups/${room.id}`, { pinned: true });
    await new Promise((done) => setTimeout(done, 5));
    await api("PATCH", `/api/bots/${nova.id}`, { pinned: true });
    const ours = (pins: Array<{ id: string }>) => pins.map((pin) => pin.id).filter((id) => [atlas.id, nova.id, room.id].includes(id));

    const reordered = await api("PUT", "/api/pins/order", {
      order: [{ kind: "bot", id: nova.id }, { kind: "room", id: room.id }, { kind: "bot", id: atlas.id }],
    });
    expect(reordered.status).toBe(200);
    expect(ours(reordered.body.pins)).toEqual([nova.id, room.id, atlas.id]);
    const listed = (await api("GET", "/api/bots?messages=0")).body;
    const entries = [...listed.bots, ...listed.groups] as Array<{ id: string; pinnedAt?: number }>;
    const stamp = (id: string) => entries.find((entry) => entry.id === id)!.pinnedAt!;
    expect(stamp(nova.id)).toBeLessThan(stamp(room.id));
    expect(stamp(room.id)).toBeLessThan(stamp(atlas.id));

    const late = await make("Orion");
    await api("PATCH", `/api/bots/${late.id}`, { pinned: true });
    await api("PATCH", `/api/groups/${room.id}`, { pinned: false });
    const after = await api("PUT", "/api/pins/order", { order: [] });
    expect(after.body.pins.map((pin: { id: string }) => pin.id).filter((id: string) => [atlas.id, nova.id, room.id, late.id].includes(id)))
      .toEqual([nova.id, atlas.id, late.id]);
    expect((await api("PUT", "/api/pins/order", { order: [{ kind: "room", id: room.id }] })).status).toBe(400);
  });
});
