import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { FULL_NAME_CLASS } from "@/lib/cn";

// Every Settings place that shows an MCP server, connector or Marketplace
// service by name. A name there is shown in full on a phone, a narrow window
// and the desktop alike: it wraps instead of ending in an ellipsis.
const SURFACES = [
  "./McpServersPanel.tsx",
  "./McpMarketplace.tsx",
  "./MarketplaceDiscover.tsx",
  "./McpImportDetected.tsx",
  "./HarnessImport.tsx",
  "./bot-settings/AccessSection.tsx",
  "./bot-settings/ClaudeConnectorsCard.tsx",
];
const CLIPPING = /\b(truncate|text-ellipsis|whitespace-nowrap|line-clamp-\d+|overflow-hidden)\b/;
const NAME_TEXT = /\{(server|connector|service|account)\.name\}<\/(span|div|h\d)>/;

describe("full MCP names in Settings", () => {
  it("wraps a long name instead of clipping it", () => {
    expect(FULL_NAME_CLASS).toContain("wrap-anywhere");
    expect(FULL_NAME_CLASS).toContain("min-w-0");
    expect(FULL_NAME_CLASS).not.toMatch(CLIPPING);
  });

  it.each(SURFACES)("%s shows every name with the full-name style and never truncates it", (file) => {
    const lines = readFileSync(new URL(file, import.meta.url), "utf8").split("\n");
    const named = lines.filter((line) => line.includes("data-mcp-name"));
    expect(named.length).toBeGreaterThan(0);
    for (const line of named) {
      expect(line).toContain("FULL_NAME_CLASS");
      expect(line).not.toMatch(CLIPPING);
    }
    for (const line of lines.filter((candidate) => NAME_TEXT.test(candidate))) {
      expect(line, "a name rendered as text in Settings must not be clipped").not.toMatch(CLIPPING);
    }
  });
});
