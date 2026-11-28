// The thread-scoped image routes over a real HTTP server: uploads only into a
// thread the named bot owns, lists and serves only images a message in that
// thread references, and parses the composer's markup.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { json, readBody } from "../harness/http.ts";
import { dispatchRoutes } from "./table.ts";
import { createThreadImageRoutes, messageImages } from "./thread-images.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const A = "0b1f7c2e-4d5a-4c3b-9a8e-112233445566.png";
const B = "1b1f7c2e-4d5a-4c3b-9a8e-112233445566.jpg";
const OTHER = "2b1f7c2e-4d5a-4c3b-9a8e-112233445566.png";

async function serve() {
  const stored = new Map<string, { bytes: Buffer; mime: string }>([
    [A, { bytes: PNG, mime: "image/png" }],
    [B, { bytes: Buffer.from("jpeg"), mime: "image/jpeg" }],
    [OTHER, { bytes: Buffer.from("secret"), mime: "image/png" }],
  ]);
  const threads: Record<string, { bot: string; messages: Array<{ id: string; text?: string; attachments?: Array<{ kind: "image"; path: string; mime: string }> }> }> = {
    t1: {
      bot: "b1",
      messages: [
        { id: "m1", text: `look\n\n<attached-image path="/data/attachments/${A}" name="shot &amp; 1.png" />` },
        { id: "m2", text: "made one", attachments: [{ kind: "image", path: `/data/attachments/${B}`, mime: "image/jpeg" }] },
      ],
    },
    room: { bot: "room-only", messages: [] },
  };
  const saved: Array<{ bytes: number; mime: string }> = [];
  const routes = [createThreadImageRoutes({
    owns: (botId, threadId) => threads[threadId]?.bot === botId,
    messages: (threadId) => threads[threadId]?.messages,
    save: async (bytes, mime) => {
      saved.push({ bytes: bytes.byteLength, mime });
      return { path: `/data/attachments/new.png`, mime, bytes: bytes.byteLength };
    },
    read: (id) => stored.get(id) ?? null,
    size: (id) => stored.get(id)?.bytes.byteLength ?? null,
    accepts: (mime) => ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(mime),
    maxBytes: 64,
  })];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, {
      req, res, url, path: url.pathname, method: req.method ?? "GET",
      auth: { kind: "loopback", scopes: ["admin", "client"] }, json, readBody,
    });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, saved };
}

describe("thread images", () => {
  it("reads the composer's markup and a bot's generated images", () => {
    expect(messageImages({ text: `<attached-image path="/x/${A}" name="a &quot;b&quot;.png" /> and <attached-image path="/tmp/not-ours.txt" />` }))
      .toEqual([{ id: A, name: 'a "b".png', mime: "image/png" }]);
    expect(messageImages({ attachments: [{ kind: "image", path: `/x/${B}`, mime: "image/jpeg" }] })).toEqual([{ id: B, name: B, mime: "image/jpeg" }]);
  });

  it("uploads an image only into a thread the named bot owns", async () => {
    const { base, saved } = await serve();
    const post = (path: string, type = "image/png", body: Buffer = PNG) => fetch(base + path, { method: "POST", headers: { "content-type": type }, body: new Uint8Array(body) });
    const ok = await post("/api/bots/b1/threads/t1/images");
    expect(ok.status).toBe(201);
    expect(await ok.json()).toEqual({ path: "/data/attachments/new.png", mime: "image/png", bytes: PNG.byteLength });
    expect((await post("/api/bots/b2/threads/t1/images")).status).toBe(404);
    expect((await post("/api/bots/b1/threads/room/images")).status).toBe(404);
    expect((await post("/api/bots/b1/threads/t1/images", "image/svg+xml")).status).toBe(400);
    expect((await post("/api/bots/b1/threads/t1/images", "image/png", Buffer.alloc(65))).status).toBe(413);
    expect(saved).toEqual([{ bytes: PNG.byteLength, mime: "image/png" }]);
  });

  it("lists and serves only images the thread's messages reference", async () => {
    const { base } = await serve();
    const listed = await (await fetch(`${base}/api/threads/t1/images`)).json();
    expect(listed).toEqual({ images: [
      { id: A, name: "shot & 1.png", mime: "image/png", size: PNG.byteLength, messageId: "m1" },
      { id: B, name: B, mime: "image/jpeg", size: 4, messageId: "m2" },
    ] });
    const raw = await fetch(`${base}/api/threads/t1/images/${A}`);
    expect(raw.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await raw.arrayBuffer())).toEqual(PNG);
    expect(await (await fetch(`${base}/api/threads/t1/images/${A}?encoding=base64`)).json())
      .toEqual({ id: A, name: "shot & 1.png", mime: "image/png", size: PNG.byteLength, data_base64: PNG.toString("base64") });
    // stored, but not in this thread
    expect((await fetch(`${base}/api/threads/t1/images/${OTHER}`)).status).toBe(404);
    expect((await fetch(`${base}/api/threads/room/images/${A}`)).status).toBe(404);
    expect((await fetch(`${base}/api/threads/missing/images`)).status).toBe(404);
    expect((await fetch(`${base}/api/threads/t1/images/${A}`, { method: "DELETE" })).status).toBe(405);
  });
});
