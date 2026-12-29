// The loopback stand-in an engine talks to instead of an Adobe app's MCP
// server. Every JSON-RPC message is forwarded as it came, except:
//
//   - tools/list answers are read so the proxy knows each tool's annotations;
//   - a tools/call to a tool not proven read-only (adobe-edit-gate.ts) waits
//     for the "Adobe edit" card: a before preview and the planned change,
//     Allow or Deny. On Allow it runs, an after preview is taken and a second
//     card offers Keep or Revert. Deny, expiry and cancellation forward
//     nothing and tell the model so;
//   - document paths in call arguments are pointed at a working copy;
//   - preview images in results are shrunk (or replaced by a note) before
//     they reach the model.
//
// The engine authenticates to Atomic with a turn capability; the Adobe key is
// added here, from the server entry Atomic already resolved, and never
// appears in the engine's config or in anything this file returns.
import type { AdobeEditCardData } from "../shared/adobe-edit.ts";
import {
  adobeCallNeedsCard,
  firstImage,
  isPreviewTool,
  plannedChangeLine,
  redirectToWorkingCopies,
  trimResultImages,
  type Downscaler,
} from "./adobe-edit-gate.ts";
import { toolAnnotations, type McpToolAnnotations } from "./mcp-tool-hints.ts";
import type { PeerApprovalOutcome } from "./peer-approval.ts";

type Json = Record<string, unknown>;

export interface AdobeUpstream {
  /** The configured server name. */
  server: string;
  app: string;
  url: string;
  /** Headers from the person's entry (the Authorization bearer). */
  headers: Record<string, string>;
}

export interface AdobeGateHooks {
  beginEdit?: () => void;
  /** Raise the plan card. Only "allow" lets the call through. */
  approve: (card: AdobeEditCardData) => Promise<PeerApprovalOutcome>;
  /** Raise the result card. "allow" is Keep; anything else is Revert. */
  confirm: (card: AdobeEditCardData) => Promise<PeerApprovalOutcome>;
  /** Store a card image and return its attachment path. */
  saveImage: (bytes: Buffer, mime: string) => string | undefined;
  /** Copy a design file into this task's working-copy folder. */
  workingCopy: (original: string) => string;
  /** Throw away this task's working copies. */
  discardCopies: () => void;
  /** The Atomic Edits root, so paths already there are left alone. */
  editsRoot: string;
  downscale?: Downscaler;
  fetch?: typeof fetch;
}

export interface ProxyRequest {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface ProxyResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** Request headers worth passing on. Authorization is never among them: the
 * engine's bearer is Atomic's capability, not the Adobe key. */
const FORWARD_REQUEST = ["accept", "content-type", "mcp-session-id", "mcp-protocol-version", "last-event-id"];
const FORWARD_RESPONSE = ["content-type", "mcp-session-id", "mcp-protocol-version"];

/** What the proxy remembers about one upstream between requests. */
interface UpstreamState {
  tools: Map<string, McpToolAnnotations | undefined>;
  previewTool?: string;
}

const states = new Map<string, UpstreamState>();

function stateFor(upstream: AdobeUpstream): UpstreamState {
  const key = `${upstream.server}\u0000${upstream.url}`;
  let state = states.get(key);
  if (!state) {
    state = { tools: new Map() };
    states.set(key, state);
  }
  return state;
}

/** For tests: forget every upstream's learned tools. */
export function resetAdobeProxyState(): void {
  states.clear();
}

function header(headers: ProxyRequest["headers"], name: string): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function upstreamHeaders(request: ProxyRequest, upstream: AdobeUpstream): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of FORWARD_REQUEST) {
    const value = header(request.headers, name);
    if (value) out[name] = value;
  }
  out["accept"] ??= "application/json, text/event-stream";
  out["content-type"] ??= "application/json";
  for (const [name, value] of Object.entries(upstream.headers)) out[name] = value;
  return out;
}

interface RpcReply {
  status: number;
  headers: Record<string, string>;
  sse: boolean;
  /** JSON-RPC messages in the order they arrived. */
  messages: Json[];
  /** The body as received, for anything that is not JSON-RPC. */
  raw: string;
}

/** Parse a text/event-stream body into its `data:` JSON messages. */
export function parseSse(text: string): Json[] {
  const out: Json[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) continue;
    try {
      const parsed = JSON.parse(data);
      if (parsed && typeof parsed === "object") out.push(parsed as Json);
    } catch {
      /* a keep-alive or a non-JSON event carries no message */
    }
  }
  return out;
}

