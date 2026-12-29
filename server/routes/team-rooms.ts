// Team Rooms (docs/chibitek/team-room-plan.md, server/team-rooms/):
//   GET    /api/team-rooms                          { enabled, status, rooms }
//   POST   /api/team-rooms                          { title } | { title, share: { botId, threadId } }
//   POST   /api/team-rooms/reconnect                sign-in changed: connect again
//   POST   /api/team-rooms/join/preview             { link }
//   POST   /api/team-rooms/join                     { link }
//   DELETE /api/team-rooms/invites/:inviteId        owner turns a link off
//   DELETE /api/team-rooms/bots/:botId              bot owner or room owner
//   PUT    /api/team-rooms/bots/:botId/share        { share?, dailyTurnCap? } bot owner
//   GET    /api/team-rooms/:id                      the room
//   PATCH  /api/team-rooms/:id                      { title } owner
//   POST   /api/team-rooms/:id/archive              owner closes the room
//   POST   /api/team-rooms/:id/messages             { body, clientMsgId? }
//   GET    /api/team-rooms/:id/files/:fileId        a file a message carries
//   POST   /api/team-rooms/:id/read
//   POST   /api/team-rooms/:id/leave
//   PUT    /api/team-rooms/:id/notify               { notify: all | mentions | none }
//   GET    /api/team-rooms/:id/invites              owner: links and who joined through them
//   POST   /api/team-rooms/:id/invites              { expiryDays?, maxUses? } owner
//   DELETE /api/team-rooms/:id/members/:userId      owner removes a person
//   POST   /api/team-rooms/:id/bots                 { botId } "Add my bot"
//   POST   /api/team-rooms/:id/save-to-nexus        { messageId? }
// Behind `features.teamRooms` (on unless set to false): with the flag off every
// route but the GET answers 404 and the GET says { enabled: false }.
import {
  DEFAULT_INVITE_EXPIRY_DAYS, DEFAULT_INVITE_MAX_USES, inviteExpiryDays, inviteMaxUses,
  type InviteExpiryDays, type InviteMaxUses, type SharePolicy,
} from "../../shared/team-rooms.ts";
import { RoomsApiError } from "../team-rooms/backend.ts";
import type { TeamRoomsService, TeamRoomsStatus } from "../team-rooms/service.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface TeamRoomsRouteDeps {
  enabled: () => boolean;
  service: () => TeamRoomsService | null;
  /** Start (or restart) the service as whoever is signed in now. */
  reconnect: () => Promise<TeamRoomsStatus>;
  /** A thread's visible text messages, for Share. Null when the thread or
   * bot does not exist on this install. */
  threadHistory: (botId: string, threadId: string) => { kind: "human" | "bot"; body: string }[] | null;
}

