// The loopback proxy between an engine and Illustrator (Beta)'s MCP server,
// against a stand-in that answers the way Streamable HTTP servers do. The
// stand-in is a test double for the transport, not Adobe's real tool list,
// which Phase 0 records from the real app.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { handleAdobeProxy, parseSse, resetAdobeProxyState, type AdobeGateHooks, type AdobeUpstream } from "./adobe-edit-proxy.ts";
import type { PeerApprovalOutcome } from "./peer-approval.ts";
import type { AdobeEditCardData } from "../shared/adobe-edit.ts";

function fakePng(width: number, height: number, bytes = 64): Buffer {
  const out = Buffer.alloc(Math.max(bytes, 33));
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(out, 0);
  out.writeUInt32BE(13, 8);
  out.write("IHDR", 12, "ascii");
  out.writeUInt32BE(width, 16);
  out.writeUInt32BE(height, 20);
  return out;
}

type Json = Record<string, unknown>;

const TOOLS = [
  { name: "list_documents", annotations: { readOnlyHint: true } },
  { name: "take_preview_image", annotations: { readOnlyHint: true } },
  { name: "rename_artboard" },
  { name: "set_fill_color", annotations: { readOnlyHint: true } },
  { name: "open_document" },
];

/** A stand-in MCP server: records what it was sent, answers in JSON or SSE. */
function standIn(opts: { sse?: boolean; bigPreview?: boolean } = {}) {
  const calls: Array<{ body: Json; headers: Record<string, string> }> = [];
  let previews = 0;
  const fetcher = (async (_url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const body = JSON.parse(String(init.body ?? "{}")) as Json;
    calls.push({ body, headers });
    let result: unknown;
    if (body.method === "tools/list") result = { tools: TOOLS };
    else if (body.method === "tools/call") {
      const name = (body.params as Json).name;
      if (name === "take_preview_image") {
        previews += 1;
        const png = opts.bigPreview ? fakePng(5000, 5000, 1_000_000) : fakePng(400, 300);
        result = { content: [{ type: "image", mimeType: "image/png", data: png.toString("base64") }] };
      } else result = { content: [{ type: "text", text: `ran ${String(name)}` }] };
    } else result = {};
    const message = { jsonrpc: "2.0", id: body.id, result };
    const text = opts.sse ? `event: message\ndata: ${JSON.stringify(message)}\n\n` : JSON.stringify(message);
    return new Response(text, { status: 200, headers: { "content-type": opts.sse ? "text/event-stream" : "application/json", "mcp-session-id": "s-1" } });
  }) as unknown as typeof fetch;
  return { fetcher, calls, previews: () => previews };
}

const upstream: AdobeUpstream = { server: "illustrator", app: "Illustrator (Beta)", url: "http://localhost:18412/v1/mcp", headers: { Authorization: "Bearer ADOBE-KEY" } };

function hooks(fetcher: typeof fetch, answers: { plan?: PeerApprovalOutcome; result?: PeerApprovalOutcome } = {}) {
  const plans: AdobeEditCardData[] = [];
  const results: AdobeEditCardData[] = [];
  let discarded = 0;
  const value: AdobeGateHooks = {
    fetch: fetcher,
    approve: async (card) => {
      plans.push(card);
      return answers.plan ?? "allow";
    },
    confirm: async (card) => {
      results.push(card);
      return answers.result ?? "allow";
    },
    saveImage: (_bytes, mime) => `/data/attachments/00000000-0000-0000-0000-00000000000${plans.length + results.length}.${mime === "image/png" ? "png" : "jpg"}`,
    workingCopy: (original) => `/data/Atomic Edits/t/${original.split("/").pop()}`,
    discardCopies: () => {
      discarded += 1;
    },
    editsRoot: "/data/Atomic Edits",
  };
  return { value, plans, results, discarded: () => discarded };
}

