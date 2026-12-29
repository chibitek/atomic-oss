export type RelayWakePolicy = "auto-wake" | "queue" | "ask-first";

export const RELAY_WAKE_POLICIES: readonly RelayWakePolicy[] = [
  "auto-wake",
  "queue",
  "ask-first",
] as const;

export const DEFAULT_RELAY_WAKE_POLICY: RelayWakePolicy = "ask-first";
export const DEFAULT_RELAY_MAX_HOPS = 5;
export const MIN_RELAY_MAX_HOPS = 1;
export const MAX_RELAY_MAX_HOPS = 25;

export function isRelayWakePolicy(value: unknown): value is RelayWakePolicy {
  return value === "auto-wake" || value === "queue" || value === "ask-first";
}

export function normalizeRelayMaxHops(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return DEFAULT_RELAY_MAX_HOPS;
  if (value < MIN_RELAY_MAX_HOPS) return MIN_RELAY_MAX_HOPS;
  if (value > MAX_RELAY_MAX_HOPS) return MAX_RELAY_MAX_HOPS;
  return value;
}

export interface NexusRelayStatus {
  installId: string;
  active: boolean;
  pollingIntervalMs: number | null;
  enabledBotIds: string[];
  lastPollAt: number | null;
  lastError: string | null;
}

export interface RelayBotWire {
  /** Opt-in Nexus Cross-Harness Relay toggle for this bot (default false). */
  relayEnabled?: boolean;
  /** How inbound Nexus Cross-Harness Relay messages wake this bot (default "ask-first"). */
  relayWakePolicy?: RelayWakePolicy;
  /** Loop breaker cap for consecutive bot-to-bot relay hops without human action (default 5). */
  relayMaxHops?: number;
  /** Optional Atomic install ID that owns polling/waking this bot over Nexus Relay. */
  relayHomeInstallId?: string;
}
