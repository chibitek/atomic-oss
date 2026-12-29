import { hermesOnlyHosts } from "./hermes-hosts.ts";
import { mkdtempSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { hermesServesHost, isNousPortal } from "../../../shared/engine-choices.ts";
import { removeTempDir } from "../../testing/cleanup.ts";
import {
  HERMES_ACP_MODELS_TIMEOUT_ENV,
  HERMES_ACP_MODELS_DEFAULT_TIMEOUT_MS,
  HERMES_CONFIG_MODEL_ID,
  HERMES_OPENMAUS_SCREENSHOT_COMPAT,
  HERMES_OPENMAUS_SCREENSHOT_COMPAT_MODEL,
  bindHermesScreenshotCompat,
  fetchHermesAcpModels,
  hermesAcpModelId,
  hermesAuthStoreModels,
  hermesConfiguredHostModel,
  hermesConfiguredModel,
  hermesModelProvider,
  hermesSignedInProviders,
  hermesZaiCodingPlan,
  hermesZaiPlanHosts,
  resolveHermesModels,
} from "./hermes.ts";

describe("Hermes OpenMaus screenshot compatibility binding", () => {
  it("binds the exact leaf model for an injected local picker model", () => {
    const env = {
      [HERMES_OPENMAUS_SCREENSHOT_COMPAT]: undefined,
      [HERMES_OPENMAUS_SCREENSHOT_COMPAT_MODEL]: undefined,
    };

    bindHermesScreenshotCompat(env, "omlx::gemma-4-31b-it-bf16");

    expect(env[HERMES_OPENMAUS_SCREENSHOT_COMPAT]).toBe("1");
    expect(env[HERMES_OPENMAUS_SCREENSHOT_COMPAT_MODEL]).toBe("gemma-4-31b-it-bf16");
  });

  it.each([undefined, "", "anthropic/claude-opus-4.6", "unknown::model"])(
    "clears inherited compatibility for an unbound model %s",
    (model) => {
      const env = {
        [HERMES_OPENMAUS_SCREENSHOT_COMPAT]: "1",
        [HERMES_OPENMAUS_SCREENSHOT_COMPAT_MODEL]: "stale/model",
      };

      bindHermesScreenshotCompat(env, model);

      expect(env[HERMES_OPENMAUS_SCREENSHOT_COMPAT]).toBeUndefined();
      expect(env[HERMES_OPENMAUS_SCREENSHOT_COMPAT_MODEL]).toBeUndefined();
    },
  );
});

describe("hermesConfiguredModel", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await removeTempDir(d);
  });

  const home = (env: string, cfg?: string) => {
    const root = mkdtempSync(join(tmpdir(), "omb-hermes-"));
    dirs.push(root);
    const h = join(root, ".hermes");
    mkdirSync(h, { recursive: true });
    writeFileSync(join(h, ".env"), env);
    if (cfg !== undefined) writeFileSync(join(h, "config.yaml"), cfg);
    return { HERMES_HOME: h };
  };

  it("offers the configured model when a hosted key is set", () => {
    const env = home("OPENROUTER_API_KEY=sk-or-v1-test\n", "model:\n  default: anthropic/claude-opus-4.6\n");
    expect(hermesConfiguredModel(env)).toEqual({
      id: HERMES_CONFIG_MODEL_ID,
      label: "anthropic/claude-opus-4.6 (Hermes config)",
      // ModelPicker shows a custom-only agent ONLY its custom-flagged options.
      custom: true,
    });
  });

  it.each(["GLM_API_KEY", "ZAI_API_KEY", "Z_AI_API_KEY"])(
    "offers Hermes for a key-only Z.AI setup using %s",
    (name) => {
      const env = home(`${name}=zai-test-key\n`);
      expect(hermesConfiguredModel(env)).toEqual({
        id: HERMES_CONFIG_MODEL_ID,
        label: "Hermes default (config)",
        custom: true,
      });
    },
  );

  it("treats a commented-out key with no config.yaml as not configured", () => {
    // The shipped .env carries `# OPENROUTER_API_KEY=`; without config.yaml
    // there's no evidence of a working provider, so it must not read as configured.
    const env = home("# OPENROUTER_API_KEY=\n");
    expect(hermesConfiguredModel(env)).toBeNull();
  });

  it("treats a commented-out key with config.yaml as configured (Nous Portal)", () => {
    // A Nous Portal user has OAuth tokens, not an OpenRouter API key.
    // config.yaml existing is sufficient evidence of a working provider.
    const env = home("# OPENROUTER_API_KEY=\n", "model:\n  default: z-ai/glm-5.2\n");
    expect(hermesConfiguredModel(env)).toEqual({
      id: HERMES_CONFIG_MODEL_ID,
      label: "z-ai/glm-5.2 (Hermes config)",
      custom: true,
    });
  });

  it.each([
    "OPENROUTER_API_KEY=\n",
    'OPENROUTER_API_KEY=""\n',
    "OPENROUTER_API_KEY='' # intentionally blank\n",
    "OPENROUTER_API_KEY=   # configured later\n",
  ])("does not treat a blank key with no config.yaml as configured: %j", (line) => {
    expect(hermesConfiguredModel(home(line))).toBeNull();
  });

  it("returns null when there is no .env and no config.yaml, leaving local-only setups unchanged", () => {
    const root = mkdtempSync(join(tmpdir(), "omb-hermes-bare-"));
    dirs.push(root);
    mkdirSync(join(root, ".hermes"), { recursive: true });
    expect(hermesConfiguredModel({ HERMES_HOME: join(root, ".hermes") })).toBeNull();
  });

  it("offers the configured model when only config.yaml exists (Nous Portal OAuth)", () => {
    // A Nous Portal user logs in via OAuth — no API key in .env, but
    // config.yaml exists with a default model. This is the most common
    // setup for `hermes setup` / `hermes login` users.
    const root = mkdtempSync(join(tmpdir(), "omb-hermes-nous-"));
    dirs.push(root);
    const h = join(root, ".hermes");
    mkdirSync(h, { recursive: true });
    writeFileSync(join(h, "config.yaml"), "model:\n  default: z-ai/glm-5.2\n");
    expect(hermesConfiguredModel({ HERMES_HOME: h })).toEqual({
      id: HERMES_CONFIG_MODEL_ID,
      label: "z-ai/glm-5.2 (Hermes config)",
      custom: true,
    });
  });

  it("does not treat an inject-only config.yaml as hosted configuration", () => {
    const env = home("", "providers:\n  ollama:\n    base_url: http://127.0.0.1:11434/v1\n");
    expect(hermesConfiguredModel(env)).toBeNull();
  });

  it.each(["custom", "ollama", "vllm", "llamacpp", "lmstudio"])(
    "does not probe a model explicitly routed through the local %s provider",
    (provider) => {
      const env = home("", `model:\n  default: llama3.2 # local model\n  provider: ${provider}\n`);
      expect(hermesConfiguredModel(env)).toBeNull();
    },
  );

  it("keeps an explicit local provider even when a hosted key is also present", () => {
    const env = home(
      "OPENROUTER_API_KEY=stale-hosted-key\n",
      "model:\n  default: llama3.2\n  provider: ollama\n",
    );
    expect(hermesConfiguredModel(env)).toBeNull();
  });

  it("keeps a named custom provider even when a hosted key is also present", () => {
    const env = home(
      "OPENROUTER_API_KEY=stale-hosted-key\n",
      "model:\n  default: local-model\n  provider: custom:local\n",
    );
    expect(hermesConfiguredModel(env)).toBeNull();
  });

  it.each([
    ["scalar", "model: z-ai/glm-5.2 # selected by setup\n", "z-ai/glm-5.2"],
    ["default", "model:\n  default: z-ai/glm-5.2 # selected by setup\n", "z-ai/glm-5.2"],
    ["model alias", "model:\n  model: z-ai/glm-5.2\n", "z-ai/glm-5.2"],
    ["name alias", "model:\n  name: z-ai/glm-5.2\n", "z-ai/glm-5.2"],
    [
      "nested default",
      "model:\n  provider: auto\n  default:\n    provider: nous\n    model: z-ai/glm-5.2\n",
      "z-ai/glm-5.2",
    ],
    ["legacy root provider", "provider: nous\nmodel:\n  default: z-ai/glm-5.2\n", "z-ai/glm-5.2"],
  ])("supports Hermes' %s configuration schema", (_schema, cfg, expectedModel) => {
    const env = home("", cfg);
    expect(hermesConfiguredModel(env)).toEqual({
      id: HERMES_CONFIG_MODEL_ID,
      label: `${expectedModel} (Hermes config)`,
      custom: true,
      // A config that names Nous Portal says so, so Settings can call it Nous Research.
      ...(cfg.includes("provider: nous") ? { provider: "nous" } : {}),
    });
  });

  it("names the provider of every ACP model id", () => {
    expect(hermesModelProvider("nous:Hermes-4-405B")).toBe("nous");
    expect(hermesModelProvider("openrouter:qwen/qwen3.8-max")).toBe("openrouter");
    expect(hermesModelProvider("custom:ollama:llama4")).toBeUndefined();
    expect(hermesModelProvider("ollama::llama4")).toBeUndefined();
    expect(hermesModelProvider("hermes-default")).toBeUndefined();
  });

  it("still offers the model when config.yaml is unreadable, with a generic label", () => {
    const env = home("OPENROUTER_API_KEY=sk-or-v1-test\n");
    mkdirSync(join(env.HERMES_HOME, "config.yaml"));
    expect(hermesConfiguredModel(env)).toEqual({
      id: HERMES_CONFIG_MODEL_ID,
      label: "Hermes default (config)",
      custom: true,
    });
  });

  it("does not map to an ACP model id, so no session/set_model is sent for it", () => {
    // This is what makes Hermes fall through to its own configured provider.
    expect(hermesAcpModelId(HERMES_CONFIG_MODEL_ID)).toBeNull();
  });
});

