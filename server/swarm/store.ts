// Adapted from milind-soni/OpenMausBot server/burst/store.ts (5932c8a940, 5d6ddd106b).
// Durable swarms. Counts live on the swarm row and every change to a part updates them in one transaction, so reading a
// swarm's progress never scans its parts, however large it is.
import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { SwarmPartRow, SwarmPartStatus, SwarmCounts, SwarmPhase } from "../../shared/swarm.ts";

export interface SwarmRecord {
  id: string;
  botId: string;
  threadId: string;
  cardMessageId?: string;
  phase: SwarmPhase;
  /** Times a restart cut its merge turn off. */
  mergeRestarts?: number;
  task: string;
  instructions: string;
  /** The engine the person picked, by name; absent when Atomic picks one. */
  engine?: string;
  /** Parts the bot proposed, before the limit. */
  requested: number;
  /** The first few parts, for the preview. */
  sample: string[];
  counts: SwarmCounts;
  createdAt: number;
}

export interface SwarmPart {
  swarmId: string;
  seq: number;
  item: string;
  title: string;
  status: SwarmPartStatus;
  threadId?: string;
  /** Times a restart cut this part off while it ran. */
  restarts?: number;
  result?: string;
  error?: string;
}

const EMPTY: SwarmCounts = { queued: 0, running: 0, done: 0, failed: 0, cancelled: 0 };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS swarms (
  id TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  phase TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS swarms_phase ON swarms(phase);
CREATE TABLE IF NOT EXISTS swarm_parts (
  swarm_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  json TEXT NOT NULL,
  status TEXT NOT NULL,
  PRIMARY KEY (swarm_id, seq)
);
CREATE INDEX IF NOT EXISTS swarm_parts_status ON swarm_parts(swarm_id, status, seq);
`;

const titleOf = (item: string): string => {
  const line = item.replace(/\s+/g, " ").trim();
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
};

export const sampleOf = (items: readonly string[]): string[] => items.slice(0, 5).map(titleOf);

export function openSwarmStore(dataDir: string) {
  const file = dataDir === ":memory:" ? ":memory:" : join(dataDir, "swarms.db");
  if (file !== ":memory:") {
    mkdirSync(dirname(file), { recursive: true });
    closeSync(openSync(file, "a", 0o600));
    chmodSync(file, 0o600);
  }
  const db = new DatabaseSync(file);
  if (file !== ":memory:") {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec("PRAGMA journal_size_limit = 67108864");
    db.exec("PRAGMA temp_store = MEMORY");
  }
  db.exec(SCHEMA);
  const rows = {
    insertSwarm: db.prepare("INSERT INTO swarms (id, json, phase, created_at) VALUES (?, ?, ?, ?)"),
    updateSwarm: db.prepare("UPDATE swarms SET json = ?, phase = ? WHERE id = ?"),
    getSwarm: db.prepare("SELECT json FROM swarms WHERE id = ?"),
    activeSwarms: db.prepare("SELECT json FROM swarms WHERE phase IN ('running', 'merging') ORDER BY created_at"),
    deleteSwarm: db.prepare("DELETE FROM swarms WHERE id = ?"),
    oldSwarms: db.prepare("SELECT id FROM swarms WHERE phase IN ('done', 'cancelled') AND created_at < ?"),
    insertPart: db.prepare("INSERT INTO swarm_parts (swarm_id, seq, json, status) VALUES (?, ?, ?, ?)"),
    updatePart: db.prepare("UPDATE swarm_parts SET json = ?, status = ? WHERE swarm_id = ? AND seq = ?"),
    getPart: db.prepare("SELECT json FROM swarm_parts WHERE swarm_id = ? AND seq = ?"),
    nextQueued: db.prepare("SELECT json FROM swarm_parts WHERE swarm_id = ? AND status = 'queued' ORDER BY seq LIMIT 1"),
    partsOf: db.prepare("SELECT json FROM swarm_parts WHERE swarm_id = ? ORDER BY seq"),
    partsIn: db.prepare("SELECT json FROM swarm_parts WHERE swarm_id = ? AND status = ? ORDER BY seq"),
    deleteParts: db.prepare("DELETE FROM swarm_parts WHERE swarm_id = ?"),
  };
  const parseSwarm = (row: unknown): SwarmRecord => JSON.parse((row as { json: string }).json) as SwarmRecord;
  const parsePart = (row: unknown): SwarmPart => JSON.parse((row as { json: string }).json) as SwarmPart;
  const transaction = <T>(run: () => T): T => {
    db.exec("BEGIN");
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  const writeSwarm = (swarm: SwarmRecord) => { rows.updateSwarm.run(JSON.stringify(swarm), swarm.phase, swarm.id); };
  const writePart = (part: SwarmPart) => { rows.updatePart.run(JSON.stringify(part), part.status, part.swarmId, part.seq); };
  const insertPart = (id: string, seq: number, item: string) => {
    const part: SwarmPart = { swarmId: id, seq, item, title: titleOf(item), status: "queued" };
    rows.insertPart.run(id, seq, JSON.stringify(part), "queued");
  };
  const getSwarm = (id: string): SwarmRecord | undefined => {
    const row = rows.getSwarm.get(id);
    return row ? parseSwarm(row) : undefined;
  };
  /** Moves a part to `status` and the counts with it, in one transaction. */
  const move = (swarmId: string, seq: number, status: SwarmPartStatus, change: (part: SwarmPart) => void = () => {}): SwarmPart | undefined =>
    transaction(() => {
      const row = rows.getPart.get(swarmId, seq);
      const swarm = getSwarm(swarmId);
      if (!row || !swarm) return undefined;
      const part = parsePart(row);
      change(part);
      swarm.counts[part.status] -= 1;
      swarm.counts[status] += 1;
      part.status = status;
      writePart(part);
      writeSwarm(swarm);
      return part;
    });
  /** Every part in `from` moves to `to`, counted once at the end. */
  const moveAll = (swarmId: string, from: SwarmPartStatus, to: SwarmPartStatus, change: (part: SwarmPart) => void = () => {}): SwarmPart[] =>
    transaction(() => {
      const swarm = getSwarm(swarmId);
      if (!swarm) return [];
      const moved = rows.partsIn.all(swarmId, from).map(parsePart);
      for (const part of moved) {
        change(part);
        part.status = to;
        writePart(part);
      }
      swarm.counts[from] -= moved.length;
      swarm.counts[to] += moved.length;
      writeSwarm(swarm);
      return moved;
    });
  return {
    create(input: Omit<SwarmRecord, "counts" | "phase" | "sample"> & { items: readonly string[] }): SwarmRecord {
      const { items, ...fields } = input;
      const swarm: SwarmRecord = { ...fields, phase: "preview", sample: sampleOf(items), counts: { ...EMPTY, queued: items.length } };
      transaction(() => {
        rows.insertSwarm.run(swarm.id, JSON.stringify(swarm), swarm.phase, swarm.createdAt);
        items.forEach((item, seq) => insertPart(swarm.id, seq, item));
      });
      return swarm;
    },
    get: getSwarm,
    part(swarmId: string, seq: number): SwarmPart | undefined {
      const row = rows.getPart.get(swarmId, seq);
      return row ? parsePart(row) : undefined;
    },
    parts(swarmId: string): SwarmPart[] {
      return rows.partsOf.all(swarmId).map(parsePart);
    },
    active(): SwarmRecord[] {
      return rows.activeSwarms.all().map(parseSwarm);
    },
    update(id: string, patch: Partial<Pick<SwarmRecord, "phase" | "cardMessageId" | "mergeRestarts">>): SwarmRecord | undefined {
      return transaction(() => {
        const swarm = getSwarm(id);
        if (!swarm) return undefined;
        Object.assign(swarm, patch);
        writeSwarm(swarm);
        return swarm;
      });
    },
    /** A preview's new list. */
    replacePlan(id: string, plan: { instructions?: string; items?: readonly string[]; requested?: number }): SwarmRecord | undefined {
      return transaction(() => {
        const swarm = getSwarm(id);
        if (!swarm) return undefined;
        if (plan.instructions !== undefined) swarm.instructions = plan.instructions;
        if (plan.items) {
          rows.deleteParts.run(id);
          plan.items.forEach((item, seq) => insertPart(id, seq, item));
          swarm.counts = { ...EMPTY, queued: plan.items.length };
          swarm.sample = sampleOf(plan.items);
          if (plan.requested !== undefined) swarm.requested = plan.requested;
        }
        writeSwarm(swarm);
        return swarm;
      });
    },
    /** The next queued part of this swarm, now running: one indexed read. */
    takeQueued(swarmId: string): SwarmPart | undefined {
      const row = rows.nextQueued.get(swarmId);
      return row ? move(swarmId, parsePart(row).seq, "running", (part) => { delete part.error; }) : undefined;
    },
    setThread(swarmId: string, seq: number, threadId: string): void {
      transaction(() => {
        const row = rows.getPart.get(swarmId, seq);
        if (!row) return;
        const part = parsePart(row);
        part.threadId = threadId;
        writePart(part);
      });
    },
    /** A running part ended, unless a cancel settled it first. */
    settle(swarmId: string, seq: number, status: "done" | "failed" | "cancelled", fields: { result?: string; error?: string }): SwarmPart | undefined {
      const row = rows.getPart.get(swarmId, seq);
      if (!row || parsePart(row).status !== "running") return undefined;
      return move(swarmId, seq, status, (part) => {
        if (fields.result !== undefined) part.result = fields.result;
        if (fields.error !== undefined) part.error = fields.error;
      });
    },
    requeue(swarmId: string, seq: number): SwarmPart | undefined {
      return move(swarmId, seq, "queued");
    },
    /** Running parts go back in line, each counted as cut off once more; one cut off more than `maxRestarts` times fails
     * with `stopped` instead. */
    requeueRunning(swarmId: string, maxRestarts = Infinity, stopped = ""): SwarmPart[] {
      const requeued = moveAll(swarmId, "running", "queued", (part) => { part.restarts = (part.restarts ?? 0) + 1; });
      for (const part of requeued) if (part.restarts! > maxRestarts) move(swarmId, part.seq, "failed", (failed) => { failed.error = stopped; });
      return requeued.filter((part) => part.restarts! <= maxRestarts);
    },
    /** Failed parts go back in line, with their reason cleared. */
    requeueFailed(swarmId: string): SwarmPart[] {
      return moveAll(swarmId, "failed", "queued", (part) => { delete part.error; delete part.result; });
    },
    /** Queued parts that will not start, all for the same reason. */
    failQueued(swarmId: string, reason: string): SwarmPart[] {
      return moveAll(swarmId, "queued", "failed", (part) => { part.error = reason; });
    },
    cancelQueued(swarmId: string): SwarmPart[] {
      return moveAll(swarmId, "queued", "cancelled");
    },
    partsIn(swarmId: string, status: SwarmPartStatus): SwarmPart[] {
      return rows.partsIn.all(swarmId, status).map(parsePart);
    },
    prune(before: number): number {
      const old = rows.oldSwarms.all(before) as Array<{ id: string }>;
      transaction(() => { for (const { id } of old) { rows.deleteParts.run(id); rows.deleteSwarm.run(id); } });
      return old.length;
    },
    close(): void {
      db.close();
    },
  };
}

export type SwarmStore = ReturnType<typeof openSwarmStore>;

export const swarmPartRow = (part: SwarmPart): SwarmPartRow => ({ seq: part.seq, title: part.title, status: part.status,
  ...(part.threadId ? { threadId: part.threadId } : {}), ...(part.error ? { error: part.error } : {}) });
