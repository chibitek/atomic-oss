// What the setup wizard and Settings > AI & accounts did on this computer:
// engine checks that failed or were slow, installs and their output,
// sign-ins that did not finish. Kept in memory (the last 200 entries) and
// echoed to the server log, so Settings > General > Export diagnostics carries
// it and a person can send us exactly what went wrong.
//
// Every entry goes through the same credential scrub as the native log
// (shared/redact.ts) before it is stored: a CLI's output can carry a token.
import { redactSecretsInText } from "./redact.ts";

export interface SetupLogEntry {
  at: string;
  /** "detect", "install", "sign-in", "job". */
  area: string;
  /** The engine or tool, when there is one. */
  subject?: string;
  message: string;
  /** Command output, for Show details. */
  detail?: string;
}

const MAX_ENTRIES = 200;
const MAX_DETAIL = 4_000;
const entries: SetupLogEntry[] = [];

export function setupLog(area: string, message: string, options: { subject?: string; detail?: string } = {}): void {
  const entry: SetupLogEntry = {
    at: new Date().toISOString(),
    area,
    ...(options.subject ? { subject: options.subject } : {}),
    message: redactSecretsInText(message).slice(0, 1_000),
    ...(options.detail?.trim() ? { detail: redactSecretsInText(options.detail).slice(-MAX_DETAIL) } : {}),
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
  const detail = entry.detail ? `\n${entry.detail.split(/\r?\n/).map((line) => `    ${line}`).join("\n")}` : "";
  console.log(`[setup] ${area}${entry.subject ? ` ${entry.subject}` : ""}: ${entry.message}${detail}`);
}

export function setupLogEntries(): SetupLogEntry[] {
  return entries.map((entry) => ({ ...entry }));
}

/** Plain text for the diagnostics file. */
export function setupLogText(): string {
  return entries
    .map((entry) => `${entry.at} ${entry.area}${entry.subject ? ` ${entry.subject}` : ""}: ${entry.message}${entry.detail ? `\n${entry.detail.split(/\r?\n/).map((line) => `    ${line}`).join("\n")}` : ""}`)
    .join("\n");
}

export function clearSetupLogForTests(): void {
  entries.length = 0;
}
