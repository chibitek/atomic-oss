// Mirrors each routine into one private Mochii task: its schedule and next
// run on the task, and every finished run as a comment. Off unless the
// install sets features.routineMochiiSync, and it needs the configured
// `mochii` MCP server, which acts as the signed-in person, so each person's
// routines land in their own Mochii as their own private tasks.
//
// Fail closed: a new task is first created with a content-free title. Only
// when Mochii answers that it is private and keyed to this routine (the
// create contract: is_private, idempotency_key, replayed) does routine
// content follow. An older Mochii that ignores the contract gets its stray
// task deleted, and sync pauses for a few hours before checking again.
//
// No outbox: the routines and their run receipts are already on disk, so each
// pass compares them with what Mochii has confirmed (routine-mochii-sync.json)
// and sends the difference. A failed pass is simply retried on the next one.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic.ts";
import { customMcpServers, type AppConfig } from "./config.ts";
import type { McpServerSpec } from "./contracts.ts";
import { nexusClientFor, NexusUnavailableError, retireNexusClient, type NexusToolClient } from "./nexus-memory/client.ts";
import { scheduleText } from "./routine-requests.ts";
import type { Routine, RoutineRun } from "./routines.ts";

const PASS_EVERY_MS = 5 * 60_000;
const POKE_DELAY_MS = 3_000;
const BLOCK_MS = 6 * 60 * 60_000;
/** Runs already finished when a routine is first mirrored: only the latest few become comments. */
const BACKFILL_RUNS = 5;
const MAX_COMMENT_CHARS = 4_000;
const FINISHED = new Set<RoutineRun["status"]>(["completed", "failed", "cancelled", "missed"]);
const PROBE_TITLE = "Atomic routine";

interface Mirrored {
  taskId: string;
  fingerprint: string;
  /** Run ids already posted as comments (pruned to runs Atomic still keeps). */
  runs: string[];
}

interface SyncState {
  blockedUntil?: number;
  blockedReason?: string;
  tasks: Record<string, Mirrored>;
}

export interface RoutineMochiiSyncDeps {
  dataDir: string;
  config: () => AppConfig;
  listRoutines: () => Routine[];
  listRuns: () => RoutineRun[];
  botName: (botId: string) => string | undefined;
  timeZone: () => string;
  /** Tests inject a client; production speaks MCP to the configured `mochii` server. */
  clientFor?: (cfg: AppConfig) => NexusToolClient | null;
  /** The `mochii` server as started here, with the Chibitek sign-in (server/chibitek-mcp-signin.ts). */
  serverSpec?: (spec: McpServerSpec | undefined) => McpServerSpec | undefined;
  now?: () => number;
  log?: (message: string) => void;
}

export function routineMochiiSyncEnabled(cfg: AppConfig): boolean {
  return cfg.features?.routineMochiiSync === true && Boolean(customMcpServers(cfg).mochii);
}

export const idempotencyKey = (routineId: string) => `atomic-routine:${routineId}`;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function taskTitle(routine: Routine): string {
  return `Routine: ${routine.name}${routine.enabled ? "" : " (paused)"}`;
}

export function taskDescription(routine: Routine, bot: string | undefined, timeZone: string): string {
  const next = routine.enabled && routine.nextRunAt != null ? new Date(routine.nextRunAt).toISOString() : "none";
  return [
    "Managed by Atomic. Edits made here are replaced on the next sync.",
    "",
    `Bot: ${bot ?? routine.botId}`,
    `Schedule: ${scheduleText(routine.schedule, timeZone)}`,
    `Status: ${routine.enabled ? "active" : "paused"}`,
    `Next run: ${next}`,
    "",
    "Prompt:",
    routine.prompt,
  ].join("\n");
}

export function runComment(run: RoutineRun): string {
  const when = new Date(run.finishedAt ?? run.scheduledFor).toISOString();
  const body = (run.status === "failed" ? run.error ?? run.output : run.output ?? run.error)?.trim();
  const clipped = body && body.length > MAX_COMMENT_CHARS ? `${body.slice(0, MAX_COMMENT_CHARS)}\n\n(cut short; the full report is in Atomic)` : body;
  return `Run ${run.status} · ${when}${run.manual ? " · started by hand" : ""}${clipped ? `\n\n${clipped}` : ""}`;
}

