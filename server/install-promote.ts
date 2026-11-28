// Moving a finished install folder into place on Windows, where a rename
// or delete is refused (EPERM/EBUSY/EACCES, not a clear "in use") while
// anything holds a file inside: the antivirus scanning a brand-new .exe, or
// a program that was just started from there. Installers stage, promote
// with promoteDirectory, and only then start the program from its final
// place, writing their "installed" marker last, so a failed check never
// leaves a version that looks installed.
import { cp, rename, rm } from "node:fs/promises";

/** Windows refuses to rename or delete a file something still holds open,
 * with EPERM/EBUSY/EACCES rather than a clear "in use": the runtime the
 * validator just stopped or an antivirus scan of a brand-new executable.
 * Retry briefly; persistent refusals still fail. */
export function transientWindowsFileError(error: unknown): boolean {
  const code = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  return code === "EPERM" || code === "EBUSY" || code === "EACCES" || code === "ENOTEMPTY";
}

export interface RetryOptions {
  attempts?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Retry a filesystem step on the transient Windows refusals above, with
 * growing delays (default: 8 tries, 0.25 s → 2 s, about 10 s in total).
 * Anything else, and the final failure, surface unchanged. */
export async function retryOnWindowsFileLock<T>(step: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = options.attempts ?? 8;
  const sleep = options.sleep ?? wait;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await step();
    } catch (error) {
      if (attempt >= attempts || !transientWindowsFileError(error)) throw error;
      await sleep(Math.min(2_000, (options.delayMs ?? 250) * 2 ** (attempt - 1)));
    }
  }
}

/** Move a finished staging folder into place. A rename, retried while
 * Windows reports the transient sharing errors an antivirus scan causes
 * (about 15 s), then a copy when the rename still cannot happen: the copy
 * reads the files, which a scan allows, and the staging folder is removed
 * by the caller. */
export async function promoteDirectory(
  from: string,
  to: string,
  options: { rename?: (from: string, to: string) => Promise<void>; copy?: (from: string, to: string) => Promise<void>; retry?: RetryOptions } = {},
): Promise<void> {
  const move = options.rename ?? rename;
  try {
    await retryOnWindowsFileLock(() => move(from, to), { attempts: 10, ...options.retry });
  } catch (error) {
    if (!transientWindowsFileError(error)) throw error;
    const copy = options.copy ?? ((source: string, target: string) => cp(source, target, { recursive: true, errorOnExist: true, force: false }));
    try {
      await copy(from, to);
    } catch (copyError) {
      await removeDirectoryQuietly(to);
      throw copyError;
    }
  }
}

/** Remove a folder, retrying the transient Windows refusals; a folder that
 * stays locked is logged and left (callers gate use on a marker file). */
export async function removeDirectoryQuietly(directory: string, note = "it is not used"): Promise<void> {
  try {
    await retryOnWindowsFileLock(() => rm(directory, { recursive: true, force: true }));
  } catch (error) {
    console.warn(`could not remove ${directory} (${error instanceof Error ? error.message : String(error)}); ${note}`);
  }
}
