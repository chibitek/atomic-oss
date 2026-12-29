// The one local-model setting: whether this computer also runs other services
// (docs/plans/2026-12-01-local-model-picker.md). Off, a workstation: local
// models may use 60% of total memory. On, a server or an always-on computer:
// 50%. Kept in DATA_DIR/local-model-settings.json, written atomically.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";

export const LOCAL_MODEL_SETTINGS_FILE = "local-model-settings.json";

export class LocalModelSettings {
  private readonly path: string;
  private runs = false;

  /** Reads the saved setting; a missing or unreadable file is the default, off. */
  constructor(dataDir: string) {
    this.path = join(dataDir, LOCAL_MODEL_SETTINGS_FILE);
    try {
      this.runs = (JSON.parse(readFileSync(this.path, "utf8")) as { runsOtherServices?: unknown }).runsOtherServices === true;
    } catch { /* first run, or a damaged file */ }
  }

  get runsOtherServices(): boolean {
    return this.runs;
  }

  setRunsOtherServices(value: boolean): void {
    this.runs = value;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileAtomic(this.path, `${JSON.stringify({ version: 1, runsOtherServices: value })}\n`);
  }
}

/** The running server's setting. */
export const localModelSettings = new LocalModelSettings(DATA_DIR);
