// The environment handed to a process the harness does not own: a bot's own
// MCP server, a runtime CLI behind a bridge, the in-app terminal.
//
// A denylist on purpose. People's MCP servers rely on their shell environment
// (GITHUB_TOKEN, AWS_PROFILE, proxies, PATH, HOME), so an allowlist would
// break them. What must not ride along in `...process.env` is what belongs to
// the harness: its own tokens and token files, and the provider keys it was
// given for its engines.
//
// Standalone (no config.ts import) because mcp-gate.ts and the bridges run as
// their own small processes. child-env.test.ts keeps the lists below in step
// with the credential lists in config.ts.

const HARNESS_PREFIX = /^(OMB|ATOMIC|OPENMAUSBOT)_/;
const SECRET_WORD = /TOKEN|SECRET|KEY|CAPABILIT|AUTH|PASSWORD|CREDENTIAL|LICENSE|BEARER/;

/** Harness variables that hold or point at secrets without saying so in their name. */
const HARNESS_INTERNAL_EXACT = new Set([
  "OMB_ANTHROPIC_API_URL",
  "OMB_HOSTED_MODELS",
  "OMB_BROWSER_CONNECTION",
  "OMB_USER_DATA",
]);
/** Hosting control-plane secrets, and other servers' header credentials (drivers/codex.ts). */
const HARNESS_INTERNAL_PREFIXES = ["OMB_CLOUD_", "OMB_MCP_HEADER_"];

/** Keys the harness holds for its own engines and features, under names a
 * third-party tool would also read. Mirrors PROVIDER_CREDENTIAL_ENV and the
 * unprefixed names of WORKSPACE_CREDENTIAL_ENV in config.ts. */
const PROVIDER_KEY_ENV = new Set([
  "ANTHROPIC_API_KEY",
  "FACTORY_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "KIMI_API_KEY",
  "MOONSHOT_API_KEY",
  "MINIMAX_API_KEY",
  "OPENAI_API_KEY",
  "OPENCODE_API_KEY",
  "XAI_API_KEY",
  "MISTRAL_API_KEY",
  "OLLAMA_API_KEY",
  "CURSOR_API_KEY",
  "CURSOR_AUTH_TOKEN",
  "META_API_KEY",
  "OPENAI_COMPAT_API_KEY",
  "OPENAI_COMPAT_URL",
  "OPENAI_COMPAT_ORGANIZATION",
  "OPENAI_COMPAT_PROJECT",
  "BOX_TOKEN",
]);

type Env = Record<string, string | undefined>;

/** Names compare case-insensitively because Windows environments do. */
export function isHarnessInternalEnv(key: string): boolean {
  const name = key.toUpperCase();
  if (HARNESS_INTERNAL_EXACT.has(name) || HARNESS_INTERNAL_PREFIXES.some((prefix) => name.startsWith(prefix))) return true;
  return HARNESS_PREFIX.test(name) && SECRET_WORD.test(name);
}

export function isProviderKeyEnv(key: string): boolean {
  return PROVIDER_KEY_ENV.has(key.toUpperCase());
}

/** A copy of `env` without the harness's own secrets. Provider keys stay: this
 * is for the person's own interactive shell on their own computer. */
export function withoutHarnessSecrets<T extends Env>(env: T): T {
  const clean = { ...env };
  for (const key of Object.keys(clean)) if (isHarnessInternalEnv(key)) delete clean[key];
  return clean;
}

/** Environment for a third-party child: `base` without harness secrets and
 * provider keys, then `extra` on top. `extra` is what the person configured
 * for that one server, so it always wins, even for a name the denylist drops. */
export function childEnv(base: Env, extra: Env = {}): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || isHarnessInternalEnv(key) || isProviderKeyEnv(key)) continue;
    clean[key] = value;
  }
  return Object.assign(clean, extra);
}

/** Names that look like a credential whatever their prefix: FOO_API_KEY,
 * BAR_SECRET, BAZ_TOKEN, and so on. */
const CREDENTIAL_NAME = /(?:^|_)(?:API_?KEY|SECRET(?:_KEY)?|ACCESS_KEY|AUTH_TOKEN|TOKEN|PASSWORD|PASSPHRASE)$/i;

/** Environment for a child that needs no credentials at all, such as Cua
 * Driver: childEnv's denylist plus every name that looks like a key or token
 * (the *_API_KEY stripping Opensky does for its helpers, app/providers.js,
 * MIT License; see NOTICE). `extra` is the driver's own settings and wins. */
export function credentialFreeEnv(base: Env, extra: Env = {}): NodeJS.ProcessEnv {
  const clean = childEnv(base);
  for (const key of Object.keys(clean)) if (CREDENTIAL_NAME.test(key)) delete clean[key];
  return Object.assign(clean, extra);
}
