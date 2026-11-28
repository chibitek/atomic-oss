import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StoreProvider } from "@/state/store";
import { firstRunConfig, notesForLaunch, WhatsNewDialog } from "./WhatsNewDialog";

describe("WhatsNewDialog", () => {
  it("lists what was added, improved and fixed for each release", () => {
    const html = renderToStaticMarkup(createElement(StoreProvider, null, createElement(WhatsNewDialog, { initialNotes: [
      { version: "0.1.104", added: ["A new window"], fixed: ["A crash"] },
      { version: "0.1.103", improved: ["Faster handoffs"] },
    ] })));
    for (const text of ["What&#x27;s new in", "Version 0.1.104", "New", "A new window", "Fixed", "A crash", "Version 0.1.103", "Improved", "Faster handoffs", "Got it"]) expect(html).toContain(text);
    expect(html.indexOf("Version 0.1.104")).toBeLessThan(html.indexOf("Version 0.1.103"));
  });

  it("shows nothing when there is nothing new", () => {
    expect(renderToStaticMarkup(createElement(StoreProvider, null, createElement(WhatsNewDialog, { initialNotes: [] })))).toBe("");
  });

  it("stays out of the way on a brand-new install, where the setup wizard comes first", () => {
    expect(notesForLaunch("0.1.121", null, { firstRun: true })).toEqual([]);
    expect(notesForLaunch("0.1.121", null, { firstRun: false }).map((entry) => entry.version)).toEqual(["0.1.121"]);
    expect(notesForLaunch("dev", null)).toEqual([]);
  });

  it("calls a workspace new until setup has been started or finished", () => {
    expect(firstRunConfig({ onboarding: {} })).toBe(true);
    expect(firstRunConfig({ onboarding: { completedAt: "2026-09-01T00:00:00.000Z" } })).toBe(false);
    expect(firstRunConfig({ onboarding: { setup: { steps: { plans: "done" } } } })).toBe(false);
    expect(firstRunConfig({ onboarding: { setup: { deferredAt: "2026-10-01T00:00:00.000Z" } } })).toBe(false);
  });
});
