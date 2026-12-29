// The server side of "signing in to Atomic with Chibitek signs Nexus and
// Mochii in" (server/chibitek-mcp-credentials.ts holds the token itself):
//
//   - every start of those servers carries the Stiki token (`credentialed`);
//   - a refused token is refreshed at once instead of backing off
//     (`refused`, `probe`), and only a refresh with nothing new backs off;
//   - signing in installs any missing Nexus/Mochii entry, once per person,
//     so a server that person removes afterwards stays removed (`install`);
//   - a new token or another person clears what the old one was told
//     (a stale "sign in again", or "not enabled for your organization").
//
// index.ts wires it; every dependency is read lazily because the sign-in is
// created before the stores it updates.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import { ChibitekMcpCredentials, missingChibitekMcpDefaults, takesStikiCredential, withStikiCredential } from "./chibitek-mcp-credentials.ts";
import { CHIBITEK_DEFAULT_MCP_SERVERS, isChieosServer } from "./company-mcp-tenancy.ts";
import type { McpServerSpec } from "./contracts.ts";
import { MCP_REMOTE_PACKAGE } from "./mcp-featured-add.ts";
import type { StikiSessionSource } from "./stiki-session.ts";

export interface ChibitekMcpSignInDeps {
  dataDir: string;
  session: () => StikiSessionSource;
  servers: () => Record<string, unknown> | undefined;
  /** False on a shared/hosted workspace or when the organisation's policy
   * does not allow the server. */
  mayInstall: (name: string, url: string) => boolean;
  /** This release's bundled bridge script, or null in a bare checkout. */
  bridge: () => string | null;
  /** Save `mcpServers` (secrets and all, like Settings does). Refuses with a
   * thrown error while another MCP change is being saved. */
  persist: (next: Record<string, unknown>) => Promise<void>;
  authState: () => { noteOk(name: string): void; noteSignInRequired(name: string, spec: McpServerSpec): void };
  notices: () => { clear(name: string): void };
  changed: () => void;
  log: (line: string) => void;
  now?: () => number;
}

type Probe = { ok: boolean; signInRequired?: true };

const MARKER = "chibitek-mcp-signin.json";

export function createChibitekMcpSignIn(deps: ChibitekMcpSignInDeps) {
  const credentials: ChibitekMcpCredentials = new ChibitekMcpCredentials({
    session: deps.session,
    now: deps.now,
    log: deps.log,
    onChange: (credential, switched) => {
      const configured = Object.entries(deps.servers() ?? {}).filter(([, entry]) => isChieosServer(entry)).map(([name]) => name);
      for (const name of new Set([...CHIBITEK_DEFAULT_MCP_SERVERS.map((server) => server.name), ...configured])) {
        if (credential) deps.authState().noteOk(name);
        if (switched) deps.notices().clear(name);
      }
      if (credential && switched) void install();
      deps.changed();
    },
  });
  const markerPath = join(deps.dataDir, MARKER);

  const installedFor = (): string[] => {
    try {
      const parsed = JSON.parse(readFileSync(markerPath, "utf8")) as { installedFor?: unknown };
      return Array.isArray(parsed.installedFor) ? parsed.installedFor.filter((id): id is string => typeof id === "string") : [];
    } catch {
      return [];
    }
  };

  /** The entry a Chibitek default starts with: the bundled bridge, the same
   * shape the desktop seeds (electron/chibitek-defaults.mjs). */
  const entryFor = (name: string, url: string): Record<string, unknown> => {
    const bridge = deps.bridge();
    return bridge
      ? { command: "node", args: [bridge, url], env: { CHIBITEK_MCP_BRAND: name }, enabled: true }
      : { command: "npx", args: ["-y", MCP_REMOTE_PACKAGE, url], env: { CHIBITEK_MCP_BRAND: name }, enabled: true };
  };

  /** Install the missing Nexus/Mochii entries for whoever is signed in. */
  async function install(attempt = 0): Promise<string[]> {
    const identity = deps.session().identity();
    if (!identity) return [];
    const already = installedFor();
    if (already.includes(identity.userId)) return [];
    const missing = missingChibitekMcpDefaults(deps.servers()).filter((server) => deps.mayInstall(server.name, server.url));
    if (missing.length) {
      const next: Record<string, unknown> = { ...deps.servers() };
      for (const server of missing) next[server.name] = entryFor(server.name, server.url);
      try {
        await deps.persist(next);
      } catch (error) {
        // Another MCP change is being saved: try again shortly.
        if (attempt < 5) setTimeout(() => void install(attempt + 1), 5_000).unref?.();
        else deps.log(`could not install the Chibitek MCP servers: ${error instanceof Error ? error.message : String(error)}`);
        return [];
      }
      deps.log(`signed in with Chibitek: installed ${missing.map((server) => server.name).join(", ")}`);
    }
    writeFileAtomic(markerPath, `${JSON.stringify({ installedFor: [...already, identity.userId] }, null, 2)}\n`);
    if (missing.length) deps.changed();
    return missing.map((server) => server.name);
  }

  const signedIn = (spec: McpServerSpec | undefined): boolean => Boolean(spec && credentials.current() && takesStikiCredential(spec));

  return {
    credentials,
    install,
    start: () => credentials.start(),
    /** A start of `spec`, signed in with the Chibitek session when it takes one. */
    credentialed<T extends McpServerSpec>(spec: T): T {
      const credential = credentials.current();
      return credential ? withStikiCredential(spec, credential.token) : spec;
    },
    signedIn,
    /** Who Settings says the server is signed in as, or undefined. */
    signedInAs(spec: McpServerSpec | undefined): { name: string } | undefined {
      const credential = signedIn(spec) ? credentials.current() : null;
      return credential ? { name: credential.identity.name } : undefined;
    },
    /** A signed-in start needed a sign-in: refresh the token now. True when
     * this took over; a refresh with nothing new falls back to the back-off. */
    refused(name: string, spec: McpServerSpec): boolean {
      if (!signedIn(spec)) return false;
      void credentials.refreshAfterRejection().then((renewed) => {
        if (!renewed) deps.authState().noteSignInRequired(name, spec);
      });
      return true;
    },
    /** Settings' Test and Reconnect: a refused token is refreshed and the
     * probe tried once more, never a browser. `start` builds the start. */
    async probe<P extends Probe>(spec: McpServerSpec, run: () => Promise<P>): Promise<P> {
      const first = await run();
      if (first.ok || first.signInRequired !== true || !signedIn(spec)) return first;
      return (await credentials.refreshAfterRejection()) ? run() : first;
    },
  };
}

export type ChibitekMcpSignIn = ReturnType<typeof createChibitekMcpSignIn>;
