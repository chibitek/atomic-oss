// TEST ONLY. A local mock of an MCP server that confirms writes through MCP
// elicitation, shaped like Addigy's hosted server (https://mcp.addigy.com/mcp):
// streamable HTTP, an `x-api-key` header, read tools that just answer, and a
// destructive tool that first sends `elicitation/create` on the call's event
// stream and only "runs" when the client answers accept. It refuses that tool
// outright when the client did not advertise the elicitation capability.
// Nothing here talks to Addigy or to any device.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeElicitMcpOptions {
  /** the x-api-key every request must carry; anything else gets 401 */
  apiKey: string;
  /** the schema the confirmation asks with (default: no fields) */
  requestedSchema?: Record<string, unknown>;
}

export interface FakeElicitMcp {
  url: string;
  /** every elicitation answer the client sent back, in order */
  answers: unknown[];
  /** the capabilities the client sent on initialize */
  clientCapabilities: unknown[];
  /** what the destructive tool "did": one entry per accepted call */
  performed: string[];
  close(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => { body += chunk; });
    req.on("end", () => resolve(body));
  });
}

const TOOLS = [
  { name: "WhoAmI", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "GetPolicies", inputSchema: { type: "object", properties: { body: { type: "object" } } }, annotations: { readOnlyHint: true } },
  { name: "DeletePolicy", inputSchema: { type: "object", properties: { policy_id: { type: "string" } } }, annotations: { destructiveHint: true } },
];

export async function startFakeElicitMcp(options: FakeElicitMcpOptions): Promise<FakeElicitMcp> {
  const answers: unknown[] = [];
  const clientCapabilities: unknown[] = [];
  const performed: string[] = [];
  let canElicit = false;
  let nextServerId = 1;
  const waiting = new Map<number, (result: unknown) => void>();
  const server: Server = createServer((req, res) => {
    void (async () => {
      if (req.headers["x-api-key"] !== options.apiKey) {
        res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "could not authenticate x-api-key" }));
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405).end();
        return;
      }
      const frame = JSON.parse((await readBody(req)) || "{}") as { id?: number; method?: string; params?: { capabilities?: { elicitation?: unknown }; name?: string; arguments?: { policy_id?: unknown } }; result?: unknown; error?: unknown };
      const json = (body: unknown) => res.writeHead(200, { "mcp-session-id": "fake-elicit", "content-type": "application/json" }).end(JSON.stringify(body));
      // the client's answer to one of our requests
      if (frame.method === undefined && typeof frame.id === "number" && waiting.has(frame.id)) {
        const settle = waiting.get(frame.id)!;
        waiting.delete(frame.id);
        settle(frame.result ?? { error: frame.error });
        res.writeHead(202).end();
        return;
      }
      if (frame.method === "initialize") {
        clientCapabilities.push(frame.params?.capabilities);
        canElicit = Boolean(frame.params?.capabilities?.elicitation);
        return json({ jsonrpc: "2.0", id: frame.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake-addigy (test only)", version: "1" } } });
      }
      if (frame.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      if (frame.method === "tools/list") return json({ jsonrpc: "2.0", id: frame.id, result: { tools: TOOLS } });
      if (frame.method !== "tools/call") return json({ jsonrpc: "2.0", id: frame.id, error: { code: -32601, message: "Method not found" } });
      const name = frame.params?.name;
      const text = (value: string, isError = false) => ({ jsonrpc: "2.0", id: frame.id, result: { content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) } });
      if (name === "WhoAmI") return json(text(JSON.stringify({ name: "test-key", organization_id: "org-test-0001" })));
      if (name === "GetPolicies") return json(text(JSON.stringify([{ policyId: "p1" }, { policyId: "p2" }])));
      if (name !== "DeletePolicy") return json(text(`unknown tool ${String(name)}`, true));
      if (!canElicit) return json(text("This operation requires confirmation, and this client does not support elicitation.", true));
      res.writeHead(200, { "mcp-session-id": "fake-elicit", "content-type": "text/event-stream" });
      const elicitId = nextServerId++;
      const answer = new Promise<unknown>((resolve) => waiting.set(elicitId, resolve));
      const send = (body: unknown) => (res as ServerResponse).write(`event: message\ndata: ${JSON.stringify(body)}\n\n`);
      send({
        jsonrpc: "2.0",
        id: elicitId,
        method: "elicitation/create",
        params: {
          message: `Delete policy ${String(frame.params?.arguments?.policy_id ?? "?")}? This cannot be undone.`,
          requestedSchema: options.requestedSchema ?? { type: "object", properties: {} },
        },
      });
      const result = (await answer) as { action?: string };
      answers.push(result);
      if (result?.action === "accept") {
        performed.push(String(frame.params?.arguments?.policy_id));
        send(text("deleted (mock, nothing real happened)"));
      } else {
        send(text(`not deleted: ${String(result?.action)}`, true));
      }
      res.end();
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    answers,
    clientCapabilities,
    performed,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}
