// Settings on a Mac whose organisation manages Atomic with an MDM profile
// (electron/managed-prefs.mjs): the update rows say who decides, and offer
// nothing the person could use to override it.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";

beforeAll(() => {
  (globalThis as { window?: unknown }).window ??= {};
  (globalThis as { document?: unknown }).document ??= { documentElement: { dataset: {} } };
});

describe("Settings → Updates under an MDM profile", () => {
  it("says updates are managed by the organization and offers no check", async () => {
    const { ManagedUpdatesRows } = await import("./SettingsModal");
    const html = renderToStaticMarkup(createElement(ManagedUpdatesRows, { channel: null }));
    expect(html).toContain("Updates are managed by your organization.");
    expect(html).toContain("Managed by your organization");
    expect(html).not.toContain("Check for updates");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Early updates");
  });

  it("shows the channel the organization chose as locked", async () => {
    const { EarlyUpdatesRow, ManagedUpdatesRows } = await import("./SettingsModal");
    const beta = renderToStaticMarkup(createElement(ManagedUpdatesRows, { channel: "beta" }));
    expect(beta).toContain("Early updates (internal testers)");
    expect(beta).toContain("Your organization set this Mac to Beta (early updates).");
    expect(beta).not.toContain("<button");
    const stable = renderToStaticMarkup(createElement(EarlyUpdatesRow, { channel: "beta", managedChannel: "stable" }));
    expect(stable).toContain("Your organization set this Mac to Stable.");
    expect(stable).toContain("Managed by your organization");
    expect(stable).not.toContain("<button");
    expect(stable).not.toContain('role="switch"');
  });

  it("offers the Early updates switch when the organization leaves the channel to the person", async () => {
    const { EarlyUpdatesRow } = await import("./SettingsModal");
    const html = renderToStaticMarkup(createElement(EarlyUpdatesRow, { channel: "latest", managedChannel: null }));
    expect(html).toContain("Early updates (internal testers)");
    expect(html).not.toContain("Managed by your organization");
    expect(html).toContain("<button");
  });
});
