// The engine-switch banner (docs/chibitek/engine-tiers.md, "Automatic
// failover"): when a turn moves to another engine, a small line in that
// thread says so and when the engine it left resets, then fades. It never
// takes focus, never adds a chat message. It is OFF unless the person turns
// it on for this computer (Settings > Engines and tiers): falling back to
// another engine is silent by default (Erick, 2026-12-16, "no stopping of
// work or notifications when it falls back").
import { t } from "@/lib/i18n";
import { formatWhen, type WhenOptions } from "@/lib/pay-per-use";
import type { EngineFailoverReason, ModelClass } from "../../shared/engine-tiers";
import type { RuntimeEvent } from "../../shared/runtime-events";

export const ENGINE_SWITCH_BANNER_KEY = "atomic.engineSwitchBanner";
/** Fired on window when the setting changes, so an open banner obeys it. */
export const ENGINE_SWITCH_BANNER_EVENT = "atomic:engine-switch-banner";
/** How long the banner stays up before it fades (it can be closed sooner). */
export const ENGINE_SWITCH_VISIBLE_MS = 8_000;
/** A switch older than this is a replay (a reconnect), not news. */
export const ENGINE_SWITCH_FRESH_MS = 60_000;

export interface EngineSwitchNotice {
  threadId: string;
  /** When this window raised it; tells two switches in a row apart. */
  at: number;
  reason: EngineFailoverReason;
  from: { instanceId: string; model: string; label: string };
  to: { instanceId: string; model: string; label: string };
  restingUntil: number;
  toClass?: ModelClass;
}

/** Off unless the person turned it on on this computer. */
export function engineSwitchBannerOn(storage: Pick<Storage, "getItem"> | undefined = safeStorage()): boolean {
  try {
    return storage?.getItem(ENGINE_SWITCH_BANNER_KEY) === "on";
  } catch {
    return false;
  }
}

export function setEngineSwitchBanner(on: boolean, storage: Pick<Storage, "setItem"> | undefined = safeStorage()): void {
  try {
    storage?.setItem(ENGINE_SWITCH_BANNER_KEY, on ? "on" : "off");
  } catch {
    // Storage off: the choice lasts for this window only.
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(ENGINE_SWITCH_BANNER_EVENT, { detail: on }));
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** Whether a `turn.engine_failover` recorded at `createdAt` is news now. */
export function engineSwitchIsFresh(createdAt: string | undefined, now: number): boolean {
  const at = createdAt ? Date.parse(createdAt) : Number.NaN;
  return Number.isNaN(at) || now - at <= ENGINE_SWITCH_FRESH_MS;
}

/** "Claude" from an engine label ("Claude · Sonnet 5", server engineLabel). */
const engineName = (label: string) => label.split(" · ")[0]?.trim() || label;

/** "Switched from Claude to Codex · GPT-6. Claude resets at 4:30 PM." */
export function engineSwitchText(notice: Pick<EngineSwitchNotice, "reason" | "from" | "to" | "restingUntil" | "toClass">,
  options: WhenOptions = {}): string {
  const now = options.now ?? Date.now();
  const from = engineName(notice.from.label);
  const to = notice.toClass ? `${notice.to.label} (${notice.toClass})` : notice.to.label;
  const switched = t("engineSwitch.switched", { from, to });
  if (notice.reason === "auth_failed") return `${switched} ${t("engineSwitch.needsSignIn", { engine: from })}`;
  if (!(notice.restingUntil > now)) return switched;
  if (notice.reason === "usage_limited") {
    const when = formatWhen(notice.restingUntil, { ...options, now, bare: true });
    return `${t("engineSwitch.usedUp", { engine: from, when })} ${t("engineSwitch.runningOn", { to })}`;
  }
  const when = formatWhen(notice.restingUntil, { ...options, now });
  const why = notice.reason === "rate_limited"
    ? t("engineSwitch.resets", { engine: from, when })
    : t("engineSwitch.back", { engine: from, when });
  return `${switched} ${why}`;
}

// ── The banner's own state ────────────────────────────────────────────────
// Kept here rather than in the app store: only the banner reads it.

let current: EngineSwitchNotice | null = null;
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };

export function subscribeEngineSwitch(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const currentEngineSwitch = (): EngineSwitchNotice | null => current;

/** Take the banner down: the one raised at `at`, unless a newer one replaced
 * it; with no `at`, whichever is up. */
export function clearEngineSwitch(at?: number): void {
  if (!current || (at !== undefined && current.at !== at)) return;
  current = null;
  notify();
}

/** A `turn.engine_failover` arrived: raise the banner for its thread, unless
 * the person has not turned it on here or it is a replay after a reconnect. Returns
 * what it raised. */
export function announceEngineSwitch(event: Extract<RuntimeEvent, { type: "turn.engine_failover" }>,
  { now = Date.now(), on = engineSwitchBannerOn(), schedule = (run: () => void, ms: number) => void setTimeout(run, ms) }:
  { now?: number; on?: boolean; schedule?: (run: () => void, ms: number) => void } = {}): EngineSwitchNotice | null {
  if (!on || !engineSwitchIsFresh(event.createdAt, now)) return null;
  // Two switches in the same millisecond still get their own banner.
  const at = current && current.at >= now ? current.at + 1 : now;
  current = { threadId: event.threadId, at, reason: event.reason, from: event.from, to: event.to, restingUntil: event.restingUntil,
    ...(event.toClass ? { toClass: event.toClass } : {}) };
  notify();
  schedule(() => clearEngineSwitch(at), ENGINE_SWITCH_VISIBLE_MS);
  return current;
}
