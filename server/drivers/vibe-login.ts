// "Sign in with Mistral" for Mistral Vibe: drives `vibe-acp`'s own
// delegated browser sign-in, the one Mistral built for apps that host Vibe
// over ACP (vibe/acp/auth.py in mistral-vibe 3.x). Atomic asks Vibe to start
// an attempt, shows the Mistral page Vibe returns (console.mistral.ai), and
// asks Vibe to finish it; Vibe polls Mistral, receives the plan's key and
// stores it itself (the OS keychain, else <VIBE_HOME>/.env). Atomic never
// sees or stores that key: only the page, its expiry and Vibe's yes or no
// leave this file. Signed in is Vibe's own `auth/status` answer.
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { ProviderAuthenticationStart, ProviderAuthenticationStatus } from "../contracts.ts";
import { killCliTree, spawnCli } from "../procs.ts";

const MAX_LINE = 1_048_576;
const DELEGATED = "browser-auth-delegated";

/** The Mistral sign-in page, when `value` is an https page on mistral.ai
 * with no credentials or fragment in it. Vibe checks the page against its
 * own sign-in base too (http_browser_sign_in_gateway.py). */
export function mistralSignInLink(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.port) return null;
  return host === "mistral.ai" || host.endsWith(".mistral.ai") ? url.href : null;
}

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

/** One short-lived `vibe-acp` process spoken to over ACP's stdio JSON-RPC:
 * just enough for initialize, authenticate and Vibe's `_auth/*` methods.
 * Turns use the full ACP driver (server/drivers/acp/vibe.ts). */
export class VibeAcpClient {
  private readonly child: ChildProcess;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private buffer = "";
  private closed = false;
  /** The command was not found: nothing is installed to sign in to. */
  missing = false;

  constructor(cli: string, env: NodeJS.ProcessEnv) {
    this.child = spawnCli(cli, [], { env, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stderr?.resume();
    this.child.stdout?.on("data", (chunk: Buffer) => this.receive(chunk.toString("utf8")));
    const fail = (message: string) => this.close(new Error(message));
    this.child.once("error", (error: NodeJS.ErrnoException) => {
      this.missing = error.code === "ENOENT";
      fail(this.missing
        ? "Mistral Vibe is not installed on this computer. Install it, then try again."
        : "Mistral Vibe could not start on this computer. Check its install, then try again.");
    });
    this.child.once("close", () => fail("Mistral Vibe stopped before it answered. Update Vibe and try again."));
  }

  /** initialize, opting in to the delegated browser sign-in. */
  async initialize(timeoutMs: number): Promise<{ authMethods: Array<{ id?: string }> }> {
    const result = await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, _meta: { [DELEGATED]: true } },
      clientInfo: { name: "atomic", title: "Atomic", version: "1" },
    }, timeoutMs);
    return { authMethods: Array.isArray(result?.authMethods) ? result.authMethods : [] };
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<any> {
    if (this.closed) return Promise.reject(new Error("Mistral Vibe is not running."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Mistral Vibe did not answer in time. Check this computer's connection, then try again."));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  close(error = new Error("Mistral Vibe stopped.")): void {
    if (this.closed) return;
    this.closed = true;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
    if (this.child.exitCode === null && this.child.signalCode === null) void killCliTree(this.child).catch(() => false);
  }

  private receive(text: string): void {
    this.buffer += text;
    if (this.buffer.length > MAX_LINE) {
      this.close(new Error("Mistral Vibe returned an unexpected answer. Update Vibe and try again."));
      return;
    }
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof message?.id !== "number" || message.method !== undefined) {
        // A request from Vibe (none is expected during sign-in): refuse it.
        if (message?.method !== undefined && message.id !== undefined) {
          this.child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not supported" } })}\n`);
        }
        continue;
      }
      const pending = this.pending.get(message.id);
      if (!pending) continue;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new VibeRequestError(String(message.error?.message ?? "")));
      else pending.resolve(message.result);
    }
  }
}

/** Vibe refused a request. Its message is kept only to choose Atomic's own
 * sentence (vibeSignInFailure); it is never shown as is. */
export class VibeRequestError extends Error {}

export function vibeSignInFailure(error: unknown): string {
  const text = error instanceof VibeRequestError ? error.message : "";
  if (/denied/i.test(text)) return "The Mistral sign-in was declined. Start sign-in again to try another account.";
  if (/expired|timed out/i.test(text)) return "The Mistral sign-in expired. Start sign-in again.";
  if (error instanceof Error && !(error instanceof VibeRequestError)) return error.message;
  return "Mistral Vibe sign-in did not finish. Check this computer's connection and that Vibe is up to date, then try again.";
}

/** Vibe's own answer to whether it can run a turn now; `missing` when the
 * command is not there to ask, which is not a sign-in problem. */
export async function vibeSignInState(cli: string, env: NodeJS.ProcessEnv, timeoutMs = 20_000): Promise<"signed-in" | "signed-out" | "missing"> {
  let client: VibeAcpClient;
  try {
    client = new VibeAcpClient(cli, env);
  } catch {
    return "signed-out";
  }
  try {
    await client.initialize(timeoutMs);
    const status = await client.request("_auth/status", {}, timeoutMs);
    return status?.authenticated === true ? "signed-in" : "signed-out";
  } catch {
    return client.missing ? "missing" : "signed-out";
  } finally {
    client.close();
  }
}

