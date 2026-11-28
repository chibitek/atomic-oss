// The Computer panel's Terminal tab (docs/computer-terminal.md): decides the
// shell command per place and wires the session registry into the HTTP routes
// (server/routes/terminal.ts). Which shell runs where is decided here, never
// by the client.
import { dockerEnvForColima } from "./colima-docker.ts";
import { vpsSshAlias, type AppConfig } from "./config.ts";
import { containerRuntimeStatus } from "./container-computer.ts";
import { augmentedPath, resolveCliSpawn } from "./env-path.ts";
import { createTerminalRoutes, type TerminalPlace } from "./routes/terminal.ts";
import { TerminalRegistry, sizedShell, type TerminalSpec } from "./terminal.ts";
import * as vps from "./vps-computer.ts";
import { prepareVpsSsh } from "./vps-ssh.ts";
import { ensureTaskWorkspace, ensureWorkspace } from "./workspace.ts";

export interface TerminalDeps {
  cfg: () => AppConfig;
  dataDir: string;
  hasBot: (botId: string) => boolean;
  /** Container name of the bot's Local VM. */
  localVmContainer: (botId: string) => string;
}

/** Terminal tab (docs/computer-terminal.md): on unless Settings > Experimental turns it off. */
export function terminalEnabled(cfg: AppConfig): boolean {
  return cfg.features?.terminal !== false;
}

/** A shell on this computer from the Terminal tab; needs the tab enabled too. */
export function localTerminalEnabled(cfg: AppConfig): boolean {
  return terminalEnabled(cfg) && cfg.features?.localTerminal === true;
}

// ponytail: one process-wide registry; index.ts is the only caller.
const registry = new TerminalRegistry();
export const closeTerminals = () => registry.closeAll();

/** The two Settings > Experimental switches, as configStatus reports them. */
export function terminalFeatures(cfg: AppConfig) {
  return { terminal: terminalEnabled(cfg), localTerminal: localTerminalEnabled(cfg) };
}

export function terminalRoutes(deps: TerminalDeps) {
  return createTerminalRoutes({ registry, spec: (botId, place, threadId, size) => terminalSpec(deps, botId, place, threadId, size) });
}

const refuse = (status: number, message: string) => Object.assign(new Error(message), { status });

export async function terminalSpec(
  deps: TerminalDeps,
  botId: string,
  place: TerminalPlace,
  threadId: string | undefined,
  { cols, rows }: { cols: number; rows: number },
  platform: NodeJS.Platform = process.platform,
): Promise<TerminalSpec> {
  const cfg = deps.cfg();
  if (!terminalEnabled(cfg)) throw refuse(403, "The Terminal tab is turned off in Settings > Experimental");
  if (!deps.hasBot(botId)) throw refuse(404, "no such bot");
  const tty = platform === "win32" ? "-i" : "-it";
  const inContainer = (name: string) => ["exec", tty, "-u", "cua", "-w", "/home/cua", "-e", "TERM=xterm-256color", name, ...sizedShell(cols, rows, "bash -l")];
  if (place === "vm") {
    const runtime = (await containerRuntimeStatus()).runtime;
    if (!runtime) throw refuse(409, "No container runtime is running for the Local VM");
    const plan = resolveCliSpawn(runtime, inContainer(deps.localVmContainer(botId)));
    const env = { ...process.env, PATH: augmentedPath(), ...plan.env };
    return { command: plan.command, args: plan.args, env: runtime === "docker" ? dockerEnvForColima(env) : env, cols, rows, label: "Local VM" };
  }
  if (place === "cloud") {
    const alias = vpsSshAlias(cfg);
    if (!alias) throw refuse(409, "No VPS is set up for this workspace");
    const plan = resolveCliSpawn("docker", vps.vpsDockerArgs(alias, inContainer(vps.vpsContainerName(botId))));
    return { command: plan.command, args: plan.args, env: { ...process.env, PATH: prepareVpsSsh(deps.dataDir, augmentedPath()).path, ...plan.env }, cols, rows, label: "VPS" };
  }
  if (!localTerminalEnabled(cfg)) throw refuse(403, "Turn on the shell on this computer in Settings > Experimental");
  // A bot that has not run yet has no workspace folder, and a shell cannot start in one that is missing.
  const cwd = threadId ? ensureTaskWorkspace(botId, threadId) : ensureWorkspace(botId);
  if (platform === "win32") return { command: "powershell.exe", args: ["-NoLogo"], cwd, cols, rows, label: "This computer" };
  const shell = process.env.SHELL || (platform === "darwin" ? "/bin/zsh" : "/bin/bash");
  return { command: "sh", args: sizedShell(cols, rows, `"${shell}" -l`).slice(1), cwd, cols, rows, label: "This computer" };
}
