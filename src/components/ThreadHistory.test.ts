import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, Task } from "@/state/store";

const fixture = vi.hoisted(() => ({ dispatch: vi.fn() }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  useStore: () => ({ state: { bots: [], pendingQueued: {} }, dispatch: fixture.dispatch }),
}));

const { HistoryList, HistoryRow, RecentConversations, ThreadHistoryButton, historyEntries, historyTitle, recentHistory } = await import("./ThreadHistory");

const chibi = (at: number) => ({ botId: "chibi", name: "Chibi", at });
const tasks: Task[] = [
  { threadId: "main", title: "Engineering", createdAt: 1 },
  { threadId: "pair", title: "@Chibi", createdAt: 2, updatedAt: 50, openedBy: chibi(2), lastPreview: "Merged the fix", lastRole: "bot" },
  { threadId: "parallel", title: "@Chibi · parallel work", createdAt: 3, updatedAt: 90, openedBy: chibi(3), activity: "working", busy: true },
  { threadId: "routine", title: "Nightly check", createdAt: 4, updatedAt: 70, routineRunId: "run-1" },
  { threadId: "old", title: "Release prep", createdAt: 5, updatedAt: 20, archivedAt: 30, lastPreview: "ship it", lastRole: "user" },
  { threadId: "ask", title: "Needs a yes", createdAt: 6, updatedAt: 60, activity: "waiting-on-you" },
];
const bot: Bot = {
  id: "eng", name: "Engineering", color: "blue", threadId: "main", title: "", description: "",
  notifications: true, unread: false, busy: false, messages: [], modelSelection: { instanceId: "fake", model: "fake" }, tasks,
};

/** Expand function components (these ones hold no React hooks) into the
 * host tree, so a test can find a control and press it. */
function expand(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expand);
  if (!isValidElement(node)) return node;
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (typeof element.type === "function") return expand((element.type as (props: unknown) => ReactNode)(element.props));
  return { ...element, props: { ...element.props, children: expand(element.props.children) } };
}

function buttons(node: ReactNode, found: ReactElement<{ onClick?: () => void; "data-history-row"?: string; children?: ReactNode }>[] = []) {
  if (Array.isArray(node)) node.forEach((child) => buttons(child, found));
  else if (isValidElement(node)) {
    const element = node as ReactElement<{ onClick?: () => void; children?: ReactNode }>;
    if (element.type === "button") found.push(element);
    buttons(element.props.children, found);
  }
  return found;
}

beforeEach(() => fixture.dispatch.mockClear());

describe("thread titles", () => {
  it("turns Chibi's handles into a readable title and leaves the rest alone", () => {
    expect(historyTitle({ title: "@Chibi · parallel work", openedBy: chibi(1) })).toBe("Parallel work");
    expect(historyTitle({ title: "@Chibi", openedBy: chibi(1) })).toBe("Conversation with Chibi");
    expect(historyTitle({ title: "@Chibi · ", openedBy: chibi(1) })).toBe("Conversation with Chibi");
    expect(historyTitle({ title: "Fix login", openedBy: chibi(1) })).toBe("Fix login");
    expect(historyTitle({ title: "@Scout · research", openedBy: chibi(1) })).toBe("@Scout · research");
    expect(historyTitle({ title: "@Chibi · parallel work" })).toBe("@Chibi · parallel work");
  });
});

describe("history entries", () => {
  it("lists every conversation newest first with its badges", () => {
    const entries = historyEntries(bot);
    expect(entries.map((entry) => entry.threadId)).toEqual(["parallel", "routine", "ask", "pair", "old", "main"]);
    const by = Object.fromEntries(entries.map((entry) => [entry.threadId, entry]));
    expect(by.main).toMatchObject({ from: null, routine: false, archived: false, status: null });
    expect(by.main).not.toHaveProperty("main");
    expect(by.parallel).toMatchObject({ title: "Parallel work", from: "Chibi", status: "working" });
    expect(by.pair).toMatchObject({ title: "Conversation with Chibi", preview: "Merged the fix" });
    expect(by.routine).toMatchObject({ routine: true });
    expect(by.old).toMatchObject({ archived: true, preview: "You: ship it" });
    expect(by.ask).toMatchObject({ status: "waiting" });
  });

  it("keeps the recent list to the newest other threads", () => {
    expect(recentHistory(bot).map((entry) => entry.threadId)).toEqual(["parallel", "routine", "ask", "pair", "old"]);
    expect(recentHistory(bot, 2).map((entry) => entry.threadId)).toEqual(["parallel", "routine"]);
  });
});

