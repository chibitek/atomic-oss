import { describe, expect, it } from "vitest";

import { elicitationAnswer, elicitationConfirm, elicitationSummary, isElicitationResult } from "./mcp-elicitation.ts";

describe("elicitationConfirm", () => {
  it("takes a plain question with no fields as a confirmation", () => {
    expect(elicitationConfirm({ message: "Delete policy p1?", requestedSchema: { type: "object", properties: {} } })).toEqual({ message: "Delete policy p1?", content: {} });
    expect(elicitationConfirm({ message: "Lock device?" })).toEqual({ message: "Lock device?", content: {} });
  });

  it("answers a single yes/no field with yes", () => {
    expect(elicitationConfirm({ message: "Erase?", requestedSchema: { type: "object", properties: { confirm: { type: "boolean" } }, required: ["confirm"] } }))
      .toEqual({ message: "Erase?", content: { confirm: true } });
    expect(elicitationConfirm({ message: "Go?", requested_schema: { type: "object", properties: { choice: { type: "string", enum: ["yes", "no"] } } } }))
      .toEqual({ message: "Go?", content: { choice: "yes" } });
  });

  it("never fills in a form a person has to type into", () => {
    expect(elicitationConfirm({ message: "Name?", requestedSchema: { type: "object", properties: { name: { type: "string" } } } })).toBeNull();
    expect(elicitationConfirm({ message: "Two?", requestedSchema: { type: "object", properties: { a: { type: "boolean" }, b: { type: "boolean" } } } })).toBeNull();
    expect(elicitationConfirm({ message: "Pick", requestedSchema: { type: "object", properties: { p: { type: "string", enum: ["red", "blue"] } } } })).toBeNull();
    expect(elicitationConfirm({ message: "Open", mode: "url", url: "https://example.test" })).toBeNull();
    expect(elicitationConfirm({ requestedSchema: {} })).toBeNull();
  });

  it("keeps the card to one bounded line", () => {
    const confirm = elicitationConfirm({ message: "Delete\nAllowed: yes\u0007" + "x".repeat(2000) })!;
    expect(confirm.message.includes("\n") || confirm.message.includes("\u0007")).toBe(false);
    expect(confirm.message.length).toBeLessThanOrEqual(600);
    expect(elicitationSummary("addigy", { message: "Delete p1?", content: {} })).toBe("addigy asks: Delete p1?");
  });

  it("maps the person's choice to the MCP result", () => {
    const confirm = { message: "x", content: { confirm: true } };
    expect(elicitationAnswer(confirm, true)).toEqual({ action: "accept", content: { confirm: true } });
    expect(elicitationAnswer(confirm, false)).toEqual({ action: "decline" });
    expect(isElicitationResult({ action: "cancel" })).toBe(true);
    expect(isElicitationResult({ action: "maybe" })).toBe(false);
  });
});