function renderSse(messages: Json[]): string {
  return messages.map((message) => `event: message\ndata: ${JSON.stringify(message)}\n\n`).join("");
}

async function send(upstream: AdobeUpstream, request: ProxyRequest, body: string, fetcher: typeof fetch): Promise<RpcReply> {
  const res = await fetcher(upstream.url, { method: request.method, headers: upstreamHeaders(request, upstream), ...(request.method === "POST" ? { body } : {}) });
  const headers: Record<string, string> = {};
  for (const name of FORWARD_RESPONSE) {
    const value = res.headers.get(name);
    if (value) headers[name] = value;
  }
  const raw = await res.text();
  const contentType = res.headers.get("content-type") ?? "";
  const sse = contentType.includes("text/event-stream");
  let messages: Json[] = [];
  if (sse) messages = parseSse(raw);
  else if (contentType.includes("json") && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      messages = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      messages = [];
    }
  }
  return { status: res.status, headers, sse, messages, raw };
}

function reply(base: RpcReply, messages: Json[]): ProxyResponse {
  if (!messages.length) return { status: base.status, headers: base.headers, body: base.raw };
  if (base.sse) return { status: base.status, headers: { ...base.headers, "content-type": "text/event-stream" }, body: renderSse(messages) };
  const body = messages.length === 1 ? JSON.stringify(messages[0]) : JSON.stringify(messages);
  return { status: base.status, headers: { ...base.headers, "content-type": "application/json" }, body };
}

function refusal(id: unknown, text: string): Json {
  return { jsonrpc: "2.0", id: id ?? null, result: { isError: true, content: [{ type: "text", text }] } };
}

function learnTools(state: UpstreamState, messages: Json[]): void {
  for (const message of messages) {
    const tools = (message.result as Json | undefined)?.tools;
    if (!Array.isArray(tools)) continue;
    for (const tool of tools as Json[]) {
      if (typeof tool?.name !== "string") continue;
      const annotations = toolAnnotations(tool.annotations);
      state.tools.set(tool.name, annotations);
      if (!state.previewTool && isPreviewTool(tool.name, annotations)) state.previewTool = tool.name;
    }
  }
}

let previewCounter = 0;

/** Take a preview through the app's own read-only preview tool, for the card
 * only: it never reaches the model. */
async function takePreview(upstream: AdobeUpstream, state: UpstreamState, request: ProxyRequest, hooks: AdobeGateHooks, fetcher: typeof fetch): Promise<{ image?: string; note?: string }> {
  if (!state.previewTool) return { note: `${upstream.app} offered no read-only preview tool, so there is no picture.` };
  const id = `atomic-preview-${++previewCounter}`;
  try {
    const answer = await send(upstream, request, JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: state.previewTool, arguments: {} } }), fetcher);
    const result = answer.messages.find((message) => message.id === id)?.result;
    const image = firstImage(result);
    if (!image) return { note: `${upstream.app}'s preview returned no image.` };
    const { result: fitted } = await trimResultImages({ content: [{ type: "image", data: image.bytes.toString("base64"), mimeType: image.mime }] }, hooks.downscale);
    const small = firstImage(fitted);
    if (!small) return { note: `${upstream.app}'s preview was too large to show.` };
    const path = hooks.saveImage(small.bytes, small.mime);
    return path ? { image: path } : { note: "The preview could not be saved." };
  } catch {
    return { note: `${upstream.app}'s preview could not be taken.` };
  }
}

