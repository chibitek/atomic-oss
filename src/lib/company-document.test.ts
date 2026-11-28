import { describe, expect, it, vi } from "vitest";

// The store module touches window/localStorage at import time.
vi.hoisted(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
});

const { companyCheckItems } = await import("./company-document");

describe("what the Private Bot's company-document check looks at", () => {
  it("nothing for a short message with no attachments", () => {
    expect(companyCheckItems("what should I cook tonight?", [])).toEqual([]);
  });

  it("every attachment with where it came from, pasted text, a long message and Mochii links", () => {
    const long = "x".repeat(450);
    const items = companyCheckItems(`${long} see https://mochii.example.invalid/tasks?task=1`, [
      { kind: "file", id: "1", path: "/data/attachments/a.pdf", name: "a.pdf", size: 1, sourcePath: "/Users/e/Shared drives/a.pdf" },
      { kind: "image", id: "2", path: "/data/attachments/b.png", name: "b.png", size: 1, mime: "image/png" },
      { kind: "paste", id: "3", text: "pasted words", size: 12, lines: 1 },
    ]);
    expect(items).toEqual([
      { name: "a.pdf", path: "/data/attachments/a.pdf", sourcePath: "/Users/e/Shared drives/a.pdf" },
      { name: "b.png", path: "/data/attachments/b.png" },
      { name: "pasted text", text: "pasted words" },
      { name: "message", text: expect.stringContaining("xxx") },
      { name: "https://mochii.example.invalid/tasks?task=1", origin: "https://mochii.example.invalid/tasks?task=1" },
    ]);
  });
});
