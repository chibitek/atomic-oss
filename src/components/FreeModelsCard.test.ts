// "Allow free models" (docs/specs/free-models-in-auto): one tap either way,
// with the one training warning on the card. The component is called as a
// plain function with a recorded useState, so the Switch's real click handler
// runs without a DOM.
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({ values: [] as unknown[], next: 0 }));
vi.mock("react", async (importOriginal) => ({
  ...await importOriginal<typeof import("react")>(),
  useState: (initial: unknown) => {
    const slot = hooks.next++;
    if (!(slot in hooks.values)) hooks.values[slot] = initial;
    return [hooks.values[slot], (value: unknown) => { hooks.values[slot] = value; }];
  },
}));
vi.mock("@/state/store", () => ({ api: vi.fn(async () => ({})) }));

import { api } from "@/state/store";
import { FREE_SESSION_WARNING } from "../../shared/engine-tiers";
import { FreeModelsCard } from "./FreeModelsCard";
import { Switch } from "./SettingsPrimitives";

const card = (on: boolean) => {
  hooks.next = 0;
  return FreeModelsCard({ on, onView: () => {} }) as ReactElement;
};
function find<P>(node: ReactNode, type: (props: P) => ReactNode): ReactElement<P> | undefined {
  if (!node || typeof node !== "object") return undefined;
  if (Array.isArray(node)) return node.map((child) => find(child, type)).find(Boolean);
  const element = node as ReactElement<{ children?: ReactNode }>;
  return element.type === type ? element as unknown as ReactElement<P> : find(element.props?.children, type);
}

describe("FreeModelsCard", () => {
  beforeEach(() => { hooks.values = []; vi.mocked(api).mockClear(); });

  it.each([false, true])("saves the other value in one tap, with no question first (on: %s)", (on) => {
    find(card(on), Switch)!.props.onClick!({} as never);
    expect(api).toHaveBeenCalledExactlyOnceWith("/api/engine-tiers/include-free", { method: "PUT", body: JSON.stringify({ includeFree: !on }) });
  });

  it("says when free models run and gives the one warning", () => {
    const html = renderToStaticMarkup(card(true));
    expect(html).toContain('data-free-models="on"');
    expect(html).toContain("before any pay-per-use key");
    expect(html).toContain(FREE_SESSION_WARNING);
    expect(html).not.toContain("only when you choose one");
  });
});
