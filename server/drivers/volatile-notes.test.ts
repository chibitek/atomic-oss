import { describe, expect, it } from "vitest";
import { volatileNote, volatileSectionsOf, withNote, type DeliveredVolatile } from "./volatile-notes.ts";

describe("volatileNote", () => {
  const memory = { id: "memory", label: "Memory", text: "Your memory: likes tea" };
  const status = { id: "team-status", label: "Teammate status", text: "Patch: working right now" };

  it("shows everything once, then only what changed, then nothing", () => {
    const seen: DeliveredVolatile = new Map();
    const first = volatileNote([memory, status], seen, true);
    expect(first).toContain("likes tea");
    expect(first).toContain("working right now");
    expect(volatileNote([memory, status], seen, false)).toBe("");
    const changed = volatileNote([memory, { ...status, text: "Patch: waiting on the user" }], seen, false);
    expect(changed).toContain("Teammate status (replaces any earlier copy):\nPatch: waiting on the user");
    expect(changed).not.toContain("likes tea");
  });

  it("reports a section that went away as cleared", () => {
    const seen: DeliveredVolatile = new Map();
    volatileNote([memory, status], seen, true);
    const cleared = volatileNote([memory], seen, false);
    expect(cleared).toContain('The earlier "Teammate status" notes no longer apply');
    expect(cleared).not.toContain("likes tea");
    expect(volatileNote([memory], seen, false)).toBe("");
  });

  it("treats an unsectioned volatile half as one block", () => {
    expect(volatileSectionsOf({ systemVolatile: "Your memory: x" })).toEqual([{ id: "volatile", label: "Notes", text: "Your memory: x" }]);
    expect(volatileSectionsOf({ systemVolatile: "  " })).toEqual([]);
    expect(volatileSectionsOf({ systemVolatileSections: [memory, { id: "mentions", label: "Mentions", text: "" }] })).toEqual([memory]);
  });

  it("keeps the person's words last", () => {
    expect(withNote("hello", "<system-reminder>x</system-reminder>")).toBe("<system-reminder>x</system-reminder>\n\nhello");
    expect(withNote("hello", "")).toBe("hello");
  });
});