export class RoutineMochiiSync {
  private readonly path: string;
  private readonly now: () => number;
  private state: SyncState;
  private client: NexusToolClient | null = null;
  private clientKey = "";
  private running: Promise<void> | null = null;
  private poked: ReturnType<typeof setTimeout> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  private readonly deps: RoutineMochiiSyncDeps;

  constructor(deps: RoutineMochiiSyncDeps) {
    this.deps = deps;
    this.path = join(deps.dataDir, "routine-mochii-sync.json");
    this.now = deps.now ?? Date.now;
    this.state = this.load();
  }

  static start(deps: RoutineMochiiSyncDeps): RoutineMochiiSync {
    const sync = new RoutineMochiiSync(deps);
    sync.start();
    return sync;
  }

  start(): void {
    this.timer ??= setInterval(() => void this.pass(), PASS_EVERY_MS);
    this.timer.unref?.();
    this.poke();
  }

  stop(): void {
    clearInterval(this.timer);
    clearTimeout(this.poked);
    this.timer = undefined;
    void this.client?.close();
    this.client = null;
  }

  /** A run changed: sync soon rather than waiting for the next pass. */
  poke(): void {
    if (this.poked || !routineMochiiSyncEnabled(this.deps.config())) return;
    this.poked = setTimeout(() => {
      this.poked = undefined;
      void this.pass();
    }, POKE_DELAY_MS);
    this.poked.unref?.();
  }

  status(): { enabled: boolean; mirrored: number; blockedUntil: number | null; blockedReason: string | null } {
    return {
      enabled: routineMochiiSyncEnabled(this.deps.config()),
      mirrored: Object.keys(this.state.tasks).length,
      blockedUntil: this.state.blockedUntil ?? null,
      blockedReason: this.state.blockedReason ?? null,
    };
  }

