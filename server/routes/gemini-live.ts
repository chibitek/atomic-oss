// Server routes for opt-in Gemini Live Duplex 1 / Gemini Live 1 voice mode.
//   GET  /api/gemini-live/status           whether GEMINI_API_KEY / GOOGLE_API_KEY is configured
//   POST /api/gemini-live/session          create Live Interactions session + mint short-lived auth_token
//   POST /api/gemini-live/session/revoke   revoke ephemeral auth_token on teardown
//   POST /api/gemini-live/delegate         route delegate_to_bot(request) into the active bot's normal turn
//   GET  /api/gemini-live/delegations/:id  poll an async delegation that exceeded the fast tool window
//   POST /api/gemini-live/control          handle control_voice_session(stop|pause|wait|resume)
//
// Admin scope by path (request-auth.ts default). Only the desktop app or a paired
// client may call these routes, never a bot's internal capability token.
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { AtomicLiveSessions, AtomicLiveSnapshot } from "../atomic-live/session.ts";
import {
  createGeminiLiveSession,
  DEFAULT_GEMINI_LIVE_MODEL,
  GEMINI_LIVE_MODELS,
  GeminiLiveApiError,
  parseGeminiLiveModel,
  resolveGeminiApiKey,
  revokeGeminiAuthToken,
  type CreateGeminiLiveSessionOptions,
  type GeminiLiveClientSession,
} from "../gemini-live/protocol.ts";
import { desktopOrPaired } from "./jev.ts";
import { PASS, type RouteHandler } from "./table.ts";

const BOT_ID = /^[\w-]{1,128}$/;
const MAX_REQUEST_CHARS = 4_000;
const DEFAULT_DELEGATE_WAIT_MS = 12_000;
const MAX_DELEGATE_WAIT_MS = 15_000;
const MAX_STORED_DELEGATIONS = 64;

export type GeminiLiveControlAction = "stop" | "pause" | "wait" | "resume";
const CONTROL_ACTIONS = new Set<GeminiLiveControlAction>(["stop", "pause", "wait", "resume"]);

export interface BotDelegationResult {
  reply: string;
  threadId?: string;
}

export interface GeminiLiveDelegationRecord {
  delegationId: string;
  botId: string;
  status: "in_progress" | "completed" | "failed";
  reply: string | null;
  error: string | null;
  startedAtMs: number;
  completedAtMs: number | null;
}

export interface GeminiLiveRouteDeps {
  hasBot(id: string): boolean;
  botName(id: string): string;
  /** The request carries a bot's internal capability token. */
  fromBot(req: IncomingMessage): boolean;
  /** Run a request through the active bot's normal harness turn and resolve with its final reply. */
  runBotTurn(input: { botId: string; request: string; threadId?: string }): Promise<BotDelegationResult>;
  /** Interrupt any active turn for a bot (called on voice stop/pause/wait). */
  interruptBot?: (botId: string) => Promise<void> | void;
  /** Optional Atomic Live sessions controller to wire local stop/pause/wait/resume. */
  atomicLiveSessions?: Pick<AtomicLiveSessions, "stop" | "pause" | "resume" | "snapshot">;
  /** Resolve server-side GEMINI_API_KEY / GOOGLE_API_KEY. */
  resolveApiKey?: () => string | null;
  /** Injectable session creator for tests. */
  createSession?: (options: CreateGeminiLiveSessionOptions) => Promise<GeminiLiveClientSession>;
  /** Injectable token revoker for tests. */
  revokeToken?: (interactionId: string, authToken: string, apiKey: string) => Promise<boolean>;
  now?: () => number;
}

function clampWaitMs(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_DELEGATE_WAIT_MS;
  return Math.max(0, Math.min(MAX_DELEGATE_WAIT_MS, Math.floor(raw)));
}

