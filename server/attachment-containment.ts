// Reads of stored attachments that refuse symlinks and anything else that is not a regular file in the store.
import { createHash } from "node:crypto";
import { closeSync, constants, createReadStream, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { dirname } from "node:path";

const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** The descriptor and size of a regular file directly inside `dir`, or null. The caller closes it. */
function openContained(dir: string, path: string): { fd: number; size: number } | null {
  let fd: number | undefined;
  try {
    const entry = lstatSync(path);
    if (!entry.isFile() || dirname(realpathSync(path)) !== realpathSync(dir)) return null;
    fd = openSync(path, READ_FLAGS);
    const opened = fstatSync(fd);
    if (opened.isFile() && opened.dev === entry.dev && opened.ino === entry.ino) return { fd, size: opened.size };
  } catch { /* missing or unreadable: not an attachment to serve */ }
  if (fd !== undefined) closeSync(fd);
  return null;
}

export function readContainedBytesSync(dir: string, path: string): Buffer | null {
  const file = openContained(dir, path);
  if (!file) return null;
  try {
    return readFileSync(file.fd);
  } catch {
    return null;
  } finally {
    closeSync(file.fd);
  }
}

/** Whether the stored file holds exactly these bytes; null when it is not a regular file in `dir`. */
export async function containedFileMatches(dir: string, path: string, bytes: number, sha256: string): Promise<boolean | null> {
  const file = openContained(dir, path);
  if (!file) return null;
  try {
    if (file.size !== bytes) return false;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path, { fd: file.fd, autoClose: false })) hash.update(chunk);
    return hash.digest("hex") === sha256;
  } finally {
    closeSync(file.fd);
  }
}
