// A stand-in Nexus for tests: the MCP tools Atomic's write-back and read-back
// call, over streamable HTTP, with Nexus's own rules where they matter here.
// It keeps every memory and file per scope, records every tools/call, checks
// a file's checksum the way Nexus does, and can be switched off to play an
// unreachable Nexus. Never a real account; loopback only.
//
// Private scope (chibitek/nexus#151): a call carrying a valid `private_proof`
// (signed by a key registered with private_scope_register) is the Private
// Bot's; it reads work plus personal items, and its writes, edits and deletes
// are personal only. Every other call sees and changes work items only, and
// asking it for the personal scope is refused.
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { keyIdFor, verifyPrivateScopeProof, type PrivateScopeProof } from "../private-scope-key.ts";

export interface FakeNexusSource {
  surface?: string;
  bot?: string;
  thread_id?: string;
  origin_url?: string;
  scope?: "work" | "personal";
}

export interface FakeNexusMemory {
  id: string;
  title: string;
  content: string;
  result?: string;
  next_steps?: string;
  tags: string[];
  source_message_id?: string;
  write_source: FakeNexusSource;
  created_at: string;
  deleted?: boolean;
}

export interface FakeNexusFile {
  id: string;
  kind: string;
  filename: string;
  title?: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  bytes: Buffer;
  tags: string[];
  write_source: FakeNexusSource;
  created_at: string;
  deleted?: boolean;
}

export interface FakeNexus {
  url: string;
  calls: Array<{ tool: string; args: Record<string, unknown> }>;
  memories: FakeNexusMemory[];
  files: FakeNexusFile[];
  /** Answer every request with HTTP 503, as an unreachable Nexus would. */
  setDown(down: boolean): void;
  /** Every raw request body the server received, to prove a secret never left. */
  rawBodies: string[];
  /** Registered Private Bot public keys (base64url). */
  privateKeys: string[];
  /** Refuse private_scope_* (an older Nexus without #151). */
  setPrivateScopeUnavailable(value: boolean): void;
  close(): Promise<void>;
}

const PERSON = "7c32c98b-7ea5-46b1-a5c5-62c72007f77b";

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function view(source: FakeNexusSource, at: string) {
  return {
    surface: source.surface ?? null,
    bot: source.bot ?? null,
    thread_id: source.thread_id ?? null,
    person: PERSON,
    origin_url: source.origin_url ?? null,
    scope: source.scope ?? "work",
    at,
  };
}

/** Nexus's read rule: a signed Private Bot call reads work and personal
 * (or one of them when asked); anything else reads work only. */
function inScope(source: FakeNexusSource, scope: unknown, privateCall: boolean): boolean {
  const rowScope = source.scope ?? "work";
  if (!privateCall) return rowScope === "work";
  const wanted = scope === "personal" || scope === "work" ? scope : "all";
  return wanted === "all" || rowScope === wanted;
}

