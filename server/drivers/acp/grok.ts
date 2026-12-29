// Grok Build harness support — the official `grok` CLI over ACP stdio
// (`grok … agent stdio`), on the grok.com subscription login
// (~/.grok/auth.json), NOT the xAI API key (that driver is drivers/grok.ts).
// The generic protocol runtime lives in acp/core.ts; this file is only the
// per-harness quirks. Verified against grok 1.0.0.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { ModelCatalog, ProviderErrorCode } from "../../contracts.ts";
import { classifyEngineFailure } from "../../engine-failure.ts";
import { execCli } from "../../procs.ts";
import { decodeInjectId, hostApiKey, localHost, mergeLocalInject } from "../local-inject.ts";
import { grokAccount, withAccountIdentity } from "../account-identity.ts";
import { createAcpDriver, type AcpSupport } from "./core.ts";

/** Offline fallback only: the live list comes from `grok models`
 * (fetchGrokModels). grok 1.0.62 offers grok-4.7 alone; grok-4.6 and
 * grok-4.5 are retired and session/set_model answers "unknown model id". */
export const STATIC_GROK_MODELS: ModelCatalog = {
  default: "grok-4.7",
  options: [
    { id: "grok-4.7", label: "Grok 4.7", contextWindow: 500_000 },
  ],
};

const GROK_MODELS_TIMEOUT_MS = 10_000;

/** Parse `grok models` (1.0.62):
 *
 *     Default model: grok-4.7
 *
 *     Available models:
 *       * grok-4.7 (default)
 *
 * Null when the text has no model lines, so a banner or an error page never
 * becomes an empty catalog. */
export function decodeGrokModelText(text: string): ModelCatalog | null {
  // signed out, grok 1.0.62 prints a built-in list that still names the
  // retired grok-4.6 / grok-4.5: not what the account can run
  if (/\bnot authenticated\b/i.test(text)) return null;
  const options: ModelCatalog["options"] = [];
  let listed: string | null = null;
  let stated: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^default model:\s*(\S+)/i.exec(line);
    if (header) { stated = header[1]!; continue; }
    const item = /^[*-]\s+(\S+)(.*)$/.exec(line);
    if (!item || !SLUG.test(item[1]!)) continue;
    const id = item[1]!;
    if (options.some((o) => o.id === id)) continue;
    const known = STATIC_GROK_MODELS.options.find((o) => o.id === id);
    options.push({ id, label: known?.label ?? id, ...(known?.contextWindow ? { contextWindow: known.contextWindow } : {}) });
    if (/\(default\)/i.test(item[2] ?? "")) listed = id;
  }
  if (!options.length) return null;
  const preferred = listed ?? stated;
  return { default: preferred && options.some((o) => o.id === preferred) ? preferred : options[0]!.id, options };
}

/** The ids the installed CLI will accept today, from the same binary the
 * turn spawns. Static list when the CLI cannot answer (not installed, not
 * signed in, a version without `models`). */
export function fetchGrokModels(
  cli: string,
  env: Record<string, string | undefined>,
  run: typeof execCli = execCli,
): Promise<ModelCatalog> {
  return new Promise((resolve) => {
    run(cli, ["models"], { timeout: GROK_MODELS_TIMEOUT_MS, env: env as NodeJS.ProcessEnv }, (err, stdout) => {
      resolve((err ? null : decodeGrokModelText(String(stdout ?? ""))) ?? STATIC_GROK_MODELS);
    });
  });
}

const SLUG = /^[a-z0-9][a-z0-9._-]*$/i;

function grokHome(env: Record<string, string | undefined>): string {
  if (env.GROK_HOME) return env.GROK_HOME;
  return join(env.HOME || env.USERPROFILE || homedir(), ".grok");
}

function unquote(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\"/g, '"');
  }
  return value;
}

/** Local slugs from ~/.grok/config.toml, on top of the cloud models in
 *  `base` (the live `grok models` answer, or the static list).
 *  `grok -m <slug>` already accepts these; the picker just didn't list them. */
export function readGrokModelCatalog(
  env: Record<string, string | undefined> = process.env,
  base: ModelCatalog = STATIC_GROK_MODELS,
): ModelCatalog {
  const path = join(grokHome(env), "config.toml");
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return base;
  }

  const options = base.options.map((o) => ({ ...o }));
  const seen = new Set(options.map((o) => o.id));
  let configuredDefault: string | null = null;
  let current: { slug: string; name?: string } | null = null;
  let inModels = false;

  const flush = () => {
    if (!current || !SLUG.test(current.slug) || seen.has(current.slug)) {
      current = null;
      return;
    }
    seen.add(current.slug);
    options.push({ id: current.slug, label: current.name || current.slug, custom: true });
    current = null;
  };

  for (const line of text.split(/\r?\n/)) {
    const stripped = line.trim();
    if (stripped === "[models]") {
      flush();
      inModels = true;
      continue;
    }
    if (stripped.startsWith("[model.") && stripped.endsWith("]")) {
      flush();
      inModels = false;
      let inner = stripped.slice("[model.".length, -1);
      if (inner.startsWith('"') && inner.endsWith('"')) inner = inner.slice(1, -1);
      current = { slug: inner };
      continue;
    }
    if (stripped.startsWith("[")) {
      flush();
      inModels = false;
      continue;
    }
    if (!stripped || stripped.startsWith("#") || !stripped.includes("=")) continue;
    const eq = stripped.indexOf("=");
    const key = stripped.slice(0, eq).trim();
    const value = unquote(stripped.slice(eq + 1));
    if (current && key === "name" && value) current.name = value;
    if (!current && inModels && key === "default") configuredDefault = value;
  }
  flush();

  return {
    default: configuredDefault && seen.has(configuredDefault) ? configuredDefault : base.default,
    options,
  };
}

