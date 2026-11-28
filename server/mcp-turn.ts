// What one turn does about the person's MCP servers, so a broken server
// never takes the turn down with it: fold in what the gates reported since
// the last look, leave a server that lately would not start or crashed out
// of the turn (mcp-health.ts decides for how long), tell the model in one
// line why those tools are missing (system-prompt.ts customMcpPrompt), and
// tell the Chief once per new failure, the way a model fallback is reported:
// the turn itself went on. Pure policy over the two stores; index.ts wires it.
import type { McpServerSpec } from "./contracts.ts";
import { drainMcpAuthSignals } from "./mcp-auth-signal.ts";
import type { McpAuthStateStore } from "./mcp-auth-state.ts";
import type { McpFailureKind, McpHealthStore } from "./mcp-health.ts";

export interface McpUnavailable { name: string; kind: McpFailureKind }

export interface McpTurnDeps {
  auth: McpAuthStateStore;
  health: McpHealthStore;
  /** where gates and the chat runtime drop their signals */
  signalDir: () => string;
  /** the servers as configured now */
  specs: () => Record<string, McpServerSpec>;
  /** a server newly broke under this turn; the detail is plain, with no error text */
  reportUnavailable: (threadId: string, detail: string) => void;
  /** a start signed in with the Chibitek session needed a sign-in: true when
   * the caller refreshes the token instead (server/chibitek-mcp-credentials.ts),
   * so the sign-in back-off is not applied */
  credentialRefused?: (name: string, spec: McpServerSpec) => boolean;
}

export function mcpTurnPolicy(deps: McpTurnDeps) {
  return {
    /** Fold in what gates and the chat runtime reported since the last look. */
    sync(): void {
      const signals = drainMcpAuthSignals(deps.signalDir());
      if (!signals.length) return;
      const specs = deps.specs();
      const refused = (signal: (typeof signals)[number]) =>
        signal.kind === "sign-in-required" && Boolean(specs[signal.name]) && deps.credentialRefused?.(signal.name, specs[signal.name]!) === true;
      deps.auth.ingest(signals.filter((signal) => !refused(signal)), specs);
      for (const signal of deps.health.ingest(signals, specs)) {
        if (signal.threadId) deps.reportUnavailable(signal.threadId, `the "${signal.name}" MCP server ${signal.kind === "crashed" ? "stopped during the turn" : "would not start"}; the turn ran on without its tools`);
      }
    },
    /** The servers one turn starts: `servers` minus any whose sign-in is
     * backing off or stopped, or that lately would not start or crashed. */
    mountable(servers: Record<string, McpServerSpec>): Record<string, McpServerSpec> {
      return Object.fromEntries(Object.entries(servers).filter(([name, spec]) => deps.auth.mountable(name, spec) && deps.health.mountable(name, spec)));
    },
    /** The ones left out for being broken, so the model is told in one line. */
    unavailable(servers: Record<string, McpServerSpec>): McpUnavailable[] {
      return Object.entries(servers).flatMap(([name, spec]) => { const kind = deps.health.unavailableKind(name, spec); return kind ? [{ name, kind }] : []; });
    },
  };
}
