import { claudeDesktopAppInstalled, findCliCandidates, searchedInstallDirs } from "../env-path.ts";
import { describeProbeFailure, probeCli, type ProbeResult } from "../procs.ts";

/** Why `claude --version` did not answer, in plain words: what failed, and
 * for a missing program where Atomic looked, plus the Claude desktop app
 * case (installed, but without the Claude Code part Atomic uses). */
export function claudeMissingReason(
  cli: string,
  probe: ProbeResult,
  context: { searched?: string[]; desktopApp?: boolean } = {},
): string {
  const failure = describeProbeFailure(cli, ["--version"], probe);
  if (probe.launchError !== "ENOENT") return failure;
  const searched = context.searched ?? searchedInstallDirs();
  const desktopApp = context.desktopApp ?? claudeDesktopAppInstalled();
  const lead = desktopApp
    ? "The Claude app is installed, but Claude Code (the part of Claude that Atomic runs) was not found. Installing it uses the same Claude plan and sign-in."
    : "Claude Code was not found on this computer.";
  const looked = searched.length ? `\nAtomic looked on its PATH and in:\n${searched.map((dir) => `  ${dir}`).join("\n")}` : "";
  return `${lead}\n${failure}${looked}`;
}


/** Allow the first launch enough time for macOS's malware scan. */
export async function probeClaudeInstall(cli: string, env: NodeJS.ProcessEnv): Promise<{ version: string; location?: string } | { reason: string }> {
  const probe = await probeCli(cli, ["--version"], { timeoutMs: 15_000, env });
  const version = probe.ok ? probe.stdout.trim() : "";
  if (!version) return { reason: probe.ok ? `\`${cli} --version\` printed nothing` : claudeMissingReason(cli, probe) };
  return { version, location: findCliCandidates(cli.trim())[0] };
}
