// GitHub Copilot as an engine: a Copilot plan (Pro, Pro+, Business,
// Enterprise) used through GitHub's device-code sign-in, the way other open
// tools (LiteLLM, aider, CopilotChat.nvim, OpenCode) reach it.
//
// 1. Sign-in: POST github.com/login/device/code gives a code the person types
//    at github.com/login/device; polling github.com/login/oauth/access_token
//    then returns a GitHub token. That token is saved exactly like a pasted
//    API key (server/instance-keys.ts or the desktop's sealed store).
// 2. Each request: the GitHub token is traded at
//    api.github.com/copilot_internal/v2/token for a Copilot token that lasts
//    about 30 minutes, cached here and renewed five minutes early. That
//    answer also names the API host for the account's plan (individual,
//    business or enterprise), which speaks OpenAI chat completions.
//
// Neither token is ever logged or returned to a client by this module.
//
// GitHub has not published this API for third-party apps. The client id is
// the Copilot GitHub App's, which those tools use; it can be replaced with
// Chibitek's own registered app through ATOMIC_GITHUB_COPILOT_CLIENT_ID.
import type { ModelCatalog } from "../contracts.ts";

export const COPILOT_CLIENT_ID_ENV = "ATOMIC_GITHUB_COPILOT_CLIENT_ID";
const DEFAULT_CLIENT_ID = "Iv1.b507a08c87ecfe98";
export const COPILOT_DEFAULT_API = "https://api.githubcopilot.com";
const GITHUB = "https://github.com";
const GITHUB_API = "https://api.github.com";
/** A Copilot token is renewed this long before GitHub says it expires. */
const RENEW_EARLY_MS = 5 * 60_000;

/** The integration headers the Copilot API requires on every request; a
 * Copilot token is scoped to the integration it was minted for. */
export const COPILOT_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "editor-version": "vscode/1.99.0",
  "editor-plugin-version": "copilot-chat/0.26.0",
  "copilot-integration-id": "vscode-chat",
  "user-agent": "GitHubCopilotChat/0.26.0",
  "openai-intent": "conversation-panel",
});

export function copilotClientId(env: NodeJS.ProcessEnv = process.env): string {
  return env[COPILOT_CLIENT_ID_ENV]?.trim() || DEFAULT_CLIENT_ID;
}

// ── device-code sign-in ─────────────────────────────────────────────────

export interface CopilotDeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  /** Seconds between polls. */
  interval: number;
  /** Seconds the code stays valid. */
  expiresIn: number;
}

export type CopilotDevicePoll =
  | { state: "pending"; interval?: number }
  | { state: "done"; token: string }
  | { state: "failed"; reason: "denied" | "expired" | "unexpected" };

type Fetch = typeof fetch;

export async function startCopilotDeviceSignIn(fetchImpl: Fetch = fetch, env: NodeJS.ProcessEnv = process.env): Promise<CopilotDeviceCode> {
  const response = await fetchImpl(`${GITHUB}/login/device/code`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ client_id: copilotClientId(env), scope: "read:user" }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`GitHub did not start the sign-in (HTTP ${response.status}).`);
  const body = await response.json() as Record<string, unknown>;
  const deviceCode = typeof body.device_code === "string" ? body.device_code : "";
  const userCode = typeof body.user_code === "string" ? body.user_code : "";
  const verificationUri = typeof body.verification_uri === "string" ? body.verification_uri : "";
  if (!deviceCode || !userCode || !verificationUri.startsWith("https://github.com/")) {
    throw new Error("GitHub gave an unexpected answer when starting the sign-in.");
  }
  return {
    deviceCode, userCode, verificationUri,
    interval: typeof body.interval === "number" && body.interval > 0 ? body.interval : 5,
    expiresIn: typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 900,
  };
}

