// Run an engine's own sign-in command inside Atomic (`grok login
// --device-auth`, `cursor-agent login`, `kimi login`) and surface the link and
// code it prints, so nobody has to open Terminal to sign in.
//
// Nothing about how the CLI stores its sign-in changes: the CLI does its own
// OAuth and writes its own files, exactly as when it runs in a terminal.
// Atomic only starts it, reads its output, and stops it. The command and its
// arguments come from the table below, never from a request.
//
// The CLIs expect a terminal. On macOS and Linux the command runs under
// `script`, which gives it a pseudo-terminal without a native module; where
// `script` is missing it runs on plain pipes. A link is surfaced only when
// its host belongs to that vendor.
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { PROVIDER_CREDENTIAL_ENV, stripWorkspaceCredentialEnv } from "./config.ts";
import { augmentedPath } from "./env-path.ts";
import { killCliTree, resolveCli, spawnCli } from "./procs.ts";

export interface CliLoginSpec {
  args: readonly string[];
  /** Hosts (and their subdomains) a sign-in link may point at. */
  hosts: readonly string[];
  env?: Readonly<Record<string, string>>;
}

/** Engines whose sign-in is a terminal command. Claude, Codex and Antigravity
 * already sign in through their drivers' own flows and are not here. */
export const CLI_LOGINS: Readonly<Record<string, CliLoginSpec>> = Object.freeze({
  grokAgent: { args: ["login", "--device-auth"], hosts: ["x.ai", "grok.com"] },
  cursorAgent: { args: ["login"], hosts: ["cursor.com", "cursor.sh"], env: { NO_OPEN_BROWSER: "1" } },
  kimiAgent: { args: ["login"], hosts: ["kimi.com", "moonshot.cn", "moonshot.ai"] },
  // Hermes signs in to Nous Portal with the person's Nous account (their
  // subscription), where the person installed Hermes themselves. Only the
  // sign-in: `hermes portal` would also change Hermes' model and tools.
  hermesAgent: { args: ["auth", "add", "nous", "--type", "oauth", "--no-browser"], hosts: ["nousresearch.com"] },
});

export type CliLoginState = "starting" | "waiting" | "succeeded" | "failed" | "cancelled" | "expired";

export interface CliLoginFlow {
  id: string;
  state: CliLoginState;
  /** The vendor's sign-in page, once the CLI prints it. */
  url?: string;
  /** A one-time code to type on that page, when the CLI prints one. */
  code?: string;
  /** The last lines of output, for "Show details". */
  detail: string;
  expiresAt: number;
}

const MAX_OUTPUT = 32 * 1024;
const FLOW_TTL_MS = 15 * 60_000;

/** The first link in the output whose host is the vendor's. */
export function signInLink(output: string, hosts: readonly string[]): string | undefined {
  for (const match of stripVTControlCharacters(output).matchAll(/https:\/\/[^\s"'<>`)\]]+/g)) {
    const raw = match[0].replace(/[.,;:]+$/, "");
    try {
      const url = new URL(raw);
      if (url.protocol !== "https:" || url.username || url.password) continue;
      if (hosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))) return url.href;
    } catch {
      // not a URL after all
    }
  }
  return undefined;
}

/** A device code like ABCD-EFGH, or whatever follows the word "code". */
export function deviceCode(output: string): string | undefined {
  const text = stripVTControlCharacters(output);
  const labelled = /\bcode\b(?:\s+is)?[^A-Za-z0-9\n]{0,6}([A-Z0-9]{3,}(?:-[A-Z0-9]{3,})+|[A-Z0-9]{6,10})\b/.exec(text);
  if (labelled) return labelled[1];
  return /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(text)?.[1];
}