describe("hermesAcpModelId", () => {
  it("forwards Hermes' own provider-scoped ids untouched", () => {
    // These are what `session/new` advertises. Returning null for them is what
    // confined the picker to locally injected hosts.
    expect(hermesAcpModelId("openrouter:qwen/qwen3.8-max")).toBe("openrouter:qwen/qwen3.8-max");
    expect(hermesAcpModelId("openrouter:deepseek/deepseek-v4-flash")).toBe(
      "openrouter:deepseek/deepseek-v4-flash",
    );
  });

  it("still maps local inject ids to Hermes' custom:<host>:<model> form", () => {
    expect(hermesAcpModelId("ollama::llama3")).toBe("custom:ollama:llama3");
  });

  it("returns null for the config sentinel, so Hermes keeps its own default", () => {
    expect(hermesAcpModelId(HERMES_CONFIG_MODEL_ID)).toBeNull();
  });

  it("returns null for a bare word that names no provider", () => {
    expect(hermesAcpModelId("gpt-5")).toBeNull();
});
});

describe("fetchHermesAcpModels probe deadline", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await removeTempDir(d);
  });

  // Minimal ACP CLI: answers initialize at once, then session/new after
  // FAKE_SESSION_DELAY_MS with a two-model catalog. Plain JS in a .ts file so
  // the node shebang runs it on every supported runtime.
  const FAKE_CLI_SOURCE = `#!/usr/bin/env node
let buf = "";
const delay = Number(process.env.FAKE_SESSION_DELAY_MS || "0");
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
process.stdin.on("data", (chunk) => {
  buf += String(chunk);
  let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.method === "initialize") {
      reply(msg.id, { protocolVersion: 1 });
    } else if (msg.method === "session/new") {
      setTimeout(() => reply(msg.id, {
        models: { availableModels: [
          { modelId: "openrouter:qwen/qwen3.8-max", name: "OpenRouter · Qwen 3.8 Max" },
          { modelId: "openrouter:beta", name: "  " },
          { modelId: "", name: "dropped" },
        ] },
      }), delay);
    }
  }
});
`;

  const CATALOG = [
    { id: "openrouter:qwen/qwen3.8-max", label: "OpenRouter · Qwen 3.8 Max", custom: true, provider: "openrouter" },
    { id: "openrouter:beta", label: "openrouter:beta", custom: true, provider: "openrouter" },
  ];

  function fakeCli(env: Record<string, string>, source = FAKE_CLI_SOURCE, name = "fake-hermes.ts"): { cli: string; env: Record<string, string> } {
    const home = mkdtempSync(join(tmpdir(), "omb-hermes-probe-"));
    dirs.push(home);
    const cli = join(home, name);
    writeFileSync(cli, source, { mode: 0o755 });
    // The spawn gets exactly this env, so PATH has to survive for the
    // script's /usr/bin/env node shebang to resolve.
    return { cli, env: { PATH: process.env.PATH ?? "", ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), HOME: home, USERPROFILE: home, ...env } };
  }

  it("returns the advertised catalog when session/new answers inside the deadline", async () => {
    const { cli, env } = fakeCli({ FAKE_SESSION_DELAY_MS: "150", [HERMES_ACP_MODELS_TIMEOUT_ENV]: "2000" });
    await expect(fetchHermesAcpModels(cli, env)).resolves.toEqual(CATALOG);
  });

  it("finds the catalog CLI on the supplied PATH, including a Windows npm shim", async () => {
    const { cli, env } = fakeCli({ [HERMES_ACP_MODELS_TIMEOUT_ENV]: "2000" });
    const root = dirname(cli);
    const command = "omb-hermes-probe";
    if (process.platform === "win32") {
      writeFileSync(join(root, "probe.js"), FAKE_CLI_SOURCE);
      writeFileSync(join(root, `${command}.cmd`), '@echo off\nnode "%~dp0\\probe.js" %*\n');
    } else {
      writeFileSync(join(root, command), FAKE_CLI_SOURCE, { mode: 0o755 });
    }
    await expect(fetchHermesAcpModels(command, {
      ...env,
      PATH: [root, dirname(process.execPath)].join(delimiter),
      PATHEXT: ".CMD;.EXE",
    })).resolves.toEqual(CATALOG);
  });

  it("returns [] when session/new outlives the deadline, without waiting for it", async () => {
    const { cli, env } = fakeCli({ FAKE_SESSION_DELAY_MS: "2000", [HERMES_ACP_MODELS_TIMEOUT_ENV]: "150" });
    const started = Date.now();
    await expect(fetchHermesAcpModels(cli, env)).resolves.toEqual([]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(125);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it.each(["not-a-number", "0", "-1", "0.5", "Infinity", "2147483648"])("ignores invalid timeout %s and falls back to the 15s default", async (timeout) => {
    expect(HERMES_ACP_MODELS_DEFAULT_TIMEOUT_MS).toBe(15_000);
    const { cli, env } = fakeCli({ FAKE_SESSION_DELAY_MS: "150", [HERMES_ACP_MODELS_TIMEOUT_ENV]: timeout });
    // Resolving at all before any realistic default proves the override was
    // rejected; a 0/NaN deadline would have returned [] immediately.
    await expect(fetchHermesAcpModels(cli, env)).resolves.toEqual(CATALOG);
  });

  // Answers initialize, closes its stdin, and stays alive. The probe sends
  // initialize and then session/new, so the second write lands on a pipe
  // whose read end is gone while the socket is still writable.
  //
  // The child staying alive is the whole point. A child that *exits* makes
  // Node destroy the parent's stdin socket, so `send`'s existing
  // `!child.stdin?.writable` guard skips the write and no error is raised.
  // Measured: with the child exited, `writable` is false and the write is
  // never attempted; with the child alive and fd 0 closed, the write
  // reports EPIPE to its callback AND emits 'error' on the socket.
  const CLOSES_STDIN_AND_LIVES = `#!/usr/bin/env node
import { closeSync } from "node:fs";
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += String(chunk);
  let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.method === "initialize") {
      closeSync(0);
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
      // Outlive the probe's deadline: exiting would destroy the socket and
      // hide the very write this reproduces.
      setTimeout(() => process.exit(0), 5_000);
    }
  }
});
`;

  it("resolves [] instead of crashing when the CLI closes its stdin mid-handshake", async () => {
    const { cli, env } = fakeCli({ [HERMES_ACP_MODELS_TIMEOUT_ENV]: "2000" }, CLOSES_STDIN_AND_LIVES, "fake-hermes.mjs");
    // An unhandled 'error' on a stream is an uncaught exception, and this one
    // took the whole server down at startup on a machine with Hermes
    // installed. The probe is meant to give up on an unusable CLI, not to end
    // the process.
    await expect(fetchHermesAcpModels(cli, env)).resolves.toEqual([]);
    // Settling first is not enough: an EPIPE emitted a tick later is still
    // an uncaught exception. Stay in the test until it would have fired.
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
});

describe("Hermes auth-store sign-ins (hermes auth add nous)", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await removeTempDir(d);
  });

  const NOW = Date.parse("2026-10-23T18:00:00Z");
  const LATER = "2026-10-23T21:00:00+00:00";
  const EARLIER = "2026-10-23T12:00:00+00:00";
  // Placeholder strings: only their presence is ever read.
  const nous = (extra: Record<string, unknown> = {}) => ({
    client_id: "hermes-cli", portal_base_url: "https://portal.example", scope: "inference:invoke",
    access_token: "test-access", refresh_token: "test-refresh", expires_at: LATER, ...extra,
  });
  const CATALOG = { providers: { nous: { metadata: { display_name: "Nous Portal" },
    models: [{ id: "anthropic/claude-opus-5.5" }, { id: "z-ai/glm-5.2", default: true }] } } };

  /** A Hermes home whose default is Kimi, as on the reporting Mac. */
  const home = (auth?: unknown, catalog: unknown = CATALOG) => {
    const root = mkdtempSync(join(tmpdir(), "omb-hermes-auth-"));
    dirs.push(root);
    const h = join(root, ".hermes");
    mkdirSync(join(h, "cache"), { recursive: true });
    writeFileSync(join(h, "config.yaml"), "model:\n  default: kimi-k3\n  provider: kimi-coding\n");
    if (auth !== undefined) writeFileSync(join(h, "auth.json"), typeof auth === "string" ? auth : JSON.stringify(auth));
    writeFileSync(join(h, "cache", "model_catalog.json"), JSON.stringify(catalog));
    return { HERMES_HOME: h };
  };

  it("detects a Nous login when config.yaml's default is another provider", () => {
    const env = home({ version: 1, providers: { nous: nous() }, active_provider: "nous" });
    expect(hermesConfiguredModel(env)?.provider).toBe("kimi-coding");
    expect([...hermesSignedInProviders(env, NOW)]).toEqual(["nous"]);
    const options = hermesAuthStoreModels(env, NOW);
    // Hermes' catalog default first, each in Hermes' own `<provider>:<model>` ACP form.
    expect(options).toEqual([
      { id: "nous:z-ai/glm-5.2", label: "Nous Portal · z-ai/glm-5.2", custom: true, provider: "nous" },
      { id: "nous:anthropic/claude-opus-5.5", label: "Nous Portal · anthropic/claude-opus-5.5", custom: true, provider: "nous" },
    ]);
    // What Settings > Subscriptions reads to show the Nous Research card signed in.
    expect(isNousPortal("hermesAgent", options)).toBe(true);
    // Forwarded untouched to session/set_model, which routes the turn to Nous.
    expect(hermesAcpModelId(options[0]!.id)).toBe("nous:z-ai/glm-5.2");
  });

  it("never returns or labels a token value", () => {
    const env = home({ providers: { nous: nous() } });
    const text = JSON.stringify([...hermesSignedInProviders(env, NOW), ...hermesAuthStoreModels(env, NOW)]);
    expect(text).not.toContain("test-access");
    expect(text).not.toContain("test-refresh");
  });

  it("is signed out with no auth.json", () => {
    const env = home();
    expect(hermesSignedInProviders(env, NOW).size).toBe(0);
    expect(hermesAuthStoreModels(env, NOW)).toEqual([]);
  });

  it.each(["", "{not json", "[]", "null", JSON.stringify({ providers: "nous" }), JSON.stringify({ providers: { nous: "yes" } })])(
    "treats a malformed auth.json as signed out: %j",
    (text) => {
      expect(hermesAuthStoreModels(home(text), NOW)).toEqual([]);
    },
  );

  it("keeps an expired access token signed in while a refresh token remains", () => {
    const env = home({ providers: { nous: nous({ expires_at: EARLIER }) } });
    expect(hermesSignedInProviders(env, NOW).has("nous")).toBe(true);
  });

  it("is signed out when the access token expired and nothing can refresh it", () => {
    const env = home({ providers: { nous: nous({ expires_at: EARLIER, refresh_token: undefined }) } });
    expect(hermesSignedInProviders(env, NOW).has("nous")).toBe(false);
  });

  it("is signed in on an unexpired access token alone", () => {
    const env = home({ providers: { nous: nous({ refresh_token: undefined }) } });
    expect(hermesSignedInProviders(env, NOW).has("nous")).toBe(true);
  });

  it("does not count a guest (anonymous) Nous session or an absent login", () => {
    expect(hermesSignedInProviders(home({ providers: { nous: nous({ auth_method: "anonymous" }) } }), NOW).size).toBe(0);
    expect(hermesSignedInProviders(home({ providers: { nous: {} } }), NOW).size).toBe(0);
    expect(hermesSignedInProviders(home({ providers: {}, credential_pool: {} }), NOW).size).toBe(0);
  });

  it("generalises to the other OAuth providers and the credential pool, never to API keys", () => {
    const env = home({
      providers: { nous: nous(), "openai-codex": { access_token: "a", refresh_token: "r" }, "xai-oauth": { access_token: "a", expires_at: EARLIER } },
      credential_pool: {
        "minimax-oauth": [{ auth_type: "oauth", access_token: "a", refresh_token: "r", expires_at_ms: NOW - 1 }],
        openrouter: [{ auth_type: "api_key", base_url: "https://openrouter.ai/api/v1" }],
        // A provider with a `providers` entry is judged by that entry alone.
        "xai-oauth": [{ auth_type: "oauth", access_token: "a", refresh_token: "r" }],
      },
    });
    expect([...hermesSignedInProviders(env, NOW)].sort()).toEqual(["minimax-oauth", "nous", "openai-codex"]);
    // Only Nous gets models from the auth store; the rest come from the live catalog.
    expect(new Set(hermesAuthStoreModels(env, NOW).map((option) => option.provider))).toEqual(new Set(["nous"]));
  });

  it("falls back to Hermes' per-provider /models cache when the catalog has no Nous entry", () => {
    const env = home({ providers: { nous: nous() } }, { providers: {} });
    writeFileSync(join(env.HERMES_HOME, "provider_models_cache.json"), JSON.stringify({ nous: { at: 1, models: ["xiaomi/mimo-v2.6-pro"] } }));
    expect(hermesAuthStoreModels(env, NOW).map((option) => option.id)).toEqual(["nous:xiaomi/mimo-v2.6-pro"]);
  });

  it("honours HERMES_HOME and never writes to it", () => {
    const env = home({ providers: { nous: nous() } });
    const before = readdirSync(env.HERMES_HOME).sort();
    hermesAuthStoreModels(env, NOW);
    expect(readdirSync(env.HERMES_HOME).sort()).toEqual(before);
  });

  it("leads the Nous models with the Hermes default when that default runs through Nous", async () => {
    const env = home({ providers: { nous: nous({ expires_at: "2999-01-01T00:00:00Z" }) } });
    writeFileSync(join(env.HERMES_HOME, "config.yaml"), "model:\n  default: moonshotai/kimi-k3\n  provider: nous\n");
    expect(hermesConfiguredHostModel(env)).toEqual(
      { id: "nous:moonshotai/kimi-k3", label: "Nous Portal · moonshotai/kimi-k3", custom: true, provider: "nous" });
    const catalog = await resolveHermesModels({ ...env, PATH: "" }, { cli: join(env.HERMES_HOME, "missing-hermes") });
    expect(catalog.options.map((option) => option.id)).toEqual(
      [HERMES_CONFIG_MODEL_ID, "nous:moonshotai/kimi-k3", "nous:z-ai/glm-5.2", "nous:anthropic/claude-opus-5.5"]);
    // Forwarded untouched: the same model the config sentinel runs, named by its host.
    expect(hermesAcpModelId("nous:moonshotai/kimi-k3")).toBe("nous:moonshotai/kimi-k3");
  });

  it("names no host default when config.yaml's default is another provider", () => {
    expect(hermesConfiguredHostModel(home({ providers: { nous: nous() } }))).toBeNull();
  });

  it("lists the auth-store Nous models when the live catalog probe returns none", async () => {
    const env = home({ providers: { nous: nous({ expires_at: "2999-01-01T00:00:00Z" }) } });
    // A probe CLI that cannot start: the live catalog comes back empty, as it
    // does when Hermes' gateway is unreachable.
    const catalog = await resolveHermesModels({ ...env, PATH: "" }, { cli: join(env.HERMES_HOME, "missing-hermes") });
    // The config default names no provider here, so it is not offered: Hermes runs Nous models only.
    expect(catalog.options.map((option) => option.id)).toEqual(["nous:z-ai/glm-5.2", "nous:anthropic/claude-opus-5.5"]);
    expect(isNousPortal("hermesAgent", catalog.options)).toBe(true);
  });
});

