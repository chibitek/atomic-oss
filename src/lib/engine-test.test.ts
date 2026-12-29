import { describe, expect, it } from "vitest";
import { accountIdentityLabel } from "../../shared/engine-test";
import { engineTestVerdict } from "./engine-test";

describe("who an account row says it is", () => {
  it("shows the email, else the team or organisation, else nothing", () => {
    expect(accountIdentityLabel({ email: "work@example.test", organization: "Example Team" })).toBe("work@example.test");
    expect(accountIdentityLabel({ organization: "Example Team" })).toBe("Example Team");
    expect(accountIdentityLabel({ method: "api-key" })).toBeUndefined();
    expect(accountIdentityLabel({ email: "  " })).toBeUndefined();
    expect(accountIdentityLabel(undefined)).toBeUndefined();
  });
});

describe("what a Test on an account row says", () => {
  it("a pass names the account and says when a rest was ended", () => {
    expect(engineTestVerdict({ ok: true, restCleared: false, account: { email: "seat@example.test" } }))
      .toEqual({ ok: true, text: "Test passed: this account answered a real turn. Signed in as seat@example.test" });
    expect(engineTestVerdict({ ok: true, restCleared: true }))
      .toEqual({ ok: true, text: "Test passed: this account answered a real turn. It was resting and is back in use now." });
  });

  it("does not repeat the account a row already shows, but names a different one", () => {
    const result = { ok: true, restCleared: false, account: { email: "seat@example.test" } };
    expect(engineTestVerdict(result, "seat@example.test").text).toBe("Test passed: this account answered a real turn.");
    expect(engineTestVerdict(result, "other@example.test").text).toContain("Signed in as seat@example.test");
  });

  it("a failure uses the words Settings already uses for a rest, then the provider's own", () => {
    expect(engineTestVerdict({ ok: false, cause: "provider", failure: "usage_limited", message: "usage balance exhausted", account: { email: "seat@example.test" } }))
      .toEqual({ ok: false, text: "Test failed: Out of tokens · the provider said “usage balance exhausted” · Signed in as seat@example.test" });
    expect(engineTestVerdict({ ok: false, cause: "provider", failure: "auth_failed" })).toEqual({ ok: false, text: "Test failed: Sign-in failed" });
    expect(engineTestVerdict({ ok: false, cause: "provider", message: "something unfamiliar" }))
      .toEqual({ ok: false, text: "Test failed: Provider error · the provider said “something unfamiliar”" });
  });

  it("says plainly when no turn could be sent or none came back", () => {
    expect(engineTestVerdict({ ok: false, cause: "timeout" })).toEqual({ ok: false, text: "Test failed: Not responding" });
    expect(engineTestVerdict({ ok: false, cause: "signed-out" })).toEqual({ ok: false, text: "Test failed: Not signed in, or no key saved" });
    expect(engineTestVerdict({ ok: false, cause: "unavailable", message: "Kimi Code is not installed" }))
      .toEqual({ ok: false, text: "Test failed: Kimi Code is not installed" });
    expect(engineTestVerdict({ ok: false, cause: "unavailable" })).toEqual({ ok: false, text: "Test failed: This engine is not set up on this computer" });
  });
});
