// One tiny real turn on an engine, on its hidden probe thread
// (server/engine-probe.ts): the engine's own adapter, its own sign-in or
// key, its own model. A pass means the next real turn on this engine will
// work, which a key check or a status read cannot promise.
//
// Two callers share it, so they can never disagree about what "works" means:
//   - the silent probe of a resting engine (EngineProbes), which only needs
//     "room again / still out / cannot tell";
//   - a person's Test on an account row in Settings, which also shows the
//     provider's own words when it fails.
// Every event on the probe thread is handed to deliver() by the bus gate and
// goes nowhere else: no conversation, inspector, notification or device.
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { redactSecretsInText } from "../shared/redact.ts";
import type { RuntimeEvent } from "../shared/runtime-events.ts";
import type { ProviderInstance } from "./contracts.ts";
import { classifyEngineFailure, type EngineFailureKind } from "./engine-failure.ts";
import { PROBE_PROMPT, probeThreadId, type ProbeOutcome } from "./engine-probe.ts";
import type { EngineRestEntry } from "./engine-rest.ts";

export const TURN_TEST_TIMEOUT_MS = 90_000;
const MESSAGE_MAX_CHARS = 300;

/** `provider`: the engine answered with a failure. `timeout`: it said
 * nothing in time. `busy`: a test or probe of it is already running, or it
 * is being changed. `unavailable`: there is no such engine to run. */
export type TurnTestResult =
  | { ok: true }
  | { ok: false; cause: "provider"; failure?: EngineFailureKind; message?: string }
  | { ok: false; cause: "timeout" }
  | { ok: false; cause: "busy" }
  | { ok: false; cause: "unavailable" };

/** What a silent probe makes of the same turn. Only a usage limit is
 * "still out"; anything else inconclusive backs off the same way. */
export const probeOutcome = (result: TurnTestResult): ProbeOutcome =>
  result.ok ? "available" : result.cause === "provider" && result.failure === "usage_limited" ? "limited" : "unknown";

/** The provider's words, fit to show: secrets masked, one line, bounded. */
export function shownProviderMessage(text: string | null | undefined): string | undefined {
  const line = redactSecretsInText(text ?? "").replace(/\s+/g, " ").trim();
  if (!line) return undefined;
  return line.length > MESSAGE_MAX_CHARS ? `${line.slice(0, MESSAGE_MAX_CHARS - 1)}…` : line;
}

export interface EngineTurnTestDeps {
  instance(instanceId: string): ProviderInstance | undefined;
  /** The engine is being added, replaced or removed right now. */
  changing(instanceId: string): boolean;
  dataDir: string;
  timeoutMs?: number;
}

export class EngineTurnTests {
  private readonly deps: EngineTurnTestDeps;
  private readonly waiters = new Map<string, (event: RuntimeEvent) => void>();

  constructor(deps: EngineTurnTestDeps) {
    this.deps = deps;
  }

  /** An event published on a probe thread: to its waiting test, if any. */
  deliver(event: RuntimeEvent): void {
    this.waiters.get(event.threadId)?.(event);
  }

  readonly probe = async (entry: Pick<EngineRestEntry, "instanceId" | "model">): Promise<ProbeOutcome> =>
    probeOutcome(await this.run(entry.instanceId, entry.model));

  async run(instanceId: string, preferredModel?: string): Promise<TurnTestResult> {
    const instance = this.deps.instance(instanceId);
    if (!instance) return { ok: false, cause: "unavailable" };
    const threadId = probeThreadId(instanceId);
    if (this.deps.changing(instanceId) || this.waiters.has(threadId)) return { ok: false, cause: "busy" };
    const cwd = join(this.deps.dataDir, "engine-probe");
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const listed = (id: string | undefined) => Boolean(id) && (instance.models.default === id || instance.models.options.some((option) => option.id === id));
    const model = listed(preferredModel) ? preferredModel : instance.models.default || undefined;
    return new Promise<TurnTestResult>((resolve) => {
      let errored = false;
      let failure: EngineFailureKind | undefined;
      let message: string | undefined;
      let settled = false;
      const finish = (result: TurnTestResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.waiters.delete(threadId);
        resolve(result);
      };
      const failed = (kind: EngineFailureKind | undefined, text: string | undefined): TurnTestResult =>
        ({ ok: false, cause: "provider", ...(kind ? { failure: kind } : {}), ...(text ? { message: text } : {}) });
      const timer = setTimeout(() => {
        void instance.adapter.interruptTurn(threadId).catch(() => undefined);
        finish({ ok: false, cause: "timeout" });
      }, this.deps.timeoutMs ?? TURN_TEST_TIMEOUT_MS);
      timer.unref?.();
      this.waiters.set(threadId, (event) => {
        if (event.type === "runtime.error") {
          const kind = event.failure ?? classifyEngineFailure(event.message)?.kind;
          // A usage limit is the one answer that outranks whatever else it said.
          if (kind === "usage_limited" || !errored) {
            failure = kind;
            message = shownProviderMessage(event.message) ?? message;
          }
          errored = true;
        } else if (event.type === "request.opened" && event.requestId) {
          // A test never acts. Every ask is refused.
          void instance.adapter.respondToRequest(threadId, event.requestId, { behavior: "deny" }).catch(() => undefined);
        } else if (event.type === "turn.completed") {
          if (event.ok && !errored) return finish({ ok: true });
          if (errored) return finish(failed(failure, message));
          finish(failed(classifyEngineFailure(event.stopReason ?? "")?.kind, shownProviderMessage(event.stopReason)));
        }
      });
      instance.adapter.sendTurn({ threadId, text: PROBE_PROMPT, ...(model ? { model } : {}), cwd, approvalMode: "ask", sessionReset: true })
        .catch((error: unknown) => {
          const text = error instanceof Error ? error.message : String(error);
          finish(failed(classifyEngineFailure(text)?.kind, shownProviderMessage(text)));
        });
    });
  }
}
