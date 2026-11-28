import { describe, expect, it } from "vitest";

import { REMOVED_CREDENTIAL_FIELDS, withoutRemovedCredentials } from "./removed-integration.mjs";

describe("credentials of removed features", () => {
  it("drops every removed field and keeps the rest", () => {
    const stored = { xaiApiKey: "keep", oauthAccounts: { a: 1 } };
    for (const field of REMOVED_CREDENTIAL_FIELDS) stored[field] = "orphaned-secret";
    const { credentials, changed } = withoutRemovedCredentials(stored);
    expect(changed).toBe(true);
    expect(credentials).toEqual({ xaiApiKey: "keep", oauthAccounts: { a: 1 } });
    // the stored document itself is not mutated
    expect(stored.xaiApiKey).toBe("keep");
    expect(Object.keys(stored)).toHaveLength(2 + REMOVED_CREDENTIAL_FIELDS.length);
  });

  it("leaves a clean or unreadable document alone", () => {
    const clean = { xaiApiKey: "keep" };
    expect(withoutRemovedCredentials(clean)).toEqual({ credentials: clean, changed: false });
    expect(withoutRemovedCredentials(null)).toEqual({ credentials: null, changed: false });
  });
});
