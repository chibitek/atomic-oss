// Full access cannot skip the Adobe edit card.
//
// The card is raised by Atomic's own loopback proxy, which the engine has to
// go through to reach the Adobe app: the entry the engine is given carries an
// Atomic capability, not the Adobe key. So nothing that answers the ENGINE's
// permission prompts (Full access, GOD MODE, a Chief's delegated grant, the
// bot's always-allow list) is in the path. These tests run the real gate over
// real HTTP, with every one of those set to "approve everything".
import { existsSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADOBE_EDIT_RESULT_TOOL, ADOBE_EDIT_TOOL } from "../shared/adobe-edit.ts";
import { createAdobeGate, type AdobeCapabilityRequest } from "./adobe-edit-wiring.ts";
import { resetAdobeProxyState } from "./adobe-edit-proxy.ts";
import { DATA_DIR } from "./config.ts";
import type { ModelSelection, RemoteMcpSpec } from "./contracts.ts";
import { closeMessageDb } from "./message-db.ts";
import {
  cancelPeerApprovalsFor,
  dismissStalePeerCards,
  requestAdobeEditApproval,
  requestAdobeEditResult,
  resolvePeerComms,
  type ApprovalBus,
} from "./peer-approval.ts";
import { Store, type BotRecord } from "./store.ts";

type Json = Record<string, unknown>;
const selection = (): ModelSelection => ({ instanceId: "claude", model: "fake-model" });

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
}

function openCard(store: Store, bot: BotRecord, tool: string) {
  return store.messagesFor(bot.threadId).find((m) => m.card?.tool === tool && m.card.requestId && !m.card.answered && !m.card.dismissed);
}

