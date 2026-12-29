import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./decision-log.ts", () => ({ appendDecision: vi.fn() }));

import { DEFAULT_PERMISSION_SETTINGS, type PermissionRule, type PermissionSettings } from "../shared/permission-settings.ts";
import { approvalHeldNote, autoVerdict, nativeReviewInactiveNotice } from "./auto-approve.ts";
import { appendDecision } from "./decision-log.ts";
import {
  actionKinds,
  applyPermissionGate,
  declineForPermissionGate,
  evaluatePermissionGate,
  grantLabel,
  type GateRequest,
} from "./permission-gate.ts";

const rule = (patch: Partial<PermissionRule>): PermissionRule => ({
  id: "r-" + Math.random().toString(36).slice(2), decision: "ask", description: "a rule", action: "any", match: "", app: "", enabled: true, ...patch,
});
const with_ = (rules: PermissionRule[], localExecution: PermissionSettings["localExecution"] = "approval-level"): PermissionSettings =>
  ({ ...DEFAULT_PERMISSION_SETTINGS, rules, localExecution });
const shell = (summary: string): GateRequest => ({ tool: "Bash", summary });
const open = { allowPermitted: true };

describe("actionKinds", () => {
  it("classifies tools by name and scope", () => {
    expect([...actionKinds(shell("ls"))]).toEqual(["any", "shell"]);
    expect(actionKinds({ tool: "Edit", summary: "src/a.ts" }).has("edit")).toBe(true);
    expect(actionKinds({ tool: "apply_patch", summary: "" }).has("edit")).toBe(true);
    expect(actionKinds({ tool: "Read", summary: "a" }).has("read")).toBe(true);
    expect(actionKinds({ tool: "WebFetch", summary: "https://x" }).has("web")).toBe(true);
    expect(actionKinds({ tool: "mcp__slack__post_message", summary: "" }).has("app")).toBe(true);
    expect(actionKinds({ tool: "click", summary: "", approvalScope: "local-computer" }).has("computer")).toBe(true);
  });
});

describe("evaluatePermissionGate", () => {
  it("has no opinion without rules", () => {
    expect(evaluatePermissionGate(DEFAULT_PERMISSION_SETTINGS, shell("ls"), open)).toBeNull();
  });

  it("lets Block beat Ask and Ask beat Allow, whatever the order", () => {
    const allow = rule({ decision: "allow", action: "shell", match: "git" });
    const ask = rule({ decision: "ask", action: "shell", match: "git push" });
    const block = rule({ decision: "block", action: "shell", match: "--force" });
    const settings = with_([allow, ask, block]);
    expect(evaluatePermissionGate(settings, shell("git push --force"), open)).toEqual({ kind: "block", source: "permission-rule", rule: block });
    expect(evaluatePermissionGate(settings, shell("git push origin"), open)).toEqual({ kind: "ask", source: "permission-rule", rule: ask });
    expect(evaluatePermissionGate(settings, shell("git status"), open)).toEqual({ kind: "allow", source: "permission-rule", rule: allow });
    expect(evaluatePermissionGate(settings, shell("ls"), open)).toBeNull();
  });

  it("ignores rules that are off, about another kind of action, or another app", () => {
    const settings = with_([
      rule({ decision: "block", enabled: false }),
      rule({ decision: "block", action: "edit" }),
      rule({ decision: "block", action: "app", app: "notion" }),
    ]);
    expect(evaluatePermissionGate(settings, shell("ls"), open)).toBeNull();
    expect(evaluatePermissionGate(settings, { tool: "mcp__slack__post", summary: "hi", mcpServer: "slack" }, open)).toBeNull();
    expect(evaluatePermissionGate(settings, { tool: "mcp__notion__create", summary: "page" }, open)?.kind).toBe("block");
  });

  it("never lets an Allow answer what no grant may", () => {
    const settings = with_([rule({ decision: "allow" })]);
    expect(evaluatePermissionGate(settings, { tool: "Bash", summary: "x", requiresExplicitApproval: true }, open)).toBeNull();
    expect(evaluatePermissionGate(settings, { tool: "mcp__db__drop", summary: "x", destructive: true }, open)).toBeNull();
    expect(evaluatePermissionGate(settings, shell("cat ~/.aws/credentials"), open)).toBeNull();
    expect(evaluatePermissionGate(settings, { tool: "mcp__stripe__create_payment", summary: "x" }, open)).toBeNull();
    expect(evaluatePermissionGate(settings, shell("git status; rm -rf ~"), open)).toBeNull();
    expect(evaluatePermissionGate(settings, shell("git push --force origin main"), open)).toBeNull();
    expect(evaluatePermissionGate(settings, { tool: "click", summary: "x", approvalScope: "local-computer" }, open)).toBeNull();
    expect(evaluatePermissionGate(settings, shell("ls"), { allowPermitted: false })).toBeNull();
    expect(evaluatePermissionGate(settings, shell("ls"), open)?.kind).toBe("allow");
  });

  it("never decides a question", () => {
    expect(evaluatePermissionGate(with_([rule({ decision: "block" })]), { tool: "AskUserQuestion", summary: "?" }, open)).toBeNull();
  });

  it("applies This computer only to host control", () => {
    const host: GateRequest = { tool: "mcp__computer__click", summary: "Click OK", approvalScope: "local-computer" };
    expect(evaluatePermissionGate(with_([], "never"), host, open)).toEqual({ kind: "block", source: "this-computer" });
    expect(evaluatePermissionGate(with_([], "ask"), host, open)).toEqual({ kind: "ask", source: "this-computer" });
    expect(evaluatePermissionGate(with_([], "always"), host, open)).toEqual({ kind: "allow", source: "this-computer" });
    expect(evaluatePermissionGate(with_([], "always"), host, { allowPermitted: false })).toBeNull();
    expect(evaluatePermissionGate(with_([], "approval-level"), host, open)).toBeNull();
    expect(evaluatePermissionGate(with_([], "never"), shell("ls"), open)).toBeNull();
    // the person's own Block and Ask still beat Always allow
    expect(evaluatePermissionGate(with_([rule({ decision: "ask", action: "computer" })], "always"), host, open)?.kind).toBe("ask");
    expect(evaluatePermissionGate(with_([rule({ decision: "block", match: "click" })], "always"), host, open)?.kind).toBe("block");
  });
});

