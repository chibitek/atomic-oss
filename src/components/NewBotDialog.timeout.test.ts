import { createElement, type EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiTimeoutError } from "@/lib/api-client";

const fixture = vi.hoisted(() => ({ effects: [] as EffectCallback[], api: vi.fn(), hook: 0, error: "" }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => false }));
vi.mock("./DesktopCapabilities", () => ({ useDesktopCapabilities: () => ({ capabilities: {} }) }));
vi.mock("react", async importOriginal => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, useEffect: (effect: EffectCallback) => { fixture.effects.push(effect); }, useState: (initial: unknown) => {
    const state = react.useState(initial);
    // The sixth state is the dialog's error line; record what the dialog sets.
    return fixture.hook++ === 5 ? [fixture.error, (value: string) => { fixture.error = value; }] : state;
  } };
});
vi.mock("@/state/store", async importOriginal => {
  const store = await importOriginal<typeof import("@/state/store")>();
  return { ...store, api: fixture.api, BotEditorStore: () => null, useStore: () => ({ state: store.initialState, dispatch: vi.fn() }) };
});
import { LocalNewBotDialog } from "./NewBotDialog";

function render() {
  function Capture() { fixture.hook = 0; fixture.effects = []; return LocalNewBotDialog({}); }
  return renderToStaticMarkup(createElement(Capture));
}

beforeEach(() => { fixture.api.mockReset(); fixture.error = ""; });

describe("new bot dialog when its defaults never arrive", () => {
  it("keeps the loading status while the request is pending", () => {
    fixture.api.mockReturnValue(new Promise(() => {}));
    const html = render();
    expect(html).toContain('role="status"');
    expect(html).not.toContain('role="alert"');
  });

  it("replaces the spinner with the timeout message", async () => {
    fixture.api.mockRejectedValue(new ApiTimeoutError(30_000));
    render();
    fixture.effects[0]!();
    await vi.waitFor(() => expect(fixture.error).not.toBe(""));
    const html = render();
    expect(html).toContain('role="alert"');
    expect(html).toContain("The request took longer than 30 seconds and was stopped.");
    expect(html).not.toContain("TimeoutError:");
    expect(html).not.toContain("Loading settings");
  });
});