export async function vibeSignedIn(cli: string, env: NodeJS.ProcessEnv, timeoutMs = 20_000): Promise<boolean> {
  return (await vibeSignInState(cli, env, timeoutMs)) === "signed-in";
}

type Flow = { status: ProviderAuthenticationStatus; client: VibeAcpClient | null };

export interface VibeLoginOptions {
  cli: () => string;
  /** The environment `vibe-acp` runs with: the same one the engine's turns use. */
  environment: () => NodeJS.ProcessEnv;
  signedIn: () => Promise<boolean>;
  onChanged?: () => Promise<void>;
  timeoutMs?: number;
}

export class VibeLoginController {
  private flow: Flow | null = null;
  private disposed = false;
  private readonly options: VibeLoginOptions;

  constructor(options: VibeLoginOptions) { this.options = options; }

  async start(): Promise<ProviderAuthenticationStart> {
    if (this.disposed) throw new Error("This engine was removed. Refresh Settings before signing in.");
    if (this.flow?.status.phase === "waiting") return { ...this.flow.status, phase: "waiting" };
    // Never replace a working sign-in because the button was clicked twice.
    if (await this.options.signedIn()) return { phase: "succeeded", flowId: null, authorizationUrl: null, expiresAt: null };
    const timeoutMs = this.options.timeoutMs ?? 30_000;
    const client = new VibeAcpClient(this.options.cli(), this.options.environment());
    const flow: Flow = { status: { phase: "waiting", flowId: randomUUID(), authorizationUrl: null, expiresAt: null }, client };
    this.flow = flow;
    let attemptId: string;
    try {
      const { authMethods } = await client.initialize(timeoutMs);
      if (!authMethods.some((method) => method?.id === DELEGATED)) {
        throw new Error("This version of Mistral Vibe cannot sign in from another app. Update Vibe, then try again.");
      }
      const started = await client.request("authenticate", { methodId: DELEGATED, _meta: { action: "start" } }, timeoutMs);
      const attempt = started?._meta?.[DELEGATED];
      const link = mistralSignInLink(attempt?.signInUrl);
      if (!link || typeof attempt?.attemptId !== "string" || !attempt.attemptId) {
        throw new Error("Mistral Vibe did not return a Mistral sign-in page. Update Vibe and try again.");
      }
      attemptId = attempt.attemptId;
      const expires = typeof attempt.expiresAt === "string" && Number.isFinite(Date.parse(attempt.expiresAt)) ? attempt.expiresAt : null;
      flow.status = { ...flow.status, authorizationUrl: link, expiresAt: expires };
    } catch (error) {
      this.finish(flow, "failed", vibeSignInFailure(error));
      throw new Error(vibeSignInFailure(error));
    }
    // Vibe polls Mistral until the person approves or the attempt expires.
    const wait = flow.status.expiresAt ? Math.max(timeoutMs, Date.parse(flow.status.expiresAt) - Date.now() + timeoutMs) : 15 * 60_000;
    void client.request("authenticate", { methodId: DELEGATED, _meta: { action: "complete", attemptId } }, wait)
      .then(async () => {
        // Vibe's own word is not enough: read the sign-in the way the engine does.
        const ok = await this.options.signedIn().catch(() => false);
        this.finish(flow, ok ? "succeeded" : "failed", "Vibe finished sign-in but this computer does not show a Mistral sign-in. Try again.");
      })
      .catch((error) => this.finish(flow, /expired|timed out/i.test(String((error as Error)?.message)) ? "expired" : "failed", vibeSignInFailure(error)));
    return { ...flow.status, phase: "waiting" };
  }

  async get(flowId: string): Promise<ProviderAuthenticationStatus> {
    if (!flowId || this.flow?.status.flowId !== flowId) throw new Error("This sign-in is no longer available. Start sign-in again.");
    return { ...this.flow.status };
  }

  async cancel(): Promise<void> {
    if (this.flow?.status.phase === "waiting") this.finish(this.flow, "cancelled", "Mistral sign-in cancelled.");
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.cancel();
    this.flow = null;
  }

  /** Vibe's own `auth/signOut`: removes the key Vibe stored, so another
   * Mistral account can connect. */
  async signOut(): Promise<void> {
    if (this.disposed) throw new Error("This engine was removed. Refresh Settings before signing out.");
    if (this.flow?.status.phase === "waiting") throw new Error("Finish or cancel the Mistral sign-in in progress before signing out.");
    const timeoutMs = this.options.timeoutMs ?? 30_000;
    const client = new VibeAcpClient(this.options.cli(), this.options.environment());
    try {
      await client.initialize(timeoutMs);
      await client.request("_auth/signOut", {}, timeoutMs);
    } catch (error) {
      throw new Error(error instanceof VibeRequestError
        ? "Mistral Vibe could not remove the sign-in on this computer. Update Vibe and try again."
        : vibeSignInFailure(error));
    } finally {
      client.close();
      await this.options.onChanged?.().catch(() => {});
    }
  }

  private finish(flow: Flow, phase: Exclude<ProviderAuthenticationStatus["phase"], "waiting">, message?: string): void {
    if (flow.status.phase !== "waiting") return;
    flow.status = {
      phase, flowId: flow.status.flowId, authorizationUrl: null, expiresAt: null,
      ...(phase !== "succeeded" && message ? { message } : {}),
    };
    // A stopped sign-in must not be able to save a key afterwards.
    flow.client?.close();
    flow.client = null;
    if (phase === "succeeded") void this.options.onChanged?.().catch(() => {});
  }
}
