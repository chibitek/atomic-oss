// Settings > Memory (server/nexus-memory):
//   GET    /api/nexus-memory                    settings, lock, HIPAA, and the outbox status
//   PUT    /api/nexus-memory/settings           { alwaysSave?, saveMedia?, mediaMaxMb?, readBack? }
//   POST   /api/nexus-memory/flush              send queued writes now
//   GET    /api/nexus-memory/items?scope=       what Nexus remembers (work, personal or all)
//   DELETE /api/nexus-memory/items/:kind/:id    forget one memory or file
// First-connect memory-import offer (server/nexus-memory/import-offer.ts):
//   GET    /api/nexus-memory/import-offer       what to show: nothing, a sign-in prompt, or the offer
//   POST   /api/nexus-memory/import-offer       { answer: "import" | "decline" }
// Bot settings > Memory (one bot):
//   GET    /api/nexus-memory/bots/:botId                  where its memory lives, the account, its PAW layers
//   GET    /api/nexus-memory/bots/:botId/memories?q=      its recent (or matching) Nexus memories
//   PATCH  /api/nexus-memory/bots/:botId/memories/:id     { title?, content? } edit one
//   DELETE /api/nexus-memory/bots/:botId/memories/:id     forget one
// Admin scope (not in CLIENT_ALLOW) and refused to a bot's capability token:
// only the person decides what Nexus keeps.
import type { IncomingMessage } from "node:http";

import type { BotMemoryItem, BotMemoryView, MemoryBot } from "../nexus-memory/index.ts";
import type { ImportOfferState } from "../nexus-memory/import-offer.ts";
export { NexusImportOffer } from "../nexus-memory/import-offer.ts";
import type { PawBotView } from "../paw/service.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface NexusMemorySettingsPatch {
  alwaysSave?: boolean;
  saveMedia?: boolean;
  mediaMaxMb?: number;
  readBack?: boolean;
}

export interface NexusMemoryRouteDeps {
  status: () => Record<string, unknown> & { locked: boolean };
  refreshPolicy: () => Promise<void>;
  save: (patch: NexusMemorySettingsPatch) => void;
  flush: () => Promise<number>;
  items: (scope: "work" | "personal" | "all") => Promise<{ memories: unknown[]; files: unknown[] }>;
  forget: (kind: "memory" | "file", id: string) => Promise<void>;
  fromBot?: (req: IncomingMessage) => boolean;
  /** The first-connect offer. Absent: those routes answer 404. */
  importOffer?: { check: () => Promise<ImportOfferState>; answer: (answer: "import" | "decline") => Promise<{ ok: true }> };
  /** Bot settings > Memory. Absent: those routes answer 404. */
  bots?: {
    find: (botId: string) => MemoryBot | null;
    view: (bot: MemoryBot) => BotMemoryView;
    /** Who Nexus writes as: the person signed in on this computer, and the
     * organization only from a verified identity (never PAW's org layer). */
    account: () => { email: string; organization: string };
    paw: (bot: MemoryBot) => PawBotView;
    memories: (bot: MemoryBot, query: string) => Promise<BotMemoryItem[]>;
    edit: (bot: MemoryBot, id: string, patch: { title?: string; content?: string }) => Promise<BotMemoryItem>;
    forget: (bot: MemoryBot, id: string) => Promise<void>;
  };
}

const BOT = /^\/api\/nexus-memory\/bots\/([\w-]{1,128})(\/memories(?:\/([0-9a-fA-F-]{36}))?)?$/;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const ITEM = /^\/api\/nexus-memory\/items\/(memory|file)\/([0-9a-fA-F-]{36})$/;

/** The settings body, checked; an error sentence when it is not one. */
export function parseSettings(body: unknown): { ok: true; patch: NexusMemorySettingsPatch } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Send the Memory settings as a JSON object." };
  const raw = body as Record<string, unknown>;
  const allowed = new Set(["alwaysSave", "saveMedia", "mediaMaxMb", "readBack"]);
  const extra = Object.keys(raw).find((key) => !allowed.has(key));
  if (extra) return { ok: false, error: `unsupported field: ${extra}` };
  const patch: NexusMemorySettingsPatch = {};
  for (const key of ["alwaysSave", "saveMedia", "readBack"] as const) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== "boolean") return { ok: false, error: `${key} must be true or false` };
    patch[key] = raw[key] as boolean;
  }
  if (raw.mediaMaxMb !== undefined) {
    if (typeof raw.mediaMaxMb !== "number" || !Number.isInteger(raw.mediaMaxMb) || raw.mediaMaxMb < 1 || raw.mediaMaxMb > 25) {
      return { ok: false, error: "mediaMaxMb must be a whole number from 1 to 25" };
    }
    patch.mediaMaxMb = raw.mediaMaxMb;
  }
  return { ok: true, patch };
}

