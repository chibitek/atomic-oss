import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { CHIEOS_MCP_SERVERS } from "../shared/mcp-featured.ts";
import {
  CHIEOS_NOT_INCLUDED_FALLBACK,
  CHIBITEK_DEFAULT_MCP_SERVERS, CHIBITEK_MOCHII_URL, CHIBITEK_NEXUS_URL, McpAccessNotices, chibitekMcpDefaultsView, NEXUS_NOT_ENABLED_FALLBACK, isChibitekMochii, isChibitekNexus,
  chieosAccessNotice, isChieosServer, mcpServerTarget, nexusAccessNotice,
} from "./company-mcp-tenancy.ts";

const bridge = (url: string) => ({ command: "/Applications/Atomic.app/node", args: ["/x/mcp-remote/proxy.js", url], env: { CHIBITEK_MCP_BRAND: "nexus" }, enabled: true });
const CALM = "Your organization's Nexus memory space is being set up. Please contact Chibitek and we'll finish turning it on for you.";

describe("Chibitek's hosted servers on any company's computer", () => {
  it("knows the seeded URLs", () => {
    const defaults = readFileSync(new URL("../electron/chibitek-defaults.mjs", import.meta.url), "utf8");
    expect(defaults).toContain(`nexus: "${CHIBITEK_NEXUS_URL}"`);
    expect(defaults).toContain(`mochii: "${CHIBITEK_MOCHII_URL}"`);
  });

  it("finds the URL of a bridge, an npx entry and a remote entry", () => {
    expect(mcpServerTarget(bridge(CHIBITEK_NEXUS_URL))).toBe(CHIBITEK_NEXUS_URL);
    expect(mcpServerTarget({ command: "npx", args: ["-y", "mcp-remote@0.14.3", CHIBITEK_NEXUS_URL] })).toBe(CHIBITEK_NEXUS_URL);
    expect(isChibitekNexus({ type: "http", url: "https://API.nexus.example.invalid/mcp/" })).toBe(true);
    expect(isChibitekMochii(bridge(CHIBITEK_MOCHII_URL))).toBe(true);
    expect(isChibitekNexus({ command: "notes-mcp", args: [] })).toBe(false);
    expect(isChibitekNexus(bridge("https://nexus.moveen.example/mcp"))).toBe(false);
  });
});

describe("the default Chibitek servers, as the phone sees them", () => {
  it("lists Mochii and Nexus, in that order, on every platform", () => {
    expect(CHIBITEK_DEFAULT_MCP_SERVERS.map((server) => [server.name, server.url])).toEqual([["mochii", CHIBITEK_MOCHII_URL], ["nexus", CHIBITEK_NEXUS_URL]]);
  });

  it("says which are configured and on, under any name, with no command, argument or secret", () => {
    const notices = new McpAccessNotices();
    notices.set("work-nexus", CALM);
    const view = chibitekMcpDefaultsView({
      mochii: { ...bridge(CHIBITEK_MOCHII_URL), env: { CHIBITEK_MCP_BRAND: "mochii", SECRET_TOKEN: "do-not-leak" }, enabled: false },
      "work-nexus": { type: "http", url: `${CHIBITEK_NEXUS_URL}/`, headers: { Authorization: "Bearer do-not-leak" } },
      other: { command: "notes-mcp", args: ["--api-key", "do-not-leak"] },
    }, notices);
    expect(view).toEqual([
      { name: "mochii", label: "Mochii", url: CHIBITEK_MOCHII_URL, configured: true, enabled: false },
      { name: "nexus", label: "Nexus", url: CHIBITEK_NEXUS_URL, configured: true, enabled: true, unavailable: CALM },
    ]);
    expect(JSON.stringify(view)).not.toContain("do-not-leak");
    expect(JSON.stringify(view)).not.toContain("proxy.js");
  });

  it("reports a removed default as not configured", () => {
    expect(chibitekMcpDefaultsView(undefined, new McpAccessNotices()).map((server) => server.configured)).toEqual([false, false]);
  });
});

describe("Nexus's calm \"not enabled yet\" answer", () => {
  it("is keyed off the code and shown exactly as Nexus wrote it", () => {
    const body = JSON.stringify({ error: CALM, requestId: "r1", code: "nexus_not_enabled" });
    expect(nexusAccessNotice(body)).toBe(CALM);
    // as a bridge relays it: inside a longer log line
    expect(nexusAccessNotice(`Error POSTing to endpoint (HTTP 403): ${body}\n    at x (proxy.js:1)`)).toBe(CALM);
  });

  it("falls back to Nexus's sentence when the code came without one, and ignores everything else", () => {
    expect(nexusAccessNotice('{"code":"nexus_not_enabled"}')).toBe(NEXUS_NOT_ENABLED_FALLBACK);
    expect(nexusAccessNotice('{"error":"Forbidden","code":"forbidden"}')).toBeUndefined();
    expect(nexusAccessNotice("HTTP 403 Forbidden")).toBeUndefined();
    expect(nexusAccessNotice(JSON.stringify({ error: "x\n".repeat(400), code: "nexus_not_enabled" }))!.length).toBeLessThanOrEqual(300);
  });

  it("keeps a refused server off the bots until it connects again", () => {
    const notices = new McpAccessNotices();
    const servers = { mochii: 1, nexus: 2 };
    notices.set("nexus", CALM);
    expect(notices.get("nexus")).toBe(CALM);
    expect(Object.keys(notices.without(servers))).toEqual(["mochii"]);
    notices.clear("nexus");
    expect(Object.keys(notices.without(servers))).toEqual(["mochii", "nexus"]);
  });
});

describe("every other chieOS server", () => {
  it("is recognised at its exact address only", () => {
    for (const server of CHIEOS_MCP_SERVERS) expect(isChieosServer(bridge(server.url))).toBe(true);
    expect(isChieosServer(bridge("https://mochii-mcp.example.invalid/mcp"))).toBe(true);
    for (const url of ["https://vision-mcp.example.invalid.evil.example/mcp", "https://vision-mcp.example.invalid/other", "http://vision-mcp.example.invalid/mcp", "https://new-mcp.example.invalid/mcp", "https://mcp.linear.app/mcp"]) {
      expect(isChieosServer(bridge(url))).toBe(false);
    }
  });

  it("shows its own words for a plan that does not include it, and nobody else's", () => {
    const refusal = 'HTTP 403: {"error":"access_denied","error_description":"Your plan does not include Vision."}';
    expect(chieosAccessNotice(refusal, bridge("https://vision-mcp.example.invalid/mcp"))).toBe("Your plan does not include Vision.");
    expect(chieosAccessNotice('{"error":"forbidden"}', bridge("https://siem-mcp.example.invalid/mcp"))).toBe(CHIEOS_NOT_INCLUDED_FALLBACK);
    expect(chieosAccessNotice(refusal, bridge("https://mcp.linear.app/mcp"))).toBeUndefined();
    expect(chieosAccessNotice('{"error":"server_error"}', bridge("https://siem-mcp.example.invalid/mcp"))).toBeUndefined();
  });
});
