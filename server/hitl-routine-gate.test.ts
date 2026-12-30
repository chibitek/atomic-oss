import { describe, expect, it } from "vitest";

import { HITL_ROUTINE_TEMPLATES } from "../shared/hitl-routine-templates.ts";
import { applyHitlRoutineGate, hitlHeldOutbound } from "./hitl-routine-gate.ts";

const gated = { prompt: HITL_ROUTINE_TEMPLATES[3].prompt, status: "running" };
const plain = { prompt: "Summarize overnight news", status: "running" };
const full = { approve: "approved mcp__resend__send_email (GOD MODE)", source: "full-access" as const };

describe("HITL routine approval gate", () => {
  it("holds an outbound send from a gated run even when Full access would approve it", () => {
    const input = { permission: true, run: gated, tool: "mcp__resend__send_email", summary: "Send newsletter" };
    expect(hitlHeldOutbound(input)).toBe("send");
    expect(applyHitlRoutineGate(full, input)).toEqual({ approve: null, source: "no-grant" });
  });

  it("holds publishes and deploys from a gated run", () => {
    expect(applyHitlRoutineGate(full, { permission: true, run: { ...gated, status: "waiting" }, tool: "Bash", summary: "vercel --prod" })?.approve).toBeNull();
    expect(applyHitlRoutineGate(full, { permission: true, run: gated, tool: "Bash", summary: "git push origin main" })?.approve).toBeNull();
  });

  it("holds a delegated grant approval too", () => {
    const delegated = { approve: "approved send_email (Chibi approved this)", source: "delegated-grant" as const };
    expect(applyHitlRoutineGate(delegated, { permission: true, run: gated, tool: "send_email", summary: "" })?.approve).toBeNull();
  });

  it("does not change approvals for ordinary routines, finished runs, reads or questions", () => {
    expect(applyHitlRoutineGate(full, { permission: true, run: plain, tool: "mcp__resend__send_email", summary: "" })).toBe(full);
    expect(applyHitlRoutineGate(full, { permission: true, run: { ...gated, status: "completed" }, tool: "send_email", summary: "" })).toBe(full);
    expect(applyHitlRoutineGate(full, { permission: true, run: null, tool: "send_email", summary: "" })).toBe(full);
    expect(applyHitlRoutineGate(full, { permission: true, run: gated, tool: "Read", summary: "draft.md" })).toBe(full);
    expect(applyHitlRoutineGate(full, { permission: false, run: gated, tool: "send_email", summary: "" })).toBe(full);
  });

  it("leaves an action that already needs a person alone", () => {
    const ask = { approve: null, source: "no-grant" as const };
    expect(applyHitlRoutineGate(ask, { permission: true, run: gated, tool: "send_email", summary: "" })).toBe(ask);
    expect(applyHitlRoutineGate(null, { permission: true, run: gated, tool: "send_email", summary: "" })).toBeNull();
  });
});
