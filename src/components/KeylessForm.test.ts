// The add form for a free provider: the one warning, no checkbox, Add stays available.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { KeylessForm } from "./KeylessForm";

describe("KeylessForm", () => {
  it("shows the one free warning, asks for no key, and does not block Add", () => {
    const html = renderToStaticMarkup(createElement(KeylessForm, { provider: { id: "pollinationsFree", label: "Pollinations (no sign-up)", billing: "free" }, onDone: async () => {}, onCancel: () => {} }));
    expect(html).toContain("Using free may cause data from that session to be trained on by a vendor.");
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toMatch(/<button type="submit" disabled=""/);
  });
});
