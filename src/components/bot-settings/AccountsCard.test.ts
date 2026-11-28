import { describe, expect, it } from "vitest";

import { accountsAfterToggle, effectiveOnAccounts } from "./AccountsCard";

const listed = ["google:work", "microsoft:work"];

describe("bot Access card account switches", () => {
  it("shows every listed account on for a company bot under the default policy", () => {
    expect([...effectiveOnAccounts({}, listed, "all-company-bots")]).toEqual(listed);
  });

  it("keeps opt-in workspaces and the Private Bot off until toggled", () => {
    expect(effectiveOnAccounts({}, listed, "opt-in").size).toBe(0);
    expect(effectiveOnAccounts({ personal: true }, listed, "all-company-bots").size).toBe(0);
  });

  it("honours an explicit allowlist under either policy", () => {
    for (const policy of ["opt-in", "all-company-bots"] as const) {
      expect([...effectiveOnAccounts({ accounts: ["google:work", "google:gone"] }, listed, policy)]).toEqual(["google:work"]);
      expect(effectiveOnAccounts({ accounts: [] }, listed, policy).size).toBe(0);
    }
  });

  it("clears the stored list when a toggle puts every account back on", () => {
    const on = effectiveOnAccounts({ accounts: ["google:work"] }, listed, "all-company-bots");
    expect(accountsAfterToggle(on, "microsoft:work", listed.length, true)).toEqual([]);
  });

  it("restricts instead of clearing while another account stays off", () => {
    const on = effectiveOnAccounts({}, listed, "all-company-bots");
    expect(accountsAfterToggle(on, "microsoft:work", listed.length, true)).toEqual(["google:work"]);
  });

  it("writes the toggled list as-is under opt-in", () => {
    expect(accountsAfterToggle(new Set(), "google:work", listed.length, false)).toEqual(["google:work"]);
    expect(accountsAfterToggle(new Set(["google:work"]), "google:work", listed.length, false)).toEqual([]);
  });
});
