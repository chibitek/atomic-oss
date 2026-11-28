// Atomic dictation persistence. Atomic Engineering, 2026-10-29.
// Keep a last-good copy; unreadable preferences must never become saved defaults.
import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { normalizeSettings } from "./dictation-settings.mjs";

function readObject(file) {
  const value = JSON.parse(readFileSync(file, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid dictation preferences");
  return value;
}

function readSaved(file) {
  try { return readObject(file); } catch (primaryError) {
    // A permission or I/O error is not a new installation.
    if (primaryError.code && primaryError.code !== "ENOENT") throw primaryError;
    try { return readObject(`${file}.bak`); } catch (backupError) {
      if (primaryError.code === "ENOENT" && backupError.code === "ENOENT") return {};
      throw new Error("Saved dictation settings could not be read. They have been left untouched; restore dictation.json from a backup.", { cause: primaryError });
    }
  }
}

function writeAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = openSync(temporary, "wx", 0o600);
    writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temporary, file);
  } finally {
    if (fd !== undefined) closeSync(fd);
    rmSync(temporary, { force: true });
  }
}

export function readDictationSettings(file, platform = "darwin") {
  return normalizeSettings(readSaved(file), platform);
}

export function saveDictationSettings(file, settings) {
  const previous = readSaved(file);
  // Backup succeeds before replacing anything. Preserve fields from newer builds.
  if (Object.keys(previous).length) writeAtomic(`${file}.bak`, previous);
  writeAtomic(file, { ...previous, ...settings });
}