/** Grok's own refusals, as structured codes. Its subscription's allowance
 * running out arrives as a JSON-RPC error worded as a rate limit ("Rate
 * limited: API error (status 429 Too Many Requests): subscription:
 * free-usage-exhausted: ...", 2026-10-02): it is a usage limit, so the turn
 * carries `failure: "usage_limited"` and moves to the next engine. A short
 * rate limit is not tagged. */
export function classifyGrokError(error: unknown): ProviderErrorCode | undefined {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const data = error && typeof error === "object" ? (error as { data?: unknown }).data : undefined;
  const text = `${message} ${typeof data === "string" ? data : data ? JSON.stringify(data) : ""}`;
  return classifyEngineFailure(text)?.kind === "usage_limited" ? "quota_or_region_restriction" : undefined;
}

function suggestGrokSlug(host: string, model: string, taken: Set<string>): string {
  let base = `${host}-${model}`.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  if (!base || !/^[a-z]/.test(base)) base = `m-${base || "model"}`;
  let slug = base;
  let n = 2;
  while (taken.has(slug)) {
    slug = `${base}-${n}`;
    n += 1;
  }
  return slug;
}

function quoteToml(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Write a [model.slug] block so `grok -m` can reach the injected host. */
export function ensureGrokInjectSlug(
  modelId: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const inject = decodeInjectId(modelId);
  if (!inject) return modelId;
  const host = localHost(inject.host);
  if (!host) return modelId;

  const path = join(grokHome(env), "config.toml");
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    text = "";
  }

  const taken = new Set<string>(STATIC_GROK_MODELS.options.map((option) => option.id));
  let current: { slug: string; model?: string; baseUrl?: string } | null = null;
  const flush = () => {
    if (!current) return;
    taken.add(current.slug);
    if (current.model === inject.model && current.baseUrl === host.baseUrl) {
      found = current.slug;
    }
    current = null;
  };
  let found: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const stripped = line.trim();
    if (stripped.startsWith("[model.") && stripped.endsWith("]")) {
      flush();
      let inner = stripped.slice("[model.".length, -1);
      if (inner.startsWith('"') && inner.endsWith('"')) inner = inner.slice(1, -1);
      current = { slug: inner };
      continue;
    }
    if (stripped.startsWith("[")) {
      flush();
      continue;
    }
    if (!current || !stripped.includes("=")) continue;
    const eq = stripped.indexOf("=");
    const key = stripped.slice(0, eq).trim();
    const value = unquote(stripped.slice(eq + 1));
    if (key === "model") current.model = value;
    if (key === "base_url") current.baseUrl = value;
  }
  flush();
  if (found) return found;

  const slug = suggestGrokSlug(inject.host, inject.model, taken);
  const heading = /[^a-z0-9_-]/i.test(slug) ? `[model."${slug}"]` : `[model.${slug}]`;
  const block = [
    heading,
    `model = ${quoteToml(inject.model)}`,
    `base_url = ${quoteToml(host.baseUrl)}`,
    `name = ${quoteToml(`${inject.model} (${host.label})`)}`,
    `api_backend = "chat_completions"`,
    `api_key = ${quoteToml(hostApiKey(host, env))}`,
    "",
  ].join("\n");
  const next = text && !text.endsWith("\n") ? `${text}\n\n${block}` : `${text}${text ? "\n" : ""}${block}`;
  writeFileSync(path, next);
  return slug;
}

/** Grok 1.0.25 consumes native image blocks but advertises image:false.
 * Verified with the real CLI and a loopback model: scripts/verify-grok-images.ts.
 * Keep unknown/older runtimes on the normal capability negotiation path. */
export function grokAcceptsUnadvertisedImages(init: unknown): boolean {
  const meta = (init as { _meta?: { grokShell?: unknown; agentVersion?: unknown } } | null)?._meta;
  if (meta?.grokShell !== true || typeof meta.agentVersion !== "string") return false;
  const version = /^1\.0\.(\d+)$/.exec(meta.agentVersion);
  return Boolean(version && Number(version[1]) >= 25);
}

