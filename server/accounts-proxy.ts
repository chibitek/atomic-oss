// Stdio MCP server for a bot's Google and Microsoft accounts.
//
// It holds no account data and no token: tools/list and tools/call are
// forwarded to the harness over loopback with this turn's capability, and
// the harness decides, per call, which accounts this bot may use.
//
// stdout is the MCP transport. Never log there.
import readline from "node:readline";

import { turnTokenReader } from "./turn-token.ts";

type Json = Record<string, unknown>;

const HARNESS = process.env.OMB_HARNESS_URL ?? "http://127.0.0.1:8799";
const currentToken = turnTokenReader(process.env, "OMB_ACCOUNTS_TOKEN");
const TIMEOUT_MS = 3 * 60_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

const send = (message: Json) => process.stdout.write(`${JSON.stringify(message)}\n`);
const result = (id: unknown, value: Json): Json => ({ jsonrpc: "2.0", id, result: value });
const rpcError = (id: unknown, message: string): Json => ({ jsonrpc: "2.0", id, error: { code: -32000, message } });
const textResult = (text: string, isError = false): Json => ({ content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) });

async function harness(path: string, init: RequestInit = {}): Promise<Json> {
  const response = await fetch(`${HARNESS}${path}`, {
    ...init,
    headers: { "content-type": "application/json", authorization: `Bearer ${currentToken()}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  if (text.length > MAX_RESPONSE_BYTES) throw new Error("account tool response was too large");
  let body: Json = {};
  try {
    body = JSON.parse(text) as Json;
  } catch {
    body = {};
  }
  if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `account tools returned HTTP ${response.status}`);
  return body;
}

async function handle(message: Json): Promise<void> {
  const id = message.id;
  const method = String(message.method ?? "");
  if (id === undefined) return;
  if (method === "initialize") {
    const params = (message.params ?? {}) as Json;
    send(result(id, {
      protocolVersion: typeof params.protocolVersion === "string" && params.protocolVersion ? params.protocolVersion : "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "atomic-accounts", version: "1" },
    }));
    return;
  }
  if (method === "ping") {
    send(result(id, {}));
    return;
  }
  if (method === "tools/list") {
    try {
      const body = await harness("/api/internal/accounts/tools");
      send(result(id, { tools: Array.isArray(body.tools) ? body.tools : [] }));
    } catch (error) {
      send(rpcError(id, error instanceof Error ? error.message : String(error)));
    }
    return;
  }
  if (method === "tools/call") {
    const params = (message.params ?? {}) as Json;
    try {
      const body = await harness("/api/internal/accounts/call", {
        method: "POST",
        body: JSON.stringify({ name: String(params.name ?? ""), arguments: params.arguments ?? {} }),
      });
      send(result(id, textResult(typeof body.text === "string" ? body.text : "", body.isError === true)));
    } catch (error) {
      send(result(id, textResult(error instanceof Error ? error.message : String(error), true)));
    }
    return;
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
}

const input = readline.createInterface({ input: process.stdin, terminal: false });
input.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message: Json;
  try {
    message = JSON.parse(trimmed) as Json;
  } catch {
    return;
  }
  void handle(message).catch((error) => {
    if (message.id !== undefined) send(rpcError(message.id, error instanceof Error ? error.message : String(error)));
  });
});
input.on("close", () => process.exit(0));
