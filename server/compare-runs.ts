import { z } from "zod";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { writeFileAtomic } from "./atomic.ts";
import type { ModelSelection } from "../shared/wire.ts";
import type { NexusToolClient } from "./nexus-memory/client.ts";

const modelSchema = z.object({ instanceId: z.string(), model: z.string() });
const runSchema = z.object({
  id: z.string(), ownerId: z.string(), threadId: z.string(), prompt: z.string(), folder: z.string(),
  entries: z.array(z.object({
    botId: z.string(), requested: modelSchema, actual: modelSchema.optional(), models: z.array(modelSchema),
    requestId: z.string().optional(), status: z.string(), outputPath: z.string(),
  })).min(2).max(4),
  taskId: z.string().optional(), taskLogging: z.enum(["Task logging pending", "Logged"]),
});
export type CompareRun = z.infer<typeof runSchema>;
const escape = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const modelName = (m?: ModelSelection) => m ? `${m.instanceId}/${m.model}` : "Not dispatched";

/** Receipts only: RoomHandoffs remains the execution and cancellation owner. */
export class CompareRuns {
  private runs: CompareRun[];
  private syncing = false;
  private outputs = new Map<string, string>();
  private loadError = false;
  private file: string;
  private client: (ownerId: string) => NexusToolClient | null;
  constructor(file: string, client: (ownerId: string) => NexusToolClient | null) {
    this.file = file; this.client = client;
    this.runs = [];
    try {
      if (existsSync(file)) {
        this.runs = z.array(runSchema).max(1000).parse(JSON.parse(readFileSync(file, "utf8")));
        for (const run of this.runs) for (const entry of run.entries) {
          if (entry.status === "queued" && !entry.requestId) this.attach(run, entry.botId, undefined, "Interrupted before dispatch; use a new request_key to retry.");
        }
      }
    } catch { this.loadError = true; }
  }
  begin(ownerId: string, threadId: string, key: string, prompt: string, folder: string, targets: { botId: string; requested: ModelSelection }[]): CompareRun {
    if (this.loadError) throw new Error("Compare storage is unreadable; repair it before starting a comparison");
    const id = createHash("sha256").update(JSON.stringify([ownerId, threadId, key])).digest("hex").slice(0, 24);
    const existing = this.runs.find(r => r.id === id);
    if (existing) {
      if (existing.prompt !== prompt || JSON.stringify(existing.entries.map(e => e.botId)) !== JSON.stringify(targets.map(t => t.botId))) throw new Error("Compare request key already belongs to a different prompt or selection");
      return existing;
    }
    if (targets.length < 2 || targets.length > 4 || new Set(targets.map(t => t.botId)).size !== targets.length) throw new Error("Compare requires 2-4 distinct bots");
    if (this.runs.length >= 1000) throw new Error("Compare receipt limit reached; archive old receipts before starting more");
    const run: CompareRun = { id, ownerId, threadId, prompt, folder: join(folder, `compare-${id}`), taskLogging: "Task logging pending", entries: [] };
    mkdirSync(run.folder, { recursive: true, mode: 0o700 });
    run.entries = targets.map((t, i) => ({ ...t, models: [], status: "queued", outputPath: join(run.folder, `output-${i + 1}.txt`) }));
    for (const entry of run.entries) writeFileAtomic(entry.outputPath, "Waiting for output", { mode: 0o600 });
    this.runs.push(run); this.save(run); return run;
  }
  attach(run: CompareRun, botId: string, requestId?: string, error?: string) {
    const entry = run.entries.find(e => e.botId === botId)!;
    if (requestId) entry.requestId = requestId;
    if (error) { entry.status = "failed"; writeFileAtomic(entry.outputPath, error, { mode: 0o600 }); }
    this.save(run);
  }
  dispatched(requestId: string | undefined, model: ModelSelection) {
    if (!requestId) return;
    for (const run of this.runs) {
      const entry = run.entries.find(e => e.requestId === requestId);
      if (!entry) continue;
      entry.actual = model; entry.status = "running";
      if (!entry.models.some(m => modelName(m) === modelName(model))) entry.models.push(model);
      this.save(run);
    }
  }
  /** Keep the full provider response until handoff reporting rechecks recipient access. */
  output(requestId: string, text: string) {
    if (this.runs.some(r => r.entries.some(e => e.requestId === requestId))) this.outputs.set(requestId, text);
  }
  settled(requestId: string, status: string, output: string, withheld = false) {
    for (const run of this.runs) {
      const entry = run.entries.find(e => e.requestId === requestId);
      if (!entry) continue;
      entry.status = status;
      writeFileAtomic(entry.outputPath, withheld || status !== "completed" ? output : this.outputs.get(requestId) ?? output, { mode: 0o600 });
      this.outputs.delete(requestId); this.save(run);
    }
  }
  private save(run: CompareRun) {
    writeFileAtomic(this.file, JSON.stringify(this.runs), { mode: 0o600 });
    writeFileAtomic(join(run.folder, "receipt.json"), JSON.stringify(run, null, 2), { mode: 0o600 });
    const rows = run.entries.map(e => {
      const fallback = e.models.some(m => modelName(m) !== modelName(e.requested));
      const duplicate = e.actual && run.entries.some(other => other !== e && modelName(other.actual) === modelName(e.actual));
      const output = existsSync(e.outputPath) ? readFileSync(e.outputPath, "utf8") : "Waiting for output";
      return `<article><h2>${escape(e.botId)}</h2><p>${escape(e.status)}${fallback ? " · Fallback used" : ""}${duplicate ? " · Same actual model as another result" : ""}</p><p>Requested: ${escape(modelName(e.requested))}<br>Actual: ${escape(e.models.map(modelName).join(" → ") || "Not dispatched")}</p><p><a href="${escape(basename(e.outputPath))}">Open response file</a><br>${escape(e.outputPath)}</p><pre>${escape(output)}</pre></article>`;
    }).join("");
    writeFileAtomic(join(run.folder, "index.html"), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Atomic Compare</title><style>body{font:16px system-ui;margin:2rem auto;width:90%;max-width:90%;color:#202020;background:#fff}article{border:1px solid #aaa;padding:1rem;margin:1rem 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}</style><main><h1>Atomic Compare</h1><p>${escape(run.taskLogging)} · <a href="receipt.json">Run receipt</a></p><h2>Prompt</h2><pre>${escape(run.prompt)}</pre>${rows}</main></html>`, { mode: 0o600 });
  }
  /** Same private-task/idempotency contract as routine-mochii-sync. */
  async sync() {
    if (this.syncing) return;
    this.syncing = true;
    try {
      for (const run of this.runs.filter(r => r.taskLogging !== "Logged" && r.entries.every(e => ["completed", "failed", "cancelled"].includes(e.status)))) {
        let client: NexusToolClient | null = null;
        try {
          client = this.client(run.ownerId); if (!client) continue;
          const key = `atomic-compare:${run.id}`;
          if (!run.taskId) {
            const reply = await client.call("create_task", { title: "Atomic Compare", is_private: true, idempotency_key: key });
            const task = reply.data as Record<string, unknown> | undefined;
            if (!task || typeof task.id !== "string" || task.is_private !== true || task.idempotency_key !== key || typeof reply.replayed !== "boolean") {
              if (typeof task?.id === "string" && task.is_private !== true) await client.call("delete_task", { id: task.id });
              continue;
            }
            run.taskId = task.id; this.save(run);
          }
          await client.call("update_task", { id: run.taskId, description: `Atomic Compare ${run.id}\nLocal comparison: ${join(run.folder, "index.html")}\n${run.entries.map(e => `${e.botId}: ${e.status}\nRequested: ${modelName(e.requested)}; actual: ${modelName(e.actual)}\n${e.outputPath}`).join("\n")}` });
          run.taskLogging = "Logged"; this.save(run);
        } catch { /* Keep this receipt pending; retry its same idempotency key on the next pass. */ }
        finally { await client?.close().catch(() => {}); }
      }
    } finally { this.syncing = false; }
  }
}
