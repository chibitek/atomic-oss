// Hermes Agent — Nous Research's `hermes acp` CLI. Custom-only: Hermes is
// a BYOK/local harness. ACP ignores `hermes -m` (cmd_acp does not forward
// it), and setting OPENAI_API_KEY makes provider:auto resolve to OpenRouter
// without an OpenRouter key — that is the "HTTP 401: Missing Authentication
// header" failure. Inject writes providers.<host> and session/set_model
// `custom:<host>:<model>` instead.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

import type { ModelCatalog } from "../../contracts.ts";
import { resolveCli } from "../../procs.ts";
import { planOptions } from "../../spawn-command.ts";
import { decodeInjectId, hostApiKey, INJECT_SEP, localHost, mergeLocalInject } from "../local-inject.ts"; import { withoutUnderSizedLocalModels } from "../hermes-context-floor.ts";
import { createAcpDriver, type AcpSupport } from "./core.ts";
import { hermesOnlyHosts } from "./hermes-hosts.ts";
import { lockHermesMemory } from "./hermes-memory-lock.ts";

const EMPTY: ModelCatalog = { default: "", options: [] };

export const HERMES_OPENMAUS_SCREENSHOT_COMPAT = "HERMES_OPENMAUS_SCREENSHOT_COMPAT";
export const HERMES_OPENMAUS_SCREENSHOT_COMPAT_MODEL = "HERMES_OPENMAUS_SCREENSHOT_COMPAT_MODEL";

/** Bind screenshot pseudo-call compatibility to one exact injected model. */
export function bindHermesScreenshotCompat(
  env: Record<string, string | undefined>,
  modelId: string | null | undefined,
): void {
  delete env[HERMES_OPENMAUS_SCREENSHOT_COMPAT];
  delete env[HERMES_OPENMAUS_SCREENSHOT_COMPAT_MODEL];
  const inject = decodeInjectId(modelId);
  if (!inject) return;
  env[HERMES_OPENMAUS_SCREENSHOT_COMPAT] = "1";
  env[HERMES_OPENMAUS_SCREENSHOT_COMPAT_MODEL] = inject.model;
}

function hermesHome(env: Record<string, string | undefined>): string {
  return env.HERMES_HOME || join(env.HOME || env.USERPROFILE || homedir(), ".hermes");
}

function quoteYaml(value: string): string {
  if (/^[\w./:+-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

function upsertHermesProvider(text: string, hostId: string, baseUrl: string, apiKey: string): string {
  const block = [`  ${hostId}:`, `    base_url: ${quoteYaml(baseUrl)}`, `    api_key: ${quoteYaml(apiKey)}`, ""].join(
    "\n",
  );
  if (/^providers:\s*$/m.test(text)) {
    const replaced = replaceHermesHostBlock(text, hostId, block);
    if (replaced !== null) return replaced;
    return text.replace(/^providers:\s*$/m, `providers:\n${block.trimEnd()}`);
  }
  const prefix = text && !text.endsWith("\n") ? `${text}\n` : text;
  return `${prefix}\nproviders:\n${block}`;
}

/** Replace `  hostId:` through the next sibling 2-space key or a top-level key. */
function replaceHermesHostBlock(text: string, hostId: string, block: string): string | null {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line === `  ${hostId}:`);
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end]!;
    if (/^  \S/.test(line) || /^\S/.test(line)) break;
    end++;
  }
  while (end > start + 1 && lines[end - 1] === "") end--;
  return [...lines.slice(0, start), ...block.replace(/\n$/, "").split("\n"), ...lines.slice(end)].join("\n");
}

/** Register an OpenAI-compatible host so ACP can `session/set_model custom:host:model`. */
export function ensureHermesInjectProvider(
  modelId: string,
  env: Record<string, string | undefined> = process.env,
  /** Where the engine keeps its config.yaml, when not Hermes' own home
   * (Atomic Engine, built on Hermes, keeps ~/.atomic). */
  home: string = hermesHome(env),
): string {
  const inject = decodeInjectId(modelId);
  if (!inject) return modelId;
  const host = localHost(inject.host);
  if (!host) return modelId;

  const dir = home;
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "config.yaml");
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    text = "";
  }
  const next = upsertHermesProvider(text, inject.host, host.baseUrl, hostApiKey(host, env));
  if (next !== text) writeFileSync(path, next);
  return hermesAcpModelId(modelId) ?? modelId;
}

