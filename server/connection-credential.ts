import { z } from "zod";
import type { ConnectionCredential } from "../shared/credential-request.ts";
import { MAX_MCP_SERVERS, isRemoteMcpServer, parseStoredMcpServer, type StoredMcpServer } from "./mcp-registry.ts";

const schema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  url: z.string().max(2048),
  header: z.string().regex(/^[A-Za-z][A-Za-z0-9-]{0,127}$/),
  prefix: z.literal("Bearer ").optional(),
}).strict();
const forbiddenHeaders = /^(host|content-.*|accept|connection|transfer-encoding|proxy-.*|mcp-.*|origin|referer|cookie|set-cookie)$/i;
const fail = (message: string, status = 400): never => { throw Object.assign(new Error(message), { status }); };

/** Non-secret, reviewed destination only. No arbitrary config paths or URLs carrying secrets. */
export function connectionCredential(raw: unknown): ConnectionCredential {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return fail("Provide a connection name, HTTPS URL and credential header, without the secret.");
  const connection = parsed.data;
  let url: URL;
  try { url = new URL(connection.url); } catch { return fail("Use the service's full HTTPS MCP address."); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    return fail("Use an HTTPS MCP address without credentials, query parameters or fragments.");
  }
  if (forbiddenHeaders.test(connection.header)) return fail("Choose the service's credential header, such as x-api-key or Authorization.");
  connection.url = url.href;
  // Reuse the catalog's reserved-name and server validation.
  const server = parseStoredMcpServer(connection.name, { type: "http", url: connection.url });
  if (!server.ok) return fail("This connection name or address is not supported.");
  return connection;
}

/** Keep other headers and settings. Never redirect an existing connection. */
export function connectionCredentialServer(
  connection: ConnectionCredential,
  current: Record<string, unknown>,
  value?: string,
): StoredMcpServer {
  const raw = current[connection.name];
  const parsed = parseStoredMcpServer(connection.name, raw ?? {
    type: "http", url: connection.url, enabled: true, autoAllowReadOnly: false,
  });
  if (!parsed.ok || !isRemoteMcpServer(parsed.server) || parsed.server.url !== connection.url) {
    return fail("This connection changed or uses another address. Request a new secure card.", 409);
  }
  if (raw === undefined && Object.keys(current).length >= MAX_MCP_SERVERS) return fail("The MCP server limit has been reached.");
  const server = parsed.server;
  if (value === undefined) return server;
  if (!value || Buffer.byteLength(value) > 4096 || (/[\r\n]/.test(value) || value.includes(String.fromCharCode(0)))) return fail("Enter a credential of 1 to 4096 bytes on one line.");
  // HTTP field names are case-insensitive: replace just the chosen field.
  const headers = Object.fromEntries(Object.entries(server.headers).filter(([key]) => key.toLowerCase() !== connection.header.toLowerCase()));
  headers[connection.header] = (connection.prefix ?? "") + value;
  return { ...server, headers };
}

export function sameConnectionCredential(a?: ConnectionCredential, b?: ConnectionCredential): boolean {
  return a?.name === b?.name && a?.url === b?.url && a?.header === b?.header && a?.prefix === b?.prefix;
}
