// Wires Team Rooms into this install (server/index.ts builds one): the
// install id, the rooms service as the Stiki sign-in comes and goes, and how
// a room turn runs as an ordinary turn of the owner's bot in a local thread,
// so engines, the owner's ladder, failover, approvals and the usage ledger
// all apply unchanged. The thread is marked as a room turn while it runs;
// startTurn then applies server/team-rooms/turn.ts to it.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { onStikiSessionChange, setStikiSessionSource, stikiSession, type StikiIdentity } from "../stiki-session.ts";
import { ChannelInstallation } from "./installation.ts";
import { RoomsBackend } from "./backend.ts";
import { TeamRoomsService, type LocalBot, type RoomTurnOutcome, type RoomTurnRun, type TeamRoomsNotification, type TeamRoomsStatus } from "./service.ts";
import type { RoomTurnRestriction } from "./turn.ts";

/** Longest a room turn may take before the room is told it did not finish. */
export const ROOM_TURN_TIMEOUT_MS = 30 * 60_000;

export interface ActiveRoomTurn extends RoomTurnRestriction {
  /** The turn text: the room's conversation and the ask. */
  text: string;
  requestedBy: string;
}

export interface TeamRoomsHostDeps {
  dataDir: string;
  enabled: () => boolean;
  localBots: () => LocalBot[];
  /** Create a thread for a bot (not activated); null when the bot is gone. */
  createThread: (botId: string, title: string) => string | null;
  threadExists: (botId: string, threadId: string) => boolean;
  /** Delete a bot's local Team Room conversation (leaving the room). */
  deleteThread: (botId: string, threadId: string) => void;
  /** Start a turn in that thread; resolves when admitted. */
  startTurn: (botId: string, threadId: string, text: string, onDispatchError: (message: string) => void) => Promise<void>;
  /** The bot's last text reply in the thread since `since` (epoch ms). */
  replySince: (threadId: string, since: number) => string;
  notify: (notification: TeamRoomsNotification) => void;
  changed: (roomId: string | null) => void;
  saveToNexus?: (input: { roomTitle: string; text: string; link: string }) => Promise<void>;
  backend?: RoomsBackend;
  realtime?: boolean;
}

interface Settle {
  resolve: (ok: boolean) => void;
  usage: { input: number; output: number; costUsd: number | null; engines: string[] };
}

export class TeamRoomsHost {
  /** threadId -> the room turn running there (read by startTurn). */
  readonly active = new Map<string, ActiveRoomTurn>();
  private readonly settles = new Map<string, Settle>();
  private readonly chains = new Map<string, Promise<unknown>>();
  private svc: TeamRoomsService | null = null;
  readonly installId: string;
  private readonly backend: RoomsBackend;
  private readonly installation: ChannelInstallation;

  private readonly deps: TeamRoomsHostDeps;

  constructor(deps: TeamRoomsHostDeps) {
    this.deps = deps;
    this.installId = loadInstallId(deps.dataDir);
    this.installation = new ChannelInstallation(deps.dataDir, this.installId, stikiSession);
    this.backend = deps.backend ?? new RoomsBackend({
      url: process.env.ATOMIC_ROOMS_URL || undefined,
      key: process.env.ATOMIC_ROOMS_KEY || undefined,
      stikiToken: () => stikiSession().accessToken(),
    });
    onStikiSessionChange(() => { if (this.deps.enabled()) void this.reconnect(); });
    installTestSession();
  }

  service(): TeamRoomsService | null {
    return this.svc;
  }

  /** Connect when the feature is on; a no-op when signed out. */
  async start(): Promise<TeamRoomsStatus> {
    if (!this.deps.enabled()) return { state: "signed_out" };
    if (!this.svc) {
      this.svc = new TeamRoomsService({
        dataDir: this.deps.dataDir,
        backend: this.backend,
        installId: this.installId,
        device: process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "linux",
        localBots: this.deps.localBots,
        channelProof: (botId) => this.installation.proof(botId),
        runTurn: (run) => this.runTurn(run),
        notify: this.deps.notify,
        changed: this.deps.changed,
        forgotRoom: (roomId) => this.forgetThreads(roomId),
        ...(this.deps.saveToNexus ? { saveToNexus: this.deps.saveToNexus } : {}),
        ...(this.deps.realtime === false ? { realtime: false } : {}),
        // Tests against a fake backend on this machine poll quickly.
        ...(loopbackUrl(process.env.ATOMIC_ROOMS_URL) && Number(process.env.OMB_TEST_ROOMS_POLL_MS) > 0
          ? { pollMs: Number(process.env.OMB_TEST_ROOMS_POLL_MS), realtime: false } : {}),
      });
    }
    return this.svc.start();
  }

  async reconnect(): Promise<TeamRoomsStatus> {
    if (!this.svc) return this.start();
    return this.svc.restart();
  }

  stop(): void {
    this.svc?.stop();
  }

  /** Called from the turn.completed fold for every thread. */
  turnSettled(threadId: string, ok: boolean): void {
    this.settles.get(threadId)?.resolve(ok);
  }

  /** Called when a usage row is booked; returns the room tag for the row. */
  usageBooked(threadId: string, row: { input: number; output: number; costUsd: number | null; instanceId: string; model: string }): { roomId: string; requestedBy: string } | undefined {
    const active = this.active.get(threadId);
    if (!active) return undefined;
    const settle = this.settles.get(threadId);
    if (settle) {
      settle.usage.input += row.input;
      settle.usage.output += row.output;
      if (typeof row.costUsd === "number") settle.usage.costUsd = (settle.usage.costUsd ?? 0) + row.costUsd;
      settle.usage.engines.push(`${row.instanceId}:${row.model}`);
    }
    return { roomId: active.roomId, requestedBy: active.requestedBy };
  }

