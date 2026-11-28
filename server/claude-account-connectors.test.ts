import { describe, expect, it } from "vitest";
import { accountConnectorNames } from "./claude-account-connectors.ts";

describe("Atomic account connector exclusions", () => {
  it("covers Google names before discovery and leaves other services available", () => {
    expect(accountConnectorNames(["google"], ["Gmail", "google calendar", "Slack", "Microsoft 365"])).toEqual(["Gmail", "Google Calendar", "Google Drive", "google calendar"]);
  });
  it("covers Microsoft aliases and only providers the bot can use", () => {
    const denied = accountConnectorNames(["microsoft"], ["Microsoft-365", "Outlook", "QuickBooks"]);
    expect(denied).toEqual(expect.arrayContaining(["Microsoft 365", "Microsoft-365", "Outlook", "OneDrive"]));
    expect(denied).not.toContain("Gmail");
    expect(denied).not.toContain("QuickBooks");
    expect(accountConnectorNames([], ["Gmail"])).toEqual([]);
  });
});
