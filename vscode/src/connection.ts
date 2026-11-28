import { execFile } from "node:child_process";
import { existsSync, unwatchFile, watchFile } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";

import { AtomicApi } from "./atomic";
import { childEnv, discover, hostFromAppName, hostTarget, type HostTarget } from "./config";
import { McpClient, stdioSpawner, type ClientState } from "./mcp-client";

export type ConnectionState =
  | { kind: "not-connected"; reason: string }
  | { kind: "connecting" }
  | { kind: "ready" }
  | { kind: "restarting"; reason: string };

export const CONNECT_HINT = "Connect this editor in Atomic: Settings > Connected assistants > Code editors";

export class AtomicConnection implements vscode.Disposable {
  readonly host: HostTarget = hostTarget(hostFromAppName(vscode.env.appName));
  private client?: McpClient;
  private apiInstance?: AtomicApi;
  private stateValue: ConnectionState = { kind: "connecting" };
  private readonly changed = new vscode.EventEmitter<ConnectionState>();
  readonly onDidChange = this.changed.event;
  private readonly watching: string;

  constructor(private readonly output: vscode.OutputChannel) {
    this.watching = this.host.configPath;
    watchFile(this.watching, { interval: 3_000 }, () => this.connect());
  }

  get state(): ConnectionState {
    return this.stateValue;
  }

  get api(): AtomicApi | undefined {
    return this.stateValue.kind === "not-connected" ? undefined : this.apiInstance;
  }

  private setState(state: ConnectionState): void {
    this.stateValue = state;
    void vscode.commands.executeCommand("setContext", "atomic.connected", state.kind !== "not-connected");
    this.changed.fire(state);
  }

  /** Reads the editor's config again and (re)starts the MCP server from it. */
  connect(): void {
    const found = discover(this.host);
    if (found.kind === "missing") {
      this.stopClient();
      this.output.appendLine(`[atomic] ${found.reason}`);
      this.setState({ kind: "not-connected", reason: found.reason });
      return;
    }
    this.stopClient();
    this.output.appendLine(`[atomic] starting Atomic's MCP server for ${this.host.label} (port ${found.port})`);
    const host = this.host;
    const client = new McpClient(
      () => {
        const current = discover(host);
        if (current.kind === "missing") throw new Error(current.reason);
        return stdioSpawner(current.entry.command, current.entry.args, childEnv(current.entry), (text) => this.output.append(text))();
      },
      {
        clientInfo: { name: `atomic-vscode (${host.label})`, version: "0.3.1" },
        onState: (state, detail) => this.onClientState(state, detail),
      },
    );
    this.client = client;
    this.apiInstance = new AtomicApi(client);
    client.start().catch((error) => this.output.appendLine(`[atomic] ${(error as Error).message}`));
  }

  private onClientState(state: ClientState, detail?: string): void {
    if (state === "disposed") return;
    if (state === "ready") this.setState({ kind: "ready" });
    else if (state === "connecting") this.setState({ kind: "connecting" });
    else {
      this.output.appendLine(`[atomic] MCP server stopped: ${detail ?? "unknown"}; reconnecting`);
      const found = discover(this.host);
      if (found.kind === "missing") {
        this.stopClient();
        this.setState({ kind: "not-connected", reason: found.reason });
      } else {
        this.setState({ kind: "restarting", reason: detail ?? "stopped" });
      }
    }
  }

  private stopClient(): void {
    this.client?.dispose();
    this.client = undefined;
    this.apiInstance = undefined;
  }

  /** The command and arguments of this editor's Atomic MCP entry, which live inside the installed Atomic.app. */
  entryPaths(): string[] {
    const found = discover(this.host);
    return found.kind === "ready" ? [found.entry.command, ...found.entry.args] : [];
  }

  /** The API, or a friendly prompt to connect when there is none. */
  async requireApi(): Promise<AtomicApi | undefined> {
    if (this.stateValue.kind === "not-connected") this.connect();
    const api = this.api;
    if (api) return api;
    const choice = await vscode.window.showWarningMessage(CONNECT_HINT, "Open Atomic");
    if (choice === "Open Atomic") await openAtomic();
    return undefined;
  }

  dispose(): void {
    unwatchFile(this.watching);
    this.stopClient();
    this.changed.dispose();
  }
}

/** Brings the Atomic desktop app forward (or starts it). */
export async function openAtomic(): Promise<void> {
  const run = (command: string, args: string[]) =>
    new Promise<void>((resolve, reject) => execFile(command, args, (error) => (error ? reject(error) : resolve())));
  try {
    if (process.platform === "darwin") return await run("open", ["-a", "Atomic"]);
    if (process.platform === "win32") {
      const exe = join(process.env.LOCALAPPDATA ?? "", "Programs", "Atomic", "Atomic.exe");
      if (existsSync(exe)) return void execFile(exe, []).unref();
    } else {
      return void execFile("atomic", []).on("error", () => undefined).unref();
    }
  } catch {
    // fall through to the message below
  }
  void vscode.window.showInformationMessage("Open the Atomic app on this computer.");
}

export function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/ECONNREFUSED|fetch failed|not running|connect ECONN/i.test(message)) return "Atomic is not running. Open Atomic and try again.";
  if (/chmod 600|token file|assistant token/i.test(message)) return `${message}. ${CONNECT_HINT}`;
  if (/401|unauthori[sz]ed|revoked/i.test(message)) return `Atomic refused this editor's token. ${CONNECT_HINT}`;
  return message;
}
