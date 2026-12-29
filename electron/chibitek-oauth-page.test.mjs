import { describe, expect, it } from "vitest";

import {
  chibitekOAuthErrorPage,
  chibitekOAuthSuccessPage,
} from "../resources/mcp-remote/chibitek-oauth-page.js";

describe("Chibitek OAuth completion page", () => {
  it.each([
    ["mochii", "Mochii", "Work, in flow"],
    ["nexus", "Nexus", "Knowledge, connected"],
  ])("centers the %s callback receipt in the Chibitek palette", (brand, name, eyebrow) => {
    const html = chibitekOAuthSuccessPage(brand);
    expect(html).toContain(`<title>Sign-in received | ${name} + Atomic</title>`);
    expect(html).toContain(eyebrow);
    expect(html).toContain("place-items: center");
    expect(html).toContain("#004f71");
    expect(html).toContain("#00b398");
    expect(html).toContain("#f1e6b2");
    expect(html).toContain("return to Atomic");
    expect(html).toContain("does not confirm the connection yet");
    expect(html).not.toContain("Secure connection complete");
    expect(html).not.toContain("setTimeout");
  });

  it("escapes an authorization error before rendering it", () => {
    const html = chibitekOAuthErrorPage("nexus", '<script>alert("no")</script>');
    expect(html).toContain("&lt;script&gt;alert(&quot;no&quot;)&lt;/script&gt;");
    expect(html).not.toContain('<script>alert("no")</script>');
    expect(html).toContain("Connection needs attention");
  });
});
