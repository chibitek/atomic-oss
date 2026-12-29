import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

function normalizeSourcePath(rawPath) {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    throw new Error("A file path is required");
  }

  if (/^file:\/\//i.test(rawPath)) {
    try {
      return fileURLToPath(rawPath);
    } catch {
      throw new Error("That file path is invalid");
    }
  }

  if (!path.isAbsolute(rawPath)) throw new Error("That file path is invalid");
  return rawPath;
}

async function canonicalPath(target, fsp, message) {
  try {
    return await fsp.realpath(target);
  } catch {
    throw new Error(message);
  }
}

function assertInside(root, target) {
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error("Only files created by your bots can be saved");
  }
}

function assertRegularFile(stats) {
  if (!stats.isFile()) throw new Error("That path is not a file");
}

function isSameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

// Paths come from model-rendered markdown, so they are untrusted. Resolve the
// root and target before checking containment, then retain the target identity
// for the open step below.
async function resolveSource(rawPath, { home, fsp, platform }) {
  const target = normalizeSourcePath(rawPath);
  const root = await canonicalPath(
    path.join(home, ".atomic-app"),
    fsp,
    "Only files created by your bots can be saved",
  );
  const filePath = await canonicalPath(target, fsp, "That file no longer exists");
  assertInside(root, filePath);

  const stats = await fsp.stat(filePath, { bigint: true });
  assertRegularFile(stats);
  if (platform === "win32") {
    const pathAfterStat = await canonicalPath(filePath, fsp, "That file no longer exists");
    assertInside(root, pathAfterStat);
  }
  return { filePath, stats };
}

// Kept as a narrow validation seam for callers and tests that only need the
// canonical path. The save flow uses withSavableFile so it cannot forget to
// close the stable source handle.
export async function resolveSavablePath(rawPath, { home, fsp = fs.promises, platform = process.platform } = {}) {
  return (await resolveSource(rawPath, { home, fsp, platform })).filePath;
}

async function openSavableFile(rawPath, { home, fsp, platform }) {
  const source = await resolveSource(rawPath, { home, fsp, platform });
  const noFollow = platform === "win32" ? 0 : fs.constants.O_NOFOLLOW ?? 0;
  const handle = await fsp.open(source.filePath, fs.constants.O_RDONLY | noFollow);
  try {
    const openedStats = await handle.stat({ bigint: true });
    assertRegularFile(openedStats);
    if (platform === "win32" && !isSameFile(source.stats, openedStats)) {
      throw new Error("That file changed while it was being opened");
    }
    return { handle, filePath: source.filePath, stats: openedStats };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

// The callback owns the save operation while this module owns the source
// handle. This keeps validation, stable copying, and cleanup at one seam.
export async function withSavableFile(
  rawPath,
  { home, fsp = fs.promises, platform = process.platform } = {},
  operation,
) {
  const { handle, filePath, stats } = await openSavableFile(rawPath, { home, fsp, platform });
  try {
    return await operation({
      filePath,
      defaultName: path.basename(filePath),
      copyTo: async (destination) => {
        // Saving onto the source itself, or a hard link or link to it, would truncate it before it is read.
        // It is already saved there, so there is nothing to copy. Open the destination without truncating it
        // and judge the opened file, so a destination swapped for a link to the source after a path check
        // cannot slip past: only a different file is truncated, and only once it is open.
        let out;
        try {
          out = await fsp.open(destination, fs.constants.O_WRONLY | fs.constants.O_CREAT);
        } catch (error) {
          // A read-only source saved onto itself cannot be opened for writing, but there is nothing to write.
          if (error?.code === "EACCES" || error?.code === "EPERM") {
            const destinationStats = await fsp.stat(destination, { bigint: true }).catch(() => null);
            if (destinationStats && isSameFile(stats, destinationStats)) return;
          }
          throw error;
        }
        // Once the write stream exists it owns the handle and closes it, even when the copy fails;
        // closing it again here would throw, and pipeline waits for that close to finish.
        let writing = false;
        try {
          if (isSameFile(stats, await out.stat({ bigint: true }))) return;
          await out.truncate(0);
          const destinationStream = out.createWriteStream({ start: 0 });
          writing = true;
          await pipeline(
            handle.createReadStream({ autoClose: false, start: 0 }),
            destinationStream,
          );
        } finally {
          if (!writing) await out.close();
        }
      },
    });
  } finally {
    await handle.close();
  }
}

// The name the save dialog opens on: "report.docx", or "report (2).docx" when
// that already exists, so accepting the default never quietly replaces an
// earlier download. Only a suggestion — the user can type over it, and the
// dialog's own overwrite confirmation covers the final choice. Bounded so a
// directory full of collisions cannot spin forever.
export async function defaultSaveName(dir, sourcePath, { fsp = fs.promises } = {}) {
  const ext = path.extname(sourcePath);
  const stem = path.basename(sourcePath, ext);
  for (let n = 1; n < 1000; n += 1) {
    const candidate = path.join(dir, n === 1 ? `${stem}${ext}` : `${stem} (${n})${ext}`);
    try {
      await fsp.access(candidate);
    } catch {
      return candidate;
    }
  }
  return path.join(dir, `${stem}${ext}`);
}

export function collisionFreeDownloadPath(dir, sourcePath, { existsSync = fs.existsSync } = {}) {
  const fileName = path.basename(sourcePath);
  const ext = path.extname(fileName);
  const stem = path.basename(fileName, ext);
  for (let n = 0; ; n += 1) {
    const candidate = path.join(dir, n === 0 ? fileName : `${stem} (${n})${ext}`);
    if (!existsSync(candidate)) return candidate;
  }
}
