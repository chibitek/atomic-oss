import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UpdaterState } from "@/lib/updater";

const fixture = vi.hoisted(() => ({ state: { status: "idle" } as UpdaterState }));
vi.mock("@/lib/updater", () => ({ useUpdaterState: () => fixture.state }));
vi.mock("../lib/brand", () => ({ brand: () => ({ name: "Atomic" }) }));
import { UpdateBanner } from "./UpdateBanner";

afterEach(() => vi.unstubAllGlobals());
function render(state: UpdaterState) {
  fixture.state = state;
  vi.stubGlobal("window", { ogb: { updater: {} } });
  return renderToStaticMarkup(createElement(UpdateBanner));
}

describe("UpdateBanner", () => {
  it("cannot restart or retry while macOS is preparing the downloaded bytes", () => {
    const html = render({ status: "preparing", version: "0.2.0", percent: 100 });
    expect(html).toContain("Preparing update…");
    expect(html).toContain("macOS is preparing the update.");
    expect(html).toContain("disabled=\"\"");
    expect(html).not.toContain("Restart to update");
    expect(html).not.toContain("Try again");
    expect(html).not.toContain("Dismiss");
  });

  it("shows slow preparation guidance without offering restart or retry", () => {
    const html = render({ status: "preparing", version: "0.2.0",
      message: "macOS is taking longer than expected to prepare the update.",
    });
    expect(html).toContain("macOS is taking longer than expected");
    expect(html).not.toContain("Update failed");
    expect(html).not.toContain("Restart to update");
    expect(html).not.toContain("Try again");
  });

  it("asks for the one-time approval before an update on a copy macOS installed as root", () => {
    fixture.state = { status: "available", version: "0.2.0", adminRequired: true, adminRepairable: true };
    vi.stubGlobal("window", { ogb: { updater: { allowUpdates: vi.fn() } } });
    const html = renderToStaticMarkup(createElement(UpdateBanner));
    expect(html).toContain("Allow updates");
    expect(html).toContain("Approve once");
    expect(html).not.toContain("Download");
  });

  it("shows why the approval did not go through and offers it again", () => {
    fixture.state = { status: "available", version: "0.2.0", adminRequired: true, adminRepairable: true, adminMessage: "Approval was cancelled." };
    vi.stubGlobal("window", { ogb: { updater: { allowUpdates: vi.fn() } } });
    const html = renderToStaticMarkup(createElement(UpdateBanner));
    expect(html).toContain("Approval was cancelled.");
    expect(html).toContain("Allow updates");
  });

  it("keeps the plain Download button when no approval can help", () => {
    const html = render({ status: "available", version: "0.2.0", adminRequired: true, adminRepairable: false });
    expect(html).toContain("Download");
    expect(html).not.toContain("Allow updates");
  });

  it("offers restart only after native preparation is complete", () => {
    const html = render({ status: "downloaded", version: "0.2.0" });
    expect(html).toContain("0.2.0 is ready");
    expect(html).toContain("Restart to update");
  });

  it("keeps restart busy and displays the recovery instruction", () => {
    const html = render({ status: "installing", message: "Restart is taking longer than expected. Quit the app completely." });
    expect(html).toContain("Quit the app completely.");
    expect(html).toContain("disabled=\"\"");
    expect(html).not.toContain("Try again");
  });

  it("shows a preparation failure with a recovery action", () => {
    const html = render({ status: "error", message: "Native staging failed" });
    expect(html).toContain("Update failed");
    expect(html).toContain("Native staging failed");
    expect(html).toContain("Try again");
  });

  it.each(["ETIMEDOUT while staging", "native error ".repeat(30)])("preserves restart recovery for a nonretryable error: %s", (message) => {
    const html = render({ status: "error", retryable: false, message });
    expect(html).toContain("Quit and reopen Atomic before trying the update again.");
    expect(html).not.toContain("Try again");
    expect(html).toContain("Dismiss");
  });

  it("preserves system package hand-off without promising restart", () => {
    const html = render({ status: "downloaded", version: "0.2.0", installMode: "handoff" });
    expect(html).toContain("Copy the install command and open a terminal.");
    expect(html).not.toContain("Restart to update");
  });

  it("shows the failure cause as well as the required restart without offering a retry", () => {
    const html = render({ status: "error", retryable: false,
      message: "Not enough disk space to prepare the update. Free some space, then try again. Quit and reopen Atomic before trying the update again.",
    });
    expect(html).toContain("Free some space");
    expect(html).toContain("Quit and reopen Atomic");
    expect(html).not.toContain("Try again</button>");
  });
});

describe("Allow updates button", () => {
  it("is released when the approval call settles, so a second refusal with the same message cannot leave it on Waiting for approval", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./UpdateBanner.tsx", import.meta.url), "utf8");
    const click = source.slice(source.indexOf('setPending("allow")'), source.indexOf("disabled={pending !== null}"));
    expect(click).toContain("allowUpdates");
    expect(click).toMatch(/\.finally\(\(\) => setPending\(null\)\)/);
  });

  it("falls back to the plain Download button once the repair has failed for a reason approval cannot fix", () => {
    const html = render({ status: "available", version: "0.2.0", adminRequired: true, adminRepairable: false });
    expect(html).toContain("Download");
    expect(html).not.toContain("administrator approval did not go through");
    expect(html).not.toContain("Waiting for approval");
  });
});

describe("UpdateReminder", () => {
  it("stays in the corner after the card is closed, until the update is installed", async () => {
    const { UpdateReminder } = await import("./UpdateBanner");
    expect(renderToStaticMarkup(createElement(UpdateReminder, { state: { status: "available", version: "0.1.104" }, onOpen: () => {} }))).toContain("Update available: 0.1.104");
    expect(renderToStaticMarkup(createElement(UpdateReminder, { state: { status: "downloaded", version: "0.1.104" }, onOpen: () => {} }))).toContain("Restart to update to 0.1.104");
  });
});
