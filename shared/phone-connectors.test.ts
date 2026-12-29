import { describe, expect, it } from "vitest";

import { phoneConnectorDrift, phoneConnectors } from "../scripts/gen-phone-connectors.ts";
import { MCP_FEATURED } from "./mcp-featured.ts";
import { PHONE_CONNECTORS_OPEN, PHONE_CONNECTORS_REFUSED } from "./phone-connectors.ts";

describe("iPhone connectors", () => {
  it("has up to date generated files", () => {
    expect(phoneConnectorDrift()).toEqual([]);
  });

  it("only names services in the Marketplace, and offers none on the older transport", () => {
    const ids = MCP_FEATURED.map((server) => server.id);
    for (const id of [...PHONE_CONNECTORS_OPEN, ...Object.keys(PHONE_CONNECTORS_REFUSED)]) expect(ids).toContain(id);
    expect(phoneConnectors().filter((server) => server.transport !== "http")).toEqual([]);
  });
});
