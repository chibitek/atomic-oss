// The add form for a provider with no key: a privacy warning first, no key
// field, and Add stays off until the person accepts that prompts may be stored.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { KeylessForm } from "./KeylessForm";

describe("KeylessForm", () => {
  it("warns that prompts may be stored, asks for no key, and keeps Add off until accepted", () => {
    const html = renderToStaticMarkup(createElement(KeylessForm, { provider: { id: "pollinationsFree", label: "Pollinations (no sign-up)", billing: "free" }, onDone: async () => {}, onCancel: () => {} }));
    expect(html).toContain("Your prompts may be stored");
    expect(html).toContain("gpt-oss-20b");
    expect(html).not.toContain('type="password"');
    expect(html).toMatch(/<input type="checkbox"(?![^>]*checked)/);
    expect(html).toMatch(/<button type="submit" disabled=""/);
  });
});