const support: AcpSupport = {
  driverKind: "grokAgent",
  displayName: "Grok",
  images: true,
  acceptsUnadvertisedImages: grokAcceptsUnadvertisedImages,
  models: STATIC_GROK_MODELS,
  // The CLI's own list first, so a retired slug never reaches the picker;
  // config.toml slugs and local hosts on top.
  resolveModels: async (env, config) =>
    mergeLocalInject(readGrokModelCatalog(env, await fetchGrokModels(config.cli || "grok", env)), env),
  // Grok's accepted levels vary by model and the CLI validates lazily — a
  // rejected level only logs and falls back. Offer the intersection shared
  // by every model in this driver's picker (older slugs rejected xhigh).
  effortLevels: ["low", "medium", "high"],
  defaultCli: "grok",
  nativeSource: "grok.acp",
  loginNote: "Grok CLI is not signed in — run `grok login` in a terminal",

  // Windows has x.ai's own PowerShell installer (grok.exe in ~/.grok/bin).
  install: {
    vendorScript: {
      darwin: { url: "https://x.ai/cli/install.sh", shell: "bash" },
      linux: { url: "https://x.ai/cli/install.sh", shell: "bash" },
      win32: { url: "https://x.ai/cli/install.ps1", shell: "powershell" },
    },
    command: {
      darwin: "curl -fsSL https://x.ai/cli/install.sh | bash",
      linux: "curl -fsSL https://x.ai/cli/install.sh | bash",
      win32: "irm https://x.ai/cli/install.ps1 | iex",
    },
    docsUrl: "https://x.ai/cli",
    signInCommand: "grok login",
  },

  // Write the [model.slug] block with the instance HOME/GROK_HOME, then pass
  // the slug on argv. spawnArgs must not call ensureGrokInjectSlug itself —
  // that helper defaults to process.env and would miss the instance override.
  resolveTurnModel: (model, env) => (model ? ensureGrokInjectSlug(model, env) : model),

  // --permission-mode is a global grok flag. -m and --reasoning-effort are
  // agent flags: Grok (1.0.6 through 1.0.62) only applies them when they sit AFTER `agent`
  // and BEFORE `stdio` (`grok agent -m slug stdio`). Putting -m first is
  // accepted as a TUI option and then ignored, so ACP session/new keeps
  // [models].default (currently grok-4.7) and oMLX never sees a request.
  // Auto selects Grok's native classifier; if its feature gate is disabled,
  // residual requests still ask. Never replace it with bypassPermissions.
  // Verified: grok 1.0.3 --help and xai-org/grok-build@37949780,
  // crates/codegen/xai-grok-pager-bin/src/main.rs:1259-1273.
  spawnArgs: (config, turn) => [
    "--permission-mode",
    config.fullAuto
      ? "bypassPermissions"
      : turn.approvalMode === "auto" ? "auto" : turn.approvalMode === "edits" ? "acceptEdits" : "default",
    "agent",
    ...(turn.model ? ["-m", turn.model] : []),
    // long form on purpose: `--effort` is documented as an alias, and an
    // alias is the part a CLI is free to rename
    ...(turn.effort ? ["--reasoning-effort", turn.effort] : []),
    "stdio",
  ],

  // -m on argv is necessary but not sufficient: session/new still starts on
  // [models].default. Pin the slug over the wire, same as Hermes/Droid. An
  // "unknown model id" answer is the core's cue to fall back (acp/core.ts).
  async configureSession({ request, sessionId, turn }) {
    if (!turn.model) return;
    try {
      await request("session/set_model", { sessionId, modelId: turn.model });
    } catch (e) {
      throw new Error(
        `Grok rejected model "${turn.model}" via session/set_model: ${(e as Error).message}. ` +
          `\`grok models\` lists what this CLI offers; a local slug must exist in ~/.grok/config.toml.`,
      );
    }
  },

  // The CLI owns its own grok.com login; a leaked API key silently flips
  // billing from the subscription to pay-as-you-go.
  transformEnv: (env) => {
    delete env.XAI_API_KEY;
  },

  // Bind the grok.com subscription login. No API-key fallback by design —
  // an unauthenticated CLI is a user action, not something to paper over.
  pickAuthMethod: (methods) => (methods.some((m) => m.id === "cached_token") ? "cached_token" : null),
  authFailure: "fail",
  classifyError: classifyGrokError,
  isAuthenticated: (env) => existsSync(env.GROK_HOME ? join(env.GROK_HOME, "auth.json") : join(homedir(), ".grok", "auth.json")),

  // `--append-system-prompt`/`--rules` are accepted by the CLI but do NOT
  // reach the agent-stdio system prompt (verified against 1.0.0), so the
  // persona is prepended codex-style.
  buildPromptText: (turn) => (turn.system ? `${turn.system}\n\n${turn.text}` : turn.text),
};

export const GrokAgentDriver = withAccountIdentity(createAcpDriver(support), grokAccount);
