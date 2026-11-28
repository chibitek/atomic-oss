// Settings → AI & accounts → Local models: the Ollama models worth offering in
// "Get models", and whether one fits this machine's memory. The server and the
// UI both read this table.

/** A model Atomic suggests downloading. Every one can call tools, which is
 * what a bot needs. `sizeGb` is Ollama's download size for the tag. */
export interface SuggestedLocalModel {
  tag: string;
  label: string;
  sizeGb: number;
  /** One plain line on what it is good at. */
  note: string;
}

export const SUGGESTED_LOCAL_MODELS: readonly SuggestedLocalModel[] = [
  { tag: "gemma4:e4b", label: "Gemma 4", sizeGb: 6.6, note: "Google's model. Atomic's pick for Macs with 16 GB or more." },
  { tag: "gemma4:e2b-it-qat", label: "Gemma 4 (small)", sizeGb: 4.3, note: "A lighter Gemma 4 for light tasks on 8 GB Macs." },
  { tag: "qwen3:4b", label: "Qwen 3 (4B)", sizeGb: 2.5, note: "Small and quick. Good for simple tasks." },
  { tag: "qwen3:8b", label: "Qwen 3 (8B)", sizeGb: 5.2, note: "A good everyday model for most Macs." },
  { tag: "llama3.1:8b", label: "Llama 3.1 (8B)", sizeGb: 4.9, note: "Meta's general model. Steady with tools." },
  { tag: "granite3.3:8b", label: "Granite 3.3 (8B)", sizeGb: 4.9, note: "IBM's business-focused model." },
  { tag: "qwen3:14b", label: "Qwen 3 (14B)", sizeGb: 9.3, note: "Noticeably smarter. Needs 16 GB or more." },
  { tag: "gpt-oss:20b", label: "gpt-oss (20B)", sizeGb: 14, note: "OpenAI's open model. Strong reasoning." },
  { tag: "devstral:24b", label: "Devstral (24B)", sizeGb: 14, note: "Mistral's model for coding work." },
  { tag: "mistral-small3.2:24b", label: "Mistral Small 3.2 (24B)", sizeGb: 15, note: "Mistral's general model." },
  { tag: "qwen3-coder:30b", label: "Qwen 3 Coder (30B)", sizeGb: 19, note: "Built for coding and tools. Fast for its size." },
  { tag: "qwen3:32b", label: "Qwen 3 (32B)", sizeGb: 20, note: "Qwen's largest dense model." },
  { tag: "gpt-oss:120b", label: "gpt-oss (120B)", sizeGb: 65, note: "OpenAI's large open model. Needs 96 GB or more." },
];

/** "fits": leaves room for the chat and the rest of the Mac.
 * "tight": loads, but the Mac may slow down while it runs.
 * "tooBig": will not load well. */
export type LocalModelFit = "fits" | "tight" | "tooBig";

const GB = 1024 ** 3;

export function localModelFit(sizeBytes: number, totalMemoryBytes: number): LocalModelFit {
  if (!(totalMemoryBytes > 0)) return "fits";
  // The weights, a working context on top, and memory for everything else.
  if (sizeBytes * 1.25 + 6 * GB <= totalMemoryBytes) return "fits";
  if (sizeBytes + 3 * GB <= totalMemoryBytes) return "tight";
  return "tooBig";
}

export function suggestedModelBytes(model: SuggestedLocalModel): number {
  return Math.round(model.sizeGb * GB);
}

/** Ollama model tags: a name with an optional namespace and tag, like
 * `qwen3:8b` or `library/llama3.1:latest` or `hf.co/org/repo:Q4_K_M`. */
const MODEL_TAG = /^[a-z0-9][a-z0-9._/-]*(?::[a-z0-9][a-z0-9._-]*)?$/i;

export function validLocalModelTag(value: unknown): value is string {
  return typeof value === "string" && value.length <= 200 && MODEL_TAG.test(value) && !value.includes("..") && !value.includes("//");
}

/** A model Ollama lists that runs on ollama.com rather than this machine:
 * a `:cloud` or `-cloud` tag, or (from /api/tags or /api/show) a row that
 * names a remote host or model. It bills an Ollama plan: never local, never
 * free. The one test every local-model path uses. */
export function isOllamaCloudModel(model: string | { name?: unknown; model?: unknown; remote_host?: unknown; remote_model?: unknown }): boolean {
  if (typeof model === "string") return /(?::|-)cloud$/i.test(model);
  const name = typeof model.name === "string" ? model.name : typeof model.model === "string" ? model.model : "";
  return /(?::|-)cloud$/i.test(name) || Boolean(model.remote_host) || Boolean(model.remote_model);
}

// ── the one model the setup wizard recommends ──────────────────────────

/** What the setup wizard needs to know about this computer. */
export interface MachineInfo {
  platform: string;
  arch: string;
  memoryBytes: number;
}

/** The setup wizard's "Free local AI" pick, decided by chip and memory alone:
 * - Apple silicon with 16 GB or more: Gemma 4 (`gemma4:e4b`, 6.6 GB), installed by default.
 * - Apple silicon with 8 GB to under 16 GB: the smaller `gemma4:e2b-it-qat`
 *   (4.3 GB), offered but not installed by default, for light tasks.
 * - Intel Macs: nothing recommended; local models run slowly there.
 * - Windows and Linux: the same memory tiers (Erick, 2026-10-24: every OS).
 * - Under 8 GB: nothing recommended.
 * Tags are explicit (never `latest`) so the download size is predictable. */
export type LocalModelRecommendation =
  | { kind: "default"; model: SuggestedLocalModel }
  | { kind: "optional"; model: SuggestedLocalModel }
  | { kind: "none"; reason: "intel" | "lowMemory" };

export const RECOMMENDED_LOCAL_MODEL = "gemma4:e4b";
export const LIGHT_LOCAL_MODEL = "gemma4:e2b-it-qat";

/** Macs report exactly 16 GiB; a little slack keeps a rounding quirk from
 * moving a 16 GB Mac into the 8 GB tier. */
const SIXTEEN_GB = 15.5 * GB;
const EIGHT_GB = 7.5 * GB;

export function recommendLocalModel(machine: MachineInfo): LocalModelRecommendation {
  if (machine.platform === "darwin" && machine.arch !== "arm64") return { kind: "none", reason: "intel" };
  const model = (tag: string) => SUGGESTED_LOCAL_MODELS.find((entry) => entry.tag === tag)!;
  if (machine.memoryBytes >= SIXTEEN_GB) return { kind: "default", model: model(RECOMMENDED_LOCAL_MODEL) };
  if (machine.memoryBytes >= EIGHT_GB) return { kind: "optional", model: model(LIGHT_LOCAL_MODEL) };
  return { kind: "none", reason: "lowMemory" };
}
