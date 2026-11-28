// Secrets in an encrypted workspace backup. Two kinds travel:
//   - data-folder files that hold credentials (provider login homes, instance
//     keys, saved runtimes), as ordinary archive entries; and
//   - the desktop's secure-store entries and native vault key, as one
//     secrets.json beside the manifest, read from and handed back to the
//     desktop app over its private port (electron/workspace-restore-secrets.mjs).
// Neither is ever written into an unencrypted backup.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic.ts";
import type { UtilityParentPort } from "../shared/desktop-private-port.ts";
import { WORKSPACE_SECRETS_REQUEST, WORKSPACE_SECRETS_RESULT, type WorkspaceSecretsBundle } from "../electron/workspace-restore-secrets.mjs";
import type { WorkspaceRestoreResult } from "./workspace-backup.ts";

export type { WorkspaceSecretsBundle };

/** Top-level data-folder entries that only a secrets backup carries. */
export const SECRET_TOP_LEVEL = new Set(["providers", "workspace-credentials.json", "instance-keys.json", "external-runtimes.json"]);

/** The native vault's key file is sealed by this computer's keychain and is
 * unreadable anywhere else; its raw record travels in secrets.json. */
export function secretWorkspacePath(path: string): boolean {
  return SECRET_TOP_LEVEL.has(path.split("/")[0]) && path !== "providers/native-vault/key.bin";
}

export function validSecretsBundle(value: unknown): value is WorkspaceSecretsBundle {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const bundle = value as Record<string, unknown>;
  const key = bundle.vaultKey as Record<string, unknown> | null;
  return Object.keys(bundle).every((name) => name === "credentials" || name === "vaultKey") &&
    !!bundle.credentials && typeof bundle.credentials === "object" && !Array.isArray(bundle.credentials) &&
    (key === null || (!!key && key.version === 1 && typeof key.ownerId === "string" && typeof key.key === "string" && /^[0-9a-f]{64}$/.test(key.key)));
}

export interface DesktopWorkspaceSecrets {
  export(): Promise<WorkspaceSecretsBundle>;
  stage(id: string, secrets: WorkspaceSecretsBundle): Promise<void>;
  apply(id: string): Promise<boolean>;
}

let desktop: DesktopWorkspaceSecrets | null = null;
/** The desktop's secure store, or null on a headless or development server. */
export function desktopWorkspaceSecrets(): DesktopWorkspaceSecrets | null { return desktop; }

/** Wire the private port, then finish a restore this boot just applied: the
 * desktop installs the waiting secrets and relaunches the app. The outcome
 * goes on the restore receipt so Settings can say what needs signing in. */
export function installWorkspaceSecrets(port: UtilityParentPort | undefined, dataDir: string, restore: WorkspaceRestoreResult): void {
  if (!port) {
    // A server without the desktop app cannot install the credential store.
    if (restore.restored && restore.id && restore.summary?.secrets && !restore.keep?.includes("credentials")) markRestoreSecrets(dataDir, restore, "failed");
    return;
  }
  const waiting = new Map<string, (message: Record<string, unknown>) => void>();
  port.on("message", (event) => {
    const message = event?.data as Record<string, unknown> | undefined;
    if (message?.type !== WORKSPACE_SECRETS_RESULT || typeof message.requestId !== "string") return;
    waiting.get(message.requestId)?.(message);
  });
  const request = (body: Record<string, unknown>) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const requestId = randomUUID();
    const timer = setTimeout(() => { waiting.delete(requestId); reject(new Error("The desktop app did not answer. Try again.")); }, 30_000);
    waiting.set(requestId, (message) => {
      clearTimeout(timer);
      waiting.delete(requestId);
      if (message.ok === true) resolve(message);
      else reject(new Error(typeof message.error === "string" ? message.error : "The desktop app could not use its secure credential store."));
    });
    port.postMessage({ type: WORKSPACE_SECRETS_REQUEST, requestId, ...body });
  });
  desktop = {
    async export() {
      const { secrets } = await request({ action: "export" });
      if (!validSecretsBundle(secrets)) throw new Error("The desktop app returned unreadable secrets.");
      return secrets;
    },
    async stage(id, secrets) { await request({ action: "stage", id, secrets }); },
    async apply(id) { return (await request({ action: "apply", id })).applied === true; },
  };
  if (restore.restored && restore.id && restore.summary?.secrets && !restore.keep?.includes("credentials")) {
    void desktop.apply(restore.id).then(
      (applied) => markRestoreSecrets(dataDir, restore, applied ? "applied" : "failed"),
      (error: unknown) => {
        console.error(`[workspace-restore] secrets were not installed: ${error instanceof Error ? error.message : String(error)}`);
        markRestoreSecrets(dataDir, restore, "failed");
      },
    );
  }
}

/** Record on the receipt (and this boot's copy of it) whether the saved
 * credentials went in, so Settings can say what needs signing in again. */
export function markRestoreSecrets(dataDir: string, restore: WorkspaceRestoreResult, outcome: "applied" | "failed"): void {
  restore.secrets = outcome;
  const path = join(dataDir, ".backups", "last-restore.json");
  if (!existsSync(path)) return;
  const receipt: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!receipt || typeof receipt !== "object" || (receipt as { id?: unknown }).id !== restore.id) return;
  writeFileAtomic(path, JSON.stringify({ ...receipt, secrets: outcome }), { mode: 0o600 });
}