export function createGeminiLiveRoutes(deps: GeminiLiveRouteDeps): RouteHandler {
  const resolveApiKey = deps.resolveApiKey ?? (() => resolveGeminiApiKey());
  const createSession = deps.createSession ?? ((options) => createGeminiLiveSession(options));
  const revokeToken = deps.revokeToken ?? ((id, token, key) => revokeGeminiAuthToken(id, token, key));
  const now = deps.now ?? Date.now;
  const delegations = new Map<string, GeminiLiveDelegationRecord>();

  function pruneDelegations() {
    while (delegations.size > MAX_STORED_DELEGATIONS) {
      const oldest = delegations.keys().next().value;
      if (!oldest) break;
      delegations.delete(oldest);
    }
  }

  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/gemini-live" && !path.startsWith("/api/gemini-live/")) return PASS;
    if (deps.fromBot(req)) return json(res, 403, { error: "Bots cannot drive Gemini Live voice sessions" });
    if (!desktopOrPaired(auth)) {
      return json(res, 403, { error: "Gemini Live voice works only from the desktop app or a paired client" });
    }

    if (path === "/api/gemini-live/status") {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      return json(res, 200, {
        configured: Boolean(resolveApiKey()),
        defaultModel: DEFAULT_GEMINI_LIVE_MODEL,
        models: [...GEMINI_LIVE_MODELS],
      });
    }

    const delegationMatch = path.match(/^\/api\/gemini-live\/delegations\/([\w-]+)$/);
    if (delegationMatch) {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      const record = delegations.get(delegationMatch[1]);
      if (!record) return json(res, 404, { error: "Unknown delegation" });
      return json(res, 200, record);
    }

    if (method !== "POST") return json(res, 405, { error: "method not allowed" });
    const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;

    if (path === "/api/gemini-live/session") {
      const botId = typeof body.botId === "string" ? body.botId : "";
      if (!BOT_ID.test(botId) || !deps.hasBot(botId)) return json(res, 404, { error: "Unknown bot" });
      const apiKey = resolveApiKey();
      if (!apiKey) {
        return json(res, 503, {
          error: "GEMINI_API_KEY (or GOOGLE_API_KEY) is not configured on the Atomic server.",
          code: "gemini_api_key_missing",
        });
      }
      try {
        const session = await createSession({
          botName: deps.botName(botId),
          model: parseGeminiLiveModel(body.model),
          voice: typeof body.voice === "string" ? body.voice : undefined,
          language: typeof body.language === "string" ? body.language : undefined,
          apiKey,
        });
        return json(res, 200, session);
      } catch (error) {
        if (error instanceof GeminiLiveApiError) {
          return json(res, error.status, { error: error.message });
        }
        return json(res, 502, { error: error instanceof Error ? error.message : "Failed to create Gemini Live session" });
      }
    }

    if (path === "/api/gemini-live/session/revoke") {
      const interactionId = typeof body.interactionId === "string" ? body.interactionId.trim() : "";
      const authToken = typeof body.authToken === "string" ? body.authToken.trim() : "";
      const apiKey = resolveApiKey();
      if (!interactionId || !authToken || !apiKey) {
        return json(res, 200, { ok: true, revoked: false });
      }
      const revoked = await revokeToken(interactionId, authToken, apiKey);
      return json(res, 200, { ok: true, revoked });
    }

    if (path === "/api/gemini-live/delegate") {
      const botId = typeof body.botId === "string" ? body.botId : "";
      if (!BOT_ID.test(botId) || !deps.hasBot(botId)) return json(res, 404, { error: "Unknown bot" });
      const rawRequest = typeof body.request === "string" ? body.request.trim() : "";
      if (!rawRequest) return json(res, 400, { error: "request is required" });
      const request = rawRequest.slice(0, MAX_REQUEST_CHARS);
      const threadId = typeof body.threadId === "string" && BOT_ID.test(body.threadId) ? body.threadId : undefined;
      const waitMs = clampWaitMs(body.waitMs);

      const delegationId = randomUUID();
      const record: GeminiLiveDelegationRecord = {
        delegationId,
        botId,
        status: "in_progress",
        reply: null,
        error: null,
        startedAtMs: now(),
        completedAtMs: null,
      };
      delegations.set(delegationId, record);
      pruneDelegations();

      const turnPromise = deps
        .runBotTurn({ botId, request, threadId })
        .then((result) => {
          record.status = "completed";
          record.reply = result.reply;
          record.completedAtMs = now();
          return record;
        })
        .catch((error: unknown) => {
          record.status = "failed";
          record.error = error instanceof Error ? error.message : String(error);
          record.completedAtMs = now();
          return record;
        });

      // Race against waitMs (<= 15s) so Gemini Live never hits its 15-20s tool timeout.
      let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
      const settled = await Promise.race([
        turnPromise.then(() => true),
        new Promise<boolean>((resolve) => {
          timeoutHandle = setTimeout(() => resolve(false), waitMs);
          timeoutHandle.unref?.();
        }),
      ]);
      if (timeoutHandle) clearTimeout(timeoutHandle);

      if (!settled && record.status === "in_progress") {
        return json(res, 202, {
          delegationId,
          status: "in_progress",
          reply: null,
          message: "The bot is still working on this request.",
        });
      }

      if (record.status === "failed") {
        return json(res, 200, {
          delegationId,
          status: "failed",
          reply: null,
          error: record.error ?? "Bot turn failed",
        });
      }

      return json(res, 200, {
        delegationId,
        status: "completed",
        reply: record.reply ?? "",
      });
    }

    if (path === "/api/gemini-live/control") {
      const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "";
      if (!CONTROL_ACTIONS.has(action as GeminiLiveControlAction)) {
        return json(res, 400, { error: "action must be stop, pause, wait, or resume" });
      }
      const typedAction = action as GeminiLiveControlAction;
      const botId = typeof body.botId === "string" && BOT_ID.test(body.botId) ? body.botId : null;
      let snapshot: AtomicLiveSnapshot | null = null;

      if (typedAction === "stop") {
        if (botId) await deps.interruptBot?.(botId);
        snapshot = deps.atomicLiveSessions ? deps.atomicLiveSessions.stop() : null;
      } else if (typedAction === "pause" || typedAction === "wait") {
        if (botId) await deps.interruptBot?.(botId);
        snapshot = deps.atomicLiveSessions ? deps.atomicLiveSessions.pause("voice") : null;
      } else if (typedAction === "resume") {
        snapshot = deps.atomicLiveSessions ? deps.atomicLiveSessions.resume() : null;
      }

      return json(res, 200, { ok: true, action: typedAction, snapshot });
    }

    return json(res, 404, { error: "not found" });
  };
}
