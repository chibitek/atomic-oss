// Full access a Chief of Staff passes to a teammate's thread is never saved
// on that thread. Only where it came from is recorded; each turn and each
// permission answer asks whether that source still has Full access right now
// (SECURITY.md: Full access is a standing decision the person made, and must
// never silently broaden or outlive it).
import { existsSync, readFileSync } from "node:fs";
import { writeFileAtomic } from "./atomic.ts";

/** The Chief conversation a delegated thread's Full access comes from. */
export type DelegationSource = { botId: string; threadId: string };

/** The activity line older builds wrote when they saved Full on the thread. */
export const LEGACY_DELEGATED_LABEL = "GOD MODE: delegated by ";

export function delegatedFullAccessLabel(chiefName: string): string {
  return `Full access from ${chiefName}, a Chief of Staff, for as long as ${chiefName} has it`;
}

/** Whether a thread runs Full because of a delegation, decided from live
 * state: the recorded source must exist and must still pass Full on. */
export function delegatedFullAccessActive(
  threadId: string,
  lookups: {
    source: (threadId: string) => DelegationSource | undefined;
    stillGrants: (source: DelegationSource) => boolean;
  },
): boolean {
  const source = lookups.source(threadId);
  return Boolean(source && lookups.stillGrants(source));
}

type LegacyTask = { threadId: string; approvalMode?: string };
type LegacyMessage = { kind?: string; tool?: { name?: string } };

/** Threads still carrying a Full that an older build saved for a delegation.
 * A bot whose every thread is Full got that from the person, so it is left. */
export function legacyDelegatedThreads(
  bots: Array<{ id: string; tasks?: LegacyTask[] }>,
  messagesFor: (threadId: string) => LegacyMessage[],
): Array<{ botId: string; threadId: string }> {
  const stale: Array<{ botId: string; threadId: string }> = [];
  for (const bot of bots) {
    const tasks = bot.tasks ?? [];
    if (tasks.length > 1 && tasks.every(task => task.approvalMode === "full")) continue;
    for (const task of tasks) {
      if (task.approvalMode !== "full") continue;
      const marked = messagesFor(task.threadId).some(message =>
        message.kind === "activity" && (message.tool?.name ?? "").startsWith(LEGACY_DELEGATED_LABEL));
      if (marked) stale.push({ botId: bot.id, threadId: task.threadId });
    }
  }
  return stale;
}

export class DelegatedFullAccess {
  private sources: Record<string, DelegationSource> = {};
  private legacySwept = false;
  private file: string;

  constructor(file: string) {
    this.file = file;
    if (!existsSync(file)) return;
    try {
      const data = JSON.parse(readFileSync(file, "utf8")) as { sources?: unknown; legacySwept?: unknown };
      this.legacySwept = data.legacySwept === true;
      for (const [threadId, entry] of Object.entries(data.sources ?? {})) {
        const source = entry as Partial<DelegationSource> | null;
        if (source && typeof source.botId === "string" && typeof source.threadId === "string") {
          this.sources[threadId] = { botId: source.botId, threadId: source.threadId };
        }
      }
    } catch {
      // An unreadable file grants nothing.
      this.sources = {};
    }
  }

  private save(): void {
    writeFileAtomic(this.file, JSON.stringify({ legacySwept: this.legacySwept, sources: this.sources }));
  }

  source(threadId: string): DelegationSource | undefined {
    return this.sources[threadId];
  }

  /** Record the newest delegation into a thread. True when the thread had no
   * source from this Chief yet, so the caller says so in the thread once. */
  record(threadId: string, source: DelegationSource): boolean {
    const previous = this.sources[threadId];
    if (previous?.botId === source.botId && previous.threadId === source.threadId) return false;
    this.sources[threadId] = { ...source };
    this.save();
    return previous?.botId !== source.botId;
  }

  /** The newest delegation into this thread passed nothing on. */
  clear(threadId: string): void {
    if (!this.sources[threadId]) return;
    delete this.sources[threadId];
    this.save();
  }

  /** Once per data directory: drop sources for threads that are gone and
   * return the threads whose saved Full came from an old delegation, for the
   * caller to put back to Ask. Later runs only prune. */
  reconcile(
    bots: Array<{ id: string; tasks?: LegacyTask[] }>,
    messagesFor: (threadId: string) => LegacyMessage[],
  ): Array<{ botId: string; threadId: string }> {
    const live = new Set(bots.flatMap(bot => (bot.tasks ?? []).map(task => task.threadId)));
    const gone = Object.keys(this.sources).filter(threadId => !live.has(threadId));
    for (const threadId of gone) delete this.sources[threadId];
    const stale = this.legacySwept ? [] : legacyDelegatedThreads(bots, messagesFor);
    if (gone.length || !this.legacySwept) {
      this.legacySwept = true;
      this.save();
    }
    return stale;
  }
}
