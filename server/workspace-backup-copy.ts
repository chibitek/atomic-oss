import { writeFileAtomic } from "./atomic.ts";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, readSync, writeSync } from "node:fs";
import { MAX_WORKSPACE_BACKUP_BYTES } from "./workspace-backup-archive.ts";

type CopiedFile = { size: number; mode: number; sha256: string };

/** Export captures live files; restore keeps the strict staged-file check.
 * Reads stay on the opened descriptor, never a replacement symlink. Each live
 * attempt stops at its initial size so a growing log cannot run forever. */
export function copyRegular(source: string, destination: string, onLiveChange?: (kind: "changed" | "removed") => void): CopiedFile | null {
  let captured: CopiedFile | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    let input: number;
    try { input = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW); }
    catch (error) {
      if (!onLiveChange || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      onLiveChange(captured ? "changed" : "removed");
      return captured ?? null;
    }
    let output: number | undefined;
    try {
      const before = fstatSync(input);
      if (!before.isFile() || before.size > MAX_WORKSPACE_BACKUP_BYTES) throw new Error("A workspace file is not regular or exceeds the 64 GB backup limit.");
      const mode = before.mode & 0o100 ? 0o700 : 0o600;
      output = openSync(destination, attempt === 0 ? "wx" : constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_TRUNC, mode);
      const chunk = Buffer.allocUnsafe(1024 * 1024);
      const hash = createHash("sha256");
      let size = 0;
      while (!onLiveChange || size < before.size) {
        const length = onLiveChange ? Math.min(chunk.length, before.size - size) : chunk.length;
        const count = readSync(input, chunk, 0, length, null);
        if (!count) break;
        size += count;
        if (!onLiveChange && size > before.size) throw new Error("A staged workspace file changed during restore.");
        hash.update(chunk.subarray(0, count));
        let offset = 0;
        while (offset < count) offset += writeSync(output, chunk, offset, count - offset);
      }
      const after = fstatSync(input);
      const current = onLiveChange ? null : lstatSync(source);
      const changed = size !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs ||
        (current !== null && (current.ino !== before.ino || current.dev !== before.dev || current.isSymbolicLink()));
      if (changed && !onLiveChange) throw new Error("A staged workspace file changed during restore.");
      fsyncSync(output);
      captured = { size, mode, sha256: hash.digest("hex") };
      if (!changed) return captured;
      // ponytail: three bounded captures, then keep the bytes with a warning.
      // A filesystem snapshot is needed for point-in-time external file consistency.
      if (attempt === 2) { onLiveChange?.("changed"); return captured; }
    } finally {
      closeSync(input);
      if (output !== undefined) closeSync(output);
    }
  }
  return captured ?? null;
}

// File indexes grow with workspace entry count. Keep a bounded metadata
// budget large enough for up to 1,000,000-entry workspaces on export and restore.
export const MAX_METADATA_BYTES = 256 * 1024 ** 2;

export function entryExists(path: string): boolean {
  try { lstatSync(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}
export function privateJson(path: string): unknown {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_METADATA_BYTES) throw new Error("Workspace backup metadata is too large or is not a regular file.");
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally { closeSync(fd); }
}
export function writeJson(path: string, value: unknown): void {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > MAX_METADATA_BYTES) throw new Error("Workspace backup metadata exceeds the size limit.");
  writeFileAtomic(path, text, { mode: 0o600 });
}
