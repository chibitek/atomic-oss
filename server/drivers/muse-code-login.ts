// "Sign in with Meta" for Muse Code: runs the CLI's own `muse login`, which
// is a device-code sign-in (it prints a page on auth.meta.com and a code),
// and hands the page and code to whoever started it: Settings on this
// computer, the setup wizard, or the paired phone. Nothing about how Muse
// stores its sign-in changes: the CLI does the OAuth and saves the
// credential itself (~/.config/muse/auth.json, the macOS Keychain). Atomic
// only starts the command, reads the page and code from its output, and
// stops it. Its output stays in bounded private memory; only the page and
// the code leave this file.
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import type { ProviderAuthenticationStart, ProviderAuthenticationStatus } from "../contracts.ts";
import { killCliTree, spawnCli } from "../procs.ts";

const MAX_OUTPUT = 16_384;
/** One sign-in at a time per credential store: `muse login` writes one file. */
const signingIn = new Set<string>();

/** The sign-in page and code `muse login` prints:
 *
 *     Open this page to sign in:
 *       https://auth.meta.com/oauth/device/?code=ABCD-EFGH
 *     Confirm this code matches:
 *       ABCD-EFGH
 *
 * Only a page on auth.meta.com is ever passed on, and only with nothing in
 * its query but the code itself. Null until both have arrived whole. */
export function museDevicePrompt(output: string): { authorizationUrl: string; userCode: string } | null {
  // A chunk may stop halfway through a line: read only finished lines.
  const lines = stripVTControlCharacters(output).split(/\r?\n/).slice(0, -1).map((line) => line.trim());
  const userCode = lines.find((line) => /^[A-Z0-9]{4,8}-[A-Z0-9]{4,8}$/.test(line));
  if (!userCode) return null;
  for (const line of lines) {
    const link = museDeviceLink(line, userCode);
    if (link) return { authorizationUrl: link, userCode };
  }
  return null;
}

/** The sign-in page, when `value` is Meta's device page and carries at most
 * this code. */
export function museDeviceLink(value: string, userCode?: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.origin !== "https://auth.meta.com" || url.username || url.password || url.hash) return null;
  if (!/^\/(?:oauth\/)?device\/?$/.test(url.pathname)) return null;
  const params = [...url.searchParams.keys()];
  if (params.length > 1 || (params.length === 1 && (params[0] !== "code" || (userCode !== undefined && url.searchParams.get("code") !== userCode)))) return null;
  return url.href;
}

function loginFailure(output: string): string {
  if (/denied/i.test(output)) return "The Meta sign-in was declined. Start sign-in again to try another account.";
  if (/expired/i.test(output)) return "The Meta sign-in code expired. Start sign-in again for a new code.";
  if (/not available yet/i.test(output)) return "Meta has not opened Muse Code sign-in for this account yet. Check dev.meta.ai, then try again.";
  return "Muse Code sign-in did not finish. Check this computer's connection and that Muse Code is up to date, then try again.";
}

type Flow = {
  status: ProviderAuthenticationStatus;
  child: ChildProcess | null;
  ready: boolean;
  resolve: (value: ProviderAuthenticationStart) => void;
  reject: (error: Error) => void;
  startupTimer: NodeJS.Timeout;
  expiryTimer: NodeJS.Timeout;
  store: string;
};

export interface MuseLoginOptions {
  cli: string;
  /** The environment `muse` runs with: the same one the engine's turns use. */
  environment: () => NodeJS.ProcessEnv;
  /** Where that environment keeps the sign-in (museCredentialPath). */
  credentialStore: () => string;
  /** Whether Muse Code is signed in now, read the way the engine reads it. */
  signedIn: () => Promise<boolean>;
  onChanged?: () => Promise<void>;
  startupTimeoutMs?: number;
  lifetimeMs?: number;
}

export class MuseLoginController {
  private flow: Flow | null = null;
  private disposed = false;
  private readonly options: MuseLoginOptions;

  constructor(options: MuseLoginOptions) { this.options = options; }

