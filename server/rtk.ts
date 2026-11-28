// The bundled RTK program (shared/addons.ts, "rtk"; third_party/rtk): where
// it is, and the launcher every engine runs it through.
//
// The binary is built from the vetted source with no telemetry endpoint
// compiled in (scripts/build-rtk.mjs). The launcher keeps everything RTK
// writes inside Atomic's data folder and turns its telemetry off a second
// time, so nothing depends on how a person's shell or ~/Library is set up.
import { accessSync, constants, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import { SERVER_ROOT } from "./proxy-paths.ts";
import { shellQuote } from "./rtk-rewrite.ts";

export const RTK_DATA_DIR = join(DATA_DIR, "rtk");
/** Where rtkLauncher() writes the launcher for this data folder. */
export const RTK_LAUNCHER_PATH = join(RTK_DATA_DIR, "bin", "rtk");

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The bundled RTK binary, or null when this build does not ship one (the
 * Intel app built on a Mac without the x86_64 Rust target, Windows, Linux). */
export function rtkBinary(env: NodeJS.ProcessEnv = process.env, serverRoot: string = SERVER_ROOT): string | null {
  if (process.platform === "win32") return null;
  const candidates = [
    env.OMB_RTK_BINARY,
    // the desktop app says where Resources is
    env.OMB_RESOURCES_PATH ? join(env.OMB_RESOURCES_PATH, "rtk", "rtk") : undefined,
    // packaged: Resources/server → Resources/rtk
    join(serverRoot, "..", "rtk", "rtk"),
    // dev tree: what `pnpm build:rtk` staged for this Mac
    join(serverRoot, "..", "dist-native", "rtk", `${process.platform}-${process.arch}`, "rtk"),
  ];
  return candidates.find((path): path is string => Boolean(path) && existsSync(path!) && executable(path!)) ?? null;
}

/** What Settings > Add-ons says about RTK here. Windows has no RTK build
 * yet, which is the OS, not a missing piece of this copy. */
export function rtkLocalStatus(
  platform: NodeJS.Platform = process.platform,
  binary: () => string | null = () => rtkBinary(),
): { available: boolean; unavailableReason?: "platform" } {
  if (platform === "win32") return { available: false, unavailableReason: "platform" };
  return { available: Boolean(binary()) };
}

/** The launcher script's text for `binary`, with RTK's state under `dataDir`. */
export function rtkLauncherScript(binary: string, dataDir: string): string {
  return [
    "#!/bin/sh",
    "# Written by Atomic: runs its bundled RTK with RTK's files in Atomic's data folder.",
    "unset RTK_TRUST_PROJECT_FILTERS RTK_TELEMETRY_URL RTK_TELEMETRY_TOKEN",
    "RTK_TELEMETRY_DISABLED=1",
    "RTK_SUPPRESS_HOOK_WARNING=1",
    `RTK_DB_PATH=${shellQuote(join(dataDir, "history.db"))}`,
    `RTK_RECALL_DB=${shellQuote(join(dataDir, "recall.db"))}`,
    `RTK_TEE_DIR=${shellQuote(join(dataDir, "tee"))}`,
    "export RTK_TELEMETRY_DISABLED RTK_SUPPRESS_HOOK_WARNING RTK_DB_PATH RTK_RECALL_DB RTK_TEE_DIR",
    `exec ${shellQuote(binary)} "$@"`,
    "",
  ].join("\n");
}

/** The launcher's path, written (or refreshed) next to RTK's data; null when
 * no RTK binary ships with this build. */
export function rtkLauncher(env: NodeJS.ProcessEnv = process.env, dataDir: string = RTK_DATA_DIR): string | null {
  const binary = rtkBinary(env);
  if (!binary) return null;
  const path = join(dataDir, "bin", "rtk");
  const script = rtkLauncherScript(binary, dataDir);
  try {
    if (!existsSync(path) || readFileSync(path, "utf8") !== script) {
      mkdirSync(join(dataDir, "bin"), { recursive: true, mode: 0o700 });
      mkdirSync(join(dataDir, "tee"), { recursive: true, mode: 0o700 });
      writeFileAtomic(path, script, { mode: 0o700 });
    }
  } catch {
    return null;
  }
  return path;
}

/** Rules for engines that run their own shell and take the add-on as text:
 * which commands to send through RTK, and which never to. */
export function rtkInstructions(launcher: string): string {
  const run = shellQuote(launcher);
  return [
    "RTK is installed for you. It shortens long command output (tests, builds, linters, git, file listings, searches, logs) before you read it, and keeps the exit code.",
    `To use it, put ${run} in front of a command whose output you are about to read, for example: ${run} git status, ${run} pnpm test, ${run} cargo build, ${run} ls -la, ${run} grep -rn TODO src.`,
    "Only use it for commands that read or check things. Run anything that changes things (git commit, git push, rm, mv, installs, deploys, database changes) exactly as written, without RTK, so the person approving it sees the real command.",
    `When a result says part of the output was left out and gives a hint like "rtk recall <hash>", run ${run} recall <hash> to see it.`,
  ].join("\n");
}

/** The one line an engine Atomic hooks (Claude) needs: its shell output may
 * be shortened, and how to get the rest. */
export function rtkHookNote(launcher: string): string {
  return `Some shell output you read is shortened by RTK. When it says part was left out and gives a hint like "rtk recall <hash>", run ${shellQuote(launcher)} recall <hash> to see it.`;
}