/** One poll of the device code (RFC 8628). */
export async function pollCopilotDeviceSignIn(deviceCode: string, fetchImpl: Fetch = fetch, env: NodeJS.ProcessEnv = process.env): Promise<CopilotDevicePoll> {
  let response: Response;
  try {
    response = await fetchImpl(`${GITHUB}/login/oauth/access_token`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ client_id: copilotClientId(env), device_code: deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code" }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { state: "pending" }; // a dropped poll is retried on the next tick
  }
  if (!response.ok) return { state: "failed", reason: "unexpected" };
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (typeof body?.access_token === "string" && body.access_token) return { state: "done", token: body.access_token };
  switch (body?.error) {
    case "authorization_pending": return { state: "pending" };
    case "slow_down": return { state: "pending", interval: typeof body.interval === "number" ? body.interval : undefined };
    case "access_denied": return { state: "failed", reason: "denied" };
    case "expired_token": return { state: "failed", reason: "expired" };
    default: return { state: "failed", reason: "unexpected" };
  }
}

// ── Copilot token exchange ──────────────────────────────────────────────

export interface CopilotSession {
  token: string;
  /** The OpenAI-compatible API for this account's plan. */
  apiUrl: string;
  /** Epoch ms. */
  expiresAt: number;
}

export class CopilotAuthError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export const COPILOT_NO_PLAN = "This GitHub account has no active Copilot plan. Check github.com/settings/copilot, then sign in again.";
export const COPILOT_SIGNED_OUT = "GitHub Copilot is signed out. Sign in again in Settings > AI & accounts > Subscriptions.";

/** Trade a GitHub token for a Copilot token. */
export async function exchangeCopilotToken(githubToken: string, fetchImpl: Fetch = fetch, now = Date.now()): Promise<CopilotSession> {
  let response: Response;
  try {
    response = await fetchImpl(`${GITHUB_API}/copilot_internal/v2/token`, {
      headers: { ...COPILOT_HEADERS, accept: "application/json", authorization: `token ${githubToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new CopilotAuthError("Could not reach GitHub to renew the Copilot sign-in.");
  }
  if (response.status === 401) throw new CopilotAuthError(COPILOT_SIGNED_OUT, 401);
  if (response.status === 403 || response.status === 404) throw new CopilotAuthError(COPILOT_NO_PLAN, response.status);
  if (!response.ok) throw new CopilotAuthError(`GitHub could not renew the Copilot sign-in (HTTP ${response.status}).`, response.status);
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  const token = typeof body?.token === "string" ? body.token : "";
  if (!token) throw new CopilotAuthError("GitHub gave an unexpected answer when renewing the Copilot sign-in.");
  const endpoints = body?.endpoints && typeof body.endpoints === "object" ? body.endpoints as Record<string, unknown> : {};
  const api = typeof endpoints.api === "string" && /^https:\/\/[a-z0-9.-]+\.githubcopilot\.com\/?$/i.test(endpoints.api)
    ? endpoints.api.replace(/\/+$/, "") : COPILOT_DEFAULT_API;
  const expiresAt = typeof body?.expires_at === "number" ? body.expires_at * 1000 : now + 25 * 60_000;
  return { token, apiUrl: api, expiresAt };
}

/** One account's Copilot token, renewed only when it is close to expiring;
 * concurrent turns share one renewal. */
export function copilotSessionCache(githubToken: string, fetchImpl: Fetch = fetch, clock: () => number = Date.now) {
  let current: CopilotSession | undefined;
  let pending: Promise<CopilotSession> | undefined;
  return async (): Promise<CopilotSession> => {
    if (current && current.expiresAt - RENEW_EARLY_MS > clock()) return current;
    pending ??= exchangeCopilotToken(githubToken, fetchImpl, clock()).then((session) => {
      current = session;
      return session;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}

/** The chat models a Copilot plan offers (GET <api>/models): those the
 * Copilot model picker shows and the plan has not switched off. */
export async function fetchCopilotModels(session: CopilotSession, fetchImpl: Fetch = fetch): Promise<ModelCatalog["options"]> {
  const response = await fetchImpl(`${session.apiUrl}/models`, {
    headers: { ...COPILOT_HEADERS, authorization: `Bearer ${session.token}` },
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) return [];
  const json = await response.json().catch(() => null) as { data?: unknown } | null;
  const rows = Array.isArray(json?.data) ? json.data as Array<Record<string, unknown>> : [];
  const seen = new Set<string>();
  const options: ModelCatalog["options"] = [];
  for (const row of rows) {
    const id = typeof row.id === "string" ? row.id : "";
    const capabilities = row.capabilities && typeof row.capabilities === "object" ? row.capabilities as Record<string, unknown> : {};
    const policy = row.policy && typeof row.policy === "object" ? row.policy as Record<string, unknown> : {};
    if (!id || seen.has(id)) continue;
    if (capabilities.type !== undefined && capabilities.type !== "chat") continue;
    if (row.model_picker_enabled === false || policy.state === "disabled") continue;
    seen.add(id);
    options.push({ id, label: typeof row.name === "string" && row.name.trim() ? row.name : id, custom: true });
  }
  return options;
}
