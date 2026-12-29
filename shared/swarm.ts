/** One swarm: one person's task split into many threads of the same bot, run in parallel, merged into one result. */
export type SwarmPhase = "preview" | "running" | "merging" | "done" | "cancelled";
export type SwarmPartStatus = "queued" | "running" | "done" | "failed" | "cancelled";
export type SwarmCounts = Record<SwarmPartStatus, number>;

/** The card in the parent chat: a preview until the person presses Run, then the one progress card, patched in place. It
 * rides on a text message, so a client that cannot draw it shows the message's text. It carries counts only; the rows
 * come from GET /api/swarms/<id>, so a card stays one small row however large the swarm. */
export interface SwarmCardData {
  version: 1;
  swarmId: string;
  botId: string;
  task: string;
  phase: SwarmPhase;
  /** Parts that run. */
  total: number;
  /** Parts the bot proposed: more than `total` when the limit cut the list. */
  requested: number;
  /** How many run at once here. */
  parallel: number;
  /** The engine the person picked for this chat or bot; absent when Atomic picks one in the bot's class. */
  engine?: string;
  counts: SwarmCounts;
  /** The first few parts, for the preview. */
  sample: string[];
  /** Parts that did not finish, named once the swarm settles, with `failedMore` counting past the ones listed. */
  failed?: SwarmFailure[];
  failedMore?: number;
}

export interface SwarmFailure {
  title: string;
  reason: string;
}

/** One part, as GET /api/swarms/<id> lists it. `threadId` is absent until it starts. */
export interface SwarmPartRow {
  seq: number;
  title: string;
  status: SwarmPartStatus;
  threadId?: string;
  error?: string;
}

export interface SwarmView {
  swarmId: string;
  phase: SwarmPhase;
  instructions: string;
  items: string[];
  parts: SwarmPartRow[];
}

/** The most parts a person may choose to run at once. */
export const SWARM_MAX_PARALLEL = 25;