  approvalOpened(threadId: string, requestId: string, summary: string, actionHash: string): void {
    if (this.active.has(threadId)) void this.svc?.approvalOpened(threadId, requestId, summary, actionHash);
  }

  approvalResolved(threadId: string, requestId: string, approved: boolean): void {
    if (this.active.has(threadId)) void this.svc?.approvalResolved(threadId, requestId, approved);
  }

  /** One room turn at a time per bot per room; others wait their turn. */
  private runTurn(run: RoomTurnRun): Promise<RoomTurnOutcome> {
    const key = `${run.restriction.roomId}:${run.localBotId}`;
    const previous = this.chains.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.runOne(run));
    this.chains.set(key, next);
    void next.finally(() => { if (this.chains.get(key) === next) this.chains.delete(key); });
    return next;
  }

  private async runOne(run: RoomTurnRun): Promise<RoomTurnOutcome> {
    const threadId = this.threadFor(run.restriction.roomId, run.localBotId, run.restriction.roomTitle);
    if (!threadId) return { ok: false, reply: "", error: "the bot is no longer on its owner's computer" };
    const requestedBy = run.restriction.requestedByOwner ? "owner" : run.restriction.requestedByName;
    this.active.set(threadId, { ...run.restriction, text: run.text, requestedBy });
    this.svc?.bindTurnThread(threadId, run.restriction);
    const startedAt = Date.now();
    let failed: string | undefined;
    const usage = { input: 0, output: 0, costUsd: null as number | null, engines: [] as string[] };
    const settled = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), ROOM_TURN_TIMEOUT_MS);
      (timer as { unref?: () => void }).unref?.();
      this.settles.set(threadId, { usage, resolve: (ok) => { clearTimeout(timer); resolve(ok); } });
    });
    try {
      await this.deps.startTurn(run.localBotId, threadId, run.text, (message) => {
        failed = message;
        this.settles.get(threadId)?.resolve(false);
      });
      const ok = await settled;
      if (failed) return { ok: false, reply: "", error: failed };
      const reply = this.deps.replySince(threadId, startedAt);
      return ok
        ? { ok: true, reply, usage: { input: usage.input, output: usage.output, cost_usd: usage.costUsd, engines: usage.engines } }
        : { ok: false, reply, error: "the turn did not finish" };
    } catch (error) {
      return { ok: false, reply: "", error: error instanceof Error ? error.message : String(error) };
    } finally {
      this.settles.delete(threadId);
      this.active.delete(threadId);
      this.svc?.unbindTurnThread(threadId);
    }
  }

  /** Whether a local thread is (or was) a bot's Team Room conversation. */
  isRoomThread(threadId: string): boolean {
    if (this.active.has(threadId)) return true;
    return Object.values(this.readThreads()).includes(threadId);
  }

  /** Leaving a room deletes the bots' local conversations for it, so no
   * copy of the room stays on this computer (plan 3.3 item 5). */
  private forgetThreads(roomId: string): void {
    const map = this.readThreads();
    let changed = false;
    for (const [key, threadId] of Object.entries(map)) {
      if (!key.startsWith(`${roomId}:`)) continue;
      if (this.active.has(threadId)) continue;
      this.deps.deleteThread(key.slice(roomId.length + 1), threadId);
      delete map[key];
      changed = true;
    }
    if (changed) this.writeThreads(map);
  }

  private readThreads(): Record<string, string> {
    try {
      return JSON.parse(readFileSync(join(this.deps.dataDir, "team-rooms", "threads.json"), "utf8")) as Record<string, string>;
    } catch {
      return {};
    }
  }

  private writeThreads(map: Record<string, string>): void {
    mkdirSync(join(this.deps.dataDir, "team-rooms"), { recursive: true, mode: 0o700 });
    writeFileSync(join(this.deps.dataDir, "team-rooms", "threads.json"), JSON.stringify(map), { mode: 0o600 });
  }

  /** The local thread a bot uses for one room (kept across turns). */
  private threadFor(roomId: string, botId: string, title: string): string | null {
    const map = this.readThreads();
    const key = `${roomId}:${botId}`;
    const known = map[key];
    if (known && this.deps.threadExists(botId, known)) return known;
    const created = this.deps.createThread(botId, `Team Room: ${title}`);
    if (!created) return null;
    map[key] = created;
    this.writeThreads(map);
    return created;
  }
}

function loadInstallId(dataDir: string): string {
  const dir = join(dataDir, "team-rooms");
  const file = join(dir, "install-id");
  if (existsSync(file)) {
    const id = readFileSync(file, "utf8").trim();
    if (/^[\w.:-]{8,200}$/.test(id)) return id;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  writeFileSync(file, id, { mode: 0o600 });
  return id;
}

/** Test seam (server/team-rooms.e2e.test.ts): a fixed signed-in person,
 * honoured only when the rooms backend is a fake on this machine
 * (ATOMIC_ROOMS_URL on loopback), so it can never reach the real backend. */
function installTestSession(): void {
  const raw = process.env.OMB_TEST_STIKI_SESSION;
  if (!raw || !loopbackUrl(process.env.ATOMIC_ROOMS_URL)) return;
  const parsed = JSON.parse(raw) as { token: string } & StikiIdentity;
  const identity: StikiIdentity = { userId: parsed.userId, name: parsed.name, orgId: parsed.orgId, orgName: parsed.orgName };
  setStikiSessionSource({ accessToken: async () => parsed.token, identity: () => identity, onChange: () => () => {} });
}

function loopbackUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const host = new URL(value).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
  } catch {
    return false;
  }
}
