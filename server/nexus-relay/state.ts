import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { relayDataDir } from "./install-id.ts";

export interface RelayBotState {
  cursor?: string | number;
  binding?: { scope: string; nexusId: string };
  /** Locally handled message IDs -> timestamp (ms). Separate from cursor so
   * advancing cursor never marks a message handled, and restart recovery of
   * unacked/expired-lease items behind cursor still works cleanly. */
  handled: Record<string, number>;
}

interface RelayStateFile {
  version: 1;
  bots: Record<string, RelayBotState>;
}

const STATE_FILENAME = "state.json";
const MAX_HANDLED_PER_BOT = 2_000;

export class RelayStateStore {
  readonly filePath: string;
  private state: RelayStateFile;

  constructor(dataDir: string) {
    this.filePath = join(relayDataDir(dataDir), STATE_FILENAME);
    this.state = this.load();
  }

  private load(): RelayStateFile {
    try {
      const raw = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<RelayStateFile>;
      if (raw && raw.version === 1 && raw.bots && typeof raw.bots === "object") {
        const bots: Record<string, RelayBotState> = {};
        for (const [botId, entry] of Object.entries(raw.bots)) {
          if (!entry || typeof entry !== "object") continue;
          const handled: Record<string, number> = {};
          if (entry.handled && typeof entry.handled === "object") {
            for (const [msgId, ts] of Object.entries(entry.handled)) {
              if (typeof ts === "number" && Number.isFinite(ts)) handled[msgId] = ts;
            }
          }
          bots[botId] = {
            ...(entry.cursor !== undefined && entry.cursor !== null ? { cursor: entry.cursor } : {}),
            ...(typeof entry.binding?.scope === "string" && typeof entry.binding.nexusId === "string" ? { binding: entry.binding } : {}),
            handled,
          };
        }
        return { version: 1, bots };
      }
    } catch {
      // Fresh state file.
    }
    return { version: 1, bots: {} };
  }

  private persist(): void {
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2), { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Best effort on non-POSIX FS.
    }
    renameSync(tmp, this.filePath);
  }

  private ensureBot(botId: string): RelayBotState {
    if (!this.state.bots[botId]) {
      this.state.bots[botId] = { handled: {} };
    }
    return this.state.bots[botId]!;
  }

  getBinding(botId: string): RelayBotState["binding"] {
    return this.state.bots[botId]?.binding;
  }

  setBinding(botId: string, binding: NonNullable<RelayBotState["binding"]>): void {
    this.ensureBot(botId).binding = binding;
    this.persist();
  }

  getCursor(botId: string): string | number | undefined {
    return this.state.bots[botId]?.cursor;
  }

  /** Advance cursor only. Never marks any message as handled. */
  setCursor(botId: string, cursor: string | number | null | undefined): void {
    if (cursor === null || cursor === undefined || cursor === "") return;
    const entry = this.ensureBot(botId);
    if (entry.cursor === cursor) return;
    entry.cursor = cursor;
    this.persist();
  }

  isHandled(botId: string, messageId: string): boolean {
    return this.state.bots[botId]?.handled[messageId] !== undefined;
  }

  /** Record that a message has been persisted locally (turn started, queued,
   * posted, or terminally refused). Prunes oldest entries past MAX_HANDLED_PER_BOT. */
  markHandled(botId: string, messageId: string, now = Date.now()): void {
    const entry = this.ensureBot(botId);
    entry.handled[messageId] = now;
    const keys = Object.keys(entry.handled);
    if (keys.length > MAX_HANDLED_PER_BOT) {
      keys.sort((a, b) => (entry.handled[a] ?? 0) - (entry.handled[b] ?? 0));
      const excess = keys.length - MAX_HANDLED_PER_BOT;
      for (let i = 0; i < excess; i++) {
        delete entry.handled[keys[i]!];
      }
    }
    this.persist();
  }
}
