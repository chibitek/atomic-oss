import { describe, expect, it } from "vitest";
import { CHIEOS_MCP_SERVERS as ossServers, CHIEOS_NOTES, CHIEOS_URL, EDITION as ossEdition, filterEditionTemplates as filterOss } from "./oss/index.ts";

describe("edition split (shared)", () => {
  it("ships no chieOS MCP servers in the oss edition", () => {
    expect(ossEdition).toBe("oss");
    expect(ossServers).toEqual([]);
  });

  it("filters Biggie-required templates in oss edition while keeping non-Biggie templates", () => {
    const sample = [
      { slug: "email-inbox-manager", connectors: [{ id: "biggie", required: true }] },
      { slug: "local-helper", connectors: [{ id: "google-direct", required: false }] },
    ];
    expect(filterOss(sample).map((t) => t.slug)).toEqual(["local-helper"]);
  });

  it("centralizes calm OSS chieOS notes pointing only to https://chieos.com", () => {
    expect(CHIEOS_URL).toBe("https://chieos.com");
    for (const note of Object.values(CHIEOS_NOTES)) {
      expect(note.href).toBe("https://chieos.com");
      expect(note.text.length).toBeGreaterThan(10);
      expect(note.text.length).toBeLessThan(140);
    }
  });
});
