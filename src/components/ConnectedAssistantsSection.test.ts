import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ConnectedAssistantsSection, liveClaudeCode } from "./ConnectedAssistantsSection";

describe("connected assistants settings", () => {
  it("finds the live Claude Code connection, ignoring revoked ones", () => {
    expect(liveClaudeCode([])).toBeUndefined();
    expect(liveClaudeCode([{ id: "a", label: "Claude Code", createdAt: 1, revokedAt: 2, allowCreate: false }])).toBeUndefined();
    expect(liveClaudeCode([
      { id: "a", label: "Claude Code", createdAt: 1, revokedAt: 2, allowCreate: false },
      { id: "b", label: "Claude Code", createdAt: 3, allowCreate: true },
    ])?.id).toBe("b");
  });

  it("says what Claude Code can and cannot do before anything loads", () => {
    const html = renderToStaticMarkup(createElement(ConnectedAssistantsSection));
    expect(html).toContain("Connect Claude Code");
    expect(html).toContain("cannot approve or deny");
  });
});
