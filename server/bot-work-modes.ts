// Atomic Engineering, 2026-10-31. Per-bot composer modes and paired confirmation.
// Pending confirmations exist only in memory; restarting never commits one.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { writeFileAtomic } from "./atomic.ts";
import type { Store } from "./store.ts";
import type { RequestAuth } from "./request-auth.ts";
import { approvalModeForOrigin } from "./auto-approve.ts";
import { PASS, type RouteHandler } from "./routes/table.ts";
import { approvalModeFor, supportsApprovalMode, type ApprovalMode } from "../shared/approval-mode.ts";

export const WORK_MODES = ["plan", "ask", "edits", "full"] as const;
export type WorkMode = typeof WORK_MODES[number];
const valid = (value: unknown): value is WorkMode => WORK_MODES.includes(value as WorkMode);
type Selection = { mode: WorkMode; sessionId: string };
export class BotWorkModes {
  private selections: Record<string, Selection> = {};
  private allowed: WorkMode[] = [...WORK_MODES];
  private pending = new Map<string, { botId: string; mode: WorkMode; sessionId: string; expiresAt: number; revision: string }>();
  private file: string;
  constructor(file: string) {
    this.file = file;
    if (!existsSync(file)) return;
    try {
      const data = JSON.parse(readFileSync(file, "utf8"));
      if (Array.isArray(data.allowed)) this.allowed = ["ask", ...data.allowed.filter((mode: unknown) => valid(mode) && mode !== "ask")];
      for (const [id, entry] of Object.entries(data.selections ?? {})) {
        const item = entry as Selection;
        if (item && valid(item.mode) && typeof item.sessionId === "string") this.selections[id] = item;
      }
    } catch { this.allowed = ["ask"]; }
  }
  private save() { writeFileAtomic(this.file, JSON.stringify({ allowed: this.allowed, selections: this.selections })); }
  selected(botId: string): WorkMode | undefined { return this.selections[botId]?.mode; }
  availability(drivers: Array<string | undefined>) {
    return WORK_MODES.filter(mode => this.allowed.includes(mode) && drivers.length > 0 && drivers.every(driver => supportsApprovalMode(driver, mode)));
  }
  settings() { return { allowed: this.allowed }; }
  permits(mode: ApprovalMode) { return mode === "plan" || !valid(mode) || this.allowed.includes(mode); }
  expired(live: (id: string) => boolean) {
    return [...new Set(Object.values(this.selections).filter(item => item.mode !== "ask" && !companionOwned(item.sessionId) && !live(item.sessionId)).map(item => item.sessionId))].flatMap(id => this.revoke(id));
  }
  configure(modes: unknown) {
    if (!Array.isArray(modes) || !modes.every(valid)) throw new Error("Invalid available modes");
    this.allowed = [...new Set<WorkMode>(["ask", ...modes])];
    const changed = Object.keys(this.selections).filter(id => this.selections[id].mode !== "plan" && !this.allowed.includes(this.selections[id].mode));
    for (const id of changed) this.selections[id].mode = "ask";
    this.pending.clear(); this.save(); return changed;
  }
  set(botId: string, mode: WorkMode, sessionId: string) {
    this.selections[botId] = { mode, sessionId };
    for (const [id, item] of this.pending) if (item.botId === botId) this.pending.delete(id);
    this.save();
  }
  request(botId: string, mode: WorkMode, sessionId: string, revision: string) {
    for (const [id, item] of this.pending) if (item.botId === botId || item.expiresAt <= Date.now()) this.pending.delete(id);
    const nonce = randomUUID(), expiresAt = Date.now() + 120_000;
    this.pending.set(nonce, { botId, mode, sessionId, revision, expiresAt });
    return { nonce, expiresAt, mode, botId };
  }
  confirm(nonce: string, botId: string, mode: WorkMode, sessionId: string, revision: string) {
    const item = this.pending.get(nonce);
    if (!item || item.botId !== botId || item.mode !== mode || item.sessionId !== sessionId || item.revision !== revision || item.expiresAt <= Date.now()) return false;
    this.pending.delete(nonce); this.set(botId, mode, sessionId); return true;
  }
  revoke(sessionId: string) {
    const ids = Object.keys(this.selections).filter(id => this.selections[id].sessionId === sessionId);
    for (const id of ids) if (this.selections[id].mode !== "plan") this.selections[id].mode = "ask";
    for (const [id, item] of this.pending) if (item.sessionId === sessionId) this.pending.delete(id);
    if (ids.length) this.save(); return ids.filter(id => this.selections[id].mode !== "plan");
  }
}
/** The paired device a mode selection belongs to, or undefined when the caller may not change modes.
 *  A phone paired through the desktop companion reaches the server as a loopback relay carrying its
 *  device id; the sidecar authenticates that device on every request, so it is as paired as a bearer. */