describe("history panel", () => {
  it("shows titles, previews, status and badges", () => {
    const markup = renderToStaticMarkup(createElement(HistoryList, { entries: historyEntries(bot), query: "", activeThreadId: "main", onOpen: vi.fn() }));
    for (const text of ["Parallel work", "Conversation with Chibi", "Merged the fix", "From Chibi", "Routine", "Archived", "You: ship it"]) {
      expect(markup).toContain(text);
    }
    expect(markup).not.toContain("Main chat");
    expect(markup).not.toContain("@Chibi");
    expect(markup).toContain('aria-label="Working"');
    expect(markup).toContain('aria-label="Waiting on you"');
    expect(markup).toContain('aria-current="true"');
    expect(markup.match(/data-history-row=/g)).toHaveLength(6);
  });

  it("filters by title", () => {
    const entries = historyEntries(bot);
    const markup = renderToStaticMarkup(createElement(HistoryList, { entries, query: "parallel", activeThreadId: "main", onOpen: vi.fn() }));
    expect(markup.match(/data-history-row=/g)).toHaveLength(1);
    expect(markup).toContain("Parallel work");
    const none = renderToStaticMarkup(createElement(HistoryList, { entries, query: "zebra", activeThreadId: "main", onOpen: vi.fn() }));
    expect(none).toContain("Nothing matches “zebra”");
    expect(none).not.toContain("data-history-row");
  });

  it("opens the chosen thread", () => {
    const onOpen = vi.fn();
    const [entry] = historyEntries(bot);
    const row = HistoryRow({ entry, active: false, onOpen }) as ReactElement<{ onClick: () => void }>;
    row.props.onClick();
    expect(onOpen).toHaveBeenCalledWith("parallel");
  });

  it("puts a History button in the header that opens the full list", () => {
    const closed = renderToStaticMarkup(createElement(ThreadHistoryButton, { bot, open: false, onOpenChange: vi.fn() }));
    expect(closed).toContain('aria-label="History"');
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).not.toContain("data-history-row");
    const open = renderToStaticMarkup(createElement(ThreadHistoryButton, { bot, open: true, onOpenChange: vi.fn() }));
    expect(open).toContain('role="dialog"');
    expect(open).toContain('aria-label="Search conversations"');
    expect(open.match(/data-history-row=/g)).toHaveLength(6);
  });
});

describe("recent conversations under an empty chat", () => {
  it("lists the five newest other threads and opens them", () => {
    const onSeeAll = vi.fn();
    const tree = expand(RecentConversations({ bot, onSeeAll }));
    const rows = buttons(tree).filter((button) => button.props["data-history-row"]);
    expect(rows.map((row) => row.props["data-history-row"])).toEqual(["parallel", "routine", "ask", "pair", "old"]);
    rows[0].props.onClick?.();
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "switchTask", botId: "eng", threadId: "parallel" });
    const seeAll = buttons(tree).find((button) => !button.props["data-history-row"]);
    seeAll?.props.onClick?.();
    expect(onSeeAll).toHaveBeenCalledOnce();
    expect(renderToStaticMarkup(createElement(RecentConversations, { bot, onSeeAll }))).toContain("See all history");
  });

  it("shows under any empty conversation, leaving out the open one", () => {
    const tree = expand(RecentConversations({ bot: { ...bot, threadId: "ask" }, onSeeAll: vi.fn() }));
    const rows = buttons(tree).filter((button) => button.props["data-history-row"]);
    expect(rows.map((row) => row.props["data-history-row"])).toEqual(["parallel", "routine", "pair", "old", "main"]);
  });

  it("stays out of bots with no other history", () => {
    expect(RecentConversations({ bot: { ...bot, tasks: [tasks[0]] }, onSeeAll: vi.fn() })).toBeNull();
  });
});
