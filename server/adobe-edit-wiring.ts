// Where the Adobe edit gate meets the running server: a turn's Adobe MCP
// servers are swapped for Atomic's loopback proxy (server/adobe-edit-proxy.ts),
// and the proxy's cards land in the conversation the turn runs in.
//
// What the engine is given is an http entry pointing at
// /api/internal/adobe-gate with a turn-scoped capability as its bearer. The
// Adobe key stays in this process: the entry the engine sees carries none,
// so neither a Full-access bot reading its own MCP config nor the engine's
// own permission mode can reach Illustrator without passing the card.
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";

import { adobeServerFor, discardWorkingCopies, ensureWorkingCopy, workingCopyRoot } from "./adobe-edit-gate.ts";
import { handleAdobeProxy, type AdobeUpstream } from "./adobe-edit-proxy.ts";
import { platformDownscaler } from "./adobe-image-downscale.ts";
import { saveImage } from "./attachments.ts";
import type { McpServerSpec } from "./contracts.ts";
import { requestAdobeEditApproval, requestAdobeEditResult, type ApprovalBus } from "./peer-approval.ts";
import type { BotRecord } from "./store.ts";

/** The capability this route needs, minted by index.ts for one turn. */
export interface AdobeCapabilityRequest {
  botId: string;
  threadId: string;
  generation: string;
  depth: 0;
  kind: "adobe";
  skillAuthoring: false;
  createdBots: 0;
  openedThreads: 0;
}

export interface AdobeGateDeps {
  bus: () => ApprovalBus;
  mint: (capability: AdobeCapabilityRequest) => string;
  port: number;
  dataDir: string;
}

export const ADOBE_GATE_PATH = "/api/internal/adobe-gate";
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_ROUTES = 500;

interface Route {
  upstream: AdobeUpstream;
  botId: string;
  threadId: string;
}

function bearer(header: string | string[] | undefined): string | undefined {
  const value = Array.isArray(header) ? header[0] : header;
  const match = /^Bearer\s+(\S+)$/i.exec(value ?? "");
  return match?.[1];
}

function readRaw(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("request body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function createAdobeGate(deps: AdobeGateDeps) {
  const routes = new Map<string, Route>();
  const downscale = platformDownscaler();

  /** Replace each Adobe server in a turn's MCP set with the gate. Every other
   * server is returned as it was. */
  function mount(custom: Record<string, McpServerSpec>, bot: Pick<BotRecord, "id">, threadId: string, generation: string): Record<string, McpServerSpec> {
    const out: Record<string, McpServerSpec> = { ...custom };
    for (const [name, spec] of Object.entries(custom)) {
      const match = adobeServerFor(name, spec);
      if (!match) continue;
      if (!("url" in spec) || spec.type !== "http") {
        // A command or SSE entry is not something the gate can stand in
        // front of: leave it out rather than mount it ungated.
        delete out[name];
        continue;
      }
      const token = deps.mint({ botId: bot.id, threadId, generation, depth: 0, kind: "adobe", skillAuthoring: false, createdBots: 0, openedThreads: 0 });
      if (routes.size >= MAX_ROUTES) routes.delete(routes.keys().next().value!);
      routes.set(token, { upstream: { server: name, app: match.app, url: spec.url, headers: { ...spec.headers } }, botId: bot.id, threadId });
      out[name] = { type: "http", url: `http://127.0.0.1:${deps.port}${ADOBE_GATE_PATH}`, headers: { Authorization: `Bearer ${token}` } };
    }
    return out;
  }

  /** Serve one engine request. The caller has already checked the bearer is
   * a live "adobe" capability for an existing bot. */
  async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const route = routes.get(bearer(req.headers.authorization) ?? "");
    const bus = deps.bus();
    const bot = route ? bus.store.bot(route.botId) : undefined;
    if (!route || !bot) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "This Adobe connection is not active for this turn." }));
      return;
    }
    const body = req.method === "POST" ? await readRaw(req) : "";
    let copyScope = "";
    const answer = await handleAdobeProxy({ method: req.method ?? "GET", headers: req.headers, body }, route.upstream, {
      beginEdit: () => { copyScope = `${route.threadId}-${randomUUID()}`; },
      approve: (card) => requestAdobeEditApproval(bus, bot, route.threadId, card),
      confirm: (card) => requestAdobeEditResult(bus, bot, route.threadId, card),
      saveImage: (bytes, mime) => {
        try {
          return saveImage(bytes, mime).path;
        } catch {
          return undefined;
        }
      },
      workingCopy: (original) => ensureWorkingCopy(deps.dataDir, copyScope, original),
      discardCopies: () => discardWorkingCopies(deps.dataDir, copyScope),
      editsRoot: workingCopyRoot(deps.dataDir),
      ...(downscale ? { downscale } : {}),
    }).catch((error: unknown) => ({
      status: 502,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ error: `${route.upstream.app} could not be reached: ${error instanceof Error ? error.message : String(error)}. Is it open?` }),
    }));
    res.writeHead(answer.status, answer.headers);
    res.end(answer.body);
  }

  return { mount, serve };
}
