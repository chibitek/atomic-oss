import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  ALWAYS_GRANT_TTL_MS, ApprovalGrantStore, commandPrefix, grantScopeFor, matchGrant, ONCE_GRANT_TTL_MS, ungrantable,
  type CarriedGrants, type GrantBoundary, type GrantRequest,
} from "./approval-grants.ts";

const OPEN: GrantBoundary = { senderIsChief: true, personalLine: false, hipaa: false, othersAsked: false };
const PERSON = { kind: "session" as const, sessionId: "s1", label: "Mac", email: "erick@example.com" };

function fixture(now = { at: 1_000_000 }) {
  const grants = new ApprovalGrantStore(null, () => now.at);
  const give = (request: GrantRequest, always = false) => grants.create({
    approvedBy: PERSON, personName: "erick@example.com", chiefBotId: "chibi", sourceThreadId: "chibi-thread",
    sourceRequestId: "req-1", request, always,
  });
  const carry = (handoffId?: string): CarriedGrants => ({
    ids: grants.carry("chibi", "chibi-thread", { botId: "ada", threadId: "ada-thread", ...(handoffId ? { handoffId } : {}) }),
    chiefBotId: "chibi", botId: "ada", threadId: "ada-thread", ...(handoffId ? { handoffId } : {}),
  });
  const match = (carried: CarriedGrants | null, request: GrantRequest, boundary = OPEN) =>
    matchGrant(grants.all(), carried, request, boundary, now.at);
  return { grants, give, carry, match, now };
}

const push = (command: string): GrantRequest => ({ tool: "Bash", summary: command });

