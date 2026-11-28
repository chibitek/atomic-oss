import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { StoreProvider, type Bot } from "@/state/store";
import { IdentitySection } from "./IdentitySection";

function bot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: "bot-1", threadId: "thread-1", name: "Helper", title: "", description: "", notifications: false,
    color: "green", unread: false, modelSelection: { instanceId: "local", model: "test-model" }, messages: [],
    ...overrides,
  };
}

function render(target: Bot) {
  return renderToStaticMarkup(createElement(StoreProvider, null,
    createElement(IdentitySection, { bot: target, patch: vi.fn(), activeState: "idle", mascotMotion: null })));
}

describe("IdentitySection", () => {
  it("locks Chibi's name and look with a plain note, leaving its title editable", () => {
    const markup = render(bot({
      name: "Chibi", builtin: "chibi", color: "teal", avatarUrl: "/avatars/chibi-orchestrator.png", avatarCrop: "circle",
    }));

    expect(markup).toContain("Chibi&#x27;s name and look are part of Atomic and can&#x27;t be changed.");
    expect(markup).toMatch(/<input[^>]*id="bot-name-bot-1"[^>]*readOnly=""/);
    expect(markup).toMatch(/<input[^>]*id="bot-name-bot-1"[^>]*aria-describedby="bot-builtin-bot-1"/);
    expect(markup).not.toContain("Reset mascot");
    expect(markup).toContain('placeholder="Describe what your agent does"');
  });

  it("keeps every control for other bots", () => {
    const markup = render(bot());

    expect(markup).not.toContain("part of Atomic");
    expect(markup).not.toMatch(/<input[^>]*id="bot-name-bot-1"[^>]*readOnly/);
    expect(markup).toContain("Reset mascot");
  });
});
