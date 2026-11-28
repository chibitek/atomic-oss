// Atomic removed its connected-apps integration on 2026-10-09; apps connect
// through the vendor's own MCP server instead. Installs from older versions
// still hold its settings, per-bot switch and chat cards. They must load
// cleanly, be dropped, and leave nothing that could reach the service again.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR, ensureDirs, loadConfig, parseStoredConfig } from "./config.ts";
import * as mdb from "./message-db.ts";
import { Store, type Message } from "./store.ts";
import { SPAWNED_PROXIES } from "./proxy-paths.ts";
import * as systemPrompt from "./system-prompt.ts";
import { REMOVED_INTEGRATION_KEY, configWithoutRemovedIntegration } from "../shared/removed-integration.ts";
import type { ModelSelection } from "./contracts.ts";

const selection = (): ModelSelection => ({ instanceId: "claude", model: "claude-sonnet-5" });
const KEY = REMOVED_INTEGRATION_KEY;

/** A config.json as an older version wrote it. */
const legacyConfig = () => ({
  profile: { name: "Ada" },
  [KEY]: { apiKey: "ak_legacy_fixture", userId: "user-1", sessionId: "trs_legacy" },
  newBotDefaults: { profile: { name: "Helper", [KEY]: false, browser: true } },
});

describe("stored config from before the removal", () => {
  beforeEach(() => {
    rmSync(DATA_DIR, { recursive: true, force: true });
    mkdirSync(DATA_DIR, { recursive: true });
  });

  it("parses instead of failing whole, and keeps everything else", () => {
    const cfg = parseStoredConfig(legacyConfig());
    expect(cfg).not.toHaveProperty(KEY);
    expect(cfg.profile?.name).toBe("Ada");
    expect(cfg.newBotDefaults?.profile).toEqual({ name: "Helper", browser: true });
  });

  it("is rewritten once without the removed section, its key included", () => {
    const path = join(DATA_DIR, "config.json");
    writeFileSync(path, JSON.stringify(legacyConfig()));
    ensureDirs();
    const disk = readFileSync(path, "utf8");
    expect(disk).not.toContain(KEY);
    expect(disk).not.toContain("ak_legacy_fixture");
    expect(JSON.parse(disk)).toMatchObject({ profile: { name: "Ada" }, newBotDefaults: { profile: { name: "Helper", browser: true } } });
    const cfg = loadConfig();
    expect(cfg).not.toHaveProperty(KEY);
    expect(cfg.profile?.name).toBe("Ada");
    // a file without legacy keys is left as it is
    const before = readFileSync(path, "utf8");
    ensureDirs();
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("reports whether anything was dropped", () => {
    expect(configWithoutRemovedIntegration({ profile: { name: "Ada" } }).changed).toBe(false);
    expect(configWithoutRemovedIntegration(legacyConfig()).changed).toBe(true);
    expect(configWithoutRemovedIntegration("not an object").document).toBe("not an object");
  });
});

describe("bots and transcripts from before the removal", () => {
  beforeEach(() => {
    rmSync(DATA_DIR, { recursive: true, force: true });
  });

  it("drops the per-bot switch on load and saves the bot without it", () => {
    const store = new Store(selection);
    const bot = store.createBot({ name: "Kiwi" });
    const botsFile = join(DATA_DIR, "bots.json");
    const records = JSON.parse(readFileSync(botsFile, "utf8")) as Array<Record<string, unknown>>;
    for (const record of records) record[KEY] = record.id === bot.id;
    writeFileSync(botsFile, JSON.stringify(records));

    const reloaded = new Store(selection);
    expect(reloaded.bot(bot.id)).toBeDefined();
    expect(reloaded.bot(bot.id)).not.toHaveProperty(KEY);
    expect(readFileSync(botsFile, "utf8")).not.toContain(KEY);
  });

  it("reads an old connection card as a plain note pointing at MCP servers", () => {
    const store = new Store(selection);
    const bot = store.createBot({ name: "Kiwi" }, { seedMessages: false });
    const card = {
      id: "legacy-card",
      role: "bot",
      kind: "connector",
      at: 1,
      parentId: null,
      connector: { slug: "gmail", label: "Gmail", description: "Read mail", status: "required", resumeKey: "resume-1" },
    } as unknown as Message;
    mdb.insertMessage(bot.threadId, card);

    const [message] = new Store(selection).messagesFor(bot.threadId);
    expect(message).toMatchObject({ id: "legacy-card", kind: "text", text: mdb.RETIRED_CONNECTION_CARD_TEXT });
    expect(message).not.toHaveProperty("connector");
    expect(message.text).toContain("Settings > Marketplace > MCP servers");
  });
});

describe("nothing left to reach the removed service", () => {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));

  it("spawns no connector bridge and offers no connected-apps prompt", () => {
    expect(Object.keys(SPAWNED_PROXIES)).not.toContain("connectors");
    expect(existsSync(join(root, "server", "connector-proxy.ts"))).toBe(false);
    for (const [name, value] of Object.entries(systemPrompt)) {
      expect(name.toLowerCase()).not.toContain(KEY);
      if (typeof value === "string") expect(value.toLowerCase()).not.toContain(KEY);
    }
  });

  it("ships no code that names the service, apart from the one key readers drop", () => {
    const shipped = ["server", "shared", "src", "electron", "companion"];
    const allowed = new Set([join("shared", "removed-integration.ts"), join("electron", "removed-integration.mjs"),
      // the release note that tells people it was removed
      join("src", "lib", "release-notes.json")]);
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        const relative = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "node_modules") walk(relative);
          continue;
        }
        if (!/\.(?:ts|tsx|mjs|cjs|js|json)$/.test(entry.name) || /\.test\.|\.e2e\.|node-test/.test(entry.name)) continue;
        if (allowed.has(relative) || relative.startsWith(join("server", "testing"))) continue;
        if (readFileSync(join(root, relative), "utf8").toLowerCase().includes(KEY)) offenders.push(relative);
      }
    };
    for (const dir of shipped) walk(dir);
    expect(offenders).toEqual([]);
  });
});
