import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR, customMcpServers, loadConfig, saveConfig } from "./config.ts";
import { parseMcpServerMutation, parseMcpServersImport } from "./mcp-registry.ts";
import {
  MCP_SECRET_PLACEHOLDER,
  mcpLaunchBlocker,
  mcpSecretState,
  mcpServerSecretView,
  moveParkedArgToEnv,
  receiveMcpSecretsSaveResult,
  resetMcpSecretState,
  setMcpSecretSender,
  INSECURE_STORE_REFUSAL,
  addsPlaintextSecret,
  mcpSecretStorage,
  storeMcpServerSecrets,
} from "./mcp-secrets.ts";

const fake = (prefix: string, length = 32) => `${prefix}${"x7".repeat(length / 2)}`;
const OMI = fake("omi_");
const SUPABASE = fake("sbp_", 40);
const PLACEHOLDER_ARG = "<token #1 moved to secure storage, needs a quick fix>";
const configPath = join(DATA_DIR, "config.json");
const readDisk = () => JSON.parse(readFileSync(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };

function handOver(kind: "os" | "unavailable" | "insecure" | "plaintext", secrets?: object): void {
  resetMcpSecretState();
  process.env.OMB_MCP_SECRET_STORE = kind;
  if (secrets) process.env.OMB_MCP_SECRETS = JSON.stringify(secrets);
  else delete process.env.OMB_MCP_SECRETS;
}

/** A desktop that takes every save and remembers the last document. */
function desktop(answer: "ok" | "refuse" = "ok") {
  const saved: object[] = [];
  setMcpSecretSender((message) => {
    saved.push(message.secrets);
    queueMicrotask(() => receiveMcpSecretsSaveResult({
      data: { type: "openmausbot:mcp-secrets-save-result", requestId: message.requestId, ok: answer === "ok", ...(answer === "ok" ? {} : { error: "keychain said no" }) },
    }));
    return true;
  });
  return saved;
}

beforeEach(() => {
  mkdirSync(DATA_DIR, { recursive: true });
  rmSync(configPath, { force: true });
});
afterEach(() => {
  resetMcpSecretState();
  delete process.env.OMB_MCP_SECRET_STORE;
  delete process.env.OMB_MCP_SECRETS;
  rmSync(configPath, { force: true });
});

describe("the hand-over from the desktop", () => {
  it("reads the secrets once and takes them out of this process's environment", () => {
    handOver("os", { notes: { env: { NOTES_TOKEN: "t-1234567890" } } });
    expect(mcpSecretState().secrets).toEqual({ notes: { env: { NOTES_TOKEN: "t-1234567890" } } });
    expect(mcpSecretState().kind).toBe("os");
    expect(process.env.OMB_MCP_SECRETS).toBeUndefined();
    expect(process.env.OMB_MCP_SECRET_STORE).toBeUndefined();
  });

  it("is plaintext without a desktop", () => {
    handOver("plaintext");
    delete process.env.OMB_MCP_SECRET_STORE;
    expect(mcpSecretState().kind).toBe("plaintext");
  });
});

describe("config.json with the secure store", () => {
  it("fills placeholders on load and the stored value starts the server as env", () => {
    handOver("os", { notes: { env: { NOTES_TOKEN: "t-1234567890" } } });
    writeFileSync(configPath, JSON.stringify({ mcpServers: { notes: { command: "npx", args: ["-y", "notes-mcp"], env: { NOTES_TOKEN: MCP_SECRET_PLACEHOLDER, MODE: "fast" } } } }));
    const cfg = loadConfig();
    expect(customMcpServers(cfg).notes).toEqual({ command: "npx", args: ["-y", "notes-mcp"], env: { NOTES_TOKEN: "t-1234567890", MODE: "fast" } });
    expect(mcpServerSecretView("notes", cfg.mcpServers?.notes)).toEqual({ secureKeys: ["NOTES_TOKEN"] });
  });

  it("seals a new secret before config.json gets its placeholder", async () => {
    handOver("os");
    const saved = desktop();
    const next = { perplexity: { command: "npx", args: ["-y", "perplexity-ask"], env: { PERPLEXITY_API_KEY: "pplx-abc12345", CHIBITEK_MCP_BRAND: "chibitek" }, enabled: true } };
    await storeMcpServerSecrets(next);
    saveConfig({ mcpServers: next });
    expect(saved).toEqual([{ perplexity: { env: { PERPLEXITY_API_KEY: "pplx-abc12345" } } }]);
    const disk = readFileSync(configPath, "utf8");
    expect(disk).not.toContain("pplx-abc12345");
    expect(readDisk().mcpServers.perplexity!.env).toEqual({ PERPLEXITY_API_KEY: MCP_SECRET_PLACEHOLDER, CHIBITEK_MCP_BRAND: "chibitek" });
    // and the next launch reads it back
    expect(customMcpServers(loadConfig()).perplexity).toMatchObject({ env: { PERPLEXITY_API_KEY: "pplx-abc12345" } });
  });

  it("never drops a secret the store did not take", async () => {
    handOver("os");
    desktop("refuse");
    const next = { notes: { command: "npx", args: [], env: { NOTES_TOKEN: "t-1234567890" } } };
    await expect(storeMcpServerSecrets(next)).rejects.toThrow("keychain said no");
    expect(mcpSecretState().secrets).toEqual({});
    // a write that bypassed the store keeps the plaintext rather than lose it
    saveConfig({ mcpServers: next });
    expect(readDisk().mcpServers.notes!.env).toEqual({ NOTES_TOKEN: "t-1234567890" });
  });

  it("drops a removed server's secrets", async () => {
    handOver("os", { notes: { env: { NOTES_TOKEN: "t-1234567890" } } });
    const saved = desktop();
    await storeMcpServerSecrets({});
    expect(saved).toEqual([{}]);
    expect(mcpSecretState().secrets).toEqual({});
  });
});

describe("when the secure store is unavailable this launch", () => {
  it("refuses a new secret but still saves changes that hold none", async () => {
    handOver("unavailable");
    desktop();
    writeFileSync(configPath, JSON.stringify({ mcpServers: { notes: { command: "npx", args: [], env: { NOTES_TOKEN: MCP_SECRET_PLACEHOLDER } } } }));
    const cfg = loadConfig();
    // nothing to fill it with: the server reports it and does not start
    expect(customMcpServers(cfg)).toEqual({});
    expect(mcpServerSecretView("notes", cfg.mcpServers?.notes)).toEqual({ needsFix: "missing-secret" });
    await expect(storeMcpServerSecrets({ ...cfg.mcpServers, extra: { command: "x", args: [], env: { API_KEY: "abcdefgh12345" } } }))
      .rejects.toMatchObject({ status: 503 });
    const toggled = { notes: { ...(cfg.mcpServers!.notes as object), enabled: false } };
    await storeMcpServerSecrets(toggled);
    saveConfig({ mcpServers: toggled });
    expect(readDisk().mcpServers.notes!.env).toEqual({ NOTES_TOKEN: MCP_SECRET_PLACEHOLDER });
  });

  it("keeps plaintext as it was where there is no secure store at all", async () => {
    handOver("plaintext");
    const next = { notes: { command: "npx", args: [], env: { NOTES_TOKEN: "t-1234567890" } } };
    await storeMcpServerSecrets(next);
    saveConfig({ mcpServers: next });
    expect(readDisk().mcpServers.notes!.env).toEqual({ NOTES_TOKEN: "t-1234567890" });
  });
});

describe("launch-time env injection", () => {
  it("starts an older mcp-remote entry with its header token in env, not argv", () => {
    handOver("plaintext");
    const started = customMcpServers({ mcpServers: {
      omi: { command: "npx", args: ["-y", "mcp-remote", "https://api.omi.test/mcp", "--header", `Authorization: Bearer ${OMI}`] },
      supabase: { command: "npx", args: ["-y", "@supabase/mcp-server-supabase", `--access-token=${SUPABASE}`] },
    } });
    expect(started.omi).toEqual({ command: "npx", args: ["-y", "mcp-remote", "https://api.omi.test/mcp", "--header", "Authorization:${AUTH_HEADER}"], env: { AUTH_HEADER: `Bearer ${OMI}` } });
    expect(started.supabase).toEqual({ command: "npx", args: ["-y", "@supabase/mcp-server-supabase"], env: { SUPABASE_ACCESS_TOKEN: SUPABASE } });
  });

  it("does not start a server whose token is parked until the quick fix", () => {
    handOver("os", { odd: { args: { 1: "abcdefgh12345" } } });
    const entry = { command: "odd-mcp", args: ["--verbose", PLACEHOLDER_ARG], env: {} };
    expect(mcpLaunchBlocker(entry)).toBe("token-argument");
    expect(customMcpServers({ mcpServers: { odd: entry } })).toEqual({});
    expect(mcpServerSecretView("odd", entry)).toEqual({ needsFix: "token-argument", parkedArgs: ["1"] });
    const fixed = moveParkedArgToEnv("odd", entry, "1", "ODD_TOKEN");
    expect(fixed).toEqual({ ok: true, entry: { command: "odd-mcp", args: ["--verbose"], env: { ODD_TOKEN: "abcdefgh12345" } } });
    expect(mcpLaunchBlocker(fixed.ok ? fixed.entry : null)).toBeNull();
  });
});

describe("saving from Settings and imports", () => {
  it("converts known token arguments on save", () => {
    const parsed = parseMcpServerMutation("omi", { command: "npx", args: ["-y", "mcp-remote", "https://api.omi.test/mcp", "--header", `Authorization: Bearer ${OMI}`] });
    expect(parsed.ok && parsed.server).toMatchObject({
      args: ["-y", "mcp-remote", "https://api.omi.test/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      env: { AUTH_HEADER: `Bearer ${OMI}` },
    });
  });

  it("refuses a raw token it cannot move, from the form or a pasted block", () => {
    const form = parseMcpServerMutation("odd", { command: "odd-mcp", args: ["--api-key", "abcdefgh12345"] });
    expect(form).toEqual({ ok: false, error: expect.stringContaining("Argument 1 looks like a token") });
    const pasted = parseMcpServersImport(JSON.stringify({ mcpServers: { odd: { command: "odd-mcp", args: [OMI] } } }));
    expect(pasted.ok).toBe(false);
  });

  it("keeps an entry with a parked placeholder editable", () => {
    const parsed = parseMcpServerMutation("odd", { command: "odd-mcp", args: [PLACEHOLDER_ARG] });
    expect(parsed.ok).toBe(true);
  });
});

describe("a desktop with no real secure store (Linux basic_text)", () => {
  const existing = { notes: { command: "notes-mcp", args: [], env: { NOTES_TOKEN: OMI, LOG_LEVEL: "info" } } };

  it("reports the insecure store so Settings can say so", () => {
    handOver("insecure");
    expect(mcpSecretStorage()).toBe("insecure");
  });

  it("refuses a new secret instead of writing it to config.json", async () => {
    handOver("insecure");
    const saved = desktop();
    const next = { ...existing, supabase: { command: "supabase-mcp", args: [], env: { SUPABASE_ACCESS_TOKEN: SUPABASE } } };
    await expect(storeMcpServerSecrets(next, {}, existing)).rejects.toThrow(INSECURE_STORE_REFUSAL);
    await expect(storeMcpServerSecrets(next, {}, existing)).rejects.toMatchObject({ status: 409 });
    expect(saved).toEqual([]);
  });

  it("refuses an edited secret on an existing server", async () => {
    handOver("insecure");
    const edited = { notes: { ...existing.notes, env: { ...existing.notes.env, NOTES_TOKEN: fake("omi_", 40) } } };
    await expect(storeMcpServerSecrets(edited, {}, existing)).rejects.toThrow(INSECURE_STORE_REFUSAL);
  });

  it("refuses a quick fix that would hand a token over in the clear", async () => {
    handOver("insecure");
    await expect(storeMcpServerSecrets(existing, { notes: { env: { NOTES_TOKEN: OMI } } }, existing)).rejects.toThrow(INSECURE_STORE_REFUSAL);
  });

  it("lets saves through that keep the plaintext already on disk unchanged", async () => {
    handOver("insecure");
    const saved = desktop();
    const toggled = { notes: { ...existing.notes, env: { ...existing.notes.env, LOG_LEVEL: "debug" } }, plain: { command: "plain-mcp", args: [] } };
    await expect(storeMcpServerSecrets(toggled, {}, existing)).resolves.toBeUndefined();
    await expect(storeMcpServerSecrets({}, {}, existing)).resolves.toBeUndefined();
    expect(saved).toEqual([]);
  });

  it("keeps a development or headless server (no desktop) as it was", async () => {
    handOver("plaintext");
    const next = { supabase: { command: "supabase-mcp", args: [], env: { SUPABASE_ACCESS_TOKEN: SUPABASE } } };
    await expect(storeMcpServerSecrets(next, {}, {})).resolves.toBeUndefined();
  });

  it("tells a new or changed secret apart from unchanged plaintext", () => {
    expect(addsPlaintextSecret(existing, existing)).toBe(false);
    expect(addsPlaintextSecret({}, existing)).toBe(false);
    expect(addsPlaintextSecret({ notes: { ...existing.notes, env: { LOG_LEVEL: "info" } } }, existing)).toBe(false);
    expect(addsPlaintextSecret({ notes: { ...existing.notes, headers: { Authorization: `Bearer ${SUPABASE}` } } }, existing)).toBe(true);
    expect(addsPlaintextSecret({ other: existing.notes }, existing)).toBe(true);
  });
});
