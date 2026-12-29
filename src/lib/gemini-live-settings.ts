// Opt-in Gemini Live Cloud Voice preferences (Internal Cloud Preview).
// Default is strictly OFF so on-device Apple Speech / existing voice defaults
// remain 100% untouched unless the user explicitly opts in.
import { useSyncExternalStore } from "react";

export const GEMINI_LIVE_MODELS = ["gemini-live-duplex-1", "gemini-live-1"] as const;
export type GeminiLiveModel = (typeof GEMINI_LIVE_MODELS)[number];
export const DEFAULT_GEMINI_LIVE_MODEL: GeminiLiveModel = "gemini-live-duplex-1";

export const GEMINI_LIVE_SUPPORTED_PLATFORMS = ["darwin", "win32", "linux"] as const;
export type GeminiLivePlatform = (typeof GEMINI_LIVE_SUPPORTED_PLATFORMS)[number];

export interface GeminiLiveVoicePrefs {
  enabled: boolean;
  model: GeminiLiveModel;
}

const DEFAULT_PREFS: GeminiLiveVoicePrefs = Object.freeze({
  enabled: false,
  model: DEFAULT_GEMINI_LIVE_MODEL,
});

const STORAGE_KEY = "atomic.gemini-live-voice.v1";
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedPrefs: GeminiLiveVoicePrefs = DEFAULT_PREFS;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function parseGeminiLiveModel(value: unknown): GeminiLiveModel {
  return value === "gemini-live-1" || value === "gemini-live-duplex-1" ? value : DEFAULT_GEMINI_LIVE_MODEL;
}

export function readGeminiLiveVoicePrefs(): GeminiLiveVoicePrefs {
  try {
    const raw = storage()?.getItem(STORAGE_KEY) ?? null;
    if (raw === cachedRaw) return cachedPrefs;
    cachedRaw = raw;
    if (!raw) {
      cachedPrefs = DEFAULT_PREFS;
      return cachedPrefs;
    }
    const parsed = JSON.parse(raw) as { enabled?: unknown; model?: unknown };
    cachedPrefs = {
      enabled: parsed?.enabled === true,
      model: parseGeminiLiveModel(parsed?.model),
    };
    return cachedPrefs;
  } catch {
    cachedRaw = null;
    cachedPrefs = DEFAULT_PREFS;
    return cachedPrefs;
  }
}

export function writeGeminiLiveVoicePrefs(patch: Partial<GeminiLiveVoicePrefs>): GeminiLiveVoicePrefs {
  const current = readGeminiLiveVoicePrefs();
  const next: GeminiLiveVoicePrefs = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
    model: patch.model !== undefined ? parseGeminiLiveModel(patch.model) : current.model,
  };
  const serialized = JSON.stringify(next);
  cachedRaw = serialized;
  cachedPrefs = next;
  try {
    storage()?.setItem(STORAGE_KEY, serialized);
  } catch {
    // Locked-down renderers may reject storage; in-memory state still updates.
  }
  for (const listener of listeners) listener();
  return next;
}

export function subscribeGeminiLiveVoicePrefs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useGeminiLiveVoicePrefs(): [GeminiLiveVoicePrefs, (patch: Partial<GeminiLiveVoicePrefs>) => void] {
  const prefs = useSyncExternalStore(
    subscribeGeminiLiveVoicePrefs,
    readGeminiLiveVoicePrefs,
    () => DEFAULT_PREFS,
  );
  return [prefs, (patch) => void writeGeminiLiveVoicePrefs(patch)];
}

/** Gemini Live WebRTC voice works across macOS, Windows, and Linux in Electron
 * (lifting the macOS-only on-device Apple Speech gate when opted in). */
export function geminiLiveVoiceSupported(options?: {
  platform?: string | null;
  hasWebRtc?: boolean;
}): boolean {
  const platform =
    options?.platform !== undefined
      ? options.platform
      : typeof window !== "undefined"
        ? window.ogb?.platform ?? null
        : null;
  const platformOk =
    platform === null ||
    platform === "darwin" ||
    platform === "win32" ||
    platform === "linux";
  if (!platformOk) return false;
  if (options?.hasWebRtc !== undefined) return options.hasWebRtc;
  if (typeof window === "undefined") return true;
  return (
    typeof RTCPeerConnection !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

/** True only when the user explicitly opted in AND the runtime supports WebRTC. */
export function geminiLiveVoiceActive(
  prefs: GeminiLiveVoicePrefs = readGeminiLiveVoicePrefs(),
  options?: { platform?: string | null; hasWebRtc?: boolean },
): boolean {
  return prefs.enabled === true && geminiLiveVoiceSupported(options);
}
