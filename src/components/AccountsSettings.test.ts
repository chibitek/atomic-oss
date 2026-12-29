import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ProviderCard } from "./AccountsSettings";
import { AppleAccountCard } from "./AppleAccountCard";

const render = (provider: Parameters<typeof ProviderCard>[0]["provider"], storageReady = true) =>
  renderToStaticMarkup(createElement(ProviderCard, { provider, storageReady, onChanged: async () => {} }));

describe("Settings → Accounts provider card", () => {
  it("says a provider is not set up instead of offering Connect", () => {
    const html = render({ id: "google", label: "Google", configured: false, accounts: [] });
    expect(html).toContain("Not set up in this build yet.");
    expect(html).not.toContain("Connect an account");
  });

  it("lists accounts by email with their status and offers another connection", () => {
    const html = render({
      id: "microsoft",
      label: "Microsoft",
      configured: true,
      accounts: [
        { id: "microsoft:t.1", provider: "microsoft", email: "pat@contoso.com", addedAt: Date.UTC(2026, 8, 1), status: "ok" },
        { id: "microsoft:t.2", provider: "microsoft", email: "pat@outlook.com", addedAt: Date.UTC(2026, 8, 2), status: "reauth", missing: ["onedrive"] },
      ],
    });
    expect(html).toContain("pat@contoso.com");
    expect(html).toContain("Signed in");
    expect(html).toContain("Needs sign-in again");
    expect(html).toContain("Not allowed when you signed in: OneDrive.");
    expect(html).toContain("Connect another account");
  });

  it("lists each Google feature with a plain reason, off until the person turns it on", () => {
    const html = render({
      id: "google",
      label: "Google",
      configured: true,
      accounts: [
        { id: "google:1", provider: "google", email: "pat@example.com", addedAt: Date.UTC(2026, 8, 1), status: "ok", missing: ["gmail", "gmailSend", "drive"] },
      ],
    });
    expect(html).toContain("pat@example.com");
    // Google families are asked for one at a time, so a gap is not a warning.
    expect(html).not.toContain("Not allowed when you signed in");
    expect(html).not.toContain("Sign in again");
    expect(html).toContain('data-account-turn-on="gmail"');
    expect(html).toContain('data-account-turn-on="gmailSend"');
    expect(html).toContain('data-account-turn-on="drive"');
    expect(html).not.toContain('data-account-turn-on="calendar"');
    expect(html).toContain("Google Calendar");
    expect(html).toContain("On");
  });

  it("offers one Turn on all when a Google account has several features off, and none when one or none is off", () => {
    const google = (missing: Array<"gmail" | "gmailSend" | "calendar" | "drive">) => render({
      id: "google",
      label: "Google",
      configured: true,
      accounts: [{ id: "google:1", provider: "google", email: "pat@example.com", addedAt: Date.UTC(2026, 8, 1), status: "ok", missing }],
    });
    expect(google(["gmail", "gmailSend", "calendar", "drive"])).toContain("data-account-turn-on-all");
    expect(google(["gmail", "gmailSend", "calendar", "drive"])).toContain("Turn on all");
    expect(google(["drive"])).not.toContain("data-account-turn-on-all");
    expect(google([])).not.toContain("data-account-turn-on-all");
  });

  it("keeps Turn on all out of a Google account that must sign in again first", () => {
    const html = render({
      id: "google",
      label: "Google",
      configured: true,
      accounts: [{ id: "google:1", provider: "google", email: "pat@example.com", addedAt: Date.UTC(2026, 8, 1), status: "reauth", missing: ["gmail", "drive"] }],
    });
    expect(html).toContain("Needs sign-in again");
    expect(html).toContain("Sign in again");
    expect(html).toMatch(/data-account-turn-on-all[^>]*disabled|disabled[^>]*data-account-turn-on-all/);
  });

  it("offers each Apple family with Turn on and no sign-in", () => {
    const render = (provider: Parameters<typeof AppleAccountCard>[0]["provider"]) => renderToStaticMarkup(createElement(AppleAccountCard, { provider, onChanged: async () => {} }));
    const empty = render({ id: "apple", label: "Apple", configured: true, accounts: [] });
    expect(empty).toContain("Nothing leaves this Mac to connect.");
    expect((empty.match(/data-account-turn-on=/g) ?? []).length).toBe(6);
    expect(empty).not.toContain("Connect an account");
    const added = render({
      id: "apple",
      label: "Apple",
      configured: true,
      accounts: [{ id: "apple:this-mac", provider: "apple", email: "iCloud on this Mac", addedAt: Date.UTC(2026, 10, 1), status: "ok", missing: ["appleContacts"] }],
    });
    expect(added).toContain("iCloud on this Mac");
    expect(added).toContain('data-account-turn-on="appleContacts"');
    expect((added.match(/data-account-turn-on=/g) ?? []).length).toBe(1);
    expect(added).not.toContain("Sign in again");
  });

  it("asks for an Apple ID where there is no Mac, and lists calendars only", () => {
    const render = (provider: Parameters<typeof AppleAccountCard>[0]["provider"]) => renderToStaticMarkup(createElement(AppleAccountCard, { provider, onChanged: async () => {} }));
    const empty = render({ id: "apple", label: "Apple", configured: true, signIn: "apple-id", accounts: [] });
    expect(empty).toContain('type="password"');
    expect(empty).not.toContain("data-account-turn-on=");
    const signedIn = render({
      id: "apple", label: "Apple", configured: true, signIn: "apple-id",
      accounts: [{ id: "apple:this-mac", provider: "apple", email: "iCloud Calendar", addedAt: 1, status: "ok", families: ["appleCalendar", "appleCalendarWrite"], missing: ["appleCalendarWrite"] }],
    });
    expect(signedIn).not.toContain('type="password"');
    expect(signedIn).toContain('data-account-turn-on="appleCalendarWrite"');
    expect(signedIn).not.toContain("Apple Reminders");
  });

  it("disables Connect when secure storage is unavailable", () => {
    const html = render({ id: "google", label: "Google", configured: true, accounts: [] }, false);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*Connect an account/);
  });
});


it("distinguishes identity sign-in from enabled Google permissions", () => {
  const html = render({ id: "google", label: "Google", configured: true, accounts: [{
    id: "google:1", provider: "google", email: "alex@example.com", addedAt: 1,
    status: "ok", missing: ["gmail", "gmailSend", "calendar", "drive"],
  }] });
  expect(html).toContain("Signed in");
  expect(html).not.toContain("Working");
  for (const family of ["gmail", "gmailSend", "calendar", "drive"]) expect(html).toContain(`data-account-turn-on="${family}"`);
});

it("honors the existing API contract: omitted missing means all scopes granted", () => {
  const html = render({ id: "google", label: "Google", configured: true, accounts: [{
    id: "google:1", provider: "google", email: "alex@example.com", addedAt: 1, status: "ok",
  }] });
  expect(html).not.toContain("data-account-turn-on");
});