export function pairedModeOwner(auth: RequestAuth, desktopManaged: boolean): string | undefined {
  if (!desktopManaged) return undefined;
  if (auth.kind === "loopback") return auth.device && auth.trust !== "service" ? `companion:${auth.device}` : undefined;
  return auth.kind === "session" && auth.via === "bearer" && auth.scopes.includes("admin") ? auth.session.id : undefined;
}
export const pairedModeAuthority = (auth: RequestAuth, desktopManaged: boolean) => pairedModeOwner(auth, desktopManaged) !== undefined;
/** Companion devices have no server session to expire; the desktop revokes them at its sidecar. */
const companionOwned = (id: string) => id.startsWith("companion:");
export function createBotWorkModeRoutes(deps: {
  modes: BotWorkModes;
  desktopManaged: boolean;
  live: (id: string) => boolean;
  bot: (id: string) => { busy: boolean; revision: string; drivers: Array<string | undefined>; current: ApprovalMode } | undefined;
  stop: (id: string) => Promise<void>;
  apply: (id: string, mode: WorkMode, preservePlan?: boolean) => void;
  affected: (allowed: string[]) => string[];
  changed: (id: string) => void;
}): RouteHandler {
  return async ({ path, method, auth, req, res, readBody, json }) => {
    const settings = path === "/api/work-modes";
    const match = /^\/api\/bots\/([\w-]+)\/work-mode$/.exec(path);
    if (!settings && !match) return PASS;
    const owner = pairedModeOwner(auth, deps.desktopManaged);
    const live = (id: string) => companionOwned(id) || deps.live(id);
    if (!owner || !live(owner)) return json(res, 403, { error: "Mode changes require an Administrator's paired device connected to the desktop app." });
    const body = method === "POST" || method === "PUT" ? await readBody(req) : {};
    if (!live(owner)) return json(res, 403, { error: "Pairing expired" });
    if (settings) {
      if (method === "GET") return json(res, 200, deps.modes.settings());
      if (method !== "PUT") return json(res, 405, { error: "Method not allowed" });
      try {
        if (!Array.isArray(body.allowed) || !body.allowed.every(valid)) return json(res, 400, { error: "Invalid available modes" });
        const affected = deps.affected(["ask", ...body.allowed]);
        const ids = [...new Set([...affected, ...deps.modes.configure(body.allowed)])];
        for (const id of ids) { deps.modes.set(id, "ask", owner); deps.apply(id, "ask", true); await deps.stop(id); deps.changed(id); }
        return json(res, 200, deps.modes.settings());
      } catch { return json(res, 400, { error: "Could not change available modes" }); }
    }
    const id = match![1], bot = deps.bot(id);
    if (!bot) return json(res, 404, { error: "No such bot" });
    const status = () => ({ current: deps.bot(id)?.current ?? "ask", available: deps.modes.availability(bot.drivers) });
    if (method === "GET") return json(res, 200, status());
    if (method !== "POST") return json(res, 405, { error: "Method not allowed" });
    if (!valid(body.mode)) return json(res, 400, { error: "Invalid mode" });
    if (body.mode !== "ask" && !deps.modes.availability(bot.drivers).includes(body.mode)) return json(res, 409, { error: "This mode is unavailable in Settings or on this engine." });
    if (bot.current === "plan" && body.mode !== "plan") {
      if (bot.busy) return json(res, 409, { error: "Stop planning before approving the plan." });
      if (typeof body.nonce !== "string") return json(res, 200, { ...status(), confirmation: deps.modes.request(id, body.mode, owner, bot.revision) });
      if (body.mode === "ask" && !deps.modes.confirm(body.nonce, id, "ask", owner, bot.revision)) return json(res, 409, { error: "Plan confirmation expired or changed." });
    }
    if (body.mode === "ask") {
      deps.modes.set(id, "ask", owner); deps.apply(id, "ask"); await deps.stop(id); deps.changed(id);
      return json(res, 200, status());
    }
    if (bot.busy) return json(res, 409, { error: "Stop this bot's active threads before changing mode." });
    if (!deps.modes.availability(bot.drivers).includes(body.mode)) return json(res, 409, { error: "This mode is unavailable in Settings or on one of this bot's engines." });
    if (body.mode === "plan") {
      deps.modes.set(id, "plan", owner); deps.apply(id, "plan"); deps.changed(id); return json(res, 200, status());
    }
    if (typeof body.nonce !== "string") return json(res, 200, { ...status(), confirmation: deps.modes.request(id, body.mode, owner, bot.revision) });
    if (!deps.modes.confirm(body.nonce, id, body.mode, owner, bot.revision)) return json(res, 409, { error: "This confirmation expired or the bot changed. Choose the mode again." });
    deps.apply(id, body.mode); deps.changed(id); return json(res, 200, status());
  };
}

