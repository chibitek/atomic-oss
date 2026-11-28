// The Private Bot (shared/personal-bot.ts, server/personal-bot.ts):
//   GET    /api/personal-bot                      what Settings and the sidebar show
//   POST   /api/personal-bot                      { name, soul?, title?, color?, avatarUrl?, avatarCrop?, mascotBody?, mascotExpression? }
//   PUT    /api/personal-bot/settings             { useLocalModels?, readWorkMemory?, chibiLink? }
//   POST   /api/personal-bot/share-to-chibi       { threadId }: a copy of one Private Bot conversation in a new Chibi thread
//   POST   /api/personal-bot/pay-per-use/keep-going   the person's yes to their own pay-per-use key
//   POST   /api/personal-bot/pay-per-use/local        local AI (free) until a personal subscription is back
//   POST   /api/personal-bot/pay-per-use/pause        wait until a personal subscription is back
//   DELETE /api/personal-bot/pay-per-use/pause        stop waiting
//   GET    /api/engine-owners                     every engine instance's owner
//   PUT    /api/engine-owners/:instanceId         { owner: "company" | "personal" }
//   GET    /api/personal-connections              the connections marked Personal
//   PUT    /api/personal-connections              { kind: "mcpServers" | "accounts", id, personal }
// Admin scope (not in CLIENT_ALLOW), refused to a bot's capability token and
// on a hosted-models server. The Private Bot is created here only; its name,
// persona and icon are edited like any bot's (PATCH /api/bots/:id), under
// the same rules.
import type { IncomingMessage } from "node:http";

import {
  isEngineOwner, PERSONAL_BOT_REFUSALS, personalBotNameError,
  type EngineOwner, type EngineOwnerRow, type PersonalBotView, type PersonalConnections,
} from "../../shared/personal-bot.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";
import { parseCompanyCheck, type CompanyCheckItem, type CompanyCheckResult } from "../company-document-check.ts";

export interface PersonalBotCreateInput {
  name: string;
  title?: string;
  soul?: string;
  color?: string;
  avatarUrl?: string;
  avatarCrop?: string;
  mascotBody?: string;
  mascotExpression?: string;
}

/** Where the shared copy landed. */
export interface SharedToChibi {
  botId: string;
  threadId: string;
  title: string;
}

export type RouteOutcome<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

export interface PersonalBotRouteDeps {
  view: () => PersonalBotView;
  /** Read the MDM profile again before answering Settings. */
  refreshPolicy: () => Promise<void>;
  create: (input: PersonalBotCreateInput, owner: { email?: string }) => Promise<RouteOutcome<unknown>>;
  /** Whether this request is the person the Private Bot belongs to (or would
   * belong to): only they may see its id, create it or change its settings. */
  privateOwner?: (auth: RouteContext["auth"]) => boolean;
  /** "Share with Chibi": a new Chibi thread holding a readable copy of one
   * Private Bot conversation (server/private-share.ts). Owner only, never a
   * bot or a connected assistant; starts no Chibi turn. */
  shareToChibi?: (threadId: string, by: { auth: RouteContext["auth"]; req: IncomingMessage }) => RouteOutcome<SharedToChibi>;
  setUseLocalModels: (on: boolean) => Promise<void>;
  setReadWorkMemory: (on: boolean) => Promise<void>;
  /** "Let my Private Bot and Chibi talk". MDM PrivateBotChibiLink: disabled
   * refuses turning it on (the organisation keeps them apart). */
  setChibiLink?: (on: boolean) => Promise<void>;
  /** "Did you mean to share this in your Private Bot?": local heuristics only. */
  companyCheck?: (items: CompanyCheckItem[]) => CompanyCheckResult;
  owners: () => Promise<EngineOwnerRow[]>;
  setOwner: (instanceId: string, owner: EngineOwner) => Promise<RouteOutcome<EngineOwnerRow[]>>;
  connections: () => PersonalConnections;
  setConnection: (kind: keyof PersonalConnections, id: string, personal: boolean) => RouteOutcome<PersonalConnections>;
  payPerUse: {
    keepGoing: () => boolean;
    useLocal: () => Promise<boolean>;
    pause: () => boolean;
    resume: () => void;
  };
  disabled: () => boolean;
  fromBot?: (req: IncomingMessage) => boolean;
}

const COLORS = new Set(["green", "blue", "red", "orange", "purple", "cyan", "pink", "yellow", "teal", "coral"]);
const OWNER = /^\/api\/engine-owners\/([\w.@:+-]{1,200})$/;
const CONNECTION_ID = /^[\w.@:+-]{1,200}$/;
const THREAD_ID = /^[\w-]{1,200}$/;
const MAX_SOUL = 24_000;

