// Open-source edition stubs: Nexus memory, Nexus relay and PAW Nexus sync are
// removed from OSS. PAW remains local-only on one computer.
import type { IncomingMessage } from "node:http";
import type { McpServerSpec } from "../../contracts.ts";
import { PASS, type RouteHandler } from "../../routes/table.ts";
import type { PulledLayer } from "../../paw/sync.ts";
import type { BoardSnapshot } from "../../../shared/board.ts";

export interface NexusToolClient {
  call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

export interface MemoryBot {
  id: string;
  name: string;
  personal?: unknown;
  hipaa?: unknown;
}

export interface PawNexusClient {
  call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export type NexusMeState = Record<string, { version: number; sha256: string }>;

export interface PersonalSyncResult {
  pulled: string[];
  pushed: string[];
  deleted: string[];
  removed: string[];
  conflicts: string[];
  refused: string[];
  skippedOversize: string[];
  skippedExcluded: string[];
  known: NexusMeState;
}

export const PAW_NEXUS_SYNC_SUPPORTED = false;

export function nexusClientFor(_spec?: unknown, _log?: (message: string) => void, _options?: unknown): NexusToolClient | null {
  return null;
}
export function fromOwner(_bot: unknown, _extra?: unknown): boolean { return false; }
export function surfaceForRequest(_req: unknown, _extra?: unknown): string { return "desktop"; }
export function formatNexusRecall(_found: { memories: unknown[]; files: unknown[] }): string { return ""; }
export function formatNexusFile(_result: Record<string, unknown>): string { return ""; }
export function nexusAttachmentPaths(_text: string, _attachmentsDir: string): Array<{ path: string; name?: string }> { return []; }
export function nexusIsInside(_path: string, _root: string): boolean { return false; }
export function nexusToolFilePaths(..._args: unknown[]): Array<{ path: string; name?: string }> { return []; }

export interface NexusMemoryDeps {
  dataDir?: string;
  config?: () => unknown;
  serverSpec?: (spec: McpServerSpec | undefined) => McpServerSpec | undefined;
  signIn?: unknown;
  mdm?: () => unknown;
  localMemory?: (botId: string) => { bot: MemoryBot; text: string } | null;
  [key: string]: unknown;
}

export class NexusMemory {
  constructor(_deps: NexusMemoryDeps) {}
  start(): void {}
  stop(): void {}
  getClient(): NexusToolClient | null { return null; }
  boardReader(): null { return null; }
  settings() {
    return {
      connected: false,
      mode: "off" as const,
      personalConnection: false,
      writeBack: false,
      readBack: false,
      locked: false,
    };
  }
  status() {
    return {
      ...this.settings(),
      pending: 0,
      failed: 0,
      lastFlushAt: null as number | null,
      link: { connected: false, reason: "oss-edition" },
    };
  }
  cachedReadBack(_threadId: string, _bot?: unknown): string { return ""; }
  async readBack(_input: unknown): Promise<string> { return ""; }
  noteTurn(_input: unknown): void {}
  recordTurn(_input: unknown): void {}
  recordWatchSession(_input: unknown): "queued" | "queued_already" | "off" | "not_connected" | "disabled" | "skipped" { return "off"; }
  noteLocalMemory(_bot: MemoryBot, _text: string): void {}
  noteSurface(_threadId: string, _surface: string): void {}
  async registerPrivateKey(): Promise<void> {}
  async flushNow(): Promise<void> {}
  async sendNow(): Promise<void> {}
  async listItems(_scope?: unknown): Promise<unknown[]> { return []; }
  async forget(_kind?: unknown, _id?: unknown): Promise<void> {}
  botView(_bot: MemoryBot) { return { connected: false, mode: "off" }; }
  async botMemories(_bot: MemoryBot, _query?: string): Promise<unknown[]> { return []; }
  async editBotMemory(_bot: MemoryBot, _id: string, _patch: unknown): Promise<void> {}
  async forgetBotMemory(_bot: MemoryBot, _id: string): Promise<void> {}
  async recall(_input: unknown): Promise<{ memories: unknown[]; files: unknown[] }> { return { memories: [], files: [] }; }
  async openFile(_input: unknown, _bot?: unknown): Promise<Record<string, unknown>> { return {}; }
  async updateSettings(_patch: unknown) { return this.status(); }
}

export class NexusImportOffer {
  constructor(_deps: unknown) {}
  state() { return { status: "hidden" as const }; }
  async dismiss(): Promise<void> {}
  async accept(): Promise<void> {}
}

export interface NexusMemoryRouteDeps {
  status: () => unknown;
  refreshPolicy: () => unknown;
  save: (patch: Record<string, unknown>) => void;
  flush: () => Promise<void>;
  items: (scope: string) => Promise<unknown>;
  forget: (kind: string, id: string) => Promise<unknown>;
  fromBot: (req: IncomingMessage) => boolean;
  importOffer?: NexusImportOffer;
  bots?: {
    find: (botId: string) => MemoryBot | null;
    view: (bot: MemoryBot) => unknown;
    account: () => { email: string; organization: string };
    paw: (bot: MemoryBot) => unknown;
    memories: (bot: MemoryBot, query?: string) => Promise<unknown>;
    edit: (bot: MemoryBot, id: string, patch: unknown) => Promise<unknown>;
    forget: (bot: MemoryBot, id: string) => Promise<unknown>;
  };
}

export function createNexusMemoryRoutes(_deps: NexusMemoryRouteDeps): RouteHandler {
  return async () => PASS;
}

export interface NexusRelayRouteDeps {
  status: () => unknown;
  triggerWake: () => Promise<void>;
  send: (input: Record<string, unknown>) => Promise<unknown>;
}

export function createNexusRelayRoutes(_deps: NexusRelayRouteDeps): RouteHandler {
  return async () => PASS;
}

export interface NexusRelayDeps {
  isAtCapacity?: (id: string) => boolean;
  [key: string]: unknown;
}

export function startAtomicNexusRelay(_deps: NexusRelayDeps) {
  return {
    service: {
      status: () => ({ enabled: false, connected: false, bindings: [] as unknown[] }),
      verifiedId: (_botId: string): string | undefined => undefined,
      triggerPoll: (_reason?: string) => Promise.resolve(),
      send: async (_input: unknown) => ({ ok: false, error: "Nexus relay is part of chieOS." }),
      invalidateBindings: () => {},
      stop: () => {},
    },
  };
}

export function validateRelayBotPatch(_patch: unknown, _extra?: unknown): string | null { return null; }
export async function readBoardFromNexus(_client: unknown, _now?: () => Date): Promise<BoardSnapshot> {
  throw new Error("Nexus is not included in the open-source edition.");
}

export async function pullSharedLayers(_client: PawNexusClient, _departments: readonly string[]): Promise<PulledLayer | null> {
  return null;
}

export async function syncPersonalLayer(input: {
  root?: string;
  client?: PawNexusClient;
  local?: unknown;
  known: NexusMeState;
  isPlaceholder?: (text: string) => boolean;
  onProgress?: (nexusMe: NexusMeState) => void;
  onCheckpoint?: (nexusMe: NexusMeState) => void;
  checkpoint?: (nexusMe: NexusMeState) => void;
  persist?: (nexusMe: NexusMeState) => void;
  save?: (nexusMe: NexusMeState) => void;
  onSynced?: (nexusMe: NexusMeState) => void;
  [key: string]: unknown;
}): Promise<PersonalSyncResult> {
  return {
    pulled: [],
    pushed: [],
    deleted: [],
    removed: [],
    conflicts: [],
    refused: [],
    skippedOversize: [],
    skippedExcluded: [],
    known: input.known,
  };
}
