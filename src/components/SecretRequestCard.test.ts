import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, expect, it, vi } from "vitest";
import type { Message } from "@/state/store";
vi.hoisted(() => { vi.stubGlobal("window", {}); });
vi.mock("@/state/store", () => ({ useStore: () => ({ dispatch: vi.fn() }), api: vi.fn() }));
const { SecretRequestCard } = await import("./SecretRequestCard");
afterAll(() => vi.unstubAllGlobals());
it("shows the exact destination and a hidden input without a clipboard action", () => {
  const message: Message = { id: "card", role: "bot", kind: "secret", at: 1793145600000, secret: {
    target: "connectionSecret", label: "Sample credential", description: "Save for this connection.", placeholder: "Enter credential", helpUrl: "", requestKey: "request",
    connection: { name: "sample", url: "https://example.com/mcp", header: "x-api-key" },
  } };
  const html = renderToStaticMarkup(createElement(SecretRequestCard, { botId: "bot", threadId: "thread", message }));
  expect(html).toContain('type="password"');
  expect(html).toContain('aria-label="Sample credential"');
  expect(html).toContain("https://example.com/mcp");
  expect(html).toContain("x-api-key");
  expect(html).toContain("Save securely");
  expect(html).not.toContain('href=""');
  expect(html).not.toContain("clipboard");
});
