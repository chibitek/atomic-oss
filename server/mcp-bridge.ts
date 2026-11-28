// The shared stdio bridge for the host computer, Local VM, and BYO VPS.
//
// It is almost transparent — bytes in, bytes out — with three deliberate
// near-side exceptions:
//
//   1. `ping`. The bundled cua-driver (through at least v0.22.1) does not
//      implement this MCP method and would answer with -32601. Answering it
//      here keeps the handshake alive without reaching the driver.
//   2. The who-is-driving `gate` (opt-in via `gate`). While the person holds
//      control of this computer, a `tools/call` from the agent is answered
//      with a refusal here and never forwarded.
//   3. `tools/list` schemas. Every engine passes a tool's inputSchema to its
//      model provider, and strict providers refuse a root that is not a plain
//      object — failing the whole turn. The answer to a tools/list is
//      rewritten to a provider-safe root (see mcp-tool-schema.ts); the far
//      end still validates each call against its own schema.
//
// Both behaviors live here so neither entry point can drift:
//   1. Exit without truncation. `process.exit()` in a close/error handler
//      discards whatever is still buffered on stdout — a final MCP result
//      would be cut mid-frame. The bridge sets exitCode and unpipes instead,
//      letting stdio drain before the process ends on its own.
//   2. A dead-transport watchdog (opt-in via `liveness`). docker's ssh
//      connection helper accepts no ConnectTimeout/ServerAlive options, so a
//      VPS dropping mid-turn leaves the exec silently wedged until the OS
//      gives up — the harness sees a hung tool call, not an error.
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawnCommand } from "./procs.ts";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { StringDecoder } from "node:string_decoder";

import { writeFileAtomic } from "./atomic.ts";

import { CONTROL_REFUSAL_PLAIN, createControlClient } from "./control-client.ts";
import { childEnv } from "./child-env.ts";
import { augmentedPath } from "./env-path.ts";
import { createToolListNormalizer } from "./mcp-tool-schema.ts";

// 45s of TOTAL silence before the bridge even probes. An MCP session is
// legitimately quiet between tool calls and a slow screenshot can take tens
// of seconds, so silence alone never kills anything — it only triggers a
// liveness probe, and only a probe that FAILS ends the bridge. Any byte on
// stdin/stdout/stderr resets the window.
export const BRIDGE_INACTIVITY_MS = 45_000;
const PROBE_TIMEOUT_MS = 10_000;

export interface BridgeLiveness {
  command: string;
  args: string[];
}

/** Run the liveness command; alive means "exited 0 within the timeout". The
 * probe is its own short-lived process, so it cannot inherit the wedged
 * connection it is diagnosing. */