async function waitFor<T>(read: () => T | undefined, ms = 3_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > until) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("Adobe edit card under Full access", () => {
  let store: Store;
  let bus: ApprovalBus;
  let bot: BotRecord;
  let illustrator: Server;
  let gateServer: Server;
  const received: Json[] = [];
  const authSeen: string[] = [];

  beforeEach(async () => {
    resetAdobeProxyState();
    received.length = 0;
    authSeen.length = 0;
    store = new Store(selection);
    // Everything that could answer for the person is on.
    bot = store.patchBot(store.createBot().id, { name: "Designer", alwaysAllow: [ADOBE_EDIT_TOOL, ADOBE_EDIT_RESULT_TOOL, "mcp__illustrator__rename_artboard"] })!;
    bus = { store, broadcast: () => {}, autoApply: () => true };
    illustrator = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw || "{}") as Json;
        received.push(body);
        authSeen.push(String(req.headers.authorization));
        const name = (body.params as Json | undefined)?.name;
        const result = body.method === "tools/list"
          ? { tools: [{ name: "rename_artboard" }, { name: "list_documents", annotations: { readOnlyHint: true } }] }
          : { content: [{ type: "text", text: `ran ${String(name)}` }] };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
      });
    });
    await listen(illustrator);
  });

  afterEach(async () => {
    cancelPeerApprovalsFor(bot.id);
    await new Promise((r) => illustrator.close(r));
    if (gateServer) await new Promise((r) => gateServer.close(r));
    closeMessageDb();
    rmSync(DATA_DIR, { recursive: true, force: true });
    vi.useRealTimers();
  });

  async function mountGate() {
    const minted: AdobeCapabilityRequest[] = [];
    const gate = createAdobeGate({ bus: () => bus, mint: (cap) => (minted.push(cap), `cap-${minted.length}`), port: 0, dataDir: DATA_DIR });
    gateServer = createServer((req, res) => void gate.serve(req, res));
    const gatePort = await listen(gateServer);
    // Illustrator's documented path, on the stand-in's port, under the reserved name.
    const realUrl = `http://127.0.0.1:${(illustrator.address() as AddressInfo).port}/v1/mcp`;
    const mounted = gate.mount({ "adobe-illustrator": { type: "http", url: realUrl, headers: { Authorization: "Bearer ADOBE-KEY" } } }, bot, bot.threadId, "gen-1");
    const entry = mounted["adobe-illustrator"] as RemoteMcpSpec;
    return { gate, minted, entry, gateUrl: `http://127.0.0.1:${gatePort}/api/internal/adobe-gate` };
  }

  it("gives the engine an Atomic capability, never the Adobe key", async () => {
    const { minted, entry } = await mountGate();
    expect(entry.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/internal\/adobe-gate$/);
    expect(JSON.stringify(entry)).not.toContain("ADOBE-KEY");
    expect(entry.headers.Authorization).toBe("Bearer cap-1");
    expect(minted[0]).toMatchObject({ kind: "adobe", botId: bot.id, threadId: bot.threadId, generation: "gen-1" });
  });

  it("holds an edit for the card even with Full access and always-allow, then runs it on Allow", async () => {
    const { entry, gateUrl } = await mountGate();
    const send = (message: Json) => fetch(gateUrl, { method: "POST", headers: { ...entry.headers, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(message) });
    await send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const pending = send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "rename_artboard", arguments: { index: 1, name: "Hero" } } });

    const plan = await waitFor(() => openCard(store, bot, ADOBE_EDIT_TOOL));
    expect(plan.card).toMatchObject({ options: ["Allow", "Deny"], adobeEdit: { stage: "plan", tool: "rename_artboard", app: "Illustrator (Beta)" } });
    expect(plan.card?.allowKey).toBeUndefined();
    // Not forwarded while the card is open.
    expect(received.some((m) => (m.params as Json | undefined)?.name === "rename_artboard")).toBe(false);

    expect(resolvePeerComms(bus, plan.card!.requestId!, "allow")).toBe(true);
    const result = await waitFor(() => openCard(store, bot, ADOBE_EDIT_RESULT_TOOL));
    expect(result.card).toMatchObject({ options: ["Keep", "Revert"], adobeEdit: { stage: "result" } });
    expect(received.some((m) => (m.params as Json | undefined)?.name === "rename_artboard")).toBe(true);
    resolvePeerComms(bus, result.card!.requestId!, "allow");

    const answer = (await (await pending).json()) as Json;
    expect(JSON.stringify(answer)).toContain("ran rename_artboard");
    expect(JSON.stringify(answer)).toContain("chose Keep");
    // The Adobe key went to Illustrator and only there.
    expect(authSeen.every((value) => value === "Bearer ADOBE-KEY")).toBe(true);
  });

  it("forwards nothing when the person denies", async () => {
    const { entry, gateUrl } = await mountGate();
    const pending = fetch(gateUrl, { method: "POST", headers: { ...entry.headers, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "rename_artboard", arguments: {} } }) });
    const plan = await waitFor(() => openCard(store, bot, ADOBE_EDIT_TOOL));
    resolvePeerComms(bus, plan.card!.requestId!, "deny");
    const answer = (await (await pending).json()) as { result: { isError: boolean } };
    expect(answer.result.isError).toBe(true);
    expect(received.some((m) => m.method === "tools/call")).toBe(false);
  });

  it.each([false, true])("reverting a later edit preserves a previously kept working copy (batch=%s)", async (batch) => {
    const { entry, gateUrl } = await mountGate();
    mkdirSync(DATA_DIR, { recursive: true });
    const original = join(DATA_DIR, "Artwork.ai");
    writeFileSync(original, "original");
    const message = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "rename_artboard", arguments: { path: original } } });
    const send = (body: unknown) => fetch(gateUrl, { method: "POST", headers: { ...entry.headers, "content-type": "application/json" }, body: JSON.stringify(body) });
    const batchPending = batch ? send([message(1), message(2)]) : undefined;
    const edit = async (id: number, keep: boolean) => {
      const pending = batchPending ?? send(message(id));
      const plan = await waitFor(() => openCard(store, bot, ADOBE_EDIT_TOOL));
      const copy = plan.card!.adobeEdit!.workingCopy!;
      resolvePeerComms(bus, plan.card!.requestId!, "allow");
      const result = await waitFor(() => openCard(store, bot, ADOBE_EDIT_RESULT_TOOL));
      resolvePeerComms(bus, result.card!.requestId!, keep ? "allow" : "deny");
      if (!batch || id === 2) await (await pending).text();
      return copy;
    };
    const kept = await edit(1, true);
    const reverted = await edit(2, false);
    expect(kept).not.toBe(reverted);
    expect(existsSync(kept)).toBe(true);
    expect(existsSync(reverted)).toBe(false);
    expect(existsSync(original)).toBe(true);
  });

  it("refuses a bearer that is not a mounted Adobe route", async () => {
    const { gateUrl } = await mountGate();
    const res = await fetch(gateUrl, { method: "POST", headers: { Authorization: "Bearer someone-else" }, body: "{}" });
    expect(res.status).toBe(401);
    expect(received).toHaveLength(0);
  });

  it("does not mount an SSE or command entry under the reserved name ungated", async () => {
    const gate = createAdobeGate({ bus: () => bus, mint: () => "cap", port: 1, dataDir: DATA_DIR });
    const mounted = gate.mount({
      "adobe-illustrator": { command: "node", args: ["x"], env: {} },
      illustrator: { type: "sse", url: "http://localhost:18412/v1/mcp", headers: {} },
      github: { type: "http", url: "https://api.githubcopilot.com/mcp/", headers: {} },
    }, bot, bot.threadId, "g");
    expect(Object.keys(mounted)).toEqual(["github"]);
  });

  it("the card helpers ignore autoApply and always-allow, expire safely, and are dismissed after a restart", async () => {
    vi.useFakeTimers();
    const edit = { stage: "plan" as const, app: "Illustrator (Beta)", server: "adobe-illustrator", tool: "rename_artboard", planned: ["rename artboard"] };
    const verdict = requestAdobeEditApproval(bus, bot, bot.threadId, edit);
    expect(openCard(store, bot, ADOBE_EDIT_TOOL)).toBeTruthy();
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(await verdict).toBe("expired");
    const keep = requestAdobeEditResult(bus, bot, bot.threadId, { ...edit, stage: "result" });
    const card = openCard(store, bot, ADOBE_EDIT_RESULT_TOOL)!;
    resolvePeerComms(bus, card.card!.requestId!, "deny");
    expect(await keep).toBe("deny");
    store.appendMessage(bot.threadId, { role: "bot", kind: "options", card: { title: "old", subtitle: "", options: ["Allow", "Deny"], requestId: "stale-adobe", tool: ADOBE_EDIT_TOOL } });
    expect(dismissStalePeerCards(bus)).toBe(1);
  });
});
