import { createElement, type ReactElement, type SyntheticEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ layout: [] as (() => void | (() => void))[] }));
vi.mock("react", async importOriginal => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, useLayoutEffect: (effect: () => void | (() => void)) => { fixture.layout.push(effect); } };
});
vi.mock("@/state/store", () => ({ api: vi.fn(), useStore: () => ({ state: { config: null }, dispatch: vi.fn() }) }));
import { WhatsNewDialog } from "./WhatsNewDialog";
import { NexusImportOfferView } from "./NexusImportOffer";

const notes = [{ version: "0.1.104", added: ["A new window"] }];

describe("What's new dialog", () => {
  it("is a labelled native modal dialog, not a hand-built one", () => {
    const html = renderToStaticMarkup(createElement(WhatsNewDialog, { initialNotes: notes }));
    expect(html).toContain('<dialog aria-labelledby="whats-new-title"');
    expect(html).toContain('id="whats-new-title"');
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain("aria-modal");
  });

  it("opens modally so the browser traps focus, and closes on Escape and backdrop press", () => {
    fixture.layout = [];
    let tree!: ReactElement<{ onCancel: (event: SyntheticEvent) => void; onMouseDown: (event: { target: unknown; currentTarget: unknown }) => void }>;
    function Capture() { tree = WhatsNewDialog({ initialNotes: notes }) as typeof tree; return tree; }
    renderToStaticMarkup(createElement(Capture));
    expect(tree.type).toBe("dialog");
    expect(fixture.layout).toHaveLength(1);

    const preventDefault = vi.fn();
    const storage = { setItem: vi.fn(), getItem: vi.fn() };
    vi.stubGlobal("localStorage", storage);
    tree.props.onCancel({ preventDefault } as unknown as SyntheticEvent);
    expect(preventDefault).toHaveBeenCalled();
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    const self = {};
    tree.props.onMouseDown({ target: {}, currentTarget: self });
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    tree.props.onMouseDown({ target: self, currentTarget: self });
    expect(storage.setItem).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });
});

describe("Nexus import offer card", () => {
  const noop = () => {};
  const view = (state: Parameters<typeof NexusImportOfferView>[0]["state"]) =>
    renderToStaticMarkup(createElement(NexusImportOfferView, { state, busy: false, stiki: null, onYes: noop, onNotNow: noop, onDismissSignIn: noop, onSignIn: noop, onCancelSignIn: noop }));

  it("is a labelled region, not a dialog, in both of its forms", () => {
    for (const html of [
      view({ status: "signIn", reason: "signed_out" }),
      view({ status: "offer", harness: "atomic", consentCopy: "Hello", message: "m", botId: null }),
    ]) {
      expect(html).toContain('<section aria-label="Nexus memory offer"');
      expect(html).not.toContain('role="dialog"');
    }
  });

  it("reads its fallback button labels from the catalog", () => {
    const html = view({ status: "offer", harness: "atomic", consentCopy: "Hello", message: "m", botId: null });
    expect(html).toContain(">Yes, copy my memories to Nexus</button>");
    expect(html).toContain(">Not now</button>");
  });
});
