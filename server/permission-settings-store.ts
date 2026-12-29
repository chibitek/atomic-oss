// Settings > Permissions, saved at DATA_DIR/permissions.json.
//
// Tightening (an Ask or Block rule, a stricter This computer, turning an
// Allow off) is an ordinary Administrator request (routes/permissions.ts).
// Anything that lets bots do more without asking is a grant, like Full
// access or GOD MODE, so it arrives only over Electron's private
// utility-process port after a native confirmation (electron/
// permissions-trusted.cjs), never loopback HTTP, which a bot's own shell can
// reach. One atomic write per change, so there is no half-applied grant to
// recover from: the reply tells the desktop app what was saved.
import { existsSync, readFileSync } from "node:fs";

import {
  DEFAULT_PERMISSION_SETTINGS,
  loosensPermissions,
  parsePermissionSettings,
  type PermissionSettings,
} from "../shared/permission-settings.ts";
import { writeFileAtomic } from "./atomic.ts";

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type PermissionsSetResult = { type: "permissions-set-result"; requestId: string; ok: boolean; settings?: PermissionSettings; error?: string };

export type SaveOutcome =
  | { ok: true; settings: PermissionSettings }
  | { ok: false; status: 400 | 403; error: string; code?: "needs-desktop-confirmation" };

export interface PermissionSettingsStoreOptions {
  file: string;
  /** Reply over the private parent port; absent outside the desktop app. */
  post?: (message: PermissionsSetResult) => void;
  /** Tell connected clients the settings changed. */
  changed?: (settings: PermissionSettings) => void;
}

export class PermissionSettingsStore {
  private settings: PermissionSettings;
  /** Set when the saved file could not be read: Settings says so instead
   * of quietly showing an empty rule list as if nothing was ever saved. */
  readonly loadError: string | null;
  private readonly options: PermissionSettingsStoreOptions;

  constructor(options: PermissionSettingsStoreOptions) {
    this.options = options;
    const loaded = PermissionSettingsStore.load(options.file);
    this.settings = loaded.settings;
    this.loadError = loaded.error;
  }

  static load(file: string): { settings: PermissionSettings; error: string | null } {
    if (!existsSync(file)) return { settings: DEFAULT_PERMISSION_SETTINGS, error: null };
    try {
      const parsed = parsePermissionSettings(JSON.parse(readFileSync(file, "utf8")));
      if (typeof parsed === "string") return { settings: DEFAULT_PERMISSION_SETTINGS, error: parsed };
      return { settings: parsed, error: null };
    } catch (error) {
      return { settings: DEFAULT_PERMISSION_SETTINGS, error: error instanceof Error ? error.message : String(error) };
    }
  }

  get(): PermissionSettings {
    return this.settings;
  }

  /** Save a whole settings document. trusted is true only for the private
   * desktop port; everything else may only tighten. */
  save(raw: unknown, trusted: boolean): SaveOutcome {
    const next = parsePermissionSettings(raw);
    if (typeof next === "string") return { ok: false, status: 400, error: next };
    if (!trusted && loosensPermissions(this.settings, next)) {
      return {
        ok: false,
        status: 403,
        code: "needs-desktop-confirmation",
        error: "Letting bots do more without asking needs your confirmation in the Atomic desktop app on this computer.",
      };
    }
    writeFileAtomic(this.options.file, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
    this.settings = next;
    this.options.changed?.(next);
    return { ok: true, settings: next };
  }

  /** Handle one private-port message. Returns false when it is not ours. */
  receive(raw: unknown): boolean {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    const message = raw as Record<string, unknown>;
    if (message.type !== "permissions-set") return false;
    const requestId = typeof message.requestId === "string" && REQUEST_ID.test(message.requestId) ? message.requestId : null;
    if (!requestId) return true;
    let reply: PermissionsSetResult;
    try {
      const outcome = this.save(message.settings, true);
      reply = outcome.ok
        ? { type: "permissions-set-result", requestId, ok: true, settings: outcome.settings }
        : { type: "permissions-set-result", requestId, ok: false, error: outcome.error };
    } catch (error) {
      reply = { type: "permissions-set-result", requestId, ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    this.options.post?.(reply);
    return true;
  }
}