describe("Hermes carries the Nous Research subscription only", () => {
  it("drops every other provider Hermes is signed in to", () => {
    // Erick, 2026-11-22: OpenAI Codex, OpenCode, OpenRouter, DeepInfra and a local Ollama run on Atomic's own engines.
    const ids = ["nous:moonshotai/kimi-k3", "openai-codex:gpt-6-astra", "opencode-go:glm-5.3", "openrouter:openai/gpt-6-sol",
      "deepinfra:anthropic/claude-opus-5", "custom:local-(localhost:11434):qwen3:8b", "huggingface:deepseek-ai/DeepSeek-R1-0528"];
    expect(hermesOnlyHosts(ids.map((id) => ({ id }))).map((option) => option.id)).toEqual(["nous:moonshotai/kimi-k3"]);
  });

  it("keeps the Hermes default only when it runs through Nous", () => {
    expect(hermesOnlyHosts([{ id: HERMES_CONFIG_MODEL_ID, provider: "nous" }, { id: HERMES_CONFIG_MODEL_ID, provider: "openai-codex" }]))
      .toEqual([{ id: HERMES_CONFIG_MODEL_ID, provider: "nous" }]);
  });
});

describe("Hermes on the Z.ai GLM Coding Plan", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await removeTempDir(d);
  });

  const home = (env: string, auth?: unknown) => {
    const h = mkdtempSync(join(tmpdir(), "omb-hermes-zai-"));
    dirs.push(h);
    writeFileSync(join(h, ".env"), env);
    if (auth !== undefined) writeFileSync(join(h, "auth.json"), JSON.stringify(auth));
    return { HERMES_HOME: h };
  };
  const detected = (base_url: string) => ({ providers: { zai: { detected_endpoint: { base_url, endpoint_id: "x", key_hash: "abc" } } } });

  it("is the plan when Hermes' own probe found the coding endpoint for its Z.ai key", () => {
    expect(hermesZaiCodingPlan(home("GLM_API_KEY=k\n", detected("https://api.z.ai/api/coding/paas/v4")))).toBe(true);
    expect(hermesZaiCodingPlan(home("ZAI_API_KEY=k\n", detected("https://open.bigmodel.cn/api/coding/paas/v4")))).toBe(true);
  });

  it("is not the plan on the pay-per-use endpoint, with no key, or when GLM_BASE_URL points elsewhere", () => {
    expect(hermesZaiCodingPlan(home("GLM_API_KEY=k\n", detected("https://api.z.ai/api/paas/v4")))).toBe(false);
    expect(hermesZaiCodingPlan(home("# GLM_API_KEY=k\n", detected("https://api.z.ai/api/coding/paas/v4")))).toBe(false);
    expect(hermesZaiCodingPlan(home("GLM_API_KEY=k\nGLM_BASE_URL=https://api.z.ai/api/paas/v4\n", detected("https://api.z.ai/api/coding/paas/v4")))).toBe(false);
    expect(hermesZaiCodingPlan(home("GLM_API_KEY=k\nGLM_BASE_URL=https://api.z.ai/api/coding/paas/v4\n"))).toBe(true);
  });

  it("names the plan's models' host zai-coding-plan and leaves every other host alone", () => {
    const options = [{ id: "zai:glm-5.3", provider: "zai" }, { id: "nous:x/y", provider: "nous" }];
    expect(hermesZaiPlanHosts(options, true)).toEqual([{ id: "zai:glm-5.3", provider: "zai-coding-plan" }, { id: "nous:x/y", provider: "nous" }]);
    expect(hermesZaiPlanHosts(options, false)).toEqual(options);
    expect(hermesServesHost("hermesAgent", hermesZaiPlanHosts(options, true), "zai-coding-plan")).toBe(true);
    expect(hermesServesHost("hermesAgent", options, "zai-coding-plan")).toBe(false);
  });
});