  /** One reconcile pass; concurrent callers share it. */
  pass(): Promise<void> {
    this.running ??= this.reconcile()
      .catch((error) => this.log(`pass stopped: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => { this.running = null; });
    return this.running;
  }

  private async reconcile(): Promise<void> {
    const cfg = this.deps.config();
    if (!routineMochiiSyncEnabled(cfg)) return;
    if (this.state.blockedUntil && this.now() < this.state.blockedUntil) return;
    const client = this.clientFor(cfg);
    if (!client) return;
    const routines = this.deps.listRoutines();
    const runs = this.deps.listRuns();
    for (const routine of routines) {
      const mine = runs.filter((run) => run.routineId === routine.id && FINISHED.has(run.status));
      try {
        if (!(await this.mirror(client, routine, mine))) return;
      } catch (error) {
        if (error instanceof NexusUnavailableError) throw error;
        this.log(`routine ${routine.id}: ${error instanceof Error ? error.message : String(error)}`);
        // The task is gone from Mochii: forget it so the next pass creates it again.
        if (/not found|404/i.test(String(error))) this.forget(routine.id);
      }
    }
    const live = new Set(routines.map((routine) => routine.id));
    for (const [routineId, mirrored] of Object.entries(this.state.tasks)) {
      if (live.has(routineId)) continue;
      try {
        await client.call("update_task", { id: mirrored.taskId, status: "cancelled" });
        await client.call("add_comment", { task_id: mirrored.taskId, content: "This routine was deleted in Atomic." });
      } catch (error) {
        if (error instanceof NexusUnavailableError) throw error;
      }
      this.forget(routineId);
    }
  }

  /** False when Mochii failed the privacy check: stop the whole pass. */
  private async mirror(client: NexusToolClient, routine: Routine, finished: RoutineRun[]): Promise<boolean> {
    let mirrored = this.state.tasks[routine.id];
    if (!mirrored) {
      const taskId = await this.createPrivate(client, routine.id);
      if (!taskId) return false;
      const byAge = [...finished].sort((a, b) => (a.finishedAt ?? a.scheduledFor) - (b.finishedAt ?? b.scheduledFor));
      mirrored = { taskId, fingerprint: "", runs: byAge.slice(0, -BACKFILL_RUNS).map((run) => run.id) };
      this.state.tasks[routine.id] = mirrored;
      this.save();
    }
    const title = taskTitle(routine);
    const description = taskDescription(routine, this.deps.botName(routine.botId), this.deps.timeZone());
    const due = routine.enabled && routine.nextRunAt != null ? new Date(routine.nextRunAt).toISOString() : undefined;
    const fingerprint = JSON.stringify([title, description, due]);
    if (fingerprint !== mirrored.fingerprint) {
      await client.call("update_task", { id: mirrored.taskId, title, description, status: "pending", ...(due ? { due_date: due } : {}) });
      mirrored.fingerprint = fingerprint;
      this.save();
    }
    const posted = new Set(mirrored.runs);
    const fresh = finished
      .filter((run) => !posted.has(run.id))
      .sort((a, b) => (a.finishedAt ?? a.scheduledFor) - (b.finishedAt ?? b.scheduledFor));
    for (const run of fresh) {
      await client.call("add_comment", { task_id: mirrored.taskId, content: runComment(run) });
      mirrored.runs.push(run.id);
      this.save();
    }
    const kept = new Set(finished.map((run) => run.id));
    if (mirrored.runs.some((id) => !kept.has(id))) {
      mirrored.runs = mirrored.runs.filter((id) => kept.has(id));
      this.save();
    }
    return true;
  }

  /** Creates (or, after a crash, gets back) the routine's task with a content-free title. */
  private async createPrivate(client: NexusToolClient, routineId: string): Promise<string | null> {
    const key = idempotencyKey(routineId);
    const body = await client.call("create_task", { title: PROBE_TITLE, is_private: true, idempotency_key: key });
    const task = record(body.data);
    const taskId = typeof task?.id === "string" ? task.id : null;
    if (taskId && task?.is_private === true && task.idempotency_key === key && typeof body.replayed === "boolean") return taskId;
    if (taskId && task?.is_private !== true) {
      await client.call("delete_task", { id: taskId }).catch((error) => this.log(`could not remove a non-private task ${taskId}: ${String(error)}`));
    }
    this.state.blockedUntil = this.now() + BLOCK_MS;
    this.state.blockedReason = "Mochii does not support private routine tasks yet";
    this.save();
    this.log(`${this.state.blockedReason}; nothing was sent, checking again later`);
    return null;
  }

  private forget(routineId: string): void {
    delete this.state.tasks[routineId];
    this.save();
  }

  private clientFor(cfg: AppConfig): NexusToolClient | null {
    if (this.deps.clientFor) return (this.client ??= this.deps.clientFor(cfg));
    const spec = this.deps.serverSpec ? this.deps.serverSpec(customMcpServers(cfg).mochii) : customMcpServers(cfg).mochii;
    const key = JSON.stringify(spec ?? null);
    if (key !== this.clientKey) {
      if (this.client) void retireNexusClient(this.client); // lets a handshake under way finish
      this.client = nexusClientFor(spec);
      this.clientKey = key;
    }
    return this.client;
  }

  private load(): SyncState {
    try {
      if (existsSync(this.path)) {
        const parsed = record(JSON.parse(readFileSync(this.path, "utf8")));
        if (parsed && record(parsed.tasks)) return parsed as unknown as SyncState;
      }
    } catch (error) {
      this.log(`ignoring unreadable ${this.path}: ${String(error)}`);
    }
    return { tasks: {} };
  }

  private save(): void {
    if (this.state.blockedUntil && this.now() >= this.state.blockedUntil) {
      delete this.state.blockedUntil;
      delete this.state.blockedReason;
    }
    writeFileAtomic(this.path, JSON.stringify(this.state, null, 2));
  }

  private log(message: string): void {
    (this.deps.log ?? ((line: string) => console.warn(`[routine-mochii-sync] ${line}`)))(message);
  }
}