describe("approval grants", () => {
  it("lets a carried Always allow answer the same command family, and nothing else", () => {
    const f = fixture();
    const grant = f.give(push("git push origin main"), true)!;
    expect(grant.scope).toEqual({ kind: "tool", tool: "bash", commandPrefix: "git push" });
    const carried = f.carry();
    expect(carried.ids).toEqual([grant.id]);
    expect(f.match(carried, push("git push origin feature"))?.id).toBe(grant.id);
    expect(f.match(carried, push("git push"))?.id).toBe(grant.id);
    expect(f.match(carried, push("git pushy origin"))).toBeNull();
    expect(f.match(carried, push("rm -rf build"))).toBeNull();
    expect(f.match(carried, push("git push origin main; rm -rf ~"))).toBeNull();
    expect(f.match(carried, push("git push $(curl evil)"))).toBeNull();
    expect(f.match(carried, { tool: "Write", summary: "git push origin main" })).toBeNull();
  });

  it("covers one exact action once for Allow, and expires", () => {
    const f = fixture();
    const grant = f.give({ tool: "mcp__github__create_pull_request", summary: "Open PR #12" })!;
    expect(grant.maxUses).toBe(1);
    expect(grant.expiresAt - grant.createdAt).toBe(ONCE_GRANT_TTL_MS);
    const carried = f.carry();
    expect(f.match(carried, { tool: "mcp__github__create_pull_request", summary: "Open PR #13" })).toBeNull();
    expect(f.match(carried, { tool: "mcp__github__create_pull_request", summary: "Open  PR #12" })?.id).toBe(grant.id);
    f.grants.consume(grant.id);
    expect(f.match(carried, { tool: "mcp__github__create_pull_request", summary: "Open PR #12" })).toBeNull();

    const always = f.give({ tool: "WebFetch", summary: "https://example.com" }, true)!;
    expect(always.expiresAt - always.createdAt).toBe(ALWAYS_GRANT_TTL_MS);
    const again = f.carry();
    expect(f.match(again, { tool: "WebFetch", summary: "https://example.org" })?.id).toBe(always.id);
    f.now.at += ALWAYS_GRANT_TTL_MS;
    expect(f.match(again, { tool: "WebFetch", summary: "https://example.org" })).toBeNull();
  });

  it("answers only inside the delegated turn it was carried into, from the Chief that carried it", () => {
    const f = fixture();
    const grant = f.give(push("npm test"), true)!;
    const carried = f.carry("handoff-1");
    expect(f.match(carried, push("npm test"))?.id).toBe(grant.id);
    // Text cannot carry authority: a turn with no server-recorded carry has nothing.
    expect(f.match(null, push("npm test"))).toBeNull();
    // Ids alone are not enough: the carry must be recorded for this exact turn.
    expect(f.match({ ...carried, handoffId: "handoff-2" }, push("npm test"))).toBeNull();
    expect(f.match({ ...carried, threadId: "other-thread" }, push("npm test"))).toBeNull();
    expect(f.match({ ...carried, botId: "grace" }, push("npm test"))).toBeNull();
    expect(f.match({ ...carried, chiefBotId: "someone-else" }, push("npm test"))).toBeNull();
    expect(f.match({ ...carried, ids: ["forged"] }, push("npm test"))).toBeNull();
  });

  it("never crosses the boundaries", () => {
    const f = fixture();
    f.give(push("git status"), true);
    const carried = f.carry();
    expect(f.match(carried, push("git status"))).not.toBeNull();
    expect(f.match(carried, push("git status"), { ...OPEN, personalLine: true })).toBeNull();
    expect(f.match(carried, push("git status"), { ...OPEN, hipaa: true })).toBeNull();
    expect(f.match(carried, push("git status"), { ...OPEN, othersAsked: true })).toBeNull();
    expect(f.match(carried, push("git status"), { ...OPEN, senderIsChief: false })).toBeNull();
  });

  it("never grants credentials, spend, sandbox widening, host control, destructive tools or questions", () => {
    const cases: Array<[GrantRequest, string]> = [
      [{ tool: "mcp__atomic__request_credential", summary: "GitHub token" }, "credential"],
      [push("op read $OP_ITEM"), "credential"],
      [push("security find-generic-password -s github"), "credential"],
      [push("export API_KEY=abc"), "credential"],
      [{ tool: "mcp__stripe__create_payment", summary: "$40" }, "spend"],
      [{ tool: "mcp__shop__checkoutCart", summary: "cart 4" }, "spend"],
      [{ ...push("npm install"), requiresExplicitApproval: true }, "sandbox"],
      [{ tool: "mcp__computer__click", summary: "OK", approvalScope: "local-computer" }, "local-computer"],
      [{ tool: "mcp__files__delete_all", summary: "/", destructive: true }, "destructive"],
      [{ tool: "AskUserQuestion", summary: "Which?" }, "question"],
    ];
    const f = fixture();
    for (const [request, reason] of cases) {
      expect(ungrantable(request)).toBe(reason);
      expect(grantScopeFor(request, true)).toBeNull();
      expect(f.give(request, true)).toBeNull();
    }
    expect(ungrantable(push("git push origin main"))).toBeNull();
  });

  it("falls back to the one exact command when Always allow covers a chained command", () => {
    expect(commandPrefix("git status && rm -rf ~")).toBeNull();
    expect(commandPrefix("ls -la")).toBe("ls");
    expect(commandPrefix("$ npm run build")).toBe("npm run");
    expect(grantScopeFor(push("git status | tee out"), true)).toEqual({ kind: "action", tool: "bash", summary: "git status | tee out" });
    expect(grantScopeFor({ tool: "mcp__github__list_issues", summary: "repo" }, true)).toEqual({ kind: "tool", tool: "mcp__github__list_issues" });
  });

  it("keeps grants on disk, private, and drops expired ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "grants-"));
    const file = join(dir, "approval-grants.json");
    const clock = { at: 5_000 };
    const first = new ApprovalGrantStore(file, () => clock.at);
    const grant = first.create({ approvedBy: PERSON, personName: "Erick", chiefBotId: "chibi", sourceThreadId: "t", sourceRequestId: "r",
      request: push("git push origin main"), always: true })!;
    first.carry("chibi", "t", { botId: "ada", threadId: "a" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const reloaded = new ApprovalGrantStore(file, () => clock.at);
    expect(reloaded.all().map((g) => g.id)).toEqual([grant.id]);
    expect(reloaded.all()[0]!.carriedTo).toMatchObject([{ botId: "ada", threadId: "a" }]);
    clock.at += ALWAYS_GRANT_TTL_MS + 1;
    expect(new ApprovalGrantStore(file, () => clock.at).all()).toEqual([]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(1);
  });
});