describe("applyPermissionGate", () => {
  it("holds a card under Full access when a rule asks", () => {
    const full = autoVerdict("full", "Bash");
    expect(full.approve).toBeTruthy();
    expect(applyPermissionGate(full, { kind: "ask", source: "permission-rule" }, "Bash")).toEqual({ approve: null, source: "permission-rule" });
  });

  it("answers an Ask-level card with a chip naming the rule, and never a GOD MODE limit", () => {
    const own = autoVerdict("ask", "Bash");
    const allowed = applyPermissionGate(own, { kind: "allow", source: "permission-rule", rule: rule({ decision: "allow", description: "Allow builds" }) }, "Bash");
    expect(allowed).toEqual({ approve: 'approved Bash (your rule: "Allow builds")', source: "permission-rule" });
    const limited = autoVerdict("full", "Bash", { godModeLimits: { summary: "git push --force origin main" } });
    expect(applyPermissionGate(limited, { kind: "allow", source: "permission-rule" }, "Bash")).toBe(limited);
    expect(applyPermissionGate(own, { kind: "allow", source: "this-computer" }, "click").approve).toBe("approved click (This computer: Always allow)");
    expect(applyPermissionGate(own, null, "Bash")).toBe(own);
  });

  it("explains held cards and lost deliveries by source", () => {
    expect(approvalHeldNote({ source: "permission-rule", permission: true })).toBe("approval.held.rule");
    expect(approvalHeldNote({ source: "this-computer", permission: true })).toBe("approval.held.thisComputer");
    expect(grantLabel("permission-rule")).toBe("your Auto-review rule");
    expect(grantLabel("god-mode")).toBe("GOD MODE");
    expect(nativeReviewInactiveNotice("Claude", "Haiku 4.5")).toContain("not available for Haiku 4.5, so this bot asks");
  });
});

describe("declineForPermissionGate", () => {
  beforeEach(() => vi.mocked(appendDecision).mockClear());

  it("denies through the provider, notes it and logs the rule", async () => {
    const respondToRequest = vi.fn(async () => "rejected" as const);
    const notes: Array<[string, boolean]> = [];
    const block = rule({ decision: "block", description: "Never force push" });
    declineForPermissionGate({
      gate: { kind: "block", source: "permission-rule", rule: block },
      adapter: { respondToRequest }, threadId: "t1", requestId: "q1", tool: "Bash", summary: "git push --force",
      bot: { id: "b1", name: "Chibi" }, dataDir: "/tmp/none", note: (text, ok) => notes.push([text, ok]),
    });
    await vi.waitFor(() => expect(notes.length).toBe(1));
    expect(respondToRequest).toHaveBeenCalledWith("t1", "q1", expect.objectContaining({ behavior: "deny" }));
    expect(notes[0]).toEqual(['Blocked by your rule "Never force push": git push --force', true]);
    expect(appendDecision).toHaveBeenCalledWith("/tmp/none", expect.objectContaining({ decision: "auto-denied", source: "permission-rule", rule: "Never force push" }));
  });

  it("says so when no provider could take the answer", async () => {
    const notes: Array<[string, boolean]> = [];
    declineForPermissionGate({
      gate: { kind: "block", source: "this-computer" }, adapter: undefined, threadId: "t1", requestId: "q1",
      tool: "click", summary: "", dataDir: "/tmp/none", note: (text, ok) => notes.push([text, ok]),
    });
    await vi.waitFor(() => expect(notes.length).toBe(1));
    expect(notes[0]).toEqual(["Blocked: This computer is set to Never allow: click", false]);
    expect(appendDecision).toHaveBeenCalledWith("/tmp/none", expect.objectContaining({ source: "this-computer", rule: "this-computer:never" }));
  });
});
