// When a Windows process was created, as Unix epoch milliseconds.
//
// The lease uses this to tell its real owner from an unrelated process that
// was later handed the same pid. It used to ask `wmic`, which Windows 11 24H2
// no longer ships; every query then failed, the lease fell back to trusting
// the pid alone, and a reused pid kept Atomic from starting.
import { execFileSync } from "node:child_process";

const MAX_PID = 0x7fffffff;
// FILETIME counts 100 ns ticks from 1601-01-01; Unix time starts 1970-01-01.
const FILETIME_TICKS_PER_MS = 10_000n;
const FILETIME_UNIX_EPOCH_MS = 11_644_473_600_000n;

/** Fixed PowerShell arguments for one pid, or null when the pid is not a
 * plain positive integer. The pid is the only interpolated value. */
export function windowsCreationTimeArgs(pid) {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0 || pid > MAX_PID) return null;
  return [
    "-NoProfile", "-NonInteractive", "-Command",
    // ToFileTimeUtc is an integer, so the answer does not depend on the
    // machine's language, date format or time zone.
    `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if ($p) { $p.CreationDate.ToFileTimeUtc() }`,
  ];
}

/** Parse the FILETIME integer PowerShell printed. Anything else is null. */
export function parseFileTimeUtcMs(text) {
  const raw = String(text ?? "").trim();
  if (!/^\d{15,19}$/u.test(raw)) return null;
  const ms = BigInt(raw) / FILETIME_TICKS_PER_MS - FILETIME_UNIX_EPOCH_MS;
  return ms > 0n && ms <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(ms) : null;
}

/** Null means "could not tell" (not Windows, bad pid, PowerShell missing or
 * failed, process gone); callers then keep the pid-only check. */
export function windowsProcessCreationTimeMs(pid, { platform = process.platform, exec = execFileSync } = {}) {
  if (platform !== "win32") return null;
  const args = windowsCreationTimeArgs(pid);
  if (!args) return null;
  try {
    // windowsHide: PowerShell is a console program and the caller can be the
    // windowed main process, where a console window would flash on launch.
    return parseFileTimeUtcMs(exec("powershell.exe", args, { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }));
  } catch {
    return null;
  }
}