export function ownBotApprovalMode(bot: Parameters<typeof approvalModeFor>[0], driver: string | undefined, peerInitiated: boolean, permitted = true): ApprovalMode {
  if (!permitted) return "ask";
  const mode = approvalModeForOrigin(approvalModeFor(bot), { peerInitiated });
  if (mode === "plan") return mode;
  return supportsApprovalMode(driver, mode) ? mode : "ask";
}
export function legacyGodModeCovers(bot: { threadId: string; approvalMode?: ApprovalMode; approvalGrant?: { threadOnly?: boolean; threadId?: string } }, active: boolean, overridden: boolean): boolean {
  if (!active || overridden || approvalModeFor(bot) === "plan") return false;
  const grant = bot.approvalGrant;
  return !(grant && !(grant.threadOnly && grant.threadId !== bot.threadId));
}

export function dispatchWorkMode(mode: ApprovalMode, driver: string | undefined): ApprovalMode {
  if (mode === "plan" && !supportsApprovalMode(driver, mode)) throw new Error("This engine cannot enforce Plan. Choose Ask in the mode picker first.");
  return mode;
}

/** Recovery lowers elevated targets without implicitly approving any Plan. */
export function trustedPlanTransitionAllowed(mode: ApprovalMode, approved: boolean, scope: {
  bot: ApprovalMode; thread?: ApprovalMode; threads: ApprovalMode[]; threadOnly: boolean; allThreads: boolean;
}): boolean {
  if (mode === "plan" || approved || (scope.allThreads && mode === "ask")) return true;
  const targets = scope.threadOnly ? [scope.thread] : scope.allThreads ? [scope.bot, ...scope.threads] : [scope.bot, scope.thread];
  return !targets.includes("plan");
}

export function trustedPlanChangeForStore(store: Store, botId: string, mode: ApprovalMode, message: Record<string, unknown>): boolean {
  const target = typeof message.threadId === "string" ? store.projectBotForTask(botId, message.threadId) : null;
  return trustedPlanTransitionAllowed(mode, message.approvePlan === true, {
    bot: approvalModeFor(store.bot(botId)!), thread: target ? approvalModeFor(target) : undefined,
    threadOnly: message.threadOnly === true, allThreads: message.allThreads === true,
    threads: store.tasks(botId).map(task => approvalModeFor(store.projectBotForTask(botId, task.threadId)!)),
  });
}

export function invalidAllThreadScope(mode: ApprovalMode, message: Record<string, unknown>): boolean {
  return message.allThreads !== undefined && (typeof message.allThreads !== "boolean" ||
    (message.allThreads && (message.threadId !== undefined || message.threadOnly === true ||
      message.modelSelection !== undefined || message.updateBotDefault !== undefined ||
      (mode !== "full" && mode !== "ask"))));
}
