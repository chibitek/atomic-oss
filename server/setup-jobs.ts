// Long setup tasks the wizard starts and then polls: installing an engine,
// signing in to one, installing Ollama, downloading Podman. One store, one
// shape, so every screen shows progress, a plain error, and "Show details"
// the same way. Jobs live in memory; a restart forgets them, which is fine
// because every task re-checks the real state when it is started again.
import { randomUUID } from "node:crypto";

export type SetupJobState = "running" | "succeeded" | "failed" | "cancelled";

export interface SetupJob {
  id: string;
  kind: string;
  /** What the job is for (an instance id, "ollama"), so a second click joins the first. */
  key: string;
  state: SetupJobState;
  /** A short machine word the UI turns into copy ("downloading", "verifying"). */
  phase?: string;
  received?: number;
  total?: number;
  /** A machine word for why it failed ("download", "verify", …); the UI words it. */
  reason?: string;
  /** Technical output for "Show details". Never shown by default. */
  detail?: string;
  /** A sign-in page and code, for sign-in jobs. */
  url?: string;
  code?: string;
  startedAt: number;
  finishedAt?: number;
}

export interface JobContext {
  update(patch: Partial<Pick<SetupJob, "phase" | "received" | "total" | "detail" | "url" | "code">>): void;
  signal: AbortSignal;
}

export class JobFailure extends Error {
  readonly reason: string;
  readonly detail: string;
  // Plain fields, not parameter properties: Node's type stripping (the dev
  // server) cannot run those.
  constructor(reason: string, detail = "") {
    super(reason);
    this.reason = reason;
    this.detail = detail;
  }
}

const KEEP_FINISHED_MS = 30 * 60_000;

export class SetupJobs {
  private jobs = new Map<string, { job: SetupJob; controller: AbortController; done: Promise<void> }>();

  /** Start `run`, or return the job already running for this kind and key. */
  start(kind: string, key: string, run: (context: JobContext) => Promise<void>): SetupJob {
    this.prune();
    for (const entry of this.jobs.values()) {
      if (entry.job.kind === kind && entry.job.key === key && entry.job.state === "running") return { ...entry.job };
    }
    const controller = new AbortController();
    const job: SetupJob = { id: randomUUID(), kind, key, state: "running", startedAt: Date.now() };
    const context: JobContext = {
      signal: controller.signal,
      update: (patch) => {
        if (job.state === "running") Object.assign(job, patch);
      },
    };
    // run starts now, not on a later tick, so a cancel right after start
    // reaches a task that is already listening for it
    const done = new Promise<void>((resolve) => resolve(run(context)))
      .then(
        () => {
          if (job.state === "running") job.state = "succeeded";
        },
        (error: unknown) => {
          if (job.state !== "running") return;
          if (controller.signal.aborted) {
            job.state = "cancelled";
            return;
          }
          job.state = "failed";
          const failure = error as { reason?: unknown; detail?: unknown; message?: unknown };
          job.reason = typeof failure?.reason === "string" ? failure.reason : "failed";
          const detail = typeof failure?.detail === "string" && failure.detail ? failure.detail : typeof failure?.message === "string" ? failure.message : String(error);
          job.detail = [job.detail, detail].filter(Boolean).join("\n").slice(-2000);
        },
      )
      .finally(() => {
        job.finishedAt = Date.now();
      });
    this.jobs.set(job.id, { job, controller, done });
    return { ...job };
  }

  get(id: string): SetupJob | null {
    const entry = this.jobs.get(id);
    return entry ? { ...entry.job } : null;
  }

  /** Resolves when the job has finished; for tests. */
  async settled(id: string): Promise<SetupJob | null> {
    const entry = this.jobs.get(id);
    if (!entry) return null;
    await entry.done;
    return { ...entry.job };
  }

  cancel(id: string): boolean {
    const entry = this.jobs.get(id);
    if (!entry || entry.job.state !== "running") return false;
    entry.controller.abort();
    entry.job.state = "cancelled";
    return true;
  }

  private prune(): void {
    const now = Date.now();
    for (const [id, entry] of this.jobs) {
      if (entry.job.finishedAt && now - entry.job.finishedAt > KEEP_FINISHED_MS) this.jobs.delete(id);
    }
  }
}
