import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { McpConnectionScopePicker } from "./McpConnectionScopePicker";
import { draftFor, draftMcpBody, EMPTY_DRAFT, mcpAuthMessage, parseMcpArguments, parseMcpEnvironment, parseMcpHeaders, readOnlyProbeTools } from "./McpServersPanel";
import { setLocale, t } from "@/lib/i18n";

afterEach(() => setLocale("en"));

describe("MCP server form", () => {
  it("uses one explicit argument per line", () => {
    expect(parseMcpArguments("-y\n  @scope/server  \n\n--read-only")).toEqual([
      "-y",
      "@scope/server",
      "--read-only",
    ]);
  });

  it("preserves write-only saved values without putting them back in the form", () => {
    expect(parseMcpEnvironment("TOKEN=\nMODE=read-only", ["TOKEN"])).toEqual({
      ok: true,
      env: { TOKEN: true, MODE: "read-only" },
    });
  });

  it("rejects malformed and duplicate environment names", () => {
    expect(parseMcpEnvironment("NOT A KEY=value")).toEqual({
      ok: false,
      error: { key: "mcp.env.invalidName", params: { key: "NOT A KEY" } },
    });
    expect(parseMcpEnvironment("TOKEN=one\nTOKEN=two")).toEqual({
      ok: false,
      error: { key: "mcp.env.duplicate", params: { key: "TOKEN" } },
    });
  });

  it("reads headers as Name: value lines, keeping saved values behind blanks", () => {
    expect(parseMcpHeaders("Authorization: Bearer abc:def\nX-Org:acme\n\nCookie: ", ["Cookie"])).toEqual({
      ok: true,
      headers: { Authorization: "Bearer abc:def", "X-Org": "acme", Cookie: true },
    });
    expect(parseMcpHeaders("Authorization Bearer x")).toEqual({
      ok: false,
      error: { key: "mcp.headers.useColon", params: { line: "Authorization Bearer x" } },
    });
    expect(parseMcpHeaders("Bad Header: x")).toEqual({
      ok: false,
      error: { key: "mcp.headers.invalidName", params: { key: "Bad Header" } },
    });
    expect(parseMcpHeaders("X-A: 1\nX-A: 2")).toEqual({
      ok: false,
      error: { key: "mcp.headers.duplicate", params: { key: "X-A" } },
    });
  });

  it("retains the offending input while an existing error changes language", () => {
    setLocale("de");
    const result = parseMcpEnvironment("TOKEN_WITHOUT_EQUALS");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("Expected an environment error");

    expect(t(result.error.key, result.error.params)).toContain("TOKEN_WITHOUT_EQUALS");
    setLocale("en");
    expect(t(result.error.key, result.error.params)).toBe('Use KEY=value for “TOKEN_WITHOUT_EQUALS”.');
  });
});

describe("read-only tools in a connection test", () => {
  it("lists only tools the server marks read-only and not destructive", () => {
    expect(readOnlyProbeTools([
      { name: "list_tasks", annotations: { readOnlyHint: true } },
      { name: "create_task", annotations: { readOnlyHint: false } },
      { name: "purge", annotations: { readOnlyHint: true, destructiveHint: true } },
      { name: "whoami" },
    ])).toEqual(["list_tasks"]);
    expect(readOnlyProbeTools(undefined)).toEqual([]);
  });
});

describe("MCP sign-in state", () => {
  const now = 1_000_000;
  it("tells the person how long bots wait before trying again", () => {
    expect(mcpAuthMessage({ status: "backoff", failures: 1, retryAt: now + 60_000 }, now)).toEqual({ key: "mcp.auth.retryInOne" });
    expect(mcpAuthMessage({ status: "backoff", failures: 2, retryAt: now + 4.5 * 60_000 }, now)).toEqual({ key: "mcp.auth.retryInMany", params: { minutes: 5 } });
    expect(mcpAuthMessage({ status: "backoff", failures: 3, retryAt: now - 1 }, now)).toEqual({ key: "mcp.auth.retryNextTurn" });
  });

  it("says when bots stopped and only Reconnect brings the app back", () => {
    const message = mcpAuthMessage({ status: "needs-reconnect", failures: 5 }, now);
    expect(message).toEqual({ key: "mcp.auth.stopped" });
    expect(t(message.key)).toContain("Reconnect");
    expect(t("mcp.auth.badge")).toBe("Needs reconnect");
    expect(t("mcp.reconnect")).toBe("Reconnect");
  });
});


describe("simple hosted connections", () => {
  it("creates a browser sign-in connection with only a name and URL, and round-trips editing", () => {
    const draft = { ...EMPTY_DRAFT, name: "Suno", url: "https://api.suno.com/mcp" };
    const result = draftMcpBody(draft, undefined);
    expect(result).toEqual({ ok: true, body: { command: "npx", args: ["-y", "mcp-remote@0.14.3", draft.url], env: {} } });
    expect(draftFor({ name: draft.name, command: "npx", args: ["-y", "mcp-remote@0.14.3", draft.url], envKeys: [], enabled: false })).toEqual(draft);
  });

  it.each(["https://", "file:///tmp/server", "https://user:password@example.com/mcp"])("rejects unsafe or malformed URL %s", (url) => {
    expect(draftMcpBody({ ...EMPTY_DRAFT, name: "Suno", url }, undefined).ok).toBe(false);
  });

  it("preserves existing direct headers and command settings on edit", () => {
    const remote = { name: "service", type: "sse" as const, url: "https://example.com/sse", headerKeys: ["Authorization"], enabled: false };
    expect(draftMcpBody(draftFor(remote), remote)).toEqual({ ok: true, body: { type: "sse", url: remote.url, headers: { Authorization: true } } });
    const local = { name: "local", command: "node", args: ["server.js"], envKeys: ["TOKEN"], enabled: false };
    expect(draftFor(local).transport).toBe("stdio");
    expect(draftMcpBody(draftFor(local), local)).toEqual({ ok: true, body: { command: "node", args: ["server.js"], env: { TOKEN: true } } });
  });
});

describe("MCP connection scope control", () => {
  const markup = (personal: boolean) => renderToStaticMarkup(
    createElement(McpConnectionScopePicker, { name: "nexus", personal, onChange: () => {} }),
  );

  it("always renders both Company and Personal with the active one checked", () => {
    expect(markup(false)).toMatch(/<button[^>]*aria-checked="true"[^>]*>Company</);
    expect(markup(false)).toMatch(/<button[^>]*aria-checked="false"[^>]*>Personal</);

    expect(markup(true)).toMatch(/<button[^>]*aria-checked="true"[^>]*>Personal</);
    expect(markup(true)).toMatch(/<button[^>]*aria-checked="false"[^>]*>Company</);
  });

  it("names the control for assistive technology with the server name", () => {
    expect(markup(true)).toContain('aria-label="Connection scope for nexus"');
  });
});
