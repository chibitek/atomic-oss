// The Windows dictation model (docs/chibitek/dictation.md, "Windows"):
// Parakeet TDT v3 int8, the sherpa-onnx export, about 670 MB, 25 European
// languages. Downloaded only when the person asks in Settings, from one
// pinned Hugging Face revision, each file checked against its SHA-256 before
// it is moved into place. Nothing is bundled and nothing is sent anywhere:
// the download is the only network use, and speech never leaves the PC.
//
// The same manifest is in native/AtomicDictationWin/src/model.rs (a Rust test
// fails if the two disagree).
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";

export const MODEL_ID = "parakeet-tdt-0.6b-v3-int8";
export const MODEL_REPO = "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8";
/** Pinned revision: a changed upstream file can never reach a person. */
export const MODEL_REVISION = "2bda32ec70b097a55adaa07d9a7173915b43cc78";

export const MODEL_FILES = Object.freeze([
  { name: "encoder.int8.onnx", size: 652184281, sha256: "acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247" },
  { name: "decoder.int8.onnx", size: 11845275, sha256: "179e50c43d1a9de79c8a24149a2f9bac6eb5981823f2a2ed88d655b24248db4e" },
  { name: "joiner.int8.onnx", size: 6355277, sha256: "3164c13fc2821009440d20fcb5fdc78bff28b4db2f8d0f0b329101719c0948b3" },
  { name: "tokens.txt", size: 93939, sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d" },
]);

export const MODEL_TOTAL_BYTES = MODEL_FILES.reduce((n, f) => n + f.size, 0);

export function modelUrl(name) {
  return `https://huggingface.co/${MODEL_REPO}/resolve/${MODEL_REVISION}/${name}`;
}

/** Where the model lives: Atomic's data folder, never the install folder. */
export function modelDir(userData) {
  return path.join(userData, "dictation-models", MODEL_ID);
}

/** Present with the right sizes (hashes were checked on download). */
export function modelInstalled(dir) {
  return MODEL_FILES.every((f) => {
    try { return statSync(path.join(dir, f.name)).size === f.size; } catch { return false; }
  });
}

/**
 * Download every missing file. Each goes to `<name>.part`, is hashed while it
 * streams, and is renamed into place only when size and hash match.
 * @param {{ dir: string, fetch?: typeof fetch, onProgress?: (p: { received: number, total: number }) => void, signal?: AbortSignal }} opts
 * @returns {Promise<{ ok: true } | { ok: false, code: "download-failed" | "checksum-mismatch" | "cancelled", file?: string }>}
 */
export async function downloadModel({ dir, fetch: fetchImpl = globalThis.fetch, onProgress, signal }) {
  mkdirSync(dir, { recursive: true });
  let received = MODEL_FILES.reduce((n, f) => n + (fileOk(dir, f) ? f.size : 0), 0);
  const report = () => { try { onProgress?.({ received, total: MODEL_TOTAL_BYTES }); } catch {} };
  report();
  for (const file of MODEL_FILES) {
    if (fileOk(dir, file)) continue;
    const final = path.join(dir, file.name);
    const part = `${final}.part`;
    rmSync(part, { force: true });
    let response;
    try {
      response = await fetchImpl(modelUrl(file.name), { signal, redirect: "follow" });
    } catch {
      return signal?.aborted ? { ok: false, code: "cancelled" } : { ok: false, code: "download-failed", file: file.name };
    }
    if (!response.ok || !response.body) return { ok: false, code: "download-failed", file: file.name };
    const hash = createHash("sha256");
    const out = createWriteStream(part);
    let size = 0;
    try {
      for await (const chunk of response.body) {
        const buf = Buffer.from(chunk);
        size += buf.length;
        if (size > file.size) throw new Error("too-big");
        hash.update(buf);
        if (!out.write(buf)) await new Promise((r) => out.once("drain", r));
        received += buf.length;
        report();
      }
      await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
    } catch {
      out.destroy();
      rmSync(part, { force: true });
      return signal?.aborted ? { ok: false, code: "cancelled" } : { ok: false, code: "checksum-mismatch", file: file.name };
    }
    if (size !== file.size || hash.digest("hex") !== file.sha256) {
      rmSync(part, { force: true });
      return { ok: false, code: "checksum-mismatch", file: file.name };
    }
    renameSync(part, final);
  }
  return { ok: true };
}

/** Remove the model (Settings > Dictation > Remove). */
export function removeModel(dir) {
  rmSync(dir, { recursive: true, force: true });
}

function fileOk(dir, file) {
  const p = path.join(dir, file.name);
  try { return existsSync(p) && statSync(p).size === file.size; } catch { return false; }
}