/** ACP session/set_model id. Hermes parse_model_input treats `custom:name:model`. */
export function hermesAcpModelId(modelId: string | null | undefined): string | null {
  const inject = decodeInjectId(modelId);
  if (inject) return `custom:${inject.host}:${inject.model}`;
  // Hermes' own ACP ids are `<provider>:<model>` (`openrouter:qwen/qwen3.8-max`).
  // They are not inject ids and must be forwarded untouched; returning null here
  // is what limited the picker to locally injected hosts.
  const native = typeof modelId === "string" ? modelId.trim() : "";
  if (native && !native.includes(INJECT_SEP) && /^[a-z0-9_-]+:[\w./:-]+$/i.test(native)) return native;
  return null;
}

/** The id used when Hermes should run on the provider its own config names.
 *
 * Deliberately not an inject id: `hermesAcpModelId` returns null for it, so
 * `configureSession` sends no `session/set_model` and Hermes falls through to
 * the model in its own `config.yaml`. `spawnArgs` passes no `-m` either (ACP
 * ignores it), so nothing overrides that choice.
 */
export const HERMES_CONFIG_MODEL_ID = "hermes-default";

function nonEmptyDotenvValue(text: string, name: string): string | null {
  const match = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=[ \\t]*([^\\r\\n]*)$`, "m").exec(text);
  if (!match) return null;
  const raw = match[1].trim();
  if (!raw || raw.startsWith("#")) return null;
  const quote = raw[0];
  if (quote === '"' || quote === "'") {
    const closing = raw.indexOf(quote, 1);
    if (closing < 0) return null;
    const trailing = raw.slice(closing + 1).trim();
    if (trailing && !trailing.startsWith("#")) return null;
    return raw.slice(1, closing).trim() || null;
  }
  return raw.replace(/[ \t]+#.*$/, "").trim() || null;
}

const HERMES_HOSTED_PROVIDER_KEYS = [
  "OPENROUTER_API_KEY",
  "GLM_API_KEY",
  "ZAI_API_KEY",
  "Z_AI_API_KEY",
] as const;

const HERMES_LOCAL_CONFIG_PROVIDERS = new Set(["custom", "lmstudio", "ollama", "vllm", "llamacpp"]);

function yamlString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Read the model/provider forms accepted by Hermes' `_normalize_root_model_keys`:
 * a scalar `model`, or a mapping whose id is `default`, `model`, or `name`.
 * Those id fields may themselves be `{ provider, model/default }` mappings.
 * An explicit outer provider wins, except `auto`, where the nested provider is
 * the more specific routing choice. Root-level `provider` is Hermes' legacy
 * fallback. YAML parsing also handles quotes and trailing comments correctly.
 */
function hermesConfigDefault(text: string): { model: string; provider: string } | null {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const config = raw as Record<string, unknown>;
  const rootProvider = yamlString(config.provider);
  if (typeof config.model === "string") {
    const model = config.model.trim();
    return model ? { model, provider: rootProvider } : null;
  }
  if (!config.model || typeof config.model !== "object" || Array.isArray(config.model)) return null;

  const modelConfig = config.model as Record<string, unknown>;
  const outerProvider = yamlString(modelConfig.provider) || rootProvider;
  for (const key of ["default", "model", "name"] as const) {
    const candidate = modelConfig[key];
    const scalar = yamlString(candidate);
    if (scalar) return { model: scalar, provider: outerProvider };
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const nested = candidate as Record<string, unknown>;
    const nestedModel = yamlString(nested.model) || yamlString(nested.default);
    if (!nestedModel) continue;
    const nestedProvider = yamlString(nested.provider);
    const provider = !outerProvider || outerProvider === "auto" ? nestedProvider || outerProvider : outerProvider;
    return { model: nestedModel, provider };
  }
  return null;
}

/** Detect whether Hermes has a hosted provider configured.
 *
 * Hermes supports multiple auth methods:
 * - OpenRouter API key in `~/.hermes/.env` (OPENROUTER_API_KEY)
 * - Nous Portal OAuth (tokens stored in `~/.hermes/` — the default for
 *   `hermes setup` / `hermes login`)
 * - Z.AI / GLM keys in `~/.hermes/.env`
 *
 * Previously only OPENROUTER_API_KEY was checked, so a Nous Portal user
 * — logged in via OAuth, no OpenRouter key — saw "No local models found"
 * despite Hermes being installed, authenticated, and serving 100+ models.
 *
 * Read-only on purpose. `ensureHermesInjectProvider` writes `config.yaml`,
 * and doing that from a catalog probe would rewrite the user's real Hermes
 * config as a side effect of opening a menu.
 *
 * Returns null when no hosted provider is configured, which leaves the
 * catalog exactly as it was for local-only setups.
 */
export function hermesConfiguredModel(
  env: Record<string, string | undefined> = process.env,
): { id: string; label: string; custom: true; provider?: string } | null {
  const dir = hermesHome(env);
  let secrets = "";
  try {
    secrets = readFileSync(join(dir, ".env"), "utf8");
  } catch {
    /* .env may not exist — check OAuth below */
  }

  const hasHostedProviderKey = HERMES_HOSTED_PROVIDER_KEYS.some((name) => nonEmptyDotenvValue(secrets, name));

  // `hermes login` / `hermes setup` records the selected default in
  // config.yaml while the OAuth token lives in Hermes' auth store. An explicit
  // local/custom provider must not trigger the hosted catalog probe.
  let configuredDefault: { model: string; provider: string } | null = null;
  try {
    configuredDefault = hermesConfigDefault(readFileSync(join(dir, "config.yaml"), "utf8"));
  } catch {
    /* config may not exist or may be unreadable */
  }

  const configuredProvider = configuredDefault?.provider.toLowerCase() ?? "";
  // The model/provider selected in config.yaml is the user's explicit routing
  // choice. A stale hosted key must not override an explicitly local setup.
  const configIsLocal =
    HERMES_LOCAL_CONFIG_PROVIDERS.has(configuredProvider) || configuredProvider.startsWith("custom:");
  if (configuredDefault && configIsLocal) return null;

  const configIsHosted = configuredDefault !== null;
  if (!hasHostedProviderKey && !configIsHosted) return null;

  const model = configuredDefault?.model ?? "";
  // `custom: true` is not cosmetic. ModelPicker renders a custom-only agent's
  // *custom* pane exclusively, and that pane lists only options carrying this
  // flag; anything without it lands in the "official" bucket the pane never
  // shows. Omitting it puts the option in the API response while leaving the
  // picker saying "No local models found" — present, but unselectable.
  return {
    id: HERMES_CONFIG_MODEL_ID,
    label: model ? `${model} (Hermes config)` : "Hermes default (config)",
    custom: true as const,
    // Which company serves it ("nous" for Nous Portal): Settings shows a
    // Hermes signed in to Nous Portal as Nous Research (shared/engine-choices.ts).
    ...(configuredProvider && configuredProvider !== "auto" ? { provider: configuredProvider } : {}),
  };
}

/** The provider a Hermes ACP model id names (`nous:Hermes-4-405B` is "nous"). */
export function hermesModelProvider(modelId: string): string | undefined {
  const match = /^([a-z0-9_-]+):(?!:)/i.exec(modelId);
  const provider = match?.[1]?.toLowerCase();
  return provider && provider !== "custom" ? provider : undefined;
}

type HermesModelOption = { id: string; label: string; custom: true; provider?: string };

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

const present = (value: unknown) => typeof value === "string" && value.trim() !== "";

/** Whether an access token's recorded expiry (ISO `expires_at`, or epoch-ms
 * `expires_at_ms` on pool rows) is still ahead. No expiry recorded counts as
 * usable, as Hermes treats it. */
function notExpired(row: Record<string, unknown>, now: number): boolean {
  if (typeof row.expires_at_ms === "number") return row.expires_at_ms > now;
  if (typeof row.expires_at !== "string" || !row.expires_at.trim()) return true;
  const at = Date.parse(row.expires_at);
  return Number.isNaN(at) || at > now;
}

/** One auth-store login, judged the way Hermes' refresh-free status does
 * (`get_nous_auth_status_local`): a refresh token Hermes can still spend, or
 * an access token that has not expired. An expired access token with a
 * refresh token is still signed in: Hermes refreshes it on the next turn. A
 * guest (`auth_method: anonymous`) is not an account login. Only presence and
 * expiry are read; no token value leaves this function. */
function oauthRowSignedIn(row: Record<string, unknown>, now: number): boolean {
  if (row.auth_method === "anonymous") return false;
  if (present(row.refresh_token)) return true;
  return present(row.access_token) && notExpired(row, now);
}

/** Providers signed in through Hermes' own OAuth store (`hermes auth add
 * nous --type oauth` writes `<HERMES_HOME>/auth.json`), whichever provider
 * config.yaml makes the default. `providers.<id>` is the source of truth
 * Hermes refreshes; `credential_pool.<id>` OAuth rows count only for a
 * provider with no `providers` entry, as in Hermes' pool fallback. API-key
 * pool rows are keys, not sign-ins, and are left out. Read-only. */
export function hermesSignedInProviders(
  env: Record<string, string | undefined> = process.env,
  now: number = Date.now(),
): Set<string> {
  const store = record(readJson(join(hermesHome(env), "auth.json")));
  const out = new Set<string>();
  if (!store) return out;
  const providers = record(store.providers) ?? {};
  for (const [id, state] of Object.entries(providers)) {
    const row = record(state);
    if (row && oauthRowSignedIn(row, now)) out.add(id.toLowerCase());
  }
  for (const [id, rows] of Object.entries(record(store.credential_pool) ?? {})) {
    if (id in providers || !Array.isArray(rows)) continue;
    const signedIn = rows.some((value) => {
      const row = record(value);
      if (!row) return false;
      const oauth = String(row.auth_type ?? "").toLowerCase().startsWith("oauth") || present(row.refresh_token);
      return oauth && present(row.access_token) && oauthRowSignedIn(row, now);
    });
    if (signedIn) out.add(id.toLowerCase());
  }
  return out;
}

/** The hosts Atomic lists from Hermes' auth store and model cache. Nous is
 * the one a Subscriptions card and bot hang off (shared/subscription-bots.ts);
 * the other OAuth providers still come through the live ACP catalog. */
const HERMES_AUTH_STORE_HOSTS: readonly string[] = ["nous"];

/** Hermes' Z.ai key is on the GLM Coding Plan: its endpoint is the plan's
 * `/api/coding/paas/v4` (api.z.ai or open.bigmodel.cn), set as GLM_BASE_URL
 * or found by Hermes' own probe and cached in auth.json
 * (`providers.zai.detected_endpoint`). Z.ai allows the plan only in the tools
 * it lists, Hermes Agent among them (docs.z.ai/devpack/tool/others), so a
 * plan key reaches the plan only through Hermes. Read-only; no key leaves. */
export function hermesZaiCodingPlan(env: Record<string, string | undefined> = process.env): boolean {
  const dir = hermesHome(env);
  let secrets = "";
  try {
    secrets = readFileSync(join(dir, ".env"), "utf8");
  } catch {
    /* no .env: the key may be in the environment */
  }
  const keyed = ["GLM_API_KEY", "ZAI_API_KEY", "Z_AI_API_KEY"].some((name) => present(env[name]) || nonEmptyDotenvValue(secrets, name));
  if (!keyed) return false;
  const coding = (url: unknown) => typeof url === "string" && /\/api\/coding\/paas\//i.test(url);
  const override = present(env.GLM_BASE_URL) ? env.GLM_BASE_URL : nonEmptyDotenvValue(secrets, "GLM_BASE_URL");
  if (override) return coding(override);
  const detected = record(record(record(record(readJson(join(dir, "auth.json")))?.providers)?.zai)?.detected_endpoint);
  return coding(detected?.base_url);
}

/** Hermes names a Z.ai model `zai:<model>` whichever Z.ai endpoint its key
 * is on; on the GLM Coding Plan the host is `zai-coding-plan`, a flat plan
 * with its own Subscriptions card and bot (shared/subscription-bots.ts). */
export function hermesZaiPlanHosts<T extends { provider?: string }>(options: readonly T[], codingPlan: boolean): T[] {
  return codingPlan ? options.map((option) => option.provider === "zai" ? { ...option, provider: "zai-coding-plan" } : option) : [...options];
}

/** The models Hermes last cached for a provider: its catalog
 * (`cache/model_catalog.json`, Nous Portal's curated list, default first),
 * else the per-provider `/models` cache. Empty when Hermes never fetched one. */
function hermesCachedModels(home: string, provider: string): { ids: string[]; name: string } {
  const catalog = record(record(record(readJson(join(home, "cache", "model_catalog.json")))?.providers)?.[provider]);
  const name = String(record(catalog?.metadata)?.display_name ?? "").trim() || provider;
  const rows = Array.isArray(catalog?.models) ? catalog.models.map(record).filter((row) => row && present(row.id)) : [];
  if (rows.length) {
    const ordered = [...rows.filter((row) => row!.default === true), ...rows.filter((row) => row!.default !== true)];
    return { ids: ordered.map((row) => String(row!.id).trim()), name };
  }
  const cached = record(record(readJson(join(home, "provider_models_cache.json")))?.[provider])?.models;
  return { ids: Array.isArray(cached) ? cached.filter(present).map((id) => String(id).trim()) : [], name };
}

/** `<provider>:<model>` options for every auth-store host Hermes is signed in
 * to, so a Hermes whose default is another provider (Kimi, say) still shows
 * as signed in to Nous Portal and can run its models. The ids are Hermes' own
 * ACP form, forwarded untouched to `session/set_model`, which routes the turn
 * to that provider whatever config.yaml's default is. These stand in when the
 * live ACP catalog has none for the host (it can fail or time out). */
export function hermesAuthStoreModels(
  env: Record<string, string | undefined> = process.env,
  now: number = Date.now(),
): HermesModelOption[] {
  const signedIn = hermesSignedInProviders(env, now);
  const home = hermesHome(env);
  const preferred = hermesConfiguredHostModel(env);
  return HERMES_AUTH_STORE_HOSTS.filter((host) => signedIn.has(host)).flatMap((host) => {
    const { ids, name } = hermesCachedModels(home, host);
    const options = ids.map((model) => ({ id: `${host}:${model}`, label: `${name} · ${model}`, custom: true as const, provider: host }));
    const first = preferred?.provider === host ? [preferred] : [];
    return [...first, ...options.filter((option) => option.id !== preferred?.id)];
  });
}

/** config.yaml's default in Hermes' explicit `<host>:<model>` ACP form, when
 * its provider is an auth-store host (`provider: nous`, `default:
 * moonshotai/kimi-k3` is `nous:moonshotai/kimi-k3`). It runs exactly what
 * HERMES_CONFIG_MODEL_ID runs, but names its host, so a bot limited to that
 * host's models can start on it. Null otherwise. */
export function hermesConfiguredHostModel(env: Record<string, string | undefined> = process.env): HermesModelOption | null {
  const home = hermesHome(env);
  let configured: { model: string; provider: string } | null = null;
  try {
    configured = hermesConfigDefault(readFileSync(join(home, "config.yaml"), "utf8"));
  } catch {
    return null;
  }
  const host = configured?.provider.toLowerCase() ?? "";
  if (!configured?.model || !HERMES_AUTH_STORE_HOSTS.includes(host)) return null;
  const model = configured.model.replace(new RegExp(`^${host}:`, "i"), "");
  return { id: `${host}:${model}`, label: `${hermesCachedModels(home, host).name} · ${model}`, custom: true, provider: host };
}

/** Ask a short-lived `hermes acp` session what models it can actually run.
 *
 * Hermes advertises its full catalog on `session/new` — every model its
 * configured providers expose, ids shaped `openrouter:qwen/qwen3.8-max`. There
 * is no `hermes models` subcommand, so a throwaway session is the only way to
 * read it, and it is worth the spawn: without it the picker can only offer
 * locally injected hosts, which is a fraction of what the user is paying for.
 *
 * Failure is non-fatal and returns [] — a catalog probe must never be the
 * reason an agent becomes unselectable.
 */
export const HERMES_ACP_MODELS_TIMEOUT_ENV = "HERMES_ACP_MODELS_TIMEOUT_MS";
/** Overall deadline for the initialize + session/new catalog probe. A Hermes
 * install with several authenticated providers answers `initialize` in about
 * a second but needs ~6-7s for `session/new`, whose result carries the model
 * list — the old 5s cap killed the probe every time on exactly the installs
 * that have a catalog worth showing. */
export const HERMES_ACP_MODELS_DEFAULT_TIMEOUT_MS = 15_000;

function hermesAcpModelsTimeoutMs(env: Record<string, string | undefined>): number {
  const raw = env[HERMES_ACP_MODELS_TIMEOUT_ENV];
  if (raw === undefined) return HERMES_ACP_MODELS_DEFAULT_TIMEOUT_MS;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 2_147_483_647
    ? parsed
    : HERMES_ACP_MODELS_DEFAULT_TIMEOUT_MS;
}

export async function fetchHermesAcpModels(
  cli: string,
  env: Record<string, string | undefined>,
): Promise<{ id: string; label: string; custom: true; provider?: string }[]> {
  return await new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      const resolved = resolveCli(cli, ["acp"], env);
      child = spawn(resolved.command, resolved.args, { stdio: ["pipe", "pipe", "ignore"], env: env as NodeJS.ProcessEnv, ...planOptions(resolved, env as NodeJS.ProcessEnv) });
    } catch {
      return resolve([]);
    }
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let hardKillTimer: ReturnType<typeof setTimeout> | undefined;
    const done = (out: { id: string; label: string; custom: true; provider?: string }[]) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        if (child.kill()) {
          hardKillTimer = setTimeout(() => {
            try {
              child.kill("SIGKILL");
            } catch {
              /* already gone */
            }
          }, 1_000);
          hardKillTimer.unref?.();
        }
      } catch {
        /* already gone */
      }
      resolve(out);
    };
    timer = setTimeout(() => done([]), hermesAcpModelsTimeoutMs(env));
    child.once("error", () => done([]));
    child.once("close", () => {
      if (hardKillTimer) clearTimeout(hardKillTimer);
      done([]);
    });

    let buf = "";
    let id = 0;
    const send = (method: string, params: unknown) => {
      id += 1;
      try {
        if (!child.stdin?.writable) {
          done([]);
          return 0;
        }
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`, (error) => {
          if (error) done([]);
        });
      } catch {
        done([]);
        return 0;
      }
      return id;
    };
    let initId = 0;
    let sessionId = 0;
    child.stdout?.on("data", (chunk) => {
      buf += String(chunk);
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let msg: any;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg?.id === initId) {
          if (!msg.result) return done([]);
          sessionId = send("session/new", { cwd: env.HOME || env.USERPROFILE || homedir(), mcpServers: [] });
        } else if (sessionId && msg?.id === sessionId) {
          const list = Array.isArray(msg.result?.models?.availableModels)
            ? msg.result.models.availableModels
            : [];
          done(
            list
              .filter((m: any) => typeof m?.modelId === "string" && m.modelId)
              .map((m: any) => ({
                id: m.modelId as string,
                // Hermes labels these "OpenRouter · <model>"; keep its wording.
                label: (typeof m.name === "string" && m.name.trim()) || (m.modelId as string),
                custom: true as const,
                ...(hermesModelProvider(m.modelId) ? { provider: hermesModelProvider(m.modelId) } : {}),
              })),
          );
        }
      }
    });
    initId = send("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
    });
  });
}

