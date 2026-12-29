// "[accounts] <instance> signed out" / "signed in as <email>"
// (server/account-sign-in-log.ts): one line per change, so a mass sign-out
// can be traced in the server log afterwards.
import { describe, expect, it } from "vitest";

import { AccountSignInLog } from "./account-sign-in-log.ts";

function log() {
  const lines: string[] = [];
  return { lines, accounts: new AccountSignInLog((line) => lines.push(line)) };
}
const signedIn = (instanceId: string, email?: string, organization?: string) =>
  ({ instanceId, snapshot: { state: "available" as const, authenticated: true, ...(email || organization ? { account: { email, organization } } : {}) } });
const signedOut = (instanceId: string) => ({ instanceId, snapshot: { state: "available" as const, authenticated: false } });

describe("AccountSignInLog", () => {
  it("records who each engine is signed in as the first time it is seen, and a signed-out engine not at all", () => {
    const { lines, accounts } = log();
    accounts.note([signedIn("claude-work", "work@example.test"), signedOut("claude-home"), signedIn("minimax")]);
    expect(lines).toEqual(["[accounts] claude-work signed in as work@example.test", "[accounts] minimax signed in"]);
  });

  it("writes one line per change, however often the engines are described", () => {
    const { lines, accounts } = log();
    const all = ["claude", "claude-2", "claude-3"];
    for (let i = 0; i < 4; i += 1) accounts.note(all.map((id) => signedIn(id, `${id}@example.test`)));
    lines.length = 0;
    for (let i = 0; i < 4; i += 1) accounts.note(all.map(signedOut));
    expect(lines).toEqual(["[accounts] claude signed out", "[accounts] claude-2 signed out", "[accounts] claude-3 signed out"]);
    lines.length = 0;
    accounts.note([signedIn("claude", "claude@example.test")]);
    accounts.note([signedIn("claude", "claude@example.test")]);
    expect(lines).toEqual(["[accounts] claude signed in as claude@example.test"]);
  });

  it("records a different account signing in on the same engine, and a team name when there is no email", () => {
    const { lines, accounts } = log();
    accounts.note([signedIn("grok", "one@example.test")]);
    accounts.note([signedIn("grok", "two@example.test")]);
    accounts.note([signedIn("cursor", undefined, "Example Team")]);
    expect(lines).toEqual([
      "[accounts] grok signed in as one@example.test",
      "[accounts] grok signed in as two@example.test",
      "[accounts] cursor signed in as Example Team",
    ]);
  });

  it("says nothing when it cannot tell: a missing CLI, a failed check, an unknown sign-in state", () => {
    const { lines, accounts } = log();
    accounts.note([signedIn("codex", "dev@example.test")]);
    accounts.note([{ instanceId: "codex", snapshot: { state: "unavailable" as const } }]);
    accounts.note([{ instanceId: "codex", snapshot: { state: "available" as const } }]);
    accounts.note([signedIn("codex", "dev@example.test")]);
    expect(lines).toEqual(["[accounts] codex signed in as dev@example.test"]);
  });

  it("keeps the line to one line with nothing but the instance and the account", () => {
    const { lines, accounts } = log();
    accounts.note([signedIn("grok\n[accounts] forged signed out", "a@example.test\nsk-secret")]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("\n");
    expect(lines[0]).toBe("[accounts] grok [accounts] forged signed out signed in as a@example.test sk-secret");
  });
});