const text = (value: unknown, max: number): string | undefined | null =>
  value === undefined ? undefined : typeof value === "string" && value.length <= max ? value : null;

/** The create body, checked; an error sentence when it is not one. */
export function parseCreate(body: unknown): { ok: true; input: PersonalBotCreateInput } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Send the Private Bot as a JSON object." };
  const raw = body as Record<string, unknown>;
  const allowed = new Set(["name", "title", "soul", "color", "avatarUrl", "avatarCrop", "mascotBody", "mascotExpression"]);
  const extra = Object.keys(raw).find((key) => !allowed.has(key));
  if (extra) return { ok: false, error: `unsupported field: ${extra}` };
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name || name.length > 60 || /[\r\n]/.test(name)) return { ok: false, error: "Give your Private Bot a name (one line, up to 60 characters)." };
  const nameError = personalBotNameError(name);
  if (nameError) return { ok: false, error: nameError };
  const title = text(raw.title, 200);
  const soul = text(raw.soul, MAX_SOUL);
  const avatarUrl = text(raw.avatarUrl, 500);
  const avatarCrop = text(raw.avatarCrop, 20);
  const mascotBody = text(raw.mascotBody, 40);
  const mascotExpression = text(raw.mascotExpression, 40);
  if (title === null || (title && /[\r\n]/.test(title))) return { ok: false, error: "The title must fit on one line." };
  if (soul === null) return { ok: false, error: "The persona is too long." };
  if (avatarUrl === null || avatarCrop === null || mascotBody === null || mascotExpression === null) return { ok: false, error: "That icon can't be used." };
  if (raw.color !== undefined && (typeof raw.color !== "string" || !COLORS.has(raw.color))) return { ok: false, error: "Choose one of the colours." };
  return {
    ok: true,
    input: {
      name,
      ...(title ? { title: title.trim() } : {}),
      ...(soul ? { soul } : {}),
      ...(typeof raw.color === "string" ? { color: raw.color } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
      ...(avatarCrop ? { avatarCrop } : {}),
      ...(mascotBody ? { mascotBody } : {}),
      ...(mascotExpression ? { mascotExpression } : {}),
    },
  };
}

