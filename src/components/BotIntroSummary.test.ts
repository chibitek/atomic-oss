import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BotIntroSummary } from "./BotIntroSummary";

const persona = "#### One job\n- Chibitek engineering specialist.\n- Builds and reviews code.\n#### Won't do\n- Push to main.";

describe("BotIntroSummary", () => {
  it("shows the bot's summary", () => {
    const html = renderToStaticMarkup(createElement(BotIntroSummary, { bot: { summary: "Builds and reviews code for you.", description: persona, title: "" } }));
    expect(html).toContain("Builds and reviews code for you.");
    expect(html).not.toContain("One job");
  });

  it("never renders markdown headings while the summary is missing", () => {
    const html = renderToStaticMarkup(createElement(BotIntroSummary, { bot: { description: persona, title: "" } }));
    expect(html).toContain("Chibitek engineering specialist.");
    expect(html).not.toMatch(/#|One job|Won&#x27;t do|Push to main/);
  });

  it("asks for a first message when there is nothing to say", () => {
    const html = renderToStaticMarkup(createElement(BotIntroSummary, { bot: { description: "", title: "" } }));
    expect(html).toContain("Send a message to start the conversation.");
  });
});