export async function resolveHermesModels(
  env: Record<string, string | undefined>,
  config?: { cli?: string },
): Promise<ModelCatalog> {
  const catalog = await withoutUnderSizedLocalModels(await mergeLocalInject(EMPTY, env), env); // the engine refuses <64k
  const configured = hermesConfiguredModel(env);
  const hostDefault = hermesConfiguredHostModel(env);
  const signedIn = hermesAuthStoreModels(env);
  // Only probe when a hosted provider is configured or signed in; a
  // local-only install has nothing to gain from the spawn.
  const remote = configured || signedIn.length ? await fetchHermesAcpModels(config?.cli || "hermes", env) : [];
  // The live catalog wins for a host it lists; the auth store fills a host it
  // missed (or all of them, when the probe failed).
  const listed = new Set(remote.map((o) => o.provider));
  const stored = signedIn.filter((o) => !listed.has(o.provider));
  const seen = new Set<string>();
  // The config default in its explicit `nous:<model>` form leads the host's models, so a Nous Research bot
  // starts on the model picked in Hermes. Only Nous models are offered (hermes-hosts.ts).
  const listedOptions = [...(configured ? [configured] : []), ...(hostDefault ? [hostDefault] : []), ...remote, ...stored, ...catalog.options]
    .filter((o) => !seen.has(o.id) && Boolean(seen.add(o.id)));
  const options = hermesOnlyHosts(hermesZaiPlanHosts(listedOptions, hermesZaiCodingPlan(env)));
  return { default: options[0]?.id ?? "", options };
}


