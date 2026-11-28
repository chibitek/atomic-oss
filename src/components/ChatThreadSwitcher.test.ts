import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, Group } from "@/state/store";

// The switcher opens on click; start it open so the static render shows the
// dropdown. Only the switcher's own `open` state starts as false.
const fixture = vi.hoisted(() => ({ open: false, dispatch: vi.fn() }));
vi.mock("react", async (importOriginal) => {
  const original = await importOriginal<typeof import("react")>();
  return { ...original, useState: <T,>(initial: T) => original.useState(fixture.open && initial === false ? true as T : initial) };
});
vi.mock("@/lib/thread-preferences", () => ({ useShowThreads: () => true }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  useStore: () => ({ state: { bots: [], pendingQueued: {} }, dispatch: fixture.dispatch }),
}));

const { GroupTaskPicker, TaskPicker, threadPreviewLine } = await import("./TaskPicker");

const now = Date.now();
const bot: Bot = {
  id: "atlas", name: "Atlas", color: "green", threadId: "budget", title: "", description: "",
  notifications: true, unread: false, messages: [], modelSelection: { instanceId: "fake", model: "fake" },
  tasks: [
    { threadId: "budget", title: "Budget review", createdAt: 1, updatedAt: now - 60_000, lastPreview: "Numbers are in", lastRole: "bot" },
    { threadId: "hiring", title: "Hiring plan", createdAt: 2, updatedAt: now, lastPreview: "Post the role", lastRole: "user", unread: true },
    { threadId: "old", title: "Old notes", createdAt: 0, updatedAt: now - 120_000, archivedAt: 5 },
    { threadId: "run", title: "Routine run", createdAt: 3, updatedAt: now, routineRunId: "r1" },
  ],
};

beforeEach(() => { fixture.open = false; fixture.dispatch.mockClear(); });

describe("chat header thread switcher", () => {
  it("names the open conversation, with thread choices tucked into a ⋯ menu", () => {
    const markup = renderToStaticMarkup(createElement(TaskPicker, { bot }));
    expect(markup).toContain('aria-label="Thread options"');
    expect(markup).toContain("lucide-ellipsis");
    expect(markup).toContain('data-current-thread="true"');
    expect(markup).toContain(">Budget review</span>");
    expect(markup).not.toContain("Start a separate thread");
  });

  it("offers a separate thread and the full list, counting every non-routine thread", () => {
    fixture.open = true;
    const markup = renderToStaticMarkup(createElement(TaskPicker, { bot }));
    expect(markup).toContain('role="menu"');
    expect(markup).toContain("Start a separate thread");
    expect(markup).toContain("Show all threads (3)");
  });

  it("has no main chat to go back to or to pick", () => {
    fixture.open = true;
    const markup = renderToStaticMarkup(createElement(TaskPicker, { bot: { ...bot, threadId: "hiring" } }));
    expect(markup).toContain(">Hiring plan</span>");
    expect(markup).not.toContain("main chat");
    expect(markup).not.toContain("data-back-to-main");
  });

  it("names nothing when the bot has one conversation", () => {
    const only = { ...bot, tasks: bot.tasks!.slice(0, 1) };
    expect(renderToStaticMarkup(createElement(TaskPicker, { bot: only }))).not.toContain("data-current-thread");
  });

  it("lists the bot's threads newest first with preview, time, and unread, plus New thread and archive", () => {
    fixture.open = true;
    const markup = renderToStaticMarkup(createElement(TaskPicker, { bot }));
    const hiring = markup.indexOf("Hiring plan");
    const budget = markup.lastIndexOf("Budget review");
    const old = markup.indexOf("Old notes");
    expect(hiring).toBeGreaterThan(-1);
    expect(hiring).toBeLessThan(budget);
    expect(budget).toBeLessThan(old);
    expect(markup).not.toContain("Routine run");
    expect(markup).toContain("You: Post the role");
    expect(markup).toContain("Numbers are in");
    expect(markup).toContain("data-unread-dot");
    expect(markup).toContain("<time");
    expect(markup).toContain('aria-label="Archive Hiring plan"');
    expect(markup).toContain('aria-label="Unarchive Old notes"');
    expect(markup).toContain("New thread");
  });

  it("works the same way in a group chat, where threads are not archived", () => {
    fixture.open = true;
    const group: Group = { id: "launch", name: "Launch", threadId: "g1", memberIds: [], defaultResponder: { kind: "everyone" }, bulletin: "", createdAt: 1, unread: false, messages: [],
      tasks: [{ threadId: "g1", title: "Kickoff", createdAt: 1, updatedAt: now - 1000 }, { threadId: "g2", title: "Retro", createdAt: 2, updatedAt: now, lastPreview: "Went well" }] };
    const markup = renderToStaticMarkup(createElement(GroupTaskPicker, { group }));
    expect(markup).toContain('aria-label="Kickoff · All threads"');
    expect(markup.indexOf("Retro")).toBeLessThan(markup.lastIndexOf("Kickoff"));
    expect(markup).toContain("Went well");
    expect(markup).toContain("New thread");
    expect(markup).not.toContain("Archive Kickoff");
  });

  it("says the last thing in a thread the way the Chats list does", () => {
    expect(threadPreviewLine({ lastPreview: "  Hi  ", lastRole: "user" })).toBe("You: Hi");
    expect(threadPreviewLine({ lastPreview: "Done", lastRole: "bot" })).toBe("Done");
    expect(threadPreviewLine({ lastPreview: " " })).toBe("");
  });
});
