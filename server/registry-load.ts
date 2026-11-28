import { readFileSync } from "node:fs";
import { writeFileAtomic } from "./atomic.ts";

// The roster files (bots.json, groups.json) are rewritten whole on every
// change, so what the server loads at boot is what the next save writes
// back. Reading a damaged file as "no bots" would therefore erase the
// roster for good. A missing file is a new workspace; anything else that
// cannot be read as a list of records is a failure, answered from the copy
// kept at the last good boot or, with no such copy, by refusing to start.

export class RegistryUnreadableError extends Error {
  readonly file: string;
  readonly reason: string;
  readonly kept: string | null;

  constructor(file: string, reason: string, kept: string | null) {
    super(
      `${file} could not be read (${reason}) and there is no earlier good copy to fall back on. `
      + "Atomic will not start with an empty roster, because the next save would replace this file. "
      + (kept ? `The unreadable file was copied to ${kept}. ` : "")
      + "Restore the file from a backup, or move it aside to start a new roster.",
    );
    this.name = "RegistryUnreadableError";
    this.file = file;
    this.reason = reason;
    this.kept = kept;
  }
}

export function lastGoodPath(file: string): string {
  return `${file}.last-good`;
}

type Read<T> =
  | { state: "missing" }
  | { state: "ok"; text: string; records: T[] }
  | { state: "bad"; text: string | null; reason: string };

function readRecords<T>(file: string): Read<T> {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { state: "missing" };
    return { state: "bad", text: null, reason: code ?? "read failed" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { state: "bad", text, reason: "not valid JSON" };
  }
  if (!Array.isArray(parsed)) return { state: "bad", text, reason: "not a list" };
  if (!parsed.every((entry) => entry !== null && typeof entry === "object" && !Array.isArray(entry))) {
    return { state: "bad", text, reason: "an entry is not a record" };
  }
  return { state: "ok", text, records: parsed as T[] };
}

function keepUnreadable(file: string, text: string | null, now: () => number): string | null {
  if (text === null) return null;
  const kept = `${file}.unreadable-${now()}`;
  try {
    writeFileAtomic(kept, text, { mode: 0o600 });
    return kept;
  } catch {
    return null;
  }
}

export function loadRegistry<T>(
  file: string,
  options: { warn?: (message: string) => void; now?: () => number } = {},
): T[] {
  const warn = options.warn ?? ((message: string) => console.error(message));
  const primary = readRecords<T>(file);
  if (primary.state === "missing") return [];
  if (primary.state === "ok") {
    const good = readRecords<T>(lastGoodPath(file));
    if (good.state !== "ok" || good.text !== primary.text) {
      try {
        writeFileAtomic(lastGoodPath(file), primary.text, { mode: 0o600 });
      } catch (error) {
        warn(`[registry] could not keep a good copy of ${file}: ${(error as Error).message}`);
      }
    }
    return primary.records;
  }
  const kept = keepUnreadable(file, primary.text, options.now ?? Date.now);
  const good = readRecords<T>(lastGoodPath(file));
  if (good.state !== "ok") throw new RegistryUnreadableError(file, primary.reason, kept);
  warn(
    `[registry] ${file} could not be read (${primary.reason}); loaded the copy kept at the last good start instead.`
    + (kept ? ` The unreadable file was copied to ${kept}.` : ""),
  );
  return good.records;
}
