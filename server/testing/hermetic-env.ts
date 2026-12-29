// Tests must never see the developer's real credentials. A server test once
// read PERPLEXITY_API_KEY straight from the developer's shell (cli-setup.ts
// falls back to process.env[apiKeyEnv]) and an assertion diff printed the real
// key into the test log. Two layers keep that from happening again:
//
//   1. sanitizeTestEnv() strips every credential-shaped variable, by name and
//      by value, before any test module loads (server/testing/setup.ts), and
//      the guarded runner (scripts/testing/secret-guard.ts) strips them again
//      before vitest itself starts, so child processes inherit nothing either.
//   2. findSecrets() recognises credential shapes in output; the guarded
//      runner redacts them from the log and fails the run.
//
// Plain functions over plain data, no imports: the guarded runner loads this
// file with node's type stripping before vitest exists.

/** Variable names that carry credentials or point at a real credential store. */
const SECRET_NAME =
  /(API_?KEY|ACCESS_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|PRIVATE_?KEY|(^|_)AUTH($|_)|_PAT$|^PAT_|COOKIE|SESSION_KEY|WEBHOOK|DSN$)/i;

/** Credential stores and agent sockets: present only on a developer machine,
 *  and each one hands a test the person's real identity. */
const CREDENTIAL_STORES = [
  "SSH_AUTH_SOCK",
  "GPG_AGENT_INFO",
  "GNUPGHOME",
  "AWS_PROFILE",
  "AWS_CONFIG_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "CLOUDSDK_CONFIG",
  "AZURE_CONFIG_DIR",
  "KUBECONFIG",
  "DOCKER_CONFIG",
  "NETRC",
  "NPM_CONFIG_USERCONFIG",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
  "GROK_HOME",
  "GEMINI_CLI_HOME",
  "OP_SESSION",
  "OP_SERVICE_ACCOUNT_TOKEN",
];

/** Non-secret variables whose names happen to match SECRET_NAME. */
const KEEP = new Set(["GIT_TERMINAL_PROMPT", "GIT_ASKPASS_DISABLED", "SSH_ASKPASS_REQUIRE"]);

/** Known credential shapes. Each requires a realistic length so test
 *  fixtures such as "pplx-a" or "sk-test" stay legal in output. */
export const SECRET_PATTERNS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: "Perplexity API key", pattern: /pplx-[A-Za-z0-9]{32,}/g },
  { name: "Anthropic API key", pattern: /sk-ant-(?:api|admin|oat)\d{2}-[A-Za-z0-9_-]{40,}/g },
  { name: "OpenAI API key", pattern: /sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,}/g },
  { name: "OpenAI legacy key", pattern: /\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\b/g },
  { name: "OpenRouter key", pattern: /sk-or-v1-[a-f0-9]{48,}/g },
  { name: "xAI API key", pattern: /\bxai-[A-Za-z0-9]{60,}/g },
  { name: "Groq API key", pattern: /\bgsk_[A-Za-z0-9]{48,}/g },
  { name: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: "GitHub token", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/g },
  { name: "GitHub fine-grained token", pattern: /\bgithub_pat_[A-Za-z0-9_]{60,}/g },
  { name: "Slack token", pattern: /\bxox[abposr]-[0-9]{6,}-[A-Za-z0-9-]{20,}/g },
  { name: "AWS access key id", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "Hugging Face token", pattern: /\bhf_[A-Za-z0-9]{34,}\b/g },
  { name: "Stripe live key", pattern: /\b(?:sk|rk)_live_[A-Za-z0-9]{24,}/g },
  { name: "private key block", pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g },
];

function isSecretName(name: string): boolean {
  if (KEEP.has(name)) return false;
  return SECRET_NAME.test(name) || CREDENTIAL_STORES.includes(name.toUpperCase());
}

function looksLikeSecret(value: string): boolean {
  return SECRET_PATTERNS.some(({ pattern }) => new RegExp(pattern.source, pattern.flags.replace("g", "")).test(value));
}

/** The real credential values in `env`: what a leak would print verbatim. */
export function secretValues(env: NodeJS.ProcessEnv): string[] {
  const values = new Set<string>();
  for (const [name, value] of Object.entries(env)) {
    if (!value || value.length < 12) continue;
    // Paths, URLs and sockets (SSH_AUTH_SOCK, *_TOKEN_REQUEST_URL) are not
    // the credential itself, and are legitimately printed.
    if (/^(?:[/~]|[A-Za-z]:[\\/]|https?:\/\/)/.test(value)) continue;
    if (isSecretName(name) || looksLikeSecret(value)) values.add(value);
  }
  return [...values];
}

/** Remove every credential-shaped variable from `env` in place; returns the
 *  names removed (never the values). */
export function sanitizeTestEnv(env: NodeJS.ProcessEnv): string[] {
  const removed: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (isSecretName(name) || (value && looksLikeSecret(value))) {
      delete env[name];
      removed.push(name);
    }
  }
  return removed;
}

export interface SecretFinding {
  name: string;
  /** A fixed-length hint that identifies the finding without revealing it. */
  hint: string;
}

/** Find credentials in `text`: known shapes plus any of `known` verbatim. */
export function findSecrets(text: string, known: readonly string[] = []): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const { name, pattern } of SECRET_PATTERNS) {
    for (const match of text.matchAll(pattern)) findings.push({ name, hint: hint(match[0]) });
  }
  for (const value of known) {
    if (text.includes(value)) findings.push({ name: "value of a credential variable", hint: `(${value.length} chars)` });
  }
  return findings;
}

/** Replace every finding in `text` with a fixed marker. */
export function redactSecrets(text: string, known: readonly string[] = []): string {
  let out = text;
  for (const value of known) out = out.split(value).join("[REDACTED]");
  for (const { pattern } of SECRET_PATTERNS) out = out.replace(pattern, "[REDACTED]");
  return out;
}

function hint(secret: string): string {
  return `${secret.slice(0, 4)}…(${secret.length} chars)`;
}