export function createPersonalBotRoutes(deps: PersonalBotRouteDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    const owner = OWNER.exec(path);
    const personalPath = path === "/api/personal-bot" || path.startsWith("/api/personal-bot/");
    if (!personalPath && !owner && path !== "/api/engine-owners" && path !== "/api/personal-connections") return PASS;
    res.setHeader("cache-control", "no-store");
    if (deps.fromBot?.(req)) return json(res, 403, { error: "Bots cannot change the Private Bot or account owners." });
    if (deps.disabled()) return json(res, 403, { error: "AI accounts are managed by this server's administrator." });
    const isOwner = deps.privateOwner ? deps.privateOwner(auth) : true;
    if (personalPath && !isOwner && !(path === "/api/personal-bot" && method === "GET")) {
      return json(res, 403, { error: "Only the person this Private Bot belongs to can change it." });
    }
    if (method !== "GET" && method !== "DELETE" && !String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
      return json(res, 415, { error: "content-type must be application/json" });
    }

    if (path === "/api/personal-bot") {
      if (method === "GET") {
        await deps.refreshPolicy();
        const view = deps.view();
        // Someone else's Private Bot is not theirs to open or name.
        if (!isOwner && view.botId) {
          const { botId: _hidden, ...rest } = view;
          return json(res, 200, { ...rest, ownedByAnother: true });
        }
        return json(res, 200, view);
      }
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      await deps.refreshPolicy();
      const view = deps.view();
      if (!view.allowed) return json(res, 403, { error: PERSONAL_BOT_REFUSALS.disabled });
      if (view.botId) return json(res, 409, { error: PERSONAL_BOT_REFUSALS.exists });
      const parsed = parseCreate(await readBody(req, 64_000));
      if (!parsed.ok) return json(res, 400, { error: parsed.error });
      const created = await deps.create(parsed.input, auth.kind === "session" && auth.session.email ? { email: auth.session.email } : {});
      if (!created.ok) return json(res, created.status, { error: created.error });
      return json(res, 201, { bot: created.value, view: deps.view() });
    }

    if (path === "/api/personal-bot/company-check") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (!deps.companyCheck) return json(res, 200, { company: false, reasons: [], items: [] });
      const items = parseCompanyCheck(await readBody(req, 512_000));
      if (!items) return json(res, 400, { error: "items must be a list" });
      return json(res, 200, deps.companyCheck(items));
    }

    if (path === "/api/personal-bot/share-to-chibi") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (!deps.shareToChibi) return json(res, 404, { error: "not found" });
      await deps.refreshPolicy();
      if (!deps.view().allowed) return json(res, 403, { error: PERSONAL_BOT_REFUSALS.disabled });
      const body = await readBody(req, 4_096);
      const threadId = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).threadId : undefined;
      if (typeof threadId !== "string" || !THREAD_ID.test(threadId)) return json(res, 400, { error: "threadId must name a Private Bot conversation" });
      const shared = deps.shareToChibi(threadId, { auth, req });
      if (!shared.ok) return json(res, shared.status, { error: shared.error });
      return json(res, 201, shared.value);
    }

    if (path === "/api/personal-bot/settings") {
      if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
      const body = await readBody(req, 4_096);
      const fields = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
      const { useLocalModels, readWorkMemory, chibiLink } = fields;
      if (useLocalModels === undefined && readWorkMemory === undefined && chibiLink === undefined) {
        return json(res, 400, { error: "useLocalModels, readWorkMemory or chibiLink is required" });
      }
      if (useLocalModels !== undefined && typeof useLocalModels !== "boolean") return json(res, 400, { error: "useLocalModels must be true or false" });
      if (readWorkMemory !== undefined && typeof readWorkMemory !== "boolean") return json(res, 400, { error: "readWorkMemory must be true or false" });
      if (chibiLink !== undefined && typeof chibiLink !== "boolean") return json(res, 400, { error: "chibiLink must be true or false" });
      if (chibiLink !== undefined && !deps.setChibiLink) return json(res, 400, { error: "chibiLink is not supported here" });
      if (chibiLink === true) {
        await deps.refreshPolicy();
        if (!deps.view().chibiLinkAllowed) return json(res, 403, { error: PERSONAL_BOT_REFUSALS.chibiLinkManaged });
      }
      if (typeof useLocalModels === "boolean") await deps.setUseLocalModels(useLocalModels);
      if (typeof readWorkMemory === "boolean") await deps.setReadWorkMemory(readWorkMemory);
      if (typeof chibiLink === "boolean") await deps.setChibiLink!(chibiLink);
      return json(res, 200, deps.view());
    }

    if (path.startsWith("/api/personal-bot/pay-per-use/")) {
      const action = path.slice("/api/personal-bot/pay-per-use/".length);
      const none = () => json(res, 409, { error: "Your Private Bot is not waiting on a pay-per-use key right now." });
      if (action === "keep-going" && method === "POST") return deps.payPerUse.keepGoing() ? json(res, 200, { ok: true }) : none();
      if (action === "local" && method === "POST") return (await deps.payPerUse.useLocal()) ? json(res, 200, { ok: true }) : none();
      if (action === "pause" && method === "POST") return deps.payPerUse.pause() ? json(res, 200, { ok: true }) : none();
      if (action === "pause" && method === "DELETE") {
        deps.payPerUse.resume();
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: "not found" });
    }

    if (personalPath) return json(res, 404, { error: "not found" });

    if (path === "/api/engine-owners") {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      return json(res, 200, { owners: await deps.owners() });
    }

    if (owner) {
      if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
      const body = await readBody(req, 4_096);
      const value = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).owner : undefined;
      if (!isEngineOwner(value)) return json(res, 400, { error: "owner must be company or personal" });
      const changed = await deps.setOwner(owner[1]!, value);
      if (!changed.ok) return json(res, changed.status, { error: changed.error });
      return json(res, 200, { owners: changed.value });
    }

    // /api/personal-connections
    if (method === "GET") return json(res, 200, deps.connections());
    if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
    const body = await readBody(req, 4_096);
    const raw = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    if (raw.kind !== "mcpServers" && raw.kind !== "accounts") return json(res, 400, { error: "kind must be mcpServers or accounts" });
    if (typeof raw.id !== "string" || !CONNECTION_ID.test(raw.id)) return json(res, 400, { error: "id must name a connection" });
    if (typeof raw.personal !== "boolean") return json(res, 400, { error: "personal must be true or false" });
    const changed = deps.setConnection(raw.kind, raw.id, raw.personal);
    if (!changed.ok) return json(res, changed.status, { error: changed.error });
    return json(res, 200, changed.value);
  };
}