export async function startFakeNexus(): Promise<FakeNexus> {
  const calls: FakeNexus["calls"] = [];
  const memories: FakeNexusMemory[] = [];
  const files: FakeNexusFile[] = [];
  const rawBodies: string[] = [];
  const privateKeys: string[] = [];
  let down = false;
  let privateUnavailable = false;
  const keyFor = (keyId: unknown) => privateKeys.find((key) => keyIdFor(Buffer.from(key, "base64url")) === keyId);
  const verified = (tool: string, proof: unknown): boolean => {
    if (!proof || typeof proof !== "object") return false;
    const key = keyFor((proof as PrivateScopeProof).key_id);
    return Boolean(key && verifyPrivateScopeProof(key, tool, proof as PrivateScopeProof));
  };

  const memoryView = (m: FakeNexusMemory) => ({
    id: m.id, title: m.title, content: m.content, result: m.result ?? null, next_steps: m.next_steps ?? null,
    tags: m.tags, created_at: m.created_at, source: view(m.write_source, m.created_at),
  });
  const fileView = (f: FakeNexusFile) => ({
    id: f.id, kind: f.kind, filename: f.filename, title: f.title ?? null, content_type: f.content_type,
    size_bytes: f.size_bytes, sha256: f.sha256, tags: f.tags, created_at: f.created_at, source: view(f.write_source, f.created_at),
  });

  const tool = (name: string, rawArgs: Record<string, unknown>): Record<string, unknown> => {
    const { private_proof: proof, ...args } = rawArgs;
    if (name.startsWith("private_scope_")) {
      if (privateUnavailable) return { success: false, error: "private_scope_unavailable" };
      const publicKey = typeof args.public_key === "string" ? args.public_key : "";
      if (name === "private_scope_status") return { success: true, registered: privateKeys.length > 0, this_key_active: privateKeys.includes(publicKey) };
      if (name === "private_scope_register") {
        if (privateKeys.includes(publicKey)) return { success: true, key_id: keyIdFor(Buffer.from(publicKey, "base64url")) };
        if (privateKeys.length && !verified(name, proof)) return { success: false, error: "private_proof_invalid" };
        privateKeys.push(publicKey);
        return { success: true, key_id: keyIdFor(Buffer.from(publicKey, "base64url")) };
      }
      return { success: false, error: `Unknown tool: ${name}` };
    }
    if (proof !== undefined && !verified(name, proof)) return { success: false, error: "private_proof_invalid" };
    const privateCall = proof !== undefined;
    if (!privateCall && args.scope === "personal") return { success: false, error: "personal_scope_requires_private_bot" };
    const writeSource = (args.write_source ?? {}) as FakeNexusSource;
    const source: FakeNexusSource = privateCall ? { ...writeSource, scope: "personal" } : writeSource;
    // Edits and deletes: personal rows for the Private Bot, work rows for anyone else.
    const mutable = (item: { write_source: FakeNexusSource }) => (item.write_source.scope ?? "work") === (privateCall ? "personal" : "work");
    const now = new Date().toISOString();
    switch (name) {
      case "memory_write": {
        const memory: FakeNexusMemory = {
          id: randomUUID(), title: String(args.title), content: String(args.content),
          ...(typeof args.result === "string" ? { result: args.result } : {}),
          ...(typeof args.next_steps === "string" ? { next_steps: args.next_steps } : {}),
          tags: Array.isArray(args.tags) ? args.tags.map(String) : [],
          ...(typeof args.source_message_id === "string" ? { source_message_id: args.source_message_id } : {}),
          write_source: source, created_at: now,
        };
        memories.push(memory);
        return { success: true, id: memory.id, source: view(source, now) };
      }
      case "memory_list": {
        const live = memories.filter((m) => !m.deleted && inScope(m.write_source, args.scope, privateCall)).reverse();
        return { success: true, memories: live.slice(0, Number(args.limit) || 50).map(memoryView), total: live.length };
      }
      case "memory_search": {
        const words = String(args.query ?? "").toLowerCase().split(/\s+/).filter((w) => w.length > 2);
        const hits = memories.filter((m) => !m.deleted && inScope(m.write_source, args.scope, privateCall)
          && words.some((w) => `${m.title} ${m.content}`.toLowerCase().includes(w)));
        return { success: true, results: hits.slice(0, Number(args.limit) || 10).map((m) => ({ memory: memoryView(m), similarity: 0.9 })) };
      }
      case "memory_get": {
        const m = memories.find((x) => x.id === args.id && !x.deleted && inScope(x.write_source, "all", privateCall));
        return { success: true, memory: m ? memoryView(m) : null };
      }
      case "memory_update": {
        const m = memories.find((x) => x.id === args.id && !x.deleted && mutable(x));
        if (!m) return { success: false, error: "Memory not found" };
        if (typeof args.title === "string") m.title = args.title;
        if (typeof args.content === "string") m.content = args.content;
        return { success: true, id: m.id };
      }
      case "memory_delete": {
        const m = memories.find((x) => x.id === args.id && !x.deleted && mutable(x));
        if (!m) return { success: false, error: "Memory not found" };
        m.deleted = true;
        return { success: true, message: "Memory deleted" };
      }
      case "files_write": {
        const bytes = Buffer.from(String(args.content_base64 ?? ""), "base64");
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        if (args.sha256 && args.sha256 !== sha256) return { success: false, error: "sha256 does not match the uploaded bytes" };
        const existing = files.find((f) => !f.deleted && f.sha256 === sha256 && f.write_source.thread_id === source.thread_id);
        if (existing) return { success: true, created: false, file: fileView(existing) };
        const file: FakeNexusFile = {
          id: randomUUID(), kind: String(args.kind), filename: String(args.filename),
          ...(typeof args.title === "string" ? { title: args.title } : {}),
          content_type: String(args.content_type), size_bytes: bytes.length, sha256, bytes,
          tags: Array.isArray(args.tags) ? args.tags.map(String) : [], write_source: source, created_at: now,
        };
        files.push(file);
        return { success: true, created: true, file: fileView(file) };
      }
      case "files_list": {
        const q = typeof args.query === "string" ? args.query.toLowerCase() : "";
        const live = files.filter((f) => !f.deleted && inScope(f.write_source, args.scope, privateCall)
          && (!q || `${f.filename} ${f.title ?? ""}`.toLowerCase().includes(q))).reverse();
        return { success: true, files: live.slice(0, Number(args.limit) || 20).map(fileView) };
      }
      case "files_get": {
        const f = files.find((x) => x.id === args.id && !x.deleted && inScope(x.write_source, "all", privateCall));
        if (!f) return { success: false, error: "Not found" };
        return {
          success: true, file: fileView(f), url: `https://storage.invalid/nexus-files/${f.id}`, url_expires_in: 600,
          ...(args.include_text === true && f.content_type.startsWith("text/") ? { text: f.bytes.toString("utf8") } : {}),
        };
      }
      case "files_delete": {
        const f = files.find((x) => x.id === args.id && !x.deleted && mutable(x));
        if (!f) return { success: false, error: "Not found" };
        f.deleted = true;
        return { success: true, message: "File forgotten" };
      }
      default:
        return { success: false, error: `Unknown tool: ${name}` };
    }
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      rawBodies.push(body);
      if (down) {
        res.writeHead(503).end();
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(req.method === "DELETE" ? 200 : 405).end();
        return;
      }
      const frame = JSON.parse(body || "{}") as { id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } };
      if (frame.method === "notifications/initialized") {
        res.writeHead(202).end();
        return;
      }
      let result: unknown;
      if (frame.method === "initialize") {
        result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake-nexus", version: "1" } };
      } else if (frame.method === "tools/list") {
        result = { tools: [] };
      } else if (frame.method === "tools/call") {
        const name = String(frame.params?.name ?? "");
        const args = frame.params?.arguments ?? {};
        calls.push({ tool: name, args });
        const answer = tool(name, args);
        result = { content: [{ type: "text", text: JSON.stringify(answer) }], isError: answer.success === false };
      } else {
        res.writeHead(202).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "fake-nexus-session" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    calls,
    memories,
    files,
    rawBodies,
    privateKeys,
    setPrivateScopeUnavailable: (value) => { privateUnavailable = value; },
    setDown: (value) => { down = value; },
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}
