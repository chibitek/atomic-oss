// The two connections to Nexus and everything each one keeps to itself.
//
// Per lane (lanes.ts): its own client (so its own bridge process or HTTP
// session), its own wait after a failure (backoff.ts), and its own restarts.
// Nothing that happens on the bulk lane is visible on the interactive one: a
// file that is slow, stuck, too large or refused never fails, delays or
// pauses a memory search, a read-back, About me or the relay, and never makes
// Atomic say Nexus is not available.
//
// The bulk lane also:
//   - starts its bridge only when a transfer is due, and stops it after a
//     minute with nothing to send (the interactive bridge stays 15 minutes);
//   - sends one call at a time, in the order they were asked for;
//   - stops its bridge when a call runs out of time. The upload inside the
//     bridge cannot be cancelled any other way, and a bridge still busy with
//     an abandoned upload is no use to the next one. The next transfer starts
//     a fresh bridge.
import type { McpServerSpec } from "../contracts.ts";
import { guardNexusClient, UnavailableBackoff, type NexusGuardOptions, type NexusSignInRefresh } from "./backoff.ts";
import { nexusClientFor, NexusConnectingError, NexusRejectedError, NexusUnavailableError, retireNexusClient, type NexusToolClient, type StdioNexusOptions } from "./client.ts";
import { nexusLaneSpec } from "./lane-spec.ts";
import { carriedBytes, NEXUS_LANES, nexusLaneFor, type NexusLane } from "./lanes.ts";

/** A bulk bridge with nothing to send is stopped after this long. */
export const NEXUS_BULK_IDLE_MS = 60_000;
/** Arguments carrying less than this cannot make a line any bridge refuses,
 * so only larger ones are measured exactly (that costs a second copy). */
const MEASURE_FROM_BYTES = 1024 * 1024;

export interface NexusLanesDeps {
  /** The configured `nexus` server with its sign-in, or undefined when there is none. */
  spec: () => McpServerSpec | undefined;
  /** Tests: the client for a lane, instead of one built from `spec`. */
  clientFor?: (lane: NexusLane) => NexusToolClient | null;
  now: () => number;
  log: (message: string) => void;
  signIn?: NexusSignInRefresh;
  retry?: NexusGuardOptions;
  /** Tests: stop a quiet bulk bridge sooner. */
  bulkIdleMs?: number;
}

/** What the person is told. `state` is about Nexus itself and is decided by
 * the interactive lane alone; trouble moving files is reported beside it as
 * what it is. */
export interface NexusLinkStatus {
  state: "not_connected" | "connected" | "waiting";
  /** Why Atomic is waiting before it tries Nexus again, in plain words. */
  cause: string | null;
  retryInMs: number;
  transfers: { state: "ok" | "waiting"; cause: string | null; retryInMs: number };
}

interface LaneState {
  client: NexusToolClient | null;
  key: string;
  maxLineBytes: number | undefined;
  readonly backoff: UnavailableBackoff;
  readonly guarded: NexusToolClient;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function seconds(ms: number): string {
  return `${(ms / 1_000).toFixed(1)} s`;
}

export class NexusLanes {
  private readonly deps: NexusLanesDeps;
  private readonly lanes: Record<NexusLane, LaneState>;
  /** The bulk lane's queue: the call before this one, settled. */
  private bulkTail: Promise<unknown> = Promise.resolve();
  private bulkUp = { since: 0, calls: 0, bytes: 0 };

  constructor(deps: NexusLanesDeps) {
    this.deps = deps;
    const lane = (name: NexusLane): LaneState => {
      const backoff = new UnavailableBackoff(deps.retry?.random ?? Math.random);
      const options = name === "bulk" ? { ...deps.retry, waitingBefore: "sending files to Nexus again" } : deps.retry;
      return { client: null, key: "", maxLineBytes: undefined, backoff, guarded: guardNexusClient(() => this.dispatcher(name), backoff, deps.now, deps.log, deps.signIn, options) };
    };
    this.lanes = { interactive: lane("interactive"), bulk: lane("bulk") };
  }

  /** One lane's wait after a failure. Never shared with the other lane. */
  backoff(lane: NexusLane): UnavailableBackoff {
    return this.lanes[lane].backoff;
  }

  /** One lane's own connection: built on first use (so the bulk bridge does
   * not exist until a transfer is due) and rebuilt when the sign-in or the
   * settings change. Null when no `nexus` server is configured. */
  raw(lane: NexusLane): NexusToolClient | null {
    const state = this.lanes[lane];
    if (this.deps.clientFor) {
      state.client ??= this.deps.clientFor(lane);
      return state.client;
    }
    const base = this.deps.spec();
    const laneSpec = base ? nexusLaneSpec(base, lane) : undefined;
    const key = JSON.stringify(laneSpec?.spec ?? null); // holds a mounted token (memory only): a refreshed token builds a new client
    if (key !== state.key) {
      if (state.client) {
        if (lane === "interactive") this.deps.log("Nexus sign-in or settings changed; reconnecting");
        void retireNexusClient(state.client);
      }
      state.client = nexusClientFor(laneSpec?.spec, (message) => this.deps.log(lane === "bulk" ? `file transfers: ${message}` : message), lane === "bulk" ? this.bulkOptions() : {});
      state.key = key;
      state.maxLineBytes = laneSpec?.maxLineBytes;
    }
    return state.client;
  }

