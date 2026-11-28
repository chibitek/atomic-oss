import { describe, expect, it } from "vitest";
import { nexusClientFromTools, validClientId } from "./client-link.ts";

const pretty = (value: unknown) => JSON.stringify(value, null, 2);

describe("nexusClientFromTools", () => {
  it("returns the one client the turn's Nexus calls named", () => {
    expect(nexusClientFromTools([
      { name: "mcp__nexus__get_customer", input: pretty({ kyc_customer_id: "cust-123" }) },
      { name: "mcp__claude_ai_Nexus__list_customer_sources", input: pretty({ kyc_customer_id: "cust-123", limit: 5 }) },
      { name: "Bash", input: pretty({ command: "ls" }) },
    ])).toBe("cust-123");
  });

  it("links nothing when no Nexus call named a client", () => {
    expect(nexusClientFromTools([])).toBeUndefined();
    expect(nexusClientFromTools([{ name: "mcp__nexus__memory_search", input: pretty({ query: "acme" }) }])).toBeUndefined();
    expect(nexusClientFromTools([{ name: "mcp__nexus__get_customer" }])).toBeUndefined();
  });

  it("links nothing when the turn touched several clients", () => {
    expect(nexusClientFromTools([
      { name: "mcp__nexus__get_customer", input: pretty({ kyc_customer_id: "cust-1" }) },
      { name: "mcp__nexus__get_customer", input: pretty({ kyc_customer_id: "cust-2" }) },
    ])).toBeUndefined();
  });

  it("ignores client ids in non-Nexus tools, so text elsewhere never links", () => {
    expect(nexusClientFromTools([{ name: "mcp__mochii__create_task", input: pretty({ kyc_customer_id: "cust-9" }) }])).toBeUndefined();
  });

  it("reads the id from a shortened preview that no longer parses", () => {
    const shortened = `${pretty({ kyc_customer_id: "cust-77", content: "x".repeat(50) }).slice(0, 60)}\n[… preview shortened]`;
    expect(nexusClientFromTools([{ name: "mcp__nexus__memory_write", input: shortened }])).toBe("cust-77");
  });

  it("only reads the top-level field", () => {
    expect(nexusClientFromTools([{ name: "mcp__nexus__memory_write", input: pretty({ meta: { kyc_customer_id: "cust-5" } }) }])).toBeUndefined();
  });
});

describe("validClientId", () => {
  it("applies the Nexus shape rules", () => {
    expect(validClientId(" cust-1 ")).toBe("cust-1");
    expect(validClientId("a,b")).toBeUndefined();
    expect(validClientId("*")).toBeUndefined();
    expect(validClientId("")).toBeUndefined();
    expect(validClientId("x".repeat(201))).toBeUndefined();
    expect(validClientId("[redacted]")).toBeUndefined();
    expect(validClientId(42)).toBeUndefined();
  });
});
