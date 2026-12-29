// Atomic Live: drive This computer live by voice or text (docs/atomic-live.md).
//   GET  /api/atomic-live                    the session snapshot
//   POST /api/atomic-live/start              { botId }
//   POST /api/atomic-live/stop | resume      {}
//   POST /api/atomic-live/pause              { reason?: "hud" | "escape" | "voice" | "shield" }
//   POST /api/atomic-live/human-input        {}   the person moved the mouse or typed
//   POST /api/atomic-live/screen-changed     {}   the change-gated sampler saw a change
//   POST /api/atomic-live/shield             { incognitoShield?: boolean, blocked?: boolean, kind?: "incognito", reason?: string, windows?: Array<string | { app?: string; title?: string }> }
//   POST /api/atomic-live/utterance          { botId, text, screen?: { width, height } }
// Admin scope by path (request-auth.ts default). Only the desktop app (the
// owner's loopback) or a paired client's session may drive it, never a bot's
// capability token: a bot cannot start, resume or speak for an Atomic Live session.
import type { IncomingMessage } from "node:http";
import { readCuaConnection } from "../local-computer.ts";
import { hostCuaCall, type CuaCall } from "../remote-desktop.ts";
import { executeSteps, type ScreenInfo } from "../atomic-live/executor.ts";
import { classifyWindowList, type PrivacyShieldKind, type WindowDescriptor } from "../atomic-live/privacy-guard.ts";
import type { VisualControl, VisualTargetContext } from "../atomic-live/visual-target.ts";
import { AtomicLiveError, AtomicLiveSessions, type AtomicLiveControlPort, type AtomicLivePauseReason } from "../atomic-live/session.ts";
import { desktopOrPaired } from "./jev.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface AtomicLiveRouteDeps {
  control: AtomicLiveControlPort;
  hasBot(id: string): boolean;
  /** The request carries a bot's internal capability token. */
  fromBot(req: IncomingMessage): boolean;
  /** Cua Driver on This computer, or null when it is not ready. */
  cua?: () => CuaCall | null;
  platform?: string;
  now?: () => number;
  /** Timers and reminders (server/timers.ts). */
  answer?: (text: string) => Promise<string | null>;
}

const PAUSE_REASONS = new Set<AtomicLivePauseReason>(["hud", "escape", "voice", "shield"]);
const SHIELD_KINDS = new Set<PrivacyShieldKind>(["incognito"]);
const MAX_UTTERANCE_CHARS = 4_000;
const BOT_ID = /^[\w-]{1,128}$/;

function hostCua(): CuaCall | null {
  const connection = readCuaConnection();
  if (!connection) return null;
  try {
    return hostCuaCall(connection);
  } catch {
    return null;
  }
}

function screenInfo(value: unknown): ScreenInfo | null {
  if (!value || typeof value !== "object") return null;
  const { width, height } = value as { width?: unknown; height?: unknown };
  if (typeof width !== "number" || typeof height !== "number") return null;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || width > 100_000 || height > 100_000) return null;
  return { width: Math.floor(width), height: Math.floor(height) };
}

function parseWindows(value: unknown): (string | WindowDescriptor)[] | null {
  if (!Array.isArray(value)) return null;
  const out: (string | WindowDescriptor)[] = [];
  for (const item of value.slice(0, 64)) {
    if (typeof item === "string") {
      out.push(item.slice(0, 240));
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      const rec = item as { app?: unknown; title?: unknown };
      out.push({
        app: typeof rec.app === "string" ? rec.app.slice(0, 120) : undefined,
        title: typeof rec.title === "string" ? rec.title.slice(0, 240) : undefined,
      });
    }
  }
  return out;
}


function parseVisualContext(raw: unknown): VisualTargetContext | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as { appName?: unknown; windowTitle?: unknown; visibleText?: unknown; controls?: unknown };
  if (!Array.isArray(rec.controls)) return null;
  const controls: VisualControl[] = [];
  for (const item of rec.controls.slice(0, 100)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const c = item as Record<string, unknown>;
    if (typeof c.id !== "string" || typeof c.label !== "string") continue;
    if (typeof c.x !== "number" || !Number.isFinite(c.x) || typeof c.y !== "number" || !Number.isFinite(c.y)) continue;
    controls.push({
      id: c.id.slice(0, 80),
      label: c.label.slice(0, 160),
      role: typeof c.role === "string" ? c.role.slice(0, 40) : undefined,
      x: c.x,
      y: c.y,
      width: typeof c.width === "number" && Number.isFinite(c.width) ? c.width : undefined,
      height: typeof c.height === "number" && Number.isFinite(c.height) ? c.height : undefined,
      enabled: typeof c.enabled === "boolean" ? c.enabled : undefined,
    });
  }
  return {
    appName: typeof rec.appName === "string" ? rec.appName.slice(0, 120) : null,
    windowTitle: typeof rec.windowTitle === "string" ? rec.windowTitle.slice(0, 240) : null,
    visibleText: typeof rec.visibleText === "string" ? rec.visibleText.slice(0, 2000) : null,
    controls,
  };
}

