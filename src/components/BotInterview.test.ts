// The interview's renderer pieces, drawn without a browser: Chibi's card in
// each state and the dialog's first question. The full click-through (every
// question skipped, Create, the bot and its routines on the server) is
// server/bot-interview.e2e.test.ts plus the control-omb UI recipe.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});
afterAll(() => vi.unstubAllGlobals());

const { BotEditorStore, initialState } = await import("@/state/store");
const { BotInterviewCard, BotInterviewDialog } = await import("./BotInterview");
const { openNewBot } = await import("@/lib/open-new-bot");

function render(node: ReturnType<typeof createElement>, bots: unknown[] = []) {
  const value = { state: { ...initialState, bots }, dispatch: () => {} } as unknown as Parameters<typeof BotEditorStore>[0]["value"];
  return renderToStaticMarkup(createElement(BotEditorStore, { value, children: node }));
}

const message = (botInterview: unknown) => ({ id: "m1", role: "bot", kind: "text", text: "fallback", at: 1, botInterview }) as never;

describe("Chibi's setup card", () => {
  it("offers Start and Not now while open", () => {
    const html = render(createElement(BotInterviewCard, { botId: "chibi", threadId: "t1", message: message({ mode: "team", prefill: {}, status: "open" }) }));
    expect(html).toContain('data-bot-interview-card="open"');
    expect(html).toContain("Let&#x27;s set up your new bot");
    expect(html).toContain(">Start<");
    expect(html).toContain(">Not now<");
    expect(html).not.toContain("fallback");
  });

  it("shows the bot it made, with Open", () => {
    const bot = { id: "b9", name: "Ivy", threadId: "tb9" };
    const html = render(createElement(BotInterviewCard, { botId: "chibi", threadId: "t1", message: message({ mode: "team", prefill: {}, status: "created", createdBotId: "b9", createdBotName: "Ivy" }) }), [bot]);
    expect(html).toContain('data-bot-interview-card="created"');
    expect(html).toContain("Ivy is set up and ready.");
    expect(html).toContain(">Open<");
  });

  it("can be started again after Not now", () => {
    const html = render(createElement(BotInterviewCard, { botId: "chibi", threadId: "t1", message: message({ mode: "team", prefill: {}, status: "dismissed" }) }));
    expect(html).toContain("Bot setup closed.");
    expect(html).toContain("Start again");
  });
});

describe("the interview dialog", () => {
  it("opens on the first question, with choices, Skip and Next", () => {
    const html = render(createElement(BotInterviewDialog, { launch: { mode: "team" }, onClose: () => {} }));
    expect(html).toContain("Set up a new bot");
    expect(html).toContain("Question 1 of 6");
    expect(html).toContain("What should your new bot help you with?");
    for (const choice of ["A bit of everything", "My email", "My calendar and meetings", "Clients and projects"]) expect(html).toContain(choice);
    expect(html).toContain("data-bot-interview-skip");
    expect(html).toContain("data-bot-interview-next");
    expect(html).toContain("rather set every option myself");
  });

  it("speaks to the Personal Bot in its own words, without the advanced form", () => {
    const html = render(createElement(BotInterviewDialog, { launch: { mode: "personal" }, onClose: () => {} }));
    expect(html).toContain("Set up your Private Bot");
    expect(html).toContain("What should your Private Bot help you with?");
    expect(html).not.toContain("rather set every option myself");
  });

  it("is what + New bot opens on this computer", () => {
    expect(openNewBot()).toEqual({ type: "openBotInterview", launch: { mode: "team" } });
    expect(openNewBot("Sales")).toEqual({ type: "openBotInterview", launch: { mode: "team", section: "Sales" } });
  });
});