async function applySetting(
  request: (method: string, params: unknown, timeoutMs?: number) => Promise<any>,
  method: string,
  params: Record<string, unknown>,
  what: string,
) {
  try {
    await request(method, params);
  } catch (e) {
    throw new Error(`Hermes rejected ${what} via ${method}: ${(e as Error).message}`);
  }
}

const support: AcpSupport = {
  driverKind: "hermesAgent",
  displayName: "Hermes",
  access: "custom",
  models: EMPTY,
  resolveModels: (env: Record<string, string | undefined>, config: any) => resolveHermesModels(env, config),
  resolveTurnModel: (model, env) => {
    // Never inherit a broad or stale compatibility grant from the parent.
    // Only this OpenMaus driver binds one concrete local model; Hermes still
    // requires the exact read-only screenshot MCP tool before activation.
    bindHermesScreenshotCompat(env, model);
    if (!model) return model;
    ensureHermesInjectProvider(model, env);
    return model;
  },
  defaultCli: "hermes",
  nativeSource: "hermes.acp",
  // Hermes loads its env, resolves a provider and may retry and fall back
  // across providers inside its own process before the first token: give it
  // a longer idle window than the default (a rejected key is caught sooner,
  // from its log, by the core's stderr check).
  promptIdleMs: 300_000,
  mcpServerLimit: { count: 16, bytes: 56_000 }, // its gateway refuses a 17th, or 65536 bytes once it adds its own fields
  loginNote: "Hermes CLI is not installed",
  // No install command: setup never installs Hermes (Erick, 2026-11-08).
  // Nous Research signs in with a Nous Portal API key instead
  // (shared/provider-accounts.ts `nous`); Hermes runs only where the person
  // installed it themselves.
  spawnArgs: () => ["acp"],
  transformEnv: (env) => {
    // A leftover OPENAI_API_KEY makes Hermes auto-resolve to OpenRouter and send
    // no Authorization header; the named custom provider + set_model is the route.
    for (const key of ["OPENAI_API_KEY", "OPENROUTER_API_KEY"]) delete env[key];
    lockHermesMemory(env, hermesHome(env));
  },
  // Full is Hermes' own YOLO switch. `hermes acp` takes no --yolo flag, but
  // tools/approval.py reads HERMES_YOLO_MODE when it is first imported, in
  // every entry point, and then skips its dangerous-command prompts (its
  // hardline blocks stay). Every other level removes it, so a leftover shell
  // export cannot silently run an Ask bot unprompted. The value is part of
  // the child's spawn contract, so changing the level respawns Hermes.
  applyTurnEnv: (env, { fullAuto }) => {
    if (fullAuto) env.HERMES_YOLO_MODE = "1";
    else delete env.HERMES_YOLO_MODE;
  },
  pickAuthMethod: () => null,
  authFailure: "continue",
  isAuthenticated: () => true,
  async configureSession({ request, sessionId, turn }) {
    // Decode only — resolveTurnModel already wrote the named provider using
    // the instance HOME. Calling ensure* again here would hit process.env
    // and rewrite the user's real ~/.hermes/config.yaml.
    const native = hermesAcpModelId(turn.model);
    if (!native) return;
    await applySetting(request, "session/set_model", { sessionId, modelId: native }, `model "${native}"`);
  },
  buildPromptText: (turn) => (turn.system ? `${turn.system}\n\n${turn.text}` : turn.text),
};

export const HermesAgentDriver = createAcpDriver(support);
