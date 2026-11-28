// A prompt is a permission only when it leaves one allow-or-not decision.
// Anything else is a question, which no approval level may answer.
import { describe, expect, it } from "vitest";

import { isChoicePrompt, permissionKindOfLabel } from "./prompt-shape.ts";

const allowOnce = { kind: "allow_once", name: "Allow once" };
const allowAlways = { kind: "allow_always", name: "Always allow" };
const rejectOnce = { kind: "reject_once", name: "Deny" };
const rejectAlways = { kind: "reject_always", name: "Always deny" };

describe("isChoicePrompt", () => {
  it("keeps an allow/deny prompt a permission", () => {
    expect(isChoicePrompt({ options: [allowOnce, rejectOnce] })).toBe(false);
    expect(isChoicePrompt({ options: [allowOnce, allowAlways, rejectOnce, rejectAlways] })).toBe(false);
    expect(isChoicePrompt({ options: [allowOnce] })).toBe(false);
    // Custom labels on the standard kinds are still one approval.
    expect(isChoicePrompt({ options: [{ kind: "allow_once", name: "Yes, run it" }, { kind: "reject_once", name: "No" }] })).toBe(false);
    // Scopes of the same grant (Hermes: session / always) are not a choice.
    expect(isChoicePrompt({ options: [allowOnce, { kind: "allow_always", name: "Allow for session" }, allowAlways, rejectOnce] })).toBe(false);
    expect(isChoicePrompt({})).toBe(false);
    expect(isChoicePrompt({ options: [] })).toBe(false);
    expect(isChoicePrompt({ method: "confirm" })).toBe(false);
  });

  it("makes a selection a question: several one-time answers of one kind", () => {
    expect(isChoicePrompt({ options: [{ kind: "allow_once", name: "Staging" }, { kind: "allow_once", name: "Production" }, rejectOnce] })).toBe(true);
    expect(isChoicePrompt({ options: [allowOnce, { kind: "reject_once", name: "Skip" }, { kind: "reject_once", name: "Stop" }] })).toBe(true);
  });

  it("makes options beyond allow and reject a question", () => {
    expect(isChoicePrompt({ options: [{ kind: "select", name: "Blue" }, { kind: "select", name: "Green" }] })).toBe(true);
    expect(isChoicePrompt({ options: [allowOnce, { kind: "other", name: "Revise the plan" }, rejectOnce] })).toBe(true);
    expect(isChoicePrompt({ options: [{ name: "Blue" }, { name: "Green" }] })).toBe(true);
    expect(isChoicePrompt({ options: [allowOnce, { kind: 3, name: "odd" }] })).toBe(true);
  });

  it("makes a prompt with nothing to approve a question", () => {
    expect(isChoicePrompt({ options: [rejectOnce, rejectAlways] })).toBe(true);
  });

  it("makes an input prompt, and a select among its own labels, a question", () => {
    expect(isChoicePrompt({ method: "input" })).toBe(true);
    expect(isChoicePrompt({ method: "input", options: [allowOnce, rejectOnce] })).toBe(true);
    expect(isChoicePrompt({ method: "select" })).toBe(true);
    expect(isChoicePrompt({ method: "select", options: ["Staging", "Production"] })).toBe(true);
    expect(isChoicePrompt({ method: "select", options: ["Allow once", "Revise the plan", "Deny"] })).toBe(true);
    expect(isChoicePrompt({ method: "select", options: ["Yes", "Yes, and edit it first", "No"] })).toBe(true);
  });

  it("keeps a select that only offers allow and deny labels a permission", () => {
    expect(isChoicePrompt({ method: "select", options: ["Allow once", "Deny"] })).toBe(false);
    expect(isChoicePrompt({ method: "select", options: ["Yes", "Always allow", "No"] })).toBe(false);
    expect(isChoicePrompt({ method: "select", options: ["Allow", "Allow for this session", "Deny", "Always deny"] })).toBe(false);
  });

  it("reads bare labels as permission kinds, or as choices of their own", () => {
    expect(permissionKindOfLabel("Allow once")).toBe("allow_once");
    expect(permissionKindOfLabel("Always allow")).toBe("allow_always");
    expect(permissionKindOfLabel("Allow always")).toBe("allow_always");
    expect(permissionKindOfLabel("Yes, don't ask again")).toBe("allow_always");
    expect(permissionKindOfLabel("Deny")).toBe("reject_once");
    expect(permissionKindOfLabel("No, always deny")).toBe("reject_always");
    expect(permissionKindOfLabel("Staging")).toBe(null);
  });
});