  private bulkOptions(): StdioNexusOptions {
    return {
      idleMs: this.deps.bulkIdleMs ?? NEXUS_BULK_IDLE_MS,
      onBridge: (event, detail) => {
        if (event === "started") {
          this.bulkUp = { since: this.deps.now(), calls: 0, bytes: 0 };
          this.deps.log(`file transfers: bridge started (connected in ${detail})`);
        } else {
          const up = this.bulkUp;
          this.deps.log(`file transfers: bridge stopped (${detail}) after ${seconds(this.deps.now() - up.since)}, ${up.calls} ${up.calls === 1 ? "call" : "calls"}, ${megabytes(up.bytes)} sent`);
        }
      },
    };
  }

  /** The one client every caller holds: each call goes to the lane its tool
   * and arguments name (lanes.ts), behind that lane's own wait. Null when no
   * `nexus` server is configured. */
  client(): NexusToolClient | null {
    if (!this.raw("interactive")) return null;
    return {
      call: (tool, args, timeoutMs) => this.lanes[nexusLaneFor(tool, args)].guarded.call(tool, args, timeoutMs),
      close: () => this.close(),
    };
  }

  /** A lane's connection with the lane's rules around it. */
  private dispatcher(lane: NexusLane): NexusToolClient | null {
    const raw = this.raw(lane);
    if (!raw) return null;
    return {
      call: (tool, args, timeoutMs) => (lane === "bulk" ? this.inTurn(() => this.send(lane, tool, args, timeoutMs)) : this.send(lane, tool, args, timeoutMs)),
      close: () => raw.close(),
    };
  }

  /** One bulk call at a time. Waiting for a turn costs a call none of its
   * own time: its clock starts when it is sent. */
  private inTurn<T>(run: () => Promise<T>): Promise<T> {
    const next = this.bulkTail.then(run, run);
    this.bulkTail = next.catch(() => undefined);
    return next;
  }

  private async send(lane: NexusLane, tool: string, args: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>> {
    // Read at send time: a bulk call may have waited while the sign-in was refreshed.
    const raw = this.raw(lane);
    if (!raw) throw new NexusUnavailableError("Nexus is not connected on this computer", "bridge");
    const limit = this.lanes[lane].maxLineBytes;
    const carried = carriedBytes(args);
    if (limit !== undefined && carried >= MEASURE_FROM_BYTES) {
      const line = Buffer.byteLength(JSON.stringify(args), "utf8");
      // Final: the same call is as large next time, and sending it would end the bridge under every other call.
      if (line > limit) throw new NexusRejectedError(`${tool} is ${megabytes(line)} in one call, more than the Nexus sign-in bridge on this computer can carry (${megabytes(limit)})`);
    }
    if (lane !== "bulk") return raw.call(tool, args, timeoutMs);
    const started = this.deps.now();
    try {
      const result = await raw.call(tool, args, timeoutMs);
      this.bulkUp.calls += 1;
      this.bulkUp.bytes += carried;
      return result;
    } catch (error) {
      // A caller that only stopped waiting for a bridge still connecting leaves it to finish.
      if (error instanceof NexusUnavailableError && error.kind === "timeout" && !(error instanceof NexusConnectingError)) {
        this.deps.log(`file transfers: ${tool} (${megabytes(carried)}) did not finish in ${seconds(this.deps.now() - started)}; stopping the file-transfer bridge so the next transfer starts on a fresh one. Other Nexus calls have their own connection and are not affected.`);
        await raw.close("a transfer ran out of time").catch(() => undefined);
      }
      throw error;
    }
  }

  /** What to tell the person (see NexusLinkStatus). */
  link(now: number): NexusLinkStatus {
    const wait = (lane: NexusLane) => {
      const retryInMs = this.lanes[lane].backoff.remainingMs(now);
      return { retryInMs, cause: retryInMs > 0 ? this.lanes[lane].backoff.lastCause() || null : null };
    };
    const interactive = wait("interactive");
    const bulk = wait("bulk");
    return {
      state: !this.raw("interactive") ? "not_connected" : interactive.retryInMs > 0 ? "waiting" : "connected",
      ...interactive,
      transfers: { state: bulk.retryInMs > 0 ? "waiting" : "ok", ...bulk },
    };
  }

  /** Close both connections (shutting down). */
  async close(): Promise<void> {
    await Promise.all(NEXUS_LANES.map((lane) => this.lanes[lane].client?.close().catch(() => undefined)));
  }
}