const ID = "([0-9a-f-]{36})";
const ROOM = new RegExp(`^/api/team-rooms/${ID}$`);
const ROOM_ACTION = new RegExp(`^/api/team-rooms/${ID}/(archive|messages|read|leave|notify|invites|bots|save-to-nexus)$`);
const ROOM_FILE = new RegExp(`^/api/team-rooms/${ID}/files/${ID}$`);
const ROOM_MEMBER = new RegExp(`^/api/team-rooms/${ID}/members/${ID}$`);
const INVITE = new RegExp(`^/api/team-rooms/invites/${ID}$`);
const BOT = new RegExp(`^/api/team-rooms/bots/${ID}$`);
const BOT_SHARE = new RegExp(`^/api/team-rooms/bots/${ID}/share$`);
const LOCAL_ID = /^[\w.@:+-]{1,200}$/;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function createTeamRoomsRoutes(deps: TeamRoomsRouteDeps): RouteHandler {
  return async ({ req, res, path, method, json, readBody }) => {
    if (path !== "/api/team-rooms" && !path.startsWith("/api/team-rooms/")) return PASS;

    if (!deps.enabled()) {
      if (path === "/api/team-rooms" && method === "GET") return json(res, 200, { enabled: false });
      return json(res, 404, { error: "Team Rooms are off on this computer.", code: "disabled" });
    }

    const fail = (error: unknown) => {
      if (error instanceof RoomsApiError) return json(res, error.status || 503, { error: error.message, code: error.code });
      const status = (error as { status?: number }).status;
      if (status && status >= 400 && status < 500) return json(res, status, { error: (error as Error).message });
      console.warn(`[team-rooms] ${method} ${path}: ${(error as Error).message}`);
      return json(res, 500, { error: "Team Rooms hit a problem. Try again.", code: "backend" });
    };

    try {
      if (path === "/api/team-rooms/reconnect" && method === "POST") {
        const status = await deps.reconnect();
        return json(res, 200, { enabled: true, status, rooms: deps.service()?.list() ?? [] });
      }

      const service = deps.service();
      if (path === "/api/team-rooms" && method === "GET") {
        return json(res, 200, {
          enabled: true,
          status: service?.currentStatus() ?? { state: "signed_out" },
          rooms: service?.list() ?? [],
          defaults: { expiryDays: DEFAULT_INVITE_EXPIRY_DAYS, maxUses: DEFAULT_INVITE_MAX_USES },
        });
      }
      if (!service || service.currentStatus().state !== "ready") {
        return json(res, 401, { error: "Sign in to chieOS to use Team Rooms.", code: "not_signed_in" });
      }

      if (path === "/api/team-rooms" && method === "POST") {
        const body = record(await readBody(req, 16_000));
        const title = typeof body.title === "string" ? body.title : "";
        if (body.kind !== undefined && body.kind !== "channel" && body.kind !== "room") return json(res, 400, { error: "Unknown room type.", code: "bad_request" });
        if (body.kind === "channel" && body.share !== undefined) return json(res, 400, { error: "Channels start without private conversation history.", code: "bad_request" });
        const share = record(body.share);
        if (body.share !== undefined) {
          const botId = typeof share.botId === "string" && LOCAL_ID.test(share.botId) ? share.botId : null;
          const threadId = typeof share.threadId === "string" && LOCAL_ID.test(share.threadId) ? share.threadId : null;
          if (!botId || !threadId) return json(res, 400, { error: "Choose a conversation to share.", code: "bad_request" });
          const history = deps.threadHistory(botId, threadId);
          if (!history) return json(res, 404, { error: "That conversation is not on this computer.", code: "not_found" });
          return json(res, 200, await service.createRoom({ title, share: { localBotId: botId, threadId, history } }));
        }
        return json(res, 200, await service.createRoom({ title, ...(body.kind === "channel" ? { kind: "channel" as const } : {}) }));
      }

      if (path === "/api/team-rooms/join/preview" && method === "POST") {
        const body = record(await readBody(req, 4_096));
        return json(res, 200, await service.preview(typeof body.link === "string" ? body.link : ""));
      }
      if (path === "/api/team-rooms/join" && method === "POST") {
        const body = record(await readBody(req, 4_096));
        return json(res, 200, await service.join(typeof body.link === "string" ? body.link : ""));
      }

      let match = INVITE.exec(path);
      if (match && method === "DELETE") {
        await service.revokeInvite(match[1]!);
        return json(res, 200, { ok: true });
      }
      match = BOT_SHARE.exec(path);
      if (match && method === "PUT") {
        const body = record(await readBody(req, 4_096));
        const share = record(body.share) as Partial<SharePolicy>;
        await service.setShare(match[1]!, {
          share,
          ...(typeof body.dailyTurnCap === "number" ? { dailyTurnCap: body.dailyTurnCap } : {}),
        });
        return json(res, 200, { ok: true });
      }
      match = BOT.exec(path);
      if (match && method === "DELETE") {
        await service.removeBot(match[1]!);
        return json(res, 200, { ok: true });
      }
      match = ROOM_MEMBER.exec(path);
      if (match && method === "DELETE") {
        await service.removeMember(match[1]!, match[2]!);
        return json(res, 200, { ok: true });
      }
      match = ROOM_FILE.exec(path);
      if (match && method === "GET") {
        const { file, bytes } = await service.openFile(match[1]!, match[2]!);
        // Only a picture is shown in place. Anything else is somebody else's
        // file, so the browser saves it and never runs it.
        const shown = /^image\/(png|jpeg|gif|webp)$/.test(file.mime);
        res.writeHead(200, {
          "content-type": shown ? file.mime : "application/octet-stream",
          "content-length": bytes.length,
          "content-disposition": `${shown ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name.replace(/[\ud800-\udfff]/gu, "_")).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
          "x-content-type-options": "nosniff",
          "cache-control": "private, max-age=3600",
        });
        res.end(bytes);
        return;
      }
      match = ROOM.exec(path);
      if (match) {
        const roomId = match[1]!;
        if (method === "GET") {
          const detail = service.detail(roomId);
          return detail ? json(res, 200, detail) : json(res, 404, { error: "Room not found.", code: "not_found" });
        }
        if (method === "PATCH") {
          const body = record(await readBody(req, 4_096));
          await service.renameRoom(roomId, typeof body.title === "string" ? body.title : "");
          return json(res, 200, { ok: true });
        }
        return PASS;
      }
      match = ROOM_ACTION.exec(path);
      if (!match) return PASS;
      const roomId = match[1]!;
      const action = match[2]!;
      if (action === "archive" && method === "POST") {
        await service.archiveRoom(roomId);
        return json(res, 200, { ok: true });
      }
      if (action === "messages" && method === "POST") {
        const body = record(await readBody(req, 64_000));
        const clientMsgId = typeof body.clientMsgId === "string" && /^[\w-]{1,100}$/.test(body.clientMsgId) ? body.clientMsgId : undefined;
        await service.post(roomId, typeof body.body === "string" ? body.body : "", clientMsgId);
        return json(res, 200, { ok: true });
      }
      if (action === "read" && method === "POST") {
        await service.markRead(roomId);
        return json(res, 200, { ok: true });
      }
      if (action === "leave" && method === "POST") {
        await service.leave(roomId);
        return json(res, 200, { ok: true });
      }
      if (action === "notify" && method === "PUT") {
        const body = record(await readBody(req, 1_024));
        const notify = body.notify === "all" || body.notify === "none" ? body.notify : "mentions";
        await service.setNotify(roomId, notify);
        return json(res, 200, { ok: true });
      }
      if (action === "invites" && method === "GET") {
        return json(res, 200, await service.invites(roomId));
      }
      if (action === "invites" && method === "POST") {
        const body = record(await readBody(req, 1_024));
        const expiryDays: InviteExpiryDays = inviteExpiryDays(body.expiryDays);
        const maxUses: InviteMaxUses = inviteMaxUses(body.maxUses);
        return json(res, 200, await service.createInvite(roomId, { expiryDays, maxUses }));
      }
      if (action === "bots" && method === "POST") {
        const body = record(await readBody(req, 1_024));
        const botId = typeof body.botId === "string" && LOCAL_ID.test(body.botId) ? body.botId : "";
        await service.addBot(roomId, botId);
        return json(res, 200, { ok: true });
      }
      if (action === "save-to-nexus" && method === "POST") {
        const body = record(await readBody(req, 1_024));
        await service.saveToNexus(roomId, typeof body.messageId === "string" ? body.messageId : undefined);
        return json(res, 200, { ok: true });
      }
      return PASS;
    } catch (error) {
      return fail(error);
    }
  };
}
