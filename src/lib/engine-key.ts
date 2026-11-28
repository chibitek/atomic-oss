// Where an engine's API key goes, and how Settings finds it again.
//
// Team or personal: the Company/Personal choice on a key decides which
// secure-store entry it lands in. A team key is the workspace key that the
// Company engine runs on (credentials.bin entry such as `ollamaCloudApiKey`,
// sealed by the OS store: the macOS Keychain on a Mac). A personal key is an
// added Personal account of the same provider (credentials.bin
// `instanceKeys[<account id>]`), which only the Private Bot uses. The two
// never share an entry, so saving one cannot overwrite the other.
//
// Keys are write-only: nothing here reads a key back, and nothing logs one.
import type { AppSettingsSection, ConfigStatus } from "@/state/store";
import { PROVIDER_KEY_SECTIONS } from "@/components/ApiKeys";

export type KeySection = "ollamaCloud" | "mistral" | "openaiCompat";
export type KeyScope = "team" | "personal";

/** The desktop shell's secure-store entry for each team key. */
export const TEAM_KEY_CREDENTIAL: Record<KeySection, "ollamaCloudApiKey" | "mistralApiKey" | "openaiCompatApiKey"> = {
  ollamaCloud: "ollamaCloudApiKey",
  mistral: "mistralApiKey",
  openaiCompat: "openaiCompatApiKey",
};

/** Settings tab and focus target that hold a key section's own row. */
export function keySettingsTarget(section: KeySection): { section: AppSettingsSection; focus: string } {
  const billing = PROVIDER_KEY_SECTIONS.find((row) => row.section === section)?.billing;
  return { section: billing === "subscription" ? "engines" : "connections", focus: `key:${section}` };
}

const OLLAMA_HOST = /(^|\.)ollama\.com$/i;

/** The provider account a personal key becomes. The OpenAI-compatible
 * connection points at Ollama Cloud unless someone changed its URL; a
 * personal key for another endpoint has no account type, so it stays team. */
export function personalProviderFor(section: KeySection, compatUrl?: string): string | null {
  if (section === "ollamaCloud") return "ollamaCloud";
  if (section === "mistral") return "mistral";
  if (!compatUrl?.trim()) return "ollamaCloud";
  try {
    return OLLAMA_HOST.test(new URL(compatUrl).hostname) ? "ollamaCloud" : null;
  } catch {
    return null;
  }
}

export interface KeyAccount {
  instanceId: string;
  displayName: string;
  owner?: "company" | "personal";
  keyConfigured?: boolean;
}

export type KeyRoute =
  | { scope: "team"; section: KeySection; credential: (typeof TEAM_KEY_CREDENTIAL)[KeySection] }
  | { scope: "personal"; provider: string; instanceId: string | null; displayName: string };

/** Which entry a key is saved to and loaded from. */
export function keyRoute(input: {
  scope: KeyScope;
  section: KeySection;
  /** Accounts of the personal provider, from GET /api/provider-accounts. */
  accounts: KeyAccount[];
  compatUrl?: string;
  providerLabel?: string;
}): KeyRoute {
  const provider = input.scope === "personal" ? personalProviderFor(input.section, input.compatUrl) : null;
  if (!provider) return { scope: "team", section: input.section, credential: TEAM_KEY_CREDENTIAL[input.section] };
  const mine = input.accounts.find((account) => account.owner === "personal");
  return {
    scope: "personal",
    provider,
    instanceId: mine?.instanceId ?? null,
    displayName: mine?.displayName ?? `${input.providerLabel ?? "API"} (personal)`,
  };
}

/** Whether the entry a route points at already holds a key. */
export function keySaved(route: KeyRoute, config: ConfigStatus | null, accounts: KeyAccount[]): boolean {
  if (route.scope === "team") {
    const status = config?.[route.section] as { configured?: boolean } | undefined;
    return status?.configured === true;
  }
  return Boolean(route.instanceId && accounts.find((account) => account.instanceId === route.instanceId)?.keyConfigured);
}

export type KeyCheck = { ok: true; key: string } | { ok: false; reason: "empty" | "spaces" | "short" | "long" };

/** Plain checks before anything is stored: a pasted "Bearer " prefix is
 * dropped, and a key with spaces inside or of an impossible length is
 * refused with a reason instead of being saved. */
export function validateApiKey(raw: string): KeyCheck {
  const key = raw.trim().replace(/^bearer\s+/i, "");
  if (!key) return { ok: false, reason: "empty" };
  if (/\s/.test(key)) return { ok: false, reason: "spaces" };
  if (key.length < 8) return { ok: false, reason: "short" };
  if (key.length > 512) return { ok: false, reason: "long" };
  return { ok: true, key };
}

export interface KeyStoreDeps {
  /** Packaged desktop: seal a team key in the OS store. */
  setCredential?: (name: (typeof TEAM_KEY_CREDENTIAL)[KeySection], value: string) => Promise<ConfigStatus>;
  /** Packaged desktop: seal an account key in the OS store. */
  setInstanceKey?: (instanceId: string, value: string) => Promise<unknown>;
  /** The server API, for browser clients and account creation. */
  api: (path: string, init?: { method?: string; body?: string }) => Promise<any>;
}

/** Save a key where its route says. Resolves the new config status for a
 * team key, or the account id a personal key now belongs to. */
export async function saveEngineKey(route: KeyRoute, key: string, deps: KeyStoreDeps): Promise<{ config?: ConfigStatus; instanceId?: string }> {
  if (route.scope === "team") {
    const config = deps.setCredential
      ? await deps.setCredential(route.credential, key)
      : await deps.api("/api/config", { method: "PUT", body: JSON.stringify({ [route.section]: { key } }) });
    return { config };
  }
  let instanceId = route.instanceId;
  const sealed = Boolean(deps.setInstanceKey);
  if (!instanceId) {
    const created: { instanceId: string } = await deps.api("/api/provider-accounts", {
      method: "POST",
      body: JSON.stringify({ provider: route.provider, displayName: route.displayName, owner: "personal", ...(sealed ? {} : { key }) }),
    });
    instanceId = created.instanceId;
    if (sealed) await deps.setInstanceKey!(instanceId, key);
    return { instanceId };
  }
  if (sealed) await deps.setInstanceKey!(instanceId, key);
  else await deps.api(`/api/provider-accounts/${encodeURIComponent(instanceId)}/key`, { method: "PUT", body: JSON.stringify({ key }) });
  return { instanceId };
}

/** The request that tests a draft or the saved key on this route. */
export function keyTestRequest(route: KeyRoute, section: KeySection, draft: string): { path: string; body: Record<string, string> } {
  if (route.scope === "personal" && route.instanceId) {
    return { path: `/api/provider-accounts/${encodeURIComponent(route.instanceId)}/test`, body: draft ? { key: draft } : {} };
  }
  const provider = route.scope === "personal" ? route.provider : section;
  return { path: "/api/keys/test", body: { provider, ...(draft ? { key: draft } : {}) } };
}
