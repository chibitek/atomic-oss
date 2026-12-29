// Settings > Permissions on the client (docs/chibitek/permissions.md).
// Tightening goes over the ordinary API; a change that lets bots do more
// without asking goes only through the desktop app's private bridge, which
// asks the person in a native window first (electron/permissions-trusted.cjs).
import { api } from "@/lib/api-client";
import { isElevationCancelled } from "@/lib/elevation-cancelled";
import {
  loosensPermissions,
  type PermissionRule,
  type PermissionSettings,
} from "../../shared/permission-settings";

export interface PermissionsPayload {
  settings: PermissionSettings;
  /** The saved file could not be read; the defaults are showing instead. */
  loadError: string | null;
  /** The desktop app's private bridge is attached to this server. */
  desktopConfirmation: boolean;
}

type Request = <T>(path: string, init?: RequestInit) => Promise<T>;
type Bridge = { setPermissions?(settings: PermissionSettings): Promise<PermissionSettings> } | undefined;

const defaultBridge = (): Bridge => (typeof window === "undefined" ? undefined : window.ogb?.approvals);

export function loadPermissions(request: Request = api): Promise<PermissionsPayload> {
  return request<PermissionsPayload>("/api/permissions");
}

export class NeedsDesktopError extends Error {
  constructor() {
    super("Letting bots do more without asking can only be confirmed in the Atomic desktop app on this computer.");
    this.name = "NeedsDesktopError";
  }
}

/** Save a whole settings document. Resolves with what the server saved, or
 * with current when the person chose Cancel in the native confirmation. */
export async function savePermissions(
  current: PermissionSettings,
  next: PermissionSettings,
  bridge: Bridge = defaultBridge(),
  request: Request = api,
): Promise<PermissionSettings> {
  if (!loosensPermissions(current, next)) {
    const saved = await request<{ settings: PermissionSettings }>("/api/permissions", { method: "PUT", body: JSON.stringify(next) });
    return saved.settings;
  }
  if (!bridge?.setPermissions) throw new NeedsDesktopError();
  try {
    return await bridge.setPermissions(next);
  } catch (error) {
    if (isElevationCancelled(error)) return current;
    throw error;
  }
}

export function newRuleId(): string {
  return "rule-" + crypto.randomUUID().slice(0, 18);
}

/** Move one rule up (-1) or down (+1); out of range is a no-op. */
export function moveRule(rules: readonly PermissionRule[], id: string, step: -1 | 1): PermissionRule[] {
  const from = rules.findIndex((rule) => rule.id === id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= rules.length) return [...rules];
  const next = [...rules];
  const [rule] = next.splice(from, 1);
  next.splice(to, 0, rule);
  return next;
}