export function runLivenessProbe(probe: BridgeLiveness, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawnCommand(probe.command, probe.args, {
      shell: false,
      env: childEnv(process.env, { PATH: augmentedPath() }),
      stdio: ["ignore", "ignore", "ignore"],
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve(false);
    }, timeoutMs);
    timer.unref?.();
    child.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

export interface WatchdogHandle {
  /** Any traffic in either direction — resets the inactivity window. */
  touch: () => void;
  stop: () => void;
}

/** Inactivity → probe → (only then) declare dead. Traffic arriving while a
 * probe is in flight vetoes even a failed probe: bytes are better evidence
 * of life than a health command racing a congested link. */
export function createInactivityWatchdog(options: {
  inactivityMs: number;
  probe: () => Promise<boolean>;
  onDead: () => void;
}): WatchdogHandle {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let probing = false;
  let touchedWhileProbing = false;

  const arm = () => {
    if (stopped) return;
    timer = setTimeout(fire, options.inactivityMs);
    timer.unref?.();
  };
  const settleProbe = (alive: boolean) => {
    probing = false;
    if (stopped) return;
    if (alive || touchedWhileProbing) {
      arm();
      return;
    }
    options.onDead();
  };
  const fire = () => {
    probing = true;
    touchedWhileProbing = false;
    void options.probe().then(settleProbe, () => settleProbe(false));
  };

  arm();
  return {
    touch() {
      if (stopped) return;
      if (probing) {
        touchedWhileProbing = true;
        return;
      }
      if (timer) clearTimeout(timer);
      arm();
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}

export interface BridgeOptions {
  command: string;
  args: string[];
  /** Explicit child environment; absent preserves the existing PATH setup. */
  env?: NodeJS.ProcessEnv;
  /** Names the far end in stderr messages, e.g. "Cua Driver". */
  label: string;
  /** Enables the dead-transport watchdog. Omitted for the Local VM, whose
   * runtime CLI talks to a local daemon and fails fast on its own. */
  liveness?: BridgeLiveness;
  /** Enables the who-is-driving gate: the harness's loopback control
   * endpoint plus its per-boot token. Absent → fully transparent bridge. */
  gate?: { url: string; token: string | (() => string) };
  /** Where the far end's handshake and tools/list answers are remembered.
   * Every bridge that sees them writes them; a deferred bridge reads them. */
  toolCache?: string;
  /** Start the far end on the first tool call instead of at launch. The
   * Local VM's container may not exist yet: it is created by the turn's
   * claim, which runs on the first screen call (issue #1361). Until then the
   * handshake and tools/list are answered from `toolCache`. Without a
   * readable cache the bridge connects at launch as usual. */
  deferConnect?: boolean;
}

/** Collect a byte stream into complete newline-terminated lines. MCP's
 * stdio transport is one JSON-RPC frame per line, so line boundaries are
 * the only safe place to inspect — or inject — anything. */
export function createLineSplitter(onLine: (line: string) => void): {
  push: (chunk: Buffer | string) => void;
  flush: () => void;
} {
  let pending = "";
  const decoder = new StringDecoder("utf8");
  return {
    push(chunk) {
      pending += typeof chunk === "string" ? chunk : decoder.write(chunk);
      let newline: number;
      while ((newline = pending.indexOf("\n")) !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        onLine(line);
      }
    },
    flush() {
      pending += decoder.end();
      if (pending) onLine(pending);
      pending = "";
    },
  };
}

/** The gate itself, factored free of process wiring so a test can drive it
 * with plain strings. Frames are handled on a serialized queue: the
 * held-check is async, and answering frame N+1 before frame N would
 * reorder the agent's protocol stream. Only a `tools/call` is ever
 * refused; every other frame — handshakes, tools/list, notifications,
 * lines that are not JSON — passes through untouched. */
export function createGateInterceptor(options: {
  isHeld: () => Promise<boolean>;
  forward: (line: string) => unknown;
  refuse: (line: string) => void;
  refusalText?: string;
  getRefusalReason?: () => string | undefined;
}): (line: string) => Promise<void> {
  const refusalText = options.refusalText ?? CONTROL_REFUSAL_PLAIN;
  let queue: Promise<void> = Promise.resolve();
  return (line: string) => {
    queue = queue.then(async () => {
      let frame: any = null;
      try {
        frame = JSON.parse(line);
      } catch {
        // not a frame this gate understands — never stand between the
        // agent and its driver on anything but a recognized tool call
      }
      if (!frame || frame.method !== "tools/call") {
        await options.forward(line);
        return;
      }
      const held = await options.isHeld().catch(() => true);
      if (!held) {
        await options.forward(line);
        return;
      }
      options.refuse(
        JSON.stringify({
          jsonrpc: "2.0",
          id: frame.id ?? null,
          result: { content: [{ type: "text", text: options.getRefusalReason?.() ?? refusalText }], isError: true },
        }),
      );
    });
    return queue;
  };
}

export interface McpBridgeInterceptorOptions {
  /** Writes a JSON-RPC response line to the agent's stdout. */
  answer: (line: string) => void;
  /** Forwards a line to the far-end child. */
  forward: (line: string) => unknown;
  /** Optional who-is-driving gate; when set, `tools/call` may be refused. */
  gate?: {
    isHeld: () => Promise<boolean>;
    refusalText?: string;
    getRefusalReason?: () => string | undefined;
  };
}

/** The near-side MCP method filter. `ping` is answered here so the bundled
 * cua-driver is never invoked for it; everything else is delegated to the
 * gate (if configured) or forwarded untouched. */
export function createMcpBridgeInterceptor(
  options: McpBridgeInterceptorOptions,
): (line: string) => void | Promise<void> {
  const afterPing = options.gate
    ? createGateInterceptor({
        isHeld: options.gate.isHeld,
        forward: options.forward,
        refuse: options.answer,
        refusalText: options.gate.refusalText,
        getRefusalReason: options.gate.getRefusalReason,
      })
    : (line: string): void | Promise<void> => {
        // Only a forward that is itself asynchronous (a deferred bridge
        // connecting) hands back a completion; a writer's return is not one.
        const forwarded = options.forward(line);
        return forwarded instanceof Promise ? forwarded.then(() => {}) : undefined;
      };
  return (line: string) => {
    let frame: any = null;
    try {
      frame = JSON.parse(line);
    } catch {
      // not a frame this bridge understands — forward untouched
    }
    if (frame && frame.method === "ping") {
      // Notifications have no `id` and require no response.
      if (frame.id !== undefined) {
        options.answer(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: {} }));
      }
      return;
    }
    return afterPing(line);
  };
}

/** How long one tool call may wait for its turn's pending claim before it
 * is refused with the reason. Under the shortest engine tool timeout
 * (Codex, 60s), so a waiting call is answered rather than abandoned; the
 * claim keeps waiting in the background and a later call proceeds. */
export const PENDING_CLAIM_WAIT_MS = 50_000;
const PENDING_CLAIM_POLL_MS = 1_000;

/** The far end's remembered handshake and tool list. */
export interface ToolCache {
  initialize?: Record<string, unknown>;
  toolsList: Record<string, unknown>;
}

export function readToolCache(path: string): ToolCache | null {
  try {
    const parsed: any = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || !parsed.toolsList || !Array.isArray(parsed.toolsList.tools)) return null;
    return {
      ...(parsed.initialize && typeof parsed.initialize === "object" ? { initialize: parsed.initialize } : {}),
      toolsList: parsed.toolsList,
    };
  } catch {
    return null;
  }
}

