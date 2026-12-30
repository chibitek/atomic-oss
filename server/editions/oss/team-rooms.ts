// Open-source edition stubs: Shared Team Rooms and Channels are removed from OSS.
import type { SendTurnInput } from "../../contracts.ts";
import { PASS, type RouteHandler } from "../../routes/table.ts";

export type GroupMemberTurnOutcome =
  | "settled"
  | "provider_failed"
  | "dispatch_failed"
  | "spend_capped"
  | "stalled"
  | "timed_out"
  | "cancelled"
  | "busy"
  | "unavailable"
  | "failed_over";

export type GroupTurnOrchestration = {
  roomHandoffId?: string;
  resumed?: boolean;
  systemInstructions: string;
  turnInstructions?: string;
  followMentions: boolean;
  result: { replyText?: string; outcome?: GroupMemberTurnOutcome; stopReason?: string | null };
  onClaimed?: () => void;
  onTurnStarted?: (turnId: string) => void;
};

export interface ActiveRoomTurnStub {
  requestedByOwner?: boolean;
  requestedByName?: string;
  share: { files?: boolean; memory?: boolean; calendar?: string; [key: string]: unknown };
  staffChannel?: boolean;
}

export interface TeamRoomsHostDeps {
  dataDir: string;
  enabled: () => boolean;
  localBots: () => unknown[];
  createThread: (botId: string, title: string) => string | null;
  threadExists: (botId: string, threadId: string) => boolean;
  deleteThread: (botId: string, threadId: string) => void;
  startTurn: (botId: string, threadId: string, text: string, onDispatchError?: (message: string) => void) => Promise<void>;
  replySince: (threadId: string, since: number) => string;
  notify: (input: { roomId: string; title: string; body: string }) => void;
  changed: (roomId?: string) => void;
  goals?: { get: (threadId: string) => unknown; command: (botId: string, threadId: string, command: never) => unknown };
  saveToNexus?: (input: { roomTitle: string; text: string; link: string }) => Promise<void>;
}

export class TeamRoomsHost {
  readonly active = new Map<string, ActiveRoomTurnStub>();
  constructor(_deps: TeamRoomsHostDeps) {}
  start(): void {}
  stop(): void {}
  service(): null { return null; }
  isRoomThread(_threadId: string): boolean { return false; }
  usageBooked(_threadId: string, _usage: unknown): undefined { return undefined; }
  approvalOpened(..._args: unknown[]): void {}
  approvalResolved(..._args: unknown[]): void {}
  turnSettled(..._args: unknown[]): void {}
  goalChanged(_goal: unknown): void {}
  async goalTurn<T>(_goal: unknown, turn: () => Promise<T>): Promise<T> { return turn(); }
  reconnect(): Promise<{ state: string }> { return Promise.resolve({ state: "signed_out" }); }
}

export interface TeamRoomsRouteDeps {
  enabled: () => boolean;
  service: () => unknown;
  reconnect: () => Promise<unknown>;
  threadHistory: (botId: string, threadId: string) => unknown;
}

export function createTeamRoomsRoutes(_deps: TeamRoomsRouteDeps): RouteHandler {
  return async () => PASS;
}

export function calendarTimesOnly(_turn: unknown): boolean { return false; }
export function ownerAllowancesApply(_turn: unknown): boolean { return true; }
export function engineCanHideFiles(_input: { worksInWorkspace: boolean; builtinToolsOff?: boolean; chatOnly?: boolean }): boolean {
  return true;
}
export function createRoomEngineCheck<C = unknown>(
  _active: (threadId: string) => ActiveRoomTurnStub | undefined,
  _capabilities: (id: string) => C,
): (_candidate: unknown, _threadId?: string) => boolean {
  return () => true;
}
export function restrictIntegrations<T>(integrations: T, _restriction: unknown): T {
  return integrations;
}
export function roomPromptSections<T extends { id: string; label: string; text: string }>(_restriction: unknown, sections: T[]): T[] {
  return sections;
}
export function roomTurnInput(_restriction: unknown, input: SendTurnInput): SendTurnInput {
  return input;
}
