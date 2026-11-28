import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ToolActivity } from "./ToolActivity";

describe("ToolActivity", () => {
  it("starts collapsed with an accessible status and escaped input/output", () => {
    const html = renderToStaticMarkup(createElement(ToolActivity, { tool: { name: "Bash", ok: true, input: "echo hi", output: "<script>unsafe()</script>" } }));
    expect(html).toContain("<details");
    expect(html).not.toContain(" open=");
    expect(html).toContain("Bash · Completed · Tool details");
    expect(html).toContain('role="button"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("echo hi");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });
  it("distinguishes pending, failed and unrecorded output", () => {
    const render = (ok?: boolean) => renderToStaticMarkup(createElement(ToolActivity, { tool: { name: "Read", ok } }));
    expect(render()).toContain("Waiting for the tool to finish");
    expect(render(false)).toContain("Failed");
    expect(render(false)).toContain("No output was recorded");
    expect(render(true)).toContain("No output was recorded");
  });
});

describe("ToolActivity MCP rows", () => {
  it("shows the server's mark and plain names instead of the raw MCP id", () => {
    const html = renderToStaticMarkup(createElement(ToolActivity, { tool: { name: "mcp__mochii__get_my_tasks", ok: true, summary: "{\"status\":\"pending\"}" } }));
    expect(html).toContain('data-testid="tool-mcp"');
    expect(html).toContain('src="/mcp/mochii.png"');
    expect(html).toContain(">Mochii<");
    expect(html).toContain(">Get my tasks<");
    expect(html).toContain("Mochii Get my tasks · Completed · Tool details");
    // the raw call stays one click away, not in the row
    expect(html).not.toMatch(/<summary[^]*\{&quot;status&quot;[^]*<\/summary>/);
  });

  it("gives servers without a bundled mark a lettered badge", () => {
    const html = renderToStaticMarkup(createElement(ToolActivity, { tool: { name: "mcp__nexus__search", ok: true } }));
    expect(html).toContain(">Nexus<");
    expect(html).toContain(">N<");
  });

  it("leaves non-MCP tools as they were", () => {
    const html = renderToStaticMarkup(createElement(ToolActivity, { tool: { name: "Bash", ok: true } }));
    expect(html).not.toContain("tool-mcp");
  });
});
