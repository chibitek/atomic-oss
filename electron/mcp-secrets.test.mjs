import { describe, expect, it } from "vitest";

import {
  MCP_SECRET_PLACEHOLDER,
  MCP_SECRET_STORE_ENV,
  MCP_SECRETS_ENV,
  decodeMcpSecretsSaveRequest,
  hydrateMcpServerSecrets,
  isSecretEntry,
  looksLikeSecretValue,
  mcpArgPlaceholder,
  mcpArgPlaceholderId,
  mcpSecretsEnvironment,
  migrateMcpServerSecrets,
  secureStdioLaunch,
  splitMcpServerSecrets,
  withMcpSecrets,
} from "./mcp-secrets.mjs";

// Shaped like real tokens, built at runtime so no scanner mistakes a fixture
// for a leaked credential.
const fake = (prefix, length = 32) => `${prefix}${"x7".repeat(length / 2)}`;
const SUPABASE = fake("sbp_", 40);
const OMI = fake("omi_");
const GITHUB = fake("ghp_", 36);
const SLACK = fake("xoxb-");
const OPENAI = fake("sk-");

describe("MCP secret detection", () => {
  it("knows credential names and leaves settings, paths and pointers alone", () => {
    expect(isSecretEntry("PERPLEXITY_API_KEY", "pplx-abc12345")).toBe(true);
    expect(isSecretEntry("GITHUB_PERSONAL_ACCESS_TOKEN", "abcdefgh12345")).toBe(true);
    expect(isSecretEntry("DB_PASSWORD", "hunter22")).toBe(true);
    expect(isSecretEntry("AUTH_HEADER", "Bearer abcdefgh12345")).toBe(true);
    expect(isSecretEntry("Authorization", "Bearer abcdefgh12345")).toBe(true);
    expect(isSecretEntry("X-API-Key", "abcdefgh12345")).toBe(true);
    expect(isSecretEntry("CHIBITEK_MCP_BRAND", "chibitek")).toBe(false);
    expect(isSecretEntry("NOTES_DIR", "/Users/me/notes")).toBe(false);
    expect(isSecretEntry("GOOGLE_APPLICATION_CREDENTIALS", "/Users/me/key.json")).toBe(false);
    expect(isSecretEntry("API_KEY_FILE", "/run/secrets/key")).toBe(false);
    expect(isSecretEntry("TOKEN_URL", "https://auth.example.test/token")).toBe(false);
    expect(isSecretEntry("OAUTH_CLIENT_ID", "client-123456")).toBe(false);
    expect(isSecretEntry("MAX_TOKENS", "4096")).toBe(false);
    expect(isSecretEntry("KEYBOARD_LAYOUT", "dvorak")).toBe(false);
    expect(isSecretEntry("PATH", "/usr/bin:/bin")).toBe(false);
  });

  it("knows token shapes under any name", () => {
    for (const token of [SUPABASE, OMI, GITHUB, SLACK, OPENAI, "Bearer abcdefghijkl"]) {
      expect(looksLikeSecretValue(token)).toBe(true);
      expect(isSecretEntry("SOMETHING", token)).toBe(true);
    }
    expect(isSecretEntry("DATABASE_URL", "postgres://user:pa55word@db.example.test/app")).toBe(true);
    expect(looksLikeSecretValue("sk-short")).toBe(false);
    expect(looksLikeSecretValue("@modelcontextprotocol/server-github")).toBe(false);
    expect(looksLikeSecretValue("https://mcp.example.test/sse")).toBe(false);
  });

  it("never treats a placeholder or a ${VAR} reference as a secret", () => {
    expect(isSecretEntry("API_KEY", MCP_SECRET_PLACEHOLDER)).toBe(false);
    expect(isSecretEntry("Authorization", "${AUTH_HEADER}")).toBe(false);
    expect(isSecretEntry("API_KEY", "")).toBe(false);
  });
});

