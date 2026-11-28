// HIPAA mode for the whole workspace: nothing about a person's words leaves
// this computer. Three switches, strongest first:
//
//   1. MDM: the HipaaMode key in the organisation's profile ("on" or "off",
//      electron/managed-prefs.mjs). Locks the switch either way.
//   2. ATOMIC_HIPAA_MODE=1 in the server's environment (server/jev/redact.ts).
//      Turns it on and locks it on.
//   3. Settings > General > Dictation > HIPAA mode, which an Administrator flips
//      (config.json `hipaa.enabled`, written only through /api/hipaa).
//
// A bot marked `hipaa: true` is HIPAA on its own whatever the workspace says;
// that per-bot flag is read where a bot's turn runs (server/jev). What HIPAA
// mode means today: Jev answer checks never run, dictation auto-correct stays
// on this Mac (Apple Intelligence only, never the person's subscriptions),
// and the dictation helper says so while it listens.
import { hipaaWorkspace } from "./jev/redact.ts";

export type HipaaSource = "mdm" | "environment" | "setting" | null;

export interface HipaaState {
  enabled: boolean;
  /** What decided it; null when nothing turned it on. */
  source: HipaaSource;
  /** An Administrator cannot change it here (MDM or environment). */
  locked: boolean;
}

export interface HipaaInputs {
  env?: NodeJS.ProcessEnv;
  /** config.json `hipaa`, raw. */
  saved?: unknown;
  /** The MDM HipaaMode value, null when the profile does not set it. */
  managed?: "on" | "off" | null;
}

export function savedHipaa(saved: unknown): boolean {
  return Boolean(saved && typeof saved === "object" && (saved as { enabled?: unknown }).enabled === true);
}

export function hipaaState({ env = process.env, saved, managed = null }: HipaaInputs = {}): HipaaState {
  if (managed === "on") return { enabled: true, source: "mdm", locked: true };
  // On wins over off: an environment that turns it on is never overruled.
  if (hipaaWorkspace(env)) return { enabled: true, source: "environment", locked: true };
  if (managed === "off") return { enabled: false, source: "mdm", locked: true };
  const enabled = savedHipaa(saved);
  return { enabled, source: enabled ? "setting" : null, locked: false };
}