const engineHeaders = { authorization: "Bearer ENGINE-CAPABILITY", "mcp-session-id": "s-1", accept: "application/json, text/event-stream" };
const post = (message: Json) => ({ method: "POST", headers: engineHeaders, body: JSON.stringify(message) });
const call = (id: number, name: string, args: Json = {}) => post({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const body = (text: string) => JSON.parse(text) as Json;

describe("Adobe edit proxy", () => {
  beforeEach(() => resetAdobeProxyState());
  afterEach(() => resetAdobeProxyState());

  it("adds the Adobe key itself and never passes the engine's bearer on", async () => {
    const server = standIn();
    const h = hooks(server.fetcher);
    await handleAdobeProxy(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }), upstream, h.value);
    expect(server.calls[0]!.headers.Authorization).toBe("Bearer ADOBE-KEY");
    expect(JSON.stringify(server.calls[0]!.headers)).not.toContain("ENGINE-CAPABILITY");
    expect(server.calls[0]!.headers["mcp-session-id"]).toBe("s-1");
  });

  it("runs a proven read-only tool with no card", async () => {
    const server = standIn();
    const h = hooks(server.fetcher);
    await handleAdobeProxy(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }), upstream, h.value);
    const res = await handleAdobeProxy(call(2, "list_documents"), upstream, h.value);
    expect(body(res.body)).toMatchObject({ id: 2, result: { content: [{ text: "ran list_documents" }] } });
    expect(h.plans).toHaveLength(0);
  });

  it("asks before a tool it has not seen listed, since nothing proves it reads", async () => {
    const server = standIn();
    const h = hooks(server.fetcher, { plan: "deny" });
    const res = await handleAdobeProxy(call(2, "list_documents"), upstream, h.value);
    expect(h.plans).toHaveLength(1);
    expect(body(res.body)).toMatchObject({ result: { isError: true } });
  });

  it("forwards nothing when the person denies, and tells the model", async () => {
    const server = standIn();
    const h = hooks(server.fetcher, { plan: "deny" });
    await handleAdobeProxy(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }), upstream, h.value);
    const res = await handleAdobeProxy(call(2, "rename_artboard", { index: 1, name: "Hero" }), upstream, h.value);
    const sentNames = server.calls.map((c) => (c.body.params as Json | undefined)?.name);
    expect(sentNames).not.toContain("rename_artboard");
    expect(h.plans[0]).toMatchObject({ stage: "plan", tool: "rename_artboard", planned: ['rename artboard (index: 1, name: "Hero")'] });
    expect(h.plans[0]!.beforeImage).toMatch(/\.png$/);
    const out = body(res.body);
    expect(out).toMatchObject({ id: 2, result: { isError: true } });
    expect(JSON.stringify(out)).toContain("denied");
    expect(h.results).toHaveLength(0);
  });

  it("treats expiry and cancellation as no", async () => {
    for (const plan of ["expired", "cancelled"] as const) {
      resetAdobeProxyState();
      const server = standIn();
      const h = hooks(server.fetcher, { plan });
      const res = await handleAdobeProxy(call(2, "rename_artboard"), upstream, h.value);
      expect(server.calls.some((c) => (c.body.params as Json | undefined)?.name === "rename_artboard")).toBe(false);
      expect(body(res.body)).toMatchObject({ result: { isError: true } });
    }
  });

  it("does not trust a read-only hint on a tool named as a write", async () => {
    const server = standIn();
    const h = hooks(server.fetcher, { plan: "deny" });
    await handleAdobeProxy(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }), upstream, h.value);
    await handleAdobeProxy(call(2, "set_fill_color", { color: "#ff0000" }), upstream, h.value);
    expect(h.plans).toHaveLength(1);
  });

  it("on Allow runs the edit, shows an after picture, and Keep reports it", async () => {
    const server = standIn();
    const h = hooks(server.fetcher, { plan: "allow", result: "allow" });
    await handleAdobeProxy(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }), upstream, h.value);
    const res = await handleAdobeProxy(call(2, "rename_artboard", { index: 1, name: "Hero" }), upstream, h.value);
    expect(server.previews()).toBe(2);
    expect(h.results[0]).toMatchObject({ stage: "result", tool: "rename_artboard" });
    expect(h.results[0]!.afterImage).toMatch(/\.png$/);
    const text = JSON.stringify(body(res.body));
    expect(text).toContain("ran rename_artboard");
    expect(text).toContain("chose Keep");
    expect(h.discarded()).toBe(0);
  });

  it("Revert discards the working copy and tells the model to undo", async () => {
    const server = standIn();
    const h = hooks(server.fetcher, { plan: "allow", result: "deny" });
    await handleAdobeProxy(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }), upstream, h.value);
    const res = await handleAdobeProxy(call(2, "rename_artboard"), upstream, h.value);
    expect(h.discarded()).toBe(1);
    expect(JSON.stringify(body(res.body))).toContain("chose Revert");
  });

  it("shrinks or drops oversized preview images before the model sees them", async () => {
    const server = standIn({ bigPreview: true });
    const h = hooks(server.fetcher);
    await handleAdobeProxy(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }), upstream, h.value);
    const res = await handleAdobeProxy(call(2, "take_preview_image"), upstream, h.value);
    const out = body(res.body) as { result: { content: Array<{ type: string; text?: string }> } };
    expect(out.result.content[0]!.type).toBe("text");
    expect(out.result.content[0]!.text).toContain("5000×5000");
    expect(res.body.length).toBeLessThan(2_000);
  });

  it("speaks SSE back when the server answered in SSE", async () => {
    const server = standIn({ sse: true });
    const h = hooks(server.fetcher, { plan: "allow", result: "allow" });
    const list = await handleAdobeProxy(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }), upstream, h.value);
    expect(list.headers["content-type"]).toBe("text/event-stream");
    expect(parseSse(list.body)[0]).toMatchObject({ id: 1 });
    const res = await handleAdobeProxy(call(2, "rename_artboard"), upstream, h.value);
    expect(h.plans).toHaveLength(1);
    expect(parseSse(res.body).find((m) => m.id === 2)).toBeTruthy();
  });

  it("refuses a standing GET stream, as Streamable HTTP allows", async () => {
    const server = standIn();
    const res = await handleAdobeProxy({ method: "GET", headers: engineHeaders, body: "" }, upstream, hooks(server.fetcher).value);
    expect(res.status).toBe(405);
    expect(server.calls).toHaveLength(0);
  });
});