export function createAtomicLiveRoutes(deps: AtomicLiveRouteDeps): RouteHandler & { sessions: AtomicLiveSessions } {
  const platform = deps.platform ?? process.platform;
  const cua = deps.cua ?? hostCua;
  const sessions = new AtomicLiveSessions({
    control: deps.control,
    platform,
    now: deps.now,
    answer: deps.answer,
    run: async (steps, options) => {
      const call = cua();
      if (!call) throw new AtomicLiveError("Computer use is not ready on this computer. Check Settings, then Computer use.", 409);
      await executeSteps(call, steps, { platform, screen: options.screen, waitForChange: options.waitForChange, now: deps.now });
    },
  });

  const handler: RouteHandler = async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/atomic-live" && !path.startsWith("/api/atomic-live/")) return PASS;
    if (deps.fromBot(req)) return json(res, 403, { error: "Bots cannot drive Atomic Live" });
    if (!desktopOrPaired(auth)) return json(res, 403, { error: "Atomic Live works only from the desktop app or a paired client" });
    if (path === "/api/atomic-live") {
      return method === "GET" ? json(res, 200, sessions.snapshot()) : json(res, 405, { error: "method not allowed" });
    }
    if (method !== "POST") return json(res, 405, { error: "method not allowed" });
    const action = path.slice("/api/atomic-live/".length);
    const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;
    if (!body || typeof body !== "object" || Array.isArray(body)) return json(res, 400, { error: "send a JSON object" });
    try {
      switch (action) {
        case "start": {
          const botId = typeof body.botId === "string" ? body.botId : "";
          if (!BOT_ID.test(botId) || !deps.hasBot(botId)) return json(res, 404, { error: "no such bot" });
          return json(res, 200, sessions.start(botId));
        }
        case "stop":
          return json(res, 200, sessions.stop());
        case "pause": {
          const reason = typeof body.reason === "string" && PAUSE_REASONS.has(body.reason as AtomicLivePauseReason) ? body.reason as AtomicLivePauseReason : "hud";
          return json(res, 200, sessions.pause(reason));
        }
        case "resume":
          return json(res, 200, sessions.resume());
        case "human-input":
          return json(res, 200, sessions.humanInput());
        case "screen-changed":
          return json(res, 200, sessions.screenChanged());
        case "shield": {
          if (typeof body.incognitoShield === "boolean") {
            sessions.setIncognitoShield(body.incognitoShield);
          }
          const windows = parseWindows(body.windows);
          if (windows !== null) {
            const hit = classifyWindowList(windows, { incognitoShield: sessions.snapshot().incognitoShield });
            return json(res, 200, sessions.reportShield(hit ? { kind: hit.kind, reason: hit.reason } : null));
          }
          if (body.blocked === true) {
            // A legacy "vault" report no longer shields Live; clear any shield.
            if (typeof body.kind === "string" && !SHIELD_KINDS.has(body.kind as PrivacyShieldKind)) {
              return json(res, 200, sessions.reportShield(null));
            }
            const kind = "incognito" as PrivacyShieldKind;
            const reason = typeof body.reason === "string" && body.reason.trim()
              ? body.reason.trim().slice(0, 240)
              : "Incognito Shield paused Atomic Live while a private browser window is active.";
            return json(res, 200, sessions.reportShield({ kind, reason }));
          }
          if (body.blocked === false) {
            return json(res, 200, sessions.reportShield(null));
          }
          return json(res, 200, sessions.snapshot());
        }
        case "utterance": {
          const botId = typeof body.botId === "string" ? body.botId : "";
          const text = typeof body.text === "string" ? body.text : "";
          if (!BOT_ID.test(botId)) return json(res, 404, { error: "no such bot" });
          if (text.length > MAX_UTTERANCE_CHARS) return json(res, 413, { error: "That request is too long for Atomic Live" });
          return json(res, 200, await sessions.utterance(botId, text, screenInfo(body.screen), parseVisualContext(body.visual)));
        }
        default:
          return json(res, 404, { error: "unknown Atomic Live action" });
      }
    } catch (error) {
      if (error instanceof AtomicLiveError) return json(res, error.status, { error: error.message });
      const status = typeof (error as { status?: unknown })?.status === "number" ? (error as { status: number }).status : 502;
      return json(res, status, { error: error instanceof Error ? error.message : "Atomic Live could not do that" });
    }
  };
  return Object.assign(handler, { sessions });
}
