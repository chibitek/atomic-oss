import { describe, expect, it } from "vitest";

import { humanizeServerName, humanizeToolName } from "./mcp-tool-ref.ts";

describe("MCP display names", () => {
  it("turns tool names into plain words", () => {
    expect(humanizeToolName("get_my_tasks")).toBe("Get my tasks");
    expect(humanizeToolName("github.list-repositories")).toBe("Github list repositories");
  });

  it("title-cases server names", () => {
    expect(humanizeServerName("mochii")).toBe("Mochii");
    expect(humanizeServerName("google-drive")).toBe("Google Drive");
  });
});
