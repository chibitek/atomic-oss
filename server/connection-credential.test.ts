import { describe, expect, it } from "vitest";
import { connectionCredential, connectionCredentialServer, sameConnectionCredential } from "./connection-credential.ts";
import { credentialConfigPatch, credentialIsConfigured } from "../shared/credential-request.ts";

const destination = { name: "sample", url: "https://example.com/mcp", header: "x-api-key" };
describe("secure connection credential", () => {
  it("accepts a service-neutral destination and preserves unrelated settings", () => {
    const c = connectionCredential(destination);
    const server = connectionCredentialServer(c, { sample: { type: "http", url: c.url, enabled: false, headers: { "X-API-Key": "old-fixture", "X-Scope": "fixture" } } }, "fixture-only-value");
    expect(server).toMatchObject({ enabled: false, headers: { "x-api-key": "fixture-only-value", "X-Scope": "fixture" } });
    expect("headers" in server && Object.keys(server.headers)).not.toContain("X-API-Key");
    expect(credentialIsConfigured({ mcpServers: { sample: server } }, "connectionSecret", c)).toBe(false);
    expect(credentialIsConfigured({ mcpServers: { sample: server } }, "connectionSecret", { ...c, saved: true })).toBe(true);
    expect(() => credentialConfigPatch("connectionSecret", "fixture-only-value")).toThrow("secure card");
  });
  it("rejects secret-bearing URLs, protocol headers, reserved names and caller-set save state", () => {
    for (const patch of [{ url: "http://example.com/mcp" }, { url: "https://u:p@example.com/mcp" }, { url: "https://example.com/mcp?key=value" }, { header: "Host" }, { header: "Content-Length" }, { header: "x\r\nother" }, { name: "agents" }, { saved: true }]) {
      expect(() => connectionCredential({ ...destination, ...patch })).toThrow();
    }
  });
  it("refuses redirection, a changed transport, blank and multiline credentials", () => {
    const c = connectionCredential(destination);
    expect(() => connectionCredentialServer(c, { sample: { type: "http", url: "https://other.example/mcp" } }, "fixture")).toThrow("changed");
    expect(() => connectionCredentialServer(c, { sample: { command: "node", args: [] } }, "fixture")).toThrow("changed");
    for (const value of ["", "a\nb", "a\rb", "a\0b", "a".repeat(4097)]) expect(() => connectionCredentialServer(c, {}, value)).toThrow();
    expect(sameConnectionCredential(c, { ...c, header: "Authorization" })).toBe(false);
    expect(connectionCredentialServer({ ...c, prefix: "Bearer " }, {}, "fixture")).toMatchObject({ headers: { "x-api-key": "Bearer fixture" }, autoAllowReadOnly: false });
  });
});

it("reports Addigy's authentication rejection without echoing server-supplied secrets", async () => {
  const { RemoteMcpClient } = await import("./mcp-http.ts");
  const client = new RemoteMcpClient({ type: "http", url: "https://example.com/mcp", headers: {} }, {
    fetch: async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32001, message: "could not authenticate x-api-key fixture-only-value" } }), { headers: { "content-type": "application/json" } }),
  });
  await expect(client.initialize("Fixture", AbortSignal.timeout(1000))).rejects.toMatchObject({ kind: "authentication", message: "The server rejected the connection credential." });
});
