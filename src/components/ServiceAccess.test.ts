// Allowing an added service for a bot: the card a bot leaves and the picker
// after turning a service on. Both write the bot's list only on a click.
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ dispatch: vi.fn(), bots: [] as unknown[] }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({ state: { ...original.initialState, bots: fixture.bots }, dispatch: fixture.dispatch }) };
});

import { updateMcpServers } from "@/lib/mcp-servers";
import type { Message } from "@/state/store";
import { MarketplaceCard } from "./MarketplaceCard";
import { ServiceBotPicker } from "./ServiceBotPicker";

type Node = ReactElement<{ children?: ReactNode; onClick?: () => void; disabled?: boolean }>;
const nodes = (value: ReactNode): Node[] => Children.toArray(value).flatMap((child) => isValidElement(child) ? [child as Node, ...nodes((child as Node).props.children)] : []);
/** Renders one component and keeps the elements it returned, to click them. */
function capture(render: () => ReactNode) {
  let tree: ReactNode;
  function Capture() { tree = render(); return tree as ReactElement; }
  return { html: renderToStaticMarkup(createElement(Capture)), nodes: nodes(tree) };
}
const button = (tree: Node[], label: string) => tree.find((node) => node.type === "button" && node.props.children === label);
const card = { id: "m", role: "bot", kind: "marketplace", marketplace: { query: "looki", name: "Looki", serverId: "added:looki", source: "added" } } as unknown as Message;
const chibi = { id: "c", name: "Chibi", chiefOfStaff: true, mcpServers: ["nexus"] };

beforeEach(() => {
  fixture.dispatch.mockReset();
  updateMcpServers([{ name: "looki", enabled: true }, { name: "nexus", enabled: true }]);
});

describe("the card for a service already added", () => {
  const render = () => {
    const outer = MarketplaceCard;
    return capture(() => {
      const inner = outer({ message: card, botId: "c" }) as ReactElement<Record<string, unknown>>;
      return (inner.type as (props: unknown) => ReactNode)(inner.props);
    });
  };

  it("lets the person allow it with one click", () => {
    fixture.bots = [chibi];
    const { html, nodes: tree } = render();
    expect(html).toContain("Already added and on. Chibi only needs your OK to use it.");
    expect(html).not.toContain("Send as an idea");
    button(tree, "Let Chibi use Looki")!.props.onClick!();
    expect(fixture.dispatch).toHaveBeenCalledExactlyOnceWith({ type: "updateBot", botId: "c", patch: { mcpServers: ["nexus", "looki"] } });
  });

  it("waits while the bot works, and says when it is already allowed", () => {
    fixture.bots = [{ ...chibi, busy: true }];
    expect(button(render().nodes, "Let Chibi use Looki")!.props.disabled).toBe(true);
    fixture.bots = [{ ...chibi, mcpServers: ["looki"] }];
    const ready = render();
    expect(ready.html).toContain("Chibi can use Looki.");
    expect(button(ready.nodes, "Let Chibi use Looki")).toBeUndefined();
  });
});

describe("the picker after turning a service on", () => {
  it("starts with Chibi ticked and adds the service only to the ticked bots", () => {
    fixture.bots = [{ id: "a", name: "Ada", mcpServers: [] }, chibi, { id: "e", name: "Everything" }];
    const { html, nodes: tree } = capture(() => ServiceBotPicker({ name: "looki", label: "Looki" }));
    expect(html).toContain("Which bots can use Looki?");
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html).not.toContain("Everything");
    button(tree, "Let them use it")!.props.onClick!();
    expect(fixture.dispatch).toHaveBeenCalledExactlyOnceWith({ type: "updateBot", botId: "c", patch: { mcpServers: ["nexus", "looki"] } });
  });

  it("asks nothing when every bot already gets it", () => {
    fixture.bots = [{ id: "e", name: "Everything" }];
    expect(capture(() => ServiceBotPicker({ name: "looki" })).html).toBe("");
  });
});