export function createNexusMemoryRoutes(deps: NexusMemoryRouteDeps): RouteHandler {
  return async ({ req, res, url, path, method, json, readBody }) => {
    if (path !== "/api/nexus-memory" && !path.startsWith("/api/nexus-memory/")) return PASS;
    res.setHeader("cache-control", "no-store");
    if (deps.fromBot?.(req)) return json(res, 403, { error: "Bots cannot change what Nexus keeps." });
    if (method !== "GET" && method !== "DELETE" && method !== "POST" && !String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
      return json(res, 415, { error: "content-type must be application/json" });
    }

    if (path === "/api/nexus-memory") {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      await deps.refreshPolicy();
      return json(res, 200, deps.status());
    }

    if (path === "/api/nexus-memory/settings") {
      if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
      const parsed = parseSettings(await readBody(req, 4_096));
      if (!parsed.ok) return json(res, 400, { error: parsed.error });
      await deps.refreshPolicy();
      if (parsed.patch.alwaysSave === false && deps.status().locked) {
        return json(res, 403, { error: "Your organization keeps Always save to Nexus on." });
      }
      deps.save(parsed.patch);
      return json(res, 200, deps.status());
    }

    if (path === "/api/nexus-memory/import-offer") {
      const offer = deps.importOffer;
      if (!offer) return json(res, 404, { error: "not found" });
      if (method === "GET") return json(res, 200, await offer.check());
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const body = await readBody(req, 1_024) as Record<string, unknown> | null;
      const answer = body && typeof body === "object" && !Array.isArray(body) ? body.answer : undefined;
      if (answer !== "import" && answer !== "decline") return json(res, 400, { error: 'answer must be "import" or "decline"' });
      return json(res, 200, await offer.answer(answer));
    }

    if (path === "/api/nexus-memory/flush") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const sent = await deps.flush();
      return json(res, 200, { sent, ...deps.status() });
    }

    if (path === "/api/nexus-memory/items") {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      const raw = url.searchParams.get("scope") ?? "all";
      const scope = raw === "work" || raw === "personal" ? raw : raw === "all" ? "all" : null;
      if (!scope) return json(res, 400, { error: "scope must be work, personal or all" });
      try {
        return json(res, 200, await deps.items(scope));
      } catch (error) {
        return json(res, 503, { error: error instanceof Error ? error.message : String(error) });
      }
    }

    const botMatch = BOT.exec(path);
    if (botMatch) {
      const bots = deps.bots;
      const bot = bots?.find(botMatch[1]!);
      if (!bots || !bot) return json(res, 404, { error: "no such bot" });
      if (!botMatch[2]) {
        if (method !== "GET") return json(res, 405, { error: "method not allowed" });
        await deps.refreshPolicy();
        const view = bots.view(bot);
        return json(res, 200, { nexus: view, account: view.state === "connected" ? bots.account() : null, paw: bots.paw(bot) });
      }
      const id = botMatch[3];
      try {
        if (!id) {
          if (method !== "GET") return json(res, 405, { error: "method not allowed" });
          return json(res, 200, { memories: await bots.memories(bot, (url.searchParams.get("q") ?? "").slice(0, 300)) });
        }
        if (method === "DELETE") {
          await bots.forget(bot, id);
          return json(res, 200, { ok: true });
        }
        if (method === "PATCH") {
          const body = await readBody(req, 64_000) as Record<string, unknown> | null;
          const patch: { title?: string; content?: string } = {};
          if (typeof body?.title === "string") patch.title = body.title;
          if (typeof body?.content === "string") patch.content = body.content;
          if (patch.title === undefined && patch.content === undefined) return json(res, 400, { error: "send { title } or { content }" });
          if (patch.content !== undefined && !patch.content.trim()) return json(res, 400, { error: "A memory needs some text. To remove it, use Forget." });
          return json(res, 200, { memory: await bots.edit(bot, id, patch) });
        }
        return json(res, 405, { error: "method not allowed" });
      } catch (error) {
        return json(res, /scope/.test(errorText(error)) ? 403 : 503, { error: errorText(error) });
      }
    }

    const item = ITEM.exec(path);
    if (item) {
      if (method !== "DELETE") return json(res, 405, { error: "method not allowed" });
      try {
        await deps.forget(item[1] as "memory" | "file", item[2]!);
        return json(res, 200, { ok: true });
      } catch (error) {
        return json(res, 503, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    return json(res, 404, { error: "not found" });
  };
}
