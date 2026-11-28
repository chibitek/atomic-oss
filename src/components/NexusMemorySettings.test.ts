import { Children, createElement, isValidElement, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ effects: [] as EffectCallback[], api: vi.fn(), hook: 0, error: "" }));
vi.mock("react", async importOriginal => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, useEffect: (effect: EffectCallback) => { fixture.effects.push(effect); }, useState: (initial: unknown) => {
    const state = react.useState(initial);
    // The fifth state is the load error; record what the component sets.
    return fixture.hook++ === 4 ? [fixture.error, (value: string) => { fixture.error = value; }] : state;
  } };
});
vi.mock("@/state/store", () => ({ api: fixture.api }));
import { NexusMemorySettings } from "./NexusMemorySettings";

type Node = ReactElement<{ children?: ReactNode; onClick?: () => void }>;
function nodes(value: ReactNode): Node[] {
  if (!isValidElement(value)) return [];
  const node = value as Node;
  return [node, ...Children.toArray(node.props.children).flatMap(nodes)];
}
function render() {
  let tree!: ReturnType<typeof NexusMemorySettings>;
  function Capture() { fixture.hook = 0; fixture.effects = []; tree = NexusMemorySettings(); return tree; }
  return { html: renderToStaticMarkup(createElement(Capture)), nodes: nodes(tree) };
}

beforeEach(() => { fixture.api.mockReset(); fixture.error = ""; });

describe("Nexus memory settings before the first answer", () => {
  it("shows a loading status instead of an empty pane", () => {
    fixture.api.mockReturnValue(new Promise(() => {}));
    const { html } = render();
    expect(html).toContain('role="status"');
    expect(html).toContain("Loading memory settings");
    expect(html).not.toContain('role="alert"');
  });

  it("shows the error with a Retry button that loads again", async () => {
    fixture.api.mockRejectedValue(new Error("The request took longer than 30 seconds and was stopped."));
    render();
    fixture.effects[0]!();
    await vi.waitFor(() => expect(fixture.error).not.toBe(""));
    const failed = render();
    expect(failed.html).toContain('role="alert"');
    expect(failed.html).toContain("Memory settings could not be loaded or saved. Try again.");
    expect(failed.html).not.toContain("Loading memory settings");
    const retry = failed.nodes.find(node => node.type === "button")!;
    expect(renderToStaticMarkup(retry)).toContain("Retry");
    fixture.api.mockClear();
    retry.props.onClick!();
    expect(fixture.api).toHaveBeenCalledExactlyOnceWith("/api/nexus-memory");
    expect(fixture.error).toBe("");
  });
});
