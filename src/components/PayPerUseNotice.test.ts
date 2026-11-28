import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";

// The store module touches window/localStorage at import time.
vi.hoisted(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
});
afterAll(() => vi.unstubAllGlobals());

const { PayPerUseNoticeCard } = await import("./PayPerUseNotice");

const render = (props: Partial<Parameters<typeof PayPerUseNoticeCard>[0]> = {}) =>
  renderToStaticMarkup(createElement(PayPerUseNoticeCard, {
    episode: { id: "ppu-1", startedAt: 1 }, busy: null, error: null, onKeepGoing: () => {}, onChoose: () => {}, ...props,
  }));

describe("PayPerUseNoticeCard", () => {
  it("is a labelled, non-modal dialog with the three choices, Keep going first", () => {
    const html = render();
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="false"');
    expect(html).toContain('aria-labelledby="pay-per-use-title"');
    expect(html).toContain("Atomic is now using your pay-per-use API keys, which cost per request.");
    const order = ["Keep going", "Use local models (free)", "Pause for now"].map((label) => html.indexOf(label));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).not.toContain("—");
  });

  it("names the pause's end when a subscription's return is known", () => {
    const resumesAt = Date.now() + 2 * 86_400_000;
    const html = render({ episode: { id: "ppu-1", startedAt: 1, resumesAt, resumesLabel: "Claude" } });
    expect(html).toContain("Claude is back ");
    expect(html).toContain("Pause until ");
    expect(html).not.toContain("Pause for now");
  });

  it("holds every button while a choice is being saved, and says when it failed", () => {
    expect(render({ busy: "local" }).match(/disabled=""/g)).toHaveLength(3);
    expect(render({ error: "Atomic is not using pay-per-use keys right now" }))
      .toContain("That did not work: Atomic is not using pay-per-use keys right now");
  });
});
