import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AssistantSenderLabel, assistantSenderName } from "./AssistantSenderLabel";

describe("assistant sender label", () => {
  it("names a connected assistant's line and nothing else", () => {
    expect(assistantSenderName({ role: "user", sender: { name: "Claude Code", id: "assistant:asst_1" } })).toBe("Claude Code");
    expect(assistantSenderName({ role: "user", sender: { name: "erick@example.invalid", id: "p_abc" } })).toBeNull();
    expect(assistantSenderName({ role: "user" })).toBeNull();
    expect(assistantSenderName({ role: "bot", sender: { name: "Claude Code", id: "assistant:asst_1" } })).toBeNull();
  });

  it("renders the assistant's name above the bubble", () => {
    const html = renderToStaticMarkup(createElement(AssistantSenderLabel, { message: { role: "user", sender: { name: "Claude Code", id: "assistant:asst_1" } } }));
    expect(html).toContain("Claude Code");
    expect(html).toContain("sent on your behalf");
    expect(renderToStaticMarkup(createElement(AssistantSenderLabel, { message: { role: "user" } }))).toBe("");
  });
});
