import { describe, expect, it } from "vitest";
import { connectedAccountProviders, effectiveBotAccountIds } from "./oauth-account-grants.ts";

describe("effectiveBotAccountIds", () => {
  const connected = ["google:work", "google:home", "microsoft:work"];
  const personal = ["google:home"];

  it("keeps today's opt-in for company bots", () => {
    expect(effectiveBotAccountIds({
      bot: {},
      policy: "opt-in",
      connectedIds: connected,
      personalIds: personal,
    })).toEqual([]);
    expect(effectiveBotAccountIds({
      bot: { accounts: ["google:work", "google:home"] },
      policy: "opt-in",
      connectedIds: connected,
      personalIds: personal,
    })).toEqual(["google:work", "google:home"]);
  });

  it("grants every company account to company bots when policy is all-company-bots", () => {
    expect(effectiveBotAccountIds({
      bot: {},
      policy: "all-company-bots",
      connectedIds: connected,
      personalIds: personal,
    })).toEqual(["google:work", "microsoft:work"]);
  });

  it("lets an explicit allowlist restrict all-company-bots", () => {
    expect(effectiveBotAccountIds({
      bot: { accounts: ["microsoft:work", "google:home"] },
      policy: "all-company-bots",
      connectedIds: connected,
      personalIds: personal,
    })).toEqual(["microsoft:work"]);
  });

  it("never auto-grants company accounts to the Private Bot", () => {
    expect(effectiveBotAccountIds({
      bot: { personal: true },
      policy: "all-company-bots",
      connectedIds: connected,
      personalIds: personal,
    })).toEqual([]);
    expect(effectiveBotAccountIds({
      bot: { personal: true, accounts: ["google:home", "google:work"] },
      policy: "all-company-bots",
      connectedIds: connected,
      personalIds: personal,
    })).toEqual(["google:home", "google:work"]);
  });
});

describe("connectedAccountProviders", () => {
  it("lists each Atomic provider once", () => {
    expect(connectedAccountProviders([
      { provider: "google" },
      { provider: "google" },
      { provider: "microsoft" },
      { provider: "other" },
    ])).toEqual(["google", "microsoft"]);
  });
});
