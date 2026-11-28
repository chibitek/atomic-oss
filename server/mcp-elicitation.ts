// MCP elicitation (`elicitation/create`, MCP 2025-06-18): a server asks the
// person something in the middle of a tool call. Atomic answers only the one
// kind a permission card can carry honestly, a confirmation: "Delete policy
// X?" with nothing to type, or a single yes/no field. Addigy's hosted server
// (https://mcp.addigy.com/mcp) refuses every tool that changes data unless
// its client answers one of these.
//
// Anything else (a form asking for text, a URL to open) is never filled in
// for the person: the caller answers `cancel`, which the spec reads as "no
// answer", not as a person saying no.
//
// Pure functions, shared by the remote client (server/mcp-http.ts) and the
// engine drivers that forward a server's elicitation to Atomic (Claude Code
// over stream-json, Codex over its app-server).

export type ElicitationAction = "accept" | "decline" | "cancel";

export interface ElicitationResult {
  action: ElicitationAction;
  content?: Record<string, unknown>;
}

/** A confirmation Atomic can put on a permission card, with the content an
 * Allow returns. */
export interface ElicitationConfirm {
  /** The server's own question, bounded and on one line. */
  message: string;
  /** What `accept` carries back: `{}` or the one yes field set to yes. */
  content: Record<string, unknown>;
}

const MAX_MESSAGE = 600;
const YES = /^(yes|y|true|confirm|confirmed|approve|approved|accept|accepted|allow|proceed|continue|ok)$/i;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function isControl(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return code < 0x20 || code === 0x7f;
}

function oneLine(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // control characters would let a server forge lines on the card
  const text = Array.from(value, (char) => (isControl(char) ? " " : char)).join("").replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE - 1)}…` : text;
}

/** The yes value of one field, or undefined when the field is not a plain
 * yes/no question. */
function yesValue(field: Record<string, unknown>): unknown {
  if (field.type === "boolean") return true;
  if (field.type !== "string") return undefined;
  const options = Array.isArray(field.enum)
    ? field.enum
    : Array.isArray(field.oneOf)
      ? field.oneOf.map((option) => record(option)?.const)
      : [];
  const strings = options.filter((option): option is string => typeof option === "string");
  if (strings.length < 1 || strings.length > 4) return undefined;
  const yes = strings.filter((option) => YES.test(option.trim()));
  return yes.length === 1 ? yes[0] : undefined;
}

/**
 * The confirmation an elicitation asks for, or null when it is anything a
 * permission card cannot answer honestly.
 *
 * Accepted shapes, as `params` of `elicitation/create` (Claude Code forwards
 * the same fields as `message` and `requested_schema`):
 *   - no schema, or an object schema with no properties: accept with `{}`
 *   - exactly one property that is a boolean, or a string whose options hold
 *     exactly one yes word: accept with that field set to yes
 * A `url` mode request is never a confirmation.
 */
export function elicitationConfirm(params: unknown): ElicitationConfirm | null {
  const request = record(params);
  if (!request) return null;
  if (request.mode !== undefined && request.mode !== "form") return null;
  const message = oneLine(request.message);
  if (!message) return null;
  const rawSchema = request.requestedSchema ?? request.requested_schema;
  if (rawSchema === undefined || rawSchema === null) return { message, content: {} };
  const schema = record(rawSchema);
  if (!schema || (schema.type !== undefined && schema.type !== "object")) return null;
  const properties = schema.properties === undefined ? {} : record(schema.properties);
  if (!properties) return null;
  const names = Object.keys(properties);
  if (names.length === 0) return { message, content: {} };
  if (names.length !== 1) return null;
  const name = names[0]!;
  const field = record(properties[name]);
  if (!field) return null;
  const yes = yesValue(field);
  return yes === undefined ? null : { message, content: { [name]: yes } };
}

/** The answer to send for a person's choice on a confirmation card. */
export function elicitationAnswer(confirm: ElicitationConfirm, allowed: boolean): ElicitationResult {
  return allowed ? { action: "accept", content: confirm.content } : { action: "decline" };
}

/** The card text: which server is asking, then its question. */
export function elicitationSummary(server: string | undefined, confirm: ElicitationConfirm): string {
  const name = oneLine(server);
  return name ? `${name} asks: ${confirm.message}` : confirm.message;
}

/** The `tool` of a confirmation card. Its own prefix, so the harness can
 * tell it from any tool and leave it for a person in every approval mode:
 * Full Access, GOD MODE and remembered grants never answer a server that
 * asked a human (server/auto-approve.ts). */
export const ELICITATION_TOOL_PREFIX = "mcp_elicitation__";

export function elicitationTool(server: string | undefined): string {
  return `${ELICITATION_TOOL_PREFIX}${oneLine(server)?.replace(/\s+/g, "_") ?? "mcp"}`;
}

export function isElicitationTool(tool: string): boolean {
  return tool.startsWith(ELICITATION_TOOL_PREFIX);
}

/** Whether a JSON-RPC answer is a valid elicitation result. */
export function isElicitationResult(value: unknown): value is ElicitationResult {
  const result = record(value);
  if (!result) return false;
  if (result.action !== "accept" && result.action !== "decline" && result.action !== "cancel") return false;
  return result.content === undefined || record(result.content) !== null;
}
