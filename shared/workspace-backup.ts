/** Full, encrypted workspace snapshots are distinct from additive team copies. */
export interface WorkspaceBackupSummary {
  format: "openmaus.workspace-backup";
  version: 1;
  id: string;
  createdAt: string;
  appVersion: string;
  files: number;
  directories: number;
  bytes: number;
  bots: number;
  groups: number;
  threads: number;
  messages: number;
  exclusions: string[];
  warnings: string[];
  /** Absent on backups made before these fields existed (always encrypted, no secrets). */
  encrypted?: boolean;
  /** Keys, passwords and tokens travel inside; only ever true when encrypted. */
  secrets?: boolean;
  /** Project checkouts left out because they can be cloned again from origin. */
  checkouts?: Array<{ path: string; remote: string }>;
  /** Sample of entries skipped because their names cannot be restored across platforms. */
  skippedEntries?: string[];
}

export type WorkspaceBackupClientState = Record<string, string>;

export interface WorkspaceBackupPrivateMetadata {
  summary: WorkspaceBackupSummary;
  clientState: WorkspaceBackupClientState;
}

/** What a running export or restore check is doing, for Settings to show. */
export interface WorkspaceBackupProgress {
  phase: "copying" | "writing" | "checking" | "unpacking" | "verifying";
  files?: number;
  bytes?: number;
}

/** What a restore can bring back separately. Anything not chosen keeps this
 * computer's current copy. Everything not named below is "conversations". */
export const WORKSPACE_RESTORE_PARTS = ["conversations", "settings", "routines", "credentials", "desktops"] as const;
export type WorkspaceRestorePart = typeof WORKSPACE_RESTORE_PARTS[number];
const PART_BY_NAME: Record<string, WorkspaceRestorePart> = {
  "config.json": "settings", "webhooks.json": "settings",
  "routines.json": "routines", "calendar-calls.json": "routines",
  "providers": "credentials", "workspace-credentials.json": "credentials", "instance-keys.json": "credentials", "external-runtimes.json": "credentials",
  "vm-home": "desktops", "vm-homes": "desktops",
};
/** The part a top-level workspace entry belongs to. */
export function workspaceRestorePart(name: string): WorkspaceRestorePart {
  const key = name.toLowerCase();
  return Object.hasOwn(PART_BY_NAME, key) ? PART_BY_NAME[key] : "conversations";
}

export function validWorkspaceRestoreKeep(value: unknown): WorkspaceRestorePart[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((part) => WORKSPACE_RESTORE_PARTS.includes(part)) || new Set(value).size !== value.length) throw new Error("Invalid restore choices.");
  if (value.includes("settings") && !value.includes("credentials")) throw new Error("Restore app settings with saved credentials, or keep both on this computer.");
  return value;
}
