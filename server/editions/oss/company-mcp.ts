// Open-source edition stubs: company MCP tenancy, chieOS credentials and
// Mochii routine sync are removed from OSS.
import type { McpServerSpec } from "../../contracts.ts";

export const STIKI_BEARER_HEADER_ARG = "";

export interface ChibitekMcpDefaultView {
  name: string;
  label: string;
  url: string;
  installed: boolean;
}

export function isChibitekNexus(_server: unknown): boolean { return false; }
export function isChibitekMochii(_server: unknown): boolean { return false; }
export function isChieosServer(_server: unknown): boolean { return false; }
export function chieosAccessNotice(_text: string, _server: unknown): string | undefined { return undefined; }
export function takesStikiCredential(_spec: unknown): boolean { return false; }
export function chibitekMcpDefaultsView(_servers: Record<string, unknown> | undefined, _options?: unknown): ChibitekMcpDefaultView[] {
  return [];
}

export class McpAccessNotices {
  set(_name: string, _notice: string | undefined): void {}
  get(_name: string): string | undefined { return undefined; }
  clear(_name?: string): void {}
  without<T extends Record<string, unknown>>(servers: T): T { return servers; }
  snapshot(): Record<string, string> { return {}; }
  all(): Record<string, string> { return {}; }
}

export interface ChibitekMcpSignInDeps {
  dataDir?: string;
  session?: unknown;
  servers?: () => Record<string, unknown> | undefined;
  bridge?: unknown;
  authState?: unknown;
  notices?: unknown;
  log?: (line: string) => void;
  mayInstall?: (name: string, url: string) => boolean;
  changed?: () => void;
  persist?: (next: Record<string, McpServerSpec>) => Promise<void>;
}

export function createChibitekMcpSignIn(_deps: ChibitekMcpSignInDeps) {
  return {
    credentials: {
      current: () => null as { identity: { userId: string; orgId?: string | null } } | null,
      refreshAfterRejection: async () => null as string | null,
      token: async () => null as string | null,
    },
    start(): void {},
    signedIn(_spec?: unknown): boolean { return false; },
    signedInAs(_spec?: unknown): string | undefined { return undefined; },
    refused(_name?: string, _spec?: unknown): boolean { return false; },
    credentialed<T>(spec: T): T { return spec; },
    async probe<T extends Record<string, unknown>>(spec: McpServerSpec, run: (spec: McpServerSpec) => Promise<T>): Promise<T> {
      return run(spec);
    },
    async ensureDefaults(): Promise<void> {},
    dispose(): void {},
  };
}
export type ChibitekMcpSignIn = ReturnType<typeof createChibitekMcpSignIn>;

export interface RoutineMochiiSyncDeps {
  dataDir?: string;
  config?: () => unknown;
  serverSpec?: (spec: McpServerSpec | undefined) => McpServerSpec | undefined;
  listRoutines?: () => unknown[];
  listRuns?: () => unknown[];
  botName?: (id: string) => string | undefined;
  timeZone?: () => string;
  log?: (line: string) => void;
}

export class RoutineMochiiSync {
  static start(_deps: RoutineMochiiSyncDeps): RoutineMochiiSync { return new RoutineMochiiSync(); }
  syncNow(): Promise<void> { return Promise.resolve(); }
  noteChanged(): void {}
  poke(_reason?: string): void {}
  stop(): void {}
}
