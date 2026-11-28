// "Include free models in Auto" (docs/specs/free-models-in-auto): turning it
// on asks first with every risk spelled out, and the card stays red while on.
// The component is called as a plain function with a recorded useState, so
// the Switch's real click handler runs without a DOM.
import { createElement, type ReactElement, type ReactNode } from "react";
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
vi.mock("@/state/store", () => ({ api: vi.fn() }));

import { ConfirmDialog, ConfirmDialogCard } from "./ConfirmDialog";
import { FreeModelsCard } from "./FreeModelsCard";
import { Switch } from "./SettingsPrimitives";
import en from "../locales/en.json";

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
const RISK_TITLES = ["keep", "weaker", "limits", "locked", "client"].map((risk) => en[`engineTiers.free.risk.${risk}.title` as keyof typeof en]);
const plain = (html: string) => html.replace(/&quot;/g, "\"").replace(/&#x27;/g, "'");

describe("FreeModelsCard", () => {
  beforeEach(() => { hooks.values = []; });

  it("asks with a danger warning before turning on, listing every risk in plain words", () => {
    expect(find(card(false), ConfirmDialog)!.props.open).toBe(false);
    find(card(false), Switch)!.props.onClick!({} as never);
    const dialog = find(card(false), ConfirmDialog)!;
    expect(dialog.props).toMatchObject({ open: true, tone: "danger", confirmLabel: en["engineTiers.free.confirm.action"] });
    const html = plain(renderToStaticMarkup(createElement(ConfirmDialogCard, dialog.props)));
    for (const title of RISK_TITLES) expect(html).toContain(title);
    expect(html).toContain("may save what you send them and use it to train their AI");
    expect(html).toContain("can reach Nexus and PAW");
    expect(html).toContain("Handles client data");
  });

  it("shows the risks on the card and a red badge while it is on", () => {
    const off = plain(renderToStaticMarkup(card(false)));
    expect(off).toContain('data-free-models="off"');
    expect(off).toContain(en["engineTiers.free.offBadge"]);
    for (const title of RISK_TITLES) expect(off).toContain(title);
    const on = plain(renderToStaticMarkup(card(true)));
    expect(on).toContain('data-free-models="on"');
    expect(on).toContain(en["engineTiers.free.onBadge"]);
    expect(on).toContain("bg-danger");
  });

  it("turns off in one tap, without asking", () => {
    find(card(true), Switch)!.props.onClick!({} as never);
    expect(find(card(true), ConfirmDialog)!.props.open).toBe(false);
  });
});
