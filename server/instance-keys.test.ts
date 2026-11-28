import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { instanceConfigs, persistableInstanceConfigs, WORKSPACE_CREDENTIAL_ENV } from "./config.ts";
import { INSTANCE_KEYS_ENV, INSTANCE_KEYS_FILE, instanceKeys, loadInstanceKeys, removeInstanceKey, saveInstanceKey } from "./instance-keys.ts";

const PERPLEXITY = { url: "https://api.perplexity.ai", apiKeyEnv: "PERPLEXITY_API_KEY", model: "sonar-pro", provider: "" };
let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omb-instance-keys-"));
  loadInstanceKeys(dir, {});
});
afterEach(() => {
  loadInstanceKeys(mkdtempSync(join(tmpdir(), "omb-instance-keys-empty-")), {});
  rmSync(dir, { recursive: true, force: true });
});

describe("account key store", () => {
  it("keeps fallback keys in their own 0600 file and forgets them on removal", () => {
    saveInstanceKey("openai-compat-a", " key-a ", { external: false });
    const path = join(dir, INSTANCE_KEYS_FILE);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ "openai-compat-a": "key-a" });
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    removeInstanceKey("openai-compat-a");
    expect(existsSync(path)).toBe(false);
    expect(instanceKeys().size).toBe(0);
  });

  it("never copies a desktop-held key into the file, and drops an older plaintext copy", () => {
    saveInstanceKey("mistral-a", "plain", { external: false });
    saveInstanceKey("mistral-a", "sealed", { external: true });
    expect(existsSync(join(dir, INSTANCE_KEYS_FILE))).toBe(false);
    expect(instanceKeys().get("mistral-a")).toBe("sealed");
  });

  it("reads the desktop's keys once, over the file, and removes the variable", () => {
    writeFileSync(join(dir, INSTANCE_KEYS_FILE), JSON.stringify({ a: "from-file", b: "file-only", bad: 3 }));
    const env: NodeJS.ProcessEnv = { [INSTANCE_KEYS_ENV]: JSON.stringify({ a: "from-desktop" }) };
    loadInstanceKeys(dir, env);
    expect(Object.fromEntries(instanceKeys())).toEqual({ a: "from-desktop", b: "file-only" });
    expect(env[INSTANCE_KEYS_ENV]).toBeUndefined();
    expect(WORKSPACE_CREDENTIAL_ENV).toContain(INSTANCE_KEYS_ENV);
  });
});

describe("account instances", () => {
  const instances = {
    claude: { driver: "claudeAgent" },
    "openai-compat-a": { driver: "openai-compat", displayName: "Work", account: "perplexity", config: PERPLEXITY },
    "openai-compat-b": { driver: "openai-compat", displayName: "Personal", account: "perplexity", config: PERPLEXITY },
    "mistral-a": { driver: "mistral", account: "mistral" },
    mistral: { driver: "mistral" },
  };

  it("gives each account its own key, which the workspace key never overrides", () => {
    const keys = new Map([["openai-compat-a", "pplx-a"], ["openai-compat-b", "pplx-b"], ["mistral-a", "own-mistral"]]);
    const map = instanceConfigs({ instances, openaiCompat: { key: "workspace", url: "https://openrouter.ai/api/v1", model: "x", provider: "fireworks" }, mistral: { key: "workspace-mistral" } }, {}, keys);
    expect(map["openai-compat-a"].environment).toEqual({ PERPLEXITY_API_KEY: "pplx-a" });
    expect(map["openai-compat-b"].environment).toEqual({ PERPLEXITY_API_KEY: "pplx-b" });
    expect(map["openai-compat-a"].config).toEqual(PERPLEXITY);
    expect(map["mistral-a"].environment).toEqual({ MISTRAL_API_KEY: "own-mistral" });
    expect(map.mistral.environment).toEqual({ MISTRAL_API_KEY: "workspace-mistral" });
  });

  it("blanks the variable for an account without a key, so no fallback key is used", () => {
    const map = instanceConfigs({ instances, mistral: { key: "workspace-mistral" } }, {}, new Map());
    expect(map["mistral-a"].environment).toEqual({ MISTRAL_API_KEY: "" });
  });

  it("keeps the workspace Anthropic key off a separately signed-in Claude account", () => {
    const map = instanceConfigs({
      instances: {
        claude: { driver: "claudeAgent" },
        "claude-work": { driver: "claudeAgent", config: { configDir: "/tmp/omb-claude-work" } },
        "claude-added": { driver: "claudeAgent", account: "claude", config: { configDir: "/tmp/omb-claude-added" } },
      },
      anthropic: { key: "sk-ant-workspace" },
    }, {}, new Map());
    expect(map.claude.environment).toEqual({ ANTHROPIC_API_KEY: "sk-ant-workspace" });
    expect(map["claude-work"].environment).toEqual({});
    expect(map["claude-added"].environment).toEqual({});
  });

  it("never persists an injected account key into config.json's instances", () => {
    loadInstanceKeys(dir, { [INSTANCE_KEYS_ENV]: JSON.stringify({ "openai-compat-a": "pplx-secret" }) });
    const persisted = persistableInstanceConfigs({ instances });
    expect(JSON.stringify(persisted)).not.toContain("pplx-secret");
    expect(instanceConfigs({ instances }, {})["openai-compat-a"].environment).toEqual({ PERPLEXITY_API_KEY: "pplx-secret" });
  });
});
