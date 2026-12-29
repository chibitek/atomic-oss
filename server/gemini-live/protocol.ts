// Google Live Interactions API (v1beta) server-side protocol helpers for
// Gemini Live Duplex 1 (gemini-live-duplex-1) and Gemini Live 1 (gemini-live-1).
//
// Security & privacy invariants:
// - The long-lived GEMINI_API_KEY / GOOGLE_API_KEY stays strictly on the server
//   and is NEVER returned to the renderer or embedded in error messages.
// - Every interaction is created with "store": false, audio-only, and Google
//   Search grounding explicitly disabled (only custom Atomic tool declarations).
// - Only short-lived, interaction-scoped ephemeral auth_tokens/... are returned
//   so the Electron renderer connects directly to Google over WebRTC.

export const GEMINI_LIVE_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

export const GEMINI_LIVE_MODELS = ["gemini-live-duplex-1", "gemini-live-1"] as const;
export type GeminiLiveModel = (typeof GEMINI_LIVE_MODELS)[number];

export const DEFAULT_GEMINI_LIVE_MODEL: GeminiLiveModel = "gemini-live-duplex-1";
export const DEFAULT_GEMINI_LIVE_VOICE = "Fola";
export const DEFAULT_GEMINI_LIVE_LANGUAGE = "en-US";
export const GEMINI_LIVE_DATACHANNEL_LABEL = "events";

export interface GeminiLiveFunctionTool {
  type: "function";
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, { type: string; description: string; enum?: readonly string[] }>;
    required: readonly string[];
  };
}

export interface GeminiLiveCreateInteractionPayload {
  model: GeminiLiveModel;
  store: false;
  system_instruction: string;
  generation_config: {
    thinking_level: "low";
    speech_config: Array<{ voice: string; language: string }>;
  };
  tools: GeminiLiveFunctionTool[];
}

export interface GeminiLiveClientSession {
  interactionId: string;
  authToken: string;
  expiresAt: string | null;
  model: GeminiLiveModel;
  webrtcUrl: string;
  dataChannelLabel: typeof GEMINI_LIVE_DATACHANNEL_LABEL;
  audioOnly: true;
  store: false;
  groundingEnabled: false;
}

export interface CreateGeminiLiveSessionOptions {
  botName: string;
  model?: string;
  voice?: string;
  language?: string;
  apiKey: string;
  baseUrl?: string;
  expireTime?: string;
}

export class GeminiLiveApiError extends Error {
  readonly status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "GeminiLiveApiError";
    this.status = status;
  }
}

export function parseGeminiLiveModel(value: unknown): GeminiLiveModel {
  if (value === "gemini-live-1" || value === "gemini-live-duplex-1") return value;
  return DEFAULT_GEMINI_LIVE_MODEL;
}

/** Resolve GEMINI_API_KEY or GOOGLE_API_KEY from server environment. Never log or return this value. */
export function resolveGeminiApiKey(env: Record<string, string | undefined> = process.env): string | null {
  for (const name of ["GEMINI_API_KEY", "GOOGLE_API_KEY"] as const) {
    const raw = env[name];
    if (typeof raw === "string" && raw.trim().length > 0) return raw.trim();
  }
  return null;
}

export function buildAtomicVoiceTools(): GeminiLiveFunctionTool[] {
  return [
    {
      type: "function",
      name: "delegate_to_bot",
      description:
        "Send a user request or question to the active Atomic bot so it can execute tools, access files, run commands, or answer with full workspace context. Always use this when the user asks the bot to do work or check information.",
      parameters: {
        type: "object",
        properties: {
          request: {
            type: "string",
            description: "The concise, complete request to pass to the active Atomic bot.",
          },
        },
        required: ["request"],
      },
    },
    {
      type: "function",
      name: "control_voice_session",
      description:
        "Control the local Atomic Live session immediately when the user asks to stop, pause, wait, or resume.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            description: "The local session control action requested by the user.",
            enum: ["stop", "pause", "wait", "resume"],
          },
        },
        required: ["action"],
      },
    },
  ];
}

export function buildLiveSystemInstruction(botName: string): string {
  const safeName = botName.trim().slice(0, 80) || "Atomic";
  return [
    `You are the real-time voice front end for Atomic's active bot "${safeName}".`,
    "This is an audio-only session. Keep spoken responses natural, brief, and clear.",
    "For any task, command, lookup, or question that needs the bot's tools, files, memory, or computer access, call delegate_to_bot with the user's request, then speak the bot's reply back concisely.",
    "If delegate_to_bot returns status 'in_progress', tell the user briefly that the bot is still working on it.",
    "If the user says stop, pause, wait, hold on, or resume, call control_voice_session immediately with the matching action.",
    "Do not invent facts or claim actions were taken unless delegate_to_bot returned them.",
  ].join(" ");
}