  async start(): Promise<ProviderAuthenticationStart> {
    if (this.disposed) throw new Error("This engine was removed. Refresh Settings before signing in.");
    if (this.flow?.status.phase === "waiting") {
      if (this.flow.ready) return { ...this.flow.status, phase: "waiting" };
      throw new Error("A Meta sign-in is already starting. Please wait for the code.");
    }
    // Never replace a working sign-in because the button was clicked twice.
    if (await this.options.signedIn()) return { phase: "succeeded", flowId: null, authorizationUrl: null, expiresAt: null };
    const store = this.options.credentialStore();
    if (signingIn.has(store)) throw new Error("A Meta sign-in is already running on this computer. Finish or cancel it first.");
    signingIn.add(store);
    return new Promise<ProviderAuthenticationStart>((resolveStart, reject) => {
      const lifetime = this.options.lifetimeMs ?? 15 * 60_000;
      const flow: Flow = {
        status: { phase: "waiting", flowId: randomUUID(), authorizationUrl: null, expiresAt: new Date(Date.now() + lifetime).toISOString() },
        child: null, ready: false, resolve: resolveStart, reject, store,
        startupTimer: setTimeout(() => this.finish(flow, "failed", "Muse Code did not give a sign-in code in time. Check this computer's connection and update Muse Code, then try again."), this.options.startupTimeoutMs ?? 30_000),
        expiryTimer: setTimeout(() => this.finish(flow, "expired", "The Meta sign-in code expired. Start sign-in again."), lifetime),
      };
      flow.startupTimer.unref();
      flow.expiryTimer.unref();
      this.flow = flow;
      let child: ChildProcess;
      try {
        // stdin closed: `muse login` then prints the page and code instead of
        // waiting for Enter, and polls until the person approves.
        child = spawnCli(this.options.cli, ["login"], { env: { ...this.options.environment(), NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"] });
      } catch {
        this.finish(flow, "failed", "Muse Code could not start on this computer. Install Muse Code, then try again.");
        return;
      }
      flow.child = child;
      let output = "";
      const receive = (chunk: Buffer) => {
        if (flow.status.phase !== "waiting") return;
        if (output.length + chunk.length > MAX_OUTPUT) {
          this.finish(flow, "failed", "Muse Code returned an unexpected sign-in response. Update Muse Code and try again.");
          return;
        }
        output += chunk.toString("utf8");
        const prompt = flow.ready ? null : museDevicePrompt(output);
        if (prompt) {
          flow.status = { ...flow.status, ...prompt };
          flow.ready = true;
          clearTimeout(flow.startupTimer);
          flow.resolve({ ...flow.status, phase: "waiting" });
        }
      };
      child.stdout?.on("data", receive);
      child.stderr?.on("data", receive);
      child.once("error", (error: NodeJS.ErrnoException) => {
        this.finish(flow, "failed", error.code === "ENOENT"
          ? "Muse Code is not installed on this computer. Install it, then try again."
          : "Muse Code could not start on this computer. Check its install, then try again.");
      });
      child.once("close", (code) => {
        if (flow.child === child) flow.child = null;
        if (flow.status.phase !== "waiting") return;
        if (code !== 0) {
          this.finish(flow, "failed", loginFailure(stripVTControlCharacters(output)));
          return;
        }
        // The command's own word is not enough: read the sign-in the way the
        // engine does before calling it done.
        void this.options.signedIn().catch(() => false).then((ok) => {
          this.finish(flow, ok ? "succeeded" : "failed", "Muse Code finished sign-in but this computer does not show a Meta sign-in. Try again.");
        });
      });
    });
  }

  async get(flowId: string): Promise<ProviderAuthenticationStatus> {
    if (!flowId || this.flow?.status.flowId !== flowId) throw new Error("This sign-in is no longer available. Start sign-in again.");
    return { ...this.flow.status };
  }

  async cancel(): Promise<void> {
    if (this.flow?.status.phase === "waiting") this.finish(this.flow, "cancelled", "Meta sign-in cancelled.");
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.cancel();
    this.flow = null;
  }

  /** `muse logout`: removes the Meta sign-in and any key stored with `muse
   * auth set`, so another person's account can connect. A sign-in still in
   * progress is never pulled away underneath the person finishing it. */
  async signOut(): Promise<void> {
    if (this.disposed) throw new Error("This engine was removed. Refresh Settings before signing out.");
    if (this.flow?.status.phase === "waiting") throw new Error("Finish or cancel the Meta sign-in in progress before signing out.");
    const store = this.options.credentialStore();
    if (signingIn.has(store)) throw new Error("A Meta sign-in is running on this computer. Finish or cancel it before signing out.");
    signingIn.add(store);
    try {
      const code = await this.run(["logout"]);
      if (code !== 0) throw new Error("Muse Code could not remove the sign-in on this computer. Check its install and try again.");
      if (await this.options.signedIn()) throw new Error("Muse Code still shows a Meta sign-in on this computer. Update Muse Code and try again.");
    } finally {
      signingIn.delete(store);
      await this.options.onChanged?.().catch(() => {});
    }
  }

  /** One bounded, non-interactive `muse` command. Its output is discarded. */
  private run(args: string[]): Promise<number | null> {
    return new Promise((resolveRun, rejectRun) => {
      let child: ReturnType<typeof spawnCli>;
      try {
        child = spawnCli(this.options.cli, args, { env: { ...this.options.environment(), NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"] });
      } catch {
        rejectRun(new Error("Muse Code could not start on this computer. Check its install, then try again."));
        return;
      }
      child.stdout.resume();
      child.stderr.resume();
      const timer = setTimeout(() => void killCliTree(child), this.options.startupTimeoutMs ?? 30_000);
      timer.unref();
      child.once("error", () => {
        clearTimeout(timer);
        rejectRun(new Error("Muse Code could not start on this computer. Check its install, then try again."));
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        resolveRun(code);
      });
    });
  }

  private finish(flow: Flow, phase: Exclude<ProviderAuthenticationStatus["phase"], "waiting">, message?: string): void {
    if (flow.status.phase !== "waiting") return;
    clearTimeout(flow.startupTimer);
    clearTimeout(flow.expiryTimer);
    flow.status = {
      phase, flowId: flow.status.flowId, authorizationUrl: null, expiresAt: null,
      ...(phase !== "succeeded" && message ? { message } : {}),
    };
    if (!flow.ready) {
      if (phase === "succeeded") flow.resolve({ ...flow.status, phase });
      else flow.reject(new Error(message ?? "Meta sign-in did not finish."));
    }
    const child = flow.child;
    const release = () => signingIn.delete(flow.store);
    // A stopped sign-in must not be able to save a credential afterwards:
    // keep the store reserved until the command has really exited.
    if (child && child.exitCode === null && child.signalCode === null) {
      child.once("close", release);
      void killCliTree(child).catch(() => false);
    } else release();
    if (phase === "succeeded") void this.options.onChanged?.().catch(() => {});
  }
}