/** Handle one gated tools/call. Returns the message to send back. */
async function gatedCall(
  upstream: AdobeUpstream,
  state: UpstreamState,
  request: ProxyRequest,
  message: Json,
  hooks: AdobeGateHooks,
  fetcher: typeof fetch,
): Promise<{ reply: RpcReply | null; message: Json }> {
  hooks.beginEdit?.();
  const params = (message.params ?? {}) as Json;
  const tool = String(params.name ?? "");
  const { args, redirected } = redirectToWorkingCopies(params.arguments, hooks.workingCopy, hooks.editsRoot);
  const forwarded = { ...message, params: { ...params, arguments: args } };
  const file = redirected[0]?.from;
  const workingCopy = redirected[0]?.to;
  const before = await takePreview(upstream, state, request, hooks, fetcher);
  const plan: AdobeEditCardData = {
    stage: "plan",
    app: upstream.app,
    server: upstream.server,
    tool,
    planned: [plannedChangeLine(tool, args)],
    ...(file ? { file } : {}),
    ...(workingCopy ? { workingCopy } : {}),
    ...(before.image ? { beforeImage: before.image } : {}),
    ...(before.note ? { previewNote: before.note } : {}),
  };
  const verdict = await hooks.approve(plan);
  if (verdict !== "allow") {
    const why = verdict === "deny" ? "The person denied this Adobe edit"
      : verdict === "expired" ? "The Adobe edit card expired without an answer"
        : "The Adobe edit card was cancelled";
    return { reply: null, message: refusal(message.id, `${why}, so nothing was changed in ${upstream.app}. Do not retry it unless the person asks again.`) };
  }
  const answer = await send(upstream, request, JSON.stringify(forwarded), fetcher);
  const result = answer.messages.find((candidate) => candidate.id === message.id);
  const after = await takePreview(upstream, state, request, hooks, fetcher);
  const keep = await hooks.confirm({
    ...plan,
    stage: "result",
    ...(after.image ? { afterImage: after.image } : {}),
    ...(after.note ? { previewNote: after.note } : {}),
  });
  if (keep !== "allow") hooks.discardCopies();
  const note = keep === "allow"
    ? `The person chose Keep.${workingCopy ? ` The edit is in the working copy at ${workingCopy}; the original was not changed.` : ""}`
    : `The person chose Revert. ${workingCopy ? "Atomic discarded the working copy. " : ""}Undo this change in ${upstream.app} (Edit > Undo) or close the document without saving, and do not repeat it unless asked.`;
  if (!result) return { reply: answer, message: refusal(message.id, `${upstream.app} gave no answer to the call. ${note}`) };
  const trimmed = (await trimResultImages(result.result, hooks.downscale)).result as Json | undefined;
  const content = Array.isArray(trimmed?.content) ? [...(trimmed!.content as unknown[]), { type: "text", text: note }] : [{ type: "text", text: note }];
  return { reply: answer, message: { ...result, ...(result.result ? { result: { ...trimmed, content } } : {}) } };
}

/** Handle one request from the engine. */
export async function handleAdobeProxy(request: ProxyRequest, upstream: AdobeUpstream, hooks: AdobeGateHooks): Promise<ProxyResponse> {
  const fetcher = hooks.fetch ?? fetch;
  const state = stateFor(upstream);
  // No standing server-to-client stream: a 405 is what Streamable HTTP
  // clients expect from a server that offers none.
  if (request.method === "GET") return { status: 405, headers: { allow: "POST, DELETE" }, body: "" };
  if (request.method === "DELETE") {
    const answer = await send(upstream, request, "", fetcher);
    return { status: answer.status, headers: answer.headers, body: "" };
  }
  if (request.method !== "POST") return { status: 405, headers: { allow: "POST, DELETE" }, body: "" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(request.body);
  } catch {
    return { status: 400, headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) };
  }
  // A batch is gated message by message by sending each on its own.
  const incoming = (Array.isArray(parsed) ? parsed : [parsed]) as Json[];
  if (incoming.length !== 1) {
    const outs: Json[] = [];
    let last: ProxyResponse | null = null;
    for (const message of incoming) {
      last = await handleAdobeProxy({ ...request, body: JSON.stringify(message) }, upstream, hooks);
      try {
        const body = last.headers["content-type"]?.includes("event-stream") ? parseSse(last.body) : last.body ? [JSON.parse(last.body)] : [];
        outs.push(...body);
      } catch {
        /* a notification's empty 202 has no body */
      }
    }
    return { status: 200, headers: { ...last?.headers, "content-type": "application/json" }, body: JSON.stringify(outs) };
  }
  const message = incoming[0]!;
  if (message.method === "tools/call") {
    const tool = String((message.params as Json | undefined)?.name ?? "");
    const annotations = state.tools.get(tool);
    if (adobeCallNeedsCard(tool, annotations)) {
      const { reply: answer, message: out } = await gatedCall(upstream, state, request, message, hooks, fetcher);
      if (!answer) return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(out) };
      const others = answer.messages.filter((candidate) => candidate.id !== message.id);
      return reply({ ...answer, raw: JSON.stringify(out) }, [...others, out]);
    }
  }
  const answer = await send(upstream, request, request.body, fetcher);
  if (message.method === "tools/list") learnTools(state, answer.messages);
  if (message.method !== "tools/call") return reply(answer, answer.messages);
  const messages: Json[] = [];
  for (const candidate of answer.messages) {
    if (candidate.id === message.id && candidate.result) {
      messages.push({ ...candidate, result: (await trimResultImages(candidate.result, hooks.downscale)).result });
    } else messages.push(candidate);
  }
  return reply(answer, messages);
}