function writeToolCache(path: string, cache: ToolCache): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileAtomic(path, JSON.stringify(cache));
  } catch {
    // A cache is an optimisation: the next bridge simply connects at launch.
  }
}

const DEFERRED_INIT_ID = "omb-deferred-initialize";
const DEFERRED_CONNECT_TIMEOUT_MS = 60_000;

/** The near side of a deferred bridge, before the far end exists: the
 * handshake and tools/list are answered from the cache, other requests are
 * told the method is unavailable, notifications are dropped, and a
 * `tools/call` connects first and is then forwarded. Factored free of
 * process wiring so a test can drive it with plain strings. */
export function createDeferredFrontend(options: {
  cache: ToolCache;
  answer: (line: string) => void;
  connect: (initializeParams: unknown) => Promise<void>;
  forward: (line: string) => void;
}): { handle: (line: string) => Promise<void>; connected: () => boolean } {
  let initializeParams: unknown;
  let connection: Promise<void> | null = null;
  let connected = false;
  const reply = (id: unknown, body: Record<string, unknown>) =>
    options.answer(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
  return {
    connected: () => connected,
    async handle(line) {
      if (connected) {
        options.forward(line);
        return;
      }
      let frame: any = null;
      try {
        frame = JSON.parse(line);
      } catch {
        return;
      }
      const isRequest = frame && typeof frame.method === "string" && frame.id !== undefined && frame.id !== null;
      if (frame?.method === "initialize" && isRequest) {
        initializeParams = frame.params;
        const cached = options.cache.initialize ?? { capabilities: { tools: {} }, serverInfo: { name: "cua-driver", version: "deferred" } };
        const requested = typeof frame.params?.protocolVersion === "string" ? frame.params.protocolVersion : undefined;
        reply(frame.id, { result: { ...cached, ...(requested ? { protocolVersion: requested } : {}) } });
        return;
      }
      if (frame?.method === "tools/list" && isRequest) {
        reply(frame.id, { result: options.cache.toolsList });
        return;
      }
      if (frame?.method === "tools/call" && isRequest) {
        connection ??= options.connect(initializeParams);
        try {
          await connection;
        } catch (error) {
          connection = null;
          reply(frame.id, { result: { content: [{ type: "text", text: `The computer could not be reached (${error instanceof Error ? error.message : String(error)}). This call was not performed.` }], isError: true } });
          return;
        }
        connected = true;
        options.forward(line);
        return;
      }
      if (isRequest) reply(frame.id, { error: { code: -32601, message: "Method not found" } });
    },
  };
}

export function runMcpBridge(options: BridgeOptions): void {
  const client = options.gate
    ? createControlClient({ url: options.gate.url, token: options.gate.token })
    : null;
  let refusalReason: string | undefined;
  const answer = (line: string) => process.stdout.write(line + "\n");
  const toolLists = createToolListNormalizer();
  const cachePath = options.toolCache;
  const deferredCache = options.deferConnect && cachePath ? readToolCache(cachePath) : null;

  // Remember the far end's answers to the agent's own handshake and
  // tools/list, so a later deferred bridge can stand in for it.
  const cacheIds = new Map<string, "initialize" | "toolsList">();
  let observedInitialize: Record<string, unknown> | undefined;
  const observeForCache = (line: string) => {
    if (!cachePath) return;
    try {
      const frame = JSON.parse(line);
      if (frame?.id === undefined || frame.id === null) return;
      if (frame.method === "initialize") cacheIds.set(`${typeof frame.id}:${frame.id}`, "initialize");
      if (frame.method === "tools/list") cacheIds.set(`${typeof frame.id}:${frame.id}`, "toolsList");
    } catch {
      // not a frame
    }
  };
  const recordForCache = (line: string) => {
    if (!cachePath || cacheIds.size === 0) return;
    try {
      const frame = JSON.parse(line);
      const key = `${typeof frame?.id}:${frame?.id}`;
      const kind = cacheIds.get(key);
      if (!kind || "method" in frame) return;
      cacheIds.delete(key);
      if (!frame.result || typeof frame.result !== "object") return;
      if (kind === "initialize") observedInitialize = frame.result;
      else if (Array.isArray(frame.result.tools)) {
        writeToolCache(cachePath, { ...(observedInitialize ? { initialize: observedInitialize } : {}), toolsList: frame.result });
      }
    } catch {
      // not a frame
    }
  };

  let child: ChildProcessWithoutNullStreams | null = null;
  let watchdog: WatchdogHandle | null = null;
  let internalResponse: ((frame: any) => void) | null = null;
  let onStdin: (chunk: Buffer) => void = () => {};
  const detach = () => {
    process.stdin.off("data", onStdin);
    process.stdin.pause();
  };

  const startChild = (): ChildProcessWithoutNullStreams => {
    // npx, uvx and friends are .cmd shims on Windows: spawnCommand runs them.
    const started = spawnCommand(options.command, options.args, {
      shell: false,
      env: options.env ?? childEnv(process.env, { PATH: augmentedPath() }),
      stdio: ["pipe", "pipe", "pipe"],
    }) as ChildProcessWithoutNullStreams;
    child = started;
    // docker may exit before it drains stdin; pipe() leaves this error unhandled.
    started.stdin.on("error", () => {});
    started.stderr.pipe(process.stderr);

    // Injected responses and refusals must never land inside one of the
    // child's half-written frames, so the child's stdout is re-emitted at
    // line granularity as well.
    const outbound = createLineSplitter((line) => {
      if (internalResponse) {
        try {
          const frame = JSON.parse(line);
          if (frame?.id === DEFERRED_INIT_ID && !("method" in frame)) {
            internalResponse(frame);
            return;
          }
        } catch {
          // not a frame
        }
      }
      recordForCache(line);
      process.stdout.write(toolLists.rewriteResponse(line) + "\n");
    });
    started.stdout.on("data", (chunk) => outbound.push(chunk));
    started.stdout.on("end", () => outbound.flush());

    if (options.liveness) {
      const liveness = options.liveness;
      watchdog = createInactivityWatchdog({
        inactivityMs: BRIDGE_INACTIVITY_MS,
        probe: () => runLivenessProbe(liveness),
        onDead: () => {
          process.stderr.write(
            `${options.label} transport went silent and stopped answering liveness probes; ending the bridge\n`,
          );
          process.exitCode = 1;
          detach();
          started.kill("SIGKILL");
          // A docker wedged on a dead ssh connection may never deliver close.
          // Nothing can be buffered on stdout after 45 quiet seconds, so this
          // hard exit — unlike the close-handler one this file exists to avoid —
          // cannot truncate anything.
          const failsafe = setTimeout(() => process.exit(1), 2_000);
          failsafe.unref?.();
        },
      });
      const touch = () => watchdog?.touch();
      process.stdin.on("data", touch);
      started.stdout.on("data", touch);
      started.stderr.on("data", touch);
    }

    started.on("error", (error) => {
      process.stderr.write(`could not connect to ${options.label}: ${error.message}\n`);
      process.exitCode = 1;
      watchdog?.stop();
      detach();
    });
    started.on("close", (code, signal) => {
      if (signal) process.stderr.write(`${options.label} connection ended with ${signal}\n`);
      // Let stdout and stderr drain before the bridge exits.
      process.exitCode = process.exitCode ?? code ?? 1;
      watchdog?.stop();
      detach();
    });
    return started;
  };

  const writeToChild = (line: string) => {
    observeForCache(line);
    child?.stdin.write(line + "\n");
  };
  // Deferred: start the far end and replay the agent's handshake with it,
  // swallowing the answer the agent already had from the cache.
  const connect = (initializeParams: unknown) => new Promise<void>((resolve, reject) => {
    const started = startChild();
    const timer = setTimeout(() => fail(new Error(`${options.label} did not answer its handshake`)), DEFERRED_CONNECT_TIMEOUT_MS);
    timer.unref?.();
    function fail(error: Error) {
      clearTimeout(timer);
      internalResponse = null;
      reject(error);
    }
    started.once("close", () => fail(new Error(`${options.label} exited during its handshake`)));
    internalResponse = (frame) => {
      clearTimeout(timer);
      internalResponse = null;
      if (frame.error) {
        reject(new Error(String(frame.error.message ?? `${options.label} refused its handshake`)));
        return;
      }
      started.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      resolve();
    };
    started.stdin.write(JSON.stringify({
      jsonrpc: "2.0",
      id: DEFERRED_INIT_ID,
      method: "initialize",
      params: initializeParams ?? { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "atomic-bridge", version: "1" } },
    }) + "\n");
  });

  const deferred = deferredCache
    ? createDeferredFrontend({ cache: deferredCache, answer: (line) => answer(toolLists.rewriteResponse(line)), connect, forward: writeToChild })
    : null;
  if (!deferred) startChild();

  const intercept = createMcpBridgeInterceptor({
    answer,
    forward: deferred ? deferred.handle : writeToChild,
    ...(options.gate
      ? {
          gate: {
            isHeld: async () => {
              // A claim still landing holds this one call, not the turn: ask
              // again until it lands or the wait runs out, then refuse with
              // the reason the harness gave.
              const deadline = Date.now() + PENDING_CLAIM_WAIT_MS;
              for (;;) {
                refusalReason = undefined;
                const state = await client!.state(true);
                refusalReason = state.blockedReason;
                if (!state.held || !state.pending || Date.now() >= deadline) return state.held;
                await new Promise((resolve) => setTimeout(resolve, PENDING_CLAIM_POLL_MS));
              }
            },
            getRefusalReason: () => refusalReason,
          },
        }
      : {}),
  });
  let pendingInput = Promise.resolve();
  const inbound = createLineSplitter((line) => {
    toolLists.observeRequest(line);
    const completion = intercept(line);
    if (completion) pendingInput = completion;
  });

  onStdin = (chunk: Buffer) => inbound.push(chunk);
  process.stdin.on("data", onStdin);
  process.stdin.on("end", () => {
    inbound.flush();
    // A final tools/call can still be awaiting the control endpoint. Do not
    // close the far end before the serialized gate has forwarded it.
    void pendingInput.finally(() => child?.stdin.end());
  });

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      // A deferred bridge that never connected has nothing to hand the
      // signal to; the handler replaced the default exit, so exit here.
      if (child) child.kill(signal);
      else process.exit(0);
    });
  }
}