describe("taking tokens off the command line", () => {
  it("turns an mcp-remote Authorization header into a ${AUTH_HEADER} reference", () => {
    const result = secureStdioLaunch({
      command: "npx",
      args: ["-y", "mcp-remote", "https://api.omi.test/mcp", "--header", `Authorization: Bearer ${OMI}`],
      env: {},
    });
    expect(result.args).toEqual(["-y", "mcp-remote", "https://api.omi.test/mcp", "--header", "Authorization:${AUTH_HEADER}"]);
    expect(result.env).toEqual({ AUTH_HEADER: `Bearer ${OMI}` });
    expect(result.refused).toEqual([]);
    expect(JSON.stringify(result.args)).not.toContain(OMI);
  });

  it("names other mcp-remote headers after the header and keeps plain ones", () => {
    const result = secureStdioLaunch({
      command: "npx",
      args: ["mcp-remote@0.14.3", "https://x.test/mcp", "--header", `X-Api-Key:${OPENAI}`, "--header", "X-Client: atomic"],
      env: { MCP_HEADER_X_API_KEY: "someone else's" },
    });
    expect(result.args).toEqual(["mcp-remote@0.14.3", "https://x.test/mcp", "--header", "X-Api-Key:${MCP_HEADER_X_API_KEY_2}", "--header", "X-Client: atomic"]);
    expect(result.env.MCP_HEADER_X_API_KEY_2).toBe(OPENAI);
  });

  it("moves the Supabase access token to SUPABASE_ACCESS_TOKEN", () => {
    for (const args of [
      ["-y", "@supabase/mcp-server-supabase@latest", "--read-only", "--access-token", SUPABASE],
      ["-y", "@supabase/mcp-server-supabase@latest", "--read-only", `--access-token=${SUPABASE}`],
    ]) {
      const result = secureStdioLaunch({ command: "npx", args, env: {} });
      expect(result.args).toEqual(["-y", "@supabase/mcp-server-supabase@latest", "--read-only"]);
      expect(result.env).toEqual({ SUPABASE_ACCESS_TOKEN: SUPABASE });
    }
  });

  it("passes a docker -e secret through the environment", () => {
    const result = secureStdioLaunch({
      command: "docker",
      args: ["run", "-i", "--rm", "-e", `GITHUB_PERSONAL_ACCESS_TOKEN=${GITHUB}`, "-e", "GITHUB_TOOLSETS=repos", "ghcr.io/github/github-mcp-server"],
      env: {},
    });
    expect(result.args).toEqual(["run", "-i", "--rm", "-e", "GITHUB_PERSONAL_ACCESS_TOKEN", "-e", "GITHUB_TOOLSETS=repos", "ghcr.io/github/github-mcp-server"]);
    expect(result.env).toEqual({ GITHUB_PERSONAL_ACCESS_TOKEN: GITHUB });
  });

  it("refuses an unknown token argument rather than guessing", () => {
    const result = secureStdioLaunch({ command: "npx", args: ["-y", "some-mcp", "--api-key", "abcdefgh12345"], env: {} });
    expect(result.refused).toEqual([2]);
    const positional = secureStdioLaunch({ command: "some-mcp", args: [SLACK], env: {} });
    expect(positional.refused).toEqual([0]);
  });

  it("parks an unknown token behind a numbered placeholder when asked", () => {
    const result = secureStdioLaunch({ command: "npx", args: ["-y", "some-mcp", "--token", "abcdefgh12345", "--verbose"], env: {} }, { park: true });
    expect(result.args).toEqual(["-y", "some-mcp", mcpArgPlaceholder(1), "--verbose"]);
    expect(result.parked).toEqual({ 1: "abcdefgh12345" });
    expect(mcpArgPlaceholderId(result.args[2])).toBe("1");
  });

  it("leaves ordinary command lines alone", () => {
    const server = { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/Users/me/Documents", "--token-file", "/run/token"], env: { CHIBITEK_MCP_BRAND: "chibitek" } };
    const result = secureStdioLaunch(server);
    expect(result.changed).toBe(false);
    expect(result.args).toEqual(server.args);
  });
});

describe("MCP secret migration", () => {
  const plaintext = () => ({
    profile: { name: "Ada" },
    mcpServers: {
      omi: { command: "npx", args: ["-y", "mcp-remote", "https://api.omi.test/mcp", "--header", `Authorization: Bearer ${OMI}`], env: {} },
      supabase: { command: "npx", args: ["-y", "@supabase/mcp-server-supabase@latest", "--access-token", SUPABASE], env: {} },
      perplexity: { command: "npx", args: ["-y", "server-perplexity-ask"], env: { PERPLEXITY_API_KEY: "pplx-abc12345", CHIBITEK_MCP_BRAND: "chibitek" } },
      docs: { type: "http", url: "https://docs.test/mcp", headers: { Authorization: `Bearer ${OPENAI}`, "X-Client": "atomic" } },
      odd: { command: "odd-mcp", args: ["--secret", "abcdefgh12345"], env: {} },
    },
  });

  it("moves every secret into the store and leaves placeholders", () => {
    const result = migrateMcpServerSecrets(plaintext(), { xaiApiKey: "kept" });
    expect(result.configChanged).toBe(true);
    expect(result.credentialsChanged).toBe(true);
    const text = JSON.stringify(result.config);
    for (const secret of [OMI, SUPABASE, OPENAI, "pplx-abc12345", "abcdefgh12345"]) expect(text).not.toContain(secret);
    const servers = result.config.mcpServers;
    expect(servers.omi.args.at(-1)).toBe("Authorization:${AUTH_HEADER}");
    expect(servers.omi.env).toEqual({ AUTH_HEADER: MCP_SECRET_PLACEHOLDER });
    expect(servers.supabase.args).toEqual(["-y", "@supabase/mcp-server-supabase@latest"]);
    expect(servers.supabase.env).toEqual({ SUPABASE_ACCESS_TOKEN: MCP_SECRET_PLACEHOLDER });
    expect(servers.perplexity.env).toEqual({ PERPLEXITY_API_KEY: MCP_SECRET_PLACEHOLDER, CHIBITEK_MCP_BRAND: "chibitek" });
    expect(servers.docs.headers).toEqual({ Authorization: MCP_SECRET_PLACEHOLDER, "X-Client": "atomic" });
    expect(servers.odd.args).toEqual([mcpArgPlaceholder(1)]);
    expect(result.config.profile).toEqual({ name: "Ada" });
    expect(result.credentials.xaiApiKey).toBe("kept");
    expect(result.credentials.mcpSecrets).toEqual({
      omi: { env: { AUTH_HEADER: `Bearer ${OMI}` } },
      supabase: { env: { SUPABASE_ACCESS_TOKEN: SUPABASE } },
      perplexity: { env: { PERPLEXITY_API_KEY: "pplx-abc12345" } },
      docs: { headers: { Authorization: `Bearer ${OPENAI}` } },
      odd: { args: { 1: "abcdefgh12345" } },
    });
    expect(result.moved).toBe(4);
    expect(result.parked).toBe(1);
  });

  it("is idempotent", () => {
    const first = migrateMcpServerSecrets(plaintext(), {});
    const second = migrateMcpServerSecrets(first.config, first.credentials);
    expect(second.configChanged).toBe(false);
    expect(second.credentialsChanged).toBe(false);
    expect(second.config).toBe(first.config);
    expect(second.credentials).toBe(first.credentials);
  });

  it("takes a plaintext value typed over a placeholder as the newest secret", () => {
    const first = migrateMcpServerSecrets(plaintext(), {});
    const edited = structuredClone(first.config);
    edited.mcpServers.perplexity.env.PERPLEXITY_API_KEY = "pplx-new12345";
    const second = migrateMcpServerSecrets(edited, first.credentials);
    expect(second.credentials.mcpSecrets.perplexity.env.PERPLEXITY_API_KEY).toBe("pplx-new12345");
    expect(second.config.mcpServers.perplexity.env.PERPLEXITY_API_KEY).toBe(MCP_SECRET_PLACEHOLDER);
    expect(second.credentials.mcpSecrets.odd).toEqual(first.credentials.mcpSecrets.odd);
  });

  it("does nothing without servers", () => {
    const config = { profile: { name: "Ada" } };
    const result = migrateMcpServerSecrets(config, {});
    expect(result.configChanged).toBe(false);
    expect(result.config).toBe(config);
  });
});

describe("placeholders in and out", () => {
  it("fills placeholders it has values for and leaves the rest", () => {
    const filled = hydrateMcpServerSecrets(
      { a: { command: "x", args: [], env: { KEY: MCP_SECRET_PLACEHOLDER, OTHER: MCP_SECRET_PLACEHOLDER, PLAIN: "p" } } },
      { a: { env: { KEY: "secret-1" } } },
    );
    expect(filled.a.env).toEqual({ KEY: "secret-1", OTHER: MCP_SECRET_PLACEHOLDER, PLAIN: "p" });
  });

  it("drops the secrets of a removed server and keeps a stored key secure", () => {
    const split = splitMcpServerSecrets(
      { a: { command: "x", args: [], env: { NAMED_BY_PERSON: "plain-looking" } } },
      { a: { env: { NAMED_BY_PERSON: "older" } }, gone: { env: { API_KEY: "v" } } },
    );
    expect(split.servers.a.env.NAMED_BY_PERSON).toBe(MCP_SECRET_PLACEHOLDER);
    expect(split.secrets).toEqual({ a: { env: { NAMED_BY_PERSON: "plain-looking" } } });
  });
});

describe("the desktop hand-off", () => {
  it("passes the document and the store kind to the server", () => {
    const credentials = withMcpSecrets({ other: 1 }, { a: { env: { API_KEY: "v" } } });
    expect(credentials).toEqual({ other: 1, mcpSecrets: { a: { env: { API_KEY: "v" } } } });
    expect(mcpSecretsEnvironment(credentials, "os")).toEqual({
      [MCP_SECRET_STORE_ENV]: "os",
      [MCP_SECRETS_ENV]: JSON.stringify({ a: { env: { API_KEY: "v" } } }),
    });
    expect(mcpSecretsEnvironment({}, "plaintext")).toEqual({ [MCP_SECRET_STORE_ENV]: "plaintext" });
    expect(withMcpSecrets(credentials, {})).toEqual({ other: 1 });
  });

  it("decodes only well-formed save requests", () => {
    expect(decodeMcpSecretsSaveRequest({ data: { type: "openmausbot:mcp-secrets-save", requestId: "r1", secrets: { a: { env: { K: "v", N: 3 } } } } }))
      .toEqual({ requestId: "r1", secrets: { a: { env: { K: "v" } } } });
    expect(decodeMcpSecretsSaveRequest({ type: "openmausbot:mcp-secrets-save", requestId: "bad id!", secrets: {} })).toBeNull();
    expect(decodeMcpSecretsSaveRequest({ type: "other" })).toBeNull();
  });
});

// Addigy's hosted server (https://mcp.addigy.com/mcp) takes its key as an
// `x-api-key` header. The existing store already seals it: these only prove
// that, with no change to how anything is stored.
describe("an Addigy-shaped x-api-key header", () => {
  const KEY = ["adg", "0123456789abcdef", "fedcba9876543210"].join("");

  it("is sealed out of config.json for a remote server and comes back in memory", () => {
    const servers = { addigy: { type: "http", url: "https://mcp.addigy.com/mcp", headers: { "x-api-key": KEY } } };
    const { servers: disk, secrets } = splitMcpServerSecrets(servers);
    expect(JSON.stringify(disk)).not.toContain(KEY);
    expect(disk.addigy.headers).toEqual({ "x-api-key": MCP_SECRET_PLACEHOLDER });
    expect(secrets).toEqual({ addigy: { headers: { "x-api-key": KEY } } });
    expect(hydrateMcpServerSecrets(disk, secrets).addigy.headers).toEqual({ "x-api-key": KEY });
  });

  it("moves the key off an mcp-remote bridge's command line into its env", () => {
    const result = migrateMcpServerSecrets({
      mcpServers: { addigy: { command: "npx", args: ["-y", "mcp-remote", "https://mcp.addigy.com/mcp", "--header", `x-api-key:${KEY}`], env: {} } },
    }, {});
    expect(JSON.stringify(result.config)).not.toContain(KEY);
    const entry = result.config.mcpServers.addigy;
    expect(entry.args.at(-1)).toMatch(/^x-api-key:\$\{[A-Z_]+\}$/);
    expect(Object.values(entry.env)).toEqual([MCP_SECRET_PLACEHOLDER]);
  });

  it("leaves a ${ADDIGY_API_KEY} reference alone: it is not a value", () => {
    expect(isSecretEntry("x-api-key", "${ADDIGY_API_KEY}")).toBe(false);
    expect(isSecretEntry("x-api-key", KEY)).toBe(true);
  });
});