/** How to start `cli args…` with a pseudo-terminal on this machine. */
export function terminalWrapped(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  hasScript: (path: string) => boolean = existsSync,
): { command: string; args: string[] } {
  if (platform === "darwin" && hasScript("/usr/bin/script")) {
    return { command: "/usr/bin/script", args: ["-q", "/dev/null", command, ...args] };
  }
  if (platform === "linux" && hasScript("/usr/bin/script")) {
    const quoted = [command, ...args].map((part) => `'${part.replace(/'/g, `'\\''`)}'`).join(" ");
    return { command: "/usr/bin/script", args: ["-qfec", quoted, "/dev/null"] };
  }
  return { command, args: [...args] };
}

interface Running {
  flow: CliLoginFlow;
  child: ChildProcess | null;
  output: string;
  timer: NodeJS.Timeout;
  done: Promise<void>;
}

export interface CliLoginOptions {
  platform?: NodeJS.Platform;
  /** Skips the pseudo-terminal wrapper; tests run fake CLIs on plain pipes. */
  plainPipes?: boolean;
  ttlMs?: number;
  /** Called once the CLI exits 0; resolves true when the engine now reports signed in. */
  verify?: () => Promise<boolean>;
}

export class CliLoginRunner {
  private flows = new Map<string, Running>();

  start(cli: string, spec: CliLoginSpec, options: CliLoginOptions = {}): CliLoginFlow {
    const id = randomUUID();
    const flow: CliLoginFlow = { id, state: "starting", detail: "", expiresAt: Date.now() + (options.ttlMs ?? FLOW_TTL_MS) };
    const env: NodeJS.ProcessEnv = { ...process.env, ...spec.env, PATH: augmentedPath(), NO_COLOR: "1" };
    stripWorkspaceCredentialEnv(env as Record<string, string | undefined>);
    for (const key of PROVIDER_CREDENTIAL_ENV) delete env[key];
    const resolved = resolveCli(cli, [...spec.args]);
    // Where there is no `script` wrapper (Windows, or plain pipes) the CLI is
    // started by name, so spawnCli applies the whole launch plan: on Windows
    // that can be Electron as Node with ELECTRON_RUN_AS_NODE, or cmd.exe.
    const wrappedLaunch = options.plainPipes ? null : terminalWrapped(resolved.command, resolved.args, options.platform);
    const launch = wrappedLaunch && wrappedLaunch.command === "/usr/bin/script" ? wrappedLaunch : { command: cli, args: [...spec.args] };

    let child: ChildProcess | null = null;
    let finish!: () => void;
    const done = new Promise<void>((resolve) => (finish = resolve));
    const running: Running = { flow, child: null, output: "", timer: setTimeout(() => this.stop(id, "expired"), options.ttlMs ?? FLOW_TTL_MS), done };
    running.timer.unref();
    this.flows.set(id, running);

    try {
      // macOS `script` refuses a socket for stdin; /dev/null works, and the
      // device-code sign-ins poll rather than read from the keyboard.
      // spawnCli gives the child its own process group, so a stop reaps
      // everything it started.
      const wrapped = launch.command === "/usr/bin/script";
      child = spawnCli(launch.command, launch.args, { env, stdio: [wrapped ? "ignore" : "pipe", "pipe", "pipe"] });
    } catch {
      flow.state = "failed";
      flow.detail = `Could not start ${cli}.`;
      clearTimeout(running.timer);
      finish();
      return { ...flow };
    }
    running.child = child;
    const receive = (chunk: Buffer) => {
      if (running.output.length < MAX_OUTPUT) running.output += chunk.toString("utf8");
      flow.url ??= signInLink(running.output, spec.hosts);
      flow.code ??= deviceCode(running.output);
      if (flow.state === "starting" && (flow.url || flow.code)) flow.state = "waiting";
      flow.detail = lastLines(running.output);
    };
    child.stdout?.on("data", receive);
    child.stderr?.on("data", receive);
    child.once("error", () => {
      if (isOpen(flow.state)) {
        flow.state = "failed";
        flow.detail = `Could not start ${cli}.`;
      }
    });
    child.once("close", (code) => {
      clearTimeout(running.timer);
      running.child = null;
      if (!isOpen(flow.state)) {
        finish();
        return;
      }
      if (code !== 0) {
        flow.state = "failed";
        finish();
        return;
      }
      // The CLI's own word is not enough: ask the engine whether it is signed in.
      const check = options.verify ?? (async () => true);
      void check()
        .then((ok) => {
          if (isOpen(flow.state)) flow.state = ok ? "succeeded" : "failed";
        })
        .catch(() => {
          if (isOpen(flow.state)) flow.state = "failed";
        })
        .finally(finish);
    });
    return { ...flow };
  }

  status(id: string): CliLoginFlow | null {
    const running = this.flows.get(id);
    return running ? { ...running.flow } : null;
  }

  /** Resolves when the flow has settled; for tests and the route's cleanup. */
  async settled(id: string): Promise<CliLoginFlow | null> {
    const running = this.flows.get(id);
    if (!running) return null;
    await running.done;
    return { ...running.flow };
  }

  async stop(id: string, why: "cancelled" | "expired" = "cancelled"): Promise<boolean> {
    const running = this.flows.get(id);
    if (!running) return false;
    clearTimeout(running.timer);
    if (isOpen(running.flow.state)) running.flow.state = why;
    if (running.child) await killCliTree(running.child).catch(() => false);
    return true;
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.flows.keys()].map((id) => this.stop(id)));
  }
}

function isOpen(state: CliLoginState): boolean {
  return state === "starting" || state === "waiting";
}

function lastLines(output: string): string {
  return stripVTControlCharacters(output)
    .replace(/\r/g, "\n")
    .split("\n")
    .filter((line) => line.trim())
    .slice(-8)
    .join("\n")
    .slice(-1200);
}
