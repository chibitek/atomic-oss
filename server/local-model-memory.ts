// How much memory a local model takes, and how much of this computer's memory
// local models may use (docs/plans/2026-12-01-local-model-picker.md). Pure
// where it can be: the OS reads are the last two functions and take their
// readers as arguments, so tests never touch the real machine.
import { execFileSync } from "node:child_process";
import { freemem, totalmem } from "node:os";

export const GB = 1024 ** 3;

/** How full memory is: macOS's own pressure level, or free memory elsewhere. */
export type MemoryPressure = "normal" | "warn" | "critical";

/** The server's KV cache type (`OLLAMA_KV_CACHE_TYPE`); f16 when nothing says otherwise. */
export type KvCacheType = "f16" | "q8_0" | "q4_0";

export interface MemoryInfo {
  total: number;
  pressure: MemoryPressure;
  kvCacheType: KvCacheType;
}

/** Bytes per KV element: f16 is 2; q8_0 and q4_0 store a block of 32 in 34 and 18 bytes. */
const KV_BYTES: Record<KvCacheType, number> = { f16: 2, q8_0: 34 / 32, q4_0: 18 / 32 };

/** Share of total memory local models may use: a workstation, or a computer
 * that also runs other services (Erick, 2026-12-01). */
const WORKSTATION_SHARE = 0.6;
const ALWAYS_ON_SHARE = 0.5;

/** How many models smaller than the best one a pressure level steps down. */
export const PRESSURE_STEPS: Record<MemoryPressure, number> = { normal: 0, warn: 1, critical: 2 };

/** The window assumed when a server does not say what it serves. Atomic
 * Engine refuses a model under 64,000 tokens (drivers/hermes-context-floor.ts). */
export const ASSUMED_CONTEXT_TOKENS = 65_536;

/** The most context Atomic asks a local server for (Erick, 2026-12-01). A model
 * advertising 262,144 would otherwise be sized, and loaded, at that window: the
 * picker sizes its KV cache at this many tokens or fewer, and the engine's
 * provider block in config.yaml carries the same figure as `context_length`,
 * which the engine reads as the cap on the num_ctx it sends
 * (ensureHermesInjectProvider). */
export const LOCAL_CONTEXT_CAP = 131_072;

/** With no architecture details at all, KV cache at 16,384 tokens is taken as
 * half the weights (qwen3:8b measures 0.46 at f16) and grows with the window. */
const KV_WEIGHT_RATIO = 0.5;
const KV_RATIO_TOKENS = 16_384;

export const memoryBudget = (totalBytes: number, runsOtherServices: boolean): number =>
  totalBytes * (runsOtherServices ? ALWAYS_ON_SHARE : WORKSTATION_SHARE);

const count = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined);

/** K and V elements one token adds to the KV cache, from Ollama's /api/show
 * `model_info`. Exact when it lists the layers, KV heads and head size (KV
 * heads may be one number or one per layer, with 0 for layers without
 * attention); an upper bound of layers times embedding length when it lists
 * only those (KV width at most half the embedding for a grouped-query model);
 * undefined when it lists neither. Sliding windows are ignored, which only
 * over-estimates. */
export function kvElementsPerToken(modelInfo: unknown): number | undefined {
  if (!modelInfo || typeof modelInfo !== "object") return undefined;
  const info = modelInfo as Record<string, unknown>;
  const arch = typeof info["general.architecture"] === "string" ? info["general.architecture"] : undefined;
  const read = (name: string) => (arch ? info[`${arch}.${name}`] : undefined);
  const layers = count(read("block_count"));
  const embedding = count(read("embedding_length"));
  const heads = count(read("attention.head_count"));
  const kvHeads = read("attention.head_count_kv") ?? heads;
  const keyLength = count(read("attention.key_length")) ?? (embedding && heads ? embedding / heads : undefined);
  const valueLength = count(read("attention.value_length")) ?? keyLength;
  if (layers && keyLength && valueLength && kvHeads !== undefined) {
    const perLayer = Array.isArray(kvHeads) ? kvHeads.map((value) => count(value) ?? 0) : Array.from({ length: layers }, () => count(kvHeads) ?? 0);
    const total = perLayer.reduce((sum, value) => sum + value, 0);
    if (total > 0) return total * (keyLength + valueLength);
  }
  return layers && embedding ? layers * embedding : undefined;
}

export interface Footprint {
  weightsBytes: number;
  kvElementsPerToken?: number;
  contextTokens: number;
}

/** Weights plus the KV cache for the window Atomic asks the server for, never
 * more than LOCAL_CONTEXT_CAP. */
export function footprintBytes(model: Footprint, kvCacheType: KvCacheType): number {
  const tokens = Math.min(model.contextTokens, LOCAL_CONTEXT_CAP);
  const kv = model.kvElementsPerToken !== undefined
    ? model.kvElementsPerToken * KV_BYTES[kvCacheType] * tokens
    : model.weightsBytes * KV_WEIGHT_RATIO * (tokens / KV_RATIO_TOKENS);
  return model.weightsBytes + kv;
}

/** Free memory elsewhere is a rough read: below 10% is a warning, below 5% critical. */
export function pressureFromFree(freeBytes: number, totalBytes: number): MemoryPressure {
  const free = totalBytes > 0 ? freeBytes / totalBytes : 1;
  return free < 0.05 ? "critical" : free < 0.1 ? "warn" : "normal";
}

/** `sysctl kern.memorystatus_vm_pressure_level` is 1 (normal), 2 (warning) or 4 (critical). */
export function pressureFromSysctl(level: string): MemoryPressure {
  const value = Number(level.trim());
  return value >= 4 ? "critical" : value >= 2 ? "warn" : "normal";
}

/** Quantized KV needs flash attention; without both settings the cache is f16. */
export function kvCacheTypeFrom(read: (name: string) => string | undefined): KvCacheType {
  const flash = ["1", "true"].includes((read("OLLAMA_FLASH_ATTENTION") ?? "").trim().toLowerCase());
  const type = (read("OLLAMA_KV_CACHE_TYPE") ?? "").trim();
  return flash && (type === "q8_0" || type === "q4_0") ? type : "f16";
}

/** The Ollama menu-bar app reads its settings from launchd's environment
 * (electron/ollama-memory.mjs), so that is where its KV cache type lives. */
const launchctlGetenv = (name: string): string | undefined => {
  try {
    return execFileSync("/bin/launchctl", ["getenv", name], { encoding: "utf8", timeout: 1_000, stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  } catch {
    return undefined;
  }
};

/** This computer's memory as the picker sees it right now. */
export function machineMemory(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): MemoryInfo {
  const total = totalmem();
  let pressure = pressureFromFree(freemem(), total);
  if (platform === "darwin") {
    try {
      pressure = pressureFromSysctl(execFileSync("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], { encoding: "utf8", timeout: 1_000 }));
    } catch { /* keep the free-memory read */ }
  }
  const read = (name: string) => env[name] || (platform === "darwin" ? launchctlGetenv(name) : undefined);
  return { total, pressure, kvCacheType: kvCacheTypeFrom(read) };
}
