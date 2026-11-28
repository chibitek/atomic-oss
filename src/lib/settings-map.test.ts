// The grouped Settings map keeps every old section id working: each one is a
// tab (or an alias of one), and search still finds settings inside tabs.
import { describe, expect, it } from "vitest";
import { t } from "@/lib/i18n";
import type { AppSettingsSection } from "@/state/store";
import { SETTINGS_GROUPS, canonicalSection, groupOfSection, tabMatches, tabOfSection } from "./settings-map";

// Every id AppSettingsSection has ever had, including those deep links use
// (toggleAppSettings with section: "addons", "connections", "organization" …).
const LEGACY: AppSettingsSection[] = [
  "general", "setup", "accounts", "desktopWorkspaces", "organization", "appearance", "experimental",
  "connections", "engines", "addons", "assistants", "companion", "remote", "computer", "usage",
  "people", "activity", "backups", "workspaces", "engineTiers", "repos", "personalBot",
];

function matchingTabs(query: string) {
  return SETTINGS_GROUPS.flatMap((group) =>
    group.tabs.filter((tab) => tabMatches(group, tab, query, t)).map((tab) => tab.id));
}

describe("Settings map", () => {
  it("has 8 top-level items, Marketplace near the top and Experimental last", () => {
    const ids = SETTINGS_GROUPS.map((group) => group.id);
    expect(ids).toHaveLength(8);
    expect(ids.indexOf("marketplace")).toBeLessThanOrEqual(1);
    expect(ids.at(-1)).toBe("experimental");
  });

  it("gives every tab one home", () => {
    const tabs = SETTINGS_GROUPS.flatMap((group) => group.tabs.map((tab) => tab.id));
    expect(new Set(tabs).size).toBe(tabs.length);
  });

  it("keeps every old section id as a tab or an alias", () => {
    for (const id of LEGACY) expect(tabOfSection(id), id).toBeDefined();
    expect(canonicalSection("remote")).toBe("companion");
  });

  it("puts the merged sections where the new map says", () => {
    expect(groupOfSection("setup").id).toBe("general");
    expect(groupOfSection("appearance").id).toBe("general");
    expect(groupOfSection("addons").id).toBe("marketplace");
    expect(groupOfSection("mcpServers").id).toBe("marketplace");
    expect(groupOfSection("connections").id).toBe("ai");
    expect(groupOfSection("accounts").id).toBe("ai");
    expect(groupOfSection("assistants").id).toBe("ai");
    expect(groupOfSection("remote").id).toBe("devices");
    expect(groupOfSection("computer").id).toBe("devices");
    expect(groupOfSection("repos").id).toBe("projects");
    expect(groupOfSection("desktopWorkspaces").id).toBe("projects");
    expect(groupOfSection("organization").id).toBe("admin");
    expect(groupOfSection("personalBot").id).toBe("personalBot");
    expect(groupOfSection("dictation").id).toBe("general");
    expect(groupOfSection("voice").id).toBe("general");
  });

  it("finds settings that live inside tabs", () => {
    expect(matchingTabs("skin")).toContain("appearance");
    expect(matchingTabs("hipaa")).toContain("dictation");
    expect(matchingTabs("elevenlabs")).toContain("voice");
    expect(matchingTabs("voice")).toContain("voice");
    expect(matchingTabs("quiet hours")).toContain("botDefaults");
    expect(matchingTabs("rerun")).toContain("setup");
    expect(matchingTabs("connected apps")).toContain("mcpServers");
    expect(matchingTabs("composio")).toEqual([]);
    expect(matchingTabs("supabase")).toContain("marketplace");
    expect(matchingTabs("tailscale")).toContain("companion");
    expect(matchingTabs("gmail")).toContain("accounts");
    expect(matchingTabs("failover")).toContain("engineTiers");
  });

  it("matches a group's name for each of its tabs", () => {
    expect(matchingTabs("marketplace")).toEqual(expect.arrayContaining(["marketplace", "mcpServers", "addons"]));
  });
});
