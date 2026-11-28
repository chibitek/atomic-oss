// The one place a shell command is mapped to its RTK form (shared/addons.ts,
// "rtk"). Used by the Claude hook helper (hooks/rtk-hook.ts) and by the Claude
// driver's approval answer, so it imports nothing but Node built-ins: the
// hook helper is bundled as its own process.
//
// The mapping itself is RTK's (`rtk rewrite`). This module only decides when
// to ask for it and makes the result runnable: every `rtk` word RTK puts in
// front of a command becomes the absolute path of Atomic's launcher, because
// no `rtk` is on a bot's PATH. RTK's own permission verdict (its exit code 0
// "allow" versus 3 "ask") is never used: approval stays with the engine and
// Atomic, which see the command the model wrote.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MAX_COMMAND_BYTES = 8_000;

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

const RTK_WORD = /(^|[\s;&|(])rtk(?=\s)/g;

/** The runnable RTK form of `command`, or null to run it unchanged: RTK has no
 * filter for it, it already names rtk, it is too long, or RTK is missing. */
export function rtkRewrite(launcher: string, command: string, options: { cwd?: string; timeoutMs?: number } = {}): string | null {
  if (!command.trim() || /\brtk\b/.test(command) || Buffer.byteLength(command, "utf8") > MAX_COMMAND_BYTES) return null;
  let result: ReturnType<typeof spawnSync>;
  try {
    result = spawnSync(launcher, ["rewrite", command], {
      encoding: "utf8",
      timeout: options.timeoutMs ?? 2_000,
      ...(options.cwd ? { cwd: options.cwd } : {}),
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
  // 0 and 3 carry a rewrite; 1 is "no RTK form"; 2 is a deny rule in the
  // person's own Claude settings, which RTK leaves alone and so do we.
  if (result.status !== 0 && result.status !== 3) return null;
  const rewritten = String(result.stdout ?? "").trim();
  if (!rewritten || rewritten === command.trim() || rewritten.includes("\n")) return null;
  const runnable = rewritten.replace(RTK_WORD, (_match, lead: string) => `${lead}${shellQuote(launcher)}`);
  // Any `rtk` left outside a command position is text RTK produced that this
  // module cannot place; run the original rather than guess.
  if (/\brtk\b/.test(runnable.split(shellQuote(launcher)).join(""))) return null;
  return runnable;
}

/** Remove Atomic's launcher from the front of each command segment, giving
 * back what the model asked for: `'<launcher>' git status` → `git status`.
 * A person approving a command sees this form. */
export function withoutRtkLauncher(command: string, launcher: string): string {
  const quoted = shellQuote(launcher);
  return command.split(`${quoted} `).join("").split(`${launcher} `).join("");
}

interface PermissionRules { allow?: unknown; ask?: unknown; deny?: unknown }

function bashRules(file: string): string[] {
  let permissions: PermissionRules | undefined;
  try {
    permissions = (JSON.parse(readFileSync(file, "utf8")) as { permissions?: PermissionRules }).permissions;
  } catch {
    return [];
  }
  const rules: string[] = [];
  for (const list of [permissions?.allow, permissions?.ask, permissions?.deny]) {
    if (!Array.isArray(list)) continue;
    for (const rule of list) {
      if (typeof rule !== "string") continue;
      const trimmed = rule.trim();
      if (trimmed === "Bash") rules.push("");
      const match = /^Bash\((.*)\)$/s.exec(trimmed);
      if (match) rules.push(match[1]!.replace(/(:\*|\s*\*)$/, "").trim());
    }
  }
  return rules;
}

/** Claude settings a bot turn honours besides the ones Atomic writes: the
 * working folder's project settings (bots run with --setting-sources
 * project) and the machine's managed policy. */
export function claudeRuleFiles(cwd: string | undefined): string[] {
  const managed = process.platform === "darwin"
    ? "/Library/Application Support/ClaudeCode/managed-settings.json"
    : process.platform === "win32" ? "C:\\ProgramData\\ClaudeCode\\managed-settings.json" : "/etc/claude-code/managed-settings.json";
  return [managed, ...(cwd ? [join(cwd, ".claude", "settings.json"), join(cwd, ".claude", "settings.local.json")] : [])];
}

/** True when any Bash permission rule in `files` names a command in
 * `command`. Such a command is never rewritten, so the rule still sees it
 * exactly as the model wrote it. */
export function commandHasPermissionRule(command: string, files: readonly string[]): boolean {
  const rules = files.flatMap(bashRules);
  if (!rules.length) return false;
  const segments = command.split(/&&|\|\||;|\||\n/).map((segment) => segment.trim()).filter(Boolean);
  return rules.some((rule) => rule === "" || segments.some((segment) => segment.startsWith(rule)));
}