/** Build the exact POST /v1beta/interactions payload. Always enforces store:false and no google_search grounding. */
export function buildLiveSessionPayload(options: {
  botName: string;
  model?: unknown;
  voice?: string;
  language?: string;
}): GeminiLiveCreateInteractionPayload {
  const model = parseGeminiLiveModel(options.model);
  const voice = typeof options.voice === "string" && options.voice.trim() ? options.voice.trim().slice(0, 80) : DEFAULT_GEMINI_LIVE_VOICE;
  const language = typeof options.language === "string" && options.language.trim() ? options.language.trim().slice(0, 32) : DEFAULT_GEMINI_LIVE_LANGUAGE;
  return {
    model,
    store: false,
    system_instruction: buildLiveSystemInstruction(options.botName),
    generation_config: {
      // "low" is supported on both gemini-live-duplex-1 and gemini-live-1 ("minimal" is rejected on Duplex 1).
      thinking_level: "low",
      // speech_config MUST be an array in the Live Interactions API schema.
      speech_config: [{ voice, language }],
    },
    tools: buildAtomicVoiceTools(),
  };
}

function sanitizeErrorBody(text: string, apiKey: string): string {
  const redacted = apiKey ? text.split(apiKey).join("[REDACTED]") : text;
  return redacted.slice(0, 300);
}

/** Create a Live Interactions session and mint an interaction-scoped ephemeral auth_token. */
export async function createGeminiLiveSession(
  options: CreateGeminiLiveSessionOptions,
  fetchImpl: typeof fetch = fetch,
): Promise<GeminiLiveClientSession> {
  const baseUrl = (options.baseUrl ?? GEMINI_LIVE_BASE_URL).replace(/\/+$/, "");
  const payload = buildLiveSessionPayload({
    botName: options.botName,
    model: options.model,
    voice: options.voice,
    language: options.language,
  });

  const createRes = await fetchImpl(`${baseUrl}/interactions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": options.apiKey,
    },
    body: JSON.stringify(payload),
  });

  if (!createRes.ok) {
    const detail = sanitizeErrorBody(await createRes.text().catch(() => ""), options.apiKey);
    throw new GeminiLiveApiError(
      `Gemini Live session creation failed (HTTP ${createRes.status})${detail ? `: ${detail}` : ""}`,
      createRes.status >= 400 && createRes.status < 500 ? createRes.status : 502,
    );
  }

  const created = (await createRes.json()) as { id?: unknown };
  if (typeof created.id !== "string" || !created.id.trim()) {
    throw new GeminiLiveApiError("Gemini Live session creation returned no interaction id", 502);
  }
  const interactionId = created.id.trim();

  const tokenBody = options.expireTime ? { expire_time: options.expireTime } : {};
  const tokenRes = await fetchImpl(`${baseUrl}/interactions/${encodeURIComponent(interactionId)}/auth_tokens`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": options.apiKey,
    },
    body: JSON.stringify(tokenBody),
  });

  if (!tokenRes.ok) {
    const detail = sanitizeErrorBody(await tokenRes.text().catch(() => ""), options.apiKey);
    throw new GeminiLiveApiError(
      `Gemini Live auth token minting failed (HTTP ${tokenRes.status})${detail ? `: ${detail}` : ""}`,
      tokenRes.status >= 400 && tokenRes.status < 500 ? tokenRes.status : 502,
    );
  }

  const minted = (await tokenRes.json()) as { auth_token?: unknown; expires_at?: unknown; expire_time?: unknown };
  if (typeof minted.auth_token !== "string" || !minted.auth_token.trim()) {
    throw new GeminiLiveApiError("Gemini Live auth token endpoint returned no auth_token", 502);
  }

  const expiresAt =
    typeof minted.expires_at === "string"
      ? minted.expires_at
      : typeof minted.expire_time === "string"
        ? minted.expire_time
        : null;

  return {
    interactionId,
    authToken: minted.auth_token.trim(),
    expiresAt,
    model: payload.model,
    webrtcUrl: `${baseUrl}/interactions/${encodeURIComponent(interactionId)}:webrtc`,
    dataChannelLabel: GEMINI_LIVE_DATACHANNEL_LABEL,
    audioOnly: true,
    store: false,
    groundingEnabled: false,
  };
}

/** Best-effort revocation of an interaction-scoped ephemeral auth token on teardown. */
export async function revokeGeminiAuthToken(
  interactionId: string,
  authToken: string,
  apiKey: string,
  options: { baseUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<boolean> {
  const baseUrl = (options.baseUrl ?? GEMINI_LIVE_BASE_URL).replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const suffix = authToken.startsWith("auth_tokens/") ? authToken.slice("auth_tokens/".length) : authToken;
  if (!interactionId.trim() || !suffix.trim()) return false;
  try {
    const res = await fetchImpl(
      `${baseUrl}/interactions/${encodeURIComponent(interactionId.trim())}/auth_tokens/${encodeURIComponent(suffix.trim())}`,
      {
        method: "DELETE",
        headers: { "x-goog-api-key": apiKey },
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}
